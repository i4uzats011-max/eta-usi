import fs from 'fs';
import path from 'path';
import { NextRequest, NextResponse } from 'next/server';
import { getLocalCustomsDataPaths, runCustomsMlCli } from '@/lib/customsMlRunner';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export async function POST(req: NextRequest) {
  try {
    const form = await req.formData();
    const file = form.get('file') as File | null;
    if (!file) {
      return NextResponse.json({ ok: false, error: 'Please attach a .zip archive.' }, { status: 400 });
    }
    if (!file.name.toLowerCase().endsWith('.zip')) {
      return NextResponse.json({ ok: false, error: 'Only .zip archives are supported for batch folder ingestion.' }, { status: 400 });
    }

    const { uploadsDir } = getLocalCustomsDataPaths();
    fs.mkdirSync(uploadsDir, { recursive: true });
    const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
    const savedZip = path.join(uploadsDir, `${Date.now()}_${safeName}`);
    const buf = Buffer.from(await file.arrayBuffer());
    fs.writeFileSync(savedZip, buf);

    const prefix = String(form.get('prefix') || '').trim();
    const noMongo = String(form.get('noMongo') || '') === 'true';
    const args = ['ingest-zip', savedZip];
    if (prefix) args.push('--prefix', prefix);
    if (noMongo) args.push('--no-mongo');

    const result = await runCustomsMlCli(args, 300_000);
    return NextResponse.json({ ok: true, ...result });
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err?.message || 'ZIP ingestion failed' }, { status: 500 });
  }
}
