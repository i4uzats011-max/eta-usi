import fs from 'fs';
import path from 'path';

export interface ICostTagDetails {
  mode: 'ESTIMATED_ML' | 'ACTUAL_BOE';
  deliveryStatus?: 'DELIVERED' | 'ACTIVE';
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
  dutyPerKg?: number;
  dutyMinPerKg?: number;
  dutyAvgPerKg?: number;
  dutyMaxPerKg?: number;
  dutyPerCbm?: number;
  dutyMinPerCbm?: number;
  dutyAvgPerCbm?: number;
  dutyMaxPerCbm?: number;
  otherPerKg?: number;
  otherMinPerKg?: number;
  otherAvgPerKg?: number;
  otherMaxPerKg?: number;
  otherPerCbm?: number;
  otherMinPerCbm?: number;
  otherAvgPerCbm?: number;
  otherMaxPerCbm?: number;
  otherContainerBreakdown?: {
    shippingLine?: string;
    routeMode?: string;
    shippingLineBaseInr?: number;
    shippingLineActual12Inr?: number;
    chaMinInr?: number;
    chaAvgInr?: number;
    chaMaxInr?: number;
    otherAvgContainerInr?: number;
  };
  totalEstPerKg?: number;
  totalMinPerKg?: number;
  totalAvgPerKg?: number;
  totalMaxPerKg?: number;
  totalEstPerCbm?: number;
  totalMinPerCbm?: number;
  totalAvgPerCbm?: number;
  totalMaxPerCbm?: number;
  aboveStd15kCbm?: boolean;
  stdBenchmarkBand?: string;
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
  isDelivered?: boolean;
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
  const density = wtKg > 0 && volCbm > 0.05 ? Math.max(80, Math.min(650, wtKg / volCbm)) : 245;

  // 1. Resolve Cost Tag (Fresh local cache preferred when stale DB tag has legacy corrupted outlier > ₹450/kg or > ₹1.5L/CBM)
  let costTag = input.existingCostTag || '';
  let costTagDetails: ICostTagDetails | null = input.existingCostTagDetails || null;
  const isStaleOutlier = Boolean(
    costTagDetails &&
      (Number(costTagDetails.displayCostPerKg || 0) > 450 ||
        Number(costTagDetails.displayCostPerCbm || 0) > 150000 ||
        Number(costTagDetails.pastAvgPerKg || 0) > 450)
  );

  if (!costTag || !costTagDetails || isStaleOutlier) {
    if (recKey && cache.receiptTags[recKey]) {
      costTag = cache.receiptTags[recKey].costTag;
      costTagDetails = cache.receiptTags[recKey].costTagDetails;
    } else if (itemKey && cache.itemTags[itemKey]) {
      costTag = cache.itemTags[itemKey].costTag;
      costTagDetails = cache.itemTags[itemKey].costTagDetails;
    } else if (!costTag || !costTagDetails || isStaleOutlier) {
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
        deliveryStatus: input.isDelivered ? 'DELIVERED' : 'ACTIVE',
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
      costTag = `[ESTIMATED_ML${input.isDelivered ? ' · DELIVERED EST' : ''}] ₹${avgVal}/kg · ₹${cbmDisp}/CBM | AVG ₹${avgVal}/kg (${avgCnt}x) · MIN ₹${minVal} (${minCnt}x) · MAX ₹${maxVal} (${maxCnt}x)`;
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
  // AND enforce ESTIMATED_ML mode strictly (never expose ACTUAL_BOE / actualBoePerKg externally)
  if (costTagDetails) {
    const estKg = Number(costTagDetails.todayEstimatedPerKg || costTagDetails.displayCostPerKg || costTagDetails.pastAvgPerKg || 0);
    const estCbm = Number(costTagDetails.todayEstimatedPerCbm || (estKg > 0 ? Number((estKg * density).toFixed(2)) : 0));
    const wasDelivered = Boolean(input.isDelivered || costTagDetails.deliveryStatus === 'DELIVERED');
    // Populate Duty / Other / Total fields if missing from older cached doc
    const otherMinCbm = Number(costTagDetails.otherMinPerCbm ?? 1397);
    const otherAvgCbm = Number(costTagDetails.otherAvgPerCbm ?? costTagDetails.otherPerCbm ?? 1886);
    const otherMaxCbm = Number(costTagDetails.otherMaxPerCbm ?? 2523);
    const otherMinKg = Number(costTagDetails.otherMinPerKg ?? 4.91);
    const otherAvgKg = Number(costTagDetails.otherAvgPerKg ?? costTagDetails.otherPerKg ?? 6.63);
    const otherMaxKg = Number(costTagDetails.otherMaxPerKg ?? 8.86);

    const hasExplicitDuty = Number(costTagDetails.dutyPerCbm || 0) > 0;
    const dutyCbm = hasExplicitDuty ? Number(costTagDetails.dutyPerCbm) : estCbm;
    const dutyKg = Number(costTagDetails.dutyPerKg || 0) > 0 ? Number(costTagDetails.dutyPerKg) : estKg;
    const totEstCbm = Number(costTagDetails.totalEstPerCbm || (hasExplicitDuty ? dutyCbm + otherAvgCbm : estCbm));
    const totEstKg = Number(costTagDetails.totalEstPerKg || (Number(costTagDetails.dutyPerKg || 0) > 0 ? dutyKg + otherAvgKg : estKg));

    costTagDetails = {
      ...costTagDetails,
      mode: 'ESTIMATED_ML',
      deliveryStatus: wasDelivered ? 'DELIVERED' : 'ACTIVE',
      displayCostPerKg: totEstKg,
      todayEstimatedPerKg: totEstKg,
      actualBoePerKg: undefined,
      displayCostPerCbm: totEstCbm,
      todayEstimatedPerCbm: totEstCbm,
      actualBoePerCbm: undefined,
      dutyPerKg: dutyKg,
      dutyMinPerKg: Number(costTagDetails.dutyMinPerKg ?? costTagDetails.pastMinPerKg ?? dutyKg),
      dutyAvgPerKg: Number(costTagDetails.dutyAvgPerKg ?? costTagDetails.pastAvgPerKg ?? dutyKg),
      dutyMaxPerKg: Number(costTagDetails.dutyMaxPerKg ?? costTagDetails.pastMaxPerKg ?? dutyKg),
      dutyPerCbm: dutyCbm,
      dutyMinPerCbm: Number(costTagDetails.dutyMinPerCbm ?? costTagDetails.pastMinPerCbm ?? dutyCbm),
      dutyAvgPerCbm: Number(costTagDetails.dutyAvgPerCbm ?? costTagDetails.pastAvgPerCbm ?? dutyCbm),
      dutyMaxPerCbm: Number(costTagDetails.dutyMaxPerCbm ?? costTagDetails.pastMaxPerCbm ?? dutyCbm),
      otherPerKg: otherAvgKg,
      otherMinPerKg: otherMinKg,
      otherAvgPerKg: otherAvgKg,
      otherMaxPerKg: otherMaxKg,
      otherPerCbm: otherAvgCbm,
      otherMinPerCbm: otherMinCbm,
      otherAvgPerCbm: otherAvgCbm,
      otherMaxPerCbm: otherMaxCbm,
      totalEstPerKg: totEstKg,
      totalMinPerKg: Number(costTagDetails.totalMinPerKg ?? Number(((costTagDetails.dutyMinPerKg ?? dutyKg) + otherMinKg).toFixed(2))),
      totalAvgPerKg: Number(costTagDetails.totalAvgPerKg ?? Number(((costTagDetails.dutyAvgPerKg ?? dutyKg) + otherAvgKg).toFixed(2))),
      totalMaxPerKg: Number(costTagDetails.totalMaxPerKg ?? Number(((costTagDetails.dutyMaxPerKg ?? dutyKg) + otherMaxKg).toFixed(2))),
      totalEstPerCbm: totEstCbm,
      totalMinPerCbm: Number(costTagDetails.totalMinPerCbm ?? Number(((costTagDetails.dutyMinPerCbm ?? dutyCbm) + otherMinCbm).toFixed(2))),
      totalAvgPerCbm: Number(costTagDetails.totalAvgPerCbm ?? Number(((costTagDetails.dutyAvgPerCbm ?? dutyCbm) + otherAvgCbm).toFixed(2))),
      totalMaxPerCbm: Number(costTagDetails.totalMaxPerCbm ?? Number(((costTagDetails.dutyMaxPerCbm ?? dutyCbm) + otherMaxCbm).toFixed(2))),
      aboveStd15kCbm: Boolean(totEstCbm > 15000),
      stdBenchmarkBand: '12000-15000',
    };
    if (costTag && /ACTUAL_BOE/i.test(costTag)) {
      costTag = costTag
        .replace(/\[ACTUAL_BOE[^\]]*\]/gi, `[ESTIMATED_ML${wasDelivered ? ' · DELIVERED EST' : ''}]`)
        .replace(/₹[\d.]+\/kg\s*·\s*₹[\d.]+\/CBM/, `₹${estKg}/kg · ₹${estCbm}/CBM`);
    } else if (wasDelivered && costTag && !/DELIVERED EST/i.test(costTag)) {
      costTag = costTag.replace(/\[ESTIMATED_ML\]/gi, '[ESTIMATED_ML · DELIVERED EST]');
    }
  }

  if (costTagDetails && (wtKg > 0 || volCbm > 0)) {
    const kDisp = Number(costTagDetails.todayEstimatedPerKg || costTagDetails.displayCostPerKg || 0);
    const kMin = Number(costTagDetails.pastMinPerKg || kDisp);
    const kAvg = Number(costTagDetails.pastAvgPerKg || kDisp);
    const kMax = Number(costTagDetails.pastMaxPerKg || kDisp);
    const cDisp = Number(costTagDetails.todayEstimatedPerCbm || costTagDetails.displayCostPerCbm || kDisp * density);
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
      estimatedTotalDutyInr: wtKg > 0 ? Number((kDisp * wtKg).toFixed(2)) : (volCbm > 0 ? Number((cDisp * volCbm).toFixed(2)) : 0),
      minTotalCbmInr: costTagDetails.minTotalCbmInr || (volCbm > 0 ? Number((cMin * volCbm).toFixed(2)) : 0),
      avgTotalCbmInr: costTagDetails.avgTotalCbmInr || (volCbm > 0 ? Number((cAvg * volCbm).toFixed(2)) : 0),
      maxTotalCbmInr: costTagDetails.maxTotalCbmInr || (volCbm > 0 ? Number((cMax * volCbm).toFixed(2)) : 0),
      todayTotalCbmInr: volCbm > 0 ? Number((cDisp * volCbm).toFixed(2)) : 0,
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

let cachedRenameMap: { loadedAt: number; mappings: Record<string, any> } | null = null;

export function lookupCustomsRenameSuggestion(itemName?: string): {
  suggestedCustomsName?: string;
  splitParts?: string[];
  hsnCode?: string;
  uqc?: string;
  bisRNumber?: string;
} | null {
  const key = String(itemName || '').trim().toUpperCase();
  if (!key) return null;
  if (!cachedRenameMap || Date.now() - cachedRenameMap.loadedAt > CACHE_TTL_MS) {
    let mappings: Record<string, any> = {};
    try {
      const rp = path.join(process.cwd(), 'ml_customs', 'data', 'item_rename_suggestions.json');
      if (fs.existsSync(rp)) {
        const parsed = JSON.parse(fs.readFileSync(rp, 'utf8'));
        mappings = parsed.mappings || {};
      }
    } catch {
      // non-fatal
    }
    cachedRenameMap = { loadedAt: Date.now(), mappings };
  }
  const hit = cachedRenameMap.mappings[key];
  if (hit) return hit;
  // Soft partial match if key starts with or shares strong prefix
  const tokens = key.split(/\s+/).filter((t) => t.length >= 3);
  if (tokens.length >= 2) {
    for (const [k, v] of Object.entries(cachedRenameMap.mappings)) {
      if (tokens.every((t) => k.includes(t))) return v;
    }
  }
  return null;
}

let cachedPartyPresets: { loadedAt: number; data: any } | null = null;
export function loadClearancePartyPresets(): {
  shippers: Array<{ id: string; name: string; text: string; source?: string }>;
  consignees: Array<{ id: string; name: string; text: string; source?: string }>;
  portsOfDischarge: string[];
  finalDestinations: string[];
} {
  if (!cachedPartyPresets || Date.now() - cachedPartyPresets.loadedAt > CACHE_TTL_MS) {
    let data: any = { shippers: [], consignees: [], portsOfDischarge: [], finalDestinations: [] };
    try {
      const pp = path.join(process.cwd(), 'ml_customs', 'data', 'clearance_party_presets.json');
      if (fs.existsSync(pp)) {
        data = JSON.parse(fs.readFileSync(pp, 'utf8'));
      }
    } catch {
      // non-fatal
    }
    cachedPartyPresets = { loadedAt: Date.now(), data };
  }
  return {
    shippers: Array.isArray(cachedPartyPresets.data?.shippers) ? cachedPartyPresets.data.shippers : [],
    consignees: Array.isArray(cachedPartyPresets.data?.consignees) ? cachedPartyPresets.data.consignees : [],
    portsOfDischarge: Array.isArray(cachedPartyPresets.data?.portsOfDischarge) ? cachedPartyPresets.data.portsOfDischarge : [],
    finalDestinations: Array.isArray(cachedPartyPresets.data?.finalDestinations) ? cachedPartyPresets.data.finalDestinations : [],
  };
}

let cachedExpansionData: { loadedAt: number; rules: Record<string, any>; images: Record<string, string> } | null = null;
export function lookupPackingExpansionAndImage(itemName?: string): {
  rule: any | null;
  imageDataUrl: string;
} {
  const key = String(itemName || '').trim().toUpperCase();
  if (!cachedExpansionData || Date.now() - cachedExpansionData.loadedAt > CACHE_TTL_MS) {
    let rules: Record<string, any> = {};
    let images: Record<string, string> = {};
    try {
      const rp = path.join(process.cwd(), 'ml_customs', 'data', 'packing_expansion_rules.json');
      if (fs.existsSync(rp)) rules = JSON.parse(fs.readFileSync(rp, 'utf8')).rules || {};
      const ip = path.join(process.cwd(), 'ml_customs', 'data', 'item_image_index.json');
      if (fs.existsSync(ip)) images = JSON.parse(fs.readFileSync(ip, 'utf8')).images || {};
    } catch {
      // non-fatal
    }
    cachedExpansionData = { loadedAt: Date.now(), rules, images };
  }
  if (!key) return { rule: null, imageDataUrl: '' };

  let rule = cachedExpansionData.rules[key] || null;
  if (!rule) {
    const tokens = key.split(/\s+/).filter((t) => t.length >= 3);
    if (tokens.length > 0) {
      for (const [k, v] of Object.entries(cachedExpansionData.rules)) {
        if (tokens.every((t) => k.includes(t))) {
          rule = v;
          break;
        }
      }
    }
  }

  let imgFile = cachedExpansionData.images[key] || '';
  if (!imgFile) {
    const tokens = key.split(/\s+/).filter((t) => t.length >= 3);
    if (tokens.length > 0) {
      for (const [k, f] of Object.entries(cachedExpansionData.images)) {
        if (tokens.some((t) => k.includes(t))) {
          imgFile = f;
          break;
        }
      }
    }
  }

  let imageDataUrl = '';
  if (imgFile) {
    try {
      const fullImg = path.join(process.cwd(), 'ml_customs', 'data', 'product_images', imgFile);
      if (fs.existsSync(fullImg)) {
        const b64 = fs.readFileSync(fullImg).toString('base64');
        const ext = imgFile.toLowerCase().endsWith('.png') ? 'png' : 'jpeg';
        imageDataUrl = `data:image/${ext};base64,${b64}`;
      }
    } catch {
      // non-fatal
    }
  }
  return { rule, imageDataUrl };
}
