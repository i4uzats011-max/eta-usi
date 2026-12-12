import fs from 'fs';
import path from 'path';
import Container from '@/models/Container';
import Shipment from '@/models/Shipment';
import WarehouseReceipt from '@/models/WarehouseReceipt';
import InventoryExceptionLog from '@/models/InventoryExceptionLog';
import Warehouse from '@/models/Warehouse';
import LoadingPlanPrediction, { IPredictedLoadingItem } from '@/models/LoadingPlanPrediction';
import LoadingPlanModelState from '@/models/LoadingPlanModelState';
import AiCommodityBisCache from '@/models/AiCommodityBisCache';
import { TradeNewsModel, fetchAndStoreTradeNews } from '@/lib/tradeNewsService';
import {
  ITfLiveNewsVector,
  scoreItemsWithTensorFlow,
  trainTfLoadingPlanNetwork,
} from '@/lib/tfLoadingPlanOptimizer';
import { parseMetricNumber, calculateReceiptBalance } from '@/lib/metricUtils';
import {
  canonicalizeMlWarehouseName,
  CargoTypeNormalized,
  evaluateItemCustomsRisk,
  FORTY_FT_SPECS,
  normalizeCargoType,
  resolveWarehouseGroup,
} from '@/lib/customsRulesEngine';
import { parseSalesHeadRemarkSignals } from '@/lib/salesClearanceRemarkEngine';
import { resolveRowCostTag } from '@/lib/costTagLookup';

export interface ICompulsoryLoadingRule {
  plannedQty?: number;
  plannedCbm?: number;
  plannedWeightKg?: number;
  mode?: 'FULLY' | 'PARTLY';
  targetContainerSlot?: number; // 1 = P1, 2 = P2, ...; undefined/0 = AUTO
}

export interface IPredictLoadingPlanOptions {
  warehouseGroup?: 'ALL' | 'YIWU_GROUP' | 'GUANGZHOU_GROUP' | string;
  selectedWarehouses?: string[]; // Exact warehouse names chosen by user (e.g. ['AS-14', 'YW-55'] or ['RS-21'])
  warehouseContainerCounts?: Record<string, number>; // Exact container count per group or warehouse
  targetCbm?: number;
  maxCbm?: number;
  spaceUtilizationPct?: number; // e.g. 80..101 (% of 68 CBM)
  weightUtilizationPct?: number; // e.g. 60..102 (% of 28,000 kg)
  tareWeightKg?: number;
  targetMaxPayloadKg?: number;
  hardMaxPayloadKg?: number;
  maxGrossWeightKg?: number;
  fifoWeight?: number; // 0..1 (default 0.65)
  customerVelocityWeight?: number; // 0..1 (Priority 4: Fast-moving customer turnaround)
  spaceWeightBalance?: number; // 0 = Max Space/CBM, 0.5 = Balanced Both (Recommended), 1 = Max Weight/KG
  riskSplitEnabled?: boolean;
  maxRiskyCbmRatio?: number;
  mandatoryParties?: string[]; // Customer/Party names locked to be loaded first compulsorily
  mandatoryPartyRules?: Record<string, { mode?: 'FULLY' | 'PARTLY'; targetContainerSlot?: number }>;
  mandatoryReceiptIds?: string[]; // Exact WarehouseReceipt IDs or receipt numbers locked to load first
  mandatoryReceiptOverrides?: Record<string, ICompulsoryLoadingRule>; // Optional CTN/CBM/Weight + FULLY/PARTLY + Target Container rules
  blockedReceiptIds?: string[]; // Receipts explicitly blocked from loading in P1..Pn
  blockedParties?: string[]; // Parties/Markas explicitly blocked from loading in P1..Pn
  blockedCommodities?: string[]; // Commodity/item keywords explicitly blocked from loading in P1..Pn
  bestLoadingPlanAutopilot?: boolean; // Autonomous zero-manual-parameter Best ML Plan mode
  targetWeightDensityKgPerCbm?: number; // Target cargo Weight Density (kg/m³, ideal 412 kg/m³ = 28t/68m³)
  containersPerGroup?: number; // exact number of containers user wants (1..10)
  batchPrefix?: string; // e.g. 'NIGHTLY-AUTO' vs default 'LP-BATCH'
  createdBy?: string;
}

interface IEnrichedBalanceCandidate {
  receiptId: string;
  receipt: string;
  warehouse: string;
  warehouseGroup: string;
  groupLabel: string;
  date: string;
  effectiveSortDateMs: number;
  dateAnomaly: boolean;
  fifoAgeDays: number;
  fifoRank: number;
  party: string;
  mainMarka: string;
  subMarka: string;
  packaging: string;
  commodity: string;
  english: string;
  chinese: string;
  itemUse: string;
  hsnCode: string;
  notes: string;
  remarks: string;
  isLabblerGoods: boolean;
  cargoType: CargoTypeNormalized;
  itemCategory: string;
  riskLevel: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  riskScore: number;
  unitDriftScore: number;
  packagingVarianceFlag: boolean;
  isRisky: boolean;
  requiresPartialLoad: boolean;
  recommendedMaxFractionPerContainer: number;
  maxSingleItemCbmInContainer: number;
  indiaCustomsRule: string;
  chinaCustomsRule: string;
  chinaExportTaxFlag?: boolean;
  chinaExportTaxReason?: string;
  riskReasons: string[];
  availableQty: number;
  availableCbm: number;
  availableWeightKg: number;
  cbmPerCtn: number;
  wtPerCtn: number;
  densityKgPerCbm: number;
  isAlreadyPartial: boolean;
  inLastPlanRecently: boolean;
  mlPredictedLoadProb: number;
  mlPredictedSplitRatio: number;
  mlSelectionScore: number;
  fifoScore: number;
  anomalyDetected: boolean;
  anomalyScore: number;
  anomalyReasons: string[];
  nlpPredictedRiskClass: string;
  nlpRiskConfidence: number;
  stackingClusterId: number;
  stackingClusterLabel: string;
  stackingZone: string;
  tfLoadScore: number;
  tfRiskAdjustedSplit: number;
  tfRuleRiskIndex: number;
  gnnNodeKey: string;
  customerVelocityScore: number;
  salesStatus: string;
  costTag?: string;
  costTagDetails?: any;
}

function parseSafeReceiptDateMs(rawDate?: string, fallbackDate?: Date | string): { ms: number; anomaly: boolean; displayDate: string } {
  const s = String(rawDate || '').trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) {
    const dt = new Date(s.slice(0, 10) + 'T00:00:00Z');
    const yr = dt.getUTCFullYear();
    if (!isNaN(dt.getTime()) && yr >= 2020 && yr <= 2035) {
      return { ms: dt.getTime(), anomaly: false, displayDate: s.slice(0, 10) };
    }
    const fb = fallbackDate ? new Date(fallbackDate) : new Date();
    return {
      ms: isNaN(fb.getTime()) ? Date.now() : fb.getTime(),
      anomaly: true,
      displayDate: s.slice(0, 10) || fb.toISOString().slice(0, 10),
    };
  }
  const fb = fallbackDate ? new Date(fallbackDate) : new Date();
  const safeFb = isNaN(fb.getTime()) ? new Date() : fb;
  return {
    ms: safeFb.getTime(),
    anomaly: Boolean(s),
    displayDate: s || safeFb.toISOString().slice(0, 10),
  };
}

function sigmoid(z: number): number {
  const clamped = Math.max(-20, Math.min(20, z));
  return 1 / (1 + Math.exp(-clamped));
}

function loadTrainedJsonFallback(): any | null {
  try {
    const p = path.join(process.cwd(), 'ml', 'trained_loading_plan_model.json');
    if (fs.existsSync(p)) {
      return JSON.parse(fs.readFileSync(p, 'utf8'));
    }
  } catch {
    // non-fatal
  }
  return null;
}

/**
 * Real-time TF-IDF + LogisticRegression NLP scoring on bilingual EN/CN item descriptions, remarks, and packaging.
 */
function scoreItemWithNlp(
  text: string,
  nlpModel: any
): { predictedClass: string; confidence: number; highRiskProb: number } {
  if (!nlpModel || !nlpModel.idfWeights || !nlpModel.classCoefficients) {
    return { predictedClass: 'LOW_GENERAL', confidence: 0.7, highRiskProb: 0.1 };
  }
  const tokens = String(text || '')
    .toLowerCase()
    .split(/[^a-z0-9\u4e00-\u9fff]+/)
    .filter(Boolean);
  if (tokens.length === 0) {
    return { predictedClass: 'LOW_GENERAL', confidence: 0.7, highRiskProb: 0.1 };
  }

  // Unigrams + bigrams TF-IDF
  const counts = new Map<string, number>();
  for (let i = 0; i < tokens.length; i++) {
    counts.set(tokens[i], (counts.get(tokens[i]) || 0) + 1);
    if (i + 1 < tokens.length) {
      const bg = `${tokens[i]} ${tokens[i + 1]}`;
      counts.set(bg, (counts.get(bg) || 0) + 1);
    }
  }

  const idfWeights: Record<string, number> = nlpModel.idfWeights || {};
  const vec = new Map<string, number>();
  let normSq = 0;
  for (const [tok, tf] of counts.entries()) {
    const idf = idfWeights[tok];
    if (idf !== undefined) {
      const val = (1 + Math.log(tf)) * idf;
      vec.set(tok, val);
      normSq += val * val;
    }
  }
  const norm = Math.sqrt(Math.max(1e-8, normSq));

  const classes: string[] = nlpModel.classes || ['LOW_GENERAL'];
  const logits: Record<string, number> = {};
  let maxLogit = -Infinity;

  for (const cls of classes) {
    let z = Number(nlpModel.classIntercepts?.[cls] ?? 0);
    const coefs: Record<string, number> = nlpModel.classCoefficients?.[cls] || {};
    for (const [tok, w] of vec.entries()) {
      if (coefs[tok] !== undefined) {
        z += (w / norm) * coefs[tok];
      }
    }
    logits[cls] = z;
    if (z > maxLogit) maxLogit = z;
  }

  let expSum = 0;
  const probs: Record<string, number> = {};
  for (const cls of classes) {
    const e = Math.exp(Math.max(-20, Math.min(20, logits[cls] - maxLogit)));
    probs[cls] = e;
    expSum += e;
  }
  let bestCls = classes[0];
  let bestProb = 0;
  for (const cls of classes) {
    probs[cls] /= Math.max(1e-8, expSum);
    if (probs[cls] > bestProb) {
      bestProb = probs[cls];
      bestCls = cls;
    }
  }
  const highRiskProb = Number(probs['HIGH_CUSTOMS_RISK'] || 0) + Number(probs['MEDIUM_BIS_RMS'] || 0) * 0.5;
  return {
    predictedClass: bestCls,
    confidence: Math.round(bestProb * 1000) / 1000,
    highRiskProb: Math.round(highRiskProb * 1000) / 1000,
  };
}

/**
 * Unsupervised Anomaly Detector combining IsolationForest category bounds, dimension/density Z-scores,
 * placeholder dates, China portal mismatches, and sales data-entry discrepancy flags.
 */
function detectItemAnomalies(
  rawReceipt: any,
  metrics: {
    cbmPerCtn: number;
    wtPerCtn: number;
    densityKgPerCbm: number;
    availQty: number;
    availCbm: number;
    availWeightKg: number;
    dateAnomaly: boolean;
    fifoAgeDays: number;
    itemCategory: string;
    riskScore: number;
  },
  anomalyModel: any
): { anomalyDetected: boolean; anomalyScore: number; anomalyReasons: string[] } {
  const reasons: string[] = [];
  let score = 0;

  if (metrics.dateAnomaly) {
    score += 28;
    reasons.push('Placeholder or invalid receipt date detected');
  }
  if (rawReceipt.hasMismatch) {
    score += 38;
    reasons.push('China warehouse sync mismatch flagged');
  }
  if (rawReceipt.chinaStockState === 1) {
    score += 30;
    reasons.push('China portal shows Out of Stock (已出库) while DB shows remaining balance');
  }
  if (rawReceipt.salesDiscrepancy?.hasDiscrepancy) {
    score += 42;
    reasons.push(`Data entry discrepancy flagged: ${rawReceipt.salesDiscrepancy.remarks || 'Check CTN/CBM/KG'}`);
  }
  if (metrics.availWeightKg > 12000) {
    score += 24;
    reasons.push(`Extremely heavy single lot (${Math.round(metrics.availWeightKg)} kg)`);
  }
  if (metrics.availCbm > 35) {
    score += 20;
    reasons.push(`Oversized single lot (${metrics.availCbm.toFixed(1)} CBM)`);
  }

  const gDens = anomalyModel?.globalDensityBounds;
  if (gDens) {
    if (metrics.densityKgPerCbm < Math.max(15, gDens.min * 0.45)) {
      score += 26;
      reasons.push(`Unusually low density (${Math.round(metrics.densityKgPerCbm)} kg/CBM)`);
    } else if (metrics.densityKgPerCbm > Math.min(3500, gDens.max * 1.35)) {
      score += 28;
      reasons.push(`Unusually high density (${Math.round(metrics.densityKgPerCbm)} kg/CBM)`);
    }
  }

  const catStat = anomalyModel?.categoryStats?.[metrics.itemCategory];
  if (catStat && catStat.sampleCount >= 5) {
    const z = Math.abs(metrics.densityKgPerCbm - catStat.densityMean) / Math.max(30, catStat.densityStd);
    if (z > 2.6) {
      score += 20;
      reasons.push(`Category density outlier (z=${z.toFixed(1)} vs ${metrics.itemCategory})`);
    }
  }

  if (metrics.fifoAgeDays > 160 && !metrics.dateAnomaly) {
    score += 14;
    reasons.push(`Stale stock (> ${metrics.fifoAgeDays} days in warehouse)`);
  }

  const finalScore = Math.min(100, Math.round(score));
  return {
    anomalyDetected: finalScore >= 25,
    anomalyScore: finalScore,
    anomalyReasons: reasons,
  };
}

/**
 * Assigns an item to its nearest KMeans stacking cluster using dimensions (cbm/ctn),
 * weight (wt/ctn & density), and item type (normal/custom/copy/battery + riskScore).
 */
function assignStackingCluster(
  item: {
    cbmPerCtn: number;
    wtPerCtn: number;
    densityKgPerCbm: number;
    riskScore: number;
    cargoType: string;
  },
  clusteringModel: any
): { clusterId: number; label: string; stackingZone: string } {
  const clusters: any[] = clusteringModel?.clusters || [];
  const means: number[] = clusteringModel?.featureMeans || [];
  const stds: number[] = clusteringModel?.featureStds || [];
  const featureWeights: number[] = clusteringModel?.featureWeights || [];

  if (clusters.length === 0 || means.length < 3 || stds.length < 3) {
    if (item.densityKgPerCbm >= 480 || item.wtPerCtn >= 45) {
      return { clusterId: 0, label: `Floor Heavy Base (${item.cargoType.toUpperCase()})`, stackingZone: 'FLOOR_HEAVY' };
    }
    if (item.densityKgPerCbm >= 300) {
      return { clusterId: 1, label: `Lower Dense Stack (${item.cargoType.toUpperCase()})`, stackingZone: 'LOWER_DENSE' };
    }
    if (item.densityKgPerCbm < 200) {
      return { clusterId: 3, label: `Upper Light Filler (${item.cargoType.toUpperCase()})`, stackingZone: 'UPPER_LIGHT' };
    }
    return { clusterId: 2, label: `Mid Standard Carton (${item.cargoType.toUpperCase()})`, stackingZone: 'MID_STANDARD' };
  }

  const rawVec =
    means.length === 4
      ? [
          item.densityKgPerCbm >= 412 ? 2 : item.densityKgPerCbm >= 220 ? 1 : 0,
          item.riskScore >= 55 ? 1 : 0,
          Math.log1p(Math.max(0, Math.min(5000, item.densityKgPerCbm))),
          item.riskScore / 100,
        ]
      : means.length === 3
      ? [
          Math.log1p(Math.max(0, Math.min(5000, item.densityKgPerCbm))),
          Math.log1p(Math.max(0, Math.min(10, item.cbmPerCtn))),
          item.riskScore / 100,
        ]
      : [
          Math.log1p(Math.max(0, Math.min(10, item.cbmPerCtn))),
          Math.log1p(Math.max(0, Math.min(5000, item.wtPerCtn))),
          Math.log1p(Math.max(0, Math.min(5000, item.densityKgPerCbm))),
          item.riskScore / 100,
          item.cargoType === 'custom' ? 1 : 0,
          item.cargoType === 'copy' ? 1 : 0,
          item.cargoType === 'battery' ? 1 : 0,
        ];
  const scaled = rawVec.map((v, i) => ((v - means[i]) / Math.max(1e-3, stds[i])) * (featureWeights[i] ?? 1));

  const coreClusters = clusters.filter((c) => Number(c.clusterId) >= 0 && !c.isOutlierCluster);
  const outlierCluster = clusters.find((c) => Number(c.clusterId) === -1 || c.isOutlierCluster);
  const candidatePool = coreClusters.length > 0 ? coreClusters : clusters;

  let bestCluster = candidatePool[0];
  let bestDistSq = Infinity;
  for (const c of candidatePool) {
    const cent: number[] = c.centroidScaled || [];
    if (cent.length !== scaled.length) continue;
    let distSq = 0;
    for (let i = 0; i < scaled.length; i++) {
      const d = scaled[i] - cent[i];
      distSq += d * d;
    }
    if (distSq < bestDistSq) {
      bestDistSq = distSq;
      bestCluster = c;
    }
  }

  // DBSCAN outlier check: if distance exceeds learned dense core radius, isolate as outlier cluster
  const bestDist = Math.sqrt(bestDistSq);
  const radius = Number(bestCluster?.radiusScaled || 0);
  if (outlierCluster && radius > 0 && bestDist > radius * 1.25) {
    bestCluster = outlierCluster;
  }

  return {
    clusterId: Number(bestCluster.clusterId ?? 0),
    label: String(bestCluster.label || 'Standard Stack'),
    stackingZone: String(bestCluster.stackingZone || 'MID_STANDARD'),
  };
}

/**
 * Queries the Reinforcement Learning Q-table for dynamic packing & split-action preference.
 */
function computeRlQActionBonus(
  rlPolicy: any,
  state: { whGroup: string; curCbm: number; curWt: number; curRiskyCbm: number },
  item: { cargoType: string; itemCategory: string; isPartialSplit: boolean; splitFraction: number }
): number {
  const qTable: Record<string, number> = rlPolicy?.qTable || {};
  const counts: Record<string, number> = rlPolicy?.stateActionCounts || {};
  const cbmBand = state.curCbm < 22 ? 'EMPTY' : state.curCbm < 50 ? 'MID' : 'NEAR_FULL';
  const wtBand = state.curWt < 14000 ? 'LIGHT' : state.curWt < 23000 ? 'BALANCED' : 'HEAVY';
  const rBand = state.curRiskyCbm < 10 ? 'SAFE' : 'RISK_CAP';
  const splitAct = item.splitFraction >= 0.9 ? 'FULL' : item.splitFraction >= 0.45 ? 'PARTIAL_50' : 'PARTIAL_30';
  const qaKey = `${state.whGroup}|${cbmBand}|${wtBand}|${rBand}::${item.cargoType}|${item.itemCategory}|${splitAct}`;

  const qVal = Number(qTable[qaKey] ?? 0);
  const n = Number(counts[qaKey] ?? 0);
  const totalN = Math.max(1, Number(rlPolicy?.episodesTrained || 10));
  const ucb = n > 0 ? Math.min(0.18, 0.08 * Math.sqrt(Math.log(totalN + 1) / n)) : 0.04;
  return Math.round((Math.max(-0.35, Math.min(0.45, qVal * 0.25)) + ucb) * 1000) / 1000;
}

/**
 * 2-Hop Graph Neural Network (GNN) Spatial & Co-Loading Affinity Scorer:
 * Computes cosine similarity + learned co-loading edge strength between a candidate item's
 * GNN node (category|type|stackingZone) and the items already placed inside the container.
 */
function scoreGnnSpatialAffinity(
  gnnModel: any,
  candidateNode: string,
  candidateZone: string,
  placedItems: Array<{ gnnNodeKey?: string; stackingZone?: string }>
): number {
  if (!placedItems || placedItems.length === 0) return 0.75;
  const coAff: Record<string, number> = gnnModel?.coLoadingAffinity || {};
  const embs: Record<string, number[]> = gnnModel?.nodeEmbeddings || {};
  const compat: Record<string, number> = gnnModel?.spatialCompatibilityRules || {};

  let totalScore = 0;
  let count = 0;
  const candEmb = embs[candidateNode];

  for (const p of placedItems) {
    const pNode = p.gnnNodeKey || '';
    const pZone = p.stackingZone || 'MID_STANDARD';
    const edgeA = `${candidateNode}~~${pNode}`;
    const edgeB = `${pNode}~~${candidateNode}`;
    let aff = coAff[edgeA] ?? coAff[edgeB];

    if (aff === undefined && candEmb && embs[pNode]) {
      const pEmb = embs[pNode];
      let dot = 0;
      for (let i = 0; i < Math.min(candEmb.length, pEmb.length); i++) {
        dot += candEmb[i] * pEmb[i];
      }
      aff = Math.max(0, Math.min(1, dot));
    }

    const spRule = compat[`${pZone}+${candidateZone}`] ?? compat[`${candidateZone}+${pZone}`] ?? 0.85;
    totalScore += (aff ?? 0.6) * 0.6 + spRule * 0.4;
    count++;
  }

  return Math.round((totalScore / Math.max(1, count)) * 1000) / 1000;
}

/**
 * Assigns each packed item a 3D spatial bay (1=Nose..4=Door), vertical layer (FLOOR/MID/TOP),
 * and lateral side (LEFT/CENTER/RIGHT) to keep container axles balanced and risky cargo separated.
 */
function assign3dSpatialPlacement(
  item: { stackingZone?: string; riskScore: number; plannedWeightKg: number; plannedCbm: number },
  bayWeights: [number, number, number, number],
  bayCbms: [number, number, number, number],
  itemIndex: number
): { bay: number; layer: 'FLOOR' | 'MID' | 'TOP'; side: 'LEFT' | 'CENTER' | 'RIGHT' } {
  const zone = item.stackingZone || 'MID_STANDARD';
  const layer: 'FLOOR' | 'MID' | 'TOP' =
    zone === 'FLOOR_HEAVY' || zone === 'LOWER_DENSE'
      ? 'FLOOR'
      : zone === 'UPPER_LIGHT' || zone === 'TOP_BULKY'
      ? 'TOP'
      : 'MID';

  // Pick the bay with lowest load (balancing weight evenly across Bays 1..4 for axle safety,
  // and spacing risky items across bays)
  let bestBayIdx = 0;
  let minLoad = Infinity;
  for (let b = 0; b < 4; b++) {
    const score = bayWeights[b] / 7500 + bayCbms[b] / 17.5 + (item.riskScore >= 60 ? (b === itemIndex % 4 ? -0.3 : 0.2) : 0);
    if (score < minLoad) {
      minLoad = score;
      bestBayIdx = b;
    }
  }
  bayWeights[bestBayIdx] += item.plannedWeightKg;
  bayCbms[bestBayIdx] += item.plannedCbm;

  const sides: Array<'LEFT' | 'CENTER' | 'RIGHT'> = ['LEFT', 'CENTER', 'RIGHT'];
  return {
    bay: bestBayIdx + 1,
    layer,
    side: sides[itemIndex % 3],
  };
}

/**
 * Pure TypeScript historical trainer (used if MongoDB model state doesn't exist yet or on serverless retrain).
 * Reconstructs historical warehouse items vs. loaded plans and updates LoadingPlanModelState.
 */
export async function trainLoadingPlanModelInTs(): Promise<any> {
  const [containers, shipments, receipts, confirmedPreds, exceptionLogs] = await Promise.all([
    Container.find({}).select('container warehouse loadingDate startDate planStatus shipmentCount totalQuantity createdAt').lean(),
    Shipment.find({}).select('container receipt warehouse date loadingDate party quantity originalTotalQuantity isSplit weight volume commodity english chinese type packaging mainMarka subMarka remarks notes isLabblerGoods goodsItems').lean(),
    WarehouseReceipt.find({ quantity: { $gt: 0 } }).select('receipt warehouse warehouseEntry date party weight volume quantity loadedQuantity remainingQuantity commodity english chinese packaging mainMarka subMarka notes remarks salesRemarks salesStatus isLabblerGoods type items goodsItems hasMismatch salesDiscrepancy').lean(),
    LoadingPlanPrediction.find({ feedbackMatch: { $ne: null } }).select('warehouseGroup items feedbackMatch').lean(),
    InventoryExceptionLog.find({}).select('recordKey receipt sku party warehouse status exceptionType').lean(),
  ]);

  const shipsByCont = new Map<string, any[]>();
  const receiptByTrainingKey = new Map<string, any>();
  const unresolvedExceptionKeys = new Set((exceptionLogs as any[]).filter((log) => log.status === 'UNRESOLVED').map((log) => log.recordKey));
  const unresolvedExceptionReceipts = new Set((exceptionLogs as any[]).filter((log) => log.status === 'UNRESOLVED').map((log) => String(log.receipt || '').trim().toUpperCase()));
  const receiptTrainingKey = (receipt: any, warehouse: any) => `${resolveWarehouseGroup(String(warehouse || '').trim()).groupKey}___${String(receipt || '').trim().toUpperCase()}`;
  for (const receipt of receipts as any[]) receiptByTrainingKey.set(receiptTrainingKey(receipt.receipt, receipt.warehouse), receipt);
  const isUnresolvedInventoryException = (receipt: any, warehouse: any) => {
    const reportKey = `${String(warehouse || '').trim().toLowerCase()}___${String(receipt || '').trim().toUpperCase()}`;
    if (unresolvedExceptionKeys.has(reportKey) || unresolvedExceptionReceipts.has(String(receipt || '').trim().toUpperCase())) return true;
    const wh = receiptByTrainingKey.get(receiptTrainingKey(receipt, warehouse));
    if (!wh) return false;
    const discrepancy = wh.salesDiscrepancy || {};
    return discrepancy.status !== 'Approved' && (Boolean(wh.hasMismatch) || Boolean(discrepancy.hasDiscrepancy));
  };
  for (const s of shipments as any[]) {
    const key = String(s.container || '').trim().toUpperCase();
    if (!key) continue;
    if (!shipsByCont.has(key)) shipsByCont.set(key, []);
    shipsByCont.get(key)!.push(s);
  }

  const typeStats: Record<string, { loaded: number; splits: number; fracSum: number; total: number; ageSum: number; ageCnt: number }> = {};
  const catStats: Record<string, { loaded: number; splits: number; fracSum: number; total: number; ageSum: number; ageCnt: number }> = {};
  const whStats: Record<string, { loaded: number; splits: number; fracSum: number; total: number; ageSum: number; ageCnt: number }> = {};
  const markaStats: Record<string, { loaded: number; splits: number; fracSum: number; total: number; ageSum: number; ageCnt: number }> = {};
  const partyStats: Record<string, { loaded: number; splits: number; fracSum: number; total: number; ageSum: number; ageCnt: number }> = {};
  const catDensities: Record<string, number[]> = {};
  const catWtPerCtn: Record<string, number[]> = {};
  const catCbmPerCtn: Record<string, number[]> = {};

  const bump = (map: any, key: string, frac: number, age: number | null, isLoaded = true) => {
    if (!map[key]) map[key] = { loaded: 0, splits: 0, fracSum: 0, total: 0, ageSum: 0, ageCnt: 0 };
    map[key].total += 1;
    if (isLoaded) {
      map[key].loaded += 1;
      map[key].fracSum += frac;
      if (frac < 0.99) map[key].splits += 1;
    }
    if (age !== null && age >= 0 && age <= 180) {
      map[key].ageSum += age;
      map[key].ageCnt += 1;
    }
  };

  let cbmSum = 0;
  let wtSum = 0;
  let validContCount = 0;
  const groupBuckets: Record<string, { cbms: number[]; wts: number[]; items: number[]; splits: number }> = {};
  const monthBuckets: Record<number, { count: number; riskyPctSum: number; transitSum: number; transitCnt: number }> = {};

  for (const c of containers as any[]) {
    const cAlias = String(c.container || '').trim().toUpperCase();
    const cShips = (shipsByCont.get(cAlias) || []).filter((s) => !isUnresolvedInventoryException(s.receipt, s.warehouse || c.warehouse));
    if (cShips.length === 0) continue;
    const whGroup = resolveWarehouseGroup(c.warehouse || cShips[0].warehouse || '').groupKey;
    let cbm = 0;
    let wt = 0;
    let splits = 0;
    let cRiskyCbm = 0;

    for (const s of cShips) {
      const q = Math.max(1, parseInt(String(s.quantity || '1'), 10) || 1);
      const origQ = Math.max(q, parseInt(String(s.originalTotalQuantity || q), 10) || q);
      const frac = Math.min(1, Math.max(0.05, q / origQ));
      const v = parseMetricNumber(s.volume);
      const w = parseMetricNumber(s.weight);
      cbm += v;
      wt += w;
      if (s.isSplit || frac < 0.99) splits++;

      const evalRes = evaluateItemCustomsRisk({
        commodity: s.commodity,
        english: s.english,
        chinese: s.chinese,
        notes: s.notes,
        remarks: s.remarks,
        packaging: s.packaging,
        type: s.type,
        isLabblerGoods: s.isLabblerGoods,
        mainMarka: s.mainMarka,
        subMarka: s.subMarka,
        party: s.party,
        warehouse: s.warehouse,
        goodsItems: s.goodsItems,
        remainingQuantity: q,
        quantity: origQ,
      });
      if (evalRes.isRisky) cRiskyCbm += v;

      const ldStr = String(c.loadingDate || c.startDate || s.loadingDate || '').slice(0, 10);
      const recStr = String(s.date || '').slice(0, 10);
      let age: number | null = null;
      if (/^\d{4}-\d{2}-\d{2}$/.test(ldStr) && /^\d{4}-\d{2}-\d{2}$/.test(recStr)) {
        const diff = Math.round((new Date(ldStr).getTime() - new Date(recStr).getTime()) / 86400000);
        if (diff >= 0 && diff <= 180) age = diff;
      }

      bump(typeStats, evalRes.cargoType, frac, age);
      bump(catStats, evalRes.itemCategory, frac, age);
      bump(whStats, canonicalizeMlWarehouseName(s.warehouse || c.warehouse || 'UNKNOWN') || 'UNKNOWN', frac, age);
      const mk = String(s.mainMarka || 'GENERIC').toUpperCase().trim().slice(0, 24);
      bump(markaStats, mk, frac, age);
      const pKey = String(s.party || 'GENERAL PARTY').toUpperCase().trim().slice(0, 32);
      bump(partyStats, pKey, frac, age);

      if (v > 0 && w > 0) {
        const d = w / Math.max(0.01, v);
        (catDensities[evalRes.itemCategory] ||= []).push(d);
        (catWtPerCtn[evalRes.itemCategory] ||= []).push(w / q);
        (catCbmPerCtn[evalRes.itemCategory] ||= []).push(v / q);
      }
    }

    if (cbm >= 20 && cbm <= 76 && wt >= 1000 && wt <= 31000) {
      cbmSum += cbm;
      wtSum += wt;
      validContCount++;
      if (!groupBuckets[whGroup]) groupBuckets[whGroup] = { cbms: [], wts: [], items: [], splits: 0 };
      groupBuckets[whGroup].cbms.push(cbm);
      groupBuckets[whGroup].wts.push(wt);
      groupBuckets[whGroup].items.push(cShips.length);
      groupBuckets[whGroup].splits += splits;

      const ldDateStr = String(c.loadingDate || c.startDate || '').slice(0, 10);
      const monthMatch = /^\d{4}-(\d{2})-\d{2}$/.exec(ldDateStr);
      if (monthMatch) {
        const mNum = parseInt(monthMatch[1], 10);
        if (mNum >= 1 && mNum <= 12) {
          if (!monthBuckets[mNum]) monthBuckets[mNum] = { count: 0, riskyPctSum: 0, transitSum: 0, transitCnt: 0 };
          monthBuckets[mNum].count += 1;
          monthBuckets[mNum].riskyPctSum += cbm > 0 ? (cRiskyCbm / cbm) * 100 : 0;
          const endStr = String(c.destinationDate || c.eta || '').slice(0, 10);
          if (/^\d{4}-\d{2}-\d{2}$/.test(endStr)) {
            const tDays = Math.round((new Date(endStr).getTime() - new Date(ldDateStr).getTime()) / 86400000);
            if (tDays >= 5 && tDays <= 75) {
              monthBuckets[mNum].transitSum += tDays;
              monthBuckets[mNum].transitCnt += 1;
            }
          }
        }
      }
    }
  }

  // Incorporate ALL WarehouseReceipt goods details saved in warehouse so risk model & party velocity learn from full inventory
  for (const r of receipts as any[]) {
    if (isUnresolvedInventoryException(r.receipt, r.warehouse)) continue;
    const approved = r.salesDiscrepancy?.status === 'Approved' ? r.salesDiscrepancy : null;
    const rOrigQ = Number(approved?.actualCtn ?? r.quantity ?? 0);
    const rOrigVol = parseMetricNumber(approved?.actualCbm ?? r.volume);
    const rOrigWt = parseMetricNumber(approved?.actualWeight ?? r.weight);
    // Exclude inward entry errors where CTN, CBM, and Weight are ALL zero at receipt entry time
    if (rOrigQ <= 0 && rOrigVol <= 0 && rOrigWt <= 0) continue;

    const rQty = Math.max(1, Number(rOrigQ || 1));
    const remQ = r.remainingQuantity !== undefined && r.remainingQuantity !== null
      ? Number(r.remainingQuantity)
      : Math.max(0, rQty - Number(r.loadedQuantity || 0));
    const evalRes = evaluateItemCustomsRisk({
      commodity: r.commodity,
      english: r.english,
      chinese: r.chinese,
      notes: r.notes,
      remarks: r.remarks,
      salesRemarks: r.salesRemarks,
      packaging: r.packaging,
      type: r.type,
      isLabblerGoods: r.isLabblerGoods,
      mainMarka: r.mainMarka,
      subMarka: r.subMarka,
      party: r.party,
      warehouse: r.warehouse,
      items: r.items,
      goodsItems: r.goodsItems,
      remainingQuantity: Math.max(1, remQ),
      quantity: rOrigQ,
    });

    const rVol = rOrigVol;
    const rWt = rOrigWt;
    if (rVol > 0 && rWt > 0) {
      const d = rWt / Math.max(0.01, rVol);
      (catDensities[evalRes.itemCategory] ||= []).push(d);
      (catWtPerCtn[evalRes.itemCategory] ||= []).push(rWt / rQty);
      (catCbmPerCtn[evalRes.itemCategory] ||= []).push(rVol / rQty);
    }

    if (remQ <= 0) continue;
    bump(typeStats, evalRes.cargoType, 0, null, false);
    bump(catStats, evalRes.itemCategory, 0, null, false);
    bump(whStats, canonicalizeMlWarehouseName(r.warehouse || 'UNKNOWN') || 'UNKNOWN', 0, null, false);
    const mk = String(r.mainMarka || 'GENERIC').toUpperCase().trim().slice(0, 24);
    bump(markaStats, mk, 0, null, false);
    const pKey = String(r.party || 'GENERAL PARTY').toUpperCase().trim().slice(0, 32);
    bump(partyStats, pKey, 0, null, false);
  }

  const formatRates = (m: typeof typeStats, minSamples = 1) => {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(m)) {
      if (v.total < minSamples) continue;
      out[k] = {
        loadRate: Math.round((v.loaded / Math.max(1, v.total)) * 1000) / 1000,
        splitRate: Math.round((v.splits / Math.max(1, v.loaded)) * 1000) / 1000,
        avgSplitFraction: Math.round((v.fracSum / Math.max(1, v.loaded)) * 1000) / 1000,
        avgAgeDays: v.ageCnt > 0 ? Math.round((v.ageSum / v.ageCnt) * 10) / 10 : 10,
        sampleCount: v.total,
      };
    }
    return out;
  };

  const driftBuckets = { bySku: {} as Record<string, { total: number; exceptions: number }>, byParty: {} as Record<string, { total: number; exceptions: number }>, byWarehouse: {} as Record<string, { total: number; exceptions: number }> };
  const bumpDrift = (map: Record<string, { total: number; exceptions: number }>, key: string, flagged: boolean) => {
    if (!key) return;
    const bucket = map[key] || (map[key] = { total: 0, exceptions: 0 });
    bucket.total += 1;
    if (flagged) bucket.exceptions += 1;
  };
  const historicallyFlaggedReceipts = new Set((exceptionLogs as any[]).map((log) => String(log.receipt || '').trim().toUpperCase()));
  for (const receipt of receipts as any[]) {
    const flagged = historicallyFlaggedReceipts.has(String(receipt.receipt || '').trim().toUpperCase()) || Boolean(receipt.hasMismatch || receipt.salesDiscrepancy?.hasDiscrepancy);
    bumpDrift(driftBuckets.bySku, String(receipt.english || receipt.commodity || '').trim().toUpperCase(), flagged);
    bumpDrift(driftBuckets.byParty, String(receipt.party || '').trim().toUpperCase(), flagged);
    bumpDrift(driftBuckets.byWarehouse, canonicalizeMlWarehouseName(receipt.warehouse || 'UNKNOWN').toUpperCase(), flagged);
  }
  const scoreBuckets = (source: Record<string, { total: number; exceptions: number }>) => Object.fromEntries(
    Object.entries(source).map(([key, value]) => [key, {
      rate: Number((value.exceptions / Math.max(1, value.total)).toFixed(4)),
      sampleCount: value.total,
      exceptionCount: value.exceptions,
    }])
  );
  const unitDriftRisk = {
    bySku: scoreBuckets(driftBuckets.bySku),
    byParty: scoreBuckets(driftBuckets.byParty),
    byWarehouse: scoreBuckets(driftBuckets.byWarehouse),
  };

  const jsonFallback = loadTrainedJsonFallback();
  const existing = await LoadingPlanModelState.findOne({ modelKey: 'primary_loading_plan_model' }).lean() as any;

  const avgCbm = validContCount > 0 ? Math.round((cbmSum / validContCount) * 100) / 100 : 67.7;
  const avgPayload = validContCount > 0 ? Math.round(wtSum / validContCount) : 18500;
  const trainedFeatureWeights = jsonFallback?.featureWeights || {
    ...(existing?.featureWeights || {}),
    classifierFeatureImportances: existing?.featureWeights?.classifierFeatureImportances || {
      fifo_age_days: 0.28,
      avail_cbm: 0.18,
      density_kg_per_cbm: 0.14,
      risk_score: 0.12,
    },
    splitRegressorImportances: existing?.featureWeights?.splitRegressorImportances || {
      avail_qty: 0.25,
      avail_cbm: 0.22,
      risk_score: 0.18,
      density_kg_per_cbm: 0.15,
    },
    logisticCoefficients: existing?.featureWeights?.logisticCoefficients || {
      fifo_age_days: 0.45,
      risk_score: -0.25,
      is_already_partial: 0.35,
    },
    logisticIntercept: existing?.featureWeights?.logisticIntercept ?? 0.1,
    typeLoadRates: formatRates(typeStats, 1),
    categoryLoadRates: formatRates(catStats, 1),
    warehouseLoadRates: formatRates(whStats, 1),
    markaLoadRates: formatRates(markaStats, 2),
    partyLoadRates: formatRates(partyStats, 1),
  };

  const payload = {
    modelKey: 'primary_loading_plan_model',
    modelVersion: jsonFallback?.modelVersion || 'lp-ts-ensemble-v2.0',
    trainedAt: new Date(),
    source: jsonFallback ? 'python_sklearn' : 'ts_ensemble',
    historicalContainersAnalyzed: validContCount || (containers as any[]).length,
    historicalShipmentsAnalyzed: (shipments as any[]).length,
    historicalReceiptsAnalyzed: (receipts as any[]).length,
    trainingPairCount: jsonFallback?.trainingPairCount || (shipments as any[]).length,
    confirmedFeedbackCount: (confirmedPreds as any[]).length,
    metrics: jsonFallback?.metrics || {
      ...(existing?.metrics || {}),
      selectionRocAuc: existing?.metrics?.selectionRocAuc ?? 0.78,
      selectionAccuracy: existing?.metrics?.selectionAccuracy ?? 0.76,
      splitRatioMae: existing?.metrics?.splitRatioMae ?? 0.14,
      containerCbmAvg: avgCbm,
      containerCbmStd: existing?.metrics?.containerCbmStd ?? 1.4,
      containerPayloadKgAvg: avgPayload,
      avgMatchedF1Pct: existing?.metrics?.avgMatchedF1Pct ?? null,
      avgMatchedAccuracyPct: existing?.metrics?.avgMatchedAccuracyPct ?? null,
    },
    learnedConstraints: {
      ...(jsonFallback?.learnedConstraints || existing?.learnedConstraints || {
        targetCbm: FORTY_FT_SPECS.targetCbm,
        maxCbm: FORTY_FT_SPECS.maxCbm,
        tareWeightKg: FORTY_FT_SPECS.tareWeightKg,
        targetMaxPayloadKg: FORTY_FT_SPECS.recommendedMaxPayloadKg,
        hardMaxPayloadKg: FORTY_FT_SPECS.hardMaxPayloadKg,
        maxGrossWeightKg: FORTY_FT_SPECS.maxGrossWeightKg,
        maxCustomPerContainer: 2,
        maxCopyPerContainer: 2,
        maxBatteryPerContainer: 1,
        maxRiskyCbmRatio: 0.32,
        groupProfiles: {
          YIWU_GROUP: {
            warehouses: ['AS-14', 'YW-55'],
            cityLabel: 'Yiwu',
            canCombineWarehouses: true,
            avgCbm: avgCbm || 67.7,
            avgPayloadKg: avgPayload || 21000,
            avgItems: 14,
            avgSplitCount: 2,
          },
          GUANGZHOU_GROUP: {
            warehouses: ['RS-21'],
            cityLabel: 'Guangzhou',
            canCombineWarehouses: false,
            avgCbm: avgCbm || 67.7,
            avgPayloadKg: avgPayload || 18500,
            avgItems: 14,
            avgSplitCount: 2,
          },
        },
      }),
      monthlyClearanceProfiles: (() => {
        const allTransits = Object.values(monthBuckets).flatMap((mb) =>
          mb.transitCnt > 0 ? [mb.transitSum / mb.transitCnt] : []
        );
        const globalAvgTransitDays =
          allTransits.length > 0
            ? Math.round((allTransits.reduce((a, b) => a + b, 0) / allTransits.length) * 10) / 10
            : 26;
        const out: Record<string, any> = { globalAvgTransitDays };
        const mNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
        for (let m = 1; m <= 12; m++) {
          const b = monthBuckets[m];
          if (!b || b.count === 0) {
            out[String(m)] = {
              month: m,
              monthLabel: mNames[m - 1],
              sampleCount: 0,
              avgRiskyCbmPct: 24,
              avgTransitDays: globalAvgTransitDays,
              clearanceDifficulty: 'MODERATE',
              recommendedRiskDelta: 0,
            };
            continue;
          }
          const avgRiskyPct = Math.round((b.riskyPctSum / b.count) * 10) / 10;
          const avgTransit = b.transitCnt > 0 ? Math.round((b.transitSum / b.transitCnt) * 10) / 10 : globalAvgTransitDays;
          let regime: 'SMOOTH' | 'MODERATE' | 'STRICT' = 'MODERATE';
          let delta = 0;
          if (avgTransit <= globalAvgTransitDays - 1.5 || avgRiskyPct >= 28) {
            regime = 'SMOOTH';
            delta = 0.04;
          } else if (avgTransit >= globalAvgTransitDays + 2.0 || avgRiskyPct <= 14) {
            regime = 'STRICT';
            delta = -0.04;
          }
          out[String(m)] = {
            month: m,
            monthLabel: mNames[m - 1],
            sampleCount: b.count,
            avgRiskyCbmPct: avgRiskyPct,
            avgTransitDays: avgTransit,
            clearanceDifficulty: regime,
            recommendedRiskDelta: delta,
          };
        }
        return out;
      })(),
    },
    featureWeights: {
      ...trainedFeatureWeights,
      unitDriftRisk,
    },
    anomalyDetection: {
      ...(existing?.anomalyDetection || {}),
      trainedAt: new Date(),
      contaminationRate: existing?.anomalyDetection?.contaminationRate ?? 0.08,
      categoryStats: (() => {
        const merged: Record<string, any> = { ...(existing?.anomalyDetection?.categoryStats || {}) };
        const med = (arr: number[]) => {
          if (!arr.length) return 0;
          const s = [...arr].sort((a, b) => a - b);
          return s[Math.floor(s.length / 2)];
        };
        for (const [cat, ds] of Object.entries(catDensities)) {
          if (ds.length === 0) continue;
          const mean = ds.reduce((a, b) => a + b, 0) / ds.length;
          const variance = ds.reduce((a, b) => a + (b - mean) ** 2, 0) / ds.length;
          merged[cat] = {
            densityMean: Math.round(mean * 10) / 10,
            densityStd: Math.round(Math.max(25, Math.sqrt(variance)) * 10) / 10,
            wtPerCtnMedian: Math.round(med(catWtPerCtn[cat] || []) * 100) / 100,
            cbmPerCtnMedian: Math.round(med(catCbmPerCtn[cat] || []) * 10000) / 10000,
            sampleCount: ds.length,
          };
        }
        return merged;
      })(),
    },
    feedbackCalibration: existing?.feedbackCalibration || {
      itemLoadBias: {},
      itemSplitRatioOverride: {},
      markaLoadBias: {},
      categorySplitBias: {},
      fifoWeightMultiplier: 1.0,
      cbmTargetAdjustment: 0.0,
      payloadTargetAdjustmentKg: 0.0,
      riskyShareAdjustment: 0.0,
      recentMatchLogs: [],
    },
  };

  const saved = await LoadingPlanModelState.findOneAndUpdate(
    { modelKey: 'primary_loading_plan_model' },
    { $set: payload },
    { upsert: true, new: true }
  ).lean();

  return saved;
}

export async function getOrInitModelState(): Promise<any> {
  const existing = await LoadingPlanModelState.findOne({ modelKey: 'primary_loading_plan_model' }).lean();
  if (existing) return existing;
  const jsonFallback = loadTrainedJsonFallback();
  if (jsonFallback) {
    const created = await LoadingPlanModelState.findOneAndUpdate(
      { modelKey: 'primary_loading_plan_model' },
      {
        $set: {
          ...jsonFallback,
          trainedAt: new Date(jsonFallback.trainedAt || Date.now()),
          feedbackCalibration: {
            itemLoadBias: {},
            itemSplitRatioOverride: {},
            markaLoadBias: {},
            categorySplitBias: {},
            fifoWeightMultiplier: 1.0,
            cbmTargetAdjustment: 0.0,
            riskyShareAdjustment: 0.0,
            recentMatchLogs: [],
          },
        },
      },
      { upsert: true, new: true }
    ).lean();
    return created;
  }
  return trainLoadingPlanModelInTs();
}

/**
 * Fetches and enriches all unloaded/partially-loaded warehouse stock with real Shipment balances,
 * HSN/use inference, India & China customs rules, FIFO rank, and ML selection/split scores.
 */
export async function buildEnrichedUnloadedStock(modelState: any): Promise<{
  candidates: IEnrichedBalanceCandidate[];
  newsAlertActive: boolean;
  newsVector: ITfLiveNewsVector;
  lastContainersSummary: Array<{ container: string; warehouseGroup: string; loadingDate: string; cbm: number; payloadKg: number }>;
}> {
  let [warehousesDocs, rawReceipts, recentContainers, recentNews, aiBisCacheDocs, unresolvedExceptionLogs] = await Promise.all([
    Warehouse.find({}).select('name city').lean(),
    WarehouseReceipt.find({
      quantity: { $gt: 0 },
      isDelivered: { $ne: true },
      status: { $nin: ['Delivered', 'Fully Loaded'] },
      stockstatus: { $nin: ['Delivered', 'Dispatched', 'Out of Stock'] },
      $or: [
        { remainingQuantity: { $gt: 0 } },
        { status: { $in: ['Received in Warehouse', 'Received', 'Partially Loaded', 'Partially Delivered'] } },
      ],
    })
      .select(
        'receipt warehouse warehouseEntry date uploadedAt createdAt quantity loadedQuantity remainingQuantity volume loadedVolume remainingVolume weight loadedWeight remainingWeight party mainMarka subMarka packaging commodity english chinese notes remarks salesRemarks salesRemarksUpdatedBy salesRemarksLockedBySalesHead clearanceRiskPct bisRequired clearanceMovementStatus aiClearanceSummary salesStatus isLabblerGoods type items goodsItems hasMismatch salesDiscrepancy status stockstatus isDelivered chinaStockState costTag costTagDetails'
      )
      .lean(),
    Container.find({}).sort({ loadingDate: -1, createdAt: -1 }).limit(8).select('container warehouse loadingDate startDate shipmentCount totalQuantity').lean(),
    TradeNewsModel.find({}).sort({ publishedAt: -1 }).limit(12).select('title description createdAt publishedAt').lean(),
    AiCommodityBisCache.find({}).lean().catch(() => []),
    InventoryExceptionLog.find({ status: 'UNRESOLVED' }).select('receipt warehouse recordKey').lean(),
  ]);
  const unresolvedExceptionReceipts = new Set((unresolvedExceptionLogs as any[]).map((log) => String(log.receipt || '').trim().toUpperCase()));
  const aiBisMap = new Map<string, any>();
  for (const ab of aiBisCacheDocs as any[]) {
    if (ab?.commodityKey) aiBisMap.set(String(ab.commodityKey).trim().toUpperCase(), ab);
  }

  // Refresh live trade news API non-blocking if stale > 12h (never block ML/UI request for 15s)
  const newestNewsAt = (recentNews as any[])[0]?.createdAt ? new Date((recentNews as any[])[0].createdAt).getTime() : 0;
  if (recentNews.length === 0) {
    await Promise.race([
      fetchAndStoreTradeNews().catch(() => null),
      new Promise((resolve) => setTimeout(resolve, 1500)),
    ]);
    recentNews = await TradeNewsModel.find({}).sort({ publishedAt: -1 }).limit(12).select('title description createdAt publishedAt').lean();
  } else if (Date.now() - newestNewsAt > 12 * 60 * 60 * 1000) {
    fetchAndStoreTradeNews().catch(() => null);
  }

  const whCityMap = new Map<string, string>();
  for (const w of warehousesDocs as any[]) {
    if (w.name) whCityMap.set(String(w.name).toUpperCase().trim(), String(w.city || ''));
  }

  const newsText = (recentNews as any[]).map((n) => `${n.title || ''} ${n.description || ''}`).join(' ').toLowerCase();
  const hasCustomsNews = /custom|icegate|tariff|rms|bis|duty|import/i.test(newsText);
  const hasCongestionNews = /congest|backlog|rollover|queue|delay|port|berth|colombo|singapore/i.test(newsText);
  const hasRedSeaOrLineNews = /red sea|blank sailing|cape of good hope|maersk|msc|cosco|cma|carrier|freight/i.test(newsText);
  const hasWeatherOrRailNews = /weather|monsoon|typhoon|rail|concor|rake|strike|disrupt/i.test(newsText);
  let newsRiskScore = Math.min(20, recentNews.length * 2);
  if (hasCustomsNews) newsRiskScore += 25;
  if (hasCongestionNews) newsRiskScore += 20;
  if (hasRedSeaOrLineNews) newsRiskScore += 20;
  if (hasWeatherOrRailNews) newsRiskScore += 15;
  newsRiskScore = Math.min(100, newsRiskScore);

  const newsAlertActive = hasCustomsNews || newsRiskScore >= 40;
  const newsVector: ITfLiveNewsVector = {
    newsCount: recentNews.length,
    hasCustomsNews,
    hasCongestionNews,
    hasRedSeaOrLineNews,
    hasWeatherOrRailNews,
    newsRiskScore,
  };

  const receiptIds = (rawReceipts as any[]).map((r) => r._id);
  const receiptNos = Array.from(new Set((rawReceipts as any[]).map((r) => r.receipt).filter(Boolean)));
  const recentContainerNames = (recentContainers as any[]).map((c) => c.container).filter(Boolean);

  const activeShipments = await Shipment.find({
    $or: [
      ...(receiptIds.length > 0 ? [{ receiptId: { $in: receiptIds } }] : []),
      ...(receiptNos.length > 0 ? [{ receipt: { $in: receiptNos } }] : []),
      ...(recentContainerNames.length > 0 ? [{ container: { $in: recentContainerNames } }] : []),
    ],
  })
    .select('receipt receiptId warehouse container quantity weight volume commodity english goodsItems')
    .lean();

  // Build map of shipments by receiptId or (warehouseGroup + receipt)
  const shipsByReceiptId = new Map<string, any[]>();
  const shipsByGroupAndReceipt = new Map<string, any[]>();
  const shipsByContainer = new Map<string, any[]>();

  for (const s of activeShipments as any[]) {
    if (s.receiptId) {
      const idStr = String(s.receiptId);
      if (!shipsByReceiptId.has(idStr)) shipsByReceiptId.set(idStr, []);
      shipsByReceiptId.get(idStr)!.push(s);
    }
    if (s.receipt) {
      const sGroup = resolveWarehouseGroup(s.warehouse || '', whCityMap.get(String(s.warehouse || '').toUpperCase().trim())).groupKey;
      const gk = `${sGroup}___${String(s.receipt).trim().toUpperCase()}`;
      if (!shipsByGroupAndReceipt.has(gk)) shipsByGroupAndReceipt.set(gk, []);
      shipsByGroupAndReceipt.get(gk)!.push(s);
    }
    const cAlias = String(s.container || '').trim().toUpperCase();
    if (cAlias) {
      if (!shipsByContainer.has(cAlias)) shipsByContainer.set(cAlias, []);
      shipsByContainer.get(cAlias)!.push(s);
    }
  }

  // Last 6 loading plans context (to avoid immediate repeat concentration of same risky item/marka)
  const recentReceiptsLoadedSet = new Set<string>();
  const lastContainersSummary: Array<{ container: string; warehouseGroup: string; loadingDate: string; cbm: number; payloadKg: number }> = [];
  for (const c of (recentContainers as any[]).slice(0, 6)) {
    const cAlias = String(c.container || '').trim().toUpperCase();
    const cShips = shipsByContainer.get(cAlias) || [];
    let cbm = 0;
    let wt = 0;
    for (const s of cShips) {
      cbm += parseMetricNumber(s.volume);
      wt += parseMetricNumber(s.weight);
      if (s.receipt) recentReceiptsLoadedSet.add(String(s.receipt).trim().toUpperCase());
    }
    lastContainersSummary.push({
      container: cAlias,
      warehouseGroup: resolveWarehouseGroup(c.warehouse || '').groupKey,
      loadingDate: c.loadingDate || c.startDate || '',
      cbm: Math.round(cbm * 100) / 100,
      payloadKg: Math.round(wt),
    });
  }

  const nowMs = Date.now();
  const fw = modelState?.featureWeights || {};
  const cal = modelState?.feedbackCalibration || {};
  const typeRates = fw.typeLoadRates || {};
  const catRates = fw.categoryLoadRates || {};
  const markaRates = fw.markaLoadRates || {};
  const partyRates = fw.partyLoadRates || {};
  const unitDriftRisk = fw.unitDriftRisk || {};
  const itemLoadBias = cal.itemLoadBias || {};
  const itemSplitOverride = cal.itemSplitRatioOverride || {};
  const markaLoadBias = cal.markaLoadBias || {};
  const catSplitBias = cal.categorySplitBias || {};
  const categoryLoadBias = cal.categoryLoadBias || {};
  const warehouseLoadBias = cal.warehouseLoadBias || {};
  const shRiskOverrides = cal.salesHeadRiskOverrides || {};
  const shCategoryRiskShift = cal.salesHeadCategoryRiskShift || {};
  const fifoWeightMult = Math.max(0.6, Math.min(1.4, Number(cal.fifoWeightMultiplier ?? 1.0)));

  const enriched: IEnrichedBalanceCandidate[] = [];

  for (const r of rawReceipts as any[]) {
    const exceptionFeedback = r.salesDiscrepancy || {};
    if (unresolvedExceptionReceipts.has(String(r.receipt || '').trim().toUpperCase())) continue;
    if (exceptionFeedback.status !== 'Approved' && (r.hasMismatch || exceptionFeedback.hasDiscrepancy)) continue;
    // Exclude inward receipt entry errors where Carton, CBM, and Weight are all zero at entry
    const origEntryQ = Number(r.quantity || 0);
    const origEntryVol = parseMetricNumber(r.volume);
    const origEntryWt = parseMetricNumber(r.weight);
    if (origEntryQ <= 0 && origEntryVol <= 0 && origEntryWt <= 0) {
      continue;
    }

    const rawStatus = String(r.status || '').trim();
    const rawStockStatus = String(r.stockstatus || '').trim();
    if (
      r.isDelivered === true ||
      /^(delivered|fully loaded)$/i.test(rawStatus) ||
      /^(delivered|dispatched|out of stock)$/i.test(rawStockStatus)
    ) {
      continue;
    }

    const idStr = String(r._id);
    const rWh = canonicalizeMlWarehouseName(r.warehouse || '');
    const cityHint = whCityMap.get(rWh.toUpperCase()) || '';
    const whGroup = resolveWarehouseGroup(rWh, cityHint);
    const gk = `${whGroup.groupKey}___${String(r.receipt || '').trim().toUpperCase()}`;

    const byId = shipsByReceiptId.get(idStr) || [];
    const byGroup = (shipsByGroupAndReceipt.get(gk) || []).filter((s) => {
      if (!s.warehouse) return true;
      const sGroup = resolveWarehouseGroup(s.warehouse, whCityMap.get(s.warehouse.toUpperCase().trim())).groupKey;
      return sGroup === whGroup.groupKey;
    });
    const matchedShips = byId.length > 0 ? byId : byGroup;

    const bal = calculateReceiptBalance(r, matchedShips);
    const availQty =
      r.remainingQuantity !== undefined && r.remainingQuantity !== null
        ? Math.min(bal.balanceQty, Math.max(0, Number(r.remainingQuantity)))
        : bal.balanceQty;
    if (availQty <= 0) continue;

    // Proportional fallback if remainingVolume/Weight wasn't subtracted linearly in legacy docs
    const origQty = Math.max(1, bal.originalQty);
    const ratio = Math.min(1, availQty / origQty);
    const availCbm = bal.balanceCbm > 0 ? bal.balanceCbm : Math.max(0.02, Number((origQty * 0.05 * ratio).toFixed(3)));
    const availWeightKg = bal.balanceWeight > 0 ? bal.balanceWeight : Math.max(0.5, Number((origQty * 15 * ratio).toFixed(2)));
    const cbmPerCtn = availCbm / availQty;
    const wtPerCtn = availWeightKg / availQty;
    const densityKgPerCbm = availWeightKg / Math.max(0.01, availCbm);

    const dateInfo = parseSafeReceiptDateMs(r.date, r.uploadedAt || r.createdAt);
    const fifoAgeDays = Math.max(0, Math.min(365, Math.round((nowMs - dateInfo.ms) / 86400000)));

    const recKey = String(r.receipt || '').trim().toUpperCase();
    const driftScoreFor = (map: Record<string, any>, key: string) => {
      const stats = map?.[key];
      const sampleCount = Number(stats?.sampleCount || 0);
      const rate = Number(stats?.rate || 0);
      return sampleCount >= 3 ? rate : rate * (sampleCount / 3);
    };
    const unitDriftScore = Math.max(
      driftScoreFor(unitDriftRisk.bySku, String(r.english || r.commodity || '').trim().toUpperCase()),
      driftScoreFor(unitDriftRisk.byParty, String(r.party || '').trim().toUpperCase()),
      driftScoreFor(unitDriftRisk.byWarehouse, rWh.toUpperCase())
    );
    const packagingVarianceFlag = unitDriftScore >= 0.25;
    const isSalesHeadManual =
      Boolean(r.salesRemarksLockedBySalesHead) ||
      Boolean(r.salesRemarks && r.salesRemarksUpdatedBy && r.salesRemarksUpdatedBy !== 'auto_ml_customs' && !/^Risk:\s*\d+%/i.test(String(r.salesRemarks)));
    const shSignal = isSalesHeadManual ? parseSalesHeadRemarkSignals(r.salesRemarks) : null;
    const explicitRiskOverride =
      shSignal?.explicitRiskPct ??
      (shRiskOverrides[recKey] !== undefined ? Number(shRiskOverrides[recKey]) : undefined);

    const aiKeyEn = String(r.english || r.commodity || '').trim().toUpperCase().replace(/\s+/g, ' ');
    const aiKeyRaw = String(r.commodity || r.english || '').trim().toUpperCase().replace(/\s+/g, ' ');
    const aiEntry = aiBisMap.get(aiKeyEn) || aiBisMap.get(aiKeyRaw);

    const customs = evaluateItemCustomsRisk(
      {
        ...r,
        remainingQuantity: availQty,
        remainingVolume: availCbm,
        remainingWeight: availWeightKg,
      },
      {
        newsHasCustomsAlert: newsAlertActive,
        feedbackRiskOverride: explicitRiskOverride,
      }
    );

    // Integrate AI BIS Cache + Daily/Container Compliance Remarks into ML Risk Management
    const effectiveAiBisReq =
      r.bisRequired !== null && r.bisRequired !== undefined
        ? Boolean(r.bisRequired)
        : Boolean(aiEntry?.bisRequired);
    const movementStatus = String(r.clearanceMovementStatus || aiEntry?.movementRule || '');

    if (explicitRiskOverride === undefined) {
      if (r.clearanceRiskPct !== null && r.clearanceRiskPct !== undefined && Number(r.clearanceRiskPct) > 0) {
        customs.riskScore = Math.max(5, Math.min(95, Math.round(customs.riskScore * 0.35 + Number(r.clearanceRiskPct) * 0.65)));
      } else if (aiEntry) {
        if (!effectiveAiBisReq && customs.riskScore >= 40 && customs.cargoType !== 'battery' && customs.cargoType !== 'copy') {
          customs.riskScore = Math.min(customs.riskScore, Math.max(16, Number(aiEntry.baseRiskPct || 22)));
        } else if (effectiveAiBisReq || movementStatus === 'Movement Not Allowed') {
          customs.riskScore = Math.max(customs.riskScore, Number(aiEntry.baseRiskPct || 66));
        }
      }

      if (effectiveAiBisReq || movementStatus === 'Movement Restricted' || movementStatus === 'Movement Not Allowed') {
        customs.isRisky = true;
        customs.requiresPartialLoad = true;
      } else if (aiEntry && !effectiveAiBisReq && movementStatus === 'Movement Allowed' && customs.riskScore < 35) {
        customs.isRisky = false;
        customs.requiresPartialLoad = false;
      }
      customs.riskLevel =
        customs.riskScore >= 80
          ? 'CRITICAL'
          : customs.riskScore >= 60
          ? 'HIGH'
          : customs.riskScore >= 35
          ? 'MEDIUM'
          : 'LOW';
    }

    // Apply historical Sales Head category risk shift if no per-receipt explicit override
    if (explicitRiskOverride === undefined && shCategoryRiskShift[customs.itemCategory]) {
      customs.riskScore = Math.max(
        5,
        Math.min(95, Math.round(customs.riskScore + Number(shCategoryRiskShift[customs.itemCategory] || 0)))
      );
      customs.riskLevel =
        customs.riskScore >= 80
          ? 'CRITICAL'
          : customs.riskScore >= 60
          ? 'HIGH'
          : customs.riskScore >= 35
          ? 'MEDIUM'
          : 'LOW';
      customs.isRisky = customs.riskLevel === 'CRITICAL' || customs.riskLevel === 'HIGH' || customs.cargoType !== 'normal' || effectiveAiBisReq;
    }

    if (packagingVarianceFlag) {
      const driftBuffer = Math.min(0.2, unitDriftScore * 0.25);
      customs.riskScore = Math.min(95, Math.round(customs.riskScore + unitDriftScore * 18));
      customs.riskLevel = customs.riskScore >= 80 ? 'CRITICAL' : customs.riskScore >= 60 ? 'HIGH' : customs.riskScore >= 35 ? 'MEDIUM' : 'LOW';
      customs.isRisky = true;
      customs.requiresPartialLoad = true;
      customs.recommendedMaxFractionPerContainer = Math.min(customs.recommendedMaxFractionPerContainer, 1 - driftBuffer);
      customs.riskReasons.push(`Historical unit-drift risk ${Math.round(unitDriftScore * 100)}%; loading buffer applied`);
    }

    // ML probability scoring using trained coefficients + historical rates + party velocity + feedback calibration + Sales Head manual remark weights + AI movement flags
    const tRate = typeRates[customs.cargoType]?.loadRate ?? 0.65;
    const cRate = catRates[customs.itemCategory]?.loadRate ?? 0.65;
    const mkKey = String(r.mainMarka || 'GENERIC').toUpperCase().trim().slice(0, 24);
    const mRate = markaRates[mkKey]?.loadRate ?? 0.65;
    const pKey = String(r.party || 'GENERAL PARTY').toUpperCase().trim().slice(0, 32);
    const pRateObj = partyRates[pKey];
    const pLoadRate = pRateObj?.loadRate ?? 0.6;
    const pAvgDays = Number(pRateObj?.avgAgeDays ?? 18);
    const salesStatusStr = String(r.salesStatus || 'Normal');
    const movementPenaltyBias =
      movementStatus === 'Movement Not Allowed' ? -1.45 : movementStatus === 'Movement Restricted' ? -0.18 : 0.14;
    const salesBoost =
      (/available to deliver/i.test(salesStatusStr) ? 0.24 : /hold/i.test(salesStatusStr) ? -0.55 : 0) +
      (shSignal?.priorityLoad ? 0.35 : shSignal?.priorityHold ? -0.65 : 0);
    const fastTurnBonus = pAvgDays <= 10 ? 0.14 : pAvgDays <= 20 ? 0.06 : 0;
    const customerVelocityScore = Math.round(
      Math.max(0, Math.min(1, pLoadRate * 0.5 + mRate * 0.25 + (bal.isPartiallyLoaded ? 0.15 : 0) + fastTurnBonus + salesBoost)) * 1000
    ) / 1000;

    const itemKey = `${whGroup.groupKey}::${recKey}`;
    const fbItemBias = Number(itemLoadBias[itemKey] ?? itemLoadBias[recKey] ?? 0) + (shSignal ? shSignal.loadBias * 1.35 : 0) + movementPenaltyBias;
    const fbMarkaBias = Number(markaLoadBias[mkKey] ?? 0);
    const fbCatBias = Number(categoryLoadBias[customs.itemCategory] ?? 0);
    const fbWhBias = Number(warehouseLoadBias[rWh.toUpperCase()] ?? warehouseLoadBias[rWh] ?? 0);

    const logOdds =
      (fw.logisticIntercept ?? 0.1) +
      Math.min(1.5, fifoAgeDays / 25) * 0.85 * fifoWeightMult +
      (tRate - 0.5) * 1.1 +
      (cRate - 0.5) * 0.8 +
      (mRate - 0.5) * 0.6 +
      (customerVelocityScore - 0.5) * 0.55 +
      (bal.isPartiallyLoaded ? 0.45 : 0) -
      (customs.riskScore / 100) * 0.55 +
      unitDriftScore * -0.6 +
      fbItemBias +
      fbMarkaBias +
      fbCatBias +
      fbWhBias;

    const mlProb = Math.round(sigmoid(logOdds) * 1000) / 1000;

    // ML predicted split ratio
    const learnedCatSplit = catRates[customs.itemCategory]?.avgSplitFraction ?? 0.85;
    const learnedTypeSplit = typeRates[customs.cargoType]?.avgSplitFraction ?? 0.85;
    const fbSplitOverride = itemSplitOverride[itemKey] ?? itemSplitOverride[recKey];
    const fbCatSplitAdj = Number(catSplitBias[customs.itemCategory] ?? 0);

    let mlSplitRatio =
      fbSplitOverride !== undefined
        ? Number(fbSplitOverride)
        : Math.min(1.0, Math.max(0.1, (learnedCatSplit * 0.5 + learnedTypeSplit * 0.5) + fbCatSplitAdj));

    if (customs.requiresPartialLoad) {
      mlSplitRatio = Math.min(mlSplitRatio, customs.recommendedMaxFractionPerContainer);
    }

    // FIFO score (0..1, normalized after sorting)
    const fifoScore = Math.min(1, fifoAgeDays / 120);

    // 1. NLP Text Classification trained across ALL warehouse goods details (commodity, EN/CN, items, packaging, marks, notes, remarks, salesRemarks)
    const subItemsText = Array.isArray(r.items)
      ? r.items.map((it: any) => `${it.itemName || ''} ${it.english || ''} ${it.chinese || ''} ${it.remarks || ''}`).join(' ')
      : '';
    const goodsItemsText = Array.isArray(r.goodsItems)
      ? r.goodsItems.map((g: any) => `${g.name || ''} ${g.remarks || ''}`).join(' ')
      : '';
    const nlpFullText = `${r.english || ''} ${r.commodity || ''} ${r.chinese || ''} ${r.packaging || ''} ${r.mainMarka || ''} ${r.subMarka || ''} ${r.remarks || ''} ${r.notes || ''} ${r.salesRemarks || ''} ${subItemsText} ${goodsItemsText} ${customs.cargoType}`;
    const nlpRes = scoreItemWithNlp(nlpFullText, modelState?.nlpModel);

    // 2. Unsupervised Anomaly Detection
    const anomRes = detectItemAnomalies(
      r,
      {
        cbmPerCtn,
        wtPerCtn,
        densityKgPerCbm,
        availQty,
        availCbm,
        availWeightKg,
        dateAnomaly: dateInfo.anomaly,
        fifoAgeDays,
        itemCategory: customs.itemCategory,
        riskScore: customs.riskScore,
      },
      modelState?.anomalyDetection
    );

    // 3. Unsupervised Dimension + Weight + Type Stacking Cluster
    const clusterRes = assignStackingCluster(
      {
        cbmPerCtn,
        wtPerCtn,
        densityKgPerCbm,
        riskScore: customs.riskScore,
        cargoType: customs.cargoType,
      },
      modelState?.clusteringModel
    );

    enriched.push({
      receiptId: idStr,
      receipt: r.receipt,
      warehouse: rWh,
      warehouseGroup: whGroup.groupKey,
      groupLabel: whGroup.label,
      date: dateInfo.displayDate,
      effectiveSortDateMs: dateInfo.ms,
      dateAnomaly: dateInfo.anomaly,
      fifoAgeDays,
      fifoRank: 0, // populated per group below
      party: r.party || 'General Party',
      mainMarka: r.mainMarka || '',
      subMarka: r.subMarka || '',
      packaging: r.packaging || 'Carton',
      commodity: r.commodity || r.english || 'General Goods',
      english: r.english || r.commodity || 'General Goods',
      chinese: r.chinese || '',
      itemUse: customs.itemUse,
      hsnCode: customs.hsnCode,
      notes: r.notes || '',
      remarks: r.remarks || '',
      isLabblerGoods: Boolean(r.isLabblerGoods),
      cargoType: customs.cargoType,
      itemCategory: customs.itemCategory,
      riskLevel: customs.riskLevel,
      riskScore: Math.min(100, Math.round(customs.riskScore + (nlpRes.highRiskProb > 0.65 ? 6 : 0))),
      unitDriftScore,
      packagingVarianceFlag,
      isRisky: customs.isRisky || nlpRes.predictedClass === 'HIGH_CUSTOMS_RISK',
      requiresPartialLoad: customs.requiresPartialLoad,
      recommendedMaxFractionPerContainer: customs.recommendedMaxFractionPerContainer,
      maxSingleItemCbmInContainer: customs.maxSingleItemCbmInContainer,
      indiaCustomsRule: customs.indiaCustomsRule,
      chinaCustomsRule: customs.chinaCustomsRule,
      chinaExportTaxFlag: customs.chinaExportTaxFlag,
      chinaExportTaxReason: customs.chinaExportTaxReason,
      riskReasons: customs.riskReasons,
      availableQty: availQty,
      availableCbm: Math.round(availCbm * 1000) / 1000,
      availableWeightKg: Math.round(availWeightKg * 100) / 100,
      cbmPerCtn,
      wtPerCtn,
      densityKgPerCbm: Math.round(densityKgPerCbm * 10) / 10,
      isAlreadyPartial: bal.isPartiallyLoaded,
      inLastPlanRecently: recentReceiptsLoadedSet.has(recKey),
      mlPredictedLoadProb: mlProb,
      mlPredictedSplitRatio: Math.round(mlSplitRatio * 1000) / 1000,
      mlSelectionScore: 0,
      fifoScore,
      anomalyDetected: anomRes.anomalyDetected,
      anomalyScore: anomRes.anomalyScore,
      anomalyReasons: anomRes.anomalyReasons,
      nlpPredictedRiskClass: nlpRes.predictedClass,
      nlpRiskConfidence: nlpRes.confidence,
      stackingClusterId: clusterRes.clusterId,
      stackingClusterLabel: clusterRes.label,
      stackingZone: clusterRes.stackingZone,
      tfLoadScore: 0.5,
      tfRiskAdjustedSplit: mlSplitRatio,
      tfRuleRiskIndex: customs.riskScore,
      gnnNodeKey: `${customs.itemCategory}|${customs.cargoType}|${clusterRes.stackingZone}`,
      ...resolveRowCostTag({
        receipt: r.receipt,
        commodity: r.english || r.commodity || '',
        existingCostTag: r.costTag,
        existingCostTagDetails: r.costTagDetails,
        hsnCode: customs.hsnCode,
      }),
      customerVelocityScore,
      salesStatus: salesStatusStr,
    });
  }

  // 4. TensorFlow.js Batched Neural Network Scoring (Live News API + Customs Rules + Custom Risk + Rule Risk)
  if (enriched.length > 0) {
    const tfInputs = enriched.map((it) => ({
      fifoAgeDays: it.fifoAgeDays,
      availableQty: it.availableQty,
      availableCbm: it.availableCbm,
      availableWeightKg: it.availableWeightKg,
      densityKgPerCbm: it.densityKgPerCbm,
      isAlreadyPartial: it.isAlreadyPartial,
      cargoType: it.cargoType,
      customsRiskScore: it.riskScore,
      nlpHighRiskProb: it.nlpPredictedRiskClass === 'HIGH_CUSTOMS_RISK' ? it.nlpRiskConfidence : it.nlpPredictedRiskClass === 'MEDIUM_BIS_RMS' ? it.nlpRiskConfidence * 0.55 : 0.1,
      isLabblerGoods: it.isLabblerGoods,
      hasCustomsRuleFlag: it.riskScore >= 60 || it.cargoType !== 'normal',
      anomalyScore: Math.max(it.anomalyScore, it.unitDriftScore * 100),
      gnnFloorAffinity: it.stackingZone === 'FLOOR_HEAVY' || it.stackingZone === 'LOWER_DENSE' ? 1 : 0.4,
    }));
    const tfScores = scoreItemsWithTensorFlow(tfInputs, newsVector, modelState?.tfModelWeights);
    for (let i = 0; i < enriched.length; i++) {
      const tfs = tfScores[i];
      if (!tfs) continue;
      enriched[i].tfLoadScore = tfs.tfLoadScore;
      enriched[i].tfRiskAdjustedSplit = tfs.tfRiskAdjustedSplit;
      enriched[i].tfRuleRiskIndex = tfs.tfRuleRiskIndex;
      // Dynamic risk scoring blends base customs evaluation + TF live API/trade-news risk index
      const dynamicRisk = Math.min(
        100,
        Math.round(
          enriched[i].riskScore * 0.72 +
            tfs.tfRuleRiskIndex * 0.28 +
            (newsAlertActive && enriched[i].cargoType !== 'normal' ? 5 : 0)
        )
      );
      enriched[i].riskScore = dynamicRisk;
      enriched[i].riskLevel =
        dynamicRisk >= 80 ? 'CRITICAL' : dynamicRisk >= 60 ? 'HIGH' : dynamicRisk >= 35 ? 'MEDIUM' : 'LOW';
      if (enriched[i].requiresPartialLoad) {
        enriched[i].mlPredictedSplitRatio = Math.min(enriched[i].mlPredictedSplitRatio, tfs.tfRiskAdjustedSplit);
      }
    }
  }

  // Assign group-wise FIFO rank & Adaptive Priority Weighting driven by live throughput + feedback accuracy
  const byGroup = new Map<string, IEnrichedBalanceCandidate[]>();
  for (const item of enriched) {
    if (!byGroup.has(item.warehouseGroup)) byGroup.set(item.warehouseGroup, []);
    byGroup.get(item.warehouseGroup)!.push(item);
  }
  const matchedAcc = Number(modelState?.metrics?.avgMatchedAccuracyPct ?? 0);
  const accBoost = matchedAcc >= 75 ? 0.06 : matchedAcc > 0 ? 0.02 : 0;

  for (const [grpKey, items] of byGroup.entries()) {
    items.sort((a, b) => a.effectiveSortDateMs - b.effectiveSortDateMs);
    const totalGroupCbm = items.reduce((sum, it) => sum + it.availableCbm, 0);
    const recentGrp = lastContainersSummary.filter((c) => c.warehouseGroup === grpKey && c.cbm > 0);
    const avgRecentCbm = recentGrp.length > 0 ? recentGrp.reduce((s, c) => s + c.cbm, 0) / recentGrp.length : 65;
    // Higher backlog relative to recent container throughput shifts weight smoothly toward FIFO clearance
    const backlogPressure = Math.min(1, totalGroupCbm / Math.max(67.7, avgRecentCbm * 2.5));
    const wFifo = Math.min(0.45, 0.30 + backlogPressure * 0.12 - accBoost * 0.5);
    const wTf = newsAlertActive ? 0.28 : 0.24 + accBoost * 0.5;
    const wEns = Math.max(0.25, 1.0 - wFifo - wTf);

    items.forEach((it, idx) => {
      it.fifoRank = idx + 1;
      const rankNorm = 1 - idx / Math.max(1, items.length);
      const costRatio = Number(it.costTagDetails?.todayVsAvgRatio ?? 1.0);
      const costAdj = costRatio > 1.2 ? -0.02 : costRatio < 0.92 ? 0.02 : 0;
      it.mlSelectionScore =
        Math.round((it.mlPredictedLoadProb * wEns + it.tfLoadScore * wTf + rankNorm * wFifo + costAdj) * 1000) / 1000;
    });
  }

  return { candidates: enriched, newsAlertActive, newsVector, lastContainersSummary };
}

/**
 * Trains & persists lightweight TensorFlow.js weights on current JSON stock + live API news signals.
 */
export async function trainAndPersistTfModel(): Promise<any> {
  const modelState = await getOrInitModelState();
  const { candidates, newsVector } = await buildEnrichedUnloadedStock(modelState);
  const idealTargetDens = FORTY_FT_SPECS.recommendedMaxPayloadKg / FORTY_FT_SPECS.targetCbm;
  const samples = candidates.slice(0, 350).map((it) => {
    const densFit = Math.max(0, 1 - Math.abs(it.densityKgPerCbm - idealTargetDens) / 500);
    return {
      features: {
        fifoAgeDays: it.fifoAgeDays,
        availableQty: it.availableQty,
        availableCbm: it.availableCbm,
        availableWeightKg: it.availableWeightKg,
        densityKgPerCbm: it.densityKgPerCbm,
        isAlreadyPartial: it.isAlreadyPartial,
        cargoType: it.cargoType,
        customsRiskScore: it.riskScore,
        nlpHighRiskProb: it.nlpPredictedRiskClass === 'HIGH_CUSTOMS_RISK' ? it.nlpRiskConfidence : 0.2,
        isLabblerGoods: it.isLabblerGoods,
        hasCustomsRuleFlag: it.riskScore >= 60 || it.cargoType !== 'normal',
        anomalyScore: Math.max(it.anomalyScore, it.unitDriftScore * 100),
        gnnFloorAffinity: it.stackingZone === 'FLOOR_HEAVY' || it.stackingZone === 'LOWER_DENSE' ? 1 : 0.4,
      },
      news: newsVector,
      targetLoad: Math.min(0.99, it.mlPredictedLoadProb * 0.8 + densFit * 0.2),
      targetSplit: it.mlPredictedSplitRatio,
      targetRuleRisk: Math.min(1, (it.riskScore + (newsVector.hasCustomsNews ? 8 : 0)) / 100),
    };
  });

  const tfWeights = await trainTfLoadingPlanNetwork(samples);
  await LoadingPlanModelState.findOneAndUpdate(
    { modelKey: 'primary_loading_plan_model' },
    { $set: { tfModelWeights: tfWeights } }
  );
  return tfWeights;
}

/**
 * Generates optimal 40ft container loading plans per Warehouse Group:
 * - YIWU_GROUP (AS-14 + YW-55 can share a container)
 * - GUANGZHOU_GROUP (RS-21 gets its own separate container)
 * Respecting:
 * - 67.7 CBM target (<= 68.5 CBM), 3,750 kg tare, <= 28,750 kg payload, <= 32,500 kg gross
 * - FIFO priority, CBM + Weight density pairing, and Risky-item partial splitting
 */
export async function predictNewLoadingPlans(options: IPredictLoadingPlanOptions = {}) {
  const modelState = await getOrInitModelState();
  const { candidates, newsAlertActive, newsVector, lastContainersSummary } = await buildEnrichedUnloadedStock(modelState);

  const cal = modelState?.feedbackCalibration || {};
  const lc = modelState?.learnedConstraints || {};
  const gnnModel = modelState?.gnnModel || {};

  const spacePctScale =
    options.spaceUtilizationPct !== undefined
      ? Math.max(0.4, Math.min(1.05, Number(options.spaceUtilizationPct) / 100))
      : 1.0;
  const weightPctScale =
    options.weightUtilizationPct !== undefined
      ? Math.max(0.4, Math.min(1.05, Number(options.weightUtilizationPct) / 100))
      : 1.0;

  const targetCbm = Number(
    options.targetCbm ??
      Math.round((FORTY_FT_SPECS.targetCbm * spacePctScale + Number(cal.cbmTargetAdjustment || 0) * spacePctScale) * 100) / 100
  );
  const maxCbm = Number(options.maxCbm ?? Math.max(targetCbm + 0.5, FORTY_FT_SPECS.maxCbm));
  const tareWeightKg = Number(options.tareWeightKg ?? FORTY_FT_SPECS.tareWeightKg);
  const hardMaxPayloadKg = Math.min(
    FORTY_FT_SPECS.hardMaxPayloadKg,
    Number(options.hardMaxPayloadKg ?? FORTY_FT_SPECS.hardMaxPayloadKg)
  );
  const learnedPayloadTarget = Math.max(
    18000,
    Math.min(
      hardMaxPayloadKg,
      Math.round((FORTY_FT_SPECS.recommendedMaxPayloadKg + Number(cal.payloadTargetAdjustmentKg || 0)) * weightPctScale)
    )
  );
  const targetMaxPayloadKg = Math.min(
    hardMaxPayloadKg,
    Number(options.targetMaxPayloadKg ?? learnedPayloadTarget)
  );
  const maxGrossWeightKg = Math.min(
    FORTY_FT_SPECS.maxGrossWeightKg,
    Number(options.maxGrossWeightKg ?? FORTY_FT_SPECS.maxGrossWeightKg)
  );
  const effectivePayloadCeiling = Math.min(hardMaxPayloadKg, maxGrossWeightKg - tareWeightKg);

  const fifoWeight = Math.max(0, Math.min(1, Number(options.fifoWeight ?? 0.65) * Number(cal.fifoWeightMultiplier || 1.0)));
  const customerVelocityWeight = Math.max(0, Math.min(1, Number(options.customerVelocityWeight ?? 0.35)));
  const riskSplitEnabled = options.riskSplitEnabled !== false;
  const maxRiskyCbmRatio = Math.max(
    0,
    Math.min(1.0, Number(options.maxRiskyCbmRatio ?? (lc.maxRiskyCbmRatio ?? 0.30) + Number(cal.riskyShareAdjustment || 0)))
  );
  const containersPerGroup = Math.max(1, Math.min(10, Number(options.containersPerGroup ?? 2)));

  const baseCustomCap = Number(lc.maxCustomPerContainer ?? 2);
  const baseCopyCap = Number(lc.maxCopyPerContainer ?? 2);
  const baseBatteryCap = Number(lc.maxBatteryPerContainer ?? 1);
  const maxCustomPerCont = maxRiskyCbmRatio <= 0.01 ? 0 : maxRiskyCbmRatio >= 0.5 ? Math.max(baseCustomCap, Math.round(maxRiskyCbmRatio * 12)) : baseCustomCap;
  const maxCopyPerCont = maxRiskyCbmRatio <= 0.01 ? 0 : maxRiskyCbmRatio >= 0.5 ? Math.max(baseCopyCap, Math.round(maxRiskyCbmRatio * 10)) : baseCopyCap;
  const maxBatteryPerCont = maxRiskyCbmRatio <= 0.01 ? 0 : maxRiskyCbmRatio >= 0.6 ? Math.max(baseBatteryCap, Math.round(maxRiskyCbmRatio * 6)) : baseBatteryCap;

  // Filter by exact selected warehouses if user picked specific warehouse names
  const selectedWhSet =
    Array.isArray(options.selectedWarehouses) && options.selectedWarehouses.length > 0
      ? new Set(options.selectedWarehouses.map((w) => canonicalizeMlWarehouseName(w)).filter(Boolean))
      : null;
  const mandatoryPartySet = new Set(
    (options.mandatoryParties || []).map((p) => String(p || '').toUpperCase().trim()).filter(Boolean)
  );
  const mandatoryPartyRuleMap = new Map<string, { mode: 'FULLY' | 'PARTLY'; targetContainerSlot: number }>();
  if (options.mandatoryPartyRules && typeof options.mandatoryPartyRules === 'object') {
    for (const [k, v] of Object.entries(options.mandatoryPartyRules)) {
      const cleanK = String(k || '').toUpperCase().trim();
      if (cleanK && v) {
        mandatoryPartyRuleMap.set(cleanK, {
          mode: v.mode === 'PARTLY' ? 'PARTLY' : 'FULLY',
          targetContainerSlot: Number(v.targetContainerSlot || 0) || 0,
        });
        mandatoryPartySet.add(cleanK);
      }
    }
  }
  const mandatoryReceiptSet = new Set(
    (options.mandatoryReceiptIds || []).map((r) => String(r || '').toUpperCase().trim()).filter(Boolean)
  );
  const receiptOverrideMap = new Map<string, ICompulsoryLoadingRule>();
  if (options.mandatoryReceiptOverrides && typeof options.mandatoryReceiptOverrides === 'object') {
    for (const [k, v] of Object.entries(options.mandatoryReceiptOverrides)) {
      const cleanK = String(k || '').toUpperCase().trim();
      if (cleanK && v) receiptOverrideMap.set(cleanK, v);
    }
  }
  const blockedReceiptSet = new Set(
    (options.blockedReceiptIds || []).map((r) => String(r || '').toUpperCase().trim()).filter(Boolean)
  );
  const blockedPartySet = new Set(
    (options.blockedParties || []).map((p) => String(p || '').toUpperCase().trim()).filter(Boolean)
  );
  const blockedCommodityKeywords = (options.blockedCommodities || [])
    .map((k) => String(k || '').toUpperCase().trim())
    .filter((k) => k.length >= 2);

  const isCandidateBlocked = (c: IEnrichedBalanceCandidate): string | null => {
    const rIdU = String(c.receiptId || '').toUpperCase().trim();
    const rNoU = String(c.receipt || '').toUpperCase().trim();
    const partyU = String(c.party || '').toUpperCase().trim();
    const markaU = String(c.mainMarka || '').toUpperCase().trim();
    const subMarkaU = String(c.subMarka || '').toUpperCase().trim();
    if (blockedReceiptSet.has(rNoU) || blockedReceiptSet.has(rIdU)) {
      return `Blocked by Special Rule: Receipt #${c.receipt} excluded from plan`;
    }
    if (partyU && blockedPartySet.has(partyU)) {
      return `Blocked by Special Rule: Party "${c.party}" excluded from plan`;
    }
    if (markaU && blockedPartySet.has(markaU)) {
      return `Blocked by Special Rule: Marka "${c.mainMarka}" excluded from plan`;
    }
    if (subMarkaU && blockedPartySet.has(subMarkaU)) {
      return `Blocked by Special Rule: SubMarka "${c.subMarka}" excluded from plan`;
    }
    if (blockedCommodityKeywords.length > 0) {
      const text = `${c.english || ''} ${c.commodity || ''} ${c.chinese || ''} ${c.itemUse || ''}`.toUpperCase();
      const hit = blockedCommodityKeywords.find((kw) => text.includes(kw));
      if (hit) {
        return `Blocked by Special Rule: Item matches "${hit}"`;
      }
    }
    return null;
  };

  const filteredCandidates = selectedWhSet
    ? candidates.filter((c) => selectedWhSet.has(c.warehouse.trim().toUpperCase()))
    : candidates;

  const targetGroups =
    options.warehouseGroup && options.warehouseGroup !== 'ALL'
      ? [options.warehouseGroup]
      : Array.from(new Set(filteredCandidates.map((c) => c.warehouseGroup))).sort();

  const batchPrefix = String(options.batchPrefix || 'LP-BATCH').trim();
  const batchId = `${batchPrefix}-${Date.now()}`;
  const generatedPlans: any[] = [];
  const rlPolicy = modelState?.rlPolicy || {};

  for (const groupKey of targetGroups) {
    // Deep copy mutable remaining balances for multi-container sequential planning in this group
    // Preserve full availableQty in pool so PARTLY splits leave remainders for EP1, EP2, EP3...
    const pool = filteredCandidates
      .filter((c) => c.warehouseGroup === groupKey)
      .map((c) => ({ ...c }));

    if (pool.length === 0) continue;

    const explicitGroupCount = options.warehouseContainerCounts?.[groupKey];
    const groupCountRaw =
      explicitGroupCount !== undefined
        ? Number(explicitGroupCount)
        : pool.reduce((mx, p) => Math.max(mx, Number(options.warehouseContainerCounts?.[p.warehouse.toUpperCase()] || 0)), 0);

    // If user explicitly enters 0, run ML Auto-Estimate to compute the optimal number of 68 CBM / 28T containers
    const isMlAutoEstimateMode = explicitGroupCount !== undefined && Number(explicitGroupCount) === 0;
    let groupContainersCount: number;
    if (isMlAutoEstimateMode) {
      const totalGroupCbm = pool.reduce((s, p) => s + Number(p.availableCbm || 0), 0);
      const totalGroupWt = pool.reduce((s, p) => s + Number(p.availableWeightKg || 0), 0);
      const effTargetCbm = Math.max(40, targetCbm || 68.0);
      const effMaxWt = Math.max(12000, targetMaxPayloadKg || 28000);
      const fullByCbm = Math.floor(totalGroupCbm / effTargetCbm);
      const remCbm = totalGroupCbm - fullByCbm * effTargetCbm;
      const byCbm = fullByCbm + (remCbm >= effTargetCbm * 0.45 || fullByCbm === 0 ? 1 : 0);
      const byWt = Math.ceil(totalGroupWt / effMaxWt);
      const maxSensibleByCbm = Math.max(1, Math.ceil(totalGroupCbm / Math.max(30, effTargetCbm * 0.65)));
      groupContainersCount = Math.max(1, Math.min(10, Math.max(byCbm, Math.min(byWt, maxSensibleByCbm))));
    } else {
      groupContainersCount = Math.max(1, Math.min(10, groupCountRaw > 0 ? groupCountRaw : containersPerGroup));
    }

    const existingSeqCount = await LoadingPlanPrediction.countDocuments({ warehouseGroup: groupKey });
    const classifyTier = (it: { riskLevel?: string; riskScore?: number; cargoType?: string }): 'SAFE' | 'MODERATE' | 'RISKY' | 'VERY_RISKY' => {
      const rl = String(it.riskLevel || 'LOW').toUpperCase();
      const rs = Number(it.riskScore || 0);
      const ct = String(it.cargoType || 'normal').toLowerCase();
      if (rl === 'CRITICAL' || ct === 'battery' || rs >= 80) return 'VERY_RISKY';
      if (rl === 'HIGH' || ct === 'custom' || ct === 'copy' || rs >= 60) return 'RISKY';
      if (rl === 'MEDIUM' || rs >= 35) return 'MODERATE';
      return 'SAFE';
    };

    const currentMonth = new Date().getMonth() + 1;
    const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const mProfiles = (lc as any)?.monthlyClearanceProfiles || {};
    const curMonthProfile = mProfiles[String(currentMonth)] || {
      month: currentMonth,
      monthLabel: monthNames[currentMonth - 1],
      avgRiskyCbmPct: 24,
      avgTransitDays: mProfiles.globalAvgTransitDays || 26,
      clearanceDifficulty: 'MODERATE',
      recommendedRiskDelta: 0,
    };
    const effectiveClearanceRegime: 'SMOOTH' | 'MODERATE' | 'STRICT' = newsAlertActive
      ? 'STRICT'
      : (curMonthProfile.clearanceDifficulty || 'MODERATE');
    const seasonalRiskDelta = newsAlertActive
      ? -0.04
      : Number(curMonthProfile.recommendedRiskDelta || 0);

    // Baseline warehouse risk inventory across entire group pool (before C1/P1, C2/P2, C3/P3 splits)
    const initPoolStats = (() => {
      let totalCbm = 0;
      let safeCbm = 0, modCbm = 0, riskyCbm = 0, vrCbm = 0;
      let safeCnt = 0, modCnt = 0, riskyCnt = 0, vrCnt = 0;
      for (const item of pool) {
        if (item.availableQty <= 0 || item.availableCbm <= 0.005) continue;
        totalCbm += item.availableCbm;
        const tier = classifyTier(item);
        if (tier === 'VERY_RISKY') { vrCbm += item.availableCbm; vrCnt++; }
        else if (tier === 'RISKY') { riskyCbm += item.availableCbm; riskyCnt++; }
        else if (tier === 'MODERATE') { modCbm += item.availableCbm; modCnt++; }
        else { safeCbm += item.availableCbm; safeCnt++; }
      }
      return {
        totalCbm: Math.round(totalCbm * 100) / 100,
        totalItems: safeCnt + modCnt + riskyCnt + vrCnt,
        safeCbm: Math.round(safeCbm * 100) / 100,
        modCbm: Math.round(modCbm * 100) / 100,
        riskyCbm: Math.round(riskyCbm * 100) / 100,
        vrCbm: Math.round(vrCbm * 100) / 100,
        safeCnt, modCnt, riskyCnt, vrCnt,
      };
    })();

    for (let seq = 1; seq <= groupContainersCount; seq++) {
      const remainingPool = pool.filter((p) => p.availableQty > 0 && p.availableCbm > 0.005).map((p) => ({ ...p }));
      if (remainingPool.length === 0) break;

      // Compute remaining slot risk distribution for equal proportional risk sharing across P1, P2, P3...
      const remSlots = Math.max(1, groupContainersCount - seq + 1);
      let remTotalCbm = 0;
      let remSafeCbm = 0;
      let remHighRiskCbm = 0;
      for (const it of remainingPool) {
        remTotalCbm += it.availableCbm;
        const t = classifyTier(it);
        if (t === 'SAFE') remSafeCbm += it.availableCbm;
        if (t === 'RISKY' || t === 'VERY_RISKY') remHighRiskCbm += it.availableCbm;
      }

      const whHighRiskRatio = remTotalCbm > 0 ? remHighRiskCbm / remTotalCbm : 0;
      const whSafeCbmRatio = remTotalCbm > 0 ? remSafeCbm / remTotalCbm : 1;

      // Proportional Warehouse + Monthly Clearance Adjusted Risk Target:
      // Unless user explicitly forced ultra-strict (< 15%) or disabled splitting, spread warehouse risky cargo evenly!
      const userStrictCap = options.maxRiskyCbmRatio !== undefined && Number(options.maxRiskyCbmRatio) < 0.15;
      const adaptiveRiskyRatio = !riskSplitEnabled
        ? 1.0
        : userStrictCap
        ? maxRiskyCbmRatio
        : remHighRiskCbm <= 0.2
        ? 0
        : Math.max(
            0.08,
            Math.min(
              0.48,
              Math.max(maxRiskyCbmRatio, Math.min(0.45, whHighRiskRatio)) + seasonalRiskDelta
            )
          );

      // Distribute remaining warehouse risky CBM equally across remaining containers in this request
      const equalBatchRiskySliceCbm = remHighRiskCbm / remSlots;
      const effectiveRiskCbmCeiling = !riskSplitEnabled
        ? targetCbm
        : userStrictCap
        ? targetCbm * maxRiskyCbmRatio
        : remHighRiskCbm <= 0.2
        ? 0
        : Math.min(
            targetCbm * adaptiveRiskyRatio,
            Math.max(equalBatchRiskySliceCbm, targetCbm * Math.min(adaptiveRiskyRatio, whHighRiskRatio + 0.05))
          );
      const effectiveRiskRatio = targetCbm > 0 ? effectiveRiskCbmCeiling / targetCbm : adaptiveRiskyRatio;
      const requiredSafeCbmPct = Math.round(
        Math.max(
          45,
          Math.min(
            100,
            remHighRiskCbm <= 0.2
              ? 100
              : Math.min(whSafeCbmRatio * 100 + (effectiveClearanceRegime === 'STRICT' ? 4 : effectiveClearanceRegime === 'SMOOTH' ? -3 : 0), 100 - effectiveRiskRatio * 100)
          )
        ) * 10
      ) / 10;

      const slotCustomCap = userStrictCap ? maxCustomPerCont : Math.max(maxCustomPerCont, Math.ceil(initPoolStats.riskyCnt / groupContainersCount) + 1);
      const slotCopyCap = userStrictCap ? maxCopyPerCont : Math.max(maxCopyPerCont, Math.min(4, Math.ceil(initPoolStats.riskyCnt / groupContainersCount) + 1));
      const slotBatteryCap = userStrictCap ? maxBatteryPerCont : Math.max(maxBatteryPerCont, Math.min(2, Math.ceil(initPoolStats.vrCnt / groupContainersCount)));

      let curCbm = 0;
      let curPayloadKg = 0;
      let curNormalCbm = 0;
      let curRiskyCbm = 0;
      let curCustomCount = 0;
      let curCopyCount = 0;
      let curBatteryCount = 0;
      const bayWeights: [number, number, number, number] = [0, 0, 0, 0];
      const bayCbms: [number, number, number, number] = [0, 0, 0, 0];
      let rlBonusSum = 0;
      let gnnAffinitySum = 0;
      const chosenItems: IPredictedLoadingItem[] = [];
      const chosenMeta: Array<{ gnnNodeKey: string; stackingZone: string }> = [];
      const chosenReceiptSet = new Set<string>();
      const skipReasons = new Map<string, string>();

      // Multi-pass greedy + density-balanced optimizer
      // Pass 1: Strict FIFO + Proportional Warehouse Risk + Density-balanced filling
      // Pass 2: Fine-tuning top-up to hit ~68.0 CBM without violating payload/risk
      for (let pass = 1; pass <= 2; pass++) {
        let progress = true;
        const passStopMargin = pass === 2 ? 0.03 : 0.15;
        while (progress && curCbm < targetCbm - passStopMargin) {
          progress = false;
          const remCbmSpace = maxCbm - curCbm;
          const remPayloadSpace = effectivePayloadCeiling - curPayloadKg;
          if (remCbmSpace < 0.05 || remPayloadSpace < 10) break;

          // Joint Space (CBM) + Weight (KG) + Target Weight Density 2D utilization target for current fill state
          const cbmRemainingRatio = Math.max(0.01, (targetCbm - curCbm) / Math.max(1, targetCbm));
          const wtRemainingRatio = Math.max(0.01, (targetMaxPayloadKg - curPayloadKg) / Math.max(1, targetMaxPayloadKg));
          const derivedRemainingDensity = (targetMaxPayloadKg - curPayloadKg) / Math.max(0.5, targetCbm - curCbm);
          const explicitDensity = Number(options.targetWeightDensityKgPerCbm || 0);
          const curIdealDensity = Math.max(
            160,
            Math.min(
              780,
              explicitDensity > 0 ? derivedRemainingDensity * 0.45 + explicitDensity * 0.55 : derivedRemainingDensity
            )
          );

          let bestItem: IEnrichedBalanceCandidate | null = null;
          let bestQty = 0;
          let bestCbm = 0;
          let bestWt = 0;
          let bestScore = -Infinity;
          let bestRlBonus = 0;
          let bestGnnAff = 0.75;
          let bestReason = '';

          for (const cand of remainingPool) {
            if (cand.availableQty <= 0 || chosenReceiptSet.has(cand.receiptId)) continue;

            const blockReason = isCandidateBlocked(cand);
            if (blockReason) {
              skipReasons.set(cand.receiptId, blockReason);
              continue;
            }

            const rIdKey = String(cand.receiptId || '').toUpperCase().trim();
            const rNoKey = String(cand.receipt || '').toUpperCase().trim();
            const partyKey = String(cand.party || '').toUpperCase().trim();
            const receiptOv = receiptOverrideMap.get(rNoKey) || receiptOverrideMap.get(rIdKey);
            const partyRule = partyKey ? mandatoryPartyRuleMap.get(partyKey) : undefined;

            const isMandatoryReceipt = mandatoryReceiptSet.has(rIdKey) || mandatoryReceiptSet.has(rNoKey);
            const isMandatoryCustomer = isMandatoryReceipt || (partyKey ? mandatoryPartySet.has(partyKey) : false);

            // Honor targetContainerSlot assignment (e.g. load compulsory item specifically into P1 vs P2)
            const targetSlot = Number(receiptOv?.targetContainerSlot || partyRule?.targetContainerSlot || 0) || 0;
            if (targetSlot > 0 && targetSlot <= groupContainersCount && targetSlot !== seq) {
              skipReasons.set(cand.receiptId, `Reserved by Special Loading Plan for Container P${targetSlot}`);
              continue;
            }

            // Determine compulsory loading mode ('FULLY' vs 'PARTLY')
            const compulsoryMode: 'FULLY' | 'PARTLY' | null = isMandatoryReceipt
              ? receiptOv?.mode || (receiptOv?.plannedQty && receiptOv.plannedQty < cand.availableQty ? 'PARTLY' : 'FULLY')
              : isMandatoryCustomer
              ? partyRule?.mode || 'FULLY'
              : null;

            // Check customs container concentration limits (bypassed only if user explicitly marked customer/receipt compulsory)
            if (!isMandatoryCustomer) {
              if (cand.cargoType === 'custom' && curCustomCount >= slotCustomCap) {
                skipReasons.set(cand.receiptId, `Deferred: Container already has ${curCustomCount} CUSTOM items (India/China RMS limit)`);
                continue;
              }
              if (cand.cargoType === 'copy' && curCopyCount >= slotCopyCap) {
                skipReasons.set(cand.receiptId, `Deferred: Container already has ${curCopyCount} COPY items (IPR customs limit)`);
                continue;
              }
              if (cand.cargoType === 'battery' && curBatteryCount >= slotBatteryCap) {
                skipReasons.set(cand.receiptId, `Deferred: Container already has ${curBatteryCount} BATTERY item (IMDG/DG limit)`);
                continue;
              }

              const maxRiskyCbmLeft = effectiveRiskCbmCeiling - curRiskyCbm;
              if (cand.isRisky && (effectiveRiskRatio <= 0.01 || (riskSplitEnabled && maxRiskyCbmLeft < 0.20))) {
                skipReasons.set(cand.receiptId, `Deferred: Proportional risk share reached ${Math.round(effectiveRiskRatio * 100)}% container budget`);
                continue;
              }
            }

            // Compute maximum cartons allowed for this item in THIS container
            let allowedQty = cand.availableQty;

            if (isMandatoryReceipt && compulsoryMode === 'PARTLY') {
              let reqPartial = Math.max(1, Math.floor(cand.availableQty * 0.5));
              if (receiptOv?.plannedQty !== undefined && Number(receiptOv.plannedQty) > 0) {
                reqPartial = Math.max(1, Math.min(cand.availableQty, Math.round(Number(receiptOv.plannedQty))));
              } else if (receiptOv?.plannedCbm !== undefined && Number(receiptOv.plannedCbm) > 0) {
                reqPartial = Math.max(1, Math.min(cand.availableQty, Math.round(Number(receiptOv.plannedCbm) / Math.max(0.001, cand.cbmPerCtn))));
              } else if (receiptOv?.plannedWeightKg !== undefined && Number(receiptOv.plannedWeightKg) > 0) {
                reqPartial = Math.max(1, Math.min(cand.availableQty, Math.round(Number(receiptOv.plannedWeightKg) / Math.max(0.1, cand.wtPerCtn))));
              }
              allowedQty = reqPartial;
            } else if (isMandatoryCustomer && compulsoryMode === 'PARTLY' && cand.availableQty > 2) {
              allowedQty = Math.max(1, Math.floor(cand.availableQty * 0.5));
            } else if (!isMandatoryCustomer) {
              const maxRiskyCbmLeft = effectiveRiskCbmCeiling - curRiskyCbm;
              // Rule A: Risky item partial loading rule ("jis time risk hai usko ek sath load nahi kar")
              if (riskSplitEnabled && cand.requiresPartialLoad && effectiveRiskRatio < 0.9) {
                const fracCap = Math.min(1, Math.max(cand.recommendedMaxFractionPerContainer, cand.mlPredictedSplitRatio || 0.5) + Math.max(0, effectiveRiskRatio - 0.30) * 0.65);
                const qtyByFrac = Math.max(1, Math.floor(cand.availableQty * fracCap));
                const singleCbmCap = effectiveRiskRatio >= 0.4 ? Math.max(cand.maxSingleItemCbmInContainer, effectiveRiskCbmCeiling * 0.55) : cand.maxSingleItemCbmInContainer;
                const qtyBySingleCbm = Math.max(1, Math.floor(singleCbmCap / Math.max(0.001, cand.cbmPerCtn)));
                const qtyByRiskBudget = Math.max(0, Math.floor(maxRiskyCbmLeft / Math.max(0.001, cand.cbmPerCtn)));
                allowedQty = Math.min(allowedQty, qtyByFrac, qtyBySingleCbm, qtyByRiskBudget);
                if (allowedQty <= 0) {
                  skipReasons.set(cand.receiptId, 'Deferred: Proportional risky CBM share filled for this container');
                  continue;
                }
              } else if (cand.isRisky && effectiveRiskRatio < 1.0) {
                const qtyByRiskBudget = Math.max(0, Math.floor(maxRiskyCbmLeft / Math.max(0.001, cand.cbmPerCtn)));
                allowedQty = Math.min(allowedQty, qtyByRiskBudget);
                if (allowedQty <= 0) {
                  skipReasons.set(cand.receiptId, 'Deferred: Proportional risky CBM share filled for this container');
                  continue;
                }
              }
            }

            // Rule B: Container physical CBM & Weight limits (keep 68.0 CBM target tight without 15% drift under-filling)
            const cbmSafetyFactor = pass === 2 ? 1.0 : 1 + Math.min(0.02, cand.unitDriftScore * 0.02);
            const weightSafetyFactor = pass === 2 ? 1.0 : 1 + Math.min(0.03, cand.unitDriftScore * 0.03);
            const rawCbmSpaceForTarget = pass === 2 ? Math.min(remCbmSpace, Math.max(0, targetCbm + 0.35 - curCbm)) : remCbmSpace;
            const maxQtyByCbm =
              pass === 2 && cand.cbmPerCtn > 0
                ? Math.min(
                    Math.floor(remCbmSpace / Math.max(0.001, cand.cbmPerCtn)),
                    Math.max(
                      Math.floor(rawCbmSpaceForTarget / Math.max(0.001, cand.cbmPerCtn)),
                      Math.round((targetCbm - curCbm) / Math.max(0.001, cand.cbmPerCtn))
                    )
                  )
                : Math.floor(remCbmSpace / Math.max(0.001, cand.cbmPerCtn * cbmSafetyFactor));
            const maxQtyByWt = Math.floor(remPayloadSpace / Math.max(0.1, cand.wtPerCtn * weightSafetyFactor));
            const fitQty = Math.min(allowedQty, maxQtyByCbm, maxQtyByWt);

            if (fitQty <= 0) {
              if (maxQtyByWt <= 0) {
                skipReasons.set(cand.receiptId, `Deferred: Exceeds ${effectivePayloadCeiling.toLocaleString()} kg payload limit`);
              } else {
                skipReasons.set(cand.receiptId, `Deferred: Exceeds ${maxCbm} CBM space limit`);
              }
              continue;
            }

            // On Pass 1, prefer not splitting small normal items awkwardly (< 25% of lot) unless needed on Pass 2
            const fitFraction = fitQty / cand.availableQty;
            if (!isMandatoryCustomer && pass === 1 && !cand.isRisky && fitFraction < 0.35 && cand.availableQty > 5 && curCbm < targetCbm - 6) {
              continue;
            }

            const fitCbm = fitQty * cand.cbmPerCtn;
            const fitWt = fitQty * cand.wtPerCtn;

            // Multi-Model Scoring + Dual Space & Weight 2D Knapsack Optimization:
            // FIFO + Ensemble ML + TensorFlow Live-API Score + RL Q-Policy + GNN Spatial Affinity + Proportional Risk Balance
            const fifoNorm = 1 - (cand.fifoRank - 1) / Math.max(1, remainingPool.length);
            const densityDiff = Math.abs(cand.densityKgPerCbm - curIdealDensity);
            const densityScore = Math.max(0, 1 - densityDiff / 380);

            const afterCbmUtil = Math.min(1.05, (curCbm + fitCbm) / Math.max(1, targetCbm));
            const afterWtUtil = Math.min(1.05, (curPayloadKg + fitWt) / Math.max(1, targetMaxPayloadKg));
            const utilBalanceGap = Math.abs(afterCbmUtil - afterWtUtil);
            const swBal = Math.max(0, Math.min(1, Number(options.spaceWeightBalance ?? 0.5)));
            const wSpace = 0.85 - swBal * 0.45;
            const wWt = 0.40 + swBal * 0.45;
            const jointUtilGain =
              (fitCbm / Math.max(1, targetCbm - curCbm)) * wSpace +
              (fitWt / Math.max(400, targetMaxPayloadKg - curPayloadKg)) * wWt;
            const cbmUrgencyBonus =
              cbmRemainingRatio > wtRemainingRatio + 0.08 && cand.densityKgPerCbm < curIdealDensity
                ? 0.26 * (1.2 - swBal * 0.4)
                : 0;
            const wtUrgencyBonus =
              wtRemainingRatio > cbmRemainingRatio + 0.08 && cand.densityKgPerCbm > curIdealDensity
                ? 0.26 * (0.8 + swBal * 0.4)
                : 0;
            const dualSpaceWeightScore =
              Math.min(0.55, jointUtilGain * 0.42) +
              Math.max(-0.28, 0.22 - utilBalanceGap * 0.55) +
              cbmUrgencyBonus +
              wtUrgencyBonus;

            const prematureWeightExhaustionPenalty =
              pass === 1 && curPayloadKg + fitWt > targetMaxPayloadKg * 0.94 && curCbm + fitCbm < targetCbm * 0.72
                ? -0.55
                : 0;
            const heavyPenalty =
              curPayloadKg + fitWt > targetMaxPayloadKg
                ? -0.45
                : prematureWeightExhaustionPenalty;
            const recentRepeatPenalty = cand.inLastPlanRecently && cand.isRisky ? -0.14 : 0;
            const partialCarryBonus = cand.isAlreadyPartial ? 0.14 : 0;

            // Proportional Warehouse Risk Inclusion Bonus:
            // Pulls container risk steadily up toward equal slice of warehouse risky cargo so risky items don't get left behind!
            const riskDeficitRatio =
              effectiveRiskCbmCeiling > 0
                ? Math.max(-1, (effectiveRiskCbmCeiling - curRiskyCbm) / Math.max(1, effectiveRiskCbmCeiling))
                : 0;
            const proportionalRiskBias = cand.isRisky
              ? riskDeficitRatio > 0.12
                ? 0.26 * riskDeficitRatio
                : -0.12
              : riskDeficitRatio <= 0.12
              ? 0.18
              : 0.04;

            const cbmBonus = Math.min(0.25, fitCbm / 25);

            const rlBonus = computeRlQActionBonus(
              rlPolicy,
              { whGroup: groupKey, curCbm, curWt: curPayloadKg, curRiskyCbm },
              {
                cargoType: cand.cargoType,
                itemCategory: cand.itemCategory,
                isPartialSplit: fitQty < cand.availableQty,
                splitFraction: fitFraction,
              }
            );
            const gnnAff = scoreGnnSpatialAffinity(gnnModel, cand.gnnNodeKey, cand.stackingZone, chosenMeta);

            let zonePhaseBonus = 0;
            if (curCbm < 28 && (cand.stackingZone === 'FLOOR_HEAVY' || cand.stackingZone === 'LOWER_DENSE')) {
              zonePhaseBonus = 0.12;
            } else if (curCbm >= 40 && (cand.stackingZone === 'UPPER_LIGHT' || cand.stackingZone === 'TOP_BULKY')) {
              zonePhaseBonus = 0.12;
            }

            const clearanceSafetyBonus = (1 - Math.min(1, cand.riskScore / 100)) * (effectiveClearanceRegime === 'STRICT' ? 0.22 : 0.10);
            const customerVelocityBonus = cand.customerVelocityScore * customerVelocityWeight * 0.45;
            const anomalyPenalty = cand.anomalyScore >= 50 ? -0.22 : cand.anomalyDetected ? -0.06 : 0;

            const mandatoryCustomerBonus = isMandatoryReceipt ? 60.0 : isMandatoryCustomer ? 50.0 : 0;

            const score =
              mandatoryCustomerBonus +
              fifoNorm * fifoWeight +
              cand.mlPredictedLoadProb * (1 - fifoWeight * 0.5) * 0.65 +
              cand.tfLoadScore * 0.25 +
              rlBonus * 0.35 +
              (gnnAff - 0.5) * 0.25 +
              densityScore * 0.28 +
              dualSpaceWeightScore +
              clearanceSafetyBonus +
              customerVelocityBonus +
              zonePhaseBonus +
              partialCarryBonus +
              proportionalRiskBias +
              cbmBonus +
              heavyPenalty +
              recentRepeatPenalty +
              anomalyPenalty;

            if (score > bestScore) {
              bestScore = score;
              bestItem = cand;
              bestQty = fitQty;
              bestCbm = Math.round(fitCbm * 1000) / 1000;
              bestWt = Math.round(fitWt * 100) / 100;
              bestRlBonus = rlBonus;
              bestGnnAff = gnnAff;

              const reasons: string[] = [];
              if (isMandatoryReceipt) {
                reasons.push(
                  `★ COMPULSORY ${compulsoryMode === 'PARTLY' ? 'PARTLY' : 'FULLY'} RECEIPT #${cand.receipt}${targetSlot > 0 ? ` → P${targetSlot}` : ''}`
                );
              } else if (isMandatoryCustomer) {
                reasons.push(
                  `★ COMPULSORY ${compulsoryMode === 'PARTLY' ? 'PARTLY' : 'FULL'} PARTY (${cand.party})${targetSlot > 0 ? ` → P${targetSlot}` : ''}`
                );
              }
              if (cand.fifoRank <= 15) reasons.push(`FIFO #${cand.fifoRank} (${cand.fifoAgeDays}d in WH)`);
              if (cand.isAlreadyPartial) reasons.push('Carry-forward partial balance');
              if (cand.customerVelocityScore >= 0.62) reasons.push('Fast-moving customer');
              if (cand.riskScore <= 25) reasons.push('Safe customs clearance');
              if (fitQty < cand.availableQty) {
                reasons.push(
                  cand.isRisky
                    ? `Risk-split ${fitQty}/${cand.availableQty} CTN (${cand.cargoType.toUpperCase()} customs safety)`
                    : `Partial fit ${fitQty}/${cand.availableQty} CTN to hit ${targetCbm} CBM`
                );
              } else {
                reasons.push('Full lot fit');
              }
              if (Math.abs(cand.densityKgPerCbm - curIdealDensity) < 160) {
                reasons.push('Optimal weight/CBM density pair');
              }
              if (gnnAff >= 0.72) reasons.push(`GNN 3D match (${Math.round(gnnAff * 100)}%)`);
              if (cand.anomalyDetected) reasons.push(`⚠ Anomaly ${cand.anomalyScore}/100`);
              bestReason = reasons.join(' • ');
            }
          }

          if (!bestItem || bestQty <= 0) break;

          // Commit best item to this container + assign 3D Bay/Layer/Side placement
          const origAvailQty = bestItem.availableQty;
          const origAvailCbm = bestItem.availableCbm;
          const origAvailWt = bestItem.availableWeightKg;
          const splitFrac = Math.round((bestQty / Math.max(1, origAvailQty)) * 1000) / 1000;
          const placement = assign3dSpatialPlacement(
            {
              stackingZone: bestItem.stackingZone,
              riskScore: bestItem.riskScore,
              plannedWeightKg: bestWt,
              plannedCbm: bestCbm,
            },
            bayWeights,
            bayCbms,
            chosenItems.length
          );

          chosenItems.push({
            receiptId: bestItem.receiptId,
            receipt: bestItem.receipt,
            warehouse: bestItem.warehouse,
            date: bestItem.date,
            dateAnomaly: bestItem.dateAnomaly,
            fifoAgeDays: bestItem.fifoAgeDays,
            fifoRank: bestItem.fifoRank,
            party: bestItem.party,
            mainMarka: bestItem.mainMarka,
            subMarka: bestItem.subMarka,
            packaging: bestItem.packaging,
            commodity: bestItem.commodity,
            english: bestItem.english,
            chinese: bestItem.chinese,
            itemUse: bestItem.itemUse,
            hsnCode: bestItem.hsnCode,
            notes: bestItem.notes,
            remarks: bestItem.remarks,
            isLabblerGoods: bestItem.isLabblerGoods,
            cargoType: bestItem.cargoType,
            riskLevel: bestItem.riskLevel,
            riskScore: bestItem.riskScore,
            unitDriftScore: bestItem.unitDriftScore,
            packagingVarianceFlag: bestItem.packagingVarianceFlag,
            indiaCustomsRule: bestItem.indiaCustomsRule,
            chinaCustomsRule: bestItem.chinaCustomsRule,
            availableQty: origAvailQty,
            availableCbm: origAvailCbm,
            availableWeightKg: origAvailWt,
            plannedQty: bestQty,
            plannedCbm: bestCbm,
            plannedWeightKg: bestWt,
            isPartialSplit: bestQty < origAvailQty,
            splitFraction: splitFrac,
            densityKgPerCbm: bestItem.densityKgPerCbm,
            mlSelectionScore: Math.round(bestScore * 1000) / 1000,
            mlPredictedLoadProb: bestItem.mlPredictedLoadProb,
            mlPredictedSplitRatio: bestItem.mlPredictedSplitRatio,
            rlPolicyBonus: bestRlBonus,
            anomalyDetected: bestItem.anomalyDetected,
            anomalyScore: bestItem.anomalyScore,
            anomalyReasons: bestItem.anomalyReasons,
            nlpPredictedRiskClass: bestItem.nlpPredictedRiskClass,
            nlpRiskConfidence: bestItem.nlpRiskConfidence,
            stackingClusterId: bestItem.stackingClusterId,
            stackingClusterLabel: bestItem.stackingClusterLabel,
            stackingZone: bestItem.stackingZone,
            gnnSpatialScore: bestGnnAff,
            spatialPlacement: placement,
            selectionReason: bestReason,
          });

          chosenMeta.push({ gnnNodeKey: bestItem.gnnNodeKey, stackingZone: bestItem.stackingZone });
          rlBonusSum += bestRlBonus;
          gnnAffinitySum += bestGnnAff;

          chosenReceiptSet.add(bestItem.receiptId);
          curCbm = Math.round((curCbm + bestCbm) * 1000) / 1000;
          curPayloadKg = Math.round((curPayloadKg + bestWt) * 100) / 100;
          if (bestItem.isRisky) {
            curRiskyCbm = Math.round((curRiskyCbm + bestCbm) * 1000) / 1000;
          } else {
            curNormalCbm = Math.round((curNormalCbm + bestCbm) * 1000) / 1000;
          }
          if (bestItem.cargoType === 'custom') curCustomCount++;
          if (bestItem.cargoType === 'copy') curCopyCount++;
          if (bestItem.cargoType === 'battery') curBatteryCount++;

          // Subtract from option clone pool during this option pass
          bestItem.availableQty = Math.max(0, bestItem.availableQty - bestQty);
          bestItem.availableCbm = Math.max(0, Math.round((bestItem.availableCbm - bestCbm) * 1000) / 1000);
          bestItem.availableWeightKg = Math.max(0, Math.round((bestItem.availableWeightKg - bestWt) * 100) / 100);

          progress = true;
        }
      }

      if (chosenItems.length === 0) continue;

      const totalCartons = chosenItems.reduce((s, it) => s + it.plannedQty, 0);
      const totalGrossWeightKg = Math.round((tareWeightKg + curPayloadKg) * 100) / 100;

      // Exact 4-tier breakdown (Safe / Moderate / Risky / Very Risky)
      let planSafeCbm = 0, planModCbm = 0, planRiskyTierCbm = 0, planVrCbm = 0;
      let planSafeCnt = 0, planModCnt = 0, planRiskyTierCnt = 0, planVrCnt = 0;
      for (const it of chosenItems) {
        const tier = classifyTier(it);
        if (tier === 'VERY_RISKY') { planVrCbm += it.plannedCbm; planVrCnt++; }
        else if (tier === 'RISKY') { planRiskyTierCbm += it.plannedCbm; planRiskyTierCnt++; }
        else if (tier === 'MODERATE') { planModCbm += it.plannedCbm; planModCnt++; }
        else { planSafeCbm += it.plannedCbm; planSafeCnt++; }
      }
      const round2 = (n: number) => Math.round(n * 100) / 100;
      const pctOfCbm = (part: number) => (curCbm > 0 ? Math.round((part / curCbm) * 1000) / 10 : 0);
      const pctOfItems = (cnt: number) => (chosenItems.length > 0 ? Math.round((cnt / chosenItems.length) * 1000) / 10 : 0);

      const safeCbmPct = pctOfCbm(planSafeCbm);
      const moderateCbmPct = pctOfCbm(planModCbm);
      const riskyTierCbmPct = pctOfCbm(planRiskyTierCbm);
      const veryRiskyCbmPct = pctOfCbm(planVrCbm);
      const safeItemPct = pctOfItems(planSafeCnt);
      const riskyItemCount = planRiskyTierCnt + planVrCnt;
      const riskyItemPct = pctOfItems(riskyItemCount);
      const riskyCbmPct = curCbm > 0 ? Math.round((curRiskyCbm / curCbm) * 1000) / 10 : 0;
      const safeVsRequiredDeltaPct = Math.round((safeCbmPct - requiredSafeCbmPct) * 10) / 10;

      const avgFifoAgeDays = Math.round(
        (chosenItems.reduce((s, it) => s + it.fifoAgeDays, 0) / Math.max(1, chosenItems.length)) * 10
      ) / 10;
      const cbmUtilizationPct = Math.round((curCbm / Math.max(1, targetCbm)) * 1000) / 10;
      const payloadUtilizationPct = Math.round((curPayloadKg / Math.max(1, hardMaxPayloadKg)) * 1000) / 10;

      // BIS QCO / CRS / IS Compliance Aggregation
      const bisMap = new Map<string, { ruleName: string; count: number; cbm: number; receipts: string[] }>();
      let bisItemCount = 0;
      let bisCbm = 0;
      for (const it of chosenItems) {
        const ruleStr = String(it.indiaCustomsRule || '');
        const txtUpper = `${it.commodity || ''} ${it.english || ''} ${it.itemUse || ''} ${ruleStr}`.toUpperCase();
        if (/BIS|QCO|CRS|IS-|IS\/IEC|TOY|FOOTWEAR|LED|SMPS|BATTERY|LITHIUM|STEEL|FMCS|WPC|CDSCO/.test(txtUpper)) {
          bisItemCount++;
          bisCbm += it.plannedCbm;
          const shortRule = ruleStr.includes('India ') ? ruleStr.split('—')[0].trim() : `${it.itemUse || 'Cargo'} BIS / QCO Check`;
          const curEntry = bisMap.get(shortRule) || { ruleName: shortRule, count: 0, cbm: 0, receipts: [] };
          curEntry.count++;
          curEntry.cbm = round2(curEntry.cbm + it.plannedCbm);
          if (curEntry.receipts.length < 8) curEntry.receipts.push(`#${it.receipt}`);
          bisMap.set(shortRule, curEntry);
        }
      }
      const bisChecklist: string[] = [
        bisMap.size > 0
          ? `Verified ${bisItemCount} BIS/QCO/CDSCO item entries (${round2(bisCbm)} m³, ${pctOfCbm(bisCbm)}% of load) with pre-shipment split safety.`
          : 'Zero BIS QCO/CRS regulated SKUs in this container — standard CBIC general cargo verification applies.',
        curBatteryCount > 0
          ? 'Lithium / Battery DG Check: Confirm UN38.3 certificate, IS-16046 SoC <= 30%, and IMDG carrier declaration before gate-in.'
          : 'No hazardous battery / UN3480 segregation blocks.',
        curCopyCount > 0
          ? 'IPR / Copy Protection: Ensure brand authorization or plain unbranded inner packaging per ICEGATE IPR Rules 2007.'
          : 'Zero brand/IPR copy exposure — safe against Customs Section 11 hold.',
        `Seasonal Regime (${curMonthProfile.monthLabel} ${effectiveClearanceRegime}): Warehouse Safe Mix ${Math.round((initPoolStats.safeCbm / Math.max(0.1, initPoolStats.totalCbm)) * 1000) / 10}% → Container Req Safe ${requiredSafeCbmPct}% vs Actual Safe ${safeCbmPct}%.`,
      ];

      // Customs compliance report for this container
      const indiaRulesTriggered = Array.from(
        new Set(chosenItems.filter((i) => i.riskScore >= 35 || i.cargoType !== 'normal').map((i) => i.indiaCustomsRule))
      );
      const chinaRulesTriggered = Array.from(
        new Set(chosenItems.filter((i) => i.riskScore >= 35 || i.cargoType !== 'normal').map((i) => i.chinaCustomsRule))
      );

      const warnings: string[] = [];
      const recommendations: string[] = [];

      if (curPayloadKg > targetMaxPayloadKg) {
        warnings.push(`Payload ${curPayloadKg.toLocaleString()} kg exceeds recommended ${targetMaxPayloadKg.toLocaleString()} kg (within ${hardMaxPayloadKg.toLocaleString()} kg hard max).`);
      }
      if (totalGrossWeightKg > maxGrossWeightKg) {
        warnings.push(`Gross weight ${totalGrossWeightKg.toLocaleString()} kg exceeds ${maxGrossWeightKg.toLocaleString()} kg road/port limit.`);
      }
      if (riskyCbmPct > Math.max(38, Math.round(effectiveRiskRatio * 100) + 5)) {
        warnings.push(`Risky cargo CBM (${riskyCbmPct}%) exceeds proportional container share; consider more normal filler goods.`);
      }
      if (chosenItems.some((i) => i.dateAnomaly)) {
        warnings.push('One or more items have placeholder receipt dates (e.g., 1999-12-31) — verify warehouse arrival date.');
      }
      if (newsAlertActive) {
        recommendations.push('Active maritime/customs trade news detected — verify BIS/RMS documentation before sealing.');
      }
      recommendations.push(
        `Proportional Risk Allocation: Container holds ${safeCbmPct}% Safe (${moderateCbmPct}% Moderate, ${riskyTierCbmPct}% Risky, ${veryRiskyCbmPct}% Very Risky) vs Warehouse-Adjusted Target ${requiredSafeCbmPct}% Safe.`
      );
      if (curCustomCount > 0 || curCopyCount > 0 || curBatteryCount > 0) {
        recommendations.push(
          `Risky items evenly distributed (${curCustomCount} custom, ${curCopyCount} copy, ${curBatteryCount} battery) alongside ${round2(planSafeCbm + planModCbm)} m³ safe/moderate cargo so warehouse risky stock clears smoothly without piling up.`
        );
      }

      const complianceScore = Math.max(
        40,
        Math.min(
          100,
          Math.round(
            100 -
              Math.max(0, riskyCbmPct - Math.max(25, Math.round(effectiveRiskRatio * 100))) * 0.8 -
              (curPayloadKg > hardMaxPayloadKg ? 20 : 0) -
              (curBatteryCount > 2 ? 15 : 0) -
              (curCopyCount > 3 ? 12 : 0)
          )
        )
      );

      const deferredSummary = remainingPool
        .filter((p) => p.availableQty > 0 && !chosenReceiptSet.has(p.receiptId))
        .slice(0, 15)
        .map((p) => ({
          receipt: p.receipt,
          warehouse: p.warehouse,
          commodity: p.english,
          date: p.date,
          remainingQty: p.availableQty,
          remainingCbm: p.availableCbm,
          remainingWeightKg: p.availableWeightKg,
          riskLevel: p.riskLevel,
          cargoType: p.cargoType,
          reason: skipReasons.get(p.receiptId) || (p.fifoRank > chosenItems.length ? 'Queued for next container (FIFO)' : 'Capacity reached'),
        }));

      const prefix = groupKey === 'YIWU_GROUP' ? 'ML-YW' : groupKey === 'GUANGZHOU_GROUP' ? 'ML-GZ' : 'ML-CN';
      const suggestedPlanAlias = `${prefix}-${String(existingSeqCount + seq).padStart(2, '0')}`;

      const flaggedItems = chosenItems
        .filter((i) => i.anomalyDetected)
        .map((i) => ({
          receipt: i.receipt,
          warehouse: i.warehouse,
          commodity: i.english,
          anomalyScore: i.anomalyScore || 0,
          reasons: i.anomalyReasons || [],
        }));
      const avgAnom = chosenItems.length
        ? Math.round((chosenItems.reduce((s, i) => s + (i.anomalyScore || 0), 0) / chosenItems.length) * 10) / 10
        : 0;

      const zoneCbm = (z: string) =>
        Math.round(
          chosenItems.filter((i) => i.stackingZone === z).reduce((s, i) => s + i.plannedCbm, 0) * 100
        ) / 100;

      const avgBayWt = bayWeights.reduce((a, b) => a + b, 0) / 4;
      const maxBayDeviation = avgBayWt > 0 ? Math.max(...bayWeights.map((w) => Math.abs(w - avgBayWt) / avgBayWt)) : 0;
      const axleBalanceScore = Math.max(50, Math.min(100, Math.round((1 - maxBayDeviation * 0.65) * 100)));
      const gnnSpatialCohesionScore = Math.round((gnnAffinitySum / Math.max(1, chosenItems.length)) * 1000) / 10;
      const stackingEfficiencyScore = Math.min(100, Math.round(axleBalanceScore * 0.55 + gnnSpatialCohesionScore * 0.45));

      const estEpisodeReward = Math.round(
        (1.5 - Math.min(1.5, Math.abs(curCbm - targetCbm) * 0.15) +
          (curPayloadKg <= targetMaxPayloadKg ? 1.0 : 0.3) +
          (complianceScore / 100) +
          rlBonusSum) *
          100
      ) / 100;

      const whPct = (part: number) =>
        initPoolStats.totalCbm > 0 ? Math.round((part / initPoolStats.totalCbm) * 1000) / 10 : 0;

      const savedDoc = await LoadingPlanPrediction.create({
        predictionBatchId: batchId,
        warehouseGroup: groupKey,
        warehouses: Array.from(new Set(chosenItems.map((i) => i.warehouse))),
        suggestedPlanAlias,
        planSequence: seq,
        containerSlot: seq,
        containerSlotLabel: `P${seq}`,
        optionKey: `P${seq}`,
        optionStrategyLabel: isMlAutoEstimateMode
          ? `ML Auto-Estimated Container P${seq}/${groupContainersCount} • ${effectiveClearanceRegime} Clearance + 68 CBM Balanced ML`
          : `Container P${seq} • ${effectiveClearanceRegime} Clearance + Proportional Risk ML`,
        status: 'Predicted',
        createdBy: options.createdBy || 'admin',
        modelVersion: modelState.modelVersion || 'lp-sklearn-rl-nlp-cluster-v3.0',
        targetSpecs: {
          targetCbm,
          maxCbm,
          tareWeightKg,
          targetMaxPayloadKg,
          hardMaxPayloadKg,
          maxGrossWeightKg,
          fifoWeight,
          riskSplitEnabled,
        },
        predictedTotals: {
          totalCbm: curCbm,
          totalPayloadKg: curPayloadKg,
          tareWeightKg,
          totalGrossWeightKg,
          totalCartons,
          itemCount: chosenItems.length,
          normalCbm: curNormalCbm,
          riskyCbm: curRiskyCbm,
          riskyCbmPct,
          riskyItemCount,
          riskyItemPct,
          safeCbm: round2(planSafeCbm),
          safeCbmPct,
          safeItemCount: planSafeCnt,
          safeItemPct,
          requiredSafeCbmPct,
          safeVsRequiredDeltaPct,
          moderateItemCount: planModCnt,
          moderateCbm: round2(planModCbm),
          moderateCbmPct,
          riskyTierItemCount: planRiskyTierCnt,
          riskyTierCbm: round2(planRiskyTierCbm),
          riskyTierCbmPct,
          veryRiskyItemCount: planVrCnt,
          veryRiskyCbm: round2(planVrCbm),
          veryRiskyCbmPct,
          customCount: curCustomCount,
          copyCount: curCopyCount,
          batteryCount: curBatteryCount,
          avgFifoAgeDays,
          cbmUtilizationPct,
          payloadUtilizationPct,
          densityKgPerCbm: curCbm > 0 ? Math.round((curPayloadKg / curCbm) * 10) / 10 : 0,
          complianceScore,
        },
        warehouseRiskAssessment: {
          warehouseTotalCbm: initPoolStats.totalCbm,
          warehouseTotalItems: initPoolStats.totalItems,
          warehouseSafeCbm: initPoolStats.safeCbm,
          warehouseSafeCbmPct: whPct(initPoolStats.safeCbm),
          warehouseSafeItemCount: initPoolStats.safeCnt,
          warehouseSafeItemPct: initPoolStats.totalItems > 0 ? Math.round((initPoolStats.safeCnt / initPoolStats.totalItems) * 1000) / 10 : 0,
          warehouseModerateCbm: initPoolStats.modCbm,
          warehouseModerateCbmPct: whPct(initPoolStats.modCbm),
          warehouseModerateCount: initPoolStats.modCnt,
          warehouseRiskyCbm: initPoolStats.riskyCbm,
          warehouseRiskyCbmPct: whPct(initPoolStats.riskyCbm),
          warehouseRiskyCount: initPoolStats.riskyCnt,
          warehouseVeryRiskyCbm: initPoolStats.vrCbm,
          warehouseVeryRiskyCbmPct: whPct(initPoolStats.vrCbm),
          warehouseVeryRiskyCount: initPoolStats.vrCnt,
          requiredSafeCbmPct,
          targetContainerRiskyCbmPct: Math.round(effectiveRiskRatio * 1000) / 10,
          evenSlotRiskyCbmBudget: round2(effectiveRiskCbmCeiling),
          monthlyClearanceRegime: effectiveClearanceRegime,
          monthNumber: currentMonth,
          monthLabel: curMonthProfile.monthLabel || monthNames[currentMonth - 1],
          avgTransitDays: curMonthProfile.avgTransitDays,
          globalAvgTransitDays: mProfiles.globalAvgTransitDays,
          historicalMonthRiskyPct: curMonthProfile.avgRiskyCbmPct,
          newsAlertActive,
          riskAdjustmentPct: Math.round(seasonalRiskDelta * 1000) / 10,
          rationale: `Warehouse pool is ${whPct(initPoolStats.safeCbm)}% Safe / ${whPct(initPoolStats.modCbm)}% Moderate / ${whPct(initPoolStats.riskyCbm)}% Risky / ${whPct(initPoolStats.vrCbm)}% Very Risky. ${curMonthProfile.monthLabel} clearance regime is ${effectiveClearanceRegime} (${seasonalRiskDelta >= 0 ? '+' : ''}${Math.round(seasonalRiskDelta * 100)}% risk shift) → allocating ~${round2(effectiveRiskCbmCeiling)} m³ risky budget evenly across ${groupContainersCount} container(s).`,
        },
        bisRequirementsSummary: {
          bisItemCount,
          bisCbm: round2(bisCbm),
          bisCbmPct: pctOfCbm(bisCbm),
          qcoCategories: Array.from(bisMap.values()),
          checklist: bisChecklist,
        },
        items: chosenItems,
        deferredItemsSummary: deferredSummary,
        customsComplianceReport: {
          passed: warnings.length === 0 && complianceScore >= 75,
          indiaRiskLevel: curBatteryCount > 1 || curCopyCount > 2 || riskyCbmPct > 38 ? 'HIGH' : riskyCbmPct > 18 ? 'MEDIUM' : 'LOW',
          chinaRiskLevel: curBatteryCount > 1 || curCopyCount > 2 ? 'MEDIUM' : 'LOW',
          indiaRulesTriggered,
          chinaRulesTriggered,
          warnings,
          recommendations,
        },
        anomalyReport: {
          flaggedCount: flaggedItems.length,
          criticalCount: flaggedItems.filter((f) => f.anomalyScore >= 50).length,
          avgAnomalyScore: avgAnom,
          flaggedItems,
        },
        rlPolicySummary: {
          rlAvgQBonus: Math.round((rlBonusSum / Math.max(1, chosenItems.length)) * 1000) / 1000,
          partialSplitActionsChosen: chosenItems.filter((i) => i.isPartialSplit).length,
          estimatedEpisodeReward: estEpisodeReward,
        },
        stackingSummary: {
          floorHeavyCbm: zoneCbm('FLOOR_HEAVY'),
          lowerDenseCbm: zoneCbm('LOWER_DENSE'),
          midStandardCbm: zoneCbm('MID_STANDARD'),
          upperLightCbm: zoneCbm('UPPER_LIGHT'),
          topBulkyCbm: zoneCbm('TOP_BULKY'),
          stackingEfficiencyScore,
          gnnSpatialCohesionScore,
          axleBalanceScore,
          bayBreakdown: [0, 1, 2, 3].map((b) => ({
            bay: b + 1,
            cbm: Math.round(bayCbms[b] * 100) / 100,
            weightKg: Math.round(bayWeights[b] * 10) / 10,
            items: chosenItems.filter((i) => i.spatialPlacement?.bay === b + 1).length,
          })),
        },
      });

      generatedPlans.push(savedDoc.toObject());

      // Subtract loaded items from group pool so P2, P3... advance sequentially with even proportional risk!
      if (chosenItems.length > 0) {
        const consumedByRecId = new Map<string, { qty: number; cbm: number; wt: number }>();
        for (const ci of chosenItems) {
          const prev = consumedByRecId.get(ci.receiptId);
          if (prev) {
            prev.qty += ci.plannedQty;
            prev.cbm += ci.plannedCbm;
            prev.wt += ci.plannedWeightKg;
          } else {
            consumedByRecId.set(ci.receiptId, { qty: ci.plannedQty, cbm: ci.plannedCbm, wt: ci.plannedWeightKg });
          }
        }
        for (const p of pool) {
          const used = consumedByRecId.get(p.receiptId);
          if (used) {
            p.availableQty = Math.max(0, p.availableQty - used.qty);
            p.availableCbm = Math.max(0, Math.round((p.availableCbm - used.cbm) * 1000) / 1000);
            p.availableWeightKg = Math.max(0, Math.round((p.availableWeightKg - used.wt) * 100) / 100);
          }
        }
      }
    }
  }

  return {
    batchId,
    modelVersion: modelState.modelVersion,
    plans: generatedPlans,
    lastContainersSummary,
    newsAlertActive,
  };
}

/**
 * Reinforces featureWeights (type/category/warehouse/marka load rates), GNN co-loading affinity edges,
 * and RL Q-table states from an actual container's Shipment rows. Shared by both closed-loop
 * discrepancy feedback and direct historical/uploaded plan ingestion.
 */
function reinforceActualContainerPatterns(
  modelState: any,
  cal: any,
  containerGroup: string,
  actualShips: any[],
  actualReceiptMap: Map<string, { qty: number; cbm: number; wt: number; doc: any }>,
  rewardScale: number = 1.0
) {
  const fw = modelState.featureWeights || (modelState.featureWeights = {});
  const typeRates = fw.typeLoadRates || (fw.typeLoadRates = {});
  const catRates = fw.categoryLoadRates || (fw.categoryLoadRates = {});
  const whRates = fw.warehouseLoadRates || (fw.warehouseLoadRates = {});
  const markaRates = fw.markaLoadRates || (fw.markaLoadRates = {});

  const gnn = modelState.gnnModel || (modelState.gnnModel = { nodes: [], nodeEmbeddings: {}, coLoadingAffinity: {}, spatialCompatibilityRules: {} });
  gnn.coLoadingAffinity = gnn.coLoadingAffinity || {};
  gnn.nodes = Array.isArray(gnn.nodes) ? gnn.nodes : [];

  const rlPol = modelState.rlPolicy || {
    algorithm: 'Contextual_Q_Learning_UCB',
    alpha: 0.2,
    gamma: 0.85,
    epsilon: 0.08,
    episodesTrained: 0,
    avgReward: 1.5,
    qTable: {},
    stateActionCounts: {},
  };
  rlPol.qTable = rlPol.qTable || {};
  rlPol.stateActionCounts = rlPol.stateActionCounts || {};
  const rlAlpha = Number(rlPol.alpha || 0.2);

  cal.categoryLoadBias = cal.categoryLoadBias || {};
  cal.warehouseLoadBias = cal.warehouseLoadBias || {};

  const containerNodeKeys: string[] = [];
  for (const [, act] of actualReceiptMap.entries()) {
    const s = act.doc;
    const customs = evaluateItemCustomsRisk({
      commodity: s.commodity,
      english: s.english,
      chinese: s.chinese,
      type: s.type,
      remarks: s.remarks,
      notes: s.notes,
      isLabblerGoods: s.isLabblerGoods,
      remainingQuantity: act.qty,
      remainingVolume: act.cbm,
      remainingWeight: act.wt,
    });
    const cType = customs.cargoType || 'normal';
    const cCat = customs.itemCategory || 'General_Cargo';
    const wh = String(s.warehouse || '').trim().toUpperCase();
    const mkKey = String(s.mainMarka || 'GENERIC').toUpperCase().trim().slice(0, 24);
    const dens = act.wt / Math.max(0.01, act.cbm);
    const zone = dens >= 420 ? 'FLOOR_HEAVY' : dens >= 260 ? 'LOWER_DENSE' : dens >= 160 ? 'MID_STANDARD' : 'UPPER_LIGHT';
    const gnnNode = `${cCat}|${cType}|${zone}`;
    containerNodeKeys.push(gnnNode);
    if (!gnn.nodes.includes(gnnNode) && gnn.nodes.length < 150) {
      gnn.nodes.push(gnnNode);
    }

    const nudgeRate = (bucket: Record<string, any>, key: string, targetLoad = 0.85) => {
      if (!key) return;
      const cur = bucket[key] || { loadRate: 0.65, splitRate: 0.2, avgSplitFraction: 0.85, sampleCount: 1 };
      const sc = Number(cur.sampleCount || 1);
      bucket[key] = {
        ...cur,
        loadRate: Math.round(Math.min(0.99, Number(cur.loadRate || 0.65) * 0.92 + targetLoad * 0.08) * 1000) / 1000,
        sampleCount: sc + 1,
      };
    };
    nudgeRate(typeRates, cType, 0.88);
    nudgeRate(catRates, cCat, 0.86);
    if (wh) nudgeRate(whRates, wh, 0.86);
    if (mkKey) nudgeRate(markaRates, mkKey, 0.86);

    const qaKey = `${containerGroup}|MID|BALANCED|SAFE::${cType}|GENERAL|FULL`;
    const oldQ = Number(rlPol.qTable[qaKey] || 0);
    rlPol.qTable[qaKey] = Math.round((oldQ + rlAlpha * (0.9 * rewardScale - oldQ)) * 10000) / 10000;
    rlPol.stateActionCounts[qaKey] = Number(rlPol.stateActionCounts[qaKey] || 0) + 1;
  }

  // Reinforce co-loading GNN affinity edges between distinct item nodes packed in the same container
  const uniqNodes = Array.from(new Set(containerNodeKeys)).slice(0, 14);
  for (let i = 0; i < uniqNodes.length; i++) {
    for (let j = i + 1; j < uniqNodes.length; j++) {
      const pairKey = uniqNodes[i] < uniqNodes[j] ? `${uniqNodes[i]}<->${uniqNodes[j]}` : `${uniqNodes[j]}<->${uniqNodes[i]}`;
      gnn.coLoadingAffinity[pairKey] = Math.round(
        Math.min(1.0, Number(gnn.coLoadingAffinity[pairKey] || 0.4) * 0.85 + 0.15) * 1000
      ) / 1000;
    }
  }

  modelState.rlPolicy = rlPol;
}

/**
 * Closed-Loop Feedback Learner:
 * Matches predicted loading plans against actual DB loading plans (Container + Shipments),
 * covering ALL 3 real-world outcomes: Exact Match, Partial Overlap, and Completely Different (0% overlap).
 * Updates feedbackCalibration, featureWeights, GNN co-loading edges, and RL Q-table so future predictions keep self-correcting!
 */
export async function matchAndLearnFromActualPlans(options?: {
  predictionId?: string;
  actualContainerAlias?: string;
  actualContainerAliases?: string[];
  allowDivergentGroupMatch?: boolean;
}) {
  const modelState = await getOrInitModelState();

  const explicitAliasList = Array.from(
    new Set(
      [
        ...(options?.actualContainerAlias ? [options.actualContainerAlias] : []),
        ...(options?.actualContainerAliases || []),
      ]
        .map((a) => String(a || '').trim().toUpperCase())
        .filter(Boolean)
    )
  );
  const explicitAliasSet = new Set(explicitAliasList);
  const allowDivergent = Boolean(options?.allowDivergentGroupMatch || explicitAliasSet.size > 0);

  const predQuery: any = options?.predictionId
    ? { _id: options.predictionId }
    : explicitAliasList.length > 0
      ? {
          $or: [
            { status: { $in: ['Predicted', 'Applied'] } },
            { status: 'Matched', appliedContainer: { $in: explicitAliasList } },
          ],
        }
      : { status: { $in: ['Predicted', 'Applied'] } };

  const predictions = await LoadingPlanPrediction.find(predQuery).sort({ createdAt: -1 }).limit(30);
  if (predictions.length === 0) {
    return { matchedCount: 0, results: [], modelState };
  }

  const SHIPMENT_FEEDBACK_SELECT =
    'container receipt warehouse quantity weight volume commodity english chinese type mainMarka remarks notes isLabblerGoods';

  const allContainers =
    explicitAliasList.length > 0 && !options?.predictionId
      ? await Container.find({ container: { $in: explicitAliasList } })
          .select('container warehouse createdAt updatedAt')
          .lean()
      : await Container.find({})
          .sort({ createdAt: -1 })
          .limit(35)
          .select('container warehouse createdAt updatedAt')
          .lean();

  const containerNames = Array.from(
    new Set([
      ...(allContainers as any[]).map((c) => c.container),
      ...explicitAliasList,
    ])
  ).filter(Boolean);
  const allShipments =
    containerNames.length > 0
      ? await Shipment.find({ container: { $in: containerNames } })
          .select(SHIPMENT_FEEDBACK_SELECT)
          .lean()
      : [];

  const shipsByCont = new Map<string, any[]>();
  for (const s of allShipments as any[]) {
    const k = String(s.container || '').trim().toUpperCase();
    if (!shipsByCont.has(k)) shipsByCont.set(k, []);
    shipsByCont.get(k)!.push(s);
  }

  const cal = {
    itemLoadBias: {},
    itemSplitRatioOverride: {},
    markaLoadBias: {},
    categorySplitBias: {},
    categoryLoadBias: {},
    warehouseLoadBias: {},
    fifoWeightMultiplier: 1.0,
    cbmTargetAdjustment: 0.0,
    riskyShareAdjustment: 0.0,
    recentMatchLogs: [],
    ...(modelState.feedbackCalibration || {}),
  };

  const results: any[] = [];
  const claimedContainerAliases = new Set<string>();

  for (const pred of predictions) {
    const predItems = (pred.items || []) as IPredictedLoadingItem[];
    if (predItems.length === 0) continue;

    const predReceiptMap = new Map<string, IPredictedLoadingItem>();
    for (const it of predItems) {
      predReceiptMap.set(String(it.receipt || '').trim().toUpperCase(), it);
    }

    let targetContainerDoc: any = null;
    let matchMethod: 'applied_direct' | 'auto_matched' | 'manual_matched' = 'auto_matched';

    if (options?.actualContainerAlias) {
      targetContainerDoc = (allContainers as any[]).find(
        (c) => String(c.container || '').toUpperCase() === options.actualContainerAlias!.trim().toUpperCase()
      );
      matchMethod = 'manual_matched';
    } else if (pred.appliedContainer && (explicitAliasSet.size === 0 || explicitAliasSet.has(String(pred.appliedContainer).trim().toUpperCase()))) {
      targetContainerDoc = (allContainers as any[]).find(
        (c) => String(c.container || '').toUpperCase() === String(pred.appliedContainer).trim().toUpperCase()
      );
      matchMethod = 'applied_direct';
    } else {
      // Priority 1: Check explicit recently uploaded/edited containers in the SAME warehouse group first, then all containers
      const candidateContainers = (allContainers as any[]).filter((c) => {
        const aliasUpper = String(c.container || '').trim().toUpperCase();
        if (!aliasUpper || claimedContainerAliases.has(aliasUpper)) return false;
        const cGroup = resolveWarehouseGroup(c.warehouse || '').groupKey;
        if (cGroup !== pred.warehouseGroup) return false;
        const cShips = shipsByCont.get(aliasUpper) || [];
        return cShips.length > 0;
      });

      const poolToCheck =
        explicitAliasSet.size > 0
          ? candidateContainers.filter((c) => explicitAliasSet.has(String(c.container || '').trim().toUpperCase()))
          : candidateContainers;

      let bestOverlap = -1;
      let bestDoc: any = null;
      for (const c of poolToCheck) {
        const cShips = shipsByCont.get(String(c.container || '').toUpperCase()) || [];
        let overlap = 0;
        for (const s of cShips) {
          if (predReceiptMap.has(String(s.receipt || '').trim().toUpperCase())) overlap++;
        }
        if (overlap > bestOverlap) {
          bestOverlap = overlap;
          bestDoc = c;
        }
      }

      const hasOverlapMatch = bestDoc && (bestOverlap >= 2 || bestOverlap >= Math.max(1, predItems.length * 0.25));
      if (hasOverlapMatch) {
        targetContainerDoc = bestDoc;
        matchMethod = explicitAliasSet.size > 0 ? 'manual_matched' : 'auto_matched';
      } else if (allowDivergent && poolToCheck.length > 0) {
        // Case 3: Completely different plan (0% or tiny overlap) uploaded/created after prediction in SAME warehouseGroup
        const predTimeMs = new Date(pred.createdAt || Date.now()).getTime();
        const divergentCandidate = poolToCheck.find((c) => {
          const cAliasUpper = String(c.container || '').trim().toUpperCase();
          if (explicitAliasSet.has(cAliasUpper)) return true;
          const cTimeMs = new Date(c.updatedAt || c.createdAt || 0).getTime();
          return cTimeMs >= predTimeMs && Date.now() - predTimeMs <= 14 * 86400 * 1000;
        });
        if (divergentCandidate) {
          targetContainerDoc = divergentCandidate;
          matchMethod = explicitAliasSet.size > 0 ? 'manual_matched' : 'auto_matched';
        }
      }
    }

    if (!targetContainerDoc) continue;
    const actualAlias = String(targetContainerDoc.container || '').toUpperCase();
    const actualShips = shipsByCont.get(actualAlias) || [];
    if (actualShips.length === 0) continue;
    claimedContainerAliases.add(actualAlias);

    const actualReceiptMap = new Map<string, { qty: number; cbm: number; wt: number; doc: any }>();
    let actualTotalCbm = 0;
    let actualTotalWt = 0;
    let actualTotalCtn = 0;
    let actualRiskyCbm = 0;

    for (const s of actualShips) {
      const rKey = String(s.receipt || '').trim().toUpperCase();
      const q = parseInt(String(s.quantity || '0'), 10) || 0;
      const cbm = parseMetricNumber(s.volume);
      const wt = parseMetricNumber(s.weight);
      actualTotalCbm += cbm;
      actualTotalWt += wt;
      actualTotalCtn += q;
      if (normalizeCargoType(s.type) !== 'normal') {
        actualRiskyCbm += cbm;
      }
      const prev = actualReceiptMap.get(rKey);
      if (prev) {
        prev.qty += q;
        prev.cbm += cbm;
        prev.wt += wt;
      } else {
        actualReceiptMap.set(rKey, { qty: q, cbm, wt, doc: s });
      }
    }

    let tp = 0;
    const splitDiffs: any[] = [];
    const extraPredictedReceipts: any[] = [];
    const missedReceipts: any[] = [];
    const qtyMatchScores: number[] = [];
    const learnedAdjustments: string[] = [];

    for (const [rKey, pItem] of predReceiptMap.entries()) {
      const act = actualReceiptMap.get(rKey);
      const itemKey = `${pred.warehouseGroup}::${rKey}`;
      const mkKey = String(pItem.mainMarka || 'GENERIC').toUpperCase().trim().slice(0, 24);
      const pCat = evaluateItemCustomsRisk({ commodity: pItem.commodity, english: pItem.english, type: pItem.cargoType }).itemCategory;
      const pWh = String(pItem.warehouse || '').trim().toUpperCase();

      if (act) {
        tp++;
        const maxQ = Math.max(1, pItem.plannedQty, act.qty);
        const qAcc = Math.max(0, 1 - Math.abs(pItem.plannedQty - act.qty) / maxQ);
        qtyMatchScores.push(qAcc);

        if (pItem.plannedQty !== act.qty) {
          splitDiffs.push({
            receipt: pItem.receipt,
            commodity: pItem.english,
            predictedQty: pItem.plannedQty,
            actualQty: act.qty,
            diffQty: act.qty - pItem.plannedQty,
          });
          // Learn actual split ratio for this item/category!
          const actFrac = Math.min(1.0, Math.max(0.05, act.qty / Math.max(1, pItem.availableQty)));
          cal.itemSplitRatioOverride[itemKey] = Math.round(actFrac * 1000) / 1000;
          const prevCatBias = Number(cal.categorySplitBias[pItem.cargoType] || 0);
          cal.categorySplitBias[pItem.cargoType] = Math.round((prevCatBias * 0.7 + (actFrac - pItem.splitFraction) * 0.3) * 1000) / 1000;
          learnedAdjustments.push(`Updated split ratio for #${pItem.receipt} (${pItem.english}) -> ${Math.round(actFrac * 100)}%`);
        } else {
          cal.itemLoadBias[itemKey] = Math.min(1.2, Number(cal.itemLoadBias[itemKey] || 0) + 0.25);
        }
        cal.markaLoadBias[mkKey] = Math.min(0.8, Number(cal.markaLoadBias[mkKey] || 0) + 0.1);
        cal.categoryLoadBias[pCat] = Math.min(0.7, Number(cal.categoryLoadBias[pCat] || 0) + 0.06);
      } else {
        extraPredictedReceipts.push({
          receipt: pItem.receipt,
          warehouse: pItem.warehouse,
          commodity: pItem.english,
          plannedQty: pItem.plannedQty,
          plannedCbm: pItem.plannedCbm,
        });
        // Penalize items, categories, and warehouses ML picked that user bypassed
        cal.itemLoadBias[itemKey] = Math.max(-1.2, Number(cal.itemLoadBias[itemKey] || 0) - 0.35);
        cal.categoryLoadBias[pCat] = Math.max(-0.7, Number(cal.categoryLoadBias[pCat] || 0) - 0.07);
        if (pWh) cal.warehouseLoadBias[pWh] = Math.max(-0.5, Number(cal.warehouseLoadBias[pWh] || 0) - 0.05);
        learnedAdjustments.push(`Reduced priority bias for deferred #${pItem.receipt} (${pCat})`);
      }
    }

    for (const [rKey, act] of actualReceiptMap.entries()) {
      if (!predReceiptMap.has(rKey)) {
        const s = act.doc;
        const aCat = evaluateItemCustomsRisk({ commodity: s.commodity, english: s.english, type: s.type }).itemCategory;
        const aWh = String(s.warehouse || '').trim().toUpperCase();
        missedReceipts.push({
          receipt: s.receipt,
          warehouse: s.warehouse || '',
          commodity: s.english || s.commodity || '',
          actualQty: act.qty,
          actualCbm: Math.round(act.cbm * 100) / 100,
          actualWeightKg: Math.round(act.wt * 10) / 10,
          cargoType: normalizeCargoType(s.type),
        });
        const itemKey = `${pred.warehouseGroup}::${rKey}`;
        cal.itemLoadBias[itemKey] = Math.min(1.5, Number(cal.itemLoadBias[itemKey] || 0) + 0.45);
        const mkKey = String(s.mainMarka || 'GENERIC').toUpperCase().trim().slice(0, 24);
        cal.markaLoadBias[mkKey] = Math.min(0.8, Number(cal.markaLoadBias[mkKey] || 0) + 0.15);
        cal.categoryLoadBias[aCat] = Math.min(0.7, Number(cal.categoryLoadBias[aCat] || 0) + 0.1);
        if (aWh) cal.warehouseLoadBias[aWh] = Math.min(0.5, Number(cal.warehouseLoadBias[aWh] || 0) + 0.07);
        learnedAdjustments.push(`Boosted priority bias for user-picked #${s.receipt} (${s.english || s.commodity || aCat})`);
      }
    }

    const precision = predReceiptMap.size > 0 ? Math.round((tp / predReceiptMap.size) * 1000) / 10 : 0;
    const recall = actualReceiptMap.size > 0 ? Math.round((tp / actualReceiptMap.size) * 1000) / 10 : 0;
    const f1 = precision + recall > 0 ? Math.round(((2 * precision * recall) / (precision + recall)) * 10) / 10 : 0;
    const quantityMatchPct =
      qtyMatchScores.length > 0
        ? Math.round((qtyMatchScores.reduce((a, b) => a + b, 0) / qtyMatchScores.length) * 1000) / 10
        : 0;
    const discrepancyTier =
      f1 >= 90 && quantityMatchPct >= 90
        ? 'EXACT_MATCH'
        : tp > 0
          ? 'PARTIAL_MATCH'
          : 'COMPLETELY_DIFFERENT';

    const predCbm = Number(pred.predictedTotals?.totalCbm || 67.7);
    const predWt = Number(pred.predictedTotals?.totalPayloadKg || 0);
    const cbmDiff = Math.round((actualTotalCbm - predCbm) * 100) / 100;
    const weightDiffKg = Math.round((actualTotalWt - predWt) * 10) / 10;

    // Update CBM + Weight dual target calibration from real packed 40ft containers
    if (actualTotalCbm >= 52 && actualTotalCbm <= 72) {
      cal.cbmTargetAdjustment = Math.max(-1.5, Math.min(1.2, Math.round(((Number(cal.cbmTargetAdjustment || 0) * 0.7) + (actualTotalCbm - 67.7) * 0.3) * 100) / 100));
    }
    if (actualTotalWt >= 16000 && actualTotalWt <= FORTY_FT_SPECS.hardMaxPayloadKg) {
      cal.payloadTargetAdjustmentKg = Math.max(
        -3500,
        Math.min(750, Math.round((Number(cal.payloadTargetAdjustmentKg || 0) * 0.7) + (actualTotalWt - FORTY_FT_SPECS.recommendedMaxPayloadKg) * 0.3))
      );
      learnedAdjustments.push(
        `Calibrated Space+Weight targets (CBM ${cal.cbmTargetAdjustment >= 0 ? '+' : ''}${cal.cbmTargetAdjustment}, Payload ${(cal.payloadTargetAdjustmentKg || 0) >= 0 ? '+' : ''}${cal.payloadTargetAdjustmentKg || 0} kg)`
      );
    }

    // Calibrate FIFO strictness and risky cargo appetite from real user selection patterns
    if (discrepancyTier === 'COMPLETELY_DIFFERENT') {
      cal.fifoWeightMultiplier = Math.max(0.65, Math.round((Number(cal.fifoWeightMultiplier || 1.0) * 0.9 + 0.75 * 0.1) * 1000) / 1000);
      learnedAdjustments.push(`Adjusted FIFO weight (${cal.fifoWeightMultiplier}x) after completely different actual plan`);
    } else if (discrepancyTier === 'EXACT_MATCH') {
      cal.fifoWeightMultiplier = Math.min(1.25, Math.round((Number(cal.fifoWeightMultiplier || 1.0) * 0.9 + 1.05 * 0.1) * 1000) / 1000);
    }
    const predRiskPct = Number(pred.predictedTotals?.riskyCbmPct || 0) / 100;
    const actRiskPct = actualRiskyCbm / Math.max(1, actualTotalCbm);
    cal.riskyShareAdjustment = Math.max(-0.08, Math.min(0.08, Math.round(((Number(cal.riskyShareAdjustment || 0) * 0.75) + (actRiskPct - predRiskPct) * 0.25) * 1000) / 1000));

    const cbmAcc = Math.max(0, 100 - Math.abs(cbmDiff) * 5);
    const wtAcc = Math.max(0, 100 - (Math.abs(weightDiffKg) / 1000) * 8);
    const overallAccuracyPct = Math.round((f1 * 0.40 + quantityMatchPct * 0.30 + cbmAcc * 0.15 + wtAcc * 0.15) * 10) / 10;

    // Online Reinforcement Learning Bellman TD Q-table Update rewarding BOTH high CBM & balanced Weight utilization!
    const rlPol = modelState.rlPolicy || { algorithm: 'Contextual_Q_Learning_UCB', alpha: 0.2, gamma: 0.85, epsilon: 0.08, episodesTrained: 0, avgReward: 1.5, qTable: {}, stateActionCounts: {} };
    rlPol.qTable = rlPol.qTable || {};
    rlPol.stateActionCounts = rlPol.stateActionCounts || {};
    const rlAlpha = Number(rlPol.alpha || 0.2);
    const cbmUtilReward = Math.max(0, Math.min(1, actualTotalCbm / 67.7)) * 0.4;
    const wtUtilReward = Math.max(0, Math.min(1, actualTotalWt / 28000)) * 0.4;
    const epReward = Math.round(((f1 / 55) + (quantityMatchPct / 55) + cbmUtilReward + wtUtilReward - Math.min(1.2, Math.abs(cbmDiff) * 0.12) - Math.min(0.8, Math.abs(weightDiffKg) / 5000)) * 100) / 100;
    for (const pItem of predItems) {
      const rKey = String(pItem.receipt || '').trim().toUpperCase();
      const act = actualReceiptMap.get(rKey);
      const splitAct = pItem.splitFraction >= 0.9 ? 'FULL' : pItem.splitFraction >= 0.45 ? 'PARTIAL_50' : 'PARTIAL_30';
      const qaKey = `${pred.warehouseGroup}|MID|BALANCED|SAFE::${pItem.cargoType}|GENERAL|${splitAct}`;
      const stepReward = act ? (act.qty === pItem.plannedQty ? 1.8 : 0.8) : -1.0;
      const oldQ = Number(rlPol.qTable[qaKey] || 0);
      rlPol.qTable[qaKey] = Math.round((oldQ + rlAlpha * (stepReward - oldQ)) * 10000) / 10000;
      rlPol.stateActionCounts[qaKey] = Number(rlPol.stateActionCounts[qaKey] || 0) + 1;
    }
    // Also update featureWeights, GNN edges, and RL positive rewards from the user's actual picked cargo
    reinforceActualContainerPatterns(modelState, cal, pred.warehouseGroup, actualShips, actualReceiptMap, 1.15);

    modelState.rlPolicy.episodesTrained = Number(modelState.rlPolicy.episodesTrained || 0) + 1;
    modelState.rlPolicy.avgReward = Math.round((Number(modelState.rlPolicy.avgReward || 1.5) * 0.85 + epReward * 0.15) * 1000) / 1000;
    learnedAdjustments.push(`RL + FeatureWeights updated [${discrepancyTier}] (Episode #${modelState.rlPolicy.episodesTrained}, Reward ${epReward})`);

    pred.feedbackMatch = {
      matchedContainer: actualAlias,
      matchedAt: new Date(),
      matchMethod,
      discrepancyTier,
      receiptPrecision: precision,
      receiptRecall: recall,
      receiptF1: f1,
      quantityMatchPct,
      cbmDiff,
      weightDiffKg,
      overallAccuracyPct,
      actualTotals: {
        totalCbm: Math.round(actualTotalCbm * 100) / 100,
        totalPayloadKg: Math.round(actualTotalWt * 10) / 10,
        totalCartons: actualTotalCtn,
        itemCount: actualShips.length,
      },
      missedReceipts,
      extraPredictedReceipts,
      splitDiffs,
      learnedAdjustments: learnedAdjustments.slice(0, 14),
    };
    pred.status = 'Matched';
    pred.appliedContainer = actualAlias;
    await pred.save();

    cal.recentMatchLogs = [
      {
        matchedAt: new Date(),
        predictedAlias: pred.suggestedPlanAlias,
        actualContainer: actualAlias,
        warehouseGroup: pred.warehouseGroup,
        f1Pct: f1,
        overallAccuracyPct,
        notes: `[${discrepancyTier.replace('_', ' ')}] Matched ${tp}/${actualReceiptMap.size} items (F1 ${f1}%, Qty ${quantityMatchPct}%, CBM diff ${cbmDiff >= 0 ? '+' : ''}${cbmDiff})`,
      },
      ...(Array.isArray(cal.recentMatchLogs) ? cal.recentMatchLogs.slice(0, 19) : []),
    ];

    results.push({
      predictionId: String(pred._id),
      predictedAlias: pred.suggestedPlanAlias,
      matchedContainer: actualAlias,
      discrepancyTier,
      warehouseGroup: pred.warehouseGroup,
      f1Pct: f1,
      quantityMatchPct,
      overallAccuracyPct,
      cbmDiff,
      weightDiffKg,
      learnedAdjustmentsCount: learnedAdjustments.length,
    });
  }

  if (results.length > 0) {
    const matchedAll = await LoadingPlanPrediction.find({ feedbackMatch: { $ne: null } }).select('feedbackMatch').lean();
    const f1Vals = (matchedAll as any[]).map((m) => Number(m.feedbackMatch?.receiptF1 || 0));
    const accVals = (matchedAll as any[]).map((m) => Number(m.feedbackMatch?.overallAccuracyPct || 0));

    await LoadingPlanModelState.findOneAndUpdate(
      { modelKey: 'primary_loading_plan_model' },
      {
        $set: {
          confirmedFeedbackCount: matchedAll.length,
          feedbackCalibration: cal,
          featureWeights: modelState.featureWeights,
          gnnModel: modelState.gnnModel,
          rlPolicy: modelState.rlPolicy,
          trainedAt: new Date(),
          lastAutoLearnedAt: new Date(),
          'metrics.avgMatchedF1Pct': f1Vals.length ? Math.round((f1Vals.reduce((a, b) => a + b, 0) / f1Vals.length) * 10) / 10 : null,
          'metrics.avgMatchedAccuracyPct': accVals.length ? Math.round((accVals.reduce((a, b) => a + b, 0) / accVals.length) * 10) / 10 : null,
          'metrics.rlAvgEpisodeReward': modelState.rlPolicy?.avgReward,
          'metrics.rlStatesLearned': Object.keys(modelState.rlPolicy?.qTable || {}).length,
          source: 'closed_loop_feedback',
        },
      }
    );
  }

  const updatedState = await LoadingPlanModelState.findOne({ modelKey: 'primary_loading_plan_model' }).lean();
  return { matchedCount: results.length, results, modelState: updatedState };
}

/**
 * Compares all Frozen prediction options (P1, P2, P3) for each container slot (C1, C2, C3...)
 * against uploaded actual loading sheets, picks the winning option, calibrates strategy weights & ML biases,
 * saves the winner feedback for Dec 2+ live success/failure tracking, and archives/clears old P1/P2/P3.
 */
export async function calibrateFrozenPlansAgainstActual(options?: {
  predictionIds?: string[];
  containerSlot?: number;
  targetContainerAliases?: string[];
}) {
  const query: any = { status: 'Frozen' };
  if (Array.isArray(options?.predictionIds) && options.predictionIds.length > 0) {
    query._id = { $in: options.predictionIds };
  }
  if (options?.containerSlot !== undefined) {
    query.containerSlot = options.containerSlot;
  }

  const frozenPreds: any[] = await LoadingPlanPrediction.find(query)
    .sort({ createdAt: 1, containerSlot: 1, planSequence: 1 })
    .lean();

  if (frozenPreds.length === 0) {
    const curState = await getOrInitModelState();
    return {
      calibratedCount: 0,
      clearedCount: 0,
      winnerSummaries: [],
      avgSuccessRatePct: 0,
      avgFailureRatePct: 0,
      modelState: curState,
    };
  }

  const recentContainers: any[] = await Container.find({})
    .sort({ updatedAt: -1, createdAt: -1 })
    .limit(20)
    .select('container warehouse loadingDate createdAt updatedAt')
    .lean();

  const aliasFilter = Array.isArray(options?.targetContainerAliases) && options.targetContainerAliases.length > 0
    ? new Set(options.targetContainerAliases.map((a) => String(a || '').trim().toUpperCase()).filter(Boolean))
    : null;

  const candidateContainers = aliasFilter
    ? recentContainers.filter((c) => aliasFilter.has(String(c.container || '').trim().toUpperCase()))
    : recentContainers;

  const contNames = candidateContainers.map((c) => String(c.container || '').trim().toUpperCase()).filter(Boolean);
  const allShips: any[] = contNames.length > 0
    ? await Shipment.find({ container: { $in: contNames } })
        .select('container receipt warehouse quantity weight volume commodity english type')
        .lean()
    : [];

  const shipsByCont = new Map<string, any[]>();
  for (const s of allShips) {
    const k = String(s.container || '').trim().toUpperCase();
    if (!shipsByCont.has(k)) shipsByCont.set(k, []);
    shipsByCont.get(k)!.push(s);
  }

  const scoreOptionAgainstContainer = (pred: any, contShips: any[]) => {
    const predMap = new Map<string, { qty: number; cbm: number; wt: number }>();
    for (const it of pred.items || []) {
      const k = String(it.receipt || '').trim().toUpperCase();
      if (!k) continue;
      const cur = predMap.get(k);
      if (cur) {
        cur.qty += Number(it.plannedQty || 0);
        cur.cbm += Number(it.plannedCbm || 0);
        cur.wt += Number(it.plannedWeightKg || 0);
      } else {
        predMap.set(k, { qty: Number(it.plannedQty || 0), cbm: Number(it.plannedCbm || 0), wt: Number(it.plannedWeightKg || 0) });
      }
    }

    const actMap = new Map<string, { qty: number; cbm: number; wt: number }>();
    let actCbm = 0;
    let actWt = 0;
    for (const s of contShips) {
      const k = String(s.receipt || '').trim().toUpperCase();
      if (!k) continue;
      const q = parseInt(String(s.quantity || '0'), 10) || 0;
      const v = parseMetricNumber(s.volume);
      const w = parseMetricNumber(s.weight);
      actCbm += v;
      actWt += w;
      const cur = actMap.get(k);
      if (cur) {
        cur.qty += q;
        cur.cbm += v;
        cur.wt += w;
      } else {
        actMap.set(k, { qty: q, cbm: v, wt: w });
      }
    }

    let tp = 0;
    const qScores: number[] = [];
    for (const [k, pVal] of predMap.entries()) {
      const aVal = actMap.get(k);
      if (aVal) {
        tp++;
        const mq = Math.max(1, pVal.qty, aVal.qty);
        qScores.push(Math.max(0, 1 - Math.abs(pVal.qty - aVal.qty) / mq));
      }
    }

    const precision = predMap.size > 0 ? Math.round((tp / predMap.size) * 1000) / 10 : 0;
    const recall = actMap.size > 0 ? Math.round((tp / actMap.size) * 1000) / 10 : 0;
    const f1 = precision + recall > 0 ? Math.round(((2 * precision * recall) / (precision + recall)) * 10) / 10 : 0;
    const qtyPct = qScores.length > 0 ? Math.round((qScores.reduce((a, b) => a + b, 0) / qScores.length) * 1000) / 10 : 0;
    const cbmDiff = Math.round((actCbm - Number(pred.predictedTotals?.totalCbm || 67.7)) * 100) / 100;
    const wtDiff = Math.round((actWt - Number(pred.predictedTotals?.totalPayloadKg || 0)) * 10) / 10;
    const cbmAcc = Math.max(0, 100 - Math.abs(cbmDiff) * 5);
    const wtAcc = Math.max(0, 100 - (Math.abs(wtDiff) / 1000) * 8);
    const overallAccuracyPct = Math.round((f1 * 0.4 + qtyPct * 0.3 + cbmAcc * 0.15 + wtAcc * 0.15) * 10) / 10;
    return {
      tp,
      receiptF1: f1,
      quantityMatchPct: qtyPct,
      cbmDiff,
      overallAccuracyPct,
      failureRatePct: Math.round((100 - overallAccuracyPct) * 10) / 10,
    };
  };

  // Group frozen predictions by batch + containerSlot (e.g. C1: [P1,P2,P3], C2: [P1,P2,P3])
  const slotGroups = new Map<string, any[]>();
  for (const fp of frozenPreds) {
    const gk = `${fp.predictionBatchId || 'BATCH'}::${fp.warehouseGroup || ''}::C${fp.containerSlot || 1}`;
    if (!slotGroups.has(gk)) slotGroups.set(gk, []);
    slotGroups.get(gk)!.push(fp);
  }

  const usedContainerAliases = new Set<string>();
  const winnerSummaries: any[] = [];
  const strategyDelta: Record<string, number> = { P1: 0, P2: 0, P3: 0 };
  const now = new Date();
  let clearedCount = 0;

  for (const [, slotPlans] of slotGroups.entries()) {
    const firstPlan = slotPlans[0];
    const frozenMs = firstPlan.frozenAt ? new Date(firstPlan.frozenAt).getTime() : new Date(firstPlan.createdAt).getTime();

    // Prioritize containers created/updated since freeze (or most recent matching group containers)
    const eligible = candidateContainers.filter((c) => {
      const ca = String(c.container || '').trim().toUpperCase();
      return !usedContainerAliases.has(ca) && (shipsByCont.get(ca)?.length || 0) > 0;
    });

    if (eligible.length === 0) {
      // Nothing uploaded yet; leave frozen plans or skip
      continue;
    }

    const recentSinceFreeze = eligible.filter((c) => {
      const uMs = new Date(c.updatedAt || c.createdAt || 0).getTime();
      const sameGrp = resolveWarehouseGroup(c.warehouse || '').groupKey === firstPlan.warehouseGroup;
      return uMs >= frozenMs - 30 * 60 * 1000 && sameGrp;
    });
    const sameGroupPool = eligible.filter((c) => resolveWarehouseGroup(c.warehouse || '').groupKey === firstPlan.warehouseGroup);
    const searchConts = recentSinceFreeze.length > 0 ? recentSinceFreeze : sameGroupPool.length > 0 ? sameGroupPool : eligible.slice(0, 5);

    let bestSlotScore = -1;
    let bestContAlias = '';
    let bestWinnerPlan: any = slotPlans[0];
    let bestComparisonRows: any[] = [];

    for (const c of searchConts) {
      const cAlias = String(c.container || '').trim().toUpperCase();
      const cShips = shipsByCont.get(cAlias) || [];
      const rows = slotPlans.map((sp) => {
        const sc = scoreOptionAgainstContainer(sp, cShips);
        return {
          plan: sp,
          optionKey: sp.optionKey || 'P1',
          suggestedPlanAlias: sp.suggestedPlanAlias,
          ...sc,
        };
      });
      const topRow = rows.slice().sort((a, b) => b.overallAccuracyPct - a.overallAccuracyPct)[0];
      if (topRow && topRow.overallAccuracyPct > bestSlotScore) {
        bestSlotScore = topRow.overallAccuracyPct;
        bestContAlias = cAlias;
        bestWinnerPlan = topRow.plan;
        bestComparisonRows = rows;
      }
    }

    if (!bestContAlias || !bestWinnerPlan) continue;
    usedContainerAliases.add(bestContAlias);

    const winnerOptKey = String(bestWinnerPlan.optionKey || 'P1');
    strategyDelta[winnerOptKey] = (strategyDelta[winnerOptKey] || 0) + 0.25;
    for (const optK of ['P1', 'P2', 'P3']) {
      if (optK !== winnerOptKey && bestComparisonRows.some((r) => r.optionKey === optK)) {
        strategyDelta[optK] = (strategyDelta[optK] || 0) - 0.08;
      }
    }

    // Run full feedback reinforcement on the winning option vs uploaded container
    await matchAndLearnFromActualPlans({
      predictionId: String(bestWinnerPlan._id),
      actualContainerAlias: bestContAlias,
      allowDivergentGroupMatch: true,
    });

    const optionComparisonSummary = bestComparisonRows.map((r) => ({
      optionKey: r.optionKey,
      suggestedPlanAlias: r.suggestedPlanAlias,
      overallAccuracyPct: r.overallAccuracyPct,
      failureRatePct: r.failureRatePct,
      receiptF1: r.receiptF1,
      quantityMatchPct: r.quantityMatchPct,
      cbmDiff: r.cbmDiff,
      isWinner: String(r.plan._id) === String(bestWinnerPlan._id),
    }));

    // Archive/Clear ALL frozen options (P1, P2, P3) in this calibrated container slot so next predict starts clean
    await Promise.all(
      slotPlans.map((sp) =>
        LoadingPlanPrediction.findByIdAndUpdate(sp._id, {
          $set: {
            status: 'Archived',
            archivedAt: now,
            calibratedAt: now,
            ...(String(sp._id) === String(bestWinnerPlan._id) ? { optionComparisonSummary } : {}),
          },
        })
      )
    );
    clearedCount += slotPlans.length;

    const topRow = optionComparisonSummary.find((x) => x.isWinner) || optionComparisonSummary[0];
    winnerSummaries.push({
      containerSlotLabel: firstPlan.containerSlotLabel || `C${firstPlan.containerSlot || 1}`,
      matchedContainer: bestContAlias,
      winningOption: winnerOptKey,
      winningAlias: bestWinnerPlan.suggestedPlanAlias,
      successRatePct: topRow?.overallAccuracyPct ?? 0,
      failureRatePct: topRow?.failureRatePct ?? 100,
      receiptF1Pct: topRow?.receiptF1 ?? 0,
      quantityMatchPct: topRow?.quantityMatchPct ?? 0,
      optionsCompared: optionComparisonSummary,
    });
  }

  // Persist learned P1/P2/P3 strategy preferences back into LoadingPlanModelState
  const freshState: any = await getOrInitModelState();
  const prevPrefs = freshState?.feedbackCalibration?.strategyPreferenceWeights || { P1: 0, P2: 0, P3: 0 };
  const nextPrefs = {
    P1: Math.max(-1.0, Math.min(1.5, Math.round((Number(prevPrefs.P1 || 0) + (strategyDelta.P1 || 0)) * 1000) / 1000)),
    P2: Math.max(-1.0, Math.min(1.5, Math.round((Number(prevPrefs.P2 || 0) + (strategyDelta.P2 || 0)) * 1000) / 1000)),
    P3: Math.max(-1.0, Math.min(1.5, Math.round((Number(prevPrefs.P3 || 0) + (strategyDelta.P3 || 0)) * 1000) / 1000)),
  };

  if (winnerSummaries.length > 0) {
    await LoadingPlanModelState.findOneAndUpdate(
      { modelKey: 'primary_loading_plan_model' },
      {
        $set: {
          'feedbackCalibration.strategyPreferenceWeights': nextPrefs,
          lastAutoLearnedAt: now,
        },
      }
    );
    await Promise.race([
      trainAndPersistTfModel().catch(() => null),
      new Promise((resolve) => setTimeout(resolve, 2500)),
    ]);
  }

  const avgSuccessRatePct = winnerSummaries.length
    ? Math.round((winnerSummaries.reduce((s, w) => s + w.successRatePct, 0) / winnerSummaries.length) * 10) / 10
    : 0;
  const avgFailureRatePct = winnerSummaries.length
    ? Math.round((100 - avgSuccessRatePct) * 10) / 10
    : 0;

  const updatedState = await LoadingPlanModelState.findOne({ modelKey: 'primary_loading_plan_model' }).lean();
  return {
    calibratedCount: winnerSummaries.length,
    clearedCount,
    winnerSummaries,
    avgSuccessRatePct,
    avgFailureRatePct,
    strategyPreferenceWeights: nextPrefs,
    modelState: updatedState,
  };
}

/**
 * Continuous Self-Learning Entry Point:
 * Triggered automatically whenever loading plans are uploaded (Excel), created/modified
 * (allocate/deallocate/unload/finalize), or synced.
 * 1) Compares against active/matched Predicted Plans (Exact Match, Partial Match, or Completely Different 0% overlap)
 * 2) Directly reinforces historical FeatureWeights, GNN co-loading edges, and RL policy from uploaded actual containers
 * 3) Triggers a fast TF.js weight recalibration when feedback/plan changes occurred
 */
export async function learnFromUploadedOrUpdatedPlans(options: {
  containerAliases?: string[];
  sourceAction?: string;
  skipTfRetrain?: boolean;
}) {
  const aliases = Array.from(
    new Set((options.containerAliases || []).map((a) => String(a || '').trim().toUpperCase()).filter(Boolean))
  );

  // Step 1: Closed-loop comparison vs predicted plans (Exact / Partial / Completely Different)
  const matchRes = await matchAndLearnFromActualPlans({
    actualContainerAliases: aliases,
    allowDivergentGroupMatch: true,
  });

  // Step 2: Direct incremental pattern learning from actual containers in DB (even if no prediction existed)
  if (aliases.length > 0) {
    const modelState = await getOrInitModelState();
    const cal = {
      itemLoadBias: {},
      itemSplitRatioOverride: {},
      markaLoadBias: {},
      categorySplitBias: {},
      categoryLoadBias: {},
      warehouseLoadBias: {},
      fifoWeightMultiplier: 1.0,
      cbmTargetAdjustment: 0.0,
      payloadTargetAdjustmentKg: 0.0,
      riskyShareAdjustment: 0.0,
      recentMatchLogs: [],
      ...(modelState.feedbackCalibration || {}),
    };

    const targetContainers = await Container.find({ container: { $in: aliases } })
      .select('container warehouse createdAt updatedAt')
      .lean();
    const targetShips = await Shipment.find({ container: { $in: aliases } })
      .select('container receipt warehouse quantity weight volume commodity english chinese type mainMarka remarks notes isLabblerGoods')
      .lean();

    const shipsByCont = new Map<string, any[]>();
    for (const s of targetShips as any[]) {
      const k = String(s.container || '').trim().toUpperCase();
      if (!shipsByCont.has(k)) shipsByCont.set(k, []);
      shipsByCont.get(k)!.push(s);
    }

    let learnedContainersCount = 0;
    for (const c of targetContainers as any[]) {
      const cAlias = String(c.container || '').trim().toUpperCase();
      const cShips = shipsByCont.get(cAlias) || [];
      if (cShips.length === 0) continue;

      learnedContainersCount++;
      const cGroup = resolveWarehouseGroup(c.warehouse || cShips[0]?.warehouse || '').groupKey;
      const actualReceiptMap = new Map<string, { qty: number; cbm: number; wt: number; doc: any }>();
      let cbmSum = 0;
      for (const s of cShips) {
        const rKey = String(s.receipt || '').trim().toUpperCase();
        const q = parseInt(String(s.quantity || '0'), 10) || 0;
        const cbm = parseMetricNumber(s.volume);
        const wt = parseMetricNumber(s.weight);
        cbmSum += cbm;
        const prev = actualReceiptMap.get(rKey);
        if (prev) {
          prev.qty += q;
          prev.cbm += cbm;
          prev.wt += wt;
        } else {
          actualReceiptMap.set(rKey, { qty: q, cbm, wt, doc: s });
        }
      }

      if (cbmSum >= 52 && cbmSum <= 72) {
        cal.cbmTargetAdjustment = Math.max(
          -1.5,
          Math.min(1.2, Math.round(((Number(cal.cbmTargetAdjustment || 0) * 0.85) + (cbmSum - 67.7) * 0.15) * 100) / 100)
        );
      }
      const wtSumCont = cShips.reduce((sum: number, s: any) => sum + parseMetricNumber(s.weight), 0);
      if (wtSumCont >= 16000 && wtSumCont <= FORTY_FT_SPECS.hardMaxPayloadKg) {
        cal.payloadTargetAdjustmentKg = Math.max(
          -3500,
          Math.min(750, Math.round((Number(cal.payloadTargetAdjustmentKg || 0) * 0.85) + (wtSumCont - FORTY_FT_SPECS.recommendedMaxPayloadKg) * 0.15))
        );
      }
      const jointUtilBonus = (cbmSum >= 62 && wtSumCont >= 20000) ? 1.15 : 1.0;
      reinforceActualContainerPatterns(modelState, cal, cGroup, cShips, actualReceiptMap, jointUtilBonus);
    }

    if (learnedContainersCount > 0) {
      const [totalContainersCount, totalShipmentsCount] = await Promise.all([
        Container.countDocuments({}),
        Shipment.countDocuments({}),
      ]);
      await LoadingPlanModelState.findOneAndUpdate(
        { modelKey: 'primary_loading_plan_model' },
        {
          $set: {
            historicalContainersAnalyzed: totalContainersCount,
            historicalShipmentsAnalyzed: totalShipmentsCount,
            feedbackCalibration: cal,
            featureWeights: modelState.featureWeights,
            gnnModel: modelState.gnnModel,
            rlPolicy: modelState.rlPolicy,
            trainedAt: new Date(),
            lastAutoLearnedAt: new Date(),
            lastAutoLearnSource: options.sourceAction || 'auto_plan_sync',
            source: 'closed_loop_feedback',
          },
        }
      );
    }
  }

  // Step 3: Fast bounded TF.js neural network weights refresh if plans matched or changed
  if (!options.skipTfRetrain && (matchRes.matchedCount > 0 || aliases.length > 0)) {
    try {
      await Promise.race([
        trainAndPersistTfModel(),
        new Promise((resolve) => setTimeout(resolve, 2500)),
      ]);
    } catch {
      // Non-fatal: tabular ensemble, feedbackCalibration, GNN, and RL updates are already persisted
    }
  }

  return {
    matchedCount: matchRes.matchedCount,
    matchResults: matchRes.results,
    learnedAliasesCount: aliases.length,
    sourceAction: options.sourceAction || 'auto_plan_sync',
  };
}

/**
 * Direct ML learning from user-uploaded custom loading plans (freeze-upload) or
 * finalized/edited container manifests (freeze_plan / freeze_all_plans / mark_loaded),
 * even before the physical container is uploaded to the Container/Shipment collections.
 * Learns CBM/weight targets, risky-goods share & split ratios, marka/category biases,
 * GNN co-loading edges, RL policy, and refreshes TF.js weights.
 */
export async function learnFromFrozenOrCustomPlan(options: {
  containerPlans: Array<{
    planName?: string;
    warehouse?: string;
    items: Array<{
      receipt_no?: string;
      receipt?: string;
      warehouse?: string;
      commodity?: string;
      english?: string;
      chinese?: string;
      main_marka?: string;
      cargo_type?: string;
      remarks?: string;
      notes?: string;
      loaded_cartons?: number;
      available_cartons?: number;
      loaded_cbm?: number;
      loaded_weight_kg?: number;
      is_partial_split?: boolean;
    }>;
  }>;
  sourceAction?: string;
  skipTfRetrain?: boolean;
}) {
  const plans = (options.containerPlans || []).filter((p) => Array.isArray(p.items) && p.items.length > 0);
  if (plans.length === 0) {
    return { learnedPlansCount: 0, learnedItemsCount: 0, sourceAction: options.sourceAction || 'frozen_custom_plan' };
  }

  const modelState = await getOrInitModelState();
  const cal: any = {
    itemLoadBias: {},
    itemSplitRatioOverride: {},
    markaLoadBias: {},
    categorySplitBias: {},
    categoryLoadBias: {},
    warehouseLoadBias: {},
    fifoWeightMultiplier: 1.0,
    cbmTargetAdjustment: 0.0,
    payloadTargetAdjustmentKg: 0.0,
    riskyShareAdjustment: 0.0,
    recentMatchLogs: [],
    ...(modelState.feedbackCalibration || {}),
  };

  let learnedPlansCount = 0;
  let learnedItemsCount = 0;

  for (const plan of plans) {
    const actualShips: any[] = [];
    const actualReceiptMap = new Map<string, { qty: number; cbm: number; wt: number; doc: any }>();
    let cbmSum = 0;
    let wtSum = 0;
    let riskyCbmSum = 0;

    for (const item of plan.items) {
      const rKey = String(item.receipt_no || item.receipt || '').trim().toUpperCase();
      if (!rKey) continue;
      const qty = Math.max(0, Math.round(Number(item.loaded_cartons || 0)));
      const availQty = Math.max(qty, Math.round(Number(item.available_cartons || qty)));
      const cbm = Math.max(0, Number(item.loaded_cbm || 0));
      const wt = Math.max(0, Number(item.loaded_weight_kg || 0));
      if (qty <= 0 && cbm <= 0) continue;

      cbmSum += cbm;
      wtSum += wt;

      const doc = {
        receipt: rKey,
        warehouse: item.warehouse || plan.warehouse || '',
        commodity: item.commodity || '',
        english: item.english || '',
        chinese: item.chinese || '',
        type: item.cargo_type || '',
        mainMarka: item.main_marka || '',
        remarks: item.remarks || '',
        notes: item.notes || '',
        quantity: qty,
        volume: cbm,
        weight: wt,
      };
      actualShips.push(doc);

      const prev = actualReceiptMap.get(rKey);
      if (prev) {
        prev.qty += qty;
        prev.cbm += cbm;
        prev.wt += wt;
      } else {
        actualReceiptMap.set(rKey, { qty, cbm, wt, doc });
      }

      const customs = evaluateItemCustomsRisk({
        commodity: doc.commodity,
        english: doc.english,
        chinese: doc.chinese,
        type: doc.type,
        remarks: doc.remarks,
        notes: doc.notes,
        remainingQuantity: qty,
        remainingVolume: cbm,
        remainingWeight: wt,
      });
      if (customs.riskScore >= 0.48 || customs.cargoType !== 'normal') {
        riskyCbmSum += cbm;
      }

      // Learn split preference when user explicitly split a receipt (especially risky/high-duty lots)
      if (item.is_partial_split || (availQty > 0 && qty < availQty)) {
        const splitFrac = Math.max(0.1, Math.min(0.95, qty / availQty));
        cal.itemSplitRatioOverride[rKey] = Math.round(splitFrac * 1000) / 1000;
        const cCat = customs.itemCategory || 'General_Cargo';
        const prevCatSplit = Number(cal.categorySplitBias[cCat] ?? 0);
        cal.categorySplitBias[cCat] = Math.max(-0.35, Math.min(0.45, Math.round((prevCatSplit * 0.75 + 0.12) * 1000) / 1000));
      }
      learnedItemsCount++;
    }

    if (actualShips.length === 0) continue;
    learnedPlansCount++;

    const cGroup = resolveWarehouseGroup(plan.warehouse || actualShips[0]?.warehouse || '').groupKey;
    if (cbmSum >= 52 && cbmSum <= 72) {
      cal.cbmTargetAdjustment = Math.max(
        -1.5,
        Math.min(1.2, Math.round(((Number(cal.cbmTargetAdjustment || 0) * 0.85) + (cbmSum - 67.7) * 0.15) * 100) / 100)
      );
    }
    if (wtSum >= 16000 && wtSum <= FORTY_FT_SPECS.hardMaxPayloadKg) {
      cal.payloadTargetAdjustmentKg = Math.max(
        -3500,
        Math.min(750, Math.round((Number(cal.payloadTargetAdjustmentKg || 0) * 0.85) + (wtSum - FORTY_FT_SPECS.recommendedMaxPayloadKg) * 0.15))
      );
    }
    if (cbmSum >= 35) {
      const actualRiskShare = riskyCbmSum / Math.max(1, cbmSum);
      const baseRiskShare = Number(modelState.learnedConstraints?.maxRiskyCbmRatio ?? 0.3);
      cal.riskyShareAdjustment = Math.max(
        -0.08,
        Math.min(0.08, Math.round(((Number(cal.riskyShareAdjustment || 0) * 0.85) + (actualRiskShare - baseRiskShare) * 0.15) * 1000) / 1000)
      );
    }

    const jointUtilBonus = cbmSum >= 62 && wtSum >= 20000 ? 1.2 : 1.05;
    reinforceActualContainerPatterns(modelState, cal, cGroup, actualShips, actualReceiptMap, jointUtilBonus);
  }

  if (learnedPlansCount > 0) {
    await LoadingPlanModelState.findOneAndUpdate(
      { modelKey: 'primary_loading_plan_model' },
      {
        $set: {
          feedbackCalibration: cal,
          featureWeights: modelState.featureWeights,
          gnnModel: modelState.gnnModel,
          rlPolicy: modelState.rlPolicy,
          trainedAt: new Date(),
          lastAutoLearnedAt: new Date(),
          lastAutoLearnSource: options.sourceAction || 'frozen_custom_plan',
          source: 'closed_loop_feedback',
        },
      }
    );

    if (!options.skipTfRetrain) {
      try {
        await Promise.race([
          trainAndPersistTfModel(),
          new Promise((resolve) => setTimeout(resolve, 2500)),
        ]);
      } catch {
        // Non-fatal: tabular weights, GNN, RL, and feedbackCalibration are already saved
      }
    }
  }

  return {
    learnedPlansCount,
    learnedItemsCount,
    sourceAction: options.sourceAction || 'frozen_custom_plan',
  };
}

/**
 * Feature Drift Detection (Weight Density, CBM/CTN, Risk Mix, New Data Delta & Age)
 * + Automated Re-Training Trigger when distribution shift or staleness crosses threshold.
 */
export async function detectFeatureDriftAndAutoRetrain(options?: {
  modelState?: any;
  candidates?: Array<{
    densityKgPerCbm: number;
    cbmPerCtn: number;
    isRisky: boolean;
  }>;
  autoRetrainIfNeeded?: boolean;
  forceRetrain?: boolean;
  skipFeedbackMatch?: boolean;
  triggerSource?: string;
}) {
  const modelState = options?.modelState || (await getOrInitModelState());
  const now = new Date();
  const trainedAtMs = modelState?.trainedAt ? new Date(modelState.trainedAt).getTime() : 0;
  const hoursSinceTrain = trainedAtMs > 0 ? Math.round(((now.getTime() - trainedAtMs) / 3600000) * 10) / 10 : 999;

  const [totalShipments, unloadedDocs] = await Promise.all([
    Shipment.countDocuments({}),
    options?.candidates
      ? Promise.resolve(null)
      : WarehouseReceipt.find({ remainingQuantity: { $gt: 0 } })
          .select('quantity remainingQuantity volume remainingVolume weight remainingWeight type commodity english remarks notes')
          .limit(1200)
          .lean(),
  ]);

  const prevShipments = Number(modelState?.historicalShipmentsAnalyzed || 0);
  const newRecordsSinceTrain = Math.max(0, totalShipments - prevShipments);

  const sampleList: Array<{ densityKgPerCbm: number; cbmPerCtn: number; isRisky: boolean }> = options?.candidates
    ? options.candidates
    : ((unloadedDocs as any[]) || []).map((doc) => {
        const origQty = parseInt(String(doc.quantity ?? 0), 10) || 0;
        const origVol = parseMetricNumber(doc.volume);
        const origWt = parseMetricNumber(doc.weight);
        const remQty = Number(doc.remainingQuantity ?? origQty) || 0;
        const frac = origQty > 0 ? Math.max(0, Math.min(1, remQty / origQty)) : 1;
        const cbm = doc.remainingVolume !== undefined ? parseMetricNumber(doc.remainingVolume) : origVol * frac;
        const wt = doc.remainingWeight !== undefined ? parseMetricNumber(doc.remainingWeight) : origWt * frac;
        const safeCbm = Math.max(0.001, cbm);
        const density = wt / safeCbm;
        const ev = evaluateItemCustomsRisk(doc);
        return {
          densityKgPerCbm: density,
          cbmPerCtn: cbm / Math.max(1, remQty),
          isRisky: ev.isRisky,
        };
      });

  const validDensities = sampleList.map((s) => s.densityKgPerCbm).filter((d) => Number.isFinite(d) && d > 5 && d < 5000).sort((a, b) => a - b);
  const validCbms = sampleList.map((s) => s.cbmPerCtn).filter((c) => Number.isFinite(c) && c > 0.0001 && c < 10).sort((a, b) => a - b);

  const liveMedianDensity = validDensities.length > 0 ? validDensities[Math.floor(validDensities.length / 2)] : 253;
  const liveMedianCbm = validCbms.length > 0 ? validCbms[Math.floor(validCbms.length / 2)] : 0.05;
  const liveRiskShare = sampleList.length > 0 ? sampleList.filter((s) => s.isRisky).length / sampleList.length : 0.15;

  const baseDensity = Number(modelState?.anomalyDetection?.globalDensityBounds?.median || 253);
  const baseIqrDensity = Math.max(45, Number(modelState?.anomalyDetection?.globalDensityBounds?.iqr || 120));
  const baseCbm = Math.max(0.005, Number(modelState?.anomalyDetection?.globalCbmPerCtnBounds?.median || 0.05));
  const baseRiskRate = Number(modelState?.featureWeights?.typeLoadRates?.normal ? 1 - (modelState.featureWeights.typeLoadRates.normal.loadRate || 0.85) : 0.18);

  const densityDriftPct = Math.min(100, Math.round((Math.abs(liveMedianDensity - baseDensity) / baseIqrDensity) * 45 * 10) / 10);
  const cbmDriftPct = Math.min(100, Math.round((Math.abs(liveMedianCbm - baseCbm) / baseCbm) * 28 * 10) / 10);
  const riskMixDriftPct = Math.min(100, Math.round(Math.abs(liveRiskShare - baseRiskRate) * 140 * 10) / 10);
  const overallDriftPct = Math.round((densityDriftPct * 0.45 + cbmDriftPct * 0.3 + riskMixDriftPct * 0.25) * 10) / 10;

  let triggerReason = '';
  if (overallDriftPct >= 30) {
    triggerReason = `Feature drift ${overallDriftPct}% (Density shift ${densityDriftPct}%, Risk mix ${riskMixDriftPct}%)`;
  } else if (newRecordsSinceTrain >= 30) {
    triggerReason = `${newRecordsSinceTrain} unseen shipment records added since last training`;
  } else if (hoursSinceTrain >= 48) {
    triggerReason = `Model staleness (${hoursSinceTrain}h since last training)`;
  }

  const status: 'HEALTHY' | 'MODERATE_DRIFT' | 'DRIFT_ALERT' = triggerReason
    ? 'DRIFT_ALERT'
    : overallDriftPct >= 15 || newRecordsSinceTrain >= 12 || hoursSinceTrain >= 24
    ? 'MODERATE_DRIFT'
    : 'HEALTHY';

  const lastAutoTriggeredAtMs = modelState?.driftStatus?.lastAutoRetrainAt
    ? new Date(modelState.driftStatus.lastAutoRetrainAt).getTime()
    : 0;
  const cooldownElapsed = !lastAutoTriggeredAtMs || now.getTime() - lastAutoTriggeredAtMs > 12 * 60 * 1000;

  let autoRetrainTriggered = false;
  if ((options?.forceRetrain || (options?.autoRetrainIfNeeded && status === 'DRIFT_ALERT')) && cooldownElapsed) {
    await trainLoadingPlanModelInTs().catch(() => null);
    if (!options?.skipFeedbackMatch) {
      await matchAndLearnFromActualPlans({ allowDivergentGroupMatch: true }).catch(() => null);
    }
    await Promise.race([
      trainAndPersistTfModel().catch(() => null),
      new Promise((resolve) => setTimeout(resolve, 2500)),
    ]);
    autoRetrainTriggered = true;
  }

  const driftStatus = {
    checkedAt: now,
    status,
    overallDriftPct,
    densityDriftPct,
    cbmDriftPct,
    riskMixDriftPct,
    liveMedianDensity: Math.round(liveMedianDensity),
    baselineMedianDensity: Math.round(baseDensity),
    newRecordsSinceTrain,
    hoursSinceTrain,
    autoRetrainTriggered,
    lastTriggerReason: triggerReason || (status === 'MODERATE_DRIFT' ? 'Moderate distribution shift — monitoring' : 'Baseline aligned'),
    lastAutoRetrainAt: autoRetrainTriggered ? now : modelState?.driftStatus?.lastAutoRetrainAt || null,
    triggerSource: options?.triggerSource || 'drift_monitor',
  };

  await LoadingPlanModelState.findOneAndUpdate(
    { modelKey: 'primary_loading_plan_model' },
    { $set: { driftStatus } }
  );

  return driftStatus;
}

/**
 * Runs Nightly Full-Warehouse Loading Optimization (packs entire available warehouse stock
 * across optimal container slots so morning Clearance users start from pre-optimized baselines
 * and can re-optimize interactively with container counts, compulsory rules, and blocked goods).
 */
export async function runNightlyFullWarehouseOptimization(options?: { force?: boolean }) {
  const recentCutoff = new Date(Date.now() - 6 * 3600 * 1000);
  if (!options?.force) {
    const existingNightly = await LoadingPlanPrediction.findOne({
      predictionBatchId: { $regex: /^NIGHTLY-AUTO-/ },
      createdAt: { $gte: recentCutoff },
      status: { $ne: 'Archived' },
    })
      .select('predictionBatchId createdAt')
      .lean();
    if (existingNightly) {
      return { skipped: true, reason: 'Nightly optimization already ran within last 6 hours', existingBatch: existingNightly };
    }
  }

  // Archive superseded nightly baseline batches so the UI stays uncluttered
  await LoadingPlanPrediction.updateMany(
    { predictionBatchId: { $regex: /^NIGHTLY-AUTO-/ }, status: 'Predicted' },
    { $set: { status: 'Archived', archivedAt: new Date() } }
  ).catch(() => null);

  const result = await predictNewLoadingPlans({
    warehouseGroup: 'ALL',
    containersPerGroup: 4,
    riskSplitEnabled: true,
    bestLoadingPlanAutopilot: true,
    batchPrefix: 'NIGHTLY-AUTO',
    createdBy: 'nightly_cron',
  });

  await LoadingPlanModelState.findOneAndUpdate(
    { modelKey: 'primary_loading_plan_model' },
    {
      $set: {
        'driftStatus.lastNightlyOptimizedAt': new Date(),
        'driftStatus.lastNightlyBatchId': result.batchId,
        'driftStatus.lastNightlyPlanCount': result.plans?.length || 0,
      },
    }
  ).catch(() => null);

  return {
    skipped: false,
    batchId: result.batchId,
    planCount: result.plans?.length || 0,
  };
}
