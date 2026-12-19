'use client';

import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  FolderTree,
  FolderPlus,
  ChevronRight,
  ChevronDown,
  UploadCloud,
  CheckCircle2,
  Clock,
  Phone,
  Search,
  Users,
  Plus,
  Trash2,
  FileSpreadsheet,
  X,
  AlertTriangle,
} from 'lucide-react';

export interface GroupTreeNode {
  _id: string;
  groupName: string;
  parentGroupId: string | null;
  parentGroupName: string;
  primaryGroupName: string;
  groupNature: 'ASSETS' | 'LIABILITIES' | 'INCOME' | 'EXPENSES';
  level: number;
  pathNames: string[];
  isPrimary: boolean;
  directLedgerCount: number;
  totalLedgerCount: number;
  totalActiveCount: number;
  totalPendingCount: number;
  netBalance: number;
  children: GroupTreeNode[];
}

export interface ChartLedgerSummary {
  _id: string;
  ledgerCode: string;
  ledgerName: string;
  partyName: string;
  mobileNo: string;
  secondaryMobileNos: string[];
  activationStatus?: 'pending_mobile' | 'active';
  isActive?: boolean;
  groupId?: string;
  groupName?: string;
  primaryGroup?: string;
  groupPath?: string | string[];
  openingBalance: number;
  currentBalance: number;
  sameMobileLedgerCount: number;
  hasMultipleLedgersOnSameMobile: boolean;
  partyCombinedBalance: number;
}

interface Props {
  ledgers: ChartLedgerSummary[];
  onRefreshAll: () => Promise<void> | void;
  onActivateOrEditLedger: (ledger: ChartLedgerSummary) => void;
  onCreateLedgerInGroup: (groupId: string, groupName: string) => void;
  onBanner: (type: 'success' | 'error', msg: string) => void;
}

const fmtINR = (val: number) =>
  new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 2,
  }).format(Math.abs(Number(val) || 0));

export default function TallyChartOfAccounts({
  ledgers,
  onRefreshAll,
  onActivateOrEditLedger,
  onCreateLedgerInGroup,
  onBanner,
}: Props) {
  const [tree, setTree] = useState<GroupTreeNode[]>([]);
  const [flatGroups, setFlatGroups] = useState<GroupTreeNode[]>([]);
  const [loadingGroups, setLoadingGroups] = useState(true);
  const [importingMaster, setImportingMaster] = useState(false);

  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const [selectedGroupId, setSelectedGroupId] = useState<string>('ALL');
  const [statusFilter, setStatusFilter] = useState<'all' | 'pending_mobile' | 'active'>('all');
  const [searchQuery, setSearchQuery] = useState('');

  // Create Sub-Group Modal
  const [showGroupModal, setShowGroupModal] = useState(false);
  const [newGroupName, setNewGroupName] = useState('');
  const [newParentGroupId, setNewParentGroupId] = useState('');
  const [newGroupNature, setNewGroupNature] = useState<'ASSETS' | 'LIABILITIES' | 'INCOME' | 'EXPENSES'>('ASSETS');
  const [savingGroup, setSavingGroup] = useState(false);

  const fetchGroups = useCallback(async () => {
    setLoadingGroups(true);
    try {
      const res = await fetch('/api/accounting/groups', { cache: 'no-store' });
      const data = await res.json();
      if (res.ok) {
        setTree(data.tree || []);
        setFlatGroups(data.groups || []);
        // Expand primary heads that have children or selected nodes cleanly
        setExpandedIds((prev) => {
          if (prev.size > 0) return prev;
          const next = new Set<string>();
          for (const g of data.tree || []) {
            if (g.totalLedgerCount > 0 || g.children.length > 0) next.add(g._id);
          }
          return next;
        });
      }
    } catch (err: any) {
      onBanner('error', err?.message || 'Failed to load Tally groups');
    } finally {
      setLoadingGroups(false);
    }
  }, [onBanner]);

  useEffect(() => {
    fetchGroups();
  }, [fetchGroups, ledgers.length]);

  const handleImportMaster = async () => {
    setImportingMaster(true);
    try {
      const res = await fetch('/api/accounting/master-import', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Master import failed');
      onBanner(
        'success',
        `Tally Master Synced: ${data.primaryGroupsCount} Primary Heads, ${data.subGroupsCreated} New Sub-Groups, ${data.ledgersImported} Ledgers Imported (${data.ledgersSkippedExisting} already present) in Pending-Mobile Profiling Mode.`
      );
      await fetchGroups();
      await onRefreshAll();
    } catch (err: any) {
      onBanner('error', err?.message || 'Master import failed');
    } finally {
      setImportingMaster(false);
    }
  };

  const handleCreateGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newGroupName.trim()) return;
    setSavingGroup(true);
    try {
      const res = await fetch('/api/accounting/groups', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          groupName: newGroupName.trim(),
          parentGroupId: newParentGroupId || null,
          groupNature: newGroupNature,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to create sub-group');
      onBanner('success', `Accounting Group "${data.group.groupName}" created cleanly.`);
      setShowGroupModal(false);
      setNewGroupName('');
      if (newParentGroupId) {
        setExpandedIds((prev) => new Set(prev).add(newParentGroupId));
      }
      await fetchGroups();
    } catch (err: any) {
      onBanner('error', err?.message || 'Failed to create group');
    } finally {
      setSavingGroup(false);
    }
  };

  const handleDeleteGroup = async (node: GroupTreeNode) => {
    if (!window.confirm(`Delete empty Sub-Group "${node.groupName}"?`)) return;
    try {
      const res = await fetch(`/api/accounting/groups?id=${encodeURIComponent(node._id)}`, {
        method: 'DELETE',
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Delete failed');
      onBanner('success', `Deleted group "${node.groupName}".`);
      if (selectedGroupId === node._id) setSelectedGroupId('ALL');
      await fetchGroups();
    } catch (err: any) {
      onBanner('error', err?.message || 'Could not delete group');
    }
  };

  // Compute selected group + all descendant group IDs + group names for drill-down filtering
  const selectedSubtree = useMemo(() => {
    if (selectedGroupId === 'ALL') return null;
    const ids = new Set<string>();
    const names = new Set<string>();
    const findAndCollect = (nodes: GroupTreeNode[]): GroupTreeNode | null => {
      for (const n of nodes) {
        if (n._id === selectedGroupId) return n;
        const hit = findAndCollect(n.children);
        if (hit) return hit;
      }
      return null;
    };
    const rootNode = findAndCollect(tree);
    if (!rootNode) return null;
    const collectAll = (n: GroupTreeNode) => {
      ids.add(n._id);
      names.add(n.groupName.trim().toLowerCase());
      for (const c of n.children) collectAll(c);
    };
    collectAll(rootNode);
    return { node: rootNode, ids, names };
  }, [selectedGroupId, tree]);

  const filteredLedgers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return ledgers.filter((l) => {
      const isAct = Boolean(l.mobileNo) && l.activationStatus !== 'pending_mobile' && l.isActive !== false;
      if (statusFilter === 'active' && !isAct) return false;
      if (statusFilter === 'pending_mobile' && isAct) return false;

      if (selectedSubtree) {
        const lid = String(l.groupId || '');
        const lname = String(l.groupName || l.primaryGroup || '').trim().toLowerCase();
        if (!selectedSubtree.ids.has(lid) && !selectedSubtree.names.has(lname)) return false;
      }

      if (q) {
        const hay = `${l.ledgerName} ${l.ledgerCode} ${l.mobileNo} ${l.groupName || ''} ${l.primaryGroup || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [ledgers, statusFilter, selectedSubtree, searchQuery]);

  const totalPending = useMemo(
    () => ledgers.filter((l) => !l.mobileNo || l.activationStatus === 'pending_mobile').length,
    [ledgers]
  );
  const totalActive = ledgers.length - totalPending;

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const renderTreeNode = (node: GroupTreeNode, depth = 0) => {
    const hasChildren = node.children.length > 0;
    const isExpanded = expandedIds.has(node._id);
    const isSelected = selectedGroupId === node._id;

    return (
      <div key={node._id}>
        <div
          onClick={() => setSelectedGroupId(node._id)}
          style={{ paddingLeft: `${8 + depth * 14}px` }}
          className={`group flex items-center justify-between gap-2 py-1.5 pr-2 rounded-lg text-xs cursor-pointer transition ${
            isSelected
              ? 'bg-indigo-600/30 border border-indigo-500/50 text-white'
              : 'hover:bg-slate-800/70 text-slate-300 border border-transparent'
          }`}
        >
          <div className="flex items-center gap-1.5 min-w-0">
            {hasChildren ? (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  toggleExpand(node._id);
                }}
                className="p-0.5 rounded hover:bg-slate-700 text-slate-400"
              >
                {isExpanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
              </button>
            ) : (
              <span className="w-4 inline-block text-center text-slate-600">•</span>
            )}
            <span className={`truncate ${node.isPrimary ? 'font-bold text-amber-200' : 'font-medium'}`}>
              {node.groupName}
            </span>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-950/80 text-slate-400">
              {node.totalLedgerCount}
            </span>
            <button
              type="button"
              title="Add Child Sub-Group inside this group"
              onClick={(e) => {
                e.stopPropagation();
                setNewParentGroupId(node._id);
                setNewGroupNature(node.groupNature);
                setNewGroupName('');
                setShowGroupModal(true);
              }}
              className="opacity-0 group-hover:opacity-100 p-1 rounded bg-slate-800 hover:bg-indigo-600 text-indigo-300 hover:text-white transition"
            >
              <FolderPlus className="w-3 h-3" />
            </button>
            {!node.isPrimary && node.totalLedgerCount === 0 && node.children.length === 0 && (
              <button
                type="button"
                title="Delete empty Sub-Group"
                onClick={(e) => {
                  e.stopPropagation();
                  handleDeleteGroup(node);
                }}
                className="opacity-0 group-hover:opacity-100 p-1 rounded bg-slate-800 hover:bg-rose-600 text-rose-400 hover:text-white transition"
              >
                <Trash2 className="w-3 h-3" />
              </button>
            )}
          </div>
        </div>
        {hasChildren && isExpanded && (
          <div className="border-l border-slate-800/80 ml-3">
            {node.children.map((child) => renderTreeNode(child, depth + 1))}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-4">
      {/* Top Status & Master Importer Strip */}
      <div className="bg-slate-900/90 border border-indigo-700/40 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-4">
          <div className="flex items-center gap-2.5">
            <div className="p-2.5 rounded-xl bg-amber-500/15 border border-amber-500/30 text-amber-300">
              <FolderTree className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-sm font-black text-white">Tally Account Master &amp; Unlimited Group Hierarchy</h2>
              <p className="text-[11px] text-slate-400">
                Primary Heads → Nested Secondary/Sub-Groups → Unique Ledgers (Pending activation until Mobile No. added)
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 text-[11px] font-mono">
            <span className="px-2.5 py-1 rounded-lg bg-slate-950 border border-slate-800 text-slate-300">
              Groups: <b className="text-amber-300">{flatGroups.length}</b>
            </span>
            <span className="px-2.5 py-1 rounded-lg bg-emerald-950/60 border border-emerald-700/40 text-emerald-300">
              Active: <b>{totalActive}</b>
            </span>
            <span className="px-2.5 py-1 rounded-lg bg-amber-950/60 border border-amber-700/40 text-amber-300">
              Pending Mobile (Profiling): <b>{totalPending}</b>
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setNewParentGroupId(selectedGroupId !== 'ALL' ? selectedGroupId : '');
              setNewGroupName('');
              setShowGroupModal(true);
            }}
            className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-bold text-white flex items-center gap-1.5 cursor-pointer"
          >
            <FolderPlus className="w-4 h-4 text-indigo-400" />
            <span>Create Group / Sub-Group</span>
          </button>

          <button
            type="button"
            onClick={handleImportMaster}
            disabled={importingMaster}
            className="px-4 py-2 rounded-xl bg-gradient-to-r from-amber-600 to-orange-600 hover:from-amber-500 hover:to-orange-500 text-white text-xs font-bold flex items-center gap-1.5 shadow-md disabled:opacity-60 cursor-pointer"
          >
            <UploadCloud className="w-4 h-4" />
            <span>{importingMaster ? 'Importing 1,105 Master Accounts...' : 'Sync Tally Master (1,105 Accounts)'}</span>
          </button>
        </div>
      </div>

      {/* Split Layout: Left = Unlimited Group Tree, Right = Profiling & Activation Inspector */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Group Tree */}
        <div className="lg:col-span-4 bg-slate-900/80 border border-slate-800 rounded-2xl p-3 flex flex-col max-h-[680px]">
          <div className="flex items-center justify-between px-2 pb-2 mb-2 border-b border-slate-800">
            <span className="text-[11px] font-mono uppercase text-slate-400 font-bold">
              Chart of Accounts Tree
            </span>
            <button
              type="button"
              onClick={() => setSelectedGroupId('ALL')}
              className={`text-[11px] px-2 py-0.5 rounded font-bold cursor-pointer ${
                selectedGroupId === 'ALL'
                  ? 'bg-indigo-600 text-white'
                  : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
              }`}
            >
              All ({ledgers.length})
            </button>
          </div>

          <div className="overflow-y-auto flex-1 space-y-0.5 pr-1">
            {loadingGroups ? (
              <div className="text-center py-8 text-xs text-slate-500">Loading group hierarchy...</div>
            ) : tree.length === 0 ? (
              <div className="text-center py-8 text-xs text-slate-400 space-y-2">
                <p>No accounting groups loaded yet.</p>
                <p className="text-[11px] text-slate-500">Click &ldquo;Sync Tally Master&rdquo; above to import all 1,105 ledgers &amp; 53 groups.</p>
              </div>
            ) : (
              tree.map((node) => renderTreeNode(node, 0))
            )}
          </div>
        </div>

        {/* Ledgers Inspector */}
        <div className="lg:col-span-8 bg-slate-900/80 border border-slate-800 rounded-2xl p-4 flex flex-col max-h-[680px]">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 mb-3 border-b border-slate-800">
            <div>
              <h3 className="text-sm font-bold text-white">
                {selectedSubtree ? (
                  <span>
                    Group: <span className="text-amber-300">{selectedSubtree.node.pathNames.join(' → ')}</span>
                  </span>
                ) : (
                  'All Master Ledgers'
                )}
              </h3>
              <p className="text-[11px] text-slate-400">
                Showing {filteredLedgers.length} of {ledgers.length} ledgers. Enter a Primary Mobile No. on any pending ledger to activate it for Vouchers, Receipts &amp; WhatsApp.
              </p>
            </div>

            {selectedSubtree && (
              <button
                type="button"
                onClick={() => onCreateLedgerInGroup(selectedSubtree.node._id, selectedSubtree.node.groupName)}
                className="px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold flex items-center gap-1 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add Ledger Here</span>
              </button>
            )}
          </div>

          {/* Search & Status Filters */}
          <div className="flex flex-wrap items-center gap-2 mb-3">
            <div className="relative flex-1 min-w-[200px]">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-2.5" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search ledger name, code, mobile, or group..."
                className="w-full pl-9 pr-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-indigo-500"
              />
            </div>

            <div className="flex items-center bg-slate-950 border border-slate-800 rounded-xl p-1 text-[11px] font-bold">
              {[
                { id: 'all', label: 'All' },
                { id: 'pending_mobile', label: `Pending Mobile (${totalPending})` },
                { id: 'active', label: `Active (${totalActive})` },
              ].map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setStatusFilter(tab.id as any)}
                  className={`px-2.5 py-1 rounded-lg cursor-pointer transition ${
                    statusFilter === tab.id ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          {/* Ledger Table */}
          <div className="overflow-auto flex-1 rounded-xl border border-slate-800/80">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-950 text-[10px] font-mono uppercase text-slate-400 sticky top-0 z-10">
                <tr>
                  <th className="px-3 py-2.5">Ledger Name &amp; Group Path</th>
                  <th className="px-3 py-2.5">Status / Mobile Link</th>
                  <th className="px-3 py-2.5 text-right">Balance</th>
                  <th className="px-3 py-2.5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {filteredLedgers.slice(0, 250).map((l) => {
                  const isAct = Boolean(l.mobileNo) && l.activationStatus !== 'pending_mobile' && l.isActive !== false;
                  return (
                    <tr key={l._id} className="hover:bg-slate-800/40">
                      <td className="px-3 py-2">
                        <div className="font-bold text-white">{l.ledgerName}</div>
                        <div className="text-[10px] text-slate-400 font-mono mt-0.5">
                          {l.ledgerCode} ·{' '}
                          <span className="text-amber-300/90">
                            {Array.isArray(l.groupPath)
                              ? (l.groupPath.length > 0 ? l.groupPath.join(' → ') : l.primaryGroup || 'Sundry Debtors')
                              : String(l.groupPath || l.primaryGroup || 'Sundry Debtors')}
                          </span>
                        </div>
                      </td>

                      <td className="px-3 py-2">
                        {isAct ? (
                          <div className="space-y-0.5">
                            <span className="inline-flex items-center gap-1 text-[11px] font-mono text-emerald-300 font-bold">
                              <CheckCircle2 className="w-3 h-3" /> {l.mobileNo}
                            </span>
                            {l.secondaryMobileNos && l.secondaryMobileNos.length > 0 && (
                              <div className="text-[10px] text-slate-400 font-mono">
                                +{l.secondaryMobileNos.length} sec: {l.secondaryMobileNos.join(', ')}
                              </div>
                            )}
                            {l.hasMultipleLedgersOnSameMobile && (
                              <div className="text-[10px] text-amber-300 font-bold flex items-center gap-1">
                                <Users className="w-3 h-3" />
                                Linked ({l.sameMobileLedgerCount} ledgers on same mobile)
                              </div>
                            )}
                          </div>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-950/60 border border-amber-700/40 text-amber-300 text-[10px] font-bold">
                            <Clock className="w-3 h-3" /> Profiling Only (No Mobile)
                          </span>
                        )}
                      </td>

                      <td className="px-3 py-2 text-right font-mono">
                        <span className={l.currentBalance > 0 ? 'text-rose-300' : l.currentBalance < 0 ? 'text-emerald-300' : 'text-slate-400'}>
                          {fmtINR(l.currentBalance)} {l.currentBalance >= 0 ? 'Dr' : 'Cr'}
                        </span>
                      </td>

                      <td className="px-3 py-2 text-right">
                        <button
                          type="button"
                          onClick={() => onActivateOrEditLedger(l)}
                          className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer ${
                            isAct
                              ? 'bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700'
                              : 'bg-emerald-600 hover:bg-emerald-500 text-white shadow'
                          }`}
                        >
                          <Phone className="w-3 h-3" />
                          <span>{isAct ? 'Edit / Link Mobile' : 'Add Mobile & Activate'}</span>
                        </button>
                      </td>
                    </tr>
                  );
                })}
                {filteredLedgers.length > 250 && (
                  <tr>
                    <td colSpan={4} className="px-3 py-2 text-center text-[11px] text-slate-400 bg-slate-950/60">
                      Showing top 250 of {filteredLedgers.length} matches — narrow with Group filter or Search box.
                    </td>
                  </tr>
                )}
                {filteredLedgers.length === 0 && (
                  <tr>
                    <td colSpan={4} className="px-3 py-10 text-center text-xs text-slate-500">
                      No ledgers match this Group / Filter.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Create Group / Sub-Group Modal */}
      {showGroupModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-slate-900 border border-slate-800 rounded-2xl shadow-2xl overflow-hidden">
            <div className="p-4 bg-slate-950 border-b border-slate-800 flex items-center justify-between">
              <h3 className="text-sm font-black text-white">Create Accounting Group / Sub-Group</h3>
              <button type="button" onClick={() => setShowGroupModal(false)} className="text-slate-400 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCreateGroup} className="p-5 space-y-4 text-xs">
              <div>
                <label className="block font-mono uppercase text-slate-300 mb-1">Group Name *</label>
                <input
                  type="text"
                  required
                  value={newGroupName}
                  onChange={(e) => setNewGroupName(e.target.value)}
                  placeholder="e.g. North India Debtors or Factory Expense"
                  className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
                />
              </div>

              <div>
                <label className="block font-mono uppercase text-slate-300 mb-1">
                  Under Parent Group (Leave Blank for New Primary Head)
                </label>
                <select
                  value={newParentGroupId}
                  onChange={(e) => {
                    const pid = e.target.value;
                    setNewParentGroupId(pid);
                    const p = flatGroups.find((g) => g._id === pid);
                    if (p) setNewGroupNature(p.groupNature);
                  }}
                  className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
                >
                  <option value="">★ Primary / Top-Level Head (Level 0)</option>
                  {flatGroups.map((g) => (
                    <option key={g._id} value={g._id}>
                      {(g.pathNames && g.pathNames.length > 0 ? g.pathNames.join(' → ') : g.groupName)}
                    </option>
                  ))}
                </select>
              </div>

              {!newParentGroupId && (
                <div>
                  <label className="block font-mono uppercase text-slate-300 mb-1">Nature of Primary Group</label>
                  <select
                    value={newGroupNature}
                    onChange={(e) => setNewGroupNature(e.target.value as any)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white"
                  >
                    <option value="ASSETS">Assets</option>
                    <option value="LIABILITIES">Liabilities</option>
                    <option value="INCOME">Income</option>
                    <option value="EXPENSES">Expenses</option>
                  </select>
                </div>
              )}

              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowGroupModal(false)}
                  className="px-4 py-2 rounded-xl bg-slate-800 text-slate-300 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingGroup}
                  className="px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold cursor-pointer"
                >
                  {savingGroup ? 'Creating...' : 'Save Group'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
