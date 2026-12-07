import fs from 'fs';
import path from 'path';

export interface ICostTagDetails {
  mode: 'ACTUAL_BOE' | 'ESTIMATED_ML';
  hsnCode?: string;
  bcdRate?: number;
  swsRate?: number;
  caidcRate?: number;
  igstRate?: number;
  upliftPct?: number;
  densityKgPerCbm?: number;
  displayCostPerKg?: number;
  todayEstimatedPerKg?: number;
  actualBoePerKg?: number;
  displayCostPerCbm?: number;
  todayEstimatedPerCbm?: number;
  actualBoePerCbm?: number;
  estimatedTotalDutyInr?: number;
  minTotalKgInr?: number;
  avgTotalKgInr?: number;
  maxTotalKgInr?: number;
  minTotalCbmInr?: number;
  avgTotalCbmInr?: number;
  maxTotalCbmInr?: number;
  todayTotalCbmInr?: number;
  itemWeightKg?: number;
  itemVolumeCbm?: number;
  pastAvgPerKg?: number;
  avgSampleCount?: number;
  pastMinPerKg?: number;
  minTouchCount?: number;
  pastMaxPerKg?: number;
  maxTouchCount?: number;
  pastAvgPerCbm?: number;
  avgCbmSampleCount?: number;
  pastMinPerCbm?: number;
  minCbmTouchCount?: number;
  pastMaxPerCbm?: number;
  maxCbmTouchCount?: number;
  todayVsAvgRatio?: number;
  todayVsAvgCbmRatio?: number;
  deltaVsAvgPct?: number;
  whyChangedReasons?: string[];
  updatedAt?: string;
}

export interface IPartyActiveItem {
  receipt: string;
  stage: 'IN_CONTAINER' | 'IN_WAREHOUSE' | 'DELIVERED';
  container?: string;
  warehouse?: string;
  commodity?: string;
  mark?: string;
  ctn?: number;
  date?: string;
}

export interface IPartyProfileDetails {
  partyProfileId: string;
  resolvedPartyLabel: string;
  markaPrefix?: string;
  itemCodeSuffixMap?: Record<string, string>;
  tier: 'NEW PARTY' | 'REPEAT PARTY' | 'VIP REPEAT';
  isNewParty: boolean;
  totalReceipts: number;
  inContainerCount: number;
  inWarehouseCount: number;
  deliveredCount: number;
  tradeLines: string[];
  linePurity?: number;
  confidence?: number;
  markasUsed: string[];
  subMarkasUsed?: string[];
  lastContainer?: string;
  lastShipmentDate?: string;
  lastCommodity?: string;
  activeNonDeliveredItems?: IPartyActiveItem[];
  deliveredHistoryItems?: IPartyActiveItem[];
  updatedAt?: string;
}

interface ICombinedCache {
  loadedAt: number;
  receiptTags: Record<string, { costTag: string; costTagDetails: ICostTagDetails }>;
  itemTags: Record<string, { costTag: string; costTagDetails: ICostTagDetails }>;
  hsnBenchmarks: Record<string, any>;
  ch4Benchmarks: Record<string, any>;
  hsnCbmBenchmarks: Record<string, any>;
  ch4CbmBenchmarks: Record<string, any>;
  receiptProfiles: Record<string, { partyProfileTag: string; partyProfileDetails: IPartyProfileDetails }>;
}

let cachedData: ICombinedCache | null = null;
const CACHE_TTL_MS = 60 * 1000;

function loadCombinedCache(): ICombinedCache {
  if (cachedData && Date.now() - cachedData.loadedAt < CACHE_TTL_MS) {
    return cachedData;
  }
  const out: ICombinedCache = {
    loadedAt: Date.now(),
    receiptTags: {},
    itemTags: {},
    hsnBenchmarks: {},
    ch4Benchmarks: {},
    hsnCbmBenchmarks: {},
    ch4CbmBenchmarks: {},
    receiptProfiles: {},
  };
  try {
    const fp = path.join(process.cwd(), 'ml_customs', 'data', 'item_cost_tags.json');
    if (fs.existsSync(fp)) {
      const parsed = JSON.parse(fs.readFileSync(fp, 'utf8'));
      out.receiptTags = parsed.receiptTags || {};
      out.itemTags = parsed.itemTags || {};
      out.hsnBenchmarks = parsed.hsnBenchmarks || {};
      out.hsnCbmBenchmarks = parsed.hsnCbmBenchmarks || {};
      for (const [hsn, bench] of Object.entries(out.hsnBenchmarks)) {
        const ch4 = hsn.slice(0, 4);
        const ch2 = hsn.slice(0, 2);
        if (ch4 && !out.ch4Benchmarks[ch4]) out.ch4Benchmarks[ch4] = bench;
        if (ch2 && !out.ch4Benchmarks[ch2]) out.ch4Benchmarks[ch2] = bench;
      }
      for (const [hsn, bench] of Object.entries(out.hsnCbmBenchmarks)) {
        const ch4 = hsn.slice(0, 4);
        const ch2 = hsn.slice(0, 2);
        if (ch4 && !out.ch4CbmBenchmarks[ch4]) out.ch4CbmBenchmarks[ch4] = bench;
        if (ch2 && !out.ch4CbmBenchmarks[ch2]) out.ch4CbmBenchmarks[ch2] = bench;
      }
    }
  } catch {
    // non-fatal
  }
  try {
    const pp = path.join(process.cwd(), 'ml_customs', 'data', 'party_profiles.json');
    if (fs.existsSync(pp)) {
      const parsedP = JSON.parse(fs.readFileSync(pp, 'utf8'));
      out.receiptProfiles = parsedP.receiptProfiles || {};
    }
  } catch {
    // non-fatal
  }
  cachedData = out;
  return out;
}

function parsePositiveNum(v: any): number {
  const n = Number(String(v ?? '').replace(/[^\d.]/g, ''));
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export function resolveRowCostTag(input: {
  receipt?: string;
  commodity?: string;
  mainMarka?: string;
  warehouse?: string;
  date?: string;
  weight?: any;
  volume?: any;
  existingCostTag?: string;
  existingCostTagDetails?: ICostTagDetails | null;
  existingPartyProfileTag?: string;
  existingPartyProfileDetails?: IPartyProfileDetails | null;
  hsnCode?: string;
}): {
  costTag: string;
  costTagDetails: ICostTagDetails | null;
  partyProfileTag: string;
  partyProfileDetails: IPartyProfileDetails | null;
} {
  const cache = loadCombinedCache();
  const recKey = String(input.receipt || '').trim();
  const itemKey = String(input.commodity || '').trim().toUpperCase();
  const hsnKey = String(input.hsnCode || '').replace(/\D/g, '').slice(0, 8);
  const wtKg = parsePositiveNum(input.weight);
  const volCbm = parsePositiveNum(input.volume);
  const density = wtKg > 0 && volCbm > 0.01 ? Math.max(60, Math.min(950, wtKg / volCbm)) : 245;

  // 1. Resolve Cost Tag (MongoDB -> receiptTags -> itemTags -> HSN8 -> HSN4/Ch2 -> Live New-Arrival Baseline)
  let costTag = input.existingCostTag || '';
  let costTagDetails: ICostTagDetails | null = input.existingCostTagDetails || null;

  if (!costTag || !costTagDetails) {
    if (recKey && cache.receiptTags[recKey]) {
      costTag = cache.receiptTags[recKey].costTag;
      costTagDetails = cache.receiptTags[recKey].costTagDetails;
    } else if (itemKey && cache.itemTags[itemKey]) {
      costTag = cache.itemTags[itemKey].costTag;
      costTagDetails = cache.itemTags[itemKey].costTagDetails;
    } else {
      const hb =
        (hsnKey && cache.hsnBenchmarks[hsnKey]) ||
        (hsnKey.length >= 4 && cache.ch4Benchmarks[hsnKey.slice(0, 4)]) ||
        (hsnKey.length >= 2 && cache.ch4Benchmarks[hsnKey.slice(0, 2)]) ||
        null;
      const hbCbm =
        (hsnKey && cache.hsnCbmBenchmarks[hsnKey]) ||
        (hsnKey.length >= 4 && cache.ch4CbmBenchmarks[hsnKey.slice(0, 4)]) ||
        (hsnKey.length >= 2 && cache.ch4CbmBenchmarks[hsnKey.slice(0, 2)]) ||
        null;

      const avgVal = Number(hb?.avg || 24.5);
      const minVal = Number(hb?.min || 16.0);
      const maxVal = Number(hb?.max || 42.0);
      const avgCnt = Number(hb?.avgSampleCount || 1);
      const minCnt = Number(hb?.minTouchCount || 1);
      const maxCnt = Number(hb?.maxTouchCount || 1);

      const cbmDisp = Number((avgVal * density).toFixed(2));
      const cbmAvg = Number(hbCbm?.avg || cbmDisp);
      const cbmMin = Number(hbCbm?.min || Number((minVal * density).toFixed(2)));
      const cbmMax = Number(hbCbm?.max || Number((maxVal * density).toFixed(2)));

      const bcdGuess = hsnKey.startsWith('94') ? 20 : hsnKey.startsWith('73') || hsnKey.startsWith('84') ? 10 : 15;
      const caidcGuess = hsnKey.startsWith('94') ? 5 : 0;
      const swsGuess = caidcGuess > 0 ? 0 : 10;
      costTagDetails = {
        mode: 'ESTIMATED_ML',
        hsnCode: hsnKey || '99999999',
        bcdRate: bcdGuess,
        swsRate: swsGuess,
        caidcRate: caidcGuess,
        igstRate: 18,
        upliftPct: 8.5,
        densityKgPerCbm: Number(density.toFixed(1)),
        displayCostPerKg: avgVal,
        todayEstimatedPerKg: avgVal,
        displayCostPerCbm: cbmDisp,
        todayEstimatedPerCbm: cbmDisp,
        pastAvgPerKg: avgVal,
        avgSampleCount: avgCnt,
        pastMinPerKg: minVal,
        minTouchCount: minCnt,
        pastMaxPerKg: maxVal,
        maxTouchCount: maxCnt,
        pastAvgPerCbm: cbmAvg,
        avgCbmSampleCount: Number(hbCbm?.avgSampleCount || avgCnt),
        pastMinPerCbm: cbmMin,
        minCbmTouchCount: Number(hbCbm?.minTouchCount || minCnt),
        pastMaxPerCbm: cbmMax,
        maxCbmTouchCount: Number(hbCbm?.maxTouchCount || maxCnt),
        minTotalKgInr: wtKg > 0 ? Number((minVal * wtKg).toFixed(2)) : 0,
        avgTotalKgInr: wtKg > 0 ? Number((avgVal * wtKg).toFixed(2)) : 0,
        maxTotalKgInr: wtKg > 0 ? Number((maxVal * wtKg).toFixed(2)) : 0,
        estimatedTotalDutyInr: wtKg > 0 ? Number((avgVal * wtKg).toFixed(2)) : (volCbm > 0 ? Number((cbmDisp * volCbm).toFixed(2)) : 0),
        minTotalCbmInr: volCbm > 0 ? Number((cbmMin * volCbm).toFixed(2)) : 0,
        avgTotalCbmInr: volCbm > 0 ? Number((cbmAvg * volCbm).toFixed(2)) : 0,
        maxTotalCbmInr: volCbm > 0 ? Number((cbmMax * volCbm).toFixed(2)) : 0,
        todayTotalCbmInr: volCbm > 0 ? Number((cbmDisp * volCbm).toFixed(2)) : 0,
        itemWeightKg: wtKg,
        itemVolumeCbm: volCbm,
        todayVsAvgRatio: 1.0,
        todayVsAvgCbmRatio: cbmAvg > 0 ? Number((cbmDisp / cbmAvg).toFixed(2)) : 1.0,
        deltaVsAvgPct: 0,
        whyChangedReasons: [
          `BCD ${bcdGuess}% + SWS ${swsGuess}%${caidcGuess ? ' + CAIDC 5%' : ''} + IGST 18%${hsnKey ? ` (HSN ${hsnKey})` : ''}`,
          `Density ${density.toFixed(0)} kg/CBM · Est ₹${cbmDisp.toLocaleString()}/CBM`,
        ],
      };
      costTag = `[ESTIMATED_ML] ₹${avgVal}/kg · ₹${cbmDisp}/CBM | AVG ₹${avgVal}/kg (${avgCnt}x) · MIN ₹${minVal} (${minCnt}x) · MAX ₹${maxVal} (${maxCnt}x)`;
    }
  } else if (costTagDetails && !costTagDetails.displayCostPerCbm) {
    // Enrich legacy per-KG-only cached MongoDB tag with live Per-CBM volumetric math
    const kgCost = Number(costTagDetails.displayCostPerKg || 0);
    const cbmCost = Number((kgCost * density).toFixed(2));
    costTagDetails = {
      ...costTagDetails,
      densityKgPerCbm: Number(density.toFixed(1)),
      displayCostPerCbm: cbmCost,
      todayEstimatedPerCbm: cbmCost,
      pastAvgPerCbm: Number(((costTagDetails.pastAvgPerKg || kgCost) * density).toFixed(2)),
      pastMinPerCbm: Number(((costTagDetails.pastMinPerKg || kgCost) * density).toFixed(2)),
      pastMaxPerCbm: Number(((costTagDetails.pastMaxPerKg || kgCost) * density).toFixed(2)),
    };
  }

  // Always compute exact Total Amounts (MIN, AVG, MAX, Today) * item's live KG & CBM
  if (costTagDetails && (wtKg > 0 || volCbm > 0)) {
    const kDisp = Number(costTagDetails.displayCostPerKg || 0);
    const kMin = Number(costTagDetails.pastMinPerKg || kDisp);
    const kAvg = Number(costTagDetails.pastAvgPerKg || kDisp);
    const kMax = Number(costTagDetails.pastMaxPerKg || kDisp);
    const cDisp = Number(costTagDetails.displayCostPerCbm || kDisp * density);
    const cMin = Number(costTagDetails.pastMinPerCbm || kMin * density);
    const cAvg = Number(costTagDetails.pastAvgPerCbm || kAvg * density);
    const cMax = Number(costTagDetails.pastMaxPerCbm || kMax * density);
    costTagDetails = {
      ...costTagDetails,
      itemWeightKg: wtKg || costTagDetails.itemWeightKg || 0,
      itemVolumeCbm: volCbm || costTagDetails.itemVolumeCbm || 0,
      minTotalKgInr: costTagDetails.minTotalKgInr || (wtKg > 0 ? Number((kMin * wtKg).toFixed(2)) : 0),
      avgTotalKgInr: costTagDetails.avgTotalKgInr || (wtKg > 0 ? Number((kAvg * wtKg).toFixed(2)) : 0),
      maxTotalKgInr: costTagDetails.maxTotalKgInr || (wtKg > 0 ? Number((kMax * wtKg).toFixed(2)) : 0),
      estimatedTotalDutyInr: costTagDetails.estimatedTotalDutyInr || (wtKg > 0 ? Number((kDisp * wtKg).toFixed(2)) : (volCbm > 0 ? Number((cDisp * volCbm).toFixed(2)) : 0)),
      minTotalCbmInr: costTagDetails.minTotalCbmInr || (volCbm > 0 ? Number((cMin * volCbm).toFixed(2)) : 0),
      avgTotalCbmInr: costTagDetails.avgTotalCbmInr || (volCbm > 0 ? Number((cAvg * volCbm).toFixed(2)) : 0),
      maxTotalCbmInr: costTagDetails.maxTotalCbmInr || (volCbm > 0 ? Number((cMax * volCbm).toFixed(2)) : 0),
      todayTotalCbmInr: costTagDetails.todayTotalCbmInr || (volCbm > 0 ? Number((cDisp * volCbm).toFixed(2)) : 0),
    };
  }

  // 2. Resolve Party Profile Tag
  let partyProfileTag = input.existingPartyProfileTag || '';
  let partyProfileDetails: IPartyProfileDetails | null = input.existingPartyProfileDetails || null;

  if (!partyProfileTag || !partyProfileDetails) {
    if (recKey && cache.receiptProfiles[recKey]) {
      partyProfileTag = cache.receiptProfiles[recKey].partyProfileTag;
      partyProfileDetails = cache.receiptProfiles[recKey].partyProfileDetails;
    } else if (input.mainMarka || input.commodity) {
      const mk = String(input.mainMarka || 'NEW MARK').trim().toUpperCase();
      partyProfileDetails = {
        partyProfileId: 'PTY-NEW',
        resolvedPartyLabel: `${mk} (New / Unclustered)`,
        tier: 'NEW PARTY',
        isNewParty: true,
        totalReceipts: 1,
        inContainerCount: 0,
        inWarehouseCount: 1,
        deliveredCount: 0,
        tradeLines: [itemKey.slice(0, 24) || 'GENERAL_CARGO'],
        markasUsed: mk ? [mk] : [],
        lastContainer: 'In Warehouse',
        lastShipmentDate: input.date || '',
        lastCommodity: input.commodity || '',
        activeNonDeliveredItems: recKey
          ? [
              {
                receipt: recKey,
                stage: 'IN_WAREHOUSE',
                warehouse: input.warehouse || '',
                commodity: input.commodity || '',
                mark: mk,
                date: input.date || '',
              },
            ]
          : [],
        deliveredHistoryItems: [],
      };
      partyProfileTag = `[NEW PARTY • 1x Receipt] ${mk} | Stock: 1 in WH`;
    }
  }

  return { costTag, costTagDetails, partyProfileTag, partyProfileDetails };
}
