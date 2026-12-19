import jsPDF from 'jspdf';

export interface TallyInvoiceLineInput {
  marksAndNos: string;
  packages: number | string;
  description: string;
  selectedQty: number;
  rate: number;
  unit: 'CBM' | 'KG' | 'CTN';
  amount: number;
}

export interface TallySalesInvoiceInput {
  companyName?: string;
  invoiceNo: string;
  dated: string;
  consigneeName: string;
  buyerName: string;
  deliveryNote?: string;
  modeOfPayment?: string;
  referenceNo?: string;
  otherReferences?: string;
  buyerOrderNo?: string;
  buyerOrderDate?: string;
  dispatchDocNo?: string;
  deliveryNoteDate?: string;
  dispatchedThrough?: string;
  destination?: string;
  termsOfDelivery?: string;
  items: TallyInvoiceLineInput[];
}

const ONES = [
  '',
  'One',
  'Two',
  'Three',
  'Four',
  'Five',
  'Six',
  'Seven',
  'Eight',
  'Nine',
  'Ten',
  'Eleven',
  'Twelve',
  'Thirteen',
  'Fourteen',
  'Fifteen',
  'Sixteen',
  'Seventeen',
  'Eighteen',
  'Nineteen',
];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

function twoDigitWords(n: number): string {
  if (n === 0) return '';
  if (n < 20) return ONES[n];
  return `${TENS[Math.floor(n / 10)]}${n % 10 ? ' ' + ONES[n % 10] : ''}`.trim();
}

function intToIndianWords(num: number): string {
  const n = Math.floor(Math.abs(num));
  if (n === 0) return 'Zero';
  const crore = Math.floor(n / 10000000);
  const lakh = Math.floor((n % 10000000) / 100000);
  const thousand = Math.floor((n % 100000) / 1000);
  const hundred = Math.floor((n % 1000) / 100);
  const rem = n % 100;
  const parts: string[] = [];
  if (crore) parts.push(`${intToIndianWords(crore)} Crore`);
  if (lakh) parts.push(`${twoDigitWords(lakh)} Lakh`);
  if (thousand) parts.push(`${twoDigitWords(thousand)} Thousand`);
  if (hundred) parts.push(`${ONES[hundred]} Hundred`);
  if (rem) parts.push(twoDigitWords(rem));
  return parts.join(' ').trim();
}

export function amountInIndianWords(amount: number): string {
  const rounded = Math.round((Number(amount) || 0) * 100) / 100;
  const rupees = Math.floor(rounded);
  const paise = Math.round((rounded - rupees) * 100);
  let out = `INR ${intToIndianWords(rupees)}`;
  if (paise > 0) out += ` and ${twoDigitWords(paise)} Paise`;
  return `${out} Only`;
}

export function formatTallyNumber(val: number): string {
  const num = Number(val) || 0;
  return num.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function formatTallyDate(dateStr?: string): string {
  const raw = String(dateStr || '').trim();
  if (!raw) return '';
  const m = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (!m) return raw;
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const mo = months[Math.max(0, Math.min(11, Number(m[2]) - 1))] || m[2];
  return `${m[3].padStart(2, '0')}-${mo}-${m[1]}`;
}

/**
 * Generates an exact 1:1 Tally Prime Classic Sales Invoice PDF
 * matching USI-344_KGL CC.pdf and USI-344_UD CARGO.pdf layouts.
 */
export function buildTallySalesInvoicePdfDoc(data: TallySalesInvoiceInput): jsPDF {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const left = 14;
  const right = 196;
  const width = right - left; // 182mm
  const midX = left + width * 0.5; // 105mm
  const metaMidX = midX + (right - midX) * 0.5; // 150.5mm

  doc.setDrawColor(40, 40, 40);
  doc.setLineWidth(0.25);

  // Title: INVOICE
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text('INVOICE', 105, 13, { align: 'center' });

  // Outer header box top = 16, bottom = 74 (58mm height)
  const hTop = 16;
  const leftBoxH = 19;
  doc.rect(left, hTop, width, 58);
  doc.line(midX, hTop, midX, hTop + 58);

  // Left 3 stacked party boxes
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.text(data.companyName || 'U.S INTERNATIONAL', left + 2, hTop + 5);
  doc.line(left, hTop + leftBoxH, midX, hTop + leftBoxH);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.text('Consignee (Ship to)', left + 2, hTop + leftBoxH + 4);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.text((data.consigneeName || data.buyerName || '').slice(0, 48), left + 2, hTop + leftBoxH + 9);
  doc.line(left, hTop + leftBoxH * 2, midX, hTop + leftBoxH * 2);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.text('Buyer (Bill to)', left + 2, hTop + leftBoxH * 2 + 4);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.text((data.buyerName || '').slice(0, 48), left + 2, hTop + leftBoxH * 2 + 9);

  // Right metadata grid: 6 rows of 7.5mm + 1 bottom Terms of Delivery row (13mm)
  const metaRows: Array<[string, string, string, string]> = [
    ['Invoice No.', data.invoiceNo || '', 'Dated', formatTallyDate(data.dated)],
    ['Delivery Note', data.deliveryNote || '', 'Mode/Terms of Payment', data.modeOfPayment || ''],
    ['Reference No. & Date.', data.referenceNo || '', 'Other References', data.otherReferences || ''],
    ["Buyer's Order No.", data.buyerOrderNo || '', 'Dated', data.buyerOrderDate || ''],
    ['Dispatch Doc No.', data.dispatchDocNo || '', 'Delivery Note Date', data.deliveryNoteDate || ''],
    ['Dispatched through', data.dispatchedThrough || '', 'Destination', data.destination || ''],
  ];

  const rH = 7.5;
  doc.line(metaMidX, hTop, metaMidX, hTop + rH * 6);
  metaRows.forEach((mr, i) => {
    const ry = hTop + i * rH;
    if (i > 0) doc.line(midX, ry, right, ry);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.2);
    doc.text(mr[0], midX + 1.5, ry + 3);
    doc.text(mr[2], metaMidX + 1.5, ry + 3);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.text(String(mr[1]).slice(0, 22), midX + 1.5, ry + 6.3);
    doc.text(String(mr[3]).slice(0, 22), metaMidX + 1.5, ry + 6.3);
  });
  const termsY = hTop + rH * 6;
  doc.line(midX, termsY, right, termsY);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.2);
  doc.text('Terms of Delivery', midX + 1.5, termsY + 3.2);
  if (data.termsOfDelivery) {
    doc.setFontSize(8);
    doc.text(data.termsOfDelivery.slice(0, 48), midX + 1.5, termsY + 8);
  }

  // Item table header (starts at y = 74)
  const tTop = hTop + 58;
  const cols = [
    { x: left, w: 9, label: 'Sl\nNo.' },
    { x: left + 9, w: 28, label: 'Marks & Nos./\nContainer No.' },
    { x: left + 37, w: 17, label: 'No. & Kind\nof Pkgs.' },
    { x: left + 54, w: 54, label: 'Description of Goods' },
    { x: left + 108, w: 23, label: 'Quantity' },
    { x: left + 131, w: 20, label: 'Rate' },
    { x: left + 151, w: 10, label: 'per' },
    { x: left + 161, w: 21, label: 'Amount' },
  ];
  const hdrH = 11;
  const bodyH = 66;
  const totalRowY = tTop + hdrH + bodyH;
  const totalRowH = 9;

  doc.rect(left, tTop, width, hdrH + bodyH + totalRowH);
  doc.line(left, tTop + hdrH, right, tTop + hdrH);
  doc.line(left, totalRowY, right, totalRowY);
  for (let c = 1; c < cols.length; c++) {
    doc.line(cols[c].x, tTop, cols[c].x, totalRowY + totalRowH);
  }

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  cols.forEach((col) => {
    doc.text(col.label, col.x + col.w / 2, tTop + 4.3, { align: 'center' });
  });

  // Render rows cleanly
  let curY = tTop + hdrH + 5;
  let grandTotal = 0;
  let totalQty = 0;
  let singleUnit = data.items[0]?.unit || 'CBM';
  const sameUnit = data.items.every((it) => it.unit === singleUnit);

  data.items.slice(0, 8).forEach((item, idx) => {
    const lineAmt = Number(item.amount) || 0;
    const lineQty = Number(item.selectedQty) || 0;
    grandTotal += lineAmt;
    totalQty += lineQty;

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.text(String(idx + 1), cols[0].x + cols[0].w / 2, curY, { align: 'center' });

    const markLines = doc.splitTextToSize(String(item.marksAndNos || ''), cols[1].w - 3);
    doc.text(markLines.slice(0, 3), cols[1].x + 1.5, curY);

    doc.text(String(item.packages || ''), cols[2].x + cols[2].w / 2, curY, { align: 'center' });

    doc.setFont('helvetica', 'bold');
    const descLines = doc.splitTextToSize(String(item.description || ''), cols[3].w - 3);
    doc.text(descLines.slice(0, 3), cols[3].x + 1.5, curY);

    const qtyDisplay = `${lineQty.toFixed(item.unit === 'CTN' ? 0 : 2)} ${item.unit}`;
    doc.text(qtyDisplay, cols[4].x + cols[4].w - 1.5, curY, { align: 'right' });

    doc.setFont('helvetica', 'normal');
    doc.text(formatTallyNumber(item.rate), cols[5].x + cols[5].w - 1.5, curY, { align: 'right' });
    doc.text(item.unit, cols[6].x + 1.5, curY);

    doc.setFont('helvetica', 'bold');
    doc.text(formatTallyNumber(lineAmt), cols[7].x + cols[7].w - 1.5, curY, { align: 'right' });

    const maxLines = Math.max(markLines.length, descLines.length, 1);
    curY += Math.max(7, maxLines * 4 + 3);
  });

  // Total Row
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.text('Total', cols[3].x + cols[3].w - 2, totalRowY + 6, { align: 'right' });
  doc.setFont('helvetica', 'bold');
  if (sameUnit) {
    doc.text(
      `${totalQty.toFixed(singleUnit === 'CTN' ? 0 : 2)} ${singleUnit}`,
      cols[4].x + cols[4].w - 1.5,
      totalRowY + 6,
      { align: 'right' },
    );
  }
  doc.setFontSize(8);
  doc.text(`Rs. ${formatTallyNumber(grandTotal)}`, cols[7].x + cols[7].w - 1.5, totalRowY + 6.2, { align: 'right' });

  // Amount Chargeable (in words) + Declaration + Authorised Signatory box
  const wBoxY = totalRowY + totalRowH;
  const wBoxH = 38;
  doc.rect(left, wBoxY, width, wBoxH);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.8);
  doc.text('Amount Chargeable (in words)', left + 2, wBoxY + 4.5);
  doc.setFont('helvetica', 'italic');
  doc.text('E. & O.E', right - 2, wBoxY + 4.5, { align: 'right' });

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.8);
  doc.text(amountInIndianWords(grandTotal), left + 2, wBoxY + 10);

  const decTop = wBoxY + 14;
  doc.line(left, decTop, right, decTop);
  doc.line(midX, decTop, midX, wBoxY + wBoxH);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  doc.text('Declaration', left + 2, decTop + 4.5);
  const decText = doc.splitTextToSize(
    'We declare that this invoice shows the actual price of the goods described and that all particulars are true and correct.',
    midX - left - 6,
  );
  doc.text(decText, left + 2, decTop + 9);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.text(`for ${data.companyName || 'U.S INTERNATIONAL'}`, right - 2, decTop + 5, { align: 'right' });
  doc.setFont('helvetica', 'normal');
  doc.text('Authorised Signatory', right - 2, wBoxY + wBoxH - 3, { align: 'right' });

  return doc;
}
