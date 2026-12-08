'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { FileSpreadsheet, Stamp, Layers, Truck, Sparkles, Download, Plus, Trash2, Save, LogOut, Split, RotateCcw } from 'lucide-react';
import { verifyOrRestoreAuthSession, clearMobileSession } from '@/lib/mobileBridge';
import { useRouter } from 'next/navigation';
import MlLoadingPlanPredictor from '@/components/MlLoadingPlanPredictor';

type LineItem = {
  sno: number;
  receipt?: string;
  mark: string;
  originalDescription?: string;
  description: string;
  chineseName?: string;
  material?: string;
  modelNo?: string;
  useFor?: string;
  cargoType?: string;
  splitLabel?: string;
  suggestedCustomsName?: string;
  suggestedSplitParts?: string[];
  suggestedSubItems?: any[];
  hsnCode: string;
  uqc: string;
  ctn: number;
  qtyPerCtn?: number;
  qty: number;
  netWtKg: number;
  grossWtKg: number;
  cbm: number;
  unitPriceUsd: number;
  bisRNumber: string;
  imageDataUrl?: string;
  costTagDetails?: any;
  partyProfileDetails?: any;
};

export default function ClearanceDashboardPage() {
  const router = useRouter();
  const [authReady, setAuthReady] = useState(false);
  const [userName, setUserName] = useState('');
  const [userRole, setUserRole] = useState('');
  const [activeTab, setActiveTab] = useState<'docs' | 'loading' | 'ml'>('docs');

  // Presets & Containers
  const [presets, setPresets] = useState<any[]>([]);
  const [shipperOptions, setShipperOptions] = useState<any[]>([]);
  const [consigneeOptions, setConsigneeOptions] = useState<any[]>([]);
  const [savedTemplates, setSavedTemplates] = useState<any[]>([]);
  const [recentContainers, setRecentContainers] = useState<any[]>([]);
  const [selectedContainer, setSelectedContainer] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [loadingSource, setLoadingSource] = useState(false);
  const [unstructuredFiles, setUnstructuredFiles] = useState<File[]>([]);
  const [unstructuredText, setUnstructuredText] = useState('');
  const [processingUnstructured, setProcessingUnstructured] = useState(false);

  // Format & Party Header
  const [formatId, setFormatId] = useState<'STANDARD_3SHEET_PL_CI' | 'COMPACT_SINGLE_SHEET' | 'MULTI_MARKA_CUSTOMS_SPLIT'>('STANDARD_3SHEET_PL_CI');
  const [templateKey, setTemplateKey] = useState('PRECISE_INFINITY_3SHEET');
  const [invoiceNo, setInvoiceNo] = useState(`USI${new Date().toISOString().slice(2, 10).replace(/-/g, '')}`);
  const [invoiceDate, setInvoiceDate] = useState(new Date().toISOString().slice(0, 10));
  const [containerNo, setContainerNo] = useState('');
  const [blNo, setBlNo] = useState('');
  const [vessel, setVessel] = useState('');
  const [exporterText, setExporterText] = useState('');
  const [consigneeText, setConsigneeText] = useState('');
  const [portOfDischarge, setPortOfDischarge] = useState('MUNDRA, INDIA');
  const [finalDestination, setFinalDestination] = useState('KATHUWAS, RJ (CIF)');
  const [paymentTerms, setPaymentTerms] = useState('AT SIGHT');
  const [preCarriageBy, setPreCarriageBy] = useState('BY SEA');
  const [currencyLabel, setCurrencyLabel] = useState('IN $ (USD)');
  const [exchangeRate, setExchangeRate] = useState(95.9);

  // Auto-Stamp & Receipt Mapping config
  const [autoStamp, setAutoStamp] = useState(true);
  const [includeReceiptMappingSheet, setIncludeReceiptMappingSheet] = useState(true);
  const [stampTitle, setStampTitle] = useState('PRECISE SOLUTIONS (HK) LIMITED');
  const [stampSubtitle, setStampSubtitle] = useState('AUTHORIZED CHOP & SIGNATURE');
  const [stampColorHex, setStampColorHex] = useState('#C81E1E');

  // Items
  const [items, setItems] = useState<LineItem[]>([
    {
      sno: 1,
      mark: 'S2A-EBC',
      originalDescription: 'LED OFFICE LIGHT R-41256226',
      description: 'LED OFFICE LIGHT R-41256226',
      hsnCode: '94054290',
      uqc: 'PCS',
      ctn: 45,
      qty: 900,
      netWtKg: 512,
      grossWtKg: 580,
      cbm: 3.2,
      unitPriceUsd: 0.85,
      bisRNumber: 'R-41256226',
    },
  ]);

  const [generating, setGenerating] = useState(false);
  const [savingTpl, setSavingTpl] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');

  // ML Loading Plan & Cost Estimator state
  const [mlGroup, setMlGroup] = useState<'ALL' | 'YIWU_GROUP' | 'GUANGZHOU_GROUP'>('ALL');
  const [mlContainersCount, setMlContainersCount] = useState<number>(2);
  const [mlPlanBusy, setMlPlanBusy] = useState(false);
  const [mlPlans, setMlPlans] = useState<any[]>([]);
  const [customsPredBusy, setCustomsPredBusy] = useState(false);
  const [customsPredRes, setCustomsPredRes] = useState<any>(null);

  useEffect(() => {
    verifyOrRestoreAuthSession().then((sess) => {
      if (!sess.authenticated || !['clearance_user', 'developer', 'admin'].includes(sess.role || '')) {
        router.replace('/clearance/login');
        return;
      }
      setUserName(sess.name || sess.username || 'Clearance User');
      setUserRole(sess.role || 'clearance_user');
      setAuthReady(true);
      loadWorkspaceData();
    });
  }, [router]);

  async function loadWorkspaceData() {
    try {
      const res = await fetch('/api/clearance');
      const data = await res.json();
      if (data.success) {
        const allP = [...(data.savedTemplates || []), ...(data.builtinPresets || [])];
        setPresets(data.builtinPresets || []);
        setShipperOptions(data.shipperOptions || []);
        setConsigneeOptions(data.consigneeOptions || []);
        setSavedTemplates(data.savedTemplates || []);
        setRecentContainers(data.recentContainers || []);
        if (allP.length > 0) applyPreset(allP[0]);
      }
    } catch (e) {
      console.error(e);
    }
  }

  function applyPreset(p: any) {
    if (!p) return;
    setTemplateKey(p.templateKey || 'CUSTOM_TPL');
    if (p.formatId) setFormatId(p.formatId);
    setExporterText(p.exporterText || '');
    setConsigneeText(p.consigneeText || '');
    setPortOfDischarge(p.portOfDischarge || 'MUNDRA, INDIA');
    setFinalDestination(p.finalDestination || 'KATHUWAS, RJ (CIF)');
    setPaymentTerms(p.paymentTerms || 'AT SIGHT');
    setPreCarriageBy(p.preCarriageBy || 'BY SEA');
    setCurrencyLabel(p.currencyLabel || 'IN $ (USD)');
    setStampTitle(p.stampTitle || 'AUTHORIZED EXPORT STAMP');
    setStampSubtitle(p.stampSubtitle || 'SIGNED & SEALED');
    if (p.stampColorHex) setStampColorHex(p.stampColorHex);
  }

  async function handleLoadContainer(cName: string) {
    if (!cName) return;
    setSelectedContainer(cName);
    setLoadingSource(true);
    setStatusMsg('');
    try {
      const res = await fetch(`/api/clearance?container=${encodeURIComponent(cName)}`);
      const data = await res.json();
      if (data.success) {
        const c = data.container || {};
        setContainerNo(c.containerNumber || c.container || cName);
        setBlNo(c.blNumber || '');
        setVessel(c.vesselName || '');
        setInvoiceNo(`${String(c.container || cName).replace(/[^A-Z0-9]/gi, '')}`);
        if (Array.isArray(data.items) && data.items.length > 0) {
          setItems(data.items);
        }
        setStatusMsg(`Loaded ${data.items?.length || 0} item(s) from ${cName} with ML Cost & Party Tags.`);
      }
    } finally {
      setLoadingSource(false);
    }
  }

  async function handleSearchReceipts() {
    if (!searchQuery.trim()) return;
    setLoadingSource(true);
    try {
      const res = await fetch(`/api/clearance?search=${encodeURIComponent(searchQuery.trim())}`);
      const data = await res.json();
      if (data.success && Array.isArray(data.items)) {
        setItems(data.items);
        setStatusMsg(`Loaded ${data.items.length} warehouse receipt item(s) matching "${searchQuery}".`);
      }
    } finally {
      setLoadingSource(false);
    }
  }

  async function handleSaveTemplate() {
    setSavingTpl(true);
    try {
      const res = await fetch('/api/clearance', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'save_template',
          templateKey,
          label: `${stampTitle} (${formatId})`,
          formatId,
          exporterText,
          consigneeText,
          portOfDischarge,
          finalDestination,
          paymentTerms,
          preCarriageBy,
          currencyLabel,
          stampTitle,
          stampSubtitle,
          stampColorHex,
        }),
      });
      const data = await res.json();
      if (data.success) {
        setStatusMsg('Saved reusable Shipper/Buyer format preset to MongoDB.');
        loadWorkspaceData();
      }
    } finally {
      setSavingTpl(false);
    }
  }

  async function downloadSingleXlsx(withImages: boolean) {
    const res = await fetch('/api/clearance', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'generate_xlsx',
        formatId,
        invoiceNo,
        invoiceDate,
        containerNo,
        blNo,
        vessel,
        exporterText,
        consigneeText,
        portOfDischarge,
        finalDestination,
        paymentTerms,
        preCarriageBy,
        currencyLabel,
        exchangeRate,
        autoStamp,
        withImages,
        includeReceiptMappingSheet,
        stampTitle,
        stampSubtitle,
        stampColorHex,
        items,
      }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || 'Failed to generate Excel');
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `PL_CI_${invoiceNo}_${withImages ? 'WITH_IMAGE' : 'NORMAL'}.xlsx`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function handleGenerateXlsx(mode: 'normal' | 'with_image' | 'both' = 'normal') {
    setGenerating(true);
    setStatusMsg('');
    try {
      if (mode === 'both') {
        await downloadSingleXlsx(false);
        await downloadSingleXlsx(true);
        setStatusMsg(`Generated & downloaded BOTH Normal + With-Image Packing Lists & Invoices (${items.length} items).`);
      } else {
        const useImg = mode === 'with_image';
        await downloadSingleXlsx(useImg);
        setStatusMsg(`Generated & downloaded ${useImg ? 'With-Image' : 'Normal'} Auto-Stamped PL & CI (${items.length} items).`);
      }
    } catch (e: any) {
      setStatusMsg(`Error: ${e.message}`);
    } finally {
      setGenerating(false);
    }
  }

  async function handleProcessUnstructuredData(replaceExisting = false) {
    if (unstructuredFiles.length === 0 && !unstructuredText.trim()) {
      setStatusMsg('Upload supplier Excel (.xlsx/.xlsm/.xls), PDF, Images, CSV, or paste raw text first.');
      return;
    }
    setProcessingUnstructured(true);
    setStatusMsg('');
    try {
      const fd = new FormData();
      fd.append('action', 'process_unstructured');
      fd.append('containerNo', containerNo || selectedContainer || '');
      fd.append('pastedText', unstructuredText);
      for (const f of unstructuredFiles) {
        fd.append('files', f);
      }
      const res = await fetch('/api/clearance', { method: 'POST', body: fd });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to process unstructured supplier files');
      const incoming: LineItem[] = (data.items || []).map((it: any, idx: number) => ({
        ...it,
        sno: idx + 1,
      }));
      if (incoming.length === 0) {
        setStatusMsg('No structured rows detected in upload — try selecting exact Excel/CSV/Text or add rows below.');
      } else {
        setItems((prev) => {
          const base = replaceExisting ? [] : prev;
          return [...base, ...incoming].map((row, idx) => ({ ...row, sno: idx + 1 }));
        });
        setStatusMsg(
          `Processed ${incoming.length} items (${(data.formatsDetected || []).join(', ')}) • Embedded Excel Images: ${data.extractedExcelImagesCount || 0} • Uploaded Photos: ${data.uploadedPhotosCount || 0} • AI Translated: ${data.aiTranslatedCount || 0} (Zero Blocking — Clearance Ready).`
        );
        setUnstructuredFiles([]);
        setUnstructuredText('');
      }
    } catch (e: any) {
      setStatusMsg(`Unstructured Parse Error: ${e.message}`);
    } finally {
      setProcessingUnstructured(false);
    }
  }

  function handleExpandGroupsFromMl() {
    setItems((prev) => {
      const expanded: LineItem[] = [];
      let expandCount = 0;
      for (const it of prev) {
        const subs = Array.isArray(it.suggestedSubItems) ? it.suggestedSubItems : [];
        if (subs.length >= 2) {
          expandCount++;
          const parts = subs.slice(0, Math.min(6, subs.length));
          const lockedOrig = it.originalDescription || it.description;
          let remCtn = Math.max(1, Number(it.ctn || 1));
          let remQty = Math.max(1, Number(it.qty || 1));
          let remNw = Number(it.netWtKg || 0);
          let remGw = Number(it.grossWtKg || 0);
          let remCbm = Number(it.cbm || 0);
          parts.forEach((sub: any, pIdx: number) => {
            const isLast = pIdx === parts.length - 1;
            const ctnP = isLast ? remCtn : Math.max(1, Math.floor(Number(it.ctn || 1) / parts.length));
            const ratio = Number(it.ctn || 1) > 0 ? ctnP / Number(it.ctn || 1) : 1 / parts.length;
            const qtyP = isLast ? remQty : Math.max(1, Math.round(Number(it.qty || 1) * ratio));
            const nwP = isLast ? Number(remNw.toFixed(2)) : Number((Number(it.netWtKg || 0) * ratio).toFixed(2));
            const gwP = isLast ? Number(remGw.toFixed(2)) : Number((Number(it.grossWtKg || 0) * ratio).toFixed(2));
            const cbmP = isLast ? Number(remCbm.toFixed(3)) : Number((Number(it.cbm || 0) * ratio).toFixed(3));
            remCtn = Math.max(0, remCtn - ctnP);
            remQty = Math.max(0, remQty - qtyP);
            remNw = Math.max(0, remNw - nwP);
            remGw = Math.max(0, remGw - gwP);
            remCbm = Math.max(0, remCbm - cbmP);
            expanded.push({
              ...it,
              originalDescription: lockedOrig,
              description: sub.englishName || it.description,
              chineseName: sub.chineseName || it.chineseName,
              material: sub.material || it.material,
              modelNo: sub.modelNo || it.modelNo,
              useFor: sub.useFor || it.useFor,
              uqc: sub.unit || it.uqc,
              unitPriceUsd: sub.unitPriceUsd > 0 ? Number(sub.unitPriceUsd) : it.unitPriceUsd,
              qtyPerCtn: sub.qtyPerCtn || it.qtyPerCtn,
              splitLabel: `ML Expand ${pIdx + 1}/${parts.length}`,
              ctn: ctnP,
              qty: qtyP,
              netWtKg: Math.max(0, nwP),
              grossWtKg: Math.max(0, gwP),
              cbm: Math.max(0, cbmP),
            });
          });
        } else {
          expanded.push(it);
        }
      }
      setStatusMsg(
        expandCount > 0
          ? `Expanded ${expandCount} short Loading List item(s) into ${expanded.length} detailed Packing List rows (Original Receipt Names kept locked).`
          : 'No multi-subitem pattern found for current rows; use 2×/3× Split on any row to divide manually.'
      );
      return expanded.map((x, idx) => ({ ...x, sno: idx + 1 }));
    });
  }

  function handleSplitLineItem(idx: number, partsCount = 2) {
    setItems((prev) => {
      const src = prev[idx];
      if (!src || partsCount < 2) return prev;
      const lockedOriginal = src.originalDescription || src.description;
      const totalCtn = Math.max(1, Number(src.ctn || 1));
      const totalQty = Math.max(1, Number(src.qty || 1));
      const totalNet = Number(src.netWtKg || 0);
      const totalGross = Number(src.grossWtKg || 0);
      const totalCbm = Number(src.cbm || 0);
      const mlParts = Array.isArray(src.suggestedSplitParts) ? src.suggestedSplitParts : [];

      const children: LineItem[] = [];
      let remCtn = totalCtn;
      let remQty = totalQty;
      let remNet = totalNet;
      let remGross = totalGross;
      let remCbm = totalCbm;

      for (let p = 0; p < partsCount; p++) {
        const isLast = p === partsCount - 1;
        const ctnPart = isLast ? remCtn : Math.max(0, Math.floor(totalCtn / partsCount));
        const ratio = totalCtn > 0 ? ctnPart / totalCtn : 1 / partsCount;
        const qtyPart = isLast ? remQty : Math.max(0, Math.round(totalQty * ratio));
        const netPart = isLast ? Number(remNet.toFixed(2)) : Number((totalNet * ratio).toFixed(2));
        const grossPart = isLast ? Number(remGross.toFixed(2)) : Number((totalGross * ratio).toFixed(2));
        const cbmPart = isLast ? Number(remCbm.toFixed(3)) : Number((totalCbm * ratio).toFixed(3));
        remCtn -= ctnPart;
        remQty -= qtyPart;
        remNet -= netPart;
        remGross -= grossPart;
        remCbm -= cbmPart;

        const suggestedNm = mlParts[p] || (p === 0 ? src.description : `${src.description} (PART ${p + 1})`);
        children.push({
          ...src,
          originalDescription: lockedOriginal,
          description: suggestedNm,
          splitLabel: `Split ${p + 1}/${partsCount}`,
          ctn: ctnPart,
          qty: qtyPart,
          netWtKg: Math.max(0, netPart),
          grossWtKg: Math.max(0, grossPart),
          cbm: Math.max(0, cbmPart),
        });
      }

      const next = [...prev.slice(0, idx), ...children, ...prev.slice(idx + 1)].map((r, i) => ({
        ...r,
        sno: i + 1,
      }));
      return next;
    });
    setStatusMsg(`Split item #${idx + 1} into ${partsCount} Packing List / Invoice lines while keeping Original Receipt Name locked.`);
  }

  async function handleRunCustomsMl() {
    setCustomsPredBusy(true);
    try {
      const payload = {
        items: items.map((it) => ({
          item_name: it.description,
          original_item_name: it.originalDescription || it.description,
          ctn: it.ctn,
          qty: it.qty,
          cbm: it.cbm,
          gross_wt: it.grossWtKg,
          net_wt: it.netWtKg,
          clearance_rate: it.unitPriceUsd,
          uqc: it.uqc,
        })),
        exchange_rate: exchangeRate,
      };
      const res = await fetch('/api/customs-ml/predict', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      setCustomsPredRes(data);
      if (data.ok && Array.isArray(data.items)) {
        setItems((prev) =>
          prev.map((it, idx) => ({
            ...it,
            originalDescription: it.originalDescription || it.description,
            suggestedCustomsName: data.items[idx]?.suggested_customs_name || it.suggestedCustomsName,
            suggestedSplitParts: data.items[idx]?.suggested_split_parts || it.suggestedSplitParts,
            hsnCode: data.items[idx]?.predicted_hsn || it.hsnCode,
            uqc: data.items[idx]?.uqc || it.uqc,
            bisRNumber: data.items[idx]?.compliance?.suggested_r_number || it.bisRNumber,
          }))
        );
        setStatusMsg('ML auto-filled 8-digit HSN codes, UQC, BIS R-numbers, Customs Name suggestions & duty calculation!');
      }
    } finally {
      setCustomsPredBusy(false);
    }
  }

  async function handleGenerateLoadingPlan() {
    setMlPlanBusy(true);
    try {
      const res = await fetch('/api/ml/loading-plan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'predict',
          warehouseGroup: mlGroup,
          bestLoadingPlanAutopilot: true,
          containersPerGroup: mlContainersCount,
        }),
      });
      const data = await res.json();
      if (data.success && Array.isArray(data.plans)) {
        setMlPlans(data.plans);
      } else {
        setStatusMsg(data.error || 'Loading plan generation note');
      }
    } finally {
      setMlPlanBusy(false);
    }
  }

  if (!authReady) {
    return <div className="min-h-screen bg-slate-950 text-slate-300 flex items-center justify-center">Checking Clearance User session...</div>;
  }

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 p-4 md:p-6">
      <div className="max-w-7xl mx-auto space-y-5">
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-4">
          <div>
            <h1 className="text-2xl font-bold text-white flex items-center gap-2">
              <FileSpreadsheet className="w-6 h-6 text-cyan-400" />
              <span>Clearance Desk — Auto PL/CI, Stamping &amp; ML Loading Studio</span>
            </h1>
            <p className="text-xs text-slate-400 mt-0.5">
              Signed in as <strong className="text-cyan-300">{userName}</strong> · Pre-filled Shipper/Consignee Presets, Switchable Excel Formats &amp; Automated Seal Stamping
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {userRole === 'developer' && (
              <>
                <Link href="/admin/visitors" className="px-3 py-1.5 rounded-lg bg-cyan-950/70 border border-cyan-700/60 hover:bg-cyan-900 text-cyan-200 text-xs font-medium">
                  Developer Console
                </Link>
                <Link href="/admin" className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-medium">
                  Admin Panel
                </Link>
                <Link href="/sales" className="px-3 py-1.5 rounded-lg bg-purple-950/70 border border-purple-700/60 hover:bg-purple-900 text-purple-200 text-xs font-medium">
                  Sales
                </Link>
                <Link href="/operations" className="px-3 py-1.5 rounded-lg bg-orange-950/70 border border-orange-700/60 hover:bg-orange-900 text-orange-200 text-xs font-medium">
                  Operations
                </Link>
              </>
            )}
            <Link href="/customs-ml" className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-medium">
              ZIP Upload &amp; Full ML Lab
            </Link>
            <button
              type="button"
              onClick={async () => {
                await clearMobileSession();
                await fetch('/api/auth/logout', { method: 'POST' }).catch(() => null);
                router.push('/clearance/login?logged_out=true');
              }}
              className="px-3 py-1.5 rounded-lg bg-rose-600/20 border border-rose-500/40 text-rose-300 hover:bg-rose-600/30 text-xs font-medium flex items-center gap-1"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Logout</span>
            </button>
          </div>
        </header>

        {/* Workspace Tabs */}
        <div className="flex flex-wrap gap-2">
          <button
            onClick={() => setActiveTab('docs')}
            className={`px-4 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 ${
              activeTab === 'docs' ? 'bg-cyan-600 text-white' : 'bg-slate-900 border border-slate-800 text-slate-300'
            }`}
          >
            <Stamp className="w-4 h-4" />
            <span>1. Packing List, Commercial Invoice &amp; Auto-Stamp</span>
          </button>
          <button
            onClick={() => setActiveTab('loading')}
            className={`px-4 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 ${
              activeTab === 'loading' ? 'bg-cyan-600 text-white' : 'bg-slate-900 border border-slate-800 text-slate-300'
            }`}
          >
            <Truck className="w-4 h-4" />
            <span>2. ML Loading List Generator</span>
          </button>
          <button
            onClick={() => setActiveTab('ml')}
            className={`px-4 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 ${
              activeTab === 'ml' ? 'bg-cyan-600 text-white' : 'bg-slate-900 border border-slate-800 text-slate-300'
            }`}
          >
            <Sparkles className="w-4 h-4" />
            <span>3. Customs ML HSN, Duty &amp; Risk Audit</span>
          </button>
        </div>

        {statusMsg && (
          <div className="p-3 rounded-xl bg-cyan-950/60 border border-cyan-700/60 text-xs text-cyan-200">
            {statusMsg}
          </div>
        )}

        {activeTab === 'docs' && (
          <div className="space-y-4">
            {/* Source Loader + Format Switcher */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 bg-slate-900 border border-slate-800 rounded-2xl p-4">
              <div>
                <label className="block text-[11px] font-semibold text-slate-400 mb-1">Load From Container</label>
                <div className="flex gap-2">
                  <select
                    value={selectedContainer}
                    onChange={(e) => handleLoadContainer(e.target.value)}
                    className="flex-1 bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-2 text-xs text-white"
                  >
                    <option value="">Select Container...</option>
                    {recentContainers.map((c) => (
                      <option key={c.container} value={c.container}>
                        {c.container} ({c.shipmentCount || 0} items · {c.blNumber || 'No BL'})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-400 mb-1">Or Search Receipt / Marka</label>
                <div className="flex gap-2">
                  <input
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Receipt no. or Marka..."
                    className="flex-1 bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-2 text-xs text-white"
                  />
                  <button
                    onClick={handleSearchReceipts}
                    disabled={loadingSource}
                    className="px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-semibold"
                  >
                    Search
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-400 mb-1">Switch Party / Document Template</label>
                <select
                  value={templateKey}
                  onChange={(e) => {
                    const all = [...savedTemplates, ...presets];
                    const found = all.find((x) => x.templateKey === e.target.value);
                    if (found) applyPreset(found);
                  }}
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-2 text-xs text-cyan-300 font-medium"
                >
                  {[...savedTemplates, ...presets].map((p, idx) => (
                    <option key={`${p.templateKey}_${idx}`} value={p.templateKey}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Step 2: Post-Loading Unstructured Supplier Data + Images Upload (ZERO Blocking) */}
            <div className="bg-slate-900 border border-emerald-700/50 rounded-2xl p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-bold text-emerald-300 flex items-center gap-2">
                    <Sparkles className="w-4 h-4" />
                    <span>Step 2 Clearance Studio: Upload Unstructured Supplier Data &amp; Embedded Excel / Product Photos</span>
                  </h2>
                  <p className="text-[11px] text-slate-400">
                    Supports <strong className="text-slate-200">.xlsx / .xlsm (WPS DISPIMG &amp; floating Excel photos)</strong>, <strong className="text-slate-200">.xls / .xlsb / .csv</strong>, <strong className="text-slate-200">.pdf</strong>, <strong className="text-slate-200">.jpg / .png / .webp</strong> &amp; raw WeChat/WhatsApp text — auto-translates, extracts embedded images &amp; maps HSN/BIS with <strong>zero blocking</strong>.
                  </p>
                </div>
                <div className="flex items-center gap-2 text-xs">
                  <span className="text-slate-400">Container #:</span>
                  <input
                    value={containerNo}
                    onChange={(e) => setContainerNo(e.target.value)}
                    placeholder="e.g. CMAU7817342 / USI-350"
                    className="w-48 bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1 text-xs font-mono text-cyan-300"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-stretch">
                <label className="lg:col-span-5 flex flex-col justify-center items-center border-2 border-dashed border-slate-700 hover:border-emerald-500 rounded-xl p-3 cursor-pointer bg-slate-950/70 transition text-center">
                  <span className="text-xs font-semibold text-white">
                    {unstructuredFiles.length > 0
                      ? `${unstructuredFiles.length} file(s) ready: ${unstructuredFiles.map((f) => f.name).join(', ').slice(0, 80)}`
                      : 'Click or Drop Excel (.xlsx/.xlsm/.xls), PDF, CSV & Product Images'}
                  </span>
                  <span className="text-[10px] text-slate-400 mt-1">
                    Extracts both WPS DISPIMG() &amp; floating drawing images row-by-row automatically
                  </span>
                  <input
                    type="file"
                    multiple
                    accept=".xlsx,.xlsm,.xls,.xlsb,.csv,.pdf,.txt,.json,.png,.jpg,.jpeg,.webp"
                    className="hidden"
                    onChange={(e) => setUnstructuredFiles(Array.from(e.target.files || []))}
                  />
                </label>

                <div className="lg:col-span-5">
                  <textarea
                    rows={3}
                    value={unstructuredText}
                    onChange={(e) => setUnstructuredText(e.target.value)}
                    placeholder="Or paste messy WhatsApp / WeChat / Supplier PL lines (English or Chinese)..."
                    className="w-full h-full bg-slate-950 border border-slate-700 rounded-xl p-2.5 text-xs text-white placeholder:text-slate-500"
                  />
                </div>

                <div className="lg:col-span-2 flex flex-col gap-1.5 justify-center">
                  <button
                    type="button"
                    disabled={processingUnstructured}
                    onClick={() => handleProcessUnstructuredData(false)}
                    className="w-full py-2 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-xs font-bold text-white"
                  >
                    {processingUnstructured ? 'Processing...' : '+ Append to PL/CI'}
                  </button>
                  <button
                    type="button"
                    disabled={processingUnstructured}
                    onClick={() => handleProcessUnstructuredData(true)}
                    className="w-full py-1.5 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-[11px] font-semibold text-cyan-300 border border-slate-700"
                  >
                    Replace &amp; Auto-Fill
                  </button>
                </div>
              </div>
            </div>

            {/* Excel Layout Selector + Seller/Consignee Pre-filled Header */}
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <Layers className="w-4 h-4 text-cyan-400" />
                  <span className="text-sm font-semibold text-white">Adaptable Output Format &amp; Automated Stamping</span>
                </div>
                <div className="flex flex-wrap gap-2">
                  {(['STANDARD_3SHEET_PL_CI', 'COMPACT_SINGLE_SHEET', 'MULTI_MARKA_CUSTOMS_SPLIT'] as const).map((fid) => (
                    <button
                      key={fid}
                      type="button"
                      onClick={() => setFormatId(fid)}
                      className={`px-3 py-1.5 rounded-lg text-[11px] font-semibold border ${
                        formatId === fid ? 'bg-indigo-600 border-indigo-400 text-white' : 'bg-slate-950 border-slate-700 text-slate-300'
                      }`}
                    >
                      {fid === 'STANDARD_3SHEET_PL_CI'
                        ? 'Format A: Standard 3-Sheet (PL + CI)'
                        : fid === 'COMPACT_SINGLE_SHEET'
                        ? 'Format B: Compact Single Sheet'
                        : 'Format C: Multi-Marka Split Sheet'}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <label className="text-[11px] text-slate-400">Shipper / Seller / Exporter ({shipperOptions.length} options learned)</label>
                    {shipperOptions.length > 0 && (
                      <select
                        value=""
                        onChange={(e) => {
                          const hit = shipperOptions.find((s) => s.id === e.target.value);
                          if (hit) {
                            setExporterText(hit.text);
                            setStampTitle(hit.name);
                          }
                        }}
                        className="bg-slate-950 border border-slate-700 rounded px-2 py-0.5 text-[11px] text-cyan-300 max-w-[240px]"
                      >
                        <option value="">Select Shipper...</option>
                        {shipperOptions.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                  <textarea
                    rows={3}
                    value={exporterText}
                    onChange={(e) => setExporterText(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-700 rounded-xl p-2.5 text-xs text-white"
                  />
                </div>
                <div>
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <label className="text-[11px] text-slate-400">Purchaser / Consignee / Buyer ({consigneeOptions.length} options learned)</label>
                    {consigneeOptions.length > 0 && (
                      <select
                        value=""
                        onChange={(e) => {
                          const hit = consigneeOptions.find((c) => c.id === e.target.value);
                          if (hit) setConsigneeText(hit.text);
                        }}
                        className="bg-slate-950 border border-slate-700 rounded px-2 py-0.5 text-[11px] text-emerald-300 max-w-[240px]"
                      >
                        <option value="">Select Consignee...</option>
                        {consigneeOptions.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                  <textarea
                    rows={3}
                    value={consigneeText}
                    onChange={(e) => setConsigneeText(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-700 rounded-xl p-2.5 text-xs text-white"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 md:grid-cols-6 gap-3 text-xs">
                <div>
                  <label className="text-[11px] text-slate-400">Invoice No</label>
                  <input value={invoiceNo} onChange={(e) => setInvoiceNo(e.target.value)} className="w-full mt-1 bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5" />
                </div>
                <div>
                  <label className="text-[11px] text-slate-400">Date</label>
                  <input value={invoiceDate} onChange={(e) => setInvoiceDate(e.target.value)} className="w-full mt-1 bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5" />
                </div>
                <div>
                  <label className="text-[11px] text-slate-400">Container No</label>
                  <input value={containerNo} onChange={(e) => setContainerNo(e.target.value)} className="w-full mt-1 bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5" />
                </div>
                <div>
                  <label className="text-[11px] text-slate-400">BL No</label>
                  <input value={blNo} onChange={(e) => setBlNo(e.target.value)} className="w-full mt-1 bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5" />
                </div>
                <div>
                  <label className="text-[11px] text-slate-400">Port of Discharge</label>
                  <input value={portOfDischarge} onChange={(e) => setPortOfDischarge(e.target.value)} className="w-full mt-1 bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5" />
                </div>
                <div>
                  <label className="text-[11px] text-slate-400">Final Destination</label>
                  <input value={finalDestination} onChange={(e) => setFinalDestination(e.target.value)} className="w-full mt-1 bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5" />
                </div>
              </div>

              {/* Automated Stamp Bar */}
              <div className="flex flex-wrap items-center gap-3 p-3 rounded-xl bg-slate-950 border border-slate-800 text-xs">
                <label className="flex items-center gap-2 font-semibold text-emerald-300">
                  <input type="checkbox" checked={autoStamp} onChange={(e) => setAutoStamp(e.target.checked)} />
                  <span>Auto-Embed Company Stamp / Seal in Excel</span>
                </label>
                <label className="flex items-center gap-2 font-semibold text-cyan-300" title="Includes Receipt No. + Locked Original Name vs Customs Declared Name mapping tab">
                  <input
                    type="checkbox"
                    checked={includeReceiptMappingSheet}
                    onChange={(e) => setIncludeReceiptMappingSheet(e.target.checked)}
                  />
                  <span>Include Receipt &amp; Original Name Mapping Tab</span>
                </label>
                <input
                  value={stampTitle}
                  onChange={(e) => setStampTitle(e.target.value)}
                  placeholder="Stamp Title (Company)"
                  className="bg-slate-900 border border-slate-700 rounded px-2.5 py-1 flex-1 min-w-[180px]"
                />
                <input
                  value={stampSubtitle}
                  onChange={(e) => setStampSubtitle(e.target.value)}
                  placeholder="Stamp Subtitle"
                  className="bg-slate-900 border border-slate-700 rounded px-2.5 py-1 flex-1 min-w-[160px]"
                />
                <select value={stampColorHex} onChange={(e) => setStampColorHex(e.target.value)} className="bg-slate-900 border border-slate-700 rounded px-2 py-1">
                  <option value="#C81E1E">Red Seal</option>
                  <option value="#1E3A8A">Blue Seal</option>
                  <option value="#0F766E">Teal Seal</option>
                </select>
                <button
                  type="button"
                  onClick={handleSaveTemplate}
                  disabled={savingTpl}
                  className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 font-semibold flex items-center gap-1"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>{savingTpl ? 'Saving...' : 'Save Preset'}</span>
                </button>
              </div>
            </div>

            {/* Line Items Editor + Action Bar */}
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-white">Line Items ({items.length})</h2>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      setItems((prev) => [
                        ...prev,
                        {
                          sno: prev.length + 1,
                          mark: '',
                          originalDescription: '',
                          description: '',
                          hsnCode: '',
                          uqc: 'PCS',
                          ctn: 10,
                          qty: 100,
                          netWtKg: 150,
                          grossWtKg: 165,
                          cbm: 1.0,
                          unitPriceUsd: 1.0,
                          bisRNumber: '',
                        },
                      ])
                    }
                    className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-semibold flex items-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add Row</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleExpandGroupsFromMl}
                    className="px-3 py-1.5 rounded-lg bg-amber-600/20 border border-amber-500/40 text-amber-300 hover:bg-amber-600/35 text-xs font-semibold flex items-center gap-1"
                    title="Expands short loading-list group names into detailed multi-line Customs Packing List items using learned rules"
                  >
                    <Split className="w-3.5 h-3.5" />
                    <span>ML Expand Group ➔ Multi-Line</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleRunCustomsMl}
                    disabled={customsPredBusy}
                    className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold flex items-center gap-1"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>{customsPredBusy ? 'Running ML...' : 'Auto-Predict HSN / $ / BIS (ML)'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleGenerateXlsx('normal')}
                    disabled={generating}
                    className="px-3 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-600 text-xs font-bold text-white flex items-center gap-1"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>{generating ? '...' : 'Normal PL & CI'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleGenerateXlsx('with_image')}
                    disabled={generating}
                    className="px-3 py-1.5 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-xs font-bold text-white flex items-center gap-1"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>With-Image PL & CI</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleGenerateXlsx('both')}
                    disabled={generating}
                    className="px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-xs font-black text-slate-950 flex items-center gap-1"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Download Both (.xlsx)</span>
                  </button>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="text-slate-400 border-b border-slate-800">
                    <tr>
                      <th className="py-2 pr-2"># / Receipt</th>
                      <th className="py-2 pr-2">Mark / Party Profile</th>
                      <th className="py-2 pr-2">Customs PL/CI Name &amp; Locked Original Receipt Name</th>
                      <th className="py-2 pr-2">HSN</th>
                      <th className="py-2 pr-2">UQC</th>
                      <th className="py-2 pr-2">CTN</th>
                      <th className="py-2 pr-2">Qty</th>
                      <th className="py-2 pr-2">Net Wt</th>
                      <th className="py-2 pr-2">Gross Wt</th>
                      <th className="py-2 pr-2">CBM</th>
                      <th className="py-2 pr-2">Rate $</th>
                      <th className="py-2 pr-2">BIS R-No</th>
                      <th className="py-2">Split / Del</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80">
                    {items.map((it, idx) => (
                      <tr key={idx} className="align-top">
                        <td className="py-1.5 pr-2 text-slate-400">
                          <div>{idx + 1}</div>
                          {it.receipt && (
                            <div className="text-[10px] font-mono text-cyan-400 mt-0.5">#{it.receipt}</div>
                          )}
                          {it.splitLabel && (
                            <span className="inline-block mt-0.5 px-1 py-0.5 rounded bg-amber-900/60 text-amber-300 text-[9px] font-bold">
                              {it.splitLabel}
                            </span>
                          )}
                        </td>
                        <td className="py-1.5 pr-2">
                          <input
                            value={it.mark}
                            onChange={(e) => setItems((p) => p.map((x, i) => (i === idx ? { ...x, mark: e.target.value } : x)))}
                            className="w-24 bg-slate-950 border border-slate-800 rounded px-1.5 py-1"
                          />
                          {it.partyProfileDetails && (
                            <div className="text-[10px] text-purple-300 mt-0.5">
                              {it.partyProfileDetails.tier} ({it.partyProfileDetails.totalReceipts}x)
                            </div>
                          )}
                        </td>
                        <td className="py-1.5 pr-2 min-w-[230px]">
                          <input
                            value={it.description}
                            onChange={(e) =>
                              setItems((p) =>
                                p.map((x, i) =>
                                  i === idx
                                    ? {
                                        ...x,
                                        originalDescription: x.originalDescription || x.description,
                                        description: e.target.value,
                                      }
                                    : x
                                )
                              )
                            }
                            placeholder="Customs PL / Invoice Item Name"
                            className="w-full bg-slate-950 border border-slate-700 rounded px-1.5 py-1 font-semibold text-white"
                          />
                          <div className="grid grid-cols-3 gap-1 mt-1">
                            <input
                              value={it.material || ''}
                              onChange={(e) => setItems((p) => p.map((x, i) => (i === idx ? { ...x, material: e.target.value } : x)))}
                              placeholder="Material"
                              className="bg-slate-950 border border-slate-800 rounded px-1 py-0.5 text-[10px]"
                            />
                            <input
                              value={it.modelNo || ''}
                              onChange={(e) => setItems((p) => p.map((x, i) => (i === idx ? { ...x, modelNo: e.target.value } : x)))}
                              placeholder="Model"
                              className="bg-slate-950 border border-slate-800 rounded px-1 py-0.5 text-[10px]"
                            />
                            <input
                              value={it.useFor || ''}
                              onChange={(e) => setItems((p) => p.map((x, i) => (i === idx ? { ...x, useFor: e.target.value } : x)))}
                              placeholder="Use For"
                              className="bg-slate-950 border border-slate-800 rounded px-1 py-0.5 text-[10px]"
                            />
                          </div>
                          <div className="mt-1 flex items-center gap-2 text-[10px]">
                            {it.imageDataUrl && (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img src={it.imageDataUrl} alt="" className="w-7 h-7 object-cover rounded border border-slate-700" />
                            )}
                            <label className="cursor-pointer px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 text-[9px]">
                              <span>{it.imageDataUrl ? 'Change Img' : '+ Photo'}</span>
                              <input
                                type="file"
                                accept="image/png,image/jpeg"
                                className="hidden"
                                onChange={(e) => {
                                  const f = e.target.files?.[0];
                                  if (!f) return;
                                  const reader = new FileReader();
                                  reader.onload = () => {
                                    const dataUrl = String(reader.result || '');
                                    setItems((p) => p.map((x, i) => (i === idx ? { ...x, imageDataUrl: dataUrl } : x)));
                                  };
                                  reader.readAsDataURL(f);
                                }}
                              />
                            </label>
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px]">
                            <span
                              className="text-slate-400 bg-slate-950/90 border border-slate-800 px-1.5 py-0.5 rounded"
                              title="Locked Original Warehouse Receipt Item Name for receipt tracking"
                            >
                              Orig: <strong className="text-slate-300">{it.originalDescription || it.description || '—'}</strong>
                            </span>
                            {it.description !== (it.originalDescription || it.description) && it.originalDescription && (
                              <button
                                type="button"
                                onClick={() =>
                                  setItems((p) =>
                                    p.map((x, i) =>
                                      i === idx ? { ...x, description: x.originalDescription || x.description } : x
                                    )
                                  )
                                }
                                className="inline-flex items-center gap-0.5 text-slate-400 hover:text-white"
                                title="Revert to Original Receipt Name"
                              >
                                <RotateCcw className="w-2.5 h-2.5" />
                                <span>Reset</span>
                              </button>
                            )}
                            {it.suggestedCustomsName &&
                              it.suggestedCustomsName.toUpperCase() !== it.description.toUpperCase() && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setItems((p) =>
                                      p.map((x, i) =>
                                        i === idx
                                          ? {
                                              ...x,
                                              originalDescription: x.originalDescription || x.description,
                                              description: x.suggestedCustomsName || x.description,
                                            }
                                          : x
                                      )
                                    )
                                  }
                                  className="px-1.5 py-0.5 rounded bg-indigo-900/70 border border-indigo-500/40 text-indigo-200 hover:bg-indigo-800"
                                  title="Apply ML-learned Customs PL/CI Item Name (Original Name stays locked)"
                                >
                                  ✨ ML Name: {it.suggestedCustomsName}
                                </button>
                              )}
                          </div>
                        </td>
                        <td className="py-1.5 pr-2">
                          <input
                            value={it.hsnCode}
                            onChange={(e) => setItems((p) => p.map((x, i) => (i === idx ? { ...x, hsnCode: e.target.value } : x)))}
                            className="w-20 bg-slate-950 border border-slate-800 rounded px-1.5 py-1 font-mono text-cyan-300"
                          />
                        </td>
                        <td className="py-1.5 pr-2">
                          <select
                            value={it.uqc}
                            onChange={(e) => setItems((p) => p.map((x, i) => (i === idx ? { ...x, uqc: e.target.value } : x)))}
                            className="bg-slate-950 border border-slate-800 rounded px-1.5 py-1"
                          >
                            <option value="PCS">PCS</option>
                            <option value="KGS">KGS</option>
                            <option value="DOZ">DOZ</option>
                          </select>
                        </td>
                        <td className="py-1.5 pr-2"><input type="number" value={it.ctn} onChange={(e) => setItems((p) => p.map((x, i) => (i === idx ? { ...x, ctn: Number(e.target.value) } : x)))} className="w-14 bg-slate-950 border border-slate-800 rounded px-1.5 py-1" /></td>
                        <td className="py-1.5 pr-2"><input type="number" value={it.qty} onChange={(e) => setItems((p) => p.map((x, i) => (i === idx ? { ...x, qty: Number(e.target.value) } : x)))} className="w-16 bg-slate-950 border border-slate-800 rounded px-1.5 py-1" /></td>
                        <td className="py-1.5 pr-2"><input type="number" value={it.netWtKg} onChange={(e) => setItems((p) => p.map((x, i) => (i === idx ? { ...x, netWtKg: Number(e.target.value) } : x)))} className="w-16 bg-slate-950 border border-slate-800 rounded px-1.5 py-1" /></td>
                        <td className="py-1.5 pr-2"><input type="number" value={it.grossWtKg} onChange={(e) => setItems((p) => p.map((x, i) => (i === idx ? { ...x, grossWtKg: Number(e.target.value) } : x)))} className="w-16 bg-slate-950 border border-slate-800 rounded px-1.5 py-1" /></td>
                        <td className="py-1.5 pr-2"><input type="number" step="0.1" value={it.cbm} onChange={(e) => setItems((p) => p.map((x, i) => (i === idx ? { ...x, cbm: Number(e.target.value) } : x)))} className="w-14 bg-slate-950 border border-slate-800 rounded px-1.5 py-1" /></td>
                        <td className="py-1.5 pr-2"><input type="number" step="0.01" value={it.unitPriceUsd} onChange={(e) => setItems((p) => p.map((x, i) => (i === idx ? { ...x, unitPriceUsd: Number(e.target.value) } : x)))} className="w-16 bg-slate-950 border border-slate-800 rounded px-1.5 py-1" /></td>
                        <td className="py-1.5 pr-2"><input value={it.bisRNumber} onChange={(e) => setItems((p) => p.map((x, i) => (i === idx ? { ...x, bisRNumber: e.target.value } : x)))} className="w-24 bg-slate-950 border border-slate-800 rounded px-1.5 py-1" /></td>
                        <td className="py-1.5">
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleSplitLineItem(idx, 2)}
                              title="Split this item into 2 rows (keeps Original Name & Receipt # locked)"
                              className="px-1.5 py-1 rounded bg-amber-600/20 border border-amber-500/40 text-amber-300 hover:bg-amber-600/35 text-[10px] font-semibold inline-flex items-center gap-0.5"
                            >
                              <Split className="w-3 h-3" />
                              <span>2×</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => handleSplitLineItem(idx, 3)}
                              title="Split this item into 3 rows"
                              className="px-1.5 py-1 rounded bg-slate-800 border border-slate-700 text-slate-300 hover:bg-slate-700 text-[10px] font-semibold"
                            >
                              3×
                            </button>
                            <button
                              type="button"
                              onClick={() => setItems((p) => p.filter((_, i) => i !== idx))}
                              className="text-rose-400 hover:text-rose-300 p-1"
                              title="Delete row"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {activeTab === 'loading' && (
          <div className="bg-slate-50 text-slate-900 border border-slate-700 rounded-2xl p-3 sm:p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-200">
              <div>
                <h2 className="text-base font-black text-slate-900">
                  ML Container Loading Plan Studio (P1..Pn + Warehouse-Wise OP1..OPm)
                </h2>
                <p className="text-xs text-slate-600">
                  Same Admin ML Loading Table, Historical Benchmarks, Compulsory Receipt Search &amp; Single-Sheet Warehouse Excel Export. Click <strong>Send to PL/CI →</strong> on any predicted container to lock receipts and auto-fill Tab 1.
                </p>
              </div>
            </div>
            <MlLoadingPlanPredictor
              readOnly={userRole === 'clearance_user'}
              onSendPlanToClearance={(plan: any) => {
                const mapped: LineItem[] = (plan?.items || []).map((it: any, idx: number) => {
                  const origDesc = it.english || it.commodity || 'CARGO';
                  return {
                    sno: idx + 1,
                    receipt: it.receipt || '',
                    mark: it.mainMarka || it.subMarka || '',
                    originalDescription: origDesc,
                    description: origDesc,
                    hsnCode: it.hsnCode || '',
                    uqc: 'PCS',
                    ctn: Number(it.plannedQty || 1),
                    qty: Number(it.plannedQty || 1),
                    netWtKg: Number((Number(it.plannedWeightKg || 10) * 0.91).toFixed(2)),
                    grossWtKg: Number(it.plannedWeightKg || 10),
                    cbm: Number(it.plannedCbm || 0.5),
                    unitPriceUsd: 1.0,
                    bisRNumber: '',
                  };
                });
                setItems(mapped);
                setActiveTab('docs');
                setStatusMsg(
                  `Imported ${mapped.length} items from ${plan?.optionKey || plan?.suggestedPlanAlias || 'ML Plan'} into PL/CI Generator (Original Receipt Names & Receipt # locked for tracking).`
                );
              }}
            />
          </div>
        )}

        {activeTab === 'ml' && (
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-lg font-semibold text-white">Customs ML Prediction Summary</h2>
                <p className="text-xs text-slate-400">Run ML prediction on your current Clearance Line Items to preview Duties, Valuation Uplift &amp; BIS Risk.</p>
              </div>
              <button
                type="button"
                onClick={handleRunCustomsMl}
                disabled={customsPredBusy}
                className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white"
              >
                {customsPredBusy ? 'Running...' : 'Run 4-Pillar ML Audit'}
              </button>
            </div>
            {customsPredRes?.summary && (
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-xs">
                <div className="bg-slate-950 border border-slate-800 rounded-xl p-3">
                  <div className="text-slate-400">Assessable Value (Est.)</div>
                  <div className="text-lg font-bold text-white mt-1">₹{Number(customsPredRes.summary.estimated_assessable_val_inr).toLocaleString()}</div>
                </div>
                <div className="bg-slate-950 border border-slate-800 rounded-xl p-3">
                  <div className="text-slate-400">Total Duty</div>
                  <div className="text-lg font-bold text-emerald-400 mt-1">₹{Number(customsPredRes.summary.estimated_duties_inr.total_duty).toLocaleString()}</div>
                </div>
                <div className="bg-slate-950 border border-slate-800 rounded-xl p-3">
                  <div className="text-slate-400">Container Plan</div>
                  <div className="text-lg font-bold text-cyan-400 mt-1">{customsPredRes.loading_plan?.containers_needed} × {customsPredRes.loading_plan?.recommended_container}</div>
                </div>
                <div className="bg-slate-950 border border-slate-800 rounded-xl p-3">
                  <div className="text-slate-400">Customs Risk</div>
                  <div className="text-lg font-bold text-amber-400 mt-1">{customsPredRes.risk_management?.risk_level}</div>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
