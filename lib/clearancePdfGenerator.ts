import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import {
  clubPackingListItems,
  getClearanceBillingMetrics,
  IClearanceDocInput,
} from '@/lib/clearanceDocGenerator';

export type ClearancePdfKind = 'packing_list' | 'commercial_invoice';

function pdfText(value: unknown): string {
  return String(value ?? '')
    .replace(/[^\x20-\x7e]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function pdfLines(value: string): string[] {
  return value
    .split(/\r?\n/)
    .map(pdfText)
    .filter(Boolean);
}

function formatNumber(value: number, decimals = 2): string {
  return Number(value || 0).toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

function drawDocumentHeader(
  doc: jsPDF,
  input: IClearanceDocInput,
  title: string,
  totals: { cartons: number; grossKg: number; cbm: number }
) {
  const pageWidth = doc.internal.pageSize.getWidth();
  const expLines = pdfLines(input.exporterText).slice(0, 4);
  const consigneeLines = pdfLines(input.consigneeText).slice(0, 4);
  const meta = [
    ['Invoice No.', input.invoiceNo],
    ['Date', input.invoiceDate],
    ['Container No.', input.containerNo],
    ['Port of Discharge', input.portOfDischarge],
    ['B/L No.', input.blNo],
    ['Vessel', input.vessel],
    ['Payment Terms', input.paymentTerms],
    ['Cartons / Gross / CBM', `${formatNumber(totals.cartons, 0)} / ${formatNumber(totals.grossKg)} kg / ${formatNumber(totals.cbm, 3)} m3`],
    ['Pre-carriage / Price', `${input.preCarriageBy} / ${input.currencyLabel}`],
  ];

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.text(title, pageWidth / 2, 10, { align: 'center' });

  doc.setFontSize(7.5);
  doc.text('EXPORTER', 10, 17);
  doc.setFont('helvetica', 'normal');
  if (expLines.length > 0) doc.text(expLines, 10, 21, { maxWidth: 118 });

  doc.setFont('helvetica', 'bold');
  doc.text('CONSIGNEE', 10, 34);
  doc.setFont('helvetica', 'normal');
  if (consigneeLines.length > 0) doc.text(consigneeLines, 10, 38, { maxWidth: 118 });

  let y = 17;
  for (const [label, value] of meta) {
    doc.setFont('helvetica', 'bold');
    doc.text(`${label}:`, 137, y);
    doc.setFont('helvetica', 'normal');
    doc.text(pdfText(value) || '-', 177, y, { maxWidth: pageWidth - 187 });
    y += 4.2;
  }
}

function drawStamp(doc: jsPDF, input: IClearanceDocInput) {
  if (!input.autoStamp) return;
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const color = (input.stampColorHex || '#C81E1E').replace('#', '');
  const rgb = color.match(/^[0-9a-f]{6}$/i)
    ? [0, 2, 4].map((idx) => parseInt(color.slice(idx, idx + 2), 16)) as [number, number, number]
    : [200, 30, 30] as [number, number, number];
  const x = pageWidth - 74;
  const y = pageHeight - 22;

  doc.setDrawColor(...rgb);
  doc.setTextColor(...rgb);
  doc.setLineWidth(0.5);
  doc.rect(x, y, 62, 13);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7);
  doc.text(pdfText(input.stampTitle) || 'AUTHORIZED STAMP', x + 31, y + 5, { align: 'center', maxWidth: 58 });
  doc.setFont('helvetica', 'normal');
  doc.text(pdfText(input.stampSubtitle) || 'SIGNED & SEALED', x + 31, y + 10, { align: 'center', maxWidth: 58 });
}

export function generateClearancePdf(input: IClearanceDocInput, kind: ClearancePdfKind): jsPDF {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const items = clubPackingListItems(
    input.items.map((item, index) => ({ ...item, sno: item.sno || index + 1 }))
  );
  const totals = items.reduce(
    (sum, item) => ({
      cartons: sum.cartons + Number(item.ctn || 0),
      netKg: sum.netKg + Number(item.netWtKg || 0),
      grossKg: sum.grossKg + Number(item.grossWtKg || 0),
      cbm: sum.cbm + Number(item.cbm || 0),
      billingQty: sum.billingQty + getClearanceBillingMetrics(item).billQty,
      pcs: sum.pcs + getClearanceBillingMetrics(item).totalPcs,
      amount: sum.amount + getClearanceBillingMetrics(item).amt,
    }),
    { cartons: 0, netKg: 0, grossKg: 0, cbm: 0, billingQty: 0, pcs: 0, amount: 0 }
  );
  const title = kind === 'packing_list' ? 'DETAILED PACKING LIST' : 'COMMERCIAL INVOICE';

  drawDocumentHeader(doc, input, title, totals);

  if (kind === 'packing_list') {
    autoTable(doc, {
      head: [['SR.NO', 'MARK', 'DESCRIPTION', 'UNIT', 'NET WT (KG)', 'TOTAL CTN', 'BILLING QTY', 'TOTAL QTY IN PCS']],
      body: items.map((item, index) => {
        const metrics = getClearanceBillingMetrics(item);
        const description = pdfText(item.description) || 'CHECK ORIGINAL DESCRIPTION';
        const finalDescription =
          item.bisRNumber && !description.includes(pdfText(item.bisRNumber))
            ? `${description} ${pdfText(item.bisRNumber)}`
            : description;
        return [
          String(index + 1),
          pdfText(item.mark) || '-',
          finalDescription,
          metrics.uqc,
          formatNumber(item.netWtKg),
          formatNumber(item.ctn, 0),
          formatNumber(metrics.billQty),
          formatNumber(metrics.totalPcs, 0),
        ];
      }),
      foot: [[
        '',
        '',
        'TOTAL',
        '',
        formatNumber(totals.netKg),
        formatNumber(totals.cartons, 0),
        formatNumber(totals.billingQty),
        formatNumber(totals.pcs, 0),
      ]],
      startY: 60,
      margin: { top: 60, left: 10, right: 10, bottom: 10 },
      theme: 'grid',
      headStyles: { fillColor: [15, 23, 42], textColor: [255, 255, 255], fontStyle: 'bold', fontSize: 7 },
      footStyles: { fillColor: [226, 232, 240], textColor: [15, 23, 42], fontStyle: 'bold', fontSize: 7 },
      styles: { fontSize: 7, cellPadding: 1.5, overflow: 'linebreak' },
      alternateRowStyles: { fillColor: [248, 250, 252] },
      didDrawPage: () => drawDocumentHeader(doc, input, title, totals),
    });
  } else {
    autoTable(doc, {
      head: [['S.NO.', 'PRODUCT NAME', 'NET WT', 'UNIT', 'QUANTITY', 'PER UNIT', 'AMOUNT']],
      body: items.map((item, index) => {
        const metrics = getClearanceBillingMetrics(item);
        const description = pdfText(item.description) || 'CHECK ORIGINAL DESCRIPTION';
        const finalDescription =
          item.bisRNumber && !description.includes(pdfText(item.bisRNumber))
            ? `${description} ${pdfText(item.bisRNumber)}`
            : description;
        return [
          String(index + 1),
          finalDescription,
          formatNumber(item.netWtKg),
          metrics.uqc,
          formatNumber(metrics.billQty),
          formatNumber(metrics.rate, 3),
          formatNumber(metrics.amt, 2),
        ];
      }),
      foot: [['', 'TOTAL', formatNumber(totals.netKg), '', '', '', formatNumber(totals.amount, 2)]],
      startY: 60,
      margin: { top: 60, left: 10, right: 10, bottom: 10 },
      theme: 'grid',
      headStyles: { fillColor: [30, 58, 138], textColor: [255, 255, 255], fontStyle: 'bold', fontSize: 7 },
      footStyles: { fillColor: [226, 232, 240], textColor: [15, 23, 42], fontStyle: 'bold', fontSize: 7 },
      styles: { fontSize: 7, cellPadding: 1.5, overflow: 'linebreak' },
      alternateRowStyles: { fillColor: [248, 250, 252] },
      didDrawPage: () => drawDocumentHeader(doc, input, title, totals),
    });

    let finalY = (doc as jsPDF & { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? 60;
    if (finalY > doc.internal.pageSize.getHeight() - 28) {
      doc.addPage('a4', 'landscape');
      finalY = 18;
    } else {
      finalY += 7;
    }
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);
    doc.text(
      'Declaration: We declare that this invoice shows the actual price of the goods described and that all particulars are true.',
      10,
      finalY,
      { maxWidth: 190 }
    );
    doc.setFont('helvetica', 'bold');
    doc.text(`For and on behalf of ${pdfText(input.exporterText).slice(0, 90) || 'EXPORTER'}`, 10, finalY + 6, {
      maxWidth: 190,
    });
  }

  drawStamp(doc, input);
  return doc;
}

export function clearancePdfFilename(input: IClearanceDocInput, kind: ClearancePdfKind): string {
  const invoice = String(input.invoiceNo || 'CLEARANCE').replace(/[^a-zA-Z0-9._-]/g, '_');
  const prefix = kind === 'packing_list' ? 'Packing_List' : 'Commercial_Invoice';
  return `${prefix}_${invoice}.pdf`;
}
