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
  displayCostPerKg?: number;
  todayEstimatedPerKg?: number;
  actualBoePerKg?: number;
  estimatedTotalDutyInr?: number;
  pastAvgPerKg?: number;
  avgSampleCount?: number;
  pastMinPerKg?: number;
  minTouchCount?: number;
  pastMaxPerKg?: number;
  maxTouchCount?: number;
  todayVsAvgRatio?: number;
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
    receiptProfiles: {},
  };
  try {
    const fp = path.join(process.cwd(), 'ml_customs', 'data', 'item_cost_tags.json');
    if (fs.existsSync(fp)) {
      const parsed = JSON.parse(fs.readFileSync(fp, 'utf8'));
      out.receiptTags = parsed.receiptTags || {};
      out.itemTags = parsed.itemTags || {};
      out.hsnBenchmarks = parsed.hsnBenchmarks || {};
      // Build 4-digit & 2-digit HSN chapter fallback index
      for (const [hsn, bench] of Object.entries(out.hsnBenchmarks)) {
        const ch4 = hsn.slice(0, 4);
        const ch2 = hsn.slice(0, 2);
        if (ch4 && !out.ch4Benchmarks[ch4]) out.ch4Benchmarks[ch4] = bench;
        if (ch2 && !out.ch4Benchmarks[ch2]) out.ch4Benchmarks[ch2] = bench;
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

export function resolveRowCostTag(input: {
  receipt?: string;
  commodity?: string;
  mainMarka?: string;
  warehouse?: string;
  date?: string;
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

  // 1. Resolve Cost Tag (MongoDB -> receiptTags -> itemTags -> HSN8 -> HSN4/Ch2 -> Universal Fallback)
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
      const avgVal = Number(hb?.avg || 24.5);
      const minVal = Number(hb?.min || 16.0);
      const maxVal = Number(hb?.max || 42.0);
      const avgCnt = Number(hb?.avgSampleCount || 1);
      const minCnt = Number(hb?.minTouchCount || 1);
      const maxCnt = Number(hb?.maxTouchCount || 1);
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
        displayCostPerKg: avgVal,
        todayEstimatedPerKg: avgVal,
        pastAvgPerKg: avgVal,
        avgSampleCount: avgCnt,
        pastMinPerKg: minVal,
        minTouchCount: minCnt,
        pastMaxPerKg: maxVal,
        maxTouchCount: maxCnt,
        todayVsAvgRatio: 1.0,
        deltaVsAvgPct: 0,
        whyChangedReasons: [
          `BCD ${bcdGuess}% + SWS ${swsGuess}%${caidcGuess ? ' + CAIDC 5%' : ''} + IGST 18%${hsnKey ? ` (HSN ${hsnKey})` : ''}`,
          hb ? `Chapter/HSN benchmark (${avgCnt}x records)` : 'Live new-arrival baseline estimate',
        ],
      };
      costTag = `[ESTIMATED_ML] Cost ₹${avgVal}/kg | AVG ₹${avgVal} (${avgCnt}x) · MIN ₹${minVal} (${minCnt}x) · MAX ₹${maxVal} (${maxCnt}x)`;
    }
  }

  // 2. Resolve Party Profile Tag (MongoDB -> receiptProfiles -> Instant New-Arrival Fallback)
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
        resolvedPartyLabel: `${mk} (Unclustered / New Entry)`,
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
      };
      partyProfileTag = `[NEW PARTY • 1x Receipt] ${mk} | Stock: 1 in WH`;
    }
  }

  return { costTag, costTagDetails, partyProfileTag, partyProfileDetails };
}
