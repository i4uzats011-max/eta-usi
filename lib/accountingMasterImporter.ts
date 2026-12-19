import fs from 'fs';
import path from 'path';
import AccountingGroup from '@/models/AccountingGroup';
import AccountingLedger from '@/models/AccountingLedger';
import AccountingStockItem from '@/models/AccountingStockItem';
import WarehouseReceipt from '@/models/WarehouseReceipt';
import { inferPrimaryGroupNature } from '@/lib/accountingService';

const BASE_PRIMARY_GROUPS = [
  'Sundry Debtors',
  'Sundry Creditors',
  'Bank Accounts',
  'Cash-in-Hand',
  'Direct Expenses',
  'Indirect Expenses',
  'Sales Accounts',
  'Purchase Accounts',
  'Indirect Incomes',
  'Direct Incomes',
  'Current Assets',
  'Current Liabilities',
  'Loans & Advances (Asset)',
  'Loans (Liability)',
  'Capital Account',
  'Investments',
  'Deposits (Asset)',
  'Fixed Assets',
  'Duties & Taxes',
  'Provisions',
  'Reserves & Surplus',
  'Suspense A/c',
];

function parseCsvLines(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        row.push(cell);
        cell = '';
      } else if (ch === '\r') {
        continue;
      } else if (ch === '\n') {
        row.push(cell);
        if (row.some((c) => c.trim())) rows.push(row);
        row = [];
        cell = '';
      } else {
        cell += ch;
      }
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    if (row.some((c) => c.trim())) rows.push(row);
  }
  return rows;
}

function readUtf16TallyFile(filePath: string): string {
  if (!fs.existsSync(filePath)) return '';
  const buf = fs.readFileSync(filePath);
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return buf.subarray(2).toString('utf16le');
  }
  // Check UTF-16LE without BOM
  if (buf.length >= 4 && buf[1] === 0x00 && buf[3] === 0x00) {
    return buf.toString('utf16le');
  }
  return buf.toString('utf8');
}

function parseTallyDecimal(raw?: string): number {
  const cleaned = String(raw || '')
    .replace(/,/g, '')
    .replace(/[^\d.-]/g, '')
    .trim();
  const n = parseFloat(cleaned);
  return Number.isFinite(n) ? n : 0;
}

export interface ParsedMasterLedgerRow {
  ledgerName: string;
  userGroupName: string;
  primaryGroupName: string;
  tallyGuid: string;
  openingBalance: number;
  openingType: 'Dr' | 'Cr';
}

export function parseMasterTallyExports(baseDir = path.join(process.cwd(), 'ACCOUTS DATA', 'MASTOR')): {
  rows: ParsedMasterLedgerRow[];
  primaryGroups: Set<string>;
  subGroupToPrimary: Map<string, string>;
} {
  const voucherPath = path.join(baseDir, 'Accounting Voucher.txt');
  const tallyPath = path.join(baseDir, 'Tally.txt');

  const vLines = parseCsvLines(readUtf16TallyFile(voucherPath));
  const tLines = parseCsvLines(readUtf16TallyFile(tallyPath));

  const rows: ParsedMasterLedgerRow[] = [];
  const primaryGroups = new Set<string>(BASE_PRIMARY_GROUPS);
  const subGroupToPrimary = new Map<string, string>();
  const seenLowerNames = new Set<string>();

  for (let i = 0; i < vLines.length; i++) {
    const vr = vLines[i];
    const tr = tLines[i] || [];
    const ledgerName = String(vr[0] || '').replace(/\t+/g, ' ').trim();
    if (!ledgerName) continue;
    const lowName = ledgerName.toLowerCase();
    if (seenLowerNames.has(lowName)) continue;
    seenLowerNames.add(lowName);

    const rawUserGroup = String(vr[1] || '').trim() || 'Sundry Debtors';
    let primaryGroupName = '';
    let openingBalance = 0;

    const markerIdx = tr.indexOf('(-)1');
    if (markerIdx >= 0) {
      primaryGroupName = String(tr[markerIdx + 1] || '').trim();
      openingBalance = parseTallyDecimal(tr[markerIdx + 2]);
    }
    if (!primaryGroupName) {
      primaryGroupName = BASE_PRIMARY_GROUPS.find((pg) => pg.toLowerCase() === rawUserGroup.toLowerCase()) || 'Sundry Debtors';
    }

    primaryGroups.add(primaryGroupName);
    if (rawUserGroup.toLowerCase() !== primaryGroupName.toLowerCase() && !subGroupToPrimary.has(rawUserGroup)) {
      subGroupToPrimary.set(rawUserGroup, primaryGroupName);
    }

    const tallyGuid = String(tr[16] || '').trim();
    const isCreditNature = inferPrimaryGroupNature(primaryGroupName) === 'LIABILITIES' || inferPrimaryGroupNature(primaryGroupName) === 'INCOME';
    const openingType: 'Dr' | 'Cr' = isCreditNature && openingBalance > 0 ? 'Cr' : 'Dr';
    const signedOpening = openingType === 'Cr' ? -Math.abs(openingBalance) : openingBalance;

    rows.push({
      ledgerName,
      userGroupName: rawUserGroup,
      primaryGroupName,
      tallyGuid,
      openingBalance: signedOpening,
      openingType,
    });
  }

  return { rows, primaryGroups, subGroupToPrimary };
}

/**
 * Idempotent importer: seeds Primary Groups + Nested User Sub-Groups + All 1,105 Master Ledgers
 * in `pending_mobile` profiling mode without touching already-activated ledgers.
 */
export async function importTallyMasterToDatabase(createdBy = 'master_import'): Promise<{
  primaryGroupsCount: number;
  subGroupsCreated: number;
  ledgersImported: number;
  ledgersSkippedExisting: number;
  stockItemsSeeded: number;
}> {
  const { rows, primaryGroups, subGroupToPrimary } = parseMasterTallyExports();

  const existingGroups = await AccountingGroup.find({}).lean();
  const groupMap = new Map<string, any>();
  for (const g of existingGroups as any[]) {
    groupMap.set(String(g.groupNameLower || g.groupName || '').toLowerCase(), g);
  }

  // 1. Ensure Root Primary Groups (level 0)
  for (const pgName of Array.from(primaryGroups)) {
    const low = pgName.toLowerCase();
    if (!groupMap.has(low)) {
      const nature = inferPrimaryGroupNature(pgName);
      const created: any = await AccountingGroup.create({
        groupName: pgName,
        groupNameLower: low,
        parentGroupId: null,
        parentGroupName: '',
        primaryGroupName: pgName,
        groupNature: nature,
        level: 0,
        pathNames: [pgName],
        isPrimary: true,
        affectsGrossProfit: /sales|purchase|direct/i.test(pgName),
        createdBy,
      });
      groupMap.set(low, created.toObject ? created.toObject() : created);
    }
  }

  // 2. Ensure Secondary User-Defined Groups (level 1 under Primary Group)
  let subGroupsCreated = 0;
  for (const [subName, primName] of Array.from(subGroupToPrimary.entries())) {
    const low = subName.toLowerCase();
    if (groupMap.has(low)) continue;
    const parentDoc = groupMap.get(primName.toLowerCase());
    const nature = inferPrimaryGroupNature(primName);
    const created: any = await AccountingGroup.create({
      groupName: subName,
      groupNameLower: low,
      parentGroupId: parentDoc?._id ? String(parentDoc._id) : null,
      parentGroupName: primName,
      primaryGroupName: primName,
      groupNature: nature,
      level: 1,
      pathNames: [primName, subName],
      isPrimary: false,
      affectsGrossProfit: /sales|purchase|direct/i.test(primName),
      createdBy,
    });
    groupMap.set(low, created.toObject ? created.toObject() : created);
    subGroupsCreated++;
  }

  // 3. Upsert Master Ledgers (`pending_mobile`, `mobileNo: ''`) preserving already-created ledgers
  const existingLedgers = await AccountingLedger.find({}).select('ledgerName ledgerCode').lean();
  const existingNames = new Set<string>(
    (existingLedgers as any[]).map((l) => String(l.ledgerName || '').trim().toLowerCase()),
  );
  let maxCodeNum = 0;
  for (const l of existingLedgers as any[]) {
    const m = String(l.ledgerCode || '').match(/(\d+)$/);
    if (m) maxCodeNum = Math.max(maxCodeNum, parseInt(m[1], 10));
  }

  let ledgersImported = 0;
  let ledgersSkippedExisting = 0;
  const CHUNK = 50;
  const toInsert: ParsedMasterLedgerRow[] = [];
  for (const r of rows) {
    if (existingNames.has(r.ledgerName.toLowerCase())) {
      ledgersSkippedExisting++;
    } else {
      toInsert.push(r);
      existingNames.add(r.ledgerName.toLowerCase());
    }
  }

  for (let idx = 0; idx < toInsert.length; idx += CHUNK) {
    const slice = toInsert.slice(idx, idx + CHUNK);
    await Promise.all(
      slice.map((item, sIdx) => {
        const codeNum = maxCodeNum + idx + sIdx + 1;
        const ledgerCode = `LDG-${String(codeNum).padStart(4, '0')}`;
        const grp = groupMap.get(item.userGroupName.toLowerCase()) || groupMap.get(item.primaryGroupName.toLowerCase());
        const pathArr = Array.isArray(grp?.pathNames) && grp.pathNames.length
          ? grp.pathNames
          : item.userGroupName.toLowerCase() === item.primaryGroupName.toLowerCase()
          ? [item.primaryGroupName]
          : [item.primaryGroupName, item.userGroupName];
        return AccountingLedger.create({
          ledgerCode,
          ledgerName: item.ledgerName,
          partyName: item.ledgerName,
          groupId: grp?._id ? String(grp._id) : null,
          groupName: item.userGroupName,
          primaryGroup: item.primaryGroupName,
          groupPath: pathArr.join(' > '),
          activationStatus: 'pending_mobile',
          tallyGuid: item.tallyGuid,
          openingType: item.openingType,
          mobileNo: '',
          secondaryMobileNos: [],
          alternateMobileNo: '',
          partyGroupKey: '',
          allMobileGroupKeys: [],
          defaultMarkas: [],
          openingBalance: item.openingBalance,
          totalDebits: 0,
          totalCredits: 0,
          currentBalance: item.openingBalance,
          whatsappAutoNotify: true,
          isActive: false,
          createdBy,
          lastModifiedBy: createdBy,
        });
      }),
    );
    ledgersImported += slice.length;
  }

  // 4. Auto-seed Stock Items from warehouse commodities if empty
  let stockItemsSeeded = 0;
  const existingItemCount = await AccountingStockItem.countDocuments({});
  if (existingItemCount === 0) {
    const whItems = await WarehouseReceipt.find({ commodity: { $ne: '' } })
      .select('english commodity')
      .limit(120)
      .lean()
      .catch(() => []);
    const defaults = [
      'LED TUBELIGHT WITH CONNECTORS',
      'CUTTING MACHINE CBM',
      'SHOES',
      'GARMENTS',
      'EARPHONE CASE',
      'POE NETWORK SWITCHES',
      'HARDWARE ITEMS',
      ...(whItems as any[]).map((w) => String(w.english || w.commodity || '').trim().toUpperCase()),
    ].filter((x) => x.length >= 2);
    const uniqItems = Array.from(new Set(defaults)).slice(0, 45);
    for (const itemName of uniqItems) {
      await AccountingStockItem.create({
        itemName,
        itemNameLower: itemName.toLowerCase(),
        category: 'Logistics Freight',
        defaultUnit: 'CBM',
        isActive: true,
        createdBy,
      }).catch(() => {});
      stockItemsSeeded++;
    }
  }

  return {
    primaryGroupsCount: primaryGroups.size,
    subGroupsCreated,
    ledgersImported,
    ledgersSkippedExisting,
    stockItemsSeeded,
  };
}
