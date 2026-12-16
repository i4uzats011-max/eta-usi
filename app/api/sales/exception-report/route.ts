import { NextRequest, NextResponse } from 'next/server';
import { connectToDatabase } from '@/lib/mongodb';
import Container from '@/models/Container';
import Shipment from '@/models/Shipment';
import WarehouseReceipt from '@/models/WarehouseReceipt';
import InventoryExceptionLog from '@/models/InventoryExceptionLog';
import { isSalesPersonOrHeadAuthenticated, isStaffOrAdminAuthenticated } from '@/lib/auth';
import { checkReceivedMetrics, evaluateBalanceException, IBalanceExceptionEvaluation, resolveWarehouseActualMetrics } from '@/lib/exceptionReport';
import {
  createExceptionMlBaselineProvider,
  getExceptionMlModelState,
  evaluateExceptionWithMl,
  IExceptionAuditRecord,
  runNightlyMLDoubleCheck,
  summarizeNightlyMLDoubleCheck,
  extractCommodityCluster,
} from '@/lib/exceptionReportMl';
import { parseMetricNumber } from '@/lib/metricUtils';
import { reconcileInventoryItem } from '@/lib/inventoryReconciliation';
import { toCanonicalWarehouse } from '@/lib/chinaWarehouseClient';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// Short-lived cache for full Exception Report computation to avoid re-scanning 5,500+ docs on tab switches/badges
let exceptionBaseCache: {
  key: string;
  cachedAt: number;
  base: {
    summary: any;
    mlSummary: any;
    mlModelMeta: any;
    exceptionAudit: any;
    containerSummaries: any[];
    allEvaluatedItems: any[];
    dataErrors: any[];
    allMlItems: any[];
    markaRankings: any[];
    containerMlRankings: any[];
    availableContainers: any[];
    availableWarehouses: string[];
  };
} | null = null;
const EXCEPTION_CACHE_TTL_MS = 45_000;

function normalizeWarehouseLabel(rawWh: string): string {
  const clean = String(rawWh || '').trim();
  if (!clean) return 'RS-21';
  const upper = clean.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (
    upper === 'RS21' ||
    upper === 'GZ' ||
    upper === 'GUANGZHOU' ||
    upper === 'AS14' ||
    upper === 'YW' ||
    upper === 'YIWU' ||
    upper === 'YW55' ||
    upper === 'KS29' ||
    upper === 'GZSEA'
  ) {
    return toCanonicalWarehouse(clean);
  }
  return clean;
}

function getWarehouseAliasRegexes(rawWh: string): RegExp[] {
  const canonical = normalizeWarehouseLabel(rawWh);
  const upper = canonical.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const aliases = new Set<string>([rawWh.trim(), canonical]);
  if (upper === 'RS21' || upper === 'GZ' || upper === 'GUANGZHOU') {
    ['RS-21', 'RS21', 'GZ', 'Guangzhou'].forEach((a) => aliases.add(a));
  } else if (upper === 'AS14' || upper === 'YW' || upper === 'YIWU') {
    ['AS-14', 'AS14', 'YW', 'Yiwu'].forEach((a) => aliases.add(a));
  } else if (upper === 'YW55') {
    ['YW-55', 'YW55', 'Yiwu-55'].forEach((a) => aliases.add(a));
  } else if (upper === 'KS29' || upper === 'GZSEA') {
    ['KS-29', 'KS29', 'GZ-SEA', 'GZSEA'].forEach((a) => aliases.add(a));
  }
  return Array.from(aliases)
    .filter(Boolean)
    .map((a) => new RegExp(`^${a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'));
}

export async function GET(req: NextRequest) {
  // Read access is available to Sales, Employee/Staff, Admin, and Operations Head users.
  // Write/correction access remains protected by the correction route.
  const isAuthorized = isSalesPersonOrHeadAuthenticated(req) || isStaffOrAdminAuthenticated(req);
  if (!isAuthorized) {
    return NextResponse.json({ error: 'Unauthorized. Sales Head or Admin access required.' }, { status: 401 });
  }

  try {
    await connectToDatabase();
    const { searchParams } = new URL(req.url);

    const selectedContainer = searchParams.get('container')?.trim() || 'ALL';
    const selectedWarehouse = searchParams.get('warehouse')?.trim() || 'ALL';
    const selectedCategory = searchParams.get('category')?.trim() || 'ALL';
    const searchQuery = searchParams.get('search')?.trim().toLowerCase() || '';
    const onlyFinalized = searchParams.get('onlyFinalized') === 'true';
    const summaryOnly = searchParams.get('summaryOnly') === '1';
    const forceRefresh = searchParams.get('refresh') === '1';

    const cacheKey = `${selectedWarehouse}|||${selectedContainer}`;
    let baseData =
      !forceRefresh && exceptionBaseCache && exceptionBaseCache.key === cacheKey && Date.now() - exceptionBaseCache.cachedAt < EXCEPTION_CACHE_TTL_MS
        ? exceptionBaseCache.base
        : null;

    if (summaryOnly && baseData) {
      return NextResponse.json({ success: true, summary: baseData.summary });
    }

    if (!baseData) {
      // 1. Build queries and fetch Container, Shipment, and WarehouseReceipt in parallel for maximum speed
      const shipmentQuery: Record<string, any> = {};
      const whQuery: Record<string, any> = {};
      if (selectedWarehouse !== 'ALL') {
        const whAliasRegexes = getWarehouseAliasRegexes(selectedWarehouse);
        shipmentQuery.warehouse = { $in: whAliasRegexes };
        whQuery.warehouse = { $in: whAliasRegexes };
      }

      const [containerDocs, shipments, whReceiptsRaw, mlModelState] = await Promise.all([
        Container.find({})
          .select('container containerNumber shippingLine loadingDate eta destinationDate status planStatus isFinalized warehouse isDelivered')
          .sort({ loadingDate: -1, container: 1 })
          .lean(),
        Shipment.find(shipmentQuery)
          .select('receipt receiptNumber receiptId container containerNumber warehouse date loadingDate quantity volume weight party mainMarka subMarka commodity english rate remarks status')
          .lean(),
        WarehouseReceipt.find(whQuery)
          .select('receipt warehouse date quantity loadedQuantity remainingQuantity weight loadedWeight remainingWeight volume loadedVolume remainingVolume balanceItem loadedItems goodsItems salesDiscrepancy status items party mainMarka subMarka commodity english salesPerson salesRate salesRemarks')
          .lean(),
        getExceptionMlModelState(),
      ]);

      // If warehouse filter is active, ensure any receipt present in filtered shipments whose WH doc has a legacy warehouse string is also fetched
      let whReceipts: any[] = whReceiptsRaw as any[];
      if (selectedWarehouse !== 'ALL' && shipments.length > 0) {
        const fetchedReceiptSet = new Set(
          whReceipts.map((w: any) => String(w.receipt || '').toUpperCase().trim()).filter(Boolean)
        );
        const missingReceiptNames = Array.from(
          new Set(
            shipments
              .map((s: any) => String(s.receipt || s.receiptNumber || '').trim())
              .filter((r) => r && !fetchedReceiptSet.has(r.toUpperCase()))
          )
        );
        if (missingReceiptNames.length > 0) {
          const extraWh = await WarehouseReceipt.find({ receipt: { $in: missingReceiptNames } })
            .select('receipt warehouse date quantity loadedQuantity remainingQuantity weight loadedWeight remainingWeight volume loadedVolume remainingVolume balanceItem loadedItems goodsItems salesDiscrepancy status items party mainMarka subMarka commodity english salesPerson salesRate salesRemarks')
            .lean();
          if (extraWh.length > 0) {
            whReceipts = [...whReceipts, ...extraWh];
          }
        }
      }

    const containerMap = new Map<string, any>();
    containerDocs.forEach((c: any) => {
      if (c.container) {
        containerMap.set(c.container.toUpperCase().trim(), c);
      }
    });

    const whMap = new Map<string, any>();
    const hasWhScore = (w: any) => {
      const m = resolveWarehouseActualMetrics(w);
      return (m.qty > 0 ? 1 : 0) + (m.cbm > 0 ? 1 : 0) + (m.weight > 0 ? 1 : 0);
    };
    whReceipts.forEach((wh: any) => {
      const cleanR = (wh.receipt || '').toUpperCase().trim();
      if (!cleanR) return;
      const compactR = cleanR.replace(/[\s\-_]/g, '');
      const canonicalWh = normalizeWarehouseLabel(wh.warehouse || 'RS-21').toLowerCase().trim();

      const existingDirect = whMap.get(cleanR);
      if (!existingDirect || hasWhScore(wh) >= hasWhScore(existingDirect)) {
        whMap.set(cleanR, wh);
      }
      const existingCompact = whMap.get(`COMPACT___${compactR}`);
      if (!existingCompact || hasWhScore(wh) >= hasWhScore(existingCompact)) {
        whMap.set(`COMPACT___${compactR}`, wh);
      }
      whMap.set(`${canonicalWh}___${cleanR}`, wh);
      whMap.set(`${canonicalWh}___COMPACT___${compactR}`, wh);
      if (wh._id) {
        whMap.set(`ID___${String(wh._id)}`, wh);
      }
    });

    // 4. Aggregate ALL Shipments by (canonical warehouse, receipt) so Load = total loaded across all containers
    interface IReceiptAllocation {
      container: string;
      containerNumber: string;
      shippingLine: string;
      loadingDate: string;
      qty: number;
      cbm: number;
      weight: number;
      status: string;
    }

    interface IGroupedReceiptLoad {
      groupKey: string;
      receipt: string;
      warehouse: string;
      party: string;
      mainMarka: string;
      subMarka: string;
      commodity: string;
      loadingDate: string;
      loadedQty: number;      // ctn
      loadedCbm: number;      // lcbm
      loadedWeight: number;   // weight
      containers: string[];   // all containers carrying this receipt
      containerNumbers: string[];
      shippingLines: string[];
      rates: string[];
      remarks: string[];
      allocations: IReceiptAllocation[];
      whDoc?: any;
    }

    const groupedMap = new Map<string, IGroupedReceiptLoad>();

    for (const s of shipments) {
      const rNum = String(s.receipt || s.receiptNumber || '').trim();
      if (!rNum) continue;
      const cleanR = rNum.toUpperCase();
      const compactR = cleanR.replace(/[\s\-_]/g, '');
      const cAlias = (s.container || '').toUpperCase().trim() || 'UNASSIGNED';
      const cDoc = containerMap.get(cAlias);
      const sCanonicalWh = normalizeWarehouseLabel(s.warehouse || cDoc?.warehouse || 'RS-21').toLowerCase().trim();

      const whMatch =
        (s.receiptId && whMap.get(`ID___${String(s.receiptId)}`)) ||
        whMap.get(`${sCanonicalWh}___${cleanR}`) ||
        whMap.get(`${sCanonicalWh}___COMPACT___${compactR}`) ||
        whMap.get(cleanR) ||
        whMap.get(`COMPACT___${compactR}`);

      const effectiveWarehouse = normalizeWarehouseLabel(whMatch?.warehouse || s.warehouse || cDoc?.warehouse || 'RS-21');
      const canonicalCleanR = (whMatch?.receipt || cleanR).toUpperCase().trim();
      const groupKey = `${effectiveWarehouse.toLowerCase()}___${canonicalCleanR}`;

      const sQty = parseMetricNumber(s.quantity);
      const sCbm = parseMetricNumber(s.volume);
      const sWeight = parseMetricNumber(s.weight);

      const allocEntry: IReceiptAllocation = {
        container: cAlias,
        containerNumber: cDoc?.containerNumber || s.containerNumber || '',
        shippingLine: cDoc?.shippingLine || s.shippingLine || 'MSC',
        loadingDate: s.loadingDate || cDoc?.loadingDate || s.date || '',
        qty: sQty,
        cbm: sCbm,
        weight: sWeight,
        status: s.status || cDoc?.status || 'Loaded',
      };

      if (!groupedMap.has(groupKey)) {
        groupedMap.set(groupKey, {
          groupKey,
          receipt: whMatch?.receipt || rNum,
          warehouse: effectiveWarehouse,
          party: s.party || whMatch?.party || '',
          mainMarka: s.mainMarka || whMatch?.mainMarka || '',
          subMarka: s.subMarka || whMatch?.subMarka || '',
          commodity: s.english || s.commodity || whMatch?.english || whMatch?.commodity || '',
          loadingDate: s.loadingDate || cDoc?.loadingDate || s.date || whMatch?.date || '',
          loadedQty: sQty,
          loadedCbm: sCbm,
          loadedWeight: sWeight,
          containers: cAlias !== 'UNASSIGNED' ? [cAlias] : [],
          containerNumbers: (cDoc?.containerNumber || s.containerNumber) ? [cDoc?.containerNumber || s.containerNumber] : [],
          shippingLines: [cDoc?.shippingLine || s.shippingLine || 'MSC'],
          rates: s.rate ? [s.rate] : [],
          remarks: s.remarks ? [s.remarks] : [],
          allocations: [allocEntry],
          whDoc: whMatch,
        });
      } else {
        const existing = groupedMap.get(groupKey)!;
        existing.loadedQty += sQty;
        existing.loadedCbm += sCbm;
        existing.loadedWeight += sWeight;
        existing.allocations.push(allocEntry);
        if (cAlias !== 'UNASSIGNED' && !existing.containers.includes(cAlias)) {
          existing.containers.push(cAlias);
        }
        const cn = cDoc?.containerNumber || s.containerNumber;
        if (cn && !existing.containerNumbers.includes(cn)) existing.containerNumbers.push(cn);
        const sl = cDoc?.shippingLine || s.shippingLine;
        if (sl && !existing.shippingLines.includes(sl)) existing.shippingLines.push(sl);
        if (!existing.whDoc && whMatch) existing.whDoc = whMatch;
        if (!existing.party && s.party) existing.party = s.party;
        if (!existing.mainMarka && s.mainMarka) existing.mainMarka = s.mainMarka;
        if (!existing.subMarka && s.subMarka) existing.subMarka = s.subMarka;
        if (s.rate && !existing.rates.includes(s.rate)) existing.rates.push(s.rate);
        if (s.remarks && !existing.remarks.includes(s.remarks)) existing.remarks.push(s.remarks);
      }
    }

    // Also include unloaded WarehouseReceipts (0 loaded) when viewing ALL containers so partial-zero WH entries are caught
    if (selectedContainer === 'ALL') {
      for (const wh of whReceipts) {
        const rNum = (wh.receipt || '').trim();
        if (!rNum) continue;
        const cleanR = rNum.toUpperCase();
        const effectiveWarehouse = normalizeWarehouseLabel(wh.warehouse || 'RS-21');
        const groupKey = `${effectiveWarehouse.toLowerCase()}___${cleanR}`;
        if (!groupedMap.has(groupKey)) {
          groupedMap.set(groupKey, {
            groupKey,
            receipt: rNum,
            warehouse: effectiveWarehouse,
            party: wh.party || '',
            mainMarka: wh.mainMarka || '',
            subMarka: wh.subMarka || '',
            commodity: wh.english || wh.commodity || '',
            loadingDate: wh.date || '',
            loadedQty: 0,
            loadedCbm: 0,
            loadedWeight: 0,
            containers: [],
            containerNumbers: [],
            shippingLines: [],
            rates: [],
            remarks: [],
            allocations: [],
            whDoc: wh,
          });
        }
      }
    }

    // 5. Evaluate discrepancies from actual received, loaded, and remaining metrics.
    const allEvaluatedItems: any[] = [];
    const dataErrors: any[] = [];
    const allMlItems: any[] = [];
    const auditRecords: IExceptionAuditRecord[] = [];
    const inventoryExceptionLogOps: any[] = [];
    const markaStatsMap = new Map<string, {
      marka: string;
      subMarkas: Set<string>;
      partyNames: Set<string>;
      warehouses: Set<string>;
      totalReceipts: number;
      exceptionCount: number;
      zeroExceptionCount: number;
      overclaimCount: number;
      densityAnomalyCount: number;
      criticalCount: number;
      totalCtnGap: number;
      totalCbmGap: number;
      totalWtGap: number;
      maxSeverityScore: number;
      sampleReceipts: Array<{ receipt: string; container: string; mlTraceType: string; mlSeverityScore: number; bCtn: number; bCbm: number; bWeight: number }>;
    }>();
    const containerStatsMap = new Map<string, {
      totalItems: number;
      mismatchCount: number;
      matchedCount: number;
      receivedCartons: number;
      loadedCartons: number;
      balanceCartons: number;
      receivedCbm: number;
      loadedCbm: number;
      balanceCbm: number;
      receivedWeight: number;
      loadedWeight: number;
      balanceWeight: number;
      categories: Record<string, number>;
    }>();

    let overallLoadedCartons = 0;
    let overallReceivedCartons = 0;
    let overallBalanceCartons = 0;
    let overallLoadedCbm = 0;
    let overallReceivedCbm = 0;
    let overallBalanceCbm = 0;
    let overallLoadedWeight = 0;
    let overallReceivedWeight = 0;
    let overallBalanceWeight = 0;
    let scopedReceiptCount = 0;
    let scopedPendingLoadingItems = 0;
    let scopedLoadedWithoutReceiptItems = 0;
    let scopedInvalidMetricItems = 0;
    const scopedPartyKeys = new Set<string>();
    const globalCategoryCounts: Record<string, number> = {};

    const selectedContainerUpper = selectedContainer !== 'ALL' ? selectedContainer.toUpperCase().trim() : '';

    for (const [groupKey, item] of groupedMap.entries()) {
      const wh = item.whDoc;
      const resolvedWh = resolveWarehouseActualMetrics(wh);
      const receivedQty = resolvedWh.qty;
      const receivedCbm = resolvedWh.cbm;
      const receivedWeight = resolvedWh.weight;

      const receivedMetrics = { ctn: receivedQty, cbm: receivedCbm, weight: receivedWeight };
      const receivedError = checkReceivedMetrics(receivedMetrics);
      const loadedMetrics = { ctn: item.loadedQty, cbm: item.loadedCbm, weight: item.loadedWeight };
      const availableMetrics = {
        ctn: Math.max(0, Number((receivedQty - item.loadedQty).toFixed(3))),
        cbm: Math.max(0, Number((receivedCbm - item.loadedCbm).toFixed(3))),
        weight: Math.max(0, Number((receivedWeight - item.loadedWeight).toFixed(3))),
      };
      const reconciliation = reconcileInventoryItem({
        receipt: item.receipt,
        itemName: item.commodity || wh?.english || wh?.commodity || '',
        sku: wh?.sku || item.commodity || wh?.english || '',
        warehouse: item.warehouse || wh?.warehouse || 'RS-21',
        received: receivedMetrics,
        loaded: loadedMetrics,
        availableToLoad: availableMetrics,
        containers: item.allocations.map((allocation) => ({
          container: allocation.container,
          containerNumber: allocation.containerNumber,
          loadingDate: allocation.loadingDate,
          ctn: allocation.qty,
          cbm: allocation.cbm,
          weight: allocation.weight,
        })),
      });
      const evalResult: IBalanceExceptionEvaluation = evaluateBalanceException(
        receivedMetrics,
        loadedMetrics,
        reconciliation.availableToLoad
      );
      if (evalResult.hasException && !receivedError.hasError) {
        inventoryExceptionLogOps.push({
          updateOne: {
            filter: { recordKey: groupKey },
            update: {
              $set: {
                receipt: item.receipt,
                itemName: item.commodity || wh?.english || wh?.commodity || '',
                sku: item.commodity || wh?.english || wh?.commodity || '',
                warehouse: item.warehouse || wh?.warehouse || 'RS-21',
                party: item.party || wh?.party || '',
                exceptionType: evalResult.category,
                received: receivedMetrics,
                loaded: loadedMetrics,
                availableToLoad: reconciliation.availableToLoad,
                variance: reconciliation.variance,
                containerBreakdown: reconciliation.containerBreakdown,
                status: 'UNRESOLVED',
                lastDetectedAt: new Date(),
                resolvedAt: null,
              },
              $setOnInsert: { firstDetectedAt: new Date() },
            },
            upsert: true,
          },
        });
      }
      const calculatedRemaining = {
        ctn: evalResult.ctn.remaining,
        cbm: evalResult.cbm.remaining,
        weight: evalResult.weight.remaining,
      };
      auditRecords.push({
        receipt: item.receipt,
        recordKey: groupKey,
        itemCode: extractCommodityCluster(item.commodity || wh?.english || wh?.commodity || ''),
        warehouse: item.warehouse || wh?.warehouse || 'RS-21',
        received: { ctn: receivedQty, cbm: receivedCbm, weight: receivedWeight },
        loaded: { ctn: item.loadedQty, cbm: item.loadedCbm, weight: item.loadedWeight },
        remaining: calculatedRemaining,
        discrepancy: {
          ctn: evalResult.ctn.balance,
          cbm: evalResult.cbm.balance,
          weight: evalResult.weight.balance,
        },
      });

      // Determine containers associated with this receipt
      const itemContainers = item.containers.length > 0 ? item.containers : ['IN WAREHOUSE'];

      // Check container filter if a specific container is selected
      const matchesContainerFilter =
        !selectedContainerUpper ||
        itemContainers.some((c) => c.toUpperCase().trim() === selectedContainerUpper);

      // Update per-container stats for all real containers carrying this receipt
      for (const cAlias of item.containers) {
        if (!containerStatsMap.has(cAlias)) {
          containerStatsMap.set(cAlias, {
            totalItems: 0,
            mismatchCount: 0,
            matchedCount: 0,
            receivedCartons: 0,
            loadedCartons: 0,
            balanceCartons: 0,
            receivedCbm: 0,
            loadedCbm: 0,
            balanceCbm: 0,
            receivedWeight: 0,
            loadedWeight: 0,
            balanceWeight: 0,
            categories: {},
          });
        }
        const cStats = containerStatsMap.get(cAlias)!;
        cStats.totalItems += 1;
        cStats.receivedCartons += evalResult.ctn.received;
        cStats.loadedCartons += evalResult.ctn.loaded;
        cStats.balanceCartons += evalResult.ctn.balance;
        cStats.receivedCbm = Number((cStats.receivedCbm + evalResult.cbm.received).toFixed(3));
        cStats.loadedCbm = Number((cStats.loadedCbm + evalResult.cbm.loaded).toFixed(3));
        cStats.balanceCbm = Number((cStats.balanceCbm + evalResult.cbm.balance).toFixed(3));
        cStats.receivedWeight = Number((cStats.receivedWeight + evalResult.weight.received).toFixed(2));
        cStats.loadedWeight = Number((cStats.loadedWeight + evalResult.weight.loaded).toFixed(2));
        cStats.balanceWeight = Number((cStats.balanceWeight + evalResult.weight.balance).toFixed(2));

        if (evalResult.hasException && !receivedError.hasError) {
          cStats.mismatchCount += 1;
          cStats.categories[evalResult.category] = (cStats.categories[evalResult.category] || 0) + 1;
        } else {
          cStats.matchedCount += 1;
        }
      }

      if (!matchesContainerFilter) continue;
      if (receivedError.hasError) {
        dataErrors.push({
          id: groupKey,
          receipt: item.receipt,
          warehouse: item.warehouse || wh?.warehouse || 'RS-21',
          party: item.party || wh?.party || 'General Party',
          commodity: item.commodity || wh?.english || wh?.commodity || 'General Goods',
          container: item.containers.length > 0 ? item.containers.join(', ') : 'NOT LOADED',
          loadingDate: item.loadingDate || wh?.date || '',
          received: receivedMetrics,
          loaded: loadedMetrics,
          remaining: availableMetrics,
          zeroUnits: receivedError.zeroUnits,
          errorType: 'INVALID_RECEIVED_METRICS',
          errorLabel: receivedError.label,
          errorMessage: receivedError.detail,
          canMatchLoad: false,
        });
      }
      scopedReceiptCount += 1;
      const partyKey = String(item.party || wh?.party || 'UNMARKED').trim().toUpperCase() || 'UNMARKED';
      scopedPartyKeys.add(partyKey);
      if ([calculatedRemaining.ctn, calculatedRemaining.cbm, calculatedRemaining.weight].some((value) => value > 0.001)) scopedPendingLoadingItems += 1;
      if (!wh) scopedLoadedWithoutReceiptItems += 1;
      if (
        receivedQty <= 0 || receivedCbm <= 0 || receivedWeight <= 0 ||
        item.loadedQty < 0 || item.loadedCbm < 0 || item.loadedWeight < 0
      ) {
        scopedInvalidMetricItems += 1;
      }

      overallReceivedCartons += evalResult.ctn.received;
      overallLoadedCartons += evalResult.ctn.loaded;
      overallBalanceCartons += evalResult.ctn.balance;
      overallReceivedCbm = Number((overallReceivedCbm + evalResult.cbm.received).toFixed(3));
      overallLoadedCbm = Number((overallLoadedCbm + evalResult.cbm.loaded).toFixed(3));
      overallBalanceCbm = Number((overallBalanceCbm + evalResult.cbm.balance).toFixed(3));
      overallReceivedWeight = Number((overallReceivedWeight + evalResult.weight.received).toFixed(2));
      overallLoadedWeight = Number((overallLoadedWeight + evalResult.weight.loaded).toFixed(2));
      overallBalanceWeight = Number((overallBalanceWeight + evalResult.weight.balance).toFixed(2));

      const whRemQty = calculatedRemaining.ctn;
      const whRemCbm = calculatedRemaining.cbm;
      const whRemWeight = calculatedRemaining.weight;

      const remainingMetrics = [whRemQty, whRemCbm, whRemWeight];
      const isFullyLoaded = remainingMetrics.every((value) => Math.abs(value) < 0.001);
      const hasAnyLoadedCargo = [item.loadedQty, item.loadedCbm, item.loadedWeight].some((value) => value > 0.001);
      const isPartiallyLoaded = hasAnyLoadedCargo && !isFullyLoaded;
      const loadState = isFullyLoaded ? 'FULLY_LOADED' : isPartiallyLoaded ? 'PARTLY_LOADED' : 'UNLOADED';

      const whRemaining = {
        qty: whRemQty,
        cbm: whRemCbm,
        weight: whRemWeight,
        status: wh?.status || (whRemQty > 0 ? 'In Stock' : 'Loaded Out'),
      };

      const accountedTotal = {
        ctn: item.loadedQty + whRemQty,
        cbm: Number((item.loadedCbm + whRemCbm).toFixed(3)),
        weight: Number((item.loadedWeight + whRemWeight).toFixed(2)),
      };

      const mlInsight = evaluateExceptionWithMl({
        evalResult,
        warehouse: item.warehouse || wh?.warehouse || 'RS-21',
        mainMarka: item.mainMarka || wh?.mainMarka || '',
        commodity: item.commodity || wh?.english || wh?.commodity || '',
        isFullyLoaded,
        isPartiallyLoaded,
        whRemaining,
        modelState: mlModelState,
      });

      // Track customer statistics by Marka (Customer identity = Marka)
      const rawMarka = String(item.mainMarka || wh?.mainMarka || '').trim();
      const rawSubMarka = String(item.subMarka || wh?.subMarka || '').trim();
      const markaDisplay = rawMarka && rawMarka !== '—' && rawMarka !== '-' ? rawMarka : (item.party || wh?.party || 'UNMARKED').trim() || 'UNMARKED';
      const markaKey = markaDisplay.toUpperCase();
      if (!markaStatsMap.has(markaKey)) {
        markaStatsMap.set(markaKey, {
          marka: markaDisplay,
          subMarkas: new Set<string>(),
          partyNames: new Set<string>(),
          warehouses: new Set<string>(),
          totalReceipts: 0,
          exceptionCount: 0,
          zeroExceptionCount: 0,
          overclaimCount: 0,
          densityAnomalyCount: 0,
          criticalCount: 0,
          totalCtnGap: 0,
          totalCbmGap: 0,
          totalWtGap: 0,
          maxSeverityScore: 0,
          sampleReceipts: [],
        });
      }
      const mStat = markaStatsMap.get(markaKey)!;
      mStat.totalReceipts += 1;
      if (rawSubMarka && rawSubMarka !== '—' && rawSubMarka !== '-') mStat.subMarkas.add(rawSubMarka);
      if (item.party || wh?.party) mStat.partyNames.add(String(item.party || wh?.party).trim());
      if (item.warehouse) mStat.warehouses.add(item.warehouse);

      if ((evalResult.hasException && !receivedError.hasError) || mlInsight.mlInjectedAnomaly) {
        mStat.exceptionCount += 1;
        if (evalResult.hasZeroException) mStat.zeroExceptionCount += 1;
        if (mlInsight.mlTraceType === 'SUPPLIER_OVERCLAIM_SUSPECT') mStat.overclaimCount += 1;
        if (mlInsight.mlTraceType === 'DENSITY_RATIO_ANOMALY') mStat.densityAnomalyCount += 1;
        if (mlInsight.mlPriority === 'CRITICAL') mStat.criticalCount += 1;
        mStat.totalCtnGap += Math.abs(evalResult.ctn.balance);
        mStat.totalCbmGap = Number((mStat.totalCbmGap + Math.abs(evalResult.cbm.balance)).toFixed(3));
        mStat.totalWtGap = Number((mStat.totalWtGap + Math.abs(evalResult.weight.balance)).toFixed(2));
        if (mlInsight.mlSeverityScore > mStat.maxSeverityScore) mStat.maxSeverityScore = mlInsight.mlSeverityScore;
        if (mStat.sampleReceipts.length < 5) {
          mStat.sampleReceipts.push({
            receipt: item.receipt,
            container: item.containers.length > 0 ? item.containers.join(', ') : 'IN WAREHOUSE',
            mlTraceType: mlInsight.mlTraceType,
            mlSeverityScore: mlInsight.mlSeverityScore,
            bCtn: evalResult.ctn.balance,
            bCbm: evalResult.cbm.balance,
            bWeight: evalResult.weight.balance,
          });
        }
      }

      if (receivedError.hasError || (!evalResult.hasException && !mlInsight.mlInjectedAnomaly)) {
        continue;
      }

      const primaryContainer =
        selectedContainerUpper && itemContainers.includes(selectedContainerUpper)
          ? selectedContainerUpper
          : itemContainers[0];
      const cDoc = containerMap.get(primaryContainer);

      const builtItem = {
        id: groupKey,
        container: item.containers.length > 0 ? item.containers.join(', ') : 'IN WAREHOUSE',
        primaryContainer,
        containers: item.containers,
        containerNumber: item.containerNumbers.join(', ') || cDoc?.containerNumber || '',
        shippingLine: item.shippingLines[0] || cDoc?.shippingLine || 'MSC',
        isFinalized: Boolean(cDoc?.isFinalized),
        planStatus: cDoc?.planStatus || (cDoc?.containerNumber ? 'Finalized' : 'Planning'),
        receipt: item.receipt,
        warehouse: item.warehouse || wh?.warehouse || 'RS-21',
        sku: wh?.sku || item.commodity || wh?.english || '',
        loadingDate: item.loadingDate || cDoc?.loadingDate || wh?.date || '',
        party: item.party || wh?.party || 'General Party',
        mainMarka: item.mainMarka || wh?.mainMarka || '—',
        subMarka: item.subMarka || wh?.subMarka || '—',
        commodity: item.commodity || wh?.english || wh?.commodity || 'General Goods',
        salesPerson: wh?.salesPerson || '',
        salesRate: wh?.salesRate || (item.rates.length > 0 ? item.rates[0] : ''),
        salesRemarks: wh?.salesRemarks || (item.remarks.length > 0 ? item.remarks[0] : ''),
        loadState,
        allocations: item.allocations,
        whRemaining,
        reconciliation,
        accountedTotal,
        whMetricSources: {
          ctn: resolvedWh.qtySource,
          cbm: resolvedWh.cbmSource,
          weight: resolvedWh.weightSource,
        },
        mlInsight,
        // CTN discrepancy: received - loaded - remaining
        rCtn: evalResult.ctn.received,
        lCtn: evalResult.ctn.loaded,
        bCtn: evalResult.ctn.balance,
        receivedCartons: evalResult.ctn.received,
        loadedCartons: evalResult.ctn.loaded,
        cartonDiff: evalResult.ctn.balance,
        isCartonZero: evalResult.ctn.isZero,
        // CBM discrepancy: received - loaded - remaining
        rCbm: evalResult.cbm.received,
        lCbm: evalResult.cbm.loaded,
        bCbm: evalResult.cbm.balance,
        receivedCbm: evalResult.cbm.received,
        loadedCbm: evalResult.cbm.loaded,
        cbmDiff: evalResult.cbm.balance,
        isCbmZero: evalResult.cbm.isZero,
        // Weight discrepancy: received - loaded - remaining
        rWeight: evalResult.weight.received,
        lWeight: evalResult.weight.loaded,
        bWeight: evalResult.weight.balance,
        receivedWeight: evalResult.weight.received,
        loadedWeight: evalResult.weight.loaded,
        weightDiff: evalResult.weight.balance,
        isWeightZero: evalResult.weight.isZero,
        // Exception details
        hasZeroException: evalResult.hasZeroException,
        hasOverloadException: evalResult.hasOverloadException,
        hasShortage: evalResult.hasShortage,
        hasExcessOverload: evalResult.hasExcessOverload,
        hasStandardException: evalResult.hasException,
        hasMlInjectedAnomaly: mlInsight.mlInjectedAnomaly,
        category: evalResult.hasException ? evalResult.category : mlInsight.mlTraceType,
        categoryLabel: evalResult.hasException
          ? evalResult.categoryLabel
          : mlInsight.mlTraceType === 'SUPPLIER_OVERCLAIM_SUSPECT'
          ? 'ML: Customer Over-Claim Suspect'
          : 'ML: Volumetric Density Drift',
        categoryGroup: evalResult.hasException ? evalResult.categoryGroup : 'ML_ANOMALY',
        summary: evalResult.hasException ? evalResult.summary : mlInsight.mlProbableCause,
        hasDiscrepancy: evalResult.hasException,
      };

      // Inject ALL ML-flagged + Standard exceptions into the new ML Anomaly tab
      allMlItems.push(builtItem);

      // Include every non-zero discrepancy in the standard report.
      if (!evalResult.hasException) {
        continue;
      }

      // Count category globally for matched filter scope
      globalCategoryCounts[evalResult.category] = (globalCategoryCounts[evalResult.category] || 0) + 1;
      globalCategoryCounts[evalResult.categoryGroup] = (globalCategoryCounts[evalResult.categoryGroup] || 0) + 1;

      allEvaluatedItems.push(builtItem);
    }

      if (inventoryExceptionLogOps.length > 0) {
        await InventoryExceptionLog.bulkWrite(inventoryExceptionLogOps, { ordered: false }).catch((logError) => {
          console.error('[Sales Exception Report] Failed to persist inventory exception feedback:', logError);
        });
      }
      const verifiedAuditRecords = await runNightlyMLDoubleCheck(
        auditRecords,
        createExceptionMlBaselineProvider(mlModelState),
        20
      );
      const auditByRecordKey = new Map(verifiedAuditRecords.map((record: any) => [record.recordKey, record]));
      for (const reportItem of allMlItems) {
        const verifiedRecord = auditByRecordKey.get(reportItem.id) as any;
        if (verifiedRecord) {
          reportItem.received = verifiedRecord.received;
          reportItem.loaded = verifiedRecord.loaded;
          reportItem.remaining = verifiedRecord.remaining;
          reportItem.diff = verifiedRecord.diff;
          reportItem.category = verifiedRecord.category;
          reportItem.categoryGroup = verifiedRecord.category;
          reportItem.hasShortage = verifiedRecord.hasShortage;
          reportItem.hasOverload = verifiedRecord.hasOverload;
          reportItem.hasOverloadException = verifiedRecord.hasOverload;
          reportItem.hasExcessOverload = verifiedRecord.hasOverload;
          reportItem.hasZeroException = verifiedRecord.isZeroSyncError;
          reportItem.isZeroSyncError = verifiedRecord.isZeroSyncError;
          reportItem.paramErrors = verifiedRecord.paramErrors;
          reportItem.mlAudit = verifiedRecord.mlAudit;
        }
      }
      const exceptionAudit = summarizeNightlyMLDoubleCheck(auditRecords, verifiedAuditRecords, 20);

      // Build container summary list
      const containerSummaries = Array.from(containerStatsMap.entries()).map(([cAlias, stats]) => {
        const cDoc = containerMap.get(cAlias);
        return {
          container: cAlias,
          containerNumber: cDoc?.containerNumber || '',
          shippingLine: cDoc?.shippingLine || 'MSC',
          warehouse: cDoc?.warehouse || 'China Warehouse',
          loadingDate: cDoc?.loadingDate || '',
          eta: (cDoc?.eta && cDoc.eta !== 'N/A') ? cDoc.eta : (cDoc?.destinationDate || 'Pending'),
          planStatus: cDoc?.planStatus || (cDoc?.containerNumber ? 'Finalized' : 'Planning'),
          isFinalized: Boolean(cDoc?.isFinalized),
          isDelivered: Boolean(cDoc?.isDelivered),
          totalItems: stats.totalItems,
          mismatchCount: stats.mismatchCount,
          matchedCount: stats.matchedCount,
          receivedCartons: stats.receivedCartons,
          loadedCartons: stats.loadedCartons,
          netCartonDiff: stats.balanceCartons,
          receivedCbm: stats.receivedCbm,
          loadedCbm: stats.loadedCbm,
          netCbmDiff: stats.balanceCbm,
          receivedWeight: stats.receivedWeight,
          loadedWeight: stats.loadedWeight,
          netWeightDiff: stats.balanceWeight,
          hasDiscrepancies: stats.mismatchCount > 0,
          categories: stats.categories,
        };
      });

      containerSummaries.sort((a, b) => b.mismatchCount - a.mismatchCount);

      const availableContainers = containerDocs.map((c) => {
        const stats = containerStatsMap.get(c.container.toUpperCase().trim());
        return {
          container: c.container,
          containerNumber: c.containerNumber || '',
          mismatchCount: stats?.mismatchCount || 0,
          matchedCount: stats?.matchedCount || 0,
          isFinalized: Boolean(c.isFinalized),
          planStatus: c.planStatus || 'Planning',
          loadingDate: c.loadingDate || '',
          shippingLine: c.shippingLine || 'MSC',
        };
      });

      const availableWarehouses = Array.from(
        new Set(
          [
            ...containerDocs.map((c) => normalizeWarehouseLabel(c.warehouse)).filter(Boolean),
            ...shipments.map((s) => normalizeWarehouseLabel(s.warehouse)).filter(Boolean),
            ...whReceipts.map((w) => normalizeWarehouseLabel(w.warehouse)).filter(Boolean),
          ]
        )
      );

      // Sort ML anomalies by Severity Score (CRITICAL -> HIGH -> MEDIUM)
      allMlItems.sort((a, b) => (b.mlInsight?.mlSeverityScore || 0) - (a.mlInsight?.mlSeverityScore || 0));

      // Build Customer Marka Anomaly Ranking (Customer identified by Marka)
      const markaRankings = Array.from(markaStatsMap.values())
        .filter((m) => m.exceptionCount > 0)
        .map((m) => {
          const anomalyRatePct = m.totalReceipts > 0 ? Math.round((m.exceptionCount / m.totalReceipts) * 100) : 0;
          const riskScore =
            m.exceptionCount * 16 +
            m.overclaimCount * 28 +
            m.criticalCount * 20 +
            m.densityAnomalyCount * 12;
          const riskTier =
            riskScore >= 100 || m.overclaimCount >= 2 || m.exceptionCount >= 6
              ? 'HIGH_RISK'
              : riskScore >= 45 || m.exceptionCount >= 3
              ? 'WATCHLIST'
              : 'MONITOR';
          return {
            marka: m.marka,
            subMarkas: Array.from(m.subMarkas).slice(0, 6),
            partyNames: Array.from(m.partyNames).slice(0, 4),
            warehouses: Array.from(m.warehouses),
            totalReceipts: m.totalReceipts,
            exceptionCount: m.exceptionCount,
            zeroExceptionCount: m.zeroExceptionCount,
            overclaimCount: m.overclaimCount,
            densityAnomalyCount: m.densityAnomalyCount,
            criticalCount: m.criticalCount,
            anomalyRatePct,
            totalCtnGap: m.totalCtnGap,
            totalCbmGap: m.totalCbmGap,
            totalWtGap: m.totalWtGap,
            maxSeverityScore: m.maxSeverityScore,
            riskScore,
            riskTier,
            sampleReceipts: m.sampleReceipts,
          };
        })
        .sort((a, b) => b.riskScore - a.riskScore || b.exceptionCount - a.exceptionCount)
        .slice(0, 120);

      // Build Container-Wise ML Anomaly Rankings (which container had which anomalies)
      const containerMlMap = new Map<string, {
        container: string;
        containerNumber: string;
        shippingLine: string;
        warehouse: string;
        loadingDate: string;
        totalAnomalyReceipts: number;
        overclaimCount: number;
        zeroExceptionCount: number;
        partialLoadCount: number;
        densityAnomalyCount: number;
        criticalCount: number;
        totalCtnGap: number;
        totalCbmGap: number;
        totalWtGap: number;
        maxSeverityScore: number;
        markasAffected: Set<string>;
        anomalies: Array<{
          receipt: string;
          marka: string;
          party: string;
          mlTraceType: string;
          mlPriority: string;
          mlSeverityScore: number;
          bCtn: number;
          bCbm: number;
          bWeight: number;
          mlProbableCause: string;
        }>;
      }>();

      for (const item of allMlItems) {
        const itemContainers: string[] = Array.isArray(item.containers) && item.containers.length > 0 ? item.containers : ['IN WAREHOUSE'];
        const ml = item.mlInsight || {};
        for (const cAlias of itemContainers) {
          const cDoc = containerMap.get(cAlias);
          if (!containerMlMap.has(cAlias)) {
            containerMlMap.set(cAlias, {
              container: cAlias,
              containerNumber: cDoc?.containerNumber || item.containerNumber || '',
              shippingLine: cDoc?.shippingLine || item.shippingLine || 'MSC',
              warehouse: cDoc?.warehouse || item.warehouse || 'RS-21',
              loadingDate: cDoc?.loadingDate || item.loadingDate || '',
              totalAnomalyReceipts: 0,
              overclaimCount: 0,
              zeroExceptionCount: 0,
              partialLoadCount: 0,
              densityAnomalyCount: 0,
              criticalCount: 0,
              totalCtnGap: 0,
              totalCbmGap: 0,
              totalWtGap: 0,
              maxSeverityScore: 0,
              markasAffected: new Set<string>(),
              anomalies: [],
            });
          }
          const cm = containerMlMap.get(cAlias)!;
          cm.totalAnomalyReceipts += 1;
          if (ml.mlTraceType === 'SUPPLIER_OVERCLAIM_SUSPECT') cm.overclaimCount += 1;
          if (item.hasZeroException) cm.zeroExceptionCount += 1;
          if (ml.mlTraceType === 'OVER_ALLOCATED_PARTIAL_LOAD') cm.partialLoadCount += 1;
          if (ml.mlTraceType === 'DENSITY_RATIO_ANOMALY') cm.densityAnomalyCount += 1;
          if (ml.mlPriority === 'CRITICAL') cm.criticalCount += 1;
          cm.totalCtnGap += Math.abs(item.bCtn || 0);
          cm.totalCbmGap = Number((cm.totalCbmGap + Math.abs(item.bCbm || 0)).toFixed(3));
          cm.totalWtGap = Number((cm.totalWtGap + Math.abs(item.bWeight || 0)).toFixed(2));
          if ((ml.mlSeverityScore || 0) > cm.maxSeverityScore) cm.maxSeverityScore = ml.mlSeverityScore || 0;
          const mLabel = item.mainMarka && item.mainMarka !== '—' ? item.mainMarka : item.party;
          if (mLabel) cm.markasAffected.add(mLabel);
          if (cm.anomalies.length < 15) {
            cm.anomalies.push({
              receipt: item.receipt,
              marka: mLabel || 'UNMARKED',
              party: item.party || '—',
              mlTraceType: ml.mlTraceType || 'ZERO_PARAMETER_EXCEPTION',
              mlPriority: ml.mlPriority || 'HIGH',
              mlSeverityScore: ml.mlSeverityScore || 70,
              bCtn: item.bCtn || 0,
              bCbm: item.bCbm || 0,
              bWeight: item.bWeight || 0,
              mlProbableCause: ml.mlProbableCause || item.summary || '',
            });
          }
        }
      }

      const containerMlRankings = Array.from(containerMlMap.values())
        .map((c) => {
          const riskScore =
            c.criticalCount * 22 +
            c.overclaimCount * 26 +
            c.totalAnomalyReceipts * 14 +
            c.densityAnomalyCount * 12;
          const riskTier =
            riskScore >= 120 || c.overclaimCount >= 2 || c.criticalCount >= 3
              ? 'HIGH_RISK'
              : riskScore >= 50 || c.totalAnomalyReceipts >= 3
              ? 'WATCHLIST'
              : 'MONITOR';
          return {
            ...c,
            markasAffected: Array.from(c.markasAffected).slice(0, 8),
            markasCount: c.markasAffected.size,
            riskScore,
            riskTier,
          };
        })
        .sort((a, b) => b.riskScore - a.riskScore || b.totalAnomalyReceipts - a.totalAnomalyReceipts)
        .slice(0, 120);

      const mlSummary = {
        totalMlFlagged: allMlItems.length,
        mlInjectedOnlyCount: allMlItems.filter((i) => i.hasMlInjectedAnomaly && !i.hasStandardException).length,
        overclaimSuspectCount: allMlItems.filter((i) => i.mlInsight?.mlTraceType === 'SUPPLIER_OVERCLAIM_SUSPECT').length,
        criticalPriorityCount: allMlItems.filter((i) => i.mlInsight?.mlPriority === 'CRITICAL').length,
        highRiskMarkasCount: markaRankings.filter((m) => m.riskTier === 'HIGH_RISK').length,
        flaggedMarkasTotal: markaRankings.length,
        flaggedContainersTotal: containerMlRankings.length,
        highRiskContainersCount: containerMlRankings.filter((c) => c.riskTier === 'HIGH_RISK').length,
      };

      const mlModelMeta = {
        version: mlModelState?.version || 'ml-exc-v3.0',
        trainedAt: mlModelState?.trainedAt || null,
        trainedSource: mlModelState?.trainedSource || 'nightly_12am_8am_ml',
        sampleCount: mlModelState?.sampleCount || 0,
        iterationsCompleted: mlModelState?.iterationsCompleted || 100,
        cumulativeIterations: mlModelState?.cumulativeIterations || 100,
        validationMaePct: mlModelState?.validationMaePct || 0,
        baselineGlobalMaePct: mlModelState?.baselineGlobalMaePct || 56,
        learningCurveImprovementPct: mlModelState?.learningCurveImprovementPct || 0,
        modelFitAccuracyPct: mlModelState?.modelFitAccuracyPct || 0,
        overfitGapPct: mlModelState?.overfitGapPct || 0,
        regularizationShrinkageK: mlModelState?.regularizationShrinkageK || 12,
        commodityClusterCount: Object.keys(mlModelState?.commodityBaselines || {}).length,
        markaBaselineCount: Object.keys(mlModelState?.markaBaselines || {}).length,
        globalMedianKgPerCbm: mlModelState?.globalMedianKgPerCbm || 225,
        globalMedianCbmPerCtn: mlModelState?.globalMedianCbmPerCtn || 0.08,
        feedbackLearnedCount: mlModelState?.feedbackLearnedCount || 0,
        lastRunDurationMs: mlModelState?.lastRunDurationMs || 0,
        lastMemoryMb: mlModelState?.lastMemoryMb || 0,
        hubConnected: Boolean(mlModelState?.hubConnected ?? true),
        tuneSchedule: 'Nightly 12:00 AM – 08:00 AM IST + Manual Developer Re-Tune',
      };

      const matchedTotal = Math.max(0, scopedReceiptCount - allEvaluatedItems.length - dataErrors.length);
      const loadStatusCounts = {
        ALL: allEvaluatedItems.length,
        FULLY_LOADED: allEvaluatedItems.filter((item) => item.loadState === 'FULLY_LOADED').length,
        PARTLY_LOADED: allEvaluatedItems.filter((item) => item.loadState === 'PARTLY_LOADED').length,
      };
      const discrepancyTypeCounts = {
        ALL: allEvaluatedItems.length,
        SHORTAGE: allEvaluatedItems.filter((item) => item.hasShortage).length,
        EXCESS_OVERLOAD: allEvaluatedItems.filter((item) => item.hasExcessOverload).length,
      };
      const parameterCounts = {
        CTN: allEvaluatedItems.filter((item) => Math.abs(item.bCtn) >= 0.001).length,
        CBM: allEvaluatedItems.filter((item) => Math.abs(item.bCbm) >= 0.001).length,
        WEIGHT: allEvaluatedItems.filter((item) => Math.abs(item.bWeight) >= 0.001).length,
        ZERO_SYNC: allEvaluatedItems.filter((item) => item.hasZeroException).length,
      };

      baseData = {
        summary: {
          totalParties: scopedPartyKeys.size,
          totalItems: scopedReceiptCount,
          totalPendingLoadingItems: scopedPendingLoadingItems,
          loadedWithoutWarehouseReceiptItems: scopedLoadedWithoutReceiptItems,
          invalidMetricItems: scopedInvalidMetricItems,
          dataErrorCount: dataErrors.length,
          totalContainers: containerDocs.length,
          containersWithMismatches: containerSummaries.filter((c) => c.mismatchCount > 0).length,
          totalMismatches: allEvaluatedItems.length,
          zeroExceptionsCount: allEvaluatedItems.filter((item) => item.hasZeroException).length,
          filteredMismatches: allEvaluatedItems.length,
          totalMatched: matchedTotal,
          overallLoadedCartons,
          overallReceivedCartons,
          netCartonDiff: overallBalanceCartons,
          overallLoadedCbm,
          overallReceivedCbm,
          netCbmDiff: overallBalanceCbm,
          overallLoadedWeight,
          overallReceivedWeight,
          netWeightDiff: overallBalanceWeight,
          categoryCounts: globalCategoryCounts,
          loadStatusCounts,
          discrepancyTypeCounts,
          parameterCounts,
        },
        mlSummary,
        mlModelMeta,
        exceptionAudit,
        containerSummaries,
        allEvaluatedItems,
        dataErrors,
        allMlItems,
        markaRankings,
        containerMlRankings,
        availableContainers,
        availableWarehouses,
      };
      exceptionBaseCache = { key: cacheKey, cachedAt: Date.now(), base: baseData };
    }

    if (summaryOnly) {
      return NextResponse.json({
        success: true,
        summary: baseData.summary,
        mlSummary: baseData.mlSummary,
        exceptionAudit: baseData.exceptionAudit,
      });
    }

    // Filter mismatch items by Category & Search Query cleanly from cached/computed base
    let filteredItems = baseData.allEvaluatedItems;
    let filteredMlItems = baseData.allMlItems;
    let filteredMarkaRankings = baseData.markaRankings;
    let filteredContainerMlRankings = baseData.containerMlRankings;

    if (selectedCategory !== 'ALL') {
      const selectedList = selectedCategory
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s && s !== 'ALL');

      if (selectedList.length > 0) {
        const selectedSet = new Set(selectedList);
        filteredItems = filteredItems.filter(
          (i) => selectedSet.has(i.categoryGroup) || selectedSet.has(i.category)
        );
      }
    }

    if (searchQuery) {
      const matchesSearch = (i: any) =>
        String(i.receipt || '').toLowerCase().includes(searchQuery) ||
        String(i.container || '').toLowerCase().includes(searchQuery) ||
        String(i.containerNumber || '').toLowerCase().includes(searchQuery) ||
        String(i.warehouse || '').toLowerCase().includes(searchQuery) ||
        String(i.shippingLine || '').toLowerCase().includes(searchQuery) ||
        String(i.party || '').toLowerCase().includes(searchQuery) ||
        String(i.mainMarka || '').toLowerCase().includes(searchQuery) ||
        String(i.subMarka || '').toLowerCase().includes(searchQuery) ||
        String(i.commodity || '').toLowerCase().includes(searchQuery) ||
        String(i.salesPerson || '').toLowerCase().includes(searchQuery) ||
        String(i.categoryLabel || '').toLowerCase().includes(searchQuery);

      filteredItems = filteredItems.filter(matchesSearch);
      filteredMlItems = filteredMlItems.filter(matchesSearch);
      filteredMarkaRankings = filteredMarkaRankings.filter(
        (m) =>
          String(m.marka || '').toLowerCase().includes(searchQuery) ||
          m.subMarkas.some((sm: string) => String(sm).toLowerCase().includes(searchQuery)) ||
          m.partyNames.some((p: string) => String(p).toLowerCase().includes(searchQuery)) ||
          m.sampleReceipts.some((sr: any) => String(sr.receipt || '').toLowerCase().includes(searchQuery))
      );
      filteredContainerMlRankings = filteredContainerMlRankings.filter(
        (c) =>
          String(c.container || '').toLowerCase().includes(searchQuery) ||
          String(c.containerNumber || '').toLowerCase().includes(searchQuery) ||
          String(c.warehouse || '').toLowerCase().includes(searchQuery) ||
          c.markasAffected.some((mk: string) => String(mk).toLowerCase().includes(searchQuery)) ||
          c.anomalies.some((a: any) => String(a.receipt || '').toLowerCase().includes(searchQuery))
      );
    }

    return NextResponse.json({
      success: true,
      summary: {
        ...baseData.summary,
        filteredMismatches: filteredItems.length,
      },
      mlSummary: baseData.mlSummary,
      mlModelMeta: baseData.mlModelMeta,
      exceptionAudit: baseData.exceptionAudit,
      containerSummaries: baseData.containerSummaries,
      items: filteredItems,
      dataErrors: baseData.dataErrors,
      mlItems: filteredMlItems,
      markaRankings: filteredMarkaRankings,
      containerMlRankings: filteredContainerMlRankings,
      availableContainers: baseData.availableContainers,
      availableWarehouses: baseData.availableWarehouses,
    });
  } catch (error: any) {
    console.error('Exception Report API Error:', error);
    return NextResponse.json(
      { error: error?.message || 'Failed to generate Exception Report' },
      { status: 500 }
    );
  }
}
