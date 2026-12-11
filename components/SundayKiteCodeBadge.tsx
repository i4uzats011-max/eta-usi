'use client';

import React from 'react';
import {
  decodeSundayKiteContainer,
  splitSundayKiteCode,
  SUNDAYKITE_SALT_LETTERS,
} from '@/lib/sundayKiteContainer';

interface SundayKiteCodeBadgeProps {
  code?: string | null;
  prefix?: string;
  className?: string;
  showPill?: boolean;
}

const E_RANDOM_COLORS = [
  'text-blue-600 font-black',
  'text-violet-600 font-black',
  'text-amber-600 font-black',
  'text-cyan-600 font-black',
  'text-fuchsia-600 font-black',
  'text-indigo-600 font-black',
];

function pickRandomColorForE(code: string, idx: number): string {
  let hash = 0;
  const seed = `${code}:${idx}`;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return E_RANDOM_COLORS[hash % E_RANDOM_COLORS.length];
}

/**
 * Renders a SUNDAYKITE public container code with color coding:
 *   - GREEN:  SUNDAYKITE digit letters (S=1 U=2 N=3 D=4 A=5 Y=6 K=7 I=8 T=9)
 *   - RANDOM: Letter 'E' (0) gets a random non-green/non-red color so zero patterns are disguised
 *   - RED:    3 fixed Salt letters (O, R, L — ignore)
 * Falls back cleanly to plain text for internal container numbers or non-code labels.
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
  const titleText = `SUNDAYKITE Code • Green = Digit (S1 U2 N3 D4 A5 Y6 K7 I8 T9 E0) • Red = Salt (${SUNDAYKITE_SALT_LETTERS.join(', ')} — ignore)`;

  return (
    <span
      title={titleText}
      className={
        showPill
          ? `inline-flex items-center font-mono tracking-wider rounded px-1.5 py-0.5 bg-slate-50 border border-slate-200 ${className}`
          : `inline-flex items-center font-mono tracking-wider ${className}`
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
                ? pickRandomColorForE(raw, idx)
                : 'text-emerald-600 font-black'
          }
        >
          {c.char}
        </span>
      ))}
    </span>
  );
}
