'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';

type ItemInput = {
  item_name: string;
  ctn: number;
  qty: number;
  cbm: number;
  gross_wt: number;
  net_wt: number;
  clearance_rate: number;
  uqc: string;
};

const SAMPLE_ITEMS: ItemInput[] = [
  { item_name: 'WALL LIGHT FOR FURNITURE FITTING R-41256226', ctn: 45, qty: 900, cbm: 3.2, gross_wt: 580, net_wt: 512, clearance_rate: 0.85, uqc: 'KGS' },
  { item_name: 'CAR CAMERA R-41243272', ctn: 12, qty: 572, cbm: 0, gross_wt: 156, net_wt: 138.5, clearance_rate: 0.25, uqc: 'PCS' },
  { item_name: 'BABY CLOTH (MRP LESS THAN 1000 INR)', ctn: 30, qty: 1200, cbm: 4.1, gross_wt: 490, net_wt: 445, clearance_rate: 0.70, uqc: 'KGS' },
  { item_name: 'SIDE PANEL PART OF FURNITURE', ctn: 25, qty: 25, cbm: 12.5, gross_wt: 1550, net_wt: 1510, clearance_rate: 42.0, uqc: 'PCS' },
  { item_name: 'MOTORCYCLE HANDLE BAR', ctn: 20, qty: 600, cbm: 2.1, gross_wt: 520, net_wt: 490, clearance_rate: 0.55, uqc: 'PCS' },
];

export default function CustomsMlPage() {
  const [activeTab, setActiveTab] = useState<'predict' | 'vector' | 'teach'>('predict');
  const [statusData, setStatusData] = useState<any>(null);
  const [loadingStatus, setLoadingStatus] = useState(false);

  // Predict inputs
  const [excelFile, setExcelFile] = useState<File | null>(null);
  const [items, setItems] = useState<ItemInput[]>(SAMPLE_ITEMS);
  const [exchangeRate, setExchangeRate] = useState('95.9');
  const [availableBis, setAvailableBis] = useState('R-41256226');
  const [hasTestReports, setHasTestReports] = useState(false);
  const [containerPref, setContainerPref] = useState('AUTO');
  const [predLoading, setPredLoading] = useState(false);
  const [predResult, setPredResult] = useState<any>(null);
  const [predError, setPredError] = useState('');

  // Vector Search
  const [vecQuery, setVecQuery] = useState('LED WALL LIGHT');
  const [vecLoading, setVecLoading] = useState(false);
  const [vecResult, setVecResult] = useState<any>(null);

  // ZIP / Multi-Document Categorized Developer Trainer
  const [zipFile, setZipFile] = useState<File | null>(null);
  const [zipPrefix, setZipPrefix] = useState('');
  const [docCategory, setDocCategory] = useState<'cost_sheet' | 'actual_packing_list' | 'actual_chinese_sheet' | 'other_learning_doc'>('cost_sheet');
  const [trainingFiles, setTrainingFiles] = useState<File[]>([]);
  const [trainBusy, setTrainBusy] = useState(false);
  const [trainLog, setTrainLog] = useState<any>(null);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const t = new URLSearchParams(window.location.search).get('tab');
      if (t === 'teach' || t === 'vector' || t === 'predict') {
        setActiveTab(t);
      }
    }
  }, []);

  async function fetchStatus() {
    setLoadingStatus(true);
    try {
      const res = await fetch('/api/customs-ml/status');
      const data = await res.json();
      setStatusData(data);
    } catch (e) {
      console.error(e);
    } finally {
      setLoadingStatus(false);
    }
  }

  useEffect(() => {
    fetchStatus();
  }, []);

  async function handlePredictExcel() {
    if (!excelFile) return;
    setPredLoading(true);
    setPredError('');
    try {
      const fd = new FormData();
      fd.append('file', excelFile);
      fd.append('exchangeRate', exchangeRate);
      fd.append('availableBis', availableBis);
      fd.append('hasTestReports', String(hasTestReports));
      fd.append('containerPreference', containerPref);
      const res = await fetch('/api/customs-ml/predict', { method: 'POST', body: fd });
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || 'Prediction failed');
      setPredResult(data);
    } catch (e: any) {
      setPredError(e.message || 'Prediction failed');
    } finally {
      setPredLoading(false);
    }
  }

  async function handlePredictManual() {
    setPredLoading(true);
    setPredError('');
    try {
      const payload = {
        items,
        exchange_rate: Number(exchangeRate) || 95.9,
        available_bis_r_numbers: availableBis.split(',').map((s) => s.trim()).filter(Boolean),
        has_test_reports: hasTestReports,
        container_preference: containerPref,
      };
      const res = await fetch('/api/customs-ml/predict', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || 'Prediction failed');
      setPredResult(data);
    } catch (e: any) {
      setPredError(e.message || 'Prediction failed');
    } finally {
      setPredLoading(false);
    }
  }

  async function handleVectorSearch() {
    if (!vecQuery.trim()) return;
    setVecLoading(true);
    try {
      const res = await fetch(`/api/customs-ml/predict?q=${encodeURIComponent(vecQuery)}&topK=6`);
      const data = await res.json();
      setVecResult(data);
    } finally {
      setVecLoading(false);
    }
  }

  async function handleZipUpload() {
    if (!zipFile) return;
    setTrainBusy(true);
    setTrainLog(null);
    try {
      const fd = new FormData();
      fd.append('file', zipFile);
      fd.append('docCategory', 'zip_archive');
      if (zipPrefix.trim()) fd.append('prefix', zipPrefix.trim());
      const res = await fetch('/api/customs-ml/ingest-zip', { method: 'POST', body: fd });
      const data = await res.json();
      setTrainLog(data);
      await fetchStatus();
    } catch (e: any) {
      setTrainLog({ ok: false, error: e.message });
    } finally {
      setTrainBusy(false);
    }
  }

  async function handleMultiDocTrainerUpload() {
    if (trainingFiles.length === 0) return;
    setTrainBusy(true);
    setTrainLog(null);
    try {
      const fd = new FormData();
      fd.append('docCategory', docCategory);
      if (zipPrefix.trim()) fd.append('prefix', zipPrefix.trim());
      for (const f of trainingFiles) {
        fd.append('files', f);
      }
      const res = await fetch('/api/customs-ml/ingest-zip', { method: 'POST', body: fd });
      const data = await res.json();
      setTrainLog(data);
      if (data.ok) setTrainingFiles([]);
      await fetchStatus();
    } catch (e: any) {
      setTrainLog({ ok: false, error: e.message });
    } finally {
      setTrainBusy(false);
    }
  }

  async function handleRescanFolder(force = false) {
    setTrainBusy(true);
    setTrainLog(null);
    try {
      const res = await fetch('/api/customs-ml/status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force }),
      });
      const data = await res.json();
      setTrainLog(data);
      await fetchStatus();
    } catch (e: any) {
      setTrainLog({ ok: false, error: e.message });
    } finally {
      setTrainBusy(false);
    }
  }

  const summary = statusData?.latest_model_summary;
  const metrics = summary?.metrics || {};
  const counts = statusData?.db_counts || summary?.dataset || {};
  const vecInfo = statusData?.vector_index || {};

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 p-4 md:p-8">
      <div className="max-w-7xl mx-auto space-y-6">
        {/* Header */}
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 border-b border-slate-800 pb-5">
          <div>
            <div className="flex items-center gap-3">
              <h1 className="text-2xl md:text-3xl font-bold text-white">
                Customs, Loading, Packing, Risk & Duty ML Engine
              </h1>
              <span className="px-2.5 py-0.5 text-xs font-semibold rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                Vector + Multi-Task ML + MongoDB
              </span>
            </div>
            <p className="text-sm text-slate-400 mt-1">
              Trained on Invoice, Packing List, BOE PDF, BL, E-Way Bill, BIS & Test Reports. Upload ZIPs anytime to teach & update models.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Link href="/clearance" className="px-3 py-2 text-xs rounded-lg bg-sky-900/70 hover:bg-sky-800 text-sky-200 border border-sky-700/70">
              Clearance Desk
            </Link>
            <Link href="/operations" className="px-3 py-2 text-xs rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700">
              Operations Hub
            </Link>
            <button
              onClick={fetchStatus}
              disabled={loadingStatus}
              className="px-3 py-2 text-xs rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium disabled:opacity-50"
            >
              {loadingStatus ? 'Refreshing...' : 'Refresh Telemetry'}
            </button>
          </div>
        </div>

        {/* Telemetry Strip */}
        <div className="grid grid-cols-2 md:grid-cols-6 gap-3">
          <div className="bg-slate-900 border border-slate-800 rounded-xl p-3">
            <div className="text-xs text-slate-400">Shipments in DB</div>
            <div className="text-xl font-bold text-white">{counts.shipments ?? '-'}</div>
          </div>
          <div className="bg-slate-900 border border-slate-800 rounded-xl p-3">
            <div className="text-xs text-slate-400">BOE & Loading Vectors</div>
            <div className="text-xl font-bold text-cyan-400">
              {((vecInfo.boe_vectors || 0) + (vecInfo.loading_vectors || 0)).toLocaleString()}
            </div>
          </div>
          <div className="bg-slate-900 border border-slate-800 rounded-xl p-3">
            <div className="text-xs text-slate-400">HSN 8-Digit CV Acc</div>
            <div className="text-xl font-bold text-emerald-400">
              {metrics.hsn_8digit_cv_accuracy ? `${(metrics.hsn_8digit_cv_accuracy * 100).toFixed(1)}%` : '-'}
            </div>
          </div>
          <div className="bg-slate-900 border border-slate-800 rounded-xl p-3">
            <div className="text-xs text-slate-400">BCD / IGST CV Acc</div>
            <div className="text-xl font-bold text-emerald-400">
              {metrics.bcd_rate_cv_accuracy
                ? `${(metrics.bcd_rate_cv_accuracy * 100).toFixed(1)}% / ${(metrics.igst_rate_cv_accuracy * 100).toFixed(1)}%`
                : '-'}
            </div>
          </div>
          <div className="bg-slate-900 border border-slate-800 rounded-xl p-3">
            <div className="text-xs text-slate-400">BIS / Fine ROC-AUC</div>
            <div className="text-xl font-bold text-amber-400">
              {metrics.bis_required_cv_roc_auc
                ? `${metrics.bis_required_cv_roc_auc.toFixed(2)} / ${(metrics.fine_risk_cv_roc_auc || 0).toFixed(2)}`
                : '-'}
            </div>
          </div>
          <div className="bg-slate-900 border border-slate-800 rounded-xl p-3">
            <div className="text-xs text-slate-400">Uplift / CBM MAE</div>
            <div className="text-xl font-bold text-purple-400">
              {metrics.valuation_uplift_cv_mae !== undefined
                ? `${metrics.valuation_uplift_cv_mae} / ${metrics.cbm_per_ctn_cv_mae}`
                : '-'}
            </div>
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="flex gap-2 border-b border-slate-800 pb-3">
          {[
            { id: 'predict', label: '1. Predict Loading, Packing, Risk & Duty' },
            { id: 'vector', label: '2. Vector Knowledge Search' },
            { id: 'teach', label: '3. Upload ZIP & Update ML Models' },
          ].map((t) => (
            <button
              key={t.id}
              onClick={() => setActiveTab(t.id as any)}
              className={`px-4 py-2 rounded-lg text-sm font-medium transition ${
                activeTab === t.id
                  ? 'bg-indigo-600 text-white'
                  : 'bg-slate-900 text-slate-300 hover:bg-slate-800 border border-slate-800'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {/* TAB 1: PREDICT */}
        {activeTab === 'predict' && (
          <div className="space-y-6">
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
              {/* Upload Excel */}
              <div className="bg-slate-900 border border-slate-800 rounded-xl p-5 space-y-4">
                <h2 className="text-lg font-semibold text-white">Option A: Upload Packing List Excel</h2>
                <p className="text-xs text-slate-400">
                  Upload any warehouse/packing `.xlsx` or `.xlsm` file. Missing CBM, Tare, HSN, UQC, Duty Rates, Risk & Stowage Bays are predicted automatically.
                </p>
                <input
                  type="file"
                  accept=".xlsx,.xlsm"
                  onChange={(e) => setExcelFile(e.target.files?.[0] || null)}
                  className="block w-full text-xs text-slate-300 file:mr-3 file:py-2 file:px-3 file:rounded-lg file:border-0 file:bg-indigo-600 file:text-white hover:file:bg-indigo-500"
                />
                <div className="grid grid-cols-2 gap-3 text-xs">
                  <label className="space-y-1">
                    <span className="text-slate-400">Customs Ex. Rate (INR/$)</span>
                    <input
                      value={exchangeRate}
                      onChange={(e) => setExchangeRate(e.target.value)}
                      className="w-full px-2.5 py-1.5 rounded bg-slate-950 border border-slate-700 text-white"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-slate-400">Container Mode</span>
                    <select
                      value={containerPref}
                      onChange={(e) => setContainerPref(e.target.value)}
                      className="w-full px-2.5 py-1.5 rounded bg-slate-950 border border-slate-700 text-white"
                    >
                      <option value="AUTO">AUTO (Optimal)</option>
                      <option value="40HC">40HC (68 CBM)</option>
                      <option value="40GP">40GP (58 CBM)</option>
                      <option value="20GP">20GP (33 CBM)</option>
                    </select>
                  </label>
                </div>
                <label className="block space-y-1 text-xs">
                  <span className="text-slate-400">Available BIS R-Numbers (comma-separated)</span>
                  <input
                    value={availableBis}
                    onChange={(e) => setAvailableBis(e.target.value)}
                    placeholder="e.g. R-41256226, R-41243272"
                    className="w-full px-2.5 py-1.5 rounded bg-slate-950 border border-slate-700 text-white"
                  />
                </label>
                <label className="flex items-center gap-2 text-xs text-slate-300">
                  <input
                    type="checkbox"
                    checked={hasTestReports}
                    onChange={(e) => setHasTestReports(e.target.checked)}
                  />
                  Azo / Textile Lab Test Reports Attached
                </label>
                <button
                  onClick={handlePredictExcel}
                  disabled={!excelFile || predLoading}
                  className="w-full py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold text-sm disabled:opacity-40"
                >
                  {predLoading ? 'Running ML Prediction...' : 'Predict from Uploaded Excel'}
                </button>
              </div>

              {/* Manual / Sample Items Editor */}
              <div className="lg:col-span-2 bg-slate-900 border border-slate-800 rounded-xl p-5 space-y-3">
                <div className="flex items-center justify-between">
                  <h2 className="text-lg font-semibold text-white">Option B: Interactive Packing Items</h2>
                  <div className="flex gap-2">
                    <button
                      onClick={() =>
                        setItems([...items, { item_name: 'LED OFFICE LIGHT', ctn: 10, qty: 200, cbm: 0, gross_wt: 140, net_wt: 0, clearance_rate: 1.0, uqc: '' }])
                      }
                      className="px-3 py-1.5 text-xs rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700"
                    >
                      + Add Row
                    </button>
                    <button
                      onClick={handlePredictManual}
                      disabled={predLoading}
                      className="px-4 py-1.5 text-xs rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-semibold disabled:opacity-40"
                    >
                      {predLoading ? 'Running...' : 'Run ML Prediction on Table'}
                    </button>
                  </div>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="text-slate-400 border-b border-slate-800">
                      <tr>
                        <th className="py-2 pr-2">Item Description</th>
                        <th className="py-2 px-1 w-14">CTN</th>
                        <th className="py-2 px-1 w-16">QTY</th>
                        <th className="py-2 px-1 w-16">CBM</th>
                        <th className="py-2 px-1 w-16">GW kg</th>
                        <th className="py-2 px-1 w-16">NW kg</th>
                        <th className="py-2 px-1 w-16">Rate $</th>
                        <th className="py-2 pl-1 w-10"></th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70">
                      {items.map((it, idx) => (
                        <tr key={idx}>
                          <td className="py-1.5 pr-2">
                            <input
                              value={it.item_name}
                              onChange={(e) => {
                                const nxt = [...items];
                                nxt[idx] = { ...nxt[idx], item_name: e.target.value };
                                setItems(nxt);
                              }}
                              className="w-full px-2 py-1 rounded bg-slate-950 border border-slate-800 text-white"
                            />
                          </td>
                          {(['ctn', 'qty', 'cbm', 'gross_wt', 'net_wt', 'clearance_rate'] as const).map((fld) => (
                            <td key={fld} className="py-1.5 px-1">
                              <input
                                type="number"
                                step="any"
                                value={it[fld]}
                                onChange={(e) => {
                                  const nxt = [...items];
                                  nxt[idx] = { ...nxt[idx], [fld]: Number(e.target.value) };
                                  setItems(nxt);
                                }}
                                className="w-full px-1.5 py-1 rounded bg-slate-950 border border-slate-800 text-white"
                              />
                            </td>
                          ))}
                          <td className="py-1.5 pl-1">
                            <button
                              onClick={() => setItems(items.filter((_, i) => i !== idx))}
                              className="text-rose-400 hover:text-rose-300 px-1.5"
                            >
                              ×
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {predError && <div className="text-xs text-rose-400 bg-rose-500/10 border border-rose-500/30 rounded p-2">{predError}</div>}
              </div>
            </div>

            {/* Prediction Output */}
            {predResult && (
              <div className="space-y-5">
                {/* Summary KPIs */}
                <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
                  <div className="bg-slate-900 border border-slate-800 rounded-xl p-4">
                    <div className="text-xs text-slate-400">Container & Loading</div>
                    <div className="text-xl font-bold text-cyan-400 mt-1">
                      {predResult.loading_plan.containers_needed} × {predResult.loading_plan.recommended_container}
                    </div>
                    <div className="text-xs text-slate-400 mt-1">
                      {predResult.summary.total_cbm} CBM ({predResult.loading_plan.cbm_utilization_pct}%) · {predResult.summary.total_gross_wt_kg} kg
                    </div>
                  </div>
                  <div className="bg-slate-900 border border-slate-800 rounded-xl p-4">
                    <div className="text-xs text-slate-400">Assessable Value (Est.)</div>
                    <div className="text-xl font-bold text-white mt-1">
                      ₹{Number(predResult.summary.estimated_assessable_val_inr).toLocaleString()}
                    </div>
                    <div className="text-xs text-amber-400 mt-1">
                      +${predResult.summary.total_invoice_usd} USD · Uplift +{predResult.summary.predicted_avg_uplift_pct}%
                    </div>
                  </div>
                  <div className="bg-slate-900 border border-slate-800 rounded-xl p-4">
                    <div className="text-xs text-slate-400">Estimated Customs Duty</div>
                    <div className="text-xl font-bold text-emerald-400 mt-1">
                      ₹{Number(predResult.summary.estimated_duties_inr.total_duty).toLocaleString()}
                    </div>
                    <div className="text-xs text-slate-400 mt-1">
                      Effective {predResult.summary.effective_duty_pct_of_assessable}% of AV
                    </div>
                  </div>
                  <div className="bg-slate-900 border border-slate-800 rounded-xl p-4">
                    <div className="text-xs text-slate-400">Total Landed Cost</div>
                    <div className="text-xl font-bold text-indigo-400 mt-1">
                      ₹{Number(predResult.summary.estimated_total_landed_cost_inr).toLocaleString()}
                    </div>
                    <div className="text-xs text-slate-400 mt-1">
                      Incl. Goods + Duty + Risk Buffer
                    </div>
                  </div>
                  <div className="bg-slate-900 border border-slate-800 rounded-xl p-4">
                    <div className="text-xs text-slate-400">Customs Risk & Fine Prob</div>
                    <div className={`text-xl font-bold mt-1 ${
                      predResult.risk_management.risk_level === 'HIGH'
                        ? 'text-rose-400'
                        : predResult.risk_management.risk_level === 'MEDIUM'
                        ? 'text-amber-400'
                        : 'text-emerald-400'
                    }`}>
                      {predResult.risk_management.risk_level} ({(predResult.risk_management.fine_risk_probability * 100).toFixed(1)}%)
                    </div>
                    <div className="text-xs text-slate-400 mt-1">
                      Buffer: ₹{Number(predResult.summary.expected_fine_buffer_inr).toLocaleString()}
                    </div>
                  </div>
                </div>

                {/* Duty Split + Loading Bays + Risk Checklist */}
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
                  <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 space-y-2">
                    <h3 className="text-sm font-semibold text-white">Duty Breakdown (INR)</h3>
                    <div className="text-xs space-y-1.5">
                      <div className="flex justify-between"><span className="text-slate-400">BCD (Basic Customs Duty)</span><span>₹{predResult.summary.estimated_duties_inr.bcd.toLocaleString()}</span></div>
                      <div className="flex justify-between"><span className="text-slate-400">SWS (Social Welfare Surcharge)</span><span>₹{predResult.summary.estimated_duties_inr.sws.toLocaleString()}</span></div>
                      <div className="flex justify-between"><span className="text-slate-400">CAIDC (Ch. 94 Cess)</span><span>₹{predResult.summary.estimated_duties_inr.caidc.toLocaleString()}</span></div>
                      <div className="flex justify-between"><span className="text-slate-400">IGST</span><span>₹{predResult.summary.estimated_duties_inr.igst.toLocaleString()}</span></div>
                      <div className="flex justify-between border-t border-slate-800 pt-1.5 font-semibold text-emerald-400">
                        <span>Total Customs Duty</span><span>₹{predResult.summary.estimated_duties_inr.total_duty.toLocaleString()}</span>
                      </div>
                    </div>
                  </div>

                  <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 space-y-2">
                    <div className="flex justify-between items-center">
                      <h3 className="text-sm font-semibold text-white">3D Bay Loading Plan</h3>
                      <span className="text-xs text-cyan-400">Axle Balance: {predResult.loading_plan.axle_balance_score}%</span>
                    </div>
                    <div className="space-y-1.5 text-xs">
                      {predResult.loading_plan.bay_distribution.map((b: any) => (
                        <div key={b.bay} className="flex justify-between bg-slate-950 rounded px-2.5 py-1.5 border border-slate-800">
                          <span className="text-slate-300">{b.bay}</span>
                          <span className="text-slate-200 font-medium">{b.weight_kg} kg · {b.cbm} CBM</span>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 space-y-2">
                    <h3 className="text-sm font-semibold text-white">Risk & Compliance Alerts</h3>
                    <ul className="space-y-1.5 text-xs">
                      {predResult.risk_management.recommendations.map((rec: string, i: number) => (
                        <li key={i} className="bg-slate-950 border border-slate-800 rounded p-2 text-slate-300">
                          • {rec}
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>

                {/* Per-item Packing, Invoice, HSN, Risk, Duty table */}
                <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 overflow-x-auto">
                  <h3 className="text-sm font-semibold text-white mb-3">
                    Item-Wise Packing Plan, Invoice, HSN, Risk & Duty Calculation
                  </h3>
                  <table className="w-full text-xs text-left">
                    <thead className="text-slate-400 border-b border-slate-800">
                      <tr>
                        <th className="py-2 pr-2">#</th>
                        <th className="py-2 pr-2">Item & Group</th>
                        <th className="py-2 px-2">HSN / UQC</th>
                        <th className="py-2 px-2">CTN / CBM / GW</th>
                        <th className="py-2 px-2">Bay & Layer</th>
                        <th className="py-2 px-2">Assessable (Uplift)</th>
                        <th className="py-2 px-2">BCD/SWS/CAIDC/IGST</th>
                        <th className="py-2 px-2">Total Duty &amp; AVG/MIN/MAX</th>
                        <th className="py-2 pl-2">Compliance</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/80">
                      {predResult.items.map((it: any) => (
                        <tr key={it.sno} className="hover:bg-slate-800/40">
                          <td className="py-2 pr-2 text-slate-400">{it.sno}</td>
                          <td className="py-2 pr-2">
                            <div className="font-medium text-white">{it.item_name}</div>
                            <div className="text-[11px] text-slate-400">{it.packing_group}</div>
                          </td>
                          <td className="py-2 px-2">
                            <div className="font-mono text-cyan-300">{it.predicted_hsn}</div>
                            <div className="text-[11px] text-slate-400">{it.uqc} ({it.hsn_source})</div>
                          </td>
                          <td className="py-2 px-2">
                            <div>{it.ctn} CTN · {it.cbm} CBM {it.cbm_imputed && <span className="text-amber-400">(ML)</span>}</div>
                            <div className="text-[11px] text-slate-400">GW {it.gross_wt_kg} / NW {it.net_wt_kg} kg</div>
                          </td>
                          <td className="py-2 px-2">
                            <div className="text-slate-200">{it.loading_bay}</div>
                            <div className="text-[11px] text-slate-400">{it.recommended_layer}</div>
                          </td>
                          <td className="py-2 px-2">
                            <div>₹{it.estimated_assessable_val_inr.toLocaleString()}</div>
                            <div className="text-[11px] text-amber-300">{it.predicted_uplift}x uplift</div>
                          </td>
                          <td className="py-2 px-2 text-[11px]">
                            {it.rates.bcd}% / {it.rates.sws}% / {it.rates.caidc}% / {it.rates.igst}%
                          </td>
                          <td className="py-2 px-2 font-semibold text-emerald-400">
                            ₹{it.duties_inr.total_duty.toLocaleString()}
                            <div className="text-[10px] text-slate-400 font-normal">₹{it.landed_per_unit_inr}/unit</div>
                            {it.cost_tag && (
                              <div className="text-[10px] text-cyan-300 font-normal mt-0.5">
                                Est ₹{it.cost_tag.todayEstimatedPerKg}/kg · AVG ₹{it.cost_tag.pastAvgPerKg} ({it.cost_tag.avgSampleCount}x) · MIN ₹{it.cost_tag.pastMinPerKg} ({it.cost_tag.minTouchCount}x) · MAX ₹{it.cost_tag.pastMaxPerKg} ({it.cost_tag.maxTouchCount}x)
                              </div>
                            )}
                          </td>
                          <td className="py-2 pl-2 text-[11px]">
                            {it.compliance.bis_missing_alert && (
                              <div className="text-rose-400 font-medium">BIS Missing ({it.compliance.suggested_r_number || 'REQ'})</div>
                            )}
                            {it.compliance.test_report_missing_alert && (
                              <div className="text-amber-400 font-medium">Test Report Req.</div>
                            )}
                            {it.compliance.undervaluation_alert && (
                              <div className="text-orange-400 font-medium">Low Unit Price</div>
                            )}
                            {!it.compliance.bis_missing_alert && !it.compliance.test_report_missing_alert && !it.compliance.undervaluation_alert && (
                              <span className="text-emerald-400">OK</span>
                            )}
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

        {/* TAB 2: VECTOR SEARCH */}
        {activeTab === 'vector' && (
          <div className="bg-slate-900 border border-slate-800 rounded-xl p-5 space-y-4">
            <h2 className="text-lg font-semibold text-white">Semantic + Feature Vector Similarity Search</h2>
            <div className="flex gap-2">
              <input
                value={vecQuery}
                onChange={(e) => setVecQuery(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && handleVectorSearch()}
                placeholder="Enter item name (e.g. CAR CAMERA, BABY CLOTH, LED WALL LIGHT, SOFA)..."
                className="flex-1 px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-sm text-white"
              />
              <button
                onClick={handleVectorSearch}
                disabled={vecLoading}
                className="px-5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-sm font-semibold text-white"
              >
                {vecLoading ? 'Searching...' : 'Search Vectors'}
              </button>
            </div>
            {vecResult && (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div className="bg-slate-950 border border-slate-800 rounded-lg p-4">
                  <h3 className="text-sm font-semibold text-cyan-300 mb-2">Nearest BOE Items</h3>
                  <div className="space-y-2 text-xs">
                    {(vecResult.boe_matches || []).map((m: any, i: number) => (
                      <div key={i} className="p-2.5 rounded bg-slate-900 border border-slate-800 flex justify-between gap-2">
                        <div>
                          <div className="font-medium text-white">{m.item_name}</div>
                          <div className="text-slate-400">
                            {m.shipment_id} · HSN {m.hsn_code} · ${m.unit_price_usd}/{m.uqc} · BCD {m.bcd_rate}% · IGST {m.igst_rate}% · Uplift {Number(m.uplift_factor || 1).toFixed(2)}x
                          </div>
                        </div>
                        <span className="text-emerald-400 font-mono">{(m.similarity * 100).toFixed(1)}%</span>
                      </div>
                    ))}
                  </div>
                </div>
                <div className="bg-slate-950 border border-slate-800 rounded-lg p-4">
                  <h3 className="text-sm font-semibold text-amber-300 mb-2">Nearest Warehouse Packing Items</h3>
                  <div className="space-y-2 text-xs">
                    {(vecResult.loading_matches || []).map((m: any, i: number) => (
                      <div key={i} className="p-2.5 rounded bg-slate-900 border border-slate-800 flex justify-between gap-2">
                        <div>
                          <div className="font-medium text-white">{m.item_name}</div>
                          <div className="text-slate-400">
                            {m.shipment_id} ({m.warehouse}) · {Number(m.cbm_per_ctn || 0).toFixed(3)} CBM/CTN · {Number(m.gw_per_ctn || 0).toFixed(1)} kg/CTN · Tare {Number(m.tare_per_ctn || 0).toFixed(1)} kg
                          </div>
                        </div>
                        <span className="text-emerald-400 font-mono">{(m.similarity * 100).toFixed(1)}%</span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* TAB 3: TEACH & UPDATE ML */}
        {activeTab === 'teach' && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="bg-slate-900 border border-emerald-700/50 rounded-xl p-5 space-y-4">
              <h2 className="text-lg font-semibold text-emerald-300">
                Developer Multi-Document Trainer (Any Time Upload)
              </h2>
              <p className="text-xs text-slate-400">
                Upload <strong>Cost Sheets</strong>, <strong>Actual Packing Lists</strong>, <strong>Actual Chinese Loading Sheets</strong>, or <strong>Other Learning Documents (PDF/Excel/Images)</strong> directly anytime to extract vectors &amp; retrain models immediately.
              </p>
              <div className="grid grid-cols-2 gap-2 text-xs">
                {(
                  [
                    ['cost_sheet', '💰 Actual Cost Sheet'],
                    ['actual_packing_list', '📦 Actual Packing List / CI'],
                    ['actual_chinese_sheet', '🇨🇳 Actual Chinese Sheet'],
                    ['other_learning_doc', '📚 Other Learning Docs'],
                  ] as const
                ).map(([catKey, catLbl]) => (
                  <button
                    key={catKey}
                    type="button"
                    onClick={() => setDocCategory(catKey)}
                    className={`px-3 py-2 rounded-lg font-bold border text-left transition ${
                      docCategory === catKey
                        ? 'bg-emerald-600 border-emerald-400 text-white'
                        : 'bg-slate-950 border-slate-700 text-slate-300 hover:bg-slate-800'
                    }`}
                  >
                    {catLbl}
                  </button>
                ))}
              </div>
              <input
                type="file"
                multiple
                accept=".xlsx,.xlsm,.xls,.xlsb,.csv,.pdf,.txt,.json,.png,.jpg,.jpeg,.webp"
                onChange={(e) => setTrainingFiles(Array.from(e.target.files || []))}
                className="block w-full text-xs text-slate-300 file:mr-3 file:py-2 file:px-3 file:rounded-lg file:border-0 file:bg-emerald-600 file:text-white hover:file:bg-emerald-500"
              />
              {trainingFiles.length > 0 && (
                <div className="text-[11px] text-cyan-300 font-mono">
                  {trainingFiles.length} file(s): {trainingFiles.map((f) => f.name).join(', ')}
                </div>
              )}
              <input
                value={zipPrefix}
                onChange={(e) => setZipPrefix(e.target.value)}
                placeholder="Optional Container / Shipment ID (e.g. USSI-365)"
                className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-xs text-white"
              />
              <button
                onClick={handleMultiDocTrainerUpload}
                disabled={trainingFiles.length === 0 || trainBusy}
                className="w-full py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold text-sm disabled:opacity-40"
              >
                {trainBusy ? 'Extracting Vectors & Training Models...' : `Upload ${docCategory.replace(/_/g, ' ').toUpperCase()}, Save Vectors & Train`}
              </button>

              <div className="border-t border-slate-800 pt-4 space-y-3">
                <h3 className="text-sm font-semibold text-white">Or Upload Full `.zip` Folder Archive</h3>
                <input
                  type="file"
                  accept=".zip"
                  onChange={(e) => setZipFile(e.target.files?.[0] || null)}
                  className="block w-full text-xs text-slate-300 file:mr-3 file:py-2 file:px-3 file:rounded-lg file:border-0 file:bg-indigo-600 file:text-white hover:file:bg-indigo-500"
                />
                <button
                  onClick={handleZipUpload}
                  disabled={!zipFile || trainBusy}
                  className="w-full py-2.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-semibold text-sm disabled:opacity-40"
                >
                  {trainBusy ? 'Ingesting ZIP & Retraining Models...' : 'Upload ZIP Archive, Save Vectors & Retrain ML'}
                </button>
              </div>
            </div>

            <div className="bg-slate-900 border border-slate-800 rounded-xl p-5 space-y-4">
              <h2 className="text-lg font-semibold text-white">Scan `data for lerning` for New Folders</h2>
              <p className="text-xs text-slate-400">
                Whenever you drop new `USI-*` folders into `data for lerning`, click below to ingest only the new/changed folders, sync vectors to MongoDB Atlas, and retrain the ML models.
              </p>
              <div className="flex gap-3">
                <button
                  onClick={() => handleRescanFolder(false)}
                  disabled={trainBusy}
                  className="flex-1 py-2.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-semibold text-sm disabled:opacity-40"
                >
                  {trainBusy ? 'Processing...' : 'Scan New Folders & Retrain'}
                </button>
                <button
                  onClick={() => handleRescanFolder(true)}
                  disabled={trainBusy}
                  className="px-4 py-2.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs border border-slate-700 disabled:opacity-40"
                >
                  Force Full Rebuild
                </button>
              </div>
              {trainLog && (
                <pre className="text-[11px] bg-slate-950 border border-slate-800 rounded-lg p-3 overflow-auto max-h-64 text-emerald-300">
                  {JSON.stringify(trainLog, null, 2)}
                </pre>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
