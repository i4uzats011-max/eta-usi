import { NextRequest, NextResponse } from 'next/server';
import { getAdminTokenFromRequest, verifyAdminToken, isAnyAuthenticated } from '@/lib/auth';
import { answerDatabaseRagQuestion } from '@/lib/localRagQa';
import { isOllamaReachable } from '@/lib/aiGatewayBalancer';
import { evaluateAntiScrapingRequestGuard } from '@/lib/mlAccessControlFirewall';

export const dynamic = 'force-dynamic';

/** GET: Report local Ollama & RAG readiness status (non-sensitive runtime health). */
export async function GET(req: NextRequest) {
  const authed = isAnyAuthenticated(req);
  const ollama = await isOllamaReachable();
  return NextResponse.json({
    success: true,
    authenticated: authed,
    ollama: {
      available: ollama.available,
      model: ollama.model,
    },
    capabilities: {
      publicScopedReceiptQa: true,
      internalFullDbRag: authed,
      pdfReadingAndOcr: authed,
      liveWebSearchUpdate: authed,
    },
  });
}

/**
 * POST: Role-aware Database RAG + PDF Reading + Web Search Q&A Endpoint.
 * - Supports application/json OR multipart/form-data (for PDF uploads by authenticated staff).
 * - Public callers: strictly scoped ONLY to the authorized receipts in their tracking token,
 *   masked via SUNDAYKITE codes, with zero access to global DB, PDF upload, or web updates.
 */
export async function POST(req: NextRequest) {
  try {
    const rawToken = getAdminTokenFromRequest(req);
    const authUser = rawToken ? verifyAdminToken(rawToken) : null;
    const isAuthed = authUser !== null && isAnyAuthenticated(req);
    const clientIp = req.headers.get('x-forwarded-for') || req.headers.get('x-real-ip') || 'anon';

    let question = '';
    let trackingToken: string | null = null;
    let pdfBuffer: Buffer | null = null;
    let pdfText: string | null = null;
    let useWebSearch = false;
    let persistWebUpdates = false;
    let preferLocalOllama = true;
    let modelOverride: string | null = null;

    const contentType = req.headers.get('content-type') || '';
    if (contentType.includes('multipart/form-data')) {
      if (!isAuthed) {
        return NextResponse.json(
          { success: false, error: 'Authentication required for PDF document upload & Q&A.' },
          { status: 401 },
        );
      }
      const formData = await req.formData();
      question = String(formData.get('question') || 'Summarize this PDF document and extract key items/receipts.').trim();
      useWebSearch = String(formData.get('useWebSearch') || '') === 'true';
      persistWebUpdates = String(formData.get('persistWebUpdates') || '') === 'true';
      modelOverride = formData.get('model') ? String(formData.get('model')) : null;
      const uploaded = formData.get('file');
      if (uploaded && typeof uploaded === 'object' && 'arrayBuffer' in uploaded) {
        const ab = await (uploaded as File).arrayBuffer();
        if (ab.byteLength > 15 * 1024 * 1024) {
          return NextResponse.json({ success: false, error: 'PDF file exceeds 15 MB limit.' }, { status: 400 });
        }
        pdfBuffer = Buffer.from(ab);
      }
    } else {
      const body = await req.json();
      question = String(body?.question || body?.query || body?.message || '').trim();
      trackingToken = body?.token ? String(body.token).trim() : null;
      pdfText = isAuthed && body?.pdfText ? String(body.pdfText) : null;
      useWebSearch = Boolean(isAuthed && body?.useWebSearch);
      persistWebUpdates = Boolean(isAuthed && body?.persistWebUpdates);
      preferLocalOllama = body?.preferLocalOllama !== false;
      modelOverride = isAuthed && body?.model ? String(body.model) : null;
    }

    if (!question) {
      return NextResponse.json({ success: false, error: 'Question is required.' }, { status: 400 });
    }

    const guard = evaluateAntiScrapingRequestGuard({
      clientKey: `${clientIp}:${trackingToken || ''}`,
      userAgent: req.headers.get('user-agent'),
      queryText: question,
      role: isAuthed ? authUser?.role || 'operations_head' : 'public',
    });
    if (!guard.allowed) {
      return NextResponse.json(
        { success: false, error: `Request rate/security guard triggered (${guard.reason}).`, retryAfterSec: guard.retryAfterSec },
        { status: 429 },
      );
    }

    const result = await answerDatabaseRagQuestion({
      question,
      isAuthenticated: isAuthed,
      userRole: authUser?.role || 'public',
      trackingToken,
      pdfBuffer,
      pdfText,
      useWebSearch,
      persistWebUpdates,
      preferLocalOllama,
      modelOverride,
    });

    return NextResponse.json(result);
  } catch (err: any) {
    console.error('[AI QA API Error]:', err?.message || err);
    return NextResponse.json(
      { success: false, error: err?.message || 'AI Q&A execution failed' },
      { status: 500 },
    );
  }
}
