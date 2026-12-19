import { NextRequest, NextResponse } from 'next/server';
import mongoose from 'mongoose';
import { connectToDatabase } from '@/lib/mongodb';
import { isPostgresEnabled, pgQuery } from '@/lib/postgres';
import { isAccountantAuthenticated, getAuthenticatedUser } from '@/lib/auth';
import { recordEditLog } from '@/lib/auditLog';
import AccountingLedger from '@/models/AccountingLedger';
import AccountingReceiptMapping from '@/models/AccountingReceiptMapping';
import AccountingVoucher from '@/models/AccountingVoucher';
import {
  computePartyGroupKeyFromMobile,
  isValidPartyMobile,
  normalizePartyMobile,
} from '@/lib/receiptUniqueKey';
import {
  findSamePartyLedgersByMobile,
  generateNextLedgerCode,
  parseAndValidateSecondaryMobiles,
} from '@/lib/accountingService';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  if (!isAccountantAuthenticated(req)) {
    return NextResponse.json({ error: 'Unauthorized. Accounting Profile access required.' }, { status: 401 });
  }

  try {
    const usePg = isPostgresEnabled();
    const { searchParams } = new URL(req.url);

    // Real-time mobile check endpoint for duplicate-mobile same-party warning (checks Primary + all Secondary Mobile Nos.)
    const checkMobile = searchParams.get('checkMobile');
    if (checkMobile !== null) {
      await connectToDatabase();
      const excludeId = searchParams.get('excludeId');
      const secondaryParam = searchParams.get('secondaryMobiles') || '';
      const checkRes = await findSamePartyLedgersByMobile(checkMobile, excludeId, secondaryParam);
      return NextResponse.json({
        success: true,
        ...checkRes,
      });
    }

    const includeInactive = searchParams.get('includeInactive') === 'true';
    const filter: Record<string, any> = includeInactive ? {} : { isActive: true };

    let ledgers: any[];
    let mappingCounts: any[];

    if (usePg) {
      const [ledRes, mapRes] = await Promise.all([
        pgQuery<{ raw_doc: any }>(
          `SELECT raw_doc FROM accounting_ledgers
           ${includeInactive ? '' : "WHERE COALESCE((raw_doc->>'isActive')::boolean, true) = true"}
           ORDER BY created_at DESC`
        ),
        pgQuery<{ _id: string; count: number; totalMappedAmount: number }>(
          `SELECT ledger_id AS _id, COUNT(*)::int AS count, COALESCE(SUM(COALESCE((raw_doc->>'totalChargeAmount')::numeric, amount, 0)), 0)::float AS "totalMappedAmount"
           FROM accounting_receipt_mappings
           WHERE ledger_id IS NOT NULL
           GROUP BY ledger_id`
        ),
      ]);
      ledgers = ledRes.rows.map((r) => r.raw_doc);
      mappingCounts = mapRes.rows;
    } else {
      await connectToDatabase();
      [ledgers, mappingCounts] = await Promise.all([
        AccountingLedger.find(filter).sort({ createdAt: -1 }).lean(),
        AccountingReceiptMapping.aggregate([
          { $group: { _id: '$ledgerId', count: { $sum: 1 }, totalMappedAmount: { $sum: '$totalChargeAmount' } } },
        ]),
      ]);
    }

    const mappingMap = new Map<string, { count: number; totalMappedAmount: number }>();
    for (const m of mappingCounts) {
      if (m._id) {
        mappingMap.set(String(m._id), {
          count: Number(m.count) || 0,
          totalMappedAmount: Number(m.totalMappedAmount) || 0,
        });
      }
    }

    // Group ledgers by partyGroupKey (Primary Mobile No.) to surface Same-Party Multi-Ledger relationships & warnings
    const partyGroupMap = new Map<string, any[]>();
    for (const l of ledgers as any[]) {
      const gk = String(l.partyGroupKey || computePartyGroupKeyFromMobile(l.mobileNo));
      if (!partyGroupMap.has(gk)) partyGroupMap.set(gk, []);
      partyGroupMap.get(gk)!.push(l);
    }

    const enrichedLedgers = (ledgers as any[]).map((l) => {
      const gk = String(l.partyGroupKey || computePartyGroupKeyFromMobile(l.mobileNo));
      const groupMembers = partyGroupMap.get(gk) || [l];
      const siblingLedgers = groupMembers
        .filter((sib) => String(sib._id) !== String(l._id))
        .map((sib) => ({
          _id: String(sib._id),
          ledgerCode: sib.ledgerCode,
          ledgerName: sib.ledgerName,
          currentBalance: Number(sib.currentBalance) || 0,
        }));
      const partyCombinedBalance =
        Math.round(groupMembers.reduce((sum, g) => sum + (Number(g.currentBalance) || 0), 0) * 100) / 100;
      const mapInfo = mappingMap.get(String(l._id)) || { count: 0, totalMappedAmount: 0 };

      const cleanPrimary = normalizePartyMobile(l.mobileNo);
      const secondaryList = Array.from(
        new Set(
          [
            ...(Array.isArray(l.secondaryMobileNos) ? l.secondaryMobileNos : []),
            ...(l.alternateMobileNo ? [l.alternateMobileNo] : []),
          ]
            .map((s) => normalizePartyMobile(s))
            .filter((s) => Boolean(s) && s !== cleanPrimary)
        )
      );

      return {
        ...l,
        _id: String(l._id),
        mobileNo: cleanPrimary || l.mobileNo,
        secondaryMobileNos: secondaryList,
        mappedReceiptsCount: mapInfo.count,
        totalMappedAmount: mapInfo.totalMappedAmount,
        sameMobileLedgerCount: groupMembers.length,
        hasMultipleLedgersOnSameMobile: groupMembers.length > 1,
        relatedPartyLedgers: siblingLedgers,
        partyCombinedBalance,
      };
    });

    const uniquePartyCount = partyGroupMap.size;
    const multiLedgerPartyCount = Array.from(partyGroupMap.values()).filter((arr) => arr.length > 1).length;
    const totalReceivable = enrichedLedgers
      .filter((l) => l.currentBalance > 0)
      .reduce((s, l) => s + l.currentBalance, 0);
    const totalPayable = enrichedLedgers
      .filter((l) => l.currentBalance < 0)
      .reduce((s, l) => s + Math.abs(l.currentBalance), 0);

    return NextResponse.json({
      success: true,
      ledgers: enrichedLedgers,
      summary: {
        totalLedgers: enrichedLedgers.length,
        uniquePartyCount,
        multiLedgerPartyCount,
        totalReceivable: Math.round(totalReceivable * 100) / 100,
        totalPayable: Math.round(totalPayable * 100) / 100,
      },
    });
  } catch (err: any) {
    console.error('[GET /api/accounting/ledgers] Error:', err);
    return NextResponse.json({ error: err?.message || 'Failed to load ledgers' }, { status: 500 });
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

    const ledgerName = String(body.ledgerName || '').trim();
    const rawMobile = String(body.mobileNo || '').trim();
    const cleanMobile = normalizePartyMobile(rawMobile);

    if (!ledgerName) {
      return NextResponse.json({ error: 'Ledger Name is mandatory.' }, { status: 400 });
    }
    if (!cleanMobile || !isValidPartyMobile(cleanMobile)) {
      return NextResponse.json(
        { error: 'Valid Primary Mobile No. (10–15 digits) is strictly mandatory for every ledger.' },
        { status: 400 }
      );
    }

    // Validate multiple Secondary Mobile Nos. (if provided)
    const rawSecondariesInput =
      body.secondaryMobileNos !== undefined ? body.secondaryMobileNos : body.alternateMobileNo || [];
    const secParsed = parseAndValidateSecondaryMobiles(rawSecondariesInput, cleanMobile);
    if (!secParsed.valid) {
      return NextResponse.json({ error: secParsed.error }, { status: 400 });
    }

    // Check if another ledger already uses Primary or any Secondary Mobile No.
    const dupCheck = await findSamePartyLedgersByMobile(cleanMobile, null, secParsed.cleanSecondaries);

    // Allowed to use same Mobile No. across multiple ledgers, BUT show mandatory warning first!
    if (dupCheck.hasSameMobile && body.allowDuplicateMobile !== true) {
      return NextResponse.json(
        {
          requiresMobileWarningConfirm: true,
          warning: dupCheck.warningMessage,
          mobileNo: cleanMobile,
          relatedLedgers: dupCheck.relatedLedgers,
          combinedBalance: dupCheck.combinedBalance,
        },
        { status: 409 }
      );
    }

    const ledgerCode = await generateNextLedgerCode();
    const rawMarkas = Array.isArray(body.defaultMarkas)
      ? body.defaultMarkas
      : String(body.defaultMarkas || '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);

    const openingVal = Number(body.openingBalance) || 0;
    const openingType = String(body.openingBalanceType || 'DR').toUpperCase(); // 'DR' = Receivable (+), 'CR' = Payable (-)
    const signedOpening = openingType === 'CR' ? -Math.abs(openingVal) : openingVal;

    // Inherit partyName from existing same-mobile party if not provided
    const partyName =
      String(body.partyName || '').trim() ||
      dupCheck.relatedLedgers[0]?.partyName ||
      dupCheck.relatedLedgers[0]?.ledgerName ||
      ledgerName;

    const created = await AccountingLedger.create({
      ledgerCode,
      ledgerName,
      partyName,
      mobileNo: cleanMobile,
      secondaryMobileNos: secParsed.cleanSecondaries,
      alternateMobileNo: secParsed.cleanSecondaries[0] || '',
      partyGroupKey: dupCheck.partyGroupKey,
      defaultMarkas: rawMarkas,
      gstin: String(body.gstin || '').trim().toUpperCase(),
      address: String(body.address || '').trim(),
      notes: String(body.notes || '').trim(),
      openingBalance: signedOpening,
      totalDebits: 0,
      totalCredits: 0,
      currentBalance: signedOpening,
      whatsappAutoNotify: body.whatsappAutoNotify !== false,
      preferredWhatsappChatKey: String(body.preferredWhatsappChatKey || '').trim(),
      duplicateMobileAcknowledged: dupCheck.hasSameMobile,
      isActive: true,
      createdBy: user.username,
      lastModifiedBy: user.username,
    });

    await recordEditLog(req, {
      action: 'CREATE',
      entityType: 'AccountingLedger',
      entityId: String(created._id),
      description: `Created Ledger ${ledgerCode} (${ledgerName}) with primary mobile ${cleanMobile}${
        dupCheck.hasSameMobile ? ` [Linked to ${dupCheck.relatedLedgers.length} same-party ledger(s)]` : ''
      }`,
      details: {
        ledgerCode,
        samePartyLinkedCount: dupCheck.relatedLedgers.length,
      },
    });

    return NextResponse.json(
      {
        success: true,
        ledger: created,
        samePartyWarning: dupCheck.hasSameMobile ? dupCheck.warningMessage : null,
        relatedLedgers: dupCheck.relatedLedgers,
      },
      { status: 201 }
    );
  } catch (err: any) {
    console.error('[POST /api/accounting/ledgers] Error:', err);
    return NextResponse.json({ error: err?.message || 'Failed to create ledger' }, { status: 500 });
  }
}

export async function PUT(req: NextRequest) {
  if (!isAccountantAuthenticated(req)) {
    return NextResponse.json({ error: 'Unauthorized. Accounting Profile access required.' }, { status: 401 });
  }

  try {
    await connectToDatabase();
    const user = getAuthenticatedUser(req);
    const body = await req.json();
    const ledgerId = String(body.ledgerId || body._id || '').trim();

    if (!ledgerId || !mongoose.Types.ObjectId.isValid(ledgerId)) {
      return NextResponse.json({ error: 'Valid ledgerId is required.' }, { status: 400 });
    }

    const ledger = await AccountingLedger.findById(ledgerId);
    if (!ledger) {
      return NextResponse.json({ error: 'Ledger not found.' }, { status: 404 });
    }

    const nextMobile =
      body.mobileNo !== undefined ? normalizePartyMobile(body.mobileNo) : normalizePartyMobile(ledger.mobileNo);
    if (!nextMobile || !isValidPartyMobile(nextMobile)) {
      return NextResponse.json(
        { error: 'Valid Primary Mobile No. (10–15 digits) is mandatory for every ledger.' },
        { status: 400 }
      );
    }

    const prevMobile = normalizePartyMobile(ledger.mobileNo);
    const existingSec = Array.isArray(ledger.secondaryMobileNos)
      ? ledger.secondaryMobileNos.map((s) => normalizePartyMobile(s)).filter(Boolean)
      : [];

    let nextSecondaries = existingSec.filter((s) => s !== nextMobile);
    let secondariesChanged = false;
    if (body.secondaryMobileNos !== undefined || body.alternateMobileNo !== undefined) {
      const secInput =
        body.secondaryMobileNos !== undefined ? body.secondaryMobileNos : body.alternateMobileNo;
      const secParsed = parseAndValidateSecondaryMobiles(secInput, nextMobile);
      if (!secParsed.valid) {
        return NextResponse.json({ error: secParsed.error }, { status: 400 });
      }
      nextSecondaries = secParsed.cleanSecondaries;
      secondariesChanged = nextSecondaries.join(',') !== existingSec.join(',');
    }

    const mobileChanged = nextMobile !== prevMobile;
    const dupCheck = await findSamePartyLedgersByMobile(nextMobile, ledgerId, nextSecondaries);

    if (dupCheck.hasSameMobile && (mobileChanged || secondariesChanged) && body.allowDuplicateMobile !== true) {
      return NextResponse.json(
        {
          requiresMobileWarningConfirm: true,
          warning: dupCheck.warningMessage,
          mobileNo: nextMobile,
          relatedLedgers: dupCheck.relatedLedgers,
          combinedBalance: dupCheck.combinedBalance,
        },
        { status: 409 }
      );
    }

    if (body.ledgerName !== undefined && String(body.ledgerName).trim()) {
      ledger.ledgerName = String(body.ledgerName).trim();
    }
    if (body.partyName !== undefined) {
      ledger.partyName = String(body.partyName).trim() || ledger.ledgerName;
    }
    ledger.mobileNo = nextMobile;
    ledger.secondaryMobileNos = nextSecondaries;
    ledger.alternateMobileNo = nextSecondaries[0] || '';
    ledger.partyGroupKey = dupCheck.partyGroupKey;
    if (body.defaultMarkas !== undefined) {
      ledger.defaultMarkas = Array.isArray(body.defaultMarkas)
        ? body.defaultMarkas
        : String(body.defaultMarkas || '')
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean);
    }
    if (body.gstin !== undefined) ledger.gstin = String(body.gstin || '').trim().toUpperCase();
    if (body.address !== undefined) ledger.address = String(body.address || '').trim();
    if (body.notes !== undefined) ledger.notes = String(body.notes || '').trim();
    if (body.whatsappAutoNotify !== undefined) ledger.whatsappAutoNotify = Boolean(body.whatsappAutoNotify);
    if (body.preferredWhatsappChatKey !== undefined) {
      ledger.preferredWhatsappChatKey = String(body.preferredWhatsappChatKey || '').trim();
    }
    if (body.openingBalance !== undefined) {
      const openingVal = Number(body.openingBalance) || 0;
      const openingType = String(body.openingBalanceType || 'SIGN').toUpperCase();
      ledger.openingBalance =
        openingType === 'CR'
          ? -Math.abs(openingVal)
          : openingType === 'DR'
          ? Math.abs(openingVal)
          : openingVal;
    }
    if (dupCheck.hasSameMobile) {
      ledger.duplicateMobileAcknowledged = true;
    }
    ledger.lastModifiedBy = user.username;
    await ledger.save();

    // Propagate updated mobileNo & partyGroupKey to mapped receipts & vouchers of this ledger
    if (mobileChanged) {
      await Promise.all([
        AccountingReceiptMapping.updateMany(
          { ledgerId: ledger._id },
          {
            $set: {
              mobileNo: nextMobile,
              partyGroupKey: dupCheck.partyGroupKey,
              ledgerName: ledger.ledgerName,
            },
          }
        ),
        AccountingVoucher.updateMany(
          { ledgerId: ledger._id },
          {
            $set: {
              mobileNo: nextMobile,
              partyGroupKey: dupCheck.partyGroupKey,
              ledgerName: ledger.ledgerName,
            },
          }
        ),
      ]);
    }

    return NextResponse.json({
      success: true,
      ledger,
      samePartyWarning: dupCheck.hasSameMobile ? dupCheck.warningMessage : null,
      relatedLedgers: dupCheck.relatedLedgers,
    });
  } catch (err: any) {
    console.error('[PUT /api/accounting/ledgers] Error:', err);
    return NextResponse.json({ error: err?.message || 'Failed to update ledger' }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  if (!isAccountantAuthenticated(req)) {
    return NextResponse.json({ error: 'Unauthorized. Accounting Profile access required.' }, { status: 401 });
  }

  try {
    await connectToDatabase();
    const { searchParams } = new URL(req.url);
    const ledgerId = String(searchParams.get('ledgerId') || '').trim();
    if (!ledgerId || !mongoose.Types.ObjectId.isValid(ledgerId)) {
      return NextResponse.json({ error: 'Valid ledgerId is required.' }, { status: 400 });
    }

    const oid = new mongoose.Types.ObjectId(ledgerId);
    const [mappedCount, voucherCount] = await Promise.all([
      AccountingReceiptMapping.countDocuments({ ledgerId: oid }),
      AccountingVoucher.countDocuments({ ledgerId: oid }),
    ]);

    if (mappedCount > 0 || voucherCount > 0) {
      return NextResponse.json(
        {
          error: `Cannot delete ledger because it has ${mappedCount} mapped receipt(s) and ${voucherCount} voucher entry/entries. Unmap receipts and clear vouchers first.`,
        },
        { status: 400 }
      );
    }

    await AccountingLedger.findByIdAndDelete(oid);
    return NextResponse.json({ success: true, message: 'Ledger deleted.' });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Failed to delete ledger' }, { status: 500 });
  }
}
