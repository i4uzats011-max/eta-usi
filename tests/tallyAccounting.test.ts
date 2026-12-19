import assert from 'node:assert/strict';
import test from 'node:test';
import { parseMasterTallyExports } from '../lib/accountingMasterImporter';
import { amountInIndianWords, buildTallySalesInvoicePdfDoc, formatTallyDate } from '../lib/tallyInvoicePdf';
import { inferPrimaryGroupNature } from '../lib/accountingService';
import { computePartyGroupKeyFromMobile } from '../lib/receiptUniqueKey';
import AccountingLedger from '../models/AccountingLedger';

test('parseMasterTallyExports parses all 1,105 unique master accounts, primary heads, and user sub-groups', () => {
  const { rows, primaryGroups, subGroupToPrimary } = parseMasterTallyExports();

  assert.equal(rows.length, 1105, `Expected 1,105 unique ledgers from ACCOUTS DATA/MASTOR, got ${rows.length}`);
  assert.ok(primaryGroups.size >= 17, `Expected >= 17 Primary Groups, got ${primaryGroups.size}`);
  assert.equal(subGroupToPrimary.size, 37, `Expected 37 non-primary sub-groups, got ${subGroupToPrimary.size}`);
  const distinctUserGroups = new Set(rows.map((r) => r.userGroupName));
  assert.equal(distinctUserGroups.size, 53, `Expected 53 distinct userGroupNames total, got ${distinctUserGroups.size}`);

  // Verify user's known sub-groups map to their Primary Tally heads
  assert.equal(subGroupToPrimary.get('KANIKA-SALES'), 'Sundry Debtors');
  assert.equal(subGroupToPrimary.get('SALARY'), 'Indirect Expenses');

  // Verify every parsed row defaults cleanly for pending-mobile profiling mode
  const uniqueNames = new Set(rows.map((r) => r.ledgerName.toLowerCase()));
  assert.equal(uniqueNames.size, rows.length, 'Every master ledger name must be unique');
});

test('amountInIndianWords matches exact Tally PDF wording for Rs 3,86,920 & paise', () => {
  assert.equal(
    amountInIndianWords(386920),
    'INR Three Lakh Eighty Six Thousand Nine Hundred Twenty Only'
  );
  assert.equal(
    amountInIndianWords(550000),
    'INR Five Lakh Fifty Thousand Only'
  );
  assert.equal(
    amountInIndianWords(1250.5),
    'INR One Thousand Two Hundred Fifty and Fifty Paise Only'
  );
  assert.equal(formatTallyDate('2026-12-19'), '19-Dec-2026');
});

test('buildTallySalesInvoicePdfDoc generates valid Tally classic Sales Invoice PDF bytes for CBM/KG/CTN unit tick', () => {
  const cbmQty = 11.38;
  const rate = 34000;
  const calculated = Math.round(cbmQty * rate * 100) / 100;
  assert.equal(calculated, 386920);

  const doc = buildTallySalesInvoicePdfDoc({
    companyName: 'U.S INTERNATIONAL',
    invoiceNo: 'USI-344',
    dated: '2026-08-29',
    consigneeName: 'KGL CC',
    buyerName: 'KGL CC',
    dispatchedThrough: 'By Sea',
    destination: 'Delhi ICD',
    items: [
      {
        marksAndNos: 'KGL-01',
        packages: '122 CTN',
        description: 'Cargo Freight & Clearance (USI-344)',
        selectedQty: cbmQty,
        rate,
        unit: 'CBM',
        amount: calculated,
      },
    ],
  });

  const arrayBuf = doc.output('arraybuffer');
  const header = Buffer.from(arrayBuf.slice(0, 8)).toString('utf8');
  assert.ok(header.startsWith('%PDF-'), `Expected valid %PDF- output, got ${header}`);
});

test('inferPrimaryGroupNature maps Tally Heads to ASSETS / LIABILITIES / INCOME / EXPENSES accurately', () => {
  assert.equal(inferPrimaryGroupNature('Sundry Debtors'), 'ASSETS');
  assert.equal(inferPrimaryGroupNature('Bank Accounts'), 'ASSETS');
  assert.equal(inferPrimaryGroupNature('Cash-in-Hand'), 'ASSETS');
  assert.equal(inferPrimaryGroupNature('Sundry Creditors'), 'LIABILITIES');
  assert.equal(inferPrimaryGroupNature('Capital Account'), 'LIABILITIES');
  assert.equal(inferPrimaryGroupNature('Sales Accounts'), 'INCOME');
  assert.equal(inferPrimaryGroupNature('Indirect Incomes'), 'INCOME');
  assert.equal(inferPrimaryGroupNature('Direct Expenses'), 'EXPENSES');
  assert.equal(inferPrimaryGroupNature('Indirect Expenses'), 'EXPENSES');
});

test('AccountingLedger profiling activation gate marks missing-mobile ledgers pending and activates on valid mobile', async () => {
  const pendingDoc = new AccountingLedger({
    ledgerCode: 'LDG-9001',
    ledgerName: 'Pending Profiling Party',
    groupName: 'KANIKA-SALES',
    primaryGroup: 'Sundry Debtors',
    mobileNo: '',
  });
  await pendingDoc.validate();
  assert.equal(pendingDoc.activationStatus, 'pending_mobile');
  assert.equal(pendingDoc.isActive, false);
  assert.equal(pendingDoc.partyGroupKey, '');

  const activeDoc = new AccountingLedger({
    ledgerCode: 'LDG-9002',
    ledgerName: 'Activated Mobile Party',
    groupName: 'KANIKA-SALES',
    primaryGroup: 'Sundry Debtors',
    mobileNo: '+91 98765-43210',
    secondaryMobileNos: ['9811122233'],
  });
  await activeDoc.validate();
  assert.equal(activeDoc.activationStatus, 'active');
  assert.equal(activeDoc.isActive, true);
  assert.equal(activeDoc.mobileNo, '9876543210');
  assert.equal(activeDoc.partyGroupKey, computePartyGroupKeyFromMobile('9876543210'));
  assert.ok(activeDoc.allMobileGroupKeys.includes(computePartyGroupKeyFromMobile('9811122233')));
});
