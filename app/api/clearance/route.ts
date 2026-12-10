import { NextRequest, NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import mongoose from 'mongoose';
import { connectToDatabase } from '@/lib/mongodb';
import { getAuthenticatedUser, isClearanceUserAuthenticated } from '@/lib/auth';
import ClearanceTemplate from '@/models/ClearanceTemplate';
import ClearanceVectorDoc from '@/models/ClearanceVectorDoc';
import Container from '@/models/Container';
import Shipment from '@/models/Shipment';
import WarehouseReceipt from '@/models/WarehouseReceipt';
import {
  adjustItemsToTargetUsd,
  BUILTIN_CLEARANCE_PRESETS,
  clubPackingListItems,
  generateClearanceWorkbookBuffer,
  IClearanceDocInput,
} from '@/lib/clearanceDocGenerator';
import {
  loadClearancePartyPresets,
  lookupCustomsRenameSuggestion,
  lookupPackingExpansionAndImage,
  resolveRowCostTag,
} from '@/lib/costTagLookup';
import { parseMetricNumber } from '@/lib/metricUtils';
import { parseAndEnrichUnstructuredClearanceInputs } from '@/lib/clearanceUnstructuredParser';
import { executeDualAiCompletion } from '@/lib/dualAiService';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * Receipt-Wise Warehouse History vs Loading vs Packing List Analytics:
 * For every receipt in the uploaded Packing List, checks:
 *   1. Total Received in Warehouse (WarehouseReceipt)
 *   2. Already Loaded in OTHER Containers (Shipment history)
 *   3. True Available Balance in Warehouse (Received - Already Loaded in Other Containers)
 *   4. Packing List CTN / CBM / Gross Weight vs Available Balance
 * Flags any over-loading or CTN/CBM/Weight mismatch cleanly on every item!
 */
async function reconcilePackingListWithWarehouseHistory(items: any[], currentContainerNo: string) {
  if (!Array.isArray(items) || items.length === 0) return items;
  const normKey = (v: any) => String(v || '').replace(/[^A-Z0-9]/gi, '').toUpperCase();
  const curContNorm = normKey(currentContainerNo);

  const receiptNos = Array.from(
    new Set(items.map((it) => String(it?.receipt || '').trim()).filter((r) => r.length >= 4))
  );
  if (receiptNos.length === 0) return items;

  try {
    const [whDocs, shipDocs] = await Promise.all([
      WarehouseReceipt.find({ receipt: { $in: receiptNos } })
        .select('receipt quantity volume weight english commodity')
        .allowDiskUse(true)
        .lean(),
      Shipment.find({ receipt: { $in: receiptNos } })
        .select('receipt container quantity volume weight')
        .allowDiskUse(true)
        .lean(),
    ]);

    const whByKey = new Map<string, any>();
    for (const w of whDocs as any[]) {
      const k = normKey(w.receipt);
      if (k && !whByKey.has(k)) whByKey.set(k, w);
    }

    const otherLoadedByKey = new Map<string, { ctn: number; cbm: number; wt: number }>();
    for (const s of shipDocs as any[]) {
      const k = normKey(s.receipt);
      if (!k) continue;
      // Exclude shipments already recorded for THIS container so re-uploading the same container doesn't self-subtract!
      if (curContNorm && normKey(s.container) === curContNorm) continue;
      const cur = otherLoadedByKey.get(k) || { ctn: 0, cbm: 0, wt: 0 };
      cur.ctn += Math.max(0, Number(s.quantity || 0));
      cur.cbm += Math.max(0, parseMetricNumber(s.volume));
      cur.wt += Math.max(0, parseMetricNumber(s.weight));
      otherLoadedByKey.set(k, cur);
    }

    // Aggregate Packing List totals per receipt
    const plTotalsByKey = new Map<string, { ctn: number; cbm: number; wt: number }>();
    for (const it of items) {
      const k = normKey(it?.receipt);
      if (!k) continue;
      const cur = plTotalsByKey.get(k) || { ctn: 0, cbm: 0, wt: 0 };
      cur.ctn += Math.max(0, Number(it.ctn || 0));
      cur.cbm += Math.max(0, Number(it.cbm || 0));
      cur.wt += Math.max(0, Number(it.grossWtKg || 0));
      plTotalsByKey.set(k, cur);
    }

    return items.map((it) => {
      const k = normKey(it?.receipt);
      const wh = k ? whByKey.get(k) : null;
      if (!wh) return it;
      const recCtn = Math.max(0, Math.round(Number(wh.quantity || 0)));
      const recCbm = Math.max(0, parseMetricNumber(wh.volume));
      const recWt = Math.max(0, parseMetricNumber(wh.weight));
      const prev = otherLoadedByKey.get(k) || { ctn: 0, cbm: 0, wt: 0 };
      const availCtn = Math.max(0, Math.round(recCtn - prev.ctn));
      const availCbm = Math.max(0, Math.round((recCbm - prev.cbm) * 100) / 100);
      const availWt = Math.max(0, Math.round((recWt - prev.wt) * 100) / 100);

      const pl = plTotalsByKey.get(k) || { ctn: 0, cbm: 0, wt: 0 };
      const ctnDiff = Math.round(pl.ctn - availCtn);
      const cbmDiff = Math.round((pl.cbm - availCbm) * 100) / 100;
      const wtDiff = Math.round((pl.wt - availWt) * 100) / 100;
      const hasMismatch =
        Boolean(it.hasPlVsLoadingMismatch) ||
        Math.abs(ctnDiff) > 0 ||
        (availCbm > 0 && Math.abs(cbmDiff) > 0.15) ||
        (availWt > 0 && Math.abs(wtDiff) > 10);

      return {
        ...it,
        loadingListCtn: it.loadingListCtn ?? availCtn,
        loadingListCbm: it.loadingListCbm ?? availCbm,
        loadingListWtKg: it.loadingListWtKg ?? availWt,
        plVsLoadingCtnDiff: it.plVsLoadingCtnDiff ?? ctnDiff,
        plVsLoadingCbmDiff: it.plVsLoadingCbmDiff ?? cbmDiff,
        plVsLoadingWtDiff: it.plVsLoadingWtDiff ?? wtDiff,
        hasPlVsLoadingMismatch: hasMismatch,
      };
    });
  } catch {
    return items;
  }
}

interface TrainedPlanPayloadEntry {
  stem: string;
  shortCode: string;
  containerNo: string;
  totalCtn: number;
  itemCount: number;
  shipperText: string;
  consigneeText: string;
  items: any[];
}

function loadTrainedPlanPayloads(): TrainedPlanPayloadEntry[] {
  try {
    const p = path.join(process.cwd(), 'ml_customs', 'data', 'temp_plans_doc_payloads.json');
    if (!fs.existsSync(p)) return [];
    const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
    if (!Array.isArray(raw)) return [];
    const out: TrainedPlanPayloadEntry[] = [];
    const seen = new Set<string>();
    // Prefer latest trained entry if duplicate stem
    for (let i = raw.length - 1; i >= 0; i--) {
      const entry = raw[i];
      const stem = String(entry?.stem || entry?.containerNo || '').trim();
      if (!stem || seen.has(stem) || !Array.isArray(entry?.items) || entry.items.length === 0) continue;
      seen.add(stem);
      const codeM = stem.match(/(?:USI[-_ ]?|GZ[-_ ]?)(\d{3,4})/i) || stem.match(/\b(\d{3,4})\b/);
      const shortCode = codeM ? codeM[1] : stem.slice(0, 12);
      const totalCtn = entry.items.reduce((s: number, it: any) => s + Number(it?.ctn || 0), 0);
      out.push({
        stem,
        shortCode,
        containerNo: String(entry.containerNo || stem),
        totalCtn: Math.round(totalCtn),
        itemCount: entry.items.length,
        shipperText: String(entry.shipperText || ''),
        consigneeText: String(entry.consigneeText || ''),
        items: entry.items,
      });
    }
    return out.sort((a, b) => Number(b.shortCode || 0) - Number(a.shortCode || 0));
  } catch {
    return [];
  }
}

function matchTrainedPlanPayload(query: string, list: TrainedPlanPayloadEntry[]): TrainedPlanPayloadEntry | null {
  const qClean = String(query || '').trim().toUpperCase();
  if (!qClean) return null;
  const qCompact = qClean.replace(/[^A-Z0-9]/g, '');
  const qNumM = qClean.match(/(?:USI[-_ ]?)(\d{3,4})/i) || qClean.match(/^(\d{3,4})$/);
  const qNum = qNumM ? qNumM[1] : '';

  return (
    list.find((p) => p.stem.toUpperCase() === qClean || p.containerNo.toUpperCase() === qClean) ||
    list.find((p) => qNum && p.shortCode === qNum) ||
    list.find((p) => qCompact.length >= 3 && p.stem.toUpperCase().replace(/[^A-Z0-9]/g, '').includes(qCompact)) ||
    null
  );
}

async function checkContainerDelivered(containerNo: string) {
  const clean = String(containerNo || '').trim();
  if (!clean) return { containerDoc: null as any, isDelivered: false };
  const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const regex = new RegExp(`^${escaped}$`, 'i');
  const cDoc = (await Container.findOne({ $or: [{ container: regex }, { containerNumber: regex }] })
    .select('container containerNumber blNumber shippingLine vesselName loadingDate shippedFrom shippedTo eta isDelivered status deliveryDate')
    .lean()) as any;
  const isDelivered = Boolean(
    cDoc && (cDoc.isDelivered === true || /deliver/i.test(String(cDoc.status || '')))
  );
  return { containerDoc: cDoc, isDelivered };
}

function buildClearanceVectorPayload(
  containerNo: string,
  items: any[],
  bisNumbers: string[],
  supplementalNotes: string
) {
  const semanticParts = [
    containerNo,
    ...bisNumbers,
    supplementalNotes,
    ...items.map(
      (it) =>
        `${it.mark || ''} ${it.description || ''} ${it.originalDescription || ''} ${it.chineseName || ''} ${it.material || ''} ${it.hsnCode || ''} ${it.bisRNumber || ''}`
    ),
  ]
    .join(' ')
    .trim();

  const tokenCounts: Record<string, number> = {};
  for (const tok of semanticParts.toUpperCase().split(/[^A-Z0-9\u4e00-\u9fff]+/)) {
    if (tok.length < 2) continue;
    tokenCounts[tok] = (tokenCounts[tok] || 0) + 1;
  }
  const topTokens = Object.entries(tokenCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 64);
  const maxFreq = Math.max(1, ...topTokens.map((t) => t[1]));
  const tokenWeights: Record<string, number> = {};
  for (const [k, v] of topTokens) {
    tokenWeights[k] = Number((v / maxFreq).toFixed(4));
  }

  let totalCtn = 0;
  let totalQty = 0;
  let totalNetWtKg = 0;
  let totalGrossWtKg = 0;
  let totalCbm = 0;
  let totalUsd = 0;
  const hsnSet = new Set<string>();
  const bisCount = items.filter((it) => String(it.bisRNumber || '').trim().length > 0).length;

  for (const it of items) {
    const ctn = Number(it.ctn || 0);
    const qty = Number(it.qty || 0);
    const nw = Number(it.netWtKg || 0);
    const gw = Number(it.grossWtKg || 0);
    const cbm = Number(it.cbm || 0);
    const rate = Number(it.unitPriceUsd || 0);
    totalCtn += ctn;
    totalQty += qty;
    totalNetWtKg += nw;
    totalGrossWtKg += gw;
    totalCbm += cbm;
    totalUsd += qty * rate;
    if (it.hsnCode) hsnSet.add(String(it.hsnCode).trim());
  }

  const featureVector = [
    items.length,
    Math.round(totalCtn),
    Math.round(totalQty),
    Number(totalNetWtKg.toFixed(2)),
    Number(totalGrossWtKg.toFixed(2)),
    Number(totalCbm.toFixed(3)),
    Number(totalUsd.toFixed(2)),
    hsnSet.size,
    bisNumbers.length + bisCount,
    totalCbm > 0 ? Number((totalGrossWtKg / totalCbm).toFixed(1)) : 0,
  ];

  return {
    semanticText: semanticParts.slice(0, 8000),
    tokenWeights,
    featureVector,
    totalCtn: Math.round(totalCtn),
    totalQty: Math.round(totalQty),
    totalNetWtKg: Number(totalNetWtKg.toFixed(2)),
    totalGrossWtKg: Number(totalGrossWtKg.toFixed(2)),
    totalCbm: Number(totalCbm.toFixed(3)),
    totalUsd: Number(totalUsd.toFixed(2)),
    uniqueHsnCount: hsnSet.size,
    updatedAt: new Date(),
  };
}

async function mirrorClearanceVectorToMlCollection(
  containerNo: string,
  items: any[],
  vectorData: any,
  bisNumbers: string[]
) {
  try {
    const db = mongoose.connection?.db;
    if (!db || !containerNo) return;
    await db.collection('customs_ml_vectors').updateOne(
      { recordType: 'clearance_container_vector', containerNo: containerNo.toUpperCase() },
      {
        $set: {
          recordType: 'clearance_container_vector',
          containerNo: containerNo.toUpperCase(),
          bisNumbers,
          itemCount: items.length,
          semanticText: vectorData.semanticText,
          tokenWeights: vectorData.tokenWeights,
          featureVector: vectorData.featureVector,
          totals: {
            totalCtn: vectorData.totalCtn,
            totalCbm: vectorData.totalCbm,
            totalGrossWtKg: vectorData.totalGrossWtKg,
            totalUsd: vectorData.totalUsd,
          },
          updatedAt: new Date(),
        },
      },
      { upsert: true }
    );
  } catch {
    // Non-fatal mirror
  }
}

export async function GET(req: NextRequest) {
  if (!isClearanceUserAuthenticated(req)) {
    return NextResponse.json({ error: 'Unauthorized. Clearance User access required.' }, { status: 401 });
  }

  try {
    await connectToDatabase();
    const { searchParams } = new URL(req.url);
    const containerParam = searchParams.get('container')?.trim();
    const receiptSearch = searchParams.get('search')?.trim();

    if (containerParam) {
      const cleanC = containerParam.toUpperCase();
      const escaped = containerParam.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex = new RegExp(`^${escaped}$`, 'i');
      const [{ containerDoc: cDoc, isDelivered }, existingVecDoc, shList] = await Promise.all([
        checkContainerDelivered(containerParam),
        ClearanceVectorDoc.findOne({ containerNo: cleanC }).lean() as Promise<any>,
        Shipment.find({ $or: [{ container: regex }, { containerNumber: regex }] })
          .select('receipt mainMarka subMarka english chinese commodity quantity weight volume clearanceRiskPct bisRequired costTag costTagDetails partyProfileTag partyProfileDetails aiClearanceDetails')
          .sort({ receipt: 1 })
          .lean() as Promise<any[]>,
      ]);

      const dbGeneratedItems = shList.map((s, idx) => {
        const ctn = parseInt(String(s.quantity || '1'), 10) || 1;
        const gw = parseMetricNumber(s.weight) || ctn * 16;
        const nw = Number((gw * 0.91).toFixed(2));
        const cbm = parseMetricNumber(s.volume) || Number((ctn * 0.08).toFixed(3));
        const tags = resolveRowCostTag({
          receipt: s.receipt,
          commodity: s.english || s.commodity || '',
          existingCostTag: s.costTag,
          existingCostTagDetails: s.costTagDetails,
          existingPartyProfileTag: s.partyProfileTag,
          existingPartyProfileDetails: s.partyProfileDetails,
          hsnCode: s.aiClearanceDetails?.hsnCode,
        });
        const rawOrig = s.english || s.commodity || 'GENERAL MERCHANDISE';
        const mlSug = lookupCustomsRenameSuggestion(rawOrig);
        const expImg = lookupPackingExpansionAndImage(rawOrig);
        const sub0 = expImg.rule?.subItems?.[0];
        const qtyPerCtnVal = Number(sub0?.qtyPerCtn || 0) > 1 ? Number(sub0.qtyPerCtn) : 1;
        const unitRaw = String(mlSug?.uqc || expImg.rule?.commonUnit || 'PCS').toUpperCase();
        const uqcVal = unitRaw.includes('UNIT') || unitRaw.includes('(PCS/') ? 'PCS' : unitRaw;
        const qtyTotal = qtyPerCtnVal > 1 ? ctn * qtyPerCtnVal : ctn;
        const learnedPrice = Number(expImg.rule?.medianUnitPriceUsd || 0);
        return {
          sno: idx + 1,
          receipt: s.receipt || '',
          mark: s.mainMarka || s.subMarka || '',
          originalDescription: rawOrig,
          description: rawOrig,
          chineseName: s.chinese || '',
          material: expImg.rule?.typicalMaterial && !/MATERIAL/i.test(expImg.rule.typicalMaterial) ? expImg.rule.typicalMaterial : '',
          modelNo: sub0?.modelNo && !/MODEL\s*NO/i.test(sub0.modelNo) ? sub0.modelNo : '',
          useFor: expImg.rule?.typicalUseFor && !/USE\s*FOR/i.test(expImg.rule.typicalUseFor) ? expImg.rule.typicalUseFor : '',
          cargoType: s.type || 'normal',
          suggestedCustomsName: mlSug?.suggestedCustomsName || '',
          suggestedSplitParts: mlSug?.splitParts || [],
          suggestedSubItems: (expImg.rule?.subItems || []).filter((x: any) => !/^(DESCRIPTION|MODEL NO)/i.test(String(x?.englishName || ''))),
          splitLabel: '',
          hsnCode: tags.costTagDetails?.hsnCode || mlSug?.hsnCode || s.aiClearanceDetails?.hsnCode || '',
          uqc: uqcVal,
          ctn,
          qtyPerCtn: qtyPerCtnVal,
          qty: qtyTotal,
          netWtKg: nw,
          grossWtKg: gw,
          cbm,
          unitPriceUsd: learnedPrice > 0 ? learnedPrice : Math.max(0.45, Math.min(8.5, Number(((gw * 2.1) / Math.max(1, qtyTotal)).toFixed(2)))),
          bisRNumber: mlSug?.bisRNumber || '',
          imageDataUrl: expImg.imageDataUrl || '',
          costTag: tags.costTag,
          costTagDetails: tags.costTagDetails,
          partyProfileTag: tags.partyProfileTag,
          partyProfileDetails: tags.partyProfileDetails,
        };
      });

      const hasSavedVectorItems = Array.isArray(existingVecDoc?.items) && existingVecDoc.items.length > 0;
      const trainedPayloads = loadTrainedPlanPayloads();
      const matchedTrained = matchTrainedPlanPayload(containerParam, trainedPayloads);

      let items = dbGeneratedItems;
      let trainedHeaderPatch: any = null;
      if (hasSavedVectorItems) {
        items = existingVecDoc.items;
      } else if (matchedTrained && (matchedTrained.items.length >= dbGeneratedItems.length || dbGeneratedItems.length === 0)) {
        items = matchedTrained.items.map((it: any, idx: number) => ({
          ...it,
          sno: idx + 1,
          hsnCode: it.hsnCode || '99999999',
          uqc: it.uqc === 'KGS' || it.uqc === 'DOZ' ? it.uqc : 'PCS',
          qtyPerCtn: Number(it.qtyPerCtn || 1),
          qty: Number(it.qty || it.ctn || 1),
          ctn: Number(it.ctn || 1),
          netWtKg: Number(it.netWtKg || 0),
          grossWtKg: Number(it.grossWtKg || 0),
          cbm: Number(it.cbm || 0),
          unitPriceUsd: Number(it.unitPriceUsd || 1),
          bisRNumber: it.bisRNumber || '',
        }));
        trainedHeaderPatch = {
          exporterText: matchedTrained.shipperText || '',
          consigneeText: matchedTrained.consigneeText || '',
          stem: matchedTrained.stem,
          shortCode: matchedTrained.shortCode,
        };
      }

      const clubbedItems = clubPackingListItems(items, true);

      return NextResponse.json({
        success: true,
        container: cDoc || { container: matchedTrained?.shortCode ? `USI-${matchedTrained.shortCode}` : containerParam },
        isDelivered,
        vectorDoc: existingVecDoc || null,
        trainedPlanMatch: trainedHeaderPatch,
        items: clubbedItems,
      });
    }

    if (receiptSearch) {
      const escaped = receiptSearch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex = new RegExp(escaped, 'i');
      const whDocs = await WarehouseReceipt.find({
        $or: [{ receipt: regex }, { mainMarka: regex }, { subMarka: regex }, { english: regex }, { commodity: regex }],
      })
        .select('receipt mainMarka subMarka english commodity quantity weight volume remainingQuantity status costTag costTagDetails partyProfileTag partyProfileDetails')
        .limit(40)
        .lean() as any[];

      const items = whDocs.map((w, idx) => {
        const ctn = Number(w.remainingQuantity || w.quantity || 1);
        const gw = parseMetricNumber(w.weight) || ctn * 16;
        const tags = resolveRowCostTag({
          receipt: w.receipt,
          commodity: w.english || w.commodity || '',
          existingCostTag: w.costTag,
          existingCostTagDetails: w.costTagDetails,
          existingPartyProfileTag: w.partyProfileTag,
          existingPartyProfileDetails: w.partyProfileDetails,
        });
        const rawOrig = w.english || w.commodity || 'GENERAL MERCHANDISE';
        const mlSug = lookupCustomsRenameSuggestion(rawOrig);
        const expImg = lookupPackingExpansionAndImage(rawOrig);
        const sub0 = expImg.rule?.subItems?.[0];
        const qtyPerCtnVal = Number(sub0?.qtyPerCtn || 0) > 1 ? Number(sub0.qtyPerCtn) : 1;
        const unitRaw = String(mlSug?.uqc || expImg.rule?.commonUnit || 'PCS').toUpperCase();
        const uqcVal = unitRaw.includes('UNIT') || unitRaw.includes('(PCS/') ? 'PCS' : unitRaw;
        const qtyTotal = qtyPerCtnVal > 1 ? ctn * qtyPerCtnVal : ctn;
        const learnedPrice = Number(expImg.rule?.medianUnitPriceUsd || 0);
        return {
          sno: idx + 1,
          receipt: w.receipt,
          mark: w.mainMarka || w.subMarka || '',
          originalDescription: rawOrig,
          description: rawOrig,
          chineseName: w.chinese || '',
          material: expImg.rule?.typicalMaterial && !/MATERIAL/i.test(expImg.rule.typicalMaterial) ? expImg.rule.typicalMaterial : '',
          modelNo: sub0?.modelNo && !/MODEL\s*NO/i.test(sub0.modelNo) ? sub0.modelNo : '',
          useFor: expImg.rule?.typicalUseFor && !/USE\s*FOR/i.test(expImg.rule.typicalUseFor) ? expImg.rule.typicalUseFor : '',
          cargoType: w.type || 'normal',
          suggestedCustomsName: mlSug?.suggestedCustomsName || '',
          suggestedSplitParts: mlSug?.splitParts || [],
          suggestedSubItems: (expImg.rule?.subItems || []).filter((x: any) => !/^(DESCRIPTION|MODEL NO)/i.test(String(x?.englishName || ''))),
          splitLabel: '',
          hsnCode: tags.costTagDetails?.hsnCode || mlSug?.hsnCode || '',
          uqc: uqcVal,
          ctn,
          qtyPerCtn: qtyPerCtnVal,
          qty: qtyTotal,
          netWtKg: Number((gw * 0.91).toFixed(2)),
          grossWtKg: gw,
          cbm: parseMetricNumber(w.volume) || Number((ctn * 0.08).toFixed(3)),
          unitPriceUsd: learnedPrice > 0 ? learnedPrice : Math.max(0.45, Math.min(8.5, Number(((gw * 2.1) / Math.max(1, qtyTotal)).toFixed(2)))),
          bisRNumber: mlSug?.bisRNumber || '',
          imageDataUrl: expImg.imageDataUrl || '',
          costTag: tags.costTag,
          costTagDetails: tags.costTagDetails,
          partyProfileTag: tags.partyProfileTag,
          partyProfileDetails: tags.partyProfileDetails,
        };
      });

      return NextResponse.json({ success: true, items });
    }

    const [savedTemplates, recentContainers, savedVectorDocs] = await Promise.all([
      ClearanceTemplate.find({}).sort({ updatedAt: -1 }).lean(),
      Container.find({})
        .sort({ loadingDate: -1, createdAt: -1 })
        .limit(40)
        .select('container containerNumber blNumber shippingLine vesselName loadingDate shipmentCount status isDelivered deliveryDate')
        .lean(),
      ClearanceVectorDoc.find({})
        .sort({ updatedAt: -1 })
        .limit(40)
        .select('containerNo status isDelivered revisionCount bisNumbers vectorData.totalCtn vectorData.totalCbm vectorData.totalUsd updatedAt')
        .lean(),
    ]);

    const partyPresets = loadClearancePartyPresets();
    const trainedPlanContainers = loadTrainedPlanPayloads().map((p) => ({
      stem: p.stem,
      shortCode: p.shortCode,
      containerNo: p.containerNo,
      totalCtn: p.totalCtn,
      itemCount: p.itemCount,
    }));

    return NextResponse.json({
      success: true,
      builtinPresets: BUILTIN_CLEARANCE_PRESETS,
      shipperOptions: partyPresets.shippers,
      consigneeOptions: partyPresets.consignees,
      portsOfDischarge: partyPresets.portsOfDischarge,
      finalDestinations: partyPresets.finalDestinations,
      savedTemplates,
      recentContainers,
      savedVectorDocs,
      trainedPlanContainers,
    });
  } catch (err: any) {
    console.error('[Clearance GET Error]:', err);
    return NextResponse.json({ error: err?.message || 'Failed to load clearance workspace' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  if (!isClearanceUserAuthenticated(req)) {
    return NextResponse.json({ error: 'Unauthorized. Clearance User access required.' }, { status: 401 });
  }

  try {
    await connectToDatabase();
    const user = getAuthenticatedUser(req);
    const contentType = req.headers.get('content-type') || '';

    // Multipart upload: Unstructured China Supplier PL/Images/PDF/Excel + Container # (ZERO Blocking)
    if (contentType.includes('multipart/form-data')) {
      const formData = await req.formData();
      const action = String(formData.get('action') || 'process_unstructured');
      if (action === 'process_unstructured') {
        const containerNoInput = String(formData.get('containerNo') || '').trim().toUpperCase();
        const docRole = (String(formData.get('docRole') || 'chinese_excel').trim() as
          | 'chinese_excel'
          | 'india_clearance_pdf'
          | 'bis_doc'
          | 'supplemental');
        const bisInput = String(formData.get('bisNumbers') || '').trim();
        const supplementalNotes = String(formData.get('supplementalNotes') || '').trim();
        const saveToVector = String(formData.get('saveToVector') || 'true') === 'true';

        if (containerNoInput) {
          const { isDelivered } = await checkContainerDelivered(containerNoInput);
          if (isDelivered) {
            return NextResponse.json(
              { error: `Container ${containerNoInput} is DELIVERED — editing and uploading documents is locked permanently.` },
              { status: 403 }
            );
          }
        }

        const pastedText = String(formData.get('pastedText') || '');
        const uploadedFiles: Array<{ name: string; buffer: Buffer; mime: string }> = [];
        for (const entry of formData.getAll('files')) {
          if (entry && typeof (entry as any).arrayBuffer === 'function') {
            const f = entry as File;
            const ab = await f.arrayBuffer();
            uploadedFiles.push({
              name: f.name || 'upload.bin',
              buffer: Buffer.from(ab),
              mime: f.type || 'application/octet-stream',
            });
          }
        }
        const parsedRes = await parseAndEnrichUnstructuredClearanceInputs({
          files: uploadedFiles,
          pastedText: [pastedText, supplementalNotes, bisInput].filter(Boolean).join('\n'),
          containerNo: containerNoInput,
        });
        if (Array.isArray(parsedRes.items) && parsedRes.items.length > 0) {
          parsedRes.items = await reconcilePackingListWithWarehouseHistory(parsedRes.items, containerNoInput);
        }

        const regexBis = Array.from(
          new Set(
            `${bisInput} ${supplementalNotes} ${pastedText}`
              .toUpperCase()
              .match(/R-\d{6,10}/g) || []
          )
        );
        const manualBis = bisInput
          .split(/[\s,;]+/)
          .map((s) => s.trim().toUpperCase())
          .filter((s) => s.length >= 4);
        const mergedBis = Array.from(new Set([...regexBis, ...manualBis]));

        if (mergedBis.length > 0 && Array.isArray(parsedRes.items)) {
          parsedRes.items = parsedRes.items.map((it: any, idx: number) => ({
            ...it,
            bisRNumber: it.bisRNumber || (idx === 0 || /LED|LIGHT|CAMERA|ELECTRONIC|TOY/i.test(it.description || '') ? mergedBis[0] : ''),
          }));
        }

        let vectorDoc = null;
        if (saveToVector && containerNoInput) {
          const existing = (await ClearanceVectorDoc.findOne({ containerNo: containerNoInput }).lean()) as any;
          const replaceItems = String(formData.get('replaceExisting') || '') === 'true';
          const combinedItems = clubPackingListItems(
            (replaceItems ? parsedRes.items : [...(existing?.items || []), ...(parsedRes.items || [])]).map(
              (r: any, idx: number) => ({ ...r, sno: idx + 1 })
            ),
            true
          );
          const allBis = Array.from(new Set([...(existing?.bisNumbers || []), ...mergedBis]));
          const combinedNotes = [existing?.supplementalNotes, supplementalNotes].filter(Boolean).join('\n').trim();
          const newDocs = uploadedFiles.map((f) => ({
            fileName: f.name,
            docRole,
            uploadedAt: new Date(),
            uploadedBy: user?.username || 'clearance_user',
            itemCount: parsedRes.items?.length || 0,
            summary: `${(parsedRes.formatsDetected || []).join(', ')} (${parsedRes.items?.length || 0} rows)`,
          }));
          const allSourceDocs = [...(existing?.sourceDocuments || []), ...newDocs];
          const vectorData = buildClearanceVectorPayload(containerNoInput, combinedItems, allBis, combinedNotes);

          vectorDoc = await ClearanceVectorDoc.findOneAndUpdate(
            { containerNo: containerNoInput },
            {
              $set: {
                containerNo: containerNoInput,
                isDelivered: false,
                bisNumbers: allBis,
                supplementalNotes: combinedNotes,
                sourceDocuments: allSourceDocs,
                items: combinedItems,
                vectorData,
                updatedBy: user?.username || 'clearance_user',
                revisionCount: Number(existing?.revisionCount || 0) + 1,
              },
            },
            { upsert: true, new: true }
          ).lean();

          await mirrorClearanceVectorToMlCollection(containerNoInput, combinedItems, vectorData, allBis);
        }

        return NextResponse.json({
          success: true,
          containerNo: containerNoInput,
          bisNumbers: mergedBis,
          vectorDoc,
          ...parsedRes,
        });
      }
    }

    const body = await req.json();
    const action = body?.action;

    if (action === 'process_unstructured_client_sheets') {
      const containerNoInput = String(body.containerNo || '').trim().toUpperCase();
      const docRole = String(body.docRole || 'CHINA_EXCEL_PL');
      const bisInput = String(body.bisNumbers || '');
      const supplementalNotes = String(body.supplementalNotes || '');
      const pastedText = String(body.pastedText || '');
      const saveToVector = body.saveToVector !== false;
      const replaceItems = Boolean(body.replaceExisting);
      const preParsedWorkbooks = Array.isArray(body.preParsedWorkbooks) ? body.preParsedWorkbooks : [];

      if (containerNoInput && saveToVector) {
        const existingLocked = (await ClearanceVectorDoc.findOne({ containerNo: containerNoInput })
          .select('isDelivered')
          .lean()) as any;
        if (existingLocked?.isDelivered) {
          return NextResponse.json(
            { error: `Container ${containerNoInput} is marked DELIVERED. Editing or uploading new clearance files is locked.` },
            { status: 403 }
          );
        }
      }

      const parsedRes = await parseAndEnrichUnstructuredClearanceInputs({
        files: [],
        preParsedWorkbooks,
        pastedText: [pastedText, supplementalNotes, bisInput].filter(Boolean).join('\n'),
        containerNo: containerNoInput,
      });
      if (Array.isArray(parsedRes.items) && parsedRes.items.length > 0) {
        parsedRes.items = await reconcilePackingListWithWarehouseHistory(parsedRes.items, containerNoInput);
      }

      const regexBis = Array.from(
        new Set(
          `${bisInput} ${supplementalNotes} ${pastedText}`
            .toUpperCase()
            .match(/R-\d{6,10}/g) || []
        )
      );
      const manualBis = bisInput
        .split(/[\s,;]+/)
        .map((s) => s.trim().toUpperCase())
        .filter((s) => s.length >= 4);
      const mergedBis = Array.from(new Set([...regexBis, ...manualBis]));

      if (mergedBis.length > 0 && Array.isArray(parsedRes.items)) {
        parsedRes.items = parsedRes.items.map((it: any, idx: number) => ({
          ...it,
          bisRNumber: it.bisRNumber || (idx === 0 || /LED|LIGHT|CAMERA|ELECTRONIC|TOY/i.test(it.description || '') ? mergedBis[0] : ''),
        }));
      }

      let vectorDoc = null;
      if (saveToVector && containerNoInput) {
        const existing = (await ClearanceVectorDoc.findOne({ containerNo: containerNoInput }).lean()) as any;
        const combinedItems = clubPackingListItems(
          (replaceItems ? parsedRes.items : [...(existing?.items || []), ...(parsedRes.items || [])]).map(
            (r: any, idx: number) => ({ ...r, sno: idx + 1 })
          ),
          true
        );
        const allBis = Array.from(new Set([...(existing?.bisNumbers || []), ...mergedBis]));
        const combinedNotes = [existing?.supplementalNotes, supplementalNotes].filter(Boolean).join('\n').trim();
        const newDocs = preParsedWorkbooks.map((wb: any) => ({
          fileName: String(wb.fileName || 'Excel Upload'),
          docRole,
          uploadedAt: new Date(),
          uploadedBy: user?.username || 'clearance_user',
          itemCount: parsedRes.items?.length || 0,
          summary: `XLSX_CLIENT (${parsedRes.items?.length || 0} rows, ${wb.extractedImagesCount || 0} images)`,
        }));
        const allSourceDocs = [...(existing?.sourceDocuments || []), ...newDocs];
        const vectorData = buildClearanceVectorPayload(containerNoInput, combinedItems, allBis, combinedNotes);

        vectorDoc = await ClearanceVectorDoc.findOneAndUpdate(
          { containerNo: containerNoInput },
          {
            $set: {
              containerNo: containerNoInput,
              isDelivered: false,
              bisNumbers: allBis,
              supplementalNotes: combinedNotes,
              sourceDocuments: allSourceDocs,
              items: combinedItems,
              vectorData,
              updatedBy: user?.username || 'clearance_user',
              revisionCount: Number(existing?.revisionCount || 0) + 1,
            },
          },
          { upsert: true, new: true }
        ).lean();

        await mirrorClearanceVectorToMlCollection(containerNoInput, combinedItems, vectorData, allBis);
      }

      return NextResponse.json({
        success: true,
        containerNo: containerNoInput,
        bisNumbers: mergedBis,
        vectorDoc,
        ...parsedRes,
      });
    }

    if (action === 'save_template') {
      const key = String(body.templateKey || '').trim().toUpperCase() || `TPL_${Date.now()}`;
      const doc = await ClearanceTemplate.findOneAndUpdate(
        { templateKey: key },
        {
          $set: {
            templateKey: key,
            label: String(body.label || key).trim(),
            formatId: body.formatId || 'STANDARD_3SHEET_PL_CI',
            exporterText: String(body.exporterText || ''),
            consigneeText: String(body.consigneeText || ''),
            portOfDischarge: String(body.portOfDischarge || 'MUNDRA, INDIA'),
            finalDestination: String(body.finalDestination || 'KATHUWAS, RJ (CIF)'),
            paymentTerms: String(body.paymentTerms || 'AT SIGHT'),
            preCarriageBy: String(body.preCarriageBy || 'BY SEA'),
            currencyLabel: String(body.currencyLabel || 'IN $ (USD)'),
            stampTitle: String(body.stampTitle || 'AUTHORIZED EXPORT STAMP'),
            stampSubtitle: String(body.stampSubtitle || 'SIGNED & SEALED'),
            stampColorHex: String(body.stampColorHex || '#C81E1E'),
            createdBy: user.username,
          },
        },
        { upsert: true, new: true }
      ).lean();

      return NextResponse.json({ success: true, template: doc });
    }

    if (action === 'save_and_run_ml_ai') {
      const containerNo = String(body.containerNo || '').trim().toUpperCase();
      if (!containerNo) {
        return NextResponse.json({ error: 'Container Number is required to save Packing List & Invoice to Vector DB.' }, { status: 400 });
      }
      const { isDelivered } = await checkContainerDelivered(containerNo);
      if (isDelivered) {
        return NextResponse.json(
          { error: `Container ${containerNo} is DELIVERED — editing & re-submission are locked permanently.` },
          { status: 403 }
        );
      }

      const existing = (await ClearanceVectorDoc.findOne({ containerNo }).lean()) as any;
      let items: any[] = Array.isArray(body.items) ? body.items : existing?.items || [];
      const bisNumbers: string[] = Array.isArray(body.bisNumbers)
        ? body.bisNumbers.map((s: any) => String(s || '').trim().toUpperCase()).filter(Boolean)
        : existing?.bisNumbers || [];
      const supplementalNotes = String(body.supplementalNotes ?? existing?.supplementalNotes ?? '').trim();

      if (body.runMlAi) {
        items = items.map((it: any, idx: number) => {
          const orig = String(it.originalDescription || it.description || 'GENERAL MERCHANDISE').trim();
          const curDesc = String(it.description || orig).trim();
          const cnName = String(it.chineseName || '').trim();
          const mlSug =
            lookupCustomsRenameSuggestion(curDesc) ||
            lookupCustomsRenameSuggestion(orig) ||
            (cnName ? lookupCustomsRenameSuggestion(cnName) : null);
          const expImg =
            lookupPackingExpansionAndImage(curDesc) ||
            lookupPackingExpansionAndImage(orig) ||
            (cnName ? lookupPackingExpansionAndImage(cnName) : { rule: null, imageDataUrl: '' });
          const costTag = resolveRowCostTag({ receipt: it.receipt, commodity: curDesc || cnName, hsnCode: it.hsnCode });
          const nextDesc =
            it.description && !/[\u4e00-\u9fff]/.test(curDesc)
              ? curDesc
              : mlSug?.suggestedCustomsName || expImg.rule?.subItems?.[0]?.englishName || curDesc;
          const nextHsn = it.hsnCode || costTag.costTagDetails?.hsnCode || mlSug?.hsnCode || '';
          const bcd = costTag.costTagDetails?.bcdRate ?? (nextHsn.startsWith('94') ? 20 : nextHsn.startsWith('73') || nextHsn.startsWith('84') ? 10 : 15);
          const igst = costTag.costTagDetails?.igstRate ?? 18;
          const autoRemark =
            orig.toUpperCase() !== nextDesc.toUpperCase()
              ? `[SYSTEM] Discrepancy vs Orig: "${orig}" -> "${nextDesc}" | Reason: India Customs clarity | Impact: HSN ${nextHsn || 'Auto'}, BCD ${bcd}% + SWS 10% + IGST ${igst}%`
              : `[SYSTEM] Matched Orig Doc | HSN: ${nextHsn || 'Auto'} | Impact: BCD ${bcd}% + SWS 10% + IGST ${igst}%`;
          return {
            ...it,
            sno: idx + 1,
            originalDescription: orig,
            suggestedCustomsName: mlSug?.suggestedCustomsName || it.suggestedCustomsName || '',
            suggestedSplitParts: mlSug?.splitParts || it.suggestedSplitParts || [],
            suggestedSubItems: expImg.rule?.subItems || it.suggestedSubItems || [],
            description: nextDesc,
            hsnCode: nextHsn,
            uqc: it.uqc === 'KGS' || it.uqc === 'DOZ' ? it.uqc : (mlSug?.uqc === 'KGS' || mlSug?.uqc === 'DOZ' ? mlSug.uqc : 'PCS'),
            material: it.material || expImg.rule?.typicalMaterial || '',
            modelNo: it.modelNo || expImg.rule?.subItems?.[0]?.modelNo || '',
            useFor: it.useFor || expImg.rule?.typicalUseFor || '',
            bisRNumber: it.bisRNumber || mlSug?.bisRNumber || bisNumbers[0] || '',
            systemRemarks: String(it.systemRemarks || '').trim() || autoRemark,
            humanRemarks: String(it.humanRemarks || '').trim(),
            unitPriceUsd:
              Number(it.unitPriceUsd || 0) > 0
                ? Number(it.unitPriceUsd)
                : Number(expImg.rule?.medianUnitPriceUsd || 1.15),
          };
        });
      }

      // Auto-club repeating items sharing Mark + Customs Name + HSN + Unit (preserving explicit manual splits)
      items = clubPackingListItems(items, true);

      // Apply Target Shipment USD Total Amount adjustment if requested
      const targetTotalUsd = Number(body.targetTotalUsd ?? body.header?.targetTotalUsd ?? 0);
      if (Number.isFinite(targetTotalUsd) && targetTotalUsd > 0) {
        items = adjustItemsToTargetUsd(items, targetTotalUsd);
      }

      // Learn from Clearance Operator Edits (stores original -> edited Customs name, HSN, UQC & rate in customs_ml_vectors)
      try {
        const learnDb = mongoose.connection?.db;
        const editedRows = items.filter((it: any) => it.originalDescription || it.description);
        if (learnDb && editedRows.length > 0) {
          await learnDb.collection('customs_ml_vectors').insertOne({
            recordType: 'clearance_human_edit_learning',
            containerNo,
            editedAt: new Date(),
            editedBy: user?.username || 'clearance_user',
            itemCount: editedRows.length,
            samples: editedRows.slice(0, 60).map((it: any) => ({
              orig: it.originalDescription || it.description,
              customsName: it.description,
              hsnCode: it.hsnCode || '',
              uqc: it.uqc || 'PCS',
              unitPriceUsd: Number(it.unitPriceUsd || 0),
              remarks: it.systemRemarks || '',
              humanRemarks: it.humanRemarks || '',
            })),
          });
        }
      } catch {
        // non-fatal ML edit capture
      }

      let aiSummary = existing?.aiSummary || '';
      if (body.runMlAi && items.length > 0) {
        const aiRes = await Promise.race([
          executeDualAiCompletion({
            systemPrompt:
              'You are a Senior India Customs Packing List & Commercial Invoice Reviewer. Summarize container BIS compliance, detailed description completeness, HSN alignment, and invoice value checks in 3 concise bullet points.',
            userPrompt: `Container: ${containerNo}\nBIS Numbers: ${bisNumbers.join(', ') || 'None'}\nNotes: ${supplementalNotes || 'None'}\nItems (${items.length}): ${items
              .slice(0, 15)
              .map((i) => `${i.description} [HSN ${i.hsnCode || '-'}, ${i.ctn} CTN, ${i.grossWtKg}kg, $${i.unitPriceUsd}, BIS:${i.bisRNumber || '-'}]`)
              .join(' | ')}`,
            temperature: 0.2,
            maxTokens: 280,
            actionContext: 'clearance_pl_ci_review',
          }).catch(() => ({ text: '', provider: 'none' as const })),
          new Promise<{ text: string; provider: string }>((r) => setTimeout(() => r({ text: '', provider: 'timeout' }), 3200)),
        ]);
        if (aiRes.text) {
          aiSummary = aiRes.text;
        } else {
          aiSummary = `• Vectorized ${items.length} PL/CI line(s) for ${containerNo} (${bisNumbers.length} BIS ref).\n• ML customs HSN/UQC/pricing & expanded item descriptions applied.\n• Ready for live Excel-grid review, edits, and final export (editable anytime until delivery).`;
        }
      }

      const vectorData = buildClearanceVectorPayload(containerNo, items, bisNumbers, supplementalNotes);
      const isFinalize = Boolean(body.finalize);
      const nextStatus: 'Draft' | 'Finalized' = isFinalize ? 'Finalized' : 'Draft';
      const updated = await ClearanceVectorDoc.findOneAndUpdate(
        { containerNo },
        {
          $set: {
            containerNo,
            status: nextStatus,
            isDelivered: false,
            header: body.header || existing?.header || {},
            bisNumbers,
            supplementalNotes,
            items,
            vectorData,
            aiSummary,
            revisionCount: Number(existing?.revisionCount || 0) + 1,
            updatedBy: user?.username || 'clearance_user',
            ...(isFinalize ? { finalizedAt: new Date(), finalizedBy: user?.username || 'clearance_user' } : {}),
          },
        },
        { upsert: true, new: true }
      ).lean();

      await mirrorClearanceVectorToMlCollection(containerNo, items, vectorData, bisNumbers);

      return NextResponse.json({
        success: true,
        vectorDoc: updated,
        items,
        aiSummary,
        message: isFinalize
          ? `Container ${containerNo} Finalized & saved to Vector DB (Rev #${(updated as any)?.revisionCount}). Still editable until Container is marked Delivered.`
          : `Saved Container ${containerNo} into Vector DB (Rev #${(updated as any)?.revisionCount}) with ML/AI PL & Invoice preview ready.`,
      });
    }

    if (action === 'generate_xlsx') {
      const payload: IClearanceDocInput = {
        formatId: body.formatId || 'STANDARD_3SHEET_PL_CI',
        invoiceNo: String(body.invoiceNo || `USI-${Date.now().toString().slice(-6)}`),
        invoiceDate: String(body.invoiceDate || new Date().toISOString().slice(0, 10)),
        containerNo: String(body.containerNo || ''),
        blNo: String(body.blNo || ''),
        vessel: String(body.vessel || ''),
        exporterText: String(body.exporterText || BUILTIN_CLEARANCE_PRESETS[0].exporterText),
        consigneeText: String(body.consigneeText || BUILTIN_CLEARANCE_PRESETS[0].consigneeText),
        portOfDischarge: String(body.portOfDischarge || 'MUNDRA, INDIA'),
        finalDestination: String(body.finalDestination || 'KATHUWAS, RJ (CIF)'),
        paymentTerms: String(body.paymentTerms || 'AT SIGHT'),
        preCarriageBy: String(body.preCarriageBy || 'BY SEA'),
        currencyLabel: String(body.currencyLabel || 'IN $ (USD)'),
        exchangeRate: Number(body.exchangeRate || 95.9),
        autoStamp: body.autoStamp !== false,
        withImages: Boolean(body.withImages),
        includeReceiptMappingSheet: body.includeReceiptMappingSheet !== false,
        stampTitle: String(body.stampTitle || 'AUTHORIZED EXPORT STAMP'),
        stampSubtitle: String(body.stampSubtitle || 'SIGNED & SEALED'),
        stampColorHex: String(body.stampColorHex || '#C81E1E'),
        customColumns: Array.isArray(body.customColumns) ? body.customColumns : [],
        items:
          Number(body.targetTotalUsd || 0) > 0
            ? adjustItemsToTargetUsd(Array.isArray(body.items) ? body.items : [], Number(body.targetTotalUsd))
            : Array.isArray(body.items)
              ? body.items
              : [],
      };

      if (payload.items.length === 0) {
        return NextResponse.json({ error: 'At least 1 item is required to generate Packing List & Invoice.' }, { status: 400 });
      }

      const buf = await generateClearanceWorkbookBuffer(payload);
      const safeInv = payload.invoiceNo.replace(/[^a-zA-Z0-9._-]/g, '_');
      const imgSuffix = payload.withImages ? '_WITH_IMAGE' : '_NORMAL';
      return new NextResponse(buf as any, {
        status: 200,
        headers: {
          'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': `attachment; filename="PL_CI_${safeInv}${imgSuffix}.xlsx"`,
        },
      });
    }

    return NextResponse.json({ error: 'Unsupported clearance action' }, { status: 400 });
  } catch (err: any) {
    console.error('[Clearance POST Error]:', err);
    return NextResponse.json({ error: err?.message || 'Failed clearance operation' }, { status: 500 });
  }
}
