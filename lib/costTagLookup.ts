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

interface ICostTagCache {
  loadedAt: number;
  receiptTags: Record<string, { costTag: string; costTagDetails: ICostTagDetails }>;
  itemTags: Record<string, { costTag: string; costTagDetails: ICostTagDetails }>;
  hsnBenchmarks: Record<string, any>;
}

let cachedTags: ICostTagCache | null = null;
const CACHE_TTL_MS = 60 * 1000;

function loadCostTagCache(): ICostTagCache {
  if (cachedTags && Date.now() - cachedTags.loadedAt < CACHE_TTL_MS) {
    return cachedTags;
  }
  const empty: ICostTagCache = {
    loadedAt: Date.now(),
    receiptTags: {},
    itemTags: {},
    hsnBenchmarks: {},
  };
  try {
    const fp = path.join(process.cwd(), 'ml_customs', 'data', 'item_cost_tags.json');
    if (fs.existsSync(fp)) {
      const parsed = JSON.parse(fs.readFileSync(fp, 'utf8'));
      cachedTags = {
        loadedAt: Date.now(),
        receiptTags: parsed.receiptTags || {},
        itemTags: parsed.itemTags || {},
        hsnBenchmarks: parsed.hsnBenchmarks || {},
      };
      return cachedTags;
    }
  } catch {
    // Non-fatal fallback
  }
  cachedTags = empty;
  return empty;
}

export function resolveRowCostTag(input: {
  receipt?: string;
  commodity?: string;
  existingCostTag?: string;
  existingCostTagDetails?: ICostTagDetails | null;
  hsnCode?: string;
}): { costTag: string; costTagDetails: ICostTagDetails | null } {
  if (input.existingCostTag && input.existingCostTagDetails) {
    return {
      costTag: input.existingCostTag,
      costTagDetails: input.existingCostTagDetails,
    };
  }
  const cache = loadCostTagCache();
  const recKey = String(input.receipt || '').trim();
  if (recKey && cache.receiptTags[recKey]) {
    return cache.receiptTags[recKey];
  }
  const itemKey = String(input.commodity || '').trim().toUpperCase();
  if (itemKey && cache.itemTags[itemKey]) {
    return cache.itemTags[itemKey];
  }
  const hsnKey = String(input.hsnCode || '').trim();
  if (hsnKey && cache.hsnBenchmarks[hsnKey]) {
    const hb = cache.hsnBenchmarks[hsnKey];
    const details: ICostTagDetails = {
      mode: 'ESTIMATED_ML',
      hsnCode: hsnKey,
      displayCostPerKg: hb.avg || 0,
      todayEstimatedPerKg: hb.avg || 0,
      pastAvgPerKg: hb.avg || 0,
      avgSampleCount: hb.avgSampleCount || 0,
      pastMinPerKg: hb.min || 0,
      minTouchCount: hb.minTouchCount || 0,
      pastMaxPerKg: hb.max || 0,
      maxTouchCount: hb.maxTouchCount || 0,
      todayVsAvgRatio: 1.0,
      deltaVsAvgPct: 0,
      whyChangedReasons: [`HSN ${hsnKey} historical benchmark (${hb.avgSampleCount || 0}x records)`],
    };
    return {
      costTag: `[ESTIMATED_ML] Cost ₹${details.displayCostPerKg}/kg | HSN ${hsnKey} | AVG ₹${details.pastAvgPerKg} (${details.avgSampleCount}x) · MIN ₹${details.pastMinPerKg} (${details.minTouchCount}x) · MAX ₹${details.pastMaxPerKg} (${details.maxTouchCount}x)`,
      costTagDetails: details,
    };
  }
  return { costTag: input.existingCostTag || '', costTagDetails: input.existingCostTagDetails || null };
}
