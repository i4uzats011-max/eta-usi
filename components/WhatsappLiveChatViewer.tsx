'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  Bot,
  Download,
  FileText,
  Image as ImageIcon,
  MessageSquare,
  Paperclip,
  RefreshCw,
  Search,
  Send,
  UserCheck,
  Volume2,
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
  kind: 'image' | 'pdf' | 'audio' | 'document';
  fileName: string;
  originalName: string;
  mimeType: string;
  caption?: string;
  createdAt: string;
  previewUrl: string;
  downloadUrl: string;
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

export default function WhatsappLiveChatViewer() {
  const [filter, setFilter] = useState<'all' | 'bot_replied' | 'pending' | 'media'>('all');
  const [search, setSearch] = useState('');
  const [liveRefresh, setLiveRefresh] = useState(true);
  const [loadingChats, setLoadingChats] = useState(false);
  const [chats, setChats] = useState<ChatRow[]>([]);
  const [counts, setCounts] = useState({ all: 0, bot_replied: 0, pending: 0, media: 0 });
  const [recentMedia, setRecentMedia] = useState<MediaFileItem[]>([]);

  const [selectedChat, setSelectedChat] = useState<string>('');
  const [threadMessages, setThreadMessages] = useState<ThreadMessage[]>([]);
  const [threadMedia, setThreadMedia] = useState<MediaFileItem[]>([]);
  const [pendingInfo, setPendingInfo] = useState<any>(null);
  const [loadingThread, setLoadingThread] = useState(false);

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
        if (data.counts) setCounts(data.counts);
        setRecentMedia(Array.isArray(data.recentMedia) ? data.recentMedia : []);
        setSelectedChat((prev) => prev || (data.chats?.[0]?.chatKey ?? ''));
      }
    } catch {
      // ignore transient network errors
    } finally {
      setLoadingChats(false);
    }
  }, [filter, search]);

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
    if (selectedChat) {
      loadThread(selectedChat);
    }
  }, [selectedChat, loadThread]);

  useEffect(() => {
    if (!liveRefresh) return;
    const iv = setInterval(() => {
      loadChats();
      if (selectedChat) loadThread(selectedChat);
    }, 5000);
    return () => clearInterval(iv);
  }, [liveRefresh, loadChats, loadThread, selectedChat]);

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
              WhatsApp Web Live Viewer & Media Preview (Images / PDFs / Machine Replies)
            </h2>
            <p className="text-[11px] text-slate-400">
              चैट-वाइज़ लाइव बातचीत, मशीन के जवाब का फ़िल्टर, और आने वाले Image/PDF प्रीव्यू व डाउनलोड
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setLiveRefresh((v) => !v)}
            className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition ${
              liveRefresh
                ? 'bg-emerald-500/20 border-emerald-500/50 text-emerald-300'
                : 'bg-slate-800 border-slate-700 text-slate-400'
            }`}
          >
            {liveRefresh ? '● Live Sync ON (5s)' : 'Live Sync Paused'}
          </button>
          <button
            type="button"
            onClick={() => {
              loadChats();
              if (selectedChat) loadThread(selectedChat);
            }}
            className="px-3 py-1.5 rounded-xl text-xs font-bold bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingChats || loadingThread ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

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
          Images / PDFs ({counts.media})
        </button>
      </div>

      {/* WhatsApp Web Split Pane */}
      <div className="grid grid-cols-1 lg:grid-cols-12 min-h-[540px]">
        {/* Left Sidebar: Chat List */}
        <div className="lg:col-span-4 border-r border-slate-800 bg-slate-950/70 flex flex-col max-h-[600px]">
          <div className="p-3 border-b border-slate-800">
            <div className="relative">
              <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search contact, phone, message..."
                className="w-full pl-9 pr-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500"
              />
            </div>
          </div>

          <div className="flex-1 overflow-y-auto divide-y divide-slate-800/70">
            {chats.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500">
                इस फ़िल्टर में अभी कोई चैट नहीं मिली।
              </div>
            ) : (
              chats.map((c) => {
                const isSelected = c.chatKey === selectedChat;
                return (
                  <button
                    key={c.chatKey}
                    type="button"
                    onClick={() => setSelectedChat(c.chatKey)}
                    className={`w-full text-left px-3.5 py-3 transition flex items-start gap-3 ${
                      isSelected ? 'bg-emerald-950/50 border-l-2 border-emerald-400' : 'hover:bg-slate-900/70'
                    }`}
                  >
                    <div className="w-9 h-9 rounded-full bg-slate-800 border border-slate-700 flex items-center justify-center text-xs font-bold text-emerald-300 shrink-0">
                      {(c.senderName || c.chatKey).slice(0, 2).toUpperCase()}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-xs font-bold text-white truncate">{c.senderName || c.chatKey}</span>
                        {c.lastTime && (
                          <span className="text-[10px] text-slate-500 shrink-0">
                            {new Date(c.lastTime).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                          </span>
                        )}
                      </div>
                      {c.phoneNumber && (
                        <div className="text-[10px] font-mono text-slate-400 truncate">+{c.phoneNumber}</div>
                      )}
                      <div className="text-[11px] text-slate-400 truncate mt-0.5">{c.lastMessage || '—'}</div>
                      <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
                        {c.hasBotReply && (
                          <span className="px-1.5 py-0.5 rounded bg-cyan-500/15 text-cyan-300 text-[10px] font-bold">
                            🤖 {c.botRepliedCount} AI Reply
                          </span>
                        )}
                        {c.isPendingCoordinator && (
                          <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 text-[10px] font-bold">
                            ● Coordinator Unread
                          </span>
                        )}
                        {c.mediaCount > 0 && (
                          <span className="px-1.5 py-0.5 rounded bg-purple-500/20 text-purple-300 text-[10px] font-bold">
                            📎 {c.mediaCount}
                          </span>
                        )}
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Right Pane: WhatsApp Web Conversation & Media Gallery */}
        <div className="lg:col-span-8 flex flex-col bg-[#0b141a] max-h-[600px]">
          {/* Active Chat Header */}
          <div className="px-4 py-3 bg-[#1f2c34] border-b border-slate-800 flex items-center justify-between gap-2">
            <div>
              <div className="text-sm font-bold text-white">
                {activeChatMeta?.senderName || selectedChat || 'Select a chat to preview'}
              </div>
              <div className="text-[11px] text-slate-400">
                {activeChatMeta?.phoneNumber ? `+${activeChatMeta.phoneNumber} · ` : ''}
                {threadMessages.length} synced turns · {threadMedia.length} saved media files
              </div>
            </div>
            {pendingInfo && (
              <span className="px-2.5 py-1 rounded-full bg-amber-500/20 border border-amber-500/40 text-amber-300 text-[11px] font-bold">
                Needs Coordinator Reply
              </span>
            )}
          </div>

          {/* Saved Media Strip for this Chat (Inline Preview + 1-Click Download) */}
          {threadMedia.length > 0 && (
            <div className="px-4 py-2.5 bg-slate-900/90 border-b border-slate-800">
              <div className="text-[11px] font-bold text-purple-300 mb-2 flex items-center gap-1.5">
                <Paperclip className="w-3.5 h-3.5" />
                Received Images / PDFs / Audio in this chat ({threadMedia.length})
              </div>
              <div className="flex gap-2.5 overflow-x-auto pb-1">
                {threadMedia.map((m) => (
                  <div
                    key={m.id}
                    className="w-44 shrink-0 rounded-xl bg-slate-950 border border-slate-700 p-2 flex flex-col justify-between gap-1.5"
                  >
                    {m.kind === 'image' ? (
                      <a href={m.previewUrl} target="_blank" rel="noreferrer" className="block">
                        <img
                          src={m.previewUrl}
                          alt={m.originalName}
                          className="w-full h-24 object-cover rounded-lg border border-slate-800"
                        />
                      </a>
                    ) : m.kind === 'audio' ? (
                      <div className="h-24 rounded-lg bg-slate-900 flex flex-col items-center justify-center p-2 gap-1.5">
                        <Volume2 className="w-5 h-5 text-cyan-400" />
                        <audio controls src={m.previewUrl} className="w-full h-7" />
                      </div>
                    ) : (
                      <a
                        href={m.previewUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="h-24 rounded-lg bg-slate-900 hover:bg-slate-800 flex flex-col items-center justify-center p-2 text-center gap-1"
                      >
                        <FileText className="w-6 h-6 text-rose-400" />
                        <span className="text-[10px] text-slate-200 font-semibold line-clamp-2">{m.originalName}</span>
                      </a>
                    )}
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-[10px] text-slate-400 truncate" title={m.caption || m.originalName}>
                        {m.caption || m.originalName}
                      </span>
                      <a
                        href={m.downloadUrl}
                        download={m.originalName}
                        className="p-1 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/40 text-emerald-300 shrink-0"
                        title="Download file"
                      >
                        <Download className="w-3.5 h-3.5" />
                      </a>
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
                बाईं ओर से कोई चैट चुनें — पूरी बातचीत व मशीन के जवाब यहाँ WhatsApp Web की तरह दिखेंगे।
              </div>
            ) : threadMessages.length === 0 && threadMedia.length === 0 ? (
              <div className="py-12 text-center text-xs text-slate-500">
                इस चैट के मैसेज अभी सिंक हो रहे हैं...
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
                          {msg.confidenceScore > 0 && (
                            <span>{Math.round(msg.confidenceScore * 100)}%</span>
                          )}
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
          <div className="text-xs font-bold text-slate-200 mb-2 flex items-center gap-2">
            <Download className="w-4 h-4 text-emerald-400" />
            Recent Incoming Images & PDFs Across All Chats ({recentMedia.length})
          </div>
          <div className="flex gap-2.5 overflow-x-auto pb-1">
            {recentMedia.slice(0, 12).map((m) => (
              <div
                key={m.id}
                className="w-40 shrink-0 rounded-xl bg-slate-900 border border-slate-800 p-2 flex flex-col gap-1.5"
              >
                <div className="text-[10px] font-bold text-emerald-300 truncate">{m.chatKey}</div>
                {m.kind === 'image' ? (
                  <a href={m.previewUrl} target="_blank" rel="noreferrer">
                    <img src={m.previewUrl} alt={m.originalName} className="w-full h-20 object-cover rounded-lg" />
                  </a>
                ) : (
                  <a
                    href={m.previewUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="h-20 rounded-lg bg-slate-950 flex flex-col items-center justify-center p-1.5 text-center"
                  >
                    <FileText className="w-5 h-5 text-rose-400" />
                    <span className="text-[10px] text-slate-300 truncate w-full mt-1">{m.originalName}</span>
                  </a>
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
    </div>
  );
}
