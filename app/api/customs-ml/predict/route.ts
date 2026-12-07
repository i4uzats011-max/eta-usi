import fs from 'fs';
import path from 'path';
import { NextRequest, NextResponse } from 'next/server';
import { getLocalCustomsDataPaths, runCustomsMlCli } from '@/lib/customsMlRunner';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const q = String(searchParams.get('q') || '').trim();
    const topK = String(Math.min(15, Math.max(1, Number(searchParams.get('topK') || 5))));
    if (!q) {
      return NextResponse.json({ ok: false, error: 'Missing query parameter ?q=' }, { status: 400 });
    }
    const result = await runCustomsMlCli(['query-vector', q, '--top-k', topK], 25_000);
    return NextResponse.json({ ok: true, ...result });
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err?.message || 'Vector query failed' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const { uploadsDir } = getLocalCustomsDataPaths();
  fs.mkdirSync(uploadsDir, { recursive: true });
  const contentType = req.headers.get('content-type') || '';
  const stamp = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  try {
    if (contentType.includes('multipart/form-data')) {
      const form = await req.formData();
      const file = form.get('file') as File | null;
      if (!file) {
        return NextResponse.json({ ok: false, error: 'No Excel file uploaded.' }, { status: 400 });
      }
      const ext = path.extname(file.name) || '.xlsx';
      const tmpPath = path.join(uploadsDir, `predict_${stamp}${ext}`);
      const buf = Buffer.from(await file.arrayBuffer());
      fs.writeFileSync(tmpPath, buf);

      const exrate = String(form.get('exchangeRate') || '95.9');
      const bis = String(form.get('availableBis') || '');
      const hasTr = String(form.get('hasTestReports') || '') === 'true';
      const container = String(form.get('containerPreference') || 'AUTO');

      const args = ['predict-excel', tmpPath, '--exrate', exrate, '--container', container];
      if (bis.trim()) args.push('--bis', bis.trim());
      if (hasTr) args.push('--test-report');

      try {
        const pred = await runCustomsMlCli(args, 60_000);
        return NextResponse.json({ ok: true, fileName: file.name, ...pred });
      } finally {
        try { fs.unlinkSync(tmpPath); } catch {}
      }
    }

    const body = await req.json();
    const tmpJson = path.join(uploadsDir, `predict_${stamp}.json`);
    fs.writeFileSync(tmpJson, JSON.stringify(body), 'utf-8');
    try {
      const pred = await runCustomsMlCli(['predict-json', tmpJson], 60_000);
      return NextResponse.json({ ok: true, ...pred });
    } finally {
      try { fs.unlinkSync(tmpJson); } catch {}
    }
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err?.message || 'Prediction failed' }, { status: 500 });
  }
}
