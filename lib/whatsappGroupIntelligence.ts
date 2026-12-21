import fs from 'fs';
import path from 'path';
import { addWhatsappFullAccessNumber, isWhatsappFullAccessPhone, normalizeWhatsappAccessPhone } from '@/lib/whatsappAccessRegistry';
import Shipment from '@/models/Shipment';
import WarehouseReceipt from '@/models/WarehouseReceipt';
import LoadingPlanModelState from '@/models/LoadingPlanModelState';

const DATA_DIR = path.join(process.cwd(), 'ml_customs', 'data');
const INTEL_DISK_PATH = path.join(DATA_DIR, 'whatsapp_group_intelligence.json');
const MODEL_STATE_KEY = 'whatsapp_group_intelligence_v1';
const STAFF_GROUP_THRESHOLD = 4; // Strictly > 4 groups (>= 5 distinct WhatsApp groups) => Staff + Pending Manual VIP Approval

export type StaffApprovalStatus = 'not_staff' | 'pending_approval' | 'approved' | 'rejected' | 'already_vip';

export interface GroupParticipantProfile {
  participantKey: string;
  phone10: string;
  lidJids: string[];
  displayName: string;
  groupJids: string[];
  groupNames: string[];
  groupCount: number;
  isStaffByGroupCount: boolean;
  vipCandidate: boolean;
  approvalStatus: StaffApprovalStatus;
  approvalDecidedBy?: string;
  approvalDecidedAt?: string;
  mentionedReceipts: string[];
  mentionedMarkas: string[];
  recentMessages: Array<{
    chatKey: string;
    isGroup: boolean;
    text: string;
    ts: string;
  }>;
  lastSeenAt: string;
}

export interface CustomerParticipantProfile {
  participantKey: string;
  phone10: string;
  displayName: string;
  groupCount: number;
  isStaffExcluded: boolean;
  linkedReceipts: string[];
  candidateReceiptsFromGroups: string[];
  personalConfirmedReceipts: string[];
  linkedMarkas: string[];
  confidenceScore: number;
  profileNote: string;
  updatedAt: string;
}

export interface KnownGroupSummary {
  groupJid: string;
  groupName: string;
  participantCount: number;
  lastSeenAt: string;
}

export interface WhatsappGroupIntelligenceState {
  version: number;
  updatedAt: string;
  groups: Record<string, KnownGroupSummary>;
  participants: Record<string, GroupParticipantProfile>;
  customerProfiles: Record<string, CustomerParticipantProfile>;
}

const MEMORY_FALLBACK: { state: WhatsappGroupIntelligenceState | null } = { state: null };

function defaultState(): WhatsappGroupIntelligenceState {
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    groups: {},
    participants: {},
    customerProfiles: {},
  };
}

function readDiskState(): WhatsappGroupIntelligenceState | null {
  try {
    if (!fs.existsSync(INTEL_DISK_PATH)) return null;
    const raw = fs.readFileSync(INTEL_DISK_PATH, 'utf8').trim();
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    return {
      version: Number(parsed.version || 1),
      updatedAt: String(parsed.updatedAt || new Date().toISOString()),
      groups: parsed.groups && typeof parsed.groups === 'object' ? parsed.groups : {},
      participants: parsed.participants && typeof parsed.participants === 'object' ? parsed.participants : {},
      customerProfiles: parsed.customerProfiles && typeof parsed.customerProfiles === 'object' ? parsed.customerProfiles : {},
    };
  } catch {
    return null;
  }
}

function writeDiskState(state: WhatsappGroupIntelligenceState): void {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = `${INTEL_DISK_PATH}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
    fs.renameSync(tmp, INTEL_DISK_PATH);
  } catch {
    // non-fatal
  }
}

function isDbReady(): boolean {
  try {
    const conn: any = (LoadingPlanModelState as any)?.db;
    if (conn && typeof conn.readyState === 'number' && conn.readyState === 1) return true;
    const base: any = (LoadingPlanModelState as any)?.base;
    if (base?.connection?.readyState === 1) return true;
    return false;
  } catch {
    return false;
  }
}

export async function loadGroupIntelligenceState(): Promise<WhatsappGroupIntelligenceState> {
  if (isDbReady()) {
    try {
      const doc: any = await Promise.race([
        LoadingPlanModelState.findOne({ modelKey: MODEL_STATE_KEY })
          .select('featureWeights.whatsappGroupIntelligence')
          .lean(),
        new Promise<null>((r) => setTimeout(() => r(null), 2000)),
      ]);
      const remote = doc?.featureWeights?.whatsappGroupIntelligence;
      if (remote && typeof remote === 'object') {
        const clean: WhatsappGroupIntelligenceState = {
          version: Number(remote.version || 1),
          updatedAt: String(remote.updatedAt || new Date().toISOString()),
          groups: remote.groups && typeof remote.groups === 'object' ? remote.groups : {},
          participants: remote.participants && typeof remote.participants === 'object' ? remote.participants : {},
          customerProfiles: remote.customerProfiles && typeof remote.customerProfiles === 'object' ? remote.customerProfiles : {},
        };
        MEMORY_FALLBACK.state = clean;
        writeDiskState(clean);
        return clean;
      }
    } catch {
      // fall through
    }
  }
  const disk = readDiskState();
  if (disk) {
    MEMORY_FALLBACK.state = disk;
    return disk;
  }
  if (!MEMORY_FALLBACK.state) MEMORY_FALLBACK.state = defaultState();
  return MEMORY_FALLBACK.state;
}

export async function saveGroupIntelligenceState(state: WhatsappGroupIntelligenceState, skipPersist = false): Promise<void> {
  state.updatedAt = new Date().toISOString();
  MEMORY_FALLBACK.state = state;
  if (skipPersist) return;
  writeDiskState(state);
  if (isDbReady()) {
    try {
      await Promise.race([
        LoadingPlanModelState.updateOne(
          { modelKey: MODEL_STATE_KEY },
          {
            $set: {
              modelKey: MODEL_STATE_KEY,
              'featureWeights.whatsappGroupIntelligence': state,
            },
          },
          { upsert: true },
        ),
        new Promise<void>((r) => setTimeout(r, 2500)),
      ]);
    } catch {
      // non-fatal
    }
  }
}

function extractReceiptsFromText(text: string): string[] {
  const s = String(text || '').toUpperCase();
  if (!s) return [];
  const found = new Set<string>();
  for (const m of s.matchAll(/\b(?:RS|AS|YW)[-_ ]?\d{2}[/-]?\d{3,8}(?:[/-]\d{1,5})?\b/gi)) {
    found.add(m[0].replace(/\s+/g, '-'));
  }
  for (const m of s.matchAll(/\b(2[4-9]\d{6,8}|\d{7,10})\b/g)) {
    const tok = m[1];
    // Skip phone numbers starting with 91 + 10 digits or 86 + 11 digits when clearly 10-digit Indian mobile unless preceded by receipt/#
    const before = s.slice(Math.max(0, (m.index || 0) - 20), m.index || 0);
    if (/^[6-9]\d{9}$/.test(tok) && !/(?:RECEIPT|REC|SLIP|NO|#)/i.test(before)) continue;
    found.add(tok);
  }
  return Array.from(found).slice(0, 12);
}

function extractMarkaHints(text: string): string[] {
  const s = String(text || '');
  const found = new Set<string>();
  for (const m of s.matchAll(/(?:marka|mark|मार्का)\s*[:=\-#]?\s*([A-Za-z0-9/_-]{2,18})/gi)) {
    found.add(String(m[1]).toUpperCase());
  }
  return Array.from(found).slice(0, 8);
}

function buildParticipantKey(phone?: string, lid?: string, fallbackName?: string): { participantKey: string; phone10: string } {
  const norm = phone ? normalizeWhatsappAccessPhone(phone) : { valid: false, phone10: '' };
  if (norm.valid && norm.phone10) {
    return { participantKey: norm.phone10, phone10: norm.phone10 };
  }
  const cleanLid = String(lid || '').trim().toLowerCase();
  if (cleanLid) {
    return { participantKey: cleanLid, phone10: '' };
  }
  const cleanName = String(fallbackName || '').trim().toLowerCase().replace(/\s+/g, '_').slice(0, 48);
  return { participantKey: cleanName ? `name:${cleanName}` : '', phone10: '' };
}

export interface IncomingGroupSyncItem {
  groupJid?: string;
  groupName: string;
  participants?: Array<{
    phone?: string;
    lid?: string;
    name?: string;
  }>;
}

export interface IncomingObservedMessageItem {
  chatKey: string;
  chatJid?: string;
  isGroup: boolean;
  senderPhone?: string;
  senderLid?: string;
  senderName?: string;
  text: string;
  ts?: string;
}

/**
 * Passively ingests group memberships, participants, and group/personal message context:
 * - Machine NEVER sends replies in groups, but reads group participant profiles & messages passively.
 * - Any participant appearing in MORE THAN 4 groups (>4, i.e., >=5 groups) is flagged as:
 *     `isStaffByGroupCount = true`, `vipCandidate = true`, `approvalStatus = 'pending_approval'`
 *   WITHOUT automatically granting VIP permissions (requires manual Approve click in Developer Tab).
 * - Non-staff (<= 4 groups) participants mentioning receipts in groups / personal chats build CustomerParticipantProfile
 *   records; staff (>4 groups) are excluded from owning client group receipts.
 */
export async function syncWhatsappGroupIntelligence(params: {
  groups?: IncomingGroupSyncItem[];
  observedMessages?: IncomingObservedMessageItem[];
  skipPersist?: boolean;
  dryRun?: boolean;
}): Promise<{
  state: WhatsappGroupIntelligenceState;
  newPendingStaffCount: number;
  totalGroups: number;
  totalStaffDetected: number;
  totalCustomerProfiles: number;
}> {
  const state = await loadGroupIntelligenceState();
  const nowIso = new Date().toISOString();

  const ensureParticipant = (rawPhone?: string, rawLid?: string, rawName?: string): GroupParticipantProfile | null => {
    const { participantKey, phone10 } = buildParticipantKey(rawPhone, rawLid, rawName);
    if (!participantKey) return null;

    // Merge if existing record by lid now gained a phone10
    let existing = state.participants[participantKey];
    const cleanLid = String(rawLid || '').trim().toLowerCase();
    if (!existing && phone10 && cleanLid && state.participants[cleanLid]) {
      existing = state.participants[cleanLid];
      delete state.participants[cleanLid];
      existing.participantKey = phone10;
      existing.phone10 = phone10;
    }

    if (!existing) {
      existing = {
        participantKey,
        phone10,
        lidJids: cleanLid ? [cleanLid] : [],
        displayName: String(rawName || phone10 || cleanLid).trim().slice(0, 80),
        groupJids: [],
        groupNames: [],
        groupCount: 0,
        isStaffByGroupCount: false,
        vipCandidate: false,
        approvalStatus: 'not_staff',
        mentionedReceipts: [],
        mentionedMarkas: [],
        recentMessages: [],
        lastSeenAt: nowIso,
      };
    } else {
      if (phone10 && !existing.phone10) existing.phone10 = phone10;
      if (cleanLid && !existing.lidJids.includes(cleanLid)) existing.lidJids.push(cleanLid);
      const cleanNm = String(rawName || '').trim();
      if (cleanNm && (!existing.displayName || existing.displayName === existing.phone10 || existing.displayName.endsWith('@lid'))) {
        existing.displayName = cleanNm.slice(0, 80);
      }
      existing.lastSeenAt = nowIso;
    }
    state.participants[existing.participantKey] = existing;
    return existing;
  };

  for (const g of params.groups || []) {
    const gName = String(g.groupName || '').trim();
    const gJid = String(g.groupJid || gName).trim();
    if (!gJid && !gName) continue;
    const gKey = gJid || gName;
    const prevGrp = state.groups[gKey];
    const pKeys = new Set<string>(prevGrp ? [] : []);
    for (const part of g.participants || []) {
      const rec = ensureParticipant(part.phone, part.lid, part.name);
      if (!rec) continue;
      pKeys.add(rec.participantKey);
      if (!rec.groupJids.includes(gKey)) rec.groupJids.push(gKey);
      if (gName && !rec.groupNames.includes(gName)) rec.groupNames.push(gName);
      rec.groupCount = Math.max(rec.groupJids.length, rec.groupNames.length);
    }
    state.groups[gKey] = {
      groupJid: gKey,
      groupName: gName || prevGrp?.groupName || gKey,
      participantCount: Math.max(Number(prevGrp?.participantCount || 0), pKeys.size),
      lastSeenAt: nowIso,
    };
  }

  for (const msg of params.observedMessages || []) {
    const gName = String(msg.chatKey || '').trim();
    const gKey = String(msg.chatJid || gName).trim();
    const rec = ensureParticipant(msg.senderPhone, msg.senderLid, msg.senderName);
    if (!rec) continue;
    if (msg.isGroup && gKey) {
      if (!rec.groupJids.includes(gKey)) rec.groupJids.push(gKey);
      if (gName && !rec.groupNames.includes(gName)) rec.groupNames.push(gName);
      rec.groupCount = Math.max(rec.groupJids.length, rec.groupNames.length);
      if (!state.groups[gKey]) {
        state.groups[gKey] = {
          groupJid: gKey,
          groupName: gName || gKey,
          participantCount: 1,
          lastSeenAt: nowIso,
        };
      }
    }
    const textClean = String(msg.text || '').trim();
    if (textClean) {
      for (const rc of extractReceiptsFromText(textClean)) {
        if (!rec.mentionedReceipts.includes(rc)) rec.mentionedReceipts.push(rc);
      }
      for (const mk of extractMarkaHints(textClean)) {
        if (!rec.mentionedMarkas.includes(mk)) rec.mentionedMarkas.push(mk);
      }
      const msgEntry = {
        chatKey: gName || gKey,
        isGroup: Boolean(msg.isGroup),
        text: textClean.slice(0, 220),
        ts: msg.ts || nowIso,
      };
      const dup = rec.recentMessages.some((m) => m.chatKey === msgEntry.chatKey && m.text === msgEntry.text);
      if (!dup) {
        rec.recentMessages = [...rec.recentMessages.slice(-9), msgEntry];
      }
    }
  }

  let newPendingStaffCount = 0;
  for (const p of Object.values(state.participants)) {
    p.groupCount = Math.max(p.groupJids.length, p.groupNames.length);
    const overStaffThreshold = p.groupCount > STAFF_GROUP_THRESHOLD; // strictly > 4 groups (>= 5)
    p.isStaffByGroupCount = overStaffThreshold;
    p.vipCandidate = overStaffThreshold;

    if (overStaffThreshold) {
      const alreadyVip = p.phone10
        ? (await isWhatsappFullAccessPhone(p.phone10).catch(() => ({ isVip: false }))).isVip
        : false;
      if (alreadyVip) {
        if (p.approvalStatus !== 'approved') p.approvalStatus = 'already_vip';
      } else if (p.approvalStatus !== 'rejected' && p.approvalStatus !== 'approved') {
        if (p.approvalStatus !== 'pending_approval') newPendingStaffCount += 1;
        p.approvalStatus = 'pending_approval';
      }

      // Exclude >4-group staff from personal client ownership profiles
      if (p.phone10 && state.customerProfiles[p.phone10]) {
        state.customerProfiles[p.phone10].isStaffExcluded = true;
        state.customerProfiles[p.phone10].confidenceScore = 0;
        state.customerProfiles[p.phone10].profileNote = `Excluded (${p.groupCount} groups > 4 -> Internal Staff)`;
      }
    } else {
      p.approvalStatus = 'not_staff';
      // Build/update non-staff Customer Participant Profile from their group & personal messages + DB check
      if (p.phone10 && (p.mentionedReceipts.length > 0 || p.mentionedMarkas.length > 0 || p.recentMessages.length > 0)) {
        const personalMsgs = p.recentMessages.filter((m) => !m.isGroup);
        const groupMsgs = p.recentMessages.filter((m) => m.isGroup);
        const personalReceipts = Array.from(new Set(personalMsgs.flatMap((m) => extractReceiptsFromText(m.text))));
        const groupReceipts = Array.from(new Set(groupMsgs.flatMap((m) => extractReceiptsFromText(m.text))));

        // Cross-check DB phone/receipt ownership when available
        let dbVerifiedReceipts: string[] = [];
        const allCandReceipts = Array.from(new Set([...personalReceipts, ...groupReceipts, ...p.mentionedReceipts])).slice(0, 12);
        if (isDbReady() && allCandReceipts.length > 0 && !params.dryRun) {
          try {
            const pRx = new RegExp(`${p.phone10}$`);
            const [shRows, whRows] = await Promise.all([
              Shipment.find({ receipt: { $in: allCandReceipts }, $or: [{ partyPhone: pRx }, { phone: pRx }] })
                .select('receipt')
                .limit(12)
                .lean()
                .catch(() => []),
              WarehouseReceipt.find({ receipt: { $in: allCandReceipts }, $or: [{ partyPhone: pRx }, { phone: pRx }] })
                .select('receipt')
                .limit(12)
                .lean()
                .catch(() => []),
            ]);
            dbVerifiedReceipts = Array.from(
              new Set([...(shRows as any[]), ...(whRows as any[])].map((r) => String(r.receipt || '').trim().toUpperCase()).filter(Boolean)),
            );
          } catch {
            // non-fatal
          }
        }

        const confirmedPersonal = Array.from(new Set([...dbVerifiedReceipts, ...personalReceipts]));
        const linked = confirmedPersonal.length > 0 ? confirmedPersonal : groupReceipts.length > 0 && personalMsgs.length > 0 ? groupReceipts : [];
        const confScore =
          dbVerifiedReceipts.length > 0
            ? 0.98
            : personalReceipts.length > 0 && groupReceipts.some((g) => personalReceipts.includes(g))
            ? 0.96
            : personalReceipts.length > 0
            ? 0.9
            : groupReceipts.length > 0
            ? 0.72
            : 0.4;

        state.customerProfiles[p.phone10] = {
          participantKey: p.participantKey,
          phone10: p.phone10,
          displayName: p.displayName,
          groupCount: p.groupCount,
          isStaffExcluded: false,
          linkedReceipts: linked,
          candidateReceiptsFromGroups: groupReceipts,
          personalConfirmedReceipts: personalReceipts,
          linkedMarkas: [...p.mentionedMarkas].slice(0, 12),
          confidenceScore: confScore,
          profileNote:
            dbVerifiedReceipts.length > 0
              ? `DB + Participant profile matched (${dbVerifiedReceipts.join(', ')})`
              : personalReceipts.length > 0
              ? `Personal + Group chat receipt mapping (${personalReceipts.join(', ')})`
              : groupReceipts.length > 0
              ? `Candidate receipt(s) from ${p.groupCount} group(s) awaiting personal confirmation`
              : `Participant active in ${p.groupCount} group(s)`,
          updatedAt: nowIso,
        };
      }
    }
  }

  await saveGroupIntelligenceState(state, Boolean(params.skipPersist || params.dryRun));

  const staffCount = Object.values(state.participants).filter((p) => p.isStaffByGroupCount).length;
  return {
    state,
    newPendingStaffCount,
    totalGroups: Object.keys(state.groups).length,
    totalStaffDetected: staffCount,
    totalCustomerProfiles: Object.values(state.customerProfiles).filter((c) => !c.isStaffExcluded).length,
  };
}

export async function getStaffApprovalQueue(): Promise<{
  thresholdGroups: number;
  candidates: GroupParticipantProfile[];
  pendingCount: number;
  approvedCount: number;
  totalGroupsTracked: number;
  customerProfiles: CustomerParticipantProfile[];
  knownGroups: KnownGroupSummary[];
}> {
  const state = await loadGroupIntelligenceState();
  const candidates: GroupParticipantProfile[] = [];
  for (const p of Object.values(state.participants)) {
    if (!p.isStaffByGroupCount && p.groupCount <= STAFF_GROUP_THRESHOLD) continue;
    const isVipNow = p.phone10
      ? (await isWhatsappFullAccessPhone(p.phone10).catch(() => ({ isVip: false }))).isVip
      : false;
    const status: StaffApprovalStatus =
      p.approvalStatus === 'approved'
        ? isVipNow
          ? 'approved'
          : 'pending_approval'
        : isVipNow
        ? 'already_vip'
        : p.approvalStatus === 'rejected'
        ? 'rejected'
        : 'pending_approval';
    candidates.push({
      ...p,
      isStaffByGroupCount: true,
      vipCandidate: true,
      approvalStatus: status,
    });
  }

  const orderWeight: Record<StaffApprovalStatus, number> = {
    pending_approval: 0,
    approved: 1,
    already_vip: 2,
    rejected: 3,
    not_staff: 4,
  };
  candidates.sort((a, b) => {
    const dw = orderWeight[a.approvalStatus] - orderWeight[b.approvalStatus];
    if (dw !== 0) return dw;
    return b.groupCount - a.groupCount;
  });

  const customerProfiles = Object.values(state.customerProfiles)
    .filter((c) => !c.isStaffExcluded)
    .sort((a, b) => b.confidenceScore - a.confidenceScore);

  const knownGroups = Object.values(state.groups).sort((a, b) => b.participantCount - a.participantCount);

  return {
    thresholdGroups: STAFF_GROUP_THRESHOLD,
    candidates,
    pendingCount: candidates.filter((c) => c.approvalStatus === 'pending_approval').length,
    approvedCount: candidates.filter((c) => c.approvalStatus === 'approved' || c.approvalStatus === 'already_vip').length,
    totalGroupsTracked: knownGroups.length,
    customerProfiles: customerProfiles.slice(0, 80),
    knownGroups: knownGroups.slice(0, 120),
  };
}

export async function decideStaffVipApproval(params: {
  participantKey: string;
  phone?: string;
  decision: 'approve' | 'reject';
  decidedBy?: string;
}): Promise<{
  ok: boolean;
  error?: string;
  entry?: GroupParticipantProfile;
  queue: Awaited<ReturnType<typeof getStaffApprovalQueue>>;
}> {
  const state = await loadGroupIntelligenceState();
  const key = String(params.participantKey || '').trim().toLowerCase();
  const normP = params.phone ? normalizeWhatsappAccessPhone(params.phone) : { valid: false, phone10: '' };
  const target =
    state.participants[key] ||
    (normP.valid ? state.participants[normP.phone10] : undefined) ||
    Object.values(state.participants).find(
      (p) => p.participantKey.toLowerCase() === key || (normP.valid && p.phone10 === normP.phone10),
    );

  if (!target) {
    return { ok: false, error: 'Participant not found in group staff queue.', queue: await getStaffApprovalQueue() };
  }

  const effectivePhone = normP.valid ? normP.phone10 : target.phone10;
  if (params.decision === 'approve') {
    if (!effectivePhone) {
      return {
        ok: false,
        error: 'Phone number missing for this participant. Enter/link their 10-digit mobile number to authorize VIP.',
        queue: await getStaffApprovalQueue(),
      };
    }
    const addRes = await addWhatsappFullAccessNumber({
      phone: effectivePhone,
      label: `${target.displayName || 'Staff'} (${target.groupCount} groups)`,
      addedBy: params.decidedBy || 'developer_approval_queue',
    });
    if (!addRes.ok) {
      return { ok: false, error: addRes.error || 'Failed to add VIP number', queue: await getStaffApprovalQueue() };
    }
    target.phone10 = effectivePhone;
    target.approvalStatus = 'approved';
  } else {
    target.approvalStatus = 'rejected';
  }

  target.approvalDecidedBy = String(params.decidedBy || 'developer').trim();
  target.approvalDecidedAt = new Date().toISOString();
  await saveGroupIntelligenceState(state);

  return {
    ok: true,
    entry: target,
    queue: await getStaffApprovalQueue(),
  };
}

export async function isParticipantClassifiedStaff(phoneOrKey: string): Promise<{
  isStaff: boolean;
  groupCount: number;
  approvalStatus: StaffApprovalStatus;
}> {
  const norm = normalizeWhatsappAccessPhone(phoneOrKey);
  const state = await loadGroupIntelligenceState();
  const key = norm.valid ? norm.phone10 : String(phoneOrKey || '').trim().toLowerCase();
  const rec =
    state.participants[key] ||
    Object.values(state.participants).find((p) => (norm.valid && p.phone10 === norm.phone10) || p.lidJids.includes(key));
  if (!rec) return { isStaff: false, groupCount: 0, approvalStatus: 'not_staff' };
  return {
    isStaff: Boolean(rec.isStaffByGroupCount || rec.groupCount > STAFF_GROUP_THRESHOLD),
    groupCount: rec.groupCount,
    approvalStatus: rec.approvalStatus,
  };
}

export async function getVerifiedCustomerReceiptsFromGroupIntelligence(phoneOrKey: string): Promise<{
  receipts: string[];
  confidence: number;
  isStaffExcluded: boolean;
}> {
  const norm = normalizeWhatsappAccessPhone(phoneOrKey);
  if (!norm.valid) return { receipts: [], confidence: 0, isStaffExcluded: false };
  const state = await loadGroupIntelligenceState();
  const staffCheck = await isParticipantClassifiedStaff(norm.phone10);
  if (staffCheck.isStaff) {
    return { receipts: [], confidence: 0, isStaffExcluded: true };
  }
  const prof = state.customerProfiles[norm.phone10];
  if (!prof || prof.isStaffExcluded) {
    return { receipts: [], confidence: 0, isStaffExcluded: false };
  }
  return {
    receipts: prof.linkedReceipts || [],
    confidence: Number(prof.confidenceScore || 0),
    isStaffExcluded: false,
  };
}
