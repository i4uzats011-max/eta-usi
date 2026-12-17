/**
 * Pure-TypeScript Ensemble & Gradient Boosting ETA Engine with Time-Decay Weighting:
 * Combines Huber-Loss Gradient Boosted Decision Trees (GBDT), Bootstrap Bagged Trees
 * (Random Forest style), and L2-Regularized Ridge Regression via 5-Fold Cross-Validation
 * inverse-MAE weighting, plus Out-of-Fold P10/P90 Quantile Confidence Bounds.
 * Recent containers receive exponentially higher sample weights than older ones.
 */

export interface IContainerMlFeatures {
  shippingLine: string;
  warehouse: string;
  originPort: string;
  vesselGroup: string;
  seaPort: string;
  dryPort: string;
  routeLane: string;
  itemCategory: string;
  cargoType: string;
  packagingProfile: string;
  isRail: number;
  hasLabblerGoods: number;
  railDistanceKm: number;
  seaPortDistanceFromDelhiKm?: number;
  dryPortDistanceFromDelhiKm?: number;
  shipUnloadToRailDays?: number;
  expectedTrainTransitDays?: number;
  loadingMonth: number;
  loadingDow: number;
  shipmentCount: number;
  uniqueItemCount: number;
  totalQuantity: number;
  totalWeightKg: number;
  totalVolumeCbm: number;
  holidayRiskDays: number;
  rollingLaneOceanDays: number | null;
  receiptToLoadDays: number | null;
  loadToPortDays: number | null;
  portToRailDays: number | null;
  pairwiseDeviationScore: number | null;
}

export type FeatureKey = keyof IContainerMlFeatures;

const NUMERIC_KEYS: FeatureKey[] = [
  'isRail',
  'hasLabblerGoods',
  'railDistanceKm',
  'seaPortDistanceFromDelhiKm',
  'dryPortDistanceFromDelhiKm',
  'shipUnloadToRailDays',
  'expectedTrainTransitDays',
  'loadingMonth',
  'loadingDow',
  'shipmentCount',
  'uniqueItemCount',
  'totalQuantity',
  'totalWeightKg',
  'totalVolumeCbm',
  'holidayRiskDays',
  'rollingLaneOceanDays',
  'receiptToLoadDays',
  'loadToPortDays',
  'portToRailDays',
  'pairwiseDeviationScore',
];

const CATEGORICAL_KEYS: FeatureKey[] = [
  'shippingLine',
  'warehouse',
  'originPort',
  'vesselGroup',
  'seaPort',
  'dryPort',
  'routeLane',
  'itemCategory',
  'cargoType',
  'packagingProfile',
];

interface TreeNode {
  leafValue?: number;
  feature?: FeatureKey;
  isCategorical?: boolean;
  threshold?: number;
  category?: string;
  left?: TreeNode;
  right?: TreeNode;
}

export interface ITrainedGbdModel {
  targetName: string;
  sampleCount: number;
  initPrediction: number;
  learningRate: number;
  numericMedians: Partial<Record<FeatureKey, number>>;
  trees: TreeNode[];
  trainMaeDays: number;
  trainRmseDays: number;
  cvMaeDays: number | null;
}

export interface ITrainedRidgeModel {
  intercept: number;
  weights: number[];
  featureNames: string[];
  numericMeans: Partial<Record<FeatureKey, number>>;
  numericStds: Partial<Record<FeatureKey, number>>;
  numericMedians: Partial<Record<FeatureKey, number>>;
  topCategories: Partial<Record<FeatureKey, string[]>>;
}

export interface ITrainedEnsembleModel {
  targetName: string;
  sampleCount: number;
  gbdtModel: ITrainedGbdModel;
  baggedModel: ITrainedGbdModel;
  ridgeModel: ITrainedRidgeModel;
  weights: { gbdt: number; bagged: number; ridge: number };
  cvMaeByLearner: { gbdt: number; bagged: number; ridge: number };
  ensembleCvMaeDays: number;
  ensembleTrainMaeDays: number;
  ensembleTrainRmseDays: number;
  residualP10: number;
  residualP90: number;
}

export interface IGbdModelOptions {
  nEstimators?: number;
  learningRate?: number;
  maxDepth?: number;
  minSamplesLeaf?: number;
  huberDelta?: number;
  subsample?: number;
  featureKeys?: FeatureKey[];
  sampleWeights?: number[];
  seed?: number;
}

/**
 * Exponential time-decay weight: recent shipments get ~1.0 weight,
 * older shipments decay smoothly down to a 0.25 floor (tau = 65 days).
 */
export function computeRecencyWeight(ageDays: number | null | undefined, tauDays = 65): number {
  if (ageDays === null || ageDays === undefined || !Number.isFinite(ageDays) || ageDays <= 0) {
    return 1.0;
  }
  return Math.max(0.25, Math.round(Math.exp(-ageDays / tauDays) * 1000) / 1000);
}

function createSeededRng(seed = 42): () => number {
  let state = seed >>> 0;
  return () => {
    state = (1664525 * state + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function medianOf(nums: number[], fallback = 0): number {
  if (nums.length === 0) return fallback;
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function quantileOf(sortedNums: number[], q: number, fallback = 0): number {
  if (sortedNums.length === 0) return fallback;
  const pos = (sortedNums.length - 1) * q;
  const base = Math.floor(pos);
  const rest = pos - base;
  if (sortedNums[base + 1] !== undefined) {
    return sortedNums[base] + rest * (sortedNums[base + 1] - sortedNums[base]);
  }
  return sortedNums[base];
}

function computeMedians(rows: IContainerMlFeatures[]): Partial<Record<FeatureKey, number>> {
  const medians: Partial<Record<FeatureKey, number>> = {};
  for (const k of NUMERIC_KEYS) {
    const vals: number[] = [];
    for (const r of rows) {
      const v = r[k];
      if (typeof v === 'number' && Number.isFinite(v)) vals.push(v);
    }
    medians[k] = medianOf(vals, 0);
  }
  return medians;
}

function getNumericVal(
  row: IContainerMlFeatures,
  key: FeatureKey,
  medians: Partial<Record<FeatureKey, number>>
): number {
  const raw = row[key];
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  return medians[key] ?? 0;
}

function fitRegressionTree(
  indices: number[],
  rows: IContainerMlFeatures[],
  residuals: number[],
  sampleWeights: number[],
  medians: Partial<Record<FeatureKey, number>>,
  allowedFeatures: FeatureKey[],
  depth: number,
  maxDepth: number,
  minSamplesLeaf: number
): TreeNode {
  let totalWeight = 0;
  let totalWeightedSum = 0;
  let totalWeightedSq = 0;
  for (const idx of indices) {
    const w = sampleWeights[idx] ?? 1;
    const r = residuals[idx];
    totalWeight += w;
    totalWeightedSum += w * r;
    totalWeightedSq += w * r * r;
  }
  const meanResidual = totalWeightedSum / Math.max(1e-6, totalWeight);

  if (depth >= maxDepth || indices.length < minSamplesLeaf * 2) {
    return { leafValue: meanResidual };
  }

  const parentSse = totalWeightedSq - (totalWeightedSum * totalWeightedSum) / Math.max(1e-6, totalWeight);

  let bestGain = 1e-6;
  let bestSplit:
    | {
        feature: FeatureKey;
        isCategorical: boolean;
        threshold?: number;
        category?: string;
        leftIdx: number[];
        rightIdx: number[];
      }
    | null = null;

  for (const key of allowedFeatures) {
    if (CATEGORICAL_KEYS.includes(key)) {
      const catGroups = new Map<string, number[]>();
      for (const idx of indices) {
        const cat = String(rows[idx][key] || 'UNKNOWN');
        const arr = catGroups.get(cat) || [];
        arr.push(idx);
        catGroups.set(cat, arr);
      }
      if (catGroups.size < 2) continue;

      for (const [cat, leftIdx] of catGroups.entries()) {
        if (leftIdx.length < minSamplesLeaf || indices.length - leftIdx.length < minSamplesLeaf) {
          continue;
        }
        let leftW = 0;
        let leftSum = 0;
        let leftSq = 0;
        for (const idx of leftIdx) {
          const w = sampleWeights[idx] ?? 1;
          const r = residuals[idx];
          leftW += w;
          leftSum += w * r;
          leftSq += w * r * r;
        }
        const rightW = Math.max(1e-6, totalWeight - leftW);
        const rightSum = totalWeightedSum - leftSum;
        const rightSq = totalWeightedSq - leftSq;
        const leftSse = leftSq - (leftSum * leftSum) / Math.max(1e-6, leftW);
        const rightSse = rightSq - (rightSum * rightSum) / rightW;
        const gain = parentSse - (leftSse + rightSse);
        if (gain > bestGain) {
          bestGain = gain;
          const leftSet = new Set(leftIdx);
          bestSplit = {
            feature: key,
            isCategorical: true,
            category: cat,
            leftIdx,
            rightIdx: indices.filter((id) => !leftSet.has(id)),
          };
        }
      }
    } else {
      const paired = indices
        .map((idx) => ({
          idx,
          val: getNumericVal(rows[idx], key, medians),
          res: residuals[idx],
          w: sampleWeights[idx] ?? 1,
        }))
        .sort((a, b) => a.val - b.val);

      let leftW = 0;
      let leftSum = 0;
      let leftSq = 0;
      for (let i = 0; i < paired.length - 1; i++) {
        leftW += paired[i].w;
        leftSum += paired[i].w * paired[i].res;
        leftSq += paired[i].w * paired[i].res * paired[i].res;
        const leftCount = i + 1;
        const rightCount = paired.length - leftCount;
        if (paired[i].val === paired[i + 1].val) continue;
        if (leftCount < minSamplesLeaf || rightCount < minSamplesLeaf) continue;

        const rightW = Math.max(1e-6, totalWeight - leftW);
        const rightSum = totalWeightedSum - leftSum;
        const rightSq = totalWeightedSq - leftSq;
        const leftSse = leftSq - (leftSum * leftSum) / Math.max(1e-6, leftW);
        const rightSse = rightSq - (rightSum * rightSum) / rightW;
        const gain = parentSse - (leftSse + rightSse);
        if (gain > bestGain) {
          bestGain = gain;
          const threshold = (paired[i].val + paired[i + 1].val) / 2;
          bestSplit = {
            feature: key,
            isCategorical: false,
            threshold,
            leftIdx: paired.slice(0, leftCount).map((p) => p.idx),
            rightIdx: paired.slice(leftCount).map((p) => p.idx),
          };
        }
      }
    }
  }

  if (!bestSplit) {
    return { leafValue: meanResidual };
  }

  return {
    feature: bestSplit.feature,
    isCategorical: bestSplit.isCategorical,
    threshold: bestSplit.threshold,
    category: bestSplit.category,
    left: fitRegressionTree(
      bestSplit.leftIdx,
      rows,
      residuals,
      sampleWeights,
      medians,
      allowedFeatures,
      depth + 1,
      maxDepth,
      minSamplesLeaf
    ),
    right: fitRegressionTree(
      bestSplit.rightIdx,
      rows,
      residuals,
      sampleWeights,
      medians,
      allowedFeatures,
      depth + 1,
      maxDepth,
      minSamplesLeaf
    ),
  };
}

function predictTree(
  node: TreeNode,
  row: IContainerMlFeatures,
  medians: Partial<Record<FeatureKey, number>>
): number {
  if (node.leafValue !== undefined || !node.feature || !node.left || !node.right) {
    return node.leafValue ?? 0;
  }
  if (node.isCategorical) {
    const val = String(row[node.feature] || 'UNKNOWN');
    return val === node.category
      ? predictTree(node.left, row, medians)
      : predictTree(node.right, row, medians);
  }
  const numVal = getNumericVal(row, node.feature, medians);
  return numVal <= (node.threshold ?? 0)
    ? predictTree(node.left, row, medians)
    : predictTree(node.right, row, medians);
}

function trainGbdCore(
  targetName: string,
  rows: IContainerMlFeatures[],
  targets: number[],
  opts: IGbdModelOptions,
  computeCv: boolean
): ITrainedGbdModel | null {
  const n = rows.length;
  if (n < 6 || targets.length !== n) return null;

  const nEstimators = opts.nEstimators ?? 55;
  const learningRate = opts.learningRate ?? 0.07;
  const maxDepth = opts.maxDepth ?? 3;
  const minSamplesLeaf = opts.minSamplesLeaf ?? Math.max(2, Math.min(4, Math.floor(n * 0.05)));
  const huberDelta = opts.huberDelta ?? 4.0;
  const subsample = opts.subsample ?? 0.85;
  const allowedFeatures = opts.featureKeys ?? [...CATEGORICAL_KEYS, ...NUMERIC_KEYS];
  const sampleWeights =
    opts.sampleWeights && opts.sampleWeights.length === n
      ? opts.sampleWeights
      : new Array<number>(n).fill(1);

  const medians = computeMedians(rows);
  const wSum = sampleWeights.reduce((a, b) => a + b, 0);
  const initPrediction =
    targets.reduce((acc, y, i) => acc + y * sampleWeights[i], 0) / Math.max(1e-6, wSum);
  const preds = new Array<number>(n).fill(initPrediction);
  const trees: TreeNode[] = [];
  const rng = createSeededRng(opts.seed ?? 42);
  const allIndices = Array.from({ length: n }, (_, i) => i);

  for (let m = 0; m < nEstimators; m++) {
    const residuals = targets.map((y, i) => {
      const diff = y - preds[i];
      if (Math.abs(diff) <= huberDelta) return diff;
      return diff > 0 ? huberDelta : -huberDelta;
    });

    const sampleIndices =
      subsample < 1 && n >= 12 ? allIndices.filter(() => rng() < subsample) : allIndices;
    const fitIdx = sampleIndices.length >= minSamplesLeaf * 2 ? sampleIndices : allIndices;

    const tree = fitRegressionTree(
      fitIdx,
      rows,
      residuals,
      sampleWeights,
      medians,
      allowedFeatures,
      0,
      maxDepth,
      minSamplesLeaf
    );
    trees.push(tree);

    for (let i = 0; i < n; i++) {
      preds[i] += learningRate * predictTree(tree, rows[i], medians);
    }
  }

  let absErrSum = 0;
  let sqErrSum = 0;
  for (let i = 0; i < n; i++) {
    const err = targets[i] - preds[i];
    absErrSum += sampleWeights[i] * Math.abs(err);
    sqErrSum += sampleWeights[i] * err * err;
  }

  let cvMaeDays: number | null = null;
  if (computeCv && n >= 15) {
    const kFolds = Math.min(5, Math.floor(n / 3));
    if (kFolds >= 2) {
      let cvAbsErr = 0;
      let cvWeight = 0;
      for (let fold = 0; fold < kFolds; fold++) {
        const trainRows: IContainerMlFeatures[] = [];
        const trainTargets: number[] = [];
        const trainWeights: number[] = [];
        const valRows: IContainerMlFeatures[] = [];
        const valTargets: number[] = [];
        const valWeights: number[] = [];
        for (let i = 0; i < n; i++) {
          if (i % kFolds === fold) {
            valRows.push(rows[i]);
            valTargets.push(targets[i]);
            valWeights.push(sampleWeights[i]);
          } else {
            trainRows.push(rows[i]);
            trainTargets.push(targets[i]);
            trainWeights.push(sampleWeights[i]);
          }
        }
        const foldModel = trainGbdCore(
          targetName,
          trainRows,
          trainTargets,
          { ...opts, sampleWeights: trainWeights },
          false
        );
        if (foldModel) {
          for (let j = 0; j < valRows.length; j++) {
            const p = predictGradientBoostedDays(foldModel, valRows[j]);
            if (p !== null) {
              cvAbsErr += valWeights[j] * Math.abs(valTargets[j] - p);
              cvWeight += valWeights[j];
            }
          }
        }
      }
      if (cvWeight > 0) {
        cvMaeDays = Math.round((cvAbsErr / cvWeight) * 100) / 100;
      }
    }
  }

  return {
    targetName,
    sampleCount: n,
    initPrediction: Math.round(initPrediction * 100) / 100,
    learningRate,
    numericMedians: medians,
    trees,
    trainMaeDays: Math.round((absErrSum / Math.max(1e-6, wSum)) * 100) / 100,
    trainRmseDays: Math.round(Math.sqrt(sqErrSum / Math.max(1e-6, wSum)) * 100) / 100,
    cvMaeDays,
  };
}

/**
 * Bootstrap Bagged Regression Trees (Random-Forest style ensemble) with recency weights.
 */
function trainBaggedTreesCore(
  targetName: string,
  rows: IContainerMlFeatures[],
  targets: number[],
  opts: IGbdModelOptions
): ITrainedGbdModel | null {
  const n = rows.length;
  if (n < 6 || targets.length !== n) return null;

  const nTrees = Math.min(40, opts.nEstimators ?? 35);
  const maxDepth = Math.max(4, (opts.maxDepth ?? 3) + 1);
  const minSamplesLeaf = opts.minSamplesLeaf ?? Math.max(2, Math.min(4, Math.floor(n * 0.04)));
  const allowedFeatures = opts.featureKeys ?? [...CATEGORICAL_KEYS, ...NUMERIC_KEYS];
  const sampleWeights =
    opts.sampleWeights && opts.sampleWeights.length === n
      ? opts.sampleWeights
      : new Array<number>(n).fill(1);

  const medians = computeMedians(rows);
  const wSum = sampleWeights.reduce((a, b) => a + b, 0);
  const initPrediction =
    targets.reduce((acc, y, i) => acc + y * sampleWeights[i], 0) / Math.max(1e-6, wSum);
  const centeredTargets = targets.map((y) => y - initPrediction);
  const rng = createSeededRng((opts.seed ?? 42) + 77);
  const trees: TreeNode[] = [];

  for (let t = 0; t < nTrees; t++) {
    const bootIdx: number[] = [];
    for (let i = 0; i < n; i++) {
      bootIdx.push(Math.floor(rng() * n));
    }
    const subFeatures = allowedFeatures.filter(() => rng() < 0.72);
    const useFeatures = subFeatures.length >= 3 ? subFeatures : allowedFeatures;
    trees.push(
      fitRegressionTree(
        bootIdx,
        rows,
        centeredTargets,
        sampleWeights,
        medians,
        useFeatures,
        0,
        maxDepth,
        minSamplesLeaf
      )
    );
  }

  const learningRate = 1 / nTrees;
  let absErr = 0;
  let sqErr = 0;
  for (let i = 0; i < n; i++) {
    let pred = initPrediction;
    for (const tree of trees) {
      pred += learningRate * predictTree(tree, rows[i], medians);
    }
    const err = targets[i] - pred;
    absErr += sampleWeights[i] * Math.abs(err);
    sqErr += sampleWeights[i] * err * err;
  }

  return {
    targetName: `${targetName}_bagged`,
    sampleCount: n,
    initPrediction: Math.round(initPrediction * 100) / 100,
    learningRate,
    numericMedians: medians,
    trees,
    trainMaeDays: Math.round((absErr / Math.max(1e-6, wSum)) * 100) / 100,
    trainRmseDays: Math.round(Math.sqrt(sqErr / Math.max(1e-6, wSum)) * 100) / 100,
    cvMaeDays: null,
  };
}

/**
 * L2-Regularized Ridge Linear Regression fitted via weighted gradient descent.
 */
function trainRidgeModel(
  rows: IContainerMlFeatures[],
  targets: number[],
  allowedFeatures: FeatureKey[],
  sampleWeightsInput?: number[]
): ITrainedRidgeModel {
  const n = rows.length;
  const sampleWeights =
    sampleWeightsInput && sampleWeightsInput.length === n
      ? sampleWeightsInput
      : new Array<number>(n).fill(1);
  const wSum = Math.max(1e-6, sampleWeights.reduce((a, b) => a + b, 0));

  const medians = computeMedians(rows);
  const activeNumeric = NUMERIC_KEYS.filter((k) => allowedFeatures.includes(k));
  const activeCat = CATEGORICAL_KEYS.filter((k) => allowedFeatures.includes(k));

  const numericMeans: Partial<Record<FeatureKey, number>> = {};
  const numericStds: Partial<Record<FeatureKey, number>> = {};
  for (const k of activeNumeric) {
    const vals = rows.map((r) => getNumericVal(r, k, medians));
    const mean = vals.reduce((a, b) => a + b, 0) / Math.max(1, n);
    const variance = vals.reduce((a, v) => a + (v - mean) * (v - mean), 0) / Math.max(1, n);
    numericMeans[k] = mean;
    numericStds[k] = Math.max(1e-3, Math.sqrt(variance));
  }

  const topCategories: Partial<Record<FeatureKey, string[]>> = {};
  const featureNames: string[] = [...activeNumeric.map(String)];
  for (const ck of activeCat) {
    const counts = new Map<string, number>();
    for (const r of rows) {
      const c = String(r[ck] || 'UNKNOWN');
      counts.set(c, (counts.get(c) || 0) + 1);
    }
    const top = [...counts.entries()]
      .filter(([, cnt]) => cnt >= 2)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([cat]) => cat);
    topCategories[ck] = top;
    for (const cat of top) {
      featureNames.push(`${String(ck)}=${cat}`);
    }
  }

  const encodeRow = (r: IContainerMlFeatures): number[] => {
    const vec: number[] = [];
    for (const k of activeNumeric) {
      const v = getNumericVal(r, k, medians);
      vec.push((v - (numericMeans[k] ?? 0)) / (numericStds[k] ?? 1));
    }
    for (const ck of activeCat) {
      const val = String(r[ck] || 'UNKNOWN');
      for (const cat of topCategories[ck] || []) {
        vec.push(val === cat ? 1 : 0);
      }
    }
    return vec;
  };

  const X = rows.map(encodeRow);
  const d = featureNames.length;
  const weights = new Array<number>(d).fill(0);
  let intercept = targets.reduce((acc, y, i) => acc + y * sampleWeights[i], 0) / wSum;

  const lr = 0.05;
  const l2 = 2.0 / Math.max(1, n);
  const epochs = 180;

  for (let ep = 0; ep < epochs; ep++) {
    let gradB = 0;
    const gradW = new Array<number>(d).fill(0);
    for (let i = 0; i < n; i++) {
      let pred = intercept;
      for (let j = 0; j < d; j++) pred += weights[j] * X[i][j];
      const err = (pred - targets[i]) * sampleWeights[i];
      gradB += err;
      for (let j = 0; j < d; j++) gradW[j] += err * X[i][j];
    }
    intercept -= (lr * gradB) / wSum;
    for (let j = 0; j < d; j++) {
      weights[j] -= lr * (gradW[j] / wSum + l2 * weights[j]);
    }
  }

  return {
    intercept,
    weights,
    featureNames,
    numericMeans,
    numericStds,
    numericMedians: medians,
    topCategories,
  };
}

function predictRidgeDays(model: ITrainedRidgeModel, row: IContainerMlFeatures): number {
  let pred = model.intercept;
  let idx = 0;
  for (const k of NUMERIC_KEYS) {
    if (model.numericMeans[k] === undefined) continue;
    const v = getNumericVal(row, k, model.numericMedians);
    const z = (v - (model.numericMeans[k] ?? 0)) / (model.numericStds[k] ?? 1);
    pred += (model.weights[idx++] ?? 0) * z;
  }
  for (const ck of CATEGORICAL_KEYS) {
    const cats = model.topCategories[ck];
    if (!cats) continue;
    const val = String(row[ck] || 'UNKNOWN');
    for (const cat of cats) {
      pred += (model.weights[idx++] ?? 0) * (val === cat ? 1 : 0);
    }
  }
  return Math.round(pred * 10) / 10;
}

/**
 * Trains a standalone Huber-loss Gradient Boosted Decision Tree model.
 */
export function trainGradientBoostedModel(
  targetName: string,
  rows: IContainerMlFeatures[],
  targets: number[],
  opts: IGbdModelOptions = {}
): ITrainedGbdModel | null {
  return trainGbdCore(targetName, rows, targets, opts, true);
}

/**
 * Predicts stage days using a standalone Gradient Boosted Decision Tree model.
 */
export function predictGradientBoostedDays(
  model: ITrainedGbdModel | null | undefined,
  row: IContainerMlFeatures
): number | null {
  if (!model || model.trees.length === 0) return null;
  let pred = model.initPrediction;
  for (const tree of model.trees) {
    pred += model.learningRate * predictTree(tree, row, model.numericMedians);
  }
  return Math.round(pred * 10) / 10;
}

/**
 * Trains a Time-Decay Weighted Multi-Model Ensemble (Huber GBDT + Bagged Trees + Ridge)
 * with 5-Fold Cross-Validation weights and P10/P90 quantile residual bounds.
 */
export function trainEnsembleStageModel(
  targetName: string,
  rows: IContainerMlFeatures[],
  targets: number[],
  opts: IGbdModelOptions = {}
): ITrainedEnsembleModel | null {
  const n = rows.length;
  if (n < 8 || targets.length !== n) return null;

  const allowedFeatures = opts.featureKeys ?? [...CATEGORICAL_KEYS, ...NUMERIC_KEYS];
  const sampleWeights =
    opts.sampleWeights && opts.sampleWeights.length === n
      ? opts.sampleWeights
      : new Array<number>(n).fill(1);
  const wSum = Math.max(1e-6, sampleWeights.reduce((a, b) => a + b, 0));

  const gbdtModel = trainGbdCore(targetName, rows, targets, opts, false);
  const baggedModel = trainBaggedTreesCore(targetName, rows, targets, opts);
  if (!gbdtModel || !baggedModel) return null;
  const ridgeModel = trainRidgeModel(rows, targets, allowedFeatures, sampleWeights);

  const kFolds = Math.min(5, Math.max(2, Math.floor(n / 3)));
  const oofGbdtErr: Array<{ err: number; w: number }> = [];
  const oofBagErr: Array<{ err: number; w: number }> = [];
  const oofRidgeErr: Array<{ err: number; w: number }> = [];
  const oofTriplets: Array<{ actual: number; g: number; b: number; r: number; w: number }> = [];

  for (let fold = 0; fold < kFolds; fold++) {
    const trainR: IContainerMlFeatures[] = [];
    const trainY: number[] = [];
    const trainW: number[] = [];
    const valR: IContainerMlFeatures[] = [];
    const valY: number[] = [];
    const valW: number[] = [];
    for (let i = 0; i < n; i++) {
      if (i % kFolds === fold) {
        valR.push(rows[i]);
        valY.push(targets[i]);
        valW.push(sampleWeights[i]);
      } else {
        trainR.push(rows[i]);
        trainY.push(targets[i]);
        trainW.push(sampleWeights[i]);
      }
    }
    const foldOpts = { ...opts, sampleWeights: trainW };
    const fg = trainGbdCore(targetName, trainR, trainY, foldOpts, false);
    const fb = trainBaggedTreesCore(targetName, trainR, trainY, foldOpts);
    const fr = trainRidgeModel(trainR, trainY, allowedFeatures, trainW);
    if (!fg || !fb) continue;

    for (let j = 0; j < valR.length; j++) {
      const g = predictGradientBoostedDays(fg, valR[j]) ?? fg.initPrediction;
      const b = predictGradientBoostedDays(fb, valR[j]) ?? fb.initPrediction;
      const r = predictRidgeDays(fr, valR[j]);
      const w = valW[j];
      oofGbdtErr.push({ err: Math.abs(valY[j] - g), w });
      oofBagErr.push({ err: Math.abs(valY[j] - b), w });
      oofRidgeErr.push({ err: Math.abs(valY[j] - r), w });
      oofTriplets.push({ actual: valY[j], g, b, r, w });
    }
  }

  const weightedMeanErr = (arr: Array<{ err: number; w: number }>, fallback: number) => {
    if (arr.length === 0) return fallback;
    const sw = arr.reduce((a, x) => a + x.w, 0);
    return arr.reduce((a, x) => a + x.w * x.err, 0) / Math.max(1e-6, sw);
  };

  const gbdtCv = Math.round(weightedMeanErr(oofGbdtErr, gbdtModel.trainMaeDays) * 100) / 100;
  const bagCv = Math.round(weightedMeanErr(oofBagErr, baggedModel.trainMaeDays) * 100) / 100;
  const ridgeCv = Math.round(weightedMeanErr(oofRidgeErr, gbdtCv + 1) * 100) / 100;

  const invG = 1 / Math.pow(gbdtCv + 0.3, 2);
  const invB = 1 / Math.pow(bagCv + 0.3, 2);
  const invR = 1 / Math.pow(ridgeCv + 0.3, 2);
  const sumInv = invG + invB + invR;
  const weights = {
    gbdt: Math.round((invG / sumInv) * 1000) / 1000,
    bagged: Math.round((invB / sumInv) * 1000) / 1000,
    ridge: Math.round((invR / sumInv) * 1000) / 1000,
  };

  const oofResiduals: number[] = [];
  let oofEnsAbsErr = 0;
  let oofW = 0;
  for (const t of oofTriplets) {
    const ens = weights.gbdt * t.g + weights.bagged * t.b + weights.ridge * t.r;
    const res = t.actual - ens;
    oofResiduals.push(res);
    oofEnsAbsErr += t.w * Math.abs(res);
    oofW += t.w;
  }
  const sortedRes = [...oofResiduals].sort((a, b) => a - b);
  const residualP10 = Math.round(quantileOf(sortedRes, 0.1, -3) * 10) / 10;
  const residualP90 = Math.round(quantileOf(sortedRes, 0.9, 3) * 10) / 10;
  const ensembleCvMaeDays =
    oofW > 0 ? Math.round((oofEnsAbsErr / oofW) * 100) / 100 : gbdtCv;

  let trainAbs = 0;
  let trainSq = 0;
  for (let i = 0; i < n; i++) {
    const g = predictGradientBoostedDays(gbdtModel, rows[i]) ?? gbdtModel.initPrediction;
    const b = predictGradientBoostedDays(baggedModel, rows[i]) ?? baggedModel.initPrediction;
    const r = predictRidgeDays(ridgeModel, rows[i]);
    const ens = weights.gbdt * g + weights.bagged * b + weights.ridge * r;
    const err = targets[i] - ens;
    trainAbs += sampleWeights[i] * Math.abs(err);
    trainSq += sampleWeights[i] * err * err;
  }

  return {
    targetName,
    sampleCount: n,
    gbdtModel,
    baggedModel,
    ridgeModel,
    weights,
    cvMaeByLearner: { gbdt: gbdtCv, bagged: bagCv, ridge: ridgeCv },
    ensembleCvMaeDays,
    ensembleTrainMaeDays: Math.round((trainAbs / wSum) * 100) / 100,
    ensembleTrainRmseDays: Math.round(Math.sqrt(trainSq / wSum) * 100) / 100,
    residualP10,
    residualP90,
  };
}

/**
 * Predicts median days plus P10/P90 safety confidence interval from a trained Ensemble model.
 */
export function predictEnsembleDays(
  model: ITrainedEnsembleModel | null | undefined,
  row: IContainerMlFeatures
): { predictedDays: number; p10Days: number; p90Days: number } | null {
  if (!model) return null;
  const g = predictGradientBoostedDays(model.gbdtModel, row) ?? model.gbdtModel.initPrediction;
  const b = predictGradientBoostedDays(model.baggedModel, row) ?? model.baggedModel.initPrediction;
  const r = predictRidgeDays(model.ridgeModel, row);
  const raw = model.weights.gbdt * g + model.weights.bagged * b + model.weights.ridge * r;
  const predictedDays = Math.round(raw * 10) / 10;
  const p10Days = Math.max(0, Math.round((raw + model.residualP10) * 10) / 10);
  const p90Days = Math.max(predictedDays, Math.round((raw + model.residualP90) * 10) / 10);
  return { predictedDays, p10Days, p90Days };
}
