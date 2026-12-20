'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Bot, Cpu, RefreshCw, Send, Sparkles, Trash2, User } from 'lucide-react';

interface ChatMsg {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  modelUsed?: string;
  savedInstruction?: boolean;
  ts: string;
}

const QUICK_PROMPTS = [
  'KVM 4 और पूरे सिस्टम की लाइव हेल्थ बताओ',
  'Central Master Recursive, Nested Learning और Overfitting रिपोर्ट दो',
  'पेंडिंग अप्रूवल रिक्वेस्ट और AI मॉडल एक्यूरेसी बताओ',
  'आज के 12AM Supabase बैकअप और Distillation का स्टेटस क्या है?',
];

export default function DeveloperSystemChatPanel() {
  const [messages, setMessages] = useState<ChatMsg[]>([]);
  const [instructions, setInstructions] = useState<Array<{ id: string; text: string; ts: string }>>([]);
  const [snapshot, setSnapshot] = useState<any>(null);
  const [input, setInput] = useState('');
  const [saveAsInstruction, setSaveAsInstruction] = useState(false);
  const [sending, setSending] = useState(false);
  const [loading, setLoading] = useState(false);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const loadChat = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/developer/system-chat', { cache: 'no-store' });
      if (!res.ok) return;
      const json = await res.json();
      if (json?.success) {
        setMessages(Array.isArray(json.messages) ? json.messages : []);
        setInstructions(Array.isArray(json.instructions) ? json.instructions : []);
        setSnapshot(json.snapshot || null);
      }
    } catch {
      // non-fatal
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadChat();
  }, [loadChat]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, sending]);

  const sendMessage = async (textOverride?: string) => {
    const text = (textOverride ?? input).trim();
    if (!text || sending) return;
    setSending(true);
    if (!textOverride) setInput('');
    const optimistic: ChatMsg = {
      id: `tmp_${Date.now()}`,
      role: 'user',
      content: text,
      savedInstruction: saveAsInstruction,
      ts: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, optimistic]);
    try {
      const res = await fetch('/api/developer/system-chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: text, saveAsInstruction }),
      });
      const json = await res.json();
      if (json?.success && json.assistantMessage) {
        setMessages((prev) => [
          ...prev.filter((m) => m.id !== optimistic.id),
          json.userMessage || optimistic,
          json.assistantMessage,
        ]);
        if (Array.isArray(json.instructions)) setInstructions(json.instructions);
        if (json.snapshot) setSnapshot(json.snapshot);
        setSaveAsInstruction(false);
      }
    } catch {
      setMessages((prev) => [
        ...prev,
        {
          id: `err_${Date.now()}`,
          role: 'assistant',
          content: 'सिस्टम से कनेक्ट करने में अस्थायी समस्या आई — कृपया दोबारा प्रयास करें।',
          ts: new Date().toISOString(),
        },
      ]);
    } finally {
      setSending(false);
    }
  };

  const clearHistory = async () => {
    try {
      const res = await fetch('/api/developer/system-chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'clear' }),
      });
      if (res.ok) setMessages([]);
    } catch {
      // non-fatal
    }
  };

  return (
    <div className="space-y-4">
      {/* Top Live System Context Strip */}
      <div className="rounded-2xl bg-slate-900 border border-slate-800 p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-black text-white flex items-center gap-2">
            <Bot className="w-5 h-5 text-cyan-400" />
            Autonomous System AI Chat (Direct Developer Console)
          </h2>
          <p className="text-xs text-slate-400">
            अपने VPS के ऑटोनॉमस AI (Local Gemma 4 / Llama 3.1 + Cloud Failover) से सीधे बात करें, लाइव रिपोर्ट लें या परमानेंट निर्देश सेव करें
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono">
          {snapshot?.kvm4 && (
            <span className="px-2.5 py-1 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 font-bold">
              KVM 4: {snapshot.kvm4.mode} · RAM {snapshot.kvm4.ramUsedPct}%
            </span>
          )}
          {snapshot?.masterState && (
            <span className="px-2.5 py-1 rounded-xl bg-cyan-500/15 border border-cyan-500/30 text-cyan-300 font-bold">
              Master: {snapshot.masterState.overfitRisk} Risk ({snapshot.masterState.modules?.length || 0} ML)
            </span>
          )}
          <button
            type="button"
            onClick={loadChat}
            className="px-2.5 py-1 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 flex items-center gap-1"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            type="button"
            onClick={clearHistory}
            className="px-2.5 py-1 rounded-xl bg-rose-950/60 hover:bg-rose-900/60 border border-rose-800/50 text-rose-300 flex items-center gap-1"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Clear
          </button>
        </div>
      </div>

      {/* Saved Developer Instructions Banner */}
      {instructions.length > 0 && (
        <div className="rounded-xl bg-purple-950/30 border border-purple-500/30 px-4 py-2.5 space-y-1.5">
          <div className="text-[11px] font-bold text-purple-300 flex items-center gap-1.5">
            <Sparkles className="w-3.5 h-3.5" />
            Saved Persistent Developer Instructions ({instructions.length})
          </div>
          <div className="flex flex-wrap gap-1.5">
            {instructions.slice(-6).map((ins) => (
              <span
                key={ins.id}
                className="px-2 py-0.5 rounded-lg bg-slate-900 border border-purple-500/30 text-[10px] text-slate-200 max-w-xs truncate"
                title={ins.text}
              >
                {ins.text}
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Main Chat Container */}
      <div className="rounded-2xl bg-slate-900 border border-slate-800 flex flex-col h-[540px] overflow-hidden">
        {/* Quick Prompts */}
        <div className="px-4 py-2.5 bg-slate-950/80 border-b border-slate-800 flex flex-wrap gap-2">
          {QUICK_PROMPTS.map((q) => (
            <button
              key={q}
              type="button"
              onClick={() => sendMessage(q)}
              disabled={sending}
              className="px-2.5 py-1 rounded-full bg-slate-800 hover:bg-slate-700 text-[11px] text-slate-200 transition disabled:opacity-50"
            >
              {q}
            </button>
          ))}
        </div>

        {/* Messages Stream */}
        <div className="flex-1 overflow-y-auto p-4 space-y-3">
          {messages.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center text-slate-400 space-y-2 px-6">
              <Cpu className="w-10 h-10 text-cyan-400/70" />
              <div className="text-sm font-bold text-slate-200">
                Direct Developer ↔ Autonomous System Chat Ready
              </div>
              <div className="text-xs max-w-md">
                यहाँ आप अपने सिस्टम से लाइव स्टेटस पूछ सकते हैं, मॉडल्स की एक्यूरेसी चेक कर सकते हैं, या नीचे &ldquo;Save as Persistent Instruction&rdquo; टिक करके सीधे नए नियम दे सकते हैं।
              </div>
            </div>
          ) : (
            messages.map((m) => (
              <div
                key={m.id}
                className={`flex items-start gap-2.5 ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}
              >
                {m.role === 'assistant' && (
                  <div className="w-7 h-7 rounded-full bg-cyan-500/20 border border-cyan-500/40 flex items-center justify-center shrink-0 mt-0.5">
                    <Bot className="w-4 h-4 text-cyan-300" />
                  </div>
                )}
                <div
                  className={`max-w-[82%] rounded-2xl px-3.5 py-2.5 text-xs whitespace-pre-wrap leading-relaxed ${
                    m.role === 'user'
                      ? 'bg-emerald-600 text-white rounded-br-sm'
                      : 'bg-slate-800/90 border border-slate-700 text-slate-100 rounded-bl-sm'
                  }`}
                >
                  {m.savedInstruction && (
                    <div className="text-[10px] font-bold text-amber-200 mb-1">
                      ★ Saved as Persistent System Instruction
                    </div>
                  )}
                  <div>{m.content}</div>
                  <div className="mt-1.5 flex items-center justify-between gap-3 text-[9px] opacity-70 font-mono">
                    <span>{new Date(m.ts).toLocaleTimeString()}</span>
                    {m.modelUsed && <span>{m.modelUsed}</span>}
                  </div>
                </div>
                {m.role === 'user' && (
                  <div className="w-7 h-7 rounded-full bg-emerald-500/20 border border-emerald-500/40 flex items-center justify-center shrink-0 mt-0.5">
                    <User className="w-4 h-4 text-emerald-300" />
                  </div>
                )}
              </div>
            ))
          )}
          {sending && (
            <div className="flex items-center gap-2 text-xs text-cyan-300 font-mono">
              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
              System AI analyzing live KVM 4 &amp; ML telemetry...
            </div>
          )}
          <div ref={bottomRef} />
        </div>

        {/* Input Composer */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            sendMessage();
          }}
          className="p-3 bg-slate-950 border-t border-slate-800 space-y-2"
        >
          <label className="flex items-center gap-2 text-[11px] text-slate-300 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={saveAsInstruction}
              onChange={(e) => setSaveAsInstruction(e.target.checked)}
              className="rounded border-slate-600 bg-slate-800 text-emerald-500"
            />
            <span>Save this message as a Persistent Instruction for the Autonomous System</span>
          </label>
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="अपने ऑटोनॉमस सिस्टम से कुछ भी पूछें या निर्देश दें (Hindi / Hinglish / English)..."
              className="flex-1 rounded-xl bg-slate-900 border border-slate-700 px-3.5 py-2.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-cyan-500"
            />
            <button
              type="submit"
              disabled={sending || !input.trim()}
              className="px-4 py-2.5 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-black font-bold text-xs flex items-center gap-1.5 disabled:opacity-50"
            >
              <Send className="w-3.5 h-3.5" />
              Send
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
