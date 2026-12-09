'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  ArrowLeft,
  Bot,
  Brain,
  CheckCircle2,
  EyeOff,
  Loader2,
  Lock,
  LogOut,
  MessageSquare,
  Power,
  QrCode,
  RefreshCw,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  VolumeX,
} from 'lucide-react';

interface WaState {
  isVercel: boolean;
  user?: { username: string; role: string; name?: string };
  status: 'loading' | 'qr_ready' | 'connected' | 'stopped' | 'error' | 'local_only_redirect';
  detail: string;
  updatedAt: string | null;
  botRunning: boolean;
  mlModeEnabled: boolean;
  confidenceThreshold: number;
  passiveLearnEnabled: boolean;
  antiLeakFirewallAlwaysOn: boolean;
  antiBanHumanBehaviorActive?: boolean;
  billingGroupName?: string;
  pendingNotificationCount?: number;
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
  const [testOutput, setTestOutput] = useState<any>(null);
  const [testingMl, setTestingMl] = useState(false);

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

  // Poll live WhatsApp Web Loading / QR / Decision events every 2.5s ONLY once Employee is authenticated
  useEffect(() => {
    if (!isAuthenticated) return;
    const timer = setInterval(fetchState, 2500);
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
        body: JSON.stringify({ action: 'test_query', messageText: testInput.trim() }),
      });
      const data = await res.json();
      setTestOutput(data?.testResult || null);
    } finally {
      setTestingMl(false);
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
                <div className="p-4 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 flex items-center gap-3">
                  <CheckCircle2 className="w-8 h-8 text-emerald-400 shrink-0" />
                  <div>
                    <div className="text-sm font-black text-emerald-300">WhatsApp Web Connected on Local Machine</div>
                    <div className="text-xs text-slate-400">{waState?.detail || 'Listening for incoming unread chats & images...'}</div>
                  </div>
                </div>

                {/* ML Mode & Strict Silent Toggle */}
                <div className="p-4 rounded-2xl bg-slate-950 border border-slate-800 space-y-3">
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="text-xs font-black text-white flex items-center gap-1.5">
                        <Bot className="w-4 h-4 text-cyan-400" />
                        <span>ML Auto-Reply Mode</span>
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
                      {waState?.mlModeEnabled ? 'ML MODE: ON' : 'MANUAL ONLY'}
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
                    disabled={actionBusy}
                    onClick={() => handleBotAction('restart_qr', { clearSession: true })}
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
              </div>
            ) : status === 'qr_ready' && waState?.qrImageDataUrl ? (
              <div className="text-center space-y-4">
                <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 text-xs font-bold">
                  <QrCode className="w-4 h-4" /> Scan Live WhatsApp QR Code
                </div>
                <div className="bg-white p-4 rounded-2xl inline-block shadow-xl">
                  <img
                    src={waState.qrImageDataUrl}
                    alt="WhatsApp Web QR Code"
                    className="w-60 h-60 object-contain mx-auto"
                  />
                </div>
                <p className="text-xs text-slate-300 max-w-sm mx-auto leading-relaxed">
                  फ़ोन में <strong>WhatsApp &rarr; Linked Devices &rarr; Link a Device</strong> खोलकर इस QR को स्कैन करें। स्कैन होते ही ML Auto-Reply सिस्टम शुरू हो जाएगा।
                </p>
                <div className="flex gap-2 justify-center">
                  <button
                    disabled={actionBusy}
                    onClick={() => handleBotAction('restart_qr')}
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
              /* WHATSAPP LOADING PAGE */
              <div className="py-8 text-center space-y-5">
                <div className="relative w-20 h-20 mx-auto">
                  <div className="absolute inset-0 rounded-full border-4 border-emerald-500/20" />
                  <div className="absolute inset-0 rounded-full border-4 border-emerald-400 border-t-transparent animate-spin" />
                  <MessageSquare className="w-8 h-8 text-emerald-400 absolute inset-0 m-auto" />
                </div>
                <div className="space-y-1.5">
                  <h2 className="text-base font-black text-white">
                    {status === 'stopped' ? 'WhatsApp Local Session Ready to Load' : 'WhatsApp Web Loading (Auto-Reply Ready)...'}
                  </h2>
                  <p className="text-xs text-slate-400 max-w-xs mx-auto">
                    {status === 'stopped'
                      ? 'Click below to launch Chromium QR & start live auto-reply (replies run alongside chat sync).'
                      : waState?.detail || 'Connecting local machine Chromium & preparing scannable WhatsApp QR...'}
                  </p>
                </div>
                <div className="w-full max-w-xs mx-auto h-2 bg-slate-800 rounded-full overflow-hidden">
                  <div className="h-full w-2/3 bg-gradient-to-r from-emerald-500 to-cyan-400 animate-pulse rounded-full" />
                </div>
                <div className="flex gap-2 justify-center">
                  <button
                    disabled={actionBusy}
                    onClick={() => handleBotAction('start')}
                    className="px-4 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-xs flex items-center gap-2 cursor-pointer"
                  >
                    {actionBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Power className="w-4 h-4" />}
                    <span>{status === 'stopped' ? 'Load WhatsApp QR on Local Machine' : 'Reload Loading Screen'}</span>
                  </button>
                </div>
              </div>
            )}

            {/* Live Anti-Leak + ML Test Sandbox */}
            <div className="pt-4 border-t border-slate-800 space-y-2.5">
              <div className="text-xs font-black text-cyan-300 flex items-center gap-1.5">
                <Sparkles className="w-4 h-4" />
                <span>Test ML Reply &amp; Anti-Leak Guard (Know = Reply, Unsure = NO REPLY)</span>
              </div>
              <form onSubmit={handleTestMlQuery} className="flex gap-2">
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

            {/* Synced Full Chat History & Customer Profiling Viewer */}
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-3">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <h2 className="text-sm font-black text-white flex items-center gap-2">
                  <MessageSquare className="w-4 h-4 text-cyan-400" />
                  <span>Synced WhatsApp Chats &amp; Vector Profiling ({(waState?.syncedChats || []).length})</span>
                </h2>
                <span className="text-[11px] font-mono text-cyan-300">Post-QR Full History Sync</span>
              </div>
              <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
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
                {!(waState?.syncedChats?.length) && (
                  <div className="py-6 text-center text-xs text-slate-500 font-mono">
                    QR स्कैन करने के बाद यहाँ आपकी सभी पुरानी WhatsApp चैट और Customer Profile entities दिखाई देंगी।
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
