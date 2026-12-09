'use client';

import React from 'react';
import { Download, X } from 'lucide-react';

export function downloadItemImageDataUrl(item: any, idx: number): boolean {
  const src = String(item?.imageDataUrl || '').trim();
  if (!src) return false;
  const extMatch = src.match(/^data:image\/([a-z0-9+]+);/i);
  const ext = extMatch ? (extMatch[1].toLowerCase() === 'jpeg' ? 'jpg' : extMatch[1].toLowerCase()) : 'png';
  const safeMark = String(item?.mark || 'ITEM').replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 20);
  const safeDesc = String(item?.description || 'PHOTO').replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 30);
  const a = document.createElement('a');
  a.href = src;
  a.download = `${String(idx + 1).padStart(2, '0')}_${safeMark}_${safeDesc}.${ext}`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  return true;
}

interface ItemImageModalProps {
  item: any;
  rowIdx: number;
  isDelivered?: boolean;
  onClose: () => void;
  onReplaceImage?: (dataUrl: string) => void;
}

export default function ItemImageModal({
  item,
  rowIdx,
  isDelivered = false,
  onClose,
  onReplaceImage,
}: ItemImageModalProps) {
  if (!item?.imageDataUrl) return null;

  return (
    <div
      className="fixed inset-0 z-[70] bg-black/80 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="bg-slate-900 border border-slate-700 rounded-2xl max-w-lg w-full p-4 space-y-3 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-slate-800 pb-2">
          <div>
            <div className="text-xs font-bold text-cyan-300">
              Row #{rowIdx + 1} • {item.mark || 'ITEM'}
            </div>
            <div className="text-sm font-black text-white">
              {item.description || 'Product Image'}
            </div>
            <div className="text-[11px] text-slate-400">
              HSN: {item.hsnCode || '-'} • CTN: {item.ctn || 0} • Qty: {item.qty || 0} {item.uqc || 'PCS'}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="bg-slate-950 rounded-xl border border-slate-800 p-3 flex items-center justify-center max-h-[60vh] overflow-hidden">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={item.imageDataUrl}
            alt={item.description || 'Product'}
            className="max-h-[55vh] w-auto object-contain rounded"
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          {!isDelivered && onReplaceImage ? (
            <label className="cursor-pointer px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold border border-slate-700">
              Change Image
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (!f) return;
                  const reader = new FileReader();
                  reader.onload = () => onReplaceImage(String(reader.result || ''));
                  reader.readAsDataURL(f);
                }}
              />
            </label>
          ) : (
            <span />
          )}
          <button
            type="button"
            onClick={() => downloadItemImageDataUrl(item, rowIdx)}
            className="px-3.5 py-1.5 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-bold inline-flex items-center gap-1.5"
          >
            <Download className="w-3.5 h-3.5" />
            Download Image
          </button>
        </div>
      </div>
    </div>
  );
}
