'use client';

import React, { useState } from 'react';
import { Download, Plus, Save, Trash2, X } from 'lucide-react';
import { compressUploadedImageFile } from '@/lib/clientExcelUnpacker';

export function getItemImagesList(item: any): string[] {
  const list: string[] = [];
  if (Array.isArray(item?.imageDataUrls)) {
    for (const u of item.imageDataUrls) {
      const s = String(u || '').trim();
      if (s && !list.includes(s)) list.push(s);
    }
  }
  const single = String(item?.imageDataUrl || '').trim();
  if (single && !list.includes(single)) list.unshift(single);
  return list;
}

export function downloadSingleImageUrl(src: string, item: any, idx: number, imgSubIdx = 0): boolean {
  const clean = String(src || '').trim();
  if (!clean) return false;
  const extMatch = clean.match(/^data:image\/([a-z0-9+]+);/i);
  const ext = extMatch ? (extMatch[1].toLowerCase() === 'jpeg' ? 'jpg' : extMatch[1].toLowerCase()) : 'png';
  const safeMark = String(item?.mark || 'ITEM').replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 20);
  const safeDesc = String(item?.description || 'PHOTO').replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 30);
  const suffix = imgSubIdx > 0 ? `_img${imgSubIdx + 1}` : '';
  const a = document.createElement('a');
  a.href = clean;
  a.download = `${String(idx + 1).padStart(2, '0')}_${safeMark}_${safeDesc}${suffix}.${ext}`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  return true;
}

export function downloadItemImageDataUrl(item: any, idx: number): boolean {
  const imgs = getItemImagesList(item);
  if (imgs.length === 0) return false;
  imgs.forEach((src, subIdx) => {
    setTimeout(() => downloadSingleImageUrl(src, item, idx, subIdx), subIdx * 120);
  });
  return true;
}

interface ItemImageModalProps {
  item: any;
  rowIdx: number;
  isDelivered?: boolean;
  saving?: boolean;
  onClose: () => void;
  onReplaceImage?: (dataUrl: string) => void;
  onUpdateImages?: (dataUrls: string[]) => void;
  onSaveDraft?: () => void;
}

export default function ItemImageModal({
  item,
  rowIdx,
  isDelivered = false,
  saving = false,
  onClose,
  onReplaceImage,
  onUpdateImages,
  onSaveDraft,
}: ItemImageModalProps) {
  const images = getItemImagesList(item);
  const [activeIdx, setActiveIdx] = useState(0);

  if (images.length === 0) return null;
  const safeIdx = Math.min(activeIdx, images.length - 1);
  const activeSrc = images[safeIdx];

  const handleAddFiles = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const readers = Array.from(files)
      .slice(0, 10)
      .map((f) => compressUploadedImageFile(f, 360, 0.8));
    Promise.all(readers).then((added) => {
      const next = [...images];
      for (const u of added) {
        if (u && !next.includes(u) && next.length < 12) next.push(u);
      }
      if (onUpdateImages) onUpdateImages(next);
      else if (onReplaceImage && next[0]) onReplaceImage(next[0]);
      setActiveIdx(next.length - 1);
    });
  };

  const handleRemoveActive = () => {
    if (isDelivered || images.length === 0) return;
    const next = images.filter((_, i) => i !== safeIdx);
    if (onUpdateImages) onUpdateImages(next);
    else if (onReplaceImage) onReplaceImage(next[0] || '');
    setActiveIdx(Math.max(0, safeIdx - 1));
    if (next.length === 0) onClose();
  };

  return (
    <div
      className="fixed inset-0 z-[70] bg-black/75 flex items-center justify-center p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="bg-white border border-slate-300 rounded-2xl max-w-2xl w-full p-4 space-y-3 shadow-2xl text-slate-900"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-slate-200 pb-2.5">
          <div>
            <div className="text-xs font-bold text-indigo-700">
              Row #{rowIdx + 1} • {item.mark || 'ITEM'} • Image {safeIdx + 1} of {images.length}
            </div>
            <div className="text-sm font-black text-slate-900">
              {item.description || 'Product Image'}
            </div>
            <div className="text-[11px] text-slate-500">
              HSN: {item.hsnCode || '-'} • CTN: {item.ctn || 0} • Qty: {item.qty || 0} {item.uqc || 'PCS'}
              {Array.isArray(item.mergedFrom) && item.mergedFrom.length > 1
                ? ` • Merged from ${item.mergedFrom.length} branches`
                : ''}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-600"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Main Active Image */}
        <div className="bg-slate-50 rounded-xl border border-slate-200 p-3 flex items-center justify-center max-h-[52vh] overflow-hidden">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={activeSrc}
            alt={`${item.description || 'Product'} #${safeIdx + 1}`}
            className="max-h-[48vh] w-auto object-contain rounded"
          />
        </div>

        {/* Multi-Image Thumbnail Strip (supports 5–12 images per item!) */}
        {images.length > 1 && (
          <div className="flex items-center gap-2 overflow-x-auto pb-1">
            {images.map((src, i) => (
              <button
                key={i}
                type="button"
                onClick={() => setActiveIdx(i)}
                className={`relative shrink-0 h-14 w-14 rounded-lg border-2 p-0.5 bg-white overflow-hidden transition ${
                  i === safeIdx ? 'border-indigo-600 ring-2 ring-indigo-200' : 'border-slate-200 hover:border-slate-400'
                }`}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={src} alt={`Thumb ${i + 1}`} className="h-full w-full object-contain" />
                <span className="absolute bottom-0 right-0 rounded-tl bg-slate-900/75 px-1 text-[9px] font-bold text-white">
                  {i + 1}
                </span>
              </button>
            ))}
          </div>
        )}

        {/* Merged Branch Lineage (if item was merged from multiple branches) */}
        {Array.isArray(item.mergedFrom) && item.mergedFrom.length > 1 && (
          <div className="rounded-xl border border-indigo-200 bg-indigo-50/60 px-3 py-2 text-[11px] text-indigo-950">
            <div className="font-bold text-indigo-800 mb-1">
              Merged Lineage ({item.mergedFrom.length} source branches):
            </div>
            <div className="max-h-24 overflow-y-auto space-y-0.5">
              {item.mergedFrom.map((b: any, bi: number) => (
                <div key={bi} className="flex items-center justify-between gap-2 text-[10px]">
                  <span className="truncate font-medium">
                    {bi + 1}. {b.description} {b.receipt ? `(#${b.receipt})` : ''}
                  </span>
                  <span className="shrink-0 font-mono text-indigo-700">
                    {b.ctn} CTN · {b.qty} PCS · {Number(b.cbm || 0).toFixed(2)} m³
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-200">
          <div className="flex flex-wrap items-center gap-2">
            {!isDelivered && (onUpdateImages || onReplaceImage) && (
              <label className="cursor-pointer px-3 py-1.5 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-xs font-semibold border border-indigo-200 inline-flex items-center gap-1">
                <Plus className="w-3.5 h-3.5" /> Add Photo(s)
                <input
                  type="file"
                  multiple
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  onChange={(e) => handleAddFiles(e.target.files)}
                />
              </label>
            )}
            {!isDelivered && (onUpdateImages || onReplaceImage) && (
              <button
                type="button"
                onClick={handleRemoveActive}
                className="px-2.5 py-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-semibold border border-rose-200 inline-flex items-center gap-1"
              >
                <Trash2 className="w-3.5 h-3.5" /> Remove
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            {!isDelivered && onSaveDraft && (
              <button
                type="button"
                disabled={saving}
                onClick={onSaveDraft}
                className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-bold inline-flex items-center gap-1.5"
              >
                <Save className="w-3.5 h-3.5" />
                {saving ? 'Saving...' : 'Save Images'}
              </button>
            )}
            <button
              type="button"
              onClick={() => downloadSingleImageUrl(activeSrc, item, rowIdx, safeIdx)}
              className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-white text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5" />
              Download This
            </button>
            {images.length > 1 && (
              <button
                type="button"
                onClick={() => downloadItemImageDataUrl(item, rowIdx)}
                className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold inline-flex items-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5" />
                Download All ({images.length})
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
