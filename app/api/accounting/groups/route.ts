import { NextRequest, NextResponse } from 'next/server';
import { connectToDatabase } from '@/lib/mongodb';
import { isAccountantAuthenticated, getAuthenticatedUser } from '@/lib/auth';
import AccountingGroup, { AccountingGroupNature } from '@/models/AccountingGroup';
import AccountingLedger from '@/models/AccountingLedger';
import { inferPrimaryGroupNature } from '@/lib/accountingService';

export const dynamic = 'force-dynamic';

export interface GroupTreeNode {
  _id: string;
  groupName: string;
  parentGroupId: string | null;
  parentGroupName: string;
  primaryGroupName: string;
  groupNature: AccountingGroupNature;
  level: number;
  pathNames: string[];
  isPrimary: boolean;
  affectsGrossProfit: boolean;
  directLedgerCount: number;
  directActiveCount: number;
  directPendingCount: number;
  totalLedgerCount: number;
  totalActiveCount: number;
  totalPendingCount: number;
  netBalance: number; // +Dr, -Cr (rolled up including descendants)
  children: GroupTreeNode[];
}

/**
 * Recursively computes rolled-up ledger counts and net Dr/Cr balances across unlimited nested sub-groups.
 */
function buildGroupTree(groups: any[], ledgers: any[]): GroupTreeNode[] {
  const ledgersByGroupId = new Map<string, any[]>();
  const ledgersByGroupName = new Map<string, any[]>();

  for (const l of ledgers) {
    if (l.groupId) {
      const gid = String(l.groupId);
      if (!ledgersByGroupId.has(gid)) ledgersByGroupId.set(gid, []);
      ledgersByGroupId.get(gid)!.push(l);
    }
    const gname = String(l.groupName || l.primaryGroup || 'Sundry Debtors').trim().toLowerCase();
    if (!ledgersByGroupName.has(gname)) ledgersByGroupName.set(gname, []);
    ledgersByGroupName.get(gname)!.push(l);
  }

  const nodeMap = new Map<string, GroupTreeNode>();
  const matchedLedgerIds = new Set<string>();

  for (const g of groups) {
    const gid = String(g._id);
    const byId = ledgersByGroupId.get(gid) || [];
    const byName = (ledgersByGroupName.get(String(g.groupName || '').trim().toLowerCase()) || []).filter(
      (l) => !l.groupId || String(l.groupId) === gid
    );

    const directMap = new Map<string, any>();
    for (const l of [...byId, ...byName]) {
      const lid = String(l._id);
      if (!matchedLedgerIds.has(lid)) {
        directMap.set(lid, l);
        matchedLedgerIds.add(lid);
      }
    }
    const direct = Array.from(directMap.values());
    const directActive = direct.filter((l) => Boolean(l.isActive) && Boolean(l.mobileNo)).length;
    const directPending = direct.length - directActive;
    const directNet = direct.reduce((acc, l) => acc + (Number(l.currentBalance) || 0), 0);

    nodeMap.set(gid, {
      _id: gid,
      groupName: String(g.groupName || ''),
      parentGroupId: g.parentGroupId ? String(g.parentGroupId) : null,
      parentGroupName: String(g.parentGroupName || ''),
      primaryGroupName: String(g.primaryGroupName || g.groupName || ''),
      groupNature: (g.groupNature || inferPrimaryGroupNature(String(g.primaryGroupName || g.groupName))) as AccountingGroupNature,
      level: Number(g.level) || 0,
      pathNames: Array.isArray(g.pathNames) ? g.pathNames : [String(g.groupName || '')],
      isPrimary: Boolean(g.isPrimary),
      affectsGrossProfit: Boolean(g.affectsGrossProfit),
      directLedgerCount: direct.length,
      directActiveCount: directActive,
      directPendingCount: directPending,
      totalLedgerCount: direct.length,
      totalActiveCount: directActive,
      totalPendingCount: directPending,
      netBalance: directNet,
      children: [],
    });
  }

  const roots: GroupTreeNode[] = [];
  for (const node of nodeMap.values()) {
    if (node.parentGroupId && nodeMap.has(node.parentGroupId)) {
      nodeMap.get(node.parentGroupId)!.children.push(node);
    } else {
      roots.push(node);
    }
  }

  function rollup(node: GroupTreeNode): void {
    node.children.sort((a, b) => a.groupName.localeCompare(b.groupName));
    for (const child of node.children) {
      rollup(child);
      node.totalLedgerCount += child.totalLedgerCount;
      node.totalActiveCount += child.totalActiveCount;
      node.totalPendingCount += child.totalPendingCount;
      node.netBalance += child.netBalance;
    }
    node.netBalance = Math.round(node.netBalance * 100) / 100;
  }

  roots.sort((a, b) => a.groupName.localeCompare(b.groupName));
  for (const r of roots) rollup(r);
  return roots;
}

/**
 * GET /api/accounting/groups — Returns flat groups + recursive hierarchical group tree with balances.
 */
export async function GET(req: NextRequest) {
  try {
    if (!isAccountantAuthenticated(req)) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    await connectToDatabase();

    const groups = await AccountingGroup.find({}).sort({ level: 1, groupName: 1 }).lean();
    const ledgers = await AccountingLedger.find({}).lean();
    const tree = buildGroupTree(groups as any[], ledgers as any[]);

    // Also flatten rolled-up totals by id for easy lookup on frontend
    const rolledUpById = new Map<string, GroupTreeNode>();
    const collect = (nodes: GroupTreeNode[]) => {
      for (const n of nodes) {
        rolledUpById.set(n._id, n);
        collect(n.children);
      }
    };
    collect(tree);

    const enrichedGroups = (groups as any[]).map((g) => {
      const stats = rolledUpById.get(String(g._id));
      return {
        ...g,
        _id: String(g._id),
        directLedgerCount: stats?.directLedgerCount ?? 0,
        totalLedgerCount: stats?.totalLedgerCount ?? 0,
        totalActiveCount: stats?.totalActiveCount ?? 0,
        totalPendingCount: stats?.totalPendingCount ?? 0,
        netBalance: stats?.netBalance ?? 0,
      };
    });

    return NextResponse.json({
      groups: enrichedGroups,
      tree,
      totalGroups: enrichedGroups.length,
      primaryCount: enrichedGroups.filter((g) => g.isPrimary).length,
      subGroupCount: enrichedGroups.filter((g) => !g.isPrimary).length,
    });
  } catch (err: any) {
    console.error('GET /api/accounting/groups error:', err);
    return NextResponse.json({ error: err.message || 'Failed to load groups' }, { status: 500 });
  }
}

/**
 * POST /api/accounting/groups — Create a new Primary Group or nested Secondary/Sub-Secondary Group.
 */
export async function POST(req: NextRequest) {
  try {
    if (!isAccountantAuthenticated(req)) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const user = getAuthenticatedUser(req);
    await connectToDatabase();

    const body = await req.json();
    const groupName = String(body.groupName || '').trim();
    const parentGroupId = body.parentGroupId ? String(body.parentGroupId).trim() : null;
    const requestedNature = body.groupNature ? String(body.groupNature).trim().toUpperCase() : '';
    const affectsGrossProfit = Boolean(body.affectsGrossProfit);

    if (!groupName) {
      return NextResponse.json({ error: 'Group Name is required.' }, { status: 400 });
    }

    const groupNameLower = groupName.toLowerCase();
    const existing = await AccountingGroup.findOne({ groupNameLower }).lean();
    if (existing) {
      return NextResponse.json(
        { error: `Group "${groupName}" already exists under ${(existing as any).primaryGroupName}.` },
        { status: 409 }
      );
    }

    let parentGroupName = '';
    let primaryGroupName = groupName;
    let groupNature: AccountingGroupNature = (
      ['ASSETS', 'LIABILITIES', 'INCOME', 'EXPENSES'].includes(requestedNature)
        ? requestedNature
        : inferPrimaryGroupNature(groupName)
    ) as AccountingGroupNature;
    let level = 0;
    let pathNames = [groupName];
    let isPrimary = true;

    if (parentGroupId) {
      const parent: any = await AccountingGroup.findById(parentGroupId).lean();
      if (!parent) {
        return NextResponse.json({ error: 'Selected Parent Group not found.' }, { status: 404 });
      }
      parentGroupName = String(parent.groupName || '');
      primaryGroupName = String(parent.primaryGroupName || parent.groupName || '');
      groupNature = (parent.groupNature || inferPrimaryGroupNature(primaryGroupName)) as AccountingGroupNature;
      level = (Number(parent.level) || 0) + 1;
      pathNames = [...(Array.isArray(parent.pathNames) ? parent.pathNames : [parentGroupName]), groupName];
      isPrimary = false;
    }

    const created = await AccountingGroup.create({
      groupName,
      groupNameLower,
      parentGroupId: parentGroupId || null,
      parentGroupName,
      primaryGroupName,
      groupNature,
      level,
      pathNames,
      isPrimary,
      affectsGrossProfit,
      createdBy: user?.username || 'accountant',
    });

    return NextResponse.json({ group: created }, { status: 201 });
  } catch (err: any) {
    console.error('POST /api/accounting/groups error:', err);
    return NextResponse.json({ error: err.message || 'Failed to create accounting group' }, { status: 500 });
  }
}

/**
 * DELETE /api/accounting/groups?id=... — Deletes an empty non-primary sub-group.
 */
export async function DELETE(req: NextRequest) {
  try {
    if (!isAccountantAuthenticated(req)) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    await connectToDatabase();

    const { searchParams } = new URL(req.url);
    const id = String(searchParams.get('id') || '').trim();
    if (!id) {
      return NextResponse.json({ error: 'Group id is required.' }, { status: 400 });
    }

    const group: any = await AccountingGroup.findById(id).lean();
    if (!group) {
      return NextResponse.json({ error: 'Group not found.' }, { status: 404 });
    }
    if (group.isPrimary) {
      return NextResponse.json({ error: 'Primary Tally heads cannot be deleted.' }, { status: 400 });
    }

    const childGroupCount = await AccountingGroup.countDocuments({ parentGroupId: id });
    if (childGroupCount > 0) {
      return NextResponse.json(
        { error: `Cannot delete "${group.groupName}": it still contains ${childGroupCount} child sub-group(s).` },
        { status: 400 }
      );
    }

    const linkedLedgers = await AccountingLedger.countDocuments({ groupId: id });
    if (linkedLedgers > 0) {
      return NextResponse.json(
        { error: `Cannot delete "${group.groupName}": ${linkedLedgers} ledger(s) belong to this group.` },
        { status: 400 }
      );
    }

    await AccountingGroup.deleteOne({ _id: id });
    return NextResponse.json({ ok: true, deletedGroupName: group.groupName });
  } catch (err: any) {
    console.error('DELETE /api/accounting/groups error:', err);
    return NextResponse.json({ error: err.message || 'Failed to delete group' }, { status: 500 });
  }
}
