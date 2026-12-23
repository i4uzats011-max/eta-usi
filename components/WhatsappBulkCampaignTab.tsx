'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Layers,
  Loader2,
  Megaphone,
  PauseCircle,
  Phone,
  Plus,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  Sparkles,
  Trash2,
  Users,
  XCircle,
  Zap,
} from 'lucide-react';
import { personalizeBroadcastWithStyle } from '@/lib/whatsappBroadcastPersonalizer';
import { optimizeBroadcastCoveragePlan } from '@/lib/whatsappBroadcastOptimizer';

export interface BroadcastTargetItem {
  targetKey: string;
  targetType: 'group' | 'contact';
  phone: string;
  groupJid?: string;
  chatKey: string;
  name: string;
  source: string;
  hasIncomingText?: boolean;
  isSavedContact?: boolean;
  preferredLang?: string;
  groupNames?: string[];
  memberPhones10?: string[];
  memberCount?: number;
  unresolvedCount?: number;
  priorityTier: number;
  priorityLabel: string;
}

export interface BroadcastCampaignInfo {
  campaignId?: string;
  status?: 'active' | 'revoked' | 'completed';
  templateText?: string;
  languageMode?: string;
  contactRefPhone?: string;
  includeGroups?: boolean;
  includeContacts?: boolean;
  prioritizeInboundReplies?: boolean;
  skipGroupMembers?: boolean;
  coveredMembersCount?: number;
  allMembersCoveredGroupsCount?: number;
  optimizationPlan?: {
    totalUniqueReachablePhones?: number;
    activeGroupsNeededCount?: number;
    redundantGroupsSkippableCount?: number;
    contactsCoveredViaGroupsCount?: number;
    directOnlyContactsCount?: number;
    estimatedMessagesSaved?: number;
  };
  totalQueued?: number;
  groupsTotal?: number;
  contactsTotal?: number;
  createdBy?: string;
  createdAt?: string;
  revokedAt?: string | null;
  completedAt?: string | null;
}

export interface BroadcastStatsRow {
  jobId: string;
  campaignId?: string;
  targetType?: 'group' | 'contact';
  name: string;
  phone: string;
  groupJid?: string;
  chatKey: string;
  priorityTier: number;
  priorityLabel: string;
  hasIncomingText: boolean;
  isSavedContact: boolean;
  languageStyle?: string;
  preferredLang?: string;
  messagePreview: string;
  status: 'sent' | 'queued' | 'not_sent';
  sentOrder?: number | null;
  inboundPrioritized?: boolean;
  coveredByGroup?: string;
  skipCategory?: string;
  reason: string;
  queuedAt: string;
  processedAt: string | null;
}

export interface BroadcastMemberReachRow {
  phone10: string;
  phone: string;
  name: string;
  status: 'reached_group' | 'reached_direct' | 'unreached';
  viaGroupName: string;
  viaGroupJid: string;
  allGroupNames: string[];
  reachedAt: string | null;
  previousGroupName?: string;
  messagePreview?: string;
  belongsToGroups?: string[];
}

export interface BroadcastStatsData {
  summary: {
    total: number;
    sent: number;
    pending: number;
    notSent: number;
    coveredViaGroupCount?: number;
    allMembersCoveredGroupsCount?: number;
    coveredMembersCount?: number;
    totalMembersCount?: number;
    reachedMembersCount?: number;
    unreachedMembersCount?: number;
    reachedViaGroupsCount?: number;
    reachedDirectCount?: number;
    reachedPct?: number;
    groupsTotal?: number;
    groupsSent?: number;
    groupsPending?: number;
    contactsTotal?: number;
    contactsSent?: number;
    contactsPending?: number;
    inboundPrioritizedSent?: number;
    chattedFirstCount: number;
    savedCount: number;
    sentLastHour: number;
    sentToday: number;
    sentTodayGroups?: number;
    sentTodayContacts?: number;
    hourlyCap: number;
    dailyCap: number;
    nextSendInSec?: number;
  };
  campaign?: BroadcastCampaignInfo | null;
  rows: BroadcastStatsRow[];
  memberReachList?: BroadcastMemberReachRow[];
}

interface Props {
  viewMode?: 'compose' | 'log' | 'split';
  onSwitchToLog?: () => void;
  onSwitchToCompose?: () => void;
  botRunning: boolean;
  botStatus: string;
  accountOwnerPhone?: string;
  accountOwnerName?: string;
  pendingBroadcastCount: number;
  broadcastGroupsCount: number;
  broadcastContactsCount: number;
  broadcastCampaign?: BroadcastCampaignInfo | null;
  broadcastStats?: BroadcastStatsData;
  onRefreshState: () => Promise<void>;
}

function formatIstTime(iso?: string | null): string {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleTimeString('en-IN', {
      timeZone: 'Asia/Kolkata',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return '';
  }
}

function formatCountdown(sec: number): string {
  if (!sec || sec <= 0) return 'Ready now';
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return m > 0 ? `${m}m ${s}s` : `${s}s`;
}

const LANGUAGE_OPTIONS = [
  ['auto_mix', 'Auto Mix (4 Languages)'],
  ['hindi', 'Hindi (हिंदी)'],
  ['hinglish', 'Hinglish'],
  ['casual_english', 'Casual English'],
  ['proper_english', 'Proper English'],
] as const;

export default function WhatsappBulkCampaignTab({
  viewMode = 'split',
  onSwitchToLog,
  onSwitchToCompose,
  botRunning,
  botStatus,
  accountOwnerPhone,
  accountOwnerName,
  pendingBroadcastCount,
  broadcastGroupsCount,
  broadcastContactsCount,
  broadcastCampaign,
  broadcastStats,
  onRefreshState,
}: Props) {
  // Discovered Groups & Numbers for fine-grained selection
  const [groupsList, setGroupsList] = useState<BroadcastTargetItem[]>([]);
  const [contactsList, setContactsList] = useState<BroadcastTargetItem[]>([]);
  const [loadingTargets, setLoadingTargets] = useState(false);
  const [targetsLoadedOnce, setTargetsLoadedOnce] = useState(false);

  // Explicit Selection State (who to include / exclude)
  const [selectedGroupKeys, setSelectedGroupKeys] = useState<Set<string>>(new Set());
  const [selectedPhone10s, setSelectedPhone10s] = useState<Set<string>>(new Set());
  const [customNumbersList, setCustomNumbersList] = useState<BroadcastTargetItem[]>([]);
  const [customNumberInput, setCustomNumberInput] = useState('');
  const [targetFilterTab, setTargetFilterTab] = useState<'all' | 'groups' | 'contacts' | 'selected'>('all');
  const [targetSearch, setTargetSearch] = useState('');

  // Sending Policy & Message Composition
  const [includeGroups, setIncludeGroups] = useState(true);
  const [includeContacts, setIncludeContacts] = useState(true);
  const [prioritizeInboundReplies, setPrioritizeInboundReplies] = useState(true);
  const [skipGroupMembers, setSkipGroupMembers] = useState(true);
  const [messageText, setMessageText] = useState('');
  const [languageMode, setLanguageMode] = useState<'auto_mix' | 'hindi' | 'hinglish' | 'casual_english' | 'proper_english'>('auto_mix');
  const [showSamplePreview, setShowSamplePreview] = useState(false);

  // Campaign Control & Live Log State
  const [submitting, setSubmitting] = useState(false);
  const [revoking, setRevoking] = useState(false);
  const [upgrading, setUpgrading] = useState(false);
  const [resumingUnreached, setResumingUnreached] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'warn' | 'err'; text: string } | null>(null);
  const [logFilter, setLogFilter] = useState<'all' | 'sent' | 'queued' | 'inbound' | 'covered_group' | 'not_sent'>('all');
  const [logSearch, setLogSearch] = useState('');
  const [logViewMode, setLogViewMode] = useState<'queue_log' | 'member_reach'>('queue_log');
  const [memberReachFilter, setMemberReachFilter] = useState<'all' | 'reached_group' | 'reached_direct' | 'unreached'>('all');

  const loadAllTargets = useCallback(async (selectAllOnLoad = false) => {
    setLoadingTargets(true);
    try {
      const res = await fetch('/api/local/whatsapp-qr', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'get_broadcast_numbers' }),
      });
      const data = await res.json();
      if (res.ok && data?.success) {
        const grps: BroadcastTargetItem[] = Array.isArray(data.groups) ? data.groups : [];
        const cts: BroadcastTargetItem[] = Array.isArray(data.contacts) ? data.contacts : [];
        setGroupsList(grps);
        setContactsList(cts);
        if (selectAllOnLoad || !targetsLoadedOnce) {
          setSelectedGroupKeys(new Set(grps.map((g) => g.targetKey)));
          setSelectedPhone10s(new Set(cts.map((c) => c.phone.slice(-10))));
          setTargetsLoadedOnce(true);
        }
      }
    } catch {
      // ignore transient error
    } finally {
      setLoadingTargets(false);
    }
  }, [targetsLoadedOnce]);

  useEffect(() => {
    loadAllTargets(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const allContactsWithCustom = useMemo(
    () => [...customNumbersList, ...contactsList],
    [customNumbersList, contactsList]
  );

  const selectedGroupsCount = includeGroups
    ? groupsList.filter((g) => selectedGroupKeys.has(g.targetKey)).length
    : 0;
  const selectedContactsCount = includeContacts
    ? allContactsWithCustom.filter((c) => selectedPhone10s.has(c.phone.slice(-10))).length
    : 0;
  const totalSelectedCount = selectedGroupsCount + selectedContactsCount;

  const liveCoveragePlan = useMemo(() => {
    const selGroups = includeGroups
      ? groupsList.filter((g) => selectedGroupKeys.has(g.targetKey))
      : [];
    const selContacts = includeContacts
      ? allContactsWithCustom.filter((c) => selectedPhone10s.has(c.phone.slice(-10)))
      : [];
    return optimizeBroadcastCoveragePlan({
      groups: selGroups,
      contacts: selContacts,
      skipGroupMembers,
    });
  }, [groupsList, allContactsWithCustom, includeGroups, includeContacts, selectedGroupKeys, selectedPhone10s, skipGroupMembers]);

  const rankedGroupLookup = useMemo(() => {
    const m = new Map<string, (typeof liveCoveragePlan.orderedGroups)[number]>();
    for (const rg of liveCoveragePlan.orderedGroups) {
      m.set(rg.group.targetKey, rg);
    }
    return m;
  }, [liveCoveragePlan]);

  const filteredTargets = useMemo(() => {
    const q = targetSearch.trim().toLowerCase();
    const combined: BroadcastTargetItem[] = [];
    if (targetFilterTab !== 'contacts') {
      combined.push(...groupsList);
    }
    if (targetFilterTab !== 'groups') {
      combined.push(...allContactsWithCustom);
    }
    return combined.filter((item) => {
      const isSelected =
        item.targetType === 'group'
          ? includeGroups && selectedGroupKeys.has(item.targetKey)
          : includeContacts && selectedPhone10s.has(item.phone.slice(-10));
      if (targetFilterTab === 'selected' && !isSelected) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.chatKey.toLowerCase().includes(q) ||
        item.phone.toLowerCase().includes(q) ||
        item.priorityLabel.toLowerCase().includes(q)
      );
    });
  }, [
    targetFilterTab,
    targetSearch,
    groupsList,
    allContactsWithCustom,
    includeGroups,
    includeContacts,
    selectedGroupKeys,
    selectedPhone10s,
  ]);

  const handleSelectAll = () => {
    setIncludeGroups(true);
    setIncludeContacts(true);
    setSelectedGroupKeys(new Set(groupsList.map((g) => g.targetKey)));
    setSelectedPhone10s(new Set(allContactsWithCustom.map((c) => c.phone.slice(-10))));
  };

  const handleSelectOnlyGroups = () => {
    setIncludeGroups(true);
    setSelectedGroupKeys(new Set(groupsList.map((g) => g.targetKey)));
    setSelectedPhone10s(new Set());
  };

  const handleSelectOnlyContacts = () => {
    setIncludeContacts(true);
    setSelectedGroupKeys(new Set());
    setSelectedPhone10s(new Set(allContactsWithCustom.map((c) => c.phone.slice(-10))));
  };

  const handleClearSelection = () => {
    setSelectedGroupKeys(new Set());
    setSelectedPhone10s(new Set());
  };

  const handleToggleTarget = (item: BroadcastTargetItem) => {
    if (item.targetType === 'group') {
      setSelectedGroupKeys((prev) => {
        const next = new Set(prev);
        if (next.has(item.targetKey)) next.delete(item.targetKey);
        else next.add(item.targetKey);
        return next;
      });
      if (!includeGroups) setIncludeGroups(true);
    } else {
      const p10 = item.phone.slice(-10);
      setSelectedPhone10s((prev) => {
        const next = new Set(prev);
        if (next.has(p10)) next.delete(p10);
        else next.add(p10);
        return next;
      });
      if (!includeContacts) setIncludeContacts(true);
    }
  };

  const handleAddCustomNumbers = () => {
    const tokens = customNumberInput.split(/[\s,;\n]+/).map((t) => t.trim()).filter(Boolean);
    if (tokens.length === 0) return;
    const owner10 = String(accountOwnerPhone || '').replace(/\D/g, '').slice(-10);
    const addedItems: BroadcastTargetItem[] = [];
    const addedPhones10: string[] = [];
    const existing10s = new Set(allContactsWithCustom.map((c) => c.phone.slice(-10)));

    for (const tok of tokens) {
      const d = tok.replace(/\D/g, '');
      let norm = '';
      if (d.length === 10 && /^[6-9]/.test(d)) norm = `91${d}`;
      else if (d.length === 11 && /^1[3-9]\d{9}$/.test(d)) norm = `86${d}`;
      else if (d.length >= 11 && d.length <= 13) norm = d;
      if (!norm) continue;
      const p10 = norm.slice(-10);
      if (owner10 && p10 === owner10) continue;
      addedPhones10.push(p10);
      if (!existing10s.has(p10)) {
        existing10s.add(p10);
        addedItems.push({
          targetKey: `num:${p10}`,
          targetType: 'contact',
          phone: norm,
          chatKey: norm,
          name: `+${norm}`,
          source: 'custom_added',
          hasIncomingText: false,
          isSavedContact: false,
          priorityTier: 4,
          priorityLabel: 'Custom Added',
        });
      }
    }

    if (addedItems.length > 0) {
      setCustomNumbersList((prev) => [...addedItems, ...prev]);
    }
    if (addedPhones10.length > 0) {
      setIncludeContacts(true);
      setSelectedPhone10s((prev) => {
        const next = new Set(prev);
        for (const p10 of addedPhones10) next.add(p10);
        return next;
      });
      setCustomNumberInput('');
      setFeedback({
        kind: 'ok',
        text: `✅ ${addedPhones10.length} number(s) select aur add ho gaye.`,
      });
    } else {
      setFeedback({
        kind: 'warn',
        text: '⚠️ Valid 10+ digit mobile number daalein (e.g. 9811XXXXXX).',
      });
    }
  };

  const samplePreviewMessages = useMemo(() => {
    const raw = messageText.trim() || 'Namaste, hamara naya container update aur rate list ready hai. Kripya check karein.';
    const ownerRef = String(accountOwnerPhone || '918826383313').replace(/\D/g, '');
    const sampleGroup = groupsList[0];
    const sampleContact = contactsList[0];
    return {
      groupText: personalizeBroadcastWithStyle(
        raw,
        {
          name: sampleGroup?.name || 'Cargo Dispatch Group',
          chatKey: sampleGroup?.chatKey || 'Cargo Dispatch Group',
          isGroup: true,
          contactRefPhone: ownerRef,
        },
        0,
        languageMode
      ).messageText,
      contactText: personalizeBroadcastWithStyle(
        raw,
        {
          name: sampleContact?.name || 'Valued Client',
          phone: sampleContact?.phone || '',
          chatKey: sampleContact?.chatKey || 'Client',
          isGroup: false,
          isSavedContact: true,
          contactRefPhone: ownerRef,
        },
        1,
        languageMode
      ).messageText,
    };
  }, [messageText, accountOwnerPhone, groupsList, contactsList, languageMode]);

  const handleStartCampaign = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!messageText.trim()) {
      setFeedback({ kind: 'warn', text: '⚠️ Pehle message text likhein.' });
      return;
    }
    if (totalSelectedCount === 0) {
      setFeedback({ kind: 'warn', text: '⚠️ Kam se kam 1 Group ya Mobile Number select karein.' });
      return;
    }
    setSubmitting(true);
    setFeedback(null);
    try {
      const chosenGroupKeys = includeGroups
        ? groupsList.filter((g) => selectedGroupKeys.has(g.targetKey)).map((g) => g.targetKey)
        : [];
      const chosenPhones = includeContacts
        ? allContactsWithCustom
            .filter((c) => selectedPhone10s.has(c.phone.slice(-10)))
            .map((c) => c.phone)
        : [];

      const res = await fetch('/api/local/whatsapp-qr', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'send_public_broadcast',
          messageText: messageText.trim(),
          languageMode,
          useSelection: true,
          includeGroups,
          includeContacts,
          prioritizeInboundReplies,
          skipGroupMembers,
          selectedGroupKeys: chosenGroupKeys,
          selectedPhones: chosenPhones,
          customNumbers: customNumberInput.trim(),
        }),
      });
      const data = await res.json();
      if (res.ok && data?.success) {
        const dedupNote = skipGroupMembers
          ? ' Group mein bhejne ke baad uske members ko personal msg automatically skip ho jayega.'
          : '';
        setFeedback({
          kind: data.botRunning === false ? 'warn' : 'ok',
          text:
            data.botRunning === false
              ? `✅ Campaign Queue ready (${data.groupsQueued} Groups + ${data.contactsQueued} Numbers).${dedupNote} ⚠️ Bot abhi stopped hai — "Live Bot & QR" tab se Connect karne par hi 1-by-1 sending shuru hogi.`
              : `✅ Campaign Start ho gaya! Pehle ${data.groupsQueued} Groups mein jayega, phir ${data.contactsQueued} Numbers par.${dedupNote} (Anti-Ban delay & Inbound Priority active hai — jab tak Revoke na karein background mein chalta rahega).`,
        });
        setCustomNumberInput('');
        await onRefreshState();
      } else {
        setFeedback({ kind: 'err', text: `❌ ${data?.error || 'Campaign start nahi ho saka.'}` });
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleRevokeCampaign = async () => {
    setRevoking(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/local/whatsapp-qr', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'revoke_broadcast_campaign' }),
      });
      const data = await res.json();
      if (res.ok && data?.success) {
        setFeedback({
          kind: 'warn',
          text: `🛑 Campaign Revoke kar diya gaya (${data.clearedCount || 0} pending messages rok diye gaye).`,
        });
        await onRefreshState();
      }
    } finally {
      setRevoking(false);
    }
  };

  const handleUpgradeActiveCampaign = async () => {
    setUpgrading(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/local/whatsapp-qr', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'upgrade_active_campaign_with_optimizer', includeGroups: true }),
      });
      const data = await res.json();
      if (res.ok && data?.success) {
        setFeedback({
          kind: 'ok',
          text: `⚡ Active Campaign par ML Set-Cover Optimizer lagu ho gaya! ${data.groupsQueued} Groups + ${data.contactsQueued} remaining Numbers queued (${data.preservedAlreadySent} already-sent preserved — 0 duplicates).`,
        });
        await onRefreshState();
      } else {
        setFeedback({ kind: 'err', text: `❌ ${data?.error || 'Active campaign upgrade nahi ho saka.'}` });
      }
    } finally {
      setUpgrading(false);
    }
  };

  const handleResumeUnreachedCampaign = async () => {
    setResumingUnreached(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/local/whatsapp-qr', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'resume_unreached_campaign', includeGroups: true }),
      });
      const data = await res.json();
      if (res.ok && data?.success) {
        setFeedback({
          kind: 'ok',
          text: `🔄 Unreached Campaign Resumed 24/7! ${data.groupsQueued} Groups + ${data.contactsQueued} Numbers queued (${data.preservedAlreadyReached} already reached preserved — 0 duplicates).`,
        });
        await onRefreshState();
      } else {
        setFeedback({ kind: 'err', text: `❌ ${data?.error || 'Campaign resume nahi ho saka.'}` });
      }
    } finally {
      setResumingUnreached(false);
    }
  };

  const handleExportMemberReachCsv = () => {
    const list = broadcastStats?.memberReachList || [];
    if (list.length === 0) return;
    const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const headers = ['Phone10', 'Phone', 'Name', 'Status', 'ViaGroupName', 'GroupsRoster', 'ReachedAt', 'PreviousGroup'];
    const lines = [
      headers.join(','),
      ...list.map((m) =>
        [
          esc(m.phone10),
          esc(m.phone),
          esc(m.name),
          esc(m.status),
          esc(m.viaGroupName),
          esc((m.belongsToGroups || []).join(' | ')),
          esc(m.reachedAt || ''),
          esc(m.previousGroupName || ''),
        ].join(','),
      ),
    ];
    const blob = new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `whatsapp_member_reach_${activeCamp?.campaignId || 'latest'}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleResetLog = async () => {
    await fetch('/api/local/whatsapp-qr', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'clear_broadcast_log' }),
    });
    await onRefreshState();
  };

  const summary = broadcastStats?.summary;
  const activeCamp = broadcastCampaign || broadcastStats?.campaign || null;
  const isCampaignRunning = activeCamp?.status === 'active' || pendingBroadcastCount > 0;
  const totalInLog = summary?.total ?? 0;
  const sentCount = summary?.sent ?? 0;
  const coveredViaGroupCount =
    summary?.coveredViaGroupCount ??
    (broadcastStats?.rows || []).filter((r) => r.skipCategory === 'covered_by_group').length;
  const allMembersCoveredGroupsCount =
    summary?.allMembersCoveredGroupsCount ??
    (broadcastStats?.rows || []).filter((r) => r.skipCategory === 'all_members_covered').length;
  const dedupSkippedCount = coveredViaGroupCount + allMembersCoveredGroupsCount;
  const handledCount = Math.min(totalInLog, sentCount + dedupSkippedCount);
  const pctDone = totalInLog > 0 ? Math.min(100, Math.round((handledCount / totalInLog) * 100)) : 0;

  const filteredLogRows = useMemo(() => {
    const rows = broadcastStats?.rows || [];
    const q = logSearch.trim().toLowerCase();
    return rows.filter((row) => {
      if (logFilter === 'sent' && row.status !== 'sent') return false;
      if (logFilter === 'queued' && row.status !== 'queued') return false;
      if (
        logFilter === 'covered_group' &&
        row.skipCategory !== 'covered_by_group' &&
        row.skipCategory !== 'all_members_covered'
      ) {
        return false;
      }
      if (logFilter === 'not_sent' && row.status !== 'not_sent') return false;
      if (logFilter === 'inbound' && !row.inboundPrioritized) return false;
      if (!q) return true;
      return (
        row.name.toLowerCase().includes(q) ||
        row.phone.toLowerCase().includes(q) ||
        row.reason.toLowerCase().includes(q) ||
        (row.coveredByGroup || '').toLowerCase().includes(q)
      );
    });
  }, [broadcastStats?.rows, logFilter, logSearch]);

  const filteredMemberReachRows = useMemo(() => {
    const list = broadcastStats?.memberReachList || [];
    const q = logSearch.trim().toLowerCase();
    return list.filter((m) => {
      if (memberReachFilter !== 'all' && m.status !== memberReachFilter) return false;
      if (!q) return true;
      return (
        m.name.toLowerCase().includes(q) ||
        m.phone10.includes(q) ||
        m.viaGroupName.toLowerCase().includes(q) ||
        (m.belongsToGroups || []).some((g) => g.toLowerCase().includes(q))
      );
    });
  }, [broadcastStats?.memberReachList, memberReachFilter, logSearch]);

  const ownerPhoneDisplay = accountOwnerPhone ? `+${accountOwnerPhone}` : 'Detecting on connect...';

  return (
    <div className="space-y-5">
      {/* Top Campaign Overview & Safety Banner */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2 flex-wrap">
              <Megaphone className="w-5 h-5 text-amber-400" />
              <h2 className="text-base font-black text-white">
                WhatsApp Bulk Message Studio (Groups First → Numbers · 24/7 Anti-Ban Robot)
              </h2>
              {isCampaignRunning ? (
                <span className="px-2.5 py-0.5 rounded-full bg-emerald-500/20 border border-emerald-400/50 text-emerald-300 text-[11px] font-black flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-emerald-400 animate-ping" />
                  ACTIVE IN VPS BACKGROUND
                </span>
              ) : activeCamp?.status === 'revoked' ? (
                <span className="px-2.5 py-0.5 rounded-full bg-rose-500/20 border border-rose-500/40 text-rose-300 text-[11px] font-black">
                  REVOKED
                </span>
              ) : activeCamp?.status === 'completed' ? (
                <span className="px-2.5 py-0.5 rounded-full bg-cyan-500/20 border border-cyan-500/40 text-cyan-300 text-[11px] font-black">
                  COMPLETED 100%
                </span>
              ) : (
                <span className="px-2.5 py-0.5 rounded-full bg-slate-800 border border-slate-700 text-slate-300 text-[11px] font-bold">
                  READY TO LAUNCH
                </span>
              )}
            </div>
            <p className="text-xs text-slate-400 leading-relaxed">
              <strong className="text-amber-300">Kaise kaam karta hai:</strong> (1) Niche apni list mein se{' '}
              <strong className="text-white">Groups &amp; Numbers</strong> check/uncheck karein → (2) Message likhein → (3){' '}
              <strong className="text-emerald-300">Start Campaign</strong> dabayein. Robot pehle{' '}
              <strong className="text-cyan-300">saare Groups</strong> mein bhejega, phir{' '}
              <strong className="text-white">Numbers</strong> par. Jab tak Revoke na karein, background mein chalta rahega.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="px-3 py-1.5 rounded-xl bg-slate-950 border border-emerald-500/30 text-[11px] font-mono text-emerald-300 flex items-center gap-1.5">
              <Phone className="w-3.5 h-3.5" />
              <span>
                Contact Ref: <strong>{ownerPhoneDisplay}</strong>
                {accountOwnerName ? ` (${accountOwnerName})` : ''}
              </span>
            </div>
            {!isCampaignRunning && (summary?.unreachedMembersCount ?? 0) > 0 && (
              <button
                type="button"
                disabled={resumingUnreached}
                onClick={handleResumeUnreachedCampaign}
                className="px-3.5 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-slate-950 font-black text-xs flex items-center gap-1.5 cursor-pointer shadow-lg shadow-amber-950/40 disabled:opacity-50"
              >
                {resumingUnreached ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                <span>Resume Unreached 24/7 ({summary?.unreachedMembersCount ?? 0})</span>
              </button>
            )}
            {isCampaignRunning && (!activeCamp?.optimizationPlan || (summary?.groupsTotal ?? 0) === 0) && (
              <button
                type="button"
                disabled={upgrading}
                onClick={handleUpgradeActiveCampaign}
                className="px-3 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-black text-xs flex items-center gap-1.5 cursor-pointer shadow-lg shadow-indigo-950/40 disabled:opacity-50"
              >
                {upgrading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                <span>Apply ML Optimizer to Active Queue</span>
              </button>
            )}
            {isCampaignRunning && (
              <button
                type="button"
                disabled={revoking}
                onClick={handleRevokeCampaign}
                className="px-3.5 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-black text-xs flex items-center gap-1.5 cursor-pointer shadow-lg shadow-rose-950/40 disabled:opacity-50"
              >
                {revoking ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <PauseCircle className="w-4 h-4" />}
                <span>Revoke / Stop Campaign ({pendingBroadcastCount} Left)</span>
              </button>
            )}
          </div>
        </div>

        {/* Live Individual Reach & Today Delivery Telemetry Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pt-2 border-t border-slate-800/80 text-[11px] font-mono">
          <div className="p-2.5 rounded-xl bg-slate-950 border border-slate-800">
            <div className="text-[10px] text-slate-400">TOTAL UNIQUE MEMBERS</div>
            <div className="text-base font-black text-white">
              {(summary?.totalMembersCount ?? 0).toLocaleString()}
            </div>
            <div className="text-[10px] text-slate-400">Individual people in campaign</div>
          </div>
          <div className="p-2.5 rounded-xl bg-slate-950 border border-emerald-500/30">
            <div className="text-[10px] text-emerald-300">✓ REACHED MEMBERS ({summary?.reachedPct ?? 0}%)</div>
            <div className="text-base font-black text-emerald-400">
              {(summary?.reachedMembersCount ?? 0).toLocaleString()}
            </div>
            <div className="text-[10px] text-emerald-300/80">
              {summary?.reachedViaGroupsCount ?? 0} via Grps · {summary?.reachedDirectCount ?? 0} Direct
            </div>
          </div>
          <div className="p-2.5 rounded-xl bg-slate-950 border border-amber-500/30">
            <div className="text-[10px] text-amber-300">⏳ UNREACHED MEMBERS</div>
            <div className="text-base font-black text-amber-300">
              {(summary?.unreachedMembersCount ?? 0).toLocaleString()}
            </div>
            <div className="text-[10px] text-amber-200/75">
              Abhi message jaana baaki hai
            </div>
          </div>
          <div className="p-2.5 rounded-xl bg-slate-950 border border-cyan-500/30">
            <div className="text-[10px] text-cyan-300">TODAY SENT BREAKDOWN</div>
            <div className="text-base font-black text-cyan-300">
              {summary?.sentToday ?? 0} <span className="text-[10px] text-slate-400 font-normal">/ {summary?.dailyCap ?? 450} cap</span>
            </div>
            <div className="text-[10px] text-slate-300">
              {summary?.sentTodayGroups ?? 0} Grps · {summary?.sentTodayContacts ?? 0} Indiv · {summary?.sentLastHour ?? 0}/{summary?.hourlyCap ?? 65} hr
            </div>
          </div>
        </div>

        {/* Anti-Ban Guard Explanation Strip */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 pt-2 border-t border-slate-800/80 text-[11px]">
          <div className="p-2.5 rounded-xl bg-slate-950 border border-slate-800 flex items-start gap-2">
            <Layers className="w-4 h-4 text-cyan-400 shrink-0 mt-0.5" />
            <div>
              <div className="font-bold text-cyan-300">ML Set-Cover Model: Zero Omissions + Min Messages</div>
              <div className="text-slate-400">
                Pehle bade Groups (e.g. ABC → AB skip), phir sirf non-group Numbers ({contactsList.length || broadcastContactsCount}) taaki har member ko 1 hi baar message mile aur koi na choote.
              </div>
            </div>
          </div>
          <div className="p-2.5 rounded-xl bg-slate-950 border border-slate-800 flex items-start gap-2">
            <Zap className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <div>
              <div className="font-bold text-amber-300">Anti-Ban Strategy: Text Karne Wale Pehle</div>
              <div className="text-slate-400">
                Jo bhi contact/group abhi text karega, use turant reply mein bulk message pehle jaakar Sent mark ho jayega (0 duplicates).
              </div>
            </div>
          </div>
          <div className="p-2.5 rounded-xl bg-slate-950 border border-slate-800 flex items-start gap-2">
            <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
            <div>
              <div className="font-bold text-emerald-300">Anti-Ban Pacing &amp; Varied Contact Ref</div>
              <div className="text-slate-400">
                16–48s human pacing, 65/hr • 450/day 24x7 cap, keystroke typing, aur har msg mein +91 / 91 / spacing badal kar jaata hai.
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Main Workspace: Compose Mode, Log Mode, or Split Mode */}
      <div className={viewMode === 'split' ? 'grid grid-cols-1 lg:grid-cols-12 gap-6 items-start' : 'space-y-5'}>
        {/* COMPOSE & RECIPIENTS */}
        {viewMode !== 'log' && (
        <div className={viewMode === 'split' ? 'lg:col-span-7 space-y-5' : 'space-y-5'}>
          {/* STEP 1: Target Selector (Kisko Jodna Hai / Kisko Hatana Hai / All) */}
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-black text-white flex items-center gap-2">
                  <span className="w-5 h-5 rounded-full bg-cyan-500 text-slate-950 text-[11px] font-black inline-flex items-center justify-center">
                    1
                  </span>
                  <span>Recipients Chuno (Groups &amp; Numbers — Jodna / Hatana / All)</span>
                </h3>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  Selected: <strong className="text-cyan-300">{selectedGroupsCount} Groups</strong> +{' '}
                  <strong className="text-emerald-300">{selectedContactsCount} Numbers</strong> ={' '}
                  <strong className="text-white">{totalSelectedCount} Total Targets</strong>
                </p>
              </div>
              <button
                type="button"
                disabled={loadingTargets}
                onClick={() => loadAllTargets(false)}
                className="px-2.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-[11px] font-bold text-slate-200 flex items-center gap-1 cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3 h-3 ${loadingTargets ? 'animate-spin' : ''}`} />
                <span>Refresh List</span>
              </button>
            </div>

            {/* Stage, Group Dedup & Inbound Priority Toggles */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 text-xs">
              <label
                className={`p-2.5 rounded-xl border cursor-pointer flex items-center gap-2 transition ${
                  includeGroups
                    ? 'bg-cyan-500/10 border-cyan-500/40 text-cyan-200'
                    : 'bg-slate-950 border-slate-800 text-slate-400'
                }`}
              >
                <input
                  type="checkbox"
                  checked={includeGroups}
                  onChange={(e) => setIncludeGroups(e.target.checked)}
                  className="w-4 h-4 accent-cyan-400 cursor-pointer"
                />
                <div className="min-w-0">
                  <div className="font-black text-[11px]">Stage 1: Groups First</div>
                  <div className="text-[10px] opacity-80">{groupsList.length} Groups available</div>
                </div>
              </label>

              <label
                className={`p-2.5 rounded-xl border cursor-pointer flex items-center gap-2 transition ${
                  includeContacts
                    ? 'bg-emerald-500/10 border-emerald-500/40 text-emerald-200'
                    : 'bg-slate-950 border-slate-800 text-slate-400'
                }`}
              >
                <input
                  type="checkbox"
                  checked={includeContacts}
                  onChange={(e) => setIncludeContacts(e.target.checked)}
                  className="w-4 h-4 accent-emerald-400 cursor-pointer"
                />
                <div className="min-w-0">
                  <div className="font-black text-[11px]">Stage 2: Numbers</div>
                  <div className="text-[10px] opacity-80">{allContactsWithCustom.length} Numbers available</div>
                </div>
              </label>

              <label
                className={`p-2.5 rounded-xl border cursor-pointer flex items-center gap-2 transition ${
                  prioritizeInboundReplies
                    ? 'bg-amber-500/10 border-amber-500/40 text-amber-200'
                    : 'bg-slate-950 border-slate-800 text-slate-400'
                }`}
              >
                <input
                  type="checkbox"
                  checked={prioritizeInboundReplies}
                  onChange={(e) => setPrioritizeInboundReplies(e.target.checked)}
                  className="w-4 h-4 accent-amber-400 cursor-pointer"
                />
                <div className="min-w-0">
                  <div className="font-black text-[11px]">⚡ Inbound Text First</div>
                  <div className="text-[10px] opacity-80">Jo msg kare, pehle reply</div>
                </div>
              </label>

              <label
                className={`p-2.5 rounded-xl border cursor-pointer flex items-center gap-2 transition ${
                  skipGroupMembers
                    ? 'bg-indigo-500/10 border-indigo-500/40 text-indigo-200'
                    : 'bg-slate-950 border-slate-800 text-slate-400'
                }`}
              >
                <input
                  type="checkbox"
                  checked={skipGroupMembers}
                  onChange={(e) => setSkipGroupMembers(e.target.checked)}
                  className="w-4 h-4 accent-indigo-400 cursor-pointer"
                />
                <div className="min-w-0">
                  <div className="font-black text-[11px]">👥 ML Dedup &amp; Smart Skip</div>
                  <div className="text-[10px] opacity-80">Covered members &amp; all-covered groups skip</div>
                </div>
              </label>
            </div>

            {/* Live ML Set-Cover Optimization Preview */}
            {totalSelectedCount > 0 && (
              <div className="p-3 rounded-xl bg-slate-950 border border-indigo-500/30 space-y-2 text-[11px]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 font-black text-indigo-300">
                    <Sparkles className="w-3.5 h-3.5 text-amber-400" />
                    <span>ML Set-Cover Broadcast Model (Zero Omissions Optimizer)</span>
                  </div>
                  <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 font-bold text-[10px]">
                    {liveCoveragePlan.stats.zeroOmissionVerified ? '✓ 100% Zero-Omission Reach' : 'Checking Reach'}
                  </span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono">
                  <div className="p-2 rounded-lg bg-slate-900/90 border border-slate-800">
                    <div className="text-[10px] text-slate-400">SMART GROUPS ORDER</div>
                    <div className="font-black text-cyan-300">
                      {liveCoveragePlan.stats.activeGroupsNeededCount} send · {liveCoveragePlan.stats.redundantGroupsSkippableCount} skip
                    </div>
                  </div>
                  <div className="p-2 rounded-lg bg-slate-900/90 border border-slate-800">
                    <div className="text-[10px] text-slate-400">DIRECT NUMBERS</div>
                    <div className="font-black text-emerald-300">
                      {liveCoveragePlan.stats.directOnlyContactsCount} send · {liveCoveragePlan.stats.contactsCoveredViaGroupsCount} via grp
                    </div>
                  </div>
                  <div className="p-2 rounded-lg bg-slate-900/90 border border-slate-800">
                    <div className="text-[10px] text-slate-400">EST. TOTAL SENDS</div>
                    <div className="font-black text-white">
                      {liveCoveragePlan.stats.estimatedTotalSends} msgs
                    </div>
                  </div>
                  <div className="p-2 rounded-lg bg-slate-900/90 border border-emerald-500/30">
                    <div className="text-[10px] text-emerald-300">MESSAGES SAVED</div>
                    <div className="font-black text-emerald-300">
                      {liveCoveragePlan.stats.estimatedMessagesSaved} saved ✓
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Quick Bulk Selection Actions */}
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={handleSelectAll}
                className="px-2.5 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-[11px] font-bold text-emerald-300 cursor-pointer"
              >
                Select All ({groupsList.length + allContactsWithCustom.length})
              </button>
              <button
                type="button"
                onClick={handleSelectOnlyGroups}
                className="px-2.5 py-1 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/30 text-[11px] font-bold text-cyan-300 cursor-pointer"
              >
                Only All Groups ({groupsList.length})
              </button>
              <button
                type="button"
                onClick={handleSelectOnlyContacts}
                className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[11px] font-bold text-slate-200 cursor-pointer"
              >
                Only All Numbers ({allContactsWithCustom.length})
              </button>
              <button
                type="button"
                onClick={handleClearSelection}
                className="px-2.5 py-1 rounded-lg bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/30 text-[11px] font-bold text-rose-300 cursor-pointer"
              >
                Deselect All (Saaf Karein)
              </button>
            </div>

            {/* Add Extra Custom Mobile Numbers */}
            <div className="flex gap-2">
              <input
                type="text"
                value={customNumberInput}
                onChange={(e) => setCustomNumberInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleAddCustomNumbers();
                  }
                }}
                placeholder="Extra mobile numbers jodne ke liye likhein (e.g. 9811XXXXXX, 9820XXXXXX)"
                className="flex-1 px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white outline-none focus:border-cyan-400"
              />
              <button
                type="button"
                onClick={handleAddCustomNumbers}
                className="px-3 py-2 rounded-xl bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-500/40 text-cyan-200 text-xs font-black flex items-center gap-1 cursor-pointer shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Jodein</span>
              </button>
            </div>

            {/* Filter Tabs + Search inside Recipient List */}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <div className="flex items-center gap-1 text-[11px] font-bold">
                {(
                  [
                    ['all', `All (${groupsList.length + allContactsWithCustom.length})`],
                    ['groups', `Groups (${groupsList.length})`],
                    ['contacts', `Numbers (${allContactsWithCustom.length})`],
                    ['selected', `Selected (${totalSelectedCount})`],
                  ] as const
                ).map(([tabKey, tabLabel]) => (
                  <button
                    key={tabKey}
                    type="button"
                    onClick={() => setTargetFilterTab(tabKey)}
                    className={`px-2.5 py-1 rounded-lg border cursor-pointer ${
                      targetFilterTab === tabKey
                        ? 'bg-slate-700 border-slate-500 text-white'
                        : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {tabLabel}
                  </button>
                ))}
              </div>
              <div className="relative flex-1 min-w-[180px] max-w-xs">
                <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-2.5" />
                <input
                  type="text"
                  value={targetSearch}
                  onChange={(e) => setTargetSearch(e.target.value)}
                  placeholder="Search group / name / mobile..."
                  className="w-full pl-8 pr-3 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-xs text-white outline-none focus:border-cyan-400"
                />
              </div>
            </div>

            {/* Scrollable Checkable Targets List */}
            <div className="max-h-64 overflow-y-auto rounded-xl bg-slate-950 border border-slate-800 divide-y divide-slate-800/70">
              {loadingTargets && filteredTargets.length === 0 ? (
                <div className="py-8 text-center text-xs text-slate-400 flex items-center justify-center gap-2">
                  <Loader2 className="w-4 h-4 animate-spin text-cyan-400" />
                  <span>Loading WhatsApp Groups &amp; Contacts...</span>
                </div>
              ) : filteredTargets.length === 0 ? (
                <div className="py-8 text-center text-xs text-slate-500 font-mono">
                  Koi matching group ya contact nahi mila.
                </div>
              ) : (
                filteredTargets.slice(0, 350).map((item) => {
                  const isGrp = item.targetType === 'group';
                  const checked = isGrp
                    ? includeGroups && selectedGroupKeys.has(item.targetKey)
                    : includeContacts && selectedPhone10s.has(item.phone.slice(-10));
                  return (
                    <label
                      key={item.targetKey}
                      className={`flex items-center justify-between gap-2 px-3 py-2 text-xs cursor-pointer hover:bg-slate-900/70 ${
                        checked ? '' : 'opacity-55'
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => handleToggleTarget(item)}
                          className="w-3.5 h-3.5 accent-amber-400 cursor-pointer shrink-0"
                        />
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] font-black shrink-0 ${
                            isGrp
                              ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/30'
                              : item.priorityTier === 2
                              ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                              : item.priorityTier === 3
                              ? 'bg-blue-500/20 text-blue-300 border border-blue-500/30'
                              : 'bg-slate-800 text-slate-300 border border-slate-700'
                          }`}
                        >
                          {isGrp ? 'GROUP (1st)' : item.priorityTier === 2 ? 'CHATTED' : item.priorityTier === 3 ? 'SAVED' : 'NUMBER'}
                        </span>
                        <span className="font-semibold text-white truncate">{item.name}</span>
                        {isGrp && (item.memberCount || 0) > 0 && (
                          <span className="px-1.5 py-0.5 rounded bg-cyan-500/10 border border-cyan-500/25 text-cyan-300 text-[10px] font-semibold shrink-0">
                            {item.memberCount} members
                          </span>
                        )}
                        {isGrp && checked && rankedGroupLookup.get(item.targetKey)?.likelyRedundantSubset && (
                          <span
                            className="px-1.5 py-0.5 rounded bg-purple-500/15 border border-purple-500/30 text-purple-300 text-[10px] font-semibold shrink-0"
                            title={`All members already covered by: ${rankedGroupLookup.get(item.targetKey)?.coveredByGroups.join(', ')}`}
                          >
                            Auto-Skip (All Covered)
                          </span>
                        )}
                        {!isGrp && item.groupNames && item.groupNames.length > 0 && (
                          <span
                            className="px-1.5 py-0.5 rounded bg-indigo-500/15 border border-indigo-500/30 text-indigo-300 text-[10px] font-semibold shrink-0"
                            title={`Member of: ${item.groupNames.join(', ')}`}
                          >
                            In {item.groupNames.length} Group{item.groupNames.length > 1 ? 's' : ''}
                          </span>
                        )}
                      </div>
                      <span className="font-mono text-[11px] text-slate-400 shrink-0">
                        {isGrp
                          ? checked && rankedGroupLookup.get(item.targetKey)
                            ? `Rank #${rankedGroupLookup.get(item.targetKey)!.coverRank}`
                            : 'Group Chat'
                          : `+${item.phone}`}
                      </span>
                    </label>
                  );
                })
              )}
            </div>
            {filteredTargets.length > 350 && (
              <div className="text-[10px] text-slate-500 text-right font-mono">
                Showing 350 of {filteredTargets.length} matches — use Search above to filter specific contacts.
              </div>
            )}
          </div>

          {/* STEP 2: Message Composition & Launch */}
          <form onSubmit={handleStartCampaign} className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-4">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <h3 className="text-sm font-black text-white flex items-center gap-2">
                <span className="w-5 h-5 rounded-full bg-amber-400 text-slate-950 text-[11px] font-black inline-flex items-center justify-center">
                  2
                </span>
                <span>Message Likho aur Bhejo</span>
              </h3>
              <div className="flex items-center gap-1.5 flex-wrap">
                {(['{name}', '{greeting}', '{phone}', '{नमस्ते|हलो}'] as const).map((token) => (
                  <button
                    key={token}
                    type="button"
                    onClick={() => setMessageText((prev) => (prev ? `${prev} ${token}` : token))}
                    className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[10px] font-mono text-amber-300 cursor-pointer"
                    title={`Insert ${token}`}
                  >
                    + {token}
                  </button>
                ))}
              </div>
            </div>

            <textarea
              rows={4}
              value={messageText}
              onChange={(e) => setMessageText(e.target.value)}
              placeholder="Yahan apna bulk message likhein... Robot har group aur contact ko Ollama AI + alag greeting + connected WhatsApp Contact Reference (+91 / 91 / varied spacing) ke saath 1-by-1 bhejega taaki WhatsApp block na ho."
              className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white outline-none focus:border-amber-400 leading-relaxed"
            />

            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] font-bold text-slate-400 mr-1">Language Style:</span>
              {LANGUAGE_OPTIONS.map(([val, label]) => (
                <button
                  key={val}
                  type="button"
                  onClick={() => setLanguageMode(val)}
                  className={`px-2.5 py-1 rounded-lg border text-[11px] font-semibold cursor-pointer ${
                    languageMode === val
                      ? 'bg-amber-500/20 border-amber-400 text-amber-200'
                      : 'bg-slate-950 border-slate-700 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {/* Sample Live Preview Toggle */}
            <div className="space-y-2">
              <button
                type="button"
                onClick={() => setShowSamplePreview((v) => !v)}
                className="text-[11px] font-bold text-cyan-300 hover:text-cyan-200 flex items-center gap-1.5 cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>
                  {showSamplePreview
                    ? 'Hide Sample Message Preview'
                    : `Preview Sample Message (Connected Contact Ref: ${ownerPhoneDisplay})`}
                </span>
              </button>
              {showSamplePreview && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 p-3 rounded-xl bg-slate-950 border border-slate-800 text-[11px]">
                  <div className="space-y-1">
                    <div className="font-bold text-cyan-300">Stage 1 Sample (Group Message):</div>
                    <pre className="whitespace-pre-wrap font-sans text-slate-300 bg-slate-900/90 p-2.5 rounded-lg border border-slate-800">
                      {samplePreviewMessages.groupText}
                    </pre>
                  </div>
                  <div className="space-y-1">
                    <div className="font-bold text-emerald-300">Stage 2 Sample (Individual Number):</div>
                    <pre className="whitespace-pre-wrap font-sans text-slate-300 bg-slate-900/90 p-2.5 rounded-lg border border-slate-800">
                      {samplePreviewMessages.contactText}
                    </pre>
                  </div>
                </div>
              )}
            </div>

            {!botRunning && botStatus !== 'connected' && (
              <div className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-[11px] text-amber-200 flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                <span>
                  Abhi WhatsApp bot status <strong>{botStatus}</strong> hai — Campaign queue ho jayega aur WhatsApp connect hote hi robot bhejna shuru kar dega.
                </span>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="text-[11px] text-slate-400 font-mono">
                Send Order: <span className="text-cyan-300">{selectedGroupsCount} Groups</span> &rarr;{' '}
                <span className="text-emerald-300">{selectedContactsCount} Numbers</span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {viewMode === 'compose' && onSwitchToLog && (
                  <button
                    type="button"
                    onClick={onSwitchToLog}
                    className="px-3.5 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-cyan-300 font-bold text-xs cursor-pointer"
                  >
                    Open Bulk Message Log ({sentCount}/{totalInLog}) &rarr;
                  </button>
                )}
                {isCampaignRunning && (
                  <button
                    type="button"
                    disabled={revoking}
                    onClick={handleRevokeCampaign}
                    className="px-3.5 py-2.5 rounded-xl bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/40 text-rose-200 font-black text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <PauseCircle className="w-4 h-4" />
                    <span>Revoke / Stop</span>
                  </button>
                )}
                <button
                  type="submit"
                  disabled={submitting || !messageText.trim() || totalSelectedCount === 0}
                  className="px-5 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs flex items-center gap-2 disabled:opacity-50 cursor-pointer shadow-lg shadow-amber-950/30"
                >
                  {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                  <span>
                    {submitting
                      ? 'Starting Campaign...'
                      : `Start Bulk Campaign (${totalSelectedCount} Targets)`}
                  </span>
                </button>
              </div>
            </div>

            {feedback && (
              <div
                className={`p-3 rounded-xl border text-xs ${
                  feedback.kind === 'ok'
                    ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200'
                    : feedback.kind === 'warn'
                    ? 'bg-amber-500/10 border-amber-500/30 text-amber-200'
                    : 'bg-rose-500/10 border-rose-500/30 text-rose-200'
                }`}
              >
                {feedback.text}
              </div>
            )}
          </form>
        </div>
        )}

        {/* LOG PANEL */}
        {viewMode !== 'compose' && (
        <div className={viewMode === 'split' ? 'lg:col-span-5 bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-4 lg:sticky lg:top-4' : 'bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-4'}>
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div>
              <h3 className="text-sm font-black text-white flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                <span>Live Delivery Progress &amp; Log</span>
              </h3>
              <p className="text-[11px] text-slate-400">
                #1 ko chala gaya, #2 ko chala gaya... auto-refreshes every 1.6s
              </p>
            </div>
            <div className="flex items-center gap-2">
              {viewMode === 'log' && onSwitchToCompose && (
                <button
                  type="button"
                  onClick={onSwitchToCompose}
                  className="px-3 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-[11px] font-bold text-amber-200 cursor-pointer"
                >
                  &larr; Bulk Message Setup
                </button>
              )}
              {totalInLog > 0 && !isCampaignRunning && (
                <button
                  type="button"
                  onClick={handleResetLog}
                  className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-[11px] font-bold text-slate-300 flex items-center gap-1 cursor-pointer"
                >
                  <Trash2 className="w-3 h-3" /> Reset Log
                </button>
              )}
            </div>
          </div>

          {/* Live Progress Bar & Counter */}
          <div className="p-3.5 rounded-xl bg-slate-950 border border-slate-800 space-y-3">
            <div className="flex items-baseline justify-between gap-2">
              <div>
                <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                  Messages Delivered {dedupSkippedCount > 0 ? '& Covered' : ''}
                </div>
                <div className="text-2xl font-black text-white font-mono">
                  <span className="text-emerald-400">{sentCount}</span>
                  {dedupSkippedCount > 0 && (
                    <span className="text-indigo-300 text-sm font-bold ml-1.5">
                      (+{dedupSkippedCount} deduped)
                    </span>
                  )}
                  <span className="text-slate-500 text-base"> / {totalInLog}</span>
                </div>
              </div>
              <div className="text-right">
                <div className="text-lg font-black font-mono text-amber-300">{pctDone}%</div>
                <div className="text-[10px] font-mono text-slate-400 flex items-center gap-1 justify-end">
                  <Clock className="w-3 h-3 text-cyan-400" />
                  <span>
                    {isCampaignRunning
                      ? `Next send: ${formatCountdown(summary?.nextSendInSec || 0)}`
                      : 'Idle'}
                  </span>
                </div>
              </div>
            </div>

            <div className="w-full h-2.5 rounded-full bg-slate-800 overflow-hidden">
              <div
                className="h-full bg-gradient-to-r from-cyan-400 via-emerald-400 to-amber-400 transition-all duration-500"
                style={{ width: `${pctDone}%` }}
              />
            </div>

            {/* Stage & Safety Counters */}
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-[11px] font-mono">
              <div className="p-2 rounded-lg bg-slate-900 border border-emerald-500/30 col-span-2 sm:col-span-3 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="text-slate-400 text-[10px] mr-2">UNIQUE MEMBER REACH:</span>
                  <strong className="text-white">{summary?.totalMembersCount ?? 0} Total</strong>
                  <span className="mx-1.5 text-slate-600">·</span>
                  <strong className="text-emerald-400">{summary?.reachedMembersCount ?? 0} Reached ({summary?.reachedPct ?? 0}%)</strong>
                  <span className="mx-1.5 text-slate-600">·</span>
                  <strong className="text-amber-300">{summary?.unreachedMembersCount ?? 0} Unreached</strong>
                </div>
                <div className="text-[10px] text-slate-300">
                  {summary?.reachedViaGroupsCount ?? 0} via Groups · {summary?.reachedDirectCount ?? 0} Direct Personal
                </div>
              </div>
              <div className="p-2 rounded-lg bg-slate-900 border border-slate-800">
                <div className="text-slate-400 text-[10px]">STAGE 1 · GROUPS</div>
                <div className="font-black text-cyan-300">
                  {summary?.groupsSent ?? 0} / {summary?.groupsTotal ?? 0} sent
                </div>
              </div>
              <div className="p-2 rounded-lg bg-slate-900 border border-slate-800">
                <div className="text-slate-400 text-[10px]">STAGE 2 · NUMBERS</div>
                <div className="font-black text-emerald-300">
                  {summary?.contactsSent ?? 0} / {summary?.contactsTotal ?? 0} sent
                </div>
              </div>
              <div className="p-2 rounded-lg bg-slate-900 border border-indigo-500/30">
                <div className="text-indigo-300 text-[10px]">👥 ML DEDUP SAVED</div>
                <div className="font-black text-indigo-200">
                  {coveredViaGroupCount} num · {allMembersCoveredGroupsCount} grp
                </div>
              </div>
              <div className="p-2 rounded-lg bg-slate-900 border border-slate-800">
                <div className="text-slate-400 text-[10px]">⚡ INBOUND FIRST</div>
                <div className="font-black text-amber-300">
                  {summary?.inboundPrioritizedSent ?? 0} replied
                </div>
              </div>
              <div className="p-2 rounded-lg bg-slate-900 border border-slate-800 col-span-2 sm:col-span-2">
                <div className="text-slate-400 text-[10px]">ANTI-BAN QUOTA</div>
                <div className="font-black text-slate-200">
                  {summary?.sentLastHour ?? 0}/{summary?.hourlyCap ?? 65} hr · {summary?.sentToday ?? 0}/{summary?.dailyCap ?? 450} day
                </div>
              </div>
            </div>
          </div>

          {/* Sub-view Switcher: Delivery Queue Log vs Per-Member Reach Provenance Lookup */}
          <div className="flex flex-wrap items-center gap-1.5 bg-slate-950 p-1 rounded-xl border border-slate-800 text-[11px] font-bold">
            <button
              type="button"
              onClick={() => setLogViewMode('queue_log')}
              className={`flex-1 px-3 py-1.5 rounded-lg cursor-pointer transition ${
                logViewMode === 'queue_log'
                  ? 'bg-emerald-500/20 border border-emerald-500/40 text-emerald-200'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              📋 Delivery Log ({totalInLog})
            </button>
            <button
              type="button"
              onClick={() => setLogViewMode('member_reach')}
              className={`flex-1 px-3 py-1.5 rounded-lg cursor-pointer transition ${
                logViewMode === 'member_reach'
                  ? 'bg-indigo-500/20 border border-indigo-500/40 text-indigo-200'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              👥 Member Reach Source ({(broadcastStats?.memberReachList || []).length})
            </button>
          </div>

          {logViewMode === 'queue_log' ? (
          <>
          {/* Log Status Filter Pills + Search */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-1 text-[11px] font-bold">
              <button
                type="button"
                onClick={() => setLogFilter('all')}
                className={`px-2 py-1 rounded-lg border cursor-pointer ${
                  logFilter === 'all'
                    ? 'bg-slate-700 border-slate-500 text-white'
                    : 'bg-slate-950 border-slate-800 text-slate-400'
                }`}
              >
                All ({totalInLog})
              </button>
              <button
                type="button"
                onClick={() => setLogFilter('sent')}
                className={`px-2 py-1 rounded-lg border cursor-pointer ${
                  logFilter === 'sent'
                    ? 'bg-emerald-500/25 border-emerald-400 text-emerald-200'
                    : 'bg-emerald-950/30 border-emerald-900/60 text-emerald-400'
                }`}
              >
                Sent ({sentCount})
              </button>
              <button
                type="button"
                onClick={() => setLogFilter('queued')}
                className={`px-2 py-1 rounded-lg border cursor-pointer ${
                  logFilter === 'queued'
                    ? 'bg-amber-500/25 border-amber-400 text-amber-200'
                    : 'bg-amber-950/30 border-amber-900/60 text-amber-400'
                }`}
              >
                Pending ({summary?.pending ?? 0})
              </button>
              <button
                type="button"
                onClick={() => setLogFilter('inbound')}
                className={`px-2 py-1 rounded-lg border cursor-pointer ${
                  logFilter === 'inbound'
                    ? 'bg-cyan-500/25 border-cyan-400 text-cyan-200'
                    : 'bg-cyan-950/30 border-cyan-900/60 text-cyan-400'
                }`}
              >
                ⚡ Inbound ({summary?.inboundPrioritizedSent ?? 0})
              </button>
              <button
                type="button"
                onClick={() => setLogFilter('covered_group')}
                className={`px-2 py-1 rounded-lg border cursor-pointer ${
                  logFilter === 'covered_group'
                    ? 'bg-indigo-500/25 border-indigo-400 text-indigo-200'
                    : 'bg-indigo-950/30 border-indigo-900/60 text-indigo-300'
                }`}
              >
                👥 Dedup Saved ({dedupSkippedCount})
              </button>
              <button
                type="button"
                onClick={() => setLogFilter('not_sent')}
                className={`px-2 py-1 rounded-lg border cursor-pointer ${
                  logFilter === 'not_sent'
                    ? 'bg-rose-500/25 border-rose-400 text-rose-200'
                    : 'bg-rose-950/30 border-rose-900/60 text-rose-400'
                }`}
              >
                Skipped ({summary?.notSent ?? 0})
              </button>
            </div>

            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-2.5" />
              <input
                type="text"
                value={logSearch}
                onChange={(e) => setLogSearch(e.target.value)}
                placeholder="Filter delivery log by name, phone, or reason..."
                className="w-full pl-8 pr-3 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-xs text-white outline-none focus:border-emerald-400"
              />
            </div>
          </div>

          {/* Scrollable Numbered Delivery Log */}
          <div className="max-h-[520px] overflow-y-auto space-y-2 pr-1">
            {filteredLogRows.length === 0 ? (
              <div className="py-10 text-center text-xs text-slate-500 font-mono">
                {totalInLog === 0
                  ? 'Abhi koi bulk campaign log nahi hai. Left side se Targets aur Message set karke Start karein.'
                  : 'Is filter mein koi log entry nahi hai.'}
              </div>
            ) : (
              filteredLogRows.slice(0, 200).map((row) => {
                const isSent = row.status === 'sent';
                const isQueued = row.status === 'queued';
                const isAllMembersCoveredGroup = !isSent && !isQueued && row.skipCategory === 'all_members_covered';
                const isCoveredInGroup = !isSent && !isQueued && row.skipCategory === 'covered_by_group';
                const isGrp = row.targetType === 'group';
                return (
                  <div
                    key={row.jobId}
                    className={`p-3 rounded-xl border text-xs space-y-1.5 ${
                      isSent
                        ? 'bg-emerald-500/10 border-emerald-500/30'
                        : isQueued
                        ? 'bg-slate-950 border-slate-800'
                        : isAllMembersCoveredGroup
                        ? 'bg-purple-500/10 border-purple-500/35'
                        : isCoveredInGroup
                        ? 'bg-indigo-500/10 border-indigo-500/35'
                        : 'bg-rose-500/10 border-rose-500/25'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                        {isSent ? (
                          <span className="px-2 py-0.5 rounded-md bg-emerald-500 text-slate-950 font-black font-mono text-[10px] shrink-0">
                            {row.sentOrder ? `#${row.sentOrder} SENT ✓` : 'SENT ✓'}
                          </span>
                        ) : isQueued ? (
                          <span className="px-2 py-0.5 rounded-md bg-amber-500/20 border border-amber-500/40 text-amber-300 font-black font-mono text-[10px] shrink-0">
                            PENDING ⏳
                          </span>
                        ) : isAllMembersCoveredGroup ? (
                          <span className="px-2 py-0.5 rounded-md bg-purple-500/25 border border-purple-400/50 text-purple-200 font-black font-mono text-[10px] shrink-0 inline-flex items-center gap-1">
                            <Users className="w-3 h-3" /> ALL MEMBERS COVERED ✓
                          </span>
                        ) : isCoveredInGroup ? (
                          <span className="px-2 py-0.5 rounded-md bg-indigo-500/25 border border-indigo-400/50 text-indigo-200 font-black font-mono text-[10px] shrink-0 inline-flex items-center gap-1">
                            <Users className="w-3 h-3" /> COVERED IN GROUP ✓
                          </span>
                        ) : (
                          <span className="px-2 py-0.5 rounded-md bg-rose-500/20 border border-rose-500/40 text-rose-300 font-black font-mono text-[10px] shrink-0 inline-flex items-center gap-1">
                            <XCircle className="w-3 h-3" /> SKIPPED
                          </span>
                        )}
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] font-bold shrink-0 ${
                            isGrp
                              ? 'bg-cyan-500/20 text-cyan-300'
                              : 'bg-slate-800 text-slate-300'
                          }`}
                        >
                          {isGrp ? 'GROUP' : 'NUMBER'}
                        </span>
                        {row.inboundPrioritized && (
                          <span className="px-1.5 py-0.5 rounded bg-amber-500/20 border border-amber-400/40 text-amber-200 text-[10px] font-black shrink-0">
                            ⚡ TEXTED FIRST
                          </span>
                        )}
                        {row.coveredByGroup && (
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] font-semibold shrink-0 border ${
                              isAllMembersCoveredGroup
                                ? 'bg-purple-500/20 border-purple-400/40 text-purple-200'
                                : 'bg-indigo-500/20 border-indigo-400/40 text-indigo-200'
                            }`}
                          >
                            {isAllMembersCoveredGroup ? `Via: ${row.coveredByGroup}` : `Group: ${row.coveredByGroup}`}
                          </span>
                        )}
                      </div>
                      <span className="text-[10px] font-mono text-slate-400 shrink-0">
                        {formatIstTime(row.processedAt || row.queuedAt)}
                      </span>
                    </div>

                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-white truncate">{row.name}</span>
                      {!isGrp && row.phone && (
                        <span className="font-mono text-[11px] text-cyan-300 shrink-0">+{row.phone}</span>
                      )}
                    </div>

                    <div
                      className={`text-[11px] ${
                        isAllMembersCoveredGroup
                          ? 'text-purple-200'
                          : isCoveredInGroup
                          ? 'text-indigo-200'
                          : 'text-slate-300'
                      }`}
                    >
                      {row.reason}
                    </div>

                    {row.messagePreview && (
                      <div
                        className="text-[10px] text-slate-400 truncate pl-2 border-l-2 border-slate-700"
                        title={row.messagePreview}
                      >
                        “{row.messagePreview}”
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
          </>
          ) : (
          <>
            {/* Member Reach Provenance Filter + Search (shows exact Group for future queries) */}
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-1 text-[11px] font-bold">
                <button
                  type="button"
                  onClick={() => setMemberReachFilter('all')}
                  className={`px-2 py-1 rounded-lg border cursor-pointer ${
                    memberReachFilter === 'all'
                      ? 'bg-slate-700 border-slate-500 text-white'
                      : 'bg-slate-950 border-slate-800 text-slate-400'
                  }`}
                >
                  All Members ({summary?.totalMembersCount ?? 0})
                </button>
                <button
                  type="button"
                  onClick={() => setMemberReachFilter('reached_group')}
                  className={`px-2 py-1 rounded-lg border cursor-pointer ${
                    memberReachFilter === 'reached_group'
                      ? 'bg-indigo-500/25 border-indigo-400 text-indigo-200'
                      : 'bg-indigo-950/30 border-indigo-900/60 text-indigo-300'
                  }`}
                >
                  ✓ Via Group ({summary?.reachedViaGroupsCount ?? 0})
                </button>
                <button
                  type="button"
                  onClick={() => setMemberReachFilter('reached_direct')}
                  className={`px-2 py-1 rounded-lg border cursor-pointer ${
                    memberReachFilter === 'reached_direct'
                      ? 'bg-emerald-500/25 border-emerald-400 text-emerald-200'
                      : 'bg-emerald-950/30 border-emerald-900/60 text-emerald-300'
                  }`}
                >
                  ✓ Direct ({summary?.reachedDirectCount ?? 0})
                </button>
                <button
                  type="button"
                  onClick={() => setMemberReachFilter('unreached')}
                  className={`px-2 py-1 rounded-lg border cursor-pointer ${
                    memberReachFilter === 'unreached'
                      ? 'bg-amber-500/25 border-amber-400 text-amber-200'
                      : 'bg-amber-950/30 border-amber-900/60 text-amber-300'
                  }`}
                >
                  ⏳ Unreached ({summary?.unreachedMembersCount ?? 0})
                </button>
                <button
                  type="button"
                  onClick={handleExportMemberReachCsv}
                  disabled={(broadcastStats?.memberReachList || []).length === 0}
                  className="ml-auto px-2.5 py-1 rounded-lg border border-cyan-500/40 bg-cyan-950/40 hover:bg-cyan-900/50 text-cyan-200 cursor-pointer disabled:opacity-40"
                >
                  ⬇ Export Reach CSV
                </button>
              </div>
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-2.5" />
                <input
                  type="text"
                  value={logSearch}
                  onChange={(e) => setLogSearch(e.target.value)}
                  placeholder="Kisi member ko kis Group mein msg gaya — Name, Phone, ya Group search karein..."
                  className="w-full pl-8 pr-3 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-xs text-white outline-none focus:border-indigo-400"
                />
              </div>
            </div>

            <div className="max-h-[520px] overflow-y-auto space-y-2 pr-1">
              {filteredMemberReachRows.length === 0 ? (
                <div className="py-10 text-center text-xs text-slate-500 font-mono">
                  Is filter mein koi member record nahi hai.
                </div>
              ) : (
                filteredMemberReachRows.slice(0, 1500).map((m) => (
                  <div
                    key={m.phone10}
                    className={`p-3 rounded-xl border text-xs space-y-1.5 ${
                      m.status === 'reached_group'
                        ? 'bg-indigo-500/10 border-indigo-500/35'
                        : m.status === 'reached_direct'
                        ? 'bg-emerald-500/10 border-emerald-500/30'
                        : 'bg-slate-950 border-slate-800'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                        {m.status === 'reached_group' ? (
                          <span className="px-2 py-0.5 rounded-md bg-indigo-500/25 border border-indigo-400/50 text-indigo-200 font-black font-mono text-[10px] shrink-0">
                            VIA GROUP: {m.viaGroupName} ✓
                          </span>
                        ) : m.status === 'reached_direct' ? (
                          <span className="px-2 py-0.5 rounded-md bg-emerald-500 text-slate-950 font-black font-mono text-[10px] shrink-0">
                            DIRECT PERSONAL ✓
                          </span>
                        ) : (
                          <span className="px-2 py-0.5 rounded-md bg-amber-500/20 border border-amber-500/40 text-amber-300 font-black font-mono text-[10px] shrink-0">
                            UNREACHED ⏳
                          </span>
                        )}
                      </div>
                      <span className="text-[10px] font-mono text-slate-400 shrink-0">
                        {m.reachedAt ? formatIstTime(m.reachedAt) : 'Pending'}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-white truncate">{m.name}</span>
                      <span className="font-mono text-[11px] text-cyan-300 shrink-0">+{m.phone}</span>
                    </div>
                    {m.belongsToGroups && m.belongsToGroups.length > 0 && (
                      <div className="text-[10px] text-slate-400">
                        Groups roster: {m.belongsToGroups.slice(0, 4).join(', ')}
                        {m.belongsToGroups.length > 4 ? ` (+${m.belongsToGroups.length - 4} more)` : ''}
                      </div>
                    )}
                    {m.previousGroupName && (
                      <div className="text-[10px] text-purple-300">
                        Pichli baar reached via Group: {m.previousGroupName}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          </>
          )}
        </div>
        )}
      </div>
    </div>
  );
}
