import { NextRequest, NextResponse } from 'next/server';
import { connectToDatabase } from '@/lib/mongodb';
import Container from '@/models/Container';
import Shipment from '@/models/Shipment';
import WarehouseReceipt from '@/models/WarehouseReceipt';
import { isOperationsHeadAuthenticated, isStaffOrAdminAuthenticated } from '@/lib/auth';
import { parseReceiptDate, getEtaBucket, formatGlobalDate } from '@/lib/dateUtils';
import { computeContainerStatus } from '@/lib/containerStatus';
import { evaluateItemCustomsRisk, FORTY_FT_SPECS } from '@/lib/customsRulesEngine';
import { resolveRowCostTag } from '@/lib/costTagLookup';
import { formatBoeClearanceRecord, runBoeClearanceTrackingAgent } from '@/lib/boeClearanceAgent';
import { hydrateDynamicPortRegistry } from '@/lib/dynamicPortRegistry';
import { runContainerTrackingAgent } from '@/lib/containerTrackingAgent';
import { encodeSundayKiteContainer } from '@/lib/sundayKiteContainer';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// Short-lived cache for full fleet container summary to eliminate repeated 2,800-item risk loops
let operationsContainersCache: { payload: any; cachedAt: number } | null = null;
const OPS_CACHE_TTL_MS = 60_000;

// 30-Minute Cooldown Guard for Operations Head Manual Agent Refresh Button
const OPS_AGENT_COOLDOWN_MS = 30 * 60 * 1000;
let lastOpsAgentRunAtMs = 0;

function calculateDaysRemaining(dateStr?: string | null): number | null {
  if (!dateStr || dateStr === 'N/A' || dateStr === 'Pending' || dateStr === '—') {
    return null;
  }
  const targetDate = parseReceiptDate(dateStr) || new Date(dateStr);
  if (!targetDate || isNaN(targetDate.getTime())) {
    return null;
  }
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  targetDate.setHours(0, 0, 0, 0);
  return Math.ceil((targetDate.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
}

export async function GET(req: NextRequest) {
  // Accessible by Operations Head, Developer, Admin, and Staff
  if (!isOperationsHeadAuthenticated(req) && !isStaffOrAdminAuthenticated(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    await connectToDatabase();
    await hydrateDynamicPortRegistry();
    const { searchParams } = new URL(req.url);
    const rawContainers = searchParams.get('containers') || searchParams.get('container')?.trim();

    // If container details requested (Single or Multiple Containers at one time)
    if (rawContainers) {
      const containerList = rawContainers
        .split(',')
        .map((c) => c.trim())
        .filter(Boolean);

      if (containerList.length > 0) {
        const upperList = containerList.map((c) => c.toUpperCase());
        const regexes = containerList.map(
          (c) => new RegExp(`^${c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i')
        );

        const [containerDocs, shipments]: [any[], any[]] = await Promise.all([
          Container.find({
            $or: [
              { container: { $in: upperList } },
              { containerNumber: { $in: upperList } },
              { container: { $in: regexes } },
              { containerNumber: { $in: regexes } },
            ],
          })
            .select('-jsonCargoData -apiCallHistory')
            .lean(),
          Shipment.find({
            $or: [
              { container: { $in: upperList } },
              { containerNumber: { $in: upperList } },
              { container: { $in: regexes } },
              { containerNumber: { $in: regexes } },
            ],
          })
            .select('receipt container containerNumber date warehouse mainMarka subMarka party english commodity chinese quantity weight volume status salesRemarks salesRemarksLockedBySalesHead clearanceRiskPct bisRequired clearanceMovementStatus cargoLocationStatus aiClearanceSummary aiClearanceDetails costTag costTagDetails partyProfileTag partyProfileDetails')
            .sort({ date: -1 })
            .lean(),
        ]);

        // Fetch warehouse receipts for matched receipt numbers
        const receiptNos = Array.from(new Set(shipments.map((s) => s.receipt).filter(Boolean)));
        const whReceipts: any[] =
          receiptNos.length > 0
            ? await WarehouseReceipt.find({ receipt: { $in: receiptNos } })
                .select('receipt date warehouse mainMarka subMarka party english commodity chinese quantity weight volume loadedQuantity remainingQuantity rate salesPerson salesRemarks salesRemarksLockedBySalesHead remarks status clearanceRiskPct bisRequired clearanceMovementStatus cargoLocationStatus aiClearanceSummary aiClearanceDetails costTag costTagDetails partyProfileTag partyProfileDetails')
                .lean()
            : [];

        const whMap = new Map<string, any>();
        whReceipts.forEach((w) => {
          if (w.receipt) whMap.set(String(w.receipt).toLowerCase().trim(), w);
        });

        const items = shipments.map((s, idx) => {
          const wh = whMap.get(String(s.receipt || '').toLowerCase().trim());
          return {
            idx: idx + 1,
            receipt: s.receipt || wh?.receipt || '—',
            date: s.date || wh?.date || '—',
            warehouse: s.warehouse || wh?.warehouse || '—',
            container: s.container || s.containerNumber || containerList[0],
            containerNumber: s.containerNumber || '',
            mainMarka: s.mainMarka || wh?.mainMarka || '',
            subMarka: s.subMarka || wh?.subMarka || '',
            party: s.party || wh?.party || '',
            commodity: s.english || s.commodity || wh?.english || wh?.commodity || wh?.chinese || '—',
            quantity: s.quantity || wh?.quantity || 0,
            loadedQuantity: wh?.loadedQuantity ?? 0,
            remainingQuantity: wh?.remainingQuantity ?? 0,
            weight: s.weight || wh?.weight || '0',
            volume: s.volume || wh?.volume || '0',
            rate: wh?.rate || '—',
            salesPerson: wh?.salesPerson || '—',
            salesRemarks: s.salesRemarks || wh?.salesRemarks || wh?.remarks || '',
            salesRemarksLockedBySalesHead: Boolean(s.salesRemarksLockedBySalesHead || wh?.salesRemarksLockedBySalesHead),
            clearanceRiskPct: s.clearanceRiskPct ?? wh?.clearanceRiskPct,
            bisRequired: s.bisRequired ?? wh?.bisRequired ?? false,
            clearanceMovementStatus: s.clearanceMovementStatus || wh?.clearanceMovementStatus || '',
            cargoLocationStatus: s.cargoLocationStatus || wh?.cargoLocationStatus || '',
            aiClearanceSummary: s.aiClearanceSummary || wh?.aiClearanceSummary || '',
            aiClearanceDetails: s.aiClearanceDetails || wh?.aiClearanceDetails || null,
            ...resolveRowCostTag({
              receipt: s.receipt || wh?.receipt,
              commodity: s.english || s.commodity || wh?.english || wh?.commodity || '',
              mainMarka: s.mainMarka || wh?.mainMarka || '',
              warehouse: s.warehouse || wh?.warehouse || '',
              date: s.date || wh?.date || '',
              weight: s.weight || wh?.weight || '',
              volume: s.volume || wh?.volume || '',
              existingCostTag: s.costTag || wh?.costTag,
              existingCostTagDetails: s.costTagDetails || wh?.costTagDetails,
              existingPartyProfileTag: s.partyProfileTag || wh?.partyProfileTag,
              existingPartyProfileDetails: s.partyProfileDetails || wh?.partyProfileDetails,
              hsnCode: (s.aiClearanceDetails || wh?.aiClearanceDetails)?.hsnCode,
            }),
            status: s.status || wh?.status || 'In Transit',
          };
        });

        return NextResponse.json({
          success: true,
          container: containerList.join(', '),
          containers: containerList,
          containerDetails: containerDocs.length === 1 ? containerDocs[0] : null,
          items,
          totalItems: items.length,
        });
      }
    }

    const forceRefresh = searchParams.get('refresh') === '1';
    if (!forceRefresh && operationsContainersCache && Date.now() - operationsContainersCache.cachedAt < OPS_CACHE_TTL_MS) {
      return NextResponse.json(operationsContainersCache.payload);
    }

    // Compute container KPIs & ML risk counts directly inside MongoDB $group to keep cold load < 2s
    const [storedContainers, distinctShipmentContainers] = await Promise.all([
      Container.find({})
        .select('-jsonCargoData -apiCallHistory')
        .sort({ container: 1 })
        .lean(),
      Shipment.aggregate([
        {
          $match: {
            container: { $exists: true, $nin: ['', 'Default', null] },
          },
        },
        {
          $addFields: {
            qtyNum: { $convert: { input: '$quantity', to: 'double', onError: 0, onNull: 0 } },
            wtNum: { $convert: { input: '$weight', to: 'double', onError: 0, onNull: 0 } },
            volNum: { $convert: { input: '$volume', to: 'double', onError: 0, onNull: 0 } },
            riskNum: { $ifNull: ['$clearanceRiskPct', -1] },
          },
        },
        {
          $group: {
            _id: '$container',
            cartons: { $sum: '$qtyNum' },
            weight: { $sum: '$wtNum' },
            volume: { $sum: '$volNum' },
            totalItems: { $sum: 1 },
            scoredItemsCount: { $sum: { $cond: [{ $gte: ['$riskNum', 0] }, 1, 0] } },
            riskScoreSum: { $sum: { $cond: [{ $gte: ['$riskNum', 0] }, '$riskNum', 0] } },
            veryRiskyCount: { $sum: { $cond: [{ $gte: ['$riskNum', 75] }, 1, 0] } },
            riskyCount: { $sum: { $cond: [{ $and: [{ $gte: ['$riskNum', 55] }, { $lt: ['$riskNum', 75] }] }, 1, 0] } },
            moderateCount: { $sum: { $cond: [{ $and: [{ $gte: ['$riskNum', 29] }, { $lt: ['$riskNum', 55] }] }, 1, 0] } },
            safeCount: { $sum: { $cond: [{ $and: [{ $gte: ['$riskNum', 0] }, { $lt: ['$riskNum', 29] }] }, 1, 0] } },
            bisRequiredCount: { $sum: { $cond: [{ $eq: ['$bisRequired', true] }, 1, 0] } },
            missingRiskItems: {
              $push: {
                $cond: [
                  { $lt: ['$riskNum', 0] },
                  {
                    quantity: '$quantity',
                    weight: '$weight',
                    volume: '$volume',
                    commodity: '$commodity',
                    english: '$english',
                    warehouse: '$warehouse',
                    type: '$type',
                    isLabblerGoods: '$isLabblerGoods',
                  },
                  '$$REMOVE',
                ],
              },
            },
            shippedFrom: { $first: '$shippedFrom' },
            shippedTo: { $first: '$shippedTo' },
            currentLocation: { $first: '$currentLocation' },
            startDate: { $first: '$startDate' },
            destinationDate: { $first: '$destinationDate' },
            eta: { $first: '$eta' },
            rawEta: { $first: '$rawEta' },
            status: { $first: '$status' },
            vesselName: { $first: '$vesselName' },
            voyageNumber: { $first: '$voyageNumber' },
            containerRemarks: { $first: '$containerRemarks' },
            shipmentCount: { $sum: 1 },
          },
        },
        { $sort: { _id: 1 } },
      ]),
    ]);

    const containerMap = new Map<string, any>();
    for (const c of storedContainers as any[]) {
      containerMap.set(c.container.toUpperCase(), c);
    }

    for (const sc of distinctShipmentContainers) {
      let cartons = Math.round(Number(sc.cartons || 0));
      let weight = Number(sc.weight || 0);
      let volume = Number(sc.volume || 0);
      const totalItems = Number(sc.totalItems || 0);
      let safeCount = Number(sc.safeCount || 0);
      let moderateCount = Number(sc.moderateCount || 0);
      let riskyCount = Number(sc.riskyCount || 0);
      let veryRiskyCount = Number(sc.veryRiskyCount || 0);
      let bisRequiredCount = Number(sc.bisRequiredCount || 0);
      let riskScoreSum = Number(sc.riskScoreSum || 0);

      if (Array.isArray(sc.missingRiskItems) && sc.missingRiskItems.length > 0) {
        for (const it of sc.missingRiskItems) {
          if (!it) continue;
          const q = parseInt(String(it.quantity || 0).replace(/[^\d]/g, ''), 10) || 0;
          const w = parseFloat(String(it.weight || 0).replace(/[^\d.]/g, '')) || 0;
          const v = parseFloat(String(it.volume || 0).replace(/[^\d.]/g, '')) || 0;
          const ev = evaluateItemCustomsRisk({
            commodity: it.commodity,
            english: it.english,
            warehouse: it.warehouse,
            type: it.type,
            isLabblerGoods: Boolean(it.isLabblerGoods),
            quantity: q,
            weight: w,
            volume: v,
          });
          const scoreNum = ev.riskScore;
          riskScoreSum += scoreNum;
          if (scoreNum >= 75) veryRiskyCount += 1;
          else if (scoreNum >= 55) riskyCount += 1;
          else if (scoreNum >= 29) moderateCount += 1;
          else safeCount += 1;
          if (
            ev.itemCategory.endsWith('_BIS') ||
            ev.itemCategory === 'BATTERY_POWER' ||
            /\bBIS\b|QCO|IS-\d+/i.test(ev.indiaCustomsRule)
          ) {
            bisRequiredCount += 1;
          }
        }
      }
      const key = String(sc._id).toUpperCase().trim();
      const roundedWeight = Math.round(weight * 100) / 100;
      const roundedVolume = Math.round(volume * 1000) / 1000;

      const unsafeCount = totalItems - safeCount;
      const toPct = (n: number, d: number) => (d > 0 ? Math.round((n / d) * 1000) / 10 : 0);
      const cbmUsedPct = Math.round((roundedVolume / FORTY_FT_SPECS.targetCbm) * 1000) / 10;
      const cbmUnderutilizedPct = Math.round(Math.max(0, 100 - cbmUsedPct) * 10) / 10;
      const weightUsedPct = Math.round((roundedWeight / FORTY_FT_SPECS.recommendedMaxPayloadKg) * 1000) / 10;
      const weightUnderutilizedPct = Math.round(Math.max(0, 100 - weightUsedPct) * 10) / 10;
      const overallUtilizationPct =
        Math.round(((Math.min(100, cbmUsedPct) + Math.min(100, weightUsedPct)) / 2) * 10) / 10;
      const overallUnderutilizedPct = Math.round(Math.max(0, 100 - overallUtilizationPct) * 10) / 10;

      const itemRiskAndUtil = {
        totalItems,
        avgRiskScore: totalItems > 0 ? Math.round((riskScoreSum / totalItems) * 10) / 10 : 0,
        safeCount,
        safePct: toPct(safeCount, totalItems),
        unsafeCount,
        unsafePct: toPct(unsafeCount, totalItems),
        moderateCount,
        moderatePct: toPct(moderateCount, totalItems),
        riskyCount,
        riskyPct: toPct(riskyCount, totalItems),
        veryRiskyCount,
        veryRiskyPct: toPct(veryRiskyCount, totalItems),
        bisRequiredCount,
        bisRequiredPct: toPct(bisRequiredCount, totalItems),
        targetCbm: FORTY_FT_SPECS.targetCbm,
        targetWeightKg: FORTY_FT_SPECS.recommendedMaxPayloadKg,
        cbmUsedPct,
        cbmUnderutilizedPct,
        underutilizedCbm: Math.round(Math.max(0, FORTY_FT_SPECS.targetCbm - roundedVolume) * 100) / 100,
        weightUsedPct,
        weightUnderutilizedPct,
        underutilizedWeightKg: Math.round(Math.max(0, FORTY_FT_SPECS.recommendedMaxPayloadKg - roundedWeight)),
        overallUtilizationPct,
        overallUnderutilizedPct,
      };

      if (!containerMap.has(key)) {
        containerMap.set(key, {
          container: sc._id,
          shippedFrom: sc.shippedFrom || 'Ningbo / Shanghai, China',
          shippedTo: sc.shippedTo || 'Nhava Sheva / Mundra, India',
          currentLocation: sc.currentLocation || sc.status || 'In Transit',
          startDate: sc.startDate || '',
          destinationDate: sc.destinationDate || sc.eta || '',
          eta: sc.eta || 'N/A',
          rawEta: sc.rawEta || '',
          status: sc.status || 'In Transit',
          vesselName: sc.vesselName || '',
          voyageNumber: sc.voyageNumber || '',
          shipmentCount: sc.shipmentCount || 0,
          totalCartons: cartons,
          totalWeight: roundedWeight,
          totalVolume: roundedVolume,
          itemRiskAndUtil,
          remarks: sc.containerRemarks || [],
        });
      } else {
        const existing = containerMap.get(key);
        existing.totalCartons = cartons;
        existing.totalWeight = roundedWeight;
        existing.totalVolume = roundedVolume;
        existing.itemRiskAndUtil = itemRiskAndUtil;
        existing.shipmentCount = sc.shipmentCount || existing.shipmentCount || 0;
        if (!existing.rawEta && sc.rawEta) existing.rawEta = sc.rawEta;
        if ((!existing.remarks || existing.remarks.length === 0) && sc.containerRemarks) {
          existing.remarks = sc.containerRemarks;
        }
      }
    }

    const containers = Array.from(containerMap.values()).map((c) => {
      const boeDetails = formatBoeClearanceRecord(c);

      const rawPortDate =
        boeDetails.portDate ||
        ((c.rawEta && c.rawEta !== 'N/A' && c.rawEta !== 'Pending' && c.rawEta !== '—')
          ? c.rawEta
          : (c.portDate || ''));
      const portDate = rawPortDate ? (formatGlobalDate(rawPortDate) || rawPortDate) : '—';

      const resolvedDestYmd =
        boeDetails.destinationDate ||
        (c.destinationDate && c.destinationDate !== 'Pending' && c.destinationDate !== 'N/A' && c.destinationDate !== '—'
          ? c.destinationDate
          : '');

      // ETA must reflect the true customs clearance ETA (boeDetails.mlPostRailEta / c.eta)
      const effectiveEta =
        (c.eta && c.eta !== 'Pending' && c.eta !== 'N/A' && c.eta !== '—' && (!boeDetails.mlPostRailEta || c.eta === boeDetails.mlPostRailEta))
          ? c.eta
          : boeDetails.mlPostRailEta && boeDetails.mlPostRailEta !== 'Pending'
          ? boeDetails.mlPostRailEta
          : (c.eta && c.eta !== 'Pending' && c.eta !== 'N/A' && c.eta !== '—')
          ? c.eta
          : resolvedDestYmd;
      const etaDisplay = effectiveEta
        ? (formatGlobalDate(effectiveEta) || effectiveEta)
        : (rawPortDate ? (formatGlobalDate(rawPortDate) || rawPortDate) : 'Pending');

      const destinationDateDisplay = resolvedDestYmd
        ? (formatGlobalDate(resolvedDestYmd) || resolvedDestYmd)
        : '';

      const isDelivered = Boolean(
        c.isDelivered ||
        (c.deliveryDate && c.deliveryDate.trim() && c.deliveryDate !== '—' && c.deliveryDate !== 'N/A') ||
        (c.status && c.status.toLowerCase().trim() === 'delivered')
      );

      const daysRemaining = calculateDaysRemaining(effectiveEta || c.rawEta || '');
      const etaBucket = getEtaBucket(daysRemaining, isDelivered);

      // Total Taking Time (Days from Actual Loading Date to ETA Date)
      const resolvedLoadDate =
        boeDetails.loadingDate ||
        (c.loadingDate && c.loadingDate !== '—' && !/pending|n\/a/i.test(c.loadingDate)
          ? c.loadingDate
          : c.startDate && c.startDate !== '—' && !/pending|n\/a/i.test(c.startDate)
          ? c.startDate
          : '');
      const rawLoadStr = resolvedLoadDate;
      const rawEtaForTaking = effectiveEta || c.rawEta || '';
      let totalTakingDays: number | null = null;
      let elapsedDays: number | null = null;
      const nowObj = new Date();
      const todayUtc = Date.UTC(nowObj.getUTCFullYear(), nowObj.getUTCMonth(), nowObj.getUTCDate());
      const delDt = c.deliveryDate && !/pending|n\/a|—/i.test(c.deliveryDate) ? parseReceiptDate(c.deliveryDate) : null;

      if (rawLoadStr) {
        const loadDt = parseReceiptDate(rawLoadStr);
        if (loadDt) {
          const loadUtc = Date.UTC(loadDt.getUTCFullYear(), loadDt.getUTCMonth(), loadDt.getUTCDate());
          const endUtcForElapsed =
            isDelivered && delDt
              ? Date.UTC(delDt.getUTCFullYear(), delDt.getUTCMonth(), delDt.getUTCDate())
              : todayUtc;
          elapsedDays = Math.max(0, Math.round((endUtcForElapsed - loadUtc) / 86400000));

          if (rawEtaForTaking) {
            const etaDt = parseReceiptDate(rawEtaForTaking);
            if (etaDt) {
              const etaUtc = Date.UTC(etaDt.getUTCFullYear(), etaDt.getUTCMonth(), etaDt.getUTCDate());
              totalTakingDays = Math.round((etaUtc - loadUtc) / 86400000);
            }
          }
        }
      }

      // Extract Chronological Remarks: Distinguish between Actual Past Events and Future Predicted Events
      // Filter out non-milestone admin notes / junk remarks (e.g. Parul notes, B/L update notices)
      const isAuthenticMilestone = (r: any) => {
        const text = typeof r === 'string' ? r : (r?.remarks || '');
        const createdBy = typeof r === 'object' ? (r?.createdBy || '') : '';
        const junkRegex = /parul|bill\s*number|bl\s*number|eta\s*update\s*by|^\[Tracking Agent Auto-Update\]/i;
        return !junkRegex.test(text) && !junkRegex.test(createdBy);
      };

      const rawRemarks = Array.isArray(c.remarks) ? c.remarks : [];
      const remarksList = rawRemarks.filter(isAuthenticMilestone);
      const endOfToday = new Date();
      endOfToday.setHours(23, 59, 59, 999);
      const cutoffTime = endOfToday.getTime();
      
      const parseDateSafe = (dStr?: string) => {
        if (!dStr) return null;
        const d = new Date(dStr);
        return isNaN(d.getTime()) ? null : d.getTime();
      };

      // Chronologically sort remarks ascending
      const sortedRemarks = [...remarksList].sort((a: any, b: any) => {
        const ta = parseDateSafe(a.date || a.createdAt) || 0;
        const tb = parseDateSafe(b.date || b.createdAt) || 0;
        return ta - tb;
      });

      // Past/Actual remarks (date <= today)
      const pastRemarks = sortedRemarks.filter((r: any) => {
        const t = parseDateSafe(r.date || r.createdAt);
        return t === null || t <= cutoffTime;
      });

      // Future/Predicted remarks (date > today)
      const futureRemarks = sortedRemarks.filter((r: any) => {
        const t = parseDateSafe(r.date || r.createdAt);
        return t !== null && t > cutoffTime;
      });

      // Latest actual remark is the most recent past verified remark
      const latestActualRemark = pastRemarks.length > 0 ? pastRemarks[pastRemarks.length - 1] : null;
      // Next predicted remark is the earliest upcoming future remark
      const nextPredictedRemark = futureRemarks.length > 0 ? futureRemarks[0] : null;

      // Fallback latestRemark for backward compatibility
      const latestRemark = latestActualRemark || (remarksList.length > 0 ? remarksList[remarksList.length - 1] : null);

      // Automated Container Lifecycle Status:
      // 1. Delivered -> 'Delivered'
      // 2. Loaded without actual containerNumber -> 'Pending'
      // 3. Having actual containerNumber -> 'In Transit'
      // 4. Arrived at final destination today -> 'Arrived'
      // 5. Arrived at final destination after day one -> 'Processing for Clearance'
      const statusResult = computeContainerStatus({
        container: c.container,
        containerNumber: c.containerNumber,
        isDelivered,
        deliveryDate: c.deliveryDate,
        status: c.status,
        destinationDate: resolvedDestYmd || c.destinationDate,
        eta: effectiveEta,
        rawEta: rawPortDate || c.rawEta,
        portDate: rawPortDate || c.portDate,
        shippedTo: c.shippedTo,
        remarks: rawRemarks,
      });
      const computedStatus = statusResult.status;

      return {
        container: c.container,
        codingContainer: encodeSundayKiteContainer(c.container),
        containerNumber: c.containerNumber || '—',
        boeDetails,
        blNumber: c.blNumber || boeDetails.blNumber || '—',
        shippingLine: c.shippingLine || 'MSC',
        status: computedStatus,
        portName: c.shippedTo || c.shippedFrom || 'Nhava Sheva / Mundra, India',
        shippedFrom: c.shippedFrom || 'China Port',
        shippedTo: c.shippedTo || 'India Port',
        destination: c.shippedTo || 'Nhava Sheva / Mundra, India',
        portDate: portDate,
        rawPortDate: rawPortDate || '',
        destinationDate: destinationDateDisplay,
        rawDestinationDate: resolvedDestYmd || c.destinationDate || '',
        eta: etaDisplay,
        rawEta: c.rawEta || '',
        loadingDate: resolvedLoadDate || '—',
        chinaClearanceDate: boeDetails.chinaClearanceDate || resolvedLoadDate || '—',
        totalTakingDays,
        elapsedDays,
        deliveryDate: c.deliveryDate || '',
        isDelivered,
        daysRemaining,
        etaBucket,
        latestActualRemark: latestActualRemark ? {
          date: latestActualRemark.date || '',
          remarks: latestActualRemark.remarks || '',
          createdBy: latestActualRemark.createdBy || 'Admin',
          createdAt: latestActualRemark.createdAt || null
        } : null,
        nextPredictedRemark: nextPredictedRemark ? {
          date: nextPredictedRemark.date || '',
          remarks: nextPredictedRemark.remarks || '',
          createdBy: nextPredictedRemark.createdBy || 'Agent (Predicted)',
          createdAt: nextPredictedRemark.createdAt || null
        } : null,
        latestRemark: latestRemark ? {
          date: latestRemark.date || '',
          remarks: latestRemark.remarks || '',
          createdBy: latestRemark.createdBy || 'Admin',
          createdAt: latestRemark.createdAt || null
        } : null,
        remarks: remarksList.map((r: any) => ({
          date: r.date || '',
          remarks: r.remarks || '',
          createdBy: r.createdBy || 'Admin',
          createdAt: r.createdAt || null
        })),
        totalCartons: c.totalCartons || c.totalQuantity || 0,
        totalVolume: c.totalVolume || '0',
        totalWeight: c.totalWeight || '0',
        itemRiskAndUtil: c.itemRiskAndUtil || {
          totalItems: 0,
          avgRiskScore: 0,
          safeCount: 0,
          safePct: 0,
          unsafeCount: 0,
          unsafePct: 0,
          moderateCount: 0,
          moderatePct: 0,
          riskyCount: 0,
          riskyPct: 0,
          veryRiskyCount: 0,
          veryRiskyPct: 0,
          bisRequiredCount: 0,
          bisRequiredPct: 0,
          targetCbm: FORTY_FT_SPECS.targetCbm,
          targetWeightKg: FORTY_FT_SPECS.recommendedMaxPayloadKg,
          cbmUsedPct: 0,
          cbmUnderutilizedPct: 100,
          underutilizedCbm: FORTY_FT_SPECS.targetCbm,
          weightUsedPct: 0,
          weightUnderutilizedPct: 100,
          underutilizedWeightKg: FORTY_FT_SPECS.recommendedMaxPayloadKg,
          overallUtilizationPct: 0,
          overallUnderutilizedPct: 100,
        },
        shipmentCount: c.shipmentCount || 0,
        vesselName: c.vesselName || '',
        voyageNumber: c.voyageNumber || '',
        warehouse: c.warehouse || 'China Warehouse'
      };
    });

    // Sort alphabetically by container name
    containers.sort((a, b) => a.container.localeCompare(b.container, undefined, { numeric: true }));

    const responsePayload = {
      success: true,
      count: containers.length,
      containers,
      agentCooldownUntilMs: lastOpsAgentRunAtMs > 0 ? lastOpsAgentRunAtMs + OPS_AGENT_COOLDOWN_MS : 0,
    };
    operationsContainersCache = { payload: responsePayload, cachedAt: Date.now() };
    return NextResponse.json(responsePayload);
  } catch (error: any) {
    console.error('Error fetching operations containers:', error);
    return NextResponse.json({ error: error?.message || 'Server error' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  if (!isOperationsHeadAuthenticated(req) && !isStaffOrAdminAuthenticated(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    await connectToDatabase();
    await hydrateDynamicPortRegistry();
    const nowMs = Date.now();
    const cooldownUntilMs = lastOpsAgentRunAtMs + OPS_AGENT_COOLDOWN_MS;
    if (lastOpsAgentRunAtMs > 0 && nowMs < cooldownUntilMs) {
      const remainingSeconds = Math.ceil((cooldownUntilMs - nowMs) / 1000);
      return NextResponse.json(
        {
          success: false,
          cooldownActive: true,
          cooldownUntilMs,
          remainingSeconds,
          error: `Agent cooldown active — please wait ${Math.ceil(remainingSeconds / 60)} min before running again.`,
        },
        { status: 429 }
      );
    }

    lastOpsAgentRunAtMs = nowMs;
    const [trackRes, boeRes] = await Promise.all([
      runContainerTrackingAgent({ forceRun: true, source: 'operations_head_manual_refresh' }),
      runBoeClearanceTrackingAgent({ updatedBy: 'Operations Head (Live Agent)' }),
    ]);
    operationsContainersCache = null;

    return NextResponse.json({
      success: true,
      trackedContainers: trackRes.totalTracked,
      boeTracked: boeRes.trackedCount,
      boeUpdated: boeRes.updatedCount,
      cooldownUntilMs: lastOpsAgentRunAtMs + OPS_AGENT_COOLDOWN_MS,
    });
  } catch (error: any) {
    console.error('Operations live agent refresh error:', error);
    return NextResponse.json({ error: error?.message || 'Agent refresh failed' }, { status: 500 });
  }
}
