import { NextRequest, NextResponse } from 'next/server';
import { connectToDatabase } from '@/lib/mongodb';
import WarehouseReceipt from '@/models/WarehouseReceipt';
import Shipment from '@/models/Shipment';
import Container from '@/models/Container';
import DailyTask from '@/models/DailyTask';
import SalesMessage from '@/models/SalesMessage';
import { isSalesPersonOrHeadAuthenticated, isOperationsHeadAuthenticated, getAuthenticatedUser } from '@/lib/auth';
import { recordEditLog } from '@/lib/auditLog';
import {
  backfillAllSalesClearanceRemarks,
  buildSimpleEnglishClearanceRemark,
  loadRemarkComputationContext,
  recordSalesHeadRemarkMlFeedback,
} from '@/lib/salesClearanceRemarkEngine';
import { fetchAndStoreTradeNews } from '@/lib/tradeNewsService';
import { syncRecentChinaUpdatesIfStale } from '@/lib/chinaSyncEngine';
import { resolveRowCostTag } from '@/lib/costTagLookup';
import { getAsOnTodayCostContext, validateSalesRateAgainstTodayCost } from '@/lib/salesRateCostMlModel';
import { ensureWarehouseEntryDbPriorsLoaded, evaluateWarehouseEntryAnomaly } from '@/lib/warehouseEntryMlModel';
import { enqueuePartyRateNotifications } from '@/lib/whatsappVectorMlModel';
import { evaluateCopyItemMl, learnCopyItemMlPriors } from '@/lib/copyItemMlAndAlerts';
import { bumpAppCacheVersion } from '@/lib/redis';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// GET: Fetch sales records on-demand with multi-select (NO EAGER LOADING)
export async function GET(req: NextRequest) {
  if (!isSalesPersonOrHeadAuthenticated(req) && !isOperationsHeadAuthenticated(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const currentUser = getAuthenticatedUser(req);
  const isSalesPersonOnly = currentUser.role === 'sales_person';

  try {
    await connectToDatabase();
    const [, copyPriors] = await Promise.all([
      ensureWarehouseEntryDbPriorsLoaded(),
      learnCopyItemMlPriors().catch(() => null),
    ]);
    const { searchParams } = new URL(req.url);
    const mode = searchParams.get('mode') || 'warehouse_date'; // 'warehouse_date' | 'container' | 'marka'

    // Multi-select query params (comma-separated or single)
    const rawWarehouses = searchParams.get('warehouses') || searchParams.get('warehouse');
    const rawDates = searchParams.get('dates') || searchParams.get('date');
    const rawContainers = searchParams.get('containers') || searchParams.get('container');
    const markaSearch = searchParams.get('marka')?.trim();
    const salesPersonFilter = searchParams.get('salesPerson')?.trim();

    const warehouseList = rawWarehouses
      ? rawWarehouses.split(',').map((w) => w.trim()).filter(Boolean)
      : [];
    const dateList = rawDates
      ? rawDates.split(',').map((d) => d.trim()).filter(Boolean)
      : [];
    const containerList = rawContainers
      ? rawContainers.split(',').map((c) => c.trim()).filter(Boolean)
      : [];

    // STRICT RULE: NO PRELOADING
    if (
      mode === 'warehouse_date' &&
      (warehouseList.length === 0 || dateList.length === 0)
    ) {
      return NextResponse.json({
        success: true,
        receipts: [],
        total: 0,
        message: 'No data preloaded. Please select Warehouse(s) and Date(s) to load receipts.',
      });
    }

    if (mode === 'container' && containerList.length === 0) {
      return NextResponse.json({
        success: true,
        receipts: [],
        total: 0,
        message: 'No data preloaded. Please select Container(s) / Loading Plan(s) to load cargo items.',
      });
    }

    if (mode === 'marka' && !markaSearch) {
      return NextResponse.json({
        success: true,
        receipts: [],
        total: 0,
        message: 'No data preloaded. Please type Marka to search.',
      });
    }

    let rawReceipts: any[] = [];
    let containerInfoMap: Map<string, { container: string; containerNumber?: string; loadingDate?: string; eta?: string }> = new Map();
    const remarkContext = await loadRemarkComputationContext();
    const autoSaveWhOps: any[] = [];
    const autoSaveShOps: any[] = [];
    const nowAuto = new Date();

    if (mode === 'container') {
      // 1. Multi-container lookup
      const containerRegexes = containerList.map(
        (c) => new RegExp(`^${c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i')
      );

      const shipments = await Shipment.find({
        $or: [
          { container: { $in: containerRegexes } },
          { containerNumber: { $in: containerRegexes } },
        ],
      })
        .select('-jsonCargoData -containerRemarks')
        .lean();

      const receiptNumbers = shipments.map((s: any) => s.receipt).filter(Boolean);
      const [whReceipts, containerDocs] = await Promise.all([
        WarehouseReceipt.find({
          receipt: { $in: receiptNumbers },
        })
          .select('-items -goodsItems -loadedItems')
          .lean(),
        Container.find({
          $or: [
            { container: { $in: containerRegexes } },
            { containerNumber: { $in: containerRegexes } },
          ],
        })
          .select('container containerNumber loadingDate destinationDate eta status isDelivered deliveryDate')
          .lean(),
      ]);

      const whMap = new Map<string, any>();
      whReceipts.forEach((r: any) => whMap.set(r.receipt, r));

      const cDocMap = new Map<string, any>();
      containerDocs.forEach((cd: any) => {
        if (cd.container) cDocMap.set(cd.container.toLowerCase(), cd);
        if (cd.containerNumber) cDocMap.set(cd.containerNumber.toLowerCase(), cd);
      });

      const todayCostCtx = await getAsOnTodayCostContext();

      rawReceipts = shipments.map((s: any) => {
        const wh = whMap.get(s.receipt) || {};
        const cDoc = cDocMap.get((s.container || '').toLowerCase()) || cDocMap.get((s.containerNumber || '').toLowerCase());
        const resolvedLoadingDate = s.loadingDate || (cDoc ? cDoc.loadingDate : '') || s.startDate || '';
        const resolvedDelivered = Boolean(
          s.isDelivered ||
            /^delivered$/i.test(String(s.status || '')) ||
            wh.isDelivered ||
            /^delivered$/i.test(String(wh.status || '')) ||
            cDoc?.isDelivered ||
            /^delivered$/i.test(String(cDoc?.status || ''))
        );
        const existingRemark = s.salesRemarks || wh.salesRemarks || '';
        const isLockedBySalesHead =
          Boolean(s.salesRemarksLockedBySalesHead || wh.salesRemarksLockedBySalesHead) ||
          Boolean(
            existingRemark &&
              (s.salesRemarksUpdatedBy || wh.salesRemarksUpdatedBy) &&
              (s.salesRemarksUpdatedBy || wh.salesRemarksUpdatedBy) !== 'auto_ml_customs' &&
              !String(existingRemark).startsWith('Risk:')
          );
        const manualSalesRemark = isLockedBySalesHead
          ? existingRemark
          : existingRemark && (s.salesRemarksUpdatedBy || wh.salesRemarksUpdatedBy) !== 'auto_ml_customs' && !String(existingRemark).startsWith('Risk:')
          ? existingRemark
          : '';

        const needsLoadingDateRefresh =
          !s.aiClearanceSummary ||
          !s.aiClearanceDetails ||
          !s.aiRemarksEvaluatedOnce ||
          s.aiClearanceDetails.ruleBasis !== 'loading_date' ||
          (resolvedLoadingDate && s.aiClearanceDetails.referenceDate !== resolvedLoadingDate);

        const comp = !needsLoadingDateRefresh
          ? null
          : buildSimpleEnglishClearanceRemark(
                {
                  ...wh,
                  ...s,
                  commodity: s.english || s.commodity || wh.english || wh.commodity || '',
                },
                {
                  isLoaded: true,
                  loadingDate: resolvedLoadingDate,
                  receiptDate: s.date || wh.date || '',
                  containerName: s.container || cDoc?.container || '',
                  containerStatus: cDoc?.status || s.status || '',
                  isDelivered: resolvedDelivered,
                  deliveryDate: s.deliveryDate || wh.deliveryDate || cDoc?.deliveryDate || '',
                  eta: (cDoc && (cDoc.eta || cDoc.destinationDate)) || s.eta || s.destinationDate || '',
                  context: remarkContext,
                }
              );

        const finalAiSummary = comp ? comp.remark : (s.aiClearanceSummary || wh.aiClearanceSummary || '');
        const finalAiDetails = comp ? comp.details : (s.aiClearanceDetails || wh.aiClearanceDetails || null);
        const finalRiskPct = comp ? comp.riskPct : (Number(s.clearanceRiskPct ?? wh.clearanceRiskPct ?? 0) || undefined);
        const finalBisRequired: boolean = comp ? comp.bisRequired : Boolean(s.bisRequired ?? wh.bisRequired ?? /BIS Required/i.test(finalAiSummary));
        const finalMovementStatus: string = comp
          ? comp.movementStatus
          : (s.clearanceMovementStatus || wh.clearanceMovementStatus || 'Movement Allowed');
        const finalLocationStatus: string = comp
          ? comp.cargoLocationStatus
          : (resolvedDelivered ? 'Goods Delivered' : s.cargoLocationStatus || (s.container || cDoc?.container ? 'In Container (Not Delivered)' : 'In Warehouse'));

        const needsCleanSalesRemark =
          !isLockedBySalesHead &&
          Boolean(s.salesRemarks) &&
          (s.salesRemarksUpdatedBy === 'auto_ml_customs' || String(s.salesRemarks).startsWith('Risk:'));

        if (comp || needsCleanSalesRemark) {
          const shSet: Record<string, any> = {
            aiClearanceSummary: finalAiSummary,
            aiClearanceDetails: finalAiDetails,
            clearanceRiskPct: finalRiskPct,
            bisRequired: finalBisRequired,
            clearanceMovementStatus: finalMovementStatus,
            cargoLocationStatus: finalLocationStatus,
            aiRemarksEvaluatedAt: nowAuto,
            aiRemarksEvaluatedOnce: true,
          };
          if (needsCleanSalesRemark) {
            shSet.salesRemarks = '';
            shSet.salesRemarksUpdatedBy = '';
          }
          autoSaveShOps.push({
            updateOne: {
              filter: { _id: s._id },
              update: { $set: shSet },
            },
          });
        }

        const shRateDisplay = (s as any)['Overall / Receipt Freight Rate'] || s.salesRate || s.rate || (wh as any)['Overall / Receipt Freight Rate'] || wh.salesRate || wh.rate || '';
        const existingShColor = s.rateCostColor || wh.rateCostColor || '';
        const needsShRateVal = Boolean(shRateDisplay && !existingShColor);
        const liveShRateVal = needsShRateVal
          ? validateSalesRateAgainstTodayCost({
              rateText: shRateDisplay,
              receipt: s.receipt,
              commodity: s.english || s.commodity || wh.english || wh.commodity || '',
              mainMarka: s.mainMarka || wh.mainMarka || '',
              warehouse: s.warehouse || wh.warehouse || '',
              date: s.date || wh.date || '',
              weight: s.weight || wh.weight || '',
              volume: s.volume || wh.volume || '',
              existingCostTagDetails: s.costTagDetails || wh.costTagDetails,
              hsnCode: finalAiDetails?.hsnCode,
              todayCtx: todayCostCtx,
            })
          : null;

        if (liveShRateVal && liveShRateVal.rateCostColor) {
          autoSaveShOps.push({
            updateOne: {
              filter: { _id: s._id },
              update: { $set: { ...liveShRateVal, rateValidatedAt: nowAuto } },
            },
          });
        }

        const warehouseEntryAnomaly = evaluateWarehouseEntryAnomaly({
          english: s.english || wh.english,
          commodity: s.commodity || wh.commodity,
          weight: s.weight || wh.weight,
          volume: s.volume || wh.volume,
          quantity: s.quantity || wh.quantity,
          hsnCode: finalAiDetails?.hsnCode,
        });

        return {
          _id: s._id,
          receipt: s.receipt,
          date: s.date || wh.date || '',
          warehouse: s.warehouse || wh.warehouse || '',
          container: s.container || (cDoc ? cDoc.container : ''),
          containerNumber: s.containerNumber || (cDoc ? cDoc.containerNumber : ''),
          loadingDate: resolvedLoadingDate,
          eta: (cDoc && (cDoc.eta || cDoc.destinationDate)) || s.eta || s.destinationDate || '',
          mainMarka: s.mainMarka || wh.mainMarka || '',
          subMarka: s.subMarka || wh.subMarka || '',
          commodity: s.english || s.commodity || wh.english || wh.commodity || '',
          chinese: s.chinese || wh.chinese || '',
          volume: s.volume || wh.volume || '',
          weight: s.weight || wh.weight || '',
          quantity: s.quantity || wh.quantity || 0,
          rate: shRateDisplay,
          salesPerson: s.salesPerson || wh.salesPerson || '',
          salesPersonUsername: s.salesPersonUsername || wh.salesPersonUsername || '',
          salesRemarks: manualSalesRemark,
          salesRemarksUpdatedBy: isLockedBySalesHead ? (s.salesRemarksUpdatedBy || wh.salesRemarksUpdatedBy || '') : '',
          salesRemarksLockedBySalesHead: isLockedBySalesHead,
          rateCostColor: liveShRateVal?.rateCostColor || existingShColor,
          rateCostStatus: liveShRateVal?.rateCostStatus || s.rateCostStatus || wh.rateCostStatus || '',
          rateCostUnit: liveShRateVal?.rateCostUnit || s.rateCostUnit || wh.rateCostUnit || '',
          rateEnteredVal: liveShRateVal?.rateEnteredVal ?? s.rateEnteredVal ?? wh.rateEnteredVal ?? 0,
          rateEstimatedCostVal: liveShRateVal?.rateEstimatedCostVal ?? s.rateEstimatedCostVal ?? wh.rateEstimatedCostVal ?? 0,
          rateDiffPct: liveShRateVal?.rateDiffPct ?? s.rateDiffPct ?? wh.rateDiffPct ?? 0,
          rateCostAsOfDate: liveShRateVal?.rateCostAsOfDate || s.rateCostAsOfDate || wh.rateCostAsOfDate || '',
          rateCostTag: liveShRateVal?.rateCostTag || s.rateCostTag || wh.rateCostTag || '',
          rateCostReason: liveShRateVal?.rateCostReason || s.rateCostReason || wh.rateCostReason || '',
          rateMinHistVal: liveShRateVal?.rateMinHistVal ?? s.rateMinHistVal ?? wh.rateMinHistVal ?? 0,
          rateAvgHistVal: liveShRateVal?.rateAvgHistVal ?? s.rateAvgHistVal ?? wh.rateAvgHistVal ?? 0,
          rateMaxHistVal: liveShRateVal?.rateMaxHistVal ?? s.rateMaxHistVal ?? wh.rateMaxHistVal ?? 0,
          rateValidatedAt: liveShRateVal ? nowAuto : (s.rateValidatedAt || wh.rateValidatedAt || null),
          warehouseEntryAnomaly,
          aiClearanceSummary: finalAiSummary,
          aiClearanceDetails: finalAiDetails,
          clearanceRiskPct: finalRiskPct,
          bisRequired: finalBisRequired,
          clearanceMovementStatus: finalMovementStatus,
          cargoLocationStatus: finalLocationStatus,
          salesStatus: s.salesStatus || wh.salesStatus || 'Normal',
          holdReason: s.holdReason || wh.holdReason || '',
          loadingHold: Boolean(wh.loadingHold || s.loadingHold),
          loadingHoldReason: wh.loadingHoldReason || s.loadingHoldReason || '',
          loadingHoldBy: wh.loadingHoldBy || s.loadingHoldBy || '',
          loadingHoldByRole: wh.loadingHoldByRole || s.loadingHoldByRole || '',
          ...(() => {
            const cm = evaluateCopyItemMl(
              {
                mainMarka: s.mainMarka || wh.mainMarka || '',
                subMarka: s.subMarka || wh.subMarka || '',
                party: s.party || wh.party || '',
                commodity: s.commodity || wh.commodity || '',
                english: s.english || wh.english || '',
                chinese: s.chinese || wh.chinese || '',
                remarks: s.remarks || wh.remarks || '',
                notes: s.notes || wh.notes || '',
              },
              copyPriors
            );
            return {
              copyProbabilityPct: cm.copy_probability_pct,
              copyVerdict: cm.copy_verdict,
              hasCpMarka: cm.has_cp_marka,
              copyReasons: cm.copy_reasons,
            };
          })(),
          salesDiscrepancy: s.salesDiscrepancy || wh.salesDiscrepancy || null,
          party: s.party || wh.party || '',
          ...resolveRowCostTag({
            receipt: s.receipt || wh.receipt,
            commodity: s.english || s.commodity || wh.english || wh.commodity || '',
            mainMarka: s.mainMarka || wh.mainMarka || '',
            warehouse: s.warehouse || wh.warehouse || '',
            date: s.date || wh.date || '',
            weight: s.weight || wh.weight || '',
            volume: s.volume || wh.volume || '',
            existingCostTag: s.costTag || wh.costTag,
            existingCostTagDetails: s.costTagDetails || wh.costTagDetails,
            existingPartyProfileTag: s.partyProfileTag || wh.partyProfileTag,
            existingPartyProfileDetails: s.partyProfileDetails || wh.partyProfileDetails,
            hsnCode: finalAiDetails?.hsnCode,
            isDelivered: resolvedDelivered,
          }),
        };
      });
    } else {
      // mode === 'warehouse_date' or mode === 'marka'
      const query: Record<string, any> = {};

      if (warehouseList.length > 0 && !warehouseList.includes('ALL')) {
        const whRegexes = warehouseList.map(
          (w) => new RegExp(`^${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i')
        );
        query.warehouse = { $in: whRegexes };
      }

      if (dateList.length > 0) {
        query.date = { $in: dateList };
      }

      if (markaSearch) {
        const markas = markaSearch.split(/[,+]/).map((m) => m.trim()).filter(Boolean);
        if (markas.length > 1) {
          const markaOr = markas.flatMap((m) => {
            const regex = new RegExp(m.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
            return [{ mainMarka: regex }, { subMarka: regex }, { party: regex }];
          });
          query.$or = markaOr;
        } else {
          const markaRegex = new RegExp(markaSearch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
          query.$or = [{ mainMarka: markaRegex }, { subMarka: markaRegex }, { party: markaRegex }];
        }
      }

      const receipts = await WarehouseReceipt.find(query)
        .sort({ receipt: 1 })
        .lean();

      // Find mapped container/shipment for these receipts
      const receiptNums = receipts.map((r: any) => r.receipt).filter(Boolean);
      const mappedShipments = await Shipment.find({
        receipt: { $in: receiptNums },
      })
        .select('receipt container containerNumber loadingDate destinationDate eta status isDelivered deliveryDate salesRate salesPerson salesRemarks salesRemarksUpdatedBy salesStatus holdReason salesDiscrepancy')
        .lean();

      const containerAliases = Array.from(new Set(mappedShipments.map((s: any) => s.container).filter(Boolean)));
      const containerDocs = await Container.find({
        container: { $in: containerAliases },
      }).select('container containerNumber loadingDate destinationDate eta status isDelivered deliveryDate').lean();

      const cDocMap = new Map<string, any>();
      containerDocs.forEach((cd: any) => {
        if (cd.container) cDocMap.set(cd.container.toLowerCase(), cd);
      });

      const containerStageMap = new Map<string, { status?: string; isDelivered?: boolean; deliveryDate?: string }>();
      mappedShipments.forEach((s: any) => {
        if (s.receipt) {
          const cd = s.container ? cDocMap.get(s.container.toLowerCase()) : null;
          containerInfoMap.set(s.receipt, {
            container: s.container || '',
            containerNumber: s.containerNumber || cd?.containerNumber || '',
            loadingDate: s.loadingDate || cd?.loadingDate || '',
            eta: cd?.eta || s.eta || cd?.destinationDate || s.destinationDate || '',
          });
          containerStageMap.set(s.receipt, {
            status: cd?.status || s.status || '',
            isDelivered: Boolean(s.isDelivered || /^delivered$/i.test(String(s.status || '')) || cd?.isDelivered || /^delivered$/i.test(String(cd?.status || ''))),
            deliveryDate: s.deliveryDate || cd?.deliveryDate || '',
          });
        }
      });

      const todayCostCtx = await getAsOnTodayCostContext();

      rawReceipts = receipts.map((r: any) => {
        const cInfo = containerInfoMap.get(r.receipt);
        const cStage = containerStageMap.get(r.receipt);
        const remQtyVal = r.remainingQuantity !== undefined && r.remainingQuantity !== null ? Number(r.remainingQuantity) : null;
        const hasActualContainer = Boolean(cInfo?.container && String(cInfo.container).trim());
        // STRICT RULE: Only receipts ACTUALLY loaded into a Container Shipment use loading_date.
        // Any receipt WITHOUT a container (or with remaining warehouse balance) is UNLOADED and updates DAILY using today's rules!
        const hasWarehouseBalance =
          !r.isDelivered &&
          !/^delivered$/i.test(String(r.status || '')) &&
          (!hasActualContainer || remQtyVal === null || remQtyVal > 0);
        const isRowLoadedNoBalance = hasActualContainer && !hasWarehouseBalance;
        const resolvedDelivered = Boolean(r.isDelivered || /^delivered$/i.test(String(r.status || '')) || (hasActualContainer && !hasWarehouseBalance && cStage?.isDelivered));
        const existingRemark = r.salesRemarks || '';
        const isLockedBySalesHead =
          Boolean(r.salesRemarksLockedBySalesHead) ||
          Boolean(
            existingRemark &&
              r.salesRemarksUpdatedBy &&
              r.salesRemarksUpdatedBy !== 'auto_ml_customs' &&
              !String(existingRemark).startsWith('Risk:')
          );
        const manualSalesRemark = isLockedBySalesHead
          ? existingRemark
          : existingRemark && r.salesRemarksUpdatedBy !== 'auto_ml_customs' && !String(existingRemark).startsWith('Risk:')
          ? existingRemark
          : '';

        const comp = buildSimpleEnglishClearanceRemark(r, {
          isLoaded: isRowLoadedNoBalance,
          forceTodayWarehouseEvaluation: hasWarehouseBalance,
          loadingDate: isRowLoadedNoBalance ? (cInfo?.loadingDate || '') : '',
          receiptDate: r.date || '',
          containerName: cInfo?.container || '',
          containerStatus: cStage?.status || r.status || '',
          isDelivered: resolvedDelivered,
          deliveryDate: r.deliveryDate || cStage?.deliveryDate || '',
          eta: cInfo?.eta || '',
          context: remarkContext,
        });

        const needsCleanSalesRemark =
          !isLockedBySalesHead &&
          Boolean(r.salesRemarks) &&
          (r.salesRemarksUpdatedBy === 'auto_ml_customs' || String(r.salesRemarks).startsWith('Risk:'));

        const todayYmd = nowAuto.toISOString().slice(0, 10);
        const lastEvalYmd = r.aiRemarksEvaluatedAt ? new Date(r.aiRemarksEvaluatedAt).toISOString().slice(0, 10) : '';
        const needsDailyUnloadedRefresh = hasWarehouseBalance && lastEvalYmd !== todayYmd;
        const needsLoadedDateRefresh =
          isRowLoadedNoBalance &&
          (!r.aiClearanceDetails ||
            r.aiClearanceDetails.ruleBasis !== 'loading_date' ||
            (cInfo?.loadingDate && r.aiClearanceDetails.referenceDate !== cInfo.loadingDate));

        if (
          !r.aiClearanceSummary ||
          r.aiClearanceSummary !== comp.remark ||
          needsDailyUnloadedRefresh ||
          needsLoadedDateRefresh ||
          needsCleanSalesRemark
        ) {
          const whSet: Record<string, any> = {
            aiClearanceSummary: comp.remark,
            aiClearanceDetails: comp.details,
            clearanceRiskPct: comp.riskPct,
            bisRequired: comp.bisRequired,
            clearanceMovementStatus: comp.movementStatus,
            cargoLocationStatus: comp.cargoLocationStatus,
            aiRemarksEvaluatedAt: nowAuto,
            aiRemarksEvaluatedOnce: comp.details.ruleBasis === 'loading_date',
          };
          if (needsCleanSalesRemark) {
            whSet.salesRemarks = '';
            whSet.salesRemarksUpdatedBy = '';
          }
          autoSaveWhOps.push({
            updateOne: {
              filter: { _id: r._id },
              update: { $set: whSet },
            },
          });
        }

        const rateDisplay = (r as any)['Overall / Receipt Freight Rate'] || r.salesRate || r.rate || '';
        const needsRateEval = Boolean(rateDisplay && (!r.rateCostColor || r.rateValidatedAt === null || r.rateValidatedAt === undefined));
        const liveRateVal = needsRateEval
          ? validateSalesRateAgainstTodayCost({
              rateText: rateDisplay,
              receipt: r.receipt,
              commodity: r.english || r.commodity || '',
              mainMarka: r.mainMarka || '',
              warehouse: r.warehouse || '',
              date: r.date || '',
              weight: r.weight || '',
              volume: r.volume || '',
              existingCostTagDetails: r.costTagDetails,
              hsnCode: comp.details?.hsnCode,
              todayCtx: todayCostCtx,
            })
          : null;

        if (liveRateVal && liveRateVal.rateCostColor) {
          autoSaveWhOps.push({
            updateOne: {
              filter: { _id: r._id },
              update: {
                $set: {
                  ...liveRateVal,
                  rateValidatedAt: nowAuto,
                },
              },
            },
          });
        }

        const warehouseEntryAnomaly = evaluateWarehouseEntryAnomaly({
          english: r.english,
          commodity: r.commodity,
          weight: r.weight,
          volume: r.volume,
          quantity: r.quantity,
          hsnCode: comp.details?.hsnCode,
        });

        return {
          _id: r._id,
          receipt: r.receipt,
          date: r.date || '',
          warehouse: r.warehouse || '',
          container: cInfo?.container || '',
          containerNumber: cInfo?.containerNumber || '',
          loadingDate: cInfo?.loadingDate || '',
          eta: cInfo?.eta || '',
          mainMarka: r.mainMarka || '',
          subMarka: r.subMarka || '',
          commodity: r.english || r.commodity || '',
          chinese: r.chinese || '',
          volume: r.volume || '',
          weight: r.weight || '',
          quantity: r.quantity || 0,
          loadedQuantity: r.loadedQuantity || 0,
          remainingQuantity: remQtyVal,
          rate: rateDisplay,
          salesPerson: r.salesPerson || '',
          salesPersonUsername: r.salesPersonUsername || '',
          salesRemarks: manualSalesRemark,
          salesRemarksUpdatedBy: isLockedBySalesHead ? (r.salesRemarksUpdatedBy || '') : '',
          salesRemarksLockedBySalesHead: isLockedBySalesHead,
          rateCostColor: liveRateVal?.rateCostColor || r.rateCostColor || '',
          rateCostStatus: liveRateVal?.rateCostStatus || r.rateCostStatus || '',
          rateCostUnit: liveRateVal?.rateCostUnit || r.rateCostUnit || '',
          rateEnteredVal: liveRateVal?.rateEnteredVal ?? r.rateEnteredVal ?? 0,
          rateEstimatedCostVal: liveRateVal?.rateEstimatedCostVal ?? r.rateEstimatedCostVal ?? 0,
          rateDiffPct: liveRateVal?.rateDiffPct ?? r.rateDiffPct ?? 0,
          rateCostAsOfDate: liveRateVal?.rateCostAsOfDate || r.rateCostAsOfDate || '',
          rateCostTag: liveRateVal?.rateCostTag || r.rateCostTag || '',
          rateCostReason: liveRateVal?.rateCostReason || r.rateCostReason || '',
          rateMinHistVal: liveRateVal?.rateMinHistVal ?? r.rateMinHistVal ?? 0,
          rateAvgHistVal: liveRateVal?.rateAvgHistVal ?? r.rateAvgHistVal ?? 0,
          rateMaxHistVal: liveRateVal?.rateMaxHistVal ?? r.rateMaxHistVal ?? 0,
          rateValidatedAt: liveRateVal ? nowAuto : (r.rateValidatedAt || null),
          warehouseEntryAnomaly,
          aiClearanceSummary: comp.remark,
          aiClearanceDetails: comp.details,
          clearanceRiskPct: comp.riskPct,
          bisRequired: comp.bisRequired,
          clearanceMovementStatus: comp.movementStatus,
          cargoLocationStatus: comp.cargoLocationStatus,
          salesStatus: r.salesStatus || 'Normal',
          holdReason: r.holdReason || '',
          loadingHold: Boolean(r.loadingHold),
          loadingHoldReason: r.loadingHoldReason || '',
          loadingHoldBy: r.loadingHoldBy || '',
          loadingHoldByRole: r.loadingHoldByRole || '',
          ...(() => {
            const cm = evaluateCopyItemMl(
              {
                mainMarka: r.mainMarka || '',
                subMarka: r.subMarka || '',
                party: r.party || '',
                commodity: r.commodity || '',
                english: r.english || '',
                chinese: r.chinese || '',
                remarks: r.remarks || '',
                notes: r.notes || '',
              },
              copyPriors
            );
            return {
              copyProbabilityPct: cm.copy_probability_pct,
              copyVerdict: cm.copy_verdict,
              hasCpMarka: cm.has_cp_marka,
              copyReasons: cm.copy_reasons,
            };
          })(),
          salesDiscrepancy: r.salesDiscrepancy || null,
          party: r.party || '',
          ...resolveRowCostTag({
            receipt: r.receipt,
            commodity: r.english || r.commodity || '',
            mainMarka: r.mainMarka || '',
            warehouse: r.warehouse || '',
            date: r.date || '',
            weight: r.weight || '',
            volume: r.volume || '',
            existingCostTag: r.costTag,
            existingCostTagDetails: r.costTagDetails,
            existingPartyProfileTag: r.partyProfileTag,
            existingPartyProfileDetails: r.partyProfileDetails,
            hsnCode: comp.details?.hsnCode,
            isDelivered: resolvedDelivered,
          }),
        };
      });
    }

    if (autoSaveWhOps.length > 0) {
      WarehouseReceipt.bulkWrite(autoSaveWhOps.slice(0, 500)).catch(() => {});
    }
    if (autoSaveShOps.length > 0) {
      Shipment.bulkWrite(autoSaveShOps.slice(0, 500)).catch(() => {});
    }

    // Role-based filtering for sales_person (Replica view)
    let filteredReceipts = rawReceipts;
    if (isSalesPersonOnly) {
      const myUsername = (currentUser.username || '').toLowerCase();
      const myName = (currentUser.name || '').toLowerCase();
      filteredReceipts = rawReceipts.filter((r) => {
        const spUsername = (r.salesPersonUsername || '').toLowerCase();
        const spName = (r.salesPerson || '').toLowerCase();
        return spUsername === myUsername || spName === myName || (myName && spName.includes(myName));
      });
    } else if (salesPersonFilter && salesPersonFilter !== 'ALL') {
      const target = salesPersonFilter.toLowerCase();
      filteredReceipts = rawReceipts.filter((r) => {
        return (
          (r.salesPerson || '').toLowerCase() === target ||
          (r.salesPersonUsername || '').toLowerCase() === target
        );
      });
    }

    return NextResponse.json({
      success: true,
      receipts: filteredReceipts,
      total: filteredReceipts.length,
      mode,
      warehouses: warehouseList,
      dates: dateList,
      containers: containerList,
    });
  } catch (error: any) {
    console.error('Error fetching sales receipts:', error);
    return NextResponse.json({ error: error?.message || 'Server error' }, { status: 500 });
  }
}

// PATCH: Sales Head updates Rate, Sales Person, Remarks, Hold/Delivery Status, or Discrepancy
export async function PATCH(req: NextRequest) {
  if (!isSalesPersonOrHeadAuthenticated(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const currentUser = getAuthenticatedUser(req);
  if (currentUser.role === 'operations_head') {
    return NextResponse.json(
      { error: 'Operations Head has view-only access. Modification is strictly disallowed.' },
      { status: 403 }
    );
  }

  try {
    await connectToDatabase();
    const body = await req.json();

    // -----------------------------------------------------------------
    // BATCH UPDATE SUPPORT: Save all sheet rows entered by Sales Head at once
    // -----------------------------------------------------------------
    if (Array.isArray(body.items) && body.items.length > 0) {
      const now = new Date();
      const todayCostCtx = await getAsOnTodayCostContext();
      let updatedCount = 0;
      const results: any[] = [];
      const mlFeedbackEntries: Array<{ receipt: string; warehouse?: string; commodity?: string; salesRemarks: string; updatedBy?: string }> = [];

      for (const item of body.items) {
        const itemReceipt = String(item.receipt || '').trim();
        if (!itemReceipt) continue;

        const itemUpdates: Record<string, any> = {};

        if (item.rate !== undefined) {
          if (currentUser.role === 'sales_head' || currentUser.role === 'developer') {
            const cleanRate = String(item.rate).trim();
            itemUpdates.salesRate = cleanRate;
            itemUpdates.rate = cleanRate;
            itemUpdates['Overall / Receipt Freight Rate'] = cleanRate;
            itemUpdates.salesRateUpdatedAt = now;
            itemUpdates.salesRateUpdatedBy = currentUser.username;

            const regPre = new RegExp(`^${itemReceipt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
            const recInfo: any = await WarehouseReceipt.findOne({ receipt: regPre })
              .select('english commodity mainMarka warehouse date weight volume costTagDetails aiClearanceDetails')
              .lean()
              .catch(() => null);
            const rVal = validateSalesRateAgainstTodayCost({
              rateText: cleanRate,
              receipt: itemReceipt,
              commodity: recInfo?.english || recInfo?.commodity || '',
              mainMarka: recInfo?.mainMarka || '',
              warehouse: recInfo?.warehouse || item.warehouse || '',
              date: recInfo?.date || '',
              weight: recInfo?.weight || '',
              volume: recInfo?.volume || '',
              existingCostTagDetails: recInfo?.costTagDetails || null,
              hsnCode: recInfo?.aiClearanceDetails?.hsnCode || '',
              todayCtx: todayCostCtx,
            });
            itemUpdates.rateCostColor = rVal.rateCostColor;
            itemUpdates.rateCostStatus = rVal.rateCostStatus;
            itemUpdates.rateCostUnit = rVal.rateCostUnit;
            itemUpdates.rateEnteredVal = rVal.rateEnteredVal;
            itemUpdates.rateEstimatedCostVal = rVal.rateEstimatedCostVal;
            itemUpdates.rateDiffPct = rVal.rateDiffPct;
            itemUpdates.rateCostAsOfDate = rVal.rateCostAsOfDate;
            itemUpdates.rateCostTag = rVal.rateCostTag;
            itemUpdates.rateCostReason = rVal.rateCostReason;
            itemUpdates.rateMinHistVal = rVal.rateMinHistVal;
            itemUpdates.rateAvgHistVal = rVal.rateAvgHistVal;
            itemUpdates.rateMaxHistVal = rVal.rateMaxHistVal;
            itemUpdates.rateValidatedAt = now;
          }
        }

        if (item.salesPerson !== undefined) {
          itemUpdates.salesPerson = String(item.salesPerson).trim();
          itemUpdates.salesPersonUpdatedAt = now;
          itemUpdates.salesPersonUpdatedBy = currentUser.username;
        }

        if (item.salesPersonUsername !== undefined) {
          itemUpdates.salesPersonUsername = String(item.salesPersonUsername).trim();
        }

        if (item.remarks !== undefined || item.salesRemarks !== undefined) {
          const cleanRemarks = String(item.remarks !== undefined ? item.remarks : item.salesRemarks).trim();
          const regCheck = new RegExp(`^${itemReceipt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
          const curDoc: any = await WarehouseReceipt.findOne({ receipt: regCheck })
            .select('commodity english salesRemarks salesRemarksUpdatedBy salesRemarksLockedBySalesHead')
            .lean();
          const changedFromAutoOrPrev = !curDoc || curDoc.salesRemarks !== cleanRemarks;
          itemUpdates.salesRemarks = cleanRemarks;
          if (changedFromAutoOrPrev) {
            itemUpdates.salesRemarksUpdatedAt = now;
            itemUpdates.salesRemarksUpdatedBy = currentUser.username;
            itemUpdates.salesRemarksLockedBySalesHead = true;
            mlFeedbackEntries.push({
              receipt: itemReceipt,
              warehouse: item.warehouse,
              commodity: curDoc?.english || curDoc?.commodity || '',
              salesRemarks: cleanRemarks,
              updatedBy: currentUser.username,
            });
          }
        }

        if (Object.keys(itemUpdates).length === 0) continue;

        const regExReceipt = new RegExp(`^${itemReceipt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
        const whQ: Record<string, any> = { receipt: regExReceipt };
        if (item.warehouse && String(item.warehouse).trim()) {
          whQ.warehouse = new RegExp(`^${String(item.warehouse).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
        }

        await WarehouseReceipt.updateMany(whQ, { $set: itemUpdates });
        await Shipment.updateMany({ receipt: regExReceipt }, { $set: itemUpdates });
        updatedCount++;
        results.push({ receipt: itemReceipt, success: true, updates: itemUpdates });
      }

      if (mlFeedbackEntries.length > 0) {
        await recordSalesHeadRemarkMlFeedback(mlFeedbackEntries).catch(() => null);
      }

      // Queue 100%-Party-Matched WhatsApp Rate Notifications with human-like variable delays
      const rateNotifEntries = results
        .filter((r) => r?.updates?.salesRate)
        .map((r) => ({ receipt: r.receipt, salesRate: r.updates.salesRate, updatedBy: currentUser.username }));
      if (rateNotifEntries.length > 0) {
        await enqueuePartyRateNotifications({ entries: rateNotifEntries }).catch(() => null);
      }

      await recordEditLog(req, {
        username: currentUser.username,
        role: currentUser.role,
        action: 'UPDATE',
        entityType: 'WarehouseReceipt',
        entityId: 'BATCH_SHEET_SAVE',
        description: `Sales Head bulk updated ${updatedCount} receipt rows (rates, sales persons, remarks)`,
        details: { count: updatedCount },
      });

      await bumpAppCacheVersion('sales', 'warehouse', 'loading_plan', 'graphql');

      return NextResponse.json({
        success: true,
        message: `Successfully saved ${updatedCount} receipts to database.`,
        updatedCount,
        results,
      });
    }

    const {
      receipt,
      warehouse,
      rate,
      salesPerson,
      salesPersonUsername,
      remarks,
      salesStatus,
      holdReason,
      discrepancyRequest, // { actualCbm, actualWeight, actualCtn, remarks }
    } = body;

    if (!receipt) {
      return NextResponse.json({ error: 'Receipt number is required' }, { status: 400 });
    }

    // Find the warehouse receipt
    const cleanReceipt = receipt.trim();
    const whQuery: Record<string, any> = {
      receipt: new RegExp(`^${cleanReceipt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
    };
    if (warehouse && warehouse.trim()) {
      whQuery.warehouse = new RegExp(`^${warehouse.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
    }

    const whDoc = await WarehouseReceipt.findOne(whQuery);
    if (!whDoc) {
      return NextResponse.json({ error: `Receipt ${receipt} not found` }, { status: 404 });
    }

    // NOTE: Core warehouse fields (receipt, quantity, volume, weight, commodity, warehouse) CANNOT be directly changed here!
    // They can ONLY be updated if Admin approves a discrepancy request.

    const updates: Record<string, any> = {};
    const now = new Date();

    if (rate !== undefined) {
      // STRICT POLICY: Only Sales Head and Developer Admin have permission to set or edit Rate
      if (currentUser.role !== 'sales_head' && currentUser.role !== 'developer') {
        return NextResponse.json(
          { error: 'Only Sales Head has permission to set or update rates.' },
          { status: 403 }
        );
      }
      const cleanRate = String(rate).trim();
      updates.salesRate = cleanRate;
      updates.rate = cleanRate;
      updates['Overall / Receipt Freight Rate'] = cleanRate;
      updates.salesRateUpdatedAt = now;
      updates.salesRateUpdatedBy = currentUser.username;

      // DB-Save Rate Validation (Validate ONLY — never modifies rate; evaluates As-On-Today ML + Risk + News)
      const todayCostCtx = await getAsOnTodayCostContext();
      const rVal = validateSalesRateAgainstTodayCost({
        rateText: cleanRate,
        receipt: cleanReceipt,
        commodity: (whDoc as any).english || (whDoc as any).commodity || '',
        mainMarka: (whDoc as any).mainMarka || '',
        warehouse: (whDoc as any).warehouse || '',
        date: (whDoc as any).date || '',
        weight: (whDoc as any).weight || '',
        volume: (whDoc as any).volume || '',
        existingCostTagDetails: (whDoc as any).costTagDetails || null,
        hsnCode: (whDoc as any).aiClearanceDetails?.hsnCode || '',
        todayCtx: todayCostCtx,
      });
      updates.rateCostColor = rVal.rateCostColor;
      updates.rateCostStatus = rVal.rateCostStatus;
      updates.rateCostUnit = rVal.rateCostUnit;
      updates.rateEnteredVal = rVal.rateEnteredVal;
      updates.rateEstimatedCostVal = rVal.rateEstimatedCostVal;
      updates.rateDiffPct = rVal.rateDiffPct;
      updates.rateCostAsOfDate = rVal.rateCostAsOfDate;
      updates.rateCostTag = rVal.rateCostTag;
      updates.rateCostReason = rVal.rateCostReason;
      updates.rateMinHistVal = rVal.rateMinHistVal;
      updates.rateAvgHistVal = rVal.rateAvgHistVal;
      updates.rateMaxHistVal = rVal.rateMaxHistVal;
      updates.rateValidatedAt = now;
    }
    if (salesPerson !== undefined) {
      updates.salesPerson = String(salesPerson).trim();
      updates.salesPersonUpdatedAt = now;
      updates.salesPersonUpdatedBy = currentUser.username;
    }
    if (salesPersonUsername !== undefined) {
      updates.salesPersonUsername = String(salesPersonUsername).trim();
    }
    if (remarks !== undefined) {
      const cleanRem = String(remarks).trim();
      updates.salesRemarks = cleanRem;
      updates.salesRemarksUpdatedAt = now;
      updates.salesRemarksUpdatedBy = currentUser.username;
      updates.salesRemarksLockedBySalesHead = true;
      await recordSalesHeadRemarkMlFeedback([
        {
          receipt: cleanReceipt,
          warehouse: whDoc.warehouse,
          commodity: whDoc.english || whDoc.commodity || '',
          salesRemarks: cleanRem,
          updatedBy: currentUser.username,
        },
      ]).catch(() => null);
    }
    if (salesStatus !== undefined && ['Normal', 'Available to Deliver', 'Hold'].includes(salesStatus)) {
      updates.salesStatus = salesStatus;
      updates.holdUpdatedAt = now;
      updates.holdUpdatedBy = currentUser.username;
      if (salesStatus === 'Hold') {
        updates.holdReason = holdReason ? String(holdReason).trim() : 'Placed on Hold by Sales Head';
      } else {
        updates.holdReason = '';
      }
    }

    // Handle Discrepancy Flag ("Data Entry Wrong")
    let discrepancyCreated = false;
    if (discrepancyRequest && typeof discrepancyRequest === 'object') {
      const discPayload = {
        hasDiscrepancy: true,
        actualCbm: discrepancyRequest.actualCbm || '',
        actualWeight: discrepancyRequest.actualWeight || '',
        actualCtn: discrepancyRequest.actualCtn !== undefined ? Number(discrepancyRequest.actualCtn) : whDoc.quantity,
        remarks: discrepancyRequest.remarks || 'Flagged as incorrect by sales team',
        reportedBy: currentUser.username,
        reportedAt: new Date(),
        status: 'Pending',
      };
      updates.salesDiscrepancy = discPayload;
      discrepancyCreated = true;

      // 1. Create High-Priority DailyTask for Warehouse Keeper & Admin
      try {
        await DailyTask.create({
          title: `[DATA ENTRY WRONG] Receipt ${cleanReceipt}`,
          description: `Discrepancy flagged by ${currentUser.name || currentUser.username} (${currentUser.role}). Warehouse Entry: CBM ${whDoc.volume}, Wt ${whDoc.weight}, CTN ${whDoc.quantity}. Claimed Actual: CBM ${discPayload.actualCbm}, Wt ${discPayload.actualWeight}, CTN ${discPayload.actualCtn}. Reason: ${discPayload.remarks}. Admin approval required to alter master records.`,
          dueDate: new Date(),
          isCompleted: false,
          priority: 'HIGH',
          source: 'COMPLIANCE',
        });
      } catch (taskErr) {
        console.error('Failed to create discrepancy DailyTask:', taskErr);
      }

      // 2. Post alert into SalesMessage two-way chat thread
      try {
        await SalesMessage.create({
          receiptNo: cleanReceipt,
          senderUsername: currentUser.username,
          senderName: currentUser.name || currentUser.username,
          senderRole: currentUser.role,
          recipientUsername: 'all',
          message: `⚠️ [Data Entry Discrepancy Reported] Act CBM: ${discPayload.actualCbm || 'N/A'}, Act Wt: ${discPayload.actualWeight || 'N/A'}, Act CTN: ${discPayload.actualCtn || 'N/A'}. Note: ${discPayload.remarks}`,
          type: 'discrepancy',
          metadata: discPayload,
        });
      } catch (msgErr) {
        console.error('Failed to log discrepancy chat message:', msgErr);
      }
    }

    // Apply updates to WarehouseReceipt
    await WarehouseReceipt.updateOne({ _id: whDoc._id }, { $set: updates });

    // Also synchronize to mapped Shipment(s)
    await Shipment.updateMany(
      { receipt: new RegExp(`^${cleanReceipt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') },
      { $set: updates }
    );

    if (updates.salesRate) {
      await enqueuePartyRateNotifications({
        entries: [{ receipt: cleanReceipt, salesRate: updates.salesRate, updatedBy: currentUser.username }],
      }).catch(() => null);
    }

    // Record audit log
    await recordEditLog(req, {
      username: currentUser.username,
      role: currentUser.role,
      action: 'UPDATE',
      entityType: 'WarehouseReceipt',
      entityId: cleanReceipt,
      description: `Sales update on Receipt ${cleanReceipt}: Rate=${updates.salesRate || 'unchanged'}, Status=${updates.salesStatus || 'unchanged'}, Person=${updates.salesPerson || 'unchanged'}, Discrepancy=${discrepancyCreated ? 'Flagged' : 'None'}`,
      details: updates,
    });

    await bumpAppCacheVersion('sales', 'warehouse', 'loading_plan', 'graphql');

    return NextResponse.json({
      success: true,
      message: discrepancyCreated
        ? 'Discrepancy request submitted for Admin verification and sales data updated successfully.'
        : 'Sales data updated successfully.',
      updates,
    });
  } catch (error: any) {
    console.error('Error updating sales receipt:', error);
    return NextResponse.json({ error: error?.message || 'Server error' }, { status: 500 });
  }
}

// POST: Auto-fill & synchronize timeframe-aware ML/Customs clearance remarks across all Warehouse & Loaded items
export async function POST(req: NextRequest) {
  if (!isSalesPersonOrHeadAuthenticated(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const currentUser = getAuthenticatedUser(req);
  if (currentUser.role !== 'sales_head' && currentUser.role !== 'developer') {
    return NextResponse.json({ error: 'Only Sales Head or Developer can run bulk remark auto-fill.' }, { status: 403 });
  }

  const startedAt = Date.now();
  try {
    await connectToDatabase();
    const ApiUsageLog = (await import('@/models/ApiUsageLog')).default;
    const body = await req.json().catch(() => ({}));
    if (body.refreshNews !== false) {
      await fetchAndStoreTradeNews().catch(() => null);
    }
    const scope = body.scope === 'warehouse' || body.scope === 'shipments' ? body.scope : 'all';
    const result = await backfillAllSalesClearanceRemarks({
      forceAll: Boolean(body.forceAll),
      scope,
    });

    await ApiUsageLog.create({
      apiName: 'sales_remarks_sync',
      action: `manual_${scope}_remarks_sync`,
      endpoint: '/api/sales/receipts',
      model: 'multi_ai_plus_ml_rules',
      status: 'success',
      itemCount: result.totalProcessed,
      latencyMs: Date.now() - startedAt,
      metadata: {
        warehouseProcessed: result.warehouseProcessed,
        warehouseUpdated: result.warehouseUpdated,
        shipmentProcessed: result.shipmentProcessed,
        shipmentUpdated: result.shipmentUpdated,
        skippedAlreadyEvaluated: result.skippedAlreadyEvaluated,
        clearedAutoSalesRemarks: result.clearedAutoSalesRemarks,
        updatedTotal: result.warehouseUpdated + result.shipmentUpdated,
      },
    }).catch(() => {});

    await recordEditLog(req, {
      username: currentUser.username,
      role: currentUser.role,
      action: 'UPDATE',
      entityType: 'WarehouseReceipt',
      entityId: 'AUTO_FILL_CLEARANCE_REMARKS',
      description: `Synced AI compliance flags & remarks across ${result.warehouseUpdated} warehouse and ${result.shipmentUpdated} loaded items (cleared ${result.clearedAutoSalesRemarks} auto notes from Sales Head box).`,
      details: result,
    });

    await bumpAppCacheVersion('sales', 'warehouse', 'loading_plan', 'graphql');

    return NextResponse.json({
      success: true,
      ...result,
      message: `Updated ${result.warehouseUpdated} warehouse & ${result.shipmentUpdated} loaded item compliance flags cleanly.`,
    });
  } catch (error: any) {
    console.error('Auto-fill clearance remarks error:', error);
    return NextResponse.json({ error: error?.message || 'Auto-fill failed' }, { status: 500 });
  }
}
