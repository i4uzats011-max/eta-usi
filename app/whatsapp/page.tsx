'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import WhatsappLiveChatViewer from '@/components/WhatsappLiveChatViewer';
import {
  ArrowLeft,
  Bot,
  Brain,
  CheckCircle2,
  Copy,
  EyeOff,
  Loader2,
  Lock,
  LogOut,
  Megaphone,
  MessageSquare,
  Phone,
  Power,
  QrCode,
  RefreshCw,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Users,
  VolumeX,
} from 'lucide-react';

interface WaState {
  isVercel: boolean;
  user?: { username: string; role: string; name?: string };
  status: 'loading' | 'syncing' | 'qr_ready' | 'pairing_ready' | 'connected' | 'stopped' | 'error' | 'local_only_redirect';
  detail: string;
  pairingCode?: string;
  loginMode?: 'qr' | 'pairing';
  pairingPhone?: string;
  accountOwnerPhone?: string;
  accountOwnerName?: string;
  connectedAt?: string;
  syncProgress?: string;
  pageHint?: string;
  botLogTail?: string[];
  dataSyncMode?: 'no_copy' | 'sync_all';
  updatedAt: string | null;
  botRunning: boolean;
  mlModeEnabled: boolean;
  confidenceThreshold: number;
  passiveLearnEnabled: boolean;
  antiLeakFirewallAlwaysOn: boolean;
  antiBanHumanBehaviorActive?: boolean;
  billingGroupName?: string;
  pendingNotificationCount?: number;
  pendingBroadcastCount?: number;
  broadcastContactsCount?: number;
  broadcastStats?: {
    summary: {
      total: number;
      sent: number;
      pending: number;
      notSent: number;
      chattedFirstCount: number;
      savedCount: number;
      sentLastHour: number;
      sentToday: number;
      hourlyCap: number;
      dailyCap: number;
    };
    rows: Array<{
      jobId: string;
      name: string;
      phone: string;
      chatKey: string;
      priorityTier: 1 | 2 | 3;
      priorityLabel: string;
      hasIncomingText: boolean;
      isSavedContact: boolean;
      languageStyle?: string;
      preferredLang?: string;
      messagePreview: string;
      status: 'sent' | 'queued' | 'not_sent';
      reason: string;
      queuedAt: string;
      processedAt: string | null;
    }>;
  };
  qrImageDataUrl: string | null;
  events: Array<{
    ts: string;
    kind: string;
    chat: string;
    question: string;
    reply: string;
    confidence: number;
    source: string;
  }>;
  pendingSilentChats: Array<{
    chatKey: string;
    question: string;
    confidence: number;
    ts: number;
    employeeInternalContext?: string;
    employeeSuggestedDraft?: string;
  }>;
  totalVectors: number;
  humanLearnedCount: number;
  recentVectors: Array<any>;
  syncedChats?: Array<any>;
  syncedProfiles?: Array<any>;
}

export default function PrivateWhatsappQrPage() {
  const [authChecking, setAuthChecking] = useState(true);
  const [isAuthenticated, setIsAuthenticated] = useState(false);

  // Private Employee ID Login Form
  const [employeeId, setEmployeeId] = useState('');
  const [password, setPassword] = useState('');
  const [loginError, setLoginError] = useState('');
  const [loggingIn, setLoggingIn] = useState(false);

  // WhatsApp Loading -> QR -> ML Reply System State
  const [waState, setWaState] = useState<WaState | null>(null);
  const [actionBusy, setActionBusy] = useState(false);

  // Manual Reply Box (for silent/unanswered chats + Employee Fast-Reply Assist)
  const [replyTargetChat, setReplyTargetChat] = useState('');
  const [replyTargetQuestion, setReplyTargetQuestion] = useState('');
  const [replyAssistContext, setReplyAssistContext] = useState('');
  const [manualReplyText, setManualReplyText] = useState('');
  const [sendingManual, setSendingManual] = useState(false);

  // Test ML Query Sandbox
  const [testInput, setTestInput] = useState('');
  const [testSenderPhone, setTestSenderPhone] = useState('');
  const [testOutput, setTestOutput] = useState<any>(null);
  const [testingMl, setTestingMl] = useState(false);

  // Dual Login Mode (QR Code vs Phone Number Pairing Code) & Privacy Data Mode (No-Copy Testing vs Full Sync)
  const [selectedLoginMode, setSelectedLoginMode] = useState<'qr' | 'pairing'>('qr');
  const [pairingPhoneInput, setPairingPhoneInput] = useState('');
  const [copiedCode, setCopiedCode] = useState(false);
  const [selectedDataSyncMode, setSelectedDataSyncMode] = useState<'no_copy' | 'sync_all'>('sync_all');
  const [syncModeInitialized, setSyncModeInitialized] = useState(false);
  const [purgeBusy, setPurgeBusy] = useState(false);
  const [purgeFeedback, setPurgeFeedback] = useState('');

  // 1-by-1 Anti-Ban Public Broadcast to All Mobile Numbers
  const [broadcastMessage, setBroadcastMessage] = useState('');
  const [customBroadcastNumbers, setCustomBroadcastNumbers] = useState('');
  const [broadcastContacts, setBroadcastContacts] = useState<Array<{
    phone: string;
    name: string;
    source: string;
    hasIncomingText?: boolean;
    isSavedContact?: boolean;
    priorityTier?: number;
    priorityLabel?: string;
  }>>([]);
  const [showBroadcastList, setShowBroadcastList] = useState(false);
  const [sendingBroadcast, setSendingBroadcast] = useState(false);
  const [broadcastFeedback, setBroadcastFeedback] = useState('');
  const [broadcastLanguageMode, setBroadcastLanguageMode] = useState<'auto_mix' | 'hindi' | 'hinglish' | 'casual_english' | 'proper_english'>('auto_mix');
  const [broadcastStatusFilter, setBroadcastStatusFilter] = useState<'all' | 'sent' | 'queued' | 'not_sent'>('all');

  const fetchState = useCallback(async () => {
    try {
      const res = await fetch('/api/local/whatsapp-qr', { cache: 'no-store' });
      if (res.status === 401) {
        setIsAuthenticated(false);
        setWaState(null);
        setAuthChecking(false);
        return;
      }
      const data = await res.json();
      if (res.ok && data.success) {
        setIsAuthenticated(true);
        setWaState(data);
        if (!syncModeInitialized && (data.dataSyncMode === 'no_copy' || data.dataSyncMode === 'sync_all')) {
          setSelectedDataSyncMode(data.dataSyncMode);
          setSyncModeInitialized(true);
        }
      }
    } catch {
      // ignore transient poll error
    } finally {
      setAuthChecking(false);
    }
  }, []);

  useEffect(() => {
    fetchState();
  }, [fetchState]);

  // Poll live WhatsApp Web Loading / QR / Decision events every 1.6s when authenticated
  useEffect(() => {
    if (!isAuthenticated) return;
    const timer = setInterval(fetchState, 1600);
    return () => clearInterval(timer);
  }, [isAuthenticated, fetchState]);

  const handleEmployeeLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError('');
    setLoggingIn(true);
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: employeeId.trim(), password }),
      });
      const data = await res.json();
      if (!res.ok) {
        setLoginError(data?.error || 'Invalid Employee ID or Password.');
        return;
      }
      setPassword('');
      // Immediately enter WhatsApp Loading state and fetch/launch local bot
      setIsAuthenticated(true);
      await fetch('/api/local/whatsapp-qr', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'start' }),
      }).catch(() => {});
      await fetchState();
    } catch {
      setLoginError('Unable to verify Employee ID.');
    } finally {
      setLoggingIn(false);
    }
  };

  const handleBotAction = async (action: string, extra: Record<string, any> = {}) => {
    setActionBusy(true);
    try {
      await fetch('/api/local/whatsapp-qr', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, ...extra }),
      });
      await fetchState();
    } finally {
      setActionBusy(false);
    }
  };

  const handlePurgeOldHistory = async (clearSession: boolean) => {
    setPurgeBusy(true);
    setPurgeFeedback('');
    try {
      const res = await fetch('/api/local/whatsapp-qr', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'purge_old_history',
          clearSession,
          restartBot: true,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.success) {
        setSelectedDataSyncMode('sync_all');
        setPurgeFeedback(
          clearSession
            ? `✅ पुरानी चैट हिस्ट्री (${data.deletedVectors || 0} vectors, ${data.deletedProfiles || 0} profiles) डिलीट कर दी गई है और नया QR सेशन शुरू हो रहा है (VIP नंबर सुरक्षित हैं)।`
            : `✅ पुरानी चैट हिस्ट्री (${data.deletedVectors || 0} vectors, ${data.deletedProfiles || 0} profiles) डिलीट हो गई है। मौजूदा लॉगिन अब नए सिरे से सभी कॉन्टैक्ट्स व चैट डाउनलोड करेगा (VIP नंबर सुरक्षित हैं)।`,
        );
        await fetchState();
      } else {
        setPurgeFeedback(`⚠️ ${data?.error || 'Could not clear history.'}`);
      }
    } finally {
      setPurgeBusy(false);
    }
  };

  const handleSendManualReply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!replyTargetChat.trim() || !manualReplyText.trim()) return;
    setSendingManual(true);
    try {
      const res = await fetch('/api/local/whatsapp-qr', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'manual_reply',
          chatKey: replyTargetChat.trim(),
          questionText: replyTargetQuestion.trim(),
          replyText: manualReplyText.trim(),
        }),
      });
      if (res.ok) {
        setManualReplyText('');
        setReplyTargetQuestion('');
        await fetchState();
      }
    } finally {
      setSendingManual(false);
    }
  };

  const handleTestMlQuery = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!testInput.trim()) return;
    setTestingMl(true);
    try {
      const res = await fetch('/api/local/whatsapp-qr', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'test_query',
          messageText: testInput.trim(),
          senderPhone: testSenderPhone.trim(),
        }),
      });
      const data = await res.json();
      setTestOutput(data?.testResult || null);
    } finally {
      setTestingMl(false);
    }
  };

  const handleLoadBroadcastNumbers = async () => {
    try {
      const res = await fetch('/api/local/whatsapp-qr', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'get_broadcast_numbers' }),
      });
      const data = await res.json();
      if (data?.success && Array.isArray(data.contacts)) {
        setBroadcastContacts(data.contacts);
        setShowBroadcastList(true);
      }
    } catch {
      // ignore
    }
  };

  const handleSendPublicBroadcast = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!broadcastMessage.trim()) return;
    setSendingBroadcast(true);
    setBroadcastFeedback('');
    try {
      const res = await fetch('/api/local/whatsapp-qr', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'send_public_broadcast',
          messageText: broadcastMessage.trim(),
          customNumbers: customBroadcastNumbers.trim(),
          languageMode: broadcastLanguageMode,
        }),
      });
      const data = await res.json();
      if (res.ok && data?.success) {
        setBroadcastFeedback(
          data.botRunning === false
            ? `✅ Queued ${data.queuedCount} numbers, ⚠️ par WhatsApp bot abhi RUNNING nahi hai — upar Connect/Start Bot chalane par hi yeh queue 1-by-1 send hogi.`
            : `✅ Queued ${data.queuedCount} numbers for 1-by-1 Anti-Ban sending (typing keystroke-by-keystroke with 55–135s+ gaps in VPS background).`,
        );
        setBroadcastMessage('');
        await fetchState();
      } else {
        setBroadcastFeedback(`⚠️ ${data?.error || 'Could not queue broadcast.'}`);
      }
    } finally {
      setSendingBroadcast(false);
    }
  };

  const handleLogout = async () => {
    await fetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
    setIsAuthenticated(false);
    setWaState(null);
  };

  // Screen 0: Initial Session Verification
  if (authChecking) {
    return (
      <div className="min-h-screen bg-slate-950 text-white flex flex-col items-center justify-center p-6">
        <Loader2 className="w-10 h-10 text-emerald-400 animate-spin mb-4" />
        <p className="text-sm font-mono text-slate-300">Checking Private Employee Session...</p>
      </div>
    );
  }

  // Screen 1: STRICT PRIVATE EMPLOYEE-ID LOGIN GATE (Public Access ALWAYS Blocked!)
  if (!isAuthenticated) {
    return (
      <div className="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-emerald-950 text-white flex items-center justify-center p-4">
        <div className="w-full max-w-md bg-slate-900/95 border border-emerald-500/30 rounded-3xl p-7 shadow-2xl space-y-6">
          <div className="flex items-center justify-between">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-rose-500/15 border border-rose-500/40 text-rose-300 text-[11px] font-bold uppercase tracking-wider">
              <Lock className="w-3.5 h-3.5" />
              <span>Private Only · No Public Access</span>
            </div>
            <Link href="/" className="text-xs text-slate-400 hover:text-white flex items-center gap-1">
              <ArrowLeft className="w-3.5 h-3.5" /> Public Site
            </Link>
          </div>

          <div className="space-y-1.5">
            <h1 className="text-2xl font-black tracking-tight flex items-center gap-2.5">
              <QrCode className="w-7 h-7 text-emerald-400" />
              <span>WhatsApp QR &amp; ML Portal</span>
            </h1>
            <p className="text-xs text-slate-400 leading-relaxed">
              अपनी <strong className="text-emerald-300">Employee ID</strong> व पासवर्ड डालें। सत्यापन के तुरंत बाद
              WhatsApp Loading स्क्रीन और लोकल मशीन का QR कोड खुलेगा। पब्लिक यूज़र्स इस पेज को एक्सेस नहीं कर सकते।
            </p>
          </div>

          <form onSubmit={handleEmployeeLogin} className="space-y-4">
            <div>
              <label className="block text-xs font-bold uppercase tracking-wider text-slate-300 mb-1.5">
                Employee ID / Username
              </label>
              <input
                type="text"
                required
                value={employeeId}
                onChange={(e) => setEmployeeId(e.target.value)}
                placeholder="Enter Employee ID (e.g. sales_head / staff / admin)"
                className="w-full px-4 py-2.5 rounded-xl bg-slate-950 border border-slate-700 focus:border-emerald-400 outline-none text-sm text-white"
              />
            </div>

            <div>
              <label className="block text-xs font-bold uppercase tracking-wider text-slate-300 mb-1.5">
                Employee Password
              </label>
              <input
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full px-4 py-2.5 rounded-xl bg-slate-950 border border-slate-700 focus:border-emerald-400 outline-none text-sm text-white"
              />
            </div>

            {loginError && (
              <div className="p-3 rounded-xl bg-rose-500/15 border border-rose-500/40 text-xs text-rose-300 font-semibold">
                {loginError}
              </div>
            )}

            <button
              type="submit"
              disabled={loggingIn}
              className="w-full py-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-sm flex items-center justify-center gap-2 transition disabled:opacity-60 cursor-pointer"
            >
              {loggingIn ? <Loader2 className="w-4 h-4 animate-spin" /> : <Lock className="w-4 h-4" />}
              <span>{loggingIn ? 'Verifying Employee ID...' : 'Verify Employee ID & Load WhatsApp QR'}</span>
            </button>
          </form>

          <div className="pt-2 border-t border-slate-800 text-[11px] text-slate-400 flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-cyan-400 shrink-0" />
            <span>Private Access Always Enforced · Anti-Leak ML Guard Active</span>
          </div>
        </div>
      </div>
    );
  }

  const status = waState?.status || 'loading';
  const isModelDataShareConsented = selectedDataSyncMode === 'sync_all';

  const handleToggleModelShareConsent = async (checked: boolean) => {
    const nextMode: 'sync_all' | 'no_copy' = checked ? 'sync_all' : 'no_copy';
    setSelectedDataSyncMode(nextMode);
    setSyncModeInitialized(true);
    if (status !== 'stopped' && status !== 'error') {
      await handleBotAction(checked ? 'trigger_full_sync' : 'set_config', { dataSyncMode: nextMode });
    }
  };

  const modelShareConsentBox = (
    <label className="block max-w-sm mx-auto p-3 rounded-xl bg-slate-950 border border-slate-700/80 hover:border-cyan-500/50 transition text-left cursor-pointer space-y-1.5">
      <div className="flex items-start gap-2.5">
        <input
          type="checkbox"
          checked={isModelDataShareConsented}
          disabled={actionBusy}
          onChange={(e) => handleToggleModelShareConsent(e.target.checked)}
          className="mt-0.5 w-4 h-4 accent-cyan-400 cursor-pointer shrink-0"
        />
        <div className="space-y-1">
          <div className="text-[11px] font-black text-white">
            Share WhatsApp data to train ML model &amp; sync contacts/chats/images/documents
          </div>
          <p className="text-[10px] leading-relaxed text-slate-300">
            {isModelDataShareConsented ? (
              <span className="text-emerald-300 font-bold">
                ✅ टिक किया गया (Full Sync ON): लॉगिन होते ही कॉन्टैक्ट्स, चैट्स, इमेज और डॉक्यूमेंट्स (PDF/Excel/Word/TXT) मॉडल को सिखाने व क्लाइंट लिंकिंग के लिए सेव होंगे।
              </span>
            ) : (
              <span className="text-amber-300">
                🧪 अभी बिना टिक (Testing / Bot Only Mode): केवल QR स्कैन करें और बॉट लाइव जवाब देगा — सर्वर पर कोई चैट, कॉन्टैक्ट, इमेज या डॉक्यूमेंट कॉपी नहीं होगा (Zero DB Copy)।
              </span>
            )}
          </p>
        </div>
      </div>
    </label>
  );

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 p-4 sm:p-6">
      <div className="max-w-7xl mx-auto space-y-6">
        {/* Top Private Security Header */}
        <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="p-2.5 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-400">
              <QrCode className="w-6 h-6" />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h1 className="text-lg font-black text-white">Local WhatsApp Web QR &amp; ML Reply System</h1>
                <span className="px-2 py-0.5 rounded-full bg-rose-500/20 border border-rose-500/40 text-rose-300 text-[10px] font-bold uppercase">
                  Private Only · Verified: {waState?.user?.username || 'Employee'}
                </span>
                <span className="px-2 py-0.5 rounded-full bg-cyan-500/20 border border-cyan-500/40 text-cyan-300 text-[10px] font-bold uppercase flex items-center gap-1">
                  <ShieldCheck className="w-3 h-3" /> Anti-Leak ML Always ON
                </span>
                <span
                  className={`px-2 py-0.5 rounded-full text-[10px] font-black uppercase border ${
                    status === 'connected'
                      ? 'bg-emerald-500/20 border-emerald-400/50 text-emerald-300'
                      : status === 'syncing'
                      ? 'bg-cyan-500/20 border-cyan-400/50 text-cyan-200'
                      : status === 'qr_ready'
                      ? 'bg-amber-500/20 border-amber-400/50 text-amber-200'
                      : 'bg-slate-800 border-slate-700 text-slate-300'
                  }`}
                >
                  {status === 'connected'
                    ? `CONNECTED${waState?.accountOwnerPhone ? ` · +${waState.accountOwnerPhone}` : ''}`
                    : status === 'syncing'
                    ? `LOGGED IN · SYNCING CHATS${waState?.accountOwnerPhone ? ` (+${waState.accountOwnerPhone})` : ''}`
                    : status === 'qr_ready'
                    ? 'QR READY TO SCAN'
                    : status === 'pairing_ready'
                    ? 'PAIRING CODE READY'
                    : waState?.botRunning
                    ? 'BOT LOADING'
                    : 'BOT STOPPED'}
                </span>
              </div>
              <p className="text-xs text-slate-400">
                ML Rule: <strong className="text-emerald-300">Reply ONLY if safe &amp; known &ge; {Math.round((waState?.confidenceThreshold || 0.50) * 100)}%</strong> · <strong className="text-cyan-300">100% Party Match Guard</strong> · <strong className="text-amber-300">Human Anti-Ban Cadence</strong> ({waState?.pendingNotificationCount ?? 0} queued alerts)
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <Link
              href="/admin"
              className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-bold text-slate-200 flex items-center gap-1.5"
            >
              <ArrowLeft className="w-3.5 h-3.5" /> Admin
            </Link>
            <button
              onClick={handleLogout}
              className="px-3 py-1.5 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-xs font-bold text-rose-300 flex items-center gap-1.5 cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" /> Lock / Logout
            </button>
          </div>
        </div>

        {/* STAGE A / B / C: WhatsApp Loading Screen OR QR Code OR Connected Control */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Left Panel (5 cols): Loading -> QR -> Connected Session */}
          <div className="lg:col-span-5 bg-slate-900 border border-slate-800 rounded-2xl p-6 flex flex-col justify-between space-y-5">
            {waState?.isVercel ? (
              <div className="py-10 text-center space-y-4">
                <ShieldAlert className="w-12 h-12 text-amber-400 mx-auto" />
                <h2 className="text-base font-black text-white">Local Machine Required for WhatsApp QR</h2>
                <p className="text-xs text-slate-400 max-w-sm mx-auto leading-relaxed">
                  आप अभी Cloud (Vercel) URL पर हैं। WhatsApp Web QR केवल आपके लोकल 24/7 सर्वर पर खुलता है ताकि Vercel पर कोई डेटा लीक या बन न हो।
                </p>
                <a
                  href="http://127.0.0.1:3099/whatsapp"
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-500 text-slate-950 font-black text-xs hover:bg-emerald-400"
                >
                  Open Local Machine WhatsApp QR (127.0.0.1:3099)
                </a>
              </div>
            ) : status === 'connected' ? (
              <div className="space-y-4">
                <div className="p-4 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 flex items-start gap-3">
                  <CheckCircle2 className="w-8 h-8 text-emerald-400 shrink-0 mt-0.5" />
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-black text-emerald-300">WhatsApp Web Connected 24/7 on VPS</span>
                      <span className="px-2.5 py-0.5 rounded-full bg-emerald-500/25 border border-emerald-400/50 text-emerald-100 font-mono text-[11px] font-black">
                        {waState?.accountOwnerPhone
                          ? `Logged In Mobile: +${waState.accountOwnerPhone}${waState?.accountOwnerName ? ` (${waState.accountOwnerName})` : ''}`
                          : 'Logged In · Fetching Mobile Number...'}
                      </span>
                      <span className="px-2 py-0.5 rounded-full bg-cyan-500/15 border border-cyan-500/30 text-cyan-300 text-[10px] font-bold">
                        24/7 Background Active · Safe to close tab or PC
                      </span>
                    </div>
                    <div className="text-xs text-slate-300">{waState?.detail || 'Listening for incoming unread chats & images...'}</div>
                    {waState?.syncProgress && (
                      <div className="text-[11px] font-mono text-cyan-300">{waState.syncProgress}</div>
                    )}
                  </div>
                </div>

                {/* Full Contact & Chat Web-Scraping Sync Status */}
                <div className="p-4 rounded-2xl bg-slate-950 border border-cyan-500/30 space-y-2.5">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div>
                      <div className="text-xs font-black text-white flex items-center gap-1.5">
                        <Users className="w-4 h-4 text-cyan-400" />
                        <span>Full Contact &amp; Chat Web-Scraping Sync</span>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-black ${
                            waState?.dataSyncMode !== 'no_copy'
                              ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                              : 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                          }`}
                        >
                          {waState?.dataSyncMode !== 'no_copy' ? 'SYNC ALL: ON' : 'NO-COPY: 0 DB SYNC'}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-400 mt-0.5">
                        {(waState?.syncedProfiles || []).length} Contacts/Profiles · {(waState?.syncedChats || []).length} Known Chats · {waState?.totalVectors ?? 0} Vectors saved in PostgreSQL
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        disabled={actionBusy}
                        onClick={() => {
                          setSelectedDataSyncMode('sync_all');
                          handleBotAction('trigger_full_sync', { dataSyncMode: 'sync_all' });
                        }}
                        className="px-2.5 py-1.5 rounded-xl bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-500/40 text-cyan-200 text-[11px] font-black flex items-center gap-1 cursor-pointer disabled:opacity-50"
                      >
                        <RefreshCw className="w-3 h-3" /> Re-Scrape All Now
                      </button>
                      <button
                        disabled={actionBusy}
                        onClick={() => {
                          const nextMode = waState?.dataSyncMode === 'no_copy' ? 'sync_all' : 'no_copy';
                          setSelectedDataSyncMode(nextMode);
                          handleBotAction(nextMode === 'sync_all' ? 'trigger_full_sync' : 'set_config', { dataSyncMode: nextMode });
                        }}
                        className="px-2.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 text-[11px] font-bold cursor-pointer disabled:opacity-50"
                      >
                        {waState?.dataSyncMode === 'no_copy' ? 'Enable Full Sync' : 'Switch to No-Copy'}
                      </button>
                    </div>
                  </div>
                  <p className="text-[10px] text-slate-500">
                    Session &amp; scraped chats stay saved on VPS even if you close this tab, shut down your PC, or disconnect WhatsApp. Only Developer Tab (/admin/visitors) can delete data per mobile number.
                  </p>
                </div>

                {/* ML Mode, Human Learning & Strict Silent Toggle */}
                <div className="p-4 rounded-2xl bg-slate-950 border border-slate-800 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <div className="text-xs font-black text-white flex items-center gap-1.5">
                        <Bot className="w-4 h-4 text-cyan-400" />
                        <span>ML Auto-Reply + Human Co-Pilot</span>
                      </div>
                      <p className="text-[11px] text-slate-400">
                        Reply if confident (&ge;{Math.round((waState?.confidenceThreshold || 0.50) * 100)}%) &amp; 100% party matched
                      </p>
                    </div>
                    <button
                      onClick={() => handleBotAction('set_config', { mlModeEnabled: !waState?.mlModeEnabled })}
                      className={`px-3 py-1.5 rounded-xl text-xs font-black transition cursor-pointer ${
                        waState?.mlModeEnabled
                          ? 'bg-emerald-500 text-slate-950'
                          : 'bg-slate-800 text-slate-300 border border-slate-700'
                      }`}
                    >
                      {waState?.mlModeEnabled ? 'ML AUTO-REPLY: ON' : 'MANUAL ONLY (AUTO OFF)'}
                    </button>
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-800/80">
                    <div>
                      <div className="text-xs font-bold text-emerald-300 flex items-center gap-1.5">
                        <Brain className="w-3.5 h-3.5" />
                        <span>Learn From Human Replies (Continuous)</span>
                      </div>
                      <p className="text-[10px] text-slate-400">
                        Watches your/team&apos;s manual WhatsApp replies &amp; teaches local RAG + Ollama style
                      </p>
                    </div>
                    <button
                      onClick={() => handleBotAction('set_config', { passiveLearnEnabled: !(waState?.passiveLearnEnabled ?? true) })}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-black transition cursor-pointer ${
                        (waState?.passiveLearnEnabled ?? true)
                          ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                          : 'bg-slate-800 text-slate-400 border border-slate-700'
                      }`}
                    >
                      {(waState?.passiveLearnEnabled ?? true) ? 'LEARNING: ON' : 'LEARNING: OFF'}
                    </button>
                  </div>

                  <div className="pt-2 border-t border-slate-800/80 space-y-1.5">
                    <label className="block text-[11px] font-bold text-cyan-300">
                      Dispatcher Auto-Bill Group Name / Keyword (e.g. Bill, Dispatch Billing):
                    </label>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        defaultValue={waState?.billingGroupName || 'bill'}
                        onBlur={(e) => {
                          const v = e.target.value.trim();
                          if (v && v !== (waState?.billingGroupName || 'bill')) {
                            handleBotAction('set_config', { billingGroupName: v });
                          }
                        }}
                        placeholder="e.g. Bill, Dispatch Group"
                        className="flex-1 px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white"
                      />
                      <span className="text-[10px] text-slate-400 self-center">Auto-detects Vehicle+Container+Marka too</span>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2 pt-2 border-t border-slate-800/80 text-center">
                    <div className="p-2.5 rounded-xl bg-slate-900">
                      <div className="text-lg font-black text-cyan-300">{waState?.totalVectors ?? 0}</div>
                      <div className="text-[10px] text-slate-400 uppercase">Total Q&amp;A Vectors</div>
                    </div>
                    <div className="p-2.5 rounded-xl bg-slate-900">
                      <div className="text-lg font-black text-emerald-300">{waState?.humanLearnedCount ?? 0}</div>
                      <div className="text-[10px] text-slate-400 uppercase">Learned From Human</div>
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap gap-2">
                  <button
                    disabled={actionBusy || purgeBusy}
                    onClick={() => handlePurgeOldHistory(false)}
                    className="w-full py-2 px-3 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/40 text-rose-200 text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    {purgeBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                    <span>Delete Old History Only &amp; Re-Sync Current Number (VIP Safe)</span>
                  </button>
                  <button
                    disabled={actionBusy || purgeBusy}
                    onClick={() => handleBotAction('restart_qr', { clearSession: true, dataSyncMode: selectedDataSyncMode })}
                    className="flex-1 py-2 px-3 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-300 text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" /> Re-Scan New QR
                  </button>
                  <button
                    disabled={actionBusy}
                    onClick={() => handleBotAction('stop')}
                    className="py-2 px-3 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/40 text-rose-300 text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Power className="w-3.5 h-3.5" /> Stop Bot
                  </button>
                </div>
                {purgeFeedback && (
                  <div className="p-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-[11px] text-emerald-200">
                    {purgeFeedback}
                  </div>
                )}
              </div>
            ) : status === 'pairing_ready' && waState?.pairingCode ? (
              <div className="text-center space-y-4">
                <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-cyan-500/15 border border-cyan-500/40 text-cyan-300 text-xs font-bold">
                  <Phone className="w-4 h-4" /> Mode 2: Phone Number Pairing Code Ready
                </div>
                <div className="bg-slate-950 border-2 border-cyan-400/50 rounded-2xl p-6 shadow-xl space-y-3">
                  <div className="text-3xl font-black font-mono tracking-[0.25em] text-white select-all">
                    {waState.pairingCode}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard?.writeText(waState.pairingCode || '');
                      setCopiedCode(true);
                      setTimeout(() => setCopiedCode(false), 2000);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-cyan-500/20 hover:bg-cyan-500/30 text-cyan-200 text-xs font-bold cursor-pointer"
                  >
                    <Copy className="w-3.5 h-3.5" /> {copiedCode ? 'Copied!' : 'Copy Pairing Code'}
                  </button>
                </div>
                <p className="text-xs text-slate-300 max-w-sm mx-auto leading-relaxed">
                  फ़ोन में <strong>WhatsApp &rarr; Linked Devices &rarr; Link a Device &rarr; Link with phone number instead</strong> में जाकर यह 8-अक्षर का कोड डालें।
                </p>
                {modelShareConsentBox}
                <div className="flex gap-2 justify-center flex-wrap">
                  <button
                    disabled={actionBusy}
                    onClick={() => {
                      setSelectedLoginMode('qr');
                      handleBotAction('restart_qr', {
                        clearSession: true,
                        loginMode: 'qr',
                        pairingPhone: '',
                        dataSyncMode: selectedDataSyncMode,
                      });
                    }}
                    className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-bold text-slate-200 flex items-center gap-1.5 cursor-pointer"
                  >
                    <QrCode className="w-3.5 h-3.5" /> Switch to QR Mode
                  </button>
                  <button
                    disabled={actionBusy}
                    onClick={() => handleBotAction('stop')}
                    className="px-3 py-1.5 rounded-xl bg-rose-500/15 text-rose-300 text-xs font-bold cursor-pointer"
                  >
                    Stop
                  </button>
                </div>
              </div>
            ) : status === 'qr_ready' && waState?.qrImageDataUrl ? (
              <div className="text-center space-y-4">
                <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 text-xs font-bold">
                  <QrCode className="w-4 h-4" /> Mode 1: Scan Live WhatsApp QR Code
                </div>
                <div className="bg-white p-4 rounded-2xl inline-block shadow-xl">
                  <img
                    src={waState.qrImageDataUrl}
                    alt="WhatsApp Web QR Code"
                    className="w-60 h-60 object-contain mx-auto"
                  />
                </div>
                <p className="text-xs text-slate-300 max-w-sm mx-auto leading-relaxed">
                  फ़ोन में <strong>WhatsApp &rarr; Linked Devices &rarr; Link a Device</strong> खोलकर इस QR को स्कैन करें, या नीचे Mobile Number Mode चुनें।
                </p>
                {modelShareConsentBox}
                <div className="p-3 rounded-xl bg-slate-950 border border-slate-800 space-y-2 text-left">
                  <div className="text-[11px] font-bold text-cyan-300 flex items-center gap-1.5">
                    <Phone className="w-3.5 h-3.5" /> Switch to Mode 2: Link with Mobile Number Pairing Code
                  </div>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={pairingPhoneInput}
                      onChange={(e) => setPairingPhoneInput(e.target.value)}
                      placeholder="+91 98XXXXXXXX"
                      className="flex-1 px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white outline-none"
                    />
                    <button
                      type="button"
                      disabled={actionBusy || !pairingPhoneInput.trim()}
                      onClick={() => {
                        setSelectedLoginMode('pairing');
                        handleBotAction('restart_qr', {
                          clearSession: true,
                          loginMode: 'pairing',
                          pairingPhone: pairingPhoneInput.trim(),
                          dataSyncMode: selectedDataSyncMode,
                        });
                      }}
                      className="px-3 py-1.5 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-black text-xs cursor-pointer disabled:opacity-50"
                    >
                      Get Code
                    </button>
                  </div>
                </div>
                <div className="flex gap-2 justify-center">
                  <button
                    disabled={actionBusy}
                    onClick={() => handleBotAction('restart_qr', { loginMode: 'qr', dataSyncMode: selectedDataSyncMode })}
                    className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-bold text-slate-200 flex items-center gap-1.5 cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" /> Refresh QR
                  </button>
                  <button
                    disabled={actionBusy}
                    onClick={() => handleBotAction('stop')}
                    className="px-3 py-1.5 rounded-xl bg-rose-500/15 text-rose-300 text-xs font-bold cursor-pointer"
                  >
                    Stop
                  </button>
                </div>
              </div>
            ) : (
              /* WHATSAPP DUAL-MODE LOADING / SYNCING & LAUNCHER */
              <div className="py-5 text-center space-y-4">
                <div className="relative w-16 h-16 mx-auto">
                  <div className="absolute inset-0 rounded-full border-4 border-emerald-500/20" />
                  <div className={`absolute inset-0 rounded-full border-4 ${status === 'syncing' ? 'border-cyan-400' : 'border-emerald-400'} border-t-transparent ${status === 'loading' || status === 'syncing' ? 'animate-spin' : ''}`} />
                  <MessageSquare className={`w-7 h-7 ${status === 'syncing' ? 'text-cyan-400' : 'text-emerald-400'} absolute inset-0 m-auto`} />
                </div>
                <div className="space-y-1.5">
                  <h2 className="text-base font-black text-white">
                    {status === 'stopped'
                      ? 'WhatsApp VPS Session — Mode & Privacy Setup'
                      : status === 'error'
                      ? 'WhatsApp Session Error'
                      : status === 'syncing'
                      ? 'WhatsApp Logged In! Syncing Chats & Contacts...'
                      : 'WhatsApp Web Loading (Generating QR)...'}
                  </h2>
                  {waState?.accountOwnerPhone && (
                    <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/20 border border-emerald-400/40 text-emerald-200 font-mono text-xs font-black">
                      Connected Mobile: +{waState.accountOwnerPhone}
                    </div>
                  )}
                  <p className={`text-xs max-w-sm mx-auto break-words ${status === 'error' ? 'text-rose-300' : status === 'syncing' ? 'text-cyan-200' : 'text-slate-400'}`}>
                    {status === 'stopped'
                      ? 'नीचे Full Sync (डिफ़ॉल्ट ON) या No-Copy टेस्टिंग मोड चुनकर QR / Phone Code से लॉगिन करें।'
                      : waState?.detail || 'Launching Chromium on Hostinger VPS & rendering WhatsApp QR...'}
                  </p>
                </div>

                {/* Explicit Model Data-Sharing Consent Checkbox */}
                {modelShareConsentBox}

                <div className="grid grid-cols-2 gap-2 max-w-sm mx-auto">
                  <button
                    type="button"
                    onClick={() => setSelectedLoginMode('qr')}
                    className={`py-2 px-3 rounded-xl text-xs font-black border flex items-center justify-center gap-1.5 cursor-pointer ${
                      selectedLoginMode === 'qr'
                        ? 'bg-emerald-500/20 border-emerald-400 text-emerald-300'
                        : 'bg-slate-950 border-slate-800 text-slate-400'
                    }`}
                  >
                    <QrCode className="w-3.5 h-3.5" /> Mode 1: QR Scan
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedLoginMode('pairing')}
                    className={`py-2 px-3 rounded-xl text-xs font-black border flex items-center justify-center gap-1.5 cursor-pointer ${
                      selectedLoginMode === 'pairing'
                        ? 'bg-cyan-500/20 border-cyan-400 text-cyan-300'
                        : 'bg-slate-950 border-slate-800 text-slate-400'
                    }`}
                  >
                    <Phone className="w-3.5 h-3.5" /> Mode 2: Phone Code
                  </button>
                </div>
                {selectedLoginMode === 'pairing' && (
                  <div className="max-w-sm mx-auto">
                    <input
                      type="text"
                      value={pairingPhoneInput}
                      onChange={(e) => setPairingPhoneInput(e.target.value)}
                      placeholder="Enter WhatsApp Mobile No (e.g. +91 98XXXXXXXX)"
                      className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-cyan-500/40 text-xs text-white text-center outline-none focus:border-cyan-400"
                    />
                  </div>
                )}
                <div className="flex flex-wrap gap-2 justify-center">
                  <button
                    disabled={actionBusy || purgeBusy || (selectedLoginMode === 'pairing' && !pairingPhoneInput.trim())}
                    onClick={() =>
                      handleBotAction(status === 'stopped' || status === 'error' ? 'start' : 'restart_qr', {
                        loginMode: selectedLoginMode,
                        pairingPhone: selectedLoginMode === 'pairing' ? pairingPhoneInput.trim() : '',
                        dataSyncMode: selectedDataSyncMode,
                      })
                    }
                    className="px-4 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-xs flex items-center gap-2 cursor-pointer disabled:opacity-50"
                  >
                    {actionBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Power className="w-4 h-4" />}
                    <span>
                      {selectedLoginMode === 'pairing'
                        ? 'Connect via 8-Digit Phone Pairing Code'
                        : status === 'stopped' || status === 'error'
                        ? 'Launch WhatsApp QR on VPS'
                        : 'Reload WhatsApp QR'}
                    </span>
                  </button>
                  <button
                    type="button"
                    disabled={actionBusy || purgeBusy}
                    onClick={() => handlePurgeOldHistory(true)}
                    className="px-3.5 py-2.5 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/40 text-rose-200 font-bold text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    {purgeBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                    <span>Clear Old History &amp; Fresh QR</span>
                  </button>
                </div>

                {purgeFeedback && (
                  <div className="p-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-[11px] text-emerald-200 max-w-md mx-auto">
                    {purgeFeedback}
                  </div>
                )}

                {Array.isArray(waState?.botLogTail) && waState.botLogTail.length > 0 && (
                  <div className="mt-2 p-2.5 rounded-xl bg-slate-950 border border-slate-800 text-left max-w-md mx-auto space-y-1">
                    <div className="text-[10px] font-bold text-slate-400 uppercase flex items-center justify-between">
                      <span>Live VPS Bot Diagnostic Logs</span>
                      <span className="font-mono">{waState?.botRunning ? 'PID Active' : 'Idle'}</span>
                    </div>
                    <pre className="text-[10px] font-mono text-slate-300 whitespace-pre-wrap break-all max-h-28 overflow-y-auto leading-tight">
                      {waState.botLogTail.slice(-10).join('\n')}
                    </pre>
                  </div>
                )}
              </div>
            )}

            {/* Live Anti-Leak + ML Test Sandbox */}
            <div className="pt-4 border-t border-slate-800 space-y-2.5">
              <div className="text-xs font-black text-cyan-300 flex items-center gap-1.5">
                <Sparkles className="w-4 h-4" />
                <span>Test ML Reply &amp; Anti-Leak Guard (Know = Reply, Unsure = NO REPLY)</span>
              </div>
              <form onSubmit={handleTestMlQuery} className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  value={testSenderPhone}
                  onChange={(e) => setTestSenderPhone(e.target.value)}
                  placeholder="Phone (opt: 8383897299 = VIP)"
                  className="sm:w-44 px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white font-mono outline-none focus:border-cyan-400"
                />
                <input
                  type="text"
                  value={testInput}
                  onChange={(e) => setTestInput(e.target.value)}
                  placeholder='Try "RS-21-1045 status" or "container no / BL / rate / route" (blocks private!)'
                  className="flex-1 px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white outline-none focus:border-cyan-400"
                />
                <button
                  type="submit"
                  disabled={testingMl}
                  className="px-3 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-black text-xs cursor-pointer"
                >
                  {testingMl ? '...' : 'Test'}
                </button>
              </form>
              {testOutput && (
                <div
                  className={`p-3 rounded-xl border text-xs space-y-1 ${
                    testOutput.shouldReply
                      ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200'
                      : 'bg-amber-500/10 border-amber-500/30 text-amber-200'
                  }`}
                >
                  <div className="flex items-center justify-between font-bold">
                    <span>
                      {testOutput.shouldReply ? '✅ WOULD REPLY' : '🤫 NO REPLY (STAY SILENT)'}
                    </span>
                    <span className="font-mono text-[11px]">
                      Conf: {Math.round((testOutput.confidenceScore || 0) * 100)}% · {testOutput.replySource}
                    </span>
                  </div>
                  <p className="text-[11px] opacity-90">{testOutput.replyText || testOutput.reason}</p>
                  {testOutput.employeeInternalContext && (
                    <div className="mt-1.5 p-2 rounded-lg bg-slate-950/90 border border-cyan-500/30 text-[11px] text-cyan-200">
                      <span className="font-bold text-cyan-300">Employee-Only Ref (Not sent to client): </span>
                      {testOutput.employeeInternalContext}
                    </div>
                  )}
                  {testOutput.employeeSuggestedDraft && (
                    <div className="text-[11px] text-emerald-300/90">
                      <span className="font-bold">Suggested Fast Draft: </span>
                      {testOutput.employeeSuggestedDraft}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Right Panel (7 cols): Logged-In Reply System, Silent Queue & Decision Feed */}
          <div className="lg:col-span-7 space-y-6">
            {/* Public Message 1-by-1 Anti-Ban Broadcast Box */}
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-4">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <div>
                  <h2 className="text-sm font-black text-white flex items-center gap-2">
                    <Megaphone className="w-4 h-4 text-amber-400" />
                    <span>Public Bulk Broadcast (All Saved &amp; Scraped Mobile Numbers · 1-by-1 Anti-Ban Typing)</span>
                  </h2>
                  <p className="text-[11px] text-slate-400 mt-0.5">
                    Types keystroke-by-keystroke (55–135s+ gaps &amp; breaks) alongside live human/ML chat replies in VPS background — runs 24/7 even after closing this tab or shutting down your PC.
                  </p>
                </div>
                <div className="flex items-center gap-2 text-[11px] font-mono">
                  <span className="px-2 py-0.5 rounded bg-slate-950 border border-slate-700 text-cyan-300">
                    <Users className="w-3 h-3 inline mr-1" />
                    {waState?.broadcastContactsCount ?? 0} Numbers Found
                  </span>
                  {(waState?.pendingBroadcastCount ?? 0) > 0 && (
                    <span className="px-2 py-0.5 rounded bg-amber-500/20 border border-amber-500/40 text-amber-300">
                      {waState?.pendingBroadcastCount} Pending in Queue
                    </span>
                  )}
                </div>
              </div>

              <form onSubmit={handleSendPublicBroadcast} className="space-y-3">
                <textarea
                  rows={3}
                  value={broadcastMessage}
                  onChange={(e) => setBroadcastMessage(e.target.value)}
                  placeholder="यहाँ मैसेज लिखें — हर किसी को नाम, मोबाइल नंबर (आगे-पीछे स्पेसिंग) व Ollama से थोड़ा अलग-अलग टेक्स्ट बनकर (मूल बात वही रखते हुए) 5.5–14s टाइपिंग और एंटी-बैन डिले के साथ भेजा जाएगा। आप {name}, {phone}, {greeting}, {नमस्ते|हलो} भी लिख सकते हैं..."
                  className="w-full px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white outline-none focus:border-amber-400"
                />
                <input
                  type="text"
                  value={customBroadcastNumbers}
                  onChange={(e) => setCustomBroadcastNumbers(e.target.value)}
                  placeholder="Optional extra mobile numbers (comma-separated, e.g. 9811XXXXXX, 9820XXXXXX)"
                  className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white outline-none focus:border-amber-400"
                />
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] font-bold text-slate-400 mr-1">Language Style:</span>
                  {(
                    [
                      ['auto_mix', 'Auto Mix (4 Languages)'],
                      ['hindi', 'Hindi (हिंदी)'],
                      ['hinglish', 'Hinglish'],
                      ['casual_english', 'Casual English'],
                      ['proper_english', 'Proper English'],
                    ] as const
                  ).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => setBroadcastLanguageMode(val)}
                      className={`px-2.5 py-1 rounded-lg border text-[11px] font-semibold cursor-pointer ${
                        broadcastLanguageMode === val
                          ? 'bg-amber-500/20 border-amber-400 text-amber-200'
                          : 'bg-slate-950 border-slate-700 text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="submit"
                    disabled={sendingBroadcast || !broadcastMessage.trim()}
                    className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                  >
                    <Send className="w-3.5 h-3.5" />
                    <span>{sendingBroadcast ? 'Queuing 1-by-1...' : 'Send Public Message (All Numbers 1-by-1)'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleLoadBroadcastNumbers}
                    className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-bold text-slate-200 cursor-pointer"
                  >
                    {showBroadcastList ? `Hide Numbers (${broadcastContacts.length})` : 'Preview All Numbers'}
                  </button>
                  {(waState?.pendingBroadcastCount ?? 0) > 0 && (
                    <button
                      type="button"
                      onClick={() => handleBotAction('clear_broadcast_queue')}
                      className="px-3 py-2 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-xs font-bold text-rose-300 cursor-pointer"
                    >
                      Clear Queue
                    </button>
                  )}
                  {(waState?.broadcastStats?.summary.total ?? 0) > 0 && (
                    <button
                      type="button"
                      onClick={() => handleBotAction('clear_broadcast_log')}
                      className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-300 cursor-pointer"
                    >
                      Reset Stats Log
                    </button>
                  )}
                </div>
                {broadcastFeedback && (
                  <div className="p-2.5 rounded-xl bg-slate-950 border border-amber-500/30 text-xs text-amber-200">
                    {broadcastFeedback}
                  </div>
                )}
              </form>

              {waState?.broadcastStats && (
                <div className="p-3 rounded-xl bg-slate-950 border border-slate-800 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-bold">
                      <button
                        type="button"
                        onClick={() => setBroadcastStatusFilter('all')}
                        className={`px-2.5 py-1 rounded-lg border cursor-pointer ${
                          broadcastStatusFilter === 'all'
                            ? 'bg-slate-700 border-slate-500 text-white'
                            : 'bg-slate-900 border-slate-800 text-slate-400'
                        }`}
                      >
                        All ({waState.broadcastStats.summary.total})
                      </button>
                      <button
                        type="button"
                        onClick={() => setBroadcastStatusFilter('sent')}
                        className={`px-2.5 py-1 rounded-lg border cursor-pointer ${
                          broadcastStatusFilter === 'sent'
                            ? 'bg-emerald-500/25 border-emerald-400 text-emerald-200'
                            : 'bg-emerald-950/30 border-emerald-900/60 text-emerald-400'
                        }`}
                      >
                        Sent ✅ ({waState.broadcastStats.summary.sent})
                      </button>
                      <button
                        type="button"
                        onClick={() => setBroadcastStatusFilter('queued')}
                        className={`px-2.5 py-1 rounded-lg border cursor-pointer ${
                          broadcastStatusFilter === 'queued'
                            ? 'bg-amber-500/25 border-amber-400 text-amber-200'
                            : 'bg-amber-950/30 border-amber-900/60 text-amber-400'
                        }`}
                      >
                        Pending ⏳ ({waState.broadcastStats.summary.pending})
                      </button>
                      <button
                        type="button"
                        onClick={() => setBroadcastStatusFilter('not_sent')}
                        className={`px-2.5 py-1 rounded-lg border cursor-pointer ${
                          broadcastStatusFilter === 'not_sent'
                            ? 'bg-rose-500/25 border-rose-400 text-rose-200'
                            : 'bg-rose-950/30 border-rose-900/60 text-rose-400'
                        }`}
                      >
                        Not Sent ❌ ({waState.broadcastStats.summary.notSent})
                      </button>
                    </div>
                    <div className="text-[11px] font-mono text-slate-400">
                      Anti-Ban Rate: {waState.broadcastStats.summary.sentLastHour}/{waState.broadcastStats.summary.hourlyCap} hr •{' '}
                      {waState.broadcastStats.summary.sentToday}/{waState.broadcastStats.summary.dailyCap} day •{' '}
                      Priority: 💬 Chatted → 📇 Saved → 📱 Other
                    </div>
                  </div>

                  {waState.broadcastStats.rows.length > 0 && (
                    <div className="max-h-56 overflow-y-auto divide-y divide-slate-800/80 text-[11px] font-mono">
                      {waState.broadcastStats.rows
                        .filter((row) => broadcastStatusFilter === 'all' || row.status === broadcastStatusFilter)
                        .slice(0, 120)
                        .map((row) => (
                          <div key={row.jobId} className="py-1.5 space-y-1">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-2 min-w-0">
                                <span
                                  className={`px-1.5 py-0.5 rounded text-[10px] font-bold shrink-0 ${
                                    row.status === 'sent'
                                      ? 'bg-emerald-500/20 text-emerald-300'
                                      : row.status === 'queued'
                                      ? 'bg-amber-500/20 text-amber-300'
                                      : 'bg-rose-500/20 text-rose-300'
                                  }`}
                                >
                                  {row.status === 'sent' ? 'SENT' : row.status === 'queued' ? 'PENDING' : 'NOT SENT'}
                                </span>
                                <span className="text-white font-semibold truncate max-w-[160px]">{row.name}</span>
                                <span className="text-cyan-300 shrink-0">+{row.phone}</span>
                                <span className="px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700 text-[10px] text-slate-300 shrink-0">
                                  {row.priorityTier === 1 ? '💬 Chatted' : row.priorityTier === 2 ? '📇 Saved' : '📱 DB'}
                                </span>
                                {row.languageStyle && (
                                  <span className="px-1.5 py-0.5 rounded bg-amber-500/10 border border-amber-500/30 text-[10px] text-amber-300 shrink-0">
                                    {row.languageStyle === 'hindi'
                                      ? '🇮🇳 हिंदी'
                                      : row.languageStyle === 'hinglish'
                                        ? 'Hinglish'
                                        : row.languageStyle === 'chinese'
                                          ? '🇨🇳 中文'
                                          : row.languageStyle === 'tamil'
                                            ? '🇮🇳 தமிழ்'
                                            : row.languageStyle === 'punjabi'
                                              ? '🇮🇳 ਪੰਜਾਬੀ'
                                              : row.languageStyle === 'proper_english'
                                                ? '🎩 Proper EN'
                                                : '😊 Casual EN'}
                                  </span>
                                )}
                              </div>
                              <div className="text-slate-400 truncate max-w-xs" title={row.reason}>
                                {row.reason}
                              </div>
                            </div>
                            {row.messagePreview && (
                              <div className="text-[10px] text-slate-500 truncate pl-2 border-l border-slate-800" title={row.messagePreview}>
                                “{row.messagePreview}”
                              </div>
                            )}
                          </div>
                        ))}
                    </div>
                  )}
                </div>
              )}

              {showBroadcastList && broadcastContacts.length > 0 && (
                <div className="max-h-48 overflow-y-auto p-2.5 rounded-xl bg-slate-950 border border-slate-800 text-[11px] font-mono grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                  {broadcastContacts.slice(0, 120).map((c) => (
                    <div key={c.phone} className="flex items-center justify-between px-2 py-1 rounded bg-slate-900 text-slate-300 gap-2">
                      <span className="truncate">
                        {c.priorityTier === 1 ? '💬 ' : c.priorityTier === 2 ? '📇 ' : '📱 '}
                        {c.name}
                      </span>
                      <span className="text-cyan-300 shrink-0">+{c.phone}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Manual Reply & Passive ML Teach Box */}
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-black text-white flex items-center gap-2">
                  <Send className="w-4 h-4 text-emerald-400" />
                  <span>Logged-In Reply System (Reply Unanswered Chats &amp; Teach ML)</span>
                </h2>
                <span className="text-[11px] font-mono text-slate-400">
                  {(waState?.pendingSilentChats || []).length} silent pending
                </span>
              </div>

              {(waState?.pendingSilentChats || []).length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {waState!.pendingSilentChats.map((p) => (
                    <button
                      key={p.chatKey}
                      type="button"
                      onClick={() => {
                        setReplyTargetChat(p.chatKey);
                        setReplyTargetQuestion(p.question);
                        setReplyAssistContext(p.employeeInternalContext || '');
                        if (p.employeeSuggestedDraft) {
                          setManualReplyText(p.employeeSuggestedDraft);
                        }
                      }}
                      className="px-3 py-1.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 text-left text-xs text-amber-200 cursor-pointer"
                    >
                      <span className="font-bold">{p.chatKey}:</span>{' '}
                      <span className="opacity-80">{p.question.slice(0, 45)}</span>
                    </button>
                  ))}
                </div>
              )}

              {replyAssistContext && (
                <div className="p-3 rounded-xl bg-cyan-950/50 border border-cyan-500/30 text-xs text-cyan-200 space-y-1">
                  <div className="font-bold text-cyan-300 text-[11px] uppercase tracking-wider">
                    🔒 Employee-Only Fast-Reply Assist (Private — Never Auto-Sent to Customer)
                  </div>
                  <div className="font-mono text-[11px] leading-relaxed">{replyAssistContext}</div>
                </div>
              )}

              <form onSubmit={handleSendManualReply} className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <input
                  type="text"
                  value={replyTargetChat}
                  onChange={(e) => setReplyTargetChat(e.target.value)}
                  placeholder="WhatsApp Chat / Contact Name"
                  className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white outline-none focus:border-emerald-400"
                />
                <input
                  type="text"
                  value={replyTargetQuestion}
                  onChange={(e) => setReplyTargetQuestion(e.target.value)}
                  placeholder="Customer Question (helps ML learn safely)"
                  className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white outline-none focus:border-emerald-400"
                />
                <div className="sm:col-span-2 flex gap-2">
                  <input
                    type="text"
                    value={manualReplyText}
                    onChange={(e) => setManualReplyText(e.target.value)}
                    placeholder="Type reply to send via WhatsApp with human cadence (also filtered by Anti-Leak before ML learns)..."
                    className="flex-1 px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white outline-none focus:border-emerald-400"
                  />
                  <button
                    type="submit"
                    disabled={sendingManual || !replyTargetChat.trim() || !manualReplyText.trim()}
                    className="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-xs flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                  >
                    <Send className="w-3.5 h-3.5" />
                    <span>{sendingManual ? 'Queuing...' : 'Send & Teach'}</span>
                  </button>
                </div>
              </form>
            </div>

            {/* Live ML Decision Stream (Replied vs Silent vs Learned) */}
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-black text-white flex items-center gap-2">
                  <Brain className="w-4 h-4 text-purple-400" />
                  <span>Live ML Decision Log (Replied vs Silent NO-REPLY)</span>
                </h2>
                <span className="text-[11px] font-mono text-emerald-300">Auto-refreshes every 2.5s</span>
              </div>

              <div className="space-y-2 max-h-96 overflow-y-auto pr-1">
                {((waState?.events && waState.events.length > 0 ? [...waState.events].reverse() : waState?.recentVectors) || []).map((ev: any, idx: number) => {
                  const isSilent = ev.kind === 'NO_REPLY_SILENT' || (!ev.wasRepliedByBot && !ev.learnedFromHuman && !ev.replyText && !ev.reply);
                  const isLearned = ev.kind === 'LEARNED_HUMAN' || ev.learnedFromHuman;
                  return (
                    <div
                      key={ev._id || `${ev.ts}-${idx}`}
                      className={`p-3 rounded-xl border text-xs space-y-1 ${
                        isLearned
                          ? 'bg-purple-500/10 border-purple-500/30'
                          : isSilent
                          ? 'bg-slate-950 border-slate-800'
                          : 'bg-emerald-500/10 border-emerald-500/30'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-white">{ev.chat || ev.chatKey || 'Client'}</span>
                        <span className="font-mono text-[10px] px-2 py-0.5 rounded bg-slate-900 text-cyan-300 flex items-center gap-1">
                          {isSilent ? <VolumeX className="w-3 h-3 text-amber-400" /> : null}
                          {ev.kind || (ev.wasRepliedByBot ? 'ML_REPLIED' : isLearned ? 'LEARNED_HUMAN' : 'NO_REPLY_SILENT')} · Conf {Math.round(Number(ev.confidence ?? ev.confidenceScore ?? 0) * 100)}%
                        </span>
                      </div>
                      <div className="text-slate-300">Q: {ev.question || ev.questionText}</div>
                      {(ev.reply || ev.replyText) ? (
                        <div className="text-emerald-300">A: {ev.reply || ev.replyText}</div>
                      ) : (
                        <div className="text-amber-300/90 flex items-center gap-1 text-[11px]">
                          <EyeOff className="w-3 h-3" /> Unconfident (&lt;{Math.round((waState?.confidenceThreshold || 0.50) * 100)}%) or Unverified Party — stayed silent
                        </div>
                      )}
                    </div>
                  );
                })}
                {!(waState?.events?.length) && !(waState?.recentVectors?.length) && (
                  <div className="py-10 text-center text-xs text-slate-500 font-mono">
                    No WhatsApp queries logged yet. Test a query on the left or scan QR to start live ML monitoring.
                  </div>
                )}
              </div>
            </div>

            {/* Synced Full Chat History & Customer Profile Knowledge Chunks */}
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-3">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <h2 className="text-sm font-black text-white flex items-center gap-2">
                  <MessageSquare className="w-4 h-4 text-cyan-400" />
                  <span>
                    Privacy Mode &amp; Profile Chunks ({(waState?.syncedProfiles || []).length} Profiles · {(waState?.syncedChats || []).length} Chats)
                    {waState?.accountOwnerPhone ? ` · +${waState.accountOwnerPhone}` : ''}
                  </span>
                </h2>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span
                    className={`px-2 py-0.5 rounded text-[10px] font-black border ${
                      waState?.dataSyncMode === 'sync_all'
                        ? 'bg-cyan-500/15 border-cyan-500/40 text-cyan-300'
                        : 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                    }`}
                  >
                    {waState?.dataSyncMode === 'sync_all' ? '🏭 SYNC_ALL (Persists Across Logout)' : '🔒 NO-COPY TESTING (0 DB Copy)'}
                  </span>
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={() => {
                      const nextMode = waState?.dataSyncMode === 'sync_all' ? 'no_copy' : 'sync_all';
                      setSelectedDataSyncMode(nextMode);
                      handleBotAction(nextMode === 'sync_all' ? 'trigger_full_sync' : 'set_config', {
                        dataSyncMode: nextMode,
                      });
                    }}
                    className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-[10px] font-bold text-slate-200 cursor-pointer disabled:opacity-50"
                  >
                    {waState?.dataSyncMode === 'sync_all' ? 'Pause Server Sync (No-Copy)' : 'Sync All Contacts & Chats Now'}
                  </button>
                  <Link
                    href="/admin/visitors"
                    className="px-2 py-1 rounded-lg bg-purple-500/15 hover:bg-purple-500/25 border border-purple-500/30 text-[10px] font-bold text-purple-300"
                    title="Delete synced WhatsApp data by Mobile Number inside Developer Tab"
                  >
                    Manage / Delete in Developer Tab →
                  </Link>
                </div>
              </div>

              {waState?.dataSyncMode !== 'sync_all' ? (
                <div className="p-4 rounded-xl bg-amber-950/30 border border-amber-500/30 text-xs text-amber-200/90 space-y-1">
                  <div className="font-bold text-amber-300">🔒 Personal Phone Safe Mode (Do Not Copy)</div>
                  <div>
                    आपका कोई भी WhatsApp मैसेज, चैट हिस्ट्री या प्रोफ़ाइल डेटा सर्वर डेटाबेस में कॉपी नहीं हो रहा है। लाइव AI रिप्लाई, PDF व इमेज OCR केवल अस्थायी मेमोरी से काम करेंगे। प्रोडक्शन नंबर जोड़ने पर &ldquo;Enable Full Sync &amp; Profiles&rdquo; दबाएँ।
                  </div>
                </div>
              ) : (
                <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
                  {(waState?.syncedProfiles || []).map((prof: any, pIdx: number) => (
                    <div key={prof.chatKey || pIdx} className="p-3 rounded-xl bg-slate-950 border border-cyan-500/30 text-xs space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-cyan-300">
                          👤 {prof.senderName || prof.chatKey} {prof.phoneNumber ? `(+${prof.phoneNumber})` : ''}
                        </span>
                        <span className="text-[10px] font-mono text-slate-400">
                          {(prof.profileChunks || []).length} Chunks · {prof.preferredLanguage || 'hinglish'}
                        </span>
                      </div>
                      {prof.profileSummaryText && (
                        <div className="text-[11px] text-slate-300 leading-relaxed">{prof.profileSummaryText}</div>
                      )}
                      {Array.isArray(prof.profileChunks) && prof.profileChunks.length > 0 && (
                        <div className="space-y-1 pl-2 border-l-2 border-cyan-500/40">
                          {prof.profileChunks.slice(-3).map((ch: string, cIdx: number) => (
                            <div key={cIdx} className="text-[10px] font-mono text-slate-400 break-words">
                              • {ch}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}

                  {(waState?.syncedChats || []).map((sc: any, idx: number) => (
                    <div key={sc._id || idx} className="p-2.5 rounded-xl bg-slate-950 border border-slate-800 text-xs space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-emerald-300">
                          {sc.chatKey} {sc.phoneNumber ? `(${sc.phoneNumber})` : ''}
                        </span>
                        <span className="text-[10px] font-mono text-slate-400">
                          {sc.messageType || 'chat'} {sc.partyVerifiedMatch ? '· 100% Party Verified' : ''}
                        </span>
                      </div>
                      <div className="text-slate-300 break-words">{sc.questionText}</div>
                      {sc.replyText && <div className="text-cyan-300/90 break-words">Reply: {sc.replyText}</div>}
                      {(sc.extractedMarkas?.length > 0 || sc.extractedReceipts?.length > 0 || sc.extractedContainers?.length > 0) && (
                        <div className="text-[10px] font-mono text-amber-300/90">
                          Entities: {[...(sc.extractedMarkas || []), ...(sc.extractedReceipts || []), ...(sc.extractedContainers || [])].join(' · ')}
                        </div>
                      )}
                    </div>
                  ))}

                  {!(waState?.syncedProfiles?.length) && !(waState?.syncedChats?.length) && (
                    <div className="py-6 text-center text-xs text-slate-500 font-mono">
                      Full Sync Mode चालू है — WhatsApp कनेक्ट होते ही चैट्स और Customer Profile Chunks यहाँ लाइव दिखेंगे।
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Full WhatsApp Web Live Chat Viewer, Machine-Reply Filter & Media (Images/PDFs) Preview/Download */}
        <div className="mt-6">
          <WhatsappLiveChatViewer />
        </div>
      </div>
    </div>
  );
}
