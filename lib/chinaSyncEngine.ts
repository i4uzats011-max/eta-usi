/**
 * China Warehouse Synchronization & Mismatch Verification Engine
 * Implements automated ingestion, Gemini AI translation, warehouse-scoped isolation,
 * mismatch detection (protecting local warehouse edits), and audit workflows.
 */

import { connectToDatabase } from '@/lib/mongodb';
import { triggerLiveLoadingPlanRecalculation } from '@/lib/warehouseLoadingHook';
import WarehouseReceipt from '@/models/WarehouseReceipt';
import ChinaSyncMismatch, { MismatchType } from '@/models/ChinaSyncMismatch';
import ApiUsageLog from '@/models/ApiUsageLog';
import EditLog from '@/models/EditLog';
import { validateChinaFetchBatchWithMl } from '@/lib/chinaSyncMlModel';
import {
  ChinaWarehouseClient,
  ChinaWarehouseRecord,
  getDateRange,
  toCanonicalWarehouse,
} from '@/lib/chinaWarehouseClient';
import { batchTranslateWithGemini } from '@/lib/geminiTranslate';
import { translatePackaging, translateMark } from '@/lib/translate';
import { indexSingleWarehouseReceipt } from '@/lib/typesense';
import { buildSimpleEnglishClearanceRemark, ensureAiVerificationForCommodities, loadRemarkComputationContext } from '@/lib/salesClearanceRemarkEngine';
import { getTodayIstYmd } from '@/lib/containerStatus';
import { isKs29Warehouse, syncKs29AirReceiptToLoadingList } from '@/lib/ks29AirWorkflow';

export type SyncMode = 'sync' | 'verify_24h' | 'audit_sunday' | 'audit_month';

export interface SyncEngineResult {
  success: boolean;
  mode: SyncMode;
  timestamp: string;
  durationMs: number;
  totalChecked: number;
  insertedCount: number;
  matchedCount: number;
  mismatchCount: number;
  verifiedCount: number;
  warehouses: Record<string, { checked: number; inserted: number; mismatches: number; verified: number }>;
  details?: string[];
}

export async function runChinaWarehouseSync(
  options: {
    mode?: SyncMode;
    warehouse?: 'GZ' | 'YW' | 'YW-55' | 'KS-29' | 'ALL' | string;
    daysBack?: number;
    startDate?: string;
    endDate?: string;
  } = {}
): Promise<SyncEngineResult> {
  const startTime = Date.now();
  await connectToDatabase();

  const mode = options.mode || 'sync';
  const targetWh = options.warehouse || 'ALL';

  let days = options.daysBack;
  if (days === undefined) {
    if (mode === 'verify_24h') days = 2; // Last 24-48 hours
    else if (mode === 'audit_sunday') days = 7; // Last 7 days (weekly)
    else if (mode === 'audit_month') days = 30; // Last 30 days (monthly)
    else days = 3; // Regular sync: recent 3 days of cargo
  }

  const dateRange = options.startDate && options.endDate
    ? { startDate: options.startDate, endDate: options.endDate }
    : getDateRange(days);

  const client = new ChinaWarehouseClient();
  const whList: string[] =
    targetWh === 'ALL' ? ['RS-21', 'AS-14', 'YW-55', 'KS-29'] : [toCanonicalWarehouse(targetWh)];

  const overall = {
    totalChecked: 0,
    insertedCount: 0,
    matchedCount: 0,
    mismatchCount: 0,
    verifiedCount: 0,
    warehouses: {} as Record<string, { checked: number; inserted: number; mismatches: number; verified: number }>,
    details: [] as string[],
  };

  for (const wh of whList) {
    overall.warehouses[wh] = { checked: 0, inserted: 0, mismatches: 0, verified: 0 };
  }

  const auditPeriod =
    mode === 'verify_24h'
      ? 'DAILY_24H'
      : mode === 'audit_sunday'
      ? 'WEEKLY_7D'
      : mode === 'audit_month'
      ? 'MONTHLY_30D'
      : 'REALTIME';

  // Fetch all target warehouses from China Portal in PARALLEL (~3x faster than sequential!)
  const fetchedByWh = await Promise.all(
    whList.map(async (wh) => {
      try {
        const canonWh = toCanonicalWarehouse(wh);
        const existingCount = await WarehouseReceipt.countDocuments({
          warehouse: { $in: [canonWh, wh] },
        }).catch(() => 1);
        const whRange = existingCount === 0 && days < 30 ? getDateRange(30) : dateRange;
        const portalRecords = await client.fetchAllRecords(wh, {
          startDate: whRange.startDate,
          endDate: whRange.endDate,
          limitPerPage: 100,
          maxPages: mode === 'audit_month' || existingCount === 0 ? 40 : 15,
        });
        return { wh, portalRecords, error: '' };
      } catch (err: any) {
        return { wh, portalRecords: [] as ChinaWarehouseRecord[], error: err?.message || String(err) };
      }
    })
  );

  // One shared context + time-guarded translation batch across all fetched warehouses
  const allTermsToTranslate: string[] = [];
  for (const row of fetchedByWh) {
    for (const rec of row.portalRecords) {
      if (rec.commodity) allTermsToTranslate.push(rec.commodity);
      if (rec.packaging) allTermsToTranslate.push(rec.packaging);
      if (rec.remark) allTermsToTranslate.push(rec.remark);
    }
  }
  const translationMap = await Promise.race([
    batchTranslateWithGemini(allTermsToTranslate).catch(() => ({} as Record<string, string>)),
    new Promise<Record<string, string>>((resolve) => setTimeout(() => resolve({}), 6000)),
  ]);
  await Promise.race([
    ensureAiVerificationForCommodities(Object.values(translationMap).filter(Boolean)).catch(() => 0),
    new Promise<number>((resolve) => setTimeout(() => resolve(0), 6000)),
  ]);
  const remarkCtx = await loadRemarkComputationContext().catch(() => ({}));

  for (const { wh, portalRecords, error: fetchErr } of fetchedByWh) {
    try {
      if (fetchErr) {
        overall.details.push(`Warehouse ${wh} Error: ${fetchErr}`);
        continue;
      }

      overall.totalChecked += portalRecords.length;
      overall.warehouses[wh].checked = portalRecords.length;

      if (portalRecords.length === 0) {
        overall.details.push(`Warehouse ${wh}: 0 records returned for range ${dateRange.startDate} to ${dateRange.endDate}`);
        continue;
      }

      // ML Process Verification during China Warehouse Data Fetching
      const mlFetchAudit = await validateChinaFetchBatchWithMl({
        warehouse: toCanonicalWarehouse(wh),
        records: portalRecords,
      }).catch(() => null);
      if (mlFetchAudit) {
        overall.details.push(
          `Warehouse ${wh} ML Fetch Audit: Process ${mlFetchAudit.isProcessHealthy ? 'HEALTHY' : 'ALERT'} (${mlFetchAudit.processCorrectnessPct}% valid, zeroMetricAlerts=${mlFetchAudit.zeroMetricAlerts}, densityAlerts=${mlFetchAudit.densityAlerts})`
        );
      }

      const whUpdateOps: any[] = [];
      const matchedCleanCodes: string[] = [];
      const ks29DispatchSyncQueue: Array<{ doc: any; dispatchDate: string }> = [];
      const canonicalWh = toCanonicalWarehouse(wh);
      const isKs29Wh = isKs29Warehouse(canonicalWh);
      const todayIst = getTodayIstYmd();

      // 3. Query existing WarehouseReceipt records in DB for this warehouse (matching canonical and legacy)
      const portalCodes = portalRecords.map((r) => r.code).filter(Boolean);
      const legacyAlias = canonicalWh === 'RS-21' ? 'GZ' : canonicalWh === 'AS-14' ? 'YW' : canonicalWh === 'KS-29' ? 'GZ-SEA' : 'YW-55';
      const existingInDb = await WarehouseReceipt.find({
        warehouse: { $in: [canonicalWh, wh, legacyAlias] },
        receipt: { $in: portalCodes },
      }).lean();

      const existingMap = new Map<string, any>();
      for (const doc of existingInDb) {
        existingMap.set(String(doc.receipt).trim().toLowerCase(), doc);
      }

      // 4. Process each portal record
      for (const item of portalRecords) {
        if (!item.code) continue;
        const codeKey = item.code.trim().toLowerCase();
        const existing = existingMap.get(codeKey);

        const translatedCommodity =
          translationMap[item.commodity] || item.commodity || 'General Merchandise';
        const translatedPackaging =
          translationMap[item.packaging] || translatePackaging(item.packaging) || 'Carton';
        const cleanMark = translateMark(item.mark) || item.mark || '';

        const inStockQty = Math.max(0, Number(item.actualQuantity || 0));
        const dispatchedQty = Math.max(0, Math.round(Number(item.shipQuantity || 0)));
        const totalPortalQty = inStockQty + dispatchedQty;
        const inStockWeight = parseFloat(String(item.weight || 0)) || 0;
        const dispatchedWeight = Number(item.shipWeight || 0) || 0;
        const totalPortalWeight = inStockWeight + dispatchedWeight;
        const inStockVolume = parseFloat(String(item.volume || 0)) || 0;
        const dispatchedVolume = Number(item.shipVolume || 0) || 0;
        const totalPortalVolume = inStockVolume + dispatchedVolume;

        // ---------------------------------------------------------------------
        // CASE A: NEW RECEIPT -> Save into DB (handles both In-Stock & already-dispatched stockState=1 like 261202025)
        // ---------------------------------------------------------------------
        if (!existing) {
          if (totalPortalQty <= 0) {
            continue;
          }
          const uploadBatchId = `SYNC-AUTO-${Date.now()}`;
          const isVerified = mode === 'verify_24h' || mode === 'audit_sunday';
          const isDispatchedNow = dispatchedQty > 0 || (inStockQty <= 0 && item.stockState === 1);
          const effectiveLoadedInit = isKs29Wh ? dispatchedQty : 0;
          const effectiveRemInit = isKs29Wh ? inStockQty : totalPortalQty;
          const effectiveLoadedWeightInit = isKs29Wh ? Math.round(dispatchedWeight * 100) / 100 : 0;
          const effectiveRemWeightInit = isKs29Wh ? Math.round(inStockWeight * 100) / 100 : Math.round(totalPortalWeight * 100) / 100;
          const effectiveLoadedVolInit = isKs29Wh ? Math.round(dispatchedVolume * 1000) / 1000 : 0;
          const effectiveRemVolInit = isKs29Wh ? Math.round(inStockVolume * 1000) / 1000 : Math.round(totalPortalVolume * 1000) / 1000;
          const initialStatus = isKs29Wh
            ? (inStockQty <= 0 && isDispatchedNow
                ? 'Loaded in Container'
                : inStockQty > 0 && dispatchedQty > 0
                ? 'Partially Loaded'
                : 'Received in Warehouse')
            : 'Received in Warehouse';
          const initialStockStatus = isKs29Wh
            ? (inStockQty <= 0 && isDispatchedNow
                ? 'Dispatched'
                : inStockQty > 0 && dispatchedQty > 0
                ? 'Partially Dispatched'
                : 'In Stock')
            : 'In Stock';
          const ksDispatchYmd = isDispatchedNow ? (item.formattedDate || todayIst) : '';

          const basePayload = {
            receipt: item.code,
            party: item.customerName || 'General Party',
            warehouse: canonicalWh,
            warehouseEntry: item.entryCode || canonicalWh,
            date: item.formattedDate || todayIst,
            quantity: totalPortalQty,
            loadedQuantity: effectiveLoadedInit,
            remainingQuantity: effectiveRemInit,
            weight: String(Math.round(totalPortalWeight * 100) / 100),
            loadedWeight: effectiveLoadedWeightInit,
            remainingWeight: effectiveRemWeightInit,
            volume: String(Math.round(totalPortalVolume * 1000) / 1000),
            loadedVolume: effectiveLoadedVolInit,
            remainingVolume: effectiveRemVolInit,
            commodity: translatedCommodity,
            chinese: item.commodity,
            english: translatedCommodity,
            packaging: translatedPackaging,
            mainMarka: cleanMark,
            subMarka: '',
            status: initialStatus,
            stockstatus: initialStockStatus,
            notes: item.remark || '',
            remarks: item.remark || '',
            phone: item.phone || '',
            isDelivered: false,
            isVerified,
            verifiedAt: isVerified ? new Date() : null,
            lastChinaSyncAt: new Date(),
            chinaRawDate: item.date || '',
            chinaId: item.id,
            chinaStockState: item.stockState,
            chinaDispatchDate: ksDispatchYmd,
            chinaReceivedQty: totalPortalQty,
            chinaDeliveredQty: dispatchedQty,
            chinaBalanceQty: inStockQty,
            chinaReceivedVolume: Math.round(totalPortalVolume * 1000) / 1000,
            chinaDeliveredVolume: Math.round(dispatchedVolume * 1000) / 1000,
            chinaBalanceVolume: Math.round(inStockVolume * 1000) / 1000,
            chinaReceivedWeight: Math.round(totalPortalWeight * 100) / 100,
            chinaDeliveredWeight: Math.round(dispatchedWeight * 100) / 100,
            chinaBalanceWeight: Math.round(inStockWeight * 100) / 100,
            hasMismatch: false,
          };

          const comp = buildSimpleEnglishClearanceRemark(basePayload, {
            isLoaded: initialStatus === 'Loaded in Container',
            forceTodayWarehouseEvaluation: inStockQty > 0,
            receiptDate: basePayload.date,
            context: remarkCtx,
          });

          const receiptDoc = new WarehouseReceipt({
            ...basePayload,
            aiClearanceSummary: comp.remark,
            aiClearanceDetails: comp.details,
            clearanceRiskPct: comp.riskPct,
            bisRequired: comp.bisRequired,
            clearanceMovementStatus: comp.movementStatus,
            cargoLocationStatus: comp.cargoLocationStatus,
            aiRemarksEvaluatedAt: new Date(),
            aiRemarksEvaluatedOnce: comp.details.ruleBasis === 'loading_date',
            items: [
              {
                itemName: translatedCommodity,
                english: translatedCommodity,
                chinese: item.commodity,
                quantity: totalPortalQty,
                packaging: translatedPackaging,
                weight: basePayload.weight,
                volume: basePayload.volume,
                rate: '',
                rateUnit: 'CTN',
                cost: '',
                remarks: item.remark || '',
                mainMarka: cleanMark,
                subMarka: '',
              },
            ],
            balanceItem: {
              name: translatedCommodity,
              ctn: inStockQty,
              cbm: inStockVolume,
              weight: inStockWeight,
            },
            loadedItems: [],
            uploadBatchId,
            uploadedAt: new Date(),
          });

          await receiptDoc.save();
          const savedObj = receiptDoc.toObject();
          existingMap.set(codeKey, savedObj);
          if (isKs29Wh && isDispatchedNow) {
            ks29DispatchSyncQueue.push({ doc: savedObj, dispatchDate: ksDispatchYmd || todayIst });
          }

          overall.insertedCount++;
          overall.warehouses[wh].inserted++;

          // Attempt Typesense search indexing
          try {
            await indexSingleWarehouseReceipt(receiptDoc);
          } catch {
            // Non-blocking if typesense is not running
          }

          continue;
        }

        // ---------------------------------------------------------------------
        // CASE B: EXISTING RECEIPT
        // If NOT yet loaded in our local containers (loadedQty === 0 && !isDelivered),
        // immediately sync China Warehouse Portal updates into DB so edits in China reflect in real time.
        // If already loaded locally (loadedQty > 0), protect local container allocations & check remaining stock mismatches.
        // ---------------------------------------------------------------------
        const dbQty = typeof existing.quantity === 'number' ? existing.quantity : parseInt(String(existing.quantity || 0), 10);
        const loadedQty = typeof existing.loadedQuantity === 'number' ? existing.loadedQuantity : parseInt(String(existing.loadedQuantity || 0), 10);
        const dbRemainingQty = existing.remainingQuantity !== undefined && existing.remainingQuantity !== null
          ? (typeof existing.remainingQuantity === 'number' ? existing.remainingQuantity : parseInt(String(existing.remainingQuantity || 0), 10))
          : Math.max(0, dbQty - loadedQty);
        const portalQty = item.actualQuantity;

        if (loadedQty === 0 && !existing.isDelivered && mode === 'sync' && totalPortalQty > 0) {
          const prevWeight = parseFloat(String(existing.weight || 0)) || 0;
          const prevVol = parseFloat(String(existing.volume || 0)) || 0;
          const hasPortalDelta =
            dbQty !== totalPortalQty ||
            dbRemainingQty !== inStockQty ||
            Math.abs(prevWeight - totalPortalWeight) > 0.2 ||
            Math.abs(prevVol - totalPortalVolume) > 0.02 ||
            (cleanMark && String(existing.mainMarka || '').trim().toUpperCase() !== cleanMark.toUpperCase()) ||
            (item.commodity && String(existing.chinese || '').trim() !== item.commodity) ||
            Number(existing.chinaStockState ?? 0) !== Number(item.stockState ?? 0);

          if (hasPortalDelta) {
            const ksTransitionedDispatched =
              isKs29Wh && (dispatchedQty > 0 || (inStockQty <= 0 && item.stockState === 1));
            const effectiveLoadedDelta = isKs29Wh ? dispatchedQty : 0;
            const effectiveRemDelta = isKs29Wh ? inStockQty : totalPortalQty;
            const effectiveLoadedWtDelta = isKs29Wh ? Math.round(dispatchedWeight * 100) / 100 : 0;
            const effectiveRemWtDelta = isKs29Wh ? Math.round(inStockWeight * 100) / 100 : Math.round(totalPortalWeight * 100) / 100;
            const effectiveLoadedVolDelta = isKs29Wh ? Math.round(dispatchedVolume * 1000) / 1000 : 0;
            const effectiveRemVolDelta = isKs29Wh ? Math.round(inStockVolume * 1000) / 1000 : Math.round(totalPortalVolume * 1000) / 1000;
            const nextStatus = isKs29Wh
              ? (inStockQty <= 0 && dispatchedQty > 0
                  ? 'Loaded in Container'
                  : inStockQty > 0 && dispatchedQty > 0
                  ? 'Partially Loaded'
                  : 'Received in Warehouse')
              : 'Received in Warehouse';
            const nextStockStatus = isKs29Wh
              ? (inStockQty <= 0 && dispatchedQty > 0
                  ? 'Dispatched'
                  : inStockQty > 0 && dispatchedQty > 0
                  ? 'Partially Dispatched'
                  : 'In Stock')
              : 'In Stock';
            const ksDispatchYmdDelta = ksTransitionedDispatched
              ? Number(existing.chinaStockState ?? 0) === 0
                ? todayIst
                : existing.chinaDispatchDate || existing.date || todayIst
              : existing.chinaDispatchDate || '';

            const comp = buildSimpleEnglishClearanceRemark(
              { ...existing, english: translatedCommodity, commodity: translatedCommodity, mainMarka: cleanMark || existing.mainMarka, weight: String(totalPortalWeight), volume: String(totalPortalVolume), remainingQuantity: effectiveRemDelta, status: nextStatus },
              { isLoaded: nextStatus === 'Loaded in Container', forceTodayWarehouseEvaluation: effectiveRemDelta > 0, receiptDate: existing.date || item.formattedDate, context: remarkCtx }
            );

            await WarehouseReceipt.updateOne(
              { _id: existing._id },
              {
                $set: {
                  quantity: totalPortalQty,
                  loadedQuantity: effectiveLoadedDelta,
                  remainingQuantity: effectiveRemDelta,
                  weight: String(Math.round(totalPortalWeight * 100) / 100),
                  loadedWeight: effectiveLoadedWtDelta,
                  remainingWeight: effectiveRemWtDelta,
                  volume: String(Math.round(totalPortalVolume * 1000) / 1000),
                  loadedVolume: effectiveLoadedVolDelta,
                  remainingVolume: effectiveRemVolDelta,
                  commodity: translatedCommodity,
                  chinese: item.commodity,
                  english: translatedCommodity,
                  packaging: translatedPackaging,
                  ...(cleanMark ? { mainMarka: cleanMark } : {}),
                  ...(item.remark ? { notes: item.remark, remarks: item.remark } : {}),
                  status: nextStatus,
                  stockstatus: nextStockStatus,
                  ...(ksDispatchYmdDelta ? { chinaDispatchDate: ksDispatchYmdDelta } : {}),
                  hasMismatch: false,
                  lastChinaSyncAt: new Date(),
                  chinaId: item.id,
                  chinaStockState: item.stockState,
                  chinaReceivedQty: totalPortalQty,
                  chinaDeliveredQty: dispatchedQty,
                  chinaBalanceQty: inStockQty,
                  chinaReceivedVolume: Math.round(totalPortalVolume * 1000) / 1000,
                  chinaDeliveredVolume: Math.round(dispatchedVolume * 1000) / 1000,
                  chinaBalanceVolume: Math.round(inStockVolume * 1000) / 1000,
                  chinaReceivedWeight: Math.round(totalPortalWeight * 100) / 100,
                  chinaDeliveredWeight: Math.round(dispatchedWeight * 100) / 100,
                  chinaBalanceWeight: Math.round(inStockWeight * 100) / 100,
                  aiClearanceSummary: comp.remark,
                  aiClearanceDetails: comp.details,
                  clearanceRiskPct: comp.riskPct,
                  bisRequired: comp.bisRequired,
                  clearanceMovementStatus: comp.movementStatus,
                  cargoLocationStatus: comp.cargoLocationStatus,
                },
              }
            );
            overall.matchedCount++;
            if (isKs29Wh && ksTransitionedDispatched) {
              ks29DispatchSyncQueue.push({
                doc: {
                  ...existing,
                  quantity: totalPortalQty,
                  loadedQuantity: dispatchedQty,
                  remainingQuantity: inStockQty,
                  chinaStockState: item.stockState,
                  chinaDeliveredQty: dispatchedQty,
                  chinaDeliveredWeight: Math.round(dispatchedWeight * 100) / 100,
                  chinaDeliveredVolume: Math.round(dispatchedVolume * 1000) / 1000,
                  commodity: translatedCommodity,
                  english: translatedCommodity,
                  mainMarka: cleanMark || existing.mainMarka,
                },
                dispatchDate: ksDispatchYmdDelta || todayIst,
              });
            }
            continue;
          }
        }

        const dbWeight = parseFloat(String(existing.weight || 0)) || 0;
        const portalWeight = parseFloat(String(item.weight || 0)) || 0;
        const dbVolume = parseFloat(String(existing.volume || 0)) || 0;
        const portalVolume = parseFloat(String(item.volume || 0)) || 0;

        const dbRemainingWeight = existing.remainingWeight !== undefined && existing.remainingWeight !== null && existing.remainingWeight !== ''
          ? (parseFloat(String(existing.remainingWeight)) || 0)
          : (dbQty > 0 ? (dbWeight * dbRemainingQty) / dbQty : 0);

        const dbRemainingVolume = existing.remainingVolume !== undefined && existing.remainingVolume !== null && existing.remainingVolume !== ''
          ? (parseFloat(String(existing.remainingVolume)) || 0)
          : (dbQty > 0 ? (dbVolume * dbRemainingQty) / dbQty : 0);

        const mismatches: Array<{ type: MismatchType; reason: string }> = [];

        // 1. Quantity mismatch: China warehouse stock (actualQuantity) should match DB balance available to load (dbRemainingQty)
        if (dbRemainingQty !== portalQty) {
          mismatches.push({
            type: 'QUANTITY_MISMATCH',
            reason: `Quantity mismatch: DB balance to load is ${dbRemainingQty} ctn (Total: ${dbQty}, Loaded: ${loadedQty}), China Portal shows ${portalQty} ctn in stock (diff: ${portalQty - dbRemainingQty})`,
          });
        }

        // 2. Weight mismatch (> 0.5 kg difference against remaining warehouse stock)
        // Only verify weight if remaining quantity exists and portal provided weight
        if (dbRemainingQty > 0 && portalWeight > 0 && Math.abs(dbRemainingWeight - portalWeight) > 0.5) {
          mismatches.push({
            type: 'WEIGHT_MISMATCH',
            reason: `Weight mismatch: DB remaining stock has ${dbRemainingWeight.toFixed(2)} kg, China Portal shows ${portalWeight} kg`,
          });
        }

        // 3. Volume mismatch (> 0.05 CBM difference against remaining warehouse stock)
        // Only verify volume if remaining quantity exists and portal provided volume
        if (dbRemainingQty > 0 && portalVolume > 0 && Math.abs(dbRemainingVolume - portalVolume) > 0.05) {
          mismatches.push({
            type: 'VOLUME_MISMATCH',
            reason: `Volume mismatch: DB remaining stock has ${dbRemainingVolume.toFixed(3)} m³, China Portal shows ${portalVolume} m³`,
          });
        }

        // 4. Mark mismatch (if shipping mark was changed in China portal)
        const dbMark = (existing.mainMarka || '').trim().toUpperCase();
        const pMark = cleanMark.trim().toUpperCase();
        if (dbMark && pMark && dbMark !== pMark) {
          mismatches.push({
            type: 'MARK_MISMATCH',
            reason: `Shipping mark mismatch: DB has "${dbMark}", China Portal shows "${pMark}"`,
          });
        }

        // 5. Commodity mismatch (if commodity was altered in China portal)
        const dbChinese = (existing.chinese || '').trim();
        if (dbChinese && item.commodity && dbChinese !== item.commodity) {
          mismatches.push({
            type: 'COMMODITY_MISMATCH',
            reason: `Commodity name altered in portal: DB "${dbChinese}", Portal "${item.commodity}"`,
          });
        }

        // ---------------------------------------------------------------------
        // IF MISMATCHES DETECTED: Log into ChinaSyncMismatch & Flag Receipt
        // ---------------------------------------------------------------------
        if (mismatches.length > 0) {
          overall.mismatchCount += mismatches.length;
          overall.warehouses[wh].mismatches += mismatches.length;

          for (const m of mismatches) {
            await ChinaSyncMismatch.findOneAndUpdate(
              {
                receipt: item.code,
                warehouse: wh,
                mismatchType: m.type,
                status: 'PENDING',
              },
              {
                $set: {
                  diffSummary: m.reason,
                  dbData: {
                    quantity: dbQty,
                    loadedQuantity: existing.loadedQuantity,
                    remainingQuantity: existing.remainingQuantity,
                    weight: existing.weight,
                    volume: existing.volume,
                    commodity: existing.commodity,
                    chinese: existing.chinese,
                    english: existing.english,
                    mainMarka: existing.mainMarka,
                    status: existing.status,
                    stockstatus: existing.stockstatus,
                    date: existing.date,
                    isDelivered: existing.isDelivered,
                  },
                  portalData: {
                    actualQuantity: item.actualQuantity,
                    shipQuantity: dispatchedQty,
                    totalReceivedQty: totalPortalQty,
                    weight: item.weight,
                    shipWeight: Math.round(dispatchedWeight * 100) / 100,
                    totalReceivedWeight: Math.round(totalPortalWeight * 100) / 100,
                    volume: item.volume,
                    shipVolume: Math.round(dispatchedVolume * 1000) / 1000,
                    totalReceivedVolume: Math.round(totalPortalVolume * 1000) / 1000,
                    commodity: item.commodity,
                    packaging: item.packaging,
                    mark: item.mark,
                    stockState: item.stockState,
                    date: item.date,
                    customerName: item.customerName,
                    entryCode: item.entryCode,
                    remark: item.remark,
                  },
                  auditPeriod,
                  detectedAt: new Date(),
                },
              },
              { upsert: true, new: true }
            );
          }

          // Mark receipt as having an active mismatch
          whUpdateOps.push({
            updateOne: {
              filter: { _id: existing._id },
              update: {
                $set: {
                  hasMismatch: true,
                  lastChinaSyncAt: new Date(),
                  chinaId: item.id,
                  chinaStockState: item.stockState,
                  chinaReceivedQty: totalPortalQty,
                  chinaDeliveredQty: dispatchedQty,
                  chinaBalanceQty: inStockQty,
                  chinaReceivedVolume: Math.round(totalPortalVolume * 1000) / 1000,
                  chinaDeliveredVolume: Math.round(dispatchedVolume * 1000) / 1000,
                  chinaBalanceVolume: Math.round(inStockVolume * 1000) / 1000,
                  chinaReceivedWeight: Math.round(totalPortalWeight * 100) / 100,
                  chinaDeliveredWeight: Math.round(dispatchedWeight * 100) / 100,
                  chinaBalanceWeight: Math.round(inStockWeight * 100) / 100,
                },
              },
            },
          });
        } else {
          // ---------------------------------------------------------------------
          // NO MISMATCH -> Verify or Update Sync Heartbeat (batched bulkWrite)
          // ---------------------------------------------------------------------
          overall.matchedCount++;
          matchedCleanCodes.push(item.code);

          const updateFields: any = {
            hasMismatch: false,
            lastChinaSyncAt: new Date(),
            chinaRawDate: item.date || '',
            chinaId: item.id,
            chinaStockState: item.stockState,
            chinaReceivedQty: totalPortalQty,
            chinaDeliveredQty: dispatchedQty,
            chinaBalanceQty: inStockQty,
            chinaReceivedVolume: Math.round(totalPortalVolume * 1000) / 1000,
            chinaDeliveredVolume: Math.round(dispatchedVolume * 1000) / 1000,
            chinaBalanceVolume: Math.round(inStockVolume * 1000) / 1000,
            chinaReceivedWeight: Math.round(totalPortalWeight * 100) / 100,
            chinaDeliveredWeight: Math.round(dispatchedWeight * 100) / 100,
            chinaBalanceWeight: Math.round(inStockWeight * 100) / 100,
          };

          // Backfill missing/zero warehouse metrics from China Portal when DB had 0/empty
          if (dbQty <= 0 && totalPortalQty > 0) {
            updateFields.quantity = totalPortalQty;
            updateFields.loadedQuantity = isKs29Wh ? dispatchedQty : 0;
            updateFields.remainingQuantity = isKs29Wh ? inStockQty : totalPortalQty;
          }
          if (dbWeight <= 0 && totalPortalWeight > 0) {
            updateFields.weight = String(Math.round(totalPortalWeight * 100) / 100);
            updateFields.loadedWeight = isKs29Wh ? Math.round(dispatchedWeight * 100) / 100 : 0;
            updateFields.remainingWeight = isKs29Wh ? Math.round(inStockWeight * 100) / 100 : Math.round(totalPortalWeight * 100) / 100;
          }
          if (dbVolume <= 0 && totalPortalVolume > 0) {
            updateFields.volume = String(Math.round(totalPortalVolume * 1000) / 1000);
            updateFields.loadedVolume = isKs29Wh ? Math.round(dispatchedVolume * 1000) / 1000 : 0;
            updateFields.remainingVolume = isKs29Wh ? Math.round(inStockVolume * 1000) / 1000 : Math.round(totalPortalVolume * 1000) / 1000;
          }

          if (mode === 'verify_24h' || mode === 'audit_sunday') {
            updateFields.isVerified = true;
            updateFields.verifiedAt = new Date();
            overall.verifiedCount++;
            overall.warehouses[wh].verified++;
          }

          whUpdateOps.push({
            updateOne: {
              filter: { _id: existing._id },
              update: { $set: updateFields },
            },
          });
        }
      }

      if (whUpdateOps.length > 0) {
        await WarehouseReceipt.bulkWrite(whUpdateOps, { ordered: false }).catch(() => null);
        triggerLiveLoadingPlanRecalculation(`china_warehouse_sync:${wh}`);
      }
      if (isKs29Wh && ks29DispatchSyncQueue.length > 0) {
        for (const qItem of ks29DispatchSyncQueue) {
          await syncKs29AirReceiptToLoadingList({
            receiptDoc: qItem.doc,
            dispatchDateYmd: qItem.dispatchDate,
            forceDeliverBeforeDec1: false,
            changedBy: 'China Warehouse Agent (KS-29)',
            through: `China Sync (${mode})`,
          }).catch((e) => console.warn('[KS-29 Auto Load Sync Warning]:', e?.message));
        }
      }
      if (matchedCleanCodes.length > 0) {
        await ChinaSyncMismatch.updateMany(
          { receipt: { $in: matchedCleanCodes }, warehouse: wh, status: 'PENDING' },
          {
            $set: {
              status: 'RESOLVED',
              resolvedAt: new Date(),
              resolutionNotes: 'Auto-resolved: Values verified in sync',
            },
          }
        ).catch(() => null);
      }

      overall.details.push(
        `Warehouse ${wh}: Checked ${portalRecords.length}, New Saved: ${overall.warehouses[wh].inserted}, Mismatches: ${overall.warehouses[wh].mismatches}, Verified: ${overall.warehouses[wh].verified}`
      );
    } catch (whErr: any) {
      console.error(`[China Sync Engine] Error syncing warehouse ${wh}:`, whErr);
      overall.details.push(`Warehouse ${wh} Error: ${whErr.message || String(whErr)}`);
    }
  }

  const durationMs = Date.now() - startTime;
  const memoryMb = Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(1));
  await Promise.all([
    ApiUsageLog.create({
      apiName: 'china_warehouse',
      action: mode === 'sync' ? 'delta_sync' : mode,
      endpoint: '/api/warehouse/china-sync',
      model: targetWh,
      status: 'success',
      itemCount: overall.totalChecked,
      latencyMs: durationMs,
      metadata: {
        insertedCount: overall.insertedCount,
        matchedCount: overall.matchedCount,
        mismatchCount: overall.mismatchCount,
        memoryMb,
        warehouses: overall.warehouses,
      },
    }).catch(() => {}),
    EditLog.create({
      username: 'China Warehouse Agent',
      role: 'agent',
      action: 'UPDATE',
      entityType: 'Warehouse_Sync_Agent',
      entityId: targetWh,
      description: `China Sync (${mode}) checked ${overall.totalChecked} records: inserted ${overall.insertedCount}, matched ${overall.matchedCount}, mismatches ${overall.mismatchCount} (${durationMs}ms, ${memoryMb}MB)`,
      details: {
        mode,
        targetWh,
        durationMs,
        memoryMb,
        ...overall,
      },
      timestamp: new Date(),
    }).catch(() => {}),
  ]);

  return {
    success: true,
    mode,
    timestamp: new Date().toISOString(),
    durationMs,
    totalChecked: overall.totalChecked,
    insertedCount: overall.insertedCount,
    matchedCount: overall.matchedCount,
    mismatchCount: overall.mismatchCount,
    verifiedCount: overall.verifiedCount,
    warehouses: overall.warehouses,
    details: overall.details,
  };
}

/**
 * Real-Time Throttled China Warehouse Auto-Sync:
 * Called from Warehouse/Sales/Loading GET routes so updates on the China portal
 * propagate automatically into MongoDB within ~2 minutes without manual clicking.
 */
export async function syncRecentChinaUpdatesIfStale(maxAgeMs: number = 120_000): Promise<SyncEngineResult | null> {
  try {
    await connectToDatabase();
    const lastLog: any = await ApiUsageLog.findOne({ apiName: 'china_warehouse' })
      .sort({ createdAt: -1 })
      .select('createdAt')
      .lean();
    const lastAt = lastLog?.createdAt ? new Date(lastLog.createdAt).getTime() : 0;
    if (Date.now() - lastAt < maxAgeMs) {
      return null;
    }
    return await runChinaWarehouseSync({ mode: 'sync', warehouse: 'ALL', daysBack: 2 });
  } catch (err: any) {
    await ApiUsageLog.create({
      apiName: 'china_warehouse',
      action: 'delta_sync_error',
      endpoint: '/api/warehouse/china-sync',
      status: 'error',
      itemCount: 0,
      errorMessage: String(err?.message || 'Auto China sync failed').slice(0, 300),
    }).catch(() => {});
    return null;
  }
}


/**
 * Fetch a single receipt directly from the China Warehouse portal by receipt code
 * with instant Gemini AI translation and direct DB save/update (1-Click Fetch).
 */
export async function fetchSingleReceiptFromChina(
  receiptCode: string,
  targetWh: 'GZ' | 'YW' | 'YW-55' | 'KS-29' | 'ALL' | string = 'ALL'
): Promise<{
  success: boolean;
  message: string;
  isNew?: boolean;
  warehouse?: string;
  receipt?: any;
  error?: string;
}> {
  await connectToDatabase();
  const cleanCode = String(receiptCode || '').trim();
  if (!cleanCode) {
    return { success: false, message: 'Receipt number is required', error: 'Empty receipt code' };
  }

  const client = new ChinaWarehouseClient();
  const allPortalWhs = ['RS-21', 'KS-29', 'AS-14', 'YW-55'];
  const primaryWhs: string[] =
    targetWh === 'ALL' ? allPortalWhs : [toCanonicalWarehouse(targetWh)];

  const searchWarehouses = async (whList: string[]) =>
    (
      await Promise.all(
        whList.map(async (wh) => {
          try {
            const cookie = await client.login(wh);
            const res = await client.fetchBatch(wh, cookie, { code: cleanCode, limit: 20 });
            const matchedRecords = res.records.filter(
              (r) => r.code.trim().toLowerCase() === cleanCode.toLowerCase()
            );
            return matchedRecords.map((record) => ({ wh, record }));
          } catch (err: any) {
            console.warn(`[Single Fetch] Check in ${wh} failed:`, err.message);
            return [] as Array<{ wh: string; record: ChinaWarehouseRecord }>;
          }
        })
      )
    ).flat();

  // 1. Check requested warehouse(s) first; if not found and a single warehouse was passed (e.g. 'GZ' -> 'RS-21'),
  //    automatically fallback to remaining China accounts ('KS-29', 'AS-14', 'YW-55') so cross-account GZ/YW receipts never fail!
  let whMatches = await searchWarehouses(primaryWhs);
  if (whMatches.length === 0 && targetWh !== 'ALL') {
    const remainingWhs = allPortalWhs.filter((w) => !primaryWhs.includes(w));
    if (remainingWhs.length > 0) {
      whMatches = await searchWarehouses(remainingWhs);
    }
  }

  if (whMatches.length === 0) {
    return {
      success: false,
      message: `Receipt #${cleanCode} does not exist on China warehouse portal across RS-21 (GZ), KS-29, AS-14 (YW), or YW-55.`,
      error: 'Not found',
    };
  }

  // If multiple warehouse matches exist beyond the primary one, sync the secondary ones first and return summary
  let primaryResult: {
    success: boolean;
    message: string;
    isNew?: boolean;
    warehouse?: string;
    receipt?: any;
    syncedWarehouses?: string[];
  } | null = null;
  const syncedWarehouses: string[] = [];

  for (const pair of whMatches) {
    const foundRecord = pair.record;
    const foundWh = pair.wh;

    const terms = [foundRecord.commodity, foundRecord.packaging, foundRecord.remark].filter(Boolean);
    const transMap = await batchTranslateWithGemini(terms).catch(() => ({} as Record<string, string>));

    const translatedCommodity =
      transMap[foundRecord.commodity] || foundRecord.commodity || 'General Goods';
    const translatedPackaging =
      transMap[foundRecord.packaging] || translatePackaging(foundRecord.packaging) || 'Carton';
    const cleanMark = translateMark(foundRecord.mark) || foundRecord.mark || '';
    await ensureAiVerificationForCommodities([translatedCommodity]).catch(() => 0);
    const remarkCtx = await loadRemarkComputationContext().catch(() => ({}));

    const canonicalFoundWh = toCanonicalWarehouse(foundWh || '');
    const whAliasList = Array.from(
      new Set([
        foundWh,
        canonicalFoundWh,
        canonicalFoundWh === 'RS-21'
          ? 'GZ'
          : canonicalFoundWh === 'AS-14'
          ? 'YW'
          : canonicalFoundWh === 'KS-29'
          ? 'GZ-SEA'
          : 'YW-55',
      ])
    );

    const inStockQty = Math.max(0, Number(foundRecord.actualQuantity || 0));
    const dispatchedQty = Math.max(0, Math.round(Number(foundRecord.shipQuantity || 0)));
    const totalPortalQty = inStockQty + dispatchedQty;
    const inStockWeight = parseFloat(String(foundRecord.weight || 0)) || 0;
    const dispatchedWeight = Number(foundRecord.shipWeight || 0) || 0;
    const totalPortalWeight = inStockWeight + dispatchedWeight;
    const inStockVolume = parseFloat(String(foundRecord.volume || 0)) || 0;
    const dispatchedVolume = Number(foundRecord.shipVolume || 0) || 0;
    const totalPortalVolume = inStockVolume + dispatchedVolume;

    const candidates = await WarehouseReceipt.find({
      receipt: new RegExp(`^${cleanCode.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
      warehouse: { $in: whAliasList },
    });
    const existing =
      candidates.find((c: any) => foundRecord.id && String(c.chinaId || '') === String(foundRecord.id)) ||
      candidates.find(
        (c: any) =>
          cleanMark &&
          String(c.mainMarka || '').trim().toUpperCase() === cleanMark.trim().toUpperCase()
      ) ||
      candidates[0] ||
      null;

    if (existing) {
      const loadedQty =
        typeof existing.loadedQuantity === 'number'
          ? existing.loadedQuantity
          : parseInt(String(existing.loadedQuantity || 0), 10) || 0;
      const isKs29Single = isKs29Warehouse(canonicalFoundWh);
      const effectiveLoadedQty = isKs29Single ? Math.max(loadedQty, dispatchedQty) : loadedQty;
      const totalQty = Math.max(Number(existing.quantity || 0), totalPortalQty);
      const remainingQty = isKs29Single ? Math.max(0, totalQty - effectiveLoadedQty) : Math.max(0, totalQty - loadedQty);

      existing.quantity = totalQty;
      existing.loadedQuantity = effectiveLoadedQty;
      existing.remainingQuantity = remainingQty;
      existing.chinaReceivedQty = totalPortalQty;
      existing.chinaDeliveredQty = dispatchedQty;
      existing.chinaBalanceQty = inStockQty;
      if (loadedQty === 0) {
        existing.weight = String(Math.round(totalPortalWeight * 100) / 100);
        existing.volume = String(Math.round(totalPortalVolume * 1000) / 1000);
        existing.remainingWeight = String(Math.round(totalPortalWeight * 100) / 100);
        existing.remainingVolume = String(Math.round(totalPortalVolume * 1000) / 1000);
      }
      if (!existing.isDelivered && String(existing.status || '').toLowerCase() !== 'delivered') {
        if (remainingQty <= 0 && effectiveLoadedQty > 0) {
          existing.status = isKs29Single ? 'Loaded in Container' : 'Fully Loaded';
          existing.stockstatus = 'Dispatched';
        } else if (remainingQty > 0 && effectiveLoadedQty > 0) {
          existing.status = 'Partially Loaded';
          existing.stockstatus = 'Partially Dispatched';
        } else {
          existing.status = 'Received in Warehouse';
          existing.stockstatus = 'In Stock';
        }
      }
      existing.commodity = translatedCommodity;
      existing.chinese = foundRecord.commodity;
      existing.english = translatedCommodity;
      existing.packaging = translatedPackaging;
      if (cleanMark) existing.mainMarka = cleanMark;
      if (foundRecord.remark) {
        existing.notes = foundRecord.remark;
        existing.remarks = foundRecord.remark;
      }
      existing.chinaId = foundRecord.id;
      existing.chinaStockState = foundRecord.stockState;
      existing.lastChinaSyncAt = new Date();
      existing.isVerified = true;
      existing.verifiedAt = new Date();
      existing.hasMismatch = false;

      const comp = buildSimpleEnglishClearanceRemark(existing, {
        isLoaded: existing.status === 'Fully Loaded' || remainingQty <= 0,
        forceTodayWarehouseEvaluation: remainingQty > 0,
        receiptDate: existing.date,
        context: remarkCtx,
      });
      existing.aiClearanceSummary = comp.remark;
      existing.aiClearanceDetails = comp.details;
      existing.clearanceRiskPct = comp.riskPct;
      existing.bisRequired = comp.bisRequired;
      existing.clearanceMovementStatus = comp.movementStatus;
      existing.cargoLocationStatus = comp.cargoLocationStatus;

      existing.balanceItem = {
        name: translatedCommodity,
        ctn: remainingQty,
        cbm: inStockVolume,
        weight: inStockWeight,
      };

      await existing.save();
      if (isKs29Warehouse(canonicalFoundWh) && (foundRecord.stockState === 1 || effectiveLoadedQty > 0)) {
        const ksSingleDate =
          Number(existing.chinaStockState ?? 0) === 0
            ? getTodayIstYmd()
            : existing.chinaDispatchDate || existing.date || getTodayIstYmd();
        await syncKs29AirReceiptToLoadingList({
          receiptDoc: existing.toObject(),
          dispatchDateYmd: ksSingleDate,
          forceDeliverBeforeDec1: false,
          changedBy: 'China Warehouse Agent (Single Fetch KS-29)',
          through: '1-Click China Sync',
        }).catch(() => {});
      }

      await ChinaSyncMismatch.updateMany(
        { receipt: foundRecord.code, warehouse: { $in: whAliasList }, status: 'PENDING' },
        {
          $set: {
            status: 'RESOLVED',
            resolvedAt: new Date(),
            resolutionAction: 'ACCEPT_CHINA',
            resolutionNotes: 'Updated via 1-click receipt stock refresh from China portal',
          },
        }
      );

      try {
        await indexSingleWarehouseReceipt(existing);
      } catch {}

      syncedWarehouses.push(`${canonicalFoundWh} (${existing.stockstatus || 'Synced'}: ${remainingQty} in stock / ${effectiveLoadedQty} dispatched)`);
      if (!primaryResult) {
        primaryResult = {
          success: true,
          isNew: false,
          warehouse: canonicalFoundWh,
          message: `Receipt #${cleanCode} synced from China portal to DB.`,
          receipt: existing.toObject(),
        };
      }
    } else {
      const uploadBatchId = `SYNC-CLICK-${Date.now()}`;
      const isKs29SingleCreate = isKs29Warehouse(canonicalFoundWh);
      const initialStatus = isKs29SingleCreate
        ? (inStockQty <= 0 && dispatchedQty > 0
            ? 'Loaded in Container'
            : inStockQty > 0 && dispatchedQty > 0
            ? 'Partially Loaded'
            : 'Received in Warehouse')
        : 'Received in Warehouse';
      const initialStockStatus = isKs29SingleCreate
        ? (inStockQty <= 0 && dispatchedQty > 0
            ? 'Dispatched'
            : inStockQty > 0 && dispatchedQty > 0
            ? 'Partially Dispatched'
            : 'In Stock')
        : 'In Stock';

      const basePayload = {
        receipt: foundRecord.code,
        party: foundRecord.customerName || 'General Party',
        warehouse: canonicalFoundWh,
        warehouseEntry: foundRecord.entryCode || canonicalFoundWh,
        date: foundRecord.formattedDate || new Date().toISOString().slice(0, 10),
        quantity: totalPortalQty,
        loadedQuantity: isKs29SingleCreate ? dispatchedQty : 0,
        remainingQuantity: isKs29SingleCreate ? inStockQty : totalPortalQty,
        weight: String(Math.round(totalPortalWeight * 100) / 100),
        loadedWeight: isKs29SingleCreate ? Math.round(dispatchedWeight * 100) / 100 : 0,
        remainingWeight: isKs29SingleCreate ? Math.round(inStockWeight * 100) / 100 : Math.round(totalPortalWeight * 100) / 100,
        volume: String(Math.round(totalPortalVolume * 1000) / 1000),
        loadedVolume: isKs29SingleCreate ? Math.round(dispatchedVolume * 1000) / 1000 : 0,
        remainingVolume: isKs29SingleCreate ? Math.round(inStockVolume * 1000) / 1000 : Math.round(totalPortalVolume * 1000) / 1000,
        chinaReceivedQty: totalPortalQty,
        chinaDeliveredQty: dispatchedQty,
        chinaBalanceQty: inStockQty,
        commodity: translatedCommodity,
        chinese: foundRecord.commodity,
        english: translatedCommodity,
        packaging: translatedPackaging,
        mainMarka: cleanMark,
        subMarka: '',
        status: initialStatus,
        stockstatus: initialStockStatus,
        notes: foundRecord.remark || '',
        remarks: foundRecord.remark || '',
        phone: foundRecord.phone || '',
        isDelivered: false,
        isVerified: true,
        verifiedAt: new Date(),
        lastChinaSyncAt: new Date(),
        chinaId: foundRecord.id,
        chinaStockState: foundRecord.stockState,
        hasMismatch: false,
      };

      const comp = buildSimpleEnglishClearanceRemark(basePayload, {
        isLoaded: initialStatus === 'Loaded in Container',
        forceTodayWarehouseEvaluation: inStockQty > 0,
        receiptDate: basePayload.date,
        context: remarkCtx,
      });

      const newDoc = new WarehouseReceipt({
        ...basePayload,
        aiClearanceSummary: comp.remark,
        aiClearanceDetails: comp.details,
        clearanceRiskPct: comp.riskPct,
        bisRequired: comp.bisRequired,
        clearanceMovementStatus: comp.movementStatus,
        cargoLocationStatus: comp.cargoLocationStatus,
        aiRemarksEvaluatedAt: new Date(),
        aiRemarksEvaluatedOnce: comp.details.ruleBasis === 'loading_date',
        items: [
          {
            itemName: translatedCommodity,
            english: translatedCommodity,
            chinese: foundRecord.commodity,
            quantity: totalPortalQty,
            packaging: translatedPackaging,
            weight: basePayload.weight,
            volume: basePayload.volume,
            rate: '',
            rateUnit: 'CTN',
            cost: '',
            remarks: foundRecord.remark || '',
            mainMarka: cleanMark,
            subMarka: '',
          },
        ],
        balanceItem: {
          name: translatedCommodity,
          ctn: inStockQty,
          cbm: inStockVolume,
          weight: inStockWeight,
        },
        loadedItems: [],
        uploadBatchId,
        uploadedAt: new Date(),
      });

      await newDoc.save();
      if (isKs29Warehouse(canonicalFoundWh) && (foundRecord.stockState === 1 || dispatchedQty > 0)) {
        await syncKs29AirReceiptToLoadingList({
          receiptDoc: newDoc.toObject(),
          dispatchDateYmd: foundRecord.formattedDate || getTodayIstYmd(),
          forceDeliverBeforeDec1: false,
          changedBy: 'China Warehouse Agent (Single Fetch KS-29)',
          through: '1-Click China Sync',
        }).catch(() => {});
      }
      try {
        await indexSingleWarehouseReceipt(newDoc);
      } catch {}

      syncedWarehouses.push(`${canonicalFoundWh} (New ${initialStockStatus}: ${totalPortalQty} CTN)`);
      if (!primaryResult) {
        primaryResult = {
          success: true,
          isNew: true,
          warehouse: canonicalFoundWh,
          message: `Receipt #${cleanCode} (${canonicalFoundWh}) fetched from China portal and saved to DB (${totalPortalQty} CTN).`,
          receipt: newDoc.toObject(),
        };
      }
    }
  }

  return {
    ...(primaryResult as any),
    success: true,
    message: `Receipt #${cleanCode} refreshed from China Portal ➔ DB: ${syncedWarehouses.join(' | ')}`,
  };
}
