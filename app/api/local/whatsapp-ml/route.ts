import { NextRequest, NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import { isAnyAuthenticated } from '@/lib/auth';
import { connectToDatabase } from '@/lib/mongodb';
import {
  analyzeAndRespondWhatsappQuery,
  ingestWhatsappChatHistory,
  learnFromHumanArrivalNotification,
  learnWhatsappHumanReply,
  parseDispatcherWhatsappToAutoBill,
} from '@/lib/whatsappVectorMlModel';
import { runCentralMasterRecursiveController } from '@/lib/masterRecursiveMlController';
import { syncWhatsappGroupIntelligence } from '@/lib/whatsappGroupIntelligence';

function isServerNoCopyTestingMode(): boolean {
  try {
    const cfgPath = path.join(process.cwd(), 'ml_customs', 'data', 'whatsapp_bot_config.json');
    if (!fs.existsSync(cfgPath)) return false;
    const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf-8'));
    return raw?.dataSyncMode === 'no_copy';
  } catch {
    return false;
  }
}

export const dynamic = 'force-dynamic';
export const maxDuration = 240;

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
    const noCopy = body?.noCopy !== undefined ? Boolean(body.noCopy) : isServerNoCopyTestingMode();
    const accountOwnerPhone = String(body?.accountOwnerPhone || '').replace(/\D/g, '');
    const isGroupChat = Boolean(body?.isGroupChat) || /@g\.us$/i.test(String(body?.chatKey || ''));

    if (action === 'sync_group_intelligence') {
      const syncRes = await syncWhatsappGroupIntelligence({
        groups: Array.isArray(body?.groups) ? body.groups : [],
        observedMessages: Array.isArray(body?.observedMessages) ? body.observedMessages : [],
        dryRun: noCopy,
      });
      return NextResponse.json({
        success: true,
        newPendingStaffCount: syncRes.newPendingStaffCount,
        totalGroups: syncRes.totalGroups,
        totalStaffDetected: syncRes.totalStaffDetected,
        totalCustomerProfiles: syncRes.totalCustomerProfiles,
      });
    }

    if (isGroupChat && (action === 'query' || action === 'dispatcher_bill_parse')) {
      if (!noCopy && (body?.messageText || body?.senderName || body?.senderPhone)) {
        await syncWhatsappGroupIntelligence({
          groups: Array.isArray(body?.groups) ? body.groups : undefined,
          observedMessages: [
            {
              chatKey: String(body?.chatKey || ''),
              chatJid: String(body?.chatJid || body?.chatKey || ''),
              isGroup: true,
              senderPhone: body?.senderPhone ? String(body.senderPhone) : '',
              senderLid: body?.senderLid ? String(body.senderLid) : '',
              senderName: String(body?.senderName || ''),
              text: String(body?.messageText || ''),
            },
          ],
        }).catch(() => {});
      }
      return NextResponse.json({
        success: true,
        shouldReply: false,
        replyText: '',
        confidenceScore: 0,
        replySource: 'SILENT_UNCONFIDENT',
        matched: false,
        autoBillApproved: false,
        replySummary: '',
        reason: 'Group messaging disabled — personal profile numbers only (read-only observation logged).',
      });
    }

    if (action === 'ingest_chat_history') {
      const res = await ingestWhatsappChatHistory({
        items: Array.isArray(body?.items) ? body.items : [],
        accountOwnerPhone,
        noCopy,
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
        accountOwnerPhone,
        senderName: String(body?.senderName || ''),
        senderPhone: body?.senderPhone ? String(body.senderPhone) : '',
        isGroupChat: Boolean(body?.isGroupChat),
        questionText: String(body?.questionText || ''),
        humanReplyText: String(body?.humanReplyText || ''),
        imageSummary: String(body?.imageSummary || ''),
        noCopy,
      });
      return NextResponse.json({ success: true, ...res });
    }

    if (action === 'learn_arrival_notifications') {
      const res = await learnFromHumanArrivalNotification({
        chatKey: String(body?.chatKey || 'unknown'),
        senderName: String(body?.senderName || body?.chatKey || ''),
        senderPhone: body?.senderPhone ? String(body.senderPhone) : '',
        outgoingMessages: Array.isArray(body?.outgoingMessages) ? body.outgoingMessages : [],
        recentCtx: body?.recentCtx ? String(body.recentCtx) : '',
        isGroupChat: Boolean(body?.isGroupChat),
        accountOwnerPhone,
        sourceTag: body?.sourceTag || 'backfill',
        skipPersist: Boolean(body?.skipPersist),
      });
      return NextResponse.json({ success: true, ...res });
    }

    if (action === 'recursive_ml_self_improve') {
      const istHour = new Date(Date.now() + 5.5 * 3600 * 1000).getUTCHours();
      const forceRun = Boolean(body?.force);
      if (!forceRun && (istHour < 0 || istHour >= 7)) {
        return NextResponse.json({
          success: true,
          skipped: true,
          reason: 'strictly_restricted_to_12am_7am_ist_night_window',
          currentIstHour: istHour,
          allowedWindow: '00:00-07:00 IST',
        });
      }
      const res = await runCentralMasterRecursiveController({
        metaDepth: 1,
        maxMetaDepth: Math.min(3, Math.max(1, Number(body?.maxDepth || 3))),
        triggerSource: String(body?.triggerSource || 'vps_autonomous_cron'),
      });
      return NextResponse.json({ success: true, ...res });
    }

    const reply = await analyzeAndRespondWhatsappQuery({
      chatKey: String(body?.chatKey || 'unknown'),
      accountOwnerPhone,
      senderName: String(body?.senderName || ''),
      senderPhone: body?.senderPhone ? String(body.senderPhone) : '',
      messageText: String(body?.messageText || ''),
      recentChatContext: body?.recentChatContext ? String(body.recentChatContext).slice(0, 2800) : '',
      imageBase64: body?.imageBase64 ? String(body.imageBase64) : undefined,
      pdfBase64: body?.pdfBase64 ? String(body.pdfBase64) : undefined,
      pdfFileName: body?.pdfFileName ? String(body.pdfFileName) : undefined,
      audioBase64: body?.audioBase64 ? String(body.audioBase64) : undefined,
      audioMimeType: body?.audioMimeType ? String(body.audioMimeType) : undefined,
      savedMediaFiles: Array.isArray(body?.savedMediaFiles) ? body.savedMediaFiles : undefined,
      isGroupChat: Boolean(body?.isGroupChat),
      chatWasOpenedOnWhatsapp: Boolean(body?.chatWasOpenedOnWhatsapp),
      noCopy,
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
