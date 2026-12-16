import { NextRequest, NextResponse } from 'next/server';
import axios from 'axios';
import { connectToDatabase } from '@/lib/mongodb';
import {
  getAuthenticatedUser,
  isSalesPersonOrHeadAuthenticated,
  isAdminAuthenticated,
} from '@/lib/auth';
import WarehouseReceipt from '@/models/WarehouseReceipt';
import Shipment from '@/models/Shipment';
import LoadingPlanModelState from '@/models/LoadingPlanModelState';
import { inferHsnByItemName, getHsnTaxProfile, MASTER_HSN_CATALOG } from '@/lib/hsnCatalog';
import { evaluateItemCustomsRisk } from '@/lib/customsRulesEngine';
import {
  buildSimpleEnglishClearanceRemark,
  loadRemarkComputationContext,
} from '@/lib/salesClearanceRemarkEngine';
import { MlMetaOrchestratorState } from '@/lib/mlMetaOrchestrator';
import { executeDualAiCompletion } from '@/lib/dualAiService';
import {
  computeAsOnTodayCostEstimates,
  getAsOnTodayCostContext,
} from '@/lib/salesRateCostMlModel';
import { evaluateMlAccessControlAsync } from '@/lib/mlAccessControlFirewall';
import { computePublicItemRateEstimate, parseQuotedSamplesForHistory } from '@/lib/publicRateEstimator';
import { TradeNewsModel } from '@/lib/tradeNewsService';
import Container from '@/models/Container';
import ApiUsageLog from '@/models/ApiUsageLog';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

async function runGeminiOnlineSearch(itemSubject: string, effectiveHsn: string): Promise<{
  summary: string;
  sources: Array<{ title: string; uri: string }>;
  searchedOnline: boolean;
}> {
  try {
    const geminiKey =
      process.env.GEMINI_API_KEY ||
      (typeof window === 'undefined' ? (await import('@/lib/config')).CONFIG.GEMINI_API_KEY : '');
    if (!geminiKey) {
      return { summary: '', sources: [], searchedOnline: false };
    }

    const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${geminiKey.trim()}`;
    const resp = await axios.post(
      url,
      {
        contents: [
          {
            parts: [
              {
                text: `Perform an online search for today's India import customs tariff (BCD/SWS/IGST), active BIS QCO orders, China export duty or VAT rebate policy, and China-to-India freight trends for item: "${itemSubject}" (candidate HSN ${effectiveHsn}). Summarize in 3 short factual bullets with dates if applicable.`,
              },
            ],
          },
        ],
        tools: [{ googleSearch: {} }],
        generationConfig: { temperature: 0.1, maxOutputTokens: 450 },
      },
      { headers: { 'Content-Type': 'application/json' }, timeout: 5500 }
    );

    const cand = resp.data?.candidates?.[0];
    const summary = String(cand?.content?.parts?.[0]?.text || '').trim();
    const rawChunks: any[] = cand?.groundingMetadata?.groundingChunks || [];
    const sources: Array<{ title: string; uri: string }> = [];
    const seen = new Set<string>();
    for (const c of rawChunks) {
      const uri = String(c?.web?.uri || '').trim();
      const title = String(c?.web?.title || uri || 'Web Source').trim();
      if (uri && !seen.has(uri)) {
        seen.add(uri);
        sources.push({ title: title.slice(0, 90), uri });
      }
      if (sources.length >= 6) break;
    }

    return {
      summary,
      sources,
      searchedOnline: Boolean(summary || sources.length > 0),
    };
  } catch {
    return { summary: '', sources: [], searchedOnline: false };
  }
}

function calcUnitStats(vals: number[]) {
  if (!vals.length) return { count: 0, min: null, avg: null, median: null, max: null };
  const s = [...vals].sort((a, b) => a - b);
  const sum = s.reduce((a, b) => a + b, 0);
  return {
    count: s.length,
    min: s[0],
    avg: Math.round((sum / s.length) * 10) / 10,
    median: s[Math.floor(s.length / 2)],
    max: s[s.length - 1],
  };
}

export async function POST(req: NextRequest) {
  const isAuthorized = isSalesPersonOrHeadAuthenticated(req) || isAdminAuthenticated(req);
  if (!isAuthorized) {
    return NextResponse.json({ error: 'Unauthorized. Sales Head, Operations Head, or Admin access required.' }, { status: 401 });
  }

  const startedAt = Date.now();
  try {
    const authUser = getAuthenticatedUser(req);
    const body = await req.json();
    const rawQuery = String(body?.query || body?.itemName || '').trim();
    const explicitItem = String(body?.itemName || '').trim();
    const explicitHsn = String(body?.hsnCode || '').replace(/\D/g, '').slice(0, 8);
    const referenceDate = String(body?.referenceDate || '').trim();
    const warehouseHint = String(body?.warehouse || 'RS-21').trim();
    const chatHistory = Array.isArray(body?.history) ? body.history.slice(-6) : [];

    if (!rawQuery && !explicitHsn) {
      return NextResponse.json(
        { error: 'Please ask any question or enter an Item Name / Receipt / Container / Party.' },
        { status: 400 }
      );
    }

    await connectToDatabase();

    // Check if Sales Head is asking about a specific Receipt, Container, Party/Marka, or general summary
    const receiptTokenMatch = rawQuery.match(/\b((?:RS|AS|YW|KS)[-_ ]?\d{1,4}[-_ ]?\d+|\d{6,10})\b/i);
    const containerTokenMatch = rawQuery.match(/\b((?:USSI|USI)[-_ ]?\d{1,4}|[A-Z]{4}\d{7})\b/i);
    let operationalRecordsContext: any = null;
    if (receiptTokenMatch || containerTokenMatch) {
      const recPat = receiptTokenMatch ? new RegExp(receiptTokenMatch[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i') : null;
      const contPat = containerTokenMatch ? new RegExp(containerTokenMatch[1].replace(/[-_ ]/g, '[-_ ]?'), 'i') : null;
      const [recMatches, contMatches] = await Promise.all([
        recPat
          ? WarehouseReceipt.find({ receipt: recPat })
              .select('receipt warehouse english commodity party mainMarka quantity weight volume salesRate rate rateCostColor rateDiffPct salesPerson date')
              .limit(6)
              .lean()
          : Promise.resolve([]),
        contPat
          ? Container.find({ $or: [{ container: contPat }, { containerNumber: contPat }] })
              .select('container containerNumber status eta deliveryDate loadingDate shippedTo totalCbm totalWeight')
              .limit(5)
              .lean()
          : Promise.resolve([]),
      ]);
      operationalRecordsContext = {
        matchedReceipts: recMatches,
        matchedContainers: contMatches,
      };
    }

    // Enforce inbuilt ML Role Access Control Firewall:
    // History & Internal Costing/Margin breakdown permitted ONLY for Sales Head, Operations Head & Developer.
    const acl = await evaluateMlAccessControlAsync({
      queryText: rawQuery,
      rawRole: authUser.role || 'sales_head',
      hasTrackingToken: false,
    });

    // 1. Identify HS Code & Commodity description automatically from Item Name + short note
    const searchSubject = explicitItem || rawQuery;
    let hsnMatch = explicitHsn
      ? MASTER_HSN_CATALOG.find((h) => h.hsnCode.startsWith(explicitHsn)) || null
      : null;
    if (!hsnMatch) {
      hsnMatch = inferHsnByItemName(searchSubject);
    }
    const effectiveHsn = explicitHsn || hsnMatch?.hsnCode || '9997';
    const effectiveGst = hsnMatch?.gstRate ?? 18;

    // 2. Load Remark Context, Master Hub, Today ML Cost Context & Today's TradeNews in parallel
    const [context, metaHub, todayCtx, todayNewsDocs] = await Promise.all([
      loadRemarkComputationContext(),
      MlMetaOrchestratorState.findOne({ hubKey: 'master_ml_orchestrator_v1' }).lean().catch(() => null),
      getAsOnTodayCostContext(),
      TradeNewsModel.find({
        category: { $in: ['india_customs', 'china_customs', 'shipping_line', 'trade_policy'] },
      })
        .sort({ publishedAt: -1 })
        .limit(4)
        .select('title url source publishedAt')
        .lean()
        .catch(() => []),
    ]);

    const syntheticItemName = [searchSubject, hsnMatch?.itemName || ''].filter(Boolean).join(' ');
    const customsEval = evaluateItemCustomsRisk({
      english: syntheticItemName,
      commodity: syntheticItemName,
      hsnCode: effectiveHsn,
      warehouse: warehouseHint,
      quantity: 50,
    } as any);

    const clearanceEval = buildSimpleEnglishClearanceRemark(
      {
        english: syntheticItemName,
        commodity: syntheticItemName,
        hsnCode: effectiveHsn,
        warehouse: warehouseHint,
        date: referenceDate || todayCtx.asOfDate,
        loadingDate: referenceDate || '',
        weight: body?.weightKg || '',
        volume: body?.volumeCbm || '',
        quantity: 50,
      },
      {
        isLoaded: Boolean(referenceDate),
        loadingDate: referenceDate || undefined,
        forceTodayWarehouseEvaluation: !referenceDate,
        context,
      }
    );

    // 3. ML As-On-Today 3-Component Costing (Duty + CHA/Line + Risk/BIS/Policy)
    const mlCost = computeAsOnTodayCostEstimates({
      commodity: syntheticItemName,
      hsnCode: effectiveHsn,
      warehouse: warehouseHint,
      date: todayCtx.asOfDate,
      weight: body?.weightKg,
      volume: body?.volumeCbm,
      todayCtx,
    });

    // 4. Query Historical Sales Head Rate Timeline (Permitted strictly for Sales Head / Operations Head / Developer)
    const stopWords = new Set(['rate', 'price', 'customs', 'tax', 'india', 'china', 'export', 'import', 'hsn', 'code', 'bis', 'risk', 'check', 'what', 'for', 'the', 'and', 'with', 'history', 'item', 'name']);
    const tokens = searchSubject
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((t) => t.length >= 3 && !stopWords.has(t))
      .slice(0, 5);

    const rateRegex = tokens.length > 0
      ? new RegExp(tokens.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'i')
      : null;

    const [whRates, shRates, lpState, onlineSearch] = await Promise.all([
      acl.isAuthorizedForHistory && rateRegex
        ? WarehouseReceipt.find({
            $or: [{ salesRate: { $nin: ['', null] } }, { rate: { $nin: ['', null] } }],
            $and: [{ $or: [{ english: rateRegex }, { commodity: rateRegex }] }],
          })
            .select('receipt english commodity party mainMarka salesRate rate warehouse date uploadedAt')
            .sort({ uploadedAt: -1 })
            .limit(80)
            .lean()
        : Promise.resolve([]),
      acl.isAuthorizedForHistory && rateRegex
        ? Shipment.find({
            $or: [{ rate: { $nin: ['', null] } }, { salesRate: { $nin: ['', null] } }],
            $and: [{ $or: [{ english: rateRegex }, { commodity: rateRegex }] }],
          })
            .select('receipt english commodity party mainMarka rate salesRate container loadingDate date uploadedAt')
            .sort({ uploadedAt: -1 })
            .limit(80)
            .lean()
        : Promise.resolve([]),
      LoadingPlanModelState.findOne({ modelKey: 'primary_loading_plan_model' })
        .select('featureWeights.hsChapterPriceStats featureWeights.hsChapterRiskRates featureWeights.salesRateMlState')
        .lean()
        .catch(() => null),
      runGeminiOnlineSearch(searchSubject, effectiveHsn),
    ]);

    const allQuotes = acl.isAuthorizedForHistory
      ? [
          ...parseQuotedSamplesForHistory(whRates as any[], 'Warehouse'),
          ...parseQuotedSamplesForHistory(shRates as any[], 'Container'),
        ].sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')))
      : [];

    const kgStats = calcUnitStats(allQuotes.filter((q) => q.unit === 'KG').map((q) => q.rateNum));
    const cbmStats = calcUnitStats(allQuotes.filter((q) => q.unit === 'CBM').map((q) => q.rateNum));

    // Risk-Adjusted Buffer & ML Recommended Selling Rate (incorporating Sales Head learned margin %)
    const targetMarginPct = todayCtx.learnedTargetMarginPct || 24;
    const divisor = Math.max(0.55, 1 - targetMarginPct / 100);
    const mlRecKgLow = Math.min(990, Math.round(mlCost.estLowKg / divisor));
    const mlRecKgHigh = Math.min(999, Math.round(mlCost.estHighKg / divisor));
    const mlRecCbmLow = Math.max(1000, Math.round(mlCost.estLowCbm / divisor));
    const mlRecCbmHigh = Math.max(1050, Math.round(mlCost.estHighCbm / divisor));

    const dominantUnit: 'KG' | 'CBM' =
      kgStats.count >= cbmStats.count && kgStats.count > 0
        ? 'KG'
        : cbmStats.count > 0
        ? 'CBM'
        : 'KG';

    const riskPct = clearanceEval.riskPct;
    let bufferPct = 4;
    if (riskPct >= 75) bufferPct = 20;
    else if (riskPct >= 55) bufferPct = 14;
    else if (riskPct >= 30) bufferPct = 8;
    if (clearanceEval.chinaExportTaxFlag) bufferPct = Math.min(25, bufferPct + 4);

    const dominantMedian = dominantUnit === 'KG' ? kgStats.median : cbmStats.median;
    const suggestedSafeRate =
      dominantMedian !== null
        ? Number((dominantMedian * (1 + bufferPct / 100)).toFixed(1))
        : dominantUnit === 'KG'
        ? Math.round((mlRecKgLow + mlRecKgHigh) / 2)
        : Math.round((mlRecCbmLow + mlRecCbmHigh) / 2);

    const taxProfile = getHsnTaxProfile(effectiveHsn, syntheticItemName);
    const mergedSources = [
      ...onlineSearch.sources,
      ...(Array.isArray(todayNewsDocs) ? todayNewsDocs : [])
        .filter((n: any) => n?.url)
        .map((n: any) => ({ title: `${n.source || 'Trade News'}: ${n.title}`, uri: n.url })),
    ].slice(0, 6);

    const structuredBrief = {
      itemQuery: searchSubject,
      asOfDate: todayCtx.asOfDate,
      roleAuthorizedForHistory: acl.isAuthorizedForHistory,
      hsnCode: effectiveHsn,
      gstRate: effectiveGst,
      hsnDescription: hsnMatch?.description || customsEval.itemUse,
      indiaImportTax: taxProfile.indiaImportTax,
      chinaExportTax: taxProfile.chinaExportTax,
      riskPct: clearanceEval.riskPct,
      riskLabel: clearanceEval.riskLabel,
      riskBreakdown: clearanceEval.details.riskBreakdown,
      bisRequired: clearanceEval.bisRequired,
      bisStandard: clearanceEval.details.bisStandard,
      bisFrom: clearanceEval.details.bisFrom,
      chinaExportTaxFlag: clearanceEval.chinaExportTaxFlag,
      chinaExportTaxSince: clearanceEval.details.chinaExportTaxSince || '',
      chinaExportTaxNotice: clearanceEval.details.chinaExportTaxNotice || '',
      chinaExportTaxReason: clearanceEval.chinaExportTaxReason || '',
      chinaExportTaxSearchUrl: clearanceEval.details.chinaExportTaxSearchUrl || '',
      movementStatus: clearanceEval.movementStatus,
      indiaRule: clearanceEval.details.indiaRule,
      chinaRule: clearanceEval.details.chinaRule,
      complianceTags: clearanceEval.details.complianceTags,
      containerSplitRule: customsEval.requiresPartialLoad
        ? `Partial Load Recommended: Max ${Math.round(customsEval.recommendedMaxFractionPerContainer * 100)}% per container (max ${customsEval.maxSingleItemCbmInContainer} CBM) to prevent customs hold.`
        : 'Full Container Loading Safe (100% quantity allowed in one container).',
      mlCostingAsOfToday: acl.isAuthorizedForCalculation
        ? {
            estCostKgRange: `₹${Math.round(mlCost.estLowKg)}–₹${Math.round(mlCost.estHighKg)}/kg`,
            estCostCbmRange: `₹${Math.round(mlCost.estLowCbm).toLocaleString('en-IN')}–₹${Math.round(mlCost.estHighCbm).toLocaleString('en-IN')}/CBM`,
            dutyPerKg: mlCost.dutyKg,
            otherPerKg: mlCost.otherKg,
            riskReservePerKg: mlCost.riskReserveKg,
            dutyPerCbm: mlCost.dutyCbm,
            otherPerCbm: mlCost.otherCbm,
            riskReservePerCbm: mlCost.riskReserveCbm,
            learnedTargetMarginPct: targetMarginPct,
            recommendedSellKgRange: `₹${mlRecKgLow}–₹${mlRecKgHigh}/kg`,
            recommendedSellCbmRange: `₹${mlRecCbmLow.toLocaleString('en-IN')}–₹${mlRecCbmHigh.toLocaleString('en-IN')}/CBM`,
          }
        : undefined,
      onlineSearch: {
        searchedOnline: onlineSearch.searchedOnline,
        summary: onlineSearch.summary,
        sources: mergedSources,
      },
      operationalRecordsContext,
      pricingAdvisor: {
        matchedQuotesCount: allQuotes.length,
        dominantUnit,
        kgStats,
        cbmStats,
        historicalMin: dominantUnit === 'KG' ? kgStats.min : cbmStats.min,
        historicalMedian: dominantMedian,
        historicalMax: dominantUnit === 'KG' ? kgStats.max : cbmStats.max,
        recommendedBufferPct: bufferPct,
        suggestedSafeRate,
        mlRecommendedKgRange: `₹${mlRecKgLow}–₹${mlRecKgHigh}/kg`,
        mlRecommendedCbmRange: `₹${mlRecCbmLow.toLocaleString('en-IN')}–₹${mlRecCbmHigh.toLocaleString('en-IN')}/CBM`,
        recentQuotes: acl.isAuthorizedForHistory ? allQuotes.slice(0, 20) : [],
      },
      metaOrchestratorInfo: {
        modelsSynced: Array.isArray((metaHub as any)?.registeredModels) ? (metaHub as any).registeredModels.length : 7,
        lastSyncAt: (metaHub as any)?.lastNightlySyncAt || null,
      },
    };

    const deterministicAnswer = [
      `**1. Auto-Detected Item & HS Profile:** ${searchSubject} → HSN \`${effectiveHsn}\` (GST ${effectiveGst}%) · Risk ${riskPct}% (${clearanceEval.riskLabel})`,
      acl.isAuthorizedForCalculation
        ? `**2. ML Estimated Cost Today (${todayCtx.asOfDate}):** **₹${Math.round(mlCost.estLowKg)}–₹${Math.round(mlCost.estHighKg)}/kg** | **₹${Math.round(mlCost.estLowCbm).toLocaleString('en-IN')}–₹${Math.round(mlCost.estHighCbm).toLocaleString('en-IN')}/CBM** (Duty + CHA/Line + ${mlCost.riskPolicyPct}% Risk/BIS Reserve)`
        : '',
      `**3. ML Recommended Rate (${targetMarginPct}% Learned Margin):** **₹${mlRecKgLow}–₹${mlRecKgHigh}/kg** | **₹${mlRecCbmLow.toLocaleString('en-IN')}–₹${mlRecCbmHigh.toLocaleString('en-IN')}/CBM**`,
      acl.isAuthorizedForHistory
        ? `**4. Historical Quote Timeline (${allQuotes.length} matched):** ${
            kgStats.count > 0 ? `KG Rates (${kgStats.count}x): ₹${kgStats.min}–₹${kgStats.max}/kg (Avg ₹${kgStats.avg})` : 'No KG quotes'
          } · ${
            cbmStats.count > 0 ? `CBM Rates (${cbmStats.count}x): ₹${cbmStats.min?.toLocaleString('en-IN')}–₹${cbmStats.max?.toLocaleString('en-IN')}/CBM (Avg ₹${cbmStats.avg?.toLocaleString('en-IN')})` : 'No CBM quotes'
          }`
        : `**4. Rate History:** Restricted to Sales Head / Operations Head.`,
      `**5. India & China Customs Rules:** ${clearanceEval.bisRequired ? `BIS Mandatory from ${clearanceEval.details.bisFrom} (${clearanceEval.details.bisStandard})` : 'No BIS Mandatory'} • ${clearanceEval.chinaExportTaxFlag ? `China Export Tax Active (${clearanceEval.details.chinaExportTaxSince || '2024-12-01'})` : 'No CN Export Tax'} • ${structuredBrief.containerSplitRule}`,
      onlineSearch.summary ? `**6. Live Online Search Intelligence:** ${onlineSearch.summary}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    let aiResponse = deterministicAnswer;
    let aiProvider = onlineSearch.searchedOnline ? 'gemini_google_search+customs_ml' : 'customs_ml_engine';

    try {
      const promptRes = await Promise.race([
        executeDualAiCompletion({
          systemPrompt: `You are the Sales Head's All-Round Conversational AI Assistant & Pricing Advisor for US International Logistics.
Rules:
1. Answer ANY question the Sales Head asks naturally (item rates, costing vs margin, rate history timelines, specific receipts/containers/parties, BIS QCO, China export taxes, container splits, or general logistics operations). Mirror Hindi/Hinglish/English naturally if asked in that language.
2. Base numbers strictly on Verified Context & Live Online Search below (never invent fake quotes, dates, or containers).
3. When giving a rate suggestion, clearly distinguish Today's ML Costing vs Recommended Selling Rate (Per KG <₹1000 vs Per CBM >=₹1000), highlight recent customer quote history (if authorized), and include live Customs/Online alerts.`,
          userPrompt: `${chatHistory.length ? `Recent Conversation:\n${JSON.stringify(chatHistory)}\n\n` : ''}Current Query: ${rawQuery}\n\nVerified Context:\n${JSON.stringify(structuredBrief, null, 2)}`,
          temperature: 0.15,
          maxTokens: 900,
          actionContext: 'sales_head_customs_advisor',
        }),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 5000)),
      ]);
      if (promptRes && promptRes.text) {
        aiResponse = promptRes.text.trim();
        aiProvider = onlineSearch.searchedOnline
          ? `google_search+${promptRes.provider || 'dual_ai'}`
          : promptRes.provider || 'dual_ai';
      }
    } catch {
      // keep clean deterministicAnswer
    }

    await ApiUsageLog.create({
      apiName: 'sales_head_customs_ai',
      action: 'customs_rate_query',
      endpoint: '/api/sales/customs-ai',
      model: aiProvider,
      status: 'success',
      itemCount: allQuotes.length,
      latencyMs: Date.now() - startedAt,
      metadata: {
        hsnCode: effectiveHsn,
        riskPct,
        searchedOnline: onlineSearch.searchedOnline,
        chinaExportTaxFlag: clearanceEval.chinaExportTaxFlag,
      },
    }).catch(() => {});

    return NextResponse.json({
      success: true,
      answer: aiResponse,
      aiProvider,
      structured: structuredBrief,
      latencyMs: Date.now() - startedAt,
    });
  } catch (err: any) {
    console.error('[Sales Customs AI Error]:', err);
    return NextResponse.json({ error: err?.message || 'Customs AI query failed' }, { status: 500 });
  }
}
