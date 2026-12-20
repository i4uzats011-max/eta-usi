'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  Bot,
  Download,
  Eye,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  Image as ImageIcon,
  MessageSquare,
  Paperclip,
  RefreshCw,
  Search,
  Send,
  UserCheck,
  UserCircle2,
  Volume2,
  X,
} from 'lucide-react';

interface ChatRow {
  chatKey: string;
  senderName: string;
  phoneNumber: string;
  lastMessage: string;
  lastReply: string;
  lastReplySource: string;
  lastTime: string;
  totalMessages: number;
  botRepliedCount: number;
  hasBotReply: boolean;
  isPendingCoordinator: boolean;
  mediaCount: number;
  latestMediaKind: string;
}

interface MediaFileItem {
  id: string;
  chatKey: string;
  senderPhone?: string;
  kind: 'image' | 'pdf' | 'excel' | 'text' | 'word' | 'audio' | 'video' | 'document';
  fileName: string;
  originalName: string;
  mimeType: string;
  fileSizeBytes?: number;
  direction?: 'in' | 'out';
  caption?: string;
  extractedSummary?: string;
  createdAt: string;
  previewUrl: string;
  downloadUrl: string;
  textPreviewUrl?: string;
}

interface ChatProfileCard {
  chatKey: string;
  senderName: string;
  phoneNumber: string;
  linkedClientParty: string;
  preferredLanguage: string;
  linkedMarkas: string[];
  linkedReceipts: string[];
  linkedContainers: string[];
  profileSummaryText: string;
  profileChunks: string[];
  totalMessages: number;
}

interface ThreadMessage {
  id: string;
  chatKey: string;
  senderName: string;
  phoneNumber: string;
  messageType: string;
  questionText: string;
  imageSummary: string;
  replyText: string;
  replySource: string;
  confidenceScore: number;
  wasRepliedByBot: boolean;
  learnedFromHuman: boolean;
  matchedReceipt: string;
  extractedMarkas: string[];
  createdAt: string;
}

function formatBytes(n?: number): string {
  if (!n || n <= 0) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export default function WhatsappLiveChatViewer() {
  const [viewMode, setViewMode] = useState<'chats' | 'vault'>('chats');
  const [filter, setFilter] = useState<'all' | 'bot_replied' | 'pending' | 'media'>('all');
  const [search, setSearch] = useState('');
  const [liveRefresh, setLiveRefresh] = useState(true);
  const [loadingChats, setLoadingChats] = useState(false);
  const [chats, setChats] = useState<ChatRow[]>([]);
  const [counts, setCounts] = useState({ all: 0, bot_replied: 0, pending: 0, media: 0, totalMediaFiles: 0 });
  const [recentMedia, setRecentMedia] = useState<MediaFileItem[]>([]);

  // All-Files Vault state
  const [vaultType, setVaultType] = useState<'all' | 'image' | 'pdf' | 'excel' | 'text' | 'audio'>('all');
  const [vaultSearch, setVaultSearch] = useState('');
  const [vaultFiles, setVaultFiles] = useState<MediaFileItem[]>([]);
  const [vaultCounts, setVaultCounts] = useState({ all: 0, image: 0, pdf: 0, excel: 0, text: 0, audio: 0 });
  const [loadingVault, setLoadingVault] = useState(false);

  // Selected chat state
  const [selectedChat, setSelectedChat] = useState<string>('');
  const [threadMessages, setThreadMessages] = useState<ThreadMessage[]>([]);
  const [threadMedia, setThreadMedia] = useState<MediaFileItem[]>([]);
  const [threadProfile, setThreadProfile] = useState<ChatProfileCard | null>(null);
  const [pendingInfo, setPendingInfo] = useState<any>(null);
  const [loadingThread, setLoadingThread] = useState(false);

  // Inline Preview Modal (Images, PDFs, TXT/CSV, Audio)
  const [previewFile, setPreviewFile] = useState<MediaFileItem | null>(null);
  const [previewTextBody, setPreviewTextBody] = useState<string>('');
  const [loadingPreviewText, setLoadingPreviewText] = useState(false);

  // Manual rescan & reply
  const [rescanning, setRescanning] = useState(false);
  const [rescanNotice, setRescanNotice] = useState('');
  const [replyInput, setReplyInput] = useState('');
  const [sendingReply, setSendingReply] = useState(false);
  const [replyNotice, setReplyNotice] = useState('');

  const loadChats = useCallback(async () => {
    setLoadingChats(true);
    try {
      const qs = new URLSearchParams({ action: 'chats', filter });
      if (search.trim()) qs.set('search', search.trim());
      const res = await fetch(`/api/local/whatsapp-media?${qs.toString()}`, { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      if (data?.success) {
        setChats(Array.isArray(data.chats) ? data.chats : []);
        if (data.counts) setCounts((prev) => ({ ...prev, ...data.counts }));
        setRecentMedia(Array.isArray(data.recentMedia) ? data.recentMedia : []);
        setSelectedChat((prev) => prev || (data.chats?.[0]?.chatKey ?? ''));
      }
    } catch {
      // ignore transient network errors
    } finally {
      setLoadingChats(false);
    }
  }, [filter, search]);

  const loadVault = useCallback(async () => {
    setLoadingVault(true);
    try {
      const qs = new URLSearchParams({ action: 'all_media', mediaType: vaultType });
      if (vaultSearch.trim()) qs.set('search', vaultSearch.trim());
      const res = await fetch(`/api/local/whatsapp-media?${qs.toString()}`, { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      if (data?.success) {
        setVaultFiles(Array.isArray(data.files) ? data.files : []);
        if (data.kindCounts) setVaultCounts(data.kindCounts);
      }
    } catch {
      // ignore transient errors
    } finally {
      setLoadingVault(false);
    }
  }, [vaultType, vaultSearch]);

  const loadThread = useCallback(async (chatKey: string) => {
    if (!chatKey) return;
    setLoadingThread(true);
    try {
      const res = await fetch(`/api/local/whatsapp-media?action=messages&chatKey=${encodeURIComponent(chatKey)}`, {
        cache: 'no-store',
      });
      if (!res.ok) return;
      const data = await res.json();
      if (data?.success) {
        setThreadMessages(Array.isArray(data.messages) ? data.messages : []);
        setThreadMedia(Array.isArray(data.mediaFiles) ? data.mediaFiles : []);
        setThreadProfile(data.profile || null);
        setPendingInfo(data.pendingInfo || null);
      }
    } catch {
      // ignore transient errors
    } finally {
      setLoadingThread(false);
    }
  }, []);

  useEffect(() => {
    loadChats();
  }, [loadChats]);

  useEffect(() => {
    if (viewMode === 'vault') {
      loadVault();
    }
  }, [viewMode, loadVault]);

  useEffect(() => {
    if (selectedChat) {
      loadThread(selectedChat);
    }
  }, [selectedChat, loadThread]);

  useEffect(() => {
    if (!liveRefresh) return;
    const iv = setInterval(() => {
      loadChats();
      if (viewMode === 'vault') loadVault();
      else if (selectedChat) loadThread(selectedChat);
    }, 5000);
    return () => clearInterval(iv);
  }, [liveRefresh, viewMode, loadChats, loadVault, loadThread, selectedChat]);

  const openInlinePreview = async (m: MediaFileItem) => {
    setPreviewFile(m);
    setPreviewTextBody('');
    if (m.textPreviewUrl) {
      setLoadingPreviewText(true);
      try {
        const res = await fetch(m.textPreviewUrl, { cache: 'no-store' });
        const data = await res.json();
        if (data?.success) {
          setPreviewTextBody(String(data.text || ''));
        }
      } catch {
        setPreviewTextBody('Could not load text preview. Please use Download.');
      } finally {
        setLoadingPreviewText(false);
      }
    }
  };

  const triggerFullMediaRescan = async () => {
    setRescanning(true);
    setRescanNotice('');
    try {
      const res = await fetch('/api/local/whatsapp-media', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'rescan_all_media' }),
      });
      const data = await res.json();
      if (res.ok && data?.success) {
        setRescanNotice('Full media download & customer profiling queued — files will appear live as chats sync.');
        setTimeout(() => {
          loadChats();
          loadVault();
        }, 2500);
      } else {
        setRescanNotice(data?.error || 'Could not queue media sync.');
      }
    } catch {
      setRescanNotice('Network error while triggering rescan.');
    } finally {
      setRescanning(false);
    }
  };

  const handleSendManualReply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedChat || !replyInput.trim()) return;
    setSendingReply(true);
    setReplyNotice('');
    try {
      const res = await fetch('/api/local/whatsapp-qr', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'send_manual_reply',
          chatKey: selectedChat,
          replyText: replyInput.trim(),
        }),
      });
      const data = await res.json();
      if (res.ok && data?.success) {
        setReplyInput('');
        setReplyNotice('Queued for WhatsApp delivery & ML learning.');
        setTimeout(() => {
          loadThread(selectedChat);
          loadChats();
        }, 1200);
      } else {
        setReplyNotice(data?.error || 'Could not queue reply.');
      }
    } catch {
      setReplyNotice('Network error while sending reply.');
    } finally {
      setSendingReply(false);
    }
  };

  const renderMediaIcon = (kind: MediaFileItem['kind']) => {
    if (kind === 'excel') return <FileSpreadsheet className="w-6 h-6 text-emerald-400" />;
    if (kind === 'pdf') return <FileText className="w-6 h-6 text-rose-400" />;
    if (kind === 'text' || kind === 'word') return <FileText className="w-6 h-6 text-sky-400" />;
    if (kind === 'audio') return <Volume2 className="w-6 h-6 text-cyan-400" />;
    return <Paperclip className="w-6 h-6 text-purple-400" />;
  };

  const activeChatMeta = chats.find((c) => c.chatKey === selectedChat);

  return (
    <div className="rounded-3xl bg-slate-900 border border-emerald-500/30 overflow-hidden shadow-xl">
      {/* WhatsApp Web Style Top Bar */}
      <div className="px-5 py-3.5 bg-slate-950/90 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-emerald-500/20 border border-emerald-500/40 flex items-center justify-center text-emerald-400">
            <MessageSquare className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-sm font-black text-white tracking-tight">
              WhatsApp Web Live Viewer, All-Files Vault & Customer Profiling
            </h2>
            <p className="text-[11px] text-slate-400">
              चैट-वाइज़ लाइव बातचीत, ग्राहक प्रोफाइलिंग, और सभी डाउनलोड की गई फाइलें (JPG / PDF / Excel / TXT / Voice) देखें व डाउनलोड करें
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setViewMode('chats')}
            className={`px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 border transition ${
              viewMode === 'chats'
                ? 'bg-emerald-600 border-emerald-500 text-white'
                : 'bg-slate-800 border-slate-700 text-slate-300 hover:bg-slate-700'
            }`}
          >
            <MessageSquare className="w-3.5 h-3.5" />
            Live Chats ({counts.all})
          </button>
          <button
            type="button"
            onClick={() => setViewMode('vault')}
            className={`px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 border transition ${
              viewMode === 'vault'
                ? 'bg-purple-600 border-purple-500 text-white'
                : 'bg-slate-800 border-slate-700 text-purple-300 hover:bg-slate-700'
            }`}
          >
            <FolderOpen className="w-3.5 h-3.5" />
            All Files Vault ({counts.totalMediaFiles || vaultCounts.all})
          </button>
          <button
            type="button"
            onClick={triggerFullMediaRescan}
            disabled={rescanning}
            className="px-3 py-1.5 rounded-xl text-xs font-bold bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white flex items-center gap-1.5"
            title="Re-scan all WhatsApp chats to download & profile every JPG, PDF, Excel, TXT, and Voice Note"
          >
            <Download className="w-3.5 h-3.5" />
            {rescanning ? 'Queuing...' : 'Download All Chats Media'}
          </button>
          <button
            type="button"
            onClick={() => setLiveRefresh((v) => !v)}
            className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition ${
              liveRefresh
                ? 'bg-emerald-500/20 border-emerald-500/50 text-emerald-300'
                : 'bg-slate-800 border-slate-700 text-slate-400'
            }`}
          >
            {liveRefresh ? '● Live (5s)' : 'Paused'}
          </button>
          <button
            type="button"
            onClick={() => {
              loadChats();
              loadVault();
              if (selectedChat) loadThread(selectedChat);
            }}
            className="px-2.5 py-1.5 rounded-xl text-xs font-bold bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 flex items-center gap-1"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingChats || loadingThread || loadingVault ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {rescanNotice && (
        <div className="px-5 py-2 bg-indigo-950/70 border-b border-indigo-500/30 text-xs text-indigo-200 flex items-center justify-between">
          <span>{rescanNotice}</span>
          <button type="button" onClick={() => setRescanNotice('')} className="text-indigo-300 hover:text-white">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* VIEW MODE 1: GLOBAL ALL-FILES VAULT (Images / PDFs / Excel / TXT / Word / Voice) */}
      {viewMode === 'vault' ? (
        <div className="p-5 space-y-4 bg-[#0b141a]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              {[
                { key: 'all', label: `All Files (${vaultCounts.all})` },
                { key: 'image', label: `Images / JPG (${vaultCounts.image})` },
                { key: 'pdf', label: `PDF (${vaultCounts.pdf})` },
                { key: 'excel', label: `Excel / CSV (${vaultCounts.excel})` },
                { key: 'text', label: `TXT / Word (${vaultCounts.text})` },
                { key: 'audio', label: `Voice / Audio (${vaultCounts.audio})` },
              ].map((tab) => (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setVaultType(tab.key as any)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition ${
                    vaultType === tab.key
                      ? 'bg-purple-600 text-white'
                      : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
            <div className="relative min-w-[240px]">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={vaultSearch}
                onChange={(e) => setVaultSearch(e.target.value)}
                placeholder="Search chat, phone, filename, content..."
                className="w-full pl-8 pr-3 py-1.5 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-purple-500"
              />
            </div>
          </div>

          {vaultFiles.length === 0 ? (
            <div className="py-14 text-center space-y-2 rounded-2xl bg-slate-900/60 border border-slate-800">
              <FolderOpen className="w-8 h-8 text-slate-500 mx-auto" />
              <div className="text-sm font-bold text-slate-300">
                अभी कोई फाइल इस फ़िल्टर में नहीं मिली (या बैकग्राउंड डाउनलोड चल रहा है)
              </div>
              <p className="text-xs text-slate-400 max-w-md mx-auto">
                ऊपर &ldquo;Download All Chats Media&rdquo; पर क्लिक करें — बॉट सभी चैट्स से Images, PDF, Excel, TXT और Voice Notes ऑटोमैटिकली सेव कर लेगा।
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3 max-h-[600px] overflow-y-auto pr-1">
              {vaultFiles.map((m) => (
                <div
                  key={m.id}
                  className="rounded-2xl bg-slate-900 border border-slate-800 p-3 flex flex-col justify-between gap-2 hover:border-purple-500/40 transition"
                >
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-1">
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedChat(m.chatKey);
                          setViewMode('chats');
                        }}
                        className="text-xs font-bold text-emerald-300 hover:underline truncate text-left"
                        title="Open this chat thread & profile"
                      >
                        {m.chatKey}
                      </button>
                      <span className="px-1.5 py-0.5 rounded bg-slate-800 text-[10px] font-bold uppercase text-purple-300 shrink-0">
                        {m.kind}
                      </span>
                    </div>

                    {m.kind === 'image' ? (
                      <button
                        type="button"
                        onClick={() => openInlinePreview(m)}
                        className="block w-full overflow-hidden rounded-xl border border-slate-800"
                      >
                        <img
                          src={m.previewUrl}
                          alt={m.originalName}
                          className="w-full h-36 object-cover hover:scale-105 transition"
                        />
                      </button>
                    ) : m.kind === 'audio' ? (
                      <div className="h-24 rounded-xl bg-slate-950 border border-slate-800 flex flex-col items-center justify-center p-2 gap-1.5">
                        <Volume2 className="w-5 h-5 text-cyan-400" />
                        <audio controls src={m.previewUrl} className="w-full h-8" />
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => openInlinePreview(m)}
                        className="w-full h-28 rounded-xl bg-slate-950 hover:bg-slate-800 border border-slate-800 flex flex-col items-center justify-center p-3 text-center gap-1.5 transition"
                      >
                        {renderMediaIcon(m.kind)}
                        <span className="text-[11px] text-slate-200 font-semibold line-clamp-2 break-all">
                          {m.originalName}
                        </span>
                        {m.fileSizeBytes ? (
                          <span className="text-[10px] text-slate-500">{formatBytes(m.fileSizeBytes)}</span>
                        ) : null}
                      </button>
                    )}

                    {(m.caption || m.extractedSummary) && (
                      <div className="text-[11px] text-slate-400 line-clamp-2 bg-slate-950/70 rounded-lg px-2 py-1 border border-slate-800">
                        {m.caption || m.extractedSummary}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-800/80">
                    <span className="text-[10px] text-slate-500">
                      {new Date(m.createdAt).toLocaleString([], {
                        month: 'short',
                        day: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => openInlinePreview(m)}
                        className="px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-[10px] font-bold flex items-center gap-1"
                      >
                        <Eye className="w-3 h-3" />
                        View
                      </button>
                      <a
                        href={m.downloadUrl}
                        download={m.originalName}
                        className="px-2 py-1 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/40 text-emerald-300 text-[10px] font-bold flex items-center gap-1"
                      >
                        <Download className="w-3 h-3" />
                        Save
                      </a>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <>
          {/* Filter Pills Bar */}
          <div className="px-5 py-2.5 bg-slate-900/90 border-b border-slate-800 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setFilter('all')}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition ${
                filter === 'all' ? 'bg-emerald-600 text-white' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
              }`}
            >
              All Chats ({counts.all})
            </button>
            <button
              type="button"
              onClick={() => setFilter('bot_replied')}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 transition ${
                filter === 'bot_replied' ? 'bg-cyan-600 text-white' : 'bg-slate-800 text-cyan-300 hover:bg-slate-700'
              }`}
            >
              <Bot className="w-3.5 h-3.5" />
              Machine Replied ({counts.bot_replied})
            </button>
            <button
              type="button"
              onClick={() => setFilter('pending')}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 transition ${
                filter === 'pending' ? 'bg-amber-600 text-white' : 'bg-slate-800 text-amber-300 hover:bg-slate-700'
              }`}
            >
              <UserCheck className="w-3.5 h-3.5" />
              Coordinator Pending ({counts.pending})
            </button>
            <button
              type="button"
              onClick={() => setFilter('media')}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 transition ${
                filter === 'media' ? 'bg-purple-600 text-white' : 'bg-slate-800 text-purple-300 hover:bg-slate-700'
              }`}
            >
              <Paperclip className="w-3.5 h-3.5" />
              Chats With Media ({counts.media})
            </button>

            <div className="ml-auto relative min-w-[210px]">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search chat, number, reply..."
                className="w-full pl-8 pr-3 py-1.5 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500"
              />
            </div>
          </div>

          {/* WhatsApp Web Split Pane */}
          <div className="grid grid-cols-1 lg:grid-cols-12 min-h-[560px]">
            {/* Left Sidebar: Chat List */}
            <div className="lg:col-span-4 border-r border-slate-800 bg-slate-950/60 max-h-[640px] overflow-y-auto divide-y divide-slate-800/70">
              {chats.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-400">
                  {loadingChats ? 'Loading chats...' : 'कोई चैट नहीं मिली।'}
                </div>
              ) : (
                chats.map((c) => {
                  const isActive = c.chatKey === selectedChat;
                  return (
                    <button
                      key={c.chatKey}
                      type="button"
                      onClick={() => setSelectedChat(c.chatKey)}
                      className={`w-full text-left px-4 py-3 transition flex flex-col gap-1 ${
                        isActive ? 'bg-emerald-950/50 border-l-4 border-emerald-400' : 'hover:bg-slate-900/80'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-white truncate">{c.senderName || c.chatKey}</span>
                        <div className="flex items-center gap-1 shrink-0">
                          {c.hasBotReply && (
                            <span className="px-1.5 py-0.5 rounded bg-cyan-500/20 text-cyan-300 text-[10px] font-bold">
                              AI×{c.botRepliedCount}
                            </span>
                          )}
                          {c.isPendingCoordinator && (
                            <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 text-[10px] font-bold">
                              Unread
                            </span>
                          )}
                          {c.mediaCount > 0 && (
                            <span className="px-1.5 py-0.5 rounded bg-purple-500/20 text-purple-300 text-[10px] font-bold">
                              📎{c.mediaCount}
                            </span>
                          )}
                        </div>
                      </div>
                      {c.phoneNumber && <div className="text-[10px] text-slate-400 font-mono">+{c.phoneNumber}</div>}
                      <div className="text-[11px] text-slate-300 truncate">{c.lastMessage || 'Synced chat'}</div>
                      {c.lastReply && (
                        <div className="text-[10px] text-emerald-300/80 truncate">↳ {c.lastReply}</div>
                      )}
                    </button>
                  );
                })
              )}
            </div>

            {/* Right Pane: Profile + Saved Media + Conversation Bubbles */}
            <div className="lg:col-span-8 flex flex-col bg-[#0b141a] max-h-[640px]">
              {/* Active Chat Header */}
              <div className="px-4 py-3 bg-[#1f2c34] border-b border-slate-800 flex items-center justify-between gap-2">
                <div>
                  <div className="text-sm font-bold text-white">
                    {activeChatMeta?.senderName || selectedChat || 'Select a chat'}
                  </div>
                  <div className="text-[11px] text-slate-400">
                    {(threadProfile?.phoneNumber || activeChatMeta?.phoneNumber)
                      ? `+${threadProfile?.phoneNumber || activeChatMeta?.phoneNumber} · `
                      : ''}
                    {threadMessages.length} synced turns · {threadMedia.length} saved files
                  </div>
                </div>
                {pendingInfo && (
                  <span className="px-2.5 py-1 rounded-full bg-amber-500/20 border border-amber-500/40 text-amber-300 text-[11px] font-bold">
                    Needs Coordinator Reply
                  </span>
                )}
              </div>

              {/* Customer Profiling Summary Strip */}
              {threadProfile && (
                <div className="px-4 py-2 bg-slate-950/90 border-b border-slate-800 flex flex-wrap items-center gap-2 text-[11px]">
                  <span className="inline-flex items-center gap-1 font-bold text-indigo-300">
                    <UserCircle2 className="w-3.5 h-3.5" />
                    Profile:
                  </span>
                  {threadProfile.linkedClientParty && (
                    <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 font-semibold">
                      Party: {threadProfile.linkedClientParty}
                    </span>
                  )}
                  <span className="px-2 py-0.5 rounded-full bg-slate-800 text-slate-300 uppercase">
                    {threadProfile.preferredLanguage}
                  </span>
                  {threadProfile.linkedMarkas.length > 0 && (
                    <span className="px-2 py-0.5 rounded-full bg-cyan-500/15 border border-cyan-500/30 text-cyan-200">
                      Marka: {threadProfile.linkedMarkas.slice(0, 4).join(', ')}
                    </span>
                  )}
                  {threadProfile.linkedReceipts.length > 0 && (
                    <span className="px-2 py-0.5 rounded-full bg-purple-500/15 border border-purple-500/30 text-purple-200">
                      Receipts: {threadProfile.linkedReceipts.slice(0, 4).join(', ')}
                    </span>
                  )}
                  <span className="text-slate-500 ml-auto">
                    {threadProfile.profileChunks.length} profile chunks
                  </span>
                </div>
              )}

              {/* Saved Media Strip for this Chat (Inline Preview + 1-Click Download) */}
              {threadMedia.length > 0 && (
                <div className="px-4 py-2.5 bg-slate-900/90 border-b border-slate-800">
                  <div className="text-[11px] font-bold text-purple-300 mb-2 flex items-center gap-1.5">
                    <Paperclip className="w-3.5 h-3.5" />
                    Saved Images / PDFs / Excel / TXT / Voice Notes in this chat ({threadMedia.length})
                  </div>
                  <div className="flex gap-2.5 overflow-x-auto pb-1">
                    {threadMedia.map((m) => (
                      <div
                        key={m.id}
                        className="w-44 shrink-0 rounded-xl bg-slate-950 border border-slate-700 p-2 flex flex-col justify-between gap-1.5"
                      >
                        {m.kind === 'image' ? (
                          <button type="button" onClick={() => openInlinePreview(m)} className="block w-full">
                            <img
                              src={m.previewUrl}
                              alt={m.originalName}
                              className="w-full h-24 object-cover rounded-lg border border-slate-800"
                            />
                          </button>
                        ) : m.kind === 'audio' ? (
                          <div className="h-24 rounded-lg bg-slate-900 flex flex-col items-center justify-center p-2 gap-1.5">
                            <Volume2 className="w-5 h-5 text-cyan-400" />
                            <audio controls src={m.previewUrl} className="w-full h-7" />
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => openInlinePreview(m)}
                            className="h-24 w-full rounded-lg bg-slate-900 hover:bg-slate-800 flex flex-col items-center justify-center p-2 text-center gap-1"
                          >
                            {renderMediaIcon(m.kind)}
                            <span className="text-[10px] text-slate-200 font-semibold line-clamp-2 break-all">
                              {m.originalName}
                            </span>
                          </button>
                        )}
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-[10px] text-slate-400 truncate" title={m.caption || m.originalName}>
                            {m.caption || m.originalName}
                          </span>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => openInlinePreview(m)}
                              className="p-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200"
                              title="Preview inline"
                            >
                              <Eye className="w-3.5 h-3.5" />
                            </button>
                            <a
                              href={m.downloadUrl}
                              download={m.originalName}
                              className="p-1 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/40 text-emerald-300"
                              title="Download file"
                            >
                              <Download className="w-3.5 h-3.5" />
                            </a>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* WhatsApp Message Bubbles */}
              <div className="flex-1 overflow-y-auto p-4 space-y-3">
                {!selectedChat ? (
                  <div className="h-full flex items-center justify-center text-xs text-slate-500">
                    बाईं ओर से कोई चैट चुनें — पूरी बातचीत, प्रोफाइलिंग, और फाइलें यहाँ दिखेंगी।
                  </div>
                ) : threadMessages.length === 0 && threadMedia.length === 0 ? (
                  <div className="py-12 text-center text-xs text-slate-500">
                    इस चैट के मैसेज और फाइलें अभी सिंक हो रही हैं...
                  </div>
                ) : (
                  threadMessages.map((msg) => (
                    <div key={msg.id} className="space-y-2">
                      {/* Customer Incoming Bubble (Left) */}
                      <div className="flex justify-start">
                        <div className="max-w-[82%] rounded-2xl rounded-tl-sm bg-[#202c33] text-slate-100 px-3.5 py-2.5 shadow border border-slate-700/60">
                          <div className="flex items-center gap-1.5 text-[10px] text-emerald-300 font-bold mb-1">
                            <span>{msg.senderName || msg.chatKey}</span>
                            {msg.messageType !== 'text' && (
                              <span className="px-1.5 py-0.2 rounded bg-slate-800 text-purple-300 uppercase">
                                {msg.messageType}
                              </span>
                            )}
                          </div>
                          <div className="text-xs whitespace-pre-wrap break-words leading-relaxed">{msg.questionText}</div>
                          {msg.imageSummary && msg.imageSummary !== msg.questionText && (
                            <div className="mt-1.5 text-[11px] text-purple-200/90 bg-slate-900/70 rounded-lg p-2 border border-purple-500/20">
                              <ImageIcon className="w-3 h-3 inline mr-1" />
                              {msg.imageSummary}
                            </div>
                          )}
                          <div className="text-[10px] text-slate-400 text-right mt-1">
                            {new Date(msg.createdAt).toLocaleString([], {
                              month: 'short',
                              day: 'numeric',
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </div>
                        </div>
                      </div>

                      {/* Machine / Coordinator Outgoing Bubble (Right - WhatsApp Green) */}
                      {msg.replyText ? (
                        <div className="flex justify-end">
                          <div className="max-w-[82%] rounded-2xl rounded-tr-sm bg-[#005c4b] text-emerald-50 px-3.5 py-2.5 shadow border border-emerald-500/30">
                            <div className="flex items-center justify-between gap-2 text-[10px] text-emerald-200 font-bold mb-1">
                              <span>
                                {msg.wasRepliedByBot ? '🤖 Machine Auto-Reply' : '👤 Coordinator Reply'} ·{' '}
                                {msg.replySource || 'ML'}
                              </span>
                              {msg.confidenceScore > 0 && <span>{Math.round(msg.confidenceScore * 100)}%</span>}
                            </div>
                            <div className="text-xs whitespace-pre-wrap break-words leading-relaxed">{msg.replyText}</div>
                            {(msg.matchedReceipt || msg.extractedMarkas.length > 0) && (
                              <div className="mt-1.5 text-[10px] text-emerald-200/80 font-mono">
                                {msg.matchedReceipt ? `Receipt: ${msg.matchedReceipt} ` : ''}
                                {msg.extractedMarkas.length > 0 ? `Marka: ${msg.extractedMarkas.join(', ')}` : ''}
                              </div>
                            )}
                          </div>
                        </div>
                      ) : (
                        <div className="flex justify-end">
                          <span className="px-2.5 py-1 rounded-full bg-amber-500/15 border border-amber-500/30 text-amber-300 text-[10px] font-semibold">
                            🟠 Left Unread for Coordinator (No Bot Auto-Reply)
                          </span>
                        </div>
                      )}
                    </div>
                  ))
                )}
              </div>

              {/* Direct Coordinator Reply Composer */}
              {selectedChat && (
                <form onSubmit={handleSendManualReply} className="p-3 bg-[#1f2c34] border-t border-slate-800 space-y-1.5">
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={replyInput}
                      onChange={(e) => setReplyInput(e.target.value)}
                      placeholder={`Reply directly to ${activeChatMeta?.senderName || selectedChat} (auto-teaches ML)...`}
                      className="flex-1 px-3.5 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500"
                    />
                    <button
                      type="submit"
                      disabled={sendingReply || !replyInput.trim()}
                      className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-bold flex items-center gap-1.5"
                    >
                      <Send className="w-3.5 h-3.5" />
                      Send
                    </button>
                  </div>
                  {replyNotice && <div className="text-[11px] text-emerald-300">{replyNotice}</div>}
                </form>
              )}
            </div>
          </div>

          {/* Global Recent Media Download Drawer (Across All Chats) */}
          {recentMedia.length > 0 && (
            <div className="px-5 py-3.5 bg-slate-950 border-t border-slate-800">
              <div className="flex items-center justify-between mb-2">
                <div className="text-xs font-bold text-slate-200 flex items-center gap-2">
                  <Download className="w-4 h-4 text-emerald-400" />
                  Recent Downloaded Media Across All Chats ({recentMedia.length})
                </div>
                <button
                  type="button"
                  onClick={() => setViewMode('vault')}
                  className="text-[11px] font-bold text-purple-300 hover:text-purple-200"
                >
                  Open Full Files Vault →
                </button>
              </div>
              <div className="flex gap-2.5 overflow-x-auto pb-1">
                {recentMedia.slice(0, 15).map((m) => (
                  <div
                    key={m.id}
                    className="w-40 shrink-0 rounded-xl bg-slate-900 border border-slate-800 p-2 flex flex-col gap-1.5"
                  >
                    <div className="text-[10px] font-bold text-emerald-300 truncate">{m.chatKey}</div>
                    {m.kind === 'image' ? (
                      <button type="button" onClick={() => openInlinePreview(m)}>
                        <img src={m.previewUrl} alt={m.originalName} className="w-full h-20 object-cover rounded-lg" />
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => openInlinePreview(m)}
                        className="h-20 w-full rounded-lg bg-slate-950 flex flex-col items-center justify-center p-1.5 text-center"
                      >
                        {renderMediaIcon(m.kind)}
                        <span className="text-[10px] text-slate-300 truncate w-full mt-1">{m.originalName}</span>
                      </button>
                    )}
                    <a
                      href={m.downloadUrl}
                      download={m.originalName}
                      className="text-[10px] font-bold text-center py-1 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/40 text-emerald-300"
                    >
                      Download {m.kind.toUpperCase()}
                    </a>
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}

      {/* Inline Media / PDF / TXT / Audio Lightbox Modal */}
      {previewFile && (
        <div
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setPreviewFile(null)}
        >
          <div
            className="w-full max-w-4xl max-h-[90vh] rounded-2xl bg-slate-900 border border-slate-700 overflow-hidden flex flex-col shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3 bg-slate-950 border-b border-slate-800 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-sm font-bold text-white truncate">{previewFile.originalName}</div>
                <div className="text-[11px] text-slate-400">
                  Chat: {previewFile.chatKey} · {previewFile.kind.toUpperCase()}
                  {previewFile.fileSizeBytes ? ` · ${formatBytes(previewFile.fileSizeBytes)}` : ''}
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <a
                  href={previewFile.previewUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-bold text-slate-200"
                >
                  Open Tab
                </a>
                <a
                  href={previewFile.downloadUrl}
                  download={previewFile.originalName}
                  className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-xs font-bold text-white flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" />
                  Download
                </a>
                <button
                  type="button"
                  onClick={() => setPreviewFile(null)}
                  className="p-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-auto p-4 bg-slate-950 flex items-center justify-center min-h-[320px]">
              {previewFile.kind === 'image' ? (
                <img
                  src={previewFile.previewUrl}
                  alt={previewFile.originalName}
                  className="max-w-full max-h-[72vh] object-contain rounded-xl"
                />
              ) : previewFile.kind === 'pdf' ? (
                <iframe
                  src={previewFile.previewUrl}
                  title={previewFile.originalName}
                  className="w-full h-[72vh] rounded-xl bg-white"
                />
              ) : previewFile.kind === 'audio' ? (
                <div className="w-full max-w-md p-6 rounded-2xl bg-slate-900 border border-slate-800 text-center space-y-4">
                  <Volume2 className="w-10 h-10 text-cyan-400 mx-auto" />
                  <div className="text-sm font-bold text-white">{previewFile.originalName}</div>
                  <audio controls autoPlay src={previewFile.previewUrl} className="w-full" />
                </div>
              ) : previewFile.textPreviewUrl ? (
                <div className="w-full h-[65vh] overflow-auto rounded-xl bg-slate-900 border border-slate-800 p-4">
                  {loadingPreviewText ? (
                    <div className="text-xs text-slate-400">Loading text preview...</div>
                  ) : (
                    <pre className="text-xs text-slate-200 whitespace-pre-wrap break-words font-mono">
                      {previewTextBody || '(Empty file)'}
                    </pre>
                  )}
                </div>
              ) : (
                <div className="text-center space-y-3 p-8">
                  {renderMediaIcon(previewFile.kind)}
                  <div className="text-sm font-bold text-white">{previewFile.originalName}</div>
                  <p className="text-xs text-slate-400">
                    Excel / Word फाइलों को देखने के लिए नीचे &ldquo;Download&rdquo; बटन पर क्लिक करके खोलें।
                  </p>
                  <a
                    href={previewFile.downloadUrl}
                    download={previewFile.originalName}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-xs font-bold text-white"
                  >
                    <Download className="w-4 h-4" />
                    Download File
                  </a>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
