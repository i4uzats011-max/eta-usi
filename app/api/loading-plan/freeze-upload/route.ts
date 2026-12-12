import { NextRequest, NextResponse } from 'next/server';
import * as XLSX from 'xlsx';
import { connectToDatabase } from '@/lib/mongodb';
import { isClearanceUserAuthenticated, isStaffOrAdminAuthenticated } from '@/lib/auth';
import WarehouseReceipt from '@/models/WarehouseReceipt';
import DraftLoadingPlan from '@/models/DraftLoadingPlan';
import { IFrozenPlanItem } from '@/models/FrozenLoadingPlan';
import { parseMetricNumber } from '@/lib/metricUtils';
import { canonicalizeMlWarehouseName } from '@/lib/customsRulesEngine';
import { learnFromFrozenOrCustomPlan } from '@/lib/loadingPlanMlEngine';
import {
  fetchTrueAvailableWarehouseInventory,
  freezeUploadedPlanItems,
  generateLiveContainerLoadingPlan,
  listFrozenPlans,
} from '@/lib/loadingOptimizer';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

function normHeader(v: any): string {
  return String(v || '')
    .toLowerCase()
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[^a-z0-9\s/]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function findHeaderRow(rows: any[][]): { headerIdx: number; colMap: Record<string, number> } {
  const maxScan = Math.min(rows.length, 20);
  let bestIdx = -1;
  let bestScore = 0;
  let bestMap: Record<string, number> = {};

  for (let r = 0; r < maxScan; r++) {
    const row = rows[r] || [];
    const map: Record<string, number> = {};
    let score = 0;

    for (let c = 0; c < row.length; c++) {
      const h = normHeader(row[c]);
      if (!h) continue;
      if (map.receipt === undefined && /(receipt\s*no|receipt\s*#|receipt|rec\s*no|gr\s*no|entry\s*no)/.test(h) && !/date/.test(h)) {
        map.receipt = c;
        score += 5;
      } else if (map.warehouse === undefined && /^(wh|warehouse|godown|location)$/.test(h)) {
        map.warehouse = c;
        score += 2;
      } else if (map.loadedCtn === undefined && /(load.*ctn|loading\s*ctn|load.*qty|loaded\s*carton|plan.*ctn)/.test(h)) {
        map.loadedCtn = c;
        score += 3;
      } else if (map.ctn === undefined && /(^ctn$|carton|qty|quantity|pcs|pkg)/.test(h) && !/received|avail|total\s*wh/.test(h)) {
        map.ctn = c;
        score += 2;
      } else if (map.loadedCbm === undefined && /(load.*cbm|loading\s*cbm|loaded\s*vol|plan.*cbm)/.test(h)) {
        map.loadedCbm = c;
        score += 3;
      } else if (map.cbm === undefined && /(^cbm$|volume|m3|cubic)/.test(h) && !/received|avail|total\s*wh/.test(h)) {
        map.cbm = c;
        score += 2;
      } else if (map.loadedWt === undefined && /(load.*wt|load.*weight|loading\s*weight|loaded\s*kg|plan.*weight)/.test(h)) {
        map.loadedWt = c;
        score += 3;
      } else if (map.wt === undefined && /(weight|gross\s*wt|^wt$|^kg$)/.test(h) && !/received|avail|total\s*wh/.test(h)) {
        map.wt = c;
        score += 2;
      } else if (map.mainMarka === undefined && /(main\s*marka|marka|shipping\s*mark)/.test(h)) {
        map.mainMarka = c;
        score += 1;
      } else if (map.subMarka === undefined && /(sub\s*marka)/.test(h)) {
        map.subMarka = c;
        score += 1;
      } else if (map.item === undefined && /(^item$|item\s*name|commodity|product|description|goods)/.test(h)) {
        map.item = c;
        score += 1;
      } else if (map.date === undefined && /(receipt\s*date|^date$)/.test(h)) {
        map.date = c;
        score += 1;
      }
    }

    if (map.receipt !== undefined && score > bestScore) {
      bestScore = score;
      bestIdx = r;
      bestMap = map;
    }
  }

  return { headerIdx: bestIdx, colMap: bestMap };
}

/**
 * POST /api/loading-plan/freeze-upload
 * Stage-2 Workflow: User downloads optimized Excel, edits/finalizes their own Loading Plan,
 * and uploads it here to FREEZE it (status = IN_PROCESS_CHINA) BEFORE sending to China.
 * All receipt quantities in the uploaded sheet are immediately locked out of subsequent optimizations.
 */
export async function POST(req: NextRequest) {
  if (!isStaffOrAdminAuthenticated(req) && !isClearanceUserAuthenticated(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    await connectToDatabase();
    const formData = await req.formData();
    const file = formData.get('file') as File | null;
    const customPlanName = String(formData.get('plan_name') || '').trim();
    const customWarehouse = String(formData.get('warehouse') || '').trim();
    const notes = String(formData.get('notes') || '').trim();

    if (!file) {
      return NextResponse.json({ error: 'Please select an Excel (.xlsx / .xls / .csv) loading plan file.' }, { status: 400 });
    }

    const arrayBuf = await file.arrayBuffer();
    const wb = XLSX.read(Buffer.from(arrayBuf), { type: 'buffer' });

    if (!wb.SheetNames || wb.SheetNames.length === 0) {
      return NextResponse.json({ error: 'Uploaded workbook has no sheets.' }, { status: 400 });
    }

    // Prefer a sheet that isn't unassigned stock; scan sheets until we extract receipt rows
    const extractedRaw: Array<{
      receipt: string;
      warehouse: string;
      main_marka: string;
      sub_marka: string;
      commodity: string;
      date: string;
      loaded_cartons: number;
      loaded_cbm: number;
      loaded_weight_kg: number;
    }> = [];

    const candidateSheets = wb.SheetNames.filter((name) => !/unassigned|summary/i.test(name));
    const sheetsToScan = candidateSheets.length > 0 ? candidateSheets : wb.SheetNames;

    // If ALL_LOADING_PLANS sheet exists alongside individual container tabs, read ONLY ALL_LOADING_PLANS to avoid double counting!
    const allPlanSheet = sheetsToScan.find((n) => /all_loading_plans|all\s*plans/i.test(n));
    const finalSheets = allPlanSheet ? [allPlanSheet] : sheetsToScan;

    for (const sheetName of finalSheets) {
      const ws = wb.Sheets[sheetName];
      if (!ws) continue;
      const rows = XLSX.utils.sheet_to_json<any[]>(ws, { header: 1, defval: '' });
      const { headerIdx, colMap } = findHeaderRow(rows);
      if (headerIdx < 0 || colMap.receipt === undefined) continue;

      const ctnCol = colMap.loadedCtn ?? colMap.ctn;
      const cbmCol = colMap.loadedCbm ?? colMap.cbm;
      const wtCol = colMap.loadedWt ?? colMap.wt;

      for (let r = headerIdx + 1; r < rows.length; r++) {
        const row = rows[r] || [];
        const rawRec = String(row[colMap.receipt] ?? '').trim();
        if (!rawRec || /^(total|grand\s*total|subtotal|receipt\s*no|#)$/i.test(rawRec)) continue;
        // Skip section banner rows
        if (rawRec.length > 40 && !/[0-9]/.test(rawRec)) continue;

        const ctn = ctnCol !== undefined ? Math.max(0, Math.round(parseMetricNumber(row[ctnCol]))) : 0;
        const cbm = cbmCol !== undefined ? Math.max(0, parseMetricNumber(row[cbmCol])) : 0;
        const wt = wtCol !== undefined ? Math.max(0, parseMetricNumber(row[wtCol])) : 0;

        extractedRaw.push({
          receipt: rawRec,
          warehouse: colMap.warehouse !== undefined ? String(row[colMap.warehouse] || '').trim() : '',
          main_marka: colMap.mainMarka !== undefined ? String(row[colMap.mainMarka] || '').trim() : '',
          sub_marka: colMap.subMarka !== undefined ? String(row[colMap.subMarka] || '').trim() : '',
          commodity: colMap.item !== undefined ? String(row[colMap.item] || '').trim() : '',
          date: colMap.date !== undefined ? String(row[colMap.date] || '').trim() : '',
          loaded_cartons: ctn,
          loaded_cbm: cbm,
          loaded_weight_kg: wt,
        });
      }
    }

    if (extractedRaw.length === 0) {
      return NextResponse.json(
        {
          error:
            'Could not find any Receipt No. rows in the uploaded file. Please ensure the sheet has a "Receipt No." column.',
        },
        { status: 400 }
      );
    }

    // Always check live available balance (after subtracting Shipments & existing Frozen plans) before freezing!
    const liveBalanceSnapshot = await fetchTrueAvailableWarehouseInventory({
      china_synced_only: false,
      include_rnf_receipts: true,
      recent_days_only: 0,
    });
    const liveBalByNo = new Map<string, (typeof liveBalanceSnapshot.available_receipts)[0]>();
    for (const r of liveBalanceSnapshot.available_receipts) {
      liveBalByNo.set(r.receipt.trim().toUpperCase(), r);
    }

    // Also load WarehouseReceipt fallback metadata for any receipt not in active balance (to detect 0-balance vs unknown)
    const receiptNos = Array.from(new Set(extractedRaw.map((x) => x.receipt)));
    const dbReceipts = await WarehouseReceipt.find({
      receipt: { $in: receiptNos },
    })
      .select('receipt warehouse party mainMarka subMarka commodity english date quantity remainingQuantity volume remainingVolume weight remainingWeight')
      .lean();

    const dbByNo = new Map<string, any>();
    for (const d of dbReceipts as any[]) {
      dbByNo.set(String(d.receipt || '').trim().toUpperCase(), d);
    }

    const balanceWarnings: string[] = [];
    const items: IFrozenPlanItem[] = [];

    for (const row of extractedRaw) {
      const rKey = row.receipt.trim().toUpperCase();
      const liveBal = liveBalByNo.get(rKey);
      const dbDoc = dbByNo.get(rKey);

      if (dbDoc && !liveBal) {
        balanceWarnings.push(`Skipped ${row.receipt}: 0 balance remaining (already loaded or frozen in another plan).`);
        continue;
      }

      const maxAvailCtn = liveBal ? liveBal.cartons : Math.max(1, row.loaded_cartons || 1);
      const maxAvailCbm = liveBal ? liveBal.cbm : Math.max(0, row.loaded_cbm);
      const maxAvailWt = liveBal ? liveBal.weight_kg : Math.max(0, row.loaded_weight_kg);

      let loadedCtn = row.loaded_cartons > 0 ? row.loaded_cartons : maxAvailCtn;
      if (liveBal && loadedCtn > maxAvailCtn) {
        balanceWarnings.push(
          `Capped ${row.receipt}: requested ${loadedCtn} CTN, adjusted to live available balance ${maxAvailCtn} CTN.`
        );
        loadedCtn = maxAvailCtn;
      }

      const ratio = maxAvailCtn > 0 ? Math.min(1, loadedCtn / maxAvailCtn) : 1;
      let loadedCbm = row.loaded_cbm > 0 ? row.loaded_cbm : maxAvailCbm * ratio;
      let loadedWt = row.loaded_weight_kg > 0 ? row.loaded_weight_kg : maxAvailWt * ratio;

      if (liveBal && loadedCbm > maxAvailCbm + 0.05) {
        loadedCbm = maxAvailCbm * ratio;
      }
      if (liveBal && loadedWt > maxAvailWt + 1) {
        loadedWt = maxAvailWt * ratio;
      }

      const wh =
        canonicalizeMlWarehouseName(row.warehouse || liveBal?.warehouse || dbDoc?.warehouse || customWarehouse || '') ||
        'CHINA';
      items.push({
        receipt_id: liveBal?.receipt_id || (dbDoc?._id ? String(dbDoc._id) : undefined),
        receipt: row.receipt,
        warehouse: wh,
        main_marka: row.main_marka || liveBal?.main_marka || String(dbDoc?.mainMarka || ''),
        sub_marka: row.sub_marka || liveBal?.sub_marka || String(dbDoc?.subMarka || ''),
        party: liveBal?.party || String(dbDoc?.party || ''),
        commodity: row.commodity || liveBal?.commodity || String(dbDoc?.english || dbDoc?.commodity || 'GENERAL GOODS'),
        english: String(dbDoc?.english || liveBal?.commodity || row.commodity || ''),
        date: row.date || liveBal?.date || String(dbDoc?.date || ''),
        loaded_cartons: Math.max(1, Math.round(loadedCtn)),
        loaded_cbm: Math.round(loadedCbm * 1000) / 1000,
        loaded_weight_kg: Math.round(loadedWt * 100) / 100,
      });
    }

    if (items.length === 0) {
      return NextResponse.json(
        {
          error:
            balanceWarnings.length > 0
              ? `All uploaded receipts already have 0 available balance: ${balanceWarnings.slice(0, 3).join(' ')}`
              : 'No valid balance receipts found to freeze.',
          balance_warnings: balanceWarnings,
        },
        { status: 400 }
      );
    }

    const defaultName = file.name.replace(/\.(xlsx|xls|csv)$/i, '');
    const frozenRecord = await freezeUploadedPlanItems({
      plan_name: customPlanName || defaultName || 'Uploaded Final Plan',
      warehouse: customWarehouse || undefined,
      source_filename: file.name,
      notes,
      items,
    });

    // Teach ML engine immediately from this user-uploaded custom loading plan
    const mlLearning = await learnFromFrozenOrCustomPlan({
      containerPlans: [
        {
          planName: customPlanName || defaultName || 'Uploaded Final Plan',
          warehouse: customWarehouse || undefined,
          items,
        },
      ],
      sourceAction: 'freeze_uploaded_final_plan',
    }).catch((err) => {
      console.warn('[freeze-upload] Non-fatal ML learning warning:', err?.message || err);
      return null;
    });

    // Immediately re-optimize live draft preserving user's current settings so frozen goods are excluded right away!
    const existing: any = await DraftLoadingPlan.findOne({ plan_key: 'draft_loading_plan' }).lean().catch(() => null);
    const plan = await generateLiveContainerLoadingPlan({
      include_receipts: Array.isArray(existing?.include_receipts) ? existing.include_receipts : [],
      exclude_receipts: Array.isArray(existing?.exclude_receipts) ? existing.exclude_receipts : [],
      include_markas: Array.isArray(existing?.include_markas) ? existing.include_markas : [],
      exclude_markas: Array.isArray(existing?.exclude_markas) ? existing.exclude_markas : [],
      warehouse_filter: Array.isArray(existing?.warehouse_filter) ? existing.warehouse_filter : [],
      mix_warehouses: Boolean(existing?.mix_warehouses),
      split_mode: existing?.split_mode || 'EXCEPTION_ONLY',
      target_cbm: Number(existing?.target_cbm) > 0 ? Number(existing.target_cbm) : undefined,
      max_weight_kg: Number(existing?.max_weight_kg) > 0 ? Number(existing.max_weight_kg) : undefined,
      strict_target_cbm: existing?.strict_target_cbm !== false,
      goods_order_mode: existing?.goods_order_mode || 'LIFO_RECENT',
      recent_days_only: Number(existing?.recent_days_only || 0),
      china_synced_only: existing?.china_synced_only !== false,
      include_rnf_receipts: Boolean(existing?.include_rnf_receipts),
      trigger_source: 'freeze_uploaded_final_plan',
      persist_draft: true,
    });

    const [stock, frozenPlans] = await Promise.all([
      fetchTrueAvailableWarehouseInventory({
        china_synced_only: plan.china_synced_only,
        include_rnf_receipts: plan.include_rnf_receipts,
        recent_days_only: plan.recent_days_only,
      }),
      listFrozenPlans(),
    ]);

    return NextResponse.json({
      success: true,
      frozen_record: frozenRecord,
      ml_learning: mlLearning,
      matched_in_db: dbByNo.size,
      total_rows_frozen: items.length,
      balance_warnings: balanceWarnings,
      plan,
      available_receipts: stock.available_receipts,
      unverified_receipts: stock.unverified_receipts,
      available_warehouses: stock.available_warehouses,
      warehouse_totals: stock.warehouse_totals,
      stock_diagnostics: stock.diagnostics,
      frozen_plans: frozenPlans,
    });
  } catch (error: any) {
    console.error('[POST /api/loading-plan/freeze-upload] Error:', error);
    return NextResponse.json(
      { error: error?.message || 'Failed to parse and freeze uploaded loading plan' },
      { status: 500 }
    );
  }
}
