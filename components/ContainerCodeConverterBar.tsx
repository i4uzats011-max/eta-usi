'use client';

import React, { useState } from 'react';
import { ArrowLeftRight, Check, Copy } from 'lucide-react';
import {
  decodeSundayKiteContainer,
  encodeSundayKiteContainer,
  extractContainerDigits4,
} from '@/lib/sundayKiteContainer';
import SundayKiteCodeBadge from '@/components/SundayKiteCodeBadge';

export type ContainerDisplayMode = 'actual' | 'coding' | 'both';

interface ContainerCodeConverterBarProps {
  mode: ContainerDisplayMode;
  onModeChange: (mode: ContainerDisplayMode) => void;
  compact?: boolean;
}

/**
 * Internal-Only 2-Way Container Code Converter (Actual <-> Coding) + Display Toggle (Actual | Coding | Both).
 * Never rendered on public pages.
 */
export default function ContainerCodeConverterBar({
  mode,
  onModeChange,
  compact = false,
}: ContainerCodeConverterBarProps) {
  const [input, setInput] = useState('');
  const [copied, setCopied] = useState(false);

  const trimmed = input.trim();
  const decoded = trimmed ? decodeSundayKiteContainer(trimmed) : { valid: false };
  const digits4 = trimmed && !decoded.valid ? extractContainerDigits4(trimmed) : null;
  const encoded = digits4 ? encodeSundayKiteContainer(trimmed) : '';

  const resultCopyValue = decoded.valid
    ? `USSI-${decoded.numberStr}`
    : encoded || '';

  const handleCopy = () => {
    if (!resultCopyValue) return;
    if (navigator.clipboard) {
      navigator.clipboard.writeText(resultCopyValue).catch(() => {});
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className={`flex flex-wrap items-center gap-2 ${compact ? 'text-[11px]' : 'text-xs'}`}>
      {/* 3-Way Container Display Toggle: Actual | Coding (Screenshot-Safe) | Both */}
      <div className="inline-flex items-center rounded-lg border border-slate-200 bg-white p-0.5 shadow-2xs">
        <button
          type="button"
          onClick={() => onModeChange('actual')}
          className={`rounded-md px-2 py-1 text-[11px] font-bold transition ${
            mode === 'actual'
              ? 'bg-slate-900 text-white shadow-2xs'
              : 'text-slate-600 hover:bg-slate-100'
          }`}
          title="Show Internal Container Alias only (e.g. USSI-369)"
        >
          Actual
        </button>
        <button
          type="button"
          onClick={() => onModeChange('coding')}
          className={`rounded-md px-2 py-1 text-[11px] font-bold transition ${
            mode === 'coding'
              ? 'bg-emerald-600 text-white shadow-2xs'
              : 'text-slate-600 hover:bg-slate-100'
          }`}
          title="Show Coding Word only (hide internal USSI number for ETA screenshots)"
        >
          Coding
        </button>
        <button
          type="button"
          onClick={() => onModeChange('both')}
          className={`rounded-md px-2 py-1 text-[11px] font-bold transition ${
            mode === 'both'
              ? 'bg-indigo-600 text-white shadow-2xs'
              : 'text-slate-600 hover:bg-slate-100'
          }`}
          title="Show BOTH Internal Alias and Coding Word side-by-side"
        >
          Both
        </button>
      </div>

      {/* 2-Way Live Converter: Type USSI-301 / 301 OR Coding Word (e.g. NEWS / NOBODY) */}
      <div className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2 py-1 shadow-2xs">
        <ArrowLeftRight className="h-3.5 w-3.5 text-indigo-500 shrink-0" />
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Convert: 301 ↔ NEWS"
          className="w-36 bg-transparent text-[11px] font-mono font-semibold text-slate-800 placeholder:text-slate-400 focus:outline-none"
        />
        {decoded.valid && (
          <span className="inline-flex items-center gap-1 rounded bg-indigo-50 px-1.5 py-0.5 font-mono text-[11px] font-black text-indigo-800 border border-indigo-200">
            USSI-{decoded.numberStr}
            <button
              type="button"
              onClick={handleCopy}
              className="text-indigo-500 hover:text-indigo-800"
              title="Copy result"
            >
              {copied ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
            </button>
          </span>
        )}
        {!decoded.valid && encoded && (
          <span className="inline-flex items-center gap-1 rounded bg-slate-50 px-1.5 py-0.5 text-[11px] border border-slate-200">
            <SundayKiteCodeBadge code={encoded} />
            <button
              type="button"
              onClick={handleCopy}
              className="text-slate-400 hover:text-slate-700"
              title="Copy coding word"
            >
              {copied ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
            </button>
          </span>
        )}
      </div>
    </div>
  );
}
