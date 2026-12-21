'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  Database,
  FileText,
  Image as ImageIcon,
  Link2,
  MessageSquare,
  Phone,
  Plus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Unlock,
  Users,
} from 'lucide-react';

interface VipAccessNumber {
  phone10: string;
  normalizedPhone: string;
  displayPhone: string;
  label: string;
  allWhatsappLogins: boolean;
  noPrivacyRestrictions: boolean;
  addedBy: string;
  addedAt: string;
}

interface StaffApprovalCandidate {
  participantKey: string;
  phone10: string;
  displayName: string;
  groupNames: string[];
  groupCount: number;
  approvalStatus: 'pending_approval' | 'approved' | 'rejected' | 'already_vip' | 'not_staff';
  mentionedReceipts: string[];
  lastSeenAt: string;
}

interface StaffApprovalQueueData {
  thresholdGroups: number;
  pendingCount: number;
  approvedCount: number;
  totalGroupsTracked: number;
  candidates: StaffApprovalCandidate[];
  customerProfiles: Array<{
    phone10: string;
    displayName: string;
    groupCount: number;
    linkedReceipts: string[];
    confidenceScore: number;
    profileNote: string;
  }>;
}

interface WaAccountBucket {
  accountOwnerPhone: string;
  profilesCount: number;
  withPhoneCount: number;
  clientLinkedCount: number;
  qaVectorsCount: number;
  imagesCount?: number;
  documentsCount?: number;
  knownSidebarCount: number;
  lastSyncedAt: string | null;
  profiles: Array<{
    chatKey: string;
    senderName: string;
    phoneNumber: string;
    linkedClientParty: string;
    linkedPartyProfileId: string;
    linkedMarkas: string[];
    linkedReceipts: string[];
    profileSummaryText: string;
    profileChunks: string[];
    totalMessages: number;
  }>;
  mediaDocs?: Array<{
    chatKey: string;
    senderName: string;
    kind: 'document' | 'image';
    title: string;
    summary: string;
    createdAt: string | null;
  }>;
}

export default function DeveloperWhatsappDataPanel() {
  const [accounts, setAccounts] = useState<WaAccountBucket[]>([]);
  const [totals, setTotals] = useState({ profiles: 0, vectors: 0, images: 0, documents: 0, diskMedia: 0, sidebar: 0 });
  const [loading, setLoading] = useState(true);
  const [deletingKey, setDeletingKey] = useState<string | null>(null);
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [expandedDocsKey, setExpandedDocsKey] = useState<string | null>(null);
  const [banner, setBanner] = useState('');

  // Full-Access VIP WhatsApp Numbers Manager (All WhatsApp Logins, Zero Privacy Restrictions)
  const [vipNumbers, setVipNumbers] = useState<VipAccessNumber[]>([]);
  const [vipLoading, setVipLoading] = useState(true);
  const [newVipPhone, setNewVipPhone] = useState('');
  const [newVipLabel, setNewVipLabel] = useState('');
  const [vipSaving, setVipSaving] = useState(false);
  const [vipBanner, setVipBanner] = useState('');
  const [staffQueue, setStaffQueue] = useState<StaffApprovalQueueData | null>(null);
  const [staffDecisionBusy, setStaffDecisionBusy] = useState<string | null>(null);
  const [staffPhoneOverrides, setStaffPhoneOverrides] = useState<Record<string, string>>({});

  const loadVipNumbers = useCallback(async () => {
    setVipLoading(true);
    try {
      const res = await fetch('/api/developer/whatsapp-access', { cache: 'no-store' });
      const data = await res.json();
      if (res.ok && data?.success && Array.isArray(data.numbers)) {
        setVipNumbers(data.numbers);
        if (data.staffApprovalQueue) setStaffQueue(data.staffApprovalQueue);
      }
    } catch {
      // ignore transient error
    } finally {
      setVipLoading(false);
    }
  }, []);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/developer/whatsapp-data', { cache: 'no-store' });
      const data = await res.json();
      if (res.ok && data?.success) {
        setAccounts(Array.isArray(data.accounts) ? data.accounts : []);
        setTotals({
          profiles: Number(data.totalProfiles || 0),
          vectors: Number(data.totalVectors || 0),
          images: Number(data.totalImages || 0),
          documents: Number(data.totalDocuments || 0),
          diskMedia: Number(data.diskMediaFiles || 0),
          sidebar: Number(data.totalKnownSidebarContacts || 0),
        });
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
    loadVipNumbers();
  }, [loadData, loadVipNumbers]);

  const handleAddVipNumber = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newVipPhone.trim()) return;
    setVipSaving(true);
    setVipBanner('');
    try {
      const res = await fetch('/api/developer/whatsapp-access', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: newVipPhone.trim(), label: newVipLabel.trim() }),
      });
      const data = await res.json();
      if (res.ok && data?.success) {
        setVipNumbers(Array.isArray(data.numbers) ? data.numbers : []);
        setNewVipPhone('');
        setNewVipLabel('');
        setVipBanner(
          data.alreadyExists
            ? `✅ Number updated (${data.entry?.phone10}) — Full Access active across all WhatsApp logins.`
            : `✅ Added +${data.entry?.normalizedPhone || data.entry?.phone10} — Full Access (no privacy restrictions) enabled across all WhatsApp logins.`,
        );
      } else {
        setVipBanner(`⚠️ ${data?.error || 'Could not add number.'}`);
      }
    } finally {
      setVipSaving(false);
    }
  };

  const handleStaffApprovalDecision = async (candidate: StaffApprovalCandidate, decision: 'approve' | 'reject') => {
    setStaffDecisionBusy(candidate.participantKey);
    setVipBanner('');
    try {
      const overridePhone = String(staffPhoneOverrides[candidate.participantKey] || candidate.phone10 || '').trim();
      const res = await fetch('/api/developer/whatsapp-access', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: decision === 'approve' ? 'approve_staff_vip' : 'reject_staff_vip',
          participantKey: candidate.participantKey,
          phone: overridePhone,
        }),
      });
      const data = await res.json();
      if (res.ok && data?.success) {
        if (Array.isArray(data.numbers)) setVipNumbers(data.numbers);
        if (data.staffApprovalQueue) setStaffQueue(data.staffApprovalQueue);
        setVipBanner(
          decision === 'approve'
            ? `✅ Approved Staff (${candidate.displayName || overridePhone}) for VIP Full Access.`
            : `🚫 Kept ${candidate.displayName || candidate.participantKey} un-authorized (Rejected VIP).`,
        );
      } else {
        setVipBanner(`⚠️ ${data?.error || 'Failed to update staff approval.'}`);
      }
    } finally {
      setStaffDecisionBusy(null);
    }
  };

  const handleRemoveVipNumber = async (phone10: string) => {
    if (!window.confirm(`Remove full-access rights for ${phone10}?\nThis number will revert to standard public-level Receipt/Container & Marka-profile access.`)) {
      return;
    }
    setVipSaving(true);
    setVipBanner('');
    try {
      const res = await fetch('/api/developer/whatsapp-access', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: phone10 }),
      });
      const data = await res.json();
      if (res.ok && data?.success) {
        setVipNumbers(Array.isArray(data.numbers) ? data.numbers : []);
        setVipBanner(`🗑️ Removed ${phone10} from Full-Access VIP list.`);
      } else {
        setVipBanner(`⚠️ ${data?.error || 'Could not remove number.'}`);
      }
    } finally {
      setVipSaving(false);
    }
  };

  const handleDeleteByMobile = async (accountOwnerPhone: string) => {
    const label =
      accountOwnerPhone === '__ALL__'
        ? 'ALL WhatsApp accounts, profiles, chat vectors, images & PDFs/documents'
        : accountOwnerPhone === 'untagged_legacy'
        ? 'all untagged/legacy WhatsApp data, images & documents'
        : `ALL synced contacts, chats, profiles, images & PDFs/documents for WhatsApp number +${accountOwnerPhone}`;
    if (!window.confirm(`Developer Manual Delete:\nPermanently delete ${label}?\n(Logout never auto-deletes data — only this manual Developer action permanently wipes all chats, images & documents.)`)) {
      return;
    }
    setDeletingKey(accountOwnerPhone);
    setBanner('');
    try {
      const res = await fetch('/api/developer/whatsapp-data', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accountOwnerPhone }),
      });
      const data = await res.json();
      if (res.ok && data?.success) {
        setBanner(
          `✅ Permanently deleted ${data.deletedProfiles} profiles, ${data.deletedVectors} vectors (text + image OCR + PDFs), ${data.deletedKnownChats} contacts, ${data.deletedMediaFiles || 0} media files & ${data.clearedCacheEntries || 0} caches for ${accountOwnerPhone}.`,
        );
        await loadData();
      } else {
        setBanner(`⚠️ ${data?.error || 'Could not delete data.'}`);
      }
    } finally {
      setDeletingKey(null);
    }
  };

  return (
    <div className="space-y-5 font-mono text-xs">
      {/* FULL-ACCESS VIP NUMBERS MANAGER (Developer Only · Applies Across ALL WhatsApp Logins) */}
      <div className="bg-slate-950 border border-cyan-500/40 rounded-2xl p-4 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-black text-white flex items-center gap-2">
              <Unlock className="w-4 h-4 text-cyan-400" />
              <span>WhatsApp Full-Access VIP Numbers (All Logins · Zero Privacy Restrictions)</span>
            </h3>
            <p className="text-[11px] text-slate-400 mt-1 leading-relaxed">
              ये खास नंबर किसी भी WhatsApp लॉगिन से कुछ भी पूछ सकते हैं — मार्का, रिसीट नंबर, कंटेनर नंबर, इमेज, डॉक्यूमेंट, कॉस्ट, B/L या पार्टी डिटेल्स — कोई प्रोफाइल चेक या प्राइवेसी प्रतिबंध लागू नहीं होता। अन्य नंबर केवल पब्लिक-लेवल जानकारी पा सकते हैं (रिसीट/कंटेनर पर बिना प्रोफाइल चेक के सीधा जवाब, और मार्का पर प्रोफाइल एलिजिबिलिटी चेक के बाद)।
            </p>
          </div>
          <span className="px-2.5 py-1 rounded-full bg-cyan-500/15 border border-cyan-500/40 text-cyan-300 text-[10px] font-bold shrink-0 flex items-center gap-1">
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>{vipNumbers.length} Active VIP Numbers</span>
          </span>
        </div>

        <form onSubmit={handleAddVipNumber} className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
          <input
            type="text"
            value={newVipPhone}
            onChange={(e) => setNewVipPhone(e.target.value)}
            placeholder="Mobile Number (e.g. 8383897299 or +91 8882396146)"
            className="sm:col-span-5 px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white outline-none focus:border-cyan-400"
            required
          />
          <input
            type="text"
            value={newVipLabel}
            onChange={(e) => setNewVipLabel(e.target.value)}
            placeholder="Optional Label / Name (e.g. Owner, Director)"
            className="sm:col-span-4 px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white outline-none focus:border-cyan-400"
          />
          <button
            type="submit"
            disabled={vipSaving || !newVipPhone.trim()}
            className="sm:col-span-3 px-3 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-black text-xs flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <Plus className="w-4 h-4" />
            <span>{vipSaving ? 'Saving...' : 'Add Full-Access Number'}</span>
          </button>
        </form>

        {vipBanner && (
          <div className="p-2.5 rounded-xl bg-slate-900 border border-cyan-500/40 text-cyan-200 text-[11px]">
            {vipBanner}
          </div>
        )}

        {vipLoading ? (
          <div className="text-[11px] text-slate-400 py-2">Loading full-access numbers...</div>
        ) : vipNumbers.length === 0 ? (
          <div className="p-3 rounded-xl bg-slate-900 border border-slate-800 text-slate-400 text-[11px]">
            No full-access VIP numbers configured. Add a mobile number above.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {vipNumbers.map((v) => (
              <div
                key={v.phone10}
                className="p-3 rounded-xl bg-slate-900 border border-slate-800 flex items-center justify-between gap-2"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <Phone className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    <span className="font-black text-white text-xs">{v.displayPhone}</span>
                    <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-[10px]">
                      ALL LOGINS · FULL ACCESS
                    </span>
                  </div>
                  <div className="text-[10px] text-slate-400 mt-1 truncate">
                    {v.label || 'VIP Full Access'} · Added by {v.addedBy}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={vipSaving}
                  onClick={() => handleRemoveVipNumber(v.phone10)}
                  className="px-2.5 py-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/30 border border-rose-500/40 text-rose-300 text-[11px] font-bold flex items-center gap-1 cursor-pointer disabled:opacity-50 shrink-0"
                  title={`Remove ${v.displayPhone}`}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Remove</span>
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* MANUAL STAFF VIP APPROVAL QUEUE (> 4 GROUPS) */}
      <div className="bg-slate-950 border border-amber-500/40 rounded-2xl p-4 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-black text-white flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 text-amber-400" />
              <span>Detected Staff (&gt; 4 Groups) · Manual VIP Approval Queue</span>
            </h3>
            <p className="text-[11px] text-slate-400 mt-1 leading-relaxed">
              4 से अधिक WhatsApp ग्रुप्स में मौजूद प्रतिभागी स्वतः Staff चिन्हित होते हैं, परंतु VIP ऑथराइजेशन तब तक नहीं मिलती जब तक आप यहाँ Approve बटन न दबाएं। Non-staff (≤4 ग्रुप्स) के ग्रुप व पर्सनल मैसेज से ग्राहक प्रोफाइल (रसीद मैपिंग) बनती है।
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="px-2.5 py-1 rounded-full bg-amber-500/15 border border-amber-500/40 text-amber-300 text-[10px] font-bold">
              {staffQueue?.pendingCount || 0} Pending Approval
            </span>
            <span className="px-2 py-1 rounded-full bg-slate-800 border border-slate-700 text-slate-300 text-[10px]">
              {staffQueue?.totalGroupsTracked || 0} Groups · {staffQueue?.customerProfiles?.length || 0} Client Profiles
            </span>
          </div>
        </div>

        {!staffQueue || staffQueue.candidates.length === 0 ? (
          <div className="p-3 rounded-xl bg-slate-900 border border-slate-800 text-slate-400 text-[11px]">
            No participants detected in &gt;4 groups yet. Live WhatsApp Web group sync populates this approval list automatically.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {staffQueue.candidates.slice(0, 40).map((c) => {
              const busy = staffDecisionBusy === c.participantKey;
              const isApproved = c.approvalStatus === 'approved' || c.approvalStatus === 'already_vip';
              const isRejected = c.approvalStatus === 'rejected';
              return (
                <div key={c.participantKey} className="p-3 rounded-xl bg-slate-900 border border-slate-800 space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <Users className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                        <span className="font-black text-white truncate">{c.displayName || c.phone10 || c.participantKey}</span>
                        <span className="px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/40 text-amber-300 text-[10px] font-bold">
                          {c.groupCount} Groups
                        </span>
                      </div>
                      <div className="text-[10px] text-slate-400 mt-0.5">
                        {c.phone10 ? `+${c.phone10.length === 10 ? `91 ${c.phone10}` : c.phone10}` : `LID: ${c.participantKey}`} ·{' '}
                        <span
                          className={
                            isApproved
                              ? 'text-emerald-300 font-bold'
                              : isRejected
                              ? 'text-rose-300 font-bold'
                              : 'text-amber-300 font-bold'
                          }
                        >
                          {c.approvalStatus === 'already_vip'
                            ? 'Already Authorized VIP'
                            : c.approvalStatus === 'approved'
                            ? 'Approved VIP'
                            : c.approvalStatus === 'rejected'
                            ? 'Rejected (Not VIP)'
                            : 'Pending Manual Approval'}
                        </span>
                      </div>
                    </div>
                  </div>
                  {c.groupNames.length > 0 && (
                    <div className="text-[10px] text-slate-500 truncate" title={c.groupNames.join(', ')}>
                      Groups: {c.groupNames.slice(0, 3).join(' · ')}
                      {c.groupNames.length > 3 ? ` +${c.groupNames.length - 3}` : ''}
                    </div>
                  )}
                  {!c.phone10 && !isApproved && (
                    <input
                      type="text"
                      value={staffPhoneOverrides[c.participantKey] || ''}
                      onChange={(e) =>
                        setStaffPhoneOverrides((prev) => ({ ...prev, [c.participantKey]: e.target.value }))
                      }
                      placeholder="Enter 10-digit phone to approve..."
                      className="w-full px-2.5 py-1 rounded-lg bg-slate-950 border border-slate-700 text-[11px] text-white outline-none focus:border-amber-400"
                    />
                  )}
                  <div className="flex items-center gap-2 pt-0.5">
                    {!isApproved && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleStaffApprovalDecision(c, 'approve')}
                        className="px-2.5 py-1 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-[11px] cursor-pointer disabled:opacity-50"
                      >
                        {busy ? 'Saving...' : 'Approve VIP'}
                      </button>
                    )}
                    {!isRejected && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleStaffApprovalDecision(c, 'reject')}
                        className="px-2.5 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/30 border border-rose-500/40 text-rose-300 font-bold text-[11px] cursor-pointer disabled:opacity-50"
                      >
                        Reject
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="bg-slate-950 border border-emerald-500/30 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-black text-white flex items-center gap-2">
            <Database className="w-4 h-4 text-emerald-400" />
            <span>Developer WhatsApp Data Control (Mobile-Number-Wise · Persistent Across Logout)</span>
          </h3>
          <p className="text-[11px] text-slate-400 mt-1">
            WhatsApp लॉगआउट या सेशन बंद होने पर भी डेटा डिलीट नहीं होता। यहाँ से आप केवल अपने टेस्ट मोबाइल नंबर (या किसी भी नंबर) का स्क्रैप्ड डेटा मैन्युअल डिलीट कर सकते हैं।
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={loadData}
            className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
          {accounts.length > 0 && (
            <button
              type="button"
              disabled={deletingKey !== null}
              onClick={() => handleDeleteByMobile('__ALL__')}
              className="px-3 py-1.5 rounded-xl bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/40 text-rose-300 font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Delete All WA Data</span>
            </button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
        <div className="bg-slate-950 border border-slate-800 rounded-xl p-3">
          <div className="text-[10px] uppercase text-slate-400">Logged Accounts Tracked</div>
          <div className="text-xl font-black text-cyan-300 mt-1">{accounts.length}</div>
        </div>
        <div className="bg-slate-950 border border-slate-800 rounded-xl p-3">
          <div className="text-[10px] uppercase text-slate-400">Scraped Contact Profiles</div>
          <div className="text-xl font-black text-emerald-300 mt-1">{totals.profiles}</div>
        </div>
        <div className="bg-slate-950 border border-slate-800 rounded-xl p-3">
          <div className="text-[10px] uppercase text-slate-400">Synced Chat Vectors &amp; Sidebar</div>
          <div className="text-xl font-black text-purple-300 mt-1">
            {totals.vectors} <span className="text-[11px] text-slate-500">({totals.sidebar} cached)</span>
          </div>
        </div>
        <div className="bg-slate-950 border border-slate-800 rounded-xl p-3">
          <div className="text-[10px] uppercase text-slate-400">Saved Images &amp; Documents</div>
          <div className="text-xl font-black text-amber-300 mt-1">
            {totals.images} img · {totals.documents} pdf{' '}
            <span className="text-[11px] text-slate-500">({totals.diskMedia} disk)</span>
          </div>
        </div>
      </div>

      {banner && (
        <div className="p-3 rounded-xl bg-slate-950 border border-emerald-500/40 text-emerald-200">{banner}</div>
      )}

      {accounts.length === 0 && !loading && (
        <div className="p-8 text-center rounded-2xl bg-slate-950 border border-slate-800 text-slate-400">
          No synced WhatsApp mobile account data stored yet. Log in on `/whatsapp` to scrape &amp; link contacts automatically.
        </div>
      )}

      <div className="space-y-3">
        {accounts.map((acc) => {
          const isExp = expandedKey === acc.accountOwnerPhone;
          const isDocsExp = expandedDocsKey === acc.accountOwnerPhone;
          const docsList = acc.mediaDocs || [];
          return (
            <div key={acc.accountOwnerPhone} className="bg-slate-950 border border-slate-800 rounded-2xl p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <Phone className="w-4 h-4 text-emerald-400" />
                    <span className="text-sm font-black text-white">
                      {acc.accountOwnerPhone === 'untagged_legacy' ? 'Legacy / Untagged Session' : `+${acc.accountOwnerPhone}`}
                    </span>
                    <span className="px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-[10px]">
                      {acc.clientLinkedCount} Linked to Client Data
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-400 flex flex-wrap gap-3">
                    <span><Users className="w-3 h-3 inline mr-1" />{acc.profilesCount} Profiles ({acc.withPhoneCount} w/ Phone)</span>
                    <span><MessageSquare className="w-3 h-3 inline mr-1" />{acc.qaVectorsCount} Chat Vectors</span>
                    <span><ImageIcon className="w-3 h-3 inline mr-1 text-amber-300" />{acc.imagesCount || 0} Images</span>
                    <span><FileText className="w-3 h-3 inline mr-1 text-cyan-300" />{acc.documentsCount || 0} Docs/PDFs</span>
                    <span>Last Sync: {acc.lastSyncedAt ? new Date(acc.lastSyncedAt).toLocaleString() : '—'}</span>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setExpandedKey(isExp ? null : acc.accountOwnerPhone)}
                    className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold cursor-pointer"
                  >
                    {isExp ? 'Hide Profiles' : `Inspect Profiles (${acc.profiles.length})`}
                  </button>
                  <button
                    type="button"
                    onClick={() => setExpandedDocsKey(isDocsExp ? null : acc.accountOwnerPhone)}
                    className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-cyan-200 font-bold flex items-center gap-1 cursor-pointer"
                  >
                    <FileText className="w-3.5 h-3.5" />
                    <span>{isDocsExp ? 'Hide Docs & Images' : `Docs & Images (${docsList.length})`}</span>
                  </button>
                  <button
                    type="button"
                    disabled={deletingKey !== null}
                    onClick={() => handleDeleteByMobile(acc.accountOwnerPhone)}
                    className="px-3 py-1.5 rounded-xl bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/40 text-rose-300 font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>{deletingKey === acc.accountOwnerPhone ? 'Deleting...' : 'Delete Data + Media'}</span>
                  </button>
                </div>
              </div>

              {isExp && (
                <div className="max-h-72 overflow-y-auto space-y-2 pt-2 border-t border-slate-800">
                  {acc.profiles.map((prof, idx) => (
                    <div key={`${prof.chatKey}-${idx}`} className="p-2.5 rounded-xl bg-slate-900 border border-slate-800 space-y-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-bold text-cyan-300">
                          {prof.senderName} {prof.phoneNumber ? `(+${prof.phoneNumber})` : ''}
                        </span>
                        <div className="flex items-center gap-2 text-[10px]">
                          {prof.linkedClientParty && (
                            <span className="px-1.5 py-0.5 rounded bg-purple-500/20 border border-purple-500/40 text-purple-300">
                              <Link2 className="w-3 h-3 inline mr-1" />Client: {prof.linkedClientParty}
                            </span>
                          )}
                          <span className="text-slate-400">{prof.totalMessages} msgs</span>
                        </div>
                      </div>
                      {prof.profileSummaryText && <div className="text-[11px] text-slate-300">{prof.profileSummaryText}</div>}
                    </div>
                  ))}
                </div>
              )}

              {isDocsExp && (
                <div className="max-h-72 overflow-y-auto space-y-2 pt-2 border-t border-cyan-500/20">
                  {docsList.length === 0 ? (
                    <div className="text-[11px] text-slate-400 p-2">No images or PDF/document records stored for this number.</div>
                  ) : (
                    docsList.map((docItem, dIdx) => (
                      <div key={`${docItem.chatKey}-${dIdx}`} className="p-2.5 rounded-xl bg-slate-900 border border-slate-800 space-y-1">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-bold text-amber-200 flex items-center gap-1.5">
                            {docItem.kind === 'document' ? <FileText className="w-3.5 h-3.5 text-cyan-400" /> : <ImageIcon className="w-3.5 h-3.5 text-amber-400" />}
                            <span>{docItem.senderName}: {docItem.title}</span>
                          </span>
                          <span className="text-[10px] text-slate-400">
                            {docItem.createdAt ? new Date(docItem.createdAt).toLocaleString() : '—'}
                          </span>
                        </div>
                        {docItem.summary && <div className="text-[11px] text-slate-300">{docItem.summary}</div>}
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div className="flex items-center gap-2 text-[10px] text-amber-300/80">
        <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
        <span>Strictly Developer Role Only — non-developer users cannot view or delete WhatsApp database archives.</span>
      </div>
    </div>
  );
}
