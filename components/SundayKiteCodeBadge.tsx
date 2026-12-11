'use client';

import React from 'react';
import {
  decodeSundayKiteContainer,
  splitSundayKiteCode,
} from '@/lib/sundayKiteContainer';

interface SundayKiteCodeBadgeProps {
  code?: string | null;
  prefix?: string;
  className?: string;
  showPill?: boolean;
}

/**
 * Renders a public container code with color coding (zero tooltips / zero formula exposure):
 *   - GREEN: core letters (S, U, N, D, A, Y, K, I, T)
 *   - BLUE:  letter 'E'
 *   - RED:   salt letters
 */
export default function SundayKiteCodeBadge({
  code,
  prefix = '',
  className = '',
  showPill = false,
}: SundayKiteCodeBadgeProps) {
  const raw = String(code || '').trim();
  if (!raw) return null;

  const decoded = decodeSundayKiteContainer(raw);
  if (!decoded.valid) {
    return (
      <span className={className}>
        {prefix}
        {raw}
      </span>
    );
  }

  const chars = splitSundayKiteCode(raw);

  return (
    <span
      className={
        showPill
          ? `inline font-mono tracking-wider rounded px-1.5 py-0.5 bg-slate-50 border border-slate-200 ${className}`
          : `inline font-mono tracking-wider ${className}`
      }
    >
      {prefix && <span className="mr-1 font-sans font-semibold text-slate-500">{prefix}</span>}
      {chars.map((c, idx) => (
        <span
          key={`${c.char}-${idx}`}
          className={
            c.isSalt
              ? 'text-rose-600 font-black'
              : c.char === 'E'
                ? 'text-blue-600 font-black'
                : 'text-emerald-600 font-black'
          }
        >
          {c.char}
        </span>
      ))}
    </span>
  );
}
