import { NextRequest, NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import { execFileSync, spawn } from 'child_process';
import { getAuthenticatedUser, isAnyAuthenticated } from '@/lib/auth';
import { connectToDatabase } from '@/lib/mongodb';
import { isPostgresEnabled, pgQuery } from '@/lib/postgres';
import WhatsappQaVector from '@/models/WhatsappQaVector';
import {
  analyzeAndRespondWhatsappQuery,
  detectExplicitWhatsappLanguage,
  ingestWhatsappChatHistory,
  learnWhatsappHumanReply,
} from '@/lib/whatsappVectorMlModel';
import {
  personalizeBroadcastWithStyle,
  type BroadcastLanguageMode,
} from '@/lib/whatsappBroadcastPersonalizer';
import {
  optimizeBroadcastCoveragePlan,
  type BroadcastCoveragePlan,
} from '@/lib/whatsappBroadcastOptimizer';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const DATA_DIR = path.join(process.cwd(), 'ml_customs', 'data');
const QR_STATUS_PATH = path.join(DATA_DIR, 'whatsapp_qr_status.json');
const QR_IMAGE_PATH = path.join(DATA_DIR, 'whatsapp_qr.png');
const BOT_CONFIG_PATH = path.join(DATA_DIR, 'whatsapp_bot_config.json');
const BOT_PID_PATH = path.join(DATA_DIR, 'whatsapp_bot.pid');
const MANUAL_OUTBOX_PATH = path.join(DATA_DIR, 'whatsapp_manual_outbox.json');
const NOTIFICATION_QUEUE_PATH = path.join(DATA_DIR, 'whatsapp_notification_queue.json');
const KNOWN_CHATS_PATH = path.join(DATA_DIR, 'whatsapp_known_chats.json');
const GROUP_INTEL_PATH = path.join(DATA_DIR, 'whatsapp_group_intelligence.json');
const BROADCAST_LOG_PATH = path.join(DATA_DIR, 'whatsapp_broadcast_log.json');
const BROADCAST_CAMPAIGN_PATH = path.join(DATA_DIR, 'whatsapp_broadcast_campaign.json');
const BOT_STATE_PATH = path.join(DATA_DIR, 'whatsapp_bot_state.json');
const SESSION_DIR = path.join(DATA_DIR, 'whatsapp_session');

function writeJsonAtomic(filePath: string, data: any) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf-8');
  fs.renameSync(tmpPath, filePath);
}

function normalizeBroadcastPhone(raw: string): string {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.length === 10 && /^[6-9]/.test(digits)) return `91${digits}`;
  if (digits.length === 11 && /^1[3-9]\d{9}$/.test(digits)) return `86${digits}`;
  if (digits.length >= 11 && digits.length <= 13) return digits;
  return '';
}

function isNamedSavedLabel(rawName?: string): boolean {
  const s = String(rawName || '').trim();
  if (!s || /^(unknown|client|whatsapp client|general party)$/i.test(s)) return false;
  return !/^\+?\d[\d\s\-().]{6,}$/.test(s);
}

export interface BroadcastContactItem {
  targetKey: string;
  targetType: 'group' | 'contact';
  phone: string;
  groupJid?: string;
  groupNames?: string[];
  memberPhones10?: string[];
  memberCount?: number;
  unresolvedCount?: number;
  chatKey: string;
  name: string;
  source: string;
  hasIncomingText: boolean;
  isSavedContact: boolean;
  preferredLang?: string;
  priorityTier: 1 | 2 | 3 | 4;
  priorityLabel: string;
}

function getConnectedOwnerPhoneDigits(botState?: any, qrStatus?: any): string {
  const raw = String(
    qrStatus?.accountOwnerPhone || botState?.account_owner_phone || ''
  ).replace(/\D/g, '');
  return normalizeBroadcastPhone(raw) || raw;
}

function normalizeGroupDedupeKey(nameOrJid: string): string {
  return String(nameOrJid || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function looksLikeGroupTitle(title: string): boolean {
  const t = String(title || '').trim();
  if (!t) return false;
  if (/@g\.us$/i.test(t)) return true;
  if (t.split('/').length >= 3) return true;
  return /\b(?:group|grp|team|dispatch|dispach|cargo\s+system|marka|mark-)\b/i.test(t) || /\s&\s*u\.?s\.?\s*international/i.test(t);
}

async function collectAllWhatsappBroadcastTargets(ownerPhoneDigits = ''): Promise<{
  groups: BroadcastContactItem[];
  contacts: BroadcastContactItem[];
  all: BroadcastContactItem[];
}> {
  const ownerLast10 = ownerPhoneDigits.length >= 10 ? ownerPhoneDigits.slice(-10) : '';
  const botState = readJsonSafe<any>(BOT_STATE_PATH, {});
  const groupIntel = readJsonSafe<any>(GROUP_INTEL_PATH, {});
  const knownChats = readJsonSafe<any[]>(KNOWN_CHATS_PATH, []);

  // 1. Collect ALL WhatsApp Groups (Priority Tier 1 — sent BEFORE numbers)
  const groupMap = new Map<string, BroadcastContactItem>();
  const upsertGroup = (opts: { groupJid?: string; name?: string; chatKey?: string; source?: string; hasIncomingText?: boolean }) => {
    const rawName = String(opts.name || opts.chatKey || '').trim();
    const rawJid = String(opts.groupJid || '').trim();
    if (!rawName || /^whatsapp client$/i.test(rawName)) return;
    if (/^\+?\d[\d\s\-().]{6,}$/.test(rawName) && !rawJid.endsWith('@g.us')) return;
    const cleanName = rawName.endsWith('@g.us') ? rawName : rawName;
    const dedupeKey = rawJid && rawJid.endsWith('@g.us')
      ? rawJid.toLowerCase()
      : `name:${normalizeGroupDedupeKey(cleanName)}`;
    // Merge if same name already exists under another key
    const nameKey = `name:${normalizeGroupDedupeKey(cleanName)}`;
    let existing = groupMap.get(dedupeKey) || groupMap.get(nameKey);
    if (!existing) {
      for (const val of groupMap.values()) {
        if (normalizeGroupDedupeKey(val.name) === normalizeGroupDedupeKey(cleanName)) {
          existing = val;
          break;
        }
      }
    }
    if (!existing) {
      const targetKey = `grp:${rawJid || cleanName}`;
      groupMap.set(dedupeKey, {
        targetKey,
        targetType: 'group',
        phone: '',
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
    } else {
      if (rawJid && rawJid.endsWith('@g.us') && !existing.groupJid) {
        existing.groupJid = rawJid;
      }
      if (opts.hasIncomingText) existing.hasIncomingText = true;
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
      upsertGroup({
        name: gName,
        chatKey: gName,
        source: 'known_group_chats',
        hasIncomingText: true,
      });
    }
  }
  for (const kc of knownChats) {
    const nm = String(kc?.name || kc?.chatKey || '').trim();
    const hasPhone = Boolean(normalizeBroadcastPhone(kc?.phone || ''));
    if (kc?.isGroup || (!hasPhone && nm && (looksLikeGroupTitle(nm) || kc?.groupJid))) {
      upsertGroup({
        groupJid: String(kc?.groupJid || ''),
        name: nm,
        chatKey: String(kc?.chatKey || nm),
        source: 'whatsapp_sidebar_group',
        hasIncomingText: true,
      });
    }
  }

  // 2. Collect Individual Mobile Numbers (Priority Tiers 2, 3, 4 — sent AFTER Groups)
  const map = new Map<string, Omit<BroadcastContactItem, 'priorityTier' | 'priorityLabel' | 'targetKey' | 'targetType'>>();
  const upsertEntry = (
    rawPhone: string,
    opts: { name?: string; chatKey?: string; source?: string; hasIncomingText?: boolean; isSavedContact?: boolean; preferredLang?: string }
  ) => {
    const phone = normalizeBroadcastPhone(rawPhone);
    if (!phone) return;
    const dedupeKey = phone.slice(-10);
    // NEVER add the logged-in connected WhatsApp number itself as a broadcast target!
    if (ownerLast10 && dedupeKey === ownerLast10) return;
    const cleanName = String(opts.name || '').trim();
    const isSaved = Boolean(opts.isSavedContact) || isNamedSavedLabel(cleanName);
    const existing = map.get(dedupeKey);
    if (!existing) {
      map.set(dedupeKey, {
        phone,
        chatKey: opts.chatKey || cleanName || phone,
        name: cleanName || phone,
        source: opts.source || 'db',
        hasIncomingText: Boolean(opts.hasIncomingText),
        isSavedContact: isSaved,
        preferredLang: opts.preferredLang || '',
      });
    } else {
      if (opts.hasIncomingText) existing.hasIncomingText = true;
      if (opts.preferredLang && !existing.preferredLang) existing.preferredLang = opts.preferredLang;
      // Preserve explicit international prefix from WhatsApp sidebar (e.g. +44 UK) over naive 91-fallback
      if (opts.source === 'whatsapp_sidebar' && phone.length >= 11 && !phone.startsWith('91') && existing.phone.startsWith('91')) {
        existing.phone = phone;
      }
      if (isSaved) {
        existing.isSavedContact = true;
        if (!isNamedSavedLabel(existing.name) && cleanName) {
          existing.name = cleanName;
        }
      }
      if (opts.source === 'whatsapp_sidebar' && cleanName) {
        existing.chatKey = opts.chatKey || cleanName;
      }
    }
  };

  if (isPostgresEnabled()) {
    const queries = [
      pgQuery<any>(
        `SELECT phone_number, chat_key, raw_doc->>'senderName' AS sname, COALESCE(raw_doc->>'preferredLanguage', raw_doc->>'lang') AS plang, raw_doc->>'lastInteractionAt' AS last_at FROM whatsapp_chat_profiles WHERE phone_number IS NOT NULL AND phone_number <> '' LIMIT 1000`
      ).catch(() => ({ rows: [] })),
      pgQuery<any>(
        `SELECT phone_number, chat_key, raw_doc->>'senderName' AS sname, message_type, raw_doc->>'questionText' AS qtext FROM whatsapp_qa_vectors WHERE phone_number IS NOT NULL AND phone_number <> '' LIMIT 1500`
      ).catch(() => ({ rows: [] })),
      pgQuery<any>(`SELECT phone, COALESCE(party, main_marka) AS pname FROM warehouse_receipts WHERE phone IS NOT NULL AND phone <> '' LIMIT 2000`).catch(() => ({ rows: [] })),
      pgQuery<any>(`SELECT mobile_no, raw_doc->>'whatsapp' AS wa, name FROM accounting_ledgers WHERE mobile_no IS NOT NULL OR raw_doc->>'whatsapp' IS NOT NULL LIMIT 1000`).catch(() => ({ rows: [] })),
      pgQuery<any>(`SELECT raw_doc->>'phone' AS phone, raw_doc->>'name' AS rname FROM receipt_trackings WHERE raw_doc->>'phone' IS NOT NULL LIMIT 1000`).catch(() => ({ rows: [] })),
    ];
    const [chatProfs, qaVecs, whRecs, ledgers, trackings] = await Promise.all(queries);
    for (const r of chatProfs.rows) {
      upsertEntry(r.phone_number, {
        name: r.sname,
        chatKey: r.chat_key,
        source: 'whatsapp_profile',
        hasIncomingText: Boolean(r.last_at),
        preferredLang: r.plang ? String(r.plang).trim().toLowerCase() : undefined,
      });
    }
    for (const r of qaVecs.rows) {
      const mType = String(r.message_type || '').toLowerCase();
      const qStr = String(r.qtext || '').trim();
      const hasRealText = mType !== 'chat_history_sync' && Boolean(qStr);
      const inferredLang = detectExplicitWhatsappLanguage(qStr) || undefined;
      upsertEntry(r.phone_number, {
        name: r.sname,
        chatKey: r.chat_key,
        source: 'whatsapp_history',
        hasIncomingText: hasRealText,
        preferredLang: inferredLang,
      });
    }
    for (const r of whRecs.rows) {
      upsertEntry(r.phone, { name: r.pname, chatKey: r.pname, source: 'warehouse_receipt' });
    }
    for (const r of ledgers.rows) {
      upsertEntry(r.wa || r.mobile_no, { name: r.name, chatKey: r.name, source: 'accounting_ledger' });
    }
    for (const r of trackings.rows) {
      upsertEntry(r.phone, { name: r.rname, chatKey: r.rname, source: 'tracking_link' });
    }
  }

  for (const kc of knownChats) {
    if (kc?.isGroup) continue;
    if (kc?.phone) {
      const nm = String(kc.name || kc.chatKey || '').trim();
      const isSaved = kc?.isSavedContact !== undefined ? Boolean(kc.isSavedContact) : isNamedSavedLabel(nm);
      upsertEntry(kc.phone, {
        name: nm,
        chatKey: kc.chatKey || nm,
        source: 'whatsapp_sidebar',
        isSavedContact: isSaved,
        hasIncomingText: true,
      });
    }
  }

  const groupMemberPhoneMap = new Map<string, string[]>();
  const membersByGroupJid = new Map<string, Set<string>>();
  const membersByGroupName = new Map<string, Set<string>>();
  const ownerInGroupJid = new Set<string>();
  const ownerInGroupName = new Set<string>();
  if (groupIntel?.participants && typeof groupIntel.participants === 'object') {
    for (const pObj of Object.values<any>(groupIntel.participants)) {
      const p10 = String(pObj?.phone10 || '').replace(/\D/g, '').slice(-10);
      const gJids = Array.isArray(pObj?.groupJids) ? pObj.groupJids.map((j: any) => String(j).trim().toLowerCase()).filter(Boolean) : [];
      const gNames = Array.isArray(pObj?.groupNames) ? pObj.groupNames.map((n: any) => String(n).trim()).filter(Boolean) : [];
      if (p10.length === 10 && ownerLast10 && p10 === ownerLast10) {
        for (const gj of gJids) ownerInGroupJid.add(gj);
        for (const gn of gNames) ownerInGroupName.add(normalizeGroupDedupeKey(gn));
        continue;
      }
      if (p10.length === 10) {
        for (const gj of gJids) {
          if (!membersByGroupJid.has(gj)) membersByGroupJid.set(gj, new Set());
          membersByGroupJid.get(gj)!.add(p10);
        }
        for (const gn of gNames) {
          const gnk = normalizeGroupDedupeKey(gn);
          if (!membersByGroupName.has(gnk)) membersByGroupName.set(gnk, new Set());
          membersByGroupName.get(gnk)!.add(p10);
        }
        if (gNames.length > 0) {
          const prev = groupMemberPhoneMap.get(p10) || [];
          groupMemberPhoneMap.set(p10, Array.from(new Set([...prev, ...gNames])));
        }
      }
    }
  }

  const groupMetaCountMap = new Map<string, number>();
  if (groupIntel?.groups && typeof groupIntel.groups === 'object') {
    for (const [jid, gObj] of Object.entries<any>(groupIntel.groups)) {
      const cnt = Number(gObj?.participantCount || gObj?.memberCount || gObj?.size || 0);
      if (cnt > 0) {
        if (jid) groupMetaCountMap.set(String(jid).trim().toLowerCase(), cnt);
        const gn = normalizeGroupDedupeKey(String(gObj?.groupName || gObj?.name || ''));
        if (gn) groupMetaCountMap.set(`name:${gn}`, cnt);
      }
    }
  }

  const groups = Array.from(groupMap.values())
    .map((g) => {
      const jidKey = String(g.groupJid || '').trim().toLowerCase();
      const nameKey = normalizeGroupDedupeKey(g.name);
      const mergedPhones = new Set<string>();
      if (jidKey && membersByGroupJid.has(jidKey)) {
        for (const p of membersByGroupJid.get(jidKey)!) mergedPhones.add(p);
      }
      if (nameKey && membersByGroupName.has(nameKey)) {
        for (const p of membersByGroupName.get(nameKey)!) mergedPhones.add(p);
      }
      const memberPhones10 = Array.from(mergedPhones);
      const metaCnt = groupMetaCountMap.get(jidKey) || groupMetaCountMap.get(`name:${nameKey}`) || 0;
      const ownerSeen = (jidKey && ownerInGroupJid.has(jidKey)) || (nameKey && ownerInGroupName.has(nameKey));
      const unresolvedCount = metaCnt > 0 ? Math.max(0, metaCnt - memberPhones10.length - (ownerSeen ? 1 : 0)) : 0;
      return {
        ...g,
        memberPhones10,
        memberCount: Math.max(memberPhones10.length, metaCnt),
        unresolvedCount,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
  const contacts: BroadcastContactItem[] = Array.from(map.values()).map((c) => {
    const priorityTier: 2 | 3 | 4 = c.hasIncomingText ? 2 : c.isSavedContact ? 3 : 4;
    const priorityLabel =
      priorityTier === 2 ? 'Chatted + Active' : priorityTier === 3 ? 'Saved Contact' : 'DB / Other';
    const memberOfGroups = groupMemberPhoneMap.get(c.phone.slice(-10)) || [];
    return {
      ...c,
      targetKey: `num:${c.phone.slice(-10)}`,
      targetType: 'contact',
      groupNames: memberOfGroups,
      priorityTier,
      priorityLabel,
    };
  });

  contacts.sort(
    (a, b) =>
      a.priorityTier - b.priorityTier ||
      Number(b.isSavedContact) - Number(a.isSavedContact) ||
      a.name.localeCompare(b.name)
  );
  return { groups, contacts, all: [...groups, ...contacts] };
}

function buildBroadcastStatsPayload(notifQueue: any[], logs: any[], botState: any, campaign: any) {
  const rowMap = new Map<string, any>();
  for (const l of Array.isArray(logs) ? logs : []) {
    if (!l?.jobId) continue;
    rowMap.set(String(l.jobId), {
      ...l,
      targetType: l.targetType === 'group' || (!l.phone && Number(l.priorityTier) === 1 && !String(l.jobId).includes('_num_')) ? 'group' : 'contact',
      sentOrder: l.sentOrder ? Number(l.sentOrder) : null,
      inboundPrioritized: Boolean(l.inboundPrioritized),
      coveredByGroup: String(l.coveredByGroup || ''),
      skipCategory: String(l.skipCategory || (l.coveredByGroup ? 'covered_by_group' : '')),
    });
  }
  for (const j of Array.isArray(notifQueue) ? notifQueue : []) {
    if (j?.kind !== 'PUBLIC_BROADCAST') continue;
    const jId = String(j.jobId || `q_${j.phone || j.chatKey}_${j.queuedAt || ''}`);
    if (!rowMap.has(jId)) {
      const isGrp = j?.targetType === 'group' || Boolean(j?.isGroup);
      rowMap.set(jId, {
        jobId: jId,
        campaignId: j.campaignId || '',
        targetType: isGrp ? 'group' : 'contact',
        name: j.name || j.chatKey || j.phone,
        phone: j.phone || '',
        groupJid: j.groupJid || '',
        chatKey: j.chatKey || '',
        priorityTier: Number(j.priorityTier || (isGrp ? 1 : 4)),
        priorityLabel: j.priorityLabel || (isGrp ? 'Group Chat (1st)' : 'DB / Other'),
        hasIncomingText: Boolean(j.hasIncomingText),
        isSavedContact: Boolean(j.isSavedContact),
        languageStyle: j.languageStyle || '',
        messagePreview: String(j.messageText || '').slice(0, 140),
        status: 'queued',
        sentOrder: null,
        inboundPrioritized: false,
        coveredByGroup: '',
        skipCategory: '',
        reason: j.retries ? `Retry #${j.retries} scheduled` : (isGrp ? 'Queued (Stage 1: Group)' : 'Queued (Stage 2: Number)'),
        queuedAt: j.queuedAt || new Date().toISOString(),
        processedAt: null,
      });
    }
  }

  // Assign chronological sentOrder (1, 2, 3...) to any legacy sent rows lacking sentOrder
  const sentChrono = Array.from(rowMap.values())
    .filter((r) => r.status === 'sent')
    .sort((a, b) => String(a.processedAt || a.queuedAt || '').localeCompare(String(b.processedAt || b.queuedAt || '')));
  let maxAssignedOrder = sentChrono.reduce((acc, r) => Math.max(acc, Number(r.sentOrder || 0)), 0);
  for (const r of sentChrono) {
    if (!r.sentOrder) {
      maxAssignedOrder += 1;
      r.sentOrder = maxAssignedOrder;
    }
  }

  const allMergedRows = Array.from(rowMap.values());
  const activeCampId = String(campaign?.campaignId || '');
  const campScopedRows = activeCampId
    ? allMergedRows.filter((r) => String(r.campaignId || '') === activeCampId)
    : allMergedRows;
  const reachSourceRows = campScopedRows.length > 0 ? campScopedRows : allMergedRows;

  // Compute live unique-individual reach statistics across ALL queued & processed targets (untruncated)
  const groupIntel = readJsonSafe<any>(GROUP_INTEL_PATH, {});
  const ownerPhoneDigits = getConnectedOwnerPhoneDigits(botState);
  const ownerLast10 = ownerPhoneDigits.length >= 10 ? ownerPhoneDigits.slice(-10) : '';
  const membersByGroupJid = new Map<string, Set<string>>();
  const membersByGroupName = new Map<string, Set<string>>();
  if (groupIntel?.participants && typeof groupIntel.participants === 'object') {
    for (const pObj of Object.values<any>(groupIntel.participants)) {
      const p10 = String(pObj?.phone10 || '').replace(/\D/g, '').slice(-10);
      if (p10.length !== 10 || (ownerLast10 && p10 === ownerLast10)) continue;
      for (const gj of Array.isArray(pObj?.groupJids) ? pObj.groupJids : []) {
        const k = String(gj || '').trim().toLowerCase();
        if (k) {
          if (!membersByGroupJid.has(k)) membersByGroupJid.set(k, new Set());
          membersByGroupJid.get(k)!.add(p10);
        }
      }
      for (const gn of Array.isArray(pObj?.groupNames) ? pObj.groupNames : []) {
        const k = normalizeGroupDedupeKey(String(gn || ''));
        if (k) {
          if (!membersByGroupName.has(k)) membersByGroupName.set(k, new Set());
          membersByGroupName.get(k)!.add(p10);
        }
      }
    }
  }
  const jobMembersById = new Map<string, string[]>();
  for (const j of Array.isArray(notifQueue) ? notifQueue : []) {
    if (j?.jobId && Array.isArray(j.memberPhones10)) {
      jobMembersById.set(String(j.jobId), j.memberPhones10.map((p: any) => String(p || '').replace(/\D/g, '').slice(-10)).filter((p: string) => p.length === 10));
    }
  }

  const totalUniqueMembersSet = new Set<string>();
  const reachedDirectSet = new Set<string>();
  const reachedViaGroupsSet = new Set<string>();
  for (const r of reachSourceRows) {
    if (r.targetType === 'contact') {
      const p10 = String(r.phone || '').replace(/\D/g, '').slice(-10);
      if (p10.length === 10 && (!ownerLast10 || p10 !== ownerLast10)) {
        totalUniqueMembersSet.add(p10);
        if (r.status === 'sent') reachedDirectSet.add(p10);
      }
    } else if (r.targetType === 'group') {
      const jidK = String(r.groupJid || '').trim().toLowerCase();
      const nmK = normalizeGroupDedupeKey(String(r.name || r.chatKey || ''));
      const gMembers = new Set<string>();
      for (const p of jobMembersById.get(String(r.jobId)) || []) gMembers.add(p);
      if (jidK && membersByGroupJid.has(jidK)) {
        for (const p of membersByGroupJid.get(jidK)!) gMembers.add(p);
      }
      if (nmK && membersByGroupName.has(nmK)) {
        for (const p of membersByGroupName.get(nmK)!) gMembers.add(p);
      }
      for (const p10 of gMembers) {
        if (ownerLast10 && p10 === ownerLast10) continue;
        totalUniqueMembersSet.add(p10);
        if (r.status === 'sent') reachedViaGroupsSet.add(p10);
      }
    }
  }
  const covMap = activeCampId
    ? botState?.broadcast_group_covered_members?.[activeCampId] || {}
    : {};
  for (const p10Raw of Object.keys(covMap)) {
    const p10 = String(p10Raw || '').replace(/\D/g, '').slice(-10);
    if (p10.length === 10 && (!ownerLast10 || p10 !== ownerLast10)) {
      totalUniqueMembersSet.add(p10);
      reachedViaGroupsSet.add(p10);
    }
  }
  const sentPhonesMap = activeCampId
    ? botState?.broadcast_campaign_sent_phones?.[activeCampId] || {}
    : {};
  for (const p10Raw of Object.keys(sentPhonesMap)) {
    const p10 = String(p10Raw || '').replace(/\D/g, '').slice(-10);
    if (p10.length === 10 && (!ownerLast10 || p10 !== ownerLast10)) {
      totalUniqueMembersSet.add(p10);
      reachedDirectSet.add(p10);
    }
  }
  const totalReachedSet = new Set<string>([...reachedDirectSet, ...reachedViaGroupsSet]);
  const totalMembersCount = totalUniqueMembersSet.size;
  const reachedMembersCount = totalReachedSet.size;
  const unreachedMembersCount = Math.max(0, totalMembersCount - reachedMembersCount);
  const reachedViaGroupsCount = reachedViaGroupsSet.size;
  const reachedDirectCount = reachedDirectSet.size;
  const reachedPct =
    totalMembersCount > 0 ? Math.min(100, Math.round((reachedMembersCount / totalMembersCount) * 100)) : 0;

  const todayIstDate = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  let sentTodayGroups = 0;
  let sentTodayContacts = 0;
  for (const r of allMergedRows) {
    if (r.status !== 'sent' || !r.processedAt) continue;
    try {
      const dtIst = new Date(r.processedAt).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
      if (dtIst === todayIstDate) {
        if (r.targetType === 'group') sentTodayGroups += 1;
        else sentTodayContacts += 1;
      }
    } catch {
      // ignore invalid ts
    }
  }

  const rows = allMergedRows
    .sort((a, b) => {
      const rankStatus = (s: string) => (s === 'sent' ? 0 : s === 'queued' ? 1 : 2);
      const stDiff = rankStatus(String(a.status)) - rankStatus(String(b.status));
      if (stDiff !== 0) return stDiff;
      if (a.status === 'sent' && b.status === 'sent') {
        const ordA = Number(a.sentOrder || 0);
        const ordB = Number(b.sentOrder || 0);
        if (ordA !== ordB) return ordB - ordA; // Latest sent (#N, #N-1, ..., #1) on top!
      }
      if (a.status === 'queued' && b.status === 'queued') {
        const tierDiff = Number(a.priorityTier || 4) - Number(b.priorityTier || 4);
        if (tierDiff !== 0) return tierDiff;
      }
      return String(b.processedAt || b.queuedAt || '').localeCompare(String(a.processedAt || a.queuedAt || ''));
    })
    .slice(0, 800);

  const nowSec = Date.now() / 1000;
  const bTs: number[] = Array.isArray(botState?.broadcast_timestamps)
    ? botState.broadcast_timestamps.map((t: any) => Number(t)).filter((t: number) => nowSec - t < 86400)
    : [];
  const bTsLastHour = bTs.filter((t) => nowSec - t < 3600).sort((a, b) => a - b);
  const nextNotifTs = Number(botState?.next_notif_allowed_ts || 0);
  const nextNotifWaitSec = nextNotifTs > nowSec ? Math.ceil(nextNotifTs - nowSec) : 0;
  const hourlyWaitSec = bTsLastHour.length >= 15 ? Math.max(0, Math.ceil(bTsLastHour[0] + 3600 - nowSec)) : 0;
  const nextSendInSec = Math.max(nextNotifWaitSec, hourlyWaitSec);

  const groupRows = allMergedRows.filter((r) => r.targetType === 'group');
  const contactRows = allMergedRows.filter((r) => r.targetType !== 'group');
  const coveredViaGroupRows = allMergedRows.filter(
    (r) =>
      r.skipCategory === 'covered_by_group' ||
      (r.skipCategory !== 'all_members_covered' && Boolean(r.coveredByGroup))
  );
  const allMembersCoveredGroupsRows = allMergedRows.filter(
    (r) => r.skipCategory === 'all_members_covered'
  );

  return {
    summary: {
      total: allMergedRows.length,
      sent: allMergedRows.filter((r) => r.status === 'sent').length,
      pending: allMergedRows.filter((r) => r.status === 'queued').length,
      notSent: allMergedRows.filter((r) => r.status === 'not_sent').length,
      coveredViaGroupCount: coveredViaGroupRows.length,
      allMembersCoveredGroupsCount: allMembersCoveredGroupsRows.length,
      coveredMembersCount: Math.max(Number(campaign?.coveredMembersCount || 0), reachedViaGroupsCount),
      totalMembersCount,
      reachedMembersCount,
      unreachedMembersCount,
      reachedViaGroupsCount,
      reachedDirectCount,
      reachedPct,
      groupsTotal: groupRows.length,
      groupsSent: groupRows.filter((r) => r.status === 'sent').length,
      groupsPending: groupRows.filter((r) => r.status === 'queued').length,
      contactsTotal: contactRows.length,
      contactsSent: contactRows.filter((r) => r.status === 'sent').length,
      contactsPending: contactRows.filter((r) => r.status === 'queued').length,
      inboundPrioritizedSent: allMergedRows.filter((r) => r.status === 'sent' && r.inboundPrioritized).length,
      chattedFirstCount: allMergedRows.filter((r) => Number(r.priorityTier) === 2).length,
      savedCount: allMergedRows.filter((r) => Boolean(r.isSavedContact)).length,
      sentLastHour: bTsLastHour.length,
      sentToday: Math.max(bTs.length, sentTodayGroups + sentTodayContacts),
      sentTodayGroups,
      sentTodayContacts,
      hourlyCap: 15,
      dailyCap: 75,
      nextSendInSec,
    },
    campaign: campaign && typeof campaign === 'object' ? campaign : null,
    rows,
  };
}

function readJsonSafe<T>(filePath: string, fallback: T): T {
  try {
    if (fs.existsSync(filePath)) {
      return JSON.parse(fs.readFileSync(filePath, 'utf-8')) as T;
    }
  } catch {
    // ignore malformed json mid-write
  }
  return fallback;
}

function isPidRunning(pid: number): boolean {
  if (!pid || !Number.isFinite(pid)) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function resolvePythonCommand(): { cmd: string; prefixArgs: string[] } {
  const userProfile = process.env.USERPROFILE || 'C:\\Users\\USER';
  const localAppData = process.env.LOCALAPPDATA || path.join(userProfile, 'AppData', 'Local');
  const explicit = [
    process.env.PYTHON_EXECUTABLE || '',
    '/opt/wa-venv/bin/python',
    path.join(process.cwd(), '.venv-wa', 'bin', 'python'),
    path.join(localAppData, 'Programs', 'Python', 'Python314', 'python.exe'),
    path.join(localAppData, 'Programs', 'Python', 'Python313', 'python.exe'),
    path.join(localAppData, 'Programs', 'Python', 'Python312', 'python.exe'),
    path.join(localAppData, 'Programs', 'Python', 'Python311', 'python.exe'),
    'C:\\Python314\\python.exe',
    'C:\\Python312\\python.exe',
  ].filter(Boolean);

  for (const cand of explicit) {
    if (fs.existsSync(cand)) return { cmd: cand, prefixArgs: [] };
  }
  // Prefer Windows `py -3` launcher before bare `python` (which may trigger MS Store stub)
  if (process.platform === 'win32') {
    return { cmd: 'py', prefixArgs: ['-3'] };
  }
  return { cmd: 'python3', prefixArgs: [] };
}

function isAnyBotRunning(): boolean {
  try {
    const pidFileVal = fs.existsSync(BOT_PID_PATH) ? Number(fs.readFileSync(BOT_PID_PATH, 'utf-8').trim()) : 0;
    if (isPidRunning(pidFileVal)) return true;
    const statusVal = readJsonSafe<any>(QR_STATUS_PATH, {});
    if (isPidRunning(Number(statusVal?.pid || 0))) return true;
    if (process.platform !== 'win32') {
      const out = execFileSync('pgrep', ['-f', 'whatsapp_bot.whatsapp_qr_bot'], { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
      return out.length > 0;
    }
  } catch {
    // pgrep exits 1 when no process matches
  }
  return false;
}

function readBotLogTail(maxLines = 22): string[] {
  try {
    const logPath = path.join(DATA_DIR, 'whatsapp_bot.log');
    if (!fs.existsSync(logPath)) return [];
    const stat = fs.statSync(logPath);
    const readBytes = Math.min(stat.size, 16384);
    const fd = fs.openSync(logPath, 'r');
    const buf = Buffer.alloc(readBytes);
    fs.readSync(fd, buf, 0, readBytes, Math.max(0, stat.size - readBytes));
    fs.closeSync(fd);
    return buf
      .toString('utf-8')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(-maxLines);
  } catch {
    return [];
  }
}

function clearSessionLocks() {
  for (const lf of ['SingletonLock', 'SingletonCookie', 'SingletonSocket']) {
    const lockPath = path.join(SESSION_DIR, lf);
    try {
      if (fs.existsSync(lockPath)) fs.unlinkSync(lockPath);
    } catch {
      // ignore
    }
  }
}

function spawnWhatsappBotProcess(
  req: NextRequest,
  opts: { loginMode: string; pairingPhone: string; dataSyncMode: string },
) {
  clearSessionLocks();
  const pySpec = resolvePythonCommand();
  const urlPort = req.nextUrl.port && req.nextUrl.port !== '443' && req.nextUrl.port !== '80' ? req.nextUrl.port : '';
  const port = process.env.PORT || urlPort || '3000';
  const logPath = path.join(DATA_DIR, 'whatsapp_bot.log');
  const logFd = fs.openSync(logPath, 'a');
  const child = spawn(pySpec.cmd, [...pySpec.prefixArgs, '-m', 'whatsapp_bot.whatsapp_qr_bot'], {
    cwd: process.cwd(),
    detached: true,
    stdio: ['ignore', logFd, logFd],
    windowsHide: true,
    env: {
      ...process.env,
      WHATSAPP_HEADLESS: process.env.WHATSAPP_HEADLESS || '1',
      WHATSAPP_LOGIN_MODE: opts.loginMode || 'qr',
      WHATSAPP_PAIRING_PHONE: opts.pairingPhone || '',
      WHATSAPP_DATA_SYNC_MODE: opts.dataSyncMode || 'sync_all',
      LOCAL_APP_URL: process.env.LOCAL_APP_URL || `http://127.0.0.1:${port}`,
    },
  });
  fs.closeSync(logFd);
  child.unref();
  if (child.pid) {
    fs.writeFileSync(BOT_PID_PATH, String(child.pid), 'utf-8');
  }
}

function killBotIfRunning() {
  try {
    const statusVal = readJsonSafe<any>(QR_STATUS_PATH, {});
    const statusPid = Number(statusVal?.pid || 0);
    if (statusPid && isPidRunning(statusPid)) {
      try {
        process.kill(statusPid);
      } catch {
        // ignore
      }
    }
    if (fs.existsSync(BOT_PID_PATH)) {
      const pid = Number(fs.readFileSync(BOT_PID_PATH, 'utf-8').trim());
      if (pid && isPidRunning(pid)) {
        try {
          process.kill(pid);
        } catch {
          // ignore
        }
      }
      fs.unlinkSync(BOT_PID_PATH);
    }
    if (process.platform !== 'win32') {
      try {
        execFileSync('pkill', ['-9', '-f', 'whatsapp_bot.whatsapp_qr_bot'], { stdio: 'ignore' });
      } catch {
        // ignore when none running
      }
      try {
        execFileSync('pkill', ['-9', '-f', 'whatsapp_session'], { stdio: 'ignore' });
      } catch {
        // ignore when no orphaned chromium process
      }
    }
    clearSessionLocks();
  } catch {
    // ignore
  }
}

/**
 * STRICT PRIVATE ENDPOINT (`private is always true`):
 * Public users receive 401 Unauthorized.
 */
export async function GET(req: NextRequest) {
  if (!isAnyAuthenticated(req)) {
    return NextResponse.json(
      { error: 'Private Employee Access Only. Public access is strictly disabled.' },
      { status: 401 }
    );
  }

  const user = getAuthenticatedUser(req);
  const isVercel = process.env.VERCEL === '1';

  await connectToDatabase().catch(() => {});
  const [totalVectors, humanLearnedCount, recentVectors, syncedChats] = await Promise.all([
    WhatsappQaVector.countDocuments({}).catch(() => 0),
    WhatsappQaVector.countDocuments({ learnedFromHuman: true }).catch(() => 0),
    WhatsappQaVector.find({})
      .sort({ createdAt: -1 })
      .limit(20)
      .select('chatKey senderName phoneNumber messageType questionText replyText replySource confidenceScore wasRepliedByBot learnedFromHuman extractedMarkas extractedContainers extractedReceipts partyVerifiedMatch createdAt')
      .lean()
      .catch(() => []),
    WhatsappQaVector.find({ messageType: { $in: ['chat_history_sync', 'text', 'image', 'document', 'voice'] } })
      .sort({ createdAt: -1 })
      .limit(60)
      .select('chatKey senderName phoneNumber messageType questionText replyText extractedReceipts extractedContainers extractedMarkas partyVerifiedMatch createdAt')
      .lean()
      .catch(() => []),
  ]);

  if (isVercel) {
    return NextResponse.json({
      success: true,
      privateOnly: true,
      isVercel: true,
      user,
      status: 'local_only_redirect',
      detail: 'WhatsApp Web QR automation runs exclusively on your Local 24/7 Machine — blocked on Vercel.',
      botRunning: false,
      mlModeEnabled: true,
      confidenceThreshold: 0.72,
      passiveLearnEnabled: true,
      antiLeakFirewallAlwaysOn: true,
      qrImageDataUrl: null,
      events: [],
      pendingSilentChats: [],
      totalVectors,
      humanLearnedCount,
      recentVectors,
    });
  }

  fs.mkdirSync(DATA_DIR, { recursive: true });
  const cfg = readJsonSafe(BOT_CONFIG_PATH, {
    mlModeEnabled: true,
    confidenceThreshold: 0.50,
    passiveLearnEnabled: true,
    billingGroupName: 'bill',
    loginMode: 'qr',
    pairingPhone: '',
    dataSyncMode: 'sync_all',
  });
  const dataSyncMode = (cfg as any).dataSyncMode === 'no_copy' ? 'no_copy' : 'sync_all';
  const syncedProfiles = await (async () => {
    try {
      const [{ isPostgresEnabled }, { getPgCollection }] = await Promise.all([
        import('@/lib/postgres'),
        import('@/lib/pgModelAdapter'),
      ]);
      if (!isPostgresEnabled()) return [];
      const col = getPgCollection('whatsapp_chat_profiles');
      return await col
        .find({})
        .sort({ lastInteractionAt: -1 })
        .limit(25)
        .toArray();
    } catch {
      return [];
    }
  })();
  const notifQueue = readJsonSafe<any[]>(NOTIFICATION_QUEUE_PATH, []);
  const broadcastLogs = readJsonSafe<any[]>(BROADCAST_LOG_PATH, []);
  const botState = readJsonSafe<any>(BOT_STATE_PATH, {});
  const broadcastCampaign = readJsonSafe<any>(BROADCAST_CAMPAIGN_PATH, null);
  const qrStatus = readJsonSafe<any>(QR_STATUS_PATH, {
    status: 'stopped',
    detail: 'Click Load / Start WhatsApp QR to launch local Chromium session.',
    pairingCode: '',
    loginMode: (cfg as any).loginMode || 'qr',
    events: [],
    pendingSilentChats: [],
    updatedAt: null,
    pid: 0,
  });
  const ownerPhoneDigits = getConnectedOwnerPhoneDigits(botState, qrStatus);
  const pendingBroadcastCount = Array.isArray(notifQueue)
    ? notifQueue.filter((j) => j?.kind === 'PUBLIC_BROADCAST').length
    : 0;
  const broadcastTargets = await collectAllWhatsappBroadcastTargets(ownerPhoneDigits).catch(() => ({
    groups: [] as BroadcastContactItem[],
    contacts: [] as BroadcastContactItem[],
    all: [] as BroadcastContactItem[],
  }));
  const broadcastStats = buildBroadcastStatsPayload(notifQueue, broadcastLogs, botState, broadcastCampaign);

  let pid = Number(qrStatus.pid || 0);
  if (!pid && fs.existsSync(BOT_PID_PATH)) {
    pid = Number(fs.readFileSync(BOT_PID_PATH, 'utf-8').trim()) || 0;
  }
  const botRunning = isPidRunning(pid) || isAnyBotRunning();

  let effectiveStatus = qrStatus.status || 'stopped';
  if (
    !botRunning &&
    (effectiveStatus === 'connected' ||
      effectiveStatus === 'syncing' ||
      effectiveStatus === 'qr_ready' ||
      effectiveStatus === 'pairing_ready' ||
      effectiveStatus === 'loading')
  ) {
    effectiveStatus = 'stopped';
  }

  let qrImageDataUrl: string | null = null;
  if (botRunning && effectiveStatus === 'qr_ready' && fs.existsSync(QR_IMAGE_PATH)) {
    try {
      const buf = fs.readFileSync(QR_IMAGE_PATH);
      if (buf.length > 200) {
        qrImageDataUrl = `data:image/png;base64,${buf.toString('base64')}`;
      }
    } catch {
      qrImageDataUrl = null;
    }
  }

  const botLogTail = readBotLogTail(22);

  return NextResponse.json({
    success: true,
    privateOnly: true,
    isVercel: false,
    user,
    status: effectiveStatus,
    detail: qrStatus.detail || '',
    pairingCode: botRunning && effectiveStatus === 'pairing_ready' ? qrStatus.pairingCode || '' : '',
    loginMode: (cfg as any).loginMode || qrStatus.loginMode || 'qr',
    pairingPhone: (cfg as any).pairingPhone || '',
    accountOwnerPhone: qrStatus.accountOwnerPhone || botState?.account_owner_phone || '',
    accountOwnerName: qrStatus.accountOwnerName || botState?.account_owner_name || '',
    connectedAt: qrStatus.connectedAt || botState?.connected_at || '',
    syncProgress: qrStatus.syncProgress || '',
    pageHint: qrStatus.pageHint || '',
    dataSyncMode,
    updatedAt: qrStatus.updatedAt || null,
    botRunning,
    botLogTail,
    mlModeEnabled: Boolean(cfg.mlModeEnabled),
    confidenceThreshold: Number(cfg.confidenceThreshold ?? 0.50),
    passiveLearnEnabled: Boolean(cfg.passiveLearnEnabled ?? true),
    billingGroupName: String((cfg as any).billingGroupName ?? 'bill'),
    antiLeakFirewallAlwaysOn: true,
    antiBanHumanBehaviorActive: true,
    pendingNotificationCount: Array.isArray(notifQueue) ? notifQueue.length : 0,
    pendingBroadcastCount,
    broadcastGroupsCount: broadcastTargets.groups.length,
    broadcastContactsCount: broadcastTargets.contacts.length,
    broadcastTotalTargetsCount: broadcastTargets.all.length,
    broadcastCampaign,
    broadcastStats,
    qrImageDataUrl,
    events: Array.isArray(qrStatus.events) ? qrStatus.events : [],
    pendingSilentChats: Array.isArray(qrStatus.pendingSilentChats) ? qrStatus.pendingSilentChats : [],
    totalVectors,
    humanLearnedCount,
    recentVectors,
    syncedChats: dataSyncMode === 'sync_all' ? syncedChats : [],
    syncedProfiles,
  });
}

export async function POST(req: NextRequest) {
  if (!isAnyAuthenticated(req)) {
    return NextResponse.json(
      { error: 'Private Employee Access Only. Public access is strictly disabled.' },
      { status: 401 }
    );
  }

  try {
    const body = await req.json();
    const action = String(body?.action || '');

    if (action === 'test_query') {
      await connectToDatabase().catch(() => {});
      const messageText = String(body?.messageText || '').trim();
      const senderPhone = String(body?.senderPhone || '').trim();
      const res = await analyzeAndRespondWhatsappQuery({
        chatKey: senderPhone || 'employee_sandbox_test',
        senderName: getAuthenticatedUser(req).username,
        senderPhone,
        messageText,
        dryRun: true,
      });
      return NextResponse.json({ success: true, testResult: res });
    }

    if (process.env.VERCEL === '1') {
      return NextResponse.json(
        { error: 'WhatsApp browser & daemon control only runs on your local machine (never Vercel).' },
        { status: 403 }
      );
    }

    fs.mkdirSync(DATA_DIR, { recursive: true });

    if (action === 'get_broadcast_numbers') {
      const botState = readJsonSafe<any>(BOT_STATE_PATH, {});
      const qrStatus = readJsonSafe<any>(QR_STATUS_PATH, {});
      const ownerPhoneDigits = getConnectedOwnerPhoneDigits(botState, qrStatus);
      const targets = await collectAllWhatsappBroadcastTargets(ownerPhoneDigits);
      return NextResponse.json({
        success: true,
        total: targets.all.length,
        groupsCount: targets.groups.length,
        contactsCount: targets.contacts.length,
        ownerPhone: ownerPhoneDigits,
        groups: targets.groups,
        contacts: targets.contacts,
        all: targets.all,
      });
    }

    if (action === 'clear_broadcast_queue' || action === 'revoke_broadcast_campaign') {
      const queue = readJsonSafe<any[]>(NOTIFICATION_QUEUE_PATH, []);
      const cleared = queue.filter((j) => j?.kind === 'PUBLIC_BROADCAST');
      const kept = queue.filter((j) => j?.kind !== 'PUBLIC_BROADCAST');
      writeJsonAtomic(NOTIFICATION_QUEUE_PATH, kept);
      const logs = readJsonSafe<any[]>(BROADCAST_LOG_PATH, []);
      const clearedIds = new Set(cleared.map((j) => String(j.jobId || '')));
      const nowIso = new Date().toISOString();
      const updatedLogs = logs.map((row) =>
        row?.status === 'queued' && (clearedIds.size === 0 || clearedIds.has(String(row.jobId || '')))
          ? { ...row, status: 'not_sent', reason: 'Campaign revoked by operator', processedAt: nowIso }
          : row
      );
      writeJsonAtomic(BROADCAST_LOG_PATH, updatedLogs);
      const prevCamp = readJsonSafe<any>(BROADCAST_CAMPAIGN_PATH, null);
      if (prevCamp && typeof prevCamp === 'object') {
        writeJsonAtomic(BROADCAST_CAMPAIGN_PATH, {
          ...prevCamp,
          status: 'revoked',
          revokedAt: nowIso,
          revokedBy: getAuthenticatedUser(req).username,
        });
      }
      return NextResponse.json({ success: true, revoked: true, clearedCount: cleared.length, remainingCount: kept.length });
    }

    if (action === 'clear_broadcast_log') {
      writeJsonAtomic(BROADCAST_LOG_PATH, []);
      const prevCamp = readJsonSafe<any>(BROADCAST_CAMPAIGN_PATH, null);
      const queue = readJsonSafe<any[]>(NOTIFICATION_QUEUE_PATH, []);
      const hasPending = queue.some((j) => j?.kind === 'PUBLIC_BROADCAST');
      if (prevCamp && !hasPending) {
        writeJsonAtomic(BROADCAST_CAMPAIGN_PATH, {
          ...prevCamp,
          status: prevCamp.status === 'active' ? 'completed' : prevCamp.status,
          completedAt: prevCamp.completedAt || new Date().toISOString(),
        });
      }
      return NextResponse.json({ success: true });
    }

    if (action === 'send_public_broadcast') {
      const messageText = String(body?.messageText || '').trim();
      if (!messageText) {
        return NextResponse.json({ error: 'Bulk message text is required.' }, { status: 400 });
      }
      const botState = readJsonSafe<any>(BOT_STATE_PATH, {});
      const qrStatus = readJsonSafe<any>(QR_STATUS_PATH, {});
      const ownerPhoneDigits = getConnectedOwnerPhoneDigits(botState, qrStatus);
      const ownerLast10 = ownerPhoneDigits.length >= 10 ? ownerPhoneDigits.slice(-10) : '';
      const targets = await collectAllWhatsappBroadcastTargets(ownerPhoneDigits);
      const customRaw = String(body?.customNumbers || '');
      const includeGroups = body?.includeGroups !== false;
      const includeContacts = body?.includeContacts !== false;
      const prioritizeInboundReplies = body?.prioritizeInboundReplies !== false;
      const skipGroupMembers = body?.skipGroupMembers !== false;
      const useExplicitSelection = Boolean(body?.useSelection);

      const selectedGroupKeys = new Set<string>(
        Array.isArray(body?.selectedGroupKeys) ? body.selectedGroupKeys.map((k: any) => String(k).trim()) : []
      );
      const selectedPhones10 = new Set<string>(
        Array.isArray(body?.selectedPhones)
          ? body.selectedPhones
              .map((p: any) => normalizeBroadcastPhone(String(p)))
              .filter(Boolean)
              .map((p: string) => p.slice(-10))
          : []
      );

      const selectedList: BroadcastContactItem[] = [];
      const seenTargetKeys = new Set<string>();

      if (includeGroups) {
        for (const g of targets.groups) {
          if (useExplicitSelection && !selectedGroupKeys.has(g.targetKey) && !selectedGroupKeys.has(g.chatKey)) {
            continue;
          }
          const gk = normalizeGroupDedupeKey(g.groupJid || g.chatKey);
          if (!seenTargetKeys.has(`grp:${gk}`)) {
            seenTargetKeys.add(`grp:${gk}`);
            selectedList.push(g);
          }
        }
      }

      if (includeContacts) {
        if (useExplicitSelection) {
          for (const sp10 of selectedPhones10) {
            if (ownerLast10 && sp10 === ownerLast10) continue;
            if (seenTargetKeys.has(`num:${sp10}`)) continue;
            const found = targets.contacts.find((c) => c.phone.slice(-10) === sp10);
            if (found) {
              seenTargetKeys.add(`num:${sp10}`);
              selectedList.push(found);
            }
          }
        } else if (selectedPhones10.size > 0) {
          for (const sp10 of selectedPhones10) {
            if (ownerLast10 && sp10 === ownerLast10) continue;
            if (seenTargetKeys.has(`num:${sp10}`)) continue;
            const found = targets.contacts.find((c) => c.phone.slice(-10) === sp10);
            selectedList.push(
              found || {
                targetKey: `num:${sp10}`,
                targetType: 'contact',
                phone: `91${sp10}`,
                chatKey: `91${sp10}`,
                name: `+91 ${sp10}`,
                source: 'selected',
                hasIncomingText: false,
                isSavedContact: false,
                priorityTier: 4,
                priorityLabel: 'DB / Other',
              }
            );
            seenTargetKeys.add(`num:${sp10}`);
          }
        } else {
          for (const c of targets.contacts) {
            const p10 = c.phone.slice(-10);
            if (ownerLast10 && p10 === ownerLast10) continue;
            if (!seenTargetKeys.has(`num:${p10}`)) {
              seenTargetKeys.add(`num:${p10}`);
              selectedList.push(c);
            }
          }
        }
      }

      for (const tok of customRaw.split(/[\s,;\n]+/)) {
        const p = normalizeBroadcastPhone(tok);
        const p10 = p ? p.slice(-10) : '';
        if (p && p10 && (!ownerLast10 || p10 !== ownerLast10) && !seenTargetKeys.has(`num:${p10}`)) {
          seenTargetKeys.add(`num:${p10}`);
          selectedList.push({
            targetKey: `num:${p10}`,
            targetType: 'contact',
            phone: p,
            chatKey: p,
            name: `+${p}`,
            source: 'custom',
            hasIncomingText: false,
            isSavedContact: false,
            priorityTier: 4,
            priorityLabel: 'Custom Number',
          });
        }
      }

      if (selectedList.length === 0) {
        return NextResponse.json({ error: 'Kam se kam 1 group ya mobile number select karein.' }, { status: 400 });
      }

      // ML Set-Cover & Zero-Omission Model:
      // Stage 1 = WhatsApp Groups ranked by maximum unreached-member gain (superset {A,B,C} before subset {A,B})
      // Stage 2 = Individual Numbers (Tier 2 Chatted -> Tier 3 Saved -> Tier 4 DB/Custom) preserved as safety fallback
      const selectedGroupsOnly = selectedList.filter((x) => x.targetType === 'group');
      const selectedContactsOnly = selectedList.filter((x) => x.targetType !== 'group');
      const coveragePlan: BroadcastCoveragePlan<BroadcastContactItem, BroadcastContactItem> =
        optimizeBroadcastCoveragePlan({
          groups: selectedGroupsOnly,
          contacts: selectedContactsOnly,
          skipGroupMembers,
        });
      const groupRankMap = new Map<string, { coverRank: number; expectedNewMembers: number }>();
      for (const rg of coveragePlan.orderedGroups) {
        groupRankMap.set(rg.group.targetKey, {
          coverRank: rg.coverRank,
          expectedNewMembers: rg.newMembersCovered,
        });
      }
      const sortedRecipients: BroadcastContactItem[] = [
        ...coveragePlan.orderedGroups.map((rg) => rg.group),
        ...coveragePlan.orderedContacts,
      ];

      // Replace any stale previous broadcast queue cleanly when starting a new campaign
      const existingQueue = readJsonSafe<any[]>(NOTIFICATION_QUEUE_PATH, []).filter(
        (j) => j?.kind !== 'PUBLIC_BROADCAST'
      );
      const existingLogs = readJsonSafe<any[]>(BROADCAST_LOG_PATH, []);
      const nowSec = Math.floor(Date.now() / 1000);
      const nowIso = new Date().toISOString();
      const campaignId = `camp_${nowSec}`;
      let queuedCount = 0;
      let groupsQueued = 0;
      let contactsQueued = 0;
      let offsetSec = 0;
      const queuedBy = getAuthenticatedUser(req).username;
      const rawLangMode = String(body?.languageMode || 'auto_mix').trim().toLowerCase();
      const languageMode: BroadcastLanguageMode =
        rawLangMode === 'hindi' ||
        rawLangMode === 'hinglish' ||
        rawLangMode === 'casual_english' ||
        rawLangMode === 'proper_english' ||
        rawLangMode === 'chinese' ||
        rawLangMode === 'tamil' ||
        rawLangMode === 'punjabi'
          ? rawLangMode
          : 'auto_mix';

      const newCampaignLogs: any[] = [];
      for (const item of sortedRecipients) {
        const isGroup = item.targetType === 'group';
        const rankInfo = isGroup ? groupRankMap.get(item.targetKey) : undefined;
        const safeIdSlug = isGroup
          ? `grp_${queuedCount}`
          : `num_${item.phone.slice(-10)}`;
        const jobId = `bc_${nowSec}_${queuedCount}_${safeIdSlug}`;
        const personalized = personalizeBroadcastWithStyle(
          messageText,
          {
            name: item.name,
            phone: item.phone,
            contactRefPhone: ownerPhoneDigits,
            chatKey: item.chatKey,
            isGroup,
            hasIncomingText: item.hasIncomingText,
            isSavedContact: item.isSavedContact,
            preferredLang: item.preferredLang,
          },
          queuedCount,
          languageMode
        );
        const job = {
          jobId,
          campaignId,
          kind: 'PUBLIC_BROADCAST',
          source: 'PUBLIC_BROADCAST_1BY1',
          targetType: item.targetType,
          isGroup,
          allowGroupBroadcast: isGroup,
          groupJid: item.groupJid || '',
          memberPhones10: isGroup ? (item.memberPhones10 || []) : undefined,
          unresolvedCount: isGroup ? Number(item.unresolvedCount || 0) : undefined,
          coverRank: rankInfo?.coverRank ?? null,
          expectedNewMembers: rankInfo?.expectedNewMembers ?? null,
          partyVerified100Pct: true,
          chatKey: item.chatKey,
          phone: item.phone,
          contactRefPhone: ownerPhoneDigits,
          usesOwnerContactRef: true,
          name: item.name,
          priorityTier: item.priorityTier,
          priorityLabel: item.priorityLabel,
          hasIncomingText: item.hasIncomingText,
          isSavedContact: item.isSavedContact,
          preferredLang: item.preferredLang || '',
          languageMode,
          languageStyle: personalized.languageStyle,
          templateText: messageText,
          messageText: personalized.messageText,
          wasPersonalized: true,
          notBeforeTs: nowSec,
          retries: 0,
          queuedBy,
          queuedAt: nowIso,
        };
        existingQueue.push(job);
        newCampaignLogs.push({
          jobId,
          campaignId,
          targetType: item.targetType,
          name: item.name,
          phone: item.phone,
          groupJid: item.groupJid || '',
          chatKey: item.chatKey,
          priorityTier: item.priorityTier,
          priorityLabel: item.priorityLabel,
          languageStyle: personalized.languageStyle,
          hasIncomingText: item.hasIncomingText,
          isSavedContact: item.isSavedContact,
          messagePreview: personalized.messageText.slice(0, 140),
          status: 'queued',
          sentOrder: null,
          inboundPrioritized: false,
          reason: isGroup ? 'Queued (Stage 1: Group)' : 'Queued (Stage 2: Number)',
          queuedAt: nowIso,
          processedAt: null,
        });
        queuedCount++;
        if (isGroup) groupsQueued++;
        else contactsQueued++;
      }

      // Mark any leftover queued rows from older campaigns as replaced
      const prevLogsMarked = existingLogs
        .map((row) =>
          row?.status === 'queued'
            ? { ...row, status: 'not_sent', reason: 'Replaced by new campaign', processedAt: nowIso }
            : row
        )
        .slice(0, 400);

      writeJsonAtomic(NOTIFICATION_QUEUE_PATH, existingQueue);
      writeJsonAtomic(BROADCAST_LOG_PATH, [...newCampaignLogs, ...prevLogsMarked].slice(0, 1500));
      writeJsonAtomic(BROADCAST_CAMPAIGN_PATH, {
        campaignId,
        status: 'active',
        templateText: messageText,
        languageMode,
        contactRefPhone: ownerPhoneDigits,
        includeGroups,
        includeContacts,
        prioritizeInboundReplies,
        skipGroupMembers,
        coveredMembersCount: 0,
        optimizationPlan: coveragePlan.stats,
        totalQueued: queuedCount,
        groupsTotal: groupsQueued,
        contactsTotal: contactsQueued,
        createdBy: queuedBy,
        createdAt: nowIso,
        revokedAt: null,
        completedAt: null,
      });

      return NextResponse.json({
        success: true,
        campaignId,
        queuedCount,
        groupsQueued,
        contactsQueued,
        optimizationPlan: coveragePlan.stats,
        totalRecipients: sortedRecipients.length,
        totalQueueLength: existingQueue.length,
        botRunning: isAnyBotRunning(),
      });
    }

    if (action === 'upgrade_active_campaign_with_optimizer') {
      const queueAll = readJsonSafe<any[]>(NOTIFICATION_QUEUE_PATH, []);
      const pendingBc = queueAll.filter((j) => j?.kind === 'PUBLIC_BROADCAST');
      if (pendingBc.length === 0) {
        return NextResponse.json({ error: 'Koi active pending broadcast campaign nahi mila.' }, { status: 400 });
      }
      const otherQueue = queueAll.filter((j) => j?.kind !== 'PUBLIC_BROADCAST');
      const botState = readJsonSafe<any>(BOT_STATE_PATH, {});
      const qrStatus = readJsonSafe<any>(QR_STATUS_PATH, {});
      const prevCamp = readJsonSafe<any>(BROADCAST_CAMPAIGN_PATH, null);
      const existingLogs = readJsonSafe<any[]>(BROADCAST_LOG_PATH, []);
      const ownerPhoneDigits = getConnectedOwnerPhoneDigits(botState, qrStatus);
      const ownerLast10 = ownerPhoneDigits.length >= 10 ? ownerPhoneDigits.slice(-10) : '';
      const nowSec = Math.floor(Date.now() / 1000);
      const nowIso = new Date().toISOString();
      const campaignId = String(
        prevCamp?.campaignId || pendingBc.find((j) => j?.campaignId)?.campaignId || `camp_opt_${nowSec}`
      );
      const messageText = String(
        body?.templateText ||
          prevCamp?.templateText ||
          pendingBc.find((j) => j?.templateText)?.templateText ||
          pendingBc[0]?.messageText ||
          ''
      ).trim();
      if (!messageText) {
        return NextResponse.json({ error: 'Active queue mein message template nahi mila.' }, { status: 400 });
      }

      // Preserve every already-sent & already-skipped target from logs so zero duplicates happen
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

      const targets = await collectAllWhatsappBroadcastTargets(ownerPhoneDigits);
      const contactByP10 = new Map<string, BroadcastContactItem>();
      for (const c of targets.contacts) contactByP10.set(c.phone.slice(-10), c);
      const groupByKey = new Map<string, BroadcastContactItem>();
      for (const g of targets.groups) {
        groupByKey.set(g.targetKey, g);
        if (g.groupJid) groupByKey.set(g.groupJid.toLowerCase(), g);
        groupByKey.set(normalizeGroupDedupeKey(g.name), g);
      }

      // Include all discovered Groups + all pending unreached Individuals from the running campaign
      const includeGroups = body?.includeGroups !== false;
      const groupsToUse: BroadcastContactItem[] = includeGroups ? [...targets.groups] : [];
      const remainingContacts: BroadcastContactItem[] = [];
      const seenNum10 = new Set<string>();
      for (const jb of pendingBc) {
        const isGrp = jb?.targetType === 'group' || Boolean(jb?.isGroup);
        if (isGrp) {
          const k = normalizeGroupDedupeKey(jb?.groupJid || jb?.name || jb?.chatKey || '');
          if (k && !groupByKey.has(k)) {
            groupsToUse.push({
              targetKey: `grp:${jb?.groupJid || jb?.chatKey}`,
              targetType: 'group',
              phone: '',
              groupJid: String(jb?.groupJid || ''),
              chatKey: String(jb?.chatKey || jb?.name || ''),
              name: String(jb?.name || jb?.chatKey || ''),
              source: String(jb?.source || 'active_queue'),
              hasIncomingText: Boolean(jb?.hasIncomingText),
              isSavedContact: true,
              preferredLang: String(jb?.preferredLang || ''),
              priorityTier: 1,
              priorityLabel: 'Group Chat (1st)',
            });
          }
          continue;
        }
        const rawP = normalizeBroadcastPhone(String(jb?.phone || jb?.verifiedPhone || ''));
        const p10 = rawP.slice(-10);
        if (!p10 || (ownerLast10 && p10 === ownerLast10) || alreadySentPhones10.has(p10) || seenNum10.has(p10)) {
          continue;
        }
        seenNum10.add(p10);
        const enriched = contactByP10.get(p10);
        remainingContacts.push(
          enriched || {
            targetKey: `num:${p10}`,
            targetType: 'contact',
            phone: rawP,
            chatKey: String(jb?.chatKey || jb?.name || rawP),
            name: String(jb?.name || jb?.chatKey || `+${rawP}`),
            source: String(jb?.source || 'active_queue'),
            hasIncomingText: Boolean(jb?.hasIncomingText),
            isSavedContact: Boolean(jb?.isSavedContact),
            preferredLang: String(jb?.preferredLang || ''),
            priorityTier: (Number(jb?.priorityTier) >= 2 && Number(jb?.priorityTier) <= 4
              ? Number(jb.priorityTier)
              : 3) as 2 | 3 | 4,
            priorityLabel: String(jb?.priorityLabel || 'Active Campaign Contact'),
          }
        );
      }

      const coveragePlan: BroadcastCoveragePlan<BroadcastContactItem, BroadcastContactItem> =
        optimizeBroadcastCoveragePlan({
          groups: groupsToUse,
          contacts: remainingContacts,
          alreadyCoveredPhones10: alreadySentPhones10,
          skipGroupMembers: true,
        });
      const rankedSorted: BroadcastContactItem[] = [
        ...coveragePlan.orderedGroups.map((rg) => rg.group),
        ...coveragePlan.orderedContacts,
      ];
      const rankMap = new Map<string, { coverRank: number; expectedNewMembers: number }>();
      for (const rg of coveragePlan.orderedGroups) {
        rankMap.set(rg.group.targetKey, { coverRank: rg.coverRank, expectedNewMembers: rg.newMembersCovered });
      }

      const rawLangMode = String(prevCamp?.languageMode || body?.languageMode || 'auto_mix').trim().toLowerCase();
      const languageMode: BroadcastLanguageMode =
        rawLangMode === 'hindi' ||
        rawLangMode === 'hinglish' ||
        rawLangMode === 'casual_english' ||
        rawLangMode === 'proper_english'
          ? rawLangMode
          : 'auto_mix';

      const newQueuedJobs: any[] = [];
      const newQueuedLogs: any[] = [];
      let qIdx = 0;
      let grpCount = 0;
      let cntCount = 0;
      for (const item of rankedSorted) {
        const isGroup = item.targetType === 'group';
        const rankInfo = isGroup ? rankMap.get(item.targetKey) : undefined;
        const jobId = `bc_${nowSec}_${qIdx}_${isGroup ? `grp_${qIdx}` : `num_${item.phone.slice(-10)}`}`;
        const personalized = personalizeBroadcastWithStyle(
          messageText,
          {
            name: item.name,
            phone: item.phone,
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
          groupJid: item.groupJid || '',
          memberPhones10: isGroup ? (item.memberPhones10 || []) : undefined,
          unresolvedCount: isGroup ? Number(item.unresolvedCount || 0) : undefined,
          coverRank: rankInfo?.coverRank ?? null,
          expectedNewMembers: rankInfo?.expectedNewMembers ?? null,
          partyVerified100Pct: true,
          chatKey: item.chatKey,
          phone: item.phone,
          contactRefPhone: ownerPhoneDigits,
          usesOwnerContactRef: true,
          name: item.name,
          priorityTier: item.priorityTier,
          priorityLabel: item.priorityLabel,
          hasIncomingText: item.hasIncomingText,
          isSavedContact: item.isSavedContact,
          preferredLang: item.preferredLang || '',
          languageMode,
          languageStyle: personalized.languageStyle,
          templateText: messageText,
          messageText: personalized.messageText,
          wasPersonalized: true,
          notBeforeTs: nowSec,
          retries: 0,
          queuedBy: getAuthenticatedUser(req).username,
          queuedAt: nowIso,
        });
        newQueuedLogs.push({
          jobId,
          campaignId,
          targetType: item.targetType,
          name: item.name,
          phone: item.phone,
          groupJid: item.groupJid || '',
          chatKey: item.chatKey,
          priorityTier: item.priorityTier,
          priorityLabel: item.priorityLabel,
          languageStyle: personalized.languageStyle,
          hasIncomingText: item.hasIncomingText,
          isSavedContact: item.isSavedContact,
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
      ].slice(0, 1500);
      botState.broadcast_campaign_sent_phones = {
        ...(botState.broadcast_campaign_sent_phones || {}),
        [campaignId]: sentPhoneMeta,
      };
      botState.broadcast_campaign_handled = {
        ...(botState.broadcast_campaign_handled || {}),
        [campaignId]: handledMap,
      };
      writeJsonAtomic(BOT_STATE_PATH, botState);
      writeJsonAtomic(NOTIFICATION_QUEUE_PATH, [...otherQueue, ...newQueuedJobs]);
      writeJsonAtomic(BROADCAST_LOG_PATH, finalLogs);
      writeJsonAtomic(BROADCAST_CAMPAIGN_PATH, {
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
        createdBy: prevCamp?.createdBy || getAuthenticatedUser(req).username,
        createdAt: prevCamp?.createdAt || nowIso,
        upgradedAt: nowIso,
        revokedAt: null,
        completedAt: null,
      });

      return NextResponse.json({
        success: true,
        upgraded: true,
        campaignId,
        preservedAlreadySent: alreadySentPhones10.size,
        groupsQueued: grpCount,
        contactsQueued: cntCount,
        optimizationPlan: coveragePlan.stats,
      });
    }

    if (action === 'set_config') {
      const prev = readJsonSafe<any>(BOT_CONFIG_PATH, {
        mlModeEnabled: true,
        confidenceThreshold: 0.50,
        passiveLearnEnabled: true,
        billingGroupName: 'bill',
        loginMode: 'qr',
        pairingPhone: '',
        dataSyncMode: 'sync_all',
      });
      const nextDataSyncMode =
        body.dataSyncMode === 'no_copy'
          ? 'no_copy'
          : body.dataSyncMode === 'sync_all'
          ? 'sync_all'
          : prev.dataSyncMode === 'no_copy'
          ? 'no_copy'
          : 'sync_all';
      const next = {
        mlModeEnabled: body.mlModeEnabled !== undefined ? Boolean(body.mlModeEnabled) : prev.mlModeEnabled,
        confidenceThreshold:
          body.confidenceThreshold !== undefined
            ? Math.min(0.95, Math.max(0.50, Number(body.confidenceThreshold)))
            : prev.confidenceThreshold,
        passiveLearnEnabled:
          body.passiveLearnEnabled !== undefined ? Boolean(body.passiveLearnEnabled) : prev.passiveLearnEnabled,
        billingGroupName:
          body.billingGroupName !== undefined ? String(body.billingGroupName).trim() : (prev as any).billingGroupName || 'bill',
        loginMode: body.loginMode === 'pairing' ? 'pairing' : body.loginMode === 'qr' ? 'qr' : prev.loginMode || 'qr',
        pairingPhone: body.pairingPhone !== undefined ? String(body.pairingPhone).trim() : prev.pairingPhone || '',
        dataSyncMode: nextDataSyncMode,
      };
      fs.writeFileSync(BOT_CONFIG_PATH, JSON.stringify(next, null, 2), 'utf-8');
      return NextResponse.json({ success: true, config: next });
    }

    if (action === 'trigger_full_sync') {
      const prev = readJsonSafe<any>(BOT_CONFIG_PATH, {
        mlModeEnabled: true,
        confidenceThreshold: 0.50,
        passiveLearnEnabled: true,
        billingGroupName: 'bill',
        loginMode: 'qr',
        pairingPhone: '',
        dataSyncMode: 'sync_all',
      });
      const nextCfg = { ...prev, dataSyncMode: 'sync_all' };
      fs.writeFileSync(BOT_CONFIG_PATH, JSON.stringify(nextCfg, null, 2), 'utf-8');
      const statePath = path.join(DATA_DIR, 'whatsapp_bot_state.json');
      const botState = readJsonSafe<any>(statePath, {});
      botState.sync_cursor = 0;
      botState.initial_history_synced = false;
      fs.writeFileSync(statePath, JSON.stringify(botState, null, 2), 'utf-8');
      return NextResponse.json({ success: true, dataSyncMode: 'sync_all', resetSyncCursor: true });
    }

    if (action === 'purge_old_history') {
      const user = getAuthenticatedUser(req);
      if (user.role !== 'developer' && user.role !== 'admin') {
        return NextResponse.json(
          { error: 'Developer or Admin role required to purge legacy WhatsApp history.' },
          { status: 403 },
        );
      }
      const wasRunning = isAnyBotRunning();
      const shouldRestart = body?.restartBot !== false && (wasRunning || body?.clearSession === true);
      if (shouldRestart) {
        killBotIfRunning();
        await new Promise((r) => setTimeout(r, 900));
      }

      await connectToDatabase().catch(() => {});
      const [{ isPostgresEnabled }, { getPgCollection }, { purgeWhatsappDiskMediaAndCaches }] = await Promise.all([
        import('@/lib/postgres'),
        import('@/lib/pgModelAdapter'),
        import('@/lib/whatsappMediaCleanup'),
      ]);
      const diskPurge = purgeWhatsappDiskMediaAndCaches({ rawTarget: '__ALL__', dataDir: DATA_DIR });
      const vecDel = await WhatsappQaVector.deleteMany({ chatKey: { $ne: 'employee_sandbox_test' } }).catch(() => ({ deletedCount: 0 }));
      let profDelCount = 0;
      if (isPostgresEnabled()) {
        const resProf = await getPgCollection('whatsapp_chat_profiles').deleteMany({}).catch(() => ({ deletedCount: 0 }));
        profDelCount = Number((resProf as any)?.deletedCount || 0);
      } else {
        try {
          const mongoose = (await import('mongoose')).default;
          const mCol = mongoose.connection?.db?.collection('whatsapp_chat_profiles');
          if (mCol) {
            const resM = await mCol.deleteMany({}).catch(() => ({ deletedCount: 0 }));
            profDelCount = Number((resM as any)?.deletedCount || 0);
          }
        } catch {
          // non-fatal
        }
      }
      // Clear trained ML vector stats ONLY (NEVER touch featureWeights.whatsappFullAccessRegistry!)
      try {
        const LoadingPlanModelState = (await import('@/models/LoadingPlanModelState')).default;
        const msDoc: any = await LoadingPlanModelState.findOne({ modelKey: 'primary_loading_plan_model' });
        if (msDoc?.featureWeights?.whatsappVectorMlState) {
          delete msDoc.featureWeights.whatsappVectorMlState;
          msDoc.markModified('featureWeights');
          await msDoc.save();
        }
      } catch {
        // non-fatal
      }
      if (body?.clearSession === true && fs.existsSync(SESSION_DIR)) {
        fs.rmSync(SESSION_DIR, { recursive: true, force: true });
      }
      if (fs.existsSync(QR_IMAGE_PATH)) {
        try {
          fs.unlinkSync(QR_IMAGE_PATH);
        } catch {
          // ignore
        }
      }

      const prevCfg = readJsonSafe<any>(BOT_CONFIG_PATH, {
        mlModeEnabled: true,
        confidenceThreshold: 0.50,
        passiveLearnEnabled: true,
        billingGroupName: 'bill',
        loginMode: 'qr',
        pairingPhone: '',
        dataSyncMode: 'sync_all',
      });
      const nextCfg = { ...prevCfg, dataSyncMode: 'sync_all' };
      fs.writeFileSync(BOT_CONFIG_PATH, JSON.stringify(nextCfg, null, 2), 'utf-8');

      if (shouldRestart && !isAnyBotRunning()) {
        spawnWhatsappBotProcess(req, {
          loginMode: nextCfg.loginMode || 'qr',
          pairingPhone: nextCfg.pairingPhone || '',
          dataSyncMode: 'sync_all',
        });
      }

      return NextResponse.json({
        success: true,
        vipNumbersPreserved: true,
        browserSessionCleared: Boolean(body?.clearSession === true),
        deletedVectors: Number((vecDel as any)?.deletedCount || 0),
        deletedProfiles: profDelCount,
        deletedKnownChats: diskPurge.deletedKnownChats,
        deletedMediaFiles: diskPurge.deletedMediaFiles,
        dataSyncMode: 'sync_all',
      });
    }

    if (action === 'clear_synced_data') {
      const user = getAuthenticatedUser(req);
      if (user.role !== 'developer') {
        return NextResponse.json(
          { error: 'Only Developer Tab users (role=developer) can delete synced WhatsApp data.' },
          { status: 403 },
        );
      }
      await connectToDatabase().catch(() => {});
      const [{ isPostgresEnabled }, { getPgCollection }, { purgeWhatsappDiskMediaAndCaches }] = await Promise.all([
        import('@/lib/postgres'),
        import('@/lib/pgModelAdapter'),
        import('@/lib/whatsappMediaCleanup'),
      ]);
      purgeWhatsappDiskMediaAndCaches({ rawTarget: '__ALL__', dataDir: DATA_DIR });
      await WhatsappQaVector.deleteMany({ chatKey: { $ne: 'employee_sandbox_test' } }).catch(() => {});
      if (isPostgresEnabled()) {
        await getPgCollection('whatsapp_chat_profiles').deleteMany({}).catch(() => {});
      }
      const prevCfg = readJsonSafe<any>(BOT_CONFIG_PATH, {});
      fs.writeFileSync(BOT_CONFIG_PATH, JSON.stringify({ ...prevCfg, dataSyncMode: 'no_copy' }, null, 2), 'utf-8');
      return NextResponse.json({ success: true, cleared: true, dataSyncMode: 'no_copy' });
    }

    if (action === 'manual_reply') {
      const chatKey = String(body?.chatKey || '').trim();
      const questionText = String(body?.questionText || '').trim();
      const replyText = String(body?.replyText || '').trim();
      if (!chatKey || !replyText) {
        return NextResponse.json({ error: 'chatKey and replyText are required' }, { status: 400 });
      }
      const existing = readJsonSafe<any[]>(MANUAL_OUTBOX_PATH, []);
      existing.push({ chatKey, questionText, replyText, queuedBy: getAuthenticatedUser(req).username });
      fs.writeFileSync(MANUAL_OUTBOX_PATH, JSON.stringify(existing, null, 2), 'utf-8');
      const cfgNow = readJsonSafe<any>(BOT_CONFIG_PATH, { dataSyncMode: 'no_copy' });
      const noCopyFlag = cfgNow?.dataSyncMode !== 'sync_all';
      if (questionText && !noCopyFlag) {
        await connectToDatabase().catch(() => {});
        await learnWhatsappHumanReply({
          chatKey,
          senderName: getAuthenticatedUser(req).username,
          questionText,
          humanReplyText: replyText,
          noCopy: noCopyFlag,
        }).catch(() => {});
      }
      return NextResponse.json({ success: true, queued: true });
    }

    if (action === 'stop') {
      killBotIfRunning();
      fs.writeFileSync(
        QR_STATUS_PATH,
        JSON.stringify({
          status: 'stopped',
          detail: 'WhatsApp bot stopped by employee.',
          updatedAt: new Date().toISOString(),
          events: readJsonSafe<any>(QR_STATUS_PATH, { events: [] }).events || [],
        }),
        'utf-8'
      );
      return NextResponse.json({ success: true, status: 'stopped' });
    }

    if (action === 'start' || action === 'restart_qr') {
      const prevCfg = readJsonSafe<any>(BOT_CONFIG_PATH, {
        mlModeEnabled: true,
        confidenceThreshold: 0.50,
        passiveLearnEnabled: true,
        billingGroupName: 'bill',
        loginMode: 'qr',
        pairingPhone: '',
        dataSyncMode: 'sync_all',
      });
      const nextLoginMode = body?.loginMode === 'pairing' ? 'pairing' : body?.loginMode === 'qr' ? 'qr' : prevCfg.loginMode || 'qr';
      const nextPairingPhone = body?.pairingPhone !== undefined ? String(body.pairingPhone).trim() : prevCfg.pairingPhone || '';
      const nextDataSyncMode =
        body?.dataSyncMode === 'no_copy'
          ? 'no_copy'
          : body?.dataSyncMode === 'sync_all'
          ? 'sync_all'
          : prevCfg.dataSyncMode === 'no_copy'
          ? 'no_copy'
          : 'sync_all';
      fs.writeFileSync(
        BOT_CONFIG_PATH,
        JSON.stringify(
          { ...prevCfg, loginMode: nextLoginMode, pairingPhone: nextPairingPhone, dataSyncMode: nextDataSyncMode },
          null,
          2,
        ),
        'utf-8',
      );

      if (action === 'restart_qr') {
        killBotIfRunning();
        await new Promise((r) => setTimeout(r, 1100));
        if (body?.clearSession === true && fs.existsSync(SESSION_DIR)) {
          fs.rmSync(SESSION_DIR, { recursive: true, force: true });
        }
      }

      if (!isAnyBotRunning()) {
        fs.writeFileSync(
          QR_STATUS_PATH,
          JSON.stringify({
            status: 'loading',
            detail: nextLoginMode === 'pairing'
              ? `Starting WhatsApp Web session to request Pairing Code for ${nextPairingPhone}...`
              : 'Starting local WhatsApp Web Chromium QR session...',
            loginMode: nextLoginMode,
            pairingCode: '',
            updatedAt: new Date().toISOString(),
            events: readJsonSafe<any>(QR_STATUS_PATH, { events: [] }).events || [],
          }),
          'utf-8'
        );

        spawnWhatsappBotProcess(req, {
          loginMode: nextLoginMode,
          pairingPhone: nextPairingPhone,
          dataSyncMode: nextDataSyncMode,
        });
      }

      return NextResponse.json({ success: true, status: 'loading' });
    }

    return NextResponse.json({ error: 'Unknown action' }, { status: 400 });
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err?.message || 'Local WhatsApp QR controller error' },
      { status: 500 }
    );
  }
}
