/**
 * India & China Customs Rules Engine + Cargo Risk & HSN Inference
 * Evaluates each warehouse item for:
 *  - India Import Customs rules (CBIC/ICEGATE RMS, BIS QCO, IPR/Copy, IMDG/Battery, High-Duty/Labeller)
 *  - China Export Customs rules (1039 Yiwu vs Guangzhou General Trade, DG/Battery, Brand/Copy, Road Weight)
 *  - Safe partial-loading split fractions so risky cargo is never concentrated into a single container
 */
import { inferHsnByItemName } from '@/lib/hsnCatalog';

export type CargoTypeNormalized = 'normal' | 'custom' | 'copy' | 'battery';
export type RiskLevel = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

export interface ICustomsEvaluation {
  cargoType: CargoTypeNormalized;
  itemCategory: string;
  itemUse: string;
  hsnCode: string;
  gstRate: number;
  riskLevel: RiskLevel;
  riskScore: number; // 0..100
  isRisky: boolean;
  requiresPartialLoad: boolean;
  recommendedMaxFractionPerContainer: number; // e.g. 0.35..1.0
  maxSingleItemCbmInContainer: number; // e.g. 12..68
  indiaCustomsRule: string;
  chinaCustomsRule: string;
  chinaExportTaxFlag: boolean;
  chinaExportTaxReason: string;
  chinaExportTaxSince: string;
  chinaExportTaxNotice: string;
  riskReasons: string[];
}

export interface IWarehouseGroupInfo {
  groupKey: 'YIWU_GROUP' | 'GUANGZHOU_GROUP' | string;
  label: string;
  city: string;
  warehouses: string[];
  canCombineWarehouses: boolean;
  portOfLoading: string;
}

export function canonicalizeMlWarehouseName(warehouseName?: string): string {
  const raw = String(warehouseName || '').trim();
  if (!raw) return '';
  const upper = raw.toUpperCase();
  if (
    upper.includes('RS-21') ||
    upper.includes('RS21') ||
    upper.includes('GUANGZHOU') ||
    upper.includes('NANSHA') ||
    upper === 'GZ' ||
    raw.includes('广州') ||
    raw.includes('九边')
  ) {
    return 'RS-21';
  }
  if (upper.includes('AS-14') || upper.includes('AS14')) return 'AS-14';
  if (upper.includes('YW-55') || upper.includes('YW55')) return 'YW-55';
  if (upper.includes('KS-29') || upper.includes('KS29') || upper.includes('GZ-SEA') || upper.includes('GZSEA')) return 'KS-29';
  return upper;
}

/**
 * Warehouse Group Resolver:
 * - YIWU_GROUP: AS-14 & YW-55 (and Yiwu) are both in Yiwu, so their cargo CAN share one container plan.
 * - GUANGZHOU_GROUP: RS-21 (and Guangzhou/GZ) is one unified warehouse in Guangzhou, getting its own separate container plan(s).
 */
export function resolveWarehouseGroup(warehouseName: string, cityHint?: string): IWarehouseGroupInfo {
  const upper = String(warehouseName || '').toUpperCase().trim();
  const cityUpper = String(cityHint || '').toUpperCase().trim();

  if (
    upper.includes('AS-14') ||
    upper.includes('AS14') ||
    upper.includes('YW-55') ||
    upper.includes('YW55') ||
    upper.includes('YIWU') ||
    upper === 'YW' ||
    cityUpper.includes('YIWU')
  ) {
    return {
      groupKey: 'YIWU_GROUP',
      label: 'Yiwu Cluster (AS-14 + YW-55 Combined)',
      city: 'Yiwu',
      warehouses: ['AS-14', 'YW-55'],
      canCombineWarehouses: true,
      portOfLoading: 'Ningbo / Shanghai, China',
    };
  }

  if (
    upper.includes('RS-21') ||
    upper.includes('RS21') ||
    upper.includes('GUANGZHOU') ||
    upper === 'GZ' ||
    cityUpper.includes('GUANGZHOU')
  ) {
    return {
      groupKey: 'GUANGZHOU_GROUP',
      label: 'Guangzhou Cluster (RS-21 Only)',
      city: 'Guangzhou',
      warehouses: ['RS-21'],
      canCombineWarehouses: false,
      portOfLoading: 'Guangzhou / Nansha, China',
    };
  }

  const clean = upper || 'OTHER';
  return {
    groupKey: `${clean}_GROUP`,
    label: `${warehouseName || 'China'} Warehouse`,
    city: cityHint || warehouseName || 'China',
    warehouses: [warehouseName || clean],
    canCombineWarehouses: false,
    portOfLoading: 'China Port',
  };
}

/**
 * 40ft Container Physical Targets & Safe Limits (as specified by operations)
 */
export const FORTY_FT_SPECS = {
  targetCbm: 68.0, // Full 40ft space utilization target (68 CBM)
  minAcceptableCbm: 63.0,
  maxCbm: 68.5, // slight packing tolerance around 68 CBM
  tareWeightKg: 3750, // 3,700 - 3,800 kg empty container tare
  minTareWeightKg: 3700,
  maxTareWeightKg: 3800,
  recommendedMaxPayloadKg: 28000, // Full 28 ton payload target
  hardMaxPayloadKg: 28750, // absolute max payload (28.75 ton)
  minGrossWeightKg: 30480,
  maxGrossWeightKg: 32500, // container tare + cargo <= 32,500 kg
};

export function normalizeCargoType(rawType?: string): CargoTypeNormalized {
  const t = String(rawType || '').toLowerCase().trim();
  if (t.includes('battery') || t.includes('lithium') || t.includes('dg')) return 'battery';
  if (t.includes('copy') || t.includes('brand') || t.includes('replica')) return 'copy';
  if (t.includes('custom') || t.includes('rms') || t.includes('bis')) return 'custom';
  return 'normal';
}

export function classifyItemCategory(rawText: string): string {
  const upper = String(rawText || '').toUpperCase();
  if (!upper) return 'GENERAL';
  if (/BATTERY|POWER BANK|JUMP STARTER|CELL|LITHIUM|INVERTER|SOLAR/.test(upper)) return 'BATTERY_POWER';
  if (/LED|LIGHT|LAMP|PCB|CHARGER|ADAPTER|SMPS|POWER SUPPLY|CAPACITOR|REMOTE|EARBUD|BLUETOOTH|SPEAKER|CAMERA|ELECTRON|MOTOR|PRINTER|DRYER|WATCH/.test(upper)) {
    return 'ELECTRONICS_BIS';
  }
  if (/TOY|DOLL|PUZZLE|GAME|KIDS|PLUSH/.test(upper)) return 'TOYS_BIS';
  if (/SHOE|FOOTWEAR|SLIPPER|SANDAL|BOOT|INSOLE/.test(upper)) return 'FOOTWEAR_BIS';
  if (/COSMETIC|PERFUME|CREAM|LIPSTICK|SERUM|BEAUTY|CHEMICAL|LIQUID|INK|GLUE|POWDER|TATTOO/.test(upper)) {
    return 'CHEM_COSMETIC';
  }
  if (/ALUMINUM|STEEL|PIPE|VALVE|BEARING|SCREW|HARDWARE|TOOL|MACHINE|AUTO|MOTORCYCLE|VEHICLE|TIRE|WHEEL|REGULATOR|IGNITION/.test(upper)) {
    return 'HARDWARE_AUTO';
  }
  if (/CLOTH|GARMENT|T-SHIRT|FABRIC|TEXTILE|BAG|HANDBAG|TOTE|LUGGAGE|CARPET|RUG|SOCKS|CAP|CURTAIN/.test(upper)) {
    return 'TEXTILE_BAGS';
  }
  if (/PLASTIC|MOLD|BOTTLE|SILICONE|FURNITURE|KITCHEN|TIMER|FRAME/.test(upper)) {
    return 'PLASTIC_HOME';
  }
  return 'GENERAL';
}

/**
 * Evaluates a warehouse receipt (or shipment) against India & China customs rules.
 */
export function evaluateItemCustomsRisk(
  doc: {
    commodity?: string;
    english?: string;
    chinese?: string;
    notes?: string;
    remarks?: string;
    salesRemarks?: string;
    party?: string;
    type?: string;
    isLabblerGoods?: boolean;
    mainMarka?: string;
    subMarka?: string;
    packaging?: string;
    warehouse?: string;
    remainingQuantity?: number;
    quantity?: number;
    remainingVolume?: number | string;
    volume?: number | string;
    remainingWeight?: number | string;
    weight?: number | string;
    items?: Array<{ itemName?: string; chinese?: string; english?: string; remarks?: string; mainMarka?: string }>;
    goodsItems?: Array<{ name?: string; remarks?: string }>;
  },
  options?: {
    newsHasCustomsAlert?: boolean;
    feedbackRiskOverride?: number;
  }
): ICustomsEvaluation {
  const itemTextParts = [
    doc.english,
    doc.commodity,
    doc.chinese,
    doc.packaging,
    doc.notes,
    doc.remarks,
    doc.salesRemarks,
    ...(Array.isArray(doc.items) ? doc.items.map((i) => `${i.itemName || ''} ${i.english || ''} ${i.chinese || ''} ${i.remarks || ''} ${i.mainMarka || ''}`) : []),
    ...(Array.isArray(doc.goodsItems) ? doc.goodsItems.map((g) => `${g.name || ''} ${g.remarks || ''}`) : []),
  ]
    .filter(Boolean)
    .join(' ');

  const upperText = itemTextParts.toUpperCase();
  const markaText = `${doc.mainMarka || ''} ${doc.subMarka || ''} ${doc.party || ''}`.toUpperCase();
  const explicitType = normalizeCargoType(doc.type);
  const category = classifyItemCategory(itemTextParts);
  const hsnMatch = inferHsnByItemName(doc.english || doc.commodity || 'General Goods') || {
    hsnCode: '9997',
    itemName: 'COMMERCIAL GOODS & MISCELLANEOUS CARGO',
    category: 'General Cargo',
    gstRate: 18,
  };

  const riskReasons: string[] = [];
  let riskScore = 12; // baseline safe general cargo
  let inferredType: CargoTypeNormalized = explicitType;

  // 1. Explicit type signals (strongest signal from operations/loader team)
  if (explicitType === 'battery') {
    riskScore = Math.max(riskScore, 88);
    riskReasons.push('Marked as BATTERY / DG cargo');
  } else if (explicitType === 'copy') {
    riskScore = Math.max(riskScore, 84);
    riskReasons.push('Marked as COPY / Branded IP sensitive cargo');
  } else if (explicitType === 'custom') {
    riskScore = Math.max(riskScore, 74);
    riskReasons.push('Marked as CUSTOM / RMS inspection sensitive cargo');
  }

  // 2. Labeller / special remarks check
  if (doc.isLabblerGoods || /LABEL|LABBLER|BRAND|LOGO|STICKER|COPY|ORIGINAL|CUSTOM|CHECK|RISK|FRAGILE|LIQUID|BATTERY|POWDER/i.test(`${doc.remarks || ''} ${doc.notes || ''}`)) {
    riskScore += 16;
    riskReasons.push('Labeller / special remarks noted in warehouse record');
    if (inferredType === 'normal' && /BRAND|COPY|LOGO/i.test(`${doc.remarks || ''} ${doc.notes || ''}`)) {
      inferredType = 'copy';
    }
  }

  // 3. India Customs BIS QCO / DGFT / WPC / IPR Rules
  let indiaRule = 'Standard CBIC General Cargo — Normal Green-Channel Profile';
  if (/BATTERY|LITHIUM|JUMP STARTER|POWER BANK|SOLAR/.test(upperText)) {
    riskScore = Math.max(riskScore, 86);
    if (inferredType === 'normal') inferredType = 'battery';
    indiaRule = 'India DG / BIS IS-16046 Lithium Cell & IMDG Segregation (SoC <= 30%, SOLAS VGM Strict) — Load max 1 lot partly';
    riskReasons.push('Battery/Power storage triggers DG, SoC <= 30% & BIS screening at Indian port');
  } else if (inferredType === 'copy' || /REPLICA|FIRST COPY|NIKE|ADIDAS|APPLE|SAMSUNG|GUCCI|LV\b|ROLEX|SONY|JBL/.test(`${upperText} ${markaText}`)) {
    riskScore = Math.max(riskScore, 85);
    inferredType = 'copy';
    indiaRule = 'India Customs IPR (Intellectual Property Rights) Rules 2007 — Split across containers to avoid RMS 100% hold';
    riskReasons.push('Brand/Copy IPR sensitivity at Indian Customs');
  } else if (/TOY|DOLL|RATTLE|KIDS GAME|PLUSH/.test(upperText)) {
    riskScore = Math.max(riskScore, 76);
    if (inferredType === 'normal') inferredType = 'custom';
    indiaRule = 'India Toys QCO (BIS IS-9873 Mandatory + LMPC Label) — High RMS lab-sampling probability; load partly';
    riskReasons.push('Toys require BIS QCO compliance in India');
  } else if (/SHOE|FOOTWEAR|SLIPPER|SANDAL|BOOT/.test(upperText)) {
    riskScore = Math.max(riskScore, 72);
    if (inferredType === 'normal') inferredType = 'custom';
    indiaRule = 'India Footwear BIS QCO (IS-17043 / IS-15844 Mandatory) — Do not concentrate full lot in 1 container';
    riskReasons.push('Footwear covered under India BIS Quality Control Order');
  } else if (/LED|SMPS|POWER SUPPLY|ADAPTER|CHARGER|REMOTE|BLUETOOTH|EARBUD|DRONE|WIRELESS|RF|CAMERA|PCB|CAPACITOR|TATTOO/.test(upperText)) {
    riskScore = Math.max(riskScore, 64);
    indiaRule = 'India BIS CRS (IS/IEC 62368-1:2023 Electronics) & WPC RF Rule + ICEGATE Pre-Verified R-No — Mix lightly with filler';
    riskReasons.push('Electronics/LED/RF subject to BIS CRS (62368-1) or WPC scrutiny');
  } else if (/COSMETIC|PERFUME|CREAM|SERUM|CHEMICAL|LIQUID|INK|GLUE|POWDER/.test(upperText)) {
    riskScore = Math.max(riskScore, 78);
    if (inferredType === 'normal') inferredType = 'custom';
    indiaRule = 'India CDSCO Cosmetic/Chemical NOC & Hazmat Screening — Split partly across containers';
    riskReasons.push('Cosmetic/Liquid/Chemical triggers CDSCO & lab check');
  } else if (
    /(COIL|BILLET|INGOT|SHEET|ROD|BAR|PIPE|STEEL|ALUMINUM|ALUMINIUM)/.test(upperText) &&
    !/\b(SPARE PART|SPARES|DOOR HANDLE|HINGE|CLIP|FASTENER|WASHER)\b/.test(upperText)
  ) {
    riskScore = Math.max(riskScore, 42);
    indiaRule = 'India Steel/Metal BIS FMCS (from 2024-06-01) & Anti-Dumping Check + SOLAS VGM Heavy Weight Balancing';
  } else if (/\b(SPARE|BEARING|VALVE|AUTO|MOTORCYCLE|IGNITION|MACHINE PART)\b/.test(upperText)) {
    riskScore = Math.max(riskScore, 26);
    indiaRule = 'Industrial / Auto Spare Parts (Non-BIS Spare Exemption unless electrical/safety critical) — Check Invoice & HSN cleanly';
  }

  // 4. China Export Customs Rules & China Export Tax / VAT Rebate Cancellation Detection
  //    (Yiwu GACC Mode 1039 vs Guangzhou 0110 + China MOF Export Duty / VAT Rebate Cuts updated over time)
  let chinaExportTaxFlag = false;
  let chinaExportTaxReason = '';
  let chinaExportTaxSince = '';
  let chinaExportTaxNotice = '';
  if (/\b(EXPORT\s*TAX|EXPORT\s*DUTY|VAT\s*REBATE|NO\s*REBATE|TAX\s*REBATE\s*CUT|EXPORT\s*TARIFF)\b/.test(upperText)) {
    chinaExportTaxFlag = true;
    chinaExportTaxSince = '2024-12-01';
    chinaExportTaxNotice = 'China MOF/SAT Announcement No. 15 of 2024 & Export Tax Flag';
    chinaExportTaxReason = 'Explicit China Export Tax / VAT Rebate tag noted in cargo remarks';
  } else if (/\b(SOLAR|PHOTOVOLTAIC|PV\s*PANEL|PV\s*MODULE|SILICON\s*WAFER|POLYSILICON)\b/.test(upperText)) {
    chinaExportTaxFlag = true;
    chinaExportTaxSince = '2024-12-01';
    chinaExportTaxNotice = 'China MOF/SAT Announcement No. 15 of 2024 (PV VAT rebate cut 13% -> 9%)';
    chinaExportTaxReason = 'Solar / PV category impacted by China Export VAT Rebate cuts from Dec 1, 2024 (verify supplier tax rate)';
  } else if (/\b(LITHIUM|LI-ION|LIFEPO4|BATTERY\s*CELL|ENERGY\s*STORAGE|GRAPHITE|ANODE)\b/.test(upperText)) {
    chinaExportTaxFlag = true;
    chinaExportTaxSince = '2024-12-01';
    chinaExportTaxNotice = 'China MOF/SAT Announcement No. 15 of 2024 (Battery rebate cut 13% -> 9%; Graphite control Dec 2023)';
    chinaExportTaxReason = 'Lithium Battery / Graphite cell subject to China Export VAT Rebate cut (since Dec 1, 2024) & GACC DG check';
  } else if (/\b(ALUMINUM\s*INGOT|ALUMINIUM\s*BILLET|COPPER\s*ROD|BRASS\s*BILLET|STEEL\s*BILLET|FERRO|RARE\s*EARTH|GALLIUM|GERMANIUM|ANTIMONY|TUNGSTEN|MAGNESIUM|QUARTZ)\b/.test(upperText)) {
    chinaExportTaxFlag = true;
    chinaExportTaxSince = '2024-12-01';
    chinaExportTaxNotice = 'China MOF/SAT Announcement No. 15 of 2024 (Aluminum/Copper 13% rebate cancelled) & MOFCOM Critical Minerals';
    chinaExportTaxReason = 'Aluminum / Copper / Metals / Critical Minerals subject to China Export Tax or 13% VAT rebate removal from Dec 1, 2024';
  } else if (/\b(FERTILIZER|UREA|PHOSPHATE|POTASH|BIODIESEL|USED\s*COOKING\s*OIL)\b/.test(upperText)) {
    chinaExportTaxFlag = true;
    chinaExportTaxSince = '2024-12-01';
    chinaExportTaxNotice = 'China MOF/SAT Announcement No. 15 of 2024 (UCO rebate cancelled Dec 2024) / GACC CIQ Fertilizer Rule (Oct 2021)';
    chinaExportTaxReason = 'Fertilizer / Refined Biofuel / Chemical subject to China Export Tax, rebate removal & quota inspection';
  }

  const whGroup = resolveWarehouseGroup(doc.warehouse || '');
  let chinaRule =
    whGroup.groupKey === 'YIWU_GROUP'
      ? 'China GACC Mode 1039 Yiwu Market Procurement Export — Mixed Consumer Consolidation Allowed (AS-14 + YW-55)'
      : 'China GACC Guangzhou/Nansha General Export (Mode 0110/1039) — Standard Commodity & VGM Declaration';

  if (inferredType === 'battery') {
    chinaRule = 'China GACC UN3480/3481 DG Rule: Mode 1039 Discouraged for Bulk Li-Ion; Requires UN38.3 + 危包证 (DG Cert) + Carrier SoC <= 30%';
  } else if (inferredType === 'copy') {
    chinaRule = 'China GACC Customs IP / Brand Protection Inspection — Keep copy ratio minimal & split across containers';
  } else if (inferredType === 'custom' || riskScore >= 65) {
    chinaRule =
      whGroup.groupKey === 'YIWU_GROUP'
        ? 'China Yiwu 1039 Customs Inspection + Carrier VGM Rule — Keep multi-HSN balance & limit risky share <= 25%'
        : 'China Guangzhou/Nansha Customs RMS + Carrier Pre-Screening — Split large high-risk lot across containers';
  }

  if (chinaExportTaxFlag) {
    riskScore = Math.max(riskScore + 10, 62);
    chinaRule = `⚠️ CHINA EXPORT TAX / VAT REBATE ALERT: ${chinaExportTaxReason}. ${chinaRule}`;
    riskReasons.push(`CN Export Tax Alert: ${chinaExportTaxReason}`);
  }

  if (options?.newsHasCustomsAlert && riskScore >= 50) {
    riskScore = Math.min(100, riskScore + 8);
    riskReasons.push('Active customs/RMS news alert increases clearance scrutiny');
  }

  if (options?.feedbackRiskOverride !== undefined) {
    riskScore = Math.max(0, Math.min(100, Math.round(riskScore * 0.6 + options.feedbackRiskOverride * 0.4)));
  }

  riskScore = Math.min(100, Math.max(5, Math.round(riskScore)));

  const riskLevel: RiskLevel =
    riskScore >= 80 ? 'CRITICAL' : riskScore >= 60 ? 'HIGH' : riskScore >= 35 ? 'MEDIUM' : 'LOW';

  const isRisky = riskLevel === 'CRITICAL' || riskLevel === 'HIGH' || inferredType !== 'normal';

  // Determine partial loading protection:
  // "riskt item we load partly - jis time risk hai usko ek sath load nahi kar taki clearn dikt na aye"
  const remQty = Number(doc.remainingQuantity ?? doc.quantity ?? 0);
  const requiresPartialLoad = isRisky && remQty > 1;

  let recommendedMaxFractionPerContainer = 1.0;
  let maxSingleItemCbmInContainer = 35.0;

  if (inferredType === 'battery' || riskLevel === 'CRITICAL') {
    recommendedMaxFractionPerContainer = remQty >= 10 ? 0.3 : remQty >= 4 ? 0.5 : 1.0;
    maxSingleItemCbmInContainer = 6.0;
  } else if (inferredType === 'copy') {
    recommendedMaxFractionPerContainer = remQty >= 10 ? 0.35 : remQty >= 4 ? 0.5 : 1.0;
    maxSingleItemCbmInContainer = 10.0;
  } else if (inferredType === 'custom' || riskLevel === 'HIGH') {
    recommendedMaxFractionPerContainer = remQty >= 10 ? 0.4 : remQty >= 4 ? 0.6 : 1.0;
    maxSingleItemCbmInContainer = 14.0;
  } else if (riskLevel === 'MEDIUM') {
    recommendedMaxFractionPerContainer = remQty >= 200 ? 0.65 : 1.0;
    maxSingleItemCbmInContainer = 24.0;
  }

  return {
    cargoType: inferredType,
    itemCategory: category,
    itemUse: `${hsnMatch.category} — ${hsnMatch.itemName}`,
    hsnCode: hsnMatch.hsnCode,
    gstRate: hsnMatch.gstRate,
    riskLevel,
    riskScore,
    isRisky,
    requiresPartialLoad,
    recommendedMaxFractionPerContainer,
    maxSingleItemCbmInContainer,
    indiaCustomsRule: indiaRule,
    chinaCustomsRule: chinaRule,
    chinaExportTaxFlag,
    chinaExportTaxReason,
    chinaExportTaxSince,
    chinaExportTaxNotice,
    riskReasons,
  };
}
