/**
 * Government of India - National Informatics Centre (NIC)
 * Official E-Way Bill Bulk Generation JSON Schema Builder
 * Standard format for bulk upload on https://ewaybillgst.gov.in
 */

import { getStateCode } from './states';
import { autoDetectPincodeFromAddress, extractPincodeFromAddress } from './pincodeUtils';

/**
 * Clean & sanitize vehicle number to uppercase without spaces, hyphens, or underscores
 * (e.g., 'DL 01 AB 1234' -> 'DL01AB1234')
 */
export function sanitizeVehicleNumber(veh?: string): string {
  if (!veh) return '';
  return String(veh).replace(/[\s\-_]/g, '').toUpperCase();
}

export interface EWayBillItemPayload {
  itemNo: number;
  productName: string;
  productDesc: string;
  hsnCode: string | number;
  quantity: number;
  qtyUnit: string;
  taxableAmount: number;
  sgstRate: number;
  cgstRate: number;
  igstRate: number;
  cessRate: number;
  cessNonAdvol: number;
}

export interface EWayBillEntryPayload {
  userGstin?: string;
  supplyType: 'O' | 'I' | string; // Outward or Inward
  subSupplyType: number | string; // 1..12 (1 Supply, 2 Import, 3 Export, 4 Job Work, 5 SKD/CKD, etc.)
  subSupplyDesc?: string;
  docType: 'INV' | 'BIL' | 'CHL' | 'BOE' | 'CNT' | 'OTH' | string; // Tax Invoice, Bill of Supply, Challan, BOE, etc.
  docNo: string; // Invoice / Bill / BOE / Challan Number
  docDate: string; // DD/MM/YYYY
  transType?: number; // 1: Regular, 2: Bill To-Ship To, 3: Bill From-Dispatch From, 4: Combination
  transactionType?: number;
  fromGstin: string;
  fromTrdName: string;
  fromAddr1: string;
  fromAddr2: string;
  fromPlace: string;
  actualFromStateCode: number; // e.g. 7 for Delhi
  actFromStateCode?: number;
  fromPincode: number; // e.g. 110042
  fromStateCode: number; // e.g. 7 for Delhi
  toGstin: string; // 'URP' for unregistered or 15-digit GSTIN
  toTrdName: string;
  toAddr1: string;
  toAddr2: string;
  toPlace: string;
  toPincode: number; // e.g. 110036
  actualToStateCode: number; // e.g. 7 for Delhi
  actToStateCode?: number;
  toStateCode: number; // e.g. 7 for Delhi
  totalValue: number; // Total Taxable Value
  cgstValue: number;
  sgstValue: number;
  igstValue: number;
  cessValue: number;
  TotNonAdvolVal?: number; // 0
  OthValue?: number; // 0
  totInvValue: number; // Grand Total Invoice Value
  transMode: number | string; // 1: Road, 2: Rail, 3: Air, 4: Ship
  transDistance: number; // 0 (or in KM)
  transporterName: string;
  transporterId: string;
  transDocNo: string;
  transDocDate: string;
  vehicleNo: string; // e.g. "DL01LAH5192"
  vehicleType: string; // 'R' or 'O' (ODC), else ''
  mainHsnCode: string; // e.g. "94039900"
  itemList: EWayBillItemPayload[];
}

export interface EWayBillJsonContainer {
  version: string;
  billLists: EWayBillEntryPayload[];
}

/**
 * Format a Date or date string to DD/MM/YYYY for the E-Way Bill portal
 */
export function formatEWayBillDate(dateInput?: string | Date): string {
  const d = dateInput ? new Date(dateInput) : new Date();
  if (isNaN(d.getTime())) {
    const now = new Date();
    const dd = String(now.getDate()).padStart(2, '0');
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const yyyy = now.getFullYear();
    return `${dd}/${mm}/${yyyy}`;
  }
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yyyy = d.getFullYear();
  return `${dd}/${mm}/${yyyy}`;
}

/**
 * Extract or auto-detect 6-digit Indian PIN code from address string
 * (handles explicit 6-digit PINs, spaced PINs like "110 085", and locality/city names like "Okhla Phase II" or "Kundli, Sonipat")
 */
export function extractPincode(address?: string, fallback: number = 110006): number {
  if (!address) return fallback;
  const explicit = extractPincodeFromAddress(address);
  if (explicit) {
    const pin = parseInt(explicit, 10);
    if (!isNaN(pin) && pin >= 100000 && pin <= 999999) return pin;
  }
  const detected = autoDetectPincodeFromAddress(address);
  if (detected?.pincode) {
    const pin = parseInt(detected.pincode, 10);
    if (!isNaN(pin) && pin >= 100000 && pin <= 999999) return pin;
  }
  return fallback;
}

/**
 * Official NIC E-Way Bill Standard UQC Unit Codes & Spelling-Similarity UQC Matcher
 * Matches typed unit against standard UQCs & aliases via exact/prefix/Levenshtein distance;
 * ONLY falls back to 'OTH' (Others) when no close spelling match exists.
 */
export const NIC_STANDARD_UQCS = new Set([
  'BAG', 'BAL', 'BDL', 'BKL', 'BOU', 'BOX', 'BTL', 'BUN', 'CAN', 'CBM',
  'CCM', 'CMS', 'CTN', 'DOZ', 'DRM', 'GGK', 'GMS', 'GRS', 'GYD', 'KGS',
  'KLR', 'KME', 'LTR', 'MLT', 'MTR', 'MTS', 'NOS', 'OTH', 'PAC', 'PCS',
  'PKT', 'PRS', 'QTL', 'ROL', 'SET', 'SQF', 'SQM', 'SQY', 'TBS', 'TGM',
  'THD', 'TON', 'TUB', 'UGS', 'UNT', 'YDS',
]);

const NIC_UQC_ALIASES: Record<string, string[]> = {
  BAG: ['BAG', 'BAGS', 'SACK', 'SACKS', 'BORI', 'BORIYA'],
  BAL: ['BAL', 'BALE', 'BALES', 'GATHRI'],
  BDL: ['BDL', 'BUNDLE', 'BUNDLES', 'BUNDL'],
  BOX: ['BOX', 'BOXES', 'BX', 'BOKS', 'PETI'],
  BTL: ['BTL', 'BOTTLE', 'BOTTLES', 'BOTL'],
  BUN: ['BUN', 'BUNCH', 'BUNCHES'],
  CAN: ['CAN', 'CANS', 'JERRYCAN'],
  CBM: ['CBM', 'M3', 'CUBICMETER', 'CUBICMETRE'],
  CCM: ['CCM', 'CC'],
  CMS: ['CM', 'CMS', 'CENTIMETER', 'CENTIMETRE'],
  CTN: ['CTN', 'CTNS', 'CARTON', 'CARTONS', 'CARTN', 'CARTOON', 'CRTN'],
  DOZ: ['DOZ', 'DOZEN', 'DOZENS', 'DZ', 'DARJAN'],
  DRM: ['DRM', 'DRUM', 'DRUMS', 'BARREL', 'BARRELS'],
  GMS: ['GM', 'GMS', 'GRAM', 'GRAMS', 'GRAMME'],
  GRS: ['GRS', 'GROSS'],
  KGS: ['KG', 'KGS', 'KILO', 'KILOS', 'KILOGRAM', 'KILOGRAMS', 'KILOGRAMME'],
  LTR: ['LTR', 'LTRS', 'LITER', 'LITERS', 'LITRE', 'LITRES'],
  MLT: ['ML', 'MLT', 'MILLILITER', 'MILLILITRE'],
  MTR: ['MTR', 'MTRS', 'METER', 'METERS', 'METRE', 'METRES'],
  MTS: ['MT', 'MTS', 'METRICTON', 'TONNE', 'TONNES'],
  NOS: ['NO', 'NOS', 'NUMBER', 'NUMBERS', 'NUM', 'QTY'],
  PAC: ['PAC', 'PACK', 'PACKS', 'PACKING'],
  PCS: ['PC', 'PCS', 'PIECE', 'PIECES', 'PEICE', 'PEICES', 'PICE', 'PIC', 'PICS'],
  PKT: ['PKT', 'PKTS', 'PACKET', 'PACKETS', 'PAKCET', 'POUCH', 'POUCHES'],
  PRS: ['PR', 'PRS', 'PAIR', 'PAIRS', 'JODI'],
  QTL: ['QTL', 'QTLS', 'QUINTAL', 'QUINTALS', 'KWINTAL'],
  ROL: ['ROL', 'ROLS', 'ROLL', 'ROLLS', 'ROOL', 'ROLE', 'ROLES'],
  SET: ['SET', 'SETS'],
  SQF: ['SQF', 'SQFT', 'SQUAREFEET', 'SQUAREFOOT'],
  SQM: ['SQM', 'SQMT', 'SQUAREMETER', 'SQUAREMETRE'],
  TBS: ['TBS', 'TAB', 'TABS', 'TABLET', 'TABLETS'],
  THD: ['THD', 'THOUSAND'],
  TON: ['TON', 'TONS'],
  TUB: ['TUB', 'TUBE', 'TUBES', 'TYRE', 'PIPE'],
  UNT: ['UNT', 'UNIT', 'UNITS'],
  YDS: ['YD', 'YDS', 'YARD', 'YARDS', 'GAZ'],
};

function levenshteinDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const dp: number[] = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    let prev = i - 1;
    dp[0] = i;
    for (let j = 1; j <= n; j++) {
      const temp = dp[j];
      if (a[i - 1] === b[j - 1]) {
        dp[j] = prev;
      } else {
        dp[j] = 1 + Math.min(prev, dp[j], dp[j - 1]);
      }
      prev = temp;
    }
  }
  return dp[n];
}

export function matchCustomUnitToNicUqc(rawUnit?: string): {
  uqc: string;
  matchedBy: 'exact' | 'alias' | 'spelling' | 'other';
  matchedToken?: string;
} {
  const clean = String(rawUnit || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!clean) return { uqc: 'PCS', matchedBy: 'exact', matchedToken: 'PCS' };

  if (NIC_STANDARD_UQCS.has(clean)) {
    return { uqc: clean, matchedBy: 'exact', matchedToken: clean };
  }

  // Exact alias check
  for (const [uqc, aliases] of Object.entries(NIC_UQC_ALIASES)) {
    if (aliases.includes(clean)) {
      return { uqc, matchedBy: 'alias', matchedToken: clean };
    }
  }

  // Substring / prefix match for multi-word units (e.g. "PLASTIC ROLLS" -> ROL)
  if (clean.length >= 4) {
    for (const [uqc, aliases] of Object.entries(NIC_UQC_ALIASES)) {
      for (const alias of aliases) {
        if (alias.length >= 3 && (clean.includes(alias) || (clean.length >= 4 && alias.startsWith(clean)))) {
          return { uqc, matchedBy: 'alias', matchedToken: alias };
        }
      }
    }
  }

  // Spelling similarity (Levenshtein distance)
  let bestUqc = 'OTH';
  let bestDist = Infinity;
  let bestRatio = Infinity;
  let bestAlias = '';

  for (const [uqc, aliases] of Object.entries(NIC_UQC_ALIASES)) {
    for (const alias of aliases) {
      if (Math.abs(clean.length - alias.length) > 2) continue;
      const dist = levenshteinDistance(clean, alias);
      const maxLen = Math.max(clean.length, alias.length);
      const ratio = dist / maxLen;
      const maxAllowed = maxLen <= 3 ? 1 : maxLen <= 6 ? 2 : 2;
      if (dist <= maxAllowed && (ratio < bestRatio || (ratio === bestRatio && dist < bestDist))) {
        bestDist = dist;
        bestRatio = ratio;
        bestUqc = uqc;
        bestAlias = alias;
      }
    }
  }

  if (bestUqc !== 'OTH' && bestRatio <= 0.45) {
    return { uqc: bestUqc, matchedBy: 'spelling', matchedToken: bestAlias };
  }

  return { uqc: 'OTH', matchedBy: 'other' };
}

export function normalizeNicUqcUnit(rawUnit?: string, mappedUqc?: string): string {
  const override = String(mappedUqc || '').trim().toUpperCase();
  if (override && override !== 'OTH' && NIC_STANDARD_UQCS.has(override)) {
    return override;
  }
  const matched = matchCustomUnitToNicUqc(rawUnit);
  if (matched.uqc !== 'OTH') return matched.uqc;
  if (override && NIC_STANDARD_UQCS.has(override)) return override;
  return 'OTH';
}

/**
 * Splits full invoice number cleanly
 */
export function splitAddress(fullAddress?: string): { addr1: string; addr2: string; place: string } {
  if (!fullAddress || !fullAddress.trim()) {
    return {
      addr1: 'SHOP NO -17/18, MAIN ROAD',
      addr2: 'SADAR BAZAR',
      place: 'DELHI',
    };
  }

  const clean = fullAddress.trim().replace(/\s+/g, ' ');
  const parts = clean.split(',').map((p) => p.trim()).filter(Boolean);

  let place = 'DELHI';
  // Try to find locality or city
  for (let i = parts.length - 1; i >= 0; i--) {
    const pt = parts[i].toUpperCase();
    if (pt.includes('DELHI') || pt.includes('NEW DELHI')) {
      place = 'DELHI';
      break;
    } else if (pt.length >= 3 && !/^\d+$/.test(pt)) {
      place = pt.slice(0, 50);
      break;
    }
  }

  if (parts.length === 1) {
    return {
      addr1: parts[0].slice(0, 100),
      addr2: '',
      place,
    };
  }

  const mid = Math.ceil(parts.length / 2);
  const addr1 = parts.slice(0, mid).join(', ').slice(0, 100);
  const addr2 = parts.slice(mid).join(', ').slice(0, 100);

  return { addr1, addr2, place };
}

/**
 * Clean and format vehicle number for NIC portal (must not contain spaces or special chars)
 */
export function formatVehicleNumber(vNo?: string): string {
  if (!vNo) return '';
  return vNo.replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
}

/**
 * Transform a BillItem or bill object into an NIC Government-compliant E-Way Bill entry
 */
export function convertBillToEWayEntry(bill: any): EWayBillEntryPayload {
  // Use separate E-Way invoice number if provided, else invoiceNumber, else billNumber, else receipt
  const rawDocNo = bill.eWayInvoiceNumber || bill.invoiceNumber || bill.billNumber || bill.receipt || Date.now().toString().slice(-6);
  const docNo = String(rawDocNo).trim();
  const docDate = formatEWayBillDate(bill.createdAt || new Date());

  // Supplier / Seller Details
  const fromGstin = (bill.sellerGstin || '07AABCD1234E1Z5').trim().toUpperCase();
  const fromTrdName = (bill.sellerName || 'NORDEX INTERNATIONAL').trim().slice(0, 100);
  const sellerAddr = splitAddress(bill.sellerAddress || 'SHOP NO 1, MAIN ROAD, SADAR BAZAR, DELHI - 110006');
  const fromPincode = bill.sellerPincode ? parseInt(bill.sellerPincode, 10) || 110006 : extractPincode(bill.sellerAddress, 110006);
  const fromStateCode = parseInt(getStateCode(bill.sellerStateCode || bill.sellerState || 'Delhi') || '7', 10);

  // Recipient / Consignee Details
  const isUnregistered =
    bill.purchaserRegistrationType === 'Unregistered' ||
    !bill.purchaserGstin ||
    bill.purchaserGstin.trim().toUpperCase() === 'URP';

  const toGstin = isUnregistered ? 'URP' : String(bill.purchaserGstin || bill.consigneeGstin || bill.buyerGstin).trim().toUpperCase();
  const toTrdName = String(bill.purchaserName || bill.consigneeName || bill.buyerName || bill.party || 'General Party').trim().slice(0, 100);
  const consigneeAddrFull =
    bill.deliveryAddress ||
    bill.consigneeAddress ||
    bill.purchaserAddress ||
    bill.buyerAddress ||
    bill.destination ||
    'SHOP NO -17/18, MAIN ROAD, SADAR BAZAR, DELHI - 110006';
  const toAddr = splitAddress(consigneeAddrFull);
  const explicitToPin = Number(
    String(bill.deliveryPincode || bill.consigneePincode || '').replace(/\D/g, '').slice(0, 6)
  );
  const explicitBuyerPin = Number(
    String(bill.purchaserPincode || bill.buyerPincode || '').replace(/\D/g, '').slice(0, 6)
  );
  // Strict priority: exact deliveryAddress PIN first, then consigneeAddress, then purchaser/buyer/destination
  const deliveryAddrOnly = String(bill.deliveryAddress || '').trim();
  const consigneeAddrOnly = String(bill.consigneeAddress || '').trim();
  const fallbackAddrOnly = [bill.purchaserAddress, bill.buyerAddress, bill.destination].filter(Boolean).join(', ');
  const detectedFromDelivery = deliveryAddrOnly
    ? extractPincode(`${deliveryAddrOnly} ${bill.consigneeState || ''}`, 0)
    : 0;
  const detectedFromConsignee = !detectedFromDelivery && consigneeAddrOnly
    ? extractPincode(`${consigneeAddrOnly} ${bill.consigneeState || ''}`, 0)
    : 0;
  const detectedToEntry = autoDetectPincodeFromAddress(
    deliveryAddrOnly || consigneeAddrOnly || `${fallbackAddrOnly} ${bill.consigneeState || bill.purchaserState || bill.buyerState || ''}`
  );
  const toPincode =
    explicitToPin >= 100000 && explicitToPin <= 999999
      ? explicitToPin
      : detectedFromDelivery >= 100000
      ? detectedFromDelivery
      : detectedFromConsignee >= 100000
      ? detectedFromConsignee
      : explicitBuyerPin >= 100000 && explicitBuyerPin <= 999999
      ? explicitBuyerPin
      : extractPincode(`${fallbackAddrOnly} ${bill.destination || ''}`, 110006);
  const toStateCode = parseInt(
    getStateCode(
      bill.consigneeStateCode ||
        bill.purchaserStateCode ||
        bill.buyerStateCode ||
        bill.consigneeState ||
        bill.purchaserState ||
        bill.buyerState ||
        detectedToEntry?.stateCode ||
        detectedToEntry?.state ||
        (toGstin !== 'URP' && /^\d{2}/.test(toGstin) ? toGstin.slice(0, 2) : 'Delhi')
    ) || '7',
    10
  );

  const actToStateCode = parseInt(
    getStateCode(
      bill.deliveryStateCode ||
        bill.shippingStateCode ||
        bill.consigneeStateCode ||
        bill.purchaserStateCode ||
        bill.buyerStateCode ||
        bill.deliveryState ||
        bill.consigneeState ||
        bill.purchaserState ||
        bill.buyerState ||
        detectedToEntry?.stateCode ||
        detectedToEntry?.state ||
        String(toStateCode)
    ) || String(toStateCode),
    10
  );

  const isDelhiIntra = fromStateCode === toStateCode;

  // Items List
  const items: any[] = Array.isArray(bill.items) && bill.items.length > 0 ? bill.items : [];
  const rawIgstRate = Number(bill.igst) || 18;

  let itemList: EWayBillItemPayload[] = [];

  if (items.length > 0) {
    itemList = items.map((it: any, idx: number) => {
      const itQty = Number(it.quantity) || 1;
      const itRate = Number(it.rate) || 0;
      const itAmt = Number(it.amount) || Number((itQty * itRate).toFixed(2)) || 0;
      const rawHsn = String(it.hsnCode || bill.hsnCode || '94039900').replace(/\D/g, '');
      const desc = String(it.description || bill.commodity || 'COMMERCIAL GOODS').trim().slice(0, 100);

      const itUnit = String(it.unit || bill.billingUnit || 'CTN').trim().toUpperCase();
      const qtyUnit = normalizeNicUqcUnit(itUnit, it.ewayUnit || bill.ewayUnit);
      const customNote = !NIC_STANDARD_UQCS.has(itUnit) && itUnit !== qtyUnit ? `${desc} (${itUnit})` : 'Other';

      return {
        itemNo: it.itemNo || idx + 1,
        productName: desc,
        productDesc: String(customNote).slice(0, 100),
        hsnCode: rawHsn,
        quantity: itQty,
        qtyUnit,
        taxableAmount: itAmt,
        sgstRate: isDelhiIntra ? Number((rawIgstRate / 2).toFixed(2)) : 0,
        cgstRate: isDelhiIntra ? Number((rawIgstRate / 2).toFixed(2)) : 0,
        igstRate: isDelhiIntra ? 0 : rawIgstRate,
        cessRate: 0,
        cessNonAdvol: 0,
      };
    });
  } else {
    const itQty = Number(bill.quantityPcs) || Number(bill.quantityKg) || Number(bill.totalCartons) || 1;
    const itAmt = Number(bill.taxableValue) || 0;
    const rawHsn = String(bill.hsnCode || '94039900').replace(/\D/g, '');
    const desc = String(bill.commodity || 'COMMERCIAL GOODS').trim().slice(0, 100);

    const bUnit = String(bill.billingUnit || 'CTN').trim().toUpperCase();
    const qtyUnit = normalizeNicUqcUnit(bUnit, bill.ewayUnit);

    itemList = [
      {
        itemNo: 1,
        productName: desc,
        productDesc: !NIC_STANDARD_UQCS.has(bUnit) && bUnit !== qtyUnit ? `${desc} (${bUnit})` : 'Other',
        hsnCode: rawHsn,
        quantity: itQty,
        qtyUnit,
        taxableAmount: itAmt,
        sgstRate: isDelhiIntra ? Number((rawIgstRate / 2).toFixed(2)) : 0,
        cgstRate: isDelhiIntra ? Number((rawIgstRate / 2).toFixed(2)) : 0,
        igstRate: isDelhiIntra ? 0 : rawIgstRate,
        cessRate: 0,
        cessNonAdvol: 0,
      },
    ];
  }

  // Values calculation
  const totalTaxable = itemList.reduce((acc, it) => acc + (it.taxableAmount || 0), 0) || Number(bill.taxableValue || 0);
  const cgstVal = isDelhiIntra ? Number(((totalTaxable * (rawIgstRate / 2)) / 100).toFixed(2)) : 0;
  const sgstVal = isDelhiIntra ? Number(((totalTaxable * (rawIgstRate / 2)) / 100).toFixed(2)) : 0;
  const igstVal = isDelhiIntra ? 0 : Number(((totalTaxable * rawIgstRate) / 100).toFixed(2));
  const totalInvoiceVal = Number((totalTaxable + cgstVal + sgstVal + igstVal).toFixed(2)) || Number(bill.totalAmount || 0);

  // Vehicle and Part-B / Transporter resolution
  const cleanVehicleNo = formatVehicleNumber(bill.vehicleNumber);
  const hasVehicle = Boolean(cleanVehicleNo && cleanVehicleNo.length >= 4);

  // Dispatch From Address (uses sellerDispatchAddress if changed, else seller's registered address)
  const dispatchAddrFull = String(
    bill.sellerDispatchAddress ||
      bill.dispatchAddress ||
      bill.sellerAddress ||
      'ground floor, house no. 371 plot no. 319, Badli Road, Badli Sub Post Office, Badli, New Delhi'
  ).trim();
  const dispatchCity = String(
    bill.sellerDispatchCity || bill.dispatchCity || bill.sellerCity || ''
  ).trim();
  const actFromStateCode = parseInt(
    getStateCode(
      bill.sellerDispatchStateCode ||
        bill.dispatchStateCode ||
        bill.sellerStateCode ||
        bill.sellerState ||
        'Delhi'
    ) || String(fromStateCode),
    10
  );

  const explicitDispatchPin = Number(
    String(bill.sellerDispatchPincode || bill.dispatchPincode || '').replace(/\D/g, '').slice(0, 6)
  );
  const detectedFromDispatchAddr = dispatchAddrFull ? extractPincode(dispatchAddrFull, 0) : 0;
  let resolvedFromPincode =
    explicitDispatchPin >= 100000 && explicitDispatchPin <= 999999
      ? explicitDispatchPin
      : detectedFromDispatchAddr >= 100000
      ? detectedFromDispatchAddr
      : bill.sellerPincode
      ? parseInt(bill.sellerPincode, 10)
      : extractPincode(bill.sellerAddress, 110042);
  if (!resolvedFromPincode || (resolvedFromPincode === 110006 && dispatchAddrFull.toLowerCase().includes('badli'))) {
    resolvedFromPincode = 110042;
  }

  // NIC transactionType:
  // 1 = Regular, 2 = Bill To - Ship To, 3 = Bill From - Dispatch From, 4 = Combination of 2 and 3
  const dispatchStateDiffers = fromStateCode !== actFromStateCode;
  const shippingStateDiffers = toStateCode !== actToStateCode;
  const computedTransactionType =
    dispatchStateDiffers && shippingStateDiffers
      ? 4
      : shippingStateDiffers
      ? 2
      : dispatchStateDiffers
      ? 3
      : 1;
  const finalTransactionType = Number(bill.transactionType || bill.transType) || computedTransactionType;

  const mainHsnCode = String(itemList[0]?.hsnCode || bill.hsnCode || '94039900').replace(/\D/g, '');

  return {
    userGstin: fromGstin,
    supplyType: 'O',
    subSupplyType: 1, // Official NIC integer
    subSupplyDesc: '',
    docType: 'INV',
    docNo: docNo.slice(0, 16),
    docDate,
    transactionType: finalTransactionType,
    transType: finalTransactionType,
    fromGstin,
    fromTrdName,
    fromAddr1: dispatchAddrFull.slice(0, 120),
    fromAddr2: String(resolvedFromPincode),
    fromPlace: dispatchCity.slice(0, 50),
    actualFromStateCode: actFromStateCode,
    actFromStateCode,
    fromPincode: resolvedFromPincode,
    fromStateCode,
    toGstin,
    toTrdName,
    toAddr1: (consigneeAddrFull || 'SHOP NO.17/18 MAIN ROAD, Delhi').trim().slice(0, 120),
    toAddr2: '',
    toPlace: '',
    toPincode,
    actualToStateCode: actToStateCode,
    actToStateCode,
    toStateCode,
    totalValue: Number(totalTaxable.toFixed(2)),
    cgstValue: cgstVal,
    sgstValue: sgstVal,
    igstValue: igstVal,
    cessValue: 0,
    TotNonAdvolVal: 0,
    OthValue: 0,
    totInvValue: totalInvoiceVal,
    transMode: 1, // Road (integer)
    transDistance: parseInt(String(bill.distance || bill.transDistance || '0'), 10) || 0,
    transporterName: hasVehicle ? '' : (bill.transporterName || fromTrdName || 'Self').trim(),
    transporterId: hasVehicle ? '' : (bill.transporterId || fromGstin || '').trim(),
    transDocNo: '',
    transDocDate: '',
    vehicleNo: cleanVehicleNo,
    vehicleType: hasVehicle ? 'R' : '',
    mainHsnCode,
    itemList,
  };
}

/**
 * Builds standard Government E-Way Bill JSON structure for single or multiple bills
 */
export function buildEWayBillJson(bills: any | any[]): EWayBillJsonContainer {
  const billArray = Array.isArray(bills) ? bills : [bills];
  const entries = billArray.filter(Boolean).map(convertBillToEWayEntry);

  return {
    version: '1.0.0621',
    billLists: entries,
  };
}

/**
 * Downloads the Government-compliant E-Way Bill JSON file directly to user's computer
 */
export function downloadEWayBillJson(bills: any | any[], customFilename?: string): void {
  const container = buildEWayBillJson(bills);
  const jsonString = JSON.stringify(container, null, 2);

  let filename = customFilename;
  if (!filename) {
    if (Array.isArray(bills) && bills.length > 1) {
      filename = `ewaybill_bulk_${bills.length}_invoices.json`;
    } else {
      const first = Array.isArray(bills) ? bills[0] : bills;
      const doc = first?.billNumber || first?.receipt || 'invoice';
      filename = `ewaybill_${String(doc).replace(/[^a-zA-Z0-9_-]/g, '_')}.json`;
    }
  }

  const blob = new Blob([jsonString], { type: 'application/json;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.setAttribute('download', filename);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

function normalizeNicDateString(rawDate?: string): string {
  const s = String(rawDate || '').trim();
  if (!s) return formatEWayBillDate(new Date());
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(s)) return s;
  const iso = s.match(/^(\d{4})[-/](\d{2})[-/](\d{2})/);
  if (iso) return `${iso[3]}/${iso[2]}/${iso[1]}`;
  return formatEWayBillDate(s);
}

/**
 * Normalizes a single E-Way Bill JSON entry of ANY type:
 * - Outward (O) or Inward (I)
 * - Supply (1), Import (2), Export (3), Job Work (4), SKD/CKD (5), Job Work Return (6), Sales Return (7), Own Use (9), Line Sales (10), Others (8/12)
 * - Document Types: INV, BIL, CHL, BOE, CNT, OTH
 * - Transaction Types: 1 (Regular), 2 (Bill To-Ship To), 3 (Bill From-Dispatch From), 4 (Combination)
 * - Transport Modes: 1 (Road), 2 (Rail), 3 (Air), 4 (Ship)
 */
export function normalizeSingleEwayJsonEntry(raw: Record<string, any>): Record<string, any> {
  const e = { ...(raw || {}) };
  const supplyTypeRaw = String(e.supplyType || 'O').trim().toUpperCase();
  const supplyType = supplyTypeRaw === 'I' || supplyTypeRaw === 'INWARD' ? 'I' : 'O';
  const subSupplyType = Number(e.subSupplyType) || (supplyType === 'I' && String(e.docType || '').toUpperCase() === 'BOE' ? 2 : 1);
  const docType = String(e.docType || (subSupplyType === 2 ? 'BOE' : subSupplyType === 4 ? 'CHL' : 'INV'))
    .trim()
    .toUpperCase();

  const fromStateCode = Number(e.fromStateCode || e.actualFromStateCode || 7) || 7;
  const toStateCode = Number(e.toStateCode || e.actualToStateCode || fromStateCode || 7) || 7;
  const actualFromStateCode = Number(e.actualFromStateCode || e.actFromStateCode || (fromStateCode === 99 ? toStateCode : fromStateCode));
  const actualToStateCode = Number(e.actualToStateCode || e.actToStateCode || (toStateCode === 99 ? fromStateCode : toStateCode));

  let transactionType = Number(e.transactionType || e.transType || 1) || 1;
  // Import Purchase (supplyType='I', subSupplyType=2, fromStateCode=99, actFromStateCode=Indian Port State):
  // NIC error 643 rejects Regular (1) when fromStateCode != actFromStateCode; Dispatch From Port (3) passes cleanly!
  if (fromStateCode === 99 && actualFromStateCode !== 99 && transactionType === 1) {
    transactionType = toStateCode !== actualToStateCode ? 4 : 3;
  }
  const cleanVehicle = sanitizeVehicleNumber(e.vehicleNo || e.vehicleNumber || '');
  const transMode = String(e.transMode || (cleanVehicle ? '1' : '1'));

  const rawItems = Array.isArray(e.itemList) && e.itemList.length > 0 ? e.itemList : [
    {
      itemNo: 1,
      productName: e.productName || 'Commercial Cargo',
      productDesc: e.productDesc || e.productName || 'Commercial Cargo',
      hsnCode: e.mainHsnCode || e.hsnCode || '9997',
      quantity: Number(e.quantity || 1),
      qtyUnit: normalizeNicUqcUnit(e.qtyUnit || 'PCS'),
      taxableAmount: Number(e.totalValue || 0),
      cgstRate: Number(e.cgstRate || 0),
      sgstRate: Number(e.sgstRate || 0),
      igstRate: Number(e.igstRate || 18),
      cessRate: Number(e.cessRate || 0),
      cessNonAdvol: Number(e.cessNonAdvol || 0),
    },
  ];

  const normalizedItems = rawItems.map((it: any, idx: number) => ({
    ...it,
    itemNo: Number(it.itemNo || idx + 1),
    productName: String(it.productName || it.description || 'Commercial Goods').trim().slice(0, 100),
    productDesc: String(it.productDesc || it.productName || it.description || 'Commercial Goods').trim().slice(0, 100),
    hsnCode: Number(String(it.hsnCode || e.mainHsnCode || '9997').replace(/\D/g, '')) || 9997,
    quantity: Number(it.quantity || 1),
    qtyUnit: normalizeNicUqcUnit(it.qtyUnit || it.unit || 'PCS'),
    taxableAmount: Number(it.taxableAmount || it.amount || 0),
    cgstRate: Number(it.cgstRate || 0),
    sgstRate: Number(it.sgstRate || 0),
    igstRate: Number(it.igstRate || 0),
    cessRate: Number(it.cessRate || 0),
    cessNonAdvol: Number(it.cessNonAdvol || 0),
  }));

  const totalValue =
    e.totalValue !== undefined
      ? Number(e.totalValue)
      : Number(normalizedItems.reduce((s: number, it: any) => s + Number(it.taxableAmount || 0), 0).toFixed(2));
  const cgstValue = Number(e.cgstValue || 0);
  const sgstValue = Number(e.sgstValue || 0);
  const igstValue = Number(e.igstValue || 0);
  const cessValue = Number(e.cessValue || 0);
  const othValue = Number(e.OthValue || 0);
  const totInvValue =
    e.totInvValue !== undefined
      ? Number(e.totInvValue)
      : Number((totalValue + cgstValue + sgstValue + igstValue + cessValue + othValue).toFixed(2));

  const fromAddrCombined = `${e.fromAddr1 || ''} ${e.fromAddr2 || ''} ${e.fromPlace || ''}`.trim();
  const toAddrCombined = `${e.toAddr1 || ''} ${e.toAddr2 || ''} ${e.toPlace || ''}`.trim();
  const addrDetectedFromPin = fromAddrCombined ? extractPincode(fromAddrCombined, 0) : 0;
  const addrDetectedToPin = toAddrCombined ? extractPincode(toAddrCombined, 0) : 0;
  const rawFromPin = Number(String(e.fromPincode || '').replace(/\D/g, '').slice(0, 6)) || 0;
  const rawToPin = Number(String(e.toPincode || '').replace(/\D/g, '').slice(0, 6)) || 0;
  const resolvedNormFromPin =
    fromStateCode === 99
      ? 999999
      : (rawFromPin >= 100000 && !(rawFromPin === 110006 && addrDetectedFromPin >= 100000 && addrDetectedFromPin !== 110006)
          ? rawFromPin
          : addrDetectedFromPin >= 100000
          ? addrDetectedFromPin
          : 110006);
  const resolvedNormToPin =
    toStateCode === 99
      ? 999999
      : (rawToPin >= 100000 && !(rawToPin === 110006 && addrDetectedToPin >= 100000 && addrDetectedToPin !== 110006)
          ? rawToPin
          : addrDetectedToPin >= 100000
          ? addrDetectedToPin
          : 110006);

  return {
    ...e,
    supplyType,
    subSupplyType,
    ...(subSupplyType === 8 || subSupplyType === 12 ? { subSupplyDesc: e.subSupplyDesc || 'Other Supply Movement' } : {}),
    docType,
    docNo: String(e.docNo || e.billNumber || `DOC-${Date.now().toString().slice(-6)}`).trim().slice(0, 16),
    docDate: normalizeNicDateString(e.docDate),
    transactionType,
    transType: transactionType,
    fromGstin: String(e.fromGstin || e.userGstin || 'URP').trim().toUpperCase(),
    fromTrdName: String(e.fromTrdName || 'Consignor').trim().slice(0, 100),
    fromAddr1: String(e.fromAddr1 || 'Dispatch Address').trim().slice(0, 120),
    fromPlace: String(e.fromPlace || 'Delhi').trim().slice(0, 50),
    fromPincode: resolvedNormFromPin,
    fromStateCode,
    actualFromStateCode,
    actFromStateCode: Number(e.actFromStateCode || actualFromStateCode || fromStateCode),
    toGstin: String(e.toGstin || 'URP').trim().toUpperCase(),
    toTrdName: String(e.toTrdName || 'Consignee').trim().slice(0, 100),
    toAddr1: String(e.toAddr1 || 'Delivery Address').trim().slice(0, 120),
    toPlace: String(e.toPlace || 'Delhi').trim().slice(0, 50),
    toPincode: resolvedNormToPin,
    toStateCode,
    actualToStateCode,
    actToStateCode: Number(e.actToStateCode || actualToStateCode || toStateCode),
    totalValue,
    cgstValue,
    sgstValue,
    igstValue,
    cessValue,
    totInvValue,
    transMode,
    transDistance: Number(e.transDistance ?? 50) || 0,
    ...(cleanVehicle ? { vehicleNo: cleanVehicle, vehicleType: String(e.vehicleType || 'R').toUpperCase() } : {}),
    ...(e.transporterId ? { transporterId: String(e.transporterId).trim().toUpperCase() } : {}),
    ...(e.transDocNo ? { transDocNo: String(e.transDocNo).trim() } : {}),
    ...(e.transDocDate ? { transDocDate: normalizeNicDateString(e.transDocDate) } : {}),
    mainHsnCode: String(e.mainHsnCode || normalizedItems[0]?.hsnCode || '9997'),
    itemList: normalizedItems,
  };
}

/**
 * Accepts ANY uploaded or pasted E-Way Bill JSON structure:
 *   1. NIC Bulk `{ version: "...", billLists: [ ... ] }`
 *   2. Wrapper `{ payload: { ... } }`
 *   3. Array `[ { ... }, ... ]`
 *   4. Single raw entry `{ docNo, fromGstin, toGstin, itemList, ... }`
 */
export function parseAndNormalizeAnyEwayJson(rawInput: string | any): {
  entries: Record<string, any>[];
  detectedFormat: string;
  error?: string;
} {
  try {
    const parsed = typeof rawInput === 'string' ? JSON.parse(rawInput) : rawInput;
    if (!parsed || typeof parsed !== 'object') {
      return { entries: [], detectedFormat: 'invalid', error: 'JSON must be an object or array.' };
    }

    if (Array.isArray(parsed.billLists)) {
      const entries = parsed.billLists.filter(Boolean).map(normalizeSingleEwayJsonEntry);
      if (entries.length === 0) {
        return { entries: [], detectedFormat: 'nic_billLists', error: 'billLists array is empty.' };
      }
      return { entries, detectedFormat: `NIC Bulk (${entries.length} bills in billLists)` };
    }

    if (Array.isArray(parsed)) {
      const entries = parsed.filter(Boolean).map(normalizeSingleEwayJsonEntry);
      if (entries.length === 0) {
        return { entries: [], detectedFormat: 'json_array', error: 'JSON array is empty.' };
      }
      return { entries, detectedFormat: `JSON Array (${entries.length} bills)` };
    }

    if (parsed.payload && typeof parsed.payload === 'object') {
      return {
        entries: [normalizeSingleEwayJsonEntry(parsed.payload)],
        detectedFormat: 'Wrapped Single Payload',
      };
    }

    return {
      entries: [normalizeSingleEwayJsonEntry(parsed)],
      detectedFormat: 'Single E-Way Bill JSON',
    };
  } catch (err: any) {
    return {
      entries: [],
      detectedFormat: 'parse_error',
      error: `Invalid JSON: ${err?.message || 'Unable to parse'}`,
    };
  }
}
