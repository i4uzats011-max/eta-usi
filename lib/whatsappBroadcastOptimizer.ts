/**
 * Intelligent Set-Cover & Zero-Omission Broadcast Coverage Model.
 *
 * Goals:
 * 1. Zero Omissions: Every selected contact and every reachable group member MUST receive
 *    the broadcast (either via an overlapping group or via Stage-2 personal dispatch).
 * 2. Minimum Messages (Max-Cover Priority): Select / order groups dynamically by greedy
 *    maximum unreached-member gain (e.g., send group {A, B, C} BEFORE group {A, B} so
 *    {A, B} becomes 100% covered and is skipped automatically — 1 send instead of 2+3).
 * 3. Redundancy Elimination: Never send to a group when 100% of its confirmed non-owner
 *    members have already received the message, and never send personally after group cover.
 */

import fs from 'fs';
import path from 'path';
import {
  personalizeBroadcastWithStyle,
  type BroadcastLanguageMode,
} from '@/lib/whatsappBroadcastPersonalizer';

export interface OptimizerGroupInput {
  targetKey: string;
  groupJid?: string;
  chatKey: string;
  name: string;
  memberPhones10?: string[];
  memberCount?: number;
  unresolvedCount?: number;
  priorityTier?: number;
  priorityLabel?: string;
  hasIncomingText?: boolean;
  isSavedContact?: boolean;
  preferredLang?: string;
  source?: string;
}

export interface OptimizerContactInput {
  targetKey: string;
  phone: string;
  chatKey: string;
  name: string;
  priorityTier?: number;
  priorityLabel?: string;
  hasIncomingText?: boolean;
  isSavedContact?: boolean;
  preferredLang?: string;
  groupNames?: string[];
  source?: string;
}

export interface RankedGroupPlan<G extends OptimizerGroupInput> {
  group: G;
  coverRank: number;
  newMembersCovered: number;
  newSelectedContactsCovered: number;
  totalKnownMembers: number;
  unresolvedCount: number;
  likelyRedundantSubset: boolean;
  coveredByGroups: string[];
}

export interface BroadcastCoveragePlan<
  G extends OptimizerGroupInput = OptimizerGroupInput,
  C extends OptimizerContactInput = OptimizerContactInput,
> {
  orderedGroups: RankedGroupPlan<G>[];
  orderedContacts: C[];
  stats: {
    totalUniqueReachablePhones: number;
    selectedContactsCount: number;
    selectedGroupsCount: number;
    activeGroupsNeededCount: number;
    redundantGroupsSkippableCount: number;
    contactsCoveredViaGroupsCount: number;
    directOnlyContactsCount: number;
    estimatedTotalSends: number;
    estimatedMessagesSaved: number;
    zeroOmissionVerified: boolean;
  };
}

function normPhone10(raw: string | undefined | null): string {
  const d = String(raw || '').replace(/\D/g, '');
  return d.length >= 10 ? d.slice(-10) : '';
}

/**
 * Computes the optimal Stage-1 Group dispatch order using greedy Weighted Set-Cover
 * so superset groups (like {A,B,C}) run before subsets (like {A,B}), while preserving
 * Stage-2 personal fallback targets to guarantee zero omissions even if a group fails.
 */
export function optimizeBroadcastCoveragePlan<
  G extends OptimizerGroupInput,
  C extends OptimizerContactInput,
>(params: {
  groups: G[];
  contacts: C[];
  alreadyCoveredPhones10?: Set<string> | string[];
  skipGroupMembers?: boolean;
}): BroadcastCoveragePlan<G, C> {
  const skipGroupMembers = params.skipGroupMembers !== false;
  const initialCovered = new Set<string>(
    Array.isArray(params.alreadyCoveredPhones10)
      ? params.alreadyCoveredPhones10.map((p) => normPhone10(p)).filter(Boolean)
      : Array.from(params.alreadyCoveredPhones10 || []).map((p) => normPhone10(p)).filter(Boolean)
  );

  const selectedContactPhones = new Set<string>();
  for (const c of params.contacts) {
    const p10 = normPhone10(c.phone);
    if (p10) selectedContactPhones.add(p10);
  }

  const normalizedGroups = params.groups.map((g, idx) => {
    const uniqMembers = Array.from(
      new Set((g.memberPhones10 || []).map((p) => normPhone10(p)).filter(Boolean))
    );
    const unresolvedCount = Math.max(0, Number(g.unresolvedCount || 0));
    return {
      idx,
      group: g,
      members: uniqMembers,
      unresolvedCount,
      confirmedComplete: uniqMembers.length > 0 && unresolvedCount === 0,
    };
  });

  const targetUniverse = new Set<string>(selectedContactPhones);
  for (const g of normalizedGroups) {
    for (const p10 of g.members) targetUniverse.add(p10);
  }

  const covered = new Set<string>(initialCovered);
  const coveredBySource = new Map<string, string[]>();
  const remaining = [...normalizedGroups];
  const orderedGroups: RankedGroupPlan<G>[] = [];

  let rank = 1;
  while (remaining.length > 0) {
    let bestIdx = 0;
    let bestScore = -999999;
    let bestNewMembers = 0;
    let bestNewContacts = 0;

    for (let i = 0; i < remaining.length; i++) {
      const item = remaining[i];
      let newAll = 0;
      let newContacts = 0;
      for (const p10 of item.members) {
        if (!covered.has(p10)) {
          newAll += 1;
          if (selectedContactPhones.has(p10)) newContacts += 1;
        }
      }
      // Prioritize groups that cover more unreached Stage-2 contacts and more unreached members overall.
      // Unknown-roster groups get a small baseline (>0) so they rank after high-yield known supersets
      // yet are NEVER skipped (zero omissions).
      const hasUnknownMembers = item.members.length === 0 || item.unresolvedCount > 0;
      const effectiveGain =
        newAll > 0
          ? newAll * 100 + newContacts * 25 + item.members.length
          : hasUnknownMembers
          ? 10
          : -1;

      const isBetter =
        i === 0 ||
        effectiveGain > bestScore ||
        (effectiveGain === bestScore && newAll > bestNewMembers) ||
        (effectiveGain === bestScore &&
          newAll === bestNewMembers &&
          item.group.name.localeCompare(remaining[bestIdx].group.name) < 0);

      if (isBetter) {
        bestIdx = i;
        bestScore = effectiveGain;
        bestNewMembers = newAll;
        bestNewContacts = newContacts;
      }
    }

    const picked = remaining.splice(bestIdx, 1)[0];
    const priorCoveringGroups: string[] = [];
    for (const p10 of picked.members) {
      for (const gNm of coveredBySource.get(p10) || []) {
        if (!priorCoveringGroups.includes(gNm)) priorCoveringGroups.push(gNm);
      }
    }

    const likelyRedundantSubset =
      skipGroupMembers && picked.confirmedComplete && bestNewMembers === 0;

    orderedGroups.push({
      group: picked.group,
      coverRank: rank++,
      newMembersCovered: bestNewMembers,
      newSelectedContactsCovered: bestNewContacts,
      totalKnownMembers: Math.max(picked.members.length, Number(picked.group.memberCount || 0)),
      unresolvedCount: picked.unresolvedCount,
      likelyRedundantSubset,
      coveredByGroups: priorCoveringGroups.slice(0, 3),
    });

    if (skipGroupMembers && !likelyRedundantSubset) {
      for (const p10 of picked.members) {
        covered.add(p10);
        const list = coveredBySource.get(p10) || [];
        if (!list.includes(picked.group.name)) {
          list.push(picked.group.name);
          coveredBySource.set(p10, list);
        }
      }
    }
  }

  const orderedContacts = [...params.contacts].sort(
    (a, b) =>
      Number(a.priorityTier || 4) - Number(b.priorityTier || 4) ||
      Number(Boolean(b.isSavedContact)) - Number(Boolean(a.isSavedContact)) ||
      a.name.localeCompare(b.name)
  );

  let contactsCoveredViaGroupsCount = 0;
  let directOnlyContactsCount = 0;
  for (const p10 of selectedContactPhones) {
    if (skipGroupMembers && covered.has(p10)) {
      contactsCoveredViaGroupsCount += 1;
    } else {
      directOnlyContactsCount += 1;
    }
  }

  const redundantGroupsSkippableCount = orderedGroups.filter((g) => g.likelyRedundantSubset).length;
  const activeGroupsNeededCount = orderedGroups.length - redundantGroupsSkippableCount;
  const estimatedTotalSends = activeGroupsNeededCount + directOnlyContactsCount;
  const naiveSends = normalizedGroups.length + selectedContactPhones.size;
  const estimatedMessagesSaved = Math.max(0, naiveSends - estimatedTotalSends);

  // Zero-omission verification: every phone in targetUniverse is covered via either
  // an active group OR a direct Stage-2 contact send.
  const reachableCheckSet = new Set<string>(covered);
  for (const c of orderedContacts) {
    const p10 = normPhone10(c.phone);
    if (p10) reachableCheckSet.add(p10);
  }
  const zeroOmissionVerified = Array.from(targetUniverse).every((p10) => reachableCheckSet.has(p10));

  return {
    orderedGroups,
    orderedContacts,
    stats: {
      totalUniqueReachablePhones: targetUniverse.size,
      selectedContactsCount: selectedContactPhones.size,
      selectedGroupsCount: normalizedGroups.length,
      activeGroupsNeededCount,
      redundantGroupsSkippableCount,
      contactsCoveredViaGroupsCount,
      directOnlyContactsCount,
      estimatedTotalSends,
      estimatedMessagesSaved,
      zeroOmissionVerified,
    },
  };
}

function readJsonSafeOpt<T>(filePath: string, fallback: T): T {
  try {
    if (fs.existsSync(filePath)) {
      return JSON.parse(fs.readFileSync(filePath, 'utf-8')) as T;
    }
  } catch {
    // ignore transient read error
  }
  return fallback;
}

function writeJsonAtomicOpt(filePath: string, data: any): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf-8');
  fs.renameSync(tmpPath, filePath);
}

function normalizePhoneOpt(raw: string): string {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.length === 10 && /^[6-9]/.test(digits)) return `91${digits}`;
  if (digits.length === 11 && /^1[3-9]\d{9}$/.test(digits)) return `86${digits}`;
  if (digits.length >= 11 && digits.length <= 13) return digits;
  return '';
}

function normGroupKeyOpt(s: string): string {
  return String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function loadGroupsFromDiskForUpgrade(dataDir: string, ownerLast10: string): OptimizerGroupInput[] {
  const botState = readJsonSafeOpt<any>(path.join(dataDir, 'whatsapp_bot_state.json'), {});
  const groupIntel = readJsonSafeOpt<any>(path.join(dataDir, 'whatsapp_group_intelligence.json'), {});
  const knownChats = readJsonSafeOpt<any[]>(path.join(dataDir, 'whatsapp_known_chats.json'), []);

  const groupMap = new Map<string, OptimizerGroupInput>();
  const upsertGroup = (opts: { groupJid?: string; name?: string; chatKey?: string; source?: string; hasIncomingText?: boolean }) => {
    const cleanName = String(opts.name || opts.chatKey || '').trim();
    const rawJid = String(opts.groupJid || '').trim();
    if (!cleanName || /^whatsapp client$/i.test(cleanName)) return;
    if (/^\+?\d[\d\s\-().]{6,}$/.test(cleanName) && !rawJid.endsWith('@g.us')) return;
    const dedupeKey = rawJid && rawJid.endsWith('@g.us') ? rawJid.toLowerCase() : `name:${normGroupKeyOpt(cleanName)}`;
    const nameKey = `name:${normGroupKeyOpt(cleanName)}`;
    const existing = groupMap.get(dedupeKey) || groupMap.get(nameKey);
    if (!existing) {
      groupMap.set(dedupeKey, {
        targetKey: `grp:${rawJid || cleanName}`,
        groupJid: rawJid.endsWith('@g.us') ? rawJid : '',
        chatKey: cleanName,
        name: cleanName,
        source: opts.source || 'whatsapp_group',
        hasIncomingText: Boolean(opts.hasIncomingText),
        isSavedContact: true,
        preferredLang: '',
        priorityTier: 1,
        priorityLabel: 'Group Chat (1st)',
      });
    } else if (rawJid && rawJid.endsWith('@g.us') && !existing.groupJid) {
      existing.groupJid = rawJid;
    }
  };

  if (groupIntel?.groups && typeof groupIntel.groups === 'object') {
    for (const [jid, gObj] of Object.entries<any>(groupIntel.groups)) {
      const gName = String(gObj?.groupName || gObj?.name || '').trim();
      if (!gName || gName === jid) continue;
      upsertGroup({
        groupJid: String(gObj?.groupJid || jid),
        name: gName,
        chatKey: gName,
        source: 'group_intelligence',
        hasIncomingText: Number(gObj?.participantCount || 0) > 0,
      });
    }
  }
  if (botState?.known_group_chats && typeof botState.known_group_chats === 'object') {
    for (const gName of Object.keys(botState.known_group_chats)) {
      upsertGroup({ name: gName, chatKey: gName, source: 'known_group_chats', hasIncomingText: true });
    }
  }
  for (const kc of knownChats) {
    const nm = String(kc?.name || kc?.chatKey || '').trim();
    if (kc?.isGroup || kc?.groupJid) {
      upsertGroup({ groupJid: String(kc?.groupJid || ''), name: nm, chatKey: String(kc?.chatKey || nm), source: 'whatsapp_sidebar_group', hasIncomingText: true });
    }
  }

  const byJid = new Map<string, Set<string>>();
  const byName = new Map<string, Set<string>>();
  const ownerJids = new Set<string>();
  const ownerNames = new Set<string>();
  if (groupIntel?.participants && typeof groupIntel.participants === 'object') {
    for (const pObj of Object.values<any>(groupIntel.participants)) {
      const p10 = String(pObj?.phone10 || '').replace(/\D/g, '').slice(-10);
      const jids = Array.isArray(pObj?.groupJids) ? pObj.groupJids.map((x: any) => String(x).trim().toLowerCase()).filter(Boolean) : [];
      const names = Array.isArray(pObj?.groupNames) ? pObj.groupNames.map((x: any) => normGroupKeyOpt(String(x))).filter(Boolean) : [];
      if (p10.length !== 10) continue;
      if (ownerLast10 && p10 === ownerLast10) {
        jids.forEach((j: string) => ownerJids.add(j));
        names.forEach((n: string) => ownerNames.add(n));
        continue;
      }
      jids.forEach((j: string) => {
        if (!byJid.has(j)) byJid.set(j, new Set());
        byJid.get(j)!.add(p10);
      });
      names.forEach((n: string) => {
        if (!byName.has(n)) byName.set(n, new Set());
        byName.get(n)!.add(p10);
      });
    }
  }

  const metaCount = new Map<string, number>();
  if (groupIntel?.groups && typeof groupIntel.groups === 'object') {
    for (const [jid, gObj] of Object.entries<any>(groupIntel.groups)) {
      const cnt = Number(gObj?.participantCount || gObj?.memberCount || gObj?.size || 0);
      if (cnt > 0) {
        metaCount.set(String(jid).trim().toLowerCase(), cnt);
        const gn = normGroupKeyOpt(String(gObj?.groupName || gObj?.name || ''));
        if (gn) metaCount.set(`name:${gn}`, cnt);
      }
    }
  }

  return Array.from(groupMap.values())
    .map((g) => {
      const jidK = String(g.groupJid || '').trim().toLowerCase();
      const nameK = normGroupKeyOpt(g.name);
      const members = new Set<string>();
      if (jidK && byJid.has(jidK)) byJid.get(jidK)!.forEach((p) => members.add(p));
      if (nameK && byName.has(nameK)) byName.get(nameK)!.forEach((p) => members.add(p));
      const memberPhones10 = Array.from(members);
      const mc = metaCount.get(jidK) || metaCount.get(`name:${nameK}`) || 0;
      const ownSeen = (jidK && ownerJids.has(jidK)) || (nameK && ownerNames.has(nameK));
      return {
        ...g,
        memberPhones10,
        memberCount: Math.max(memberPhones10.length, mc),
        unresolvedCount: mc > 0 ? Math.max(0, mc - memberPhones10.length - (ownSeen ? 1 : 0)) : 0,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Upgrades any already-running PUBLIC_BROADCAST queue in place with the ML Set-Cover
 * Optimizer (Groups First -> Group-Member Dedup -> Non-Group Stage-2 Contacts),
 * preserving all already-sent contacts and seeding persistent reach history.
 */
export function runActiveCampaignOptimizerUpgrade(params: {
  dataDir?: string;
  username?: string;
  includeGroups?: boolean;
  templateText?: string;
  languageMode?: string;
  discoveredGroups?: OptimizerGroupInput[];
  discoveredContacts?: OptimizerContactInput[];
}) {
  const dataDir = params.dataDir || path.join(process.cwd(), 'ml_customs', 'data');
  const queuePath = path.join(dataDir, 'whatsapp_notification_queue.json');
  const logPath = path.join(dataDir, 'whatsapp_broadcast_log.json');
  const campPath = path.join(dataDir, 'whatsapp_broadcast_campaign.json');
  const statePath = path.join(dataDir, 'whatsapp_bot_state.json');
  const qrPath = path.join(dataDir, 'whatsapp_qr_status.json');
  const histPath = path.join(dataDir, 'whatsapp_member_reach_history.json');

  const queueAll = readJsonSafeOpt<any[]>(queuePath, []);
  const pendingBc = queueAll.filter((j) => j?.kind === 'PUBLIC_BROADCAST');
  if (pendingBc.length === 0) {
    return { success: false as const, error: 'Koi active pending broadcast campaign nahi mila.' };
  }

  const otherQueue = queueAll.filter((j) => j?.kind !== 'PUBLIC_BROADCAST');
  const botState = readJsonSafeOpt<any>(statePath, {});
  const qrStatus = readJsonSafeOpt<any>(qrPath, {});
  const prevCamp = readJsonSafeOpt<any>(campPath, null);
  const existingLogs = readJsonSafeOpt<any[]>(logPath, []);
  const rawOwner = String(qrStatus?.accountOwnerPhone || botState?.account_owner_phone || '').replace(/\D/g, '');
  const ownerPhoneDigits = normalizePhoneOpt(rawOwner) || rawOwner;
  const ownerLast10 = ownerPhoneDigits.length >= 10 ? ownerPhoneDigits.slice(-10) : '';
  const nowSec = Math.floor(Date.now() / 1000);
  const nowIso = new Date().toISOString();
  const campaignId = String(
    prevCamp?.campaignId || pendingBc.find((j) => j?.campaignId)?.campaignId || `camp_opt_${nowSec}`
  );
  const messageText = String(
    params.templateText ||
      prevCamp?.templateText ||
      pendingBc.find((j) => j?.templateText)?.templateText ||
      pendingBc[0]?.messageText ||
      ''
  ).trim();
  if (!messageText) {
    return { success: false as const, error: 'Active queue mein message template nahi mila.' };
  }

  const alreadySentPhones10 = new Set<string>();
  const sentPhoneMeta: Record<string, { name: string; sentAt: string }> = {
    ...(botState?.broadcast_campaign_sent_phones?.[campaignId] || {}),
  };
  const handledMap: Record<string, number> = {
    ...(botState?.broadcast_campaign_handled?.[campaignId] || {}),
  };
  const upgradedOldLogs = existingLogs.map((row) => {
    if (!row || typeof row !== 'object') return row;
    const r = row.campaignId ? row : { ...row, campaignId };
    const isGrp = r.targetType === 'group' || Boolean(r.isGroup);
    const p10 = String(r.phone || '').replace(/\D/g, '').slice(-10);
    if (r.status === 'sent' && !isGrp && p10.length === 10) {
      alreadySentPhones10.add(p10);
      sentPhoneMeta[p10] = { name: String(r.name || p10), sentAt: String(r.processedAt || nowIso) };
      handledMap[`num:${p10}`] = nowSec;
    } else if (r.status === 'not_sent' && !isGrp && p10.length === 10) {
      handledMap[`num:${p10}`] = nowSec;
    }
    return r;
  });

  const baseGroups =
    Array.isArray(params.discoveredGroups) && params.discoveredGroups.length > 0
      ? params.discoveredGroups
      : loadGroupsFromDiskForUpgrade(dataDir, ownerLast10);
  const includeGroups = params.includeGroups !== false;
  const groupsToUse: OptimizerGroupInput[] = includeGroups ? [...baseGroups] : [];
  const groupKeys = new Set<string>();
  for (const g of groupsToUse) {
    if (g.groupJid) groupKeys.add(g.groupJid.toLowerCase());
    groupKeys.add(normGroupKeyOpt(g.name));
  }

  const contactByP10 = new Map<string, OptimizerContactInput>();
  for (const c of params.discoveredContacts || []) {
    const p10 = normPhone10(c.phone);
    if (p10) contactByP10.set(p10, c);
  }

  const remainingContacts: OptimizerContactInput[] = [];
  const seenNum10 = new Set<string>();
  for (const jb of pendingBc) {
    const isGrp = jb?.targetType === 'group' || Boolean(jb?.isGroup);
    if (isGrp) {
      const k = normGroupKeyOpt(jb?.groupJid || jb?.name || jb?.chatKey || '');
      if (includeGroups && k && !groupKeys.has(k)) {
        groupsToUse.push({
          targetKey: `grp:${jb?.groupJid || jb?.chatKey}`,
          groupJid: String(jb?.groupJid || ''),
          chatKey: String(jb?.chatKey || jb?.name || ''),
          name: String(jb?.name || jb?.chatKey || ''),
          memberPhones10: Array.isArray(jb?.memberPhones10) ? jb.memberPhones10 : [],
          unresolvedCount: Number(jb?.unresolvedCount || 0),
          priorityTier: 1,
          priorityLabel: 'Group Chat (1st)',
        });
      }
      continue;
    }
    const rawP = normalizePhoneOpt(String(jb?.phone || jb?.verifiedPhone || ''));
    const p10 = rawP.slice(-10);
    if (!p10 || (ownerLast10 && p10 === ownerLast10) || alreadySentPhones10.has(p10) || seenNum10.has(p10)) {
      continue;
    }
    seenNum10.add(p10);
    const enriched = contactByP10.get(p10);
    remainingContacts.push(
      enriched || {
        targetKey: `num:${p10}`,
        phone: rawP,
        chatKey: String(jb?.chatKey || jb?.name || rawP),
        name: String(jb?.name || jb?.chatKey || `+${rawP}`),
        hasIncomingText: Boolean(jb?.hasIncomingText),
        isSavedContact: Boolean(jb?.isSavedContact),
        preferredLang: String(jb?.preferredLang || ''),
        priorityTier: Number(jb?.priorityTier) >= 2 && Number(jb?.priorityTier) <= 4 ? Number(jb.priorityTier) : 3,
        priorityLabel: String(jb?.priorityLabel || 'Active Campaign Contact'),
      }
    );
  }

  const coveragePlan = optimizeBroadcastCoveragePlan({
    groups: groupsToUse,
    contacts: remainingContacts,
    alreadyCoveredPhones10: alreadySentPhones10,
    skipGroupMembers: true,
  });
  const rankMap = new Map<string, { coverRank: number; expectedNewMembers: number }>();
  for (const rg of coveragePlan.orderedGroups) {
    rankMap.set(rg.group.targetKey, { coverRank: rg.coverRank, expectedNewMembers: rg.newMembersCovered });
  }
  const rankedSorted: Array<(OptimizerGroupInput | OptimizerContactInput) & { targetType: 'group' | 'contact' }> = [
    ...coveragePlan.orderedGroups.map((rg) => ({ ...rg.group, targetType: 'group' as const })),
    ...coveragePlan.orderedContacts.map((c) => ({ ...c, targetType: 'contact' as const })),
  ];

  const rawLang = String(prevCamp?.languageMode || params.languageMode || 'auto_mix').trim().toLowerCase();
  const languageMode: BroadcastLanguageMode =
    rawLang === 'hindi' || rawLang === 'hinglish' || rawLang === 'casual_english' || rawLang === 'proper_english'
      ? rawLang
      : 'auto_mix';

  const newQueuedJobs: any[] = [];
  const newQueuedLogs: any[] = [];
  let qIdx = 0;
  let grpCount = 0;
  let cntCount = 0;
  const actor = String(params.username || prevCamp?.createdBy || 'system_optimizer');
  for (const item of rankedSorted) {
    const isGroup = item.targetType === 'group';
    const grpItem = isGroup ? (item as OptimizerGroupInput) : null;
    const cntItem = !isGroup ? (item as OptimizerContactInput) : null;
    const rankInfo = isGroup ? rankMap.get(item.targetKey) : undefined;
    const phoneStr = cntItem ? cntItem.phone : '';
    const jobId = `bc_${nowSec}_${qIdx}_${isGroup ? `grp_${qIdx}` : `num_${phoneStr.slice(-10)}`}`;
    const personalized = personalizeBroadcastWithStyle(
      messageText,
      {
        name: item.name,
        phone: phoneStr,
        contactRefPhone: ownerPhoneDigits,
        chatKey: item.chatKey,
        isGroup,
        hasIncomingText: item.hasIncomingText,
        isSavedContact: item.isSavedContact,
        preferredLang: item.preferredLang,
      },
      qIdx + 50,
      languageMode
    );
    newQueuedJobs.push({
      jobId,
      campaignId,
      kind: 'PUBLIC_BROADCAST',
      source: 'PUBLIC_BROADCAST_1BY1',
      targetType: item.targetType,
      isGroup,
      allowGroupBroadcast: isGroup,
      groupJid: grpItem?.groupJid || '',
      memberPhones10: grpItem ? grpItem.memberPhones10 || [] : undefined,
      unresolvedCount: grpItem ? Number(grpItem.unresolvedCount || 0) : undefined,
      coverRank: rankInfo?.coverRank ?? null,
      expectedNewMembers: rankInfo?.expectedNewMembers ?? null,
      partyVerified100Pct: true,
      chatKey: item.chatKey,
      phone: phoneStr,
      contactRefPhone: ownerPhoneDigits,
      usesOwnerContactRef: true,
      name: item.name,
      priorityTier: item.priorityTier || (isGroup ? 1 : 4),
      priorityLabel: item.priorityLabel || (isGroup ? 'Group Chat (1st)' : 'Number'),
      hasIncomingText: Boolean(item.hasIncomingText),
      isSavedContact: Boolean(item.isSavedContact),
      preferredLang: item.preferredLang || '',
      languageMode,
      languageStyle: personalized.languageStyle,
      templateText: messageText,
      messageText: personalized.messageText,
      wasPersonalized: true,
      notBeforeTs: nowSec,
      retries: 0,
      queuedBy: actor,
      queuedAt: nowIso,
    });
    newQueuedLogs.push({
      jobId,
      campaignId,
      targetType: item.targetType,
      name: item.name,
      phone: phoneStr,
      groupJid: grpItem?.groupJid || '',
      chatKey: item.chatKey,
      priorityTier: item.priorityTier || (isGroup ? 1 : 4),
      priorityLabel: item.priorityLabel || (isGroup ? 'Group Chat (1st)' : 'Number'),
      languageStyle: personalized.languageStyle,
      hasIncomingText: Boolean(item.hasIncomingText),
      isSavedContact: Boolean(item.isSavedContact),
      messagePreview: personalized.messageText.slice(0, 140),
      status: 'queued',
      sentOrder: null,
      inboundPrioritized: false,
      reason: isGroup ? 'Queued (ML Stage 1: Group Set-Cover)' : 'Queued (ML Stage 2: Number)',
      queuedAt: nowIso,
      processedAt: null,
    });
    qIdx++;
    if (isGroup) grpCount++;
    else cntCount++;
  }

  const finalLogs = [
    ...upgradedOldLogs.filter((r) => r?.status === 'sent' || r?.status === 'not_sent'),
    ...newQueuedLogs,
  ].slice(0, 5000);
  botState.broadcast_campaign_sent_phones = {
    ...(botState.broadcast_campaign_sent_phones || {}),
    [campaignId]: sentPhoneMeta,
  };
  botState.broadcast_campaign_handled = {
    ...(botState.broadcast_campaign_handled || {}),
    [campaignId]: handledMap,
  };
  writeJsonAtomicOpt(statePath, botState);
  writeJsonAtomicOpt(queuePath, [...otherQueue, ...newQueuedJobs]);
  writeJsonAtomicOpt(logPath, finalLogs);
  try {
    const reachHist = readJsonSafeOpt<Record<string, any>>(histPath, {});
    for (const [p10, sInfo] of Object.entries<any>(sentPhoneMeta)) {
      const prevRec = reachHist[p10] || { phone10: p10, memberName: sInfo?.name || p10, allGroupNames: [], history: [] };
      prevRec.lastReachedAt = prevRec.lastReachedAt || String(sInfo?.sentAt || nowIso);
      prevRec.lastCampaignId = campaignId;
      prevRec.lastDeliveryChannel = prevRec.lastDeliveryChannel || 'direct';
      reachHist[p10] = prevRec;
    }
    writeJsonAtomicOpt(histPath, reachHist);
  } catch {
    // non-fatal
  }
  writeJsonAtomicOpt(campPath, {
    campaignId,
    status: 'active',
    templateText: messageText,
    languageMode,
    contactRefPhone: ownerPhoneDigits,
    includeGroups,
    includeContacts: true,
    prioritizeInboundReplies: true,
    skipGroupMembers: true,
    coveredMembersCount: Object.keys(botState?.broadcast_group_covered_members?.[campaignId] || {}).length,
    optimizationPlan: coveragePlan.stats,
    totalQueued: qIdx,
    groupsTotal: grpCount,
    contactsTotal: cntCount,
    createdBy: prevCamp?.createdBy || actor,
    createdAt: prevCamp?.createdAt || nowIso,
    upgradedAt: nowIso,
    revokedAt: null,
    completedAt: null,
  });

  return {
    success: true as const,
    upgraded: true,
    campaignId,
    preservedAlreadySent: alreadySentPhones10.size,
    groupsQueued: grpCount,
    contactsQueued: cntCount,
    optimizationPlan: coveragePlan.stats,
  };
}

export function resumeUnreachedCampaign(params: {
  dataDir: string;
  username?: string;
  includeGroups?: boolean;
  discoveredGroups?: OptimizerGroupInput[];
  discoveredContacts?: OptimizerContactInput[];
}) {
  const { dataDir } = params;
  const campPath = path.join(dataDir, 'whatsapp_broadcast_campaign.json');
  const queuePath = path.join(dataDir, 'whatsapp_notification_queue.json');
  const logPath = path.join(dataDir, 'whatsapp_broadcast_log.json');
  const statePath = path.join(dataDir, 'whatsapp_bot_state.json');
  const histPath = path.join(dataDir, 'whatsapp_member_reach_history.json');

  const prevCamp = readJsonSafeOpt<any>(campPath, null);
  const existingQueue = readJsonSafeOpt<any[]>(queuePath, []);
  const existingLogs = readJsonSafeOpt<any[]>(logPath, []);
  const botState = readJsonSafeOpt<any>(statePath, {});
  const qrStatus = readJsonSafeOpt<any>(path.join(dataDir, 'whatsapp_qr_status.json'), {});

  const campaignId = String(prevCamp?.campaignId || existingLogs[0]?.campaignId || '').trim();
  const messageText = String(prevCamp?.templateText || existingLogs[0]?.messagePreview || '').trim();
  if (!campaignId || !messageText) {
    return { success: false as const, error: 'Resumable campaign aur message template nahi mila.' };
  }

  const rawOwner = String(
    prevCamp?.contactRefPhone || botState?.account_owner_phone || qrStatus?.accountOwnerPhone || ''
  ).trim();
  const ownerPhoneDigits = normalizePhoneOpt(rawOwner) || rawOwner;
  const ownerLast10 = ownerPhoneDigits.length >= 10 ? ownerPhoneDigits.slice(-10) : '';
  const nowSec = Math.floor(Date.now() / 1000);
  const nowIso = new Date().toISOString();

  // Preserve 100% of already reached members (both direct sends & group-covered members) by unique 10-digit phone
  const alreadySentPhones10 = new Set<string>();
  const alreadyGroupCoveredPhones10 = new Set<string>();
  const alreadySentGroupJids = new Set<string>();
  const alreadySentGroupNames = new Set<string>();

  const sentPhoneMeta: Record<string, { name: string; sentAt: string }> = {
    ...(botState?.broadcast_campaign_sent_phones?.[campaignId] || {}),
  };
  for (const [p10, meta] of Object.entries<any>(sentPhoneMeta)) {
    const clean10 = normPhone10(p10);
    if (clean10 && meta?.sentAt) alreadySentPhones10.add(clean10);
  }
  const groupCovMap: Record<string, any> = botState?.broadcast_group_covered_members?.[campaignId] || {};
  for (const p10 of Object.keys(groupCovMap)) {
    const clean10 = normPhone10(p10);
    if (clean10) alreadyGroupCoveredPhones10.add(clean10);
  }

  const keptLogs: any[] = [];
  for (const rawRow of existingLogs) {
    if (!rawRow || typeof rawRow !== 'object') continue;
    const isGrp = rawRow.targetType === 'group' || Boolean(rawRow.isGroup);
    const p10 = normPhone10(String(rawRow.phone || ''));
    if (rawRow.status === 'sent') {
      keptLogs.push(rawRow);
      if (isGrp) {
        if (rawRow.groupJid) alreadySentGroupJids.add(String(rawRow.groupJid).toLowerCase());
        const nmK = normGroupKeyOpt(String(rawRow.name || rawRow.chatKey || ''));
        if (nmK) alreadySentGroupNames.add(nmK);
      } else if (p10) {
        alreadySentPhones10.add(p10);
        sentPhoneMeta[p10] = sentPhoneMeta[p10] || {
          name: String(rawRow.name || p10),
          sentAt: String(rawRow.processedAt || nowIso),
        };
      }
      continue;
    }
    if (rawRow.skipCategory === 'covered_by_group' || (rawRow.coveredByGroup && !isGrp)) {
      keptLogs.push(rawRow);
      if (p10) alreadyGroupCoveredPhones10.add(p10);
      continue;
    }
    if (rawRow.skipCategory === 'all_members_covered' && isGrp) {
      keptLogs.push(rawRow);
      if (rawRow.groupJid) alreadySentGroupJids.add(String(rawRow.groupJid).toLowerCase());
      const nmK = normGroupKeyOpt(String(rawRow.name || rawRow.chatKey || ''));
      if (nmK) alreadySentGroupNames.add(nmK);
      continue;
    }
    // Only discard previous 'queued' / transient 'not_found' rows for targets we are re-queuing cleanly
  }

  const alreadyReachedPhones10 = new Set<string>([...alreadySentPhones10, ...alreadyGroupCoveredPhones10]);

  const includeGroups = params.includeGroups !== false && prevCamp?.includeGroups !== false;
  const allGroups =
    Array.isArray(params.discoveredGroups) && params.discoveredGroups.length > 0
      ? params.discoveredGroups
      : loadGroupsFromDiskForUpgrade(dataDir, ownerLast10);

  const pendingGroups: OptimizerGroupInput[] = [];
  if (includeGroups) {
    for (const g of allGroups) {
      const gj = String(g.groupJid || '').toLowerCase();
      const nmK = normGroupKeyOpt(g.name || g.chatKey);
      if ((gj && alreadySentGroupJids.has(gj)) || (nmK && alreadySentGroupNames.has(nmK))) {
        continue;
      }
      pendingGroups.push(g);
    }
  }

  const pendingContacts: OptimizerContactInput[] = [];
  const seenContact10 = new Set<string>();
  for (const c of params.discoveredContacts || []) {
    const p10 = normPhone10(c.phone);
    if (!p10 || (ownerLast10 && p10 === ownerLast10) || alreadyReachedPhones10.has(p10) || seenContact10.has(p10)) {
      continue;
    }
    seenContact10.add(p10);
    pendingContacts.push(c);
  }
  // Also recover any contact rows from old logs/queue that weren't in discoveredContacts
  for (const srcRow of [...existingQueue, ...existingLogs]) {
    if (!srcRow || (srcRow.targetType === 'group' || srcRow.isGroup)) continue;
    const rawP = normalizePhoneOpt(String(srcRow.phone || srcRow.verifiedPhone || ''));
    const p10 = rawP.slice(-10);
    if (!p10 || (ownerLast10 && p10 === ownerLast10) || alreadyReachedPhones10.has(p10) || seenContact10.has(p10)) {
      continue;
    }
    seenContact10.add(p10);
    pendingContacts.push({
      targetKey: `num:${p10}`,
      phone: rawP,
      chatKey: String(srcRow.chatKey || srcRow.name || rawP),
      name: String(srcRow.name || srcRow.chatKey || `+${rawP}`),
      hasIncomingText: Boolean(srcRow.hasIncomingText),
      isSavedContact: Boolean(srcRow.isSavedContact),
      preferredLang: String(srcRow.preferredLang || ''),
      priorityTier: Number(srcRow.priorityTier) >= 2 && Number(srcRow.priorityTier) <= 4 ? Number(srcRow.priorityTier) : 3,
      priorityLabel: String(srcRow.priorityLabel || 'Resumed Contact'),
    });
  }

  const coveragePlan = optimizeBroadcastCoveragePlan({
    groups: pendingGroups,
    contacts: pendingContacts,
    skipGroupMembers: prevCamp?.skipGroupMembers !== false,
    alreadyCoveredPhones10: alreadyReachedPhones10,
  });

  const otherQueue = existingQueue.filter((j) => j?.kind !== 'PUBLIC_BROADCAST');
  const rawLang = String(prevCamp?.languageMode || 'auto_mix').trim().toLowerCase();
  const languageMode: BroadcastLanguageMode =
    rawLang === 'hindi' || rawLang === 'hinglish' || rawLang === 'casual_english' || rawLang === 'proper_english'
      ? rawLang
      : 'auto_mix';
  const actor = params.username || prevCamp?.createdBy || 'developer';

  // Reset campaign handled map strictly to confirmed sent/covered entries so unreached contacts & previously unfound groups retry cleanly!
  const cleanHandledMap: Record<string, number> = {};
  for (const p10 of alreadyReachedPhones10) {
    cleanHandledMap[`num:${p10}`] = nowSec;
  }
  for (const gNm of alreadySentGroupNames) {
    cleanHandledMap[`grp:${gNm}`] = nowSec;
  }

  const rankMap = new Map<string, { coverRank: number; expectedNewMembers: number }>();
  for (const rg of coveragePlan.orderedGroups) {
    rankMap.set(rg.group.targetKey, { coverRank: rg.coverRank, expectedNewMembers: rg.newMembersCovered });
  }
  const rankedSorted: Array<(OptimizerGroupInput | OptimizerContactInput) & { targetType: 'group' | 'contact' }> = [
    ...coveragePlan.orderedGroups.map((rg) => ({ ...rg.group, targetType: 'group' as const })),
    ...coveragePlan.orderedContacts.map((c) => ({ ...c, targetType: 'contact' as const })),
  ];

  const newQueuedJobs: any[] = [];
  const newQueuedLogs: any[] = [];
  let qIdx = 0;
  let grpCount = 0;
  let cntCount = 0;

  for (const item of rankedSorted) {
    const isGroup = item.targetType === 'group';
    const grpItem = isGroup ? (item as OptimizerGroupInput) : null;
    const cntItem = !isGroup ? (item as OptimizerContactInput) : null;
    const rankInfo = isGroup ? rankMap.get(item.targetKey) : undefined;
    const phoneStr = cntItem ? cntItem.phone : '';
    const personalized = personalizeBroadcastWithStyle(
      messageText,
      {
        name: item.name,
        phone: phoneStr,
        contactRefPhone: ownerPhoneDigits,
        chatKey: item.chatKey,
        isGroup,
        hasIncomingText: item.hasIncomingText,
        isSavedContact: item.isSavedContact,
        preferredLang: item.preferredLang,
      },
      qIdx + 50,
      languageMode,
    );
    const jobId = `bc_${nowSec}_r_${qIdx}_${isGroup ? 'grp' : phoneStr.slice(-10)}`;
    newQueuedJobs.push({
      jobId,
      campaignId,
      kind: 'PUBLIC_BROADCAST',
      source: isGroup ? 'ML_OPTIMIZER_STAGE1_GROUP' : 'ML_OPTIMIZER_STAGE2_NUMBER',
      targetType: item.targetType,
      isGroup,
      allowGroupBroadcast: isGroup,
      partyVerified100Pct: true,
      chatKey: item.chatKey,
      phone: phoneStr,
      contactRefPhone: ownerPhoneDigits,
      usesOwnerContactRef: true,
      groupJid: grpItem?.groupJid || '',
      memberPhones10: grpItem?.memberPhones10 || [],
      unresolvedCount: grpItem?.unresolvedCount || 0,
      coverRank: rankInfo?.coverRank ?? null,
      expectedNewMembers: rankInfo?.expectedNewMembers ?? null,
      name: item.name,
      priorityTier: item.priorityTier || (isGroup ? 1 : 4),
      priorityLabel: item.priorityLabel || (isGroup ? 'Group Chat (1st)' : 'Number'),
      hasIncomingText: Boolean(item.hasIncomingText),
      isSavedContact: Boolean(item.isSavedContact),
      languageMode,
      languageStyle: personalized.languageStyle,
      preferredLang: item.preferredLang || '',
      templateText: messageText,
      messageText: personalized.messageText,
      wasPersonalized: true,
      notBeforeTs: nowSec,
      retries: 0,
      queuedBy: actor,
      queuedAt: nowIso,
    });
    newQueuedLogs.push({
      jobId,
      campaignId,
      targetType: item.targetType,
      name: item.name,
      phone: phoneStr,
      groupJid: grpItem?.groupJid || '',
      chatKey: item.chatKey,
      priorityTier: item.priorityTier || (isGroup ? 1 : 4),
      priorityLabel: item.priorityLabel || (isGroup ? 'Group Chat (1st)' : 'Number'),
      languageStyle: personalized.languageStyle,
      hasIncomingText: Boolean(item.hasIncomingText),
      isSavedContact: Boolean(item.isSavedContact),
      messagePreview: personalized.messageText.slice(0, 140),
      status: 'queued',
      sentOrder: null,
      inboundPrioritized: false,
      reason: isGroup ? 'Resumed (Stage 1: Unreached Group)' : 'Resumed (Stage 2: Unreached Number)',
      queuedAt: nowIso,
      processedAt: null,
    });
    qIdx += 1;
    if (isGroup) grpCount += 1;
    else cntCount += 1;
  }

  botState.broadcast_campaign_sent_phones = {
    ...(botState.broadcast_campaign_sent_phones || {}),
    [campaignId]: sentPhoneMeta,
  };
  botState.broadcast_campaign_handled = {
    ...(botState.broadcast_campaign_handled || {}),
    [campaignId]: cleanHandledMap,
  };
  botState.next_notif_allowed_ts = nowSec;
  writeJsonAtomicOpt(statePath, botState);
  writeJsonAtomicOpt(queuePath, [...otherQueue, ...newQueuedJobs]);
  writeJsonAtomicOpt(logPath, [...keptLogs, ...newQueuedLogs].slice(0, 5000));
  try {
    const reachHist = readJsonSafeOpt<Record<string, any>>(histPath, {});
    for (const [p10, sInfo] of Object.entries<any>(sentPhoneMeta)) {
      const prevRec = reachHist[p10] || { phone10: p10, memberName: sInfo?.name || p10, allGroupNames: [], history: [] };
      prevRec.lastReachedAt = prevRec.lastReachedAt || String(sInfo?.sentAt || nowIso);
      prevRec.lastCampaignId = campaignId;
      prevRec.lastDeliveryChannel = prevRec.lastDeliveryChannel || 'direct';
      reachHist[p10] = prevRec;
    }
    writeJsonAtomicOpt(histPath, reachHist);
  } catch {
    // non-fatal
  }

  writeJsonAtomicOpt(campPath, {
    ...(prevCamp || {}),
    campaignId,
    status: 'active',
    templateText: messageText,
    languageMode,
    contactRefPhone: ownerPhoneDigits,
    includeGroups,
    includeContacts: true,
    prioritizeInboundReplies: true,
    skipGroupMembers: prevCamp?.skipGroupMembers !== false,
    coveredMembersCount: Object.keys(groupCovMap).length,
    optimizationPlan: coveragePlan.stats,
    totalQueued: qIdx,
    groupsTotal: grpCount + alreadySentGroupNames.size,
    contactsTotal: cntCount + alreadySentPhones10.size,
    resumedAt: nowIso,
    resumedBy: actor,
    revokedAt: null,
    completedAt: null,
  });

  return {
    success: true as const,
    resumed: true,
    campaignId,
    preservedAlreadyReached: alreadyReachedPhones10.size,
    groupsQueued: grpCount,
    contactsQueued: cntCount,
    totalQueued: qIdx,
  };
}

