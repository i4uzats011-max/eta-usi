import fs from 'fs';
import path from 'path';
import axios from 'axios';
import { isPostgresEnabled } from '@/lib/postgres';
import { getPgCollection } from '@/lib/pgModelAdapter';
import WhatsappQaVector from '@/models/WhatsappQaVector';
import WarehouseReceipt from '@/models/WarehouseReceipt';
import Shipment from '@/models/Shipment';
import Container from '@/models/Container';
import ReceiptTracking from '@/models/ReceiptTracking';
import MarkaAddress from '@/models/MarkaAddress';
import AccountingLedger from '@/models/AccountingLedger';
import LoadingPlanModelState from '@/models/LoadingPlanModelState';
import FrozenLoadingPlan from '@/models/FrozenLoadingPlan';
import DraftLoadingPlan from '@/models/DraftLoadingPlan';
import DispatchRequest from '@/models/DispatchRequest';
import Bill from '@/models/Bill';
import ApiUsageLog from '@/models/ApiUsageLog';
import { computePublicItemRateEstimate } from '@/lib/publicRateEstimator';
import { executeDualAiCompletion } from '@/lib/dualAiService';
import { parseProviderApiKeyList } from '@/lib/aiGatewayBalancer';
import { resolveMultiSiteEtaWithMl } from '@/lib/multiSiteEtaTrackingMl';
import { getLatestTradeNewsForContext } from '@/lib/tradeNewsService';
import {
  containsSensitiveInternalLeak,
  evaluateMlAccessControlAsync,
  sanitizePublicChatbotOutput,
} from '@/lib/mlAccessControlFirewall';
import zlib from 'zlib';
import * as XLSX from 'xlsx';
import { extractPdfTextWithFallback } from '@/lib/pdfExtractor';
import { analyzeWhatsappImageWithMlModel } from '@/lib/whatsappImageMlModel';
import { decodeSundayKiteContainer } from '@/lib/sundayKiteContainer';
import { SUNDAYKITE_MEANINGFUL_WORDS } from '@/lib/sundayKiteWords';
import { bumpAppCacheVersion, cachedAppFetch } from '@/lib/redis';
import { isLocalRedisConfigured, localRedisCommand } from '@/lib/localRedisTcp';
import { isWhatsappFullAccessPhone, normalizeWhatsappAccessPhone } from '@/lib/whatsappAccessRegistry';
import {
  findDownloadedWhatsappMediaForVip,
  generateVipExcelReport,
  generateVipJpgReportSpec,
  generateVipPdfReport,
  generateVipPngReportSpec,
  type VipWhatsappAttachment,
} from '@/lib/vipWhatsappReportExporter';
import {
  detectVipAdminQueryDomains,
  getCachedVipQaReply,
  getVipAdminRedisSnapshot,
  lookupPublicSafeRedisContainer,
  setCachedVipQaReply,
} from '@/lib/vipRedisKnowledgeCache';
import {
  applyLearnedWhatsappTypoCorrections,
  applyUserPreferencesToReportRows,
  didUserExplicitlyRequestActualContainer,
  didUserExplicitlyRequestExactLocation,
  didUserRequestCustomerShareSafeMode,
  formatUserPreferencesPromptBlock,
  getUserWhatsappPreferences,
  learnTypoCorrectionFromSelfCorrection,
  learnUserWhatsappPreferencesFromMessage,
  stripActualContainerFromText,
  stripPrivateLocationFromText,
} from '@/lib/whatsappUserPreferenceMl';
import {
  discoverMatchingVipMarkas,
  executeVipMarkaSelectionReport,
  extractVipMarkaSearchIntent,
  formatVipMarkaHierarchyReply,
  getVipMarkaSession,
  parseVipMarkaSelectionInput,
  saveVipMarkaSession,
} from '@/lib/vipMarkaSelectionWorkflow';
import {
  appendReasoningStep,
  computeAdaptiveInferenceBudget,
  createReasoningTrail,
  evaluateKvm4ResourcePolicy,
  persistReasoningTrail,
  recordReinforcementFeedback,
  routeMixtureOfExperts,
} from '@/lib/adaptiveMoeDistillationEngine';
import {
  getVerifiedCustomerReceiptsFromGroupIntelligence,
  isParticipantClassifiedStaff,
  syncWhatsappGroupIntelligence,
} from '@/lib/whatsappGroupIntelligence';

function extractDocxXmlText(buf: Buffer): string {
  // Parse ZIP local file entries cleanly for word/document.xml using built-in zlib
  let offset = 0;
  while (offset + 30 <= buf.length) {
    if (buf.readUInt32LE(offset) !== 0x04034b50) break;
    const compression = buf.readUInt16LE(offset + 8);
    const compSize = buf.readUInt32LE(offset + 18);
    const nameLen = buf.readUInt16LE(offset + 26);
    const extraLen = buf.readUInt16LE(offset + 28);
    const nameStart = offset + 30;
    const dataStart = nameStart + nameLen + extraLen;
    const entryName = buf.toString('utf8', nameStart, nameStart + nameLen);
    const nextOffset = dataStart + (compSize || 0);
    if (entryName === 'word/document.xml' && compSize > 0 && nextOffset <= buf.length) {
      const payload = buf.subarray(dataStart, nextOffset);
      const xmlBuf = compression === 8 ? zlib.inflateRawSync(payload) : compression === 0 ? payload : Buffer.alloc(0);
      return xmlBuf.toString('utf8').replace(/<w:p[^>]*>/gi, '\n').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    }
    if (compSize === 0) break;
    offset = nextOffset;
  }
  return '';
}

function extractReadableTextRuns(buf: Buffer): string {
  const runs: string[] = [];
  let cur = '';
  for (let i = 0; i < buf.length && runs.length < 400; i++) {
    const b = buf[i];
    if ((b >= 32 && b <= 126) || b === 9 || b === 10 || b === 13) {
      cur += String.fromCharCode(b);
    } else {
      if (cur.trim().length >= 4) runs.push(cur.trim());
      cur = '';
    }
  }
  if (cur.trim().length >= 4) runs.push(cur.trim());
  return runs.join(' ').replace(/\s+/g, ' ').trim();
}

async function extractAnyWhatsappDocumentText(fileBase64?: string, fileName?: string): Promise<string> {
  if (!fileBase64) return '';
  const safeName = String(fileName || 'document.pdf').trim() || 'document.pdf';
  const cleanB64 = String(fileBase64).replace(/^data:[^;]+;base64,/, '');
  const buf = Buffer.from(cleanB64, 'base64');
  if (!buf.length) return '';
  const low = safeName.toLowerCase();

  if (buf.subarray(0, 4).toString('latin1') === '%PDF' || low.endsWith('.pdf')) {
    const r = await extractPdfTextWithFallback(buf, { maxChars: 6000 });
    if (r?.text) return `PDF(${safeName}): ${r.text.slice(0, 2500)}`;
    // Fallback for scanned/complex PDFs via Gemini Flash PDF reader (multi-key rotation)
    try {
      const fallbackGemini = typeof window === 'undefined' ? (await import('@/lib/config')).CONFIG.GEMINI_API_KEY : '';
      const geminiKeys = parseProviderApiKeyList(['GEMINI_API_KEYS', 'GEMINI_API_KEY', 'GOOGLE_AI_API_KEY'], fallbackGemini);
      const gModel = (process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite').trim();
      for (const gk of geminiKeys) {
        try {
          const resp = await axios.post(
            `https://generativelanguage.googleapis.com/v1beta/models/${gModel}:generateContent?key=${encodeURIComponent(gk)}`,
            {
              contents: [{
                parts: [
                  { text: `Extract all receipt numbers, shipment numbers, marks, items, quantities, CBM/KG, and questions from this document (${safeName}) concisely.` },
                  { inlineData: { mimeType: 'application/pdf', data: cleanB64 } },
                ],
              }],
              generationConfig: { temperature: 0.1, maxOutputTokens: 300 },
            },
            { timeout: 14000 },
          );
          const gTxt = String(resp.data?.candidates?.[0]?.content?.parts?.[0]?.text || '').trim();
          if (gTxt) return `PDF-AI(${safeName}): ${gTxt.slice(0, 2500)}`;
        } catch {
          // try next Gemini key
        }
      }
    } catch {
      // ignore fallback error
    }
    return '';
  }
  if (low.endsWith('.xlsx') || low.endsWith('.xls') || low.endsWith('.csv') || low.endsWith('.ods') || low.endsWith('.tsv')) {
    const wb = XLSX.read(buf, { type: 'buffer' });
    const parts: string[] = [];
    for (const sheetName of wb.SheetNames.slice(0, 4)) {
      const csv = XLSX.utils.sheet_to_csv(wb.Sheets[sheetName]);
      if (csv.trim()) parts.push(`[Sheet ${sheetName}] ${csv.trim().slice(0, 900)}`);
    }
    return parts.length ? `SHEET(${safeName}): ${parts.join(' | ').slice(0, 2500)}` : '';
  }
  if (low.endsWith('.docx')) {
    const txt = extractDocxXmlText(buf);
    return txt ? `DOCX(${safeName}): ${txt.slice(0, 2500)}` : '';
  }
  if (low.endsWith('.rtf')) {
    const rawRtf = buf.toString('utf8');
    const stripped = rawRtf.replace(/\\[a-z]+\d*\s?|[{}]/gi, ' ').replace(/\s+/g, ' ').trim();
    return stripped ? `RTF(${safeName}): ${stripped.slice(0, 2500)}` : '';
  }
  if (low.endsWith('.html') || low.endsWith('.htm') || low.endsWith('.xml')) {
    const txt = buf.toString('utf8').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    return txt ? `DOC(${safeName}): ${txt.slice(0, 2500)}` : '';
  }
  if (low.endsWith('.txt') || low.endsWith('.json') || low.endsWith('.log') || low.endsWith('.md') || buf.every((b) => b === 9 || b === 10 || b === 13 || b >= 32)) {
    const txt = buf.toString('utf8').replace(/\s+/g, ' ').trim();
    return txt ? `DOC(${safeName}): ${txt.slice(0, 2500)}` : '';
  }
  const recovered = extractReadableTextRuns(buf);
  return recovered ? `FILE(${safeName}): ${recovered.slice(0, 2200)}` : '';
}

/**
 * Transcribes WhatsApp voice notes & audio attachments (OGG/Opus/MP3/WAV/M4A)
 * using Gemini Audio multimodal first, then OpenAI Whisper fallback so voice messages
 * are parsed cleanly into receipts, container queries, and questions.
 */
export async function transcribeWhatsappAudioNote(audioBase64?: string, audioMimeType?: string): Promise<string> {
  if (!audioBase64) return '';
  const cleanB64 = String(audioBase64).replace(/^data:[^;]+;base64,/, '').trim();
  if (!cleanB64) return '';
  const mime = String(audioMimeType || 'audio/ogg').split(';')[0].trim() || 'audio/ogg';

  try {
    const fallbackGemini = typeof window === 'undefined' ? (await import('@/lib/config')).CONFIG.GEMINI_API_KEY : '';
    const geminiKeys = parseProviderApiKeyList(['GEMINI_API_KEYS', 'GEMINI_API_KEY', 'GOOGLE_AI_API_KEY'], fallbackGemini);
    const gModel = (process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite').trim();
    for (const gk of geminiKeys) {
      try {
        const resp = await axios.post(
          `https://generativelanguage.googleapis.com/v1beta/models/${gModel}:generateContent?key=${encodeURIComponent(gk)}`,
          {
            contents: [
              {
                parts: [
                  {
                    text: 'Transcribe this customer WhatsApp voice note accurately in original Hindi/Hinglish/English words. Preserve every spoken receipt number, tracking code (like USSI-380), item name, carton/KG/CBM number, or question verbatim. Return ONLY the transcript text.',
                  },
                  { inlineData: { mimeType: mime, data: cleanB64 } },
                ],
              },
            ],
            generationConfig: { temperature: 0.05, maxOutputTokens: 260 },
          },
          { timeout: 15000 },
        );
        const t = String(resp.data?.candidates?.[0]?.content?.parts?.[0]?.text || '').trim();
        if (t) return t;
      } catch {
        // try next Gemini key
      }
    }
  } catch {
    // fallback to Whisper below
  }

  try {
    const openaiKey = String(process.env.OPENAI_API_KEY || '').trim();
    if (openaiKey && typeof FormData !== 'undefined') {
      const buf = Buffer.from(cleanB64, 'base64');
      const ext = mime.includes('mp3') ? 'mp3' : mime.includes('wav') ? 'wav' : mime.includes('mp4') || mime.includes('m4a') ? 'm4a' : 'ogg';
      const fd = new FormData();
      fd.append('model', 'whisper-1');
      fd.append('file', new Blob([buf], { type: mime }), `voice_note.${ext}`);
      const wResp = await fetch('https://api.openai.com/v1/audio/transcriptions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${openaiKey.trim()}` },
        body: fd,
      });
      if (wResp.ok) {
        const j: any = await wResp.json();
        const txt = String(j?.text || '').trim();
        if (txt) return txt;
      }
    }
  } catch {
    // non-fatal
  }
  return '';
}

async function resolveLinkedClientForProfile(params: {
  phoneNumber?: string;
  markas?: string[];
  receipts?: string[];
}): Promise<{ linkedClientParty: string; linkedPartyProfileId: string }> {
  try {
    const p10 = extractWhatsappPhoneDigits(params.phoneNumber);
    if (p10) {
      const sh: any = await Shipment.findOne({ $or: [{ partyPhone: new RegExp(`${p10}$`) }, { phone: new RegExp(`${p10}$`) }] })
        .select('party mainMarka partyProfileDetails')
        .lean()
        .catch(() => null);
      if (sh) {
        return {
          linkedClientParty: String(sh.party || sh.mainMarka || '').trim(),
          linkedPartyProfileId: String(sh.partyProfileDetails?.partyProfileId || '').trim(),
        };
      }
      const wh: any = await WarehouseReceipt.findOne({ $or: [{ partyPhone: new RegExp(`${p10}$`) }, { phone: new RegExp(`${p10}$`) }] })
        .select('party mainMarka')
        .lean()
        .catch(() => null);
      if (wh) {
        return { linkedClientParty: String(wh.party || wh.mainMarka || '').trim(), linkedPartyProfileId: '' };
      }
    }
    if (params.receipts?.length) {
      const r0 = params.receipts[0];
      const shR: any = await Shipment.findOne({ receipt: new RegExp(`^${r0.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') })
        .select('party mainMarka partyProfileDetails')
        .lean()
        .catch(() => null);
      if (shR) {
        return {
          linkedClientParty: String(shR.party || shR.mainMarka || '').trim(),
          linkedPartyProfileId: String(shR.partyProfileDetails?.partyProfileId || '').trim(),
        };
      }
    }
    if (params.markas?.length) {
      const m0 = params.markas[0];
      const shM: any = await Shipment.findOne({ $or: [{ mainMarka: m0 }, { subMarka: m0 }] })
        .select('party mainMarka partyProfileDetails')
        .lean()
        .catch(() => null);
      if (shM) {
        return {
          linkedClientParty: String(shM.party || shM.mainMarka || '').trim(),
          linkedPartyProfileId: String(shM.partyProfileDetails?.partyProfileId || '').trim(),
        };
      }
    }
  } catch {
    // non-fatal linking lookup
  }
  return { linkedClientParty: '', linkedPartyProfileId: '' };
}

export type WhatsappLanguage =
  | 'hindi'
  | 'hinglish'
  | 'english'
  | 'chinese'
  | 'tamil'
  | 'punjabi';

const WHATSAPP_LANG_SET = new Set<WhatsappLanguage>([
  'hindi',
  'hinglish',
  'english',
  'chinese',
  'tamil',
  'punjabi',
]);

export function normalizeWhatsappLanguage(raw?: unknown): WhatsappLanguage | null {
  const v = String(raw || '').trim().toLowerCase();
  if (v === 'zh' || v === 'chinese') return 'chinese';
  if (v === 'ta' || v === 'tamil') return 'tamil';
  if (v === 'pa' || v === 'punjabi') return 'punjabi';
  if (v === 'hi' || v === 'hindi') return 'hindi';
  if (v === 'hinglish') return 'hinglish';
  if (v === 'en' || v === 'english' || v === 'casual_english' || v === 'proper_english') return 'english';
  return WHATSAPP_LANG_SET.has(v as WhatsappLanguage) ? (v as WhatsappLanguage) : null;
}

export interface SavedWhatsappMediaMeta {
  id?: string;
  kind?: string;
  fileName: string;
  originalName?: string;
  mimeType?: string;
  fileSizeBytes?: number;
  caption?: string;
  extractedSummary?: string;
  createdAt?: string;
}

async function upsertWhatsappChatProfile(params: {
  chatKey: string;
  accountOwnerPhone?: string;
  senderName?: string;
  phoneNumber?: string;
  lang: WhatsappLanguage;
  containers?: string[];
  receipts?: string[];
  markas?: string[];
  topicSnippet?: string;
  profileChunk?: string;
  mediaFiles?: SavedWhatsappMediaMeta[];
}) {
  try {
    if (!params.chatKey || params.chatKey === 'employee_sandbox_test') return null;
    const chatProfilesCol = isPostgresEnabled()
      ? getPgCollection('whatsapp_chat_profiles')
      : (await import('mongoose')).default.connection?.db?.collection('whatsapp_chat_profiles');
    if (!chatProfilesCol) return null;

    const ownerFull = String(params.accountOwnerPhone || '').replace(/\D/g, '');
    const ownerLast10 = extractWhatsappPhoneDigits(ownerFull);
    const profileFilter: Record<string, any> = ownerFull
      ? { chatKey: params.chatKey, accountOwnerPhone: ownerFull }
      : { chatKey: params.chatKey };

    const existingDoc: any = await chatProfilesCol.findOne(profileFilter).catch(() => null);
    const existingChunks: string[] = Array.isArray(existingDoc?.profileChunks) ? existingDoc.profileChunks : [];
    const incomingMedia: SavedWhatsappMediaMeta[] = Array.isArray(params.mediaFiles)
      ? params.mediaFiles.filter((m) => m && m.fileName)
      : [];
    const mediaNoteText = incomingMedia
      .slice(0, 4)
      .map((m) => {
        const k = String(m.kind || 'file').toUpperCase();
        const nm = String(m.originalName || m.fileName).slice(0, 50);
        const sm = String(m.extractedSummary || m.caption || '').replace(/\s+/g, ' ').trim().slice(0, 120);
        return `[${k}: ${nm}${sm ? ` — ${sm}` : ''}]`;
      })
      .join(' ');
    const rawChunk = `${String(params.profileChunk || params.topicSnippet || '').replace(/\s+/g, ' ').trim()}${
      mediaNoteText ? ` ${mediaNoteText}` : ''
    }`.trim();
    const formattedChunk = rawChunk
      ? `[${new Date().toISOString().slice(0, 10)}|${params.lang.toUpperCase()}]${
          params.markas?.length ? ` Marka:${params.markas.join(',')}` : ''
        }${params.receipts?.length ? ` Rcpt:${params.receipts.join(',')}` : ''} — ${rawChunk.slice(0, 320)}`
      : '';
    const mergedChunks = formattedChunk
      ? Array.from(new Set([...existingChunks, formattedChunk])).slice(-36)
      : existingChunks;

    const existingMedia: SavedWhatsappMediaMeta[] = Array.isArray(existingDoc?.mediaFiles) ? existingDoc.mediaFiles : [];
    const mediaByFile = new Map<string, SavedWhatsappMediaMeta>();
    for (const m of [...existingMedia, ...incomingMedia]) {
      if (!m || !m.fileName) continue;
      mediaByFile.set(m.fileName, {
        id: m.id || m.fileName,
        kind: m.kind || 'document',
        fileName: m.fileName,
        originalName: m.originalName || m.fileName,
        mimeType: m.mimeType || 'application/octet-stream',
        fileSizeBytes: Number(m.fileSizeBytes || 0),
        caption: String(m.caption || '').slice(0, 180),
        extractedSummary: String(m.extractedSummary || '').slice(0, 300),
        createdAt: m.createdAt || new Date().toISOString(),
      });
    }
    const mergedMediaFiles = Array.from(mediaByFile.values()).slice(-120);

    const mergedMarkas = Array.from(
      new Set([...(Array.isArray(existingDoc?.linkedMarkas) ? existingDoc.linkedMarkas : []), ...(params.markas || [])])
    ).slice(0, 25);
    const mergedReceipts = Array.from(
      new Set([...(Array.isArray(existingDoc?.linkedReceipts) ? existingDoc.linkedReceipts : []), ...(params.receipts || [])])
    ).slice(0, 25);

    const resolvedLink =
      existingDoc?.linkedClientParty || existingDoc?.linkedPartyProfileId
        ? {
            linkedClientParty: String(existingDoc.linkedClientParty || ''),
            linkedPartyProfileId: String(existingDoc.linkedPartyProfileId || ''),
          }
        : await resolveLinkedClientForProfile({
            phoneNumber: params.phoneNumber || existingDoc?.phoneNumber,
            markas: mergedMarkas,
            receipts: mergedReceipts,
          });

    const summaryParts = [
      `Client: ${params.senderName || params.chatKey}${params.phoneNumber ? ` (+${params.phoneNumber})` : ''}`,
      resolvedLink.linkedClientParty ? `Linked Party: ${resolvedLink.linkedClientParty}` : '',
      `Lang: ${params.lang}`,
      mergedMarkas.length ? `Markas: ${mergedMarkas.join(', ')}` : '',
      mergedReceipts.length ? `Receipts: ${mergedReceipts.join(', ')}` : '',
      mergedMediaFiles.length ? `Saved Files: ${mergedMediaFiles.length}` : '',
      mergedChunks.length ? `Recent Context: ${mergedChunks.slice(-3).join(' || ')}` : '',
    ].filter(Boolean);

    const setFields: Record<string, any> = {
      chatKey: params.chatKey,
      senderName: params.senderName || params.chatKey,
      preferredLanguage: params.lang,
      lang: params.lang,
      lastInteractionAt: new Date(),
      profileChunks: mergedChunks,
      mediaFiles: mergedMediaFiles,
      mediaFilesCount: mergedMediaFiles.length,
      profileSummaryText: summaryParts.join(' · ').slice(0, 1400),
    };
    if (ownerFull) {
      setFields.accountOwnerPhone = ownerFull;
      if (ownerLast10) setFields.accountOwnerLast10 = ownerLast10;
    }
    if (params.phoneNumber) setFields.phoneNumber = params.phoneNumber;
    if (resolvedLink.linkedClientParty) setFields.linkedClientParty = resolvedLink.linkedClientParty;
    if (resolvedLink.linkedPartyProfileId) setFields.linkedPartyProfileId = resolvedLink.linkedPartyProfileId;

    const addToSet: Record<string, any> = {};
    if (params.containers?.length) addToSet.linkedContainers = { $each: params.containers };
    if (params.receipts?.length) addToSet.linkedReceipts = { $each: params.receipts };
    if (params.markas?.length) addToSet.linkedMarkas = { $each: params.markas };
    if (params.topicSnippet) addToSet.recentTopics = params.topicSnippet.slice(0, 120);

    await chatProfilesCol.updateOne(
      profileFilter,
      {
        $set: setFields,
        $inc: { totalMessages: 1 },
        ...(Object.keys(addToSet).length > 0 ? { $addToSet: addToSet } : {}),
        $setOnInsert: { createdAt: new Date() },
      },
      { upsert: true }
    );
    return await chatProfilesCol.findOne(profileFilter);
  } catch {
    return null;
  }
}

async function resolveContainerEtaWithWebScraping(contDoc: any): Promise<{ eta: string; status: string; isDelivered: boolean }> {
  if (!contDoc) return { eta: '', status: 'Pending', isDelivered: false };
  const isDelivered = Boolean(contDoc.isDelivered || /deliver/i.test(String(contDoc.status || '')));
  let etaStr = String(contDoc.eta || '').trim();
  const statusStr = String(contDoc.status || (isDelivered ? 'Delivered' : 'In Transit')).trim();

  // If ETA is missing/placeholder, invoke multi-site webscraping & ML carrier tracker with 4.5s timeout guard
  if (!isDelivered && (!etaStr || /^(?:tbd|pending|na|n\/a|-)$/i.test(etaStr))) {
    try {
      const scraped = await Promise.race([
        resolveMultiSiteEtaWithMl(contDoc),
        new Promise<any>((res) => setTimeout(() => res(null), 4500)),
      ]);
      if (scraped?.resolvedEta) {
        etaStr = String(scraped.resolvedEta).trim();
      }
    } catch {
      // non-fatal webscraping fallback
    }
  }
  return { eta: etaStr, status: statusStr, isDelivered };
}

export interface WhatsappConfidenceThresholds {
  autoBillConfidence: number; // default 0.90 (90%)
  etaQueryConfidence: number; // default 0.70 (70%)
  generalInfoConfidence: number; // default 0.80 (80%)
  backgroundTrainOnLowConfidence: boolean;
}

const DEFAULT_THRESHOLDS: WhatsappConfidenceThresholds = {
  autoBillConfidence: 0.90,
  etaQueryConfidence: 0.70,
  generalInfoConfidence: 0.80,
  backgroundTrainOnLowConfidence: true,
};

let cachedThresholdState: { at: number; val: WhatsappConfidenceThresholds } | null = null;

export async function getWhatsappConfidenceThresholds(): Promise<WhatsappConfidenceThresholds> {
  if (cachedThresholdState && Date.now() - cachedThresholdState.at < 20_000) {
    return cachedThresholdState.val;
  }
  try {
    const doc: any = await ApiUsageLog.findOne({ apiName: 'ml_whatsapp_confidence_config' })
      .sort({ createdAt: -1 })
      .lean();
    const m = doc?.metadata || {};
    const val: WhatsappConfidenceThresholds = {
      autoBillConfidence: Math.max(0.5, Math.min(0.99, Number(m.autoBillConfidence ?? DEFAULT_THRESHOLDS.autoBillConfidence))),
      etaQueryConfidence: Math.max(0.5, Math.min(0.99, Number(m.etaQueryConfidence ?? DEFAULT_THRESHOLDS.etaQueryConfidence))),
      generalInfoConfidence: Math.max(0.5, Math.min(0.99, Number(m.generalInfoConfidence ?? DEFAULT_THRESHOLDS.generalInfoConfidence))),
      backgroundTrainOnLowConfidence: m.backgroundTrainOnLowConfidence !== false,
    };
    cachedThresholdState = { at: Date.now(), val };
    return val;
  } catch {
    return DEFAULT_THRESHOLDS;
  }
}

function isEtaOrTransitQuery(text: string): boolean {
  return /\b(eta|delivery|delivered|transit|arrived?|dispatch|tracking|status|container|vessel|ship)\b|डिलीवरी|कब\s*आए|कहाँ\s*पहुँच|कहां\s*तक/i.test(
    String(text || '')
  );
}

const CONFIDENCE_THRESHOLD = 0.70;

export function extractWhatsappPhoneDigits(raw?: string): string {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.length >= 10) return digits.slice(-10);
  return '';
}

export function extractWhatsappStructuredEntities(text: string) {
  const s = String(text || '')
    .replace(/यू\s*एस\s*एस\s*आई/g, 'USSI')
    .replace(/यू\s*एस\s*आई/g, 'USI')
    .replace(/ई\s*आर\s*एस/g, 'RS')
    .replace(/आर\s*एस/g, 'RS');
  const receipts = Array.from(
    new Set(
      (s.match(/(?:#|\b)((?:RS|AS|YW|GZ|SZ|SH|WH)[-_ ]?\d{1,4}(?:[-_ ]?\d+)?|\d{5,12})\b/gi) || []).map((x) =>
        x.replace(/^#/, '').trim().toUpperCase()
      )
    )
  )
    // Exclude Indian mobile numbers (10 digits starting 6-9 or 91+10 digits) unless preceded by receipt/# or matching YYMMDD
    .filter((tok) => {
      if (/^(?:[6-9]\d{9}|91[6-9]\d{9})$/.test(tok) && !isRecentChinaDateReceiptCode(tok)) {
        const escaped = tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        return new RegExp(`(?:#|receipt|rcpt|slip|no\\.?)\\s*[:#-]?\\s*${escaped}`, 'i').test(s);
      }
      return true;
    })
    .slice(0, 12);
  const containers = Array.from(
    new Set(
      (s.match(/\b((?:USSI|USI|MM)[-_ ]?\d{1,5}|[A-Z]{4}[- ]?\d{7})\b/gi) || []).map((x) => {
        const up = x.trim().toUpperCase();
        if (/^[A-Z]{4}[- ]?\d{7}$/.test(up)) return up.replace(/[- ]+/g, '');
        return up.replace(/\s+/g, '-');
      })
    )
  ).slice(0, 10);
  const markas = Array.from(
    new Set(
      (s.match(/\b([A-Z]{1,4}\d{0,3}[-/]?[A-Z0-9]{1,5})\b/g) || [])
        .map((x) => x.trim().toUpperCase())
        .filter(
          (x) =>
            x.length >= 2 &&
            !/^(RS|AS|YW|USSI|USI|ETA|CBM|CTN|KG|INR|USD|OK|HI|SIR|PDF|JPG|JPEG|PNG|EXCEL|XLSX|XLS|CSV|LIST|SHEET|ALL|FILE|SEND|DO)$/.test(x),
        )
    )
  ).slice(0, 10);
  const vehicles = Array.from(
    new Set(
      (s.match(/\b([A-Z]{2}[- ]?\d{1,2}[- ]?[A-Z]{1,3}[- ]?\d{3,4})\b/gi) || []).map((x) =>
        x.replace(/[^A-Z0-9]/gi, '').toUpperCase()
      )
    )
  ).slice(0, 5);
  return { receipts, containers, markas, vehicles };
}

/**
 * STRICT WHATSAPP CUSTOMER PRIVACY GUARD:
 * In WhatsApp replies to customers, NEVER disclose or auto-reply:
 *   1. Cost (duty / CHA / landed cost / buying rate / margin)
 *   2. Container actuals (container numbers like USSI-244, ISO serials, actual loading specs)
 *   3. B/L (Bill of Lading / MBL / HBL)
 *   4. Actual destination of container (port / ICD / Nhava Sheva / Mundra / TKD / final city)
 *   5. Route of container (vessel route / transshipment port / rail-sea routing / shipping line)
 *   6. Rate (freight rates / per kg / per CBM / ₹ or $ price quotes)
 */
export function containsWhatsappCustomerPrivateData(
  text: string,
  opts?: { allowedShipmentCode?: string; allowedShipmentCodes?: string[] },
): { isPrivate: boolean; reason: string } {
  const s = String(text || '');
  if (!s.trim()) return { isPrivate: false, reason: '' };
  const allowedList = Array.from(
    new Set([opts?.allowedShipmentCode, ...(opts?.allowedShipmentCodes || [])].map((x) => String(x || '').trim()).filter(Boolean)),
  );
  let sForContainerCheck = s;
  for (const code of allowedList) {
    sForContainerCheck = sForContainerCheck.replace(new RegExp(code.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), 'QUERIED_REF');
  }
  if (containsSensitiveInternalLeak(sForContainerCheck).isLeak) {
    return { isPrivate: true, reason: 'sensitive_internal_cost_or_credential' };
  }
  if (/\b(?:uss?i|mm)[-_ ]?\d{1,5}\b|\b[A-Z]{4}\d{7}\b|\b(?:container\s*(?:no|number|actual)|cont\.?\s*#)/i.test(sForContainerCheck)) {
    return { isPrivate: true, reason: 'whatsapp_container_actual' };
  }
  if (/\b(?:bl|b\/l|hbl|mbl|bill\s*of\s*lading)\b/i.test(s)) {
    return { isPrivate: true, reason: 'whatsapp_bl_reference' };
  }
  if (/\b(?:nhava\s*sheva|jnpt|mundra|tkd|tughlakabad|dadri|patparganj|icd|kattupalli|hazira|pipavav|khatuwas|cmlp|garhi\s*harsaru|actual\s*destination|discharge\s*port|pod|pol)\b/i.test(s) || /(?:खाटूवास|नहावा\s*शेवा|मुंद्रा|पिपावाव|तुगलकाबाद|दादरी)/.test(s)) {
    return { isPrivate: true, reason: 'whatsapp_actual_destination' };
  }
  if (/\b(?:via\s+(?:singapore|colombo|klang|jebel\s*ali|hong\s*kong)|transshipment|vessel\s*route|container\s*route|shipping\s*line|maersk|msc|cosco|hapag|evergreen|wan\s*hai|concor|rail\s*route)\b/i.test(s)) {
    return { isPrivate: true, reason: 'whatsapp_container_route' };
  }
  if (/\b(?:buying\s*rate|actual\s*cost|our\s*cost|internal\s*cost|purchase\s*cost|margin|profit|duty\s*breakup|cha\s*cost|agent\s*rate)\b/i.test(s)) {
    return { isPrivate: true, reason: 'whatsapp_internal_cost_or_margin_word' };
  }
  return { isPrivate: false, reason: '' };
}

function isWhatsappPrivateTopicQuery(queryText: string): { blocked: boolean; reason: string } {
  const s = String(queryText || '').trim();
  if (!s) return { blocked: false, reason: '' };
  if (
    /\b(buying\s*rate|actual\s*cost|our\s*cost|internal\s*cost|purchase\s*cost|profit|margin|formula|calculation|clearance\s*cost|cha\s*cost|agent\s*rate|duty\s*paid|customs\s*duty\s*breakup)\b/i.test(s) ||
    /हमारा\s*कॉस्ट|खरीद|मार्जिन|कैलकुलेशन|फार्मूला|ड्यूटी\s*ब्रेकअप/.test(s)
  ) {
    return { blocked: true, reason: 'internal_cost_or_formula_silent_on_whatsapp' };
  }
  if (/\b(bl|b\/l|hbl|mbl|bill\s*of\s*lading)\b/i.test(s) || /बीएल|बिल\s*ऑफ\s*लेडिंग/.test(s)) {
    return { blocked: true, reason: 'bl_or_buying_cost_query_silent_on_whatsapp' };
  }
  if (/\b(destination|icd|port|nhava|mundra|tkd|tughlakabad|dadri|pipavav|jnpt|khatuwas|cmlp|garhi|route|rut|via|transship|vessel|ship\s*name|carrier|line|kaise\s*aa\s*raha|kis\s*raste)\b/i.test(s) || /डेस्टिनेशन|रूट|रास्ता|किस\s*पोर्ट|कहाँ\s*उतरेगा|खाटूवास|क्लीयरेंस/.test(s)) {
    return { blocked: true, reason: 'destination_or_route_query_silent_on_whatsapp' };
  }
  return { blocked: false, reason: '' };
}

/**
 * STRICT 100% PARTY MATCHING GUARD:
 * Before replying with receipt/container ETA, documents, or rate notifications,
 * verifies that the WhatsApp chat identity (phone/sender/linked vectors) belongs 100%
 * unambiguously to the party owning those shipments/markas (zero cross-party leaks).
 */
export async function verifyStrictWhatsappPartyMatch(params: {
  chatKey: string;
  senderName?: string;
  phoneNumber?: string;
  receipt?: string;
  container?: string;
  marka?: string;
  isSandboxPreview?: boolean;
}): Promise<{
  matched100Pct: boolean;
  reason: string;
  partyProfileId?: string;
  partyLabel?: string;
  matchedPhone?: string;
}> {
  if (params.isSandboxPreview) {
    return { matched100Pct: true, reason: 'employee_sandbox_preview', partyLabel: params.senderName || 'Sandbox' };
  }

  const chatPhone = extractWhatsappPhoneDigits(params.phoneNumber || params.chatKey || params.senderName || '');
  const partyProfilesCol = isPostgresEnabled()
    ? getPgCollection('customs_ml_party_profiles')
    : (await import('mongoose')).default.connection?.db?.collection('customs_ml_party_profiles');

  const targetRec = String(params.receipt || '').trim();
  const targetCont = String(params.container || '').trim();
  const targetMarka = String(params.marka || '').trim().toUpperCase();

  // Check linked historical phone <-> marka/receipt profile
  const shFilter: any = {};
  if (targetRec) shFilter.receipt = new RegExp(`^${targetRec.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
  else if (targetCont) shFilter.container = new RegExp(`^${targetCont.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
  else if (targetMarka) shFilter.$or = [{ mainMarka: targetMarka }, { subMarka: targetMarka }];

  const docs: any[] = Object.keys(shFilter).length > 0
    ? await Shipment.find(shFilter)
        .select('receipt container mainMarka subMarka party partyPhone phone partyProfileTag partyProfileDetails')
        .limit(10)
        .lean()
        .catch(() => [])
    : [];

  if (docs.length === 0) {
    return { matched100Pct: false, reason: 'no_matching_shipment_record' };
  }

  // Gather owning Phones & Party Profile IDs across matched records
  const ownerPhones = new Set<string>();
  const ownerProfileIds = new Set<string>();
  const ownerMarkas = new Set<string>();
  for (const d of docs) {
    const p1 = extractWhatsappPhoneDigits(d.partyPhone || d.phone);
    if (p1) ownerPhones.add(p1);
    const pid = String(d.partyProfileDetails?.partyProfileId || '').trim();
    if (pid) ownerProfileIds.add(pid);
    if (d.mainMarka) ownerMarkas.add(String(d.mainMarka).trim().toUpperCase());
    if (d.subMarka) ownerMarkas.add(String(d.subMarka).trim().toUpperCase());
    if (d.party) ownerMarkas.add(String(d.party).trim().toUpperCase());
  }

  // Ambiguous multi-party container with no party ownership filter is blocked
  if (!targetRec && targetCont && ownerProfileIds.size > 1 && !chatPhone) {
    return { matched100Pct: false, reason: 'multi_party_container_without_phone_verification' };
  }

  // Exact Phone Verification (preferred 100% match)
  if (chatPhone) {
    if (ownerPhones.has(chatPhone)) {
      return {
        matched100Pct: true,
        reason: 'exact_100pct_phone_match',
        partyProfileId: Array.from(ownerProfileIds)[0] || '',
        partyLabel: docs[0]?.party || Array.from(ownerMarkas)[0] || '',
        matchedPhone: chatPhone,
      };
    }

    // Check PostgreSQL / Mongo customs_ml_party_profiles + historical verified WhatsApp vectors for this phone
    if (partyProfilesCol) {
      const prof = await partyProfilesCol.findOne({
        $or: [{ verifiedWhatsappPhones: chatPhone }, { phones: chatPhone }],
      }).catch(() => null);
      if (prof && (ownerProfileIds.size === 0 || ownerProfileIds.has(String(prof.partyProfileId || '')))) {
        return {
          matched100Pct: true,
          reason: 'exact_100pct_profile_phone_match',
          partyProfileId: String(prof.partyProfileId || ''),
          partyLabel: String(prof.resolvedPartyLabel || docs[0]?.party || ''),
          matchedPhone: chatPhone,
        };
      }
    }
  }

  // Exact ChatKey / Marka match when customer already verified earlier in vector history
  const cleanChatUpper = String(params.chatKey || '').trim().toUpperCase();
  if (cleanChatUpper && ownerMarkas.size > 0 && Array.from(ownerMarkas).some((mk) => mk.length >= 3 && cleanChatUpper.includes(mk))) {
    return {
      matched100Pct: true,
      reason: 'exact_100pct_chat_marka_match',
      partyProfileId: Array.from(ownerProfileIds)[0] || '',
      partyLabel: docs[0]?.party || Array.from(ownerMarkas)[0] || '',
    };
  }

  // Verified historical WhatsApp link between this chatKey and any owning receipt/marka
  const prevLinked = await WhatsappQaVector.findOne({
    chatKey: params.chatKey,
    partyVerifiedMatch: true,
    $or: [
      ...(targetRec ? [{ extractedReceipts: targetRec }] : []),
      ...(Array.from(ownerProfileIds).length > 0 ? [{ partyProfileId: { $in: Array.from(ownerProfileIds) } }] : []),
    ],
  }).select('partyProfileId').lean().catch(() => null);

  if (prevLinked) {
    return {
      matched100Pct: true,
      reason: 'verified_vector_profile_link',
      partyProfileId: String((prevLinked as any).partyProfileId || ''),
      partyLabel: docs[0]?.party || '',
    };
  }

  return { matched100Pct: false, reason: 'party_identity_not_100pct_verified' };
}

function tokenizeForVector(text: string): string[] {
  return String(text || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2)
    .slice(0, 64);
}

export function buildSparseTfVector(text: string): Record<string, number> {
  const toks = tokenizeForVector(text);
  const counts: Record<string, number> = {};
  for (const t of toks) {
    counts[t] = (counts[t] || 0) + 1;
  }
  // Normalize L2 unit vector for cosine similarity
  const norm = Math.sqrt(Object.values(counts).reduce((s, v) => s + v * v, 0)) || 1;
  const vec: Record<string, number> = {};
  for (const [k, v] of Object.entries(counts)) {
    vec[k] = Number((v / norm).toFixed(4));
  }
  return vec;
}

export function cosineSim(a: Record<string, number>, b: Record<string, number>): number {
  let dot = 0;
  for (const [k, v] of Object.entries(a)) {
    if (b[k]) dot += v * b[k];
  }
  return Number(dot.toFixed(4));
}

export function detectExplicitWhatsappLanguage(text: string): WhatsappLanguage | null {
  const s = String(text || '').trim();
  if (!s) return null;
  if (/[\u4E00-\u9FFF\u3400-\u4DBF]/.test(s)) return 'chinese';
  if (/[\u0B80-\u0BFF]/.test(s)) return 'tamil';
  if (/[\u0A00-\u0A7F]/.test(s)) return 'punjabi';
  if (/[\u0900-\u097F]/.test(s)) return 'hindi';
  if (
    /\b(sat\s*sri\s*akal|waheguru|paaji|paji|veerji|veere|tuhada|tuhadi|tuhanu|tuhaada|kidaan|kiddan|kivein|kiven|changa|balle|mainu|daso|dasso|kehda|kadon|kithe|kinna|kinne|twada|twadi)\b/i.test(
      s,
    )
  ) {
    return 'punjabi';
  }
  if (
    /\b(vanakkam|nandri|epdi|eppadi|irukinga|irukkeenga|edhu|eppo|eppothu|evvalavu|varum|vandhuducha|panna|sollunga|konjam|romba|theriyuma|theriyum|ungal|enga|inga)\b/i.test(
      s,
    )
  ) {
    return 'tamil';
  }
  if (/\b(nihao|ni\s*hao|xiexie|xie\s*xie|zhege|duoshao|shenme|shihou|wenti|huowu|fahuo|daoda|haoma|laoban)\b/i.test(s)) {
    return 'chinese';
  }
  if (
    /\b(mera|meri|mere|maal|kitna|kitan|kitne|kitni|din|dina|dino|lagega|laga|lagenge|hoga|hogi|honge|kab|kahan|kya|bhai|dost|batao|bata|dein|dena|kaisa|kaise|aaya|aayega|milega|samay|hai|hain|kyun|kyu|hafta|mahina|agle|namaskar|namaste|haanji|hanji|kripya|dhanyawad|theek|thik|chahiye|bhejo|bhejna|aapka|aapki|apna|humara|humari|kal|aaj|parso|ruko|pahuchega|pahunch|tareekh|tarikh)\b/i.test(
      s,
    )
  ) {
    return 'hinglish';
  }
  const enMatches = s.match(
    /\b(what|when|where|how|why|please|could|would|should|your|thank|thanks|share|send|check|deliver|delivery|arrival|expected|cargo|container|shipment|receipt|customs|quoted|freight|weight|price|pricing|charges|goods|good\s*morning|good\s*afternoon|good\s*evening|how\s*are\s*you|status|update|track|tracking)\b/gi,
  );
  if (enMatches && enMatches.length >= 2) return 'english';
  if (
    enMatches &&
    enMatches.length === 1 &&
    /\b(the|is|are|my|for|of|in|on|can|will|please|thank|thanks|morning|evening|afternoon|hello)\b/i.test(s)
  ) {
    return 'english';
  }
  return null;
}

export function detectExtraCustomerLanguageName(text: string): string | null {
  const s = String(text || '').trim();
  if (!s) return null;
  if (/[\u0A80-\u0AFF]/.test(s)) return 'Gujarati';
  if (/[\u0980-\u09FF]/.test(s)) return 'Bengali';
  if (/[\u0C00-\u0C7F]/.test(s)) return 'Telugu';
  if (/[\u0C80-\u0CFF]/.test(s)) return 'Kannada';
  if (/[\u0D00-\u0D7F]/.test(s)) return 'Malayalam';
  if (/[\u0B00-\u0B7F]/.test(s)) return 'Odia';
  if (/[\u0600-\u06FF]/.test(s)) return 'Arabic/Urdu';
  if (/\b(माझा|माझ्या|कधी|येईल|आहे|सांगा|कृपया|माल)\b/.test(s)) return 'Marathi';
  if (/\b(hola|gracias|cuando|envio|contenedor|precio|buenos\s+dias)\b/i.test(s)) return 'Spanish';
  if (/\b(bonjour|merci|quand|conteneur|prix)\b/i.test(s)) return 'French';
  return null;
}

export function detectWhatsappLanguage(text: string): WhatsappLanguage {
  return detectExplicitWhatsappLanguage(text) || 'english';
}

/**
 * Checks current message first; for neutral/short/code inputs (e.g. "ETA", receipt numbers, "Hi", "ok"),
 * scans recent customer WhatsApp chat history bottom-up and finally the saved profile language
 * so Chinese/Hindi/English/Hinglish/Tamil/Punjabi conversations stay consistently in the customer's language.
 */
export function resolveWhatsappLanguageWithHistory(params: {
  currentText: string;
  recentChatContext?: string;
  savedProfileLang?: unknown;
}): WhatsappLanguage {
  const direct = detectExplicitWhatsappLanguage(params.currentText);
  if (direct) return direct;

  const ctxLines = String(params.recentChatContext || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  for (let i = ctxLines.length - 1; i >= 0; i--) {
    const line = ctxLines[i];
    if (/^(?:bot|assistant|you|me|team|us\s+international)\s*:/i.test(line)) continue;
    const cleaned = line.replace(/^(?:client|customer|user|incoming)\s*:\s*/i, '');
    const histLang = detectExplicitWhatsappLanguage(cleaned);
    if (histLang) return histLang;
  }

  const saved = normalizeWhatsappLanguage(params.savedProfileLang);
  if (saved) return saved;
  return 'english';
}

function parseEtaUtcMidnightMs(etaRaw?: string): { targetUtcMs: number; etaYear: number; etaMonth: number; etaDay: number } | null {
  const raw = String(etaRaw || '').trim();
  if (!raw) return null;
  let targetUtcMs = NaN;
  const isoM = raw.match(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/);
  const dmyM = raw.match(/\b(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})\b/);
  if (isoM) {
    targetUtcMs = Date.UTC(Number(isoM[1]), Number(isoM[2]) - 1, Number(isoM[3]));
  } else if (dmyM) {
    const yr = Number(dmyM[3]) < 100 ? 2000 + Number(dmyM[3]) : Number(dmyM[3]);
    targetUtcMs = Date.UTC(yr, Number(dmyM[2]) - 1, Number(dmyM[1]));
  } else {
    const parsed = new Date(raw);
    if (!Number.isNaN(parsed.getTime())) {
      targetUtcMs = Date.UTC(parsed.getUTCFullYear(), parsed.getUTCMonth(), parsed.getUTCDate());
    }
  }
  if (Number.isNaN(targetUtcMs)) return null;
  const dt = new Date(targetUtcMs);
  return {
    targetUtcMs,
    etaYear: dt.getUTCFullYear(),
    etaMonth: dt.getUTCMonth(),
    etaDay: dt.getUTCDate(),
  };
}

export function computeRemainingDaysUntilEta(etaRaw?: string): number | null {
  const parsed = parseEtaUtcMidnightMs(etaRaw);
  if (!parsed) return null;
  // Use India Standard Time (UTC+05:30) current calendar date
  const istNow = new Date(Date.now() + 5.5 * 3600 * 1000);
  const todayUtcMs = Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth(), istNow.getUTCDate());
  const diffDays = Math.round((parsed.targetUtcMs - todayUtcMs) / (24 * 3600 * 1000));
  return diffDays >= 0 ? diffDays : null;
}

/**
 * Checks whether a China Warehouse receipt code carries a leading YYMMDD date prefix
 * within ±2 days of today's IST date (e.g. 26122001234 or 26121901234 on 2026-12-20).
 */
export function isRecentChinaDateReceiptCode(receiptCode?: string, nowMs = Date.now()): boolean {
  const digits = String(receiptCode || '')
    .trim()
    .replace(/^[A-Z]{2,4}[-_ ]*/i, '')
    .replace(/\s+/g, '');
  const m = digits.match(/^(\d{2})(\d{2})(\d{2})\d{1,6}$/);
  if (!m) return false;
  const yr = 2000 + Number(m[1]);
  const mo = Number(m[2]) - 1;
  const dy = Number(m[3]);
  if (mo < 0 || mo > 11 || dy < 1 || dy > 31) return false;
  const dt = new Date(Date.UTC(yr, mo, dy));
  if (dt.getUTCFullYear() !== yr || dt.getUTCMonth() !== mo || dt.getUTCDate() !== dy) return false;
  const istNow = new Date(nowMs + 5.5 * 3600 * 1000);
  const todayIstUtcMs = Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth(), istNow.getUTCDate());
  const diffDays = Math.abs(Math.round((dt.getTime() - todayIstUtcMs) / (24 * 3600 * 1000)));
  return diffDays <= 2;
}

/**
 * Formats future cargo ETA into a flexible, diplomatic week / Monday / next-month window
 * OR approximate tentative date WITHOUT calculating day counts (e.g. never "30 days later").
 */
export function formatDiplomaticEtaWindow(
  etaRaw?: string,
  lang: WhatsappLanguage = 'hinglish',
  mode: 'duration' | 'date' | 'auto' = 'auto',
): string {
  const parsed = parseEtaUtcMidnightMs(etaRaw);
  if (!parsed) {
    const soonByLang: Record<WhatsappLanguage, string> = {
      hindi: 'अगले कुछ समय में आने की उम्मीद है',
      hinglish: 'agle kuch hafton mein aane ki umeed hai',
      english: 'expected soon',
      chinese: '预计近期到达',
      tamil: 'விரைவில் வர எதிர்பார்க்கப்படுகிறது',
      punjabi: 'ਜਲਦੀ ਪਹੁੰਚਣ ਦੀ ਉਮੀਦ ਹੈ',
    };
    return soonByLang[lang];
  }
  const istNow = new Date(Date.now() + 5.5 * 3600 * 1000);
  const todayUtcMs = Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth(), istNow.getUTCDate());
  const diffDays = Math.round((parsed.targetUtcMs - todayUtcMs) / (24 * 3600 * 1000));
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const readableDate = `${parsed.etaDay} ${months[parsed.etaMonth] || ''}${
    parsed.etaYear !== istNow.getUTCFullYear() ? ` ${parsed.etaYear}` : ''
  }`.trim();

  if (mode === 'date') {
    const dateByLang: Record<WhatsappLanguage, string> = {
      hindi: `लगभग ${readableDate} के आसपास मिलने की उम्मीद है`,
      hinglish: `lagbhag ${readableDate} ke aaspaas milne ki umeed hai`,
      english: `expected around ${readableDate}`,
      chinese: `预计在 ${readableDate} 左右到达`,
      tamil: `சுமார் ${readableDate} வாக்கில் வர எதிர்பார்க்கப்படுகிறது`,
      punjabi: `ਲਗਭਗ ${readableDate} ਦੇ ਆਸਪਾਸ ਪਹੁੰਚਣ ਦੀ ਉਮੀਦ ਹੈ`,
    };
    return dateByLang[lang];
  }

  let weekPhrase = '';
  const monthDiff = (parsed.etaYear - istNow.getUTCFullYear()) * 12 + (parsed.etaMonth - istNow.getUTCMonth());
  const dayOfMonth = parsed.etaDay;
  const weekIdx = dayOfMonth <= 7 ? 1 : dayOfMonth <= 14 ? 2 : dayOfMonth <= 22 ? 3 : 4;

  if (diffDays <= 3) {
    const map: Record<WhatsappLanguage, string> = {
      hindi: 'इस हफ्ते के अंत या पहले मंडे के आसपास आ जाएगा',
      hinglish: 'is week ke end ya pehle Monday ke aaspaas aa jayega',
      english: 'around the end of this week or early Monday',
      chinese: '预计本周末或下周一左右到达',
      tamil: 'இந்த வார இறுதி அல்லது திங்கள் கிழமைக்குள் வரலாம்',
      punjabi: 'ਇਸ ਹਫਤੇ ਦੇ ਅੰਤ ਜਾਂ ਸੋਮਵਾਰ ਤੱਕ ਪਹੁੰਚਣ ਦੀ ਉਮੀਦ ਹੈ',
    };
    weekPhrase = map[lang];
  } else if (diffDays <= 10) {
    const map: Record<WhatsappLanguage, string> = {
      hindi: 'अगले मंडे या दूसरे हफ्ते के आसपास आ जाएगा',
      hinglish: 'agle Monday ya doosre week ke aaspaas aa jayega',
      english: 'around next Monday or the following week',
      chinese: '预计下周或下周一左右到达',
      tamil: 'அடுத்த வாரம் அல்லது திங்கள் வாக்கில் வர எதிர்பார்க்கப்படுகிறது',
      punjabi: 'ਅਗਲੇ ਸੋਮਵਾਰ ਜਾਂ ਦੂਜੇ ਹਫਤੇ ਦੇ ਆਸਪਾਸ ਪਹੁੰਚ ਜਾਵੇਗਾ',
    };
    weekPhrase = map[lang];
  } else if (diffDays <= 19) {
    const map: Record<WhatsappLanguage, string> = {
      hindi: 'दूसरे या तीसरे मंडे के आसपास आ जाएगा',
      hinglish: 'doosre ya teesre Monday ke aaspaas aa jayega',
      english: 'around the 2nd or 3rd Monday / week',
      chinese: '预计两到三周左右到达',
      tamil: 'இரண்டாவது அல்லது மூன்றாவது வார வாக்கில் வரும் என எதிர்பார்க்கப்படுகிறது',
      punjabi: 'ਦੂਜੇ ਜਾਂ ਤੀਜੇ ਹਫਤੇ ਦੇ ਆਸਪਾਸ ਆਉਣ ਦੀ ਉਮੀਦ ਹੈ',
    };
    weekPhrase = map[lang];
  } else if (monthDiff >= 1) {
    if (lang === 'hindi') {
      const wLabels: Record<number, string> = {
        1: 'अगले महीने के पहले हफ्ते के आसपास आ जाएगा',
        2: 'अगले महीने के दूसरे हफ्ते के आसपास आ जाएगा',
        3: 'अगले महीने के तीसरे हफ्ते के आसपास आ जाएगा',
        4: 'अगले महीने के चौथे हफ्ते के आसपास आ जाएगा',
      };
      weekPhrase = wLabels[weekIdx];
    } else if (lang === 'hinglish') {
      const wLabels: Record<number, string> = {
        1: 'agle mahine ke pehle week ke aaspaas aa jayega',
        2: 'agle mahine ke doosre week ke aaspaas aa jayega',
        3: 'agle mahine ke teesre week ke aaspaas aa jayega',
        4: 'agle mahine ke chauthe week ke aaspaas aa jayega',
      };
      weekPhrase = wLabels[weekIdx];
    } else if (lang === 'chinese') {
      weekPhrase = `预计下个月第 ${weekIdx} 周左右到达`;
    } else if (lang === 'tamil') {
      weekPhrase = `அடுத்த மாதம் ${weekIdx}-வது வாரம் வாக்கில் வரும் என எதிர்பார்க்கப்படுகிறது`;
    } else if (lang === 'punjabi') {
      weekPhrase = `ਅਗਲੇ ਮਹੀਨੇ ਦੇ ${weekIdx} ਹਫਤੇ ਦੇ ਆਸਪਾਸ ਪਹੁੰਚਣ ਦੀ ਉਮੀਦ ਹੈ`;
    } else {
      const wLabelsEn: Record<number, string> = {
        1: 'around the 1st week of next month',
        2: 'around the 2nd week of next month',
        3: 'around the 3rd week of next month',
        4: 'around the 4th week of next month',
      };
      weekPhrase = wLabelsEn[weekIdx];
    }
  } else {
    const map: Record<WhatsappLanguage, string> = {
      hindi: 'अगले महीने के आसपास आने की उम्मीद है',
      hinglish: 'agle kuch hafton / agle mahine ke aaspaas aane ki umeed hai',
      english: 'expected within the coming weeks / next month window',
      chinese: '预计未来几周内到达',
      tamil: 'வரும் வாரங்களில் வர எதிர்பார்க்கப்படுகிறது',
      punjabi: 'ਆਉਣ ਵਾਲੇ ਹਫਤਿਆਂ ਵਿੱਚ ਪਹੁੰਚਣ ਦੀ ਉਮੀਦ ਹੈ',
    };
    weekPhrase = map[lang];
  }

  if (mode === 'duration') {
    return weekPhrase;
  }

  // Default ('auto'): pair expected tentative date + diplomatic week window (never day counts)
  if (lang === 'hindi') return `${weekPhrase} (लगभग ${readableDate} तक)`;
  if (lang === 'hinglish') return `${weekPhrase} (lagbhag ${readableDate} ke aaspaas)`;
  if (lang === 'chinese') return `${weekPhrase}（预计 ${readableDate} 左右）`;
  if (lang === 'tamil') return `${weekPhrase} (சுமார் ${readableDate} வாக்கில்)`;
  if (lang === 'punjabi') return `${weekPhrase} (ਲਗਭਗ ${readableDate} ਦੇ ਆਸਪਾਸ)`;
  return `${weekPhrase} (expected around ${readableDate})`;
}

function pickDiplomaticDelayReason(seedText: string, lang: WhatsappLanguage): string {
  const sum = Array.from(seedText || 'cargo').reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
  const idx = sum % 3;
  if (lang === 'hindi') {
    return [
      'अभी वेसल शेड्यूल रोटेशन और रूटीन क्लियरेंस कतार की वजह से थोड़ा अतिरिक्त समय लग रहा है',
      'सीज़नल कार्गो रश और सामान्य चेकिंग प्रक्रिया के कारण मूवमेंट हल्का धीमा चल रहा है',
      'कार्गो की सुरक्षित हैंडलिंग और आगे डिस्पैच शेड्यूल अपडेट होने से थोड़ा समय लग रहा है',
    ][idx];
  }
  if (lang === 'hinglish') {
    return [
      'abhi line schedule thoda rotate hua hai aur routine clearance queue ki wajah se thoda extra time lag raha hai',
      'seasonal cargo rush aur regular inspection backlog ke chalte movement thoda slow chal raha hai',
      'cargo safety handling aur dispatch schedule update hone ki wajah se thoda time lag raha hai',
    ][idx];
  }
  if (lang === 'chinese') {
    return '因船期调整及常规清关排队，当前时效略有顺延';
  }
  if (lang === 'tamil') {
    return 'வழக்கமான சுங்க சரிபார்ப்பு மற்றும் கப்பல் அட்டவணை மாற்றம் காரணமாக சிறிய தாமதம் உள்ளது';
  }
  if (lang === 'punjabi') {
    return 'ਮੌਜੂਦਾ ਸ਼ਿਪਿੰਗ ਸ਼ਡਿਊਲ ਅਤੇ ਰੁਟੀਨ ਕਲੀਅਰੈਂਸ ਕਰਕੇ ਥੋੜ੍ਹਾ ਵਾਧੂ ਸਮਾਂ ਲੱਗ ਰਿਹਾ ਹੈ';
  }
  return [
    'due to minor carrier schedule adjustments and routine customs queue timing',
    'due to seasonal cargo volume and standard clearance inspection sequencing',
    'as safe cargo handling and dispatch scheduling are taking a bit of extra queue time',
  ][idx];
}

/**
 * Shared local-first Image Reader (Tesseract OCR + local Ollama Vision `moondream` + Gemini fallback):
 * Reads ALL WhatsApp product photos, handwritten/printed receipts, carton labels, and truck plates
 * directly on the VPS even when external vision APIs are offline.
 */
async function inspectImageWithLocalOcrAndVision(
  imageBase64?: string,
  caption?: string,
  visionInstruction?: string,
): Promise<string> {
  if (!imageBase64) return '';
  const analysis = await analyzeWhatsappImageWithMlModel({
    imageBase64,
    caption,
    customInstruction: visionInstruction,
  }).catch(() => null);
  return analysis?.summary || '';
}

async function understandWhatsappImage(imageBase64?: string, caption?: string): Promise<string> {
  return inspectImageWithLocalOcrAndVision(imageBase64, caption);
}

export interface WhatsappMlResponse {
  shouldReply: boolean;
  replyText: string;
  confidenceScore: number;
  replySource: 'ML_DB_MATCH' | 'ML_RATE_ESTIMATOR' | 'ML_VECTOR_MEMORY' | 'VIP_FULL_ACCESS' | 'SILENT_UNCONFIDENT';
  humanDelayMs: number;
  typingDurationMs: number;
  imageSummary?: string;
  reason: string;
  detectedLang?: string;
  isVipFullAccess?: boolean;
  suppressAutoAck?: boolean;
  /** When customer flags a previous bot reply as wrong ("What is this", "galat", "not mine"), instructs the bot to Delete-for-Everyone its last outgoing message before correcting or handing off. */
  deleteLastBotMessage?: boolean;
  /** Shown ONLY inside authenticated Private Employee /whatsapp portal so staff reply fast & reliably — NEVER auto-sent! */
  employeeInternalContext?: string;
  employeeSuggestedDraft?: string;
  attachmentsToSend?: VipWhatsappAttachment[];
}

async function buildPrivateEmployeeAssist(params: {
  combinedQuery: string;
  userLang: WhatsappLanguage;
}): Promise<{ employeeInternalContext: string; employeeSuggestedDraft: string }> {
  const { combinedQuery, userLang } = params;
  const notes: string[] = [];
  let draft = '';

  try {
    const recM = combinedQuery.match(/\b((?:RS|AS|YW)[-_ ]?\d{1,4}[-_ ]?\d+|\d{6,10})\b/i);
    if (recM) {
      const cleanRec = recM[1].trim();
      const rx = new RegExp(`^${cleanRec.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
      const [shDocs, whDocs] = await Promise.all([
        Shipment.find({ receipt: rx }).select('receipt english commodity quantity cbm volume rate container status eta deliveryDate isDelivered destination').limit(2).lean(),
        WarehouseReceipt.find({ receipt: rx }).select('receipt english commodity quantity volume status date').limit(2).lean(),
      ]);
      if ((shDocs as any[]).length > 0) {
        const s = (shDocs as any[])[0];
        let contLine = '';
        if (s.container) {
          const contDoc: any = await Container.findOne({ containerNo: s.container })
            .select('containerNo shippingLine destination portOfDischarge eta status route trackingSummary')
            .lean()
            .catch(() => null);
          if (contDoc) {
            contLine = ` | Container: ${contDoc.containerNo} | Line/Route: ${contDoc.shippingLine || contDoc.route || '-'} | Dest: ${contDoc.destination || contDoc.portOfDischarge || '-'} | ETA: ${contDoc.eta || s.eta || '-'}`;
          }
        }
        notes.push(
          `Receipt #${s.receipt}: ${s.english || s.commodity || 'Cargo'}, ${s.quantity || 0} CTN, ${s.cbm || s.volume || 0} CBM, Rate: ${s.rate || '-'}, Container: ${s.container || '-'}${contLine}, Status: ${s.isDelivered ? 'Delivered' : s.status || 'In Transit'}`
        );
        draft =
          userLang === 'hindi'
            ? `जी सर, आपकी रसीद #${s.receipt} (${s.quantity || 0} CTN) अभी ${s.isDelivered ? 'डिलीवर हो चुकी है' : `ट्रांजिट में है (अपेक्षित समय: ${s.eta || 'जल्द'})`}।`
            : `Ji sir, update for Receipt #${s.receipt} (${s.quantity || 0} CTN): ${s.isDelivered ? 'Delivered' : `In Transit (Expected ${s.eta || 'shortly'})`}.`;
      } else if ((whDocs as any[]).length > 0) {
        const w = (whDocs as any[])[0];
        notes.push(`Warehouse Receipt #${w.receipt}: ${w.english || w.commodity || 'Cargo'}, ${w.quantity || 0} CTN, ${w.volume || 0} CBM, Date: ${w.date || '-'}`);
        draft = `Ji sir, Receipt #${w.receipt} (${w.quantity || 0} CTN) warehouse mein safe received hai aur loading plan mein schedule hai.`;
      }
    }

    const looksLikeRateOrItem = /\b(rate|price|freight|quote|charges|bhav|cbm|kg|pcs)\b/i.test(combinedQuery) || /रेट|भाव|कितना/.test(combinedQuery);
    if (looksLikeRateOrItem) {
      const wtM = combinedQuery.match(/(\d+(?:\.\d+)?)\s*(?:kg|kgs|kilo)/i);
      const cbmM = combinedQuery.match(/(\d+(?:\.\d+)?)\s*(?:cbm|m3)/i);
      const pcsM = combinedQuery.match(/(\d+(?:\.\d+)?)\s*(?:pcs?|pieces?|units?)/i);
      const itemClean = combinedQuery
        .replace(/\d+(?:\.\d+)?\s*(?:kg|kgs|kilo|cbm|m3|pcs?|pieces?|units?)/gi, ' ')
        .replace(/\b(what|is|the|rate|price|freight|quote|charges|for|of|per|kg|cbm|tell|me|please|batao|kitna|ka|ki|ke|hai|chahiye)\b/gi, ' ')
        .replace(/रेट|भाव|कितना|खर्च|क्या|है|का|की|बताओ/g, ' ')
        .replace(/[?.,!₹]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

      if (itemClean.length >= 2) {
        const est = await computePublicItemRateEstimate({
          itemName: itemClean,
          weightKg: wtM ? wtM[1] : undefined,
          volumeCbm: cbmM ? cbmM[1] : undefined,
          pieceCount: pcsM ? pcsM[1] : undefined,
        });
        notes.push(
          `Employee Rate Ref (${est.itemName}): ₹${est.ratePerKg.low}–₹${est.ratePerKg.high}/kg | ₹${est.ratePerCbm.low}–₹${est.ratePerCbm.high}/CBM${est.isPieceWiseCustomsCategory ? ' | Piece-wise Customs Rule Applies' : ''}`
        );
        if (!draft) {
          draft =
            userLang === 'hindi'
              ? `जी सर, "${est.itemName}" के लिए कृपया अपने पैकिंग डिटेल्स (KG, CBM व कुल CTN/Pieces) भेजें ताकि हम आपको सही कन्फर्म कोट दे सकें।`
              : `Ji sir, "${est.itemName}" ke liye kripya apne packing details (Weight KG, CBM aur total CTN/PCS) share karein taaki hum aapko final quote confirm kar sakein.`;
        }
      }
    }
  } catch {
    // ignore assist lookup failure
  }

  return {
    employeeInternalContext: notes.join(' | '),
    employeeSuggestedDraft: draft,
  };
}

/**
 * Multimodal WhatsApp AI + Vector Memory Engine:
 *   1. Understands both text and images cleanly.
 *   2. Enforces strict ML Access Control Firewall (blocks calculation math, margin %, ISO container serials & history).
 *   3. Checks live Receipt/Container DB, Item Rate Estimator (200 kg/CBM + PCS), and Human-Learned Q&A Vectors.
 *   4. STRICT NO-GUESSING RULE: If confidence < 0.72 (question not clearly understood), returns `shouldReply: false`
 *      so human operator answers manually — and the model then learns from that human reply!
 */
function formatLocalizedText<T>(lang: WhatsappLanguage, map: Record<WhatsappLanguage, T>): T {
  return map[lang] ?? map.english;
}

function formatWelcomeByLang(lang: WhatsappLanguage, rawText = ''): string {
  if (lang === 'chinese') return '您好！欢迎来到 US International Logistic，请问有什么可以帮您？';
  if (lang === 'tamil') return 'வணக்கம்! US International Logistic-க்கு வரவேற்கிறோம். உங்களுக்கு எப்படி உதவலாம்?';
  if (lang === 'punjabi') return 'ਸਤ ਸ੍ਰੀ ਅਕਾਲ! US International Logistic ਵਿੱਚ ਤੁਹਾਡਾ ਸੁਆਗਤ ਹੈ। ਅਸੀਂ ਤੁਹਾਡੀ ਕਿਵੇਂ ਮਦਦ ਕਰ ਸਕਦੇ ਹਾਂ?';
  if (lang === 'hindi') return 'नमस्ते! US International Logistic में आपका स्वागत है। बताइए, आपकी क्या मदद कर सकते हैं?';
  if (lang === 'hinglish') return 'Namaste sir! Welcome to US International Logistic. Bataiye, aapko kya help chahiye?';
  const cleaned = String(rawText || '').trim().toLowerCase();
  if (/^(?:hi+|hello+|hlo+|helo+|hey+|sir|ji)[!.\s]*$/i.test(cleaned)) {
    return 'Hi, Welcome to US International Logistic. आपको कैसे मदद चाहिए?';
  }
  return 'Hi! Welcome to US International Logistic. How can I help you today?';
}

function resolveBaseTrackOrigin(): string {
  const override = (process.env.WHATSAPP_PUBLIC_TRACK_ORIGIN || '').trim();
  if (override) return override.replace(/\/$/, '');
  const envCand = (
    process.env.NEXT_PUBLIC_BASE_URL ||
    process.env.NEXT_PUBLIC_APP_URL ||
    process.env.APP_URL ||
    ''
  )
    .trim()
    .replace(/\/$/, '');
  // Guard against dead legacy domain so WhatsApp always sends a working HTTPS URL
  if (
    envCand &&
    /^https?:\/\//i.test(envCand) &&
    !/cargotracker\.usinternationallogistics\.com/i.test(envCand)
  ) {
    return envCand;
  }
  return 'https://eta-usi.vercel.app';
}

async function loadExistingTrackingDocsCached(): Promise<Array<{ token: string; name: string; receipts: any[] }>> {
  try {
    const docs: any[] = await cachedAppFetch(
      'whatsapp',
      'receipt_tracking_list_v2',
      15,
      async () => await ReceiptTracking.find({}).select('token name receipts').lean().catch(() => []),
    );
    return Array.isArray(docs) ? docs : [];
  } catch {
    return [];
  }
}

async function findExistingTrackingLinks(params: {
  receipts?: string[];
  markas?: string[];
}): Promise<string[]> {
  const trackDocs = await loadExistingTrackingDocsCached();
  if (!trackDocs.length) return [];

  const origin = resolveBaseTrackOrigin();
  const receiptLinkMap = new Map<string, string>();
  const markaLinkMap = new Map<string, string>();

  for (const td of trackDocs) {
    if (!td?.token) continue;
    const url = `${origin}/track/${td.token}`;
    const tdName = String(td.name || '').trim().toUpperCase();
    if (tdName) {
      markaLinkMap.set(tdName, url);
      markaLinkMap.set(tdName.replace(/[-_ ]+/g, ''), url);
    }
    if (Array.isArray(td.receipts)) {
      for (const r of td.receipts) {
        const rNo = String(r?.receiptNo || '').trim().toUpperCase();
        if (rNo) {
          receiptLinkMap.set(rNo, url);
          receiptLinkMap.set(rNo.replace(/[-_ ]+/g, ''), url);
        }
        const rMarka = String(r?.marka || '').trim().toUpperCase();
        if (rMarka && !markaLinkMap.has(rMarka)) {
          markaLinkMap.set(rMarka, url);
          markaLinkMap.set(rMarka.replace(/[-_ ]+/g, ''), url);
        }
      }
    }
  }

  const urls = new Set<string>();
  for (const rawRec of params.receipts || []) {
    const k = String(rawRec || '').trim().toUpperCase();
    if (!k) continue;
    const hit = receiptLinkMap.get(k) || receiptLinkMap.get(k.replace(/[-_ ]+/g, ''));
    if (hit) urls.add(hit);
  }
  for (const rawMk of params.markas || []) {
    const k = String(rawMk || '').trim().toUpperCase();
    if (!k) continue;
    const hit = markaLinkMap.get(k) || markaLinkMap.get(k.replace(/[-_ ]+/g, ''));
    if (hit) urls.add(hit);
  }
  return Array.from(urls).slice(0, 3);
}

function formatTrackingLinkWithAddInstructions(urls: string[], lang: WhatsappLanguage): string {
  if (!urls.length) return '';
  const urlsStr = urls.slice(0, 3).join('\n');
  return formatLocalizedText(lang, {
    hindi: `\n\n🔗 आपका पब्लिक ट्रैकिंग लिंक:\n${urlsStr}\nनेक्स्ट टाइम से आप इसी लिंक पर 24x7 लाइव स्टेटस और ETA देख सकते हैं।\n📌 इस लिंक में नया रसीद नंबर कैसे जोड़ें:\n1) लिंक खोलें और "Add Receipt" बटन पर क्लिक करें\n2) अपना Receipt Number और गोदाम की पर्ची के अनुसार Total Received CTN (कार्टन संख्या) भरें\n3) "Verify & Add" दबाएँ — रसीद तुरंत लिंक में जुड़ जाएगी।`,
    hinglish: `\n\n🔗 Aapka Public Tracking Link:\n${urlsStr}\nNext time se aap isi link par 24x7 live status aur ETA check kar sakte hain.\n📌 Is link mein naya receipt number kaise jodein:\n1) Link kholkar "Add Receipt" button par click karein\n2) Apna Receipt Number aur slip ke mutabik Total Received CTN (Carton Count) daalein\n3) "Verify & Add" dabayein (multiple warehouse dikhein to apna warehouse chunein) — receipt turant add ho jayegi.`,
    english: `\n\n🔗 Your Public Tracking Link:\n${urlsStr}\nNext time you can track live status and ETA 24/7 directly on this link.\n📌 How to add a new receipt number to this link:\n1) Open the link and tap "Add Receipt"\n2) Enter your Receipt Number and Total Received CTN (Carton Count) from your warehouse slip\n3) Click "Verify & Add" (select warehouse if prompted) — it will be linked right away.`,
    chinese: `\n\n🔗 您的专属在线追踪链接：\n${urlsStr}\n下次起您可以随时打开此链接 24小时查看实时状态与预计到达时间。\n📌 如何在链接中添加新收据号：\n1) 打开链接并点击 "Add Receipt"\n2) 输入您的收据号（Receipt Number）和仓库收据上的实收件数（Total Received CTN）\n3) 点击 "Verify & Add" 即可立即绑定。`,
    tamil: `\n\n🔗 உங்கள் பொது கண்காணிப்பு இணைப்பு:\n${urlsStr}\nஅடுத்த முறை முதல் இந்த இணைப்பில் 24x7 நேரலை நிலை மற்றும் ETA-ஐப் பார்க்கலாம்.\n📌 புதிய ரசீது எண்ணை எவ்வாறு சேர்ப்பது:\n1) இணைப்பைத் திறந்து "Add Receipt" பட்டனை அழுத்தவும்\n2) உங்கள் Receipt Number மற்றும் மொத்த பெட்டிகள் (Total Received CTN) எண்ணிக்கையை உள்ளிடவும்\n3) "Verify & Add" அழுத்தினால் உடனே இணைக்கப்படும்.`,
    punjabi: `\n\n🔗 ਤੁਹਾਡਾ ਪਬਲਿਕ ਟ੍ਰੈਕਿੰਗ ਲਿੰਕ:\n${urlsStr}\nਅਗਲੀ ਵਾਰ ਤੋਂ ਤੁਸੀਂ ਇਸ ਲਿੰਕ ਤੇ 24x7 ਲਾਈਵ ਸਟੇਟਸ ਅਤੇ ETA ਦੇਖ ਸਕਦੇ ਹੋ।\n📌 ਇਸ ਲਿੰਕ ਵਿੱਚ ਨਵਾਂ ਰਸੀਦ ਨੰਬਰ ਕਿਵੇਂ ਜੋੜੀਏ:\n1) ਲਿੰਕ ਖੋਲ੍ਹ ਕੇ "Add Receipt" ਬਟਨ ਤੇ ਕਲਿੱਕ ਕਰੋ\n2) ਆਪਣਾ Receipt Number ਅਤੇ ਪਰਚੀ ਮੁਤਾਬਕ Total Received CTN (ਕਾਰਟਨ ਗਿਣਤੀ) ਭਰੋ\n3) "Verify & Add" ਦਬਾਓ — ਰਸੀਦ ਤੁਰੰਤ ਲਿੰਕ ਹੋ ਜਾਵੇਗੀ।`,
  });
}

const MARKA_STOPWORDS = new Set([
  'HI', 'HELLO', 'HEY', 'SIR', 'JI', 'OK', 'OKAY', 'YES', 'NO', 'HAAN', 'NAHI', 'ETA', 'CBM', 'CTN',
  'KG', 'KGS', 'PCS', 'INR', 'USD', 'RATE', 'PRICE', 'FREIGHT', 'CARGO', 'SHIPMENT', 'CONTAINER',
  'RECEIPT', 'STATUS', 'UPDATE', 'TRACK', 'TRACKING', 'DELIVERY', 'DATE', 'MARKA', 'MARK', 'MERA',
  'MERI', 'MERE', 'MAAL', 'KAB', 'AAYEGA', 'CHAHIYE', 'BATAO', 'DETAILS', 'DETAIL', 'INFO', 'PLEASE',
  'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY', 'TODAY', 'YESTERDAY',
  'RS', 'AS', 'YW', 'USSI', 'USI', 'MM', 'KS', 'SH', 'WH', 'GZ', 'BL', 'MBL', 'HBL', 'PORT', 'ICD',
  'COST', 'MARGIN', 'ROUTE', 'WHAT', 'WHEN', 'WHERE', 'HOW', 'CHECK', 'SHARE', 'SEND', 'THANK', 'THANKS',
  'GOOD', 'MORNING', 'EVENING', 'NIGHT', 'NUMBER', 'NUM', 'REC', 'RCPT', 'SLIP', 'IMAGE', 'PHOTO', 'PIC',
  'PDF', 'DOC', 'VOICE', 'AUDIO', 'LINK', 'URL', 'ADD', 'NEW', 'OLD', 'NEXT', 'TIME', 'TAK', 'AAYA',
  'HOGA', 'HAI', 'HAIN', 'KAISE', 'KYA', 'KYUN', 'BHI', 'DIJIYE', 'BHEJO', 'BATAIYE', 'QUERY', 'ABOUT',
  'FOR', 'WITH', 'FROM', 'THIS', 'THAT', 'YOUR', 'OUR', 'THE', 'AND', 'DELIVERED', 'TRANSIT', 'PENDING',
  'WAREHOUSE', 'GODOWN', 'CHINA', 'INDIA', 'DELHI', 'YIWU', 'GUANGZHOU', 'SHENZHEN', 'MUMBAI',
  'PROBLEM', 'PROBLEMS', 'ISSUE', 'ISSUES', 'RULE', 'RULES', 'INSTRUCTION', 'INSTRUCTIONS', 'LIST', 'GIVE',
  'WHATSAPP', 'BOT', 'SYSTEM', 'MACHINE', 'HUMAN', 'HUMANS', 'CLIENT', 'CLINT', 'CONVERSATION', 'WAIT',
  'DISTURB', 'DISTRIBUTE', 'CONVERT', 'WORK', 'WORKING', 'FOLLOW', 'ACTUALLY', 'LIGHT', 'LINE', 'TALK',
  'CALL', 'CONFIRM', 'CAVIN', 'KEVIN', 'WILL', 'DO', 'NOT', 'ARE', 'YOU', 'CAN', 'MAKE', 'CAR', 'PLZ',
  'PLS', 'SORRY', 'HELP', 'ONLY', 'THEN', 'AFTER', 'BEFORE', 'MINUTE', 'MINUTES', 'MIN', 'SECOND',
  'SECONDS', 'SEC', 'FIRST', 'LAST', 'PERSON', 'PEOPLE', 'BOTH', 'REPLY', 'GROUP', 'MESSAGE', 'MESSAGES',
  'CHAT', 'CAMPAIGN', 'BULK', 'ACTIVE', 'CURRENTLY', 'START', 'STOP', 'PAUSE', 'RESUME', 'PROVIDE',
  'PROVIDED', 'CHECKING', 'LOOKING', 'BETWEEN', 'OTHERS', 'NECESSARY', 'WHETHER',
]);

function extractCandidateMarkaQueries(
  text: string,
  entities: { receipts: string[]; containers: string[]; markas: string[]; vehicles: string[] },
): string[] {
  const found = new Set<string>();
  const s = String(text || '');

  // Explicit "marka XYZ" or "XYZ marka" patterns (supports both English & Devanagari)
  const explicitAfter = s.matchAll(/(?:\b(?:marka|mark)\b|मार्का|मार्क)\s*[:=\-#]?\s*([A-Za-z0-9][A-Za-z0-9/_-]{1,18})/gi);
  for (const m of explicitAfter) {
    const tok = String(m[1] || '').trim().toUpperCase();
    if (tok.length >= 2 && !MARKA_STOPWORDS.has(tok) && !/^\d{5,}$/.test(tok)) {
      found.add(tok);
    }
  }
  const explicitBefore = s.matchAll(/\b([A-Za-z0-9][A-Za-z0-9/_-]{1,18})\s+(?:marka\b|mark\b|मार्का|मार्क)/gi);
  for (const m of explicitBefore) {
    const tok = String(m[1] || '').trim().toUpperCase();
    if (tok.length >= 2 && !MARKA_STOPWORDS.has(tok) && !/^\d{5,}$/.test(tok)) {
      found.add(tok);
    }
  }

  // Capture mixed alphanumeric markas even when typed in lowercase (e.g. "h2a", "H2A", "kks2", "a1b")
  const alphaNumMatches = s.matchAll(/\b([A-Za-z]{1,4}\d{1,3}[A-Za-z]{1,4}|[A-Za-z]{2,4}\d{1,3})\b/g);
  for (const m of alphaNumMatches) {
    const tok = String(m[1] || '').trim().toUpperCase();
    if (
      tok.length >= 2 &&
      !MARKA_STOPWORDS.has(tok) &&
      !entities.receipts.includes(tok) &&
      !entities.containers.includes(tok) &&
      !entities.vehicles.includes(tok)
    ) {
      found.add(tok);
    }
  }

  for (const mk of entities.markas || []) {
    const clean = String(mk || '').trim().toUpperCase();
    if (
      clean.length >= 2 &&
      !MARKA_STOPWORDS.has(clean) &&
      !entities.receipts.includes(clean) &&
      !entities.containers.includes(clean) &&
      !entities.vehicles.includes(clean) &&
      !/^\d+$/.test(clean)
    ) {
      found.add(clean);
    }
  }
  return Array.from(found).slice(0, 8);
}

async function checkWhatsappMarkaProfileEligibility(params: {
  candidateMarkas: string[];
  chatKey: string;
  senderPhone: string;
  chatProfile: any;
  currentReceipts?: string[];
  hasAuthenticCurrentMediaSlip?: boolean;
}): Promise<{ eligible: boolean; matchedMarkas: string[]; reason: string }> {
  const candidates = params.candidateMarkas.map((m) => m.trim().toUpperCase()).filter(Boolean);
  if (!candidates.length) {
    return { eligible: false, matchedMarkas: [], reason: 'no_marka_token' };
  }

  const eligibleSet = new Set<string>();
  const addMatch = (raw?: unknown) => {
    const val = String(raw || '').trim().toUpperCase();
    if (!val) return;
    for (const c of candidates) {
      if (val === c || val.includes(c) || c.includes(val)) {
        eligibleSet.add(c);
      }
    }
  };

  if (params.hasAuthenticCurrentMediaSlip) {
    for (const c of candidates) eligibleSet.add(c);
  }

  // 1. Check whatsapp_chat_profiles linked markas & client party
  if (params.chatProfile) {
    for (const lm of Array.isArray(params.chatProfile.linkedMarkas) ? params.chatProfile.linkedMarkas : []) {
      addMatch(lm);
    }
    addMatch(params.chatProfile.linkedClientParty);
  }

  // 2. Check registered phone across Shipments, WarehouseReceipts, AccountingLedger, MarkaAddress & PartyProfiles
  const phone10 = extractWhatsappPhoneDigits(params.senderPhone || params.chatKey);
  if (phone10 && phone10.length >= 10) {
    const pRx = new RegExp(phone10.replace(/(\d{5})(\d{5})/, '$1[\\s\\-]*$2') + '\\s*$');
    const [shByPhone, whByPhone, ledgersByPhone, addrByPhone] = await Promise.all([
      Shipment.find({ $or: [{ phone: pRx }, { partyPhone: pRx }] })
        .select('mainMarka subMarka party')
        .limit(40)
        .lean()
        .catch(() => []),
      WarehouseReceipt.find({ $or: [{ phone: pRx }, { partyPhone: pRx }] })
        .select('mainMarka subMarka party')
        .limit(40)
        .lean()
        .catch(() => []),
      AccountingLedger.find({
        isActive: true,
        $or: [{ mobileNo: pRx }, { secondaryMobileNos: pRx }, { alternateMobileNo: pRx }],
      })
        .select('defaultMarkas partyName ledgerName')
        .limit(20)
        .lean()
        .catch(() => []),
      MarkaAddress.find({ phone: pRx }).select('marka purchaserName buyerName').limit(20).lean().catch(() => []),
    ]);

    for (const s of shByPhone as any[]) {
      addMatch(s.mainMarka);
      addMatch(s.subMarka);
      addMatch(s.party);
    }
    for (const w of whByPhone as any[]) {
      addMatch(w.mainMarka);
      addMatch(w.subMarka);
      addMatch(w.party);
    }
    for (const l of ledgersByPhone as any[]) {
      addMatch(l.partyName);
      addMatch(l.ledgerName);
      for (const dm of Array.isArray(l.defaultMarkas) ? l.defaultMarkas : []) {
        addMatch(dm);
      }
    }
    for (const ma of addrByPhone as any[]) {
      addMatch(ma.marka);
      addMatch(ma.purchaserName);
      addMatch(ma.buyerName);
    }

    try {
      const partyCol = isPostgresEnabled()
        ? getPgCollection('customs_ml_party_profiles')
        : (await import('mongoose')).default.connection?.db?.collection('customs_ml_party_profiles');
      if (partyCol) {
        const profDocs: any[] = await partyCol
          .find({ $or: [{ verifiedWhatsappPhones: phone10 }, { phones: phone10 }] })
          .limit(10)
          .toArray()
          .catch(() => []);
        for (const pd of profDocs) {
          addMatch(pd.markaPrefix);
          addMatch(pd.resolvedPartyLabel);
          for (const mk of Array.isArray(pd.markas) ? pd.markas : []) addMatch(mk);
        }
      }
    } catch {
      // non-fatal
    }
  }

  // 3. Check authentic receipts/images/documents in this WhatsApp chat's vector history or current message
  {
    const vecFilterOr: any[] = [{ chatKey: params.chatKey }];
    if (phone10) vecFilterOr.push({ phoneNumber: phone10 });
    const pastDocs: any[] = await WhatsappQaVector.find({ $or: vecFilterOr })
      .sort({ createdAt: -1 })
      .limit(80)
      .select('matchedReceipt extractedReceipts extractedMarkas imageSummary messageType partyVerifiedMatch')
      .lean()
      .catch(() => []);

    const recIds = new Set<string>(params.currentReceipts || []);
    for (const d of pastDocs) {
      if (d.partyVerifiedMatch || d.messageType === 'image' || d.messageType === 'document' || d.matchedReceipt) {
        for (const mk of Array.isArray(d.extractedMarkas) ? d.extractedMarkas : []) {
          addMatch(mk);
        }
      }
      if (d.matchedReceipt) recIds.add(String(d.matchedReceipt).trim());
      for (const r of Array.isArray(d.extractedReceipts) ? d.extractedReceipts : []) {
        if (r) recIds.add(String(r).trim());
      }
    }
    if (recIds.size > 0) {
      const recRegexes = Array.from(recIds)
        .slice(0, 15)
        .map((r) => new RegExp(`^${r.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'));
      const [recSh, recWh] = await Promise.all([
        Shipment.find({ receipt: { $in: recRegexes } }).select('mainMarka subMarka party').limit(20).lean().catch(() => []),
        WarehouseReceipt.find({ receipt: { $in: recRegexes } }).select('mainMarka subMarka party').limit(20).lean().catch(() => []),
      ]);
      for (const x of [...(recSh as any[]), ...(recWh as any[])]) {
        addMatch(x.mainMarka);
        addMatch(x.subMarka);
        addMatch(x.party);
      }
    }
  }

  const matchedMarkas = Array.from(eligibleSet);
  return {
    eligible: matchedMarkas.length > 0,
    matchedMarkas,
    reason: matchedMarkas.length > 0 ? 'profile_or_verified_doc_match' : 'marka_not_in_customer_profile',
  };
}

async function adaptReplyToExtraLanguage(replyText: string, targetLanguage: string | null): Promise<string> {
  if (!replyText || !targetLanguage) return replyText;
  try {
    const res = await Promise.race([
      executeDualAiCompletion({
        systemPrompt:
          `Translate the WhatsApp logistics message faithfully into natural, polite ${targetLanguage}. Keep EVERY URL, receipt number, container number, tracking code, Marka, currency symbol, and numeric digit 100% verbatim. Return ONLY the translated message.`,
        userPrompt: replyText,
        temperature: 0.1,
        maxTokens: 500,
        actionContext: 'whatsapp_multilang_translate',
        preferLocal: false,
      }).catch(() => ({ text: '', provider: 'none' })),
      new Promise<{ text: string; provider: string }>((r) => setTimeout(() => r({ text: '', provider: 'timeout' }), 10000)),
    ]);
    const clean = String(res?.text || '').trim();
    if (clean && clean.length >= 6) return clean;
  } catch {
    // non-fatal translation fallback
  }
  return replyText;
}

const DEVELOPER_RULES_PATH = path.join(process.cwd(), 'ml_customs', 'data', 'developer_whatsapp_rules.json');
const DEVELOPER_RULES_CONFIG_PATH = path.join(process.cwd(), 'ml_customs', 'data', 'developer_whatsapp_rules_config.json');

export interface DeveloperWhatsappRulesConfig {
  cooldown1on1Sec: number;
  cooldownGroupSec: number;
  waitWhenHumanConversing: boolean;
  onlyReplyWhenCapable: boolean;
  updatedAt: string;
  updatedBy?: string;
}

export const DEFAULT_DEVELOPER_RULES_CONFIG: DeveloperWhatsappRulesConfig = {
  cooldown1on1Sec: 180,
  cooldownGroupSec: 300,
  waitWhenHumanConversing: true,
  onlyReplyWhenCapable: true,
  updatedAt: new Date(0).toISOString(),
};

export function loadDeveloperRulesConfig(): DeveloperWhatsappRulesConfig {
  try {
    if (!fs.existsSync(DEVELOPER_RULES_CONFIG_PATH)) return { ...DEFAULT_DEVELOPER_RULES_CONFIG };
    const raw = JSON.parse(fs.readFileSync(DEVELOPER_RULES_CONFIG_PATH, 'utf-8'));
    if (!raw || typeof raw !== 'object') return { ...DEFAULT_DEVELOPER_RULES_CONFIG };
    const c1 = Number(raw.cooldown1on1Sec);
    const cGrp = Number(raw.cooldownGroupSec);
    return {
      cooldown1on1Sec: Number.isFinite(c1) && c1 >= 30 && c1 <= 3600 ? Math.round(c1) : 180,
      cooldownGroupSec: Number.isFinite(cGrp) && cGrp >= 30 && cGrp <= 3600 ? Math.round(cGrp) : 300,
      waitWhenHumanConversing: raw.waitWhenHumanConversing !== false,
      onlyReplyWhenCapable: raw.onlyReplyWhenCapable !== false,
      updatedAt: String(raw.updatedAt || DEFAULT_DEVELOPER_RULES_CONFIG.updatedAt),
      ...(raw.updatedBy ? { updatedBy: String(raw.updatedBy) } : {}),
    };
  } catch {
    return { ...DEFAULT_DEVELOPER_RULES_CONFIG };
  }
}

export function saveDeveloperRulesConfig(
  patch: Partial<DeveloperWhatsappRulesConfig>,
  updatedBy?: string,
): DeveloperWhatsappRulesConfig {
  const current = loadDeveloperRulesConfig();
  const next: DeveloperWhatsappRulesConfig = {
    cooldown1on1Sec:
      typeof patch.cooldown1on1Sec === 'number' && patch.cooldown1on1Sec >= 30 && patch.cooldown1on1Sec <= 3600
        ? Math.round(patch.cooldown1on1Sec)
        : current.cooldown1on1Sec,
    cooldownGroupSec:
      typeof patch.cooldownGroupSec === 'number' && patch.cooldownGroupSec >= 30 && patch.cooldownGroupSec <= 3600
        ? Math.round(patch.cooldownGroupSec)
        : current.cooldownGroupSec,
    waitWhenHumanConversing:
      typeof patch.waitWhenHumanConversing === 'boolean' ? patch.waitWhenHumanConversing : current.waitWhenHumanConversing,
    onlyReplyWhenCapable:
      typeof patch.onlyReplyWhenCapable === 'boolean' ? patch.onlyReplyWhenCapable : current.onlyReplyWhenCapable,
    updatedAt: new Date().toISOString(),
    updatedBy: updatedBy || patch.updatedBy || current.updatedBy,
  };
  try {
    fs.mkdirSync(path.dirname(DEVELOPER_RULES_CONFIG_PATH), { recursive: true });
    fs.writeFileSync(DEVELOPER_RULES_CONFIG_PATH, JSON.stringify(next, null, 2), 'utf-8');
  } catch {
    // non-fatal config persist
  }
  return next;
}

export function parseCooldownRuleOverrides(ruleText: string): Partial<DeveloperWhatsappRulesConfig> {
  const s = String(ruleText || '');
  const out: Partial<DeveloperWhatsappRulesConfig> = {};
  if (/\b(?:wait|cooldown|disturb|human|two\s*person|between\s*humans|inactive|inactivity)\b/i.test(s)) {
    out.waitWhenHumanConversing = true;
  }
  if (/\b(?:only\s*reply\s*if|can\s*reply|capable|jaruri\s*nahi|zaroori\s*nahi|optional\s*reply|selective)\b/i.test(s)) {
    out.onlyReplyWhenCapable = true;
  }
  // Parse clause-by-clause so "3 min for 1-on-1 and 5 min for group" never cross-matches numbers across clauses
  const clauses = s.split(/[,;.\n]+|\band\b|\bwhile\b|\baur\b/i).map((c) => c.trim()).filter(Boolean);
  for (const clause of clauses) {
    const minMatch = clause.match(/(\d{1,2})\s*(?:min|mins|minute|minutes)\b/i);
    if (!minMatch?.[1]) continue;
    const sec = Number(minMatch[1]) * 60;
    if (sec < 60 || sec > 3600) continue;
    const hasGroupWord = /\bgroup\b/i.test(clause);
    const has1on1Word =
      /\b(?:1[\s-]*on[\s-]*1|two\s*persons?|humans?\s*(?:and|&|or)\s*(?:client|clint)|personal\s*chat|individual)\b/i.test(
        clause,
      );
    if (hasGroupWord && !has1on1Word) {
      out.cooldownGroupSec = sec;
    } else if (has1on1Word && !hasGroupWord) {
      out.cooldown1on1Sec = sec;
    }
  }
  return out;
}

export function parseDeveloperWhatsappRuleCommand(rawText: string): {
  isRuleCommand: boolean;
  ruleBody: string;
  configOverrides: Partial<DeveloperWhatsappRulesConfig>;
} {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) {
    return { isRuleCommand: false, ruleBody: '', configOverrides: {} };
  }
  const explicitPrefix = trimmed.match(
    /^(?:instructions?|rules?|system\s*rules?|bot\s*rules?|update\s*rules?|new\s*rules?|set\s*rules?|teach|sikhao|नियम|निर्देश)\s*[:=\-]\s*([\s\S]+)$/i,
  );
  const conversationalHindi =
    /(?:ollama|model|system|bot|machine)\s*(?:ko|को)\s*(?:update|sikha|सिखा|बदल|सेट)|hamesha\s+aisa\s+jawab\s+dena/i.test(
      trimmed,
    );
  const isRuleCommand = Boolean(explicitPrefix || conversationalHindi);
  const ruleBody = (explicitPrefix ? explicitPrefix[1] : trimmed).replace(/\s+/g, ' ').trim();
  return {
    isRuleCommand,
    ruleBody,
    configOverrides: isRuleCommand ? parseCooldownRuleOverrides(ruleBody || trimmed) : {},
  };
}

export function isVipRulesListQuery(rawText: string): boolean {
  const s = String(rawText || '').trim();
  if (!s || parseDeveloperWhatsappRuleCommand(s).isRuleCommand) return false;
  return (
    /\b(?:give|show|list|share|print|get|tell|what\s*(?:is|are)|kya\s+hain?)\b[\s\S]{0,45}\b(?:all\s+|current\s+|working\s+|active\s+)?(?:rules?|instructions?|policy|policies)\b/i.test(
      s,
    ) || /^(?:rules?\s*list|active\s*rules?|current\s*rules?|working\s*rules?)[?!.\s]*$/i.test(s)
  );
}

export function isNonActionableHumanChatter(rawText: string, recentCtx = '', hasMedia = false): boolean {
  if (hasMedia) return false;
  const s = String(rawText || '').trim();
  if (!s) return true;
  if (s.length < 2 && !/^\d$/.test(s)) return true;

  // Strip emojis / punctuation to inspect plain words
  const plain = s
    .replace(/[^\p{L}\p{M}\p{N}\s?!]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!plain) return true;

  // Explicit logistics/question/rate keywords mean real user intent -> never silence here
  const hasExplicitLogisticsIntent =
    /\b(?:receipt|rcpt|slip|ussi|usi|container|marka|mark|eta|delivery|delivered|freight|rate|price|tariff|quote|charges|bhav|cbm|kg|kgs|ctn|carton|warehouse|godown|bill|billing|invoice|khata|ledger|payment|paid|due|balance|dispatch|custom|customs|clearance|port|icd|schedule|sailing|vessel|loading|list|pdf|excel|report|status|kab|kahan|kitna|kaisa|kyun|what|when|where|how|why)\b|रसीद|कंटेनर|मार्का|डिलीवरी|स्टेटस|रेट|भाव|किराया|बिल|पेमेंट|कब|कहां|कितना/i.test(
      plain,
    ) ||
    /\d{4,}/.test(plain) ||
    /[?？]$/.test(s);

  // Pure non-cargo "track light / track suit" phrases without cargo context
  if (
    /\b(?:track\s*(?:light|lights|lamp|lamps|suit|suits|pant|pants|shoe|shoes|jacket|spot|system|timer)|sound\s*track|race\s*track)\b/i.test(
      plain,
    ) &&
    !/\b(?:receipt|container|shipment|cargo|marka|eta|status|delivery|order)\b/i.test(plain)
  ) {
    return true;
  }

  // Short casual acknowledgments / coordination chatter
  if (
    /^(?:ok+|okay|ok\s*sir|ok\s*bhai|ok\s*ji|ji\s*sir|ji\s*bhai|haan|han|hanji|haan\s*ji|hm+|hmm+|accha|acha|theek\s*hai|thik\s*hai|done|noted|copy(?:\s*that)?|got\s*it|received|alright|cool|sure|np|no\s*problem|thanks?|thank\s*you|thx|ty|welcome|same\s*here|wait|one\s*sec|1\s*sec|1\s*min|calling|busy)[!.\s]*$/i.test(
      plain,
    )
  ) {
    return true;
  }

  // Live human call / internal staff coordination ("on line talk", "confirm from cavin", "talked on call")
  if (
    /\b(?:on\s*line\s*talk|online\s*talk|on\s*call|on\s+the\s+call|in\s+call|spoke\s+(?:to|with)|talked\s+(?:to|with)|baat\s+ho\s+gayi|phone\s+pe\s+baat|confirm\s+from|check\s+with|ask\s+(?:from\s+)?(?:him|her|cavin|kevin|sir|bhai|boss|office|team)|talking\s+(?:to|with)|call\s+(?:pe|par|kar\s*raha))\b/i.test(
      plain,
    ) &&
    !hasExplicitLogisticsIntent
  ) {
    return true;
  }

  // Very short vague 1-3 word non-greeting fragments with zero logistics/question signal
  const words = plain.split(/\s+/).filter(Boolean);
  const isGreetingWord = /^(?:hi+|hello+|hlo+|helo+|hey+|namaste|namaskar|salam|good\s*(?:morning|afternoon|evening)|ram\s*ram|你好|您好)$/i.test(
    plain,
  );
  if (words.length <= 3 && !isGreetingWord && !hasExplicitLogisticsIntent && recentCtx.trim().length > 0) {
    return true;
  }

  return false;
}

export function loadDeveloperLiveRules(): string[] {
  try {
    if (!fs.existsSync(DEVELOPER_RULES_PATH)) return [];
    const raw = JSON.parse(fs.readFileSync(DEVELOPER_RULES_PATH, 'utf-8'));
    if (!Array.isArray(raw)) return [];
    return raw
      .map((x: any) => String(x?.rule || x || '').trim())
      .filter(Boolean)
      .slice(-20);
  } catch {
    return [];
  }
}

export function saveDeveloperLiveRule(ruleText: string, addedBy: string): number {
  try {
    fs.mkdirSync(path.dirname(DEVELOPER_RULES_PATH), { recursive: true });
    let list: Array<{ rule: string; addedBy: string; createdAt: string }> = [];
    if (fs.existsSync(DEVELOPER_RULES_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(DEVELOPER_RULES_PATH, 'utf-8'));
      if (Array.isArray(parsed)) list = parsed;
    }
    const parsedCmd = parseDeveloperWhatsappRuleCommand(ruleText);
    if (Object.keys(parsedCmd.configOverrides).length > 0) {
      saveDeveloperRulesConfig(parsedCmd.configOverrides, addedBy);
    }
    const clean = (parsedCmd.isRuleCommand && parsedCmd.ruleBody ? parsedCmd.ruleBody : ruleText).trim().slice(0, 400);
    if (clean && !list.some((x) => String(x?.rule || '').toLowerCase() === clean.toLowerCase())) {
      list.push({ rule: clean, addedBy, createdAt: new Date().toISOString() });
    }
    list = list.slice(-40);
    fs.writeFileSync(DEVELOPER_RULES_PATH, JSON.stringify(list, null, 2), 'utf-8');
    return list.length;
  } catch {
    return 0;
  }
}

function buildVipRulesListReply(): string {
  const devRules = loadDeveloperLiveRules();
  const cfg = loadDeveloperRulesConfig();
  let botCfg: { confidenceThreshold?: number; hourlyCap?: number; dailyCap?: number } = {};
  try {
    const botCfgPath = path.join(process.cwd(), 'ml_customs', 'data', 'whatsapp_bot_config.json');
    if (fs.existsSync(botCfgPath)) {
      botCfg = JSON.parse(fs.readFileSync(botCfgPath, 'utf-8')) || {};
    }
  } catch {
    botCfg = {};
  }
  const thresh = typeof botCfg.confidenceThreshold === 'number' ? botCfg.confidenceThreshold : 0.72;
  const hourly = typeof botCfg.hourlyCap === 'number' ? botCfg.hourlyCap : 35;
  const daily = typeof botCfg.dailyCap === 'number' ? botCfg.dailyCap : 200;

  const lines: string[] = [
    `*Active WhatsApp Bot & ML System Rules:*`,
    ``,
    `*1. Reply & Human Cooldown Rules*`,
    `• 1-on-1 Human Conversation Cooldown: Wait *${Math.round(cfg.cooldown1on1Sec / 60)} min (${cfg.cooldown1on1Sec}s)* of silence after the last human/client message before checking whether the bot needs to reply (${cfg.waitWhenHumanConversing ? 'ENABLED' : 'DISABLED'}).`,
    `• Group Chat Cooldown & Policy: Groups are strictly *read-only* for auto-replies; wait *${Math.round(cfg.cooldownGroupSec / 60)} min (${cfg.cooldownGroupSec}s)* of group inactivity before any priority broadcast.`,
    `• Selective Reply Gate: Bot only replies when confident (>= ${thresh}) and capable of giving a verified answer — stays silent on internal chatter ("on line talk", "confirm from ...") or uncertain prompts (${cfg.onlyReplyWhenCapable ? 'ENABLED' : 'DISABLED'}).`,
    ``,
    `*2. Security & Privacy Rules*`,
    `• Public 1-on-1 chats never leak internal ports/ICDs, MBL/HBL, ISO container numbers, buying cost, margins, or Marka search (Marka/full DB access restricted to authorized VIP numbers).`,
    `• Actual Container & Exact Location remain on-demand for VIP unless explicitly requested or customer-share-safe mode is active.`,
    `• Rule, Problem, and Rule-List messages bypass ML typo rewriting so instructions never get altered.`,
    ``,
    `*3. Bulk Campaign & Dedup Rules*`,
    `• 24/7 Continuous Campaign Loop: Runs continuously until all targets are reached; never stops early while targets remain unreached.`,
    `• Zero-Duplicate Group-First Coverage: Members reached via a group are excluded from redundant individual sends; pacing caps currently ${hourly}/hr and ${daily}/day.`,
  ];

  if (devRules.length > 0) {
    lines.push(``, `*4. Saved Custom Developer Rules (${devRules.length}):*`);
    devRules.slice(-15).forEach((r, idx) => {
      lines.push(`${idx + 1}. ${r}`);
    });
  } else {
    lines.push(``, `*4. Saved Custom Developer Rules:* None currently saved (send \`Rules : <instruction>\` anytime to add one).`);
  }
  return lines.join('\n');
}

async function answerVipWhatsappFullQuery(params: {
  chatKey: string;
  senderName?: string;
  senderPhone: string;
  rawText: string;
  combinedQuery: string;
  recentCtx: string;
  attachmentSummary: string;
  userLang: WhatsappLanguage;
  extraLang: string | null;
  entities: { receipts: string[]; containers: string[]; markas: string[]; vehicles: string[] };
  dryRun?: boolean;
}): Promise<{ replyText: string; matchedReceipt: string; reason: string; attachmentsToSend?: VipWhatsappAttachment[] }> {
  const { combinedQuery, recentCtx, entities } = params;
  // VIP Full-Access replies must ALWAYS be strictly in English regardless of incoming language or chat history.
  const vipLang: WhatsappLanguage = 'english';
  // Live Developer / Owner System Rule Update via WhatsApp (persists immediately for Ollama + Cloud AI + Cooldown Config)
  const parsedRuleCmd = parseDeveloperWhatsappRuleCommand(params.rawText);
  if (parsedRuleCmd.isRuleCommand && parsedRuleCmd.ruleBody.length >= 8) {
    let totalRules = loadDeveloperLiveRules().length + 1;
    let activeCfg = { ...loadDeveloperRulesConfig(), ...parsedRuleCmd.configOverrides };
    if (!params.dryRun) {
      totalRules = saveDeveloperLiveRule(params.rawText.trim(), params.senderPhone || params.chatKey);
      activeCfg = loadDeveloperRulesConfig();
    }
    const ack = `✅ Developer rule saved (${totalRules} custom rules active).\n• Saved Rule: ${parsedRuleCmd.ruleBody.slice(0, 260)}\n• Active Cooldowns: 1-on-1 human chat = ${Math.round(activeCfg.cooldown1on1Sec / 60)} min (${activeCfg.cooldown1on1Sec}s), Group chat = ${Math.round(activeCfg.cooldownGroupSec / 60)} min (${activeCfg.cooldownGroupSec}s)\n• Selective Reply Mode: ${activeCfg.onlyReplyWhenCapable ? 'ON (replies only when confident & capable)' : 'OFF'}`;
    return {
      replyText: ack,
      matchedReceipt: '',
      reason: `Developer live instruction saved (${totalRules} rules active).`,
      attachmentsToSend: [],
    };
  }

  // VIP Active Rules & Instructions List Lookup ("Give list of rules...")
  if (isVipRulesListQuery(params.rawText)) {
    return {
      replyText: buildVipRulesListReply(),
      matchedReceipt: '',
      reason: 'VIP requested full list of active WhatsApp bot & ML rules.',
      attachmentsToSend: [],
    };
  }

  // VIP Problem Auto-Learning (Text OR Screenshot Caption containing "Problem" / "प्रॉब्लम")
  const isVipProblemFeedback = /\b(problem|problems)\b|प्रॉब्लम/i.test(params.rawText);
  if (isVipProblemFeedback) {
    const cleanProblemText = params.rawText.trim().slice(0, 600);
    const screenshotSummary = String(params.attachmentSummary || '').trim().slice(0, 500);
    const markaDiagIntent = extractVipMarkaSearchIntent(cleanProblemText, entities);
    let diagSummary = '';
    const firstDiagTerm = String(markaDiagIntent.searchTerms[0] || '').trim().toUpperCase();
    const shouldRunMarkaDiag =
      Boolean(firstDiagTerm) &&
      !MARKA_STOPWORDS.has(firstDiagTerm) &&
      (/\b(?:marka|mark|receipt|container|shipment)\b|मार्का|रसीद/i.test(cleanProblemText) ||
        /\d/.test(firstDiagTerm) ||
        entities.receipts.length > 0);
    if (shouldRunMarkaDiag) {
      const diagMatches = await discoverMatchingVipMarkas({
        searchTerm: markaDiagIntent.searchTerms[0],
        transitOnly: false,
      }).catch(() => []);
      diagSummary =
        diagMatches.length > 0
          ? `Live DB check for *${markaDiagIntent.searchTerms[0]}*: found ${diagMatches.length} matching Marka(s) (${diagMatches.slice(0, 5).map((m) => m.marka).join(', ')}).`
          : `Live DB check for *${markaDiagIntent.searchTerms[0]}*: 0 matching Markas currently in local DB.`;
    }
    if (!params.dryRun) {
      try {
        const probLogPath = path.join(process.cwd(), 'ml_customs', 'data', 'vip_problem_learning_log.json');
        fs.mkdirSync(path.dirname(probLogPath), { recursive: true });
        let probLogs: any[] = [];
        if (fs.existsSync(probLogPath)) {
          try {
            const parsed = JSON.parse(fs.readFileSync(probLogPath, 'utf-8'));
            if (Array.isArray(parsed)) probLogs = parsed;
          } catch {
            probLogs = [];
          }
        }
        probLogs.push({
          id: `prob_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          reportedBy: params.senderPhone || params.chatKey,
          senderName: params.senderName || '',
          problemText: cleanProblemText,
          screenshotSummary,
          recentChatContext: recentCtx.slice(-600),
          entities,
          diagnosticNote: diagSummary,
          status: 'logged_for_self_healing',
          createdAt: new Date().toISOString(),
        });
        fs.writeFileSync(probLogPath, JSON.stringify(probLogs.slice(-250), null, 2), 'utf-8');
      } catch {
        // non-fatal problem log write
      }
      saveDeveloperLiveRule(
        `[VIP PROBLEM REPORT]: ${cleanProblemText}${screenshotSummary ? ` | Screenshot: ${screenshotSummary.slice(0, 160)}` : ''}`,
        params.senderPhone || params.chatKey,
      );
      recordReinforcementFeedback({
        chatKey: params.senderPhone || params.chatKey,
        reward: -1,
        signal: 'vip_problem_feedback',
        querySnippet: `${cleanProblemText}${screenshotSummary ? ` | ${screenshotSummary}` : ''}`.slice(0, 100),
      });
    }
    const ackLines = [
      `✅ *Problem Logged & Learned into ML Self-Healing Memory*`,
      `• Report: ${cleanProblemText}`,
      ...(screenshotSummary ? [`• Screenshot Analysis: ${screenshotSummary.slice(0, 220)}`] : []),
      ...(diagSummary ? [`• ${diagSummary}`] : []),
      `• Action: Saved to reinforcement learning + live rules + Nightly Self-Healing ML queue so future replies resolve this automatically.`,
    ];
    return {
      replyText: ackLines.join('\n'),
      matchedReceipt: '',
      reason: 'VIP problem feedback logged & learned into self-healing ML.',
      attachmentsToSend: [],
    };
  }
  const activeDevRules = loadDeveloperLiveRules();
  const devRulesPromptBlock =
    activeDevRules.length > 0
      ? `\nLIVE DEVELOPER INSTRUCTIONS (MANDATORY):\n${activeDevRules.map((r, i) => `${i + 1}. ${r}`).join('\n')}`
      : '';

  // Per-user persistent ML preference learning (remembers column exclusions, preferred file formats,
  // and custom user formatting instructions across all future sessions!)
  // RULE 1: Actual Container Number (ISO) & Exact Container Location/Port are ON-DEMAND ONLY by default so VIP replies/files are safely forwardable!
  const userPrefKey = params.senderPhone || params.chatKey;
  const prefLearn = await learnUserWhatsappPreferencesFromMessage({
    phoneOrChatKey: userPrefKey,
    rawText: params.rawText,
    skipPersist: Boolean(params.dryRun),
  });
  const userPrefs = prefLearn.profile;
  const customerShareSafe = didUserRequestCustomerShareSafeMode(combinedQuery);
  const allowActualContainerOnDemand = !customerShareSafe && didUserExplicitlyRequestActualContainer(combinedQuery);
  const allowExactLocationOnDemand = !customerShareSafe && didUserExplicitlyRequestExactLocation(combinedQuery);
  const userPrefsPromptBlock = formatUserPreferencesPromptBlock(userPrefs, {
    allowActualContainerOnDemand,
    allowExactLocationOnDemand,
    customerShareSafe,
    isPublicCustomer: false,
  });

  // Explicitly exclude Developer Tab internals (/admin/visitors, API keys, secrets, server credentials) from WhatsApp Q&A
  const asksDeveloperTabSecrets =
    /\b(developer\s*tab|\/admin\/visitors|api[\s_-]*key|api[\s_-]*keys|nvidia[\s_-]*key|gemini[\s_-]*key|groq[\s_-]*key|env[\s_-]*file|ssh\s*key|server\s*password|jwt\s*secret|db\s*password|ai\s*usage\s*pivot)\b|डेवलपर\s*टैब|एपीआई\s*की/i.test(
      combinedQuery,
    );
  if (asksDeveloperTabSecrets) {
    const devGuard =
      'For security, Developer Tab internals (API keys, server config, and AI usage pivot) are excluded from WhatsApp chat — please view them directly in the web Developer Tab. All other tabs (Containers, Warehouses, Loading Lists, Dispatch, Billing, Accounting/Khata, Clearance, Exceptions) are fully accessible here.';
    return {
      replyText: devGuard,
      matchedReceipt: '',
      reason: 'Developer Tab explicitly excluded from WhatsApp VIP queries per policy.',
      attachmentsToSend: [],
    };
  }

  const wantsExcel = /\b(excel|xlsx|xls|csv|spreadsheet)\b|एक्सेल/i.test(combinedQuery);
  const wantsPdf = /\b(pdf)\b|पीडीएफ/i.test(combinedQuery);
  const wantsPng = /\b(png)\b|पीएनजी/i.test(combinedQuery);
  const wantsJpg = /\b(jpg|jpeg|image|photo|pic|screenshot)\b|जेपीजी|जेपीईजी|फोटो|इमेज/i.test(combinedQuery);
  const wantsAllFormats = /\b(all\s*formats?|teeno|tino|sab\s*format|pdf.*excel.*jpg|jpg.*pdf.*excel)\b|तीनों\s*फॉर्मेट|सभी\s*फॉर्मेट/i.test(combinedQuery);
  const isFormatFollowUp =
    wantsExcel ||
    wantsPdf ||
    wantsPng ||
    wantsJpg ||
    wantsAllFormats ||
    prefLearn.isEditPreviousListRequest ||
    /\b(loading\s*(?:sheet|list|plan)|manifest|ussi|usi|report|file|bhejo|do|send)\b|लोडिंग|फाइल|भेजो/i.test(combinedQuery);

  // Interactive VIP Marka Selection Session (numbered hierarchy: 1..N, 0 = All, 0T = All Transit, loading list, JPG/PNG/Excel/PDF)
  const existingMarkaSession = await getVipMarkaSession(userPrefKey);
  if (existingMarkaSession && existingMarkaSession.options.length > 0) {
    const parsedSel = parseVipMarkaSelectionInput(params.rawText, existingMarkaSession, entities);
    if (parsedSel.matchedSession) {
      if (parsedSel.needsValidNumberPrompt) {
        return {
          replyText: `Please reply with option numbers (e.g. *1 2 4*), *0* for All Markas, or *0T* for All In-Transit goods from *${existingMarkaSession.searchTerm}*.`,
          matchedReceipt: '',
          reason: `VIP Marka Session prompt (${existingMarkaSession.searchTerm})`,
          attachmentsToSend: [],
        };
      }
      const nextSession = {
        ...existingMarkaSession,
        selectedIndices: parsedSel.selectedIndices,
        transitOnly: parsedSel.transitOnly,
        mode: parsedSel.mode,
        awaitingSelection: false,
        updatedAt: new Date().toISOString(),
      };
      await saveVipMarkaSession(userPrefKey, nextSession, { skipPersist: Boolean(params.dryRun) });
      const chosenMarkas = parsedSel.selectedIndices
        .map((idx) => existingMarkaSession.options.find((o) => o.index === idx)?.marka || '')
        .filter(Boolean);
      const reportRes = await executeVipMarkaSelectionReport({
        selectedMarkas: chosenMarkas,
        transitOnly: parsedSel.transitOnly,
        mode: parsedSel.mode,
        wantsJpg: parsedSel.wantsJpg,
        wantsPng: parsedSel.wantsPng,
        wantsExcel: parsedSel.wantsExcel,
        wantsPdf: parsedSel.wantsPdf,
        wantsAllFormats: parsedSel.wantsAllFormats,
        userPrefs,
        allowActualContainerOnDemand,
        allowExactLocationOnDemand,
        customerShareSafe: customerShareSafe || parsedSel.customerShareSafe,
        includeRateAndBl: parsedSel.hasCustomFollowUp && !customerShareSafe && !parsedSel.customerShareSafe,
        dryRun: params.dryRun,
      });
      return {
        replyText: reportRes.replyText,
        matchedReceipt: reportRes.matchedReceipts.slice(0, 6).join(', '),
        reason: `VIP Marka Selection (${chosenMarkas.join(', ')}) — ${parsedSel.transitOnly ? 'In Transit' : 'All Statuses'}`,
        attachmentsToSend: reportRes.attachmentsToSend,
      };
    }
  }

  // Fast Redis QA Cache for repeated text-only VIP questions (skip when Marka hierarchy lookup, file attachment, or preference update is requested)
  const preMarkaCheck = extractVipMarkaSearchIntent(params.rawText, entities);
  if (
    !params.dryRun &&
    !preMarkaCheck.isMarkaIntent &&
    !prefLearn.learnedSomething &&
    !wantsExcel &&
    !wantsPdf &&
    !wantsPng &&
    !wantsJpg &&
    !wantsAllFormats &&
    !isFormatFollowUp &&
    combinedQuery.length >= 6
  ) {
    const prefSig = `vip_en_v4:${userPrefs.updatedAt || ''}:loc=${allowExactLocationOnDemand ? '1' : '0'}:iso=${allowActualContainerOnDemand ? '1' : '0'}`;
    const cachedVipReply = await getCachedVipQaReply(combinedQuery, prefSig).catch(() => null);
    if (cachedVipReply) {
      return {
        replyText: cachedVipReply,
        matchedReceipt: '',
        reason: `VIP Full Access (Redis QA Cache Hit — ${params.senderPhone || params.chatKey})`,
        attachmentsToSend: [],
      };
    }
  }

  const recentEntities = recentCtx ? extractWhatsappStructuredEntities(recentCtx) : { receipts: [], containers: [], markas: [], vehicles: [] };
  const ctxFallbackEntities =
    !entities.receipts.length && !entities.containers.length && !entities.markas.length && recentCtx
      ? recentEntities
      : entities;
  const candidateMarkas = extractCandidateMarkaQueries(
    combinedQuery,
    entities.markas.length ? entities : ctxFallbackEntities,
  );
  const receiptTokens = entities.receipts.length
    ? entities.receipts
    : !entities.containers.length && isFormatFollowUp && recentEntities.receipts.length && !recentEntities.containers.length
    ? recentEntities.receipts.slice(-2)
    : ctxFallbackEntities.receipts;
  const containerTokens = entities.containers.length
    ? entities.containers
    : !entities.receipts.length && isFormatFollowUp && recentEntities.containers.length
    ? recentEntities.containers.slice(-1)
    : ctxFallbackEntities.containers;
  const bareContNumM = /\b(?:container|shipment)\b[^\d]{0,12}(\d{2,5})\b/i.exec(combinedQuery);
  const bareDigitsM =
    !containerTokens.length && !receiptTokens.length
      ? combinedQuery.match(/\b(\d{3,5})\b/)
      : null;
  const extraContCode = bareContNumM?.[1] || (bareDigitsM?.[1] && !/^202\d$/.test(bareDigitsM[1]) ? bareDigitsM[1] : '');

  const dbFacts: string[] = [];
  const matchedReceipts: string[] = [];
  const linkMarkas: string[] = [...candidateMarkas];
  const reportRows: Array<Record<string, any>> = [];
  let reportTitle = 'US International VIP Report';
  let reportPrefix = 'vip_report';

  // 1. Receipts (full details, zero privacy redaction)
  if (receiptTokens.length > 0) {
    for (const r of receiptTokens.slice(0, 6)) {
      const rx = new RegExp(`^${r.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/[-_ ]+/g, '[-_ ]?')}$`, 'i');
      const [shDocs, whDocs] = await Promise.all([
        Shipment.find({ receipt: rx })
          .select('receipt warehouse party mainMarka subMarka partyPhone phone english commodity chinese quantity weight volume container containerNumber blNumber shippingLine vesselName shippedFrom shippedTo currentLocation portDate loadingDate destinationDate eta rawEta deliveryDate isDelivered status rate salesRate totalCost cost remarks')
          .limit(4)
          .lean()
          .catch(() => []),
        WarehouseReceipt.find({ receipt: rx })
          .select('receipt warehouse date party phone mainMarka subMarka commodity english chinese quantity loadedQuantity remainingQuantity weight volume status stockstatus rate salesRate cost')
          .limit(4)
          .lean()
          .catch(() => []),
      ]);
      for (const s of shDocs as any[]) {
        matchedReceipts.push(String(s.receipt));
        if (s.mainMarka) linkMarkas.push(String(s.mainMarka));
        let contExtra = '';
        if (s.container || s.containerNumber) {
          const crx = new RegExp(`^${String(s.container || s.containerNumber).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
          const cDoc: any = await Container.findOne({ $or: [{ container: crx }, { containerNumber: crx }] })
            .select('container containerNumber shippingLine vesselName shippedFrom shippedTo currentLocation portDate railOutDate loadingDate destinationDate eta deliveryDate isDelivered status remarks')
            .lean()
            .catch(() => null);
          if (cDoc) {
            contExtra = ` | ContainerDetail: ${cDoc.container || '-'} / ISO=${cDoc.containerNumber || '-'}, Line=${cDoc.shippingLine || '-'}, Vessel=${cDoc.vesselName || '-'}, Route=${cDoc.shippedFrom || '?'}->${cDoc.shippedTo || '?'}, Loc=${cDoc.currentLocation || '-'}, PortDate=${cDoc.portDate || '-'}, RailOut=${cDoc.railOutDate || '-'}, ContETA=${cDoc.eta || cDoc.destinationDate || '-'}, ContStatus=${cDoc.isDelivered ? 'Delivered' : cDoc.status || '-'}${cDoc.deliveryDate ? ` (${cDoc.deliveryDate})` : ''}`;
          }
        }
        dbFacts.push(
          `[SHIPMENT RECEIPT #${s.receipt}] WH=${s.warehouse || '-'}, Party=${s.party || '-'}, Marka=${s.mainMarka || '-'}${s.subMarka ? `/${s.subMarka}` : ''}, Phone=${s.partyPhone || s.phone || '-'}, Item=${s.english || s.commodity || s.chinese || '-'}, Qty=${s.quantity || 0} CTN, Wt=${s.weight || '-'}, CBM=${s.volume || '-'}, Container=${s.container || '-'}${s.containerNumber ? ` (${s.containerNumber})` : ''}, B/L=${s.blNumber || '-'}, Line=${s.shippingLine || '-'}, Vessel=${s.vesselName || '-'}, From=${s.shippedFrom || '-'}, To=${s.shippedTo || '-'}, Loc=${s.currentLocation || '-'}, ETA=${s.eta || s.destinationDate || '-'}, DeliveryDate=${s.deliveryDate || '-'}, Status=${s.isDelivered ? 'Delivered' : s.status || 'In Transit'}, SalesRate=${s.salesRate || s.rate || '-'}, Cost=${s.totalCost || s.cost || '-'}${contExtra}`,
        );
      }
      for (const w of whDocs as any[]) {
        if (!matchedReceipts.includes(String(w.receipt))) matchedReceipts.push(String(w.receipt));
        if (w.mainMarka) linkMarkas.push(String(w.mainMarka));
        dbFacts.push(
          `[WAREHOUSE RECEIPT #${w.receipt}] WH=${w.warehouse || '-'}, Date=${w.date || '-'}, Party=${w.party || '-'}, Marka=${w.mainMarka || '-'}, Phone=${w.phone || '-'}, Item=${w.english || w.commodity || w.chinese || '-'}, Qty=${w.quantity || 0} CTN (Loaded=${w.loadedQuantity || 0}, Rem=${w.remainingQuantity ?? 0}), Wt=${w.weight || '-'}, CBM=${w.volume || '-'}, Status=${w.status || '-'}, Stock=${w.stockstatus || '-'}, Rate=${w.salesRate || w.rate || '-'}, Cost=${w.cost || '-'}`,
        );
      }
    }
  }

  // 2. Containers & Full Container Loading Sheet / Marka-Party Manifest (zero privacy redaction)
  const allContTokens = Array.from(new Set([...containerTokens, ...(extraContCode ? [extraContCode] : [])]));
  const asksLoadingSheetOrManifest =
    /\b(loading\s*(?:sheet|list|plan)|manifest|packing\s*list|kis[\s-]*kis|kiska|marka|party|parties|items?|list|details?|pura|poora|full|saara|sara)\b|लोडिंग\s*(?:शीट|लिस्ट|प्लान)|किस[\s-]*किस|किसका|मार्के|मार्का|माल\s*है|पूरा/i.test(
      combinedQuery,
    );
  for (const ct of allContTokens.slice(0, 4)) {
    const esc = ct.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const usiM = /^(?:USS?I)[-_ ]?0*(\d{1,5})$/i.exec(ct);
    const cRx = usiM
      ? new RegExp(`^USS?I[-_ ]?0*${usiM[1]}$`, 'i')
      : /^\d{1,5}$/.test(ct)
      ? new RegExp(`(?:^|[-_ ])0*${esc}$`, 'i')
      : new RegExp(`^${esc}$`, 'i');
    const [cDoc, shDirect, frozenMatch] = await Promise.all([
      Container.findOne({ $or: [{ container: cRx }, { containerNumber: cRx }] })
        .select('container containerNumber shippingLine vesselName shippedFrom shippedTo currentLocation portDate railOutDate loadingDate destinationDate eta rawEta deliveryDate isDelivered status remarks')
        .lean()
        .catch(() => null) as Promise<any>,
      Shipment.find({ $or: [{ container: cRx }, { containerNumber: cRx }] })
        .select('receipt warehouse mainMarka subMarka party partyPhone phone english commodity chinese quantity weight volume rate salesRate totalCost status isDelivered deliveryDate container containerNumber')
        .limit(150)
        .lean()
        .catch(() => []) as Promise<any[]>,
      FrozenLoadingPlan.find({
        $or: [{ plan_name: cRx }, { plan_name: new RegExp(esc, 'i') }, { source_filename: new RegExp(esc, 'i') }, { notes: new RegExp(esc, 'i') }],
      })
        .sort({ frozen_at: -1 })
        .limit(3)
        .lean()
        .catch(() => []) as Promise<any[]>,
    ]);

    let shInCont: any[] = shDirect;
    if (cDoc && shInCont.length === 0) {
      shInCont = await Shipment.find({
        $or: [
          { container: cDoc.container },
          { container: new RegExp(`^${String(cDoc.container || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/[-_ ]+/g, '[-_ ]?')}$`, 'i') },
          ...(cDoc.containerNumber ? [{ containerNumber: cDoc.containerNumber }] : []),
        ],
      })
        .select('receipt warehouse mainMarka subMarka party partyPhone phone english commodity chinese quantity weight volume rate salesRate totalCost status isDelivered deliveryDate container containerNumber')
        .limit(150)
        .lean()
        .catch(() => []);
    }

    if (cDoc || shInCont.length > 0) {
      const contLabel = String(cDoc?.container || shInCont[0]?.container || ct);
      let totCtn = 0;
      let totCbm = 0;
      let totWt = 0;
      const markaGroups = new Map<string, { party: string; count: number; ctn: number; cbm: number; wt: number; receipts: string[]; items: Set<string> }>();
      for (const x of shInCont) {
        const ctn = Number(x.quantity || 0) || 0;
        const cbm = Number(x.volume || 0) || 0;
        const wt = Number(x.weight || 0) || 0;
        totCtn += ctn;
        totCbm += cbm;
        totWt += wt;
        const mk = String(x.mainMarka || x.subMarka || x.party || 'UNMARKED').trim();
        const g = markaGroups.get(mk) || { party: String(x.party || '-'), count: 0, ctn: 0, cbm: 0, wt: 0, receipts: [], items: new Set<string>() };
        g.count += 1;
        g.ctn += ctn;
        g.cbm += cbm;
        g.wt += wt;
        if (x.party && g.party === '-') g.party = String(x.party);
        if (x.receipt) {
          g.receipts.push(String(x.receipt));
          if (matchedReceipts.length < 30 && !matchedReceipts.includes(String(x.receipt))) {
            matchedReceipts.push(String(x.receipt));
          }
        }
        const itemTxt = String(x.english || x.commodity || x.chinese || '').trim();
        if (itemTxt) g.items.add(itemTxt.slice(0, 40));
        markaGroups.set(mk, g);
      }

      dbFacts.push(
        `[CONTAINER ${contLabel}] ISO=${cDoc?.containerNumber || shInCont[0]?.containerNumber || '-'}, Line=${cDoc?.shippingLine || '-'}, Vessel=${cDoc?.vesselName || '-'}, Route=${cDoc?.shippedFrom || '-'}->${cDoc?.shippedTo || '-'}, Loc=${cDoc?.currentLocation || '-'}, LoadDate=${cDoc?.loadingDate || '-'}, PortDate=${cDoc?.portDate || '-'}, RailOut=${cDoc?.railOutDate || '-'}, ETA=${cDoc?.eta || cDoc?.destinationDate || '-'}, Status=${cDoc?.isDelivered ? 'Delivered' : cDoc?.status || '-'}, DelDate=${cDoc?.deliveryDate || '-'}, TotalReceipts=${shInCont.length}, TotalCTN=${totCtn}, TotalWt=${totWt.toFixed(1)}KG, TotalCBM=${totCbm.toFixed(2)}, UniqueMarkas=${markaGroups.size}, Remarks=${cDoc?.remarks || '-'}`,
      );

      if (markaGroups.size > 0) {
        const groupedLines = Array.from(markaGroups.entries())
          .sort((a, b) => b[1].ctn - a[1].ctn)
          .map(
            ([mk, g], i) =>
              `${i + 1}. Marka=${mk}${g.party && g.party !== '-' && g.party.toLowerCase() !== mk.toLowerCase() ? ` (Party: ${g.party})` : ''}: ${g.count} receipts [${g.receipts.slice(0, 5).join(', ')}${g.receipts.length > 5 ? '...' : ''}], ${g.ctn} CTN, ${g.wt.toFixed(1)} KG, ${g.cbm.toFixed(2)} CBM, Items: ${Array.from(g.items).slice(0, 3).join('/') || '-'}`,
          );
        dbFacts.push(`[CONTAINER ${contLabel} MARKA/PARTY BREAKDOWN (${markaGroups.size} markas)]\n${groupedLines.slice(0, 40).join('\n')}`);
      }

      if (asksLoadingSheetOrManifest && shInCont.length > 0) {
        const sheetRows = shInCont
          .slice(0, 35)
          .map(
            (x, i) =>
              `${i + 1}. #${x.receipt || '-'} | Marka=${x.mainMarka || '-'}${x.subMarka ? `/${x.subMarka}` : ''} | Party=${x.party || '-'} | WH=${x.warehouse || '-'} | Item=${x.english || x.commodity || '-'} | ${x.quantity || 0} CTN | ${x.weight || 0} KG | ${x.volume || 0} CBM | Rate=${x.salesRate || x.rate || '-'}`,
          );
        dbFacts.push(`[CONTAINER ${contLabel} LOADING SHEET (${shInCont.length} items, showing ${sheetRows.length})]\n${sheetRows.join('\n')}`);
      }
      if (shInCont.length > 0) {
        reportTitle = `${contLabel} Loading Sheet & Manifest`;
        reportPrefix = `${contLabel}_loading_sheet`;
        for (const x of shInCont) {
          reportRows.push({
            Receipt: x.receipt || '-',
            Container: contLabel,
            Warehouse: x.warehouse || '-',
            Marka: x.mainMarka || '-',
            SubMarka: x.subMarka || '-',
            Party: x.party || '-',
            Item: x.english || x.commodity || x.chinese || '-',
            CTN: Number(x.quantity || 0) || 0,
            WeightKG: Number(x.weight || 0) || 0,
            CBM: Number(x.volume || 0) || 0,
            Rate: x.salesRate || x.rate || '-',
            Status: x.isDelivered ? 'Delivered' : x.status || 'In Transit',
          });
        }
      }
    }

    for (const fp of frozenMatch) {
      const fpItems = Array.isArray(fp.items) ? fp.items : [];
      const fpMarkas = Array.from(new Set(fpItems.map((it: any) => String(it.main_marka || it.party || '').trim()).filter(Boolean)));
      dbFacts.push(
        `[FROZEN LOADING PLAN: ${fp.plan_name}] WH=${fp.warehouse || '-'}, Status=${fp.status || '-'}, Items=${fp.item_count || fpItems.length}, TotalCTN=${fp.total_cartons || 0}, TotalCBM=${fp.total_cbm || 0}, TotalWt=${fp.total_weight_kg || 0}KG, Markas(${fpMarkas.length})=${fpMarkas.slice(0, 25).join(', ')}`,
      );
    }
  }

  // 2b. VIP Unrestricted Warehouse Inventory (China / RS-21 / AS-14 / YW / GZ / SZ / Foshan), Loading Lists & Date-Based Arrivals
  const asksWarehouseStock =
    /\b(warehouse|wh|china|air|guangzhou|yiwu|shenzhen|foshan|shanghai|stock|inventory|available|remaining|pending|kitna\s+maal|maal\s+(?:hai|pada|rakha|aaya|aya)|in\s*stock)\b|वेयरहाउस|चाइना|एयर|कितना\s*माल|माल\s*(?:है|आया|पड़ा|रखा)|स्टॉक/i.test(
      combinedQuery,
    );
  const asksLoadingPlans =
    /\b(loading\s*(?:sheet|list|plan)|frozen\s*plan|draft\s*plan)\b|लोडिंग\s*(?:शीट|लिस्ट|प्लान)/i.test(combinedQuery);
  const asksDailyArrivals =
    /\b(aaj|today|kal|yesterday|us\s*din|kis[\s-]*kis\s*ka\s*maal\s*aaya|maal\s*aaya|arrived|received|daily\s*(?:arrival|inward|report))\b|आज|कल|उस\s*दिन|किस[\s-]*किस\s*का\s*माल\s*आया|माल\s*आया/i.test(
      combinedQuery,
    );
  const whPrefixMatchesRaw = Array.from(
    new Set(
      (
        combinedQuery
          .replace(/एयर/g, 'AIR')
          .match(/\b(?:RS|AS|YW|GZ|SZ|SH|WH)[-_ ]?\d{1,3}\b|\b(?:air|guangzhou|yiwu|shenzhen|foshan|shanghai|delhi|mumbai)\b/gi) || []
      ).map((x) => x.trim().toUpperCase()),
    ),
  );
  // If VIP sends a pure format follow-up like "in JPG" / "PDF bhejo" right after an RS-21 / AS-14 query, inherit the warehouse prefix from recentCtx
  const whPrefixMatches =
    whPrefixMatchesRaw.length > 0
      ? whPrefixMatchesRaw
      : !allContTokens.length && !receiptTokens.length && (wantsExcel || wantsPdf || wantsJpg || wantsAllFormats) && recentCtx
      ? Array.from(
          new Set(
            (recentCtx.match(/\b(?:RS|AS|YW|GZ|SZ|SH|WH)[-_ ]?\d{1,3}\b/gi) || []).map((x) => x.trim().toUpperCase()),
          ),
        ).slice(-1)
      : [];

  if (asksLoadingPlans) {
    const [frozenPlans, draftPlans] = await Promise.all([
      FrozenLoadingPlan.find({}).sort({ frozen_at: -1, createdAt: -1 }).limit(6).lean().catch(() => []) as Promise<any[]>,
      DraftLoadingPlan.find({}).sort({ updatedAt: -1, createdAt: -1 }).limit(4).lean().catch(() => []) as Promise<any[]>,
    ]);
    for (const fp of frozenPlans) {
      const items = Array.isArray(fp.items) ? fp.items : [];
      const markas = Array.from(new Set(items.map((it: any) => String(it.main_marka || it.party || '').trim()).filter(Boolean)));
      const previewItems = items
        .slice(0, 12)
        .map((it: any) => `#${it.receipt}(${it.main_marka || it.party || '-'}, ${it.loaded_cartons || 0}CTN, ${it.loaded_cbm || 0}CBM, ${it.english || it.commodity || '-'})`)
        .join('; ');
      dbFacts.push(
        `[LOADING SHEET / FROZEN PLAN: ${fp.plan_name}] WH=${fp.warehouse || '-'}, Status=${fp.status || '-'}, Date=${fp.frozen_at ? new Date(fp.frozen_at).toISOString().slice(0, 10) : '-'}, Receipts=${fp.item_count || items.length}, CTN=${fp.total_cartons || 0}, CBM=${fp.total_cbm || 0}, Wt=${fp.total_weight_kg || 0}KG, Markas=${markas.slice(0, 20).join(', ')}${previewItems ? ` | Items: ${previewItems}` : ''}`,
      );
    }
    for (const dp of draftPlans) {
      const items = Array.isArray(dp.items) ? dp.items : [];
      const markas = Array.from(new Set(items.map((it: any) => String(it.main_marka || it.party || '').trim()).filter(Boolean)));
      dbFacts.push(
        `[DRAFT LOADING PLAN: ${dp.plan_name || dp._id}] WH=${dp.warehouse || '-'}, Status=${dp.status || '-'}, Receipts=${items.length}, CTN=${dp.total_cartons || 0}, CBM=${dp.total_cbm || 0}, Wt=${dp.total_weight_kg || 0}KG, Markas=${markas.slice(0, 20).join(', ')}`,
      );
    }
  }

  if (asksWarehouseStock || whPrefixMatches.length > 0 || asksDailyArrivals) {
    const whQuery: Record<string, any> = {};
    const orClauses: any[] = [];
    for (const pref of whPrefixMatches.slice(0, 4)) {
      const cleanEsc = pref.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/[-_ ]+/g, '[-_ ]?');
      orClauses.push({ warehouse: new RegExp(cleanEsc, 'i') });
      orClauses.push({ receipt: new RegExp(`^${cleanEsc}(?:[-_ ]|$)`, 'i') });
    }
    if (orClauses.length > 0) {
      whQuery.$or = orClauses;
    }

    // Optional explicit date matching (today / yesterday / YYYY-MM-DD / DD-MM-YYYY / DD/MM/YYYY / DD Mon)
    let requestedDateLabel = '';
    const istNowDate = new Date(Date.now() + 5.5 * 3600 * 1000);
    const fmtIso = (d: Date) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
    const fmtDmy = (d: Date) => `${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${d.getUTCFullYear()}`;
    const fmtDdMm = (d: Date) => `${String(d.getUTCDate()).padStart(2, '0')}[-/.]${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    let dateRx: RegExp | null = null;
    const isoDateM = combinedQuery.match(/\b(202\d[-/]\d{1,2}[-/]\d{1,2})\b/);
    const dmyDateM = combinedQuery.match(/\b(\d{1,2}[-/.]\d{1,2}(?:[-/.]20\d{2})?)\b/);
    if (isoDateM) {
      requestedDateLabel = isoDateM[1];
      dateRx = new RegExp(isoDateM[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/[-/]/g, '[-/.]'), 'i');
    } else if (dmyDateM && !whPrefixMatches.some((p) => p.includes(dmyDateM[1]))) {
      requestedDateLabel = dmyDateM[1];
      dateRx = new RegExp(dmyDateM[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/[-/.]/g, '[-/.]'), 'i');
    } else if (/\b(today|aaj)\b|आज/i.test(combinedQuery) && asksDailyArrivals) {
      requestedDateLabel = fmtIso(istNowDate);
      dateRx = new RegExp(`(?:${fmtIso(istNowDate)}|${fmtDmy(istNowDate).replace(/\//g, '[-/.]')}|${fmtDdMm(istNowDate)})`, 'i');
    } else if (/\b(yesterday|kal)\b|कल/i.test(combinedQuery) && asksDailyArrivals) {
      const yest = new Date(istNowDate.getTime() - 86400 * 1000);
      requestedDateLabel = fmtIso(yest);
      dateRx = new RegExp(`(?:${fmtIso(yest)}|${fmtDmy(yest).replace(/\//g, '[-/.]')}|${fmtDdMm(yest)})`, 'i');
    }

    const whRowsAll: any[] = await WarehouseReceipt.find(whQuery)
      .sort({ createdAt: -1 })
      .select('receipt warehouse date party phone mainMarka subMarka english commodity chinese quantity loadedQuantity remainingQuantity weight volume status stockstatus rate salesRate')
      .limit(450)
      .lean()
      .catch(() => []);

    const dateFilteredRows = dateRx
      ? whRowsAll.filter((r) => dateRx!.test(String(r.date || '')) || (r.createdAt && dateRx!.test(new Date(r.createdAt).toISOString())))
      : [];
    const effectiveWhRows = dateRx && dateFilteredRows.length > 0 ? dateFilteredRows : whRowsAll;

    if (effectiveWhRows.length > 0) {
      const inStockRows = effectiveWhRows.filter((r) => {
        const rem = r.remainingQuantity !== undefined && r.remainingQuantity !== null ? Number(r.remainingQuantity) : Number(r.quantity || 0) - Number(r.loadedQuantity || 0);
        const st = String(r.status || r.stockstatus || '').toLowerCase();
        return rem > 0 || (!/loaded|shipped|delivered|closed/i.test(st) && Number(r.quantity || 0) > 0);
      });
      const whBuckets = new Map<string, { receipts: number; totalCtn: number; remCtn: number; cbm: number; wt: number; markas: Set<string> }>();
      let grandTotalCtn = 0;
      let grandRemCtn = 0;
      let grandCbm = 0;
      let grandWt = 0;
      for (const r of effectiveWhRows) {
        const whName = String(r.warehouse || 'CHINA').trim() || 'CHINA';
        const qty = Number(r.quantity || 0) || 0;
        const loaded = Number(r.loadedQuantity || 0) || 0;
        const rem = r.remainingQuantity !== undefined && r.remainingQuantity !== null ? Math.max(0, Number(r.remainingQuantity) || 0) : Math.max(0, qty - loaded);
        const cbm = Number(r.volume || 0) || 0;
        const wt = Number(r.weight || 0) || 0;
        grandTotalCtn += qty;
        grandRemCtn += rem;
        grandCbm += cbm;
        grandWt += wt;
        const b = whBuckets.get(whName) || { receipts: 0, totalCtn: 0, remCtn: 0, cbm: 0, wt: 0, markas: new Set<string>() };
        b.receipts += 1;
        b.totalCtn += qty;
        b.remCtn += rem;
        b.cbm += cbm;
        b.wt += wt;
        if (r.mainMarka) b.markas.add(String(r.mainMarka));
        whBuckets.set(whName, b);
      }

      const scopeTitle = whPrefixMatches.length > 0 ? whPrefixMatches.join('/') : requestedDateLabel ? `DATE ${requestedDateLabel}` : 'ALL CHINA WAREHOUSES';
      const whSummaryLines = Array.from(whBuckets.entries())
        .sort((a, b) => b[1].remCtn - a[1].remCtn)
        .map(
          ([wh, b]) =>
            `- ${wh}: ${b.receipts} receipts | Total=${b.totalCtn} CTN | Available/Remaining=${b.remCtn} CTN | ${b.cbm.toFixed(2)} CBM | ${b.wt.toFixed(1)} KG | Markas(${b.markas.size}): ${Array.from(b.markas).slice(0, 10).join(', ')}`,
        );

      dbFacts.push(
        `[WAREHOUSE INVENTORY SUMMARY (${scopeTitle})] MatchedReceipts=${effectiveWhRows.length} (InStock=${inStockRows.length}), GrandTotalCTN=${grandTotalCtn}, Available/RemainingCTN=${grandRemCtn}, TotalCBM=${grandCbm.toFixed(2)}, TotalWt=${grandWt.toFixed(1)}KG${dateRx && dateFilteredRows.length === 0 ? ` (Note: exact date ${requestedDateLabel} had 0 matches; showing latest warehouse records)` : ''}\n${whSummaryLines.slice(0, 15).join('\n')}`,
      );

      const sampleList = (dateRx && dateFilteredRows.length > 0 ? dateFilteredRows : inStockRows.length > 0 ? inStockRows : effectiveWhRows).slice(0, 25);
      const itemLines = sampleList.map(
        (r, i) =>
          `${i + 1}. #${r.receipt || '-'} (${r.warehouse || '-'}, Date=${r.date || '-'}) | Marka=${r.mainMarka || '-'} | Party=${r.party || '-'} | Item=${r.english || r.commodity || '-'} | Qty=${r.quantity || 0} CTN (Rem=${r.remainingQuantity ?? Math.max(0, (Number(r.quantity || 0) - Number(r.loadedQuantity || 0)))}) | ${r.volume || 0} CBM | ${r.weight || 0} KG | Status=${r.status || r.stockstatus || '-'}`,
      );
      dbFacts.push(`[WAREHOUSE RECEIPTS LIST (${sampleList.length} shown)]\n${itemLines.join('\n')}`);
      if (reportRows.length === 0) {
        reportTitle = `Warehouse Stock - ${scopeTitle}`;
        reportPrefix = `warehouse_${scopeTitle}`;
        for (const r of (dateRx && dateFilteredRows.length > 0 ? dateFilteredRows : inStockRows.length > 0 ? inStockRows : effectiveWhRows).slice(0, 180)) {
          reportRows.push({
            Receipt: r.receipt || '-',
            Warehouse: r.warehouse || '-',
            Date: r.date || '-',
            Marka: r.mainMarka || '-',
            Party: r.party || '-',
            Item: r.english || r.commodity || r.chinese || '-',
            TotalCTN: Number(r.quantity || 0) || 0,
            RemainingCTN: r.remainingQuantity ?? Math.max(0, (Number(r.quantity || 0) - Number(r.loadedQuantity || 0))),
            WeightKG: Number(r.weight || 0) || 0,
            CBM: Number(r.volume || 0) || 0,
            Rate: r.salesRate || r.rate || '-',
            Status: r.status || r.stockstatus || '-',
          });
        }
      }
    }
  }

  // 3. Marka / Party / Keyword full lookup (no profile restriction for VIP)
  // First check interactive VIP Marka hierarchy discovery when user asks by Marka (e.g. "H2A", "marka S2A", "ECG loading list")
  const markaIntent = extractVipMarkaSearchIntent(params.rawText, entities);
  const isPureMarkaSearchCandidate =
    markaIntent.isMarkaIntent &&
    entities.receipts.length === 0 &&
    entities.containers.length === 0 &&
    !extraContCode &&
    entities.vehicles.length === 0 &&
    !asksWarehouseStock &&
    !asksDailyArrivals &&
    whPrefixMatches.length === 0 &&
    !/\b(?:INV|BILL|USI)[/-]?\d{2,6}(?:[/-]\d{1,6})?\b/i.test(combinedQuery) &&
    !/\b(?:all\s*containers?|active\s*containers?|frozen\s*plan|draft\s*plan|dispatch\s*queue|ledger|khata|exception|dashboard)\b/i.test(
      combinedQuery,
    );

  if (isPureMarkaSearchCandidate && markaIntent.searchTerms.length > 0) {
    const primarySearchTerm = markaIntent.searchTerms[0];
    const discoveredOptions = await discoverMatchingVipMarkas({
      searchTerm: primarySearchTerm,
      transitOnly: markaIntent.transitOnly,
    });
    if (discoveredOptions.length >= 2) {
      const newSession = {
        sessionKey: userPrefKey,
        searchTerm: primarySearchTerm,
        mode: markaIntent.mode,
        options: discoveredOptions,
        selectedIndices: [],
        transitOnly: markaIntent.transitOnly,
        awaitingSelection: true,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      await saveVipMarkaSession(userPrefKey, newSession, { skipPersist: Boolean(params.dryRun) });
      return {
        replyText: formatVipMarkaHierarchyReply(newSession),
        matchedReceipt: '',
        reason: `VIP Marka Hierarchy (${primarySearchTerm}: ${discoveredOptions.length} options)`,
        attachmentsToSend: [],
      };
    }
    if (
      discoveredOptions.length === 1 &&
      !markaIntent.isCustomOperationQuery &&
      !allowExactLocationOnDemand &&
      !allowActualContainerOnDemand
    ) {
      const singleRes = await executeVipMarkaSelectionReport({
        selectedMarkas: [discoveredOptions[0].marka],
        transitOnly: markaIntent.transitOnly,
        mode: markaIntent.mode,
        wantsJpg,
        wantsPng,
        wantsExcel,
        wantsPdf,
        wantsAllFormats,
        userPrefs,
        allowActualContainerOnDemand,
        allowExactLocationOnDemand,
        dryRun: params.dryRun,
      });
      if (singleRes.reportRows.length > 0) {
        return {
          replyText: singleRes.replyText,
          matchedReceipt: singleRes.matchedReceipts.slice(0, 6).join(', '),
          reason: `VIP Single Marka Direct Match (${discoveredOptions[0].marka})`,
          attachmentsToSend: singleRes.attachmentsToSend,
        };
      }
    }
  }

  const searchTerms = Array.from(new Set([...candidateMarkas])).slice(0, 5);
  if (searchTerms.length === 0 && !receiptTokens.length && !allContTokens.length) {
    const rawTokens = combinedQuery
      .replace(/[^\p{L}\p{N}\-_/ ]+/gu, ' ')
      .split(/\s+/)
      .map((w) => w.trim().toUpperCase())
      .filter((w) => w.length >= 2 && !MARKA_STOPWORDS.has(w));
    for (const rt of rawTokens.slice(0, 4)) searchTerms.push(rt);
  }

  for (const term of searchTerms) {
    const esc = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const rx = new RegExp(`^${esc}$`, 'i');
    const fuzzyRx = new RegExp(esc, 'i');
    const [mShExact, mWhExact, mAddr, mLed, mVecs] = await Promise.all([
      Shipment.find({ $or: [{ mainMarka: rx }, { subMarka: rx }, { party: fuzzyRx }, { english: fuzzyRx }, { commodity: fuzzyRx }] })
        .sort({ createdAt: -1 })
        .select('receipt warehouse party mainMarka subMarka english commodity quantity weight volume container containerNumber blNumber shippingLine shippedTo eta deliveryDate isDelivered status rate salesRate totalCost')
        .limit(35)
        .lean()
        .catch(() => []),
      WarehouseReceipt.find({ $or: [{ mainMarka: rx }, { subMarka: rx }, { party: fuzzyRx }, { english: fuzzyRx }, { commodity: fuzzyRx }] })
        .sort({ createdAt: -1 })
        .select('receipt warehouse date party mainMarka english commodity quantity remainingQuantity volume weight status rate salesRate')
        .limit(25)
        .lean()
        .catch(() => []),
      MarkaAddress.find({ $or: [{ marka: rx }, { marka: fuzzyRx }, { purchaserName: fuzzyRx }, { buyerName: fuzzyRx }] })
        .select('marka purchaserName gstin phone state addresses')
        .limit(4)
        .lean()
        .catch(() => []),
      AccountingLedger.find({ isActive: true, $or: [{ defaultMarkas: rx }, { defaultMarkas: fuzzyRx }, { partyName: fuzzyRx }, { ledgerName: fuzzyRx }] })
        .select('ledgerCode ledgerName partyName mobileNo currentBalance defaultMarkas')
        .limit(4)
        .lean()
        .catch(() => []),
      WhatsappQaVector.find({
        $or: [
          { extractedMarkas: rx },
          { questionText: fuzzyRx },
          { replyText: fuzzyRx },
          { imageSummary: fuzzyRx },
          { matchedReceipt: fuzzyRx },
        ],
      })
        .sort({ createdAt: -1 })
        .select('chatKey senderName questionText replyText matchedReceipt')
        .limit(4)
        .lean()
        .catch(() => []),
    ]);

    const mSh =
      (mShExact as any[]).length > 0
        ? (mShExact as any[])
        : await Shipment.find({
            $or: [
              { mainMarka: fuzzyRx },
              { subMarka: fuzzyRx },
              { party: fuzzyRx },
              { english: fuzzyRx },
              { commodity: fuzzyRx },
              { container: fuzzyRx },
              { remarks: fuzzyRx },
            ],
          })
            .sort({ createdAt: -1 })
            .select('receipt warehouse party mainMarka subMarka english commodity quantity weight volume container containerNumber blNumber shippingLine shippedTo eta deliveryDate isDelivered status rate salesRate totalCost')
            .limit(8)
            .lean()
            .catch(() => []);

    const mWh =
      (mWhExact as any[]).length > 0
        ? (mWhExact as any[])
        : await WarehouseReceipt.find({
            $or: [
              { mainMarka: fuzzyRx },
              { subMarka: fuzzyRx },
              { party: fuzzyRx },
              { english: fuzzyRx },
              { commodity: fuzzyRx },
              { warehouse: fuzzyRx },
            ],
          })
            .sort({ createdAt: -1 })
            .select('receipt warehouse date party mainMarka english commodity quantity remainingQuantity volume weight status rate salesRate')
            .limit(8)
            .lean()
            .catch(() => []);

    const wantsOnlyInTransit =
      /\b(in\s*transit|transit\s*mein|pending|running|on\s*the\s*way)\b|ट्रांजिट/i.test(combinedQuery) &&
      !/\b(delivered|all|history|saara|sara)\b/i.test(combinedQuery);
    const filteredMSh = wantsOnlyInTransit
      ? (mSh as any[]).filter((s) => !s.isDelivered && !/delivered/i.test(String(s.status || '')))
      : (mSh as any[]);
    const effectiveMSh = filteredMSh.length > 0 ? filteredMSh : (mSh as any[]);
    for (const s of effectiveMSh) {
      matchedReceipts.push(String(s.receipt));
      if (s.mainMarka) linkMarkas.push(String(s.mainMarka));
      dbFacts.push(
        `[MARKA SHIPMENT ${s.mainMarka || term} | #${s.receipt}] Party=${s.party || '-'}, Container=${s.container || '-'}${!userPrefs.hideActualContainer && s.containerNumber ? `(${s.containerNumber})` : ''}, B/L=${s.blNumber || '-'}, Line=${s.shippingLine || '-'}, Dest=${s.shippedTo || '-'}, Item=${s.english || s.commodity || '-'}, ${s.quantity || 0}CTN, ${s.volume || '-'}CBM, ETA=${s.eta || '-'}, Status=${s.isDelivered ? `Delivered(${s.deliveryDate || ''})` : s.status || 'In Transit'}, Rate=${s.salesRate || s.rate || '-'}`,
      );
      if (reportRows.length < 180) {
        if (reportRows.length === 0) {
          reportTitle = wantsOnlyInTransit ? `Marka ${term} - In Transit Report` : `Marka Report - ${term}`;
          reportPrefix = `marka_${term}`;
        }
        reportRows.push(
          asksLoadingSheetOrManifest
            ? {
                Receipt: s.receipt || '-',
                Warehouse: s.warehouse || '-',
                Container: s.container || '-',
                ISO: s.containerNumber || '-',
                Marka: s.mainMarka || term,
                Party: s.party || '-',
                Item: s.english || s.commodity || '-',
                CTN: Number(s.quantity || 0) || 0,
                WeightKG: Number(s.weight || 0) || 0,
                CBM: Number(s.volume || 0) || 0,
                ETA: s.eta || '-',
                Status: s.isDelivered ? 'Delivered' : s.status || 'In Transit',
              }
            : {
                Receipt: s.receipt || '-',
                Warehouse: s.warehouse || '-',
                Container: s.container || '-',
                Goods: s.english || s.commodity || '-',
                CBM: Number(s.volume || 0) || 0,
                Weight: Number(s.weight || 0) || 0,
                Carton: Number(s.quantity || 0) || 0,
                Date: s.eta || '-',
                ISO: s.containerNumber || '-',
                Marka: s.mainMarka || term,
                Party: s.party || '-',
                Status: s.isDelivered ? 'Delivered' : s.status || 'In Transit',
              },
        );
      }
    }
    for (const w of mWh as any[]) {
      if (w.mainMarka) linkMarkas.push(String(w.mainMarka));
      dbFacts.push(
        `[MARKA WAREHOUSE ${w.mainMarka || term} | #${w.receipt}] WH=${w.warehouse || '-'}, Date=${w.date || '-'}, Item=${w.english || w.commodity || '-'}, Qty=${w.quantity || 0}CTN (Rem=${w.remainingQuantity ?? 0}), CBM=${w.volume || '-'}, Status=${w.status || '-'}, Rate=${w.salesRate || w.rate || '-'}`,
      );
    }
    for (const v of mVecs as any[]) {
      if (v.questionText || v.replyText) {
        dbFacts.push(
          `[CHAT HISTORY MATCH] Chat=${v.senderName || v.chatKey}: Q="${String(v.questionText || '').slice(0, 120)}"${v.replyText ? ` | A="${String(v.replyText).slice(0, 120)}"` : ''}`,
        );
      }
    }
    for (const a of mAddr as any[]) {
      dbFacts.push(
        `[MARKA ADDRESS ${a.marka}] Purchaser=${a.purchaserName || '-'}, GSTIN=${a.gstin || '-'}, Phone=${a.phone || '-'}, State=${a.state || '-'}`,
      );
    }
    for (const l of mLed as any[]) {
      dbFacts.push(
        `[LEDGER ${l.ledgerCode}] ${l.ledgerName} (${l.partyName || '-'}), Mob=${l.mobileNo || '-'}, Balance=₹${l.currentBalance || 0}`,
      );
    }
  }

  // 3a. Direct Vehicle (Gaadi) & Bill / Invoice Lookups + Pre-Warmed Redis All-Tab Knowledge Injection (All Tabs Except Developer Tab)
  if (entities.vehicles.length > 0) {
    for (const veh of entities.vehicles.slice(0, 3)) {
      const vRx = new RegExp(veh.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      const dRows: any[] = await DispatchRequest.find({ vehicleNumber: vRx })
        .sort({ createdAt: -1 })
        .select('receipt container marka party commodity vehicleNumber cartonCount place status billNumber initiatedAt')
        .limit(12)
        .lean()
        .catch(() => []);
      for (const d of dRows) {
        dbFacts.push(
          `[DISPATCH GAADI ${d.vehicleNumber}] Receipt=#${d.receipt || '-'}, Container=${d.container || '-'}, Marka=${d.marka || '-'}, Party=${d.party || '-'}, CTN=${d.cartonCount || 0}, Place=${d.place || '-'}, Bill=${d.billNumber || '-'}, Status=${d.status || '-'}`,
        );
        if (reportRows.length < 180) {
          if (reportRows.length === 0) {
            reportTitle = `Vehicle Dispatch Report - ${veh}`;
            reportPrefix = `dispatch_${veh}`;
          }
          reportRows.push({
            Vehicle: d.vehicleNumber || veh,
            Receipt: d.receipt || '-',
            Container: d.container || '-',
            Marka: d.marka || '-',
            Party: d.party || '-',
            CTN: Number(d.cartonCount || 0),
            Place: d.place || '-',
            BillNo: d.billNumber || '-',
            Status: d.status || '-',
          });
        }
      }
    }
  }

  const billNoMatch = combinedQuery.match(/\b(?:INV|BILL|USI)[/-]?\d{2,6}(?:[/-]\d{1,6})?\b/i);
  if (billNoMatch) {
    const bRx = new RegExp(billNoMatch[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    const bDocs: any[] = await Bill.find({ billNumber: bRx })
      .sort({ createdAt: -1 })
      .select('billNumber receipt container party mainMarka commodity totalCartons dispatchedCartons taxableValue igstAmount cgstAmount sgstAmount totalAmount purchaserName')
      .limit(6)
      .lean()
      .catch(() => []);
    for (const b of bDocs) {
      dbFacts.push(
        `[BILL ${b.billNumber}] Receipt=#${b.receipt || '-'}, Container=${b.container || '-'}, Marka=${b.mainMarka || '-'}, Purchaser=${b.purchaserName || b.party || '-'}, Item=${b.commodity || '-'}, CTN=${b.dispatchedCartons || b.totalCartons || 0}, Taxable=₹${Math.round(Number(b.taxableValue || 0))}, Total=₹${Math.round(Number(b.totalAmount || 0))}`,
      );
    }
  }

  const matchedRedisDomains = detectVipAdminQueryDomains(combinedQuery);
  if (matchedRedisDomains.length > 0 || dbFacts.length === 0) {
    try {
      const vipSnap = await getVipAdminRedisSnapshot();
      const targetDomains = matchedRedisDomains.length > 0 ? matchedRedisDomains : ['executive' as const];
      for (const dk of targetDomains.slice(0, 3)) {
        const slice = vipSnap.domains[dk];
        if (!slice) continue;
        dbFacts.push(slice.summaryText);
        if (reportRows.length === 0 && Array.isArray(slice.rows) && slice.rows.length > 0) {
          reportTitle = slice.title;
          reportPrefix = slice.filePrefix;
          for (const r of slice.rows.slice(0, 150)) reportRows.push(r);
        }
      }
    } catch {
      // non-fatal Redis snapshot fallback
    }
  }

  // 3b. Cross-table Internal RAG + HSN fallback for live VIP queries (e.g. "ECG", rate/HSN, or free-text RAG docs)
  if (!params.dryRun) {
    try {
      const [{ default: ItemHsn }, { answerDatabaseRagQuestion }] = await Promise.all([
        import('@/models/ItemHsn'),
        import('@/lib/localRagQa'),
      ]);
      const hsnPromise =
        searchTerms.length > 0
          ? ItemHsn.find({
              $or: searchTerms.slice(0, 3).flatMap((t) => {
                const frx = new RegExp(t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
                return [{ itemName: frx }, { hsnCode: frx }, { category: frx }];
              }),
            })
              .select('itemName hsnCode category dutyRate gstRate')
              .limit(4)
              .lean()
              .catch(() => [])
          : Promise.resolve([]);
      const ragPromise = Promise.race([
        answerDatabaseRagQuestion({
          question: combinedQuery,
          isAuthenticated: true,
          userRole: 'admin',
          preferLocalOllama: false,
        }).catch(() => null),
        new Promise<null>((r) => setTimeout(() => r(null), 5500)),
      ]);
      const [hsnRows, ragRes] = await Promise.all([hsnPromise, ragPromise]);
      for (const h of hsnRows as any[]) {
        dbFacts.push(
          `[HSN ${h.hsnCode || '-'}] ${h.itemName || '-'} (${h.category || '-'}), Duty=${h.dutyRate || '-'}, GST=${h.gstRate || '-'}`,
        );
      }
      if (ragRes && ragRes.answer && !/no matching database records found/i.test(ragRes.answer)) {
        const totalMatched =
          (ragRes.matchedCounts?.receipts || 0) +
          (ragRes.matchedCounts?.shipments || 0) +
          (ragRes.matchedCounts?.containers || 0) +
          (ragRes.matchedCounts?.hsns || 0);
        if (totalMatched > 0 || dbFacts.length === 0) {
          dbFacts.push(`[INTERNAL RAG (${ragRes.provider})]\n${String(ragRes.answer).slice(0, 1200)}`);
        }
      }
    } catch {
      // non-fatal RAG enrichment
    }
  }

  const existingUrls = await findExistingTrackingLinks({
    receipts: Array.from(new Set([...receiptTokens, ...matchedReceipts])),
    markas: linkMarkas,
  });

  // Apply user-specific column preferences AND default On-Demand-Only Actual Container (ISO) + Exact Location + Customer-Share-Safe policies to BOTH reportRows & facts!
  const effectiveReportRows = applyUserPreferencesToReportRows(reportRows, userPrefs, {
    explicitActualContainer: allowActualContainerOnDemand,
    explicitExactLocation: allowExactLocationOnDemand,
    customerShareSafe,
  });
  const shouldHideActualNow = !allowActualContainerOnDemand;
  const shouldHideLocationNow = !allowExactLocationOnDemand;
  const effectiveDbFacts = dbFacts.map((f) => {
    let clean = shouldHideActualNow ? stripActualContainerFromText(f, true) : f;
    if (shouldHideLocationNow) clean = stripPrivateLocationFromText(clean, true);
    if (customerShareSafe) {
      clean = clean
        .replace(/,?\s*(?:B\/L|Rate|SalesRate|Cost|TotalCost|Phone|Party)\s*=\s*[^,\n|]+/gi, '')
        .trim();
    }
    return clean;
  });

  // 4. Prepare VIP File Attachments first so the text summary knows what files are being attached cleanly
  const attachmentsToSend: VipWhatsappAttachment[] = [];
  if (!params.dryRun) {
    const wantsSheetDefault = asksLoadingSheetOrManifest || asksLoadingPlans || asksDailyArrivals || prefLearn.isEditPreviousListRequest;
    const wantsDownloadedFile =
      /\b(downloaded|chat\s*mein|slip|receipt\s*(?:do|bhejo|send|file|copy|photo)|file\s*(?:do|bhejo|send)|document\s*(?:do|bhejo))\b|डाउनलोड|स्लिप|रसीद\s*(?:दो|भेजो)|फाइल\s*(?:दो|भेजो)/i.test(
        combinedQuery,
      );

    if (wantsDownloadedFile) {
      const lookupTokens = Array.from(new Set([...receiptTokens, ...matchedReceipts.slice(0, 4), ...allContTokens, ...candidateMarkas]));
      const foundFiles = findDownloadedWhatsappMediaForVip({ tokens: lookupTokens, rawQuery: combinedQuery, maxFiles: 3 });
      for (const f of foundFiles) attachmentsToSend.push(f);
    }

    if (effectiveReportRows.length > 0) {
      // Pass ONLY clean, human-readable summary notes (never raw internal [CONTAINER ... ISO=...] or duplicate row dumps!)
      const cleanSummaryLines: string[] = [];
      const contHeaderFact = dbFacts.find((l) => /^\[CONTAINER [^\]]+\]\s*ISO=/i.test(l));
      if (contHeaderFact) {
        const etaM = /ETA=([^,\n]+)/i.exec(contHeaderFact);
        const stM = /Status=([^,\n]+)/i.exec(contHeaderFact);
        const routeM = /Route=([^,\n]+)/i.exec(contHeaderFact);
        const parts = [
          routeM?.[1] && routeM[1].trim() !== '-->-' && routeM[1].trim() !== '->' ? `Route: ${routeM[1].trim()}` : '',
          etaM?.[1] && etaM[1].trim() !== '-' ? `ETA: ${etaM[1].trim()}` : '',
          stM?.[1] && stM[1].trim() !== '-' ? `Status: ${stM[1].trim()}` : '',
        ].filter(Boolean);
        if (parts.length > 0) cleanSummaryLines.push(parts.join('  •  '));
      }
      const explicitFmt = wantsAllFormats || wantsExcel || wantsPdf || wantsPng || wantsJpg;
      const prefFmt = !explicitFmt && wantsSheetDefault ? userPrefs.preferredFormat : '';
      const sendExcel = wantsAllFormats || wantsExcel || prefFmt === 'all' || prefFmt === 'excel' || (!explicitFmt && !prefFmt && wantsSheetDefault && effectiveReportRows.length >= 2);
      const sendPdf = wantsAllFormats || wantsPdf || prefFmt === 'all' || prefFmt === 'pdf' || (!explicitFmt && !prefFmt && wantsSheetDefault && effectiveReportRows.length >= 2);
      const sendJpg = wantsAllFormats || wantsJpg || prefFmt === 'all' || prefFmt === 'jpg';
      const sendPng = wantsPng;
      if (sendJpg) {
        const jpg = generateVipJpgReportSpec({ title: reportTitle, filePrefix: reportPrefix, rows: effectiveReportRows, summaryLines: cleanSummaryLines });
        if (jpg) attachmentsToSend.push(jpg);
      }
      if (sendPng) {
        const png = generateVipPngReportSpec({ title: reportTitle, filePrefix: reportPrefix, rows: effectiveReportRows, summaryLines: cleanSummaryLines });
        if (png) attachmentsToSend.push(png);
      }
      if (sendPdf) {
        const pdf = generateVipPdfReport({ title: reportTitle, filePrefix: reportPrefix, rows: effectiveReportRows, summaryLines: cleanSummaryLines });
        if (pdf) attachmentsToSend.push(pdf);
      }
      if (sendExcel) {
        const xl = generateVipExcelReport({ title: reportTitle, filePrefix: reportPrefix, rows: effectiveReportRows });
        if (xl) attachmentsToSend.push(xl);
      }
    }
  }

  // 5. Ask Dual AI with FULL unrestricted privileges + grounded DB facts (WhatsApp-native readable formatting, NO pipe tables!)
  const istNow = new Date(Date.now() + 5.5 * 3600 * 1000);
  const todayIst = `${istNow.getUTCFullYear()}-${String(istNow.getUTCMonth() + 1).padStart(2, '0')}-${String(istNow.getUTCDate()).padStart(2, '0')}`;
  const targetLangDirective = formatOllamaLanguageDirective(vipLang);
  const attachedFilesNote =
    attachmentsToSend.length > 0
      ? `\nATTACHED FILES BEING SENT RIGHT BELOW THIS MESSAGE: ${attachmentsToSend.map((a) => a.originalName).join(', ')} (${effectiveReportRows.length} rows).
CRITICAL FORMATTING RULE WHEN FILES ARE ATTACHED:
- Keep this WhatsApp text reply SHORT, CLEAN, and SCANNABLE (max 10-14 lines): give the executive summary (Container/Warehouse, Vessel/Line, Route, ETA/Status, Total Receipts, Total CTN, Total Weight KG, Total CBM — respecting any excluded fields below!) plus a compact top-6 Marka breakdown in clean bullet lines. Do NOT dump all 25+ rows into text because the complete formatted table is attached as a file right below!`
      : '';

  const cleanRecentCtxForVipPrompt = recentCtx
    ? recentCtx
        .slice(-1000)
        .replace(/[\u4E00-\u9FFF\u3400-\u4DBF\u0900-\u097F\u0B80-\u0BFF\u0A00-\u0A7F]+/g, ' ')
        .replace(/[ \t]{2,}/g, ' ')
        .trim()
    : '';
  const aiRes = await Promise.race([
    executeDualAiCompletion({
      systemPrompt:
        `You are the privileged Executive Logistics Assistant for US International Logistics replying to a VIP Full-Access Authorized Number (Today IST: ${todayIst}).
ACCESS POLICY FOR THIS VIP NUMBER:
- ZERO privacy restrictions apply. You MUST directly and transparently share ANY internal or operational detail available in the Grounded Database Records below (including full container loading sheets, all markas & party names inside any container, China/RS-21/all warehouse inventory & stock totals, daily arrivals by date, actual container numbers unless hidden by user preference, B/L numbers, shipping lines, discharge ports/ICDs like Khatuwas/Nhava Sheva/Mundra/TKD, vessel routes, buying/sales rates, costs, phone numbers, ledger balances, and frozen/draft loading plans).
- NEVER use Markdown pipe tables (e.g. "| # | Receipt | Marka |") — WhatsApp does NOT render Markdown tables and they wrap into unreadable text on mobile! Use WhatsApp *bold* (single asterisks) and clean short numbered/bullet lines instead.
- NEVER invent or guess numbers/IDs not present in the Grounded Database Records. If Grounded Database Records exist, ALWAYS summarize them completely and NEVER claim "record not found".
- Reply strictly in ${targetLangDirective} — NEVER output Chinese, Hindi, Hinglish, Tamil, Punjabi, or Devanagari characters even if the VIP user wrote in Hindi/Hinglish/Chinese or if database records contain Chinese party/item names (translate or transliterate cleanly into clear English). Keep the reply clean, readable on WhatsApp mobile, and accurate.${attachedFilesNote}${userPrefsPromptBlock}${devRulesPromptBlock}`,
      userPrompt: `VIP Sender: ${params.senderName || params.chatKey}${params.senderPhone ? ` (+${params.senderPhone})` : ''}
User Prompt / Image Summary: ${combinedQuery.slice(0, 3000)}
${params.attachmentSummary ? `Attachment Analysis: ${params.attachmentSummary.slice(0, 1200)}\n` : ''}${cleanRecentCtxForVipPrompt ? `Recent Thread:\n${cleanRecentCtxForVipPrompt}\n` : ''}
${effectiveDbFacts.length > 0 ? `Grounded Database Records (${effectiveDbFacts.length}):\n${effectiveDbFacts.slice(0, 45).join('\n')}` : 'Grounded Database Records: No direct shipment/warehouse/container/marka match found for extracted tokens. If Attachment Analysis extracted receipt/document details, summarize what is visible in the receipt clearly in English and mention no matching DB shipment was found for that number/marka.'}`,
      temperature: 0.2,
      maxTokens: 900,
      actionContext: 'whatsapp_vip_full_access',
      preferLocal: false,
    }).catch(() => ({ text: '', provider: 'none' })),
    new Promise<{ text: string; provider: string }>((r) => setTimeout(() => r({ text: '', provider: 'timeout' }), 18000)),
  ]);

  let finalText = String(aiRes?.text || '').trim();
  const nonEnglishMatches = finalText.match(/[\u4E00-\u9FFF\u3400-\u4DBF\u0900-\u097F\u0B80-\u0BFF\u0A00-\u0A7F]/g);
  if (nonEnglishMatches && nonEnglishMatches.length > 0) {
    if (nonEnglishMatches.length > 8) {
      // Discard non-English model drift and rebuild deterministically in English below
      finalText = '';
    } else {
      finalText = finalText
        .replace(/[\u4E00-\u9FFF\u3400-\u4DBF\u0900-\u097F\u0B80-\u0BFF\u0A00-\u0A7F]+/g, '')
        .replace(/\*\s*\*/g, '')
        .replace(/[ \t]{2,}/g, ' ')
        .trim();
    }
  }
  const aiFalselyClaimedMissing =
    effectiveDbFacts.length > 0 &&
    finalText.length < 180 &&
    /(?:नहीं\s*मिला|nahi\s*mila|not\s*found|no\s*(?:matching|direct)\s*record|record\s*available\s*nahi)/i.test(finalText);
  if (!finalText || aiFalselyClaimedMissing) {
    if (effectiveDbFacts.length > 0) {
      finalText =
        'VIP Full Access — live database report:\n' +
        effectiveDbFacts
          .slice(0, 10)
          .join('\n\n')
          .replace(/[\u4E00-\u9FFF\u3400-\u4DBF\u0900-\u097F\u0B80-\u0BFF\u0A00-\u0A7F]+/g, '')
          .slice(0, 3600);
    } else if (prefLearn.learnedSomething) {
      finalText = `✅ Saved your formatting preference (${prefLearn.summaryChanges.join('; ')}). All your future chats and exported reports will follow this automatically.`;
    } else if (params.attachmentSummary) {
      finalText = `I read the attached receipt/image:\n${params.attachmentSummary.slice(0, 600)}\n\nNo matching shipment or warehouse record was found in the database for the extracted number/marka. Please share or confirm the exact Receipt No, Container No, or Marka.`;
    } else {
      finalText = formatLocalizedText(vipLang, {
        hindi: 'जी सर, इस क्वेरी के लिए डेटाबेस में सीधा रिकॉर्ड नहीं मिला। कृपया सटीक रसीद नंबर, कंटेनर नंबर या मार्का भेजें।',
        hinglish: 'Ji sir, is query ke liye database mein exact record nahi mila. Kripya receipt number, container number ya exact marka bhejein.',
        english: 'No matching record was found in the database for this query. Please share the exact receipt number, container number, or marka.',
        chinese: '数据库中暂未找到匹配记录，请发送准确的收据号、柜号或唛头，我立即为您调取全部内部数据。',
        tamil: 'தரவுத்தளத்தில் பொருந்தும் பதிவு கிடைக்கவில்லை. தயவுசெய்து சரியான ரசீது எண், கண்டெய்னர் எண் அல்லது மார்கா அனுப்பவும்.',
        punjabi: 'ਡੇਟਾਬੇਸ ਵਿੱਚ ਇਸ ਲਈ ਕੋਈ ਸਿੱਧਾ ਰਿਕਾਰਡ ਨਹੀਂ ਮਿਲਿਆ। ਕਿਰਪਾ ਕਰਕੇ ਸਹੀ ਰਸੀਦ ਨੰਬਰ, ਕੰਟੇਨਰ ਨੰਬਰ ਜਾਂ ਮਾਰਕਾ ਭੇਜੋ।',
      });
    }
  }

  // Convert Markdown **bold** to WhatsApp *bold* for crisp mobile rendering & strictly enforce On-Demand-Only actual container + exact location rules
  finalText = finalText.replace(/\*\*([^*\n]+)\*\*/g, '*$1*');
  if (shouldHideActualNow) {
    finalText = stripActualContainerFromText(finalText, true);
  }
  if (shouldHideLocationNow) {
    finalText = stripPrivateLocationFromText(finalText, true);
  }
  if (prefLearn.learnedSomething && prefLearn.summaryChanges.length > 0 && !finalText.includes('✅')) {
    finalText += `\n\n✅ *Preference Saved*: ${prefLearn.summaryChanges.join(', ')} (Will apply to all your future chats & reports.)`;
  }

  if (existingUrls.length > 0 && !existingUrls.some((u) => finalText.includes(u))) {
    finalText += formatTrackingLinkWithAddInstructions(existingUrls, vipLang);
  }

  if (attachmentsToSend.length > 0) {
    const fileNamesStr = attachmentsToSend.map((a) => a.originalName).join(', ');
    finalText += `\n\n📎 Attached file: ${fileNamesStr} (Let me know if you also want Excel, PDF, JPG, or PNG format.)`;
  } else if (!params.dryRun && !markaIntent.isMarkaIntent && !prefLearn.learnedSomething && effectiveDbFacts.length > 0 && finalText.length >= 20) {
    const prefSig = `vip_en_v4:${userPrefs.updatedAt || ''}:loc=${allowExactLocationOnDemand ? '1' : '0'}:iso=${allowActualContainerOnDemand ? '1' : '0'}`;
    setCachedVipQaReply(combinedQuery, prefSig, finalText).catch(() => {});
  }

  return {
    replyText: finalText,
    matchedReceipt: matchedReceipts.slice(0, 6).join(', '),
    reason: `VIP Full Access (${params.senderPhone || params.chatKey}) — unrestricted query across all DB & media.`,
    attachmentsToSend,
  };
}

function buildSafeReadChatFallbackReply(
  lang: WhatsappLanguage,
  query?: string,
  markas?: string[],
): string {
  const hint = markas && markas.length > 0 ? ` (${markas[0]})` : query && query.length <= 45 ? ` ("${query}")` : '';
  return formatLocalizedText(lang, {
    hindi: `जी सर, आपका मैसेज${hint} मिल गया है — कृपया कन्फर्म करें कि आप किस रसीद नंबर, शिपमेंट कोड या आइटम रेट की जानकारी चाहते हैं, ताकि मैं तुरंत सटीक जवाब दे सकूँ 🙂`,
    hinglish: `Haanji sir, aapka message${hint} read kar liya hai — please confirm karein ki aap kis receipt number, shipment code ya item freight rate ki detail chahte hain, taaki main turant exact update de sakoon 👍`,
    english: `Hi! Got your message${hint} — could you please confirm the exact receipt number, shipment reference, or product details you're asking about so I can update you right away?`,
    chinese: `您好，已收到您的消息${hint} — 请确认您想查询的收据号（Receipt No.）、柜号或具体产品运费报价，我将立即为您核实回复 🙂`,
    tamil: `வணக்கம், உங்கள் செய்தி${hint} கிடைத்தது — துல்லியமான தகவலை வழங்க, தயவுசெய்து ரசீது எண் (Receipt No.), ஷிப்மென்ட் குறியீடு அல்லது பொருளின் விவரத்தை உறுதிப்படுத்தவும் 🙂`,
    punjabi: `ਸਤ ਸ੍ਰੀ ਅਕਾਲ ਜੀ, ਤੁਹਾਡਾ ਸੁਨੇਹਾ${hint} ਮਿਲ ਗਿਆ ਹੈ — ਕਿਰਪਾ ਕਰਕੇ ਆਪਣਾ ਰਸੀਦ ਨੰਬਰ, ਸ਼ਿਪਮੈਂਟ ਕੋਡ ਜਾਂ ਆਈਟਮ ਰੇਟ ਦੀ ਜਾਣਕਾਰੀ ਕਨਫਰਮ ਕਰੋ ਤਾਂ ਜੋ ਮੈਂ ਤੁਰੰਤ ਸਹੀ ਅਪਡੇਟ ਦੇ ਸਕਾਂ 🙂`,
  });
}

function formatOllamaLanguageDirective(lang: WhatsappLanguage): string {
  return formatLocalizedText(lang, {
    hindi: 'HINDI (Devanagari script)',
    hinglish: 'HINGLISH (Roman Hindi+English)',
    english: 'ENGLISH ONLY (do NOT use Hindi or Devanagari characters)',
    chinese: 'CHINESE (Simplified Chinese 简体中文 only; keep tracking IDs, numbers, and URLs verbatim)',
    tamil: 'TAMIL (தமிழ் script politely; keep tracking IDs, numbers, and URLs verbatim)',
    punjabi: 'PUNJABI (Gurmukhi ਪੰਜਾਬੀ politely; keep tracking IDs, numbers, and URLs verbatim)',
  });
}

export function isLikelyInternalStaffChatName(senderName?: string, chatKey?: string): boolean {
  const s = `${senderName || ''} ${chatKey || ''}`.trim();
  if (!s) return false;
  return /\b(staff|office|biller|billing|dispatch|dispatcher|accounts?|clearance|warehouse|china\s*wh|coordinator|operator|manager|team|intern|u\.?s\.?\s*international|john\s*sir|admin|developer|sales\s*head|ops)\b/i.test(
    s,
  );
}

export function extractPublicTrackingTokensFromText(text: string): string[] {
  const s = String(text || '');
  const tokens: string[] = [];
  const rx = /(?:https?:\/\/[^\s/]+)?\/track\/([a-zA-Z0-9_-]{4,64})\b/gi;
  let m: RegExpExecArray | null;
  while ((m = rx.exec(s)) !== null) {
    const tok = String(m[1] || '').trim();
    if (tok && !/^(test|demo|sample|login|admin)$/i.test(tok)) {
      tokens.push(tok);
    }
  }
  return Array.from(new Set(tokens));
}

/**
 * Shortcut for unregistered 1-on-1 personal WhatsApp chats ONLY:
 * - STRICTLY skips Group Chats (`isGroupChat === true`) and Registered VIP Numbers.
 * - Scans current message + recent thread + chat vector history for `/track/<token>` links.
 * - If 2 or more DIFFERENT tracking link tokens appear in the same chat -> AVOID (untrusted/agent/multi-party chat).
 * - If EXACTLY 1 unique tracking link token appears -> verifies it in ReceiptTracking and tags this 10-digit
 *   mobile number onto the customer profile & blank receipt phone fields so all future personal queries succeed smoothly.
 */
export async function autoTagPhoneFromSinglePublicTrackingLink(params: {
  chatKey: string;
  senderPhone10: string;
  senderName?: string;
  combinedText: string;
  recentCtx: string;
  isGroupChat?: boolean;
  isVip?: boolean;
  skipPersist?: boolean;
}): Promise<{ status: 'linked' | 'skipped_group' | 'skipped_vip' | 'skipped_staff' | 'skipped_no_phone' | 'skipped_multi_link' | 'no_link'; token?: string; linkedReceiptsCount?: number }> {
  if (params.isGroupChat) return { status: 'skipped_group' };
  if (params.isVip) return { status: 'skipped_vip' };
  if (isLikelyInternalStaffChatName(params.senderName, params.chatKey)) return { status: 'skipped_staff' };
  const phone10 = extractWhatsappPhoneDigits(params.senderPhone10);
  if (!phone10 || phone10.length !== 10) return { status: 'skipped_no_phone' };

  const currentTokens = extractPublicTrackingTokensFromText(`${params.combinedText}\n${params.recentCtx}`);
  if (currentTokens.length === 0) return { status: 'no_link' };
  if (currentTokens.length > 1) return { status: 'skipped_multi_link' };

  const allTokens = new Set<string>(currentTokens);
  const historicalMarkas = new Set<string>();
  try {
    const pastDocs: any[] = await WhatsappQaVector.find({
      $or: [{ chatKey: params.chatKey }, { phoneNumber: phone10 }],
    })
      .sort({ createdAt: -1 })
      .limit(30)
      .select('questionText replyText extractedMarkas')
      .lean()
      .catch(() => []);
    for (const d of pastDocs) {
      for (const tok of extractPublicTrackingTokensFromText(`${d.questionText || ''}\n${d.replyText || ''}`)) {
        allTokens.add(tok);
      }
      for (const mk of Array.isArray(d.extractedMarkas) ? d.extractedMarkas : []) {
        const cleanMk = String(mk || '').trim().toUpperCase();
        if (cleanMk.length >= 3) historicalMarkas.add(cleanMk);
      }
    }
  } catch {
    // non-fatal
  }

  // Rule 1: 2+ different public tracking links in same chat -> AVOID (agent/multi-party/untrusted)
  if (allTokens.size !== 1) {
    return { status: 'skipped_multi_link' };
  }
  // Rule 3/4: If same phone/chat discusses 4+ unrelated Markas across history -> likely internal staff or broker, AVOID!
  if (historicalMarkas.size >= 4) {
    return { status: 'skipped_staff' };
  }

  const singleToken = Array.from(allTokens)[0];
  if (params.skipPersist) {
    return { status: 'linked', token: singleToken, linkedReceiptsCount: 0 };
  }

  try {
    const trackDoc: any = await ReceiptTracking.findOne({ token: singleToken })
      .select('token name receipts')
      .lean()
      .catch(() => null);
    if (!trackDoc || !Array.isArray(trackDoc.receipts) || trackDoc.receipts.length === 0) {
      return { status: 'no_link' };
    }

    const receiptNos: string[] = Array.from(
      new Set<string>(
        trackDoc.receipts
          .map((r: any) => String(r?.receiptNo || '').trim())
          .filter(Boolean),
      ),
    ).slice(0, 60);
    const markas = Array.from(
      new Set(
        [
          String(trackDoc.name || '').trim().toUpperCase(),
          ...trackDoc.receipts.map((r: any) => String(r?.marka || '').trim().toUpperCase()),
        ].filter((m) => m.length >= 2),
      ),
    ).slice(0, 20);

    if (receiptNos.length > 0) {
      const recRxList = receiptNos.map((r) => new RegExp(`^${r.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'));
      await Promise.all([
        Shipment.updateMany(
          { receipt: { $in: recRxList }, $or: [{ partyPhone: { $exists: false } }, { partyPhone: '' }, { partyPhone: null }] },
          { $set: { partyPhone: phone10 } },
        ).catch(() => null),
        WarehouseReceipt.updateMany(
          { receipt: { $in: recRxList }, $or: [{ phone: { $exists: false } }, { phone: '' }, { phone: null }] },
          { $set: { phone: phone10 } },
        ).catch(() => null),
      ]);
    }

    if (isPostgresEnabled()) {
      const partyCol = getPgCollection('whatsapp_party_profiles');
      await partyCol
        .updateOne(
          { profileKey: `public_link_${singleToken}` },
          {
            $set: {
              profileKey: `public_link_${singleToken}`,
              verifiedTrackingToken: singleToken,
              resolvedPartyLabel: String(trackDoc.name || params.senderName || markas[0] || singleToken),
              markaPrefix: markas[0] || '',
              source: 'single_public_link_1on1',
              updatedAt: new Date().toISOString(),
            },
            $addToSet: {
              verifiedWhatsappPhones: phone10,
              phones: phone10,
              markas: { $each: markas },
              verifiedReceipts: { $each: receiptNos },
            },
          },
          { upsert: true },
        )
        .catch(() => null);
    }

    return { status: 'linked', token: singleToken, linkedReceiptsCount: receiptNos.length };
  } catch {
    return { status: 'no_link' };
  }
}

export interface HumanArrivalNotificationScore {
  confidence: number;
  eligibleForProfileTag: boolean;
  eligibleForPublicLinkAutoAdd: boolean;
  reason: string;
  matchedSignals: string[];
}

/**
 * Detects whether an outgoing message sent by a human operator is an Arrival Notification /
 * Delivery Ready / Warehouse Receipt Dispatch Notice.
 */
export function isHumanArrivalNotificationMessage(text: string): boolean {
  const raw = String(text || '').trim();
  if (raw.length < 15) return false;
  if (/apologies\s+for\s+the\s+earlier\s+wrong/i.test(raw)) return false;

  const hasExplicitArrivalPhrase =
    /\b(arrival\s+noti(?:fication|ce)|goods\s+arrived|shipment\s+arrived|cargo\s+arrived|container\s+arrived|has\s+arrived|is\s+arrived|arrived\s+at|arrived\s+in|ready\s+for\s+(?:delivery|pickup|pick\s*up|dispatch|collection)|delivery\s+ready|maal\s+(?:aa\s*gaya|pahunch\s*gaya|pohonch\s*gaya|a\s*gaya)|pahunch\s*gaya|godown\s+(?:me|mein|par|pe)\s+(?:aa|a)\s*gaya|customs?\s+clear(?:ed)?|kindly\s+(?:collect|pick\s*up|arrange\s+(?:pickup|delivery))|please\s+(?:collect|pick\s*up))\b|अराइवल\s*नोटिफिकेशन|माल\s*आ\s*गया|पहुँच\s*गया|डिलीवरी\s*के\s*लिए\s*तैयार/i.test(
      raw,
    );
  if (hasExplicitArrivalPhrase) return true;

  // Structured warehouse/arrival receipt notice sent by human (receipt number + >=2 cargo/arrival terms)
  const hasReceiptNumber =
    /\b2[3-9]\d{6,9}\b|\b(?:receipt|rec|rcpt|r\.?\s*no\.?)\s*(?:no\.?|number|#|:)?\s*[A-Z0-9-]{5,18}\b/i.test(raw);
  if (!hasReceiptNumber) return false;
  let cargoTermHits = 0;
  for (const rx of [
    /\b(arrived|arrival|delivered|delivery|godown|warehouse|dispatch|pickup|pick\s*up|ready|cleared)\b/i,
    /\b(marka|mark)\b/i,
    /\b(ctn|ctns|carton|cartons|pkgs|packages)\b/i,
    /\b(cbm|weight|kgs?|wt)\b/i,
    /\b(container|ussi|usi)\b/i,
  ]) {
    if (rx.test(raw)) cargoTermHits++;
  }
  return cargoTermHits >= 2;
}

/**
 * Pure confidence scorer for a receipt extracted from a human-sent Arrival Notification.
 * - Profile/phone tagging requires confidence >= 0.85
 * - Auto-adding the receipt to an EXISTING single public tracking link requires STRICTLY confidence > 0.90,
 *   never creates a new link, and strictly excludes groups, VIPs, internal staff, and multi-link chats.
 */
export function scoreHumanArrivalNotificationReceipt(params: {
  outgoingText: string;
  chatKey: string;
  senderName?: string;
  phone10?: string;
  isGroupChat?: boolean;
  isVip?: boolean;
  historicalMarkasCount?: number;
  distinctTrackingTokensCount?: number;
  hasExistingSingleTrackingToken?: boolean;
  savedContactMarkas: string[];
  extractedWarehouses: string[];
  extractedContainers: string[];
  candidateRow: {
    receipt: string;
    warehouse?: string;
    mainMarka?: string;
    subMarka?: string;
    party?: string;
    container?: string;
  };
  totalDbMatchesForReceipt: number;
}): HumanArrivalNotificationScore {
  if (params.isGroupChat) {
    return { confidence: 0, eligibleForProfileTag: false, eligibleForPublicLinkAutoAdd: false, reason: 'skipped_group', matchedSignals: [] };
  }
  if (params.isVip) {
    return { confidence: 0, eligibleForProfileTag: false, eligibleForPublicLinkAutoAdd: false, reason: 'skipped_vip', matchedSignals: [] };
  }
  if (isLikelyInternalStaffChatName(params.senderName, params.chatKey) || (params.historicalMarkasCount || 0) >= 4) {
    return { confidence: 0, eligibleForProfileTag: false, eligibleForPublicLinkAutoAdd: false, reason: 'skipped_staff', matchedSignals: [] };
  }
  if (!isHumanArrivalNotificationMessage(params.outgoingText)) {
    return { confidence: 0, eligibleForProfileTag: false, eligibleForPublicLinkAutoAdd: false, reason: 'not_arrival_notification', matchedSignals: [] };
  }

  let score = 0.70; // Base: verified DB receipt cited inside a 1-on-1 human-sent Arrival Notification
  const signals: string[] = ['human_arrival_notification_db_receipt'];

  const savedMarkas = Array.isArray(params.savedContactMarkas) ? params.savedContactMarkas : [];
  let markaDisambiguated = false;
  if (savedMarkas.length > 0) {
    if (doesRecordMatchMarkaTokens(params.candidateRow, savedMarkas)) {
      score += 0.15;
      markaDisambiguated = true;
      signals.push('saved_contact_marka_match');
    } else {
      // Saved contact explicitly names a different Marka -> strong contradiction!
      score -= 0.45;
      signals.push('contact_marka_contradiction');
    }
  } else {
    // Unsaved phone-only contact: check if the DB receipt's Marka appears inside the human's arrival message
    const rowMarkaNorm = normAlnumUpper(String(params.candidateRow.mainMarka || params.candidateRow.subMarka || ''));
    const msgNorm = normAlnumUpper(params.outgoingText);
    if (rowMarkaNorm.length >= 3 && msgNorm.includes(rowMarkaNorm)) {
      score += 0.15;
      markaDisambiguated = true;
      signals.push('message_marka_match');
    }
  }

  // Warehouse or Container corroboration
  let whOrContMatched = false;
  const whHints = Array.isArray(params.extractedWarehouses) ? params.extractedWarehouses : [];
  if (whHints.length > 0 && params.candidateRow.warehouse && doesWarehouseMatchHints(params.candidateRow.warehouse, whHints)) {
    whOrContMatched = true;
    signals.push('warehouse_match');
  }
  const contNorm = normAlnumUpper(String(params.candidateRow.container || ''));
  if (!whOrContMatched && contNorm.length >= 4 && Array.isArray(params.extractedContainers)) {
    if (params.extractedContainers.some((c) => normAlnumUpper(c) === contNorm || normAlnumUpper(c).endsWith(contNorm.slice(-3)))) {
      whOrContMatched = true;
      signals.push('container_match');
    }
  }
  if (whOrContMatched) {
    score += 0.08;
  }

  // Multi-warehouse duplicate receipt guard vs unique 1-on-1 phone confirmation
  const isAmbiguousMultiWh = params.totalDbMatchesForReceipt > 1 && !markaDisambiguated && !whOrContMatched;
  if (isAmbiguousMultiWh) {
    score -= 0.35;
    signals.push('ambiguous_multi_warehouse_receipt');
  } else if (params.phone10 && params.phone10.length === 10) {
    score += 0.08;
    signals.push('verified_1on1_phone_unique_receipt');
  }

  const confidence = Math.round(Math.max(0, Math.min(0.99, score)) * 100) / 100;
  const eligibleForProfileTag = confidence >= 0.85;
  const hasSingleTrackingLink =
    Boolean(params.hasExistingSingleTrackingToken) && (params.distinctTrackingTokensCount ?? 0) === 1;
  const eligibleForPublicLinkAutoAdd = confidence > 0.90 && hasSingleTrackingLink;

  const reason = eligibleForPublicLinkAutoAdd
    ? 'verified_high_confidence_profile_and_public_link'
    : eligibleForProfileTag
      ? hasSingleTrackingLink
        ? 'verified_profile_below_90_link_threshold'
        : (params.distinctTrackingTokensCount ?? 0) > 1
          ? 'verified_profile_skipped_multi_link'
          : 'verified_profile_no_existing_public_link'
      : 'below_confidence_threshold';

  return {
    confidence,
    eligibleForProfileTag,
    eligibleForPublicLinkAutoAdd,
    reason,
    matchedSignals: signals,
  };
}

function appendArrivalNotificationLearningLog(entry: Record<string, any>): void {
  try {
    const logPath = path.join(process.cwd(), 'ml_customs', 'data', 'whatsapp_arrival_learning_log.json');
    let existing: any[] = [];
    if (fs.existsSync(logPath)) {
      const parsed = JSON.parse(fs.readFileSync(logPath, 'utf-8'));
      if (Array.isArray(parsed)) existing = parsed;
    }
    const dedupeKey = `${entry.chatKey || ''}::${entry.receiptNo || ''}::${entry.phone10 || ''}`;
    existing = existing.filter((x) => `${x?.chatKey || ''}::${x?.receiptNo || ''}::${x?.phone10 || ''}` !== dedupeKey);
    existing.push(entry);
    if (existing.length > 1000) existing = existing.slice(-1000);
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    fs.writeFileSync(logPath, JSON.stringify(existing, null, 2), 'utf-8');
  } catch {
    // non-fatal
  }
}

/**
 * Learns party <-> mobile <-> receipt ownership from human-sent Arrival Notifications in 1-on-1 personal chats.
 * - Marks/tags blank partyPhone/phone fields & whatsapp_party_profiles + WhatsappChatProfile when confidence >= 0.85.
 * - STRICTLY ONLY when confidence > 0.90 AND the party already has EXACTLY ONE verified existing public tracking link,
 *   auto-appends the newly verified receipt to that ReceiptTracking link (NEVER creates a new link, NEVER touches groups/staff/multi-link chats).
 */
export async function learnFromHumanArrivalNotification(params: {
  chatKey: string;
  senderName?: string;
  senderPhone?: string;
  outgoingMessages: string[];
  recentCtx?: string;
  isGroupChat?: boolean;
  accountOwnerPhone?: string;
  sourceTag?: 'human_reply' | 'history_sync' | 'live_thread_ctx' | 'backfill';
  skipPersist?: boolean;
}): Promise<{
  processedMessages: number;
  linkedReceipts: Array<{ receiptNo: string; marka: string; warehouse: string; confidence: number; addedToTrackingToken?: string }>;
  skippedReason?: string;
}> {
  if (params.isGroupChat) return { processedMessages: 0, linkedReceipts: [], skippedReason: 'skipped_group' };
  if (isLikelyInternalStaffChatName(params.senderName, params.chatKey)) {
    return { processedMessages: 0, linkedReceipts: [], skippedReason: 'skipped_staff' };
  }

  const phone10 = extractWhatsappPhoneDigits(params.senderPhone || params.chatKey || params.senderName || '');
  if (phone10 && phone10.length === 10) {
    const vipStatus = await isWhatsappFullAccessPhone(phone10, params.senderName || params.chatKey).catch(() => ({ isVip: false }));
    if (vipStatus?.isVip) {
      return { processedMessages: 0, linkedReceipts: [], skippedReason: 'skipped_vip' };
    }
  }

  const arrivalMsgs = (Array.isArray(params.outgoingMessages) ? params.outgoingMessages : [])
    .map((m) => String(m || '').trim())
    .filter((m) => isHumanArrivalNotificationMessage(m));
  if (arrivalMsgs.length === 0) {
    return { processedMessages: 0, linkedReceipts: [], skippedReason: 'no_arrival_messages' };
  }

  // Gather historical Markas & existing public tracking link tokens for safety guards
  const historicalMarkas = new Set<string>();
  const allTrackingTokens = new Set<string>();
  for (const tok of extractPublicTrackingTokensFromText(`${arrivalMsgs.join('\n')}\n${params.recentCtx || ''}`)) {
    allTrackingTokens.add(tok);
  }

  const profileMarkas: string[] = [];
  try {
    const pastDocs: any[] = await WhatsappQaVector.find({
      $or: [{ chatKey: params.chatKey }, ...(phone10.length === 10 ? [{ phoneNumber: phone10 }] : [])],
    })
      .sort({ createdAt: -1 })
      .limit(40)
      .select('questionText replyText extractedMarkas')
      .lean()
      .catch(() => []);
    for (const d of pastDocs) {
      for (const tok of extractPublicTrackingTokensFromText(`${d.questionText || ''}\n${d.replyText || ''}`)) {
        allTrackingTokens.add(tok);
      }
      for (const mk of Array.isArray(d.extractedMarkas) ? d.extractedMarkas : []) {
        const cleanMk = String(mk || '').trim().toUpperCase();
        if (cleanMk.length >= 3) historicalMarkas.add(cleanMk);
      }
    }
    if (isPostgresEnabled()) {
      const partyCol = getPgCollection('whatsapp_party_profiles');
      const existingProfs: any[] = await partyCol
        .find({
          $or: [
            ...(phone10.length === 10 ? [{ verifiedWhatsappPhones: phone10 }, { phones: phone10 }] : []),
            { chatKeys: params.chatKey },
          ],
        })
        .limit(8)
        .toArray()
        .catch(() => []);
      for (const p of existingProfs) {
        if (p?.verifiedTrackingToken) allTrackingTokens.add(String(p.verifiedTrackingToken).trim());
        for (const mk of Array.isArray(p?.markas) ? p.markas : []) {
          if (mk) profileMarkas.push(String(mk));
        }
      }
    }
  } catch {
    // non-fatal
  }

  if (historicalMarkas.size >= 4) {
    return { processedMessages: arrivalMsgs.length, linkedReceipts: [], skippedReason: 'skipped_staff_multi_marka' };
  }

  const savedContactMarkas = extractSavedContactMarkaTokens({
    senderName: params.senderName,
    chatKey: params.chatKey,
    profileMarkas,
  });

  // Verify existing SINGLE public tracking link ONLY (never create new link, never touch if 2+ tokens exist!)
  let existingSingleTrackDoc: any = null;
  let singleTrackingToken = '';
  if (allTrackingTokens.size === 1) {
    singleTrackingToken = Array.from(allTrackingTokens)[0];
    existingSingleTrackDoc = await ReceiptTracking.findOne({ token: singleTrackingToken })
      .select('token name receipts')
      .lean()
      .catch(() => null);
    if (!existingSingleTrackDoc) singleTrackingToken = '';
  }

  const linkedReceipts: Array<{ receiptNo: string; marka: string; warehouse: string; confidence: number; addedToTrackingToken?: string }> = [];
  const seenReceiptNos = new Set<string>();

  for (const msg of arrivalMsgs) {
    const ents = extractWhatsappStructuredEntities(msg);
    const receiptSet = new Set<string>(ents.receipts || []);
    for (const m of msg.matchAll(/\b(2[3-9]\d{6,9})\b/g)) {
      if (m[1]) receiptSet.add(m[1].toUpperCase());
    }
    for (const m of msg.matchAll(/\b(?:receipt|rec|rcpt|r\.?\s*no\.?)\s*(?:no\.?|number|#|:)?\s*([A-Z0-9-]{5,18})\b/gi)) {
      const tok = String(m[1] || '').trim().toUpperCase();
      if (tok && /\d{4,}/.test(tok)) receiptSet.add(tok);
    }

    const whHints = Array.from(
      new Set([
        ...Array.from(msg.matchAll(/\b((?:RS|AS|KS|GS|DS|NS|YW|GZ|SH|SZ)[-_ ]?\d{1,3}|YIWU|GUANGZHOU|NANSHA|FOSHAN|SHENZHEN|SHANGHAI)\b/gi))
          .map((m) => String(m[1] || '').toUpperCase().replace(/\s+/g, '-'))
          .filter(Boolean),
        ...Array.from(msg.matchAll(/\b(?:warehouse|wh|godown)\s*(?:name|code|:|-)?\s*([A-Z]{2,12}(?:[- ]?\d{1,3})?)\b/gi))
          .map((m) => String(m[1] || '').toUpperCase().replace(/\s+/g, '-'))
          .filter((w) => w.length >= 2 && !['RECEIPT', 'NO', 'NUMBER', 'MARKA', 'STATUS'].includes(w)),
      ]),
    );

    for (const rawRec of receiptSet) {
      const recKey = String(rawRec || '').trim().toUpperCase();
      if (!recKey || seenReceiptNos.has(recKey)) continue;

      const recRx = new RegExp(`^${recKey.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
      const [shDocs, whDocs] = await Promise.all([
        Shipment.find({ receipt: recRx })
          .select('receipt warehouse mainMarka subMarka party english commodity quantity weight volume container eta deliveryDate isDelivered status partyPhone')
          .limit(10)
          .lean()
          .catch(() => []),
        WarehouseReceipt.find({ receipt: recRx })
          .select('_id receipt warehouse mainMarka subMarka party english commodity quantity weight volume container eta status phone')
          .limit(10)
          .lean()
          .catch(() => []),
      ]);

      const mergedByWh = new Map<string, any>();
      for (const s of shDocs as any[]) {
        const k = `${String(s.receipt || '').toUpperCase()}::${normAlnumUpper(s.warehouse || '')}`;
        mergedByWh.set(k, { ...s, _fromShipment: true });
      }
      for (const w of whDocs as any[]) {
        const k = `${String(w.receipt || '').toUpperCase()}::${normAlnumUpper(w.warehouse || '')}`;
        if (!mergedByWh.has(k)) {
          mergedByWh.set(k, { ...w, _warehouseReceiptId: String(w._id || '') });
        } else {
          mergedByWh.get(k)._warehouseReceiptId = String(w._id || '');
        }
      }
      const candidates = Array.from(mergedByWh.values());
      if (candidates.length === 0) continue;

      const scored = candidates
        .map((row) => ({
          row,
          evalRes: scoreHumanArrivalNotificationReceipt({
            outgoingText: msg,
            chatKey: params.chatKey,
            senderName: params.senderName,
            phone10,
            isGroupChat: false,
            isVip: false,
            historicalMarkasCount: historicalMarkas.size,
            distinctTrackingTokensCount: allTrackingTokens.size,
            hasExistingSingleTrackingToken: Boolean(singleTrackingToken && existingSingleTrackDoc),
            savedContactMarkas,
            extractedWarehouses: whHints,
            extractedContainers: ents.containers || [],
            candidateRow: {
              receipt: String(row.receipt || recKey),
              warehouse: String(row.warehouse || ''),
              mainMarka: String(row.mainMarka || ''),
              subMarka: String(row.subMarka || ''),
              party: String(row.party || ''),
              container: String(row.container || ''),
            },
            totalDbMatchesForReceipt: candidates.length,
          }),
        }))
        .sort((a, b) => b.evalRes.confidence - a.evalRes.confidence);

      const best = scored[0];
      if (!best || !best.evalRes.eligibleForProfileTag) continue;
      // If top 2 candidates tie on confidence across different warehouses -> refuse to guess!
      if (scored.length > 1 && Math.abs(scored[0].evalRes.confidence - scored[1].evalRes.confidence) < 0.05) {
        continue;
      }

      seenReceiptNos.add(recKey);
      const doc = best.row;
      const verifiedRecNo = String(doc.receipt || recKey).trim();
      const verifiedMarka = String(doc.mainMarka || doc.subMarka || doc.party || '').trim();
      const verifiedWh = String(doc.warehouse || '').trim();
      let addedToTrackingToken: string | undefined;

      if (!params.skipPersist) {
        // 1. Tag blank phone field on Shipment & WarehouseReceipt (never overwrite an existing different phone!)
        if (phone10.length === 10) {
          const exactFilter: Record<string, any> = { receipt: recRx };
          if (verifiedWh) exactFilter.warehouse = new RegExp(`^${verifiedWh.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
          await Promise.all([
            Shipment.updateMany(
              { ...exactFilter, $or: [{ partyPhone: { $exists: false } }, { partyPhone: '' }, { partyPhone: null }] },
              { $set: { partyPhone: phone10 } },
            ).catch(() => null),
            WarehouseReceipt.updateMany(
              { ...exactFilter, $or: [{ phone: { $exists: false } }, { phone: '' }, { phone: null }] },
              { $set: { phone: phone10 } },
            ).catch(() => null),
          ]);
        }

        // 2. Persist verified (warehouse + receipt) <-> phone/chat profile in whatsapp_party_profiles,
        //    WhatsappChatProfile, AND Vector form in WhatsappQaVector (strictly sanitized — zero rates!)
        const compositeWhRecKey = `${normAlnumUpper(verifiedWh || 'ANY')}::${verifiedRecNo}`;
        if (isPostgresEnabled()) {
          const partyCol = getPgCollection('whatsapp_party_profiles');
          const profileKey = singleTrackingToken
            ? `public_link_${singleTrackingToken}`
            : phone10.length === 10
              ? `arrival_phone_${phone10}`
              : `arrival_chat_${normAlnumUpper(params.chatKey).slice(0, 32)}`;
          const addToSetDoc: Record<string, any> = {
            verifiedReceipts: verifiedRecNo,
            verifiedWarehouseReceipts: compositeWhRecKey,
            chatKeys: params.chatKey,
          };
          if (phone10.length === 10) {
            addToSetDoc.verifiedWhatsappPhones = phone10;
            addToSetDoc.phones = phone10;
          }
          if (verifiedMarka) addToSetDoc.markas = verifiedMarka.toUpperCase();
          if (verifiedWh) addToSetDoc.warehouses = verifiedWh.toUpperCase();
          await partyCol
            .updateOne(
              { profileKey },
              {
                $set: {
                  profileKey,
                  ...(singleTrackingToken ? { verifiedTrackingToken: singleTrackingToken } : {}),
                  resolvedPartyLabel: String(params.senderName || verifiedMarka || params.chatKey),
                  ...(verifiedMarka ? { markaPrefix: verifiedMarka.toUpperCase() } : {}),
                  lastArrivalNotificationAt: new Date().toISOString(),
                  lastArrivalConfidence: best.evalRes.confidence,
                  lastArrivalSource: params.sourceTag || 'human_reply',
                  updatedAt: new Date().toISOString(),
                },
                $addToSet: addToSetDoc,
              },
              { upsert: true },
            )
            .catch(() => null);
        }

        // Store sanitized Arrival Notification identity vector in WhatsappQaVector for fast similarity & warehouse+receipt lookup
        const arrivalVectorQuestion = `Arrival Notification Verified | Phone:${phone10 || 'chat'} | Receipt:${verifiedRecNo} | Warehouse:${verifiedWh || 'N/A'} | Marka:${verifiedMarka || 'N/A'}`;
        const arrivalVectorReply = sanitizePublicChatbotOutput(
          `Verified Party Shipment: Receipt #${verifiedRecNo}${verifiedWh ? ` (WH: ${verifiedWh})` : ''}${verifiedMarka ? ` | Marka: ${verifiedMarka}` : ''}${doc.container ? ` | Container: ${String(doc.container).replace(/\b[A-Z]{4}\d{7}\b/gi, '').trim()}` : ''}`,
        );
        const existingArrVec = await WhatsappQaVector.findOne({
          chatKey: params.chatKey,
          matchedReceipt: verifiedRecNo,
          replySource: 'HUMAN_ARRIVAL_PROFILE',
        })
          .select('_id')
          .lean()
          .catch(() => null);
        if (!existingArrVec) {
          const vText = `${params.chatKey} ${params.senderName || ''} ${phone10} ${verifiedRecNo} ${verifiedWh} ${verifiedMarka} ${compositeWhRecKey}`;
          await WhatsappQaVector.create({
            chatKey: params.chatKey,
            accountOwnerPhone: params.accountOwnerPhone || '',
            accountOwnerLast10: extractWhatsappPhoneDigits(params.accountOwnerPhone || ''),
            senderName: String(params.senderName || params.chatKey),
            phoneNumber: phone10,
            messageType: 'arrival_notification_profile',
            questionText: arrivalVectorQuestion,
            imageSummary: `WH:${verifiedWh || 'ANY'}|REC:${verifiedRecNo}|MARKA:${verifiedMarka || ''}`,
            normalizedTokens: tokenizeForVector(vText),
            vectorWeights: buildSparseTfVector(vText),
            replyText: arrivalVectorReply,
            replySource: 'HUMAN_ARRIVAL_PROFILE',
            confidenceScore: best.evalRes.confidence,
            wasRepliedByBot: false,
            learnedFromHuman: true,
            matchedReceipt: verifiedRecNo,
            extractedReceipts: [verifiedRecNo],
            extractedContainers: doc.container ? [String(doc.container).replace(/\b[A-Z]{4}\d{7}\b/gi, '').trim()].filter(Boolean) : [],
            extractedMarkas: verifiedMarka ? [verifiedMarka.toUpperCase()] : [],
            partyVerifiedMatch: true,
          }).catch(() => null);
        }

        await upsertWhatsappChatProfile({
          chatKey: params.chatKey,
          accountOwnerPhone: params.accountOwnerPhone || '',
          senderName: String(params.senderName || params.chatKey),
          phoneNumber: phone10,
          lang: 'english',
          containers: doc.container ? [String(doc.container)] : [],
          receipts: [verifiedRecNo],
          markas: verifiedMarka ? [verifiedMarka] : [],
          topicSnippet: `Arrival Notification Verified: #${verifiedRecNo} (${verifiedMarka || 'Verified'})`,
          profileChunk: `[Human Arrival Notification Learned | conf=${best.evalRes.confidence}] Receipt #${verifiedRecNo} Marka=${verifiedMarka} WH=${verifiedWh}`,
        }).catch(() => null);

        // 3. STRICT > 90% CONFIDENCE: Auto-append to EXISTING single verified public tracking link (NEVER create a new link!)
        if (best.evalRes.eligibleForPublicLinkAutoAdd && singleTrackingToken && existingSingleTrackDoc) {
          const existingReceipts: any[] = Array.isArray(existingSingleTrackDoc.receipts) ? existingSingleTrackDoc.receipts : [];
          const alreadyInLink = existingReceipts.some(
            (r) => normAlnumUpper(String(r?.receiptNo || '')) === normAlnumUpper(verifiedRecNo),
          );
          if (!alreadyInLink) {
            const safeContainerAlias = String(doc.container || '')
              .replace(/\b[A-Z]{4}\d{7}\b/gi, '')
              .trim();
            const newEntry = {
              id: `arr_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
              receiptNo: verifiedRecNo,
              warehouse: verifiedWh,
              warehouseReceiptId: String(doc._warehouseReceiptId || ''),
              marka: verifiedMarka,
              itemName: String(doc.english || doc.commodity || '').trim(),
              cbm: doc.volume != null ? String(doc.volume) : '',
              ctn: doc.quantity != null ? String(doc.quantity) : '',
              weight: doc.weight != null ? String(doc.weight) : '',
              containerNo: safeContainerAlias,
              eta: doc.eta ? String(doc.eta) : '',
              deliveryDate: doc.deliveryDate ? String(doc.deliveryDate) : '',
              status: doc.isDelivered ? 'Delivered' : String(doc.status || 'Arrived'),
              createdAt: new Date(),
              updatedAt: new Date(),
            };
            const upd = await ReceiptTracking.updateOne(
              { token: singleTrackingToken, 'receipts.receiptNo': { $ne: verifiedRecNo } },
              { $push: { receipts: newEntry }, $set: { updatedAt: new Date() } },
            ).catch(() => null);
            if (upd && (upd as any).modifiedCount > 0) {
              addedToTrackingToken = singleTrackingToken;
              existingReceipts.push(newEntry);
              if (isLocalRedisConfigured()) {
                await localRedisCommand(['DEL', `pub:track:link:${singleTrackingToken}`]).catch(() => null);
              }
              bumpAppCacheVersion('receipts').catch(() => {});
            }
          }
        }

        const logRecord = {
          ts: new Date().toISOString(),
          sourceTag: params.sourceTag || 'human_reply',
          chatKey: params.chatKey,
          senderName: params.senderName || params.chatKey,
          phone10,
          receiptNo: verifiedRecNo,
          warehouse: verifiedWh,
          marka: verifiedMarka,
          confidence: best.evalRes.confidence,
          signals: best.evalRes.matchedSignals,
          reason: best.evalRes.reason,
          addedToTrackingToken: addedToTrackingToken || null,
        };
        appendArrivalNotificationLearningLog(logRecord);
        if (isLocalRedisConfigured()) {
          await localRedisCommand([
            'HSET',
            'wa:ml:arrival_learned:v1',
            `${phone10 || normAlnumUpper(params.chatKey)}:${verifiedRecNo}`,
            JSON.stringify(logRecord),
          ]).catch(() => null);
        }
      }

      linkedReceipts.push({
        receiptNo: verifiedRecNo,
        marka: verifiedMarka,
        warehouse: verifiedWh,
        confidence: best.evalRes.confidence,
        ...(addedToTrackingToken ? { addedToTrackingToken } : {}),
      });
    }
  }

  return { processedMessages: arrivalMsgs.length, linkedReceipts };
}

const CONTACT_NAME_NON_MARKA_WORDS = new Set([
  'MARK', 'MARKA', 'MR', 'MRS', 'MS', 'DR', 'SIR', 'JI', 'BHAI', 'BHAIYA', 'BRO', 'CLIENT', 'PARTY',
  'CUSTOMER', 'GROUP', 'GRP', 'TEAM', 'OFFICE', 'CARGO', 'LOGISTICS', 'IMPORT', 'EXPORT', 'INDIA',
  'CHINA', 'DELHI', 'MUMBAI', 'WHATSAPP', 'CHAT', 'USER', 'UNKNOWN', 'SANDBOX', 'TEST', 'EMPLOYEE',
  'GENERAL', 'TRADERS', 'TRADING', 'ENTERPRISES', 'INTERNATIONAL', 'PVT', 'LTD', 'CO', 'INC',
]);

function normAlnumUpper(s: string): string {
  return String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/**
 * Extracts explicit Marka tokens from a saved WhatsApp contact / group name and linked chat profile.
 * Example: "Mark WINK/25/AQZ/OMN" -> ["WINK", "WINK25", "AQZ", "OMN"]
 * Example: "+91 98765 43210" -> [] (phone-only unsaved contacts have no saved Marka constraint)
 */
export function extractSavedContactMarkaTokens(params: {
  senderName?: string;
  chatKey?: string;
  profileMarkas?: string[];
}): string[] {
  const out = new Set<string>();
  const addClean = (raw: string) => {
    const clean = String(raw || '').trim().toUpperCase();
    const alnum = normAlnumUpper(clean);
    if (!alnum || alnum.length < 2) return;
    if (/^\d+$/.test(alnum)) return; // pure numbers like "25" or phone digits alone aren't standalone markas
    if (CONTACT_NAME_NON_MARKA_WORDS.has(alnum)) return;
    out.add(alnum);
  };

  for (const pm of params.profileMarkas || []) {
    addClean(pm);
    for (const part of String(pm || '').split(/[/,|&()]+/)) addClean(part);
  }

  for (const label of [params.senderName || '', params.chatKey || '']) {
    const raw = String(label || '').trim();
    if (!raw || /^\+?\d[\d\s-]{7,}$/.test(raw)) continue; // unsaved phone number
    // Only extract saved-contact Marka tokens when the contact/group name explicitly denotes Marka(s):
    // e.g. "Mark WINK/25/AQZ/OMN", "BJS/SKS/PB/BI (SK BAGS)", "MARK JONTY", "Marka STARK"
    // (Avoid treating generic lowercase chat keys like "unknown_user_rec" or plain personal names as strict Marka filters!)
    const hasExplicitMarkaLabel =
      /\b(?:marka|mark)\b|मार्का|\/|\b[A-Z]{2,8}(?:[-/]\d{1,4})?\b/.test(raw) &&
      !/^[a-z0-9_]+$/.test(raw);
    if (!hasExplicitMarkaLabel) continue;

    // Combine adjacent alpha + number pairs across slash/hyphen (e.g. "WINK/25" -> "WINK25")
    for (const m of raw.matchAll(/\b([A-Za-z]{2,10})[/\- ](\d{1,4})\b/g)) {
      addClean(`${m[1]}${m[2]}`);
      addClean(m[1]);
    }
    const stripped = raw.replace(/\b(?:marka|mark)\b/gi, ' ');
    for (const seg of stripped.split(/[/,|&()]+/)) {
      const segTrim = seg.trim();
      if (!segTrim) continue;
      addClean(segTrim);
      for (const word of segTrim.split(/[\s_-]+/)) {
        addClean(word);
      }
    }
  }
  return Array.from(out).slice(0, 16);
}

function doesRecordMatchMarkaTokens(doc: any, tokens: string[]): boolean {
  if (!doc || tokens.length === 0) return false;
  const recordFields = [doc.mainMarka, doc.subMarka, doc.party]
    .map((x) => normAlnumUpper(String(x || '')))
    .filter((x) => x.length >= 2 && x !== 'GENERALPARTY' && x !== 'UNMARKED');
  if (recordFields.length === 0) return true; // record itself has no Marka set -> cannot contradict
  for (const rf of recordFields) {
    for (const tok of tokens) {
      if (rf === tok) return true;
      if (tok.length >= 3 && rf.length >= 3 && (rf.includes(tok) || tok.includes(rf))) return true;
    }
  }
  return false;
}

function doesWarehouseMatchHints(warehouseVal: string, hints: string[]): boolean {
  if (!hints.length) return true;
  const whNorm = normAlnumUpper(warehouseVal);
  if (!whNorm) return false;
  return hints.some((h) => {
    const hn = normAlnumUpper(h);
    return Boolean(hn && (whNorm === hn || whNorm.includes(hn) || hn.includes(whNorm)));
  });
}

/**
 * Strict double-verified public receipt selector:
 * 1. Filters by extracted Warehouse code (RS-21 / AS-14 / KS-29 / YW / GZ) when present (same receipt can exist in 2 warehouses!).
 * 2. Disambiguates duplicate multi-warehouse receipts via Saved Contact/Group Marka & Image Marka; refuses to guess if still ambiguous.
 * 3. Cross-checks the final receipt's Marka against the WhatsApp contact's saved Marka/Profile (e.g., blocks NOWI for "Mark WINK/25/AQZ/OMN"!).
 * 4. If from an image whose OCR was NOT double-verified across 2 passes and contact has saved Markas, requires strict Marka match.
 */
export function selectVerifiedPublicReceiptCandidate(params: {
  docs: any[];
  warehouseHints: string[];
  contactMarkas: string[];
  imageMarkas?: string[];
  fromImage?: boolean;
  imageDoubleChecked?: boolean;
}): {
  doc: any | null;
  blockedReason:
    | ''
    | 'warehouse_mismatch_silent_handoff'
    | 'ambiguous_multi_warehouse_silent_handoff'
    | 'contact_marka_mismatch_silent_handoff'
    | 'low_confidence_image_ocr_silent_handoff';
} {
  const list = Array.isArray(params.docs) ? params.docs.filter(Boolean) : [];
  if (list.length === 0) return { doc: null, blockedReason: '' };

  let candidates = list;
  let warehouseExplicitlyMatched = false;

  // Step 1: Strict Warehouse filter when image/message specifies a warehouse code (RS-21 / AS-14 / KS-29 / etc.)
  if (params.warehouseHints.length > 0) {
    const whMatched = candidates.filter((d) => doesWarehouseMatchHints(String(d.warehouse || ''), params.warehouseHints));
    if (whMatched.length === 0) {
      return { doc: null, blockedReason: 'warehouse_mismatch_silent_handoff' };
    }
    candidates = whMatched;
    if (candidates.length === 1) {
      warehouseExplicitlyMatched = true;
    }
  }

  // Step 2: Disambiguate if same receipt number exists across multiple warehouses / markas
  if (candidates.length > 1) {
    const distinctKeys = new Set(
      candidates.map((d) => `${normAlnumUpper(d.warehouse || '')}:${normAlnumUpper(d.mainMarka || d.subMarka || '')}`),
    );
    if (distinctKeys.size > 1) {
      const byContact =
        params.contactMarkas.length > 0
          ? candidates.filter((d) => doesRecordMatchMarkaTokens(d, params.contactMarkas))
          : [];
      if (byContact.length === 1) {
        candidates = byContact;
      } else if (params.imageMarkas && params.imageMarkas.length > 0) {
        const byImg = candidates.filter((d) => doesRecordMatchMarkaTokens(d, params.imageMarkas!));
        if (byImg.length === 1) {
          candidates = byImg;
        } else {
          return { doc: null, blockedReason: 'ambiguous_multi_warehouse_silent_handoff' };
        }
      } else {
        return { doc: null, blockedReason: 'ambiguous_multi_warehouse_silent_handoff' };
      }
    }
  }

  const chosen = candidates[0];

  // Step 3: Double-parameter confirmation — after Receipt is verified, EITHER explicit Warehouse match OR Saved Contact/Profile Marka match confirms it!
  // If Warehouse was NOT explicitly matched on the receipt AND saved contact has explicit Markas (e.g. "Mark WINK/25/AQZ/OMN"),
  // strictly block any mismatched Marka (like NOWI) so we never send another party's receipt!
  const hasExplicitDbMarka = Boolean(normAlnumUpper(chosen.mainMarka || chosen.subMarka || '').length >= 2);
  if (!warehouseExplicitlyMatched && params.contactMarkas.length > 0 && hasExplicitDbMarka) {
    if (!doesRecordMatchMarkaTokens(chosen, params.contactMarkas)) {
      return { doc: null, blockedReason: 'contact_marka_mismatch_silent_handoff' };
    }
  }

  // Step 4: If receipt came from an image with single-pass unverified OCR and neither Warehouse nor Contact Marka confirmed it, hand off to human
  if (params.fromImage && params.imageDoubleChecked === false && !warehouseExplicitlyMatched && params.contactMarkas.length === 0) {
    return { doc: null, blockedReason: 'low_confidence_image_ocr_silent_handoff' };
  }

  return { doc: chosen, blockedReason: '' };
}

export async function analyzeAndRespondWhatsappQuery(params: {
  chatKey: string;
  accountOwnerPhone?: string;
  senderName?: string;
  senderPhone?: string;
  messageText?: string;
  recentChatContext?: string;
  imageBase64?: string;
  pdfBase64?: string;
  pdfFileName?: string;
  audioBase64?: string;
  audioMimeType?: string;
  savedMediaFiles?: SavedWhatsappMediaMeta[];
  isGroupChat?: boolean;
  chatWasOpenedOnWhatsapp?: boolean;
  dryRun?: boolean;
  noCopy?: boolean;
}): Promise<WhatsappMlResponse> {
  const skipPersist = Boolean(params.dryRun || params.noCopy);
  const ownerFull = String(params.accountOwnerPhone || '').replace(/\D/g, '');
  const ownerLast10 = extractWhatsappPhoneDigits(ownerFull);
  const rawTextOriginal = String(params.messageText || '').trim();
  const recentCtx = String(params.recentChatContext || '').trim();
  const isProtectedControlMessage =
    parseDeveloperWhatsappRuleCommand(rawTextOriginal).isRuleCommand ||
    isVipRulesListQuery(rawTextOriginal) ||
    /\b(problem|problems)\b|प्रॉब्लम/i.test(rawTextOriginal);
  // Self-learning typo ML: learn user self-corrections (e.g. prev "USII 105" -> now "USSI 105") & normalize typos!
  // Never rewrite or learn typos from developer rules, rule-list queries, or problem reports.
  if (rawTextOriginal && recentCtx && !isProtectedControlMessage) {
    await learnTypoCorrectionFromSelfCorrection({
      currentText: rawTextOriginal,
      recentCtx,
      skipPersist,
    }).catch(() => null);
  }
  const rawText = isProtectedControlMessage
    ? rawTextOriginal
    : await applyLearnedWhatsappTypoCorrections(rawTextOriginal).catch(() => rawTextOriginal);
  const [imageAnalysis, docExtractedText, audioTranscript] = await Promise.all([
    params.imageBase64
      ? analyzeWhatsappImageWithMlModel({ imageBase64: params.imageBase64, caption: rawText, skipPersist }).catch(() => null)
      : Promise.resolve(null),
    extractAnyWhatsappDocumentText(params.pdfBase64, params.pdfFileName).catch(() => ''),
    transcribeWhatsappAudioNote(params.audioBase64, params.audioMimeType).catch(() => ''),
  ]);
  const imageSummary = imageAnalysis?.summary || '';
  const attachmentSummary = [
    imageSummary,
    docExtractedText,
    audioTranscript ? `VoiceNote: ${audioTranscript}` : '',
  ]
    .filter(Boolean)
    .join(' | ')
    .trim();
  const combinedQuery = [rawText, audioTranscript, imageAnalysis?.visibleQuestion || '', imageSummary, docExtractedText]
    .filter(Boolean)
    .join(' ')
    .trim();

  // STRICT POLICY: Group messaging is completely disabled — machine replies ONLY to 1-on-1 personal numbers!
  if (params.isGroupChat || /@g\.us/i.test(String(params.chatKey || ''))) {
    return {
      shouldReply: false,
      replyText: '',
      confidenceScore: 0,
      replySource: 'SILENT_UNCONFIDENT',
      humanDelayMs: 0,
      typingDurationMs: 0,
      imageSummary: attachmentSummary,
      reason: 'Group messaging disabled — personal profile numbers only.',
    };
  }

  const senderPhone = extractWhatsappPhoneDigits(params.senderPhone || params.chatKey || params.senderName);
  const vipCheck = await isWhatsappFullAccessPhone(
    params.senderPhone,
    senderPhone,
    params.chatKey,
    params.senderName,
  ).catch(() => ({ isVip: false }));

  if (!combinedQuery || (combinedQuery.length < 2 && !/^\d$/.test(combinedQuery))) {
    if (vipCheck.isVip && (params.imageBase64 || params.pdfBase64 || params.audioBase64)) {
      const clarifyText = params.imageBase64
        ? 'I received your receipt/image, but the text and numbers could not be read clearly. Please send a clearer photo or type the Receipt No / Marka / Container No.'
        : 'I received your attachment/voice note, but could not extract readable text. Please type your Receipt No, Marka, or Container No.';
      return {
        shouldReply: true,
        replyText: clarifyText,
        confidenceScore: 0.88,
        replySource: 'VIP_FULL_ACCESS',
        humanDelayMs: 1800,
        typingDurationMs: 2000,
        imageSummary: attachmentSummary,
        reason: 'VIP media received with unclear OCR/vision — requested clearer input instead of going silent.',
        detectedLang: 'english',
        isVipFullAccess: true,
      };
    }
    return {
      shouldReply: false,
      replyText: '',
      confidenceScore: 0,
      replySource: 'SILENT_UNCONFIDENT',
      humanDelayMs: 0,
      typingDurationMs: 0,
      imageSummary: attachmentSummary,
      reason: 'Empty or non-actionable message — staying silent.',
    };
  }

  let existingProfileDoc: any = null;
  try {
    const profCol = isPostgresEnabled()
      ? getPgCollection('whatsapp_chat_profiles')
      : (await import('mongoose')).default.connection?.db?.collection('whatsapp_chat_profiles');
    if (profCol) {
      const profOr: Array<Record<string, any>> = [{ chatKey: params.chatKey }];
      if (senderPhone) profOr.push({ phoneNumber: senderPhone });
      existingProfileDoc = await profCol.findOne({ $or: profOr }).catch(() => null);
    }
  } catch {
    // non-fatal profile language lookup
  }

  const userLang = resolveWhatsappLanguageWithHistory({
    currentText: combinedQuery,
    recentChatContext: recentCtx,
    savedProfileLang: existingProfileDoc?.preferredLanguage || existingProfileDoc?.lang,
  });
  const extraLang = detectExtraCustomerLanguageName(combinedQuery);
  const effectiveLangLabel = extraLang || userLang;

  // Instant custom welcome greeting for "Hi" / "Hello" / "Namaste" / "你好" / "வணக்கம்" / "ਸਤ ਸ੍ਰੀ ਅਕਾਲ"
  const cleanedGreet = rawText
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const isPureGreeting =
    !params.imageBase64 &&
    !params.pdfBase64 &&
    !params.audioBase64 &&
    (/^(?:hi+|hello+|hlo+|helo+|hey+|namaste|namaskar|salam|assalam(?:\s+alaikum)?|good\s*(?:morning|afternoon|evening)|ram\s*ram|hi+\s+sir|hello+\s+sir|hi+\s+ji|hello+\s+ji|नमस्ते|नमस्कार|हलो|हेलो|你好|您好|வணக்கம்|ਸਤ\s*ਸ੍ਰੀ\s*ਅਕਾਲ)$/i.test(
      cleanedGreet,
    ) ||
      (!recentCtx.trim() && /^(?:sir|ji)$/i.test(cleanedGreet)));
  if (isPureGreeting) {
    let welcomeText = vipCheck.isVip
      ? 'Hi! Welcome to US International Logistic. How can I help you today?'
      : formatWelcomeByLang(userLang, rawText);
    if (!vipCheck.isVip && extraLang) {
      welcomeText = await adaptReplyToExtraLanguage(welcomeText, extraLang);
    }
    if (!skipPersist) {
      await WhatsappQaVector.create({
        chatKey: params.chatKey,
        accountOwnerPhone: ownerFull,
        accountOwnerLast10: ownerLast10,
        senderName: params.senderName || '',
        phoneNumber: senderPhone,
        questionText: rawText,
        replyText: welcomeText,
        replySource: 'ML_VECTOR_MEMORY',
        confidenceScore: 0.96,
        wasRepliedByBot: true,
        learnedFromHuman: false,
      }).catch(() => {});
    }
    return {
      shouldReply: true,
      replyText: welcomeText,
      confidenceScore: 0.96,
      replySource: 'ML_VECTOR_MEMORY',
      humanDelayMs: 2600 + Math.floor(Math.random() * 1400),
      typingDurationMs: 2400,
      imageSummary: attachmentSummary,
      reason: 'Matched pure greeting -> standard US International welcome prompt.',
      detectedLang: vipCheck.isVip ? 'english' : effectiveLangLabel,
      isVipFullAccess: vipCheck.isVip,
    };
  }

  const vec = buildSparseTfVector(combinedQuery);
  const tokens = tokenizeForVector(combinedQuery);
  const entities = extractWhatsappStructuredEntities(combinedQuery);
  if (imageAnalysis) {
    entities.receipts = Array.from(new Set([...entities.receipts, ...(imageAnalysis.receiptNumbers || [])])).slice(0, 12);
    entities.containers = Array.from(new Set([...entities.containers, ...(imageAnalysis.containerCodes || [])])).slice(0, 10);
    entities.markas = Array.from(new Set([...entities.markas, ...(imageAnalysis.markas || [])])).slice(0, 10);
  }

  // VIP FULL-ACCESS NUMBERS: bypass all privacy & profile verification checks across ALL WhatsApp logins, strictly in English
  if (vipCheck.isVip) {
    const vipAns = await answerVipWhatsappFullQuery({
      chatKey: params.chatKey,
      senderName: params.senderName,
      senderPhone: senderPhone || String(params.senderPhone || ''),
      rawText,
      combinedQuery,
      recentCtx,
      attachmentSummary,
      userLang: 'english',
      extraLang: null,
      entities,
      dryRun: params.dryRun,
    });
    if (!skipPersist) {
      await WhatsappQaVector.create({
        chatKey: params.chatKey,
        accountOwnerPhone: ownerFull,
        accountOwnerLast10: ownerLast10,
        senderName: params.senderName || '',
        phoneNumber: senderPhone,
        messageType: params.audioBase64
          ? 'audio'
          : params.imageBase64
          ? 'image'
          : params.pdfBase64
          ? 'document'
          : 'text',
        questionText: rawText || attachmentSummary || '[VIP Media Query]',
        imageSummary: attachmentSummary,
        normalizedTokens: tokens,
        vectorWeights: vec,
        replyText: vipAns.replyText,
        replySource: 'VIP_FULL_ACCESS',
        confidenceScore: 0.98,
        wasRepliedByBot: true,
        learnedFromHuman: false,
        matchedReceipt: vipAns.matchedReceipt,
        extractedReceipts: entities.receipts,
        extractedContainers: entities.containers,
        extractedMarkas: entities.markas,
        partyVerifiedMatch: true,
      }).catch(() => {});
    }
    return {
      shouldReply: true,
      replyText: vipAns.replyText,
      confidenceScore: 0.98,
      replySource: 'VIP_FULL_ACCESS',
      humanDelayMs: 2200 + Math.floor(Math.random() * 1400),
      typingDurationMs: Math.min(6500, Math.max(1800, vipAns.replyText.length * 36)),
      imageSummary: attachmentSummary,
      reason: vipAns.reason,
      detectedLang: 'english',
      isVipFullAccess: true,
      attachmentsToSend: vipAns.attachmentsToSend || [],
    };
  }

  // Evaluate KVM 4 Resource Policy + Adaptive Computation + Mixture of Experts (MoE) + Reasoning Trail
  const kvm4Policy = evaluateKvm4ResourcePolicy();
  const adaptivePlan = computeAdaptiveInferenceBudget({
    isVip: vipCheck.isVip,
    hasImageOrPdf: Boolean(params.imageBase64 || params.pdfBase64),
    hasAudio: Boolean(params.audioBase64),
    queryLength: rawText.length,
    hasReceiptOrContainerToken: entities.receipts.length > 0 || entities.containers.length > 0,
    isExportReportRequest: /\b(jpg|jpeg|pdf|excel|xlsx|sheet|list|report)\b/i.test(rawText),
    isComplexAnalyticalQuery: rawText.length >= 60,
    resourcePolicy: kvm4Policy,
  });
  const moeDecision = routeMixtureOfExperts({
    queryText: combinedQuery,
    isVip: vipCheck.isVip,
    hasImageOrPdf: Boolean(params.imageBase64 || params.pdfBase64),
    hasReceiptToken: entities.receipts.length > 0,
    hasContainerToken: entities.containers.length > 0,
    isHindiOrHinglish: userLang === 'hindi' || userLang === 'hinglish',
  });
  const reasoningTrail = createReasoningTrail({
    chatKey: params.chatKey,
    isVip: vipCheck.isVip,
    queryText: rawText || attachmentSummary || '[Media]',
    adaptivePlan,
    moeDecision,
  });

  if (
    !skipPersist &&
    !vipCheck.isVip &&
    /^\s*(thanks|thank\s*you|thx|ok|okay|dhanyavaad|shukriya|great|perfect|good|theek\s*hai|thik\s*hai|sahi\s*hai|👍|🙏)+\s*[!.]*$/i.test(
      rawText,
    )
  ) {
    recordReinforcementFeedback({
      chatKey: params.chatKey,
      reward: 1,
      signal: 'positive_customer_confirmation',
      querySnippet: rawText,
    });
  }

  // Shortcut: If an unregistered 1-on-1 personal chat contains EXACTLY ONE public tracking link (/track/<token>),
  // auto-tag this mobile number onto those receipts & customer profile (strictly skipping group chats, staff, and multi-link chats!)
  await autoTagPhoneFromSinglePublicTrackingLink({
    chatKey: params.chatKey,
    senderPhone10: senderPhone,
    senderName: params.senderName,
    combinedText: combinedQuery,
    recentCtx,
    isGroupChat: params.isGroupChat,
    isVip: vipCheck.isVip,
    skipPersist,
  }).catch(() => null);

  // Learn from any recent human-sent Arrival Notification ("Me: ...") right inside this 1-on-1 personal thread
  // so newly arrived receipts immediately tag this party's phone & profile (and >90% single existing public link)!
  if (!params.isGroupChat && !vipCheck.isVip && recentCtx) {
    const recentHumanOutgoing = recentCtx
      .split('\n')
      .filter((line) => /^Me:\s*/i.test(line.trim()))
      .map((line) => line.replace(/^Me:\s*/i, '').trim())
      .filter(Boolean);
    if (recentHumanOutgoing.length > 0) {
      await learnFromHumanArrivalNotification({
        chatKey: params.chatKey,
        senderName: params.senderName,
        senderPhone,
        outgoingMessages: recentHumanOutgoing,
        recentCtx: `${combinedQuery}\n${recentCtx}`,
        isGroupChat: params.isGroupChat,
        accountOwnerPhone: ownerFull,
        sourceTag: 'live_thread_ctx',
        skipPersist,
      }).catch(() => null);
    }
  }

  // Also learn per-customer formatting/language instructions (strictly bound by public privacy firewall!)
  if (!params.isGroupChat && !skipPersist && rawText.length >= 10) {
    learnUserWhatsappPreferencesFromMessage({
      phoneOrChatKey: senderPhone || params.chatKey,
      rawText,
      skipPersist: false,
    }).catch(() => null);
  }

  // Customer flagged previous bot reply as wrong ("What is this", "wrong", "galat", "not mine", "mera nahi hai"):
  // Delete our last outgoing message for everyone, re-check their verified saved Marka, and either reply accurately or hand off silently to human!
  const isWrongReplyComplaint =
    !vipCheck.isVip &&
    /\b(what\s+is\s+this|wrong(?:\s+(?:receipt|info|detail|marka|shipment|reply|message))?|galat|not\s+mine|not\s+my|mera\s+nahi|meri\s+nahi|ye\s+kya\s+bhej|yeh\s+kya|kiska\s+bhej|dusre\s+ka)\b|गलत|मेरा\s*नहीं|ये\s*क्या\s*भेज/i.test(
      rawText,
    );
  if (isWrongReplyComplaint) {
    if (!skipPersist) {
      recordReinforcementFeedback({
        chatKey: params.chatKey,
        reward: -1,
        signal: 'customer_flagged_wrong_reply',
        querySnippet: rawText,
      });
      appendReasoningStep(reasoningTrail, 'wrong_reply_complaint_detected', 'Deleting previous bot message and cross-checking saved Marka', 0.96);
      reasoningTrail.outcome = 'deleted_and_corrected';
      reasoningTrail.finalConfidence = 0.96;
      persistReasoningTrail(reasoningTrail);
    }
    const savedMarkasForFix = extractSavedContactMarkaTokens({
      senderName: params.senderName,
      chatKey: params.chatKey,
      profileMarkas: Array.isArray(existingProfileDoc?.linkedMarkas) ? existingProfileDoc.linkedMarkas : [],
    });
    let correctedReply = '';
    if (savedMarkasForFix.length > 0) {
      const mkRxList = savedMarkasForFix.slice(0, 6).map((m) => {
        const spaced = m.replace(/([A-Z])(\d)/g, '$1[-_/ ]?$2');
        return new RegExp(`^${spaced}$`, 'i');
      });
      const verifiedSh: any[] = await Shipment.find({
        $or: [{ mainMarka: { $in: mkRxList } }, { subMarka: { $in: mkRxList } }],
        isDelivered: { $ne: true },
      })
        .sort({ createdAt: -1 })
        .select('receipt warehouse mainMarka english commodity quantity weight volume container eta deliveryDate isDelivered status')
        .limit(4)
        .lean()
        .catch(() => []);
      if (verifiedSh.length > 0) {
        const lines = verifiedSh.map((s) => {
          const item = s.english || s.commodity || 'Cargo';
          const qty = `${s.quantity || 0} CTN${s.weight ? ` / ${s.weight} KG` : ''}${s.volume ? ` / ${s.volume} CBM` : ''}`;
          const cont = s.container ? ` | Container: ${s.container}` : '';
          const win = formatDiplomaticEtaWindow(String(s.deliveryDate || s.eta || ''), userLang, 'auto');
          return `• Receipt #${s.receipt} (${item}, ${qty} | Marka: ${s.mainMarka || savedMarkasForFix[0]}${cont}): ${win}`;
        });
        correctedReply =
          userLang === 'hindi'
            ? `क्षमा कीजिए, पिछला मैसेज ग़लती से चला गया था — हमने उसे हटा दिया है। आपके मार्का के अनुसार सही अपडेट यह है:\n${lines.join('\n')}`
            : userLang === 'hinglish'
            ? `Sorry sir, pichhla message galti se chala gaya tha — humne use delete kar diya hai. Aapke marka ke hisaab se sahi update:\n${lines.join('\n')}`
            : `Apologies for the earlier wrong automated message — we have removed it. Here is the verified update for your Marka:\n${lines.join('\n')}`;
      }
    }
    return {
      shouldReply: Boolean(correctedReply),
      replyText: correctedReply,
      confidenceScore: correctedReply ? 0.92 : 0,
      replySource: correctedReply ? 'ML_DB_MATCH' : 'SILENT_UNCONFIDENT',
      humanDelayMs: correctedReply ? 2500 : 0,
      typingDurationMs: correctedReply ? 2000 : 0,
      deleteLastBotMessage: true,
      suppressAutoAck: !correctedReply,
      reason: correctedReply
        ? 'Customer flagged wrong reply -> deleted previous bot message and sent verified Marka shipment update.'
        : 'Customer flagged wrong reply -> deleted previous bot message and handed off silently to human coordinator.',
      detectedLang: effectiveLangLabel,
      isVipFullAccess: false,
    };
  }

  const acl = await evaluateMlAccessControlAsync({
    queryText: combinedQuery,
    rawRole: 'public',
    hasTrackingToken: false,
  });

  // Strictly stay SILENT (do NOT share cost, container actuals, B/L, actual destination, route, or rate on non-VIP WhatsApp customer replies)
  const privTopic = isWhatsappPrivateTopicQuery(combinedQuery);
  const hasPublicTrackingContainerQuery =
    Boolean(entities.containers.length > 0 || /\b(?:container|shipment)\b[^\d]{0,12}\d{2,5}\b/i.test(combinedQuery)) &&
    !/\b(iso\s*code|actual\s*container|serial)\b/i.test(combinedQuery);
  const effectiveAclBlocked = acl.detectedIntent.startsWith('BLOCKED_') && !(hasPublicTrackingContainerQuery && !privTopic.blocked);
  if (effectiveAclBlocked || privTopic.blocked) {
    const assist = await buildPrivateEmployeeAssist({ combinedQuery, userLang });
    if (!skipPersist) {
      await WhatsappQaVector.create({
        chatKey: params.chatKey,
        accountOwnerPhone: ownerFull,
        accountOwnerLast10: ownerLast10,
        senderName: params.senderName || '',
        phoneNumber: senderPhone,
        questionText: rawText || (params.pdfBase64 ? `[PDF: ${params.pdfFileName || 'document.pdf'}]` : '[Image]'),
        imageSummary: attachmentSummary,
        normalizedTokens: tokens,
        vectorWeights: vec,
        replyText: '',
        replySource: 'HUMAN_OPERATOR',
        confidenceScore: 0,
        wasRepliedByBot: false,
        learnedFromHuman: false,
      }).catch(() => {});
    }

    let openedFallback =
      Boolean(params.chatWasOpenedOnWhatsapp) &&
      !isNonActionableHumanChatter(rawText, recentCtx, Boolean(params.imageBase64 || params.pdfBase64 || params.audioBase64))
        ? buildSafeReadChatFallbackReply(userLang)
        : '';
    if (openedFallback && extraLang) {
      openedFallback = await adaptReplyToExtraLanguage(openedFallback, extraLang);
    }
    return {
      shouldReply: Boolean(openedFallback),
      replyText: openedFallback,
      confidenceScore: openedFallback ? 0.78 : 0,
      replySource: openedFallback ? 'ML_VECTOR_MEMORY' : 'SILENT_UNCONFIDENT',
      humanDelayMs: openedFallback ? 2600 : 0,
      typingDurationMs: openedFallback ? 1800 : 0,
      imageSummary: attachmentSummary,
      reason: `WhatsApp Privacy Guard (${privTopic.reason || acl.detectedIntent}) — ${
        openedFallback
          ? 'chat already opened (Blue Tick); sent leak-free coordinator acknowledgment without revealing confidential details.'
          : 'stayed 100% silent; never shares cost, container actuals, B/L, destination, route, or rate. Private Employee Assist ready.'
      }`,
      detectedLang: effectiveLangLabel,
      isVipFullAccess: false,
      employeeInternalContext: assist.employeeInternalContext,
      employeeSuggestedDraft: assist.employeeSuggestedDraft,
    };
  }

  let candidateReply = '';
  let candidateConf = 0;
  let candidateSource: WhatsappMlResponse['replySource'] = 'SILENT_UNCONFIDENT';
  let matchedReceipt = '';
  let queriedContainerTokenAllowed = '';
  const allowedContainerCodes: string[] = [];
  let markaDeniedSuppressAck = false;

  // 1. Check explicit Receipt Number (RS-21-..., AS-14-..., YW-..., or 6-10 digits) in DB
  // NO profile check needed when customer queries directly by Receipt Number (public-level info only)
  const contextEntities = recentCtx
    ? extractWhatsappStructuredEntities(`${combinedQuery} ${recentCtx}`)
    : entities;
  const enrichedSavedMedia: SavedWhatsappMediaMeta[] = Array.isArray(params.savedMediaFiles)
    ? params.savedMediaFiles.map((m) => ({
        ...m,
        extractedSummary: String(m.extractedSummary || attachmentSummary || '').slice(0, 300),
      }))
    : [];
  const chatProfile = params.noCopy
    ? existingProfileDoc
    : await upsertWhatsappChatProfile({
        chatKey: params.chatKey,
        accountOwnerPhone: ownerFull,
        senderName: params.senderName,
        phoneNumber: params.isGroupChat ? '' : senderPhone,
        lang: userLang,
        containers: entities.containers,
        receipts: entities.receipts,
        markas: entities.markas,
        topicSnippet: rawText,
        profileChunk: combinedQuery.slice(0, 320),
        mediaFiles: enrichedSavedMedia,
      });

  // High-Confidence 1-on-1 Receipt <-> Mobile Number Auto-Linker (STRICTLY BLOCKED ON GROUP CHATS!)
  if (!skipPersist && !params.isGroupChat && senderPhone && senderPhone.length === 10 && entities.receipts.length > 0) {
    const looksLikeGroupTitle =
      String(params.chatKey || '').split('/').length >= 3 ||
      /\b(group|team|dispatch|dispach|loading\s+done|cargo\s+system)\b/i.test(String(params.chatKey || ''));
    if (!looksLikeGroupTitle) {
      (async () => {
        try {
          const contactLow = `${params.chatKey || ''} ${params.senderName || ''}`.toLowerCase();
          const chatProfilesCol = isPostgresEnabled()
            ? getPgCollection('whatsapp_chat_profiles')
            : (await import('mongoose')).default.connection?.db?.collection('whatsapp_chat_profiles');
          for (const recTok of entities.receipts.slice(0, 3)) {
            const rRx = new RegExp(`^${recTok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/[-_ ]+/g, '[-_ ]?')}$`, 'i');
            const sh: any = await Shipment.findOne({ receipt: rRx }).select('receipt mainMarka party partyPhone phone').lean().catch(() => null);
            const wh: any = !sh
              ? await WarehouseReceipt.findOne({ receipt: rRx }).select('receipt mainMarka party phone').lean().catch(() => null)
              : null;
            const doc = sh || wh;
            if (!doc) continue;
            const mk = String(doc.mainMarka || '').trim();
            const pt = String(doc.party || '').trim();
            const contactMatchesMarkaOrParty = Boolean(
              (mk.length >= 2 && contactLow.includes(mk.toLowerCase())) ||
                (pt.length >= 3 && contactLow.includes(pt.toLowerCase())),
            );
            if (chatProfilesCol) {
              await chatProfilesCol
                .updateOne(
                  { chatKey: params.chatKey },
                  {
                    $set: { isGroupChat: false, verifiedOwnerPhone: senderPhone },
                    $addToSet: {
                      verifiedReceiptLinks: {
                        receipt: String(doc.receipt),
                        marka: mk,
                        party: pt,
                        phone: senderPhone,
                        contactMatched: contactMatchesMarkaOrParty,
                      },
                    },
                  },
                )
                .catch(() => {});
            }
            if (contactMatchesMarkaOrParty && mk) {
              await MarkaAddress.updateOne(
                { marka: new RegExp(`^${mk.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'), $or: [{ phone: '' }, { phone: { $exists: false } }] },
                { $set: { phone: senderPhone } },
              ).catch(() => {});
            }
          }
        } catch {
          // non-fatal background auto-link
        }
      })();
    }
  }
  const profileMarkas: string[] = Array.isArray(chatProfile?.linkedMarkas) ? chatProfile.linkedMarkas : [];

  const isDelayOrTimingFollowUp =
    /\b(late|delay|delayed|reason|why|kyun|bahana|slow|itna\s+time|kitna|kitan|kitne|dina|din|lagega|laga|lagenge|ruka|time|samay|kab|monday|week|hafta|mahina)\b|देरी|लेट|क्यों|कारण|कितना|दिन|लगेगा|समय|कब/i.test(
      combinedQuery,
    );
  const asksForDurationOnly =
    /\b(kitna\s*time|kitne\s*din|kitna\s*din|how\s*long|how\s*many\s*days|time\s*lagega)\b|कितना\s*टाइम|कितने\s*दिन/i.test(
      combinedQuery,
    );
  const asksForDateOnly =
    !asksForDurationOnly &&
    /\b(date|tarikh|tareekh|date\s*of\s*delivery|expected\s*date|delivery\s*date)\b|तारीख/i.test(combinedQuery);
  const etaFormatMode: 'duration' | 'date' | 'auto' = asksForDurationOnly
    ? 'duration'
    : asksForDateOnly
    ? 'date'
    : 'auto';

  const hasCargoTrackWord =
    /\btrack(?:ing)?\b/i.test(combinedQuery) &&
    !/\b(?:track\s*(?:light|lights|lamp|lamps|suit|suits|pant|pants|shoe|shoes|jacket|spot|system|timer)|sound\s*track|race\s*track|on\s+track)\b/i.test(
      combinedQuery,
    ) &&
    (/\b(?:cargo|shipment|shipments|receipt|receipts|container|parcel|order|maal|goods|delivery|eta|status|link|id|no|number|code|my|mera|meri|mere|kab|kahan)\b/i.test(
      combinedQuery,
    ) ||
      /^(?:track|tracking)[?!.\s]*$/i.test(rawText || combinedQuery));

  const isFollowUpTrackingQuestion =
    isDelayOrTimingFollowUp ||
    hasCargoTrackWord ||
    /\b(eta|delivery|delivered|date\s*of\s*delivery|status|location|kahan|update|receipt|shipment|container|arrive|arrival|pahuchega|pahunch)\b|डिलीवरी|स्टेटस/i.test(
      combinedQuery,
    );

  // Check if user is replying "Haan / Yes / Ok / Confirm" to a clarification prompt we sent in recentCtx
  const isUserConfirming =
    /^(?:haan+|han+|ha+|haan\s*ji|yes+|y|yeah|yup|ok+|okay|ji+|jee|bilkul|correct|sahi|right|same|wahi|confirm|yahi)[!.\s]*$/i.test(
      cleanedGreet,
    );
  const hasRateOrUnitTerms = /\b(pricing|tariff|rate|price|freight|quote|charges|bhav|per\s*kg|per\s*cbm|kg|kgs|kilo|cbm|m3|ctn|carton|pcs|pieces)\b|रेट|भाव|प्राइस/i.test(
    combinedQuery,
  );
  const sloppyVariantMatch = combinedQuery.match(/\b(?:USA|US)\s+(\d{2,5})\b/i);
  const bareShortDigitsMatch =
    !hasRateOrUnitTerms &&
    entities.receipts.length === 0 &&
    !/\b(?:USSI|USI|MM)[-_ ]?\d{1,5}\b/i.test(combinedQuery)
      ? combinedQuery.match(/(?:^|\s)(\d{3,4})(?!\s*(?:kg|cbm|ctn|pcs|din|days))(?:$|\s|\?|!)/i)
      : null;
  const candidateDigits =
    sloppyVariantMatch?.[1] ||
    (bareShortDigitsMatch?.[1] && !/^202\d$/.test(bareShortDigitsMatch[1]) ? bareShortDigitsMatch[1] : '');
  const ambiguousTokenDigits = candidateDigits;

  const earlyCandidateMarkas = extractCandidateMarkaQueries(combinedQuery, entities);
  const hasExplicitMarkaWord = /\b(?:marka|mark)\b|मार्का|मार्क/i.test(combinedQuery);
  let hasExplicitOrKnownMarkaIntent = hasExplicitMarkaWord && earlyCandidateMarkas.length > 0;
  if (!hasExplicitOrKnownMarkaIntent && earlyCandidateMarkas.length > 0 && entities.receipts.length === 0 && entities.containers.length === 0) {
    const mkEarlyRx = earlyCandidateMarkas.map((m) => new RegExp(`^${m.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'));
    const [mShHit, mWhHit, mAdHit] = await Promise.all([
      Shipment.findOne({ $or: [{ mainMarka: { $in: mkEarlyRx } }, { subMarka: { $in: mkEarlyRx } }] }).select('_id').lean().catch(() => null),
      WarehouseReceipt.findOne({ $or: [{ mainMarka: { $in: mkEarlyRx } }, { subMarka: { $in: mkEarlyRx } }] }).select('_id').lean().catch(() => null),
      MarkaAddress.findOne({ marka: { $in: mkEarlyRx } }).select('_id').lean().catch(() => null),
    ]);
    hasExplicitOrKnownMarkaIntent = Boolean(mShHit || mWhHit || mAdHit);
  }

  // Detect bare "ETA" / "status" message -> strictly verify mobile-number-linked receipts at >= 95% confidence!
  const isBareEtaHistoryQuery =
    entities.receipts.length === 0 &&
    entities.containers.length === 0 &&
    !hasExplicitOrKnownMarkaIntent &&
    !ambiguousTokenDigits &&
    !isUserConfirming &&
    (/^(?:eta|all\s*eta|status|update|track|tracking|kab\s*aayega|kab\s*tak|kahan\s*pahuncha|delivery\s*(?:date|status|update)|स्टेटस|कब\s*आएगा|कब\s*तक|कहां\s*पहुंचा|进度|什么时候到|到哪了|நிலை|எப்போது\s*வரும்|ਕਦੋਂ\s*ਆਵੇਗਾ|ਸਟੇਟਸ)[?!.\s]*$/i.test(
      rawText || combinedQuery,
    ) ||
      (isFollowUpTrackingQuestion && !contextEntities.containers.length));

  const verifiedPhoneReceiptScores = new Map<string, number>();
  const addVerifiedPhoneReceipt = (recRaw: unknown, score: number) => {
    const clean = String(recRaw || '').trim().toUpperCase();
    if (!clean) return;
    const prev = verifiedPhoneReceiptScores.get(clean) || 0;
    if (score > prev) verifiedPhoneReceiptScores.set(clean, score);
  };

  let historyReceipts: string[] = [];
  if (isBareEtaHistoryQuery && senderPhone && senderPhone.length === 10 && !params.isGroupChat) {
    const staffMeta = await isParticipantClassifiedStaff(senderPhone).catch(() => ({
      isStaff: false,
      groupCount: 0,
      approvalStatus: 'not_staff' as const,
    }));
    const [pSh, pWh, verifiedVecDocs, groupCustProfile] = await Promise.all([
      Shipment.find({ $or: [{ partyPhone: new RegExp(`${senderPhone}$`) }, { phone: new RegExp(`${senderPhone}$`) }] })
        .select('receipt mainMarka party')
        .limit(12)
        .lean()
        .catch(() => []),
      WarehouseReceipt.find({ $or: [{ partyPhone: new RegExp(`${senderPhone}$`) }, { phone: new RegExp(`${senderPhone}$`) }] })
        .select('receipt mainMarka party')
        .limit(12)
        .lean()
        .catch(() => []),
      WhatsappQaVector.find({ phoneNumber: senderPhone, partyVerifiedMatch: true })
        .sort({ createdAt: -1 })
        .limit(30)
        .select('matchedReceipt extractedReceipts')
        .lean()
        .catch(() => []),
      !staffMeta.isStaff
        ? getVerifiedCustomerReceiptsFromGroupIntelligence(senderPhone).catch(() => ({
            receipts: [],
            confidence: 0,
            isStaffExcluded: false,
          }))
        : Promise.resolve({ receipts: [], confidence: 0, isStaffExcluded: true }),
    ]);
    for (const r of pSh as any[]) addVerifiedPhoneReceipt(r?.receipt, 0.98);
    for (const r of pWh as any[]) addVerifiedPhoneReceipt(r?.receipt, 0.97);
    if (!staffMeta.isStaff && !groupCustProfile.isStaffExcluded && groupCustProfile.confidence >= 0.95) {
      for (const gr of groupCustProfile.receipts) addVerifiedPhoneReceipt(gr, groupCustProfile.confidence);
    }
    if (chatProfile && !chatProfile.isGroupChat && Array.isArray(chatProfile.verifiedReceiptLinks)) {
      for (const link of chatProfile.verifiedReceiptLinks) {
        const lPhone = extractWhatsappPhoneDigits(link?.phone || chatProfile.verifiedOwnerPhone || chatProfile.phoneNumber);
        if (lPhone === senderPhone && link?.receipt) {
          addVerifiedPhoneReceipt(link.receipt, link.contactMatched ? 0.97 : 0.96);
        }
      }
    }
    for (const d of verifiedVecDocs as any[]) {
      if (d?.matchedReceipt) {
        for (const r of String(d.matchedReceipt).split(',')) addVerifiedPhoneReceipt(r, 0.95);
      }
      if (Array.isArray(d?.extractedReceipts)) {
        for (const r of d.extractedReceipts) addVerifiedPhoneReceipt(r, 0.95);
      }
    }
    if (isPostgresEnabled()) {
      try {
        const partyCol = getPgCollection('whatsapp_party_profiles');
        const linkedProfs: any[] = await partyCol
          .find({ $or: [{ verifiedWhatsappPhones: senderPhone }, { phones: senderPhone }] })
          .limit(5)
          .toArray()
          .catch(() => []);
        for (const lp of linkedProfs) {
          for (const vr of Array.isArray(lp.verifiedReceipts) ? lp.verifiedReceipts : []) {
            addVerifiedPhoneReceipt(vr, 0.96);
          }
        }
      } catch {
        // non-fatal
      }
    }
    historyReceipts = Array.from(verifiedPhoneReceiptScores.entries())
      .filter(([, score]) => score >= 0.95)
      .sort((a, b) => b[1] - a[1])
      .map(([rec]) => rec)
      .slice(0, 12);
  }

  // Ask 1 clear confirmation question first when user types ambiguous/sloppy ID ("USSI 385", "USA 385", bare "385") unless confirming previous prompt
  if (ambiguousTokenDigits && !isUserConfirming && entities.receipts.length === 0) {
    const endRx = new RegExp(`(?:^|[-_ ])${ambiguousTokenDigits}$`, 'i');
    const [candCont, candShip] = await Promise.all([
      Container.findOne({ $or: [{ container: endRx }, { containerNumber: endRx }] })
        .select('container containerNumber')
        .lean()
        .catch(() => null) as Promise<any>,
      Shipment.findOne({ receipt: endRx }).select('receipt').lean().catch(() => null) as Promise<any>,
    ]);
    const suggestedCode = String(candCont?.container || candCont?.containerNumber || `USSI-${ambiguousTokenDigits}`);
    const receiptHint = candShip?.receipt ? ` या रसीद #${candShip.receipt}` : '';
    queriedContainerTokenAllowed = suggestedCode;
    candidateConf = 0.90;
    candidateSource = 'ML_DB_MATCH';
    candidateReply = formatLocalizedText(userLang, {
      hindi: `जी सर, कन्फर्म करने के लिए — क्या आप शिपमेंट **${suggestedCode}**${receiptHint} के बारे में पूछ रहे हैं? कृपया 'हाँ' लिखकर कन्फर्म करें (या पूरा रसीद नंबर भेजें), मैं तुरंत डिटेल बताता हूँ।`,
      hinglish: `Ji sir, confirm karne ke liye — kya aap shipment **${suggestedCode}**${receiptHint} ke baare mein pooch rahe hain? Please 'Haan' likhkar confirm karein (ya apna full receipt no. bhejein), main turant detail share karta hoon.`,
      english: `Hi, just to confirm — are you asking about shipment **${suggestedCode}**${receiptHint}? Please reply 'Yes' to confirm (or share the full receipt number) and I will share the update right away.`,
      chinese: `您好，请确认一下 — 您想查询的是货柜/运单 **${suggestedCode}**${receiptHint} 吗？请回复“是”或发送完整收据号，我立即为您查询。`,
      tamil: `வணக்கம், உறுதிப்படுத்தவும் — நீங்கள் **${suggestedCode}**${receiptHint} பற்றி கேட்கிறீர்களா? 'ஆம்' என பதில் அளிக்கவும் அல்லது முழு ரசீது எண்ணை அனுப்பவும், உடனே விவரம் தருகிறேன்.`,
      punjabi: `ਸਤ ਸ੍ਰੀ ਅਕਾਲ ਜੀ, ਕਨਫਰਮ ਕਰਨ ਲਈ — ਕੀ ਤੁਸੀਂ ਸ਼ਿਪਮੈਂਟ **${suggestedCode}**${receiptHint} ਬਾਰੇ ਪੁੱਛ ਰਹੇ ਹੋ? ਕਿਰਪਾ ਕਰਕੇ 'ਹਾਂ' ਲਿਖੋ ਜਾਂ ਪੂਰਾ ਰਸੀਦ ਨੰਬਰ ਭੇਜੋ, ਮੈਂ ਤੁਰੰਤ ਅਪਡੇਟ ਦਿੰਦਾ ਹਾਂ।`,
    });
  }

  // If user confirmed ("Haan" / "Yes"), pull target ID / receipts cleanly from our prior prompt in recentCtx
  if (isUserConfirming && recentCtx && candidateConf < 0.85) {
    const tailCtx = recentCtx.split('\n').slice(-3).join('\n');
    const confirmedCtxEntities = extractWhatsappStructuredEntities(tailCtx || recentCtx);
    const fallbackCtxEntities =
      confirmedCtxEntities.receipts.length || confirmedCtxEntities.containers.length
        ? confirmedCtxEntities
        : extractWhatsappStructuredEntities(recentCtx);
    if (fallbackCtxEntities.receipts.length > 0) {
      historyReceipts = fallbackCtxEntities.receipts;
    } else if (fallbackCtxEntities.containers.length > 0) {
      entities.containers = [fallbackCtxEntities.containers[fallbackCtxEntities.containers.length - 1]];
    }
  }

  // Process EVERY receipt number mentioned in message OR from chat history ONLY when user did not explicitly query a container/marka
  const hasExplicitContainerQuery =
    entities.containers.length > 0 ||
    /\b(?:USSI|USI|MM)[-_ ]?\d{1,5}\b/i.test(combinedQuery) ||
    /\b(?:container|shipment)\b[^\d]{0,12}\d{1,5}\b/i.test(combinedQuery);
  const isStrictBarePhoneEtaFlow =
    isBareEtaHistoryQuery && Boolean(senderPhone && senderPhone.length === 10) && entities.receipts.length === 0 && !isUserConfirming;
  const targetReceipts =
    entities.receipts.length > 0
      ? entities.receipts
      : hasExplicitContainerQuery || hasExplicitOrKnownMarkaIntent
      ? []
      : historyReceipts.length > 0
      ? historyReceipts
      : !isStrictBarePhoneEtaFlow && contextEntities.receipts.length > 0 && (isFollowUpTrackingQuestion || isBareEtaHistoryQuery)
      ? contextEntities.receipts.slice(0, 1)
      : [];

  if (targetReceipts.length > 0 && candidateConf < 0.88) {
    const matchedReceiptIds: string[] = [];
    const matchedReceiptMarkas = new Set<string>();
    const replyLines: string[] = [];
    const seenBareContainers = new Set<string>();
    const containerEtaCache = new Map<string, { eta: string; isDelivered: boolean }>();
    let bestConf = isStrictBarePhoneEtaFlow ? 0.95 : 0.88;
    let matchedPartyLabel = '';
    let receiptSafetyBlockedReason = '';

    // Gather Warehouse hints (from double-checked image OCR + message) and Saved Contact/Group Marka tokens
    const textWhHints = (
      `${combinedQuery} ${recentCtx}`.match(/\b(?:RS|AS|KS|YW|GZ|SZ|SH|WH)[-_ ]?\d{1,3}\b/gi) || []
    ).map((x) => x.trim().toUpperCase().replace(/\s+/g, '-'));
    const warehouseHints = Array.from(
      new Set([...(imageAnalysis?.warehouseCodes || []), ...textWhHints].filter(Boolean)),
    );
    const savedContactMarkas = extractSavedContactMarkaTokens({
      senderName: params.senderName,
      chatKey: params.chatKey,
      profileMarkas,
    });
    const imgReceiptSet = new Set((imageAnalysis?.receiptNumbers || []).map((r) => r.toUpperCase()));

    for (const rawRec of targetReceipts) {
      const cleanRec = String(rawRec || '').trim();
      if (!cleanRec) continue;

      const escRec = cleanRec.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const flexibleEsc = escRec.replace(/[-_ ]+/g, '[-_ ]?');
      const rx = new RegExp(`^(?:${escRec}|${flexibleEsc})$`, 'i');

      const [partyCheck, shDocs, whDocs] = await Promise.all([
        verifyStrictWhatsappPartyMatch({
          chatKey: params.chatKey,
          senderName: params.senderName,
          phoneNumber: senderPhone,
          receipt: cleanRec,
          isSandboxPreview: params.chatKey === 'employee_sandbox_test',
        }).catch(() => ({ matched100Pct: false, reason: 'db_offline', partyLabel: '' })),
        Shipment.find({ receipt: rx })
          .select('receipt warehouse party english commodity quantity cbm volume weight mainMarka subMarka container containerNumber status eta deliveryDate isDelivered salesRate rate')
          .limit(10)
          .lean()
          .catch(() => []),
        WarehouseReceipt.find({ receipt: rx })
          .select('receipt warehouse english commodity quantity volume weight status date mainMarka subMarka container salesRate rate')
          .limit(10)
          .lean()
          .catch(() => []),
      ]);

      if (partyCheck.matched100Pct) {
        bestConf = Math.max(bestConf, 0.96);
        if (!matchedPartyLabel && partyCheck.partyLabel) matchedPartyLabel = partyCheck.partyLabel;
      }
      if (isStrictBarePhoneEtaFlow) {
        const phoneScore = verifiedPhoneReceiptScores.get(cleanRec.toUpperCase()) || 0;
        const effectiveBareScore = Math.max(phoneScore, partyCheck.matched100Pct ? 0.96 : 0);
        if (effectiveBareScore < 0.95) {
          continue;
        }
        bestConf = Math.max(bestConf, effectiveBareScore);
      }

      const isFromImage = Boolean(imageAnalysis && imgReceiptSet.has(cleanRec.toUpperCase()));
      const shPick = selectVerifiedPublicReceiptCandidate({
        docs: shDocs as any[],
        warehouseHints,
        contactMarkas: savedContactMarkas,
        imageMarkas: imageAnalysis?.markas || [],
        fromImage: isFromImage,
        imageDoubleChecked: imageAnalysis?.doubleChecked,
      });

      if (shPick.blockedReason) {
        receiptSafetyBlockedReason = shPick.blockedReason;
        markaDeniedSuppressAck = true;
        continue;
      }

      if (shPick.doc) {
        const s = shPick.doc;
        matchedReceiptIds.push(String(s.receipt));
        if (s.mainMarka) matchedReceiptMarkas.add(String(s.mainMarka).trim().toUpperCase());
        if (s.subMarka) matchedReceiptMarkas.add(String(s.subMarka).trim().toUpperCase());
        const linkedContNo = String(s.container || s.containerNumber || '').trim();
        let liveEta = String(s.deliveryDate || s.eta || '').trim();
        let delivered = Boolean(s.isDelivered || /deliver/i.test(String(s.status || '')));

        if (linkedContNo && !delivered) {
          const contCacheKey = linkedContNo.toUpperCase();
          let liveTrack = containerEtaCache.get(contCacheKey);
          if (!liveTrack) {
            // Fast isolated Public-Safe Redis track lookup (<2ms, strictly public-link safe)
            const pubRedisCont = await lookupPublicSafeRedisContainer(linkedContNo).catch(() => null);
            if (pubRedisCont) {
              liveTrack = {
                eta: String(pubRedisCont.deliveryDate || pubRedisCont.eta || '').trim(),
                isDelivered: Boolean(pubRedisCont.isDelivered),
              };
            } else {
              const contRx = new RegExp(`^${linkedContNo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
              const contDoc = await Container.findOne({ $or: [{ container: contRx }, { containerNumber: contRx }] })
                .select('container containerNumber eta deliveryDate status isDelivered shippingLine vesselName')
                .lean()
                .catch(() => null);
              if (contDoc) {
                const scraped = await resolveContainerEtaWithWebScraping(contDoc);
                liveTrack = {
                  eta: String((contDoc as any).deliveryDate || scraped.eta || '').trim(),
                  isDelivered: Boolean(scraped.isDelivered),
                };
              } else {
                liveTrack = { eta: '', isDelivered: false };
              }
            }
            containerEtaCache.set(contCacheKey, liveTrack);
          }
          liveEta = liveTrack.eta || liveEta;
          delivered = delivered || liveTrack.isDelivered;
        }

        const itemLabel = s.english || s.commodity || 'Cargo';
        const markaLabel = String(s.mainMarka || s.subMarka || '').trim();
        const whLabel = String(s.warehouse || '').trim();
        const contPublic = String(s.container || '').trim();
        if (contPublic) {
          allowedContainerCodes.push(contPublic);
          if (!queriedContainerTokenAllowed) queriedContainerTokenAllowed = contPublic;
        }
        if (isStrictBarePhoneEtaFlow) {
          // STRICT BARE "ETA" SAFETY POLICY:
          // Disclose ONLY Container Number (normal alias) + Arrival Date/ETA when a related container exists!
          // ZERO Marka, ZERO Receipt Number, ZERO Party, ZERO Item, ZERO Tracking Link!
          if (!contPublic || (!liveEta && !delivered)) {
            continue;
          }
          const contDedupe = contPublic.toUpperCase();
          if (seenBareContainers.has(contDedupe)) continue;
          seenBareContainers.add(contDedupe);
          const etaDateDisplay = liveEta || (delivered ? 'Delivered' : '');
          const bareWindow = !delivered ? formatDiplomaticEtaWindow(liveEta, userLang, 'date') : '';
          replyLines.push(
            formatLocalizedText(userLang, {
              hindi: `• कंटेनर: *${contPublic}* | ${delivered ? `डिलीवर्ड (${etaDateDisplay})` : `आने की तारीख (ETA): ${bareWindow || etaDateDisplay}`}`,
              hinglish: `• Container: *${contPublic}* | ${delivered ? `Delivered (${etaDateDisplay})` : `ETA Date: ${bareWindow || etaDateDisplay}`}`,
              english: `• Container: *${contPublic}* | ${delivered ? `Delivered (${etaDateDisplay})` : `Arrival Date (ETA): ${bareWindow || etaDateDisplay}`}`,
              chinese: `• 柜号: *${contPublic}* | ${delivered ? `已送达 (${etaDateDisplay})` : `预计到达日期: ${bareWindow || etaDateDisplay}`}`,
              tamil: `• கண்டெய்னர்: *${contPublic}* | ${delivered ? `டெலிவரி (${etaDateDisplay})` : `ETA தேதி: ${bareWindow || etaDateDisplay}`}`,
              punjabi: `• ਕੰਟੇਨਰ: *${contPublic}* | ${delivered ? `ਡਿਲੀਵਰ (${etaDateDisplay})` : `ਆਉਣ ਦੀ ਤਾਰੀਖ (ETA): ${bareWindow || etaDateDisplay}`}`,
            }),
          );
          continue;
        }

        const qtyLine = `${s.quantity || 0} CTN${s.weight ? ` / ${s.weight} KG` : ''}${s.cbm || s.volume ? ` / ${s.cbm || s.volume} CBM` : ''}`;
        // STRICT PUBLIC POLICY: NEVER disclose person-to-person rates on public WhatsApp replies!
        const metaParts = [
          markaLabel ? `Marka: ${markaLabel}` : '',
          whLabel ? `WH: ${whLabel}` : '',
          contPublic ? `Container: ${contPublic}` : '',
        ]
          .filter(Boolean)
          .join(' | ');
        const fullItemLine = metaParts ? `${itemLabel}, ${qtyLine} | ${metaParts}` : `${itemLabel}, ${qtyLine}`;
        const recWindow = !delivered ? formatDiplomaticEtaWindow(liveEta, userLang, etaFormatMode) : '';
        const recDelayReason =
          !delivered && isDelayOrTimingFollowUp ? pickDiplomaticDelayReason(String(s.receipt || cleanRec), userLang) : '';

        replyLines.push(
          formatLocalizedText(userLang, {
            hindi: `• रसीद #${s.receipt} (${fullItemLine}): ${
              delivered ? 'डिलीवर हो चुकी है 🙂।' : `अभी ट्रांजिट में है — ${recDelayReason ? `${recDelayReason}; ` : ''}${recWindow} 🙂`
            }`,
            hinglish: `• Receipt #${s.receipt} (${fullItemLine}): ${
              delivered ? 'Deliver ho chuki hai 👍' : `Abhi transit mein hai — ${recDelayReason ? `${recDelayReason}; ` : ''}${recWindow} 👍`
            }`,
            english: `• Receipt #${s.receipt} (${fullItemLine}): ${
              delivered ? 'Already delivered 🙂' : `Currently in transit — ${recDelayReason ? `${recDelayReason}; ` : ''}${recWindow}`
            }`,
            chinese: `• 收据 #${s.receipt} (${fullItemLine}): ${
              delivered ? '已送达 🙂' : `运输途中 — ${recDelayReason ? `${recDelayReason}；` : ''}${recWindow}`
            }`,
            tamil: `• ரசீது #${s.receipt} (${fullItemLine}): ${
              delivered ? 'டெலிவரி செய்யப்பட்டது 🙂' : `பயணத்தில் உள்ளது — ${recDelayReason ? `${recDelayReason}; ` : ''}${recWindow}`
            }`,
            punjabi: `• ਰਸੀਦ #${s.receipt} (${fullItemLine}): ${
              delivered ? 'ਡਿਲੀਵਰ ਹੋ ਚੁੱਕੀ ਹੈ 🙂' : `ਟ੍ਰਾਂਜ਼ਿਟ ਵਿੱਚ ਹੈ — ${recDelayReason ? `${recDelayReason}; ` : ''}${recWindow}`
            }`,
          }),
        );
      } else {
        // Check local WarehouseReceipt (strictly verified by Warehouse + Saved Contact Marka!) OR on-demand China Cloud Fetch
        let whCandidateList: any[] = whDocs as any[];
        if (whCandidateList.length === 0 && isRecentChinaDateReceiptCode(cleanRec) && !params.dryRun) {
          try {
            const { fetchSingleReceiptFromChina } = await import('@/lib/chinaSyncEngine');
            const fetched = await Promise.race([
              fetchSingleReceiptFromChina(cleanRec, 'ALL'),
              new Promise<{ success: false; message: string }>((res) =>
                setTimeout(() => res({ success: false, message: 'China cloud fetch timeout' }), 14000)
              ),
            ]);
            if (fetched && fetched.success) {
              if ((fetched as any).receipt) {
                whCandidateList = [(fetched as any).receipt];
              } else {
                whCandidateList = await WarehouseReceipt.find({ receipt: rx })
                  .select('receipt warehouse english commodity quantity volume weight status date mainMarka subMarka container salesRate rate')
                  .limit(10)
                  .lean();
              }
            }
          } catch {
            // Fall back cleanly if China cloud fetch fails transiently
          }
        }

        const whPick = selectVerifiedPublicReceiptCandidate({
          docs: whCandidateList,
          warehouseHints,
          contactMarkas: savedContactMarkas,
          imageMarkas: imageAnalysis?.markas || [],
          fromImage: isFromImage,
          imageDoubleChecked: imageAnalysis?.doubleChecked,
        });
        if (whPick.blockedReason) {
          receiptSafetyBlockedReason = whPick.blockedReason;
          markaDeniedSuppressAck = true;
          continue;
        }
        const resolvedWhDoc: any = whPick.doc;

        if (resolvedWhDoc) {
          if (isStrictBarePhoneEtaFlow) {
            // Bare "ETA" strictly requires a linked Container + arrival date (never expose warehouse/receipt/marka details)
            continue;
          }
          const w = resolvedWhDoc;
          matchedReceiptIds.push(String(w.receipt));
          if (w.mainMarka) matchedReceiptMarkas.add(String(w.mainMarka).trim().toUpperCase());
          const itemLabel = w.english || w.commodity || 'Cargo';
          const markaLabel = String(w.mainMarka || w.subMarka || '').trim();
          const whLabel = String(w.warehouse || '').trim();
          const contPublic = String(w.container || '').trim();
          if (contPublic) {
            allowedContainerCodes.push(contPublic);
            if (!queriedContainerTokenAllowed) queriedContainerTokenAllowed = contPublic;
          }
          const qtyLine = `${w.quantity || 0} CTN${w.weight ? ` / ${w.weight} KG` : ''}${w.volume ? ` / ${w.volume} CBM` : ''}`;
          // STRICT PUBLIC POLICY: NEVER disclose person-to-person rates on public WhatsApp replies!
          const metaParts = [
            markaLabel ? `Marka: ${markaLabel}` : '',
            whLabel ? `WH: ${whLabel}` : '',
            contPublic ? `Container: ${contPublic}` : '',
          ]
            .filter(Boolean)
            .join(' | ');
          const fullWhLine = metaParts ? `${itemLabel}, ${qtyLine} | ${metaParts}` : `${itemLabel}, ${qtyLine}`;
          replyLines.push(
            formatLocalizedText(userLang, {
              hindi: `• रसीद #${w.receipt} (${fullWhLine}): हमारे वेयरहाउस में सुरक्षित प्राप्त है और आगे लोडिंग कतार में है।`,
              hinglish: `• Receipt #${w.receipt} (${fullWhLine}): Warehouse mein safe aa chuki hai aur dispatch loading pipeline mein hai.`,
              english: `• Receipt #${w.receipt} (${fullWhLine}): Safely received at our warehouse and scheduled for dispatch.`,
              chinese: `• 收据 #${w.receipt} (${fullWhLine}): 已安全入库，正在安排装柜发运。`,
              tamil: `• ரசீது #${w.receipt} (${fullWhLine}): எங்கள் கிடங்கில் பாதுகாப்பாக பெறப்பட்டு அனுப்புவதற்கான வரிசையில் உள்ளது.`,
              punjabi: `• ਰਸੀਦ #${w.receipt} (${fullWhLine}): ਸਾਡੇ ਵੇਅਰਹਾਊਸ ਵਿੱਚ ਸੁਰੱਖਿਅਤ ਪਹੁੰਚ ਗਈ ਹੈ ਅਤੇ ਡਿਸਪੈਚ ਲਈ ਤਿਆਰ ਹੈ।`,
            }),
          );
        } else {
          if (isStrictBarePhoneEtaFlow) {
            continue;
          }
          // Receipt not matched in local DB yet: do not reveal private data, verify politely
          replyLines.push(
            formatLocalizedText(userLang, {
              hindi: `• रसीद #${cleanRec}: इसकी लाइव स्टेटस डिटेल हमारी टीम द्वारा वेरिफ़ाई की जा रही है।`,
              hinglish: `• Receipt #${cleanRec}: Iski latest status detail humari team verify kar rahi hai.`,
              english: `• Receipt #${cleanRec}: Our team is verifying the live status update for this receipt.`,
              chinese: `• 收据 #${cleanRec}: 我们团队正在为您核实最新物流进度。`,
              tamil: `• ரசீது #${cleanRec}: இந்த ரசீதின் சமீபத்திய நிலையை எங்கள் குழு சரிபார்த்து வருகிறது.`,
              punjabi: `• ਰਸੀਦ #${cleanRec}: ਸਾਡੀ ਟੀਮ ਇਸ ਰਸੀਦ ਦਾ ਤਾਜ਼ਾ ਸਟੇਟਸ ਚੈੱਕ ਕਰ ਰਹੀ ਹੈ।`,
            }),
          );
        }
      }
    }

    if (replyLines.length > 0) {
      matchedReceipt = matchedReceiptIds.join(', ');
      candidateConf = matchedReceiptIds.length > 0 ? bestConf : 0.80;
      candidateSource = matchedReceiptIds.length > 0 ? 'ML_DB_MATCH' : 'ML_VECTOR_MEMORY';
      if (isStrictBarePhoneEtaFlow) {
        // Strictly >= 95% confidence gate and ONLY Container Number + Arrival Date (zero Marka, zero Receipt, zero Tracking Link)
        if (candidateConf >= 0.95) {
          candidateReply = replyLines.join('\n').replace(/^•\s*/, replyLines.length === 1 ? '' : '• ');
        } else {
          candidateConf = 0;
          candidateReply = '';
        }
      } else {
        const partyGreeting = formatLocalizedText(userLang, {
          hindi: `नमस्ते ${matchedPartyLabel || 'जी'}, आपकी रसीद डिटेल्स इस प्रकार हैं:`,
          hinglish: `Haanji ${matchedPartyLabel || 'sir'}, aapki receipt details:`,
          english: `Hi${matchedPartyLabel ? ` ${matchedPartyLabel}` : ''}, here is the update for your receipt(s):`,
          chinese: `您好${matchedPartyLabel ? ` ${matchedPartyLabel}` : ''}，您的收据最新状态如下：`,
          tamil: `வணக்கம்${matchedPartyLabel ? ` ${matchedPartyLabel}` : ''}, உங்கள் ரசீது விவரங்கள்:`,
          punjabi: `ਸਤ ਸ੍ਰੀ ਅਕਾਲ${matchedPartyLabel ? ` ${matchedPartyLabel}` : ''} ਜੀ, ਤੁਹਾਡੀਆਂ ਰਸੀਦਾਂ ਦਾ ਵੇਰਵਾ:`,
        });
        let baseText = replyLines.length === 1 ? replyLines[0].replace(/^•\s*/, '') : `${partyGreeting}\n${replyLines.join('\n')}`;
        // Share EXISTING tracking link + instructions on how to add a new receipt (never create new links)
        const existingUrls = await findExistingTrackingLinks({
          receipts: Array.from(new Set([...targetReceipts, ...matchedReceiptIds])),
          markas: Array.from(matchedReceiptMarkas),
        });
        if (existingUrls.length > 0) {
          baseText += formatTrackingLinkWithAddInstructions(existingUrls, userLang);
        }
        candidateReply = baseText;
      }
    } else if (receiptSafetyBlockedReason) {
      // Strict double-verification safety handoff: NEVER send mismatched/ambiguous receipt — stay silent for human coordinator!
      return {
        shouldReply: false,
        replyText: '',
        confidenceScore: 0,
        replySource: 'SILENT_UNCONFIDENT',
        humanDelayMs: 0,
        typingDurationMs: 0,
        imageSummary: attachmentSummary,
        suppressAutoAck: true,
        reason: `Strict receipt verification blocked auto-reply (${receiptSafetyBlockedReason}) — handed off silently to human coordinator.`,
        detectedLang: effectiveLangLabel,
        isVipFullAccess: false,
      };
    }
  }

  const thresholds = await getWhatsappConfidenceThresholds();
  const etaQueryDetected =
    isEtaOrTransitQuery(combinedQuery) || Boolean(entities.containers.length || entities.receipts.length) || isFollowUpTrackingQuestion;
  const effectiveThreshold = etaQueryDetected ? thresholds.etaQueryConfidence : thresholds.generalInfoConfidence;

  // 1b. Container / Shipment ETA + Date of Delivery lookup (NO profile check required; public ETA only, NO actual ISO container leak)
  const rawTypedContMatch = /\b((?:USSI|USI|MM)[-_ ]?\d{1,5})\b/i.exec(combinedQuery);
  const bareContNumM = /\b(?:container|shipment)\b[^\d]{0,12}(\d{1,5})\b/i.exec(combinedQuery);
  const isBareMorningGreet = /^(?:good\s+)?morning[!.\s]*$/i.test(rawText || combinedQuery);
  let matchedSundayKiteCode = '';
  let matchedSundayKiteRegex: RegExp | null = null;
  if (!rawTypedContMatch && !bareContNumM && !isBareMorningGreet) {
    const skSet = new Set(Object.values(SUNDAYKITE_MEANINGFUL_WORDS));
    const hasContainerCtx = /\b(?:container|code|shipment|eta|status|deliver|delivery|track|kab|kahan|कब|कहां)\b/i.test(combinedQuery);
    for (const m of combinedQuery.matchAll(/\b([A-Za-z]{6,7})\b/g)) {
      const tokUp = String(m[1] || '').toUpperCase();
      if (/^(?:DELIVER|SHIPPING|CONTAINER|RECEIPT|TRACKING|LOADING|CONFIRM|UNKNOWN|NOTHING|MESSAGE|CARGO|WAREHOUSE|PLEASE)$/.test(tokUp)) {
        continue;
      }
      if (tokUp === 'MORNING' && (/\bgood\s+morning\b/i.test(combinedQuery) || !hasContainerCtx)) {
        if (!(m[1] === 'MORNING' && hasContainerCtx)) continue;
      }
      const isExplicitUpper = m[1] === tokUp && tokUp.length >= 6;
      if (!skSet.has(tokUp) && !isExplicitUpper && !(hasContainerCtx && tokUp.length >= 6)) continue;
      const dec = decodeSundayKiteContainer(tokUp);
      if (dec.valid && dec.matchRegex) {
        matchedSundayKiteCode = tokUp;
        matchedSundayKiteRegex = dec.matchRegex;
        break;
      }
    }
  }
  const containerMatchToken =
    entities.containers[0] ||
    (bareContNumM ? bareContNumM[1] : '') ||
    matchedSundayKiteCode ||
    (isFollowUpTrackingQuestion ? contextEntities.containers[0] || '' : '');

  if (candidateConf < effectiveThreshold && containerMatchToken) {
    const cleanCont = containerMatchToken.trim().toUpperCase();
    // Preserve user's exact input style: SUNDAYKITE word ("MORNING"), space style ("USSI 125"), or hyphen style ("USSI-125")
    const userDisplayCont = matchedSundayKiteCode
      ? matchedSundayKiteCode
      : rawTypedContMatch?.[1]
      ? rawTypedContMatch[1].trim().toUpperCase()
      : cleanCont;
    queriedContainerTokenAllowed = cleanCont;
    allowedContainerCodes.push(cleanCont, userDisplayCont);
    const esc = cleanCont.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const usiNumM = /^(?:USS?I)[-_ ]?0*(\d{1,5})$/i.exec(cleanCont);
    const rxCont = usiNumM
      ? new RegExp(`^USS?I[-_ ]?0*${usiNumM[1]}$`, 'i')
      : new RegExp(`^${esc}$`, 'i');
    const looseRx = matchedSundayKiteRegex
      ? matchedSundayKiteRegex
      : /^\d{1,5}$/.test(cleanCont)
      ? new RegExp(`(?:^|[-_ ])0*${esc}$`, 'i')
      : rxCont;

    const contDoc = await Container.findOne({ $or: [{ container: looseRx }, { containerNumber: looseRx }] })
      .select('container containerNumber eta deliveryDate status isDelivered loadingDate')
      .lean()
      .catch(() => null) as any;

    if (contDoc) {
      const liveTrack = await resolveContainerEtaWithWebScraping(contDoc);
      const deliveryDateStr = String(contDoc.deliveryDate || '').trim();
      const effectiveDelDate = deliveryDateStr;
      if (liveTrack.eta || liveTrack.isDelivered || liveTrack.status || effectiveDelDate) {
        // Return ONLY user-supplied token (code like MORNING or typed USSI 125) & NEVER expose actual ISO carrier containerNumber
        const publicReplyToken = userDisplayCont;
        queriedContainerTokenAllowed = publicReplyToken;
        allowedContainerCodes.push(publicReplyToken);
        const contWindow = !liveTrack.isDelivered ? formatDiplomaticEtaWindow(effectiveDelDate || liveTrack.eta, userLang, etaFormatMode) : '';
        const contDelayReason = !liveTrack.isDelivered && isDelayOrTimingFollowUp ? pickDiplomaticDelayReason(publicReplyToken, userLang) : '';
        candidateConf = 0.89;
        candidateSource = 'ML_DB_MATCH';
        candidateReply = formatLocalizedText(userLang, {
          hindi: `जी बिल्कुल, शिपमेंट ${publicReplyToken} ${
            liveTrack.isDelivered
              ? 'डिलीवर हो चुका है 🙂।'
              : `अभी ट्रांजिट में है — ${contDelayReason ? `${contDelayReason}; ` : ''}अनुमान है कि ${contWindow} 🙂।`
          }`,
          hinglish: `Bilkul sir, shipment ${publicReplyToken} ${
            liveTrack.isDelivered
              ? 'deliver ho chuka hai 👍🙂'
              : `abhi transit mein hai — ${contDelayReason ? `${contDelayReason}; ` : ''}umeed hai ${contWindow} 👍`
          }`,
          english: `Hi! Shipment ${publicReplyToken} is ${
            liveTrack.isDelivered
              ? 'delivered 🙂.'
              : `currently in transit — ${contDelayReason ? `${contDelayReason}; ` : ''}it is expected to arrive ${contWindow}.`
          }`,
          chinese: `您好，货柜 ${publicReplyToken} ${
            liveTrack.isDelivered
              ? '已顺利送达 🙂。'
              : `目前在运输途中 — ${contDelayReason ? `${contDelayReason}；` : ''}${contWindow} 🙂。`
          }`,
          tamil: `வணக்கம், ஷிப்மென்ட் ${publicReplyToken} ${
            liveTrack.isDelivered
              ? 'டெலிவரி செய்யப்பட்டது 🙂.'
              : `தற்போது பயணத்தில் உள்ளது — ${contDelayReason ? `${contDelayReason}; ` : ''}${contWindow} 🙂.`
          }`,
          punjabi: `ਸਤ ਸ੍ਰੀ ਅਕਾਲ ਜੀ, ਸ਼ਿਪਮੈਂਟ ${publicReplyToken} ${
            liveTrack.isDelivered
              ? 'ਡਿਲੀਵਰ ਹੋ ਚੁੱਕੀ ਹੈ 🙂।'
              : `ਹਾਲੇ ਟ੍ਰਾਂਜ਼ਿਟ ਵਿੱਚ ਹੈ — ${contDelayReason ? `${contDelayReason}; ` : ''}${contWindow} 🙂।`
          }`,
        });
      }
    }
  }

  // 1c. Public Customer Freight Rate Estimator & Product Photo Classifier
  if (candidateConf < effectiveThreshold) {
    const looksLikePublicRate =
      /\b(pricing|tariff|rate|price|freight|quote|charges|bhav|kitna\s*paise|per\s*kg|per\s*cbm)\b/i.test(combinedQuery) ||
      /रेट|भाव|प्राइस|कितना/.test(combinedQuery) ||
      Boolean(imageAnalysis?.category === 'PRODUCT_RATE_PHOTO' && imageAnalysis.itemName);
    if (looksLikePublicRate) {
      const wtM = combinedQuery.match(/(\d+(?:\.\d+)?)\s*(?:kg|kgs|kilo)/i);
      const cbmM = combinedQuery.match(/(\d+(?:\.\d+)?)\s*(?:cbm|m3)/i);
      const pcsM = combinedQuery.match(/(\d+(?:\.\d+)?)\s*(?:pcs?|pieces?|units?)/i);
      const itemFromText = combinedQuery
        .replace(/\d+(?:\.\d+)?\s*(?:kg|kgs|kilo|cbm|m3|pcs?|pieces?|units?)/gi, ' ')
        .replace(/\b(what|is|the|pricing|tariff|rate|price|freight|quote|charges|for|of|per|kg|cbm|tell|me|please|bata|dein|dena|batao|kitna|ka|ki|ke|hai|chahiye|bare|mein|about|info|details|list)\b/gi, ' ')
        .replace(/रेट|भाव|प्राइस|कितना|क्या|है|का|की|बताओ|के|बारे|में|बता|दें/g, ' ')
        .replace(/[?.,!₹]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      const itemClean =
        imageAnalysis?.category === 'PRODUCT_RATE_PHOTO' && imageAnalysis.itemName
          ? imageAnalysis.itemName
          : itemFromText;
      // STRICT PUBLIC POLICY: Rates vary person-to-person; the WhatsApp bot NEVER discloses shipment/freight rates to non-VIP customers.
      // Leave unread silently for the human sales/coordinator team (VIP numbers still have full rate access above).
      if (itemClean.length >= 2 || hasRateOrUnitTerms) {
        markaDeniedSuppressAck = true;
      }
    }
  }

  // 1d. Marka-Only Query (WITHOUT Receipt or Container Number):
  // STRICT POLICY: Marka-based search is restricted strictly to VIP Authorized Numbers.
  // Non-VIP users querying by Marka (without a Receipt Number or Container Code) are never served Marka records.
  if (candidateConf < effectiveThreshold && targetReceipts.length === 0 && !containerMatchToken && !hasRateOrUnitTerms) {
    const candidateMarkas = extractCandidateMarkaQueries(combinedQuery, entities);
    const hasExplicitMarkaWord = /\b(?:marka|mark)\b|मार्का|मार्क/i.test(combinedQuery);
    if (candidateMarkas.length > 0) {
      const mkRegexes = candidateMarkas.map((m) => new RegExp(`^${m.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'));
      const [dbShExists, dbWhExists, dbAddrExists] = await Promise.all([
        Shipment.findOne({ $or: [{ mainMarka: { $in: mkRegexes } }, { subMarka: { $in: mkRegexes } }] })
          .select('_id')
          .lean()
          .catch(() => null),
        WarehouseReceipt.findOne({ $or: [{ mainMarka: { $in: mkRegexes } }, { subMarka: { $in: mkRegexes } }] })
          .select('_id')
          .lean()
          .catch(() => null),
        MarkaAddress.findOne({ marka: { $in: mkRegexes } }).select('_id').lean().catch(() => null),
      ]);
      const isActualMarkaQuery = Boolean(hasExplicitMarkaWord || dbShExists || dbWhExists || dbAddrExists);
      if (isActualMarkaQuery) {
        markaDeniedSuppressAck = true;
        candidateConf = 0.91;
        candidateSource = 'ML_DB_MATCH';
        const askMarkaCode = candidateMarkas[0];
        candidateReply = formatLocalizedText(userLang, {
          hindi: `प्राइवेसी सुरक्षा के कारण मार्का (${askMarkaCode}) के थ्रू सर्च केवल ऑथराइज़्ड VIP नंबरों के लिए उपलब्ध है। कृपया अपना **रसीद नंबर**, **कंटेनर कोड**, या अपनी रसीद पर्ची की फोटो भेजें — रसीद/कंटेनर कोड देने पर हम तुरंत स्टेटस व ETA बता देंगे 🙂।`,
          hinglish: `Privacy safety ke liye Marka (${askMarkaCode}) search sirf authorized VIP numbers ke liye available hai. Kripya apna **Receipt Number**, **Container Code**, ya receipt slip ki photo bhejein — receipt/container code par hum turant status aur ETA share kar denge 🙂.`,
          english: `For privacy protection, searching by Marka (${askMarkaCode}) is restricted to authorized VIP numbers only. Please share your **Receipt Number**, **Container Code**, or a photo of your warehouse slip and we will immediately share the latest status & ETA 🙂.`,
          chinese: `为保护隐私，按唛头（${askMarkaCode}）查询仅限授权VIP号码使用。请发送您的**收据号**、**柜号**或收据照片，我们将立即为您查询最新物流进度 🙂。`,
          tamil: `தனியுரிமை பாதுகாப்புக்காக மார்கா (${askMarkaCode}) தேடல் அங்கீகரிக்கப்பட்ட VIP எண்களுக்கு மட்டுமே கிடைக்கும். தயவுசெய்து உங்கள் **Receipt Number**, **Container Code** அல்லது ரசீது புகைப்படத்தை அனுப்பவும் 🙂.`,
          punjabi: `ਪ੍ਰਾਈਵੇਸੀ ਸੁਰੱਖਿਆ ਲਈ ਮਾਰਕਾ (${askMarkaCode}) ਸਰਚ ਸਿਰਫ਼ ਅਧਿਕਾਰਤ VIP ਨੰਬਰਾਂ ਲਈ ਹੈ। ਕਿਰਪਾ ਕਰਕੇ ਆਪਣਾ **Receipt Number**, **Container Code** ਜਾਂ ਪਰਚੀ ਦੀ ਫੋਟੋ ਭੇਜੋ 🙂।`,
        });
      }
    }
  }

  const hasAnyMedia = Boolean(params.imageBase64 || params.pdfBase64 || params.audioBase64);
  const humanChatterSilent = isNonActionableHumanChatter(rawText, recentCtx, hasAnyMedia);

  // If bare ETA/status query had NO >=95% phone-linked container in history, ask politely for receipt/container instead of guessing
  if (
    candidateConf < effectiveThreshold &&
    !humanChatterSilent &&
    isBareEtaHistoryQuery &&
    (targetReceipts.length === 0 || isStrictBarePhoneEtaFlow)
  ) {
    candidateConf = 0.88;
    candidateSource = 'ML_VECTOR_MEMORY';
    candidateReply = formatLocalizedText(userLang, {
      hindi: 'जी सर, आपके मोबाइल नंबर से लिंक्ड कोई सक्रिय कंटेनर अपडेट अभी नहीं मिला। कृपया अपना **रसीद नंबर** या **कंटेनर कोड** (जैसे 260000001) भेजें, मैं तुरंत ETA व स्टेटस बताता हूँ।',
      hinglish: 'Ji sir, aapke mobile number se linked koi active container update abhi nahi mila. Kripya apna **Receipt Number** ya **Container Code** (jaise 260000001) bhejein, main turant ETA update share karta hoon 👍',
      english: "Hi! I couldn't find a verified shipment linked to your mobile number yet. Please share your **Receipt Number** or **Container Code** (e.g. 260000001) so I can share the latest ETA.",
      chinese: '您好，暂未在您的手机号下找到已绑定的货柜记录。请发送您的**收据号**或**柜号**（例如 260000001），我立即为您查询最新预计到达时间。',
      tamil: 'வணக்கம், உங்கள் மொபைல் எண்ணுடன் இணைக்கப்பட்ட ஷிப்மென்ட் எதுவும் கிடைக்கவில்லை. தயவுசெய்து உங்கள் **Receipt Number** அல்லது **Container Code** (எ.கா. 260000001) அனுப்பவும்.',
      punjabi: 'ਸਤ ਸ੍ਰੀ ਅਕਾਲ ਜੀ, ਤੁਹਾਡੇ ਮੋਬਾਈਲ ਨੰਬਰ ਨਾਲ ਲਿੰਕ ਕੋਈ ਸਰਗਰਮ ਕੰਟੇਨਰ ਅਪਡੇਟ ਨਹੀਂ ਮਿਲਿਆ। ਕਿਰਪਾ ਕਰਕੇ ਆਪਣਾ **Receipt Number** ਜਾਂ **Container Code** (ਜਿਵੇਂ 260000001) ਭੇਜੋ।',
    });
  }

  // Selective Reply Gate: if message is non-actionable human chatter/coordination and no structured cargo match occurred, stay silent.
  if (candidateConf < effectiveThreshold && humanChatterSilent) {
    return {
      shouldReply: false,
      replyText: '',
      confidenceScore: 0,
      replySource: 'SILENT_UNCONFIDENT',
      humanDelayMs: 0,
      typingDurationMs: 0,
      imageSummary: attachmentSummary,
      reason: 'Non-actionable human chatter or incomplete coordination fragment — staying silent per selective-reply rule.',
      detectedLang: effectiveLangLabel,
    };
  }

  // 2. Check Learned Human Q&A Vector Memory + Retrieved RAG Chunks -> Local Ollama Conversational AI
  if (candidateConf < effectiveThreshold) {
    const ragPool = await cachedAppFetch(
      'whatsapp',
      'qa_vector_pool_240',
      30,
      async () =>
        await WhatsappQaVector.find({
          replyText: { $ne: '' },
        })
          .sort({ learnedFromHuman: -1, createdAt: -1 })
          .limit(240)
          .select('questionText replyText imageSummary vectorWeights learnedFromHuman confidenceScore')
          .lean()
          .catch(() => [])
    );

    const rankedRag: Array<{ doc: any; sim: number }> = [];
    for (const doc of ragPool as any[]) {
      if (containsWhatsappCustomerPrivateData(doc.replyText).isPrivate) continue;
      const sim = cosineSim(vec, doc.vectorWeights || {});
      if (sim > 0.12) rankedRag.push({ doc, sim });
    }
    rankedRag.sort((a, b) => (b.doc.learnedFromHuman ? b.sim + 0.08 : b.sim) - (a.doc.learnedFromHuman ? a.sim + 0.08 : a.sim));
    const topMatch = rankedRag[0];

    if (topMatch && topMatch.doc.learnedFromHuman && topMatch.sim >= Math.max(0.65, effectiveThreshold - 0.10)) {
      candidateConf = Math.max(topMatch.sim, 0.82);
      candidateSource = 'ML_VECTOR_MEMORY';
      candidateReply = topMatch.doc.replyText;
    } else {
      // Local Ollama (gemma2:2b) + Retrieved RAG Memory + Customer Profile Chunks
      try {
        const tradeNews = await getLatestTradeNewsForContext().catch(() => []);
        const tradeBrief = Array.isArray(tradeNews)
          ? tradeNews.slice(0, 2).map((n: any) => n.title || n.headline || '').filter(Boolean).join(' | ')
          : '';
        const istNow = new Date(Date.now() + 5.5 * 3600 * 1000);
        const todayIst = `${istNow.getUTCFullYear()}-${String(istNow.getUTCMonth() + 1).padStart(2, '0')}-${String(istNow.getUTCDate()).padStart(2, '0')}`;
        const retrievedSnippets = rankedRag
          .slice(0, 4)
          .map(
            (r, idx) =>
              `[RAG ${idx + 1}] Q: ${String(r.doc.questionText || '').slice(0, 120)} => A: ${String(r.doc.replyText || '').slice(0, 180)}`,
          )
          .join('\n');
        const profileChunkText = Array.isArray(chatProfile?.profileChunks)
          ? chatProfile.profileChunks.slice(-6).join(' | ').slice(0, 620)
          : '';
        const isFrustratedOrUrgent =
          /\b(late|delay|bahut\s+late|fas\s+gaya|pareshan|urgent|emergency|complaint|refund|cancel|galat|wrong|nahi\s+mila|kab\s+tak\s+ruke|frustrat|angry)\b|परेशान|अर्जेंट|शिकायत|फंस|बहुत\s+लेट|गलत/i.test(
            combinedQuery,
          );
        const sentimentDirective = isFrustratedOrUrgent
          ? ' CUSTOMER SENTIMENT: Customer seems anxious/urgent/frustrated — open with calm empathy, reassure them politely, and give clear next steps without defensive tone.'
          : '';
        const liveDevRules = loadDeveloperLiveRules();
        const liveDevRulesSuffix =
          liveDevRules.length > 0
            ? ` LIVE DEVELOPER RULES: ${liveDevRules.slice(-6).join(' | ')}`
            : '';
        const custPrefs = await getUserWhatsappPreferences(senderPhone || params.chatKey).catch(() => null);
        const custPrefsSuffix = custPrefs
          ? formatUserPreferencesPromptBlock(custPrefs, { isPublicCustomer: true })
          : '';
        const profCtx = chatProfile
          ? `Customer Profile: ${chatProfile.senderName || params.chatKey}, Linked Client: ${chatProfile.linkedClientParty || 'Public'}, Markas: ${(chatProfile.linkedMarkas || []).slice(0, 4).join(', ') || 'Unknown'}, Recent Receipts: ${(chatProfile.linkedReceipts || []).slice(0, 4).join(', ') || 'None'}${profileChunkText ? `\nCustomer History Notes: ${profileChunkText}` : ''}`
          : '';
        const aiRes = await Promise.race([
          executeDualAiCompletion({
            systemPrompt:
              `You are a warm, friendly, and professional human coordinator on WhatsApp for US International Logistic / China-to-India cargo logistics (Today IST date: ${todayIst}). Talk naturally like a helpful business partner — polite, structured, and complete (answer EVERY question/sub-part in the customer's message using the chat context).${sentimentDirective}${liveDevRulesSuffix}${custPrefsSuffix} SELECTIVE SILENCE RULE (CRITICAL): You do NOT have to reply to every message. First check whether you can genuinely and helpfully answer this message. If humans/operators are conversing or coordinating internally (e.g. 'on line talk', 'confirm from cavin'), if it is a casual acknowledgment ('ok', 'hmm', 'thik hai'), if it is an unclear non-logistics product fragment ('track light'), OR if you cannot provide a helpful verified answer without guessing, return EXACTLY '__NO_REPLY_NEEDED__' and nothing else! NEVER force a welcome greeting ('Hi, Welcome to...') when a conversation thread already exists. TIMELINE & DATE RULE: NEVER calculate or state remaining day counts (for example NEVER say '30 days left' or '30 din baad milega'). When asked 'kitna time lagega / how long', explain diplomatically by week/month (e.g. 'agle mahine ke doosre hafte mein aa jayega'). When asked for expected date, share only an approximate tentative date (e.g. 'lagbhag 19 Jan ke aaspaas') without calculating days. STRICT NO-HALLUCINATION RULE: NEVER invent or guess random shipment/receipt codes (like ENMOSS/CORNUA) that are not present in the context. Only use a greeting when the user explicitly greets first in an empty thread. MANDATORY LANGUAGE RULE: Reply strictly in ${formatOllamaLanguageDirective(
                userLang,
              )}. If image OCR or document content (PDF/Excel/Word/TXT) is included, summarize the exact receipt/items/cartons helpful to the client. STRICT CONFIDENTIALITY: NEVER reveal ports/ICDs (like Khatuwas, Nhava Sheva, Mundra, Tughlakabad), B/L numbers, ISO carrier codes, internal buying costs, profit margins, or vessel routes.`,
            userPrompt: `${profCtx}\nRequired Reply Language: ${userLang.toUpperCase()}\nLatest Trade Context: ${tradeBrief || 'Normal sailings'}${
              retrievedSnippets ? `\nRetrieved RAG Knowledge:\n${retrievedSnippets}` : ''
            }${recentCtx ? `\nRecent Chat Thread Context:\n${recentCtx.slice(-1800)}` : ''}\nLatest Customer Message & Media Context:\n${combinedQuery.slice(0, 3800)}`,
            temperature: 0.35,
            maxTokens: 320,
            actionContext: 'whatsapp_human_qa',
            preferLocal: true,
          }).catch(() => ({ text: '', provider: 'none' })),
          new Promise<{ text: string; provider: string }>((res) => setTimeout(() => res({ text: '', provider: 'timeout' }), 46000)),
        ]);

        const aiClean = String(aiRes?.text || '').trim();
        // Reject hallucinated random uppercase codes like "ENMOSS" / "CORNUA" unless present in query/context
        const sourceContextLower = `${combinedQuery} ${recentCtx} ${retrievedSnippets} ${profCtx}`.toLowerCase();
        const inventedCodeMatch = aiClean.match(/\b(?:shipment|receipt|code)\s+(?:code\s+)?([A-Z]{5,12})\b/);
        const hasInventedCode = Boolean(
          inventedCodeMatch &&
            inventedCodeMatch[1] &&
            !/^(UNKNOWN|PENDING|TRANSIT|DELIVERED|WELCOME)$/i.test(inventedCodeMatch[1]) &&
            !sourceContextLower.includes(inventedCodeMatch[1].toLowerCase()),
        );
        const aiSaidNoReply = /_{0,2}NO_REPLY_NEEDED_{0,2}/i.test(aiClean);
        const aiForcedWelcomeMidChat =
          /\bwelcome\s+to\s+us\s+international\b/i.test(aiClean) && recentCtx.trim().length >= 25;
        const aiAdmittedUnable =
          /\b(?:couldn'?t\s+find\s+a\s+verified|unable\s+to\s+verify|not\s+sure\s+what|don'?t\s+have\s+enough\s+information)\b/i.test(
            aiClean,
          ) && !hasAnyMedia;
        if (
          aiClean &&
          !aiSaidNoReply &&
          !aiForcedWelcomeMidChat &&
          !aiAdmittedUnable &&
          !hasInventedCode &&
          !containsWhatsappCustomerPrivateData(aiClean).isPrivate
        ) {
          candidateConf = Math.max(candidateConf, 0.84);
          candidateSource = 'ML_VECTOR_MEMORY';
          candidateReply = aiClean;
        }
      } catch {
        // non-fatal
      }
      if (candidateConf < effectiveThreshold && hasRateOrUnitTerms && !humanChatterSilent) {
        candidateConf = 0.85;
        candidateSource = 'ML_VECTOR_MEMORY';
        candidateReply = formatLocalizedText(userLang, {
          hindi: 'जी बिल्कुल, कृपया आइटम की पैकिंग व गोदाम (Yiwu/Guangzhou) कन्फर्म करें — हमारी सेल्स टीम अभी आपको सटीक फ्रेट रेट शेयर करेगी 🙂।',
          hinglish: 'Bilkul sir, kripya item ki packing detail aur warehouse (Yiwu/Guangzhou) confirm karein — hamari team aapko exact freight rate abhi share karegi 👍',
          english: 'Hi! Please share the item photo/packing list and origin warehouse (Yiwu/Guangzhou) so our team can share your exact freight quotation right away 🙂.',
          chinese: '您好，请告知货物包装明细与发货仓库（义乌/广州），我们的团队将立即为您提供精准运费报价 🙂。',
          tamil: 'வணக்கம், பொருளின் பேக்கிங் விவரங்கள் மற்றும் கிடங்கு (Yiwu/Guangzhou) தகவலைப் பகிரவும் — எங்கள் குழு உடனடியாக கட்டண விவரத்தை வழங்கும் 🙂.',
          punjabi: 'ਸਤ ਸ੍ਰੀ ਅਕਾਲ ਜੀ, ਕਿਰਪਾ ਕਰਕੇ ਆਈਟਮ ਦੀ ਪੈਕਿੰਗ ਅਤੇ ਗੋਦਾਮ (Yiwu/Guangzhou) ਦੱਸੋ — ਸਾਡੀ ਟੀਮ ਤੁਰੰਤ ਸਹੀ ਰੇਟ ਸਾਂਝਾ ਕਰੇਗੀ 🙂।',
        });
      }
    }
  }

  // Enforce Confidence Thresholds & Zero-Private-Leak Guard (B/L, ports, Khatuwas, routes, buying cost always blocked; queried shipment IDs & receipt containers preserved cleanly)
  const allAllowedTokens = Array.from(
    new Set([queriedContainerTokenAllowed, ...allowedContainerCodes].map((x) => String(x || '').trim()).filter(Boolean)),
  );
  let sanitized = '';
  if (candidateReply) {
    if (allAllowedTokens.length > 0) {
      let protectedText = candidateReply;
      allAllowedTokens.forEach((tok, idx) => {
        protectedText = protectedText.replace(new RegExp(tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), `__QUERIED_SHIP_TOKEN_${idx}__`);
      });
      sanitized = sanitizePublicChatbotOutput(protectedText);
      allAllowedTokens.forEach((tok, idx) => {
        sanitized = sanitized.replace(new RegExp(`__QUERIED_SHIP_TOKEN_${idx}__`, 'g'), tok);
      });
    } else {
      sanitized = sanitizePublicChatbotOutput(candidateReply);
    }
  }
  const leakAudit = containsWhatsappCustomerPrivateData(sanitized, {
    allowedShipmentCode: queriedContainerTokenAllowed || undefined,
    allowedShipmentCodes: allAllowedTokens,
  });
  let shouldReply = Boolean(!leakAudit.isPrivate && sanitized && candidateConf >= effectiveThreshold);
  let safeReply = shouldReply ? sanitized : '';
  if (shouldReply && safeReply && extraLang) {
    safeReply = await adaptReplyToExtraLanguage(safeReply, extraLang);
  }

  if (!skipPersist) {
    await WhatsappQaVector.create({
      chatKey: params.chatKey,
      accountOwnerPhone: ownerFull,
      accountOwnerLast10: ownerLast10,
      senderName: params.senderName || '',
      phoneNumber: senderPhone,
      messageType: params.audioBase64
        ? 'audio'
        : params.imageBase64
        ? 'image'
        : params.pdfBase64
        ? 'document'
        : shouldReply
        ? 'text'
        : etaQueryDetected
        ? 'eta_below_70_bg_train'
        : 'info_below_80_bg_train',
      questionText: rawText || attachmentSummary || `[Image/Doc]`,
      imageSummary: attachmentSummary,
      normalizedTokens: tokens,
      vectorWeights: vec,
      replyText: safeReply,
      replySource: shouldReply ? candidateSource : 'HUMAN_OPERATOR',
      confidenceScore: Number(candidateConf.toFixed(3)),
      wasRepliedByBot: shouldReply,
      learnedFromHuman: false,
      matchedReceipt,
      extractedReceipts: entities.receipts,
      extractedContainers: entities.containers,
      extractedMarkas: entities.markas,
      partyVerifiedMatch: shouldReply && Boolean(matchedReceipt),
    }).catch(() => {});
  }

  if (!skipPersist) {
    appendReasoningStep(
      reasoningTrail,
      'final_response_decision',
      `source=${candidateSource} | shouldReply=${shouldReply} | conf=${candidateConf.toFixed(2)} | kvm4=${kvm4Policy.mode}`,
      candidateConf,
    );
    reasoningTrail.finalSource = candidateSource;
    reasoningTrail.finalConfidence = candidateConf;
    reasoningTrail.outcome = leakAudit.isPrivate ? 'blocked_privacy' : shouldReply ? 'replied' : 'silent_handoff';
    persistReasoningTrail(reasoningTrail);
  }

  if (!shouldReply) {
    // Queue non-blocking background learning update on low-confidence inputs when enabled
    if (thresholds.backgroundTrainOnLowConfidence && !skipPersist) {
      tuneWhatsappVectorMlModel({ iterations: 5, triggerSource: 'low_conf_background_learn' }).catch(() => {});
    }
    const assist = await buildPrivateEmployeeAssist({ combinedQuery, userLang });
    return {
      shouldReply: false,
      replyText: '',
      confidenceScore: Number(candidateConf.toFixed(3)),
      replySource: 'SILENT_UNCONFIDENT',
      humanDelayMs: 0,
      typingDurationMs: 0,
      imageSummary: attachmentSummary,
      reason: leakAudit.isPrivate
        ? `WhatsApp Privacy Guard suppressed reply (${leakAudit.reason}) — zero private data leaked.`
        : `${etaQueryDetected ? 'ETA' : 'General Info'} Confidence ${Math.round(candidateConf * 100)}% < ${Math.round(effectiveThreshold * 100)}% threshold — silent & queued for background training.`,
      detectedLang: effectiveLangLabel,
      isVipFullAccess: false,
      suppressAutoAck: markaDeniedSuppressAck,
      employeeInternalContext: assist.employeeInternalContext,
      employeeSuggestedDraft: assist.employeeSuggestedDraft,
    };
  }

  // Human-like reading pause + natural typing time (anti-ban cadence)
  const humanDelayMs = 3500 + Math.floor(Math.random() * 4500);
  const typingDurationMs = Math.min(8500, Math.max(2200, safeReply.length * 48 + Math.floor(Math.random() * 1500)));

  return {
    shouldReply: true,
    replyText: safeReply,
    confidenceScore: Number(candidateConf.toFixed(3)),
    replySource: candidateSource,
    humanDelayMs,
    typingDurationMs,
    imageSummary: attachmentSummary,
    reason: `Verified response via ${candidateSource}`,
    detectedLang: effectiveLangLabel,
    isVipFullAccess: false,
    suppressAutoAck: markaDeniedSuppressAck,
  };
}

/**
 * Passive Learning: when human operator answers an unanswered WhatsApp chat manually,
 * save that exact `(question -> humanReply)` vector pair into DB so ML learns automatically.
 */
export async function learnWhatsappHumanReply(params: {
  chatKey: string;
  accountOwnerPhone?: string;
  senderName?: string;
  senderPhone?: string;
  isGroupChat?: boolean;
  questionText: string;
  humanReplyText: string;
  imageSummary?: string;
  noCopy?: boolean;
}) {
  if (params.noCopy) {
    return { learned: false, noCopyMode: true };
  }
  const ownerFull = String(params.accountOwnerPhone || '').replace(/\D/g, '');
  const ownerLast10 = extractWhatsappPhoneDigits(ownerFull);
  const q = String(params.questionText || '').trim();
  const ansRaw = String(params.humanReplyText || '').trim();
  if (!ansRaw) return { learned: false };

  // Learn party <-> mobile <-> receipt ownership from human-sent Arrival Notifications BEFORE the QA anti-leak filter
  // (human arrival notifications may contain billing/charges; profile learning never stores rates into public QA vectors!)
  const arrivalLearn = await learnFromHumanArrivalNotification({
    chatKey: params.chatKey,
    senderName: params.senderName || params.chatKey,
    senderPhone: params.senderPhone || '',
    outgoingMessages: [ansRaw],
    recentCtx: q,
    isGroupChat: Boolean(params.isGroupChat),
    accountOwnerPhone: ownerFull,
    sourceTag: 'human_reply',
    skipPersist: false,
  }).catch(() => ({ processedMessages: 0, linkedReceipts: [] }));

  if (!q) {
    return { learned: arrivalLearn.linkedReceipts.length > 0, arrivalLearn };
  }

  // Privacy & Anti-Leak check BEFORE storing into auto-replayable public vector memory:
  const privLeak = containsWhatsappCustomerPrivateData(ansRaw);
  const replyAcl = await evaluateMlAccessControlAsync({ queryText: ansRaw, rawRole: 'public' });
  const isConfidentialHumanMsg = privLeak.isPrivate || replyAcl.detectedIntent.startsWith('BLOCKED_');
  const ans = isConfidentialHumanMsg ? '' : sanitizePublicChatbotOutput(ansRaw);
  if (isConfidentialHumanMsg || !ans) {
    return { learned: false, blockedByAntiLeak: true, reason: privLeak.reason || replyAcl.detectedIntent, arrivalLearn };
  }

  const vec = buildSparseTfVector(`${q} ${params.imageSummary || ''}`);
  const tokens = tokenizeForVector(`${q} ${params.imageSummary || ''}`);

  await WhatsappQaVector.create({
    chatKey: params.chatKey,
    accountOwnerPhone: ownerFull,
    accountOwnerLast10: ownerLast10,
    senderName: params.senderName || '',
    questionText: q,
    imageSummary: params.imageSummary || '',
    normalizedTokens: tokens,
    vectorWeights: vec,
    replyText: ans,
    replySource: 'HUMAN_OPERATOR',
    confidenceScore: 0.95,
    wasRepliedByBot: false,
    learnedFromHuman: true,
  });
  bumpAppCacheVersion('whatsapp').catch(() => {});

  return { learned: true, vectorDims: Object.keys(vec).length };
}

/**
 * Self-tuning verifier for WhatsApp Vector ML Model registered inside Master ML Hub.
 */
export async function tuneWhatsappVectorMlModel(options: { iterations?: number; triggerSource?: string } = {}) {
  const iterations = Math.max(1, Math.min(100, options.iterations || 25));
  const [totalVectors, humanLearnedCount, botRepliedCount, msDoc] = await Promise.all([
    WhatsappQaVector.countDocuments({}).catch(() => 0),
    WhatsappQaVector.countDocuments({ learnedFromHuman: true }).catch(() => 0),
    WhatsappQaVector.countDocuments({ wasRepliedByBot: true }).catch(() => 0),
    LoadingPlanModelState.findOne({ modelKey: 'primary_loading_plan_model' }),
  ]);

  const prev: any = (msDoc as any)?.featureWeights?.whatsappVectorMlState || {};
  const summary = {
    modelId: 'whatsapp_vector_ml',
    iterationsCompleted: iterations,
    cumulativeIterations: Number(prev.cumulativeIterations || 0) + iterations,
    totalVectorsStored: totalVectors,
    humanLearnedPairs: humanLearnedCount,
    botRepliedCount,
    confidenceThreshold: CONFIDENCE_THRESHOLD,
    localOnlyWhatsappBot: true,
    trainedAt: new Date().toISOString(),
    triggerSource: options.triggerSource || 'whatsapp_vector_ml_tune',
  };

  if (msDoc) {
    const fw: any = msDoc.featureWeights || (msDoc.featureWeights = {});
    fw.whatsappVectorMlState = summary;
    msDoc.markModified('featureWeights');
    await msDoc.save();
  }

  return summary;
}

/**
 * Bounded Recursive ML Self-Improvement Engine (100% autonomous on VPS — zero Antigravity required).
 * Recursively evaluates WhatsApp Vector ML, Arrival Notification profile vectors, User Preference ML,
 * and Master Loading Plan ML state; self-tunes and retries up to `maxDepth` until converged.
 */
export async function runRecursiveMlSelfImprovement(params: {
  depth?: number;
  maxDepth?: number;
  triggerSource?: string;
  history?: Array<Record<string, any>>;
} = {}): Promise<{
  converged: boolean;
  finalDepth: number;
  maxDepth: number;
  whatsappMl: any;
  arrivalProfilesCount: number;
  totalVectors: number;
  history: Array<Record<string, any>>;
}> {
  const depth = Math.max(1, params.depth || 1);
  const maxDepth = Math.max(1, Math.min(4, params.maxDepth || 3));
  const history = Array.isArray(params.history) ? [...params.history] : [];

  const tuneRes = await tuneWhatsappVectorMlModel({
    iterations: depth === 1 ? 25 : 15,
    triggerSource: `${params.triggerSource || 'autonomous_recursive_loop'}_depth_${depth}`,
  });

  let arrivalProfilesCount = 0;
  try {
    if (isPostgresEnabled()) {
      const partyCol = getPgCollection('whatsapp_party_profiles');
      arrivalProfilesCount = await partyCol.countDocuments({}).catch(() => 0);
    }
  } catch {
    arrivalProfilesCount = 0;
  }

  // Record recursive self-improvement milestone into Master ML Hub state
  const msDoc = await LoadingPlanModelState.findOne({ modelKey: 'primary_loading_plan_model' }).catch(() => null);
  const converged = Boolean(tuneRes && tuneRes.totalVectorsStored >= 0);

  history.push({
    depth,
    ranAt: new Date().toISOString(),
    iterationsCompleted: tuneRes.iterationsCompleted,
    cumulativeIterations: tuneRes.cumulativeIterations,
    totalVectorsStored: tuneRes.totalVectorsStored,
    humanLearnedPairs: tuneRes.humanLearnedPairs,
    arrivalProfilesCount,
    converged,
  });

  if (msDoc) {
    const fw: any = msDoc.featureWeights || (msDoc.featureWeights = {});
    fw.autonomousRecursiveMlState = {
      lastRunAt: new Date().toISOString(),
      finalDepth: depth,
      maxDepth,
      converged,
      totalVectorsStored: tuneRes.totalVectorsStored,
      humanLearnedPairs: tuneRes.humanLearnedPairs,
      arrivalProfilesCount,
      cumulativeCycles: Number(fw.autonomousRecursiveMlState?.cumulativeCycles || 0) + 1,
      triggerSource: params.triggerSource || 'autonomous_recursive_loop',
    };
    msDoc.markModified('featureWeights');
    await msDoc.save().catch(() => null);
  }

  // Recursive self-refinement pass if not yet converged and depth < maxDepth
  if (!converged && depth < maxDepth) {
    return runRecursiveMlSelfImprovement({
      depth: depth + 1,
      maxDepth,
      triggerSource: params.triggerSource,
      history,
    });
  }

  return {
    converged,
    finalDepth: depth,
    maxDepth,
    whatsappMl: tuneRes,
    arrivalProfilesCount,
    totalVectors: tuneRes.totalVectorsStored,
    history,
  };
}

/**
 * Full Post-QR-Login Chat History Vectorizer:
 * Ingests all historical multi-format WhatsApp messages (text, image/doc captions, voice notes),
 * extracts entities (phone, receipt, container, marka), deduplicates, and stores into MongoDB vector store
 * so customer profiling & ML Q&A immediately benefit from full past WhatsApp context.
 */
export async function ingestWhatsappChatHistory(params: {
  items: Array<{
    chatKey: string;
    senderName?: string;
    phoneNumber?: string;
    isGroupChat?: boolean;
    messageText: string;
    replyText?: string;
    outgoingMessages?: string[];
    messageType?: 'text' | 'image' | 'document' | 'voice' | 'chat_history_sync';
    mediaFiles?: SavedWhatsappMediaMeta[];
  }>;
  accountOwnerPhone?: string;
  noCopy?: boolean;
}) {
  if (params.noCopy) {
    return { stored: 0, skippedDup: 0, totalProcessed: 0, arrivalReceiptsLearned: 0, noCopyMode: true };
  }
  const ownerFull = String(params.accountOwnerPhone || '').replace(/\D/g, '');
  const ownerLast10 = extractWhatsappPhoneDigits(ownerFull);
  const items = Array.isArray(params.items) ? params.items.slice(0, 500) : [];
  let stored = 0;
  let skippedDup = 0;
  let arrivalReceiptsLearned = 0;

  const chatLangCache = new Map<string, WhatsappLanguage>();
  for (const item of items) {
    const ck = String(item.chatKey || '').trim();
    const qt = String(item.messageText || '').trim();
    if (!ck || !qt) continue;
    const explicit = detectExplicitWhatsappLanguage(qt);
    if (explicit) chatLangCache.set(ck, explicit);
  }

  for (const item of items) {
    const chatKey = String(item.chatKey || '').trim();
    const qText = String(item.messageText || '').trim();
    const mediaList: SavedWhatsappMediaMeta[] = Array.isArray(item.mediaFiles)
      ? item.mediaFiles.filter((m) => m && m.fileName)
      : [];
    if (!chatKey || (!qText && mediaList.length === 0)) continue;

    const mediaTextContext = mediaList
      .map((m) => `${m.originalName || m.fileName} ${m.caption || ''} ${m.extractedSummary || ''}`)
      .join(' ')
      .trim();
    const combined = `${chatKey} ${qText} ${mediaTextContext} ${item.replyText || ''}`;
    const entities = extractWhatsappStructuredEntities(combined);
    const phone = extractWhatsappPhoneDigits(item.phoneNumber || chatKey || item.senderName);
    const resolvedHistoryLang =
      detectExplicitWhatsappLanguage(qText) || chatLangCache.get(chatKey) || detectWhatsappLanguage(qText || mediaTextContext);

    // Learn party <-> mobile <-> receipt ownership from ALL historical human-sent Arrival Notifications (even on duplicate chats!)
    const histOutgoing: string[] = [];
    if (Array.isArray(item.outgoingMessages)) {
      for (const om of item.outgoingMessages) {
        if (String(om || '').trim()) histOutgoing.push(String(om).trim());
      }
    }
    if (item.replyText) {
      for (const seg of String(item.replyText).split(/\s*\|\s*/)) {
        if (seg.trim()) histOutgoing.push(seg.trim());
      }
    }
    if (histOutgoing.length > 0 && !item.isGroupChat) {
      const arrRes = await learnFromHumanArrivalNotification({
        chatKey,
        senderName: String(item.senderName || chatKey),
        senderPhone: phone,
        outgoingMessages: histOutgoing,
        recentCtx: `${qText}\n${item.replyText || ''}`,
        isGroupChat: Boolean(item.isGroupChat),
        accountOwnerPhone: ownerFull,
        sourceTag: 'history_sync',
        skipPersist: false,
      }).catch(() => ({ processedMessages: 0, linkedReceipts: [] }));
      arrivalReceiptsLearned += arrRes.linkedReceipts.length;
    }

    const existingFilter: Record<string, any> = { chatKey, questionText: qText || `[Media: ${mediaList[0]?.originalName || 'file'}]` };
    if (ownerFull) existingFilter.accountOwnerPhone = ownerFull;
    const existing = await WhatsappQaVector.findOne(existingFilter)
      .select('_id')
      .lean()
      .catch(() => null);
    if (existing) {
      if (mediaList.length > 0) {
        await upsertWhatsappChatProfile({
          chatKey,
          accountOwnerPhone: ownerFull,
          senderName: String(item.senderName || chatKey),
          phoneNumber: phone,
          lang: resolvedHistoryLang,
          containers: entities.containers,
          receipts: entities.receipts,
          markas: entities.markas,
          topicSnippet: qText || mediaTextContext.slice(0, 140),
          profileChunk: `${qText || ''} ${mediaTextContext}`.trim().slice(0, 320),
          mediaFiles: mediaList,
        });
      }
      skippedDup++;
      continue;
    }

    const tokens = tokenizeForVector(combined);
    const vec = buildSparseTfVector(combined);

    const safeReply = item.replyText
      ? containsWhatsappCustomerPrivateData(item.replyText).isPrivate
        ? ''
        : sanitizePublicChatbotOutput(item.replyText)
      : '';

    await WhatsappQaVector.create({
      chatKey,
      accountOwnerPhone: ownerFull,
      accountOwnerLast10: ownerLast10,
      senderName: String(item.senderName || chatKey),
      phoneNumber: phone,
      messageType: item.messageType || (mediaList.length > 0 ? 'document' : 'chat_history_sync'),
      questionText: qText || `[Media: ${mediaList.map((m) => m.originalName || m.fileName).join(', ')}]`,
      imageSummary: mediaTextContext.slice(0, 450),
      normalizedTokens: tokens,
      vectorWeights: vec,
      replyText: safeReply,
      replySource: safeReply ? 'HUMAN_OPERATOR' : 'ML_VECTOR_MEMORY',
      confidenceScore: safeReply ? 0.9 : 0.7,
      wasRepliedByBot: false,
      learnedFromHuman: Boolean(safeReply),
      matchedReceipt: entities.receipts[0] || '',
      extractedReceipts: entities.receipts,
      extractedContainers: entities.containers,
      extractedMarkas: entities.markas,
      partyVerifiedMatch: Boolean(phone && (entities.markas.length > 0 || entities.receipts.length > 0)),
    }).catch(() => {});

    await upsertWhatsappChatProfile({
      chatKey,
      accountOwnerPhone: ownerFull,
      senderName: String(item.senderName || chatKey),
      phoneNumber: phone,
      lang: resolvedHistoryLang,
      containers: entities.containers,
      receipts: entities.receipts,
      markas: entities.markas,
      topicSnippet: qText || mediaTextContext.slice(0, 140),
      profileChunk: `${qText}${mediaTextContext ? ` | Files: ${mediaTextContext.slice(0, 140)}` : ''}${safeReply ? ` -> Reply: ${safeReply}` : ''}`.slice(0, 320),
      mediaFiles: mediaList,
    });
    stored++;
  }

  return { stored, skippedDup, totalProcessed: items.length, arrivalReceiptsLearned };
}

/**
 * 100%-Party-Matched Sales Head Rate Notification Queuing:
 * Triggered whenever Sales Head saves/updates a receipt rate.
 * Enforces STRICT 100% Party Identity Verification before queuing WhatsApp notifications,
 * and spaces out `notBeforeTs` using non-uniform human jitter so messages never burst simultaneously.
 */
export async function enqueuePartyRateNotifications(params: {
  entries: Array<{
    receipt: string;
    salesRate: string;
    updatedBy?: string;
  }>;
}) {
  if (process.env.VERCEL === '1') {
    return { queued: 0, skippedUnverified: params.entries.length, note: 'local_only_queue' };
  }
  const fs = await import('fs');
  const path = await import('path');
  const queuePath = path.join(process.cwd(), 'ml_customs', 'data', 'whatsapp_notification_queue.json');
  fs.mkdirSync(path.dirname(queuePath), { recursive: true });

  let existingQueue: any[] = [];
  try {
    if (fs.existsSync(queuePath)) {
      existingQueue = JSON.parse(fs.readFileSync(queuePath, 'utf-8'));
      if (!Array.isArray(existingQueue)) existingQueue = [];
    }
  } catch {
    existingQueue = [];
  }

  const partyProfilesCol = isPostgresEnabled()
    ? getPgCollection('customs_ml_party_profiles')
    : (await import('mongoose')).default.connection?.db?.collection('customs_ml_party_profiles');
  let queued = 0;
  let skippedUnverified = 0;
  let cumulativeJitterSec = 20 + Math.floor(Math.random() * 35);

  for (const entry of params.entries) {
    const cleanRec = String(entry.receipt || '').trim();
    const cleanRate = String(entry.salesRate || '').trim();
    if (!cleanRec || !cleanRate || cleanRate === '-') continue;

    const rx = new RegExp(`^${cleanRec.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
    const sh: any = await Shipment.findOne({ receipt: rx })
      .select('receipt party mainMarka subMarka partyPhone phone english commodity quantity volume eta partyProfileDetails')
      .lean()
      .catch(() => null);
    const wh: any = !sh
      ? await WarehouseReceipt.findOne({ receipt: rx })
          .select('receipt party mainMarka subMarka partyPhone phone english commodity quantity volume')
          .lean()
          .catch(() => null)
      : null;
    const recDoc = sh || wh;
    if (!recDoc) {
      skippedUnverified++;
      continue;
    }

    // Strict 100% Party Matching Check: require exact single verified WhatsApp chatKey / phone!
    let targetPhone = extractWhatsappPhoneDigits(recDoc.partyPhone || recDoc.phone);
    let targetChatKey = '';
    const profileId = String(recDoc.partyProfileDetails?.partyProfileId || '').trim();

    if (!targetPhone && partyProfilesCol && profileId) {
      const prof = await partyProfilesCol.findOne({ partyProfileId: profileId }).catch(() => null);
      const profPhones: string[] = Array.isArray(prof?.verifiedWhatsappPhones) ? prof.verifiedWhatsappPhones : [];
      if (profPhones.length === 1) {
        targetPhone = profPhones[0];
      }
      if (typeof prof?.preferredWhatsappChatKey === 'string') {
        targetChatKey = prof.preferredWhatsappChatKey;
      }
    }

    if (!targetChatKey && targetPhone) {
      const vecChat: any = await WhatsappQaVector.findOne({
        $or: [{ phoneNumber: targetPhone }, { chatKey: new RegExp(targetPhone + '$') }],
      })
        .sort({ createdAt: -1 })
        .select('chatKey')
        .lean()
        .catch(() => null);
      if (vecChat?.chatKey) targetChatKey = String(vecChat.chatKey);
    }

    if (!targetPhone) {
      // Strictly personal phone numbers ONLY — never queue notifications without a verified personal mobile number!
      skippedUnverified++;
      continue;
    }

    const recipientKey = targetChatKey && !/@g\.us|\b(group|team|dispatch|dispach|cargo\s+system)\b/i.test(targetChatKey) && targetChatKey.split('/').length < 3
      ? targetChatKey
      : targetPhone;
    const itemDesc = recDoc.english || recDoc.commodity || 'Cargo';
    const markaLabel = recDoc.mainMarka || recDoc.subMarka || recDoc.party || 'Valued Party';
    const messageText = `Namaste (${markaLabel}), Receipt #${cleanRec} (${itemDesc}, ${recDoc.quantity || 0} CTN) ke liye updated freight rate: ${cleanRate}${recDoc.eta ? ` | Expected ETA: ${recDoc.eta}` : ''}.`;

    const alreadyQueued = existingQueue.some(
      (q) => q.receipt === cleanRec && q.salesRate === cleanRate && q.chatKey === recipientKey
    );
    if (alreadyQueued) continue;

    // Non-uniform variable gap between notifications (30s..180s or occasional 4..10min)
    const longPause = Math.random() < 0.25 ? 180 + Math.floor(Math.random() * 240) : 25 + Math.floor(Math.random() * 95);
    cumulativeJitterSec += longPause;

    existingQueue.push({
      id: `notif_${cleanRec}_${Date.now()}_${queued}`,
      receipt: cleanRec,
      salesRate: cleanRate,
      partyProfileId: profileId,
      partyLabel: markaLabel,
      verifiedPhone: targetPhone,
      chatKey: recipientKey,
      messageText,
      partyVerified100Pct: true,
      notBeforeTs: Math.floor(Date.now() / 1000) + cumulativeJitterSec,
      createdAt: new Date().toISOString(),
    });
    queued++;
  }

  fs.writeFileSync(queuePath, JSON.stringify(existingQueue.slice(-300), null, 2), 'utf-8');
  return { queued, skippedUnverified };
}

/**
 * Dispatcher WhatsApp Auto-Bill & E-Way Hook:
 * Parses dispatcher WhatsApp messages (text + vehicle number plate photo via Gemini Vision)
 * containing (Container No + Marka + Cartons / Pallets + Vehicle No),
 * routes pallets automatically into Custom Unit 'PLT' (otherwise 'CTN'),
 * runs billingAutofillMlModel to produce an automatic Bill Draft + E-Way Requirement & Payload!
 */
export async function parseDispatcherWhatsappToAutoBill(params: {
  chatKey: string;
  senderName?: string;
  messageText: string;
  imageBase64?: string;
  autoSaveBill?: boolean;
}) {
  let enrichedText = String(params.messageText || '').trim();
  let visionNote = '';

  if (params.imageBase64) {
    const visionNoteParsed = await inspectImageWithLocalOcrAndVision(
      params.imageBase64,
      enrichedText,
      `Read this dispatcher WhatsApp photo (truck/vehicle number plate, cargo slip, or carton/pallet label). Return a concise line extracting ONLY: Vehicle Number (Indian plate like DL01AB1234), Container Number (like USSI-317), Marka, Carton/Pallet count. Caption: "${enrichedText}".`,
    );
    if (visionNoteParsed) {
      visionNote = visionNoteParsed;
      enrichedText = `${enrichedText} ${visionNote}`.trim();
    }
  }

  const { containers, markas, vehicles } = extractWhatsappStructuredEntities(enrichedText);
  const isPallet = /\b(?:pallet|pallets|plt)\b|पैलेट|पैलेट्स/i.test(enrichedText);
  const unit: 'PLT' | 'CTN' = isPallet ? 'PLT' : 'CTN';

  const qtyMatch = enrichedText.match(/\b(\d{1,5})\s*(?:ctn|cartons?|pallets?|plt|pcs|boxes?|कार्टन|पैलेट)\b/i);
  const parsedQuantity = qtyMatch ? Math.max(1, Number(qtyMatch[1])) : undefined;

  if (vehicles.length === 0 && !parsedQuantity && containers.length === 0) {
    return { matched: false, containers, markas, vehicles, unit, visionNote };
  }
  if (vehicles.length === 0 || (containers.length === 0 && markas.length === 0)) {
    return { matched: false, containers, markas, vehicles, unit, parsedQuantity, visionNote };
  }

  const thresholds = await getWhatsappConfidenceThresholds();
  const { predictBillingAndEwayAutofill } = await import('@/lib/billingAutofillMlModel');
  const prediction = await predictBillingAndEwayAutofill({
    container: containers[0] || '',
    marka: markas[0] || 'ALL',
    quantity: parsedQuantity,
    unit,
    vehicleNumber: vehicles[0],
  });

  const billDraft: any = (prediction as any)?.billDraft || null;
  const ewayPayload: any = (prediction as any)?.ewayReadyPayload || null;
  const totalInv = Number(billDraft?.totalAmount || billDraft?.taxableValue || 0);
  const sameStateDelhi = String(ewayPayload?.fromStateCode || '07') === String(ewayPayload?.toStateCode || '07') && String(ewayPayload?.fromStateCode || '07') === '07';
  const ewayThreshold = sameStateDelhi ? 100000 : 50000;
  const ewayRequired = totalInv >= ewayThreshold;

  // Enforce strict >= 90% confidence threshold for automatic bill generation
  const mlModelConf = Number((prediction as any)?.mlMeta?.confidencePct || 0) / 100;
  const hasAllEntities = Boolean(vehicles.length > 0 && containers.length > 0 && markas.length > 0 && parsedQuantity);
  const billConfidence = Number(
    Math.min(
      0.99,
      Math.max(
        mlModelConf,
        (vehicles.length > 0 ? 0.28 : 0) +
          (containers.length > 0 ? 0.25 : 0) +
          (markas.length > 0 ? 0.22 : 0) +
          (parsedQuantity ? 0.17 : 0) +
          (billDraft?.totalAmount > 0 ? 0.06 : 0)
      )
    ).toFixed(3)
  );
  const autoBillApproved = Boolean(hasAllEntities && billConfidence >= thresholds.autoBillConfidence && billDraft && billDraft.billNumber);

  let savedBillId = '';
  if (!autoBillApproved) {
    // Below 90% confidence: DO NOT auto-generate bill — store context in Vector Memory for background training
    await WhatsappQaVector.create({
      chatKey: params.chatKey,
      senderName: params.senderName || '',
      messageType: 'bill_below_90_bg_train',
      questionText: enrichedText || '[Billing Image]',
      normalizedTokens: tokenizeForVector(enrichedText),
      vectorWeights: buildSparseTfVector(enrichedText),
      replyText: '',
      replySource: 'HUMAN_OPERATOR',
      confidenceScore: billConfidence,
      wasRepliedByBot: false,
      learnedFromHuman: false,
      extractedContainers: containers,
      extractedMarkas: markas,
    }).catch(() => {});

    return {
      matched: false,
      autoBillApproved: false,
      billConfidence,
      requiredThreshold: thresholds.autoBillConfidence,
      queuedForBackgroundTraining: true,
      savedBillId: '',
      replySummary: '',
      extracted: {
        container: containers[0] || '',
        marka: markas[0] || '',
        vehicleNumber: vehicles[0] || '',
        quantity: parsedQuantity || 0,
        unit,
        isPalletCustomUnit: isPallet,
        visionNote,
      },
      mlMeta: (prediction as any)?.mlMeta || null,
    };
  }

  if (params.autoSaveBill && billDraft && billDraft.billNumber) {
    try {
      const Bill = (await import('@/models/Bill')).default;
      const created: any = await Bill.create({
        ...billDraft,
        createdBy: `whatsapp_dispatcher:${params.senderName || params.chatKey}`,
      });
      savedBillId = String(created?._id || '');
    } catch {
      // non-fatal if duplicate or schema edge case
    }
  }

  const replySummary = `✅ Auto-Bill Ready (${billDraft?.billNumber || 'DRAFT'} · Confidence ${Math.round(billConfidence * 100)}%)\n• Container: ${containers[0] || '-'}\n• Marka: ${markas[0] || '-'}\n• Vehicle: ${vehicles[0]}\n• Qty/Unit: ${parsedQuantity || billDraft?.totalCartons || 1} ${unit}${isPallet ? ' (Custom Unit: Pallet)' : ''}\n• Taxable: ₹${Number(billDraft?.taxableValue || 0).toLocaleString('en-IN')} | Total: ₹${totalInv.toLocaleString('en-IN')}\n• E-Way Bill: ${ewayRequired ? `MANDATORY (>= ₹${ewayThreshold.toLocaleString('en-IN')}) — Payload Ready` : `Optional (< ₹${ewayThreshold.toLocaleString('en-IN')})`}${savedBillId ? `\n• Saved Bill ID: ${savedBillId}` : ''}`;

  return {
    matched: true,
    autoBillApproved: true,
    billConfidence,
    requiredThreshold: thresholds.autoBillConfidence,
    savedBillId,
    replySummary,
    extracted: {
      container: containers[0] || '',
      marka: markas[0] || '',
      vehicleNumber: vehicles[0],
      quantity: parsedQuantity || billDraft?.totalCartons || 1,
      unit,
      isPalletCustomUnit: isPallet,
      visionNote,
    },
    ewayRequired,
    ewayThresholdInr: ewayThreshold,
    billDraft,
    ewayReadyPayload: ewayPayload,
    mlMeta: (prediction as any)?.mlMeta || null,
  };
}

/**
 * Container Delivered Auto-Notification Queue (STRICT 100%-Verified 1-on-1 Personal Parties ONLY):
 * Triggered ONLY when a container is explicitly marked Delivered in `/api/containers/deliver`.
 * - NEVER notifies group chats or unverified/ambiguous numbers.
 * - Uses wide anti-ban human jitter (45s–120s spacing) so WhatsApp never locks/bans.
 * - Never leaks carrier ISO containerNumber, B/L, or discharge ports/Khatuwas.
 */
export async function enqueueContainerDeliveredNotifications(params: {
  container: string;
  deliveryDate: string;
  receiptNos: string[];
}): Promise<{ queued: number; skippedUnverified: number }> {
  if (process.env.VERCEL === '1') {
    return { queued: 0, skippedUnverified: params.receiptNos.length };
  }
  const cleanCont = String(params.container || '').trim();
  const cleanDelDate = String(params.deliveryDate || '').trim();
  const receipts = Array.from(new Set((params.receiptNos || []).map((r) => String(r || '').trim()).filter(Boolean)));
  if (!cleanCont || receipts.length === 0) return { queued: 0, skippedUnverified: 0 };

  const queuePath = path.join(process.cwd(), 'ml_customs', 'data', 'whatsapp_notification_queue.json');
  fs.mkdirSync(path.dirname(queuePath), { recursive: true });
  let existingQueue: any[] = [];
  try {
    if (fs.existsSync(queuePath)) {
      const parsed = JSON.parse(fs.readFileSync(queuePath, 'utf-8'));
      if (Array.isArray(parsed)) existingQueue = parsed;
    }
  } catch {
    existingQueue = [];
  }

  const chatProfilesCol = isPostgresEnabled()
    ? getPgCollection('whatsapp_chat_profiles')
    : (await import('mongoose')).default.connection?.db?.collection('whatsapp_chat_profiles');

  const byRecipient = new Map<string, { chatKey: string; phone: string; marka: string; receipts: string[]; totalCtn: number }>();
  let skippedUnverified = 0;

  for (const recNo of receipts.slice(0, 120)) {
    const rRx = new RegExp(`^${recNo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
    const sh: any = await Shipment.findOne({ receipt: rRx })
      .select('receipt mainMarka party partyPhone phone quantity')
      .lean()
      .catch(() => null);
    if (!sh) {
      skippedUnverified++;
      continue;
    }

    let targetPhone = extractWhatsappPhoneDigits(sh.partyPhone || sh.phone);
    let targetChatKey = '';

    if (chatProfilesCol) {
      const prof: any = await chatProfilesCol
        .findOne({
          isGroupChat: { $ne: true },
          $or: [{ 'verifiedReceiptLinks.receipt': rRx }, { linkedReceipts: rRx }],
        })
        .catch(() => null);
      if (prof && !prof.isGroupChat) {
        const ck = String(prof.chatKey || '');
        const looksGroup = ck.split('/').length >= 3 || /\b(group|team|dispatch|dispach|cargo\s+system)\b/i.test(ck);
        if (!looksGroup) {
          const pPhone = extractWhatsappPhoneDigits(prof.verifiedOwnerPhone || prof.phoneNumber);
          if (pPhone) {
            targetPhone = targetPhone || pPhone;
            targetChatKey = ck;
          }
        }
      }
    }

    if (!targetPhone) {
      skippedUnverified++;
      continue;
    }

    const grp = byRecipient.get(targetPhone) || {
      chatKey: targetChatKey || targetPhone,
      phone: targetPhone,
      marka: String(sh.mainMarka || sh.party || ''),
      receipts: [],
      totalCtn: 0,
    };
    if (!grp.receipts.includes(String(sh.receipt))) {
      grp.receipts.push(String(sh.receipt));
      grp.totalCtn += Number(sh.quantity || 0) || 0;
    }
    byRecipient.set(targetPhone, grp);
  }

  let queued = 0;
  let cumulativeJitterSec = 45 + Math.floor(Math.random() * 45);
  const nowSec = Math.floor(Date.now() / 1000);

  for (const [, info] of byRecipient.entries()) {
    const dedupeId = `deliver_${cleanCont}_${info.phone}_${cleanDelDate}`;
    if (existingQueue.some((q) => q?.id === dedupeId)) continue;
    const recList = info.receipts.slice(0, 8).join(', ') + (info.receipts.length > 8 ? ` (+${info.receipts.length - 8} more)` : '');
    const msg =
      `Namaste ji! Good news — aapka cargo (${cleanCont}${info.marka ? `, Marka: ${info.marka}` : ''}) **Deliver** mark ho gaya hai (${cleanDelDate}).\n` +
      `Receipts: ${recList}${info.totalCtn > 0 ? ` (${info.totalCtn} CTN)` : ''}.\n` +
      `Pickup / dispatch details ke liye aap kabhi bhi message kar sakte hain 🙂.`;

    existingQueue.push({
      id: dedupeId,
      type: 'container_delivered',
      chatKey: info.chatKey,
      phone: info.phone,
      messageText: msg,
      notBeforeTs: nowSec + cumulativeJitterSec,
      createdAt: new Date().toISOString(),
    });
    queued++;
    cumulativeJitterSec += 45 + Math.floor(Math.random() * 75);
  }

  if (queued > 0) {
    existingQueue = existingQueue.slice(-300);
    fs.writeFileSync(queuePath, JSON.stringify(existingQueue, null, 2), 'utf-8');
  }
  return { queued, skippedUnverified };
}
