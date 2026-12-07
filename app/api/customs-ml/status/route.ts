import fs from 'fs';
import { NextRequest, NextResponse } from 'next/server';
import { getLocalCustomsDataPaths, runCustomsMlCli } from '@/lib/customsMlRunner';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET() {
  try {
    const data = await runCustomsMlCli(['status'], 25_000);
    return NextResponse.json({ ok: true, source: 'python_cli', ...data });
  } catch (err: any) {
    // Fallback to static summary JSON if Python runtime is unavailable (e.g., serverless cloud)
    const { summaryPath, vectorMetaPath } = getLocalCustomsDataPaths();
    if (fs.existsSync(summaryPath)) {
      const summary = JSON.parse(fs.readFileSync(summaryPath, 'utf-8'));
      let vmetaInfo: any = null;
      if (fs.existsSync(vectorMetaPath)) {
        const vm = JSON.parse(fs.readFileSync(vectorMetaPath, 'utf-8'));
        vmetaInfo = {
          built_at: vm.built_at,
          vector_dim: vm.vector_dim,
          boe_vectors: (vm.boe_items || []).length,
          loading_vectors: (vm.loading_items || []).length,
          shipment_vectors: (vm.shipments || []).length,
        };
      }
      return NextResponse.json({
        ok: true,
        source: 'json_fallback',
        latest_model_summary: summary,
        vector_index: vmetaInfo,
      });
    }
    return NextResponse.json({ ok: false, error: err?.message || 'Status failed' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}));
    const args = ['sync-and-train'];
    if (body?.force) args.push('--force');
    if (body?.noMongo) args.push('--no-mongo');
    const result = await runCustomsMlCli(args, 300_000);
    return NextResponse.json({ ok: true, ...result });
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err?.message || 'Sync & retrain failed' }, { status: 500 });
  }
}
