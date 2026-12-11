'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { FileSpreadsheet, Stamp, Layers, Truck, Sparkles, Download, Plus, Trash2, Save, LogOut, Split, RotateCcw, Combine, Eye, ShieldCheck } from 'lucide-react';
import { verifyOrRestoreAuthSession, clearMobileSession } from '@/lib/mobileBridge';
import { useRouter } from 'next/navigation';
import MlLoadingPlanPredictor from '@/components/MlLoadingPlanPredictor';
import ClearanceExcelSpreadsheet, { SpreadsheetCustomCol } from '@/components/ClearanceExcelSpreadsheet';
import ClearanceBoeTrackerTable from '@/components/ClearanceBoeTrackerTable';
import SundayKiteCodeBadge from '@/components/SundayKiteCodeBadge';
import { encodeSundayKiteContainer } from '@/lib/sundayKiteContainer';
import { adjustItemsToTargetUsd, clubPackingListItems } from '@/lib/clearanceDocGenerator';
import { clearancePdfFilename, ClearancePdfKind, generateClearancePdf } from '@/lib/clearancePdfGenerator';
import ItemImageModal, { downloadItemImageDataUrl } from '@/components/ItemImageModal';
import { unpackExcelFileInBrowser } from '@/lib/clientExcelUnpacker';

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
  const [activeTab, setActiveTab] = useState<'loading' | 'chinese_upload' | 'packing_list' | 'invoice' | 'boe_tracker' | 'ml'>('packing_list');
  const [importedPlanLabel, setImportedPlanLabel] = useState<string>('');

  // Presets & Containers
  const [presets, setPresets] = useState<any[]>([]);
  const [shipperOptions, setShipperOptions] = useState<any[]>([]);
  const [consigneeOptions, setConsigneeOptions] = useState<any[]>([]);
  const [savedTemplates, setSavedTemplates] = useState<any[]>([]);
  const [recentContainers, setRecentContainers] = useState<any[]>([]);
  const [savedVectorDocs, setSavedVectorDocs] = useState<any[]>([]);
  const [trainedPlanContainers, setTrainedPlanContainers] = useState<any[]>([]);
  const [selectedContainer, setSelectedContainer] = useState('');
  const [showHeaderSetup, setShowHeaderSetup] = useState(false);
  const [isContainerDelivered, setIsContainerDelivered] = useState(false);
  const [vectorDocMeta, setVectorDocMeta] = useState<any | null>(null);
  const [docRole, setDocRole] = useState<'chinese_excel' | 'india_clearance_pdf' | 'bis_doc' | 'supplemental'>('chinese_excel');
  const [bisNumbersInput, setBisNumbersInput] = useState('');
  const [supplementalNotes, setSupplementalNotes] = useState('');
  const [savingVector, setSavingVector] = useState(false);
  const [plCiViewMode, setPlCiViewMode] = useState<'preview_ci' | 'preview_pl' | 'editor'>('preview_ci');
  const [customColumns, setCustomColumns] = useState<SpreadsheetCustomCol[]>([]);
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
  const [targetTotalUsd, setTargetTotalUsd] = useState('');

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
  const [generatingPdfKind, setGeneratingPdfKind] = useState<ClearancePdfKind | null>(null);
  const [savingTpl, setSavingTpl] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');

  function announcePdfStatus(message: string) {
    setStatusMsg('');
    window.requestAnimationFrame(() => setStatusMsg(message));
  }

  // ML Loading Plan & Cost Estimator state
  const [mlGroup, setMlGroup] = useState<'ALL' | 'YIWU_GROUP' | 'GUANGZHOU_GROUP'>('ALL');
  const [mlContainersCount, setMlContainersCount] = useState<number>(2);
  const [mlPlanBusy, setMlPlanBusy] = useState(false);
  const [mlPlans, setMlPlans] = useState<any[]>([]);
  const [customsPredBusy, setCustomsPredBusy] = useState(false);
  const [customsPredRes, setCustomsPredRes] = useState<any>(null);
  const [rowImagePreviewIdx, setRowImagePreviewIdx] = useState<number | null>(null);
  const [toastBanner, setToastBanner] = useState<{
    tone: 'success' | 'error';
    title: string;
    detail: string;
  } | null>(null);

  function showToastBanner(tone: 'success' | 'error', title: string, detail: string) {
    setToastBanner({ tone, title, detail });
    setTimeout(() => {
      setToastBanner((cur) => (cur?.title === title && cur?.detail === detail ? null : cur));
    }, 9000);
  }

  function handleClubItemsInPage() {
    if (isContainerDelivered || items.length < 2) return;
    const clubbed = clubPackingListItems(items as any) as LineItem[];
    if (clubbed.length === items.length) {
      setStatusMsg('All items are already unique (no duplicate Mark + Description + HSN + Unit rows to club).');
      return;
    }
    const diff = items.length - clubbed.length;
    setItems(clubbed);
    setStatusMsg(`✅ Clubbed ${diff} repeating row(s): consolidated ${items.length} rows into ${clubbed.length} unique Packing List rows.`);
  }

  function handleDownloadRowImage(it: LineItem, idx: number) {
    downloadItemImageDataUrl(it, idx);
  }

  useEffect(() => {
    verifyOrRestoreAuthSession().then((sess) => {
      if (!sess.authenticated || !['developer', 'admin', 'clearance_user'].includes(sess.role || '')) {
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
        setSavedVectorDocs(data.savedVectorDocs || []);
        setTrainedPlanContainers(data.trainedPlanContainers || []);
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
        const delivered = Boolean(data.isDelivered);
        setIsContainerDelivered(delivered);
        setVectorDocMeta(data.vectorDoc || null);
        setContainerNo(c.containerNumber || c.container || cName);
        setBlNo(data.vectorDoc?.header?.blNo || c.blNumber || '');
        setVessel(data.vectorDoc?.header?.vessel || c.vesselName || '');
        setInvoiceNo(
          data.vectorDoc?.header?.invoiceNo || `USI-${String(c.container || cName).replace(/[^A-Z0-9]/gi, '').slice(0, 12)}`
        );
        if (data.vectorDoc?.header) {
          const h = data.vectorDoc.header;
          if (h.formatId) setFormatId(h.formatId);
          if (h.exporterText) setExporterText(h.exporterText);
          if (h.consigneeText) setConsigneeText(h.consigneeText);
          if (h.portOfDischarge) setPortOfDischarge(h.portOfDischarge);
          if (h.finalDestination) setFinalDestination(h.finalDestination);
          if (h.exchangeRate) setExchangeRate(Number(h.exchangeRate));
          if (h.targetTotalUsd !== undefined) setTargetTotalUsd(String(h.targetTotalUsd || ''));
          if (h.stampTitle) setStampTitle(h.stampTitle);
          if (h.stampSubtitle) setStampSubtitle(h.stampSubtitle);
          if (Array.isArray(h.customColumns)) setCustomColumns(h.customColumns);
          else setCustomColumns([]);
        } else {
          setCustomColumns([]);
          if (data.trainedPlanMatch?.exporterText) setExporterText(data.trainedPlanMatch.exporterText);
          if (data.trainedPlanMatch?.consigneeText) setConsigneeText(data.trainedPlanMatch.consigneeText);
        }
        setBisNumbersInput(
          Array.isArray(data.vectorDoc?.bisNumbers) ? data.vectorDoc.bisNumbers.join(', ') : ''
        );
        setSupplementalNotes(String(data.vectorDoc?.supplementalNotes || ''));
        if (Array.isArray(data.items) && data.items.length > 0) {
          setItems(clubPackingListItems(data.items, true) as LineItem[]);
        }
        setImportedPlanLabel(c.container || cName);
        setStatusMsg(
          delivered
            ? `🔒 Container ${cName} is DELIVERED — Preview & Excel Download active (Editing Locked).`
            : data.vectorDoc
            ? `✅ Loaded saved Vector DB Draft (${data.vectorDoc.status}, Rev #${data.vectorDoc.revisionCount}) with ${data.items?.length || 0} items for ${cName}.`
            : data.trainedPlanMatch
            ? `🤖 Auto-Generated PL & Invoice for Container ${cName} (${data.items?.length || 0} items from ML-trained Chinese sheets) — ready to edit in Excel sheet!`
            : `Loaded ${data.items?.length || 0} item(s) from ${cName} with ML Cost & Party Tags.`
        );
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
        targetTotalUsd: Number(targetTotalUsd || 0) || undefined,
        autoStamp,
        withImages,
        includeReceiptMappingSheet,
        stampTitle,
        stampSubtitle,
        stampColorHex,
        customColumns,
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

  async function handleGeneratePdf(kind: ClearancePdfKind) {
    if (items.length === 0) {
      announcePdfStatus('Add or upload at least one item before generating a PDF.');
      return;
    }
    if (kind === 'commercial_invoice' && items.some((item) => Number(item.unitPriceUsd || 0) <= 0)) {
      announcePdfStatus('Invoice PDF not generated: add a unit price for every item, then retry.');
      return;
    }

    setGenerating(true);
    setGeneratingPdfKind(kind);
    setStatusMsg('');
    try {
      await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
      const exportItems =
        Number(targetTotalUsd || 0) > 0
          ? (adjustItemsToTargetUsd(items as any, Number(targetTotalUsd)) as LineItem[])
          : items;
      const input = {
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
        withImages: false,
        includeReceiptMappingSheet,
        stampTitle,
        stampSubtitle,
        stampColorHex,
        customColumns,
        items: exportItems,
      };
      generateClearancePdf(input, kind).save(clearancePdfFilename(input, kind));
      announcePdfStatus(`Generated ${kind === 'packing_list' ? 'Packing List' : 'Commercial Invoice'} PDF for ${containerNo || 'selected container'}.`);
    } catch (e: any) {
      announcePdfStatus(`PDF generation error: ${e.message}`);
    } finally {
      setGenerating(false);
      setGeneratingPdfKind(null);
    }
  }

  async function handleProcessUnstructuredData(replaceExisting = false) {
    if (isContainerDelivered) {
      setStatusMsg('🔒 Container is Delivered — uploading/modifying clearance documents is locked.');
      showToastBanner('error', 'Container Locked', 'Container is marked Delivered — uploading is locked.');
      return;
    }
    if (unstructuredFiles.length === 0 && !unstructuredText.trim() && !bisNumbersInput.trim() && !supplementalNotes.trim()) {
      setStatusMsg('Upload Chinese Excel / India BIS PDF / Images, or enter BIS No. / Clearance Notes first.');
      showToastBanner('error', 'No File Selected', 'Please select an Excel/PDF/Image file or paste text first.');
      return;
    }
    setProcessingUnstructured(true);
    setStatusMsg('Unpacking Excel & compressing product images in browser...');
    try {
      const excelFiles = unstructuredFiles.filter((f) => /\.xls[xm]?$/i.test(f.name));
      const otherFiles = unstructuredFiles.filter((f) => !/\.xls[xm]?$/i.test(f.name));

      let res: Response;
      if (excelFiles.length > 0 && otherFiles.length === 0) {
        // Unpack 10MB–100MB Excel workbooks right in the browser (bypasses Vercel 4.5MB 413 limit & preserves compressed images!)
        const preParsedWorkbooks = [];
        for (const ef of excelFiles) {
          preParsedWorkbooks.push(await unpackExcelFileInBrowser(ef));
        }
        setStatusMsg('Running 4-Layer Customs ML Parser & saving to Vector DB...');
        res = await fetch('/api/clearance', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'process_unstructured_client_sheets',
            containerNo: containerNo || selectedContainer || '',
            docRole,
            bisNumbers: bisNumbersInput,
            supplementalNotes,
            saveToVector: true,
            replaceExisting,
            pastedText: unstructuredText,
            preParsedWorkbooks,
          }),
        });
      } else {
        const fd = new FormData();
        fd.append('action', 'process_unstructured');
        fd.append('containerNo', containerNo || selectedContainer || '');
        fd.append('docRole', docRole);
        fd.append('bisNumbers', bisNumbersInput);
        fd.append('supplementalNotes', supplementalNotes);
        fd.append('saveToVector', 'true');
        fd.append('replaceExisting', String(replaceExisting));
        fd.append('pastedText', unstructuredText);
        for (const f of unstructuredFiles) {
          fd.append('files', f);
        }
        res = await fetch('/api/clearance', { method: 'POST', body: fd });
      }

      const rawText = await res.text();
      let data: any = null;
      try {
        data = JSON.parse(rawText);
      } catch {
        throw new Error(
          res.status === 413
            ? 'File payload too large for server (HTTP 413). Please upload .xlsx directly so browser compression activates.'
            : `Server returned HTTP ${res.status}: ${rawText.slice(0, 140)}`
        );
      }
      if (!res.ok) throw new Error(data?.error || 'Failed to process unstructured supplier files');

      if (data.vectorDoc) {
        setVectorDocMeta(data.vectorDoc);
      }
      if (Array.isArray(data.bisNumbers) && data.bisNumbers.length > 0) {
        setBisNumbersInput(data.bisNumbers.join(', '));
      }
      const incoming: LineItem[] = (data.vectorDoc?.items || data.items || []).map((it: any, idx: number) => ({
        ...it,
        sno: idx + 1,
      }));
      if (incoming.length === 0 && !data.vectorDoc) {
        setStatusMsg('No structured rows detected in upload — try selecting exact Excel/CSV/Text or add rows below.');
        showToastBanner('error', 'No Rows Detected', 'No valid packing list rows were found in the uploaded file.');
      } else {
        if (incoming.length > 0) {
          if (data.vectorDoc?.items) {
            setItems(incoming);
          } else {
            setItems((prev) => {
              const base = replaceExisting ? [] : prev;
              const merged = [...base, ...incoming].map((row, idx) => ({ ...row, sno: idx + 1 }));
              return clubPackingListItems(merged as any, true) as LineItem[];
            });
          }
        }
        const imgCount = incoming.filter((r) => Boolean(r.imageDataUrl)).length || data.extractedExcelImagesCount || 0;
        const msg = `✅ Upload Successful (${data.vectorDoc ? `Rev #${data.vectorDoc.revisionCount}` : 'Memory'}) · ${incoming.length} clean items · ${imgCount} product images attached`;
        setStatusMsg(msg);
        showToastBanner(
          'success',
          replaceExisting ? '✅ Replaced & Saved Successfully!' : '✅ Data Uploaded Successfully!',
          `${incoming.length} items parsed in clean English · ${imgCount} product images attached · Sheet refreshed.`
        );
        setUnstructuredFiles([]);
        setUnstructuredText('');
        await loadWorkspaceData();
      }
    } catch (e: any) {
      const errMsg = e?.message || 'Upload failed';
      setStatusMsg(`Unstructured Parse Error: ${errMsg}`);
      showToastBanner('error', 'Upload Failed', errMsg);
    } finally {
      setProcessingUnstructured(false);
    }
  }

  async function handleSaveVectorAndRunMlAi(runMlAi = true, finalize = false) {
    if (isContainerDelivered) {
      setStatusMsg('🔒 Container is Delivered — editing & re-submission are locked permanently.');
      return;
    }
    const targetCont = (containerNo || selectedContainer || '').trim().toUpperCase();
    if (!targetCont) {
      setStatusMsg('Enter or select a Container No. first before saving to Vector DB.');
      return;
    }
    setSavingVector(true);
    setStatusMsg('');
    try {
      const bisList = bisNumbersInput
        .split(/[\s,;]+/)
        .map((s) => s.trim().toUpperCase())
        .filter((s) => s.length >= 4);
      const res = await fetch('/api/clearance', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'save_and_run_ml_ai',
          containerNo: targetCont,
          runMlAi,
          finalize,
          bisNumbers: bisList,
          supplementalNotes,
          header: {
            formatId,
            templateKey,
            invoiceNo,
            invoiceDate,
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
            targetTotalUsd: Number(targetTotalUsd || 0) || undefined,
            autoStamp,
            includeReceiptMappingSheet,
            stampTitle,
            stampSubtitle,
            stampColorHex,
            customColumns,
          },
          items,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to save container vector document');
      if (data.vectorDoc) setVectorDocMeta(data.vectorDoc);
      if (Array.isArray(data.items) && data.items.length > 0) setItems(data.items);
      const okMsg = data.message || 'Saved into Vector DB & refreshed ML/AI Packing List + Invoice.';
      setStatusMsg(okMsg);
      showToastBanner(
        'success',
        finalize ? '✅ Final Clearance Submitted!' : runMlAi ? '✅ ML/AI Model Completed & Saved!' : '✅ Draft Saved Successfully!',
        okMsg
      );
      await loadWorkspaceData();
    } catch (e: any) {
      setStatusMsg(`Error: ${e.message}`);
      showToastBanner('error', 'Save / ML Error', e.message || 'Failed to save');
    } finally {
      setSavingVector(false);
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
          mark: it.mark,
          item_name: it.description,
          original_item_name: it.originalDescription || it.description,
          chinese_name: it.chineseName || '',
          material: it.material || '',
          use_for: it.useFor || '',
          ctn: it.ctn,
          qty: it.qty,
          cbm: it.cbm,
          gross_wt: it.grossWtKg,
          net_wt: it.netWtKg,
          clearance_rate: it.unitPriceUsd,
          uqc: it.uqc,
        })),
        exchange_rate: exchangeRate,
        target_total_usd: Number(targetTotalUsd || 0) || undefined,
      };
      const res = await fetch('/api/customs-ml/predict', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      setCustomsPredRes(data);
      if (data.ok && Array.isArray(data.items)) {
        setItems((prev) => {
          const updated = prev.map((it, idx) => {
            const pred = data.items[idx] || {};
            const sugName = String(pred.suggested_customs_name || it.suggestedCustomsName || '').trim();
            const hasCn = /[\u4e00-\u9fff]/.test(String(it.description || ''));
            const nextDesc = hasCn && sugName ? sugName : it.description;
            return {
              ...it,
              originalDescription: it.originalDescription || it.description,
              description: nextDesc,
              suggestedCustomsName: sugName,
              suggestedSplitParts: pred.suggested_split_parts || it.suggestedSplitParts,
              hsnCode: pred.predicted_hsn || it.hsnCode,
              uqc: pred.uqc || it.uqc,
              bisRNumber: pred.compliance?.suggested_r_number || it.bisRNumber,
            };
          });
          const clubbed = clubPackingListItems(updated as any, true) as LineItem[];
          const tgt = Number(targetTotalUsd || 0);
          return tgt > 0 ? (adjustItemsToTargetUsd(clubbed as any, tgt) as LineItem[]) : clubbed;
        });
        setStatusMsg('ML matched Loading List + Chinese PL names to India Customs HSN, UQC, BIS & Target USD!');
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
      {/* Prominent Floating Success / Error Toast Notification */}
      {toastBanner && (
        <div
          className={`fixed right-5 top-5 z-50 flex max-w-md items-start gap-3 rounded-2xl border px-4 py-3 shadow-2xl backdrop-blur-md transition-all ${
            toastBanner.tone === 'success'
              ? 'border-emerald-400/70 bg-emerald-950/95 text-emerald-100'
              : 'border-rose-400/70 bg-rose-950/95 text-rose-100'
          }`}
        >
          <div className="flex-1">
            <div className="text-sm font-bold">{toastBanner.title}</div>
            <div className="mt-0.5 text-xs opacity-90">{toastBanner.detail}</div>
          </div>
          <button
            type="button"
            onClick={() => setToastBanner(null)}
            className="rounded-md px-1.5 py-0.5 text-xs font-bold opacity-75 hover:opacity-100"
          >
            ✕
          </button>
        </div>
      )}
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

        {/* 4-Tab Clearance Workflow: 1. Loading List -> 2. Upload Chinese Data -> 3. Packing List (Pick Container) -> 4. Commercial Invoice */}
        <div className="bg-slate-900/70 border border-slate-800 rounded-2xl p-2 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-2">
            <button
              onClick={() => setActiveTab('loading')}
              className={`px-3.5 py-2 rounded-xl text-xs font-black flex items-center gap-1.5 transition ${
                activeTab === 'loading'
                  ? 'bg-gradient-to-r from-indigo-600 to-cyan-600 text-white shadow-lg shadow-cyan-950/50'
                  : 'bg-slate-950 border border-slate-800 text-slate-300 hover:bg-slate-800'
              }`}
            >
              <Truck className="w-4 h-4" />
              <span>1. Loading List</span>
            </button>
            <button
              onClick={() => setActiveTab('chinese_upload')}
              className={`px-3.5 py-2 rounded-xl text-xs font-black flex items-center gap-1.5 transition ${
                activeTab === 'chinese_upload'
                  ? 'bg-gradient-to-r from-amber-600 to-orange-600 text-white shadow-lg shadow-amber-950/50'
                  : 'bg-slate-950 border border-slate-800 text-slate-300 hover:bg-slate-800'
              }`}
            >
              <FileSpreadsheet className="w-4 h-4" />
              <span>2. Upload Chinese Data</span>
            </button>
            <button
              onClick={() => {
                setActiveTab('packing_list');
                setPlCiViewMode('preview_pl');
              }}
              className={`px-3.5 py-2 rounded-xl text-xs font-black flex items-center gap-1.5 transition ${
                activeTab === 'packing_list'
                  ? 'bg-gradient-to-r from-emerald-600 to-teal-600 text-white shadow-lg shadow-emerald-950/50'
                  : 'bg-slate-950 border border-slate-800 text-slate-300 hover:bg-slate-800'
              }`}
            >
              <Layers className="w-4 h-4" />
              <span>3. Packing List</span>
              {importedPlanLabel && (
                <span className="px-1.5 py-0.5 rounded bg-black/30 text-emerald-200 font-mono text-[10px]">
                  {importedPlanLabel}
                </span>
              )}
            </button>
            <button
              onClick={() => {
                setActiveTab('invoice');
                setPlCiViewMode('preview_ci');
              }}
              className={`px-3.5 py-2 rounded-xl text-xs font-black flex items-center gap-1.5 transition ${
                activeTab === 'invoice'
                  ? 'bg-gradient-to-r from-blue-600 to-indigo-600 text-white shadow-lg shadow-blue-950/50'
                  : 'bg-slate-950 border border-slate-800 text-slate-300 hover:bg-slate-800'
              }`}
            >
              <Stamp className="w-4 h-4" />
              <span>4. Commercial Invoice</span>
            </button>
            <button
              onClick={() => setActiveTab('boe_tracker')}
              className={`px-3.5 py-2 rounded-xl text-xs font-black flex items-center gap-1.5 transition ${
                activeTab === 'boe_tracker'
                  ? 'bg-gradient-to-r from-emerald-600 to-green-600 text-white shadow-lg shadow-emerald-950/50'
                  : 'bg-slate-950 border border-emerald-700/60 text-emerald-300 hover:bg-slate-800'
              }`}
            >
              <ShieldCheck className="w-4 h-4" />
              <span>5. BOE &amp; Clearance Tracker</span>
            </button>
            <button
              onClick={() => setActiveTab('ml')}
              className={`px-3 py-2 rounded-xl text-xs font-semibold flex items-center gap-1 transition ${
                activeTab === 'ml'
                  ? 'bg-cyan-600 text-white'
                  : 'bg-slate-950 border border-slate-800 text-slate-400 hover:bg-slate-800'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>Customs Audit</span>
            </button>
          </div>
        </div>

        <div
          role="status"
          aria-live="polite"
          aria-atomic="true"
          className={statusMsg ? 'p-3 rounded-xl bg-cyan-950/60 border border-cyan-700/60 text-xs text-cyan-200' : 'sr-only'}
        >
          {statusMsg}
        </div>

        {(activeTab === 'chinese_upload' || activeTab === 'packing_list' || activeTab === 'invoice') && (
          <div className="space-y-4">
            {/* FIRST FACE: CONTAINER NUMBER SELECTOR (365, 361, ...) -> AUTO-LOADS PACKING LIST & INVOICE */}
            {(activeTab === 'packing_list' || activeTab === 'invoice') && (
              <div className="bg-gradient-to-r from-emerald-950/40 via-slate-900 to-blue-950/40 border border-emerald-700/50 rounded-2xl p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-black text-white flex items-center gap-2">
                      <span className="px-2 py-0.5 rounded bg-emerald-600 text-white text-[10px] font-black">
                        {activeTab === 'packing_list' ? 'TAB 3 · PACKING LIST' : 'TAB 4 · COMMERCIAL INVOICE'}
                      </span>
                      <span>Select Container # to Load Generated {activeTab === 'packing_list' ? 'Packing List' : 'Commercial Invoice'}</span>
                    </h2>
                    <p className="text-[11px] text-slate-400 mt-0.5">
                      Pick any trained or live container (e.g. <strong>365</strong>, <strong>361</strong>, <strong>363</strong>) — edits learn automatically for future ML accuracy &amp; remain unlocked until Delivered.
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setShowHeaderSetup((s) => !s)}
                      className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[11px] font-bold text-amber-300"
                    >
                      {showHeaderSetup ? 'Hide Exporter / Consignee & Stamp' : '⚙️ Edit Exporter / Consignee & Stamp'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveTab('chinese_upload')}
                      className="px-3 py-1.5 rounded-lg bg-amber-600/20 hover:bg-amber-600/30 border border-amber-500/40 text-[11px] font-bold text-amber-200"
                    >
                      + Upload Chinese Docs
                    </button>
                  </div>
                </div>

                {/* Quick 1-Click Container Pills (365, 361, etc. from Trained Plans & Vector DB) */}
                {trainedPlanContainers.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[10px] font-bold uppercase text-cyan-300 mr-1">Trained Containers:</span>
                    {trainedPlanContainers.slice(0, 14).map((tc: any) => {
                      const isSel = selectedContainer === tc.shortCode || selectedContainer === tc.stem || containerNo.includes(tc.shortCode);
                      return (
                        <button
                          key={tc.stem}
                          type="button"
                          onClick={() => handleLoadContainer(tc.shortCode)}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-mono font-black border transition ${
                            isSel
                              ? 'bg-emerald-500 text-slate-950 border-emerald-300 shadow'
                              : 'bg-slate-950 text-cyan-200 border-slate-700 hover:border-cyan-500'
                          }`}
                          title={`${tc.stem} (${tc.itemCount} items, ${tc.totalCtn} CTN)`}
                        >
                          {tc.shortCode} <span className="opacity-70 font-normal">({tc.totalCtn}c)</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* Delivery Status Lock Banner */}
            {isContainerDelivered && (
              <div className="p-3.5 rounded-2xl bg-rose-950/70 border border-rose-500/60 flex flex-wrap items-center justify-between gap-2 text-xs text-rose-100">
                <div>
                  <strong className="font-black text-rose-300">🔒 CONTAINER DELIVERED — EDITING PERMANENTLY LOCKED</strong>
                  <div className="text-[11px] text-rose-200/80 mt-0.5">
                    Container <strong>{containerNo || selectedContainer}</strong> is marked Delivered in system. You can inspect the Commercial Invoice &amp; Packing List Excel Preview and Download (.xlsx), but edits/uploads are disabled.
                  </div>
                </div>
              </div>
            )}

            {/* Source Loader Dropdown + Receipt Search */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 bg-slate-900 border border-slate-800 rounded-2xl p-4">
              <div>
                <label className="block text-[11px] font-semibold text-slate-400 mb-1">
                  All Containers (Vector Drafts / Trained Plans / Live DB)
                </label>
                <div className="flex gap-2">
                  <select
                    value={selectedContainer}
                    onChange={(e) => handleLoadContainer(e.target.value)}
                    className="flex-1 bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-2 text-xs text-white"
                  >
                    <option value="">Select Container (e.g. 365, 361)...</option>
                    {trainedPlanContainers.map((tc: any) => (
                      <option key={`trn_${tc.stem}`} value={tc.shortCode}>
                        🤖 {tc.shortCode} · {tc.stem} [{tc.itemCount} items · {tc.totalCtn} CTN]
                      </option>
                    ))}
                    {savedVectorDocs.map((vd: any) => (
                      <option key={`vec_${vd.containerNo}`} value={vd.containerNo}>
                        ★ {vd.containerNo} [{vd.status} Rev#{vd.revisionCount} · {vd.vectorData?.totalCtn || 0} CTN]{vd.isDelivered ? ' 🔒 DELIVERED' : ''}
                      </option>
                    ))}
                    {recentContainers
                      .filter((c) => !savedVectorDocs.some((vd: any) => String(vd.containerNo || '').toUpperCase() === String(c.container || '').toUpperCase()))
                      .map((c) => (
                        <option key={c.container} value={c.container}>
                          [{encodeSundayKiteContainer(c.container)}] {c.container}{c.containerNumber ? ` · ${c.containerNumber}` : ''} ({c.shipmentCount || 0} items · {c.blNumber || 'No BL'}){c.isDelivered || /deliver/i.test(String(c.status || '')) ? ' 🔒 DELIVERED' : ''}
                        </option>
                      ))}
                  </select>
                </div>
                {(selectedContainer || containerNo) && (
                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px]">
                    <span className="text-slate-400 font-semibold">3 Container Nos:</span>
                    <SundayKiteCodeBadge
                      code={encodeSundayKiteContainer(selectedContainer || containerNo)}
                      showPill
                      className="text-[10px]"
                    />
                    <span className="px-2 py-0.5 rounded bg-slate-800 border border-slate-700 font-mono font-bold text-cyan-200">
                      Internal: {selectedContainer || containerNo}
                    </span>
                    <span className="px-2 py-0.5 rounded bg-slate-800 border border-slate-700 font-mono font-bold text-emerald-300">
                      Actual: {containerNo || 'Pending'}
                    </span>
                  </div>
                )}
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

            {/* Tab 2 Dedicated: Upload Chinese Excel, BIS Docs & Update Model */}
            {activeTab === 'chinese_upload' && (
              <div className="bg-slate-900 border border-amber-600/50 rounded-2xl p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-bold text-emerald-300 flex items-center gap-2">
                    <Sparkles className="w-4 h-4" />
                    <span>Step 2A · Intake &amp; Vector Submission: Final Chinese Excel + India BIS / PDF Docs → Vector DB</span>
                  </h2>
                  <p className="text-[11px] text-slate-400">
                    Upload Final Chinese Loading Excel and incrementally add India Clearance info (BIS R-Numbers, PDFs, detailed specs, photos) over time — saved in MongoDB Vector format until Container is Delivered.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="text-slate-400 font-semibold">Verified Container #:</span>
                  <select
                    value={
                      recentContainers.some((c) => String(c.container || '').toUpperCase() === containerNo.toUpperCase()) ||
                      savedVectorDocs.some((vd: any) => String(vd.containerNo || '').toUpperCase() === containerNo.toUpperCase()) ||
                      trainedPlanContainers.some((tc: any) => `USI-${tc.shortCode}`.toUpperCase() === containerNo.toUpperCase())
                        ? containerNo.toUpperCase()
                        : '__CUSTOM__'
                    }
                    onChange={(e) => {
                      const val = e.target.value;
                      if (val && val !== '__CUSTOM__') {
                        setContainerNo(val.toUpperCase());
                      }
                    }}
                    className="max-w-[240px] bg-slate-950 border border-cyan-600/60 rounded-lg px-2.5 py-1 text-xs font-mono text-cyan-300"
                    title="Pick an exact verified Container # from Loading List / Live DB"
                  >
                    <option value="__CUSTOM__">✎ Custom / Type Below ({containerNo || 'New'})</option>
                    {recentContainers.map((c) => {
                      const cVal = String(c.container || '').toUpperCase();
                      return (
                        <option key={`step2a_db_${cVal}`} value={cVal}>
                          📦 {cVal}{c.containerNumber ? ` · ${c.containerNumber}` : ''} ({c.shipmentCount || 0} items)
                        </option>
                      );
                    })}
                    {savedVectorDocs
                      .filter((vd: any) => !recentContainers.some((c) => String(c.container || '').toUpperCase() === String(vd.containerNo || '').toUpperCase()))
                      .map((vd: any) => {
                        const vVal = String(vd.containerNo || '').toUpperCase();
                        return (
                          <option key={`step2a_vec_${vVal}`} value={vVal}>
                            ★ {vVal} ({vd.vectorData?.totalCtn || 0} CTN)
                          </option>
                        );
                      })}
                    {trainedPlanContainers
                      .filter((tc: any) => {
                        const tVal = `USI-${tc.shortCode}`.toUpperCase();
                        return (
                          !recentContainers.some((c) => String(c.container || '').toUpperCase() === tVal) &&
                          !savedVectorDocs.some((vd: any) => String(vd.containerNo || '').toUpperCase() === tVal)
                        );
                      })
                      .map((tc: any) => {
                        const tVal = `USI-${tc.shortCode}`.toUpperCase();
                        return (
                          <option key={`step2a_trn_${tc.stem}`} value={tVal}>
                            🤖 {tVal} ({tc.totalCtn} CTN)
                          </option>
                        );
                      })}
                  </select>
                  <input
                    value={containerNo}
                    onChange={(e) => setContainerNo(e.target.value.toUpperCase().replace(/^USSI[\s\-_]*/i, 'USI-'))}
                    placeholder="e.g. USI-364 / BEAU6150833"
                    className="w-40 bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1 text-xs font-mono text-cyan-300"
                    title="Canonical Container # (auto-normalizes USSI-364 → USI-364)"
                  />
                  <select
                    value={docRole}
                    disabled={isContainerDelivered}
                    onChange={(e) => setDocRole(e.target.value as any)}
                    className="bg-slate-950 border border-slate-700 rounded-lg px-2 py-1 text-xs text-amber-300 disabled:opacity-50"
                  >
                    <option value="chinese_excel">📄 Final Chinese Excel</option>
                    <option value="india_clearance_pdf">📑 India Clearance PDF / BOE</option>
                    <option value="bis_doc">🛡️ BIS Registration / Test Doc</option>
                    <option value="supplemental">📎 Supplemental Info / Images</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-stretch">
                <label className={`lg:col-span-4 flex flex-col justify-center items-center border-2 border-dashed border-slate-700 rounded-xl p-3 bg-slate-950/70 transition text-center ${isContainerDelivered ? 'opacity-50 cursor-not-allowed' : 'hover:border-emerald-500 cursor-pointer'}`}>
                  <span className="text-xs font-semibold text-white">
                    {unstructuredFiles.length > 0
                      ? `${unstructuredFiles.length} file(s) ready: ${unstructuredFiles.map((f) => f.name).join(', ').slice(0, 80)}`
                      : 'Upload Chinese Excel (.xlsx/.xlsm/.xls), BIS PDF, CSV & Photos'}
                  </span>
                  <span className="text-[10px] text-slate-400 mt-1">
                    Saves incrementally into Container Vector Store (editable until Delivery)
                  </span>
                  <input
                    type="file"
                    multiple
                    disabled={isContainerDelivered}
                    accept=".xlsx,.xlsm,.xls,.xlsb,.csv,.pdf,.txt,.json,.png,.jpg,.jpeg,.webp"
                    className="hidden"
                    onChange={(e) => {
                      const picked = Array.from(e.target.files || []);
                      setUnstructuredFiles(picked);
                      // Auto-detect canonical Container # from filename (e.g. RS-21-usi-364-988ctns -> USI-364)
                      const firstName = picked[0]?.name || '';
                      const usiM = firstName.match(/(?:U+S+I|GZ)[\s\-_]*(\d{2,4})/i);
                      if (usiM) {
                        const num = usiM[1];
                        const exactDb = recentContainers.find((c) =>
                          new RegExp(`(?:^|[^0-9])(?:U+S+I[\\s\\-_]*)?${num}(?:$|[^0-9])`, 'i').test(String(c.container || ''))
                        );
                        setContainerNo(exactDb ? String(exactDb.container).toUpperCase() : `USI-${num}`);
                      }
                    }}
                  />
                </label>

                <div className="lg:col-span-3 space-y-1.5">
                  <input
                    value={bisNumbersInput}
                    disabled={isContainerDelivered}
                    onChange={(e) => setBisNumbersInput(e.target.value)}
                    placeholder="India BIS R-Numbers (e.g. R-41256226, R-41243272)"
                    className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-amber-200 placeholder:text-slate-500 disabled:opacity-50"
                  />
                  <textarea
                    rows={2}
                    disabled={isContainerDelivered}
                    value={supplementalNotes}
                    onChange={(e) => setSupplementalNotes(e.target.value)}
                    placeholder="Additional India clearance specs / customs notes..."
                    className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-white placeholder:text-slate-500 disabled:opacity-50"
                  />
                </div>

                <div className="lg:col-span-3">
                  <textarea
                    rows={3}
                    disabled={isContainerDelivered}
                    value={unstructuredText}
                    onChange={(e) => setUnstructuredText(e.target.value)}
                    placeholder="Or paste messy WhatsApp / WeChat / Supplier PL lines (English or Chinese)..."
                    className="w-full h-full bg-slate-950 border border-slate-700 rounded-xl p-2.5 text-xs text-white placeholder:text-slate-500 disabled:opacity-50"
                  />
                </div>

                <div className="lg:col-span-2 flex flex-col gap-1.5 justify-center">
                  <button
                    type="button"
                    disabled={processingUnstructured || isContainerDelivered}
                    onClick={() => handleProcessUnstructuredData(false)}
                    className="w-full py-2 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-xs font-bold text-white"
                  >
                    {processingUnstructured ? 'Vectorizing...' : '+ Upload & Save Vector'}
                  </button>
                  <button
                    type="button"
                    disabled={processingUnstructured || isContainerDelivered}
                    onClick={() => handleProcessUnstructuredData(true)}
                    className="w-full py-1.5 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-[11px] font-semibold text-cyan-300 border border-slate-700"
                  >
                    Replace &amp; Save Vector
                  </button>
                  <button
                    type="button"
                    disabled={savingVector || isContainerDelivered}
                    onClick={() => handleSaveVectorAndRunMlAi(true, false)}
                    className="w-full py-1.5 px-3 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-[11px] font-bold text-white"
                  >
                    {savingVector ? 'Running ML/AI...' : '🤖 Run ML & AI PL/CI'}
                  </button>
                </div>
              </div>

              {/* Vector Store & Uploaded Docs History Strip */}
              {vectorDocMeta && (
                <div className="bg-slate-950/90 border border-slate-800 rounded-xl p-2.5 space-y-1.5 text-[11px]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={`px-2 py-0.5 rounded font-black text-[10px] ${vectorDocMeta.status === 'Finalized' ? 'bg-emerald-600 text-white' : 'bg-amber-500 text-slate-950'}`}>
                        {vectorDocMeta.status} · Rev #{vectorDocMeta.revisionCount || 1}
                      </span>
                      <span className="text-cyan-300 font-mono">
                        Vector Dim: {vectorDocMeta.vectorData?.featureVector?.length || 10} · Tokens: {Object.keys(vectorDocMeta.vectorData?.tokenWeights || {}).length}
                      </span>
                      {Array.isArray(vectorDocMeta.bisNumbers) && vectorDocMeta.bisNumbers.length > 0 && (
                        <span className="text-amber-300 font-mono">BIS: {vectorDocMeta.bisNumbers.join(', ')}</span>
                      )}
                    </div>
                    <span className="text-slate-400">
                      Files Logged: {(vectorDocMeta.sourceDocuments || []).length}
                    </span>
                  </div>
                  {vectorDocMeta.aiSummary && (
                    <div className="text-[11px] text-emerald-200 whitespace-pre-line border-t border-slate-800 pt-1.5">
                      {vectorDocMeta.aiSummary}
                    </div>
                  )}
                </div>
              )}
              </div>
            )}

            {/* Excel Layout Selector + Seller/Consignee Pre-filled Header (Always open in Invoice or toggled cleanly) */}
            {(activeTab === 'invoice' || showHeaderSetup) && (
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
            )}

            {/* Tab 3 (Packing List) & Tab 4 (Commercial Invoice): Live Excel-Working Sheet */}
            {(activeTab === 'packing_list' || activeTab === 'invoice') && (
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setPlCiViewMode('preview_ci')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-black transition ${
                      plCiViewMode === 'preview_ci'
                        ? 'bg-emerald-500 text-slate-950'
                        : 'bg-slate-950 border border-slate-700 text-slate-300 hover:bg-slate-800'
                    }`}
                  >
                    📊 Excel Sheet: Commercial Invoice
                  </button>
                  <button
                    type="button"
                    onClick={() => setPlCiViewMode('preview_pl')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-black transition ${
                      plCiViewMode === 'preview_pl'
                        ? 'bg-cyan-400 text-slate-950'
                        : 'bg-slate-950 border border-slate-700 text-slate-300 hover:bg-slate-800'
                    }`}
                  >
                    📦 Excel Sheet: Packing List
                  </button>
                  <button
                    type="button"
                    onClick={() => setPlCiViewMode('editor')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition ${
                      plCiViewMode === 'editor'
                        ? 'bg-indigo-600 text-white'
                        : 'bg-slate-950 border border-slate-700 text-slate-300 hover:bg-slate-800'
                    }`}
                  >
                    📝 Full Row Details ({items.length})
                  </button>
                </div>

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={isContainerDelivered}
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
                    className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-xs font-semibold flex items-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add Row</span>
                  </button>
                  <button
                    type="button"
                    disabled={isContainerDelivered || items.length < 2}
                    onClick={handleClubItemsInPage}
                    className="px-3 py-1.5 rounded-lg bg-emerald-700/30 border border-emerald-500/40 text-emerald-300 hover:bg-emerald-700/50 disabled:opacity-40 text-xs font-semibold flex items-center gap-1"
                    title="Consolidate repeating items sharing the same Mark, Description, HSN & Unit into one Packing List row"
                  >
                    <Combine className="w-3.5 h-3.5" />
                    <span>Club Same Items</span>
                  </button>
                  <button
                    type="button"
                    disabled={isContainerDelivered}
                    onClick={handleExpandGroupsFromMl}
                    className="px-3 py-1.5 rounded-lg bg-amber-600/20 border border-amber-500/40 text-amber-300 hover:bg-amber-600/35 disabled:opacity-40 text-xs font-semibold flex items-center gap-1"
                    title="Expands short loading-list group names into detailed multi-line Customs Packing List items using learned rules"
                  >
                    <Split className="w-3.5 h-3.5" />
                    <span>ML Expand Group ➔ Multi-Line</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleRunCustomsMl}
                    disabled={customsPredBusy || isContainerDelivered}
                    className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-xs font-semibold flex items-center gap-1"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>{customsPredBusy ? 'Running ML...' : 'Auto-Predict HSN / $ / BIS (ML)'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={savingVector || isContainerDelivered}
                    onClick={() => handleSaveVectorAndRunMlAi(false, false)}
                    className="px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-40 text-xs font-bold text-white flex items-center gap-1"
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>{savingVector ? 'Saving...' : 'Save Draft'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={savingVector || isContainerDelivered}
                    onClick={() => handleSaveVectorAndRunMlAi(true, true)}
                    className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-xs font-black text-white flex items-center gap-1"
                  >
                    <span>✅ Finalize &amp; Submit</span>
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
                  <button
                    type="button"
                    onClick={() => handleGeneratePdf('packing_list')}
                    disabled={generatingPdfKind !== null}
                    className="px-3 py-1.5 rounded-lg bg-slate-700 hover:bg-slate-600 disabled:opacity-40 text-xs font-bold text-white flex items-center gap-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-slate-900"
                  >
                    <Download className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>
                      {generatingPdfKind === 'packing_list'
                        ? 'Generating Packing List PDF...'
                        : generatingPdfKind
                          ? 'Another PDF is generating...'
                          : 'Packing List PDF'}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleGeneratePdf('commercial_invoice')}
                    disabled={generatingPdfKind !== null}
                    className="px-3 py-1.5 rounded-lg bg-blue-700 hover:bg-blue-600 disabled:opacity-40 text-xs font-bold text-white flex items-center gap-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-slate-900"
                  >
                    <Download className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>
                      {generatingPdfKind === 'commercial_invoice'
                        ? 'Generating Commercial Invoice PDF...'
                        : generatingPdfKind
                          ? 'Another PDF is generating...'
                          : 'Commercial Invoice PDF'}
                    </span>
                  </button>
                </div>
              </div>

              {/* LIVE EXCEL-LIKE SEPARATE SPREADSHEET WORKSPACE (COMMERCIAL INVOICE OR PACKING LIST) */}
              {(plCiViewMode === 'preview_ci' || plCiViewMode === 'preview_pl') && (
                <div className="space-y-3">
                  <div className="grid grid-cols-1 md:grid-cols-2 rounded-xl border border-slate-700 bg-slate-900/70 text-[11px]">
                    <div className="p-2.5 border-b md:border-b-0 md:border-r border-slate-700 whitespace-pre-line">
                      <div className="font-bold text-slate-400 text-[9px] uppercase">Exporter / Seller</div>
                      <div className="font-semibold text-slate-100">{exporterText || 'Exporter not set'}</div>
                    </div>
                    <div className="p-2.5 whitespace-pre-line">
                      <div className="font-bold text-slate-400 text-[9px] uppercase">Consignee / Buyer</div>
                      <div className="font-semibold text-slate-100">{consigneeText || 'Consignee not set'}</div>
                    </div>
                  </div>
                  <ClearanceExcelSpreadsheet
                    items={items}
                    onChangeItems={(next) => setItems(next)}
                    customColumns={customColumns}
                    onChangeCustomColumns={(cols) => setCustomColumns(cols)}
                    sheetTab={activeTab === 'invoice' || plCiViewMode === 'preview_ci' ? 'ci' : 'pl'}
                    onChangeSheetTab={(tab) => {
                      setPlCiViewMode(tab === 'ci' ? 'preview_ci' : 'preview_pl');
                      setActiveTab(tab === 'ci' ? 'invoice' : 'packing_list');
                    }}
                    isDelivered={isContainerDelivered}
                    containerNo={containerNo || selectedContainer || 'PENDING'}
                    invoiceNo={invoiceNo}
                    exchangeRate={exchangeRate}
                    targetTotalUsd={targetTotalUsd}
                    onChangeTargetTotalUsd={setTargetTotalUsd}
                    onSplitRow={(rowIdx, parts) => handleSplitLineItem(rowIdx, parts)}
                    onSaveDraft={() => handleSaveVectorAndRunMlAi(false, false)}
                    onFinalize={() => handleSaveVectorAndRunMlAi(true, true)}
                    onDownloadXlsx={(withImages) => handleGenerateXlsx(withImages ? 'with_image' : 'normal')}
                    saving={savingVector}
                    downloading={generating}
                  />
                </div>
              )}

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
                              <>
                                <button
                                  type="button"
                                  onClick={() => setRowImagePreviewIdx(idx)}
                                  title="View item image"
                                  className="relative group rounded overflow-hidden border border-slate-700 hover:border-cyan-400"
                                >
                                  {/* eslint-disable-next-line @next/next/no-img-element */}
                                  <img src={it.imageDataUrl} alt="" className="w-7 h-7 object-cover" />
                                  <span className="absolute inset-0 bg-black/50 opacity-0 group-hover:opacity-100 flex items-center justify-center">
                                    <Eye className="w-3 h-3 text-white" />
                                  </span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleDownloadRowImage(it, idx)}
                                  title="Download item image"
                                  className="px-1.5 py-0.5 rounded bg-cyan-900/60 hover:bg-cyan-700 text-cyan-200 border border-cyan-500/30 text-[9px] inline-flex items-center gap-0.5"
                                >
                                  <Download className="w-2.5 h-2.5" />
                                  <span>Img</span>
                                </button>
                              </>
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
            )}
          </div>
        )}

        {activeTab === 'loading' && (
          <div className="bg-slate-50 text-slate-900 border border-slate-700 rounded-2xl p-3 sm:p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-200">
              <div>
                <h2 className="text-base font-black text-slate-900">
                  1. Loading Plans Studio — Warehouse Optimizer (P1, P2... + Remaining Stock EP1, EP2, EP3...)
                </h2>
                <p className="text-xs text-slate-600">
                  Select Warehouse &amp; Container Count (e.g. 2 → <strong>P1</strong>, <strong>P2</strong>; extra warehouse containers auto-marked <strong>EP1, EP2, EP3...</strong>), set Special Compulsory Rules (<strong>Fully / Partly</strong>, Party, Container Slot, <strong>Block Goods</strong>), download Full Warehouse Loading List (.xlsx), or click <strong>Send to PL/CI →</strong> for Step 2.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setActiveTab('packing_list');
                  setPlCiViewMode('preview_pl');
                }}
                className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black shadow-sm"
              >
                Go to 3. Packing List →
              </button>
            </div>
            <MlLoadingPlanPredictor
              readOnly={false}
              canApplyToDb={userRole === 'admin' || userRole === 'developer'}
              onSendPlanToClearance={(plan: any) => {
                const mapped: LineItem[] = (plan?.items || []).map((it: any, idx: number) => {
                  const origDesc = it.english || it.commodity || 'CARGO';
                  const planQty = Number(it.plannedQty || it.remQty || 1);
                  const planWt = Number(it.plannedWeightKg || it.remWt || 10);
                  const planCbm = Number(it.plannedCbm || it.remCbm || 0.5);
                  return {
                    sno: idx + 1,
                    receipt: it.receipt || '',
                    mark: it.mainMarka || it.subMarka || '',
                    originalDescription: origDesc,
                    description: origDesc,
                    chineseName: it.chinese || '',
                    hsnCode: it.hsnCode || '',
                    uqc: 'PCS',
                    ctn: planQty,
                    qty: planQty,
                    netWtKg: Number((planWt * 0.91).toFixed(2)),
                    grossWtKg: planWt,
                    cbm: planCbm,
                    unitPriceUsd: 1.0,
                    bisRNumber: '',
                  };
                });
                const clubbedMapped = clubPackingListItems(mapped as any, true) as LineItem[];
                const planLabel = plan?.optionKey || plan?.suggestedPlanAlias || 'ML Plan';
                setItems(clubbedMapped);
                setImportedPlanLabel(planLabel);
                if (planLabel && !containerNo) {
                  setContainerNo(String(plan?.suggestedPlanAlias || planLabel));
                }
                setActiveTab('packing_list');
                setPlCiViewMode('preview_pl');
                setStatusMsg(
                  `Imported ${mapped.length} items from ${planLabel} into 3. Packing List & Invoice Workflow (Receipt #s & Original Names preserved).`
                );
              }}
            />
          </div>
        )}

        {activeTab === 'boe_tracker' && (
          <ClearanceBoeTrackerTable
            selectedContainerNo={selectedContainer || containerNo}
            onSelectContainer={(cNo) => {
              handleLoadContainer(cNo);
              setActiveTab('packing_list');
              setPlCiViewMode('preview_pl');
            }}
          />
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

      {/* Item-wise Image Lightbox Modal */}
      {rowImagePreviewIdx !== null && items[rowImagePreviewIdx] && (
        <ItemImageModal
          item={items[rowImagePreviewIdx]}
          rowIdx={rowImagePreviewIdx}
          isDelivered={isContainerDelivered}
          onClose={() => setRowImagePreviewIdx(null)}
          onReplaceImage={(dataUrl) => {
            setItems((p) => p.map((x, i) => (i === rowImagePreviewIdx ? { ...x, imageDataUrl: dataUrl } : x)));
          }}
        />
      )}
    </div>
  );
}
