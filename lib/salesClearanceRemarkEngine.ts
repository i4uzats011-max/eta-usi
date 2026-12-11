import { evaluateItemCustomsRisk, resolveWarehouseGroup } from '@/lib/customsRulesEngine';
import { getHsnTaxProfile } from '@/lib/hsnCatalog';
import { parseMetricNumber } from '@/lib/metricUtils';
import LoadingPlanModelState from '@/models/LoadingPlanModelState';
import { TradeNewsModel, fetchAndStoreTradeNews } from '@/lib/tradeNewsService';
import WarehouseReceipt from '@/models/WarehouseReceipt';
import Shipment from '@/models/Shipment';
import Container from '@/models/Container';
import AiCommodityBisCache from '@/models/AiCommodityBisCache';
import { executeDualAiCompletion } from '@/lib/dualAiService';
import {
  classifySpecialLoadingGoods,
  CopyMlPriors,
  ensureDefaultSalesHeadAlertRules,
  learnCopyItemMlPriors,
} from '@/lib/copyItemMlAndAlerts';

export interface RemarkComputationContext {
  modelState?: any;
  tradeNews?: any[];
  aiBisMap?: Map<string, any>;
  copyPriors?: CopyMlPriors | null;
  alertRules?: any[];
}

function normalizeCommodityCacheKey(raw?: string): string {
  return String(raw || '').trim().toUpperCase().replace(/\s+/g, ' ');
}

export type MovementClearanceStatus = 'Movement Allowed' | 'Movement Restricted' | 'Movement Not Allowed';
export type CargoLocationStatus = 'Goods Delivered' | 'In Container (Not Delivered)' | 'In Warehouse';

export interface AiClearanceFlagDetails {
  hsnCode: string;
  gstRate: number;
  bisStandard: string;
  bisFrom: string;
  bisUntil: string;
  chinaExportTaxFlag?: boolean;
  chinaExportTaxReason?: string;
  chinaExportTaxSince?: string;
  chinaExportTaxNotice?: string;
  chinaExportTaxSearchUrl?: string;
  exportTaxTag?: string;
  indiaImportTaxSummary?: string;
  chinaExportTaxSummary?: string;
  indiaImportTaxRatePct?: number;
  taxRateBasis?: string;
  taxVector?: number[];
  complianceTags: string[];
  riskBreakdown: string;
  simpleSummaryLine: string;
  riskReasons: string[];
  movementReason: string;
  chinaRule: string;
  indiaRule: string;
  ruleBasis: 'loading_date' | 'today_rules';
  referenceDate: string;
  splitNote: string;
  aiProvider: string;
}

export interface ComputedClearanceRemark {
  remark: string;
  riskPct: number;
  riskLabel: 'Low' | 'Medium' | 'High' | 'Very High';
  hsnCode: string;
  gstRate: number;
  bisRequired: boolean;
  bisTag: string;
  chinaExportTaxFlag: boolean;
  chinaExportTaxReason: string;
  movementStatus: MovementClearanceStatus;
  cargoLocationStatus: CargoLocationStatus;
  referenceDate: string;
  dateSource: 'Loading Date' | 'Receipt Date' | 'Current Date';
  details: AiClearanceFlagDetails;
}

function parseCleanIsoDate(raw?: string): string {
  const s = String(raw || '').trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return '';
  if (s.startsWith('199') || s.startsWith('197')) return '';
  return s;
}

function getYearMonthCode(isoDate: string): number {
  if (!isoDate || isoDate.length < 7) {
    const now = new Date();
    return now.getFullYear() * 100 + (now.getMonth() + 1);
  }
  const y = parseInt(isoDate.slice(0, 4), 10);
  const m = parseInt(isoDate.slice(5, 7), 10);
  if (!y || !m) return new Date().getFullYear() * 100 + (new Date().getMonth() + 1);
  return y * 100 + m;
}

function getMonthNumber(isoDate: string): number {
  if (isoDate && isoDate.length >= 7) {
    const m = parseInt(isoDate.slice(5, 7), 10);
    if (m >= 1 && m <= 12) return m;
  }
  return new Date().getMonth() + 1;
}

/**
 * Generates a simple-English India-China customs clearance legal requirement & dynamic risk %
 * strictly aligned to the item's timeframe (Loading Date for loaded items, Receipt Date for warehouse stock),
 * historical BIS QCO/CRS rule timelines, ML clearance telemetry, and Trade News signals.
 */
export function buildSimpleEnglishClearanceRemark(
  doc: any,
  opts: {
    isLoaded: boolean;
    forceTodayWarehouseEvaluation?: boolean;
    loadingDate?: string;
    receiptDate?: string;
    containerName?: string;
    containerStatus?: string;
    isDelivered?: boolean;
    deliveryDate?: string;
    eta?: string;
    context?: RemarkComputationContext;
  }
): ComputedClearanceRemark {
  const cleanLoadingDate = parseCleanIsoDate(opts.loadingDate || doc.loadingDate || doc.startDate);
  const cleanReceiptDate = parseCleanIsoDate(opts.receiptDate || doc.date);
  const todayIso = new Date().toISOString().slice(0, 10);

  const contNameCleanPre = String(opts.containerName || doc.container || '').trim();
  const contStatCleanPre = String(opts.containerStatus || doc.status || '').trim();
  const isActuallyLoadedOrDelivered =
    !opts.forceTodayWarehouseEvaluation &&
    (opts.isLoaded ||
      Boolean(contNameCleanPre) ||
      Boolean(opts.isDelivered ?? doc.isDelivered) ||
      /^delivered$/i.test(String(doc.status || '')) ||
      /^delivered$/i.test(contStatCleanPre));

  // STRICT DATE RULE:
  // - Loaded / Delivered items: evaluate rules as per Container Loading Date
  // - Unloaded / In Warehouse items: evaluate rules strictly as per TODAY'S current rules
  let referenceDate = todayIso;
  let dateSource: 'Loading Date' | 'Receipt Date' | 'Current Date' = 'Current Date';
  if (isActuallyLoadedOrDelivered) {
    if (cleanLoadingDate) {
      referenceDate = cleanLoadingDate;
      dateSource = 'Loading Date';
    } else if (cleanReceiptDate) {
      referenceDate = cleanReceiptDate;
      dateSource = 'Receipt Date';
    }
  } else {
    referenceDate = todayIso;
    dateSource = 'Current Date';
  }

  const ym = getYearMonthCode(referenceDate);
  const monthNum = getMonthNumber(referenceDate);

  const evalRes = evaluateItemCustomsRisk({
    commodity: doc.commodity,
    english: doc.english,
    chinese: doc.chinese,
    notes: doc.notes,
    remarks: doc.remarks,
    packaging: doc.packaging,
    type: doc.type,
    isLabblerGoods: doc.isLabblerGoods,
    mainMarka: doc.mainMarka,
    subMarka: doc.subMarka,
    party: doc.party,
    warehouse: doc.warehouse,
    items: doc.items,
    goodsItems: doc.goodsItems,
    remainingQuantity: Number(doc.remainingQuantity ?? doc.quantity ?? 1),
    quantity: Number(doc.quantity ?? 1),
  });

  const whGroup = resolveWarehouseGroup(doc.warehouse || '');
  const chinaOriginText =
    whGroup.groupKey === 'YIWU_GROUP'
      ? 'China Port (Yiwu/Ningbo Mode 1039): Standard export check OK'
      : 'China Port (Guangzhou/Nansha): Standard export docs & VGM check';

  const upperTxt = `${doc.commodity || ''} ${doc.english || ''} ${evalRes.itemCategory || ''} ${doc.remarks || ''} ${doc.notes || ''}`.toUpperCase();

  const commKeyEn = normalizeCommodityCacheKey(doc.english || doc.commodity || '');
  const commKeyRaw = normalizeCommodityCacheKey(doc.commodity || doc.english || '');
  const aiEntry = opts.context?.aiBisMap?.get(commKeyEn) || opts.context?.aiBisMap?.get(commKeyRaw);

  const hsnCode = String(doc.hsnCode || evalRes.hsnCode || '9997').trim();
  const gstRate = Number(evalRes.gstRate || 18);
  const hsChapter = hsnCode.slice(0, 2);

  // Track exact additive Risk Math for complete transparency
  const riskCalcSteps: string[] = [];
  let riskScore = evalRes.riskScore;
  riskCalcSteps.push(`Base HSN ${hsnCode} (${evalRes.itemCategory}): ${evalRes.riskScore}%`);
  let bisRequired = false;
  let itemNewsCategoryHint = '';
  const weightedPoints: Array<{ weight: number; text: string }> = [];

  // Guard against false BIS flags on generic machine/auto spare parts, bags, fabric, plastics, or non-QCO hardware
  const isSpareOrGeneralExempt = /\b(SPARE PART|SPARES|AUTO PART|MACHINE PART|DOOR HANDLE|HINGE|BAG|HANDBAG|TOTE|LUGGAGE|FABRIC|CLOTH|GARMENT|COSMETIC|PERFUME|CHEMICAL)\b/i.test(upperTxt);

  if (aiEntry && !/REPLICA|FIRST COPY/i.test(upperTxt)) {
    const effYm = Number(aiEntry.bisEffectiveYm || 0);
    const ruleAppliesAtRefDate = effYm <= 0 || ym >= effYm;
    bisRequired = Boolean(aiEntry.bisRequired) && ruleAppliesAtRefDate && !isSpareOrGeneralExempt;
    itemNewsCategoryHint = String(aiEntry.legalRequirementCategory || '');

    if (bisRequired) {
      const targetScore = Number(aiEntry.baseRiskPct || 66);
      if (targetScore > riskScore) {
        riskCalcSteps.push(`BIS QCO Active (+${targetScore - riskScore}%)`);
        riskScore = targetScore;
      }
      const effDateStr = effYm > 200000 ? `${Math.floor(effYm / 100)}-${String(effYm % 100).padStart(2, '0')}-01` : 'Active QCO';
      weightedPoints.push({
        weight: 88,
        text: `BIS Required (Since ${effDateStr}${aiEntry.bisStandard ? ` • ${aiEntry.bisStandard}` : ''}): ${aiEntry.reasonSimple || aiEntry.indiaRuleSimple}`,
      });
      weightedPoints.push({
        weight: 55,
        text: aiEntry.indiaRuleSimple || 'India Port: Valid BIS certificate & English labeling mandatory.',
      });
      weightedPoints.push({
        weight: 42,
        text: aiEntry.chinaRuleSimple || chinaOriginText,
      });
    } else if (aiEntry.bisRequired && !ruleAppliesAtRefDate && isActuallyLoadedOrDelivered) {
      bisRequired = false;
      riskScore = Math.min(Number(aiEntry.baseRiskPct || 32), 28);
      riskCalcSteps.push(`Pre-BIS Date ${referenceDate} (Exempt)`);
      weightedPoints.push({
        weight: 68,
        text: `No BIS Required on ${referenceDate}: Loaded before BIS start date (${Math.floor(effYm / 100)}-${String(effYm % 100).padStart(2, '0')}). Standard Invoice & Packing List only.`,
      });
    } else {
      bisRequired = false;
      riskScore = isSpareOrGeneralExempt && aiEntry.legalRequirementCategory === 'METAL_QCO'
        ? Math.min(riskScore, 24)
        : Number(aiEntry.baseRiskPct || (aiEntry.legalRequirementCategory === 'CHEM_COSMETIC' ? 68 : 16));
      weightedPoints.push({
        weight: aiEntry.legalRequirementCategory === 'CHEM_COSMETIC' || aiEntry.legalRequirementCategory === 'BRAND_IPR' ? 86 : 52,
        text: `${aiEntry.legalRequirementCategory === 'CHEM_COSMETIC' ? 'CDSCO / MSDS Check (No BIS)' : aiEntry.legalRequirementCategory === 'BRAND_IPR' ? 'Brand / IPR Check (No BIS)' : 'No BIS Needed'}: ${aiEntry.reasonSimple || 'General non-BIS item. Routine invoice check.'}`,
      });
    }
  } else if (/BATTERY|LITHIUM|JUMP STARTER|POWER BANK|SOLAR|CELL/.test(upperTxt) || evalRes.cargoType === 'battery') {
    itemNewsCategoryHint = 'BATTERY_POWER';
    bisRequired = ym >= 202208;
    if (ym >= 202208) {
      riskScore = Math.max(riskScore, 82);
      riskCalcSteps.push(`Lithium/DG + BIS IS-16046 (Since 2022-08-01) -> ${riskScore}%`);
      weightedPoints.push({
        weight: 90,
        text: 'BIS Required (Since 2022-08-01 • IS 16046) & Lithium DG: Battery cargo needs UN38.3 certificate, DG permit, and charge <= 30%.',
      });
    } else {
      riskScore = Math.max(riskScore, 72);
      weightedPoints.push({
        weight: 86,
        text: 'Dangerous Goods (UN38.3 & IMDG): Needs DG certificate before loading on ship.',
      });
    }
  } else if (
    evalRes.cargoType === 'copy' ||
    /REPLICA|FIRST COPY|BRAND|LOGO|NIKE|ADIDAS|APPLE|SAMSUNG|GUCCI|ROLEX|SONY|JBL/.test(upperTxt)
  ) {
    bisRequired = false;
    riskScore = Math.max(riskScore, 80);
    riskCalcSteps.push(`Brand/IPR Sensitivity -> ${riskScore}%`);
    weightedPoints.push({
      weight: 90,
      text: 'Brand / IPR Hold Alert (No BIS): Brand logo goods need official Brand NOC letter, or India Customs can seize the cargo.',
    });
  } else if (/TOY|DOLL|RATTLE|KIDS GAME|PLUSH/.test(upperTxt)) {
    itemNewsCategoryHint = 'TOYS_BIS';
    if (ym >= 202101) {
      bisRequired = true;
      riskScore = Math.max(riskScore, 72);
      riskCalcSteps.push(`Toys BIS IS-9873 (Since 2021-01-01) -> ${riskScore}%`);
      weightedPoints.push({
        weight: 88,
        text: 'BIS Required (Since 2021-01-01 • IS 9873): Toys must carry BIS certificate and English MRP label; Customs samples toy containers.',
      });
    } else {
      bisRequired = false;
      riskScore = Math.min(riskScore, 25);
      weightedPoints.push({
        weight: 60,
        text: `No BIS Required (Loaded ${referenceDate}): Loaded before Jan 1, 2021 Toys BIS order. Only standard invoice check applies.`,
      });
    }
  } else if (/SHOE|FOOTWEAR|SLIPPER|SANDAL|BOOT/.test(upperTxt)) {
    itemNewsCategoryHint = 'FOOTWEAR_BIS';
    if (ym >= 202408) {
      bisRequired = true;
      riskScore = Math.max(riskScore, 70);
      riskCalcSteps.push(`Footwear BIS IS-17043 (Since 2024-08-01) -> ${riskScore}%`);
      weightedPoints.push({
        weight: 88,
        text: 'BIS Required (Since 2024-08-01 • IS 17043): Active Footwear BIS Quality Order. Split cargo carefully and verify BIS mark.',
      });
    } else if (ym >= 202307) {
      bisRequired = true;
      riskScore = Math.max(riskScore, 56);
      weightedPoints.push({
        weight: 76,
        text: 'BIS Required (Since 2023-07-01 • IS 17043 Phase-In): Footwear BIS rule applied in phase-in window.',
      });
    } else {
      bisRequired = false;
      riskScore = Math.min(riskScore, 24);
      weightedPoints.push({
        weight: 55,
        text: `No BIS Required (Loaded ${referenceDate}): Before July 2023 Footwear BIS rule. Normal customs check only.`,
      });
    }
  } else if (/LED|SMPS|POWER SUPPLY|ADAPTER|CHARGER|REMOTE|BLUETOOTH|EARBUD|DRONE|WIRELESS|RF|CAMERA|PCB|CAPACITOR|TATTOO/.test(upperTxt)) {
    itemNewsCategoryHint = 'ELECTRONICS_BIS';
    bisRequired = ym >= 202001;
    if (ym >= 202301) {
      riskScore = Math.max(riskScore, 62);
      riskCalcSteps.push(`Electronics BIS IS-62368 (Since 2023-01-01) -> ${riskScore}%`);
      weightedPoints.push({
        weight: 86,
        text: 'BIS Required (Since 2023-01-01 • IS 62368 CRS): Electronics/LED/Charger needs BIS R-Number (plus WPC license if Bluetooth/WiFi).',
      });
    } else {
      riskScore = Math.max(riskScore, 50);
      weightedPoints.push({
        weight: 76,
        text: 'BIS Required (Since 2020-01-01 • CRS): Standard Electronics BIS R-Number check applies.',
      });
    }
  } else if (/COSMETIC|PERFUME|CREAM|SERUM|CHEMICAL|LIQUID|INK|GLUE|POWDER/.test(upperTxt)) {
    itemNewsCategoryHint = 'CHEM_COSMETIC';
    bisRequired = false;
    riskScore = Math.max(riskScore, ym >= 202012 ? 72 : 58);
    riskCalcSteps.push(`CDSCO Chem/Cosmetic Lab NOC -> ${riskScore}%`);
    weightedPoints.push({
      weight: 86,
      text: 'No BIS, but CDSCO & MSDS Required (Since 2020-12-01): Liquids/chemicals/cosmetics need MSDS safety sheet and Indian lab NOC.',
    });
  } else if (
    /(COIL|BILLET|INGOT|SHEET|ROD|BAR|PIPE|STEEL|ALUMINUM|ALUMINIUM)/.test(upperTxt) &&
    !isSpareOrGeneralExempt
  ) {
    itemNewsCategoryHint = 'HARDWARE_AUTO';
    if (ym >= 202406) {
      bisRequired = true;
      riskScore = Math.max(riskScore, 44);
      riskCalcSteps.push(`Metal/Steel QCO (Since 2024-06-01) -> ${riskScore}%`);
      weightedPoints.push({
        weight: 72,
        text: 'BIS Check (Since 2024-06-01 • Steel/Metal QCO): Heavy raw/sheet metal requires BIS FMCS check or exemption proof + weighbridge check.',
      });
    } else {
      bisRequired = false;
      riskScore = Math.min(riskScore, 24);
      weightedPoints.push({
        weight: 48,
        text: `No BIS Required (Loaded ${referenceDate}): Before June 2024 Metal QCO order. Standard HS invoice check.`,
      });
    }
  } else if (evalRes.cargoType === 'custom') {
    bisRequired = false;
    riskScore = Math.max(riskScore, 58);
    riskCalcSteps.push(`RMS Manual Custom Flag -> ${riskScore}%`);
    weightedPoints.push({
      weight: 80,
      text: 'Customs RMS Check (No BIS): Flagged for manual Customs valuation & HS inspection. Keep exact packing list.',
    });
  } else {
    bisRequired = false;
    riskScore = isSpareOrGeneralExempt ? Math.min(riskScore, 22) : Math.min(riskScore, 14);
    weightedPoints.push({
      weight: 50,
      text: `No BIS Required (${evalRes.itemCategory}): Safe general items under HSN ${hsnCode} (${gstRate}% GST). Clears customs easily.`,
    });
  }

  // Heavy cargo & labeller screening weights
  const wtVal = parseMetricNumber(doc.weight);
  const volVal = parseMetricNumber(doc.volume);
  if (wtVal > 0 && volVal > 0 && wtVal / volVal > 260) {
    riskScore += 6;
    riskCalcSteps.push(`Heavy Density ${Math.round(wtVal / volVal)} kg/m³ (+6%)`);
    weightedPoints.push({
      weight: 64,
      text: `Heavy Weight Check (+6% Risk): Heavy cargo (${Math.round(wtVal / volVal)} kg/m³) needs accurate gross weight & SOLAS VGM.`,
    });
  }
  if (doc.isLabblerGoods) {
    riskScore += 7;
    riskCalcSteps.push(`Labeller/Mark Flag (+7%)`);
    weightedPoints.push({
      weight: 66,
      text: 'Extra Labels / Stickers (+7% Risk): Custom sticker/labeller goods get more random checks at port.',
    });
  }

  // Regularized ML HSN-Chapter & Category Risk Profiles (from 25-iteration CV model, anti-overfitting clamped +-8)
  const ms = opts.context?.modelState;
  if (ms) {
    const hsStats = ms.featureWeights?.hsChapterRiskRates?.[hsChapter];
    if (hsStats && Number(hsStats.sampleCount || 0) >= 8) {
      const hsDelta = Math.max(-6, Math.min(8, Math.round(Number(hsStats.smoothedRiskShift || 0))));
      if (hsDelta !== 0) {
        riskScore += hsDelta;
        riskCalcSteps.push(`HS Chapter ${hsChapter} ML (${hsDelta > 0 ? '+' : ''}${hsDelta}%)`);
      }
    }
    const monthProf = ms.learnedConstraints?.monthlyClearanceProfiles?.[String(monthNum)];
    if (monthProf?.clearanceDifficulty === 'STRICT') {
      riskScore += 5;
      riskCalcSteps.push(`Strict Season (+5%)`);
      weightedPoints.push({
        weight: 58,
        text: `Busy Season (+5% Risk): ${monthProf.monthLabel || 'Current month'} usually sees tighter port checking.`,
      });
    } else if (monthProf?.clearanceDifficulty === 'SMOOTH') {
      riskScore -= 3;
      riskCalcSteps.push(`Smooth Season (-3%)`);
    }
    const catStats = ms.featureWeights?.categoryLoadRates?.[evalRes.itemCategory];
    if (catStats && Number(catStats.sampleCount || 0) >= 5 && Number(catStats.loadRate || 0) < 0.55) {
      riskScore += 4;
      riskCalcSteps.push(`Category Split Prior (+4%)`);
    }
  }

  // 2b. China Export Tax / Export VAT Rebate Cancellation Flag (Commodity/HS Rule + Live Periodic News)
  let chinaExportTaxFlag = Boolean(evalRes.chinaExportTaxFlag);
  let chinaExportTaxReason = evalRes.chinaExportTaxReason || '';
  let chinaExportTaxSince = evalRes.chinaExportTaxSince || '';
  let chinaExportTaxNotice = evalRes.chinaExportTaxNotice || '';

  // Apply Timeframe Trade News Signals (-35 days to +15 days around referenceDate, or latest news for current stock)
  const newsList = opts.context?.tradeNews || [];
  if (newsList.length > 0) {
    const refMs = new Date(referenceDate).getTime();
    const isRecentWindow = Date.now() - refMs <= 21 * 86400000;
    const windowNews = newsList.filter((n: any) => {
      const pubMs = new Date(n.publishedAt || n.createdAt || 0).getTime();
      if (isRecentWindow) return Date.now() - pubMs <= 45 * 86400000;
      return pubMs >= refMs - 35 * 86400000 && pubMs <= refMs + 15 * 86400000;
    });

    for (const art of windowNews) {
      const cats: string[] = Array.isArray(art.affectedCategories) ? art.affectedCategories : [];
      const titleDesc = `${art.title || ''} ${art.description || ''}`.toLowerCase();

      if (cats.includes('CHINA_EXPORT_TAX')) {
        const keywords = titleDesc.match(/\b(solar|photovoltaic|battery|lithium|aluminum|aluminium|copper|brass|steel|fertilizer|urea|phosphate|rare earth|graphite|gallium|oil|chemicals?)\b/g) || [];
        const newsTopicMatches =
          keywords.some((kw) => upperTxt.includes(kw.toUpperCase())) ||
          evalRes.itemCategory === 'BATTERY_POWER' ||
          evalRes.itemCategory === 'HARDWARE_AUTO';
        if (newsTopicMatches && !chinaExportTaxFlag) {
          chinaExportTaxFlag = true;
          chinaExportTaxSince = new Date(art.publishedAt || Date.now()).toISOString().slice(0, 10);
          chinaExportTaxNotice = art.source ? `${art.source} Policy Alert` : 'Live China Export Tax Policy';
          chinaExportTaxReason = `Live China Export Tax Alert: ${art.title}`;
        }
      }

      const catMatches = itemNewsCategoryHint && cats.includes(itemNewsCategoryHint);
      const generalCustomsMatch =
        (art.category === 'india_customs' || art.category === 'china_customs') &&
        (bisRequired || riskScore >= 45 || chinaExportTaxFlag);
      if (!catMatches && !generalCustomsMatch) continue;

      if (/\b(relax|exempt|extend|extension|waive|ease|remove|smooth|green channel)\b/i.test(titleDesc)) {
        riskScore -= 5;
        riskCalcSteps.push(`Rule Relaxation News (-5%)`);
        break;
      } else if (/\b(strict|mandatory|qco|hold|sampling|scan|ban|crackdown|delay|backlog|export tax|export duty|vat rebate|rebate cut)\b/i.test(titleDesc)) {
        riskScore += 5;
        riskCalcSteps.push(`Active Alert News (+5%)`);
        break;
      }
    }
  }

  if (chinaExportTaxFlag) {
    if (!evalRes.chinaExportTaxFlag) {
      riskScore = Math.max(riskScore + 10, 62);
      riskCalcSteps.push(`China Export Tax Live Alert (+10%)`);
    }
    const sinceDisplay = chinaExportTaxSince || '2024-12-01';
    weightedPoints.push({
      weight: 91,
      text: `China Export Tax (Active Since ${sinceDisplay}): ${chinaExportTaxReason} [${chinaExportTaxNotice || 'MOF Announcement No. 15/2024'}]. Confirm supplier tax/VAT declaration before loading.`,
    });
  }

  // Integrate HS-Code-indexed India Import Duty (BCD + SWS + IGST + Type/Basis) & China Export Tax rates
  const taxProfile = getHsnTaxProfile(hsnCode, upperTxt);
  weightedPoints.push({
    weight: 87,
    text: `${taxProfile.indiaImportTax.summaryLine} | ${taxProfile.chinaExportTax.summaryLine}`,
  });

  // Ensure standard Port Paperwork baseline point always appears as lowest-priority item if fewer than 4 points
  if (weightedPoints.length < 4) {
    weightedPoints.push({
      weight: 15,
      text: 'Standard Documents: Keep Commercial Invoice, Packing List, HSN Code & Bill of Entry ready',
    });
  }

  // Determine Goods Stage Status: Goods Delivered | In Container (Not Delivered) | In Warehouse
  const contNameClean = String(opts.containerName || doc.container || '').trim();
  const contStatClean = String(opts.containerStatus || doc.status || '').trim();
  const etaClean = String(opts.eta || doc.eta || doc.destinationDate || '').trim();
  const delDateClean = parseCleanIsoDate(opts.deliveryDate || doc.deliveryDate || '');
  const isItemDelivered =
    !opts.forceTodayWarehouseEvaluation &&
    (Boolean(opts.isDelivered ?? doc.isDelivered) ||
      /^delivered$/i.test(contStatClean) ||
      /^delivered$/i.test(String(doc.status || '')) ||
      doc.unloadStatus === 'fully_sent' ||
      doc.goodsReceivedStatus === 'full');
  const remQtyNum = doc.remainingQuantity !== undefined && doc.remainingQuantity !== null ? Number(doc.remainingQuantity) : null;
  const loadedQtyNum = doc.loadedQuantity !== undefined && doc.loadedQuantity !== null ? Number(doc.loadedQuantity) : 0;
  const isItemInContainer =
    !opts.forceTodayWarehouseEvaluation &&
    !isItemDelivered &&
    (opts.isLoaded ||
      Boolean(contNameClean) ||
      /^fully loaded$/i.test(String(doc.status || '')) ||
      /transit|processing/i.test(contStatClean) ||
      (loadedQtyNum > 0 && remQtyNum !== null && remQtyNum <= 0));

  const cargoLocationStatus: CargoLocationStatus = isItemDelivered
    ? 'Goods Delivered'
    : isItemInContainer
    ? 'In Container (Not Delivered)'
    : 'In Warehouse';

  if (cargoLocationStatus === 'Goods Delivered') {
    weightedPoints.push({
      weight: 96,
      text: `Goods Status — DELIVERED${delDateClean ? ` (${delDateClean})` : ''}${contNameClean ? ` via Container ${contNameClean}` : ''}: Cleared & delivered cleanly`,
    });
  } else if (cargoLocationStatus === 'In Container (Not Delivered)') {
    weightedPoints.push({
      weight: 84,
      text: `Goods Status — IN CONTAINER (Not Delivered Yet)${contNameClean ? ` [${contNameClean}]` : ''}${cleanLoadingDate ? ` • Loaded ${cleanLoadingDate}` : ''}${etaClean && etaClean !== 'N/A' && etaClean !== 'Pending' ? ` • ETA ${etaClean}` : ''}${contStatClean && !/^fully loaded$/i.test(contStatClean) ? ` (${contStatClean})` : ''}`,
    });
  } else {
    weightedPoints.push({
      weight: 78,
      text: `Goods Status — IN WAREHOUSE (${doc.warehouse || 'China WH'})${cleanReceiptDate ? ` since ${cleanReceiptDate}` : ''}${loadedQtyNum > 0 && remQtyNum && remQtyNum > 0 ? ` — ${remQtyNum} CTN still in warehouse (${loadedQtyNum} CTN loaded)` : ' — Stored in warehouse, pending container loading'}`,
    });
  }

  const specialGoods = classifySpecialLoadingGoods(
    {
      mainMarka: doc.mainMarka,
      subMarka: doc.subMarka,
      party: doc.party,
      commodity: doc.commodity,
      english: doc.english,
      chinese: doc.chinese,
      remarks: doc.remarks,
      notes: doc.notes,
      bisRequired,
    },
    opts.context?.alertRules || [],
    opts.context?.copyPriors || null
  );
  if (specialGoods.is_restricted_block) {
    riskScore = Math.max(riskScore, 90);
    riskCalcSteps.push(`Restricted Cargo (${specialGoods.matched_groups.join(', ')}) -> ${riskScore}%`);
    weightedPoints.push({
      weight: 96,
      text: `RESTRICTED CARGO (${specialGoods.matched_groups.join(', ')}): Auto-blocked from standard loading; requires explicit Sales Head / Customs clearance approval.`,
    });
  } else if (specialGoods.copy_ml.copy_verdict === 'CONFIRMED_COPY') {
    riskScore = Math.max(riskScore, 85);
    riskCalcSteps.push(`Copy ML ${specialGoods.copy_ml.copy_probability_pct}% -> ${riskScore}%`);
    weightedPoints.push({
      weight: 93,
      text: `COPY GOODS DETECTED (${specialGoods.copy_ml.copy_probability_pct}% ML${specialGoods.copy_ml.has_cp_marka ? ' • /CP Marka' : ''}): Distribute small share at Door Side (Zone 3) & verify IPR risk.`,
    });
  } else if (specialGoods.copy_ml.copy_verdict === 'POSSIBLE_COPY') {
    riskScore = Math.max(riskScore, 58);
    riskCalcSteps.push(`Possible Copy ML ${specialGoods.copy_ml.copy_probability_pct}% -> ${riskScore}%`);
  }

  const finalRiskPct = Math.max(5, Math.min(95, Math.round(riskScore)));
  const riskLabel: 'Low' | 'Medium' | 'High' | 'Very High' =
    finalRiskPct >= 75 ? 'Very High' : finalRiskPct >= 55 ? 'High' : finalRiskPct >= 29 ? 'Medium' : 'Low';

  const isExplicitlyBanned =
    specialGoods.is_restricted_block ||
    /\b(VAPE|E-CIGARETTE|DRONE|UAV|LASER POINTER|COUNTERFEIT|REPLICA|FIRST COPY|WEAPON|PROHIBITED|BANNED|NARCOTIC)\b/i.test(upperTxt);
  const isHoldStatus = String(doc.salesStatus || '').toLowerCase() === 'hold';
  const movementStatus: MovementClearanceStatus =
    isHoldStatus ||
    isExplicitlyBanned ||
    (aiEntry?.movementRule === 'Movement Not Allowed' && finalRiskPct >= 65) ||
    (evalRes.cargoType === 'battery' && finalRiskPct >= 85) ||
    ((evalRes.cargoType === 'copy' || specialGoods.copy_ml.copy_verdict === 'CONFIRMED_COPY') && finalRiskPct >= 85 && specialGoods.is_restricted_block)
      ? 'Movement Not Allowed'
      : bisRequired ||
        chinaExportTaxFlag ||
        specialGoods.copy_ml.copy_verdict !== 'CLEAN' ||
        specialGoods.is_last_priority ||
        itemNewsCategoryHint === 'CHEM_COSMETIC' ||
        finalRiskPct >= 55
      ? 'Movement Restricted'
      : 'Movement Allowed';

  // Ensure standard distinct Simple-English Tier Reason sits clearly at #1 so 10% vs 20% vs 60% vs 80% NEVER repeat identical text!
  const simpleSummaryLine =
    finalRiskPct >= 75
      ? `Risk ${finalRiskPct}% (Very High): Serious blocker under HSN ${hsnCode} (${isExplicitlyBanned || evalRes.cargoType === 'copy' ? 'Brand/Prohibited Check' : isHoldStatus ? 'Put on Sales Hold' : bisRequired ? 'Strict BIS/DG Order' : 'High Customs Scrutiny'}). Do NOT load full cargo; clear permits/hold first.`
      : finalRiskPct >= 55
      ? `Risk ${finalRiskPct}% (High): Compliance check required under HSN ${hsnCode} (${[bisRequired ? 'BIS Mandatory' : '', chinaExportTaxFlag ? 'China Export Tax/VAT Cut' : '', itemNewsCategoryHint === 'CHEM_COSMETIC' ? 'CDSCO Lab Check' : ''].filter(Boolean).join(' + ') || 'Customs Sampling'}). Load only 30–50% split across containers.`
      : finalRiskPct >= 35
      ? `Risk ${finalRiskPct}% (Medium): Moderate checking under HSN ${hsnCode} (${evalRes.itemCategory}). Invoice value, heavy carton weight, or mixed HS check may apply. Safe to load with proper packing list.`
      : finalRiskPct >= 19
      ? `Risk ${finalRiskPct}% (Low-Moderate): Standard goods under HSN ${hsnCode} with minor check (${wtVal > 0 && volVal > 0 && wtVal / volVal > 260 ? 'heavy cargo weight' : doc.isLabblerGoods ? 'extra label/sticker' : 'normal carton check'}). No BIS needed; load smoothly.`
      : `Risk ${finalRiskPct}% (Low): Clean general items under HSN ${hsnCode} (${gstRate}% GST). No BIS, no China Export Tax, no Brand risk. Clears both China & India ports fast.`;

  weightedPoints.push({
    weight: 99,
    text: simpleSummaryLine,
  });

  // Sort highest impact weight first so #1 is the distinct Simple-English Tier Reason, followed by exact rule factors
  const sortedPoints = weightedPoints
    .sort((a, b) => b.weight - a.weight)
    .slice(0, 5)
    .map((p, idx) => `${idx + 1}. ${p.text}`);

  const statusTag = isActuallyLoadedOrDelivered ? `Loaded ${referenceDate} (One-Time)` : `Today Rules ${todayIso}`;

  // Build exact BIS Effective Dates & Flag Tooltip Breakdown
  const inferBisDates = (): { bisStandard: string; bisFrom: string; bisUntil: string } => {
    const std = String(aiEntry?.bisStandard || '').trim();
    const effYm = Number(aiEntry?.bisEffectiveYm || 0);
    const fmtYm = (n: number) => (n > 200000 ? `${Math.floor(n / 100)}-${String(n % 100).padStart(2, '0')}-01` : '');
    if (bisRequired) {
      const derivedStd =
        std ||
        (itemNewsCategoryHint === 'TOYS_BIS'
          ? 'IS 9873 (Toys QCO)'
          : itemNewsCategoryHint === 'FOOTWEAR_BIS'
          ? 'IS 17043 (Footwear QCO)'
          : itemNewsCategoryHint === 'ELECTRONICS_BIS'
          ? 'IS 62368 / CRS R-No'
          : itemNewsCategoryHint === 'BATTERY_POWER'
          ? 'IS 16046 (Battery QCO)'
          : itemNewsCategoryHint === 'HARDWARE_AUTO'
          ? 'Steel/Metal QCO'
          : 'India BIS QCO');
      const derivedFrom =
        fmtYm(effYm) ||
        (itemNewsCategoryHint === 'TOYS_BIS'
          ? '2021-01-01'
          : itemNewsCategoryHint === 'FOOTWEAR_BIS'
          ? '2024-08-01'
          : itemNewsCategoryHint === 'ELECTRONICS_BIS'
          ? '2023-01-01'
          : itemNewsCategoryHint === 'BATTERY_POWER'
          ? '2022-08-01'
          : itemNewsCategoryHint === 'HARDWARE_AUTO'
          ? '2024-06-01'
          : '2023-01-01');
      return {
        bisStandard: derivedStd,
        bisFrom: derivedFrom,
        bisUntil: 'Active / Currently Enforced',
      };
    }
    if (aiEntry?.bisRequired && effYm > 0 && ym < effYm) {
      return {
        bisStandard: std || 'Pre-QCO Window',
        bisFrom: fmtYm(effYm),
        bisUntil: `Exempted at Loading (${referenceDate}) — Before BIS start date`,
      };
    }
    if (itemNewsCategoryHint === 'TOYS_BIS' && ym < 202101) {
      return { bisStandard: 'Toys IS-9873', bisFrom: '2021-01-01', bisUntil: `Exempted on ${referenceDate}` };
    }
    if (itemNewsCategoryHint === 'FOOTWEAR_BIS' && ym < 202307) {
      return { bisStandard: 'Footwear IS-17043', bisFrom: '2023-07-01', bisUntil: `Exempted on ${referenceDate}` };
    }
    return {
      bisStandard: aiEntry?.legalRequirementCategory === 'CHEM_COSMETIC' ? 'CDSCO / MSDS (No BIS)' : 'No BIS Mandatory',
      bisFrom: 'N/A (Not under BIS QCO)',
      bisUntil: aiEntry?.legalRequirementCategory === 'NORMAL_GENERAL' ? 'Permanent / No BIS Required' : 'Non-BIS Category',
    };
  };

  const bisTimeline = inferBisDates();
  const bisBadge = bisRequired
    ? `BIS Req (Since ${bisTimeline.bisFrom} • ${bisTimeline.bisStandard})`
    : 'No BIS Mandatory';
  const totalQtyNum = Number(doc.quantity || 0);
  const splitNote =
    loadedQtyNum > 0 && remQtyNum !== null && remQtyNum > 0
      ? `Partly Loaded Receipt: ${loadedQtyNum} CTN Loaded (Container Loading Date), ${remQtyNum} CTN Remaining in Warehouse (Updated with Today Rules)`
      : cargoLocationStatus === 'Goods Delivered'
      ? `Delivered Cargo${contNameClean ? ` [${contNameClean}]` : ''} — Locked at Loading Date ${referenceDate}`
      : cargoLocationStatus === 'In Container (Not Delivered)'
      ? `Loaded in Container${contNameClean ? ` [${contNameClean}]` : ''} — Evaluated One-Time using Loading Date ${referenceDate}`
      : `In Warehouse (${totalQtyNum || remQtyNum || 0} CTN) — Evaluated Today (${todayIso})`;

  const movementReason =
    movementStatus === 'Movement Not Allowed'
      ? isHoldStatus
        ? 'Stopped: Sales Head put this receipt on HOLD. Do not load into any container until hold is removed.'
        : isExplicitlyBanned || evalRes.cargoType === 'copy'
        ? 'Stopped (Banned / IPR): Restricted, banned, or brand-copy item. Loading without authorization risks customs seizure.'
        : 'Stopped (Safety/DG): Lithium battery or high-danger cargo exceeds safe limit without DG permit & UN38.3 certificate.'
      : movementStatus === 'Movement Restricted'
      ? [
          bisRequired ? `BIS certificate (${bisTimeline.bisStandard}, active since ${bisTimeline.bisFrom}) is required.` : '',
          chinaExportTaxFlag ? `China Export Tax / VAT cut (since ${chinaExportTaxSince || '2024-12-01'}) applies.` : '',
          itemNewsCategoryHint === 'CHEM_COSMETIC' ? 'CDSCO & MSDS safety check applies.' : '',
          'Load only 30–50% split per container with complete paperwork.',
        ].filter(Boolean).join(' ')
      : `Allowed: Clean general goods under HSN ${hsnCode} (${gstRate}% GST) with No BIS requirement. Safe to load 100% into containers.`;

  const chinaExportTaxSearchUrl = chinaExportTaxFlag
    ? `https://www.google.com/search?q=${encodeURIComponent(`China export tax VAT rebate ${chinaExportTaxSince || '2024'} ${evalRes.itemUse || doc.english || doc.commodity || ''} ${hsnCode}`)}`
    : '';

  const otherCompliances: string[] = [];
  if (/TOY|PLUSH|BABY|FEEDING|PACK|RETAIL|CONSUMER|BOTTLE|SHOE|FOOTWEAR|LED|ADAPTER|CHARGER/.test(upperTxt)) {
    otherCompliances.push('LMPC MRP');
  }
  if (/LED|SMPS|ADAPTER|CHARGER|BATTERY|LITHIUM|ELECTRON|PCB|SPEAKER|CAMERA/.test(upperTxt)) {
    otherCompliances.push('E-WASTE EPR');
  }
  if (/PLASTIC|SILICONE|BOTTLE|POLYMER|WRAP|BAG/.test(upperTxt)) {
    otherCompliances.push('PLASTIC EPR');
  }
  if (/BLUETOOTH|WIFI|WI-FI|WIRELESS|DRONE|RF|SMARTWATCH|EARBUD/.test(upperTxt)) {
    otherCompliances.push('WPC ETA');
  }

  const complianceTags: string[] = [
    `HSN ${hsnCode}`,
    `IN Tax: BCD ${taxProfile.indiaImportTax.bcdPct}% + SWS 10% + IGST ${taxProfile.indiaImportTax.igstPct}% (~${taxProfile.indiaImportTax.totalEffectivePct}% on ${taxProfile.indiaImportTax.rateBasis.includes('kg') ? '%/kg' : '% CIF'})`,
    `CN Tax: Duty ${taxProfile.chinaExportTax.exportDutyPct}% / Rebate ${taxProfile.chinaExportTax.vatRebatePct}% (${taxProfile.chinaExportTax.rateBasis})`,
    bisRequired ? `BIS REQ Since ${bisTimeline.bisFrom}` : 'NO BIS',
    ...(chinaExportTaxFlag ? [`CN EXPORT TAX Since ${chinaExportTaxSince || '2024-12-01'}`] : []),
    whGroup.groupKey === 'YIWU_GROUP' ? 'CN MODE 1039 (Yiwu)' : 'CN GZ 0110/1039',
    ...otherCompliances,
    ...(itemNewsCategoryHint === 'CHEM_COSMETIC' ? ['CDSCO / MSDS'] : []),
    ...(specialGoods.is_restricted_block ? [`RESTRICTED: ${specialGoods.matched_groups.join(', ')}`] : []),
    ...(specialGoods.copy_ml.copy_verdict === 'CONFIRMED_COPY'
      ? [`COPY GOODS (${specialGoods.copy_ml.copy_probability_pct}% ML)`]
      : specialGoods.copy_ml.copy_verdict === 'POSSIBLE_COPY'
      ? [`POSSIBLE COPY (${specialGoods.copy_ml.copy_probability_pct}%)`]
      : evalRes.cargoType === 'copy'
      ? ['IPR / BRAND NOC']
      : []),
    ...(evalRes.cargoType === 'battery' ? ['UN38.3 DG'] : []),
    ...(wtVal > 0 && volVal > 0 && wtVal / volVal > 260 ? ['SOLAS VGM WEIGHT'] : []),
  ];

  const riskBreakdown = riskCalcSteps.join(' -> ') + ` = ${finalRiskPct}% (${riskLabel})`;

  const chinaRule =
    (chinaExportTaxFlag ? `⚠️ CN EXPORT TAX (Since ${chinaExportTaxSince || '2024-12-01'}): ${chinaExportTaxReason}. ` : '') +
    `${taxProfile.chinaExportTax.summaryLine}. ` +
    (aiEntry?.chinaRuleSimple ||
      weightedPoints.find((p) => /china port/i.test(p.text))?.text ||
      chinaOriginText);
  const indiaRule =
    `${taxProfile.indiaImportTax.summaryLine} (${taxProfile.indiaImportTax.additionalLevy}). ` +
    (aiEntry?.indiaRuleSimple ||
      weightedPoints.find((p) => /india port|bis|cdsco/i.test(p.text))?.text ||
      `India Port: Standard Invoice, Packing List & HSN ${hsnCode} (${gstRate}% GST) Bill of Entry`);

  const exportTaxTagStr = chinaExportTaxFlag ? ` | CN EXPORT TAX (${chinaExportTaxSince || '2024-12-01'})` : '';
  const taxTagCompact = `IN BCD ${taxProfile.indiaImportTax.bcdPct}%+IGST ${taxProfile.indiaImportTax.igstPct}% | CN Exp ${taxProfile.chinaExportTax.exportDutyPct}%/Rebate ${taxProfile.chinaExportTax.vatRebatePct}%`;
  const remark = `Risk: ${finalRiskPct}% (${riskLabel}) | HSN ${hsnCode} | ${taxTagCompact} | ${bisBadge}${exportTaxTagStr} | ${movementStatus} | ${statusTag}\n${sortedPoints.join('\n')}`;

  return {
    remark,
    riskPct: finalRiskPct,
    riskLabel,
    hsnCode,
    gstRate,
    bisRequired,
    bisTag: bisBadge,
    chinaExportTaxFlag,
    chinaExportTaxReason,
    movementStatus,
    cargoLocationStatus,
    referenceDate,
    dateSource,
    details: {
      hsnCode,
      gstRate,
      bisStandard: bisTimeline.bisStandard,
      bisFrom: bisTimeline.bisFrom,
      bisUntil: bisTimeline.bisUntil,
      chinaExportTaxFlag,
      chinaExportTaxReason,
      chinaExportTaxSince,
      chinaExportTaxNotice,
      chinaExportTaxSearchUrl,
      exportTaxTag: chinaExportTaxFlag ? `CN EXPORT TAX (${chinaExportTaxSince || '2024-12-01'})` : '',
      indiaImportTaxSummary: taxProfile.indiaImportTax.summaryLine,
      chinaExportTaxSummary: taxProfile.chinaExportTax.summaryLine,
      indiaImportTaxRatePct: taxProfile.indiaImportTax.totalEffectivePct,
      taxRateBasis: `${taxProfile.indiaImportTax.rateBasis} | ${taxProfile.chinaExportTax.rateBasis}`,
      taxVector: taxProfile.taxVector,
      complianceTags,
      riskBreakdown,
      simpleSummaryLine,
      riskReasons: sortedPoints,
      movementReason,
      chinaRule,
      indiaRule,
      ruleBasis: isActuallyLoadedOrDelivered ? 'loading_date' : 'today_rules',
      referenceDate,
      splitNote,
      aiProvider: aiEntry?.aiProvider || 'customs_ml_rules',
    },
  };
}

let remarkContextCache: { value: RemarkComputationContext; cachedAt: number } | null = null;
const REMARK_CONTEXT_TTL_MS = 180_000;

export async function loadRemarkComputationContext(options?: { forceFresh?: boolean }): Promise<RemarkComputationContext> {
  if (!options?.forceFresh && remarkContextCache && Date.now() - remarkContextCache.cachedAt < REMARK_CONTEXT_TTL_MS) {
    return remarkContextCache.value;
  }
  const [modelState, tradeNews, aiCacheDocs, copyPriors, alertRules] = await Promise.all([
    LoadingPlanModelState.findOne({ modelKey: 'primary_loading_plan_model' }).lean().catch(() => null),
    TradeNewsModel.find({}).sort({ publishedAt: -1 }).limit(120).lean().catch(() => []),
    AiCommodityBisCache.find({}).lean().catch(() => []),
    learnCopyItemMlPriors(Boolean(options?.forceFresh)).catch(() => null),
    ensureDefaultSalesHeadAlertRules().catch(() => []),
  ]);
  const aiBisMap = new Map<string, any>();
  for (const doc of aiCacheDocs as any[]) {
    if (doc.commodityKey) aiBisMap.set(String(doc.commodityKey).toUpperCase(), doc);
  }
  const ctx: RemarkComputationContext = { modelState, tradeNews, aiBisMap, copyPriors, alertRules };
  remarkContextCache = { value: ctx, cachedAt: Date.now() };
  return ctx;
}

/**
 * Verifies any brand-new unknown commodities with AI API (Groq/Gemini) and caches them in MongoDB
 * so new uploaded or created warehouse items always receive accurate BIS & China-India clearance rules.
 */
export async function ensureAiVerificationForCommodities(commodityNames: string[]): Promise<number> {
  const uniqueKeys = new Map<string, string>();
  for (const raw of commodityNames) {
    const s = String(raw || '').trim();
    if (!s || s === 'N/A' || s === '//') continue;
    const k = normalizeCommodityCacheKey(s);
    if (k && !uniqueKeys.has(k)) uniqueKeys.set(k, s);
  }
  if (uniqueKeys.size === 0) return 0;

  const existing = await AiCommodityBisCache.find({
    commodityKey: { $in: Array.from(uniqueKeys.keys()) },
  })
    .select('commodityKey')
    .lean();
  const existingSet = new Set((existing as any[]).map((e) => String(e.commodityKey)));
  const missing = Array.from(uniqueKeys.entries())
    .filter(([k]) => !existingSet.has(k))
    .slice(0, 35);
  if (missing.length === 0) return 0;

  const { text, provider } = await executeDualAiCompletion({
    systemPrompt: `You are an expert India-China Customs & BIS Compliance Officer (2024-2026 rules).
Return ONLY a valid JSON array: [{"i":number,"b":0|1,"c":"TOY|FOOT|ELEC|BAT|CHEM|METAL|IPR|CUST|GEN","m":"A|R|N","r":10..90,"s":"short note"}]
b=1 ONLY when India legally mandates BIS QCO/CRS on import. Generic auto/machine spare parts, bags, fabric, general tools, household plastics, cosmetics/chemicals (use c="CHEM", b=0) do NOT have BIS.`,
    userPrompt: missing.map(([, sample], idx) => `${idx}: ${sample}`).join('\n'),
    temperature: 0.05,
    maxTokens: 1800,
    actionContext: 'sales_bis_verify',
  });
  if (!text) return 0;

  const match = text.match(/\[[\s\S]*\]/);
  if (!match) return 0;
  let parsed: any[] = [];
  try {
    parsed = JSON.parse(match[0]);
  } catch {
    return 0;
  }

  const catMap: Record<string, { full: string; std: string; ym: number; why: string; cn: string; inRule: string }> = {
    TOY: { full: 'TOYS_BIS', std: 'IS 9873', ym: 202101, why: 'Toys require BIS IS-9873 test & English MRP label', cn: 'China Port: HS & carton check OK', inRule: 'India Port: Toys BIS IS-9873 & MRP label mandatory' },
    FOOT: { full: 'FOOTWEAR_BIS', std: 'IS 17043', ym: 202408, why: 'Footwear falls under active India BIS QCO (IS-17043)', cn: 'China Port: Footwear export check OK', inRule: 'India Port: Footwear BIS IS-17043 & box label required' },
    ELEC: { full: 'ELECTRONICS_BIS', std: 'IS 62368', ym: 202301, why: 'Electronics/LED/adapter requires BIS CRS R-Number', cn: 'China Port: Electronics declaration & battery check', inRule: 'India Port: BIS CRS R-Number (IS 62368) required' },
    BAT: { full: 'BATTERY_POWER', std: 'IS 16046', ym: 202208, why: 'Battery/lithium requires UN38.3 DG & BIS IS-16046', cn: 'China Port: UN38.3, DG Cert & charge <=30%', inRule: 'India Port: BIS IS-16046 & IMDG DG check required' },
    CHEM: { full: 'CHEM_COSMETIC', std: 'CDSCO/MSDS', ym: 202012, why: 'Chemical/cosmetic needs China MSDS & India CDSCO NOC (No BIS)', cn: 'China Port: MSDS safety sheet required', inRule: 'India Port: CDSCO NOC & MSDS lab check (No BIS)' },
    METAL: { full: 'METAL_QCO', std: 'BIS Steel/Metal QCO', ym: 202406, why: 'Steel/metal QCO item checked under BIS & weight rules', cn: 'China Port: Export + SOLAS weight check', inRule: 'India Port: Check BIS Metal QCO or spare exemption' },
    IPR: { full: 'BRAND_IPR', std: 'IPR 2007', ym: 200701, why: 'Brand/logo risks Customs IPR hold without brand letter', cn: 'China Port: Brand IP check', inRule: 'India Port: Strict Customs IPR verification (No BIS)' },
    CUST: { full: 'CUSTOMS_SENSITIVE', std: 'RMS Check', ym: 202001, why: 'Subject to random Customs RMS HS/valuation check', cn: 'China Port: Accurate HS & packing declaration', inRule: 'India Port: RMS valuation & invoice check' },
    GEN: { full: 'NORMAL_GENERAL', std: '', ym: 0, why: 'General goods/parts — no BIS, Brand/IPR, or DG requirement', cn: 'China Port: Standard export clearance OK', inRule: 'India Port: No BIS required — easy Green Channel clearance' },
  };

  const ops: any[] = [];
  for (const row of parsed) {
    const pair = missing[Number(row?.i)];
    if (!pair) continue;
    const [key, sample] = pair;
    const tpl = catMap[row.c] || catMap.GEN;
    const bisReq = Boolean(row.b === 1 || row.b === true);
    const mv = row.m === 'N' ? 'Movement Not Allowed' : row.m === 'R' ? 'Movement Restricted' : bisReq ? 'Movement Restricted' : 'Movement Allowed';
    ops.push({
      updateOne: {
        filter: { commodityKey: key },
        update: {
          $set: {
            commodityKey: key,
            sampleName: sample,
            bisRequired: bisReq,
            bisStandard: bisReq ? tpl.std : '',
            bisEffectiveYm: bisReq ? tpl.ym : 0,
            legalRequirementCategory: tpl.full,
            movementRule: mv,
            baseRiskPct: Math.max(8, Math.min(92, Number(row.r || (bisReq ? 68 : 16)))),
            reasonSimple: row.s ? `${tpl.why} (${row.s})` : tpl.why,
            chinaRuleSimple: tpl.cn,
            indiaRuleSimple: tpl.inRule,
            aiProvider: provider,
            verifiedAt: new Date(),
          },
        },
        upsert: true,
      },
    });
  }
  if (ops.length > 0) {
    await AiCommodityBisCache.bulkWrite(ops, { ordered: false }).catch(() => null);
  }
  return ops.length;
}

/**
 * Populates or refreshes timeframe-aware clearance remarks & interactive flag details across WarehouseReceipts
 * and Shipments while keeping the `salesRemarks` field strictly exclusive to manual Sales Head notes.
 * - Remaining warehouse cargo (including Partly Loaded remaining cartons): updated DAILY using Today's rules.
 * - Loaded / Delivered container shipments: evaluated ONE-TIME strictly using Container Loading Date.
 */
export async function backfillAllSalesClearanceRemarks(options?: {
  forceAll?: boolean;
  forceFreshContext?: boolean;
  scope?: 'all' | 'warehouse' | 'shipments';
  receiptFilter?: Record<string, any>;
  shipmentFilter?: Record<string, any>;
  batchLimit?: number;
}): Promise<{
  warehouseProcessed: number;
  warehouseUpdated: number;
  shipmentProcessed: number;
  shipmentUpdated: number;
  skippedAlreadyEvaluated: number;
  clearedAutoSalesRemarks: number;
  totalProcessed: number;
}> {
  const context = await loadRemarkComputationContext({ forceFresh: Boolean(options?.forceFreshContext || options?.forceAll) });
  const forceAll = Boolean(options?.forceAll);
  const scope = options?.scope || 'all';
  const doWh = scope === 'all' || scope === 'warehouse';
  const doSh = scope === 'all' || scope === 'shipments';

  const containers = await Container.find({})
    .select('container loadingDate startDate status isDelivered eta destinationDate deliveryDate')
    .lean();
  const contMetaMap = new Map<string, any>();
  for (const c of containers as any[]) {
    const k = String(c.container || '').trim().toUpperCase();
    if (k) contMetaMap.set(k, c);
  }

  let warehouseUpdated = 0;
  let whProcessed = 0;
  let shipmentUpdated = 0;
  let shProcessed = 0;
  let skippedAlreadyEvaluated = 0;
  let clearedAutoSalesRemarks = 0;
  const now = new Date();

  if (doWh) {
    const allShipsForStage = await Shipment.find({})
      .select('receipt container loadingDate startDate status isDelivered eta destinationDate deliveryDate')
      .lean();
    const shipByReceiptMap = new Map<string, any>();
    for (const sh of allShipsForStage as any[]) {
      const rk = String(sh.receipt || '').trim().toUpperCase();
      if (!rk) continue;
      const prev = shipByReceiptMap.get(rk);
      const shDel = Boolean(sh.isDelivered || /^delivered$/i.test(String(sh.status || '')));
      if (!prev || shDel) shipByReceiptMap.set(rk, sh);
    }

    const whQuery: Record<string, any> = options?.receiptFilter ? { ...options.receiptFilter } : {};
    let whCursor = WarehouseReceipt.find(whQuery).select(
      '_id receipt warehouse date status stockstatus isDelivered deliveryDate unloadStatus goodsReceivedStatus loadedQuantity commodity english chinese notes remarks isLabblerGoods mainMarka subMarka party items goodsItems quantity remainingQuantity weight volume type salesStatus salesRemarks salesRemarksUpdatedBy salesRemarksLockedBySalesHead aiClearanceSummary aiClearanceDetails aiRemarksEvaluatedOnce clearanceRiskPct bisRequired clearanceMovementStatus cargoLocationStatus'
    );
    if (options?.batchLimit && options.batchLimit > 0) {
      whCursor = whCursor.limit(options.batchLimit);
    }
    const whDocs = await whCursor.lean();
    whProcessed = whDocs.length;

    const whOps: any[] = [];
    for (const doc of whDocs as any[]) {
      const mappedShip = shipByReceiptMap.get(String(doc.receipt || '').trim().toUpperCase());
      const contKey = String(mappedShip?.container || '').trim().toUpperCase();
      const contMeta = contKey ? contMetaMap.get(contKey) : null;
      const resolvedLd = parseCleanIsoDate(mappedShip?.loadingDate || contMeta?.loadingDate || contMeta?.startDate || '');
      const remQty = doc.remainingQuantity !== undefined && doc.remainingQuantity !== null ? Number(doc.remainingQuantity) : null;
      const hasWarehouseBalance = !doc.isDelivered && !/^delivered$/i.test(String(doc.status || '')) && (remQty === null || remQty > 0);
      const resolvedDelivered = Boolean(
        doc.isDelivered ||
          /^delivered$/i.test(String(doc.status || '')) ||
          (!hasWarehouseBalance && (mappedShip?.isDelivered || /^delivered$/i.test(String(mappedShip?.status || '')) || contMeta?.isDelivered))
      );

      const isFullyLoadedNoRem = !hasWarehouseBalance && Boolean(mappedShip?.container || resolvedDelivered);
      if (
        !forceAll &&
        isFullyLoadedNoRem &&
        doc.aiRemarksEvaluatedOnce &&
        doc.aiClearanceSummary &&
        (!resolvedLd || doc.aiClearanceDetails?.referenceDate === resolvedLd)
      ) {
        skippedAlreadyEvaluated++;
        continue;
      }

      const comp = buildSimpleEnglishClearanceRemark(doc, {
        isLoaded: isFullyLoadedNoRem,
        forceTodayWarehouseEvaluation: hasWarehouseBalance,
        loadingDate: isFullyLoadedNoRem ? resolvedLd : '',
        receiptDate: doc.date,
        containerName: mappedShip?.container || '',
        containerStatus: contMeta?.status || mappedShip?.status || doc.status || '',
        isDelivered: resolvedDelivered,
        deliveryDate: doc.deliveryDate || mappedShip?.deliveryDate || contMeta?.deliveryDate || '',
        eta: contMeta?.eta || mappedShip?.eta || contMeta?.destinationDate || '',
        context,
      });

      const wasOldAutoSalesRemark =
        !doc.salesRemarksLockedBySalesHead &&
        Boolean(doc.salesRemarks) &&
        (doc.salesRemarksUpdatedBy === 'auto_ml_customs' || /^Risk:\s*\d+%/i.test(String(doc.salesRemarks)));

      if (
        !wasOldAutoSalesRemark &&
        doc.aiClearanceSummary === comp.remark &&
        doc.cargoLocationStatus === comp.cargoLocationStatus &&
        doc.bisRequired === comp.bisRequired &&
        doc.clearanceRiskPct === comp.riskPct &&
        doc.clearanceMovementStatus === comp.movementStatus &&
        doc.aiClearanceDetails?.referenceDate === comp.details.referenceDate
      ) {
        continue;
      }

      const setObj: Record<string, any> = {
        aiClearanceSummary: comp.remark,
        aiClearanceDetails: comp.details,
        clearanceRiskPct: comp.riskPct,
        bisRequired: comp.bisRequired,
        clearanceMovementStatus: comp.movementStatus,
        cargoLocationStatus: comp.cargoLocationStatus,
        aiRemarksEvaluatedAt: now,
        aiRemarksEvaluatedOnce: comp.details.ruleBasis === 'loading_date',
      };
      if (wasOldAutoSalesRemark) {
        setObj.salesRemarks = '';
        setObj.salesRemarksUpdatedBy = '';
        clearedAutoSalesRemarks++;
      }

      whOps.push({
        updateOne: {
          filter: { _id: doc._id },
          update: { $set: setObj },
        },
      });
    }

    if (whOps.length > 0) {
      for (let i = 0; i < whOps.length; i += 400) {
        const chunk = whOps.slice(i, i + 400);
        const r = await WarehouseReceipt.bulkWrite(chunk, { ordered: false });
        warehouseUpdated += r.modifiedCount || chunk.length;
      }
    }
  }

  // 2. Update Shipments (Loaded / In Container / Delivered -> Container Loading Date ONCE)
  if (doSh) {
    const shQuery: Record<string, any> = options?.shipmentFilter ? { ...options.shipmentFilter } : {};
    let shCursor = Shipment.find(shQuery).select(
      '_id receipt container warehouse date loadingDate startDate status isDelivered deliveryDate eta destinationDate unloadStatus commodity english chinese notes remarks isLabblerGoods mainMarka subMarka party goodsItems quantity weight volume type salesStatus salesRemarks salesRemarksUpdatedBy salesRemarksLockedBySalesHead aiClearanceSummary aiClearanceDetails aiRemarksEvaluatedOnce clearanceRiskPct bisRequired clearanceMovementStatus cargoLocationStatus'
    );
    if (options?.batchLimit && options.batchLimit > 0) {
      shCursor = shCursor.limit(options.batchLimit);
    }
    const shDocs = await shCursor.lean();
    shProcessed = shDocs.length;

    const shOps: any[] = [];
    for (const s of shDocs as any[]) {
      const cKey = String(s.container || '').trim().toUpperCase();
      const contMeta = cKey ? contMetaMap.get(cKey) : null;
      const resolvedLoadingDate = parseCleanIsoDate(s.loadingDate || s.startDate) || parseCleanIsoDate(contMeta?.loadingDate || contMeta?.startDate) || '';
      if (
        !forceAll &&
        s.aiRemarksEvaluatedOnce &&
        s.aiClearanceSummary &&
        (!resolvedLoadingDate || s.aiClearanceDetails?.referenceDate === resolvedLoadingDate)
      ) {
        skippedAlreadyEvaluated++;
        continue;
      }
      const resolvedDelivered = Boolean(
        s.isDelivered ||
          /^delivered$/i.test(String(s.status || '')) ||
          contMeta?.isDelivered ||
          /^delivered$/i.test(String(contMeta?.status || ''))
      );

      const comp = buildSimpleEnglishClearanceRemark(s, {
        isLoaded: true,
        loadingDate: resolvedLoadingDate,
        receiptDate: s.date,
        containerName: s.container || contMeta?.container || '',
        containerStatus: contMeta?.status || s.status || '',
        isDelivered: resolvedDelivered,
        deliveryDate: s.deliveryDate || contMeta?.deliveryDate || '',
        eta: contMeta?.eta || s.eta || contMeta?.destinationDate || s.destinationDate || '',
        context,
      });

      const wasOldAutoSalesRemark =
        !s.salesRemarksLockedBySalesHead &&
        Boolean(s.salesRemarks) &&
        (s.salesRemarksUpdatedBy === 'auto_ml_customs' || /^Risk:\s*\d+%/i.test(String(s.salesRemarks)));

      if (
        !wasOldAutoSalesRemark &&
        s.aiClearanceSummary === comp.remark &&
        s.cargoLocationStatus === comp.cargoLocationStatus &&
        s.bisRequired === comp.bisRequired &&
        s.clearanceRiskPct === comp.riskPct &&
        s.clearanceMovementStatus === comp.movementStatus &&
        s.aiClearanceDetails?.referenceDate === comp.details.referenceDate
      ) {
        continue;
      }

      const setObj: Record<string, any> = {
        aiClearanceSummary: comp.remark,
        aiClearanceDetails: comp.details,
        clearanceRiskPct: comp.riskPct,
        bisRequired: comp.bisRequired,
        clearanceMovementStatus: comp.movementStatus,
        cargoLocationStatus: comp.cargoLocationStatus,
        aiRemarksEvaluatedAt: now,
        aiRemarksEvaluatedOnce: true,
      };
      if (wasOldAutoSalesRemark) {
        setObj.salesRemarks = '';
        setObj.salesRemarksUpdatedBy = '';
        clearedAutoSalesRemarks++;
      }

      shOps.push({
        updateOne: {
          filter: { _id: s._id },
          update: { $set: setObj },
        },
      });
    }

    if (shOps.length > 0) {
      for (let i = 0; i < shOps.length; i += 400) {
        const chunk = shOps.slice(i, i + 400);
        const r = await Shipment.bulkWrite(chunk, { ordered: false });
        shipmentUpdated += r.modifiedCount || chunk.length;
      }
    }
  }

  return {
    warehouseProcessed: whProcessed,
    warehouseUpdated,
    shipmentProcessed: shProcessed,
    shipmentUpdated,
    skippedAlreadyEvaluated,
    clearedAutoSalesRemarks,
    totalProcessed: whProcessed + shProcessed,
  };
}

export interface ParsedSalesHeadSignal {
  hasExplicitSignal: boolean;
  explicitRiskPct?: number;
  loadBias: number; // -0.9 .. +0.6
  categoryRiskShift: number; // -15 .. +15
  priorityHold: boolean;
  priorityLoad: boolean;
  summaryTag: string;
}

/**
 * Extracts ML risk & priority signals from manual remarks entered by the Sales Head.
 */
export function parseSalesHeadRemarkSignals(rawRemark?: string): ParsedSalesHeadSignal {
  const txt = String(rawRemark || '').trim();
  if (!txt) {
    return {
      hasExplicitSignal: false,
      loadBias: 0,
      categoryRiskShift: 0,
      priorityHold: false,
      priorityLoad: false,
      summaryTag: 'none',
    };
  }
  const lower = txt.toLowerCase();

  let explicitRiskPct: number | undefined;
  const riskMatch = /(?:risk|clearance\s*risk)[^\d]{0,12}(\d{1,2})\s*%?/i.exec(txt) || /(\d{1,2})\s*%\s*risk/i.exec(txt);
  if (riskMatch) {
    const val = parseInt(riskMatch[1], 10);
    if (!isNaN(val) && val >= 1 && val <= 99) explicitRiskPct = val;
  }

  let loadBias = 0;
  let categoryRiskShift = 0;
  let priorityHold = false;
  let priorityLoad = false;
  const tags: string[] = [];

  if (/\b(hold|wait|stop|do not load|don't load|defer|skip|cancel|pending bis|no bis doc|missing doc|issue)\b/i.test(lower)) {
    loadBias -= 0.75;
    categoryRiskShift += 10;
    priorityHold = true;
    if (explicitRiskPct === undefined) explicitRiskPct = 82;
    tags.push('hold_or_missing_docs');
  } else if (/\b(high risk|very risky|strict bis|customs check|lab test|brand issue|ipr|copy)\b/i.test(lower)) {
    loadBias -= 0.35;
    categoryRiskShift += 8;
    if (explicitRiskPct === undefined) explicitRiskPct = 76;
    tags.push('elevated_customs_risk');
  }

  if (/\b(export\s*tax|china\s*tax|cn\s*export\s*tax|vat\s*rebate|no\s*rebate|export\s*duty|rebate\s*cut)\b/i.test(lower)) {
    loadBias -= 0.25;
    categoryRiskShift += 10;
    if (explicitRiskPct === undefined) explicitRiskPct = 68;
    tags.push('china_export_tax');
  }

  if (/\b(urgent|priority|load first|load asap|fast|dispatch asap|ready to load|top priority)\b/i.test(lower)) {
    loadBias += 0.55;
    priorityLoad = true;
    tags.push('priority_load');
  }
  if (/\b(no bis|bis not required|bis exempt|exempted|safe|low risk|ok to load|clear|approved|green channel|normal cargo)\b/i.test(lower)) {
    loadBias += 0.30;
    categoryRiskShift -= 8;
    if (explicitRiskPct === undefined && !priorityHold) explicitRiskPct = 20;
    tags.push('safe_or_bis_exempt');
  }

  return {
    hasExplicitSignal: Boolean(explicitRiskPct !== undefined || tags.length > 0),
    explicitRiskPct,
    loadBias: Math.max(-0.9, Math.min(0.6, Math.round(loadBias * 100) / 100)),
    categoryRiskShift,
    priorityHold,
    priorityLoad,
    summaryTag: tags.join(',') || 'custom_note',
  };
}

/**
 * Feeds Sales Head manual updates from the Remarks column directly into ML LoadingPlanModelState
 * so future predictions adapt risk scores and loading priority automatically.
 */
export async function recordSalesHeadRemarkMlFeedback(entries: Array<{
  receipt: string;
  warehouse?: string;
  commodity?: string;
  english?: string;
  salesRemarks: string;
  updatedBy?: string;
}>): Promise<{ updatedSignals: number }> {
  if (!Array.isArray(entries) || entries.length === 0) return { updatedSignals: 0 };

  const msDoc: any = await LoadingPlanModelState.findOne({ modelKey: 'primary_loading_plan_model' });
  if (!msDoc) return { updatedSignals: 0 };

  const cal: any = msDoc.feedbackCalibration || (msDoc.feedbackCalibration = {});
  const itemLoadBias: Record<string, number> = cal.itemLoadBias || (cal.itemLoadBias = {});
  const catBias: Record<string, number> = cal.categoryLoadBias || (cal.categoryLoadBias = {});
  const shRiskOverrides: Record<string, number> = cal.salesHeadRiskOverrides || (cal.salesHeadRiskOverrides = {});
  const shCatRiskShift: Record<string, number> = cal.salesHeadCategoryRiskShift || (cal.salesHeadCategoryRiskShift = {});

  let updatedSignals = 0;
  for (const e of entries) {
    if (!e.receipt || !e.salesRemarks) continue;
    if (e.updatedBy === 'auto_ml_customs') continue;

    const sig = parseSalesHeadRemarkSignals(e.salesRemarks);
    const evalRes = evaluateItemCustomsRisk({
      commodity: e.commodity || e.english || '',
      english: e.english || e.commodity || '',
      warehouse: e.warehouse || '',
    });

    const recKey = String(e.receipt).trim().toUpperCase();
    const whGroup = resolveWarehouseGroup(e.warehouse || '').groupKey;
    const itemKey = `${whGroup}::${recKey}`;

    if (sig.hasExplicitSignal) {
      itemLoadBias[itemKey] = sig.loadBias;
      itemLoadBias[recKey] = sig.loadBias;
      if (sig.explicitRiskPct !== undefined) {
        shRiskOverrides[recKey] = sig.explicitRiskPct;
      }
      if (sig.categoryRiskShift !== 0) {
        const prevShift = Number(shCatRiskShift[evalRes.itemCategory] || 0);
        shCatRiskShift[evalRes.itemCategory] = Math.max(-20, Math.min(20, prevShift * 0.7 + sig.categoryRiskShift * 0.3));
        const prevCatBias = Number(catBias[evalRes.itemCategory] || 0);
        catBias[evalRes.itemCategory] = Math.max(-0.5, Math.min(0.5, Math.round((prevCatBias * 0.8 + sig.loadBias * 0.2) * 1000) / 1000));
      }
      updatedSignals++;
    }
  }

  if (updatedSignals > 0) {
    cal.lastSalesHeadRemarkSyncAt = new Date();
    msDoc.markModified('feedbackCalibration');
    await msDoc.save();
  }
  return { updatedSignals };
}

/**
 * 150-Iteration Cross-Validated & Empirical-Bayes Regularized Clearance Risk, Invoicing & HS Model Trainer
 * Prevents overfitting via 80/20 holdout splits across up to 250 iterations (default 150x),
 * L2 shrinkage (k = 12) per HS chapter & category, and weight clamping [-6, +8].
 */
export async function tuneClearanceRiskMlModel(options: { iterations?: number; triggerSource?: string } = {}) {
  const iterations = Math.max(1, Math.min(250, options.iterations || 150));
  const shrinkageK = 12;

  const [msDoc, receipts, shipments] = await Promise.all([
    LoadingPlanModelState.findOne({ modelKey: 'primary_loading_plan_model' }),
    WarehouseReceipt.find({})
      .select('english commodity clearanceRiskPct bisRequired salesRate mainMarka remainingQuantity quantity status aiClearanceDetails')
      .limit(3500)
      .lean(),
    Shipment.find({})
      .select('english commodity clearanceRiskPct rate mainMarka status isDelivered')
      .limit(3500)
      .lean(),
  ]);

  const samples: Array<{
    hsChapter: string;
    category: string;
    riskPct: number;
    hasHoldOrRisk: number;
    rateNum: number;
    rateUnit: string;
    englishKey: string;
  }> = [];

  for (const r of [...receipts, ...shipments] as any[]) {
    const label = String(r.english || r.commodity || '').trim();
    if (!label) continue;
    const evalRes = evaluateItemCustomsRisk({ english: r.english, commodity: r.commodity });
    const hsn = String(r.aiClearanceDetails?.hsnCode || evalRes.hsnCode || '9997');
    const ch = hsn.slice(0, 2);
    const risk = Number(r.clearanceRiskPct || evalRes.riskScore || 20);
    const rateRaw = String(r.salesRate || r.rate || '').trim();
    const rateMatch = rateRaw.match(/(\d+(?:\.\d+)?)/);
    const rateNum = rateMatch ? parseFloat(rateMatch[1]) : 0;
    const rateUnit = /kg/i.test(rateRaw) ? 'KG' : /ctn|box/i.test(rateRaw) ? 'CTN' : /cbm/i.test(rateRaw) ? 'CBM' : 'UNIT';
    samples.push({
      hsChapter: ch,
      category: evalRes.itemCategory,
      riskPct: risk,
      hasHoldOrRisk: risk >= 55 ? 1 : 0,
      rateNum,
      rateUnit,
      englishKey: label.toUpperCase().slice(0, 40),
    });
  }

  const prevMetrics: any = (msDoc as any)?.featureWeights?.clearanceCvMetrics || {};
  let globalPrior = Number(prevMetrics.globalPrior || 28);
  let trainMaeSum = 0;
  let valMaeSum = 0;
  const hsChapterRiskRates: Record<string, { sampleCount: number; avgRiskPct: number; smoothedRiskShift: number }> = {};

  for (let iter = 1; iter <= iterations; iter++) {
    const trainSet: typeof samples = [];
    const valSet: typeof samples = [];
    for (let i = 0; i < samples.length; i++) {
      if ((i * 13 + iter * 7) % 10 < 2) valSet.push(samples[i]);
      else trainSet.push(samples[i]);
    }
    const trainMean = trainSet.reduce((s, x) => s + x.riskPct, 0) / (trainSet.length || 1);
    const lr = 1 / iter;
    globalPrior = iter === 1 ? trainMean : globalPrior * (1 - lr) + trainMean * lr;

    // Fit shrunk per-HS chapter map on train split
    const buckets: Record<string, number[]> = {};
    for (const x of trainSet) {
      if (!buckets[x.hsChapter]) buckets[x.hsChapter] = [];
      buckets[x.hsChapter].push(x.riskPct);
    }
    const foldPred = (ch: string) => {
      const arr = buckets[ch];
      if (!arr || !arr.length) return trainMean;
      const n = arr.length;
      const alpha = n / (n + shrinkageK);
      const rawMean = arr.reduce((a, b) => a + b, 0) / n;
      return alpha * rawMean + (1 - alpha) * trainMean;
    };

    const tMae = trainSet.reduce((s, x) => s + Math.abs(x.riskPct - foldPred(x.hsChapter)), 0) / (trainSet.length || 1);
    const vMae = valSet.reduce((s, x) => s + Math.abs(x.riskPct - foldPred(x.hsChapter)), 0) / (valSet.length || 1);
    trainMaeSum += tMae;
    valMaeSum += vMae;
  }

  // Final regularized per-HS chapter map across full dataset (L2 shrinkage k = 12, shift clamped [-6, +8])
  const finalBuckets: Record<string, number[]> = {};
  for (const x of samples) {
    if (!finalBuckets[x.hsChapter]) finalBuckets[x.hsChapter] = [];
    finalBuckets[x.hsChapter].push(x.riskPct);
  }
  for (const [ch, arr] of Object.entries(finalBuckets)) {
    const n = arr.length;
    const alpha = n / (n + shrinkageK);
    const rawMean = arr.reduce((a, b) => a + b, 0) / n;
    const regularizedMean = alpha * rawMean + (1 - alpha) * globalPrior;
    const shift = Math.max(-6, Math.min(8, Math.round((regularizedMean - globalPrior) * 0.25)));
    hsChapterRiskRates[ch] = {
      sampleCount: n,
      avgRiskPct: Number(regularizedMean.toFixed(1)),
      smoothedRiskShift: shift,
    };
  }

  // Also compile Sales Head historical pricing priors (by commodity & HS chapter)
  const priceMap: Record<string, number[]> = {};
  for (const x of samples) {
    if (x.rateNum <= 0) continue;
    if (!priceMap[x.hsChapter]) priceMap[x.hsChapter] = [];
    priceMap[x.hsChapter].push(x.rateNum);
  }
  const hsChapterPriceStats: Record<string, { count: number; min: number; median: number; max: number }> = {};
  for (const [ch, arr] of Object.entries(priceMap)) {
    const s = [...arr].sort((a, b) => a - b);
    hsChapterPriceStats[ch] = {
      count: s.length,
      min: s[0],
      median: s[Math.floor(s.length / 2)],
      max: s[s.length - 1],
    };
  }

  const avgTrainMae = Number((trainMaeSum / iterations).toFixed(2));
  const avgValMae = Number((valMaeSum / iterations).toFixed(2));
  const overfitGapPct = Number(Math.abs(avgValMae - avgTrainMae).toFixed(2));
  const cumulativeIterations = Number(prevMetrics.cumulativeIterations || 0) + iterations;

  if (msDoc) {
    const fw: any = msDoc.featureWeights || (msDoc.featureWeights = {});
    fw.hsChapterRiskRates = hsChapterRiskRates;
    fw.hsChapterPriceStats = hsChapterPriceStats;
    fw.clearanceCvMetrics = {
      iterationsCompleted: iterations,
      cumulativeIterations,
      globalPrior: Number(globalPrior.toFixed(2)),
      shrinkageK,
      samplesCount: samples.length,
      avgTrainMaePct: avgTrainMae,
      avgValMaePct: avgValMae,
      overfitGapPct,
      trainedAt: new Date().toISOString(),
      triggerSource: options.triggerSource || 'manual_150_iter_tune',
    };
    msDoc.markModified('featureWeights');
    await msDoc.save();
  }

  return {
    iterationsCompleted: iterations,
    cumulativeIterations,
    samplesCount: samples.length,
    hsChaptersLearned: Object.keys(hsChapterRiskRates).length,
    pricedHsChapters: Object.keys(hsChapterPriceStats).length,
    avgTrainMaePct: avgTrainMae,
    avgValMaePct: avgValMae,
    overfitGapPct,
  };
}

/**
 * Autonomous Nightly 12:00 AM Midnight IST Customs ML & Inventory Tagging Agent:
 * 1. Fetches live international trade/customs/threat news (`fetchAndStoreTradeNews`).
 * 2. Retrains Copy-Goods ML priors (`learnCopyItemMlPriors(true)`) & 80-iteration Regularized Clearance Risk ML (`tuneClearanceRiskMlModel`).
 * 3. Re-tags ALL Available-to-Load Warehouse Balance items strictly using TODAY'S India-China customs rules, BIS, Chinese Export Tax, Indian Import Tax, Copy & Restricted status.
 * 4. Syncs ALL Loaded Container Shipments strictly according to their Container `loadingDate`.
 */
export async function runNightlyCustomsMlTaggingAgent(options?: { forceAll?: boolean }) {
  const newsRes = await fetchAndStoreTradeNews().catch(() => null);
  const mlTuneRes = await tuneClearanceRiskMlModel({
    iterations: 80,
    triggerSource: 'nightly_12am_ist_customs_ml_agent',
  }).catch(() => null);
  const tagRes = await backfillAllSalesClearanceRemarks({
    forceAll: Boolean(options?.forceAll),
    forceFreshContext: true,
    scope: 'all',
  });
  return {
    newsFetched: newsRes ? true : false,
    mlTune: mlTuneRes,
    tagging: tagRes,
  };
}

