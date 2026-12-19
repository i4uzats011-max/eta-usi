import { NextRequest, NextResponse } from 'next/server';
import mongoose from 'mongoose';
import { connectToDatabase } from '@/lib/mongodb';
import { isAccountantAuthenticated, getAuthenticatedUser } from '@/lib/auth';
import { recordEditLog } from '@/lib/auditLog';
import WarehouseReceipt from '@/models/WarehouseReceipt';
import Shipment from '@/models/Shipment';
import AccountingLedger from '@/models/AccountingLedger';
import AccountingReceiptMapping, { AccountingRateUnit } from '@/models/AccountingReceiptMapping';
import AccountingVoucher from '@/models/AccountingVoucher';
import {
  computeReceiptUniqueKey,
  formatReceiptUniqueLabel,
  normalizePartyMobile,
} from '@/lib/receiptUniqueKey';
import {
  enqueueAccountingWhatsappNotification,
  formatINR,
  generateNextVoucherNo,
  recalculateLedgerBalance,
} from '@/lib/accountingService';

export const dynamic = 'force-dynamic';

function parseNum(v: any): number {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  const cleaned = String(v ?? '')
    .replace(/,/g, '')
    .replace(/[^\d.-]/g, '');
  const n = parseFloat(cleaned);
  return Number.isFinite(n) ? n : 0;
}

function parseSalesRateString(raw?: string): { rate: number; unit: AccountingRateUnit } {
  const s = String(raw || '').trim();
  if (!s) return { rate: 0, unit: 'CBM' };
  let mult = 1;
  if (/k\b/i.test(s)) mult = 1000;
  const num = parseNum(s) * mult;
  if (/kg/i.test(s)) return { rate: num, unit: 'KG' };
  if (/ctn|carton|box/i.test(s)) return { rate: num, unit: 'CTN' };
  if (/fix/i.test(s)) return { rate: num, unit: 'FIXED' };
  return { rate: num, unit: 'CBM' };
}

export async function GET(req: NextRequest) {
  if (!isAccountantAuthenticated(req)) {
    return NextResponse.json({ error: 'Unauthorized. Accounting Profile access required.' }, { status: 401 });
  }

  try {
    await connectToDatabase();
    const { searchParams } = new URL(req.url);
    const filterStatus = searchParams.get('status') || 'all'; // 'all' | 'unmapped' | 'mapped'
    const warehouseFilter = (searchParams.get('warehouse') || '').trim();
    const ledgerIdFilter = (searchParams.get('ledgerId') || '').trim();
    const limit = Math.min(800, Math.max(20, parseInt(searchParams.get('limit') || '350', 10) || 350));

    const mappingQuery: Record<string, any> = {};
    if (ledgerIdFilter && mongoose.Types.ObjectId.isValid(ledgerIdFilter)) {
      mappingQuery.ledgerId = new mongoose.Types.ObjectId(ledgerIdFilter);
    }

    const [mappings, whReceipts, shipments, ledgers] = await Promise.all([
      AccountingReceiptMapping.find(mappingQuery).sort({ updatedAt: -1 }).limit(1000).lean(),
      WarehouseReceipt.find({ quantity: { $gt: 0 } })
        .select('receipt warehouse date mainMarka subMarka party phone partyPhone quantity weight volume commodity english salesRate rate status receiptUniqueKey uploadedAt')
        .sort({ uploadedAt: -1 })
        .limit(limit)
        .lean(),
      Shipment.find({})
        .select('receipt warehouse loadingDate date mainMarka subMarka party phone partyPhone quantity weight volume commodity english salesRate rate container status createdAt')
        .sort({ createdAt: -1 })
        .limit(limit)
        .lean(),
      AccountingLedger.find({ isActive: true })
        .select('ledgerCode ledgerName partyName mobileNo secondaryMobileNos alternateMobileNo partyGroupKey defaultMarkas currentBalance')
        .lean(),
    ]);

    // Index existing mappings by their 4-part unique key
    const mappingByUniqueKey = new Map<string, any>();
    for (const m of mappings as any[]) {
      mappingByUniqueKey.set(String(m.receiptUniqueKey), m);
    }

    // Build lookup maps for smart auto-suggesting Ledger by Primary Mobile, Secondary Mobiles, or Marks!
    const ledgersByMobile = new Map<string, Array<{ ledger: any; isSecondary: boolean }>>();
    const ledgersByMarka = new Map<string, any>();
    for (const l of ledgers as any[]) {
      const mob = normalizePartyMobile(l.mobileNo);
      if (mob) {
        if (!ledgersByMobile.has(mob)) ledgersByMobile.set(mob, []);
        ledgersByMobile.get(mob)!.push({ ledger: l, isSecondary: false });
      }
      const secList = [
        ...(Array.isArray(l.secondaryMobileNos) ? l.secondaryMobileNos : []),
        ...(l.alternateMobileNo ? [l.alternateMobileNo] : []),
      ];
      for (const sm of secList) {
        const cleanSm = normalizePartyMobile(sm);
        if (cleanSm && cleanSm !== mob) {
          if (!ledgersByMobile.has(cleanSm)) ledgersByMobile.set(cleanSm, []);
          ledgersByMobile.get(cleanSm)!.push({ ledger: l, isSecondary: true });
        }
      }
      if (Array.isArray(l.defaultMarkas)) {
        for (const mk of l.defaultMarkas) {
          const cleanMk = String(mk || '').trim().toUpperCase();
          if (cleanMk && !ledgersByMarka.has(cleanMk)) {
            ledgersByMarka.set(cleanMk, l);
          }
        }
      }
    }

    // Consolidate unique receipts by (Warehouse Name + Receipt No. + Date + Marks)
    const unifiedMap = new Map<string, any>();

    for (const w of whReceipts as any[]) {
      const whName = String(w.warehouse || 'China Warehouse').trim();
      if (warehouseFilter && warehouseFilter !== 'ALL' && whName.toLowerCase() !== warehouseFilter.toLowerCase()) {
        continue;
      }
      const recNo = String(w.receipt || '').trim();
      const recDate = String(w.date || '').trim().slice(0, 10);
      const marks = String(w.mainMarka || w.subMarka || '').trim();
      if (!recNo) continue;

      const uKey = computeReceiptUniqueKey({
        warehouse: whName,
        receipt: recNo,
        date: recDate,
        marks,
      });
      if (!uKey || unifiedMap.has(uKey)) continue;

      const existingMapping = mappingByUniqueKey.get(uKey) || null;
      const recPhone = normalizePartyMobile(w.partyPhone || w.phone);
      const mobMatchEntry = recPhone ? ledgersByMobile.get(recPhone)?.[0] : null;
      const matchedByMob = mobMatchEntry?.ledger || null;
      const matchedByMark = marks ? ledgersByMarka.get(marks.toUpperCase()) : null;
      const suggestedLedger = matchedByMob || matchedByMark || null;
      const parsedRate = parseSalesRateString(w.salesRate || w.rate);

      unifiedMap.set(uKey, {
        receiptUniqueKey: uKey,
        uniqueDisplay: formatReceiptUniqueLabel({ warehouse: whName, receipt: recNo, date: recDate, marks }),
        warehouseReceiptId: String(w._id),
        warehouse: whName,
        receiptNo: recNo,
        receiptDate: recDate,
        marks,
        party: String(w.party || '').trim(),
        phone: recPhone,
        commodity: String(w.english || w.commodity || '').trim(),
        quantity: parseNum(w.quantity),
        weight: parseNum(w.weight),
        volume: parseNum(w.volume),
        container: '',
        cargoStatus: String(w.status || 'In Warehouse'),
        suggestedRate: parsedRate.rate,
        suggestedRateUnit: parsedRate.unit,
        isMapped: Boolean(existingMapping),
        mapping: existingMapping
          ? {
              _id: String(existingMapping._id),
              ledgerId: String(existingMapping.ledgerId),
              ledgerCode: existingMapping.ledgerCode,
              ledgerName: existingMapping.ledgerName,
              mobileNo: existingMapping.mobileNo,
              rate: existingMapping.rate,
              rateUnit: existingMapping.rateUnit,
              totalChargeAmount: existingMapping.totalChargeAmount,
              whatsappNotified: existingMapping.whatsappNotified,
              updatedAt: existingMapping.updatedAt,
            }
          : null,
        suggestedLedger: !existingMapping && suggestedLedger
          ? {
              _id: String(suggestedLedger._id),
              ledgerCode: suggestedLedger.ledgerCode,
              ledgerName: suggestedLedger.ledgerName,
              mobileNo: suggestedLedger.mobileNo,
              matchReason: matchedByMob
                ? mobMatchEntry?.isSecondary
                  ? 'Matched by Secondary Mobile No.'
                  : 'Matched by Primary Mobile No.'
                : 'Matched by Marks',
            }
          : null,
      });
    }

    // Merge container Shipments (enriching container number or adding receipts that exist only in Shipment)
    for (const s of shipments as any[]) {
      const whName = String(s.warehouse || 'China Warehouse').trim();
      if (warehouseFilter && warehouseFilter !== 'ALL' && whName.toLowerCase() !== warehouseFilter.toLowerCase()) {
        continue;
      }
      const recNo = String(s.receipt || '').trim();
      const recDate = String((s as any).date || s.loadingDate || '').trim().slice(0, 10);
      const marks = String(s.mainMarka || s.subMarka || '').trim();
      if (!recNo) continue;

      const uKey = computeReceiptUniqueKey({
        warehouse: whName,
        receipt: recNo,
        date: recDate,
        marks,
      });
      if (!uKey) continue;

      if (unifiedMap.has(uKey)) {
        const cur = unifiedMap.get(uKey)!;
        if (!cur.container && s.container) cur.container = String(s.container);
        continue;
      }

      const existingMapping = mappingByUniqueKey.get(uKey) || null;
      const recPhone = normalizePartyMobile(s.partyPhone || s.phone);
      const mobMatchEntry = recPhone ? ledgersByMobile.get(recPhone)?.[0] : null;
      const matchedByMob = mobMatchEntry?.ledger || null;
      const matchedByMark = marks ? ledgersByMarka.get(marks.toUpperCase()) : null;
      const suggestedLedger = matchedByMob || matchedByMark || null;
      const parsedRate = parseSalesRateString(s.salesRate || s.rate);

      unifiedMap.set(uKey, {
        receiptUniqueKey: uKey,
        uniqueDisplay: formatReceiptUniqueLabel({ warehouse: whName, receipt: recNo, date: recDate, marks }),
        warehouseReceiptId: null,
        warehouse: whName,
        receiptNo: recNo,
        receiptDate: recDate,
        marks,
        party: String(s.party || '').trim(),
        phone: recPhone,
        commodity: String(s.english || s.commodity || '').trim(),
        quantity: parseNum(s.quantity),
        weight: parseNum(s.weight),
        volume: parseNum(s.volume),
        container: String(s.container || ''),
        cargoStatus: s.container ? `Container ${s.container}` : String(s.status || 'Loaded'),
        suggestedRate: parsedRate.rate,
        suggestedRateUnit: parsedRate.unit,
        isMapped: Boolean(existingMapping),
        mapping: existingMapping
          ? {
              _id: String(existingMapping._id),
              ledgerId: String(existingMapping.ledgerId),
              ledgerCode: existingMapping.ledgerCode,
              ledgerName: existingMapping.ledgerName,
              mobileNo: existingMapping.mobileNo,
              rate: existingMapping.rate,
              rateUnit: existingMapping.rateUnit,
              totalChargeAmount: existingMapping.totalChargeAmount,
              whatsappNotified: existingMapping.whatsappNotified,
              updatedAt: existingMapping.updatedAt,
            }
          : null,
        suggestedLedger: !existingMapping && suggestedLedger
          ? {
              _id: String(suggestedLedger._id),
              ledgerCode: suggestedLedger.ledgerCode,
              ledgerName: suggestedLedger.ledgerName,
              mobileNo: suggestedLedger.mobileNo,
              matchReason: matchedByMob
                ? mobMatchEntry?.isSecondary
                  ? 'Matched by Secondary Mobile No.'
                  : 'Matched by Primary Mobile No.'
                : 'Matched by Marks',
            }
          : null,
      });
    }

    // Also include any custom mapped receipts not in recent limit window
    for (const m of mappings as any[]) {
      const uKey = String(m.receiptUniqueKey);
      if (!unifiedMap.has(uKey)) {
        unifiedMap.set(uKey, {
          receiptUniqueKey: uKey,
          uniqueDisplay: formatReceiptUniqueLabel({
            warehouse: m.warehouse,
            receipt: m.receiptNo,
            date: m.receiptDate,
            marks: m.marks,
          }),
          warehouseReceiptId: m.warehouseReceiptId ? String(m.warehouseReceiptId) : null,
          warehouse: m.warehouse,
          receiptNo: m.receiptNo,
          receiptDate: m.receiptDate,
          marks: m.marks,
          party: m.ledgerName,
          phone: m.mobileNo,
          commodity: m.commodity || '',
          quantity: m.quantity || 0,
          weight: m.weight || 0,
          volume: m.volume || 0,
          container: m.container || '',
          cargoStatus: 'Mapped Entry',
          suggestedRate: m.rate || 0,
          suggestedRateUnit: m.rateUnit || 'CBM',
          isMapped: true,
          mapping: {
            _id: String(m._id),
            ledgerId: String(m.ledgerId),
            ledgerCode: m.ledgerCode,
            ledgerName: m.ledgerName,
            mobileNo: m.mobileNo,
            rate: m.rate,
            rateUnit: m.rateUnit,
            totalChargeAmount: m.totalChargeAmount,
            whatsappNotified: m.whatsappNotified,
            updatedAt: m.updatedAt,
          },
          suggestedLedger: null,
        });
      }
    }

    let items = Array.from(unifiedMap.values());
    if (ledgerIdFilter) {
      items = items.filter((it) => it.mapping?.ledgerId === ledgerIdFilter);
    } else if (filterStatus === 'unmapped') {
      items = items.filter((it) => !it.isMapped);
    } else if (filterStatus === 'mapped') {
      items = items.filter((it) => it.isMapped);
    }

    const warehouses = Array.from(new Set(Array.from(unifiedMap.values()).map((x) => x.warehouse).filter(Boolean))).sort();

    return NextResponse.json({
      success: true,
      receipts: items,
      warehouses,
      counts: {
        totalUniqueReceipts: unifiedMap.size,
        mappedCount: Array.from(unifiedMap.values()).filter((x) => x.isMapped).length,
        unmappedCount: Array.from(unifiedMap.values()).filter((x) => !x.isMapped).length,
      },
    });
  } catch (err: any) {
    console.error('[GET /api/accounting/receipt-mappings] Error:', err);
    return NextResponse.json({ error: err?.message || 'Failed to load receipts for mapping' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  if (!isAccountantAuthenticated(req)) {
    return NextResponse.json({ error: 'Unauthorized. Accounting Profile access required.' }, { status: 401 });
  }

  try {
    await connectToDatabase();
    const user = getAuthenticatedUser(req);
    const body = await req.json();

    const ledgerId = String(body.ledgerId || '').trim();
    if (!ledgerId || !mongoose.Types.ObjectId.isValid(ledgerId)) {
      return NextResponse.json({ error: 'Please select a valid Ledger to map receipt(s).' }, { status: 400 });
    }

    const ledger = await AccountingLedger.findById(ledgerId);
    if (!ledger) {
      return NextResponse.json({ error: 'Selected Ledger not found.' }, { status: 404 });
    }
    if (!ledger.mobileNo || ledger.activationStatus === 'pending_mobile' || !ledger.isActive) {
      return NextResponse.json(
        {
          error: `Ledger "${ledger.ledgerName}" is pending activation. Add its Primary Mobile No. in Account Master first before mapping receipts.`,
          requiresMobileActivation: true,
        },
        { status: 400 }
      );
    }

    const entries = Array.isArray(body.receipts) ? body.receipts : [body];
    if (entries.length === 0) {
      return NextResponse.json({ error: 'No receipt provided for mapping.' }, { status: 400 });
    }

    const sendWhatsapp = body.sendWhatsapp !== undefined ? Boolean(body.sendWhatsapp) : Boolean(ledger.whatsappAutoNotify);
    const savedMappings: any[] = [];
    const whatsappResults: any[] = [];

    for (const item of entries) {
      const warehouse = String(item.warehouse || 'China Warehouse').trim();
      const receiptNo = String(item.receiptNo || item.receipt || '').trim();
      const receiptDate = String(item.receiptDate || item.date || '').trim().slice(0, 10);
      const marks = String(item.marks ?? item.mainMarka ?? '').trim();

      if (!warehouse || !receiptNo || !receiptDate) {
        return NextResponse.json(
          {
            error: `Receipt mapping requires Warehouse Name + Receipt No. + Date (+ Marks). Missing on receipt "${receiptNo || 'unknown'}".`,
          },
          { status: 400 }
        );
      }

      const uKey = computeReceiptUniqueKey({
        warehouse,
        receipt: receiptNo,
        date: receiptDate,
        marks,
      });

      const quantity = parseNum(item.quantity);
      const weight = parseNum(item.weight);
      const volume = parseNum(item.volume);
      const rate = parseNum(item.rate);
      const rateUnit: AccountingRateUnit = ['CBM', 'KG', 'CTN', 'FIXED'].includes(String(item.rateUnit || '').toUpperCase())
        ? (String(item.rateUnit).toUpperCase() as AccountingRateUnit)
        : 'CBM';

      let baseFreight = 0;
      if (rate > 0) {
        if (rateUnit === 'CBM') baseFreight = rate * volume;
        else if (rateUnit === 'KG') baseFreight = rate * weight;
        else if (rateUnit === 'CTN') baseFreight = rate * quantity;
        else baseFreight = rate;
      }
      if (item.freightAmount !== undefined && item.freightAmount !== '') {
        baseFreight = parseNum(item.freightAmount);
      }
      const otherCharges = parseNum(item.otherCharges);
      const discount = parseNum(item.discount);
      const totalChargeAmount = Math.max(0, Math.round((baseFreight + otherCharges - discount) * 100) / 100);

      // Check if this unique receipt (Warehouse + Receipt No. + Date + Marks) is already mapped
      let mappingDoc = await AccountingReceiptMapping.findOne({ receiptUniqueKey: uKey });
      const prevLedgerId = mappingDoc ? String(mappingDoc.ledgerId) : null;

      if (mappingDoc && prevLedgerId !== String(ledger._id) && body.allowReassign !== true) {
        return NextResponse.json(
          {
            error: `Unique Receipt (${formatReceiptUniqueLabel({ warehouse, receipt: receiptNo, date: receiptDate, marks })}) is already mapped to Ledger "${mappingDoc.ledgerName}" (${mappingDoc.ledgerCode}). Enable reassign to move it.`,
            alreadyMappedTo: {
              ledgerId: prevLedgerId,
              ledgerCode: mappingDoc.ledgerCode,
              ledgerName: mappingDoc.ledgerName,
            },
          },
          { status: 409 }
        );
      }

      if (!mappingDoc) {
        mappingDoc = new AccountingReceiptMapping({
          receiptUniqueKey: uKey,
          warehouseReceiptId:
            item.warehouseReceiptId && mongoose.Types.ObjectId.isValid(item.warehouseReceiptId)
              ? new mongoose.Types.ObjectId(item.warehouseReceiptId)
              : null,
          warehouse,
          receiptNo,
          receiptDate,
          marks,
          ledgerId: ledger._id,
          ledgerCode: ledger.ledgerCode,
          ledgerName: ledger.ledgerName,
          mobileNo: ledger.mobileNo,
          partyGroupKey: ledger.partyGroupKey,
          container: String(item.container || '').trim(),
          commodity: String(item.commodity || '').trim(),
          quantity,
          weight,
          volume,
          rate,
          rateUnit,
          freightAmount: Math.round(baseFreight * 100) / 100,
          otherCharges,
          discount,
          totalChargeAmount,
          remarks: String(item.remarks || '').trim(),
          mappedBy: user.username,
        });
      } else {
        mappingDoc.ledgerId = ledger._id;
        mappingDoc.ledgerCode = ledger.ledgerCode;
        mappingDoc.ledgerName = ledger.ledgerName;
        mappingDoc.mobileNo = ledger.mobileNo;
        mappingDoc.partyGroupKey = ledger.partyGroupKey;
        mappingDoc.quantity = quantity;
        mappingDoc.weight = weight;
        mappingDoc.volume = volume;
        mappingDoc.rate = rate;
        mappingDoc.rateUnit = rateUnit;
        mappingDoc.freightAmount = Math.round(baseFreight * 100) / 100;
        mappingDoc.otherCharges = otherCharges;
        mappingDoc.discount = discount;
        mappingDoc.totalChargeAmount = totalChargeAmount;
        if (item.container !== undefined) mappingDoc.container = String(item.container || '').trim();
        if (item.commodity !== undefined) mappingDoc.commodity = String(item.commodity || '').trim();
        if (item.remarks !== undefined) mappingDoc.remarks = String(item.remarks || '').trim();
        mappingDoc.mappedBy = user.username;
      }

      await mappingDoc.save();

      // Sync or create linked AccountingVoucher when totalChargeAmount > 0 (or remove voucher if reduced to 0)
      if (totalChargeAmount > 0) {
        const narration = `Receipt Mapped: ${warehouse} | #${receiptNo} | ${receiptDate} | Marks: ${marks || 'N/A'} (${quantity} CTN, ${volume} CBM, ${weight} KG @ ${rate}/${rateUnit})`;
        if (mappingDoc.voucherId) {
          await AccountingVoucher.findByIdAndUpdate(mappingDoc.voucherId, {
            $set: {
              ledgerId: ledger._id,
              ledgerCode: ledger.ledgerCode,
              ledgerName: ledger.ledgerName,
              mobileNo: ledger.mobileNo,
              partyGroupKey: ledger.partyGroupKey,
              debit: totalChargeAmount,
              credit: 0,
              date: receiptDate,
              narration,
            },
          });
        } else {
          const voucherNo = await generateNextVoucherNo();
          const vch = await AccountingVoucher.create({
            voucherNo,
            ledgerId: ledger._id,
            ledgerCode: ledger.ledgerCode,
            ledgerName: ledger.ledgerName,
            mobileNo: ledger.mobileNo,
            partyGroupKey: ledger.partyGroupKey,
            mappingId: mappingDoc._id,
            receiptUniqueKey: uKey,
            receiptNo,
            warehouse,
            entryType: 'RECEIPT_BILL',
            debit: totalChargeAmount,
            credit: 0,
            date: receiptDate,
            paymentMode: 'OTHER',
            referenceNo: receiptNo,
            narration,
            createdBy: user.username,
          });
          mappingDoc.voucherId = vch._id;
          await mappingDoc.save();
        }
      } else if (mappingDoc.voucherId) {
        await AccountingVoucher.findByIdAndDelete(mappingDoc.voucherId);
        mappingDoc.voucherId = null;
        await mappingDoc.save();
      }

      // Backfill partyPhone on WarehouseReceipt if empty so primary mobile stays synced across modules
      if (mappingDoc.warehouseReceiptId) {
        await WarehouseReceipt.updateOne(
          { _id: mappingDoc.warehouseReceiptId, $or: [{ partyPhone: '' }, { partyPhone: { $exists: false } }] },
          { $set: { partyPhone: ledger.mobileNo, phone: ledger.mobileNo } }
        ).catch(() => null);
      }

      if (prevLedgerId && prevLedgerId !== String(ledger._id)) {
        await recalculateLedgerBalance(prevLedgerId);
      }

      savedMappings.push(mappingDoc);
    }

    const updatedLedger = await recalculateLedgerBalance(ledger._id);

    // Optional Automated WhatsApp Notification to Ledger's Primary Mobile No.
    if (sendWhatsapp && savedMappings.length > 0 && updatedLedger) {
      const lines = savedMappings.map(
        (m) =>
          `• *${m.warehouse}* | Receipt *#${m.receiptNo}* | Date: ${m.receiptDate} | Marks: *${m.marks || 'N/A'}* (${m.quantity} CTN / ${m.volume} CBM)${
            m.totalChargeAmount > 0 ? ` → *${formatINR(m.totalChargeAmount)}*` : ''
          }`
      );
      const msg = [
        `Namaste *${updatedLedger.ledgerName}* (${updatedLedger.ledgerCode}),`,
        `${savedMappings.length} receipt(s) mapped to your account:`,
        ...lines,
        `Current Ledger Balance: *${formatINR(updatedLedger.currentBalance)}* (${
          updatedLedger.currentBalance >= 0 ? 'Receivable / Dr' : 'Advance / Cr'
        })`,
        `— US International Accounting`,
      ].join('\n');

      const waRes = await enqueueAccountingWhatsappNotification({
        ledgerId: String(updatedLedger._id),
        mobileNo: updatedLedger.mobileNo,
        preferredWhatsappChatKey: updatedLedger.preferredWhatsappChatKey,
        kind: 'RECEIPT_MAPPED',
        receipt: savedMappings.map((m) => m.receiptNo).join(','),
        messageText: msg,
        queuedBy: user.username,
      });
      whatsappResults.push(waRes);

      await AccountingReceiptMapping.updateMany(
        { _id: { $in: savedMappings.map((m) => m._id) } },
        { $set: { whatsappNotified: true, whatsappNotifiedAt: new Date() } }
      );
    }

    await recordEditLog(req, {
      action: 'UPDATE',
      entityType: 'AccountingReceiptMapping',
      entityId: String(ledger._id),
      description: `Mapped ${savedMappings.length} unique receipt(s) to Ledger ${ledger.ledgerCode} (${ledger.ledgerName})`,
      details: {
        ledgerCode: ledger.ledgerCode,
        count: savedMappings.length,
      },
    });

    return NextResponse.json({
      success: true,
      mappedCount: savedMappings.length,
      ledger: updatedLedger,
      whatsapp: whatsappResults[0] || null,
    });
  } catch (err: any) {
    console.error('[POST /api/accounting/receipt-mappings] Error:', err);
    return NextResponse.json({ error: err?.message || 'Failed to map receipt(s) to ledger' }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  if (!isAccountantAuthenticated(req)) {
    return NextResponse.json({ error: 'Unauthorized. Accounting Profile access required.' }, { status: 401 });
  }

  try {
    await connectToDatabase();
    const { searchParams } = new URL(req.url);
    const mappingId = String(searchParams.get('mappingId') || '').trim();
    if (!mappingId || !mongoose.Types.ObjectId.isValid(mappingId)) {
      return NextResponse.json({ error: 'Valid mappingId is required.' }, { status: 400 });
    }

    const mapping = await AccountingReceiptMapping.findById(mappingId);
    if (!mapping) {
      return NextResponse.json({ error: 'Mapping not found.' }, { status: 404 });
    }

    const ledgerId = mapping.ledgerId;
    if (mapping.voucherId) {
      await AccountingVoucher.findByIdAndDelete(mapping.voucherId);
    }
    await AccountingReceiptMapping.findByIdAndDelete(mapping._id);
    const updatedLedger = await recalculateLedgerBalance(ledgerId);

    return NextResponse.json({
      success: true,
      message: 'Receipt unmapped and ledger balance recalculated.',
      ledger: updatedLedger,
    });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Failed to unmap receipt' }, { status: 500 });
  }
}
