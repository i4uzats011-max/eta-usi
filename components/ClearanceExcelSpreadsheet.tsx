'use client';

import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import {
  Plus,
  Trash2,
  Copy,
  ClipboardPaste,
  Undo2,
  Maximize2,
  Minimize2,
  Scissors,
  ArrowUp,
  ArrowDown,
  Bold,
  Palette,
  Columns,
  Save,
  CheckCircle2,
  Download,
  Lock,
  X,
  Combine,
  Image as ImageIcon,
  Eye,
} from 'lucide-react';
import {
  adjustItemsToTargetUsd,
  clubPackingListItems,
  mergeSelectedPackingListRows,
  mergeSimilarPackingListItems,
} from '@/lib/clearanceDocGenerator';
import ItemImageModal, { downloadItemImageDataUrl, getItemImagesList } from '@/components/ItemImageModal';
import { compressUploadedImageFile } from '@/lib/clientExcelUnpacker';

export interface SpreadsheetCustomCol {
  key: string;
  label: string;
}

export interface SpreadsheetCellStyle {
  bg?: string;
  color?: string;
  bold?: boolean;
}

interface ColumnDef {
  key: string;
  label: string;
  widthPx: number;
  type: 'text' | 'number' | 'select' | 'readonly' | 'image';
  options?: string[];
  isCustom?: boolean;
}

interface ClearanceExcelSpreadsheetProps {
  items: any[];
  onChangeItems: (next: any[]) => void;
  customColumns: SpreadsheetCustomCol[];
  onChangeCustomColumns: (cols: SpreadsheetCustomCol[]) => void;
  sheetTab: 'ci' | 'pl';
  onChangeSheetTab: (tab: 'ci' | 'pl') => void;
  isDelivered: boolean;
  containerNo: string;
  invoiceNo: string;
  exchangeRate: number;
  targetTotalUsd?: string;
  onChangeTargetTotalUsd?: (val: string) => void;
  onSplitRow: (idx: number, parts: number) => void;
  onSaveDraft: () => void;
  onFinalize: () => void;
  onDownloadXlsx: (withImages: boolean) => void;
  saving?: boolean;
  downloading?: boolean;
}

const BG_PALETTE: Array<{ label: string; hex?: string; swatch: string }> = [
  { label: 'Clear', hex: undefined, swatch: 'bg-transparent border border-slate-500' },
  { label: 'Yellow', hex: '#FEF08A', swatch: 'bg-yellow-200' },
  { label: 'Green', hex: '#BBF7D0', swatch: 'bg-green-200' },
  { label: 'Sky', hex: '#BAE6FD', swatch: 'bg-sky-200' },
  { label: 'Rose', hex: '#FECDD3', swatch: 'bg-rose-200' },
  { label: 'Amber', hex: '#FDE68A', swatch: 'bg-amber-200' },
  { label: 'Purple', hex: '#E9D5FF', swatch: 'bg-purple-200' },
];

const TEXT_PALETTE: Array<{ label: string; hex?: string; swatch: string }> = [
  { label: 'Default', hex: undefined, swatch: 'bg-slate-200 border border-slate-500' },
  { label: 'Dark Slate', hex: '#0F172A', swatch: 'bg-slate-900' },
  { label: 'Crimson', hex: '#B91C1C', swatch: 'bg-red-700' },
  { label: 'Royal Blue', hex: '#1D4ED8', swatch: 'bg-blue-700' },
  { label: 'Emerald', hex: '#047857', swatch: 'bg-emerald-700' },
];

function colIndexToLetter(idx: number): string {
  let n = idx + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

export default function ClearanceExcelSpreadsheet({
  items,
  onChangeItems,
  customColumns,
  onChangeCustomColumns,
  sheetTab,
  onChangeSheetTab,
  isDelivered,
  containerNo,
  invoiceNo,
  exchangeRate,
  targetTotalUsd = '',
  onChangeTargetTotalUsd,
  onSplitRow,
  onSaveDraft,
  onFinalize,
  onDownloadXlsx,
  saving = false,
  downloading = false,
}: ClearanceExcelSpreadsheetProps) {
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [hiddenStdCols, setHiddenStdCols] = useState<string[]>([]);
  const [showColMenu, setShowColMenu] = useState(false);
  const [newColName, setNewColName] = useState('');
  const [splitPartsCount, setSplitPartsCount] = useState(2);

  // Excel selection & editing state
  const [activeCell, setActiveCell] = useState<{ row: number; col: number }>({ row: 0, col: 0 });
  const [selAnchor, setSelAnchor] = useState<{ row: number; col: number }>({ row: 0, col: 0 });
  const [editingCell, setEditingCell] = useState<{ row: number; col: number } | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [statusNotice, setStatusNotice] = useState('');
  const [previewImageIdx, setPreviewImageIdx] = useState<number | null>(null);
  const [showImageGallery, setShowImageGallery] = useState(false);
  const [showMultiLoadAudit, setShowMultiLoadAudit] = useState(false);
  const [multiLoadFilter, setMultiLoadFilter] = useState<'all' | 'multi' | 'mismatch'>('all');
  const [checkedRows, setCheckedRows] = useState<number[]>([]);
  const [mismatchInspect, setMismatchInspect] = useState<{
    rowIdx: number;
    field: 'ctn' | 'cbm' | 'grossWtKg';
    item: any;
  } | null>(null);
  const [mismatchHistory, setMismatchHistory] = useState<any | null>(null);
  const [mismatchHistoryLoading, setMismatchHistoryLoading] = useState(false);
  const [localTargetUsd, setLocalTargetUsd] = useState(targetTotalUsd);

  // Fetch live stage-wise Warehouse Receipt history (Received -> Container-wise Loaded -> Available -> China WH)
  useEffect(() => {
    const rec = String(mismatchInspect?.item?.receipt || '').split(',')[0].trim();
    if (!mismatchInspect || !rec || rec === '-' || rec.length < 4) {
      setMismatchHistory(null);
      setMismatchHistoryLoading(false);
      return;
    }
    let cancelled = false;
    setMismatchHistoryLoading(true);
    setMismatchHistory(null);
    fetch(`/api/warehouse/receipt-history?receipt=${encodeURIComponent(rec)}`, { cache: 'no-store' })
      .then((r) => r.json())
      .then((d) => {
        if (!cancelled && d?.success) setMismatchHistory(d);
      })
      .catch(() => null)
      .finally(() => {
        if (!cancelled) setMismatchHistoryLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [mismatchInspect]);

  useEffect(() => {
    setLocalTargetUsd(targetTotalUsd);
  }, [targetTotalUsd]);

  // Undo stack (up to 25 steps)
  const [undoStack, setUndoStack] = useState<Array<{ items: any[]; customColumns: SpreadsheetCustomCol[] }>>([]);

  const gridRef = useRef<HTMLDivElement>(null);
  const cellInputRef = useRef<HTMLInputElement>(null);

  // Auto-scroll active cell into view like native Excel (accounting for sticky header & sticky row-# column!)
  useEffect(() => {
    const container = gridRef.current;
    if (!container) return;
    const cellEl = container.querySelector(`[data-cell="${activeCell.row}-${activeCell.col}"]`) as HTMLElement | null;
    if (!cellEl) return;

    const theadEl = container.querySelector('thead') as HTMLElement | null;
    const stickyTopPx = (theadEl?.offsetHeight || 54) + 6;
    const stickyLeftPx = 46; // sticky row-# column width
    const cRect = container.getBoundingClientRect();
    const elRect = cellEl.getBoundingClientRect();

    // Vertical scroll inside spreadsheet container (explicitly accounts for sticky thead height!)
    if (container.scrollHeight > container.clientHeight + 2) {
      if (elRect.top < cRect.top + stickyTopPx) {
        container.scrollTop = Math.max(0, container.scrollTop - (cRect.top + stickyTopPx - elRect.top));
      } else if (elRect.bottom > cRect.bottom - 14) {
        container.scrollTop += elRect.bottom - (cRect.bottom - 14);
      }
    } else {
      cellEl.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }

    // Horizontal scroll inside spreadsheet container
    if (elRect.left < cRect.left + stickyLeftPx) {
      container.scrollLeft = Math.max(0, container.scrollLeft - (cRect.left + stickyLeftPx - elRect.left));
    } else if (elRect.right > cRect.right - 14) {
      container.scrollLeft += elRect.right - (cRect.right - 14);
    }
  }, [activeCell.row, activeCell.col]);

  // Build Receipt <-> Marka <-> Source Packing List Sheet bunches so multi-item packing lists visually group & reconcile together
  const plBunchByFirstRow = useMemo(() => {
    const groups = new Map<
      string,
      {
        key: string;
        receipt: string;
        mark: string;
        sourceSheet: string;
        whCommodity: string;
        firstRowIdx: number;
        rowIdxs: number[];
        loadedCtn: number;
        loadedWt: number;
        loadedCbm: number;
        sumCtn: number;
        sumQty: number;
        sumWt: number;
        sumCbm: number;
        partyPlCtn: number;
        partyPlWt: number;
        partyPlCbm: number;
        diffCtn: number;
        diffWt: number;
        diffCbm: number;
        hasMismatch: boolean;
      }
    >();
    items.forEach((it, idx) => {
      const rec = String(it?.receipt || '').split(',')[0].trim();
      const sheet = String(it?.sourceSheetName || '').trim();
      const mark = String(it?.mark || '').trim();
      const gKey =
        String(it?.plGroupKey || '').trim() ||
        (rec ? `REC::${rec.toUpperCase()}` : sheet ? `SH::${sheet.toUpperCase()}` : `ROW::${idx}`);
      const existing = groups.get(gKey);
      if (!existing) {
        groups.set(gKey, {
          key: gKey,
          receipt: rec,
          mark,
          sourceSheet: sheet,
          whCommodity: String(it?.warehouseEntryCommodity || it?.originalDescription || '').trim(),
          firstRowIdx: idx,
          rowIdxs: [idx],
          loadedCtn: Number(it?.loadingListCtn ?? it?.warehouseReceivedCtn ?? 0),
          loadedWt: Number(it?.loadingListWtKg ?? it?.warehouseReceivedWtKg ?? 0),
          loadedCbm: Number(it?.loadingListCbm ?? it?.warehouseReceivedCbm ?? 0),
          sumCtn: Number(it?.ctn || 0),
          sumQty: Number(it?.qty || 0),
          sumWt: Number(it?.grossWtKg || 0),
          sumCbm: Number(it?.cbm || 0),
          partyPlCtn: Number(it?.partyPlCtn || 0),
          partyPlWt: Number(it?.partyPlWtKg || 0),
          partyPlCbm: Number(it?.partyPlCbm || 0),
          diffCtn: Number(it?.plVsLoadingCtnDiff || 0),
          diffWt: Number(it?.plVsLoadingWtDiff || 0),
          diffCbm: Number(it?.plVsLoadingCbmDiff || 0),
          hasMismatch: Boolean(it?.hasPlVsLoadingMismatch),
        });
      } else {
        existing.rowIdxs.push(idx);
        existing.sumCtn += Number(it?.ctn || 0);
        existing.sumQty += Number(it?.qty || 0);
        existing.sumWt += Number(it?.grossWtKg || 0);
        existing.sumCbm += Number(it?.cbm || 0);
        if (Number(it?.partyPlCtn || 0) > existing.partyPlCtn) existing.partyPlCtn = Number(it.partyPlCtn);
        if (Number(it?.partyPlWtKg || 0) > existing.partyPlWt) existing.partyPlWt = Number(it.partyPlWtKg);
        if (Number(it?.partyPlCbm || 0) > existing.partyPlCbm) existing.partyPlCbm = Number(it.partyPlCbm);
        if (it?.hasPlVsLoadingMismatch) existing.hasMismatch = true;
      }
    });
    const byRow = new Map<number, NonNullable<ReturnType<typeof groups.get>>>();
    for (const g of groups.values()) {
      if (g.partyPlCtn <= 0) g.partyPlCtn = g.loadedCtn > 0 ? g.loadedCtn + g.diffCtn : g.sumCtn;
      if (g.partyPlWt <= 0) g.partyPlWt = g.loadedWt > 0 ? g.loadedWt + g.diffWt : g.sumWt;
      if (g.partyPlCbm <= 0) g.partyPlCbm = g.loadedCbm > 0 ? g.loadedCbm + g.diffCbm : g.sumCbm;
      if (g.rowIdxs.length > 1 || g.hasMismatch || g.receipt || g.sourceSheet) {
        byRow.set(g.firstRowIdx, g);
      }
    }
    return byRow;
  }, [items]);

  // Summarize Packing List vs Loading List (Master Receipt) CTN / CBM / Weight mismatches
  const plVsLoadingMismatches = useMemo(() => {
    const seen = new Set<string>();
    const out: Array<{
      key: string;
      receipt: string;
      mark: string;
      ctnDiff: number;
      cbmDiff: number;
      wtDiff: number;
    }> = [];
    for (const it of items) {
      if (!it?.hasPlVsLoadingMismatch) continue;
      const key = `${it.receipt || ''}::${it.mark || ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        key,
        receipt: String(it.receipt || '-'),
        mark: String(it.mark || '-'),
        ctnDiff: Number(it.plVsLoadingCtnDiff || 0),
        cbmDiff: Number(it.plVsLoadingCbmDiff || 0),
        wtDiff: Number(it.plVsLoadingWtDiff || 0),
      });
    }
    return out;
  }, [items]);

  const baseColumns: ColumnDef[] = useMemo(() => {
    const std: ColumnDef[] =
      sheetTab === 'ci'
        ? [
            { key: 'mark', label: 'MARK / PARTY', widthPx: 115, type: 'text' },
            { key: 'imageDataUrl', label: 'IMAGE', widthPx: 92, type: 'image' },
            { key: 'originalDescription', label: 'ORIG RECEIPT (CHINESE)', widthPx: 165, type: 'readonly' },
            { key: 'description', label: 'PRODUCT NAME (CUSTOMS)', widthPx: 260, type: 'text' },
            { key: 'hsnCode', label: 'HSN CODE', widthPx: 105, type: 'text' },
            { key: 'uqc', label: 'UNIT', widthPx: 76, type: 'select', options: ['PCS', 'SET', 'PAIR', 'KGS', 'DOZ'] },
            { key: 'ctn', label: 'TOTAL CTN', widthPx: 82, type: 'number' },
            { key: 'qty', label: 'TOTAL PCS', widthPx: 92, type: 'number' },
            { key: 'billQty', label: 'BILLING QTY', widthPx: 96, type: 'readonly' },
            { key: 'netWtKg', label: 'NET WT (KG)', widthPx: 96, type: 'number' },
            { key: 'unitPriceUsd', label: 'PER UNIT ($)', widthPx: 98, type: 'number' },
            { key: 'totalUsd', label: 'AMOUNT ($ USD)', widthPx: 112, type: 'readonly' },
            { key: 'bisRNumber', label: 'BIS REG NO.', widthPx: 130, type: 'text' },
            { key: 'systemRemarks', label: 'SYSTEM REMARKS (DISCREPANCY & IMPACT)', widthPx: 290, type: 'text' },
            { key: 'humanRemarks', label: 'HUMAN REMARKS (REASON & IMPACT)', widthPx: 290, type: 'text' },
          ]
        : [
            { key: 'mark', label: 'MARK / PARTY', widthPx: 115, type: 'text' },
            { key: 'imageDataUrl', label: 'IMAGE', widthPx: 92, type: 'image' },
            { key: 'originalDescription', label: 'ORIG DOC ITEM', widthPx: 165, type: 'readonly' },
            { key: 'description', label: 'DISCRIPTION (CUSTOMS)', widthPx: 250, type: 'text' },
            { key: 'material', label: 'MATERIAL', widthPx: 115, type: 'text' },
            { key: 'modelNo', label: 'MODEL NO', widthPx: 110, type: 'text' },
            { key: 'useFor', label: 'USE FOR', widthPx: 140, type: 'text' },
            { key: 'hsnCode', label: 'HSN CODE', widthPx: 100, type: 'text' },
            { key: 'uqc', label: 'UNIT', widthPx: 76, type: 'select', options: ['PCS', 'SET', 'PAIR', 'KGS', 'DOZ'] },
            { key: 'ctn', label: 'TOTAL CTN', widthPx: 82, type: 'number' },
            { key: 'qtyPerCtn', label: 'QTY/CTN', widthPx: 80, type: 'number' },
            { key: 'billQty', label: 'BILLING QTY', widthPx: 96, type: 'readonly' },
            { key: 'qty', label: 'TOTAL QTY IN PCS', widthPx: 110, type: 'number' },
            { key: 'netWtKg', label: 'NET WT (KG)', widthPx: 96, type: 'number' },
            { key: 'grossWtKg', label: 'GROSS WT (KG)', widthPx: 105, type: 'number' },
            { key: 'cbm', label: 'CBM', widthPx: 80, type: 'number' },
            { key: 'cbmCalcFormula', label: 'CBM CALC (L×W×H)', widthPx: 185, type: 'text' },
            { key: 'cargoType', label: 'TYPE', widthPx: 90, type: 'select', options: ['NORMAL', 'SENSITIVE', 'BIS', 'BATTERY'] },
            { key: 'systemRemarks', label: 'SYSTEM REMARKS (DISCREPANCY & IMPACT)', widthPx: 290, type: 'text' },
            { key: 'humanRemarks', label: 'HUMAN REMARKS (REASON & IMPACT)', widthPx: 290, type: 'text' },
          ];

    const custom: ColumnDef[] = customColumns.map((c) => ({
      key: c.key,
      label: c.label.toUpperCase(),
      widthPx: 140,
      type: 'text',
      isCustom: true,
    }));

    const remarkKeys = new Set(['systemRemarks', 'humanRemarks']);
    const visibleStd = std.filter((c) => !hiddenStdCols.includes(c.key));
    const beforeRemarks = visibleStd.filter((c) => !remarkKeys.has(c.key));
    const tailRemarks = visibleStd.filter((c) => remarkKeys.has(c.key));
    return [...beforeRemarks, ...custom, ...tailRemarks];
  }, [sheetTab, customColumns, hiddenStdCols]);

  const pushUndoSnapshot = useCallback(
    (curItems: any[], curCols: SpreadsheetCustomCol[]) => {
      setUndoStack((prev) => [...prev.slice(-24), { items: JSON.parse(JSON.stringify(curItems)), customColumns: [...curCols] }]);
    },
    []
  );

  const handleUndo = useCallback(() => {
    if (isDelivered || undoStack.length === 0) return;
    const last = undoStack[undoStack.length - 1];
    setUndoStack((prev) => prev.slice(0, -1));
    onChangeItems(last.items);
    onChangeCustomColumns(last.customColumns);
    setEditingCell(null);
    setStatusNotice('Undid last sheet change');
  }, [isDelivered, undoStack, onChangeItems, onChangeCustomColumns]);

  const getCellRawValue = useCallback(
    (rowIdx: number, col: ColumnDef): string => {
      const it = items[rowIdx];
      if (!it) return '';
      if (col.isCustom) {
        const val = it.customCols?.[col.key];
        return val === undefined || val === null ? '' : String(val);
      }
      if (col.key === 'billQty') {
        const uqc = String(it.uqc || 'PCS').toUpperCase();
        const bq = uqc === 'KGS' ? Number(it.netWtKg || 0) : uqc === 'DOZ' ? Number(it.qty || 0) / 12 : Number(it.qty || 0);
        return Number(bq.toFixed(2)).toString();
      }
      if (col.key === 'totalUsd') {
        const uqc = String(it.uqc || 'PCS').toUpperCase();
        const bq = uqc === 'KGS' ? Number(it.netWtKg || 0) : uqc === 'DOZ' ? Number(it.qty || 0) / 12 : Number(it.qty || 0);
        return (bq * Number(it.unitPriceUsd || 0)).toFixed(2);
      }
      if (col.key === 'systemRemarks') {
        if (it.systemRemarks && String(it.systemRemarks).trim()) return String(it.systemRemarks);
        const orig = String(it.originalDescription || '').trim();
        const desc = String(it.description || '').trim();
        const hsn = String(it.hsnCode || '').trim();
        if (orig && desc && orig.toUpperCase() !== desc.toUpperCase()) {
          return `[SYSTEM] Discrepancy vs Orig: "${orig}" -> "${desc}" | Reason: Customs specificity | HSN: ${hsn || 'Auto'}`;
        }
        return `[SYSTEM] Matched Orig Doc | HSN: ${hsn || 'Pending'}`;
      }
      if (col.key === 'humanRemarks') {
        return String(it.humanRemarks || '');
      }
      if (col.key === 'originalDescription') {
        return String(it.originalDescription || it.description || '');
      }
      const val = it[col.key];
      return val === undefined || val === null ? '' : String(val);
    },
    [items]
  );

  const applyCellUpdate = useCallback(
    (rowIdx: number, col: ColumnDef, rawVal: string, recordUndo = true) => {
      if (isDelivered || col.type === 'readonly' || !items[rowIdx]) return;
      if (recordUndo) pushUndoSnapshot(items, customColumns);

      const next = [...items];
      const target = { ...next[rowIdx] };
      const oldVal = getCellRawValue(rowIdx, col);

      if (col.isCustom) {
        target.customCols = { ...(target.customCols || {}), [col.key]: rawVal };
      } else if (col.type === 'number') {
        const num = Number(rawVal);
        target[col.key] = Number.isFinite(num) ? num : 0;
      } else if (col.key === 'imageDataUrl') {
        target.imageDataUrl = rawVal;
        target.imageDataUrls = rawVal ? [rawVal, ...((target.imageDataUrls || []).filter((u: string) => u && u !== rawVal))] : [];
      } else {
        target[col.key] = col.key === 'mark' || col.key === 'cargoType' ? rawVal.toUpperCase() : rawVal;
      }

      // Auto-record Human Discrepancy, Reason & Impact whenever an operator changes data fields
      const nextValStr = col.isCustom ? rawVal : String(target[col.key] ?? '');
      if (col.key !== 'systemRemarks' && col.key !== 'humanRemarks' && oldVal.trim() !== nextValStr.trim()) {
        const prevHuman = String(target.humanRemarks || '').trim();
        const impactHint =
          col.key === 'hsnCode'
            ? 'Duty rate / BCD+IGST classification updated'
            : col.key === 'unitPriceUsd' || col.key === 'qty' || col.key === 'netWtKg' || col.key === 'uqc'
              ? 'Invoice assessable value & duty quantum updated'
              : col.key === 'description'
                ? 'Customs declaration clarity updated'
                : 'Manifest field override';
        const entry = `[HUMAN] ${col.label}: "${oldVal}" -> "${nextValStr}" | Reason: Operator edit | Impact: ${impactHint}`;
        target.humanRemarks = prevHuman ? `${prevHuman}; ${entry}` : entry;
      }

      next[rowIdx] = target;
      onChangeItems(next);
    },
    [isDelivered, items, customColumns, pushUndoSnapshot, onChangeItems, getCellRawValue]
  );

  const startEditing = useCallback(
    (row: number, colIdx: number, initialChar?: string) => {
      if (isDelivered) return;
      const col = baseColumns[colIdx];
      if (!col || col.type === 'readonly' || col.type === 'image') return;
      setEditingCell({ row, col: colIdx });
      setEditDraft(initialChar !== undefined ? initialChar : getCellRawValue(row, col));
      setTimeout(() => cellInputRef.current?.focus(), 0);
    },
    [isDelivered, baseColumns, getCellRawValue]
  );

  const commitEdit = useCallback(
    (moveRow = 0, moveCol = 0, moveSelection = true) => {
      if (!editingCell) return;
      const col = baseColumns[editingCell.col];
      if (col && col.type !== 'readonly' && col.type !== 'image') {
        applyCellUpdate(editingCell.row, col, editDraft, true);
      }
      setEditingCell(null);
      if (moveSelection) {
        const nextR = Math.max(0, Math.min(items.length - 1, editingCell.row + moveRow));
        const nextC = Math.max(0, Math.min(baseColumns.length - 1, editingCell.col + moveCol));
        setActiveCell({ row: nextR, col: nextC });
        setSelAnchor({ row: nextR, col: nextC });
        setTimeout(() => gridRef.current?.focus(), 0);
      }
    },
    [editingCell, baseColumns, editDraft, applyCellUpdate, items.length]
  );

  const handleApplyTargetUsd = useCallback(() => {
    const val = Number(localTargetUsd);
    if (isDelivered || !Number.isFinite(val) || val <= 0 || items.length === 0) return;
    pushUndoSnapshot(items, customColumns);
    const adjusted = adjustItemsToTargetUsd(items, val);
    onChangeItems(adjusted);
    setStatusNotice(`Adjusted all unit rates to Target Shipment USD $${val.toFixed(2)} (Ctrl+Z to undo)`);
    setTimeout(() => gridRef.current?.focus(), 0);
  }, [localTargetUsd, isDelivered, items, customColumns, pushUndoSnapshot, onChangeItems]);

  // Count how many rows can be clubbed (repeating Mark + Description + HSN + Unit)
  const clubbedPreviewCount = useMemo(() => {
    return clubPackingListItems(items).length;
  }, [items]);
  const duplicateRowCount = Math.max(0, items.length - clubbedPreviewCount);

  const handleClubSameItems = useCallback(() => {
    if (isDelivered || items.length < 2) return;
    const clubbed = clubPackingListItems(items);
    if (clubbed.length === items.length) {
      setStatusNotice('No duplicate items to club (all rows are already unique)');
      return;
    }
    pushUndoSnapshot(items, customColumns);
    onChangeItems(clubbed);
    setActiveCell({ row: 0, col: activeCell.col });
    setSelAnchor({ row: 0, col: activeCell.col });
    setStatusNotice(`Clubbed ${items.length} rows into ${clubbed.length} unique Packing List rows (Ctrl+Z to undo)`);
    setTimeout(() => gridRef.current?.focus(), 0);
  }, [isDelivered, items, customColumns, pushUndoSnapshot, onChangeItems, activeCell.col]);

  const handleMergeSimilarItems = useCallback(() => {
    if (isDelivered || items.length < 2) return;
    const merged = mergeSimilarPackingListItems(items);
    if (merged.length === items.length) {
      setStatusNotice('No similar items found to merge (all base product names are already unique per Marka)');
      return;
    }
    pushUndoSnapshot(items, customColumns);
    onChangeItems(merged);
    setActiveCell({ row: 0, col: activeCell.col });
    setSelAnchor({ row: 0, col: activeCell.col });
    setStatusNotice(
      `Merged similar items: ${items.length} rows -> ${merged.length} concise rows (all images & branch lineage preserved · Ctrl+Z to undo)`
    );
    setTimeout(() => gridRef.current?.focus(), 0);
  }, [isDelivered, items, customColumns, pushUndoSnapshot, onChangeItems, activeCell.col]);

  const handleMergeSelectedRows = useCallback(() => {
    if (isDelivered || items.length < 2) return;
    let indices: number[] = [];
    if (checkedRows.length >= 2) {
      indices = Array.from(new Set(checkedRows.filter((r) => r >= 0 && r < items.length))).sort((a, b) => a - b);
    } else {
      const lo = Math.min(activeCell.row, selAnchor.row);
      const hi = Math.max(activeCell.row, selAnchor.row);
      if (hi - lo >= 1) {
        for (let r = lo; r <= hi; r++) indices.push(r);
      }
    }
    if (indices.length < 2) {
      setStatusNotice('Tick 2 or more row checkboxes (or Shift-select rows), then click Merge Selected.');
      return;
    }
    const firstRow = indices[0];
    pushUndoSnapshot(items, customColumns);
    const merged = mergeSelectedPackingListRows(items, indices);
    onChangeItems(merged);
    setCheckedRows([]);
    setActiveCell({ row: firstRow, col: activeCell.col });
    setSelAnchor({ row: firstRow, col: activeCell.col });
    setStatusNotice(
      `Merged ${indices.length} selected rows into Row #${firstRow + 1} (all quantities summed, all images & branches tracked · Ctrl+Z to undo)`
    );
    setTimeout(() => gridRef.current?.focus(), 0);
  }, [isDelivered, items, checkedRows, customColumns, pushUndoSnapshot, onChangeItems, activeCell.row, activeCell.col, selAnchor.row]);

  const handleUpdateRowImages = useCallback(
    (rowIdx: number, nextUrls: string[]) => {
      if (isDelivered || rowIdx < 0 || rowIdx >= items.length) return;
      pushUndoSnapshot(items, customColumns);
      const next = items.map((it, i) =>
        i === rowIdx ? { ...it, imageDataUrl: nextUrls[0] || '', imageDataUrls: nextUrls } : it
      );
      onChangeItems(next);
      setStatusNotice(`Updated Row #${rowIdx + 1} images (${nextUrls.length} photo${nextUrls.length === 1 ? '' : 's'})`);
    },
    [isDelivered, items, customColumns, pushUndoSnapshot, onChangeItems]
  );

  const downloadItemImage = useCallback((it: any, idx: number) => {
    if (downloadItemImageDataUrl(it, idx)) {
      setStatusNotice(`Downloaded image for row #${idx + 1} (${it?.description || 'Item'})`);
    }
  }, []);

  const itemsWithImagesCount = useMemo(
    () => items.filter((it) => Boolean(it?.imageDataUrl && String(it.imageDataUrl).trim())).length,
    [items]
  );

  const handleDownloadAllImages = useCallback(() => {
    let count = 0;
    items.forEach((it, idx) => {
      if (it?.imageDataUrl && String(it.imageDataUrl).trim()) {
        setTimeout(() => downloadItemImage(it, idx), count * 180);
        count++;
      }
    });
    if (count === 0) {
      setStatusNotice('No item images found in current sheet');
    } else {
      setStatusNotice(`Downloading ${count} item image(s)...`);
    }
  }, [items, downloadItemImage]);

  const getSelectionBounds = useCallback(() => {
    const rMin = Math.max(0, Math.min(selAnchor.row, activeCell.row));
    const rMax = Math.min(items.length - 1, Math.max(selAnchor.row, activeCell.row));
    const cMin = Math.max(0, Math.min(selAnchor.col, activeCell.col));
    const cMax = Math.min(baseColumns.length - 1, Math.max(selAnchor.col, activeCell.col));
    return { rMin, rMax, cMin, cMax };
  }, [selAnchor, activeCell, items.length, baseColumns.length]);

  const handleCopySelection = useCallback(async () => {
    if (items.length === 0 || baseColumns.length === 0) return;
    const { rMin, rMax, cMin, cMax } = getSelectionBounds();
    const lines: string[] = [];
    for (let r = rMin; r <= rMax; r++) {
      const cols: string[] = [];
      for (let c = cMin; c <= cMax; c++) {
        cols.push(getCellRawValue(r, baseColumns[c]).replace(/\t/g, ' ').replace(/\n/g, ' '));
      }
      lines.push(cols.join('\t'));
    }
    const tsv = lines.join('\n');
    try {
      await navigator.clipboard.writeText(tsv);
      setStatusNotice(`Copied ${rMax - rMin + 1} row(s) x ${cMax - cMin + 1} col(s) (Ctrl+C)`);
    } catch {
      setStatusNotice('Clipboard access blocked — select & copy directly');
    }
  }, [items.length, baseColumns, getSelectionBounds, getCellRawValue]);

  const applyTsvPaste = useCallback(
    (tsvText: string) => {
      if (isDelivered || !tsvText) return;
      const rawRows = tsvText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
      if (rawRows.length > 1 && rawRows[rawRows.length - 1] === '') rawRows.pop();
      if (rawRows.length === 0) return;

      pushUndoSnapshot(items, customColumns);
      const next = [...items];
      let pastedCells = 0;

      rawRows.forEach((rowStr, rOffset) => {
        const targetRow = activeCell.row + rOffset;
        while (targetRow >= next.length) {
          next.push({
            sno: next.length + 1,
            mark: items[activeCell.row]?.mark || 'MARK',
            originalDescription: 'NEW PASTED ITEM',
            description: 'NEW PASTED ITEM',
            hsnCode: '',
            uqc: 'PCS',
            ctn: 1,
            qty: 1,
            netWtKg: 1,
            grossWtKg: 1,
            cbm: 0.05,
            unitPriceUsd: 1,
            cargoType: 'NORMAL',
          });
        }
        const cells = rowStr.split('\t');
        const updatedRow = { ...next[targetRow] };
        cells.forEach((val, cOffset) => {
          const targetColIdx = activeCell.col + cOffset;
          const col = baseColumns[targetColIdx];
          if (!col || col.type === 'readonly') return;
          if (col.isCustom) {
            updatedRow.customCols = { ...(updatedRow.customCols || {}), [col.key]: val };
          } else if (col.type === 'number') {
            const cleaned = val.replace(/[$,\s]/g, '');
            const num = Number(cleaned);
            updatedRow[col.key] = Number.isFinite(num) ? num : 0;
          } else {
            updatedRow[col.key] = col.key === 'mark' || col.key === 'cargoType' ? val.trim().toUpperCase() : val;
          }
          pastedCells++;
        });
        next[targetRow] = updatedRow;
      });

      onChangeItems(next.map((it, idx) => ({ ...it, sno: idx + 1 })));
      setStatusNotice(`Pasted ${pastedCells} cell(s) starting at ${colIndexToLetter(activeCell.col)}${activeCell.row + 1}`);
    },
    [isDelivered, items, customColumns, pushUndoSnapshot, activeCell, baseColumns, onChangeItems]
  );

  const handlePasteClick = useCallback(async () => {
    try {
      const txt = await navigator.clipboard.readText();
      applyTsvPaste(txt);
    } catch {
      setStatusNotice('Press Ctrl+V directly inside the grid to paste from Excel');
    }
  }, [applyTsvPaste]);

  const handleClearSelection = useCallback(() => {
    if (isDelivered || items.length === 0) return;
    pushUndoSnapshot(items, customColumns);
    const { rMin, rMax, cMin, cMax } = getSelectionBounds();
    const next = [...items];
    for (let r = rMin; r <= rMax; r++) {
      const updated = { ...next[r] };
      for (let c = cMin; c <= cMax; c++) {
        const col = baseColumns[c];
        if (!col || col.type === 'readonly') continue;
        if (col.isCustom) {
          updated.customCols = { ...(updated.customCols || {}), [col.key]: '' };
        } else if (col.type === 'number') {
          updated[col.key] = 0;
        } else if (col.key !== 'uqc' && col.key !== 'cargoType') {
          updated[col.key] = '';
        }
      }
      next[r] = updated;
    }
    onChangeItems(next);
    setStatusNotice('Cleared selected cells');
  }, [isDelivered, items, customColumns, pushUndoSnapshot, getSelectionBounds, baseColumns, onChangeItems]);

  const applyStyleToSelection = useCallback(
    (patch: Partial<SpreadsheetCellStyle>, clearBg = false, clearColor = false) => {
      if (isDelivered || items.length === 0) return;
      pushUndoSnapshot(items, customColumns);
      const { rMin, rMax, cMin, cMax } = getSelectionBounds();
      const next = [...items];
      for (let r = rMin; r <= rMax; r++) {
        const updated = { ...next[r], cellStyles: { ...(next[r].cellStyles || {}) } };
        for (let c = cMin; c <= cMax; c++) {
          const col = baseColumns[c];
          if (!col) continue;
          const prevSt: SpreadsheetCellStyle = { ...(updated.cellStyles[col.key] || {}) };
          const nextSt: SpreadsheetCellStyle = { ...prevSt, ...patch };
          if (clearBg) delete nextSt.bg;
          if (clearColor) delete nextSt.color;
          if (!nextSt.bg && !nextSt.color && !nextSt.bold) {
            delete updated.cellStyles[col.key];
          } else {
            updated.cellStyles[col.key] = nextSt;
          }
        }
        next[r] = updated;
      }
      onChangeItems(next);
      setStatusNotice('Applied formatting to selected cells');
    },
    [isDelivered, items, customColumns, pushUndoSnapshot, getSelectionBounds, baseColumns, onChangeItems]
  );

  const toggleBoldSelection = useCallback(() => {
    const col = baseColumns[activeCell.col];
    const currentBold = Boolean(col && items[activeCell.row]?.cellStyles?.[col.key]?.bold);
    applyStyleToSelection({ bold: !currentBold });
  }, [baseColumns, activeCell, items, applyStyleToSelection]);

  const handleInsertRow = useCallback(
    (offset: 0 | 1) => {
      if (isDelivered) return;
      pushUndoSnapshot(items, customColumns);
      const insertAt = items.length === 0 ? 0 : activeCell.row + offset;
      const template = items[activeCell.row];
      const blank = {
        sno: insertAt + 1,
        mark: template?.mark || 'NEW',
        originalDescription: 'NEW ITEM',
        description: 'NEW ITEM',
        material: '',
        modelNo: '',
        useFor: '',
        hsnCode: '',
        uqc: 'PCS',
        ctn: 1,
        qty: 1,
        netWtKg: 1,
        grossWtKg: 1.1,
        cbm: 0.05,
        unitPriceUsd: 1,
        bisRNumber: '',
        cargoType: 'NORMAL',
      };
      const next = [...items.slice(0, insertAt), blank, ...items.slice(insertAt)].map((it, idx) => ({ ...it, sno: idx + 1 }));
      onChangeItems(next);
      setActiveCell({ row: insertAt, col: activeCell.col });
      setSelAnchor({ row: insertAt, col: activeCell.col });
      setStatusNotice(`Inserted row #${insertAt + 1}`);
    },
    [isDelivered, items, customColumns, pushUndoSnapshot, activeCell, onChangeItems]
  );

  const handleDeleteActiveRow = useCallback(() => {
    if (isDelivered || items.length === 0) return;
    pushUndoSnapshot(items, customColumns);
    const { rMin, rMax } = getSelectionBounds();
    const next = items.filter((_, idx) => idx < rMin || idx > rMax).map((it, idx) => ({ ...it, sno: idx + 1 }));
    onChangeItems(next);
    const clampedR = Math.max(0, Math.min(next.length - 1, rMin));
    setActiveCell({ row: clampedR, col: activeCell.col });
    setSelAnchor({ row: clampedR, col: activeCell.col });
    setStatusNotice(`Removed ${rMax - rMin + 1} row(s)`);
  }, [isDelivered, items, customColumns, pushUndoSnapshot, getSelectionBounds, activeCell.col, onChangeItems]);

  const handleMoveRow = useCallback(
    (dir: -1 | 1) => {
      if (isDelivered) return;
      const r = activeCell.row;
      const target = r + dir;
      if (target < 0 || target >= items.length) return;
      pushUndoSnapshot(items, customColumns);
      const next = [...items];
      const tmp = next[r];
      next[r] = next[target];
      next[target] = tmp;
      onChangeItems(next.map((it, idx) => ({ ...it, sno: idx + 1 })));
      setActiveCell({ row: target, col: activeCell.col });
      setSelAnchor({ row: target, col: activeCell.col });
    },
    [isDelivered, activeCell, items, customColumns, pushUndoSnapshot, onChangeItems]
  );

  const handleDuplicateRow = useCallback(() => {
    if (isDelivered || !items[activeCell.row]) return;
    pushUndoSnapshot(items, customColumns);
    const clone = JSON.parse(JSON.stringify(items[activeCell.row]));
    const next = [...items.slice(0, activeCell.row + 1), clone, ...items.slice(activeCell.row + 1)].map((it, idx) => ({ ...it, sno: idx + 1 }));
    onChangeItems(next);
    setActiveCell({ row: activeCell.row + 1, col: activeCell.col });
    setStatusNotice(`Duplicated row #${activeCell.row + 1}`);
  }, [isDelivered, items, activeCell, customColumns, pushUndoSnapshot, onChangeItems]);

  const handleAddCustomColumn = () => {
    if (isDelivered) return;
    const label = newColName.trim();
    if (!label) return;
    const key = `custom_${label.toLowerCase().replace(/[^a-z0-9]+/g, '_')}_${Date.now().toString().slice(-3)}`;
    pushUndoSnapshot(items, customColumns);
    onChangeCustomColumns([...customColumns, { key, label }]);
    setNewColName('');
    setStatusNotice(`Added new column "${label}"`);
  };

  const handleRemoveCustomColumn = (key: string, label: string) => {
    if (isDelivered) return;
    pushUndoSnapshot(items, customColumns);
    onChangeCustomColumns(customColumns.filter((c) => c.key !== key));
    setStatusNotice(`Removed column "${label}"`);
  };

  // Grid keyboard navigation
  const handleGridKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (editingCell) {
      if (e.key === 'Enter') {
        e.preventDefault();
        commitEdit(e.shiftKey ? -1 : 1, 0);
      } else if (e.key === 'Tab') {
        e.preventDefault();
        commitEdit(0, e.shiftKey ? -1 : 1);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        setEditingCell(null);
        setTimeout(() => gridRef.current?.focus(), 0);
      }
      return;
    }

    // Ignore if typing inside an external input (like New Column box)
    const targetTag = (e.target as HTMLElement)?.tagName;
    if (targetTag === 'INPUT' || targetTag === 'SELECT' || targetTag === 'TEXTAREA') return;

    const maxR = Math.max(0, items.length - 1);
    const maxC = Math.max(0, baseColumns.length - 1);

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') {
      e.preventDefault();
      handleCopySelection();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      handleUndo();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
      e.preventDefault();
      toggleBoldSelection();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      if (!isDelivered && !saving) {
        onSaveDraft();
        setStatusNotice('Saved changes to Clearance Vector & ML (Ctrl+S)');
      }
      return;
    }

    let nextR = activeCell.row;
    let nextC = activeCell.col;
    let moved = false;

    if (e.key === 'ArrowDown') {
      nextR = (e.ctrlKey || e.metaKey) ? maxR : Math.min(maxR, activeCell.row + 1);
      moved = true;
    } else if (e.key === 'ArrowUp') {
      nextR = (e.ctrlKey || e.metaKey) ? 0 : Math.max(0, activeCell.row - 1);
      moved = true;
    } else if (e.key === 'ArrowRight' || (e.key === 'Tab' && !e.shiftKey)) {
      nextC = (e.ctrlKey || e.metaKey) ? maxC : Math.min(maxC, activeCell.col + 1);
      moved = true;
    } else if (e.key === 'ArrowLeft' || (e.key === 'Tab' && e.shiftKey)) {
      nextC = (e.ctrlKey || e.metaKey) ? 0 : Math.max(0, activeCell.col - 1);
      moved = true;
    } else if (e.key === 'Home') {
      nextC = 0;
      if (e.ctrlKey || e.metaKey) nextR = 0;
      moved = true;
    } else if (e.key === 'End') {
      nextC = maxC;
      if (e.ctrlKey || e.metaKey) nextR = maxR;
      moved = true;
    } else if (e.key === 'PageDown') {
      nextR = Math.min(maxR, activeCell.row + 10);
      moved = true;
    } else if (e.key === 'PageUp') {
      nextR = Math.max(0, activeCell.row - 10);
      moved = true;
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (baseColumns[activeCell.col]?.type === 'image' && items[activeCell.row]?.imageDataUrl) {
        setPreviewImageIdx(activeCell.row);
      } else {
        startEditing(activeCell.row, activeCell.col);
      }
      return;
    } else if (e.key === 'F2') {
      e.preventDefault();
      startEditing(activeCell.row, activeCell.col);
      return;
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      handleClearSelection();
      return;
    } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      startEditing(activeCell.row, activeCell.col, e.key);
      return;
    }

    if (moved) {
      e.preventDefault();
      setActiveCell({ row: nextR, col: nextC });
      if (!e.shiftKey || e.key === 'Tab') {
        setSelAnchor({ row: nextR, col: nextC });
      }
    }
  };

  useEffect(() => {
    const onGlobalKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isFullscreen && !editingCell) {
        setIsFullscreen(false);
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (!isDelivered && !saving) {
          if (editingCell) {
            const col = baseColumns[editingCell.col];
            if (col && col.type !== 'readonly') {
              applyCellUpdate(editingCell.row, col, editDraft, true);
            }
            setEditingCell(null);
          }
          onSaveDraft();
          setStatusNotice('Saved changes to Clearance Vector & ML (Ctrl+S)');
        }
      }
    };
    window.addEventListener('keydown', onGlobalKey);
    return () => window.removeEventListener('keydown', onGlobalKey);
  }, [isFullscreen, editingCell, isDelivered, saving, baseColumns, editDraft, applyCellUpdate, onSaveDraft]);

  const activeColDef = baseColumns[activeCell.col];
  const activeCoord = `${colIndexToLetter(activeCell.col)}${activeCell.row + 1}`;
  const activeFormulaVal = activeColDef ? getCellRawValue(activeCell.row, activeColDef) : '';
  const { rMin, rMax, cMin, cMax } = getSelectionBounds();

  const totalCtns = items.reduce((s, x) => s + Number(x.ctn || 0), 0);
  const totalNet = items.reduce((s, x) => s + Number(x.netWtKg || 0), 0);
  const totalGross = items.reduce((s, x) => s + Number(x.grossWtKg || 0), 0);
  const totalCbm = items.reduce((s, x) => s + Number(x.cbm || 0), 0);
  const totalUsd = items.reduce((s, x) => {
    const bq = x.uqc === 'KGS' ? Number(x.netWtKg || 0) : Number(x.qty || 0);
    return s + bq * Number(x.unitPriceUsd || 0);
  }, 0);

  return (
    <div
      className={
        isFullscreen
          ? 'fixed inset-0 z-50 bg-white flex flex-col p-3 overflow-hidden text-slate-900'
          : 'rounded-xl border border-slate-300 bg-white flex flex-col overflow-hidden shadow-lg text-slate-900'
      }
    >
      {/* Top Excel Toolbar Ribbon */}
      <div className="bg-slate-100 border-b border-slate-300 px-3 py-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {/* Separate Sheet Switcher */}
          <div className="inline-flex rounded-lg bg-white p-0.5 border border-slate-300 mr-1">
            <button
              type="button"
              onClick={() => onChangeSheetTab('ci')}
              className={`px-2.5 py-1 rounded text-[11px] font-bold transition-all ${
                sheetTab === 'ci' ? 'bg-blue-600 text-white' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Commercial Invoice Sheet
            </button>
            <button
              type="button"
              onClick={() => onChangeSheetTab('pl')}
              className={`px-2.5 py-1 rounded text-[11px] font-bold transition-all ${
                sheetTab === 'pl' ? 'bg-emerald-600 text-white' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Packing List Sheet
            </button>
          </div>

          <button
            type="button"
            onClick={handleCopySelection}
            title="Copy selected cells (Ctrl+C)"
            className="px-2 py-1 rounded bg-white hover:bg-slate-50 text-[11px] text-slate-700 inline-flex items-center gap-1 border border-slate-300"
          >
            <Copy className="w-3.5 h-3.5" /> Copy
          </button>
          <button
            type="button"
            disabled={isDelivered}
            onClick={handlePasteClick}
            title="Paste from Excel / Clipboard (Ctrl+V)"
            className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-[11px] text-slate-200 inline-flex items-center gap-1 border border-slate-700"
          >
            <ClipboardPaste className="w-3.5 h-3.5" /> Paste
          </button>
          <button
            type="button"
            disabled={isDelivered || undoStack.length === 0}
            onClick={handleUndo}
            title="Undo (Ctrl+Z)"
            className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-[11px] text-slate-200 inline-flex items-center gap-1 border border-slate-700"
          >
            <Undo2 className="w-3.5 h-3.5" /> Undo
          </button>

          <div className="h-4 w-px bg-slate-700 mx-0.5" />

          {/* Bold & Colors */}
          <button
            type="button"
            disabled={isDelivered}
            onClick={toggleBoldSelection}
            title="Toggle Bold (Ctrl+B)"
            className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-[11px] text-white font-bold inline-flex items-center gap-1 border border-slate-700"
          >
            <Bold className="w-3.5 h-3.5" />
          </button>

          <div className="inline-flex items-center gap-1 bg-slate-800/80 border border-slate-700 rounded px-1.5 py-0.5" title="Cell Background Fill">
            <Palette className="w-3 h-3 text-slate-400" />
            {BG_PALETTE.map((sw) => (
              <button
                key={sw.label}
                type="button"
                disabled={isDelivered}
                title={`Fill ${sw.label}`}
                onClick={() => applyStyleToSelection({ bg: sw.hex }, !sw.hex, false)}
                className={`w-3.5 h-3.5 rounded-sm ${sw.swatch} hover:scale-110 transition-transform disabled:opacity-40`}
              />
            ))}
          </div>

          <div className="inline-flex items-center gap-1 bg-slate-800/80 border border-slate-700 rounded px-1.5 py-0.5" title="Text Color">
            <span className="text-[10px] font-bold text-slate-400">A</span>
            {TEXT_PALETTE.map((sw) => (
              <button
                key={sw.label}
                type="button"
                disabled={isDelivered}
                title={`Text ${sw.label}`}
                onClick={() => applyStyleToSelection({ color: sw.hex }, false, !sw.hex)}
                className={`w-3.5 h-3.5 rounded-full ${sw.swatch} hover:scale-110 transition-transform disabled:opacity-40`}
              />
            ))}
          </div>
        </div>

        {/* Right Controls: Fullscreen + Actions */}
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setIsFullscreen((f) => !f)}
            className="px-2.5 py-1 rounded bg-indigo-600/20 hover:bg-indigo-600/30 border border-indigo-500/40 text-indigo-300 text-[11px] font-semibold inline-flex items-center gap-1"
          >
            {isFullscreen ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
            {isFullscreen ? 'Exit Separate Sheet' : 'Open Separate Sheet View'}
          </button>
          <button
            type="button"
            disabled={saving || isDelivered}
            onClick={onSaveDraft}
            title="Save manual edits & remarks (Ctrl+S)"
            className="px-3 py-1 rounded bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white text-[11px] font-semibold inline-flex items-center gap-1 shadow"
          >
            <Save className="w-3.5 h-3.5" /> {saving ? 'Saving...' : 'Save (Ctrl+S)'}
          </button>
          <button
            type="button"
            disabled={saving || isDelivered}
            onClick={onFinalize}
            className="px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-[11px] font-semibold inline-flex items-center gap-1"
          >
            <CheckCircle2 className="w-3.5 h-3.5" /> Final Submit
          </button>
          <button
            type="button"
            disabled={downloading}
            onClick={() => onDownloadXlsx(false)}
            className="px-2.5 py-1 rounded bg-cyan-600 hover:bg-cyan-500 disabled:opacity-40 text-white text-[11px] font-semibold inline-flex items-center gap-1"
          >
            <Download className="w-3.5 h-3.5" /> .xlsx
          </button>
          <button
            type="button"
            disabled={downloading}
            onClick={() => onDownloadXlsx(true)}
            className="px-2.5 py-1 rounded bg-amber-600 hover:bg-amber-500 disabled:opacity-40 text-white text-[11px] font-semibold inline-flex items-center gap-1"
          >
            <Download className="w-3.5 h-3.5" /> Img .xlsx
          </button>
        </div>
      </div>

      {/* Second Row: Row/Column Management + Split */}
      <div className="bg-slate-50 border-b border-slate-200 px-3 py-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={isDelivered}
            onClick={() => handleInsertRow(1)}
            className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-emerald-300 border border-slate-700 inline-flex items-center gap-1"
          >
            <Plus className="w-3 h-3" /> Add Row
          </button>
          <button
            type="button"
            disabled={isDelivered}
            onClick={handleDuplicateRow}
            className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-200 border border-slate-700"
          >
            Duplicate Row
          </button>
          <button
            type="button"
            disabled={isDelivered || activeCell.row <= 0}
            onClick={() => handleMoveRow(-1)}
            className="px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-200 border border-slate-700 inline-flex items-center"
            title="Move active row up"
          >
            <ArrowUp className="w-3 h-3" />
          </button>
          <button
            type="button"
            disabled={isDelivered || activeCell.row >= items.length - 1}
            onClick={() => handleMoveRow(1)}
            className="px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-200 border border-slate-700 inline-flex items-center"
            title="Move active row down"
          >
            <ArrowDown className="w-3 h-3" />
          </button>
          <button
            type="button"
            disabled={isDelivered || items.length === 0}
            onClick={handleDeleteActiveRow}
            className="px-2 py-0.5 rounded bg-rose-950/60 hover:bg-rose-900/60 disabled:opacity-40 text-rose-300 border border-rose-500/30 inline-flex items-center gap-1"
          >
            <Trash2 className="w-3 h-3" /> Delete Row
          </button>

          <button
            type="button"
            disabled={isDelivered || items.length < 2 || duplicateRowCount === 0}
            onClick={handleClubSameItems}
            title="Combine repeating items (same Mark, Product Name, HSN & Unit) and sum CTN, PCS & Weight"
            className={`px-2.5 py-0.5 rounded border inline-flex items-center gap-1 font-semibold disabled:opacity-40 ${
              duplicateRowCount > 0
                ? 'bg-emerald-600 hover:bg-emerald-500 text-white border-emerald-400 animate-pulse'
                : 'bg-slate-800 hover:bg-slate-700 text-slate-200 border-slate-700'
            }`}
          >
            <Combine className="w-3 h-3" />
            <span>{duplicateRowCount > 0 ? `Club Same (${duplicateRowCount})` : 'Club Same'}</span>
          </button>

          <button
            type="button"
            disabled={isDelivered || items.length < 2}
            onClick={handleMergeSimilarItems}
            title="Smartly merge similar variants (e.g., BEARINGS 6306 + 6308, CAR FRONT LIP L+R + Middle) while keeping ALL images & branch history"
            className="px-2.5 py-0.5 rounded bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white border border-indigo-500 inline-flex items-center gap-1 font-semibold"
          >
            <Combine className="w-3 h-3" />
            <span>Merge Similar</span>
          </button>

          <button
            type="button"
            disabled={isDelivered || (checkedRows.length < 2 && Math.abs(activeCell.row - selAnchor.row) < 1)}
            onClick={handleMergeSelectedRows}
            title="Tick 2+ row checkboxes (or Shift-select rows) and click to merge them into 1 row with summed CTN/PCS/Weight/CBM & all images"
            className={`px-2.5 py-0.5 rounded border inline-flex items-center gap-1 font-semibold disabled:opacity-40 ${
              checkedRows.length >= 2 || Math.abs(activeCell.row - selAnchor.row) >= 1
                ? 'bg-violet-600 hover:bg-violet-500 text-white border-violet-500 shadow-xs'
                : 'bg-slate-800 hover:bg-slate-700 text-slate-200 border-slate-700'
            }`}
          >
            <Combine className="w-3 h-3" />
            <span>
              {checkedRows.length >= 2
                ? `Merge Selected (${checkedRows.length})`
                : Math.abs(activeCell.row - selAnchor.row) >= 1
                  ? `Merge Selected (${Math.abs(activeCell.row - selAnchor.row) + 1})`
                  : 'Merge Selected'}
            </span>
          </button>

          {itemsWithImagesCount > 0 && (
            <button
              type="button"
              onClick={handleDownloadAllImages}
              title="Download all item images separately"
              className="px-2 py-0.5 rounded bg-cyan-900/60 hover:bg-cyan-800/70 text-cyan-200 border border-cyan-500/40 inline-flex items-center gap-1 font-semibold"
            >
              <ImageIcon className="w-3 h-3" />
              <span>Download Images ({itemsWithImagesCount})</span>
            </button>
          )}

          {/* Target Shipment USD Adjustment */}
          <div className="inline-flex items-center gap-1 bg-slate-950 border border-emerald-500/40 rounded px-1.5 py-0.5 ml-1">
            <span className="text-[10px] font-bold text-emerald-300">Target $:</span>
            <input
              type="number"
              step="any"
              disabled={isDelivered}
              value={localTargetUsd}
              onChange={(e) => {
                setLocalTargetUsd(e.target.value);
                onChangeTargetTotalUsd?.(e.target.value);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleApplyTargetUsd();
                }
              }}
              placeholder="e.g. 15730"
              className="w-20 bg-transparent text-emerald-200 font-mono text-[11px] outline-none placeholder-slate-600"
            />
            <button
              type="button"
              disabled={isDelivered || !Number(localTargetUsd) || items.length === 0}
              onClick={handleApplyTargetUsd}
              title="Scale all item unit rates proportionally so total USD matches Target Shipment USD"
              className="px-1.5 py-0.5 rounded bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white font-bold text-[10px]"
            >
              Adjust $
            </button>
          </div>

          {/* N-way Split Active Row */}
          <div className="inline-flex items-center gap-1 bg-slate-950 border border-slate-700 rounded px-1.5 py-0.5 ml-1">
            <select
              disabled={isDelivered}
              value={splitPartsCount}
              onChange={(e) => setSplitPartsCount(Number(e.target.value))}
              className="bg-transparent text-amber-300 font-bold outline-none"
            >
              {[2, 3, 4, 5].map((n) => (
                <option key={n} value={n} className="bg-slate-900">
                  {n} Parts
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={isDelivered || !items[activeCell.row]}
              onClick={() => {
                pushUndoSnapshot(items, customColumns);
                onSplitRow(activeCell.row, splitPartsCount);
              }}
              className="text-amber-300 hover:text-amber-200 font-semibold inline-flex items-center gap-1 disabled:opacity-40"
            >
              <Scissors className="w-3 h-3" /> Split Active Row
            </button>
          </div>
        </div>

        {/* Add Custom Column / Toggle Standard Columns */}
        <div className="flex items-center gap-1.5 relative">
          <input
            type="text"
            disabled={isDelivered}
            value={newColName}
            onChange={(e) => setNewColName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') handleAddCustomColumn();
            }}
            placeholder="+ New Column Name (e.g. Brand, MRP)"
            className="w-48 px-2 py-0.5 rounded bg-slate-950 border border-slate-700 text-white placeholder-slate-500 outline-none focus:border-cyan-500"
          />
          <button
            type="button"
            disabled={isDelivered || !newColName.trim()}
            onClick={handleAddCustomColumn}
            className="px-2 py-0.5 rounded bg-cyan-600 hover:bg-cyan-500 disabled:opacity-40 text-white font-semibold"
          >
            + Add Col
          </button>
          <button
            type="button"
            onClick={() => setShowMultiLoadAudit(true)}
            disabled={items.length === 0}
            className="px-2 py-0.5 rounded bg-emerald-900/70 hover:bg-emerald-800 disabled:opacity-40 border border-emerald-600 text-emerald-100 inline-flex items-center gap-1 font-semibold"
            title="Track & Match every Receipt's Packing List calculation against Warehouse Received & Multiple Container Loads"
          >
            Receipt Multi-Load Tracking
          </button>
          <button
            type="button"
            onClick={() => setShowImageGallery(true)}
            disabled={itemsWithImagesCount === 0}
            className="px-2 py-0.5 rounded bg-indigo-900/70 hover:bg-indigo-800 disabled:opacity-40 border border-indigo-700 text-indigo-200 inline-flex items-center gap-1 font-semibold"
            title="Open organized Packing List Image Gallery (preview & download)"
          >
            <ImageIcon className="w-3 h-3" /> Gallery ({itemsWithImagesCount})
          </button>
          <button
            type="button"
            onClick={() => setShowColMenu((s) => !s)}
            className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 inline-flex items-center gap-1"
          >
            <Columns className="w-3 h-3" /> Columns
          </button>
          {showColMenu && (
            <div className="absolute right-0 top-7 z-40 w-60 rounded-lg bg-slate-900 border border-slate-700 p-2.5 shadow-2xl space-y-1.5">
              <div className="flex items-center justify-between text-[11px] font-bold text-slate-300 pb-1 border-b border-slate-800">
                <span>Show / Hide Columns</span>
                <button type="button" onClick={() => setShowColMenu(false)} className="text-slate-400 hover:text-white">
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="max-h-52 overflow-y-auto space-y-1">
                {['mark', 'originalDescription', 'material', 'modelNo', 'useFor', 'hsnCode', 'bisRNumber', 'cargoType'].map((k) => {
                  const hidden = hiddenStdCols.includes(k);
                  return (
                    <label key={k} className="flex items-center gap-2 text-[11px] text-slate-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={!hidden}
                        onChange={() =>
                          setHiddenStdCols((prev) => (hidden ? prev.filter((x) => x !== k) : [...prev, k]))
                        }
                      />
                      <span>{k}</span>
                    </label>
                  );
                })}
                {customColumns.length > 0 && <div className="pt-1 border-t border-slate-800 text-[10px] text-cyan-400 font-bold">Custom Columns</div>}
                {customColumns.map((c) => (
                  <div key={c.key} className="flex items-center justify-between text-[11px] text-cyan-200">
                    <span className="truncate">{c.label}</span>
                    {!isDelivered && (
                      <button
                        type="button"
                        onClick={() => handleRemoveCustomColumn(c.key, c.label)}
                        className="text-rose-400 hover:text-rose-300 px-1"
                      >
                        Remove
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Formula Bar */}
      <div className="bg-white border-b border-slate-200 px-3 py-1 flex items-center gap-2 text-xs">
        <span className="px-2 py-0.5 rounded bg-slate-100 border border-slate-300 font-mono text-indigo-700 font-bold min-w-[46px] text-center">
          {activeCoord}
        </span>
        <span className="text-slate-400 font-serif italic font-bold px-1">fx</span>
        <input
          type="text"
          disabled={isDelivered || !activeColDef || activeColDef.type === 'readonly'}
          value={editingCell ? editDraft : activeFormulaVal}
          onChange={(e) => {
            if (!activeColDef || activeColDef.type === 'readonly') return;
            applyCellUpdate(activeCell.row, activeColDef, e.target.value, false);
          }}
          placeholder="Click any cell & type, or press F2 / Arrow keys / Ctrl+C / Ctrl+V"
          className="flex-1 bg-slate-50 border border-slate-300 rounded px-2 py-0.5 text-slate-900 font-mono text-xs outline-none focus:border-blue-500 focus:bg-white disabled:opacity-60"
        />
        <span className="text-[10px] text-slate-500 hidden lg:inline">
          {isDelivered ? (
            <span className="text-rose-600 font-semibold inline-flex items-center gap-1">
              <Lock className="w-3 h-3" /> Delivered Read-Only
            </span>
          ) : (
            statusNotice || 'Arrows: Move • F2/DblClick: Edit • Ctrl+C/V: Copy/Paste • Del: Clear'
          )}
        </span>
      </div>

      {/* PL vs Loading List Mismatch Alert Banner (CTN / CBM / Weight) */}
      {plVsLoadingMismatches.length > 0 && (
        <div className="bg-rose-50 border-b border-rose-200 px-3 py-1.5 flex flex-wrap items-center gap-2 text-[11px] text-rose-800">
          <span className="font-bold text-rose-700 uppercase tracking-wide">
            ⚠ PL vs Loading List Mismatch ({plVsLoadingMismatches.length}):
          </span>
          {plVsLoadingMismatches.slice(0, 6).map((m) => (
            <span
              key={m.key}
              className="rounded bg-rose-100 border border-rose-300 px-2 py-0.5 text-[10px] font-semibold text-rose-900"
            >
              {m.mark} {m.receipt !== '-' ? `(#${m.receipt})` : ''}:{' '}
              {m.ctnDiff !== 0 ? `CTN ${m.ctnDiff > 0 ? `+${m.ctnDiff}` : m.ctnDiff} ` : ''}
              {Math.abs(m.cbmDiff) > 0.1 ? `CBM ${m.cbmDiff > 0 ? `+${m.cbmDiff.toFixed(2)}` : m.cbmDiff.toFixed(2)} ` : ''}
              {Math.abs(m.wtDiff) > 5 ? `WT ${m.wtDiff > 0 ? `+${Math.round(m.wtDiff)}` : Math.round(m.wtDiff)}kg` : ''}
            </span>
          ))}
          {plVsLoadingMismatches.length > 6 && (
            <span className="text-[10px] text-rose-700">+{plVsLoadingMismatches.length - 6} more</span>
          )}
        </div>
      )}

      {/* Interactive Spreadsheet Matrix */}
      <div
        ref={gridRef}
        tabIndex={0}
        onKeyDown={handleGridKeyDown}
        onPaste={(e) => {
          if (editingCell) return;
          const txt = e.clipboardData?.getData('text/plain');
          if (txt) {
            e.preventDefault();
            applyTsvPaste(txt);
          }
        }}
        className={`overflow-auto outline-none flex-1 min-h-0 select-none bg-white ${
          isFullscreen ? 'h-[calc(100vh-195px)]' : 'h-[60vh] min-h-[400px] max-h-[620px]'
        }`}
      >
        <table className="border-collapse text-xs w-max min-w-full text-slate-900">
          <thead className="sticky top-0 z-20 bg-slate-100 text-slate-700 border-b border-slate-300">
            {/* Spreadsheet Column Letters (A, B, C...) */}
            <tr className="bg-slate-200/80 text-[10px] text-slate-600 border-b border-slate-300">
              <th className="sticky left-0 z-30 bg-slate-200 border-r border-slate-300 w-10 text-center py-0.5">#</th>
              {baseColumns.map((col, cIdx) => (
                <th
                  key={`letter_${col.key}`}
                  style={{ minWidth: col.widthPx, width: col.widthPx }}
                  className={`border-r border-slate-300 text-center font-mono py-0.5 ${
                    activeCell.col === cIdx ? 'bg-blue-100 text-blue-800 font-bold' : ''
                  }`}
                >
                  {colIndexToLetter(cIdx)}
                </th>
              ))}
            </tr>
            {/* Field Header Titles */}
            <tr>
              <th className="sticky left-0 z-30 bg-slate-100 border-r border-slate-300 px-2 py-1.5 text-center w-10">
                Row
              </th>
              {baseColumns.map((col, cIdx) => (
                <th
                  key={col.key}
                  style={{ minWidth: col.widthPx, width: col.widthPx }}
                  className={`border-r border-slate-300 px-2 py-1.5 text-left font-bold whitespace-nowrap ${
                    col.isCustom ? 'bg-cyan-50 text-cyan-800' : ''
                  } ${activeCell.col === cIdx ? 'bg-blue-50 text-blue-900' : ''}`}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span>{col.label}</span>
                    {col.isCustom && !isDelivered && (
                      <button
                        type="button"
                        onClick={() => handleRemoveCustomColumn(col.key, col.label)}
                        className="text-rose-600 hover:text-rose-800 text-[10px]"
                        title="Remove custom column"
                      >
                        ✕
                      </button>
                    )}
                  </div>
                </th>
              ))}
            </tr>
          </thead>

          <tbody>
            {items.length === 0 ? (
              <tr>
                <td colSpan={baseColumns.length + 1} className="p-8 text-center text-slate-500">
                  No line items loaded yet. Paste Chinese sheet text or click &quot;+ Add Row&quot;.
                </td>
              </tr>
            ) : (
              items.map((it, rIdx) => {
                const bunch = plBunchByFirstRow.get(rIdx);
                const rowHasMismatch = Boolean(it?.hasPlVsLoadingMismatch);
                return (
                <React.Fragment key={rIdx}>
                  {bunch && (bunch.rowIdxs.length > 1 || bunch.hasMismatch) && (
                    <tr className={bunch.hasMismatch ? 'bg-rose-50/90 border-t-2 border-rose-300' : 'bg-indigo-50/80 border-t-2 border-indigo-200'}>
                      <td
                        colSpan={baseColumns.length + 1}
                        className="px-3 py-1.5 text-[11px] text-slate-800"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className={`rounded px-2 py-0.5 text-[10px] font-extrabold uppercase text-white ${bunch.hasMismatch ? 'bg-rose-600' : 'bg-indigo-700'}`}>
                              {bunch.rowIdxs.length > 1 ? `📦 ${bunch.rowIdxs.length} Items Bunch` : '📦 Packing List'}
                            </span>
                            {bunch.receipt && (
                              <span className="rounded bg-white px-2 py-0.5 font-mono font-bold text-slate-900 border border-slate-300">
                                Receipt #{bunch.receipt}
                              </span>
                            )}
                            {bunch.mark && (
                              <span className="rounded bg-white px-2 py-0.5 font-bold text-indigo-900 border border-indigo-200">
                                Marka: {bunch.mark}
                              </span>
                            )}
                            {bunch.sourceSheet && bunch.sourceSheet !== 'MASTER_SUMMARY' && (
                              <span className="rounded bg-slate-100 px-2 py-0.5 font-mono text-[10px] text-slate-700 border border-slate-200">
                                Sheet: {bunch.sourceSheet}
                              </span>
                            )}
                            {bunch.whCommodity && (
                              <span className="text-[10px] text-slate-600">
                                WH Entry: <strong className="text-slate-900">{bunch.whCommodity}</strong>
                              </span>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center gap-2 font-mono text-[10px]">
                            <span className="rounded bg-white px-2 py-0.5 border border-slate-200 text-slate-800">
                              Party PL: <strong>{Math.round(bunch.partyPlCtn)} CTN</strong> · <strong>{bunch.partyPlCbm.toFixed(2)} m³</strong> · <strong>{Math.round(bunch.partyPlWt)} kg</strong>
                            </span>
                            {bunch.loadedCtn > 0 && (
                              <span className="rounded bg-white px-2 py-0.5 border border-blue-200 text-blue-900">
                                WH / Loaded: <strong>{Math.round(bunch.loadedCtn)} CTN</strong> · <strong>{bunch.loadedCbm.toFixed(2)} m³</strong> · <strong>{Math.round(bunch.loadedWt)} kg</strong>
                              </span>
                            )}
                            <span className={`rounded px-2 py-0.5 font-extrabold ${bunch.hasMismatch ? 'bg-rose-600 text-white' : 'bg-emerald-100 text-emerald-800 border border-emerald-300'}`}>
                              {bunch.hasMismatch
                                ? `MISMATCH (${bunch.diffCtn !== 0 ? `${bunch.diffCtn > 0 ? '+' : ''}${bunch.diffCtn} CTN ` : ''}${Math.abs(bunch.diffCbm) > 0.1 ? `${bunch.diffCbm > 0 ? '+' : ''}${bunch.diffCbm.toFixed(2)} m³` : ''})`
                                : 'MATCH ✓'}
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                setMismatchInspect({
                                  rowIdx: rIdx,
                                  field: Math.abs(bunch.diffCtn) > 0 ? 'ctn' : Math.abs(bunch.diffCbm) > 0.1 ? 'cbm' : 'grossWtKg',
                                  item: it,
                                })
                              }
                              className={`inline-flex items-center gap-1 rounded px-2 py-0.5 font-sans font-bold text-white shadow-xs ${
                                bunch.hasMismatch ? 'bg-rose-700 hover:bg-rose-800' : 'bg-indigo-600 hover:bg-indigo-700'
                              }`}
                            >
                              ? PL Summary &amp; Audit
                            </button>
                          </div>
                        </div>
                      </td>
                    </tr>
                  )}
                <tr className="border-b border-slate-200 hover:bg-blue-50/40 odd:bg-white even:bg-slate-50/40">
                  <td
                    onClick={() => {
                      setActiveCell({ row: rIdx, col: 0 });
                      setSelAnchor({ row: rIdx, col: baseColumns.length - 1 });
                      gridRef.current?.focus();
                    }}
                    title="Tick checkbox to select rows for Merge Selected, click ? for full Packing List Summary & Warehouse Audit"
                    className={`sticky left-0 z-10 border-r border-slate-300 px-1.5 py-1 text-center font-mono text-[11px] cursor-pointer ${
                      checkedRows.includes(rIdx)
                        ? 'bg-violet-100 text-violet-900 font-bold'
                        : activeCell.row === rIdx
                          ? 'bg-blue-100 text-blue-900 font-bold'
                          : 'bg-slate-100 text-slate-600'
                    }`}
                  >
                    <div className="flex items-center justify-center gap-1">
                      {!isDelivered && (
                        <input
                          type="checkbox"
                          checked={checkedRows.includes(rIdx)}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => {
                            setCheckedRows((prev) =>
                              e.target.checked ? [...prev, rIdx] : prev.filter((x) => x !== rIdx)
                            );
                          }}
                          className="h-3 w-3 accent-violet-600 cursor-pointer"
                          title="Select row to merge"
                        />
                      )}
                      <span>{rIdx + 1}</span>
                      <button
                        type="button"
                        onClick={(ev) => {
                          ev.stopPropagation();
                          setMismatchInspect({
                            rowIdx: rIdx,
                            field: Math.abs(Number(it?.plVsLoadingCtnDiff || 0)) > 0
                              ? 'ctn'
                              : Math.abs(Number(it?.plVsLoadingCbmDiff || 0)) > 0.1
                                ? 'cbm'
                                : 'grossWtKg',
                            item: it,
                          });
                        }}
                        title="Click ? to view complete Packing List Summary, CBM L×W×H calculation, item photos & Warehouse Receipt Audit"
                        className={`shrink-0 inline-flex h-4 w-4 items-center justify-center rounded-full text-[10px] font-black text-white shadow-xs ${
                          rowHasMismatch ? 'bg-rose-600 hover:bg-rose-700' : 'bg-indigo-600 hover:bg-indigo-700'
                        }`}
                      >
                        ?
                      </button>
                    </div>
                  </td>
                  {baseColumns.map((col, cIdx) => {
                    const isActive = activeCell.row === rIdx && activeCell.col === cIdx;
                    const inSelection = rIdx >= rMin && rIdx <= rMax && cIdx >= cMin && cIdx <= cMax;
                    const isEditing = editingCell?.row === rIdx && editingCell?.col === cIdx;
                    const st: SpreadsheetCellStyle | undefined = it.cellStyles?.[col.key];
                    const rawVal = getCellRawValue(rIdx, col);
                    const isCtnMismatchCell = col.key === 'ctn' && Boolean(it.plVsLoadingCtnDiff) && Math.abs(Number(it.plVsLoadingCtnDiff)) > 0;
                    const isCbmMismatchCell = col.key === 'cbm' && Boolean(it.plVsLoadingCbmDiff) && Math.abs(Number(it.plVsLoadingCbmDiff)) > 0.1;
                    const isWtMismatchCell = col.key === 'grossWtKg' && Boolean(it.plVsLoadingWtDiff) && Math.abs(Number(it.plVsLoadingWtDiff)) > 5;
                    const mismatchTooltip = isCtnMismatchCell
                      ? `CTN Mismatch vs Loading List: Loading=${it.loadingListCtn} CTN, Diff=${it.plVsLoadingCtnDiff > 0 ? `+${it.plVsLoadingCtnDiff}` : it.plVsLoadingCtnDiff}`
                      : isCbmMismatchCell
                        ? `CBM Mismatch vs Loading List: Loading=${it.loadingListCbm} m³, Diff=${it.plVsLoadingCbmDiff > 0 ? `+${it.plVsLoadingCbmDiff}` : it.plVsLoadingCbmDiff} m³`
                        : isWtMismatchCell
                          ? `Weight Mismatch vs Loading List: Loading=${it.loadingListWtKg} kg, Diff=${it.plVsLoadingWtDiff > 0 ? `+${it.plVsLoadingWtDiff}` : it.plVsLoadingWtDiff} kg`
                          : undefined;

                    return (
                      <td
                        key={`${rIdx}_${col.key}`}
                        data-cell={`${rIdx}-${cIdx}`}
                        title={mismatchTooltip}
                        onClick={(e) => {
                          if (e.shiftKey) {
                            setActiveCell({ row: rIdx, col: cIdx });
                          } else {
                            setActiveCell({ row: rIdx, col: cIdx });
                            setSelAnchor({ row: rIdx, col: cIdx });
                          }
                          if (!isEditing) {
                            setEditingCell(null);
                            gridRef.current?.focus();
                          }
                        }}
                        onDoubleClick={() => startEditing(rIdx, cIdx)}
                        style={{
                          minWidth: col.widthPx,
                          width: col.widthPx,
                          maxWidth:
                            col.type === 'text' || (col.type === 'readonly' && col.key !== 'totalUsd' && col.key !== 'billQty')
                              ? col.widthPx
                              : undefined,
                          backgroundColor: st?.bg || undefined,
                          color: st?.color || (st?.bg ? '#0F172A' : undefined),
                          fontWeight: st?.bold ? 700 : undefined,
                        }}
                        className={`border-r border-slate-200 px-1.5 py-1 relative cursor-cell align-middle text-slate-900 ${
                          isActive
                            ? 'ring-2 ring-inset ring-blue-600 bg-blue-50/70 z-10'
                            : inSelection
                              ? 'ring-1 ring-inset ring-blue-400/70 bg-blue-50/50'
                              : isCtnMismatchCell || isCbmMismatchCell || isWtMismatchCell
                                ? 'bg-rose-100 text-rose-900 font-bold ring-1 ring-inset ring-rose-400'
                                : ''
                        } ${col.type === 'readonly' && !st?.bg ? 'bg-slate-50 text-slate-500' : ''}`}
                      >
                        {col.type === 'image' ? (
                          <div
                            className="flex items-center justify-center gap-1"
                            onClick={(e) => {
                              e.stopPropagation();
                              setActiveCell({ row: rIdx, col: cIdx });
                              setSelAnchor({ row: rIdx, col: cIdx });
                              gridRef.current?.focus();
                            }}
                          >
                            {getItemImagesList(it).length > 0 ? (
                              <>
                                <button
                                  type="button"
                                  onClick={() => setPreviewImageIdx(rIdx)}
                                  title={`View ${getItemImagesList(it).length} product image(s) & add/manage photos`}
                                  className="relative group rounded overflow-hidden border border-slate-300 hover:border-indigo-500 shrink-0"
                                >
                                  {/* eslint-disable-next-line @next/next/no-img-element */}
                                  <img
                                    src={getItemImagesList(it)[0]}
                                    alt={it.description || 'Item'}
                                    className="w-7 h-7 object-cover"
                                  />
                                  {getItemImagesList(it).length > 1 && (
                                    <span className="absolute -right-0.5 -top-0.5 rounded-bl bg-indigo-600 px-1 text-[8px] font-extrabold text-white leading-tight">
                                      +{getItemImagesList(it).length - 1}
                                    </span>
                                  )}
                                  <span className="absolute inset-0 bg-black/50 opacity-0 group-hover:opacity-100 flex items-center justify-center transition-opacity">
                                    <Eye className="w-3 h-3 text-white" />
                                  </span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => downloadItemImage(it, rIdx)}
                                  title="Download all image(s) for this item"
                                  className="p-1 rounded bg-slate-100 hover:bg-indigo-600 text-slate-700 hover:text-white border border-slate-300"
                                >
                                  <Download className="w-3 h-3" />
                                </button>
                              </>
                            ) : !isDelivered ? (
                              <label className="cursor-pointer px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 text-[10px] border border-slate-700">
                                + Photo
                                <input
                                  type="file"
                                  accept="image/png,image/jpeg,image/webp"
                                  className="hidden"
                                  onChange={async (e) => {
                                    const f = e.target.files?.[0];
                                    if (!f) return;
                                    const compressed = await compressUploadedImageFile(f, 360, 0.8);
                                    if (compressed) {
                                      handleUpdateRowImages(rIdx, [compressed]);
                                    }
                                  }}
                                />
                              </label>
                            ) : (
                              <span className="text-slate-600 text-[10px]">—</span>
                            )}
                          </div>
                        ) : isEditing ? (
                          col.type === 'select' && col.options ? (
                            <select
                              autoFocus
                              value={editDraft}
                              onChange={(e) => {
                                applyCellUpdate(rIdx, col, e.target.value, true);
                                setEditingCell(null);
                                gridRef.current?.focus();
                              }}
                              onKeyDown={(e) => {
                                if (e.key === 'Tab') {
                                  e.preventDefault();
                                  commitEdit(0, e.shiftKey ? -1 : 1, true);
                                } else if (e.key === 'ArrowLeft') {
                                  e.preventDefault();
                                  commitEdit(0, -1, true);
                                } else if (e.key === 'ArrowRight') {
                                  e.preventDefault();
                                  commitEdit(0, 1, true);
                                } else if (e.key === 'Escape') {
                                  e.preventDefault();
                                  setEditingCell(null);
                                  gridRef.current?.focus();
                                }
                              }}
                              onBlur={() => setEditingCell(null)}
                              className="w-full bg-slate-950 text-white px-1 py-0.5 rounded outline-none border border-blue-500"
                            >
                              {col.options.map((op) => (
                                <option key={op} value={op}>
                                  {op}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <input
                              ref={cellInputRef}
                              type={col.type === 'number' ? 'number' : 'text'}
                              step={col.type === 'number' ? 'any' : undefined}
                              value={editDraft}
                              onChange={(e) => setEditDraft(e.target.value)}
                              onBlur={() => commitEdit(0, 0, false)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  commitEdit(e.shiftKey ? -1 : 1, 0, true);
                                } else if (e.key === 'Tab') {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  commitEdit(0, e.shiftKey ? -1 : 1, true);
                                } else if (e.key === 'ArrowDown') {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  commitEdit(1, 0, true);
                                } else if (e.key === 'ArrowUp') {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  commitEdit(-1, 0, true);
                                } else if (e.key === 'ArrowLeft') {
                                  const inp = e.currentTarget;
                                  if (col.type === 'number' || inp.selectionStart === 0 || e.altKey) {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    commitEdit(0, -1, true);
                                  }
                                } else if (e.key === 'ArrowRight') {
                                  const inp = e.currentTarget;
                                  if (col.type === 'number' || inp.selectionStart === inp.value.length || e.altKey) {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    commitEdit(0, 1, true);
                                  }
                                } else if (e.key === 'Escape') {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  setEditingCell(null);
                                  gridRef.current?.focus();
                                }
                              }}
                              className="w-full bg-slate-950 text-white px-1 py-0.5 rounded outline-none border border-blue-400 font-mono text-xs"
                            />
                          )
                        ) : (
                          <div className="flex items-center justify-between gap-1">
                            <div
                              className={`flex-1 text-xs ${
                                col.type === 'number' || col.key === 'totalUsd' || col.key === 'billQty' || col.type === 'select'
                                  ? 'truncate whitespace-nowrap'
                                  : 'whitespace-normal break-words [overflow-wrap:anywhere] leading-snug'
                              } ${
                                col.type === 'number' || col.key === 'totalUsd' ? 'text-right font-mono' : 'text-left'
                              } ${col.key === 'totalUsd' && !st?.color ? 'text-emerald-700 font-bold' : ''}`}
                            >
                              {col.key === 'totalUsd' ? `$${rawVal}` : rawVal || <span className="opacity-30">-</span>}
                            </div>
                            {(isCtnMismatchCell || isCbmMismatchCell || isWtMismatchCell) && (
                              <button
                                type="button"
                                onClick={(ev) => {
                                  ev.stopPropagation();
                                  setMismatchInspect({
                                    rowIdx: rIdx,
                                    field: isCtnMismatchCell ? 'ctn' : isCbmMismatchCell ? 'cbm' : 'grossWtKg',
                                    item: it,
                                  });
                                }}
                                title="Click ? to view exact mismatch reason & calculation"
                                className="shrink-0 inline-flex h-4 w-4 items-center justify-center rounded-full bg-rose-600 text-[10px] font-black text-white shadow-xs hover:bg-rose-700"
                              >
                                ?
                              </button>
                            )}
                          </div>
                        )}
                      </td>
                    );
                  })}
                </tr>
                </React.Fragment>
              );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Bottom Sheet Status & Summary Bar */}
      <div className="bg-slate-900 border-t border-slate-700 px-3 py-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-300">
        <div className="flex flex-wrap items-center gap-3 font-mono">
          <span className="text-cyan-300 font-bold">{containerNo || 'CONTAINER'}</span>
          <span>INV: {invoiceNo}</span>
          <span>Rows: {items.length}</span>
          <span>CTN: {totalCtns}</span>
          <span>Net: {totalNet.toFixed(1)} kg</span>
          <span>Gross: {totalGross.toFixed(1)} kg</span>
          <span>CBM: {totalCbm.toFixed(3)}</span>
          <span className="text-emerald-300 font-bold">
            Total USD: ${totalUsd.toFixed(2)} (₹{(totalUsd * (exchangeRate || 95.9)).toFixed(0)})
          </span>
        </div>
        <div className="text-[10px] text-slate-400">
          Sheet: <strong className="text-white">{sheetTab === 'ci' ? 'COMMERCIAL INVOICE' : 'DETAILED PACKING LIST'}</strong> | {customColumns.length} custom column(s)
        </div>
      </div>

      {/* Organized Packing List Image Gallery Modal (Preview + Download All) */}
      {showImageGallery && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm"
          onClick={() => setShowImageGallery(false)}
        >
          <div
            className="flex max-h-[88vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-slate-700 bg-slate-900 text-slate-100 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
              <div>
                <h3 className="text-sm font-bold text-white">
                  Packing List Product Images ({itemsWithImagesCount}) — {containerNo || 'Container'}
                </h3>
                <p className="text-[11px] text-slate-400">
                  Organized by Sr.No, Receipt, Marka &amp; Product Name — click any image to zoom or download individually / all.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleDownloadAllImages}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500"
                >
                  <Download className="h-3.5 w-3.5" /> Download All ({itemsWithImagesCount})
                </button>
                <button
                  type="button"
                  onClick={() => setShowImageGallery(false)}
                  className="rounded-lg border border-slate-700 p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 overflow-y-auto p-4 sm:grid-cols-3 md:grid-cols-4">
              {items.map((it, idx) =>
                it?.imageDataUrl && String(it.imageDataUrl).trim() ? (
                  <div
                    key={`gal_${idx}`}
                    className="flex flex-col overflow-hidden rounded-xl border border-slate-800 bg-slate-950/70"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setShowImageGallery(false);
                        setPreviewImageIdx(idx);
                      }}
                      className="group relative flex h-36 w-full items-center justify-center bg-slate-900 p-2"
                      title="Click to zoom full image"
                    >
                      <img
                        src={it.imageDataUrl}
                        alt={it.description || `Item ${idx + 1}`}
                        className="max-h-full max-w-full object-contain transition group-hover:scale-105"
                      />
                      <span className="absolute left-2 top-2 rounded bg-slate-950/80 px-1.5 py-0.5 text-[10px] font-bold text-cyan-300">
                        #{idx + 1}
                      </span>
                    </button>
                    <div className="flex flex-1 flex-col justify-between gap-1.5 p-2.5 text-[11px]">
                      <div>
                        <div className="line-clamp-2 font-semibold text-white">
                          {it.description || it.originalDescription || 'Product'}
                        </div>
                        <div className="mt-0.5 text-[10px] text-slate-400">
                          {it.mark || '-'} {it.receipt ? `· #${it.receipt}` : ''} · {it.ctn || 0} CTN
                        </div>
                      </div>
                      <div className="flex items-center justify-between pt-1 border-t border-slate-800">
                        <button
                          type="button"
                          onClick={() => {
                            setShowImageGallery(false);
                            setPreviewImageIdx(idx);
                          }}
                          className="inline-flex items-center gap-1 text-[10px] font-semibold text-blue-400 hover:text-blue-300"
                        >
                          <Eye className="h-3 w-3" /> Preview
                        </button>
                        <button
                          type="button"
                          onClick={() => downloadItemImageDataUrl(it, idx)}
                          className="inline-flex items-center gap-1 text-[10px] font-semibold text-emerald-400 hover:text-emerald-300"
                        >
                          <Download className="h-3 w-3" /> Download
                        </button>
                      </div>
                    </div>
                  </div>
                ) : null
              )}
            </div>
          </div>
        </div>
      )}

      {/* Item-wise Multi-Image Viewer & Manager Modal */}
      {previewImageIdx !== null && items[previewImageIdx] && (
        <ItemImageModal
          item={items[previewImageIdx]}
          rowIdx={previewImageIdx}
          isDelivered={isDelivered}
          saving={saving}
          onSaveDraft={onSaveDraft}
          onClose={() => setPreviewImageIdx(null)}
          onReplaceImage={(dataUrl) => {
            handleUpdateRowImages(previewImageIdx, dataUrl ? [dataUrl] : []);
          }}
          onUpdateImages={(urls) => handleUpdateRowImages(previewImageIdx, urls)}
        />
      )}

      {/* Receipt-Wise Actual Calculation, Multi-Load & Goods Tracking Modal */}
      {showMultiLoadAudit && (() => {
        const groupMap = new Map<
          string,
          {
            receipt: string;
            mark: string;
            firstRowIdx: number;
            firstItem: any;
            rowIdxs: number[];
            plCtn: number;
            plQty: number;
            plCbm: number;
            plGross: number;
            whRecCtn: number;
            whRecCbm: number;
            whRecWt: number;
            hasWh: boolean;
            otherLoadedCtn: number;
            otherLoadedCbm: number;
            otherLoadedWt: number;
            thisContCtn: number;
            expectedCtn: number;
            expectedCbm: number;
            expectedWt: number;
            loadHistory: any[];
            loadCount: number;
            remAfterPlCtn: number;
            remAfterPlCbm: number;
            remAfterPlWt: number;
            ctnDiff: number;
            cbmDiff: number;
            wtDiff: number;
            isFullPlForPartial: boolean;
            hasMismatch: boolean;
            status: string;
          }
        >();

        items.forEach((row, idx) => {
          const rec = String(row.receipt || '').split(',')[0].trim();
          const key = rec ? rec.replace(/[^A-Z0-9]/gi, '').toUpperCase() : `__NO_REC_${idx}`;
          const existing = groupMap.get(key);
          if (!existing) {
            const hasWh = row.warehouseReceivedCtn !== undefined && Number(row.warehouseReceivedCtn) > 0;
            const whRecCtn = Number(row.warehouseReceivedCtn || 0);
            const whRecCbm = Number(row.warehouseReceivedCbm || 0);
            const whRecWt = Number(row.warehouseReceivedWtKg || 0);
            const otherLoadedCtn = Number(row.otherLoadedCtn || 0);
            const otherLoadedCbm = Number(row.otherLoadedCbm || 0);
            const otherLoadedWt = Number(row.otherLoadedWtKg || 0);
            const thisContCtn = Number(row.thisContainerLoadedCtn || 0);
            const expectedCtn =
              row.loadingListCtn !== undefined ? Number(row.loadingListCtn) : Math.max(0, whRecCtn - otherLoadedCtn);
            const expectedCbm =
              row.loadingListCbm !== undefined ? Number(row.loadingListCbm) : Math.max(0, whRecCbm - otherLoadedCbm);
            const expectedWt =
              row.loadingListWtKg !== undefined ? Number(row.loadingListWtKg) : Math.max(0, whRecWt - otherLoadedWt);
            const loadHistory = Array.isArray(row.receiptLoadHistory) ? row.receiptLoadHistory : [];
            groupMap.set(key, {
              receipt: rec || '(No Receipt)',
              mark: String(row.mark || ''),
              firstRowIdx: idx,
              firstItem: row,
              rowIdxs: [idx],
              plCtn: Number(row.ctn || 0),
              plQty: Number(row.qty || 0),
              plCbm: Number(row.cbm || 0),
              plGross: Number(row.grossWtKg || 0),
              whRecCtn,
              whRecCbm,
              whRecWt,
              hasWh,
              otherLoadedCtn,
              otherLoadedCbm,
              otherLoadedWt,
              thisContCtn,
              expectedCtn,
              expectedCbm,
              expectedWt,
              loadHistory,
              loadCount: Number(row.receiptLoadCount || (otherLoadedCtn > 0 ? 2 : 1)),
              remAfterPlCtn: 0,
              remAfterPlCbm: 0,
              remAfterPlWt: 0,
              ctnDiff: 0,
              cbmDiff: 0,
              wtDiff: 0,
              isFullPlForPartial: false,
              hasMismatch: false,
              status: 'OK',
            });
          } else {
            existing.rowIdxs.push(idx);
            existing.plCtn += Number(row.ctn || 0);
            existing.plQty += Number(row.qty || 0);
            existing.plCbm += Number(row.cbm || 0);
            existing.plGross += Number(row.grossWtKg || 0);
          }
        });

        const groups = Array.from(groupMap.values()).map((g) => {
          const cumCtn = g.otherLoadedCtn + g.plCtn;
          const cumCbm = g.otherLoadedCbm + g.plCbm;
          const cumWt = g.otherLoadedWt + g.plGross;
          g.remAfterPlCtn = g.hasWh ? Math.round(g.whRecCtn - cumCtn) : 0;
          g.remAfterPlCbm = g.hasWh ? Math.round((g.whRecCbm - cumCbm) * 100) / 100 : 0;
          g.remAfterPlWt = g.hasWh ? Math.round((g.whRecWt - cumWt) * 100) / 100 : 0;
          g.ctnDiff = g.hasWh || g.firstItem.loadingListCtn !== undefined ? Math.round(g.plCtn - g.expectedCtn) : 0;
          g.cbmDiff =
            g.hasWh || g.firstItem.loadingListCbm !== undefined ? Math.round((g.plCbm - g.expectedCbm) * 100) / 100 : 0;
          g.wtDiff =
            g.hasWh || g.firstItem.loadingListWtKg !== undefined ? Math.round((g.plGross - g.expectedWt) * 100) / 100 : 0;
          g.isFullPlForPartial =
            g.hasWh && g.otherLoadedCtn > 0 && Math.abs(g.plCtn - g.whRecCtn) <= 1 && g.plCtn > g.expectedCtn;
          const overLoaded = g.hasWh && g.remAfterPlCtn < 0;
          g.hasMismatch =
            overLoaded ||
            g.isFullPlForPartial ||
            Math.abs(g.ctnDiff) > 0 ||
            (g.expectedCbm > 0 && Math.abs(g.cbmDiff) > 0.15) ||
            (g.expectedWt > 0 && Math.abs(g.wtDiff) > 10);
          g.status = !g.hasWh
            ? 'UNLINKED'
            : g.isFullPlForPartial
              ? 'FULL_PL_FOR_PARTIAL'
              : overLoaded
                ? 'OVER_LOADED'
                : g.hasMismatch
                  ? 'MISMATCH'
                  : g.otherLoadedCtn > 0 && g.remAfterPlCtn === 0
                    ? 'MULTI_COMPLETE'
                    : g.remAfterPlCtn > 0
                      ? 'PARTIAL_OK'
                      : 'EXACT_MATCH';
          return g;
        });

        const multiLoadGroups = groups.filter((g) => g.loadCount >= 2 || g.otherLoadedCtn > 0 || g.remAfterPlCtn > 0);
        const mismatchGroups = groups.filter((g) => g.hasMismatch);
        const matchedGroups = groups.filter((g) => g.hasWh && !g.hasMismatch);
        const visibleGroups =
          multiLoadFilter === 'multi'
            ? multiLoadGroups
            : multiLoadFilter === 'mismatch'
              ? mismatchGroups
              : groups;

        const handleScaleGroupToExpected = (g: (typeof groups)[0]) => {
          if (isDelivered || g.expectedCtn <= 0 || g.plCtn <= 0) return;
          const ratio = g.expectedCtn / g.plCtn;
          const nextItems = [...items];
          let remCtn = g.expectedCtn;
          let remCbm = g.expectedCbm;
          let remWt = g.expectedWt;
          g.rowIdxs.forEach((rowIdx, pos) => {
            const r = { ...nextItems[rowIdx] };
            const isLast = pos === g.rowIdxs.length - 1;
            const newCtn = isLast ? Math.max(0, remCtn) : Math.max(0, Math.round(Number(r.ctn || 0) * ratio));
            remCtn -= newCtn;
            r.ctn = newCtn;
            if (Number(r.qty || 0) > 0) {
              r.qty = Math.max(0, Math.round(Number(r.qty || 0) * ratio));
            }
            if (g.expectedCbm > 0) {
              const share = g.expectedCtn > 0 ? newCtn / g.expectedCtn : 1 / g.rowIdxs.length;
              const newCbm = isLast ? Math.max(0, Math.round(remCbm * 1000) / 1000) : Math.round(g.expectedCbm * share * 1000) / 1000;
              remCbm -= newCbm;
              r.cbm = newCbm;
            }
            if (g.expectedWt > 0) {
              const share = g.expectedCtn > 0 ? newCtn / g.expectedCtn : 1 / g.rowIdxs.length;
              const newWt = isLast ? Math.max(0, Math.round(remWt * 100) / 100) : Math.round(g.expectedWt * share * 100) / 100;
              remWt -= newWt;
              r.grossWtKg = newWt;
              r.netWtKg = Math.round(newWt * 0.92 * 100) / 100;
            }
            r.plVsLoadingCtnDiff = 0;
            r.plVsLoadingCbmDiff = 0;
            r.plVsLoadingWtDiff = 0;
            r.hasPlVsLoadingMismatch = false;
            nextItems[rowIdx] = r;
          });
          onChangeItems(nextItems);
        };

        const handleMatchAllReceiptsExactCbm = () => {
          if (isDelivered) return;
          const r3 = (n: number) => Math.round(n * 1000) / 1000;
          const nextItems = [...items];
          for (const g of groups) {
            const targetCbmVal = g.expectedCbm > 0 ? r3(g.expectedCbm) : g.hasWh && g.whRecCbm > 0 ? r3(g.whRecCbm) : 0;
            if (targetCbmVal <= 0 || g.rowIdxs.length === 0) continue;
            const totalGroupCtn = g.rowIdxs.reduce((s, idx) => s + Math.max(0, Number(nextItems[idx]?.ctn || 0)), 0);
            let lastActivePos = g.rowIdxs.length - 1;
            for (let p = g.rowIdxs.length - 1; p >= 0; p--) {
              if (Number(nextItems[g.rowIdxs[p]]?.ctn || 0) > 0) {
                lastActivePos = p;
                break;
              }
            }
            let remCbm = targetCbmVal;
            g.rowIdxs.forEach((rowIdx, pos) => {
              const r = { ...nextItems[rowIdx] };
              const c = Math.max(0, Number(r.ctn || 0));
              if (totalGroupCtn > 0 && c === 0) {
                r.cbm = 0;
              } else if (pos === lastActivePos) {
                r.cbm = Math.max(0, r3(remCbm));
                remCbm = 0;
              } else {
                const share = totalGroupCtn > 0 ? c / totalGroupCtn : 1 / g.rowIdxs.length;
                const alloc = r3(targetCbmVal * share);
                r.cbm = alloc;
                remCbm = r3(remCbm - alloc);
              }
              r.plVsLoadingCbmDiff = 0;
              r.hasPlVsLoadingMismatch = Boolean(
                Math.abs(Number(r.plVsLoadingCtnDiff || 0)) > 0 || Math.abs(Number(r.plVsLoadingWtDiff || 0)) > 5
              );
              nextItems[rowIdx] = r;
            });
          }
          onChangeItems(nextItems);
        };

        return (
          <div
            className="fixed inset-0 z-[72] flex items-center justify-center bg-slate-950/75 p-4 backdrop-blur-xs"
            onClick={() => setShowMultiLoadAudit(false)}
          >
            <div
              className="w-full max-w-5xl max-h-[90vh] flex flex-col overflow-hidden rounded-2xl border border-slate-300 bg-white text-slate-900 shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-5 py-3.5">
                <div>
                  <h3 className="text-sm font-black text-slate-900">
                    Receipt-Wise Actual Calculation &amp; Multi-Load Goods Tracking ({containerNo || 'Current Container'})
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    Every Receipt No. = 1 Packing List (multi-line sum) · Tracked end-to-end across Warehouse Received → Multiple Container Loads → Remaining Balance
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowMultiLoadAudit(false)}
                  className="rounded-lg bg-slate-200 p-1.5 text-slate-600 hover:bg-slate-300 hover:text-slate-900"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {/* KPI Strip + Filter */}
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-white px-5 py-3">
                <div className="flex flex-wrap items-center gap-2 text-xs tabular-nums">
                  <button
                    type="button"
                    onClick={() => setMultiLoadFilter('all')}
                    className={`rounded-lg border px-2.5 py-1 font-bold transition ${
                      multiLoadFilter === 'all' ? 'border-slate-900 bg-slate-900 text-white' : 'border-slate-200 bg-slate-50 text-slate-700'
                    }`}
                  >
                    All Receipts ({groups.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setMultiLoadFilter('multi')}
                    className={`rounded-lg border px-2.5 py-1 font-bold transition ${
                      multiLoadFilter === 'multi' ? 'border-indigo-700 bg-indigo-700 text-white' : 'border-indigo-200 bg-indigo-50 text-indigo-800'
                    }`}
                  >
                    Multi-Load Splits ({multiLoadGroups.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setMultiLoadFilter('mismatch')}
                    className={`rounded-lg border px-2.5 py-1 font-bold transition ${
                      multiLoadFilter === 'mismatch' ? 'border-rose-700 bg-rose-700 text-white' : 'border-rose-200 bg-rose-50 text-rose-800'
                    }`}
                  >
                    Mismatches / Over-Load ({mismatchGroups.length})
                  </button>
                  <span className="rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1 font-bold text-emerald-800">
                    Exact Match ✓ ({matchedGroups.length})
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2 text-[11px] font-semibold text-slate-600 tabular-nums">
                  {!isDelivered && (
                    <button
                      type="button"
                      onClick={handleMatchAllReceiptsExactCbm}
                      title="Reconcile every Receipt's Packing List CBM to exact Loading / WH CBM (0.000 m³ rounding drift)"
                      className="rounded-lg bg-emerald-700 px-2.5 py-1 text-[10px] font-extrabold text-white shadow-xs hover:bg-emerald-800"
                    >
                      ✓ Match All Exact CBM
                    </button>
                  )}
                  <span>
                    Total PL: <strong>{totalCtns} CTN</strong> · <strong>{totalCbm.toFixed(3)} m³</strong> ·{' '}
                    <strong>{Math.round(totalGross)} kg</strong>
                  </span>
                </div>
              </div>

              <div className="flex-1 overflow-auto">
                <table className="w-full text-[11px] tabular-nums">
                  <thead className="sticky top-0 z-10 bg-slate-100 text-[9px] font-bold uppercase text-slate-600 border-b border-slate-200">
                    <tr>
                      <th className="px-3 py-2 text-left">Receipt &amp; Marka</th>
                      <th className="px-3 py-2 text-right">1. WH Received</th>
                      <th className="px-3 py-2 text-left">2. Multi-Load Tracking Chain</th>
                      <th className="px-3 py-2 text-right">3. This PL Sum</th>
                      <th className="px-3 py-2 text-right">4. Balance After PL</th>
                      <th className="px-3 py-2 text-left">Match Status &amp; Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {visibleGroups.map((g, gi) => {
                      const earlierPct = g.hasWh && g.whRecCtn > 0 ? Math.min(100, Math.round((g.otherLoadedCtn / g.whRecCtn) * 100)) : 0;
                      const thisPlPct =
                        g.hasWh && g.whRecCtn > 0 ? Math.min(100 - earlierPct, Math.round((g.plCtn / g.whRecCtn) * 100)) : 0;
                      const totalTrackedPct =
                        g.hasWh && g.whRecCtn > 0 ? Math.round(((g.otherLoadedCtn + g.plCtn) / g.whRecCtn) * 100) : 0;
                      return (
                        <tr key={gi} className={g.hasMismatch ? 'bg-rose-50/30 hover:bg-rose-50/60' : 'hover:bg-slate-50'}>
                          <td className="px-3 py-2 align-top">
                            <div className="font-mono font-bold text-indigo-800">#{g.receipt}</div>
                            <div className="text-[10px] font-semibold text-slate-700">{g.mark || '-'}</div>
                            <div className="text-[9px] text-slate-500">
                              {g.rowIdxs.length} PL {g.rowIdxs.length === 1 ? 'line' : 'lines'}
                            </div>
                          </td>
                          <td className="px-3 py-2 align-top text-right">
                            {g.hasWh ? (
                              <>
                                <div className="font-bold text-slate-900">{g.whRecCtn} CTN</div>
                                <div className="text-[10px] text-slate-500">
                                  {g.whRecCbm.toFixed(2)} m³ · {Math.round(g.whRecWt)} kg
                                </div>
                              </>
                            ) : (
                              <span className="text-slate-400">Not in DB</span>
                            )}
                          </td>
                          <td className="px-3 py-2 align-top min-w-[210px]">
                            {g.hasWh && (
                              <div className="mb-1.5">
                                <div className="flex items-center justify-between text-[9px] font-bold text-slate-600 mb-0.5">
                                  <span>Loaded Track: {totalTrackedPct}%</span>
                                  <span>
                                    {g.otherLoadedCtn + g.plCtn}/{g.whRecCtn} CTN
                                  </span>
                                </div>
                                <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-slate-200">
                                  <div style={{ width: `${earlierPct}%` }} className="bg-blue-500" title="Earlier Containers" />
                                  <div
                                    style={{ width: `${thisPlPct}%` }}
                                    className={totalTrackedPct > 100 ? 'bg-rose-600' : 'bg-emerald-500'}
                                    title="This Packing List"
                                  />
                                </div>
                              </div>
                            )}
                            {g.loadHistory.length > 0 ? (
                              <div className="space-y-0.5">
                                {g.loadHistory.map((h: any, hi: number) => (
                                  <div key={hi} className="flex items-center gap-1.5 text-[10px]">
                                    <span
                                      className={`rounded px-1 py-0.5 font-bold ${
                                        h.isCurrent ? 'bg-indigo-100 text-indigo-800' : 'bg-blue-50 text-blue-800'
                                      }`}
                                    >
                                      {h.container}
                                    </span>
                                    <span className="font-semibold text-slate-700">{h.ctn} CTN</span>
                                    <span className="text-slate-400">
                                      ({Number(h.cbm || 0).toFixed(2)} m³{h.loadingDate ? ` · ${h.loadingDate}` : ''})
                                    </span>
                                  </div>
                                ))}
                              </div>
                            ) : g.otherLoadedCtn > 0 ? (
                              <span className="text-[10px] font-semibold text-blue-800">
                                Earlier Loaded: {g.otherLoadedCtn} CTN ({g.otherLoadedCbm.toFixed(2)} m³)
                              </span>
                            ) : (
                              <span className="text-[10px] text-slate-400">1st Load (No earlier containers)</span>
                            )}
                          </td>
                          <td className="px-3 py-2 align-top text-right">
                            <div className="font-bold text-slate-900">{g.plCtn} CTN</div>
                            <div className="text-[10px] text-slate-500">
                              {g.plCbm.toFixed(2)} m³ · {Math.round(g.plGross)} kg
                            </div>
                            {g.plQty > 0 && <div className="text-[9px] text-slate-400">{g.plQty.toLocaleString()} PCS</div>}
                          </td>
                          <td className="px-3 py-2 align-top text-right">
                            {g.hasWh ? (
                              <>
                                <div
                                  className={`font-extrabold ${
                                    g.remAfterPlCtn < 0
                                      ? 'text-rose-700'
                                      : g.remAfterPlCtn === 0
                                        ? 'text-emerald-700'
                                        : 'text-amber-800'
                                  }`}
                                >
                                  {g.remAfterPlCtn} CTN
                                </div>
                                <div className="text-[10px] text-slate-500">
                                  {g.remAfterPlCbm.toFixed(2)} m³ · {Math.round(g.remAfterPlWt)} kg
                                </div>
                              </>
                            ) : (
                              <span className="text-slate-400">—</span>
                            )}
                          </td>
                          <td className="px-3 py-2 align-top">
                            <div className="flex flex-col items-start gap-1">
                              {g.status === 'EXACT_MATCH' && (
                                <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[9px] font-extrabold text-emerald-800">
                                  EXACT MATCH ✓
                                </span>
                              )}
                              {g.status === 'MULTI_COMPLETE' && (
                                <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[9px] font-extrabold text-emerald-800">
                                  MULTI-LOAD 100% DONE ✓
                                </span>
                              )}
                              {g.status === 'PARTIAL_OK' && (
                                <span className="rounded bg-sky-100 px-1.5 py-0.5 text-[9px] font-extrabold text-sky-800">
                                  PARTIAL LOAD OK ({g.remAfterPlCtn} CTN left)
                                </span>
                              )}
                              {g.status === 'FULL_PL_FOR_PARTIAL' && (
                                <span className="rounded bg-rose-100 px-1.5 py-0.5 text-[9px] font-extrabold text-rose-800">
                                  FULL RECEIPT PL UPLOADED FOR PARTIAL LOAD!
                                </span>
                              )}
                              {g.status === 'OVER_LOADED' && (
                                <span className="rounded bg-rose-100 px-1.5 py-0.5 text-[9px] font-extrabold text-rose-800">
                                  OVER-LOADED BY {Math.abs(g.remAfterPlCtn)} CTN
                                </span>
                              )}
                              {g.status === 'MISMATCH' && (
                                <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[9px] font-extrabold text-amber-900">
                                  DIFF: {g.ctnDiff !== 0 ? `${g.ctnDiff > 0 ? '+' : ''}${g.ctnDiff} CTN ` : ''}
                                  {Math.abs(g.cbmDiff) > 0.15 ? `${g.cbmDiff > 0 ? '+' : ''}${g.cbmDiff.toFixed(2)} m³ ` : ''}
                                  {Math.abs(g.wtDiff) > 10 ? `${g.wtDiff > 0 ? '+' : ''}${Math.round(g.wtDiff)} kg` : ''}
                                </span>
                              )}
                              {g.status === 'UNLINKED' && (
                                <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[9px] font-bold text-slate-600">
                                  NO WH LINK
                                </span>
                              )}
                              <div className="flex flex-wrap items-center gap-1">
                                {g.isFullPlForPartial && !isDelivered && g.expectedCtn > 0 && (
                                  <button
                                    type="button"
                                    onClick={() => handleScaleGroupToExpected(g)}
                                    className="rounded bg-emerald-600 px-1.5 py-0.5 text-[9px] font-bold text-white hover:bg-emerald-700"
                                  >
                                    Scale PL → {g.expectedCtn} CTN
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => {
                                    setShowMultiLoadAudit(false);
                                    setMismatchInspect({
                                      rowIdx: g.firstRowIdx,
                                      field: Math.abs(g.ctnDiff) > 0 ? 'ctn' : Math.abs(g.cbmDiff) > 0.15 ? 'cbm' : 'grossWtKg',
                                      item: g.firstItem,
                                    });
                                  }}
                                  className="rounded border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 text-[9px] font-bold text-indigo-700 hover:bg-indigo-100"
                                >
                                  Inspect / Edit Lines
                                </button>
                              </div>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Clickable ? Mismatch Reason & Stage-Wise Warehouse/Container Calculation Modal */}
      {mismatchInspect && (
        <div
          className="fixed inset-0 z-[75] flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-xs"
          onClick={() => setMismatchInspect(null)}
        >
          <div
            className="w-full max-w-3xl max-h-[90vh] overflow-y-auto rounded-2xl border border-rose-300 bg-white p-5 text-slate-900 shadow-2xl space-y-3.5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-2 border-b border-slate-200 pb-2.5">
              <div>
                <div
                  className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[10px] font-extrabold uppercase ${
                    mismatchInspect.item.hasPlVsLoadingMismatch
                      ? 'bg-rose-100 text-rose-800'
                      : 'bg-emerald-100 text-emerald-800'
                  }`}
                >
                  {mismatchInspect.item.hasPlVsLoadingMismatch
                    ? `⚠ Packing List vs Warehouse Discrepancy · Row #${mismatchInspect.rowIdx + 1}`
                    : `✓ Verified Packing List Summary & Warehouse Audit · Row #${mismatchInspect.rowIdx + 1}`}
                </div>
                <h4 className="mt-1 text-sm font-black text-slate-900">
                  {mismatchInspect.item.mark || 'ITEM'} — {mismatchInspect.item.description}
                </h4>
                <div className="text-[11px] text-slate-500 flex flex-wrap items-center gap-2 mt-0.5">
                  <span>
                    Receipt: <strong className="text-slate-800">{mismatchInspect.item.receipt || 'N/A'}</strong>
                  </span>
                  {mismatchInspect.item.sourceSheetName && (
                    <span>
                      · PL Sheet: <strong className="text-indigo-800">{mismatchInspect.item.sourceSheetName}</strong>
                    </span>
                  )}
                  {(mismatchInspect.item.warehouseEntryCommodity || mismatchInspect.item.originalDescription) && (
                    <span>
                      · WH Entry:{' '}
                      <strong className="text-slate-800">
                        {mismatchInspect.item.warehouseEntryCommodity || mismatchInspect.item.originalDescription}
                      </strong>
                    </span>
                  )}
                </div>
              </div>
              <div className="flex items-center gap-2">
                {!isDelivered && (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={onSaveDraft}
                    className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-indigo-700 disabled:opacity-50"
                  >
                    <Save className="h-3.5 w-3.5" />
                    {saving ? 'Saving...' : 'Save PL & Images'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setMismatchInspect(null)}
                  className="rounded-lg bg-slate-100 p-1.5 text-slate-500 hover:bg-slate-200 hover:text-slate-800"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            {/* Stage-Wise Chain-by-Chain Stock Reconciliation (Warehouse Received → Containers Loaded → Available → This Packing List) */}
            <div className="rounded-xl border border-indigo-200 bg-indigo-50/40 p-3 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] font-extrabold uppercase tracking-wider text-indigo-900">
                  Chain-by-Chain Stock Reconciliation (WH Received → Containers → Available → Packing List)
                </span>
                {mismatchHistoryLoading && (
                  <span className="text-[10px] font-semibold text-indigo-600 animate-pulse">Loading live DB ledger...</span>
                )}
              </div>

              {mismatchHistory ? (() => {
                const dbRec = mismatchHistory.db_totals?.received || mismatchHistory.db?.received || { ctn: 0, cbm: 0, kg: 0 };
                const dbLoaded =
                  mismatchHistory.db_totals?.loaded_in_containers || mismatchHistory.db?.loaded || { ctn: 0, cbm: 0, kg: 0 };
                const dbBal =
                  mismatchHistory.db_totals?.balance_in_db || mismatchHistory.db?.balance || { ctn: 0, cbm: 0, kg: 0 };
                const containersList: any[] = Array.isArray(mismatchHistory.container_history)
                  ? mismatchHistory.container_history
                  : Array.isArray(mismatchHistory.containers)
                    ? mismatchHistory.containers
                    : [];
                const frozenLocks: any[] = Array.isArray(mismatchHistory.frozen_locks) ? mismatchHistory.frozen_locks : [];
                const chinaTotals = mismatchHistory.china_totals || mismatchHistory.china || null;
                const recSummary = mismatchHistory.receipt_summary || null;

                const plCtn =
                  mismatchInspect.item.loadingListCtn !== undefined
                    ? Math.round(Number(mismatchInspect.item.loadingListCtn) + Number(mismatchInspect.item.plVsLoadingCtnDiff || 0))
                    : Math.round(Number(mismatchInspect.item.ctn || 0));
                const plCbm =
                  mismatchInspect.item.loadingListCbm !== undefined
                    ? Number(mismatchInspect.item.loadingListCbm) + Number(mismatchInspect.item.plVsLoadingCbmDiff || 0)
                    : Number(mismatchInspect.item.cbm || 0);
                const plKg =
                  mismatchInspect.item.loadingListWtKg !== undefined
                    ? Number(mismatchInspect.item.loadingListWtKg) + Number(mismatchInspect.item.plVsLoadingWtDiff || 0)
                    : Number(mismatchInspect.item.grossWtKg || 0);

                // Match Total Received in WH vs (Earlier Containers Loaded + This Packing List)
                // Match BOTH internal alias (e.g. USSI-350) AND ISO container number (e.g. CMAU7817342) so current container is NEVER double-counted!
                const normCont = (v: any) => String(v || '').replace(/[^A-Z0-9]/gi, '').toUpperCase();
                const curContainerNorm = normCont(containerNo);
                const isSameContainerRow = (c: any) => {
                  if (!curContainerNorm) return false;
                  const cAlias = normCont(c.container);
                  const cIso = normCont(c.container_number || c.containerNumber);
                  return (Boolean(cAlias) && cAlias === curContainerNorm) || (Boolean(cIso) && cIso === curContainerNorm);
                };
                const currentAlreadyInHistory = Boolean(curContainerNorm) && containersList.some(isSameContainerRow);
                const earlierContainers = currentAlreadyInHistory
                  ? containersList.filter((c) => !isSameContainerRow(c))
                  : containersList;
                const earlierLoadedCtn = earlierContainers.reduce((s, c) => s + Number(c.cartons ?? c.ctn ?? 0), 0);
                const earlierLoadedCbm = earlierContainers.reduce((s, c) => s + Number(c.cbm ?? 0), 0);
                const earlierLoadedKg = earlierContainers.reduce((s, c) => s + Number(c.weight_kg ?? c.kg ?? 0), 0);

                const totalAfterThisPlCtn = earlierLoadedCtn + plCtn;
                const totalAfterThisPlCbm = earlierLoadedCbm + plCbm;
                const totalAfterThisPlKg = earlierLoadedKg + plKg;

                const remAfterPlCtn = Number(dbRec.ctn || 0) - totalAfterThisPlCtn;
                const remAfterPlCbm = Number(dbRec.cbm || 0) - totalAfterThisPlCbm;
                const remAfterPlKg = Number(dbRec.kg || 0) - totalAfterThisPlKg;

                const plVsWhDiffCtn = plCtn - Number(dbRec.ctn || 0);
                const plVsWhDiffCbm = plCbm - Number(dbRec.cbm || 0);
                const plVsWhDiffKg = plKg - Number(dbRec.kg || 0);

                // Build chronological chain with running remaining balance
                const chronoContainers = [...containersList].reverse();
                let runCtn = Number(dbRec.ctn || 0);
                let runCbm = Number(dbRec.cbm || 0);
                let runKg = Number(dbRec.kg || 0);
                const chainRows = chronoContainers.map((c) => {
                  const ctn = Number(c.cartons ?? c.ctn ?? 0);
                  const cbm = Number(c.cbm ?? 0);
                  const kg = Number(c.weight_kg ?? c.kg ?? 0);
                  runCtn -= ctn;
                  runCbm -= cbm;
                  runKg -= kg;
                  return {
                    ...c,
                    _ctn: ctn,
                    _cbm: cbm,
                    _kg: kg,
                    _remCtn: runCtn,
                    _remCbm: runCbm,
                    _remKg: runKg,
                    _isCurrent: isSameContainerRow(c),
                  };
                });

                return (
                  <>
                    {recSummary && (
                      <div className="flex flex-wrap items-center gap-2 text-[10px] text-slate-600">
                        <span className="rounded bg-white px-2 py-0.5 font-bold text-slate-800 border border-slate-200">
                          WH: {recSummary.warehouse || '-'}
                        </span>
                        {recSummary.date && (
                          <span className="rounded bg-white px-2 py-0.5 border border-slate-200">
                            Received Date: <strong className="text-slate-800">{recSummary.date}</strong>
                          </span>
                        )}
                        {recSummary.status && (
                          <span className="rounded bg-indigo-100 px-2 py-0.5 font-semibold text-indigo-800">
                            DB Status: {recSummary.status}
                          </span>
                        )}
                        {recSummary.china_status && (
                          <span className="rounded bg-sky-100 px-2 py-0.5 font-semibold text-sky-800">
                            China: {recSummary.china_status}
                          </span>
                        )}
                      </div>
                    )}

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs tabular-nums">
                      <div className="rounded-lg border border-slate-200 bg-white p-2">
                        <div className="text-[9px] font-bold uppercase text-slate-500">1. Total Received in WH</div>
                        <div className="mt-0.5 text-sm font-black text-slate-900">{dbRec.ctn ?? 0} CTN</div>
                        <div className="text-[10px] text-slate-500">
                          {Number(dbRec.cbm || 0).toFixed(2)} m³ · {Math.round(Number(dbRec.kg || 0))} kg
                        </div>
                      </div>
                      <div className="rounded-lg border border-blue-200 bg-blue-50/50 p-2">
                        <div className="text-[9px] font-bold uppercase text-blue-700">2. Loaded in Containers</div>
                        <div className="mt-0.5 text-sm font-black text-blue-900">{dbLoaded.ctn ?? 0} CTN</div>
                        <div className="text-[10px] text-blue-700">
                          {Number(dbLoaded.cbm || 0).toFixed(2)} m³ · {containersList.length} cntr(s)
                        </div>
                      </div>
                      <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 p-2">
                        <div className="text-[9px] font-bold uppercase text-emerald-700">3. Available in WH</div>
                        <div className="mt-0.5 text-sm font-black text-emerald-900">{dbBal.ctn ?? 0} CTN</div>
                        <div className="text-[10px] text-emerald-700">
                          {Number(dbBal.cbm || 0).toFixed(2)} m³ · {Math.round(Number(dbBal.kg || 0))} kg
                        </div>
                      </div>
                      <div className="rounded-lg border border-rose-300 bg-rose-50/70 p-2">
                        <div className="text-[9px] font-bold uppercase text-rose-700">4. This Packing List</div>
                        <div className="mt-0.5 text-sm font-black text-rose-900">{plCtn} CTN</div>
                        <div className="text-[10px] text-rose-700">
                          {plCbm.toFixed(2)} m³ · {Math.round(plKg)} kg
                        </div>
                      </div>
                    </div>

                    {/* Chain-by-Chain Stock Movement Ledger (WH Receipt -> Each Container -> Frozen -> This PL -> Final Balance) */}
                    <div className="rounded-lg border border-slate-200 bg-white overflow-hidden">
                      <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 px-2.5 py-1.5 text-[10px] font-bold uppercase text-slate-700 border-b border-slate-200">
                        <span>Chain-by-Chain Stock Goods Load ({containersList.length} container record(s))</span>
                        <span
                          className={`rounded px-1.5 py-0.5 text-[9px] font-extrabold ${
                            remAfterPlCtn < 0
                              ? 'bg-rose-100 text-rose-800'
                              : remAfterPlCtn === 0
                                ? 'bg-emerald-100 text-emerald-800'
                                : 'bg-amber-100 text-amber-800'
                          }`}
                        >
                          {remAfterPlCtn < 0
                            ? `OVER-LOADED BY ${Math.abs(remAfterPlCtn)} CTN vs WH RECEIVED`
                            : remAfterPlCtn === 0
                              ? 'EXACT MATCH WITH WH RECEIVED ✓'
                              : `${remAfterPlCtn} CTN REMAINING IN WH AFTER THIS PL`}
                        </span>
                      </div>
                      <table className="w-full text-[11px] tabular-nums">
                        <thead className="bg-slate-50/60 text-[9px] font-bold uppercase text-slate-500 border-b border-slate-100">
                          <tr>
                            <th className="px-2.5 py-1 text-left">Stage / Container</th>
                            <th className="px-2.5 py-1 text-left">Date / Status</th>
                            <th className="px-2.5 py-1 text-right">CTN</th>
                            <th className="px-2.5 py-1 text-right">CBM</th>
                            <th className="px-2.5 py-1 text-right">Weight (kg)</th>
                            <th className="px-2.5 py-1 text-right">Running Bal.</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {/* Step 1: Opening Warehouse Receipt */}
                          <tr className="bg-slate-50/70 font-semibold">
                            <td className="px-2.5 py-1.5 text-slate-900">1. WH Received ({recSummary?.warehouse || 'China WH'})</td>
                            <td className="px-2.5 py-1.5 text-slate-500">{recSummary?.date || '-'} · Opening Stock</td>
                            <td className="px-2.5 py-1.5 text-right text-emerald-700">+{dbRec.ctn ?? 0}</td>
                            <td className="px-2.5 py-1.5 text-right text-emerald-700">+{Number(dbRec.cbm || 0).toFixed(2)}</td>
                            <td className="px-2.5 py-1.5 text-right text-emerald-700">+{Math.round(Number(dbRec.kg || 0))}</td>
                            <td className="px-2.5 py-1.5 text-right font-bold text-slate-900">
                              {dbRec.ctn ?? 0} CTN · {Number(dbRec.cbm || 0).toFixed(2)} m³
                            </td>
                          </tr>

                          {/* Step 2: Every Container Shipment in Chain */}
                          {chainRows.length === 0 ? (
                            <tr>
                              <td colSpan={6} className="px-2.5 py-1.5 text-slate-500 italic">
                                2. No earlier container shipments recorded in DB for Receipt #{mismatchInspect.item.receipt} — full received stock is in warehouse.
                              </td>
                            </tr>
                          ) : (
                            chainRows.map((c, ci) => (
                              <tr key={ci} className={c._isCurrent ? 'bg-indigo-50/50' : ''}>
                                <td className="px-2.5 py-1.5 font-bold text-indigo-800">
                                  2.{ci + 1} {c.container || '-'}
                                  {c.container_number ? <span className="ml-1 font-normal text-slate-500">({c.container_number})</span> : null}
                                  {c._isCurrent && (
                                    <span className="ml-1 rounded bg-indigo-600 px-1 py-0.5 text-[8px] font-bold text-white">CURRENT</span>
                                  )}
                                </td>
                                <td className="px-2.5 py-1.5 text-slate-500">
                                  {c.loading_date || c.loadingDate || '-'} {c.status ? `· ${c.status}` : ''}
                                </td>
                                <td className="px-2.5 py-1.5 text-right font-semibold text-blue-800">-{c._ctn}</td>
                                <td className="px-2.5 py-1.5 text-right text-blue-800">-{c._cbm.toFixed(2)}</td>
                                <td className="px-2.5 py-1.5 text-right text-blue-800">-{Math.round(c._kg)}</td>
                                <td className="px-2.5 py-1.5 text-right font-semibold text-slate-700">
                                  {c._remCtn} CTN · {c._remCbm.toFixed(2)} m³
                                </td>
                              </tr>
                            ))
                          )}

                          {/* Optional: Active Frozen Plans */}
                          {frozenLocks.map((fl, fi) => (
                            <tr key={`frz-${fi}`} className="bg-amber-50/50">
                              <td className="px-2.5 py-1.5 font-bold text-amber-900">
                                Frozen Plan: {fl.plan_name || fl.freeze_id}
                              </td>
                              <td className="px-2.5 py-1.5 text-amber-700">IN PROCESS (LOCKED)</td>
                              <td className="px-2.5 py-1.5 text-right font-semibold text-amber-900">-{fl.cartons}</td>
                              <td className="px-2.5 py-1.5 text-right text-amber-900">-{Number(fl.cbm || 0).toFixed(2)}</td>
                              <td className="px-2.5 py-1.5 text-right text-amber-900">-{Math.round(Number(fl.weight_kg || 0))}</td>
                              <td className="px-2.5 py-1.5 text-right text-amber-800">Locked</td>
                            </tr>
                          ))}

                          {/* Step 3: This Packing List */}
                          <tr className="bg-rose-50/60 font-semibold">
                            <td className="px-2.5 py-1.5 text-rose-900">
                              3. This Packing List ({containerNo || 'Current PL'})
                            </td>
                            <td className="px-2.5 py-1.5 text-rose-700">
                              {currentAlreadyInHistory ? 'Comparing against WH − Earlier Containers' : 'Current Draft / Uploaded PL'}
                            </td>
                            <td className="px-2.5 py-1.5 text-right text-rose-800">-{plCtn}</td>
                            <td className="px-2.5 py-1.5 text-right text-rose-800">-{plCbm.toFixed(2)}</td>
                            <td className="px-2.5 py-1.5 text-right text-rose-800">-{Math.round(plKg)}</td>
                            <td
                              className={`px-2.5 py-1.5 text-right font-extrabold ${
                                remAfterPlCtn < 0 ? 'text-rose-700' : remAfterPlCtn === 0 ? 'text-emerald-700' : 'text-amber-800'
                              }`}
                            >
                              {remAfterPlCtn} CTN · {remAfterPlCbm.toFixed(2)} m³
                            </td>
                          </tr>

                          {/* Step 4: Direct Total Received in WH vs Packing List Match */}
                          <tr className="bg-indigo-50/70 font-bold border-t-2 border-indigo-200">
                            <td className="px-2.5 py-1.5 text-indigo-950">4. Net Match (WH Received − Earlier − This PL)</td>
                            <td className="px-2.5 py-1.5 text-indigo-700">
                              Direct PL vs WH Diff: {plVsWhDiffCtn > 0 ? `+${plVsWhDiffCtn}` : plVsWhDiffCtn} CTN ·{' '}
                              {plVsWhDiffCbm > 0 ? `+${plVsWhDiffCbm.toFixed(2)}` : plVsWhDiffCbm.toFixed(2)} m³ ·{' '}
                              {plVsWhDiffKg > 0 ? `+${Math.round(plVsWhDiffKg)}` : Math.round(plVsWhDiffKg)} kg
                            </td>
                            <td className={`px-2.5 py-1.5 text-right ${remAfterPlCtn < 0 ? 'text-rose-700' : 'text-emerald-700'}`}>
                              {remAfterPlCtn} CTN
                            </td>
                            <td className={`px-2.5 py-1.5 text-right ${remAfterPlCbm < -0.1 ? 'text-rose-700' : 'text-emerald-700'}`}>
                              {remAfterPlCbm.toFixed(2)} m³
                            </td>
                            <td className={`px-2.5 py-1.5 text-right ${remAfterPlKg < -5 ? 'text-rose-700' : 'text-emerald-700'}`}>
                              {Math.round(remAfterPlKg)} kg
                            </td>
                            <td className="px-2.5 py-1.5 text-right text-indigo-950">
                              {totalAfterThisPlCtn}/{dbRec.ctn ?? 0} loaded
                            </td>
                          </tr>
                        </tbody>
                      </table>
                    </div>

                    {/* China Warehouse Sync Comparison */}
                    {chinaTotals && (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-sky-200 bg-sky-50/70 px-3 py-1.5 text-[11px] text-sky-950">
                        <span className="font-bold text-sky-800">China WH Sync:</span>
                        <span>
                          Received <strong>{chinaTotals.received?.ctn ?? chinaTotals.total?.ctn ?? '—'}</strong> · Delivered{' '}
                          <strong>{chinaTotals.delivered?.ctn ?? '—'}</strong> · Balance{' '}
                          <strong>{chinaTotals.balance?.ctn ?? '—'} CTN</strong> (
                          {Number(chinaTotals.balance?.cbm || 0).toFixed(2)} m³ · {Math.round(Number(chinaTotals.balance?.kg || 0))} kg)
                        </span>
                      </div>
                    )}
                  </>
                );
              })() : !mismatchHistoryLoading ? (
                <div className="text-[11px] text-slate-600">
                  Live DB receipt ledger not linked for &quot;{mismatchInspect.item.receipt || 'N/A'}&quot; — showing workbook Loading List vs Packing List reconciliation below.
                </div>
              ) : null}
            </div>

            <div className="overflow-hidden rounded-xl border border-slate-200">
              <table className="w-full text-xs tabular-nums">
                <thead className="bg-slate-100 text-[10px] font-bold uppercase text-slate-600">
                  <tr>
                    <th className="px-3 py-2 text-left">Metric</th>
                    <th className="px-3 py-2 text-right">Loading / WH Avail.</th>
                    <th className="px-3 py-2 text-right">Packing List Sum</th>
                    <th className="px-3 py-2 text-right">Diff (PL − Load)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  <tr className={mismatchInspect.field === 'ctn' ? 'bg-rose-50 font-bold' : ''}>
                    <td className="px-3 py-2">Cartons (CTN)</td>
                    <td className="px-3 py-2 text-right">{mismatchInspect.item.loadingListCtn ?? '—'}</td>
                    <td className="px-3 py-2 text-right">
                      {mismatchInspect.item.loadingListCtn !== undefined
                        ? Math.round(Number(mismatchInspect.item.loadingListCtn) + Number(mismatchInspect.item.plVsLoadingCtnDiff || 0))
                        : mismatchInspect.item.ctn}
                    </td>
                    <td
                      className={`px-3 py-2 text-right font-bold ${
                        Math.abs(Number(mismatchInspect.item.plVsLoadingCtnDiff || 0)) > 0 ? 'text-rose-700' : 'text-emerald-700'
                      }`}
                    >
                      {Number(mismatchInspect.item.plVsLoadingCtnDiff || 0) > 0
                        ? `+${mismatchInspect.item.plVsLoadingCtnDiff}`
                        : mismatchInspect.item.plVsLoadingCtnDiff ?? 0}{' '}
                      CTN
                    </td>
                  </tr>
                  <tr className={mismatchInspect.field === 'cbm' ? 'bg-rose-50 font-bold' : ''}>
                    <td className="px-3 py-2">Volume (CBM)</td>
                    <td className="px-3 py-2 text-right">
                      {mismatchInspect.item.loadingListCbm !== undefined ? Number(mismatchInspect.item.loadingListCbm).toFixed(2) : '—'}
                    </td>
                    <td className="px-3 py-2 text-right">
                      {mismatchInspect.item.loadingListCbm !== undefined
                        ? (Number(mismatchInspect.item.loadingListCbm) + Number(mismatchInspect.item.plVsLoadingCbmDiff || 0)).toFixed(2)
                        : Number(mismatchInspect.item.cbm || 0).toFixed(2)}
                    </td>
                    <td
                      className={`px-3 py-2 text-right font-bold ${
                        Math.abs(Number(mismatchInspect.item.plVsLoadingCbmDiff || 0)) > 0.1 ? 'text-rose-700' : 'text-emerald-700'
                      }`}
                    >
                      {Number(mismatchInspect.item.plVsLoadingCbmDiff || 0) > 0
                        ? `+${Number(mismatchInspect.item.plVsLoadingCbmDiff).toFixed(2)}`
                        : Number(mismatchInspect.item.plVsLoadingCbmDiff || 0).toFixed(2)}{' '}
                      m³
                    </td>
                  </tr>
                  <tr className={mismatchInspect.field === 'grossWtKg' ? 'bg-rose-50 font-bold' : ''}>
                    <td className="px-3 py-2">Gross Weight (KG)</td>
                    <td className="px-3 py-2 text-right">
                      {mismatchInspect.item.loadingListWtKg !== undefined ? Math.round(Number(mismatchInspect.item.loadingListWtKg)) : '—'}
                    </td>
                    <td className="px-3 py-2 text-right">
                      {mismatchInspect.item.loadingListWtKg !== undefined
                        ? Math.round(Number(mismatchInspect.item.loadingListWtKg) + Number(mismatchInspect.item.plVsLoadingWtDiff || 0))
                        : Math.round(Number(mismatchInspect.item.grossWtKg || 0))}
                    </td>
                    <td
                      className={`px-3 py-2 text-right font-bold ${
                        Math.abs(Number(mismatchInspect.item.plVsLoadingWtDiff || 0)) > 5 ? 'text-rose-700' : 'text-emerald-700'
                      }`}
                    >
                      {Number(mismatchInspect.item.plVsLoadingWtDiff || 0) > 0
                        ? `+${Math.round(Number(mismatchInspect.item.plVsLoadingWtDiff))}`
                        : Math.round(Number(mismatchInspect.item.plVsLoadingWtDiff || 0))}{' '}
                      kg
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>

            {/* Under-Table: All Packing List Rows linked to this Receipt / Marka Sheet (Line-by-Line Editable Breakdown + Photos + L×W×H CBM Calc) */}
            {(() => {
              const targetGroupKey = String(mismatchInspect.item.plGroupKey || '').trim();
              const targetRec = String(mismatchInspect.item.receipt || '').split(',')[0].trim().toUpperCase();
              const targetSheet = String(mismatchInspect.item.sourceSheetName || '').trim().toUpperCase();
              const relatedRows = items
                .map((row, idx) => ({ row, idx }))
                .filter(({ row, idx }) => {
                  if (targetGroupKey && String(row.plGroupKey || '').trim() === targetGroupKey) return true;
                  if (targetRec && targetRec !== '-') {
                    const rowRecs = String(row.receipt || '')
                      .split(',')
                      .map((s) => s.trim().toUpperCase())
                      .filter(Boolean);
                    return rowRecs.includes(targetRec);
                  }
                  if (targetSheet && targetSheet !== 'MASTER_SUMMARY') {
                    return String(row.sourceSheetName || '').trim().toUpperCase() === targetSheet;
                  }
                  return idx === mismatchInspect.rowIdx;
                });

              const sumCtn = relatedRows.reduce((s, { row }) => s + Number(row.ctn || 0), 0);
              const sumQty = relatedRows.reduce((s, { row }) => s + Number(row.qty || 0), 0);
              const sumCbm = relatedRows.reduce((s, { row }) => s + Number(row.cbm || 0), 0);
              const sumGross = relatedRows.reduce((s, { row }) => s + Number(row.grossWtKg || 0), 0);
              const sumNet = relatedRows.reduce((s, { row }) => s + Number(row.netWtKg || 0), 0);
              const missingCbmRows = relatedRows.filter(({ row }) => Number(row.ctn || 0) > 0 && Number(row.cbm || 0) <= 0).length;
              const missingWtRows = relatedRows.filter(({ row }) => Number(row.ctn || 0) > 0 && Number(row.grossWtKg || 0) <= 0).length;

              const syncGroupDiffsAndCommit = (nextItems: any[]) => {
                const matchedIdxs: number[] = [];
                nextItems.forEach((row, idx) => {
                  if (!targetRec || targetRec === '-') {
                    if (idx === mismatchInspect.rowIdx) matchedIdxs.push(idx);
                    return;
                  }
                  const rowRecs = String(row.receipt || '')
                    .split(',')
                    .map((s) => s.trim().toUpperCase())
                    .filter(Boolean);
                  if (rowRecs.includes(targetRec)) matchedIdxs.push(idx);
                });
                const gCtn = matchedIdxs.reduce((s, i) => s + Number(nextItems[i]?.ctn || 0), 0);
                const gCbm = matchedIdxs.reduce((s, i) => s + Number(nextItems[i]?.cbm || 0), 0);
                const gWt = matchedIdxs.reduce((s, i) => s + Number(nextItems[i]?.grossWtKg || 0), 0);
                const refCtn = mismatchInspect.item.loadingListCtn;
                const refCbm = mismatchInspect.item.loadingListCbm;
                const refWt = mismatchInspect.item.loadingListWtKg;
                for (const i of matchedIdxs) {
                  const r = { ...nextItems[i] };
                  if (refCtn !== undefined) r.plVsLoadingCtnDiff = Math.round(gCtn - Number(refCtn));
                  if (refCbm !== undefined) r.plVsLoadingCbmDiff = Math.round((gCbm - Number(refCbm)) * 100) / 100;
                  if (refWt !== undefined) r.plVsLoadingWtDiff = Math.round((gWt - Number(refWt)) * 100) / 100;
                  r.hasPlVsLoadingMismatch = Boolean(
                    (refCtn !== undefined && Math.abs(Number(r.plVsLoadingCtnDiff || 0)) > 0) ||
                      (refCbm !== undefined && Math.abs(Number(r.plVsLoadingCbmDiff || 0)) > 0.1) ||
                      (refWt !== undefined && Math.abs(Number(r.plVsLoadingWtDiff || 0)) > 5)
                  );
                  nextItems[i] = r;
                }
                onChangeItems(nextItems);
                const refreshed = nextItems[mismatchInspect.rowIdx] || nextItems[matchedIdxs[0]];
                if (refreshed) {
                  setMismatchInspect((prev) => (prev ? { ...prev, item: refreshed } : null));
                }
              };

              const handleLineEdit = (rowIdx: number, field: 'description' | 'ctn' | 'qty' | 'cbm' | 'grossWtKg' | 'netWtKg', rawValue: string) => {
                if (isDelivered) return;
                const nextItems = [...items];
                const cur = { ...nextItems[rowIdx] };
                if (field === 'description') {
                  cur.description = rawValue;
                } else {
                  const num = Number(rawValue);
                  cur[field] = Number.isFinite(num) && num >= 0 ? num : 0;
                  if (field === 'grossWtKg' && (!cur.netWtKg || Number(cur.netWtKg) === 0)) {
                    cur.netWtKg = Math.round(cur.grossWtKg * 0.92 * 100) / 100;
                  }
                }
                nextItems[rowIdx] = cur;
                syncGroupDiffsAndCommit(nextItems);
              };

              const handleAddLineForReceipt = () => {
                if (isDelivered) return;
                const insertAfter = relatedRows.length > 0 ? relatedRows[relatedRows.length - 1].idx : mismatchInspect.rowIdx;
                const base = mismatchInspect.item;
                const newRow = {
                  ...base,
                  description: '',
                  originalDescription: base.originalDescription || '',
                  ctn: 0,
                  qty: 0,
                  qtyPerCtn: 0,
                  cbm: 0,
                  grossWtKg: 0,
                  netWtKg: 0,
                  imageDataUrl: '',
                  imageDataUrls: [],
                };
                const nextItems = [...items];
                nextItems.splice(insertAfter + 1, 0, newRow);
                syncGroupDiffsAndCommit(nextItems);
              };

              const handleAutoDistributeCbmWt = () => {
                if (isDelivered || relatedRows.length === 0) return;
                const targetCbmTotal =
                  mismatchInspect.item.loadingListCbm !== undefined && Number(mismatchInspect.item.loadingListCbm) > 0
                    ? Number(mismatchInspect.item.loadingListCbm)
                    : Number(mismatchHistory?.db_totals?.received?.cbm || 0);
                const targetWtTotal =
                  mismatchInspect.item.loadingListWtKg !== undefined && Number(mismatchInspect.item.loadingListWtKg) > 0
                    ? Number(mismatchInspect.item.loadingListWtKg)
                    : Number(mismatchHistory?.db_totals?.received?.kg || 0);
                if (targetCbmTotal <= 0 && targetWtTotal <= 0) return;

                const nextItems = [...items];
                const denomCtn = sumCtn > 0 ? sumCtn : relatedRows.length;
                let remCbm = targetCbmTotal;
                let remWt = targetWtTotal;
                relatedRows.forEach(({ idx }, pos) => {
                  const r = { ...nextItems[idx] };
                  const isLast = pos === relatedRows.length - 1;
                  const share = sumCtn > 0 ? Number(r.ctn || 0) / denomCtn : 1 / relatedRows.length;
                  if (targetCbmTotal > 0) {
                    const allocCbm = isLast ? Math.max(0, Math.round(remCbm * 1000) / 1000) : Math.round(targetCbmTotal * share * 1000) / 1000;
                    r.cbm = allocCbm;
                    remCbm -= allocCbm;
                  }
                  if (targetWtTotal > 0) {
                    const allocWt = isLast ? Math.max(0, Math.round(remWt * 100) / 100) : Math.round(targetWtTotal * share * 100) / 100;
                    r.grossWtKg = allocWt;
                    r.netWtKg = Math.round(allocWt * 0.92 * 100) / 100;
                    remWt -= allocWt;
                  }
                  nextItems[idx] = r;
                });
                syncGroupDiffsAndCommit(nextItems);
              };

              const handleMatchTotalCtnCbmWt = () => {
                if (isDelivered || relatedRows.length === 0) return;
                const targetCtnTotal =
                  mismatchInspect.item.loadingListCtn !== undefined && Number(mismatchInspect.item.loadingListCtn) > 0
                    ? Math.round(Number(mismatchInspect.item.loadingListCtn))
                    : Math.round(Number(mismatchHistory?.db_totals?.received?.ctn || 0));
                const targetCbmTotal =
                  mismatchInspect.item.loadingListCbm !== undefined && Number(mismatchInspect.item.loadingListCbm) > 0
                    ? Number(mismatchInspect.item.loadingListCbm)
                    : Number(mismatchHistory?.db_totals?.received?.cbm || 0);
                const targetWtTotal =
                  mismatchInspect.item.loadingListWtKg !== undefined && Number(mismatchInspect.item.loadingListWtKg) > 0
                    ? Number(mismatchInspect.item.loadingListWtKg)
                    : Number(mismatchHistory?.db_totals?.received?.kg || 0);
                if (targetCtnTotal <= 0 && targetCbmTotal <= 0 && targetWtTotal <= 0) return;

                const nextItems = [...items];
                const rawWeights = relatedRows.map(({ row }) => {
                  const v = Number(row.ctn || 0);
                  return v > 0 ? v : 0;
                });
                const totalWeightBasis = rawWeights.reduce((s, v) => s + v, 0);

                // Distribute exact integer CTN across lines (so Sum(CTN) === targetCtnTotal with 0 diff)
                const ctnAlloc: number[] = [];
                if (targetCtnTotal > 0) {
                  const exactShares = relatedRows.map((_, pos) => {
                    const share = totalWeightBasis > 0 ? rawWeights[pos] / totalWeightBasis : 1 / relatedRows.length;
                    return targetCtnTotal * share;
                  });
                  const floors = exactShares.map((v) => Math.floor(v));
                  let rem = targetCtnTotal - floors.reduce((s, v) => s + v, 0);
                  const order = exactShares
                    .map((v, i) => ({ i, frac: v - Math.floor(v) }))
                    .sort((a, b) => b.frac - a.frac);
                  for (let k = 0; k < rem && k < order.length; k++) {
                    floors[order[k].i] += 1;
                  }
                  ctnAlloc.push(...floors);
                } else {
                  relatedRows.forEach(({ row }) => ctnAlloc.push(Math.round(Number(row.ctn || 0))));
                }

                const finalCtnSum = ctnAlloc.reduce((s, v) => s + v, 0);
                const activeCount = ctnAlloc.filter((v) => v > 0).length || relatedRows.length;
                let remCbm = targetCbmTotal;
                let remWt = targetWtTotal;
                let lastActivePos = relatedRows.length - 1;
                for (let p = relatedRows.length - 1; p >= 0; p--) {
                  if (ctnAlloc[p] > 0) {
                    lastActivePos = p;
                    break;
                  }
                }

                relatedRows.forEach(({ idx }, pos) => {
                  const r = { ...nextItems[idx] };
                  const newCtn = ctnAlloc[pos];
                  r.ctn = newCtn;
                  const share = finalCtnSum > 0 ? newCtn / finalCtnSum : 1 / activeCount;
                  const isLastActive = pos === lastActivePos;

                  if (targetCbmTotal > 0) {
                    if (newCtn === 0 && finalCtnSum > 0) {
                      r.cbm = 0;
                    } else {
                      const allocCbm = isLastActive
                        ? Math.max(0, Math.round(remCbm * 1000) / 1000)
                        : Math.round(targetCbmTotal * share * 1000) / 1000;
                      r.cbm = allocCbm;
                      remCbm -= allocCbm;
                    }
                  }
                  if (targetWtTotal > 0) {
                    if (newCtn === 0 && finalCtnSum > 0) {
                      r.grossWtKg = 0;
                      r.netWtKg = 0;
                    } else {
                      const allocWt = isLastActive
                        ? Math.max(0, Math.round(remWt * 100) / 100)
                        : Math.round(targetWtTotal * share * 100) / 100;
                      r.grossWtKg = allocWt;
                      r.netWtKg = Math.round(allocWt * 0.92 * 100) / 100;
                      remWt -= allocWt;
                    }
                  }
                  nextItems[idx] = r;
                });
                syncGroupDiffsAndCommit(nextItems);
              };

              const handleDeleteLine = (rowIdx: number) => {
                if (isDelivered || relatedRows.length <= 1) return;
                const nextItems = items.filter((_, i) => i !== rowIdx);
                syncGroupDiffsAndCommit(nextItems);
              };

              return (
                <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
                  <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-100 px-3 py-2 border-b border-slate-200">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[10px] font-extrabold uppercase tracking-wider text-slate-700">
                        Packing List Line Entries — Receipt #{mismatchInspect.item.receipt || 'N/A'} ({relatedRows.length}{' '}
                        {relatedRows.length === 1 ? 'line' : 'lines'})
                      </span>
                      {missingCbmRows > 0 && (
                        <span className="rounded bg-rose-100 px-1.5 py-0.5 text-[9px] font-bold text-rose-700">
                          {missingCbmRows} line(s) missing CBM
                        </span>
                      )}
                      {missingWtRows > 0 && (
                        <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[9px] font-bold text-amber-800">
                          {missingWtRows} line(s) missing Weight
                        </span>
                      )}
                    </div>
                    {!isDelivered && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        {(Number(mismatchInspect.item.loadingListCtn || 0) > 0 ||
                          Number(mismatchInspect.item.loadingListCbm || 0) > 0 ||
                          Number(mismatchInspect.item.loadingListWtKg || 0) > 0) && (
                          <button
                            type="button"
                            onClick={handleMatchTotalCtnCbmWt}
                            title="Match Total CTN, CBM & Weight across all lines to exact Loading / WH figures (Zero Diff)"
                            className="rounded-md bg-emerald-700 px-2.5 py-1 text-[10px] font-extrabold text-white shadow-xs hover:bg-emerald-800"
                          >
                            ✓ Match Total CTN, CBM &amp; Wt
                          </button>
                        )}
                        {(Number(mismatchInspect.item.loadingListCbm || 0) > 0 || Number(mismatchInspect.item.loadingListWtKg || 0) > 0) && (
                          <button
                            type="button"
                            onClick={handleAutoDistributeCbmWt}
                            title="Keep CTN as-is and split Loading / WH CBM & Weight across all lines by CTN share"
                            className="rounded-md bg-teal-600 px-2 py-1 text-[10px] font-bold text-white hover:bg-teal-700"
                          >
                            Split CBM &amp; Wt Only
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={handleAddLineForReceipt}
                          className="rounded-md bg-indigo-600 px-2 py-1 text-[10px] font-bold text-white hover:bg-indigo-700"
                        >
                          + Add Line
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="max-h-64 overflow-y-auto">
                    <table className="w-full text-[11px] tabular-nums">
                      <thead className="sticky top-0 z-10 bg-slate-50 text-[9px] font-bold uppercase text-slate-500 border-b border-slate-200">
                        <tr>
                          <th className="px-2 py-1.5 text-left w-14">Row #</th>
                          <th className="px-2 py-1.5 text-center w-14">Photo</th>
                          <th className="px-2 py-1.5 text-left">Item Description &amp; L×W×H CBM Calc</th>
                          <th className="px-2 py-1.5 text-center w-14">Unit</th>
                          <th className="px-2 py-1.5 text-right w-16">CTN</th>
                          <th className="px-2 py-1.5 text-right w-20">Total Qty</th>
                          <th className="px-2 py-1.5 text-right w-20">CBM</th>
                          <th className="px-2 py-1.5 text-right w-20">Gross (kg)</th>
                          <th className="px-2 py-1.5 text-right w-20">Net (kg)</th>
                          {!isDelivered && relatedRows.length > 1 && <th className="px-1 py-1.5 w-7"></th>}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {relatedRows.map(({ row, idx }) => {
                          const isCurrentRow = idx === mismatchInspect.rowIdx;
                          const cbmZero = Number(row.ctn || 0) > 0 && Number(row.cbm || 0) <= 0;
                          const wtZero = Number(row.ctn || 0) > 0 && Number(row.grossWtKg || 0) <= 0;
                          const rowImgs = getItemImagesList(row);
                          return (
                            <tr
                              key={idx}
                              className={isCurrentRow ? 'bg-indigo-50/70 font-semibold' : 'hover:bg-slate-50'}
                            >
                              <td className="px-2 py-1.5 align-middle whitespace-nowrap">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setActiveCell({ row: idx, col: 0 });
                                    setSelAnchor({ row: idx, col: 0 });
                                    setMismatchInspect(null);
                                  }}
                                  className="font-mono font-bold text-indigo-700 hover:underline"
                                >
                                  #{idx + 1}
                                </button>
                                {isCurrentRow && (
                                  <span className="ml-1 rounded bg-indigo-600 px-1 py-0.5 text-[8px] font-bold text-white">
                                    HERE
                                  </span>
                                )}
                              </td>
                              <td className="px-2 py-1.5 align-middle text-center">
                                {rowImgs.length > 0 ? (
                                  <button
                                    type="button"
                                    onClick={() => setPreviewImageIdx(idx)}
                                    title="View / add item photos"
                                    className="relative inline-block rounded border border-slate-300 overflow-hidden hover:border-indigo-500"
                                  >
                                    {/* eslint-disable-next-line @next/next/no-img-element */}
                                    <img src={rowImgs[0]} alt={row.description || 'Item'} className="h-8 w-8 object-cover" />
                                    {rowImgs.length > 1 && (
                                      <span className="absolute -right-0.5 -top-0.5 bg-indigo-600 text-white text-[8px] font-bold px-0.5 rounded-bl">
                                        +{rowImgs.length - 1}
                                      </span>
                                    )}
                                  </button>
                                ) : !isDelivered ? (
                                  <label className="cursor-pointer inline-block rounded border border-dashed border-indigo-300 bg-indigo-50 px-1.5 py-1 text-[9px] font-bold text-indigo-700 hover:bg-indigo-100">
                                    +Img
                                    <input
                                      type="file"
                                      accept="image/png,image/jpeg,image/webp"
                                      className="hidden"
                                      onChange={async (ev) => {
                                        const f = ev.target.files?.[0];
                                        if (!f) return;
                                        const compressed = await compressUploadedImageFile(f, 360, 0.8);
                                        if (compressed) {
                                          handleUpdateRowImages(idx, [compressed]);
                                        }
                                      }}
                                    />
                                  </label>
                                ) : (
                                  <span className="text-slate-400">—</span>
                                )}
                              </td>
                              <td className="px-2 py-1.5 align-middle text-slate-900 min-w-[200px]">
                                {!isDelivered ? (
                                  <input
                                    type="text"
                                    value={row.description || ''}
                                    placeholder="Item / Model..."
                                    onChange={(e) => handleLineEdit(idx, 'description', e.target.value)}
                                    className="w-full rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[11px] text-slate-900 focus:border-indigo-500 focus:outline-none"
                                  />
                                ) : (
                                  <span className="whitespace-normal break-words [overflow-wrap:anywhere] leading-snug">
                                    {row.description || row.originalDescription || '-'}
                                  </span>
                                )}
                                {row.cbmCalcFormula && (
                                  <div className="mt-0.5 font-mono text-[9px] text-teal-700">
                                    📐 {row.cbmCalcFormula}
                                  </div>
                                )}
                              </td>
                              <td className="px-2 py-1.5 align-middle text-center font-mono font-bold text-slate-700">
                                {row.uqc || 'PCS'}
                                {row.uqc === 'DOZ' && Number(row.qty || 0) > 0 && (
                                  <div className="text-[8px] font-normal text-indigo-600">
                                    ({(Number(row.qty) / 12).toFixed(1)} DOZ)
                                  </div>
                                )}
                              </td>
                              <td className="px-2 py-1.5 align-middle text-right">
                                {!isDelivered ? (
                                  <input
                                    type="number"
                                    min={0}
                                    value={row.ctn ?? 0}
                                    onChange={(e) => handleLineEdit(idx, 'ctn', e.target.value)}
                                    className="w-14 rounded border border-slate-200 bg-white px-1 py-0.5 text-right text-[11px] font-semibold text-slate-900 focus:border-indigo-500 focus:outline-none"
                                  />
                                ) : (
                                  <span className="font-semibold text-slate-900">{Number(row.ctn || 0)}</span>
                                )}
                              </td>
                              <td className="px-2 py-1.5 align-middle text-right">
                                {!isDelivered ? (
                                  <input
                                    type="number"
                                    min={0}
                                    value={row.qty ?? 0}
                                    onChange={(e) => handleLineEdit(idx, 'qty', e.target.value)}
                                    className="w-16 rounded border border-slate-200 bg-white px-1 py-0.5 text-right text-[11px] text-slate-700 focus:border-indigo-500 focus:outline-none"
                                  />
                                ) : (
                                  <span className="text-slate-600">{Number(row.qty || 0).toLocaleString()}</span>
                                )}
                              </td>
                              <td className={`px-2 py-1.5 align-middle text-right ${cbmZero ? 'bg-rose-50' : ''}`}>
                                {!isDelivered ? (
                                  <input
                                    type="number"
                                    min={0}
                                    step="0.001"
                                    value={row.cbm ?? 0}
                                    onChange={(e) => handleLineEdit(idx, 'cbm', e.target.value)}
                                    className={`w-16 rounded border px-1 py-0.5 text-right text-[11px] focus:border-indigo-500 focus:outline-none ${
                                      cbmZero ? 'border-rose-300 bg-white font-bold text-rose-700' : 'border-slate-200 bg-white text-slate-800'
                                    }`}
                                  />
                                ) : (
                                  <span className={cbmZero ? 'font-bold text-rose-700' : 'text-slate-800'}>
                                    {Number(row.cbm || 0).toFixed(3)}
                                  </span>
                                )}
                              </td>
                              <td className={`px-2 py-1.5 align-middle text-right ${wtZero ? 'bg-amber-50' : ''}`}>
                                {!isDelivered ? (
                                  <input
                                    type="number"
                                    min={0}
                                    step="0.1"
                                    value={row.grossWtKg ?? 0}
                                    onChange={(e) => handleLineEdit(idx, 'grossWtKg', e.target.value)}
                                    className={`w-16 rounded border px-1 py-0.5 text-right text-[11px] focus:border-indigo-500 focus:outline-none ${
                                      wtZero ? 'border-amber-300 bg-white font-bold text-amber-800' : 'border-slate-200 bg-white text-slate-800'
                                    }`}
                                  />
                                ) : (
                                  <span className={wtZero ? 'font-bold text-amber-800' : 'text-slate-800'}>
                                    {Math.round(Number(row.grossWtKg || 0))}
                                  </span>
                                )}
                              </td>
                              <td className="px-2 py-1.5 align-middle text-right">
                                {!isDelivered ? (
                                  <input
                                    type="number"
                                    min={0}
                                    step="0.1"
                                    value={row.netWtKg ?? 0}
                                    onChange={(e) => handleLineEdit(idx, 'netWtKg', e.target.value)}
                                    className="w-16 rounded border border-slate-200 bg-white px-1 py-0.5 text-right text-[11px] text-slate-600 focus:border-indigo-500 focus:outline-none"
                                  />
                                ) : (
                                  <span className="text-slate-600">{Math.round(Number(row.netWtKg || 0))}</span>
                                )}
                              </td>
                              {!isDelivered && relatedRows.length > 1 && (
                                <td className="px-1 py-1.5 align-middle text-center">
                                  <button
                                    type="button"
                                    onClick={() => handleDeleteLine(idx)}
                                    title="Remove this line"
                                    className="rounded px-1 py-0.5 text-[10px] font-bold text-slate-400 hover:bg-rose-100 hover:text-rose-700"
                                  >
                                    ×
                                  </button>
                                </td>
                              )}
                            </tr>
                          );
                        })}
                      </tbody>
                      <tfoot className="sticky bottom-0 bg-slate-100 font-bold text-slate-900 border-t-2 border-slate-300">
                        <tr>
                          <td colSpan={4} className="px-2 py-1.5 text-left uppercase text-[10px]">
                            Total ({relatedRows.length} {relatedRows.length === 1 ? 'line' : 'lines'})
                          </td>
                          <td className="px-2 py-1.5 text-right">{Math.round(sumCtn * 100) / 100}</td>
                          <td className="px-2 py-1.5 text-right">{Math.round(sumQty).toLocaleString()}</td>
                          <td className="px-2 py-1.5 text-right">{sumCbm.toFixed(3)}</td>
                          <td className="px-2 py-1.5 text-right">{Math.round(sumGross)}</td>
                          <td className="px-2 py-1.5 text-right">{Math.round(sumNet)}</td>
                          {!isDelivered && relatedRows.length > 1 && <td />}
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                </div>
              );
            })()}

            <div className="flex items-center justify-between text-[11px] text-slate-500 pt-1">
              <span>This row alone: {mismatchInspect.item.ctn} CTN · {Number(mismatchInspect.item.cbm || 0).toFixed(2)} m³ · {Math.round(Number(mismatchInspect.item.grossWtKg || 0))} kg</span>
              <button
                type="button"
                onClick={() => setMismatchInspect(null)}
                className="rounded-lg bg-slate-900 px-3 py-1 text-xs font-semibold text-white hover:bg-slate-800"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
