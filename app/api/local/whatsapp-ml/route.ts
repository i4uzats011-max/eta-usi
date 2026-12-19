import { NextRequest, NextResponse } from 'next/server';
import { isAnyAuthenticated } from '@/lib/auth';
import { connectToDatabase } from '@/lib/mongodb';
import {
  analyzeAndRespondWhatsappQuery,
  ingestWhatsappChatHistory,
  learnWhatsappHumanReply,
  parseDispatcherWhatsappToAutoBill,
} from '@/lib/whatsappVectorMlModel';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * Local-Machine-Only Endpoint for the WhatsApp Web QR Bot:
 *   - Strictly rejected on Vercel (`VERCEL === '1'`) so cloud deployments never execute WhatsApp automation.
 *   - Private Access ONLY: rejects non-loopback requests unless authenticated as an Employee/Admin (`isAnyAuthenticated`).
 *   - Runs multimodal (text + image) comprehension, DB/rate lookup, strict >=0.72 confidence gate,
 *     and vector Q&A storage + passive learning from human replies.
 */
export async function POST(req: NextRequest) {
  if (process.env.VERCEL === '1') {
    return NextResponse.json(
      { error: 'WhatsApp automation runs ONLY on your local 24/7 machine — never on Vercel.' },
      { status: 403 }
    );
  }

  const host = (req.headers.get('host') || '').toLowerCase();
  const isLoopback = host.startsWith('127.0.0.1') || host.startsWith('localhost');
  if (!isLoopback && !isAnyAuthenticated(req)) {
    return NextResponse.json(
      { error: 'Private access only. Employee authentication required.' },
      { status: 401 }
    );
  }

  try {
    await connectToDatabase();
    const body = await req.json();
    const action = String(body?.action || 'query');

    if (action === 'ingest_chat_history') {
      const res = await ingestWhatsappChatHistory({
        items: Array.isArray(body?.items) ? body.items : [],
      });
      return NextResponse.json({ success: true, ...res });
    }

    if (action === 'dispatcher_bill_parse') {
      const chatKey = String(body?.chatKey || 'dispatcher');
      const res = await parseDispatcherWhatsappToAutoBill({
        chatKey,
        senderName: String(body?.senderName || ''),
        messageText: String(body?.messageText || ''),
        imageBase64: body?.imageBase64 ? String(body.imageBase64) : undefined,
        autoSaveBill: /\bbill\b/i.test(chatKey),
      });
      return NextResponse.json({ success: true, ...res });
    }

    if (action === 'learn_human_reply') {
      const res = await learnWhatsappHumanReply({
        chatKey: String(body?.chatKey || 'unknown'),
        senderName: String(body?.senderName || ''),
        questionText: String(body?.questionText || ''),
        humanReplyText: String(body?.humanReplyText || ''),
        imageSummary: String(body?.imageSummary || ''),
      });
      return NextResponse.json({ success: true, ...res });
    }

    const reply = await analyzeAndRespondWhatsappQuery({
      chatKey: String(body?.chatKey || 'unknown'),
      senderName: String(body?.senderName || ''),
      messageText: String(body?.messageText || ''),
      imageBase64: body?.imageBase64 ? String(body.imageBase64) : undefined,
      pdfBase64: body?.pdfBase64 ? String(body.pdfBase64) : undefined,
      pdfFileName: body?.pdfFileName ? String(body.pdfFileName) : undefined,
    });

    return NextResponse.json({ success: true, ...reply });
  } catch (err: any) {
    console.error('[Local WhatsApp ML Error]:', err);
    return NextResponse.json(
      { success: false, shouldReply: false, error: err?.message || 'WhatsApp ML failed' },
      { status: 500 }
    );
  }
}
