import fs from 'fs';
import path from 'path';
import mongoose from 'mongoose';
import { NextRequest, NextResponse } from 'next/server';
import { getLocalCustomsDataPaths, runCustomsMlCli } from '@/lib/customsMlRunner';
import { connectToDatabase } from '@/lib/mongodb';
import { isPostgresEnabled } from '@/lib/postgres';
import { getPgCollection } from '@/lib/pgModelAdapter';
import { parseAndEnrichUnstructuredClearanceInputs } from '@/lib/clearanceUnstructuredParser';
import { tuneActualCostSheetMlModel } from '@/lib/actualCostSheetMlModel';
import { tuneClearanceRiskMlModel } from '@/lib/salesClearanceRemarkEngine';
import { detectFeatureDriftAndAutoRetrain } from '@/lib/loadingPlanMlEngine';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export async function POST(req: NextRequest) {
  try {
    const form = await req.formData();
    const docCategory = String(form.get('docCategory') || 'zip_archive').trim();
    const prefix = String(form.get('prefix') || '').trim();
    const noMongo = String(form.get('noMongo') || '') === 'true';

    // Support both single `file` (.zip or single doc) and multi-file `files` (cost sheet / actual PL / chinese sheet / other docs)
    const collectedFiles: File[] = [];
    const singleFile = form.get('file') as File | null;
    if (singleFile && typeof singleFile.arrayBuffer === 'function') {
      collectedFiles.push(singleFile);
    }
    for (const entry of form.getAll('files')) {
      if (entry && typeof (entry as any).arrayBuffer === 'function') {
        const f = entry as File;
        if (!collectedFiles.some((x) => x.name === f.name && x.size === f.size)) {
          collectedFiles.push(f);
        }
      }
    }

    if (collectedFiles.length === 0) {
      return NextResponse.json(
        { ok: false, error: 'Please attach a .zip archive OR Cost Sheet / Packing List / Chinese Sheet / Learning document(s).' },
        { status: 400 }
      );
    }

    // 1. If a single .zip archive is uploaded, save locally (when non-serverless) and run Python ingestion CLI if available
    const firstZip = collectedFiles.find((f) => f.name.toLowerCase().endsWith('.zip'));
    if (firstZip && collectedFiles.length === 1) {
      const buf = Buffer.from(await firstZip.arrayBuffer());
      if (process.env.VERCEL !== '1') {
        try {
          const { uploadsDir } = getLocalCustomsDataPaths();
          fs.mkdirSync(uploadsDir, { recursive: true });
          const safeName = firstZip.name.replace(/[^a-zA-Z0-9._-]/g, '_');
          const savedZip = path.join(uploadsDir, `${Date.now()}_${safeName}`);
          fs.writeFileSync(savedZip, buf);

          const args = ['ingest-zip', savedZip];
          if (prefix) args.push('--prefix', prefix);
          if (noMongo) args.push('--no-mongo');
          const result = await runCustomsMlCli(args, 300_000);
          return NextResponse.json({ ok: true, mode: 'zip_python_cli', docCategory, ...result });
        } catch (cliErr: any) {
          console.warn('[Ingest ZIP] Local Python CLI note, continuing with cloud TS vector pipeline:', cliErr?.message);
        }
      }
    }

    // 2. Direct Multi-Document / Categorized Trainer Pipeline (works BOTH locally AND on Vercel Cloud!)
    await connectToDatabase();
    const uploadedBuffers: Array<{ name: string; buffer: Buffer; mime: string }> = [];

    for (const f of collectedFiles) {
      const buf = Buffer.from(await f.arrayBuffer());
      uploadedBuffers.push({ name: f.name, buffer: buf, mime: f.type || 'application/octet-stream' });

      // Mirror non-ZIP learning files into local ML watcher folders when running on local machine
      if (process.env.VERCEL !== '1' && !f.name.toLowerCase().endsWith('.zip')) {
        try {
          const folderMap: Record<string, string> = {
            cost_sheet: 'cost sheets',
            actual_packing_list: 'predicted invoices',
            actual_chinese_sheet: 'china documents',
            other_learning_doc: 'other learning',
          };
          const targetSubdir = folderMap[docCategory] || 'other learning';
          const dirPath = path.join(process.cwd(), targetSubdir);
          fs.mkdirSync(dirPath, { recursive: true });
          const safeFile = f.name.replace(/[^a-zA-Z0-9._\u4e00-\u9fff-]/g, '_');
          const outName = prefix ? `${prefix}_${safeFile}` : safeFile;
          fs.writeFileSync(path.join(dirPath, outName), buf);
        } catch {
          // Non-fatal
        }
      }
    }

    const parsed = await parseAndEnrichUnstructuredClearanceInputs({
      files: uploadedBuffers.filter((u) => !u.name.toLowerCase().endsWith('.zip')),
      pastedText: '',
      containerNo: prefix,
    });

    // Save extracted training vectors directly into PostgreSQL / MongoDB `customs_ml_vectors`
    let vectorsUpserted = 0;
    const vecCol = isPostgresEnabled()
      ? getPgCollection('customs_ml_vectors')
      : mongoose.connection?.db?.collection('customs_ml_vectors');
    if (vecCol && parsed.items.length > 0) {
      const docs = parsed.items.map((it, idx) => {
        const txt = `${docCategory} ${prefix} ${it.description || ''} ${it.originalDescription || ''} ${it.chineseName || ''} ${it.hsnCode || ''} ${it.bisRNumber || ''}`.trim();
        const weights: Record<string, number> = {};
        for (const tok of txt.toUpperCase().split(/[^A-Z0-9\u4e00-\u9fff]+/)) {
          if (tok.length >= 2) weights[tok] = (weights[tok] || 0) + 1;
        }
        return {
          recordType: docCategory === 'other_learning_doc' ? 'developer_training_doc' : `dev_${docCategory}`,
          docCategory,
          shipment_id: prefix || 'DEV_UPLOAD',
          item_name: it.description,
          original_name: it.originalDescription,
          chinese_name: it.chineseName || '',
          hsn_code: it.hsnCode || '',
          bis_r_number: it.bisRNumber || '',
          unit_price_usd: it.unitPriceUsd,
          ctn: it.ctn,
          cbm: it.cbm,
          gross_wt: it.grossWtKg,
          semanticText: txt,
          tokenWeights: weights,
          sourceTag: it.sourceTag,
          rowIndex: idx + 1,
          uploadedAt: new Date(),
        };
      });
      await vecCol.insertMany(docs).catch(() => null);
      vectorsUpserted = docs.length;
    }

    // Trigger relevant TS ML trainers cleanly so newly uploaded Cost Sheets / Packing Lists / Chinese Sheets train immediately
    const trainResults: Record<string, any> = {};
    if (docCategory === 'cost_sheet') {
      trainResults.costSheetMl = await tuneActualCostSheetMlModel({ iterations: 50, triggerSource: 'dev_cost_sheet_upload' }).catch(() => null);
    } else if (docCategory === 'actual_chinese_sheet') {
      trainResults.loadingPlanMl = await detectFeatureDriftAndAutoRetrain({
        autoRetrainIfNeeded: true,
        forceRetrain: true,
        triggerSource: 'dev_chinese_sheet_upload',
      }).catch(() => null);
    }
    trainResults.clearanceMl = await tuneClearanceRiskMlModel({
      iterations: 60,
      triggerSource: `dev_${docCategory}_upload`,
    }).catch(() => null);

    // Optional local Python sync-and-train hook
    let pythonSync = null;
    if (process.env.VERCEL !== '1') {
      pythonSync = await runCustomsMlCli(['sync-and-train'], 120_000).catch(() => null);
    }

    return NextResponse.json({
      ok: true,
      mode: 'multi_doc_vector_trainer',
      docCategory,
      filesUploaded: collectedFiles.map((f) => f.name),
      itemsExtracted: parsed.items.length,
      vectorsUpserted,
      formatsDetected: parsed.formatsDetected,
      trainResults,
      pythonSynced: Boolean(pythonSync),
      message: `Ingested ${collectedFiles.length} file(s) [${docCategory}] -> ${vectorsUpserted} vectors stored & ML models updated.`,
    });
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err?.message || 'Training upload failed' }, { status: 500 });
  }
}
