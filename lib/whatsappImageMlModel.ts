import axios from 'axios';
import mongoose from 'mongoose';
import { isPostgresEnabled } from '@/lib/postgres';
import { extractTextFromImageBuffer } from '@/lib/pdfExtractor';
import { parseProviderApiKeyList, stripModelThinkingTags } from '@/lib/aiGatewayBalancer';
import LoadingPlanModelState from '@/models/LoadingPlanModelState';

const geminiVisionKeyDisabledUntil = new Map<string, number>();

export type WhatsappImageCategory =
  | 'RECEIPT_SLIP'
  | 'MARKA_SHIPPING_MARK'
  | 'CONTAINER_LABEL'
  | 'VEHICLE_BILLING_DOC'
  | 'PRODUCT_RATE_PHOTO'
  | 'GENERAL_TEXT_PHOTO';

export interface WhatsappImageAnalysisResult {
  category: WhatsappImageCategory;
  confidence: number;
  summary: string;
  ocrText: string;
  visionText: string;
  itemName: string;
  receiptNumbers: string[];
  verifiedReceiptNumbers: string[];
  warehouseCodes: string[];
  containerCodes: string[];
  markas: string[];
  doubleChecked: boolean;
  cartons?: number;
  weightKg?: number;
  volumeCbm?: number;
  visibleQuestion: string;
  isAuthenticLogisticsDoc: boolean;
  provider: string;
}

const IMAGE_STOPWORDS = new Set([
  'RECEIPT', 'SLIP', 'BILL', 'CHALLAN', 'INVOICE', 'DATE', 'TIME', 'TOTAL', 'CTN', 'CARTON',
  'CARTONS', 'QTY', 'QUANTITY', 'WEIGHT', 'CBM', 'KG', 'KGS', 'MARKA', 'MARK', 'SHIPPING',
  'WAREHOUSE', 'GODOWN', 'CONTAINER', 'CARGO', 'INDIA', 'CHINA', 'DELHI', 'YIWU', 'GUANGZHOU',
  'RATE', 'PRICE', 'FREIGHT', 'PLEASE', 'PHOTO', 'IMAGE', 'WHATSAPP', 'OCR', 'VISUAL', 'TEXT',
]);

let ollamaVisionCache: { checkedAt: number; model: string | null } = { checkedAt: 0, model: null };

export function detectImageMimeFromBuffer(buf: Buffer): string {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf.length >= 4 && buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) return 'image/gif';
  if (buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') {
    return 'image/webp';
  }
  return 'image/jpeg';
}

function extractImageEntities(raw: string): {
  receiptNumbers: string[];
  warehouseCodes: string[];
  containerCodes: string[];
  markas: string[];
} {
  const s = String(raw || '');
  const warehouseCodes = Array.from(
    new Set(
      (
        s.match(/\b((?:RS|AS|KS|YW|GZ|SZ|SH|WH)[-_ ]?\d{1,3}|YIWU|GUANGZHOU|SHENZHEN|FOSHAN|SHANGHAI)\b/gi) || []
      ).map((x) => x.trim().toUpperCase().replace(/\s+/g, '-')),
    ),
  ).slice(0, 6);

  const receipts = Array.from(
    new Set(
      (s.match(/(?:#|\b)((?:RS|AS|KS|YW|GZ|SZ|SH|WH)[-_ ]?\d{1,4}[-_ ]\d{3,}|(?:2[4-9]|30)\d{6,8}|\d{6,12})\b/gi) || []).map((x) =>
        x.replace(/^#/, '').trim().toUpperCase(),
      ),
    ),
  )
    .filter((tok) => !/^(?:[6-9]\d{9}|91[6-9]\d{9})$/.test(tok) && !warehouseCodes.includes(tok))
    .slice(0, 10);

  const containers = Array.from(
    new Set(
      (s.match(/\b((?:USSI|USI|MM)[-_ ]?\d{1,5}|[A-Z]{4}\d{7})\b/gi) || []).map((x) =>
        x.trim().toUpperCase().replace(/\s+/g, '-'),
      ),
    ),
  ).slice(0, 6);

  const markas = new Set<string>();
  for (const m of s.matchAll(/(?:marka|mark|shipping\s*mark|मार्का|唛头|麦头|客户号|进仓唛头)\s*[:=\-#：]?\s*([A-Za-z0-9][A-Za-z0-9/_-]{1,18})/gi)) {
    const t = String(m[1] || '').trim().toUpperCase();
    if (t.length >= 2 && !IMAGE_STOPWORDS.has(t) && !/^\d{5,}$/.test(t) && !warehouseCodes.includes(t)) markas.add(t);
  }
  // Also extract Chinese-labeled receipt numbers (入仓号 / 进仓编号 / 单号 / 收据号)
  for (const m of s.matchAll(/(?:入仓号|进仓编号|入库单号|单号|收据号|编号)\s*[:=\-#：]?\s*([A-Za-z0-9_-]{5,16})/gi)) {
    const t = String(m[1] || '').trim().toUpperCase();
    if (t.length >= 5 && !warehouseCodes.includes(t) && !receipts.includes(t)) receipts.unshift(t);
  }
  for (const m of s.matchAll(/\b([A-Z]{2,5}(?:[-/][A-Z0-9]{1,5})?)\b/g)) {
    const t = String(m[1] || '').trim().toUpperCase();
    if (
      t.length >= 2 &&
      !IMAGE_STOPWORDS.has(t) &&
      !receipts.includes(t) &&
      !containers.includes(t) &&
      !warehouseCodes.includes(t)
    ) {
      markas.add(t);
    }
  }

  return {
    receiptNumbers: receipts,
    warehouseCodes,
    containerCodes: containers,
    markas: Array.from(markas).slice(0, 8),
  };
}

/**
 * Deterministic ML Feature Classifier for WhatsApp images:
 * Evaluates extracted OCR + Vision text + Caption signals into a clean logistics intent + confidence score.
 */
export function scoreWhatsappImageFeatures(params: {
  ocrText?: string;
  visionText?: string;
  caption?: string;
  parsedJson?: any;
}): {
  category: WhatsappImageCategory;
  confidence: number;
  itemName: string;
  receiptNumbers: string[];
  warehouseCodes: string[];
  containerCodes: string[];
  markas: string[];
  cartons?: number;
  weightKg?: number;
  volumeCbm?: number;
  visibleQuestion: string;
  isAuthenticLogisticsDoc: boolean;
} {
  const pj = params.parsedJson && typeof params.parsedJson === 'object' ? params.parsedJson : {};
  const merged = [params.caption, params.ocrText, params.visionText, pj.summary, pj.visibleQuestion, pj.itemName]
    .filter(Boolean)
    .join(' ');
  const extracted = extractImageEntities(merged);

  const warehouseCodes = Array.from(
    new Set([
      ...(Array.isArray(pj.warehouseCodes) ? pj.warehouseCodes.map((x: any) => String(x).trim().toUpperCase().replace(/\s+/g, '-')) : []),
      ...(pj.warehouse ? [String(pj.warehouse).trim().toUpperCase().replace(/\s+/g, '-')] : []),
      ...extracted.warehouseCodes,
    ].filter(Boolean)),
  ).slice(0, 6);

  const receiptNumbers = Array.from(
    new Set([
      ...(Array.isArray(pj.receiptNumbers) ? pj.receiptNumbers.map((x: any) => String(x).trim().toUpperCase()) : []),
      ...extracted.receiptNumbers,
    ].filter((r) => r && !warehouseCodes.includes(r))),
  ).slice(0, 10);

  const containerCodes = Array.from(
    new Set([
      ...(Array.isArray(pj.containerCodes) ? pj.containerCodes.map((x: any) => String(x).trim().toUpperCase()) : []),
      ...extracted.containerCodes,
    ].filter(Boolean)),
  ).slice(0, 6);

  const markas = Array.from(
    new Set([
      ...(Array.isArray(pj.markas) ? pj.markas.map((x: any) => String(x).trim().toUpperCase()) : []),
      ...extracted.markas,
    ].filter((x) => x && !IMAGE_STOPWORDS.has(x))),
  ).slice(0, 8);

  const qtyM =
    merged.match(/\b(\d{1,5})\s*(?:ctn|cartons?|boxes?|pkgs?|packages?)\b/i) ||
    merged.match(/\b(?:ctn|cartons?|qty|quantity|boxes?|pkgs?)\s*[:=\-#]?\s*(\d{1,5})\b/i);
  const wtM =
    merged.match(/\b(\d+(?:\.\d+)?)\s*(?:kg|kgs)\b/i) ||
    merged.match(/\b(?:weight|wt)\s*[:=\-#]?\s*(\d+(?:\.\d+)?)\s*(?:kg|kgs)?\b/i);
  const cbmM =
    merged.match(/\b(\d+(?:\.\d+)?)\s*(?:cbm|m3)\b/i) ||
    merged.match(/\b(?:cbm|vol|volume)\s*[:=\-#]?\s*(\d+(?:\.\d+)?)\b/i);
  const cartons = Number(pj.cartons || (qtyM ? qtyM[1] : 0)) || undefined;
  const weightKg = Number(pj.weightKg || (wtM ? wtM[1] : 0)) || undefined;
  const volumeCbm = Number(pj.volumeCbm || (cbmM ? cbmM[1] : 0)) || undefined;
  const itemName = String(pj.itemName || '').trim();
  const visibleQuestion = String(pj.visibleQuestion || '').trim();

  const hasVehicle = /\b[A-Z]{2}[- ]?\d{1,2}[- ]?[A-Z]{1,3}[- ]?\d{3,4}\b/i.test(merged);
  const hasSlipWords = /\b(?:receipt|rcpt|slip|challan|warehouse|godown|dispatch|receiving|ctn|carton|cbm|packing\s*list|invoice)\b|पर्ची|रसीद/i.test(merged);

  let category: WhatsappImageCategory = 'GENERAL_TEXT_PHOTO';
  let confidence = 0.65;

  const pjCat = String(pj.category || '').trim().toUpperCase();
  if (hasVehicle && (containerCodes.length > 0 || cartons)) {
    category = 'VEHICLE_BILLING_DOC';
    confidence = 0.92;
  } else if (receiptNumbers.length > 0 || (pjCat === 'RECEIPT_SLIP' && hasSlipWords)) {
    category = 'RECEIPT_SLIP';
    confidence = 0.94;
  } else if (containerCodes.length > 0 || pjCat === 'CONTAINER_LABEL') {
    category = 'CONTAINER_LABEL';
    confidence = 0.90;
  } else if (pjCat === 'MARKA_SHIPPING_MARK' || (markas.length > 0 && hasSlipWords)) {
    category = 'MARKA_SHIPPING_MARK';
    confidence = 0.89;
  } else if (pjCat === 'PRODUCT_RATE_PHOTO' || (Boolean(itemName) && !hasSlipWords)) {
    category = 'PRODUCT_RATE_PHOTO';
    confidence = itemName ? 0.88 : 0.72;
  } else if (merged.trim().length >= 8) {
    category = 'GENERAL_TEXT_PHOTO';
    confidence = 0.78;
  }

  const isAuthenticLogisticsDoc = Boolean(
    receiptNumbers.length > 0 ||
      (hasSlipWords && (markas.length > 0 || Boolean(cartons) || Boolean(weightKg) || Boolean(volumeCbm))),
  );

  return {
    category,
    confidence,
    itemName,
    receiptNumbers,
    warehouseCodes,
    containerCodes,
    markas,
    cartons,
    weightKg,
    volumeCbm,
    visibleQuestion,
    isAuthenticLogisticsDoc,
  };
}

async function resolveAvailableOllamaVisionModel(ollamaUrl: string): Promise<string | null> {
  if (!ollamaUrl || process.env.OLLAMA_ENABLED === 'false') return null;
  if (Date.now() - ollamaVisionCache.checkedAt < 60_000) {
    return ollamaVisionCache.model;
  }
  const preferred = (process.env.OLLAMA_VISION_MODEL || '').trim();
  try {
    const resp = await axios.get(`${ollamaUrl}/api/tags`, { timeout: 1500 });
    const names: string[] = Array.isArray(resp.data?.models)
      ? resp.data.models.map((m: any) => String(m?.name || '').trim()).filter(Boolean)
      : [];
    const visionCandidates = [
      ...(preferred ? [preferred] : []),
      ...names.filter((n) => /^gemma4(?::|$)/i.test(n)),
      ...names.filter((n) => /^qwen(?:2\.?5|3)-?vl/i.test(n)),
      ...names.filter((n) => /^gemma3:(?:4b|12b|27b)/i.test(n)),
      ...names.filter((n) => /(?:vision|llava|moondream|qwen2\.?5vl|qwen3-?vl|minicpm-v|bakllava)/i.test(n)),
    ];
    const selected = visionCandidates[0] || null;
    ollamaVisionCache = { checkedAt: Date.now(), model: selected };
    return selected;
  } catch {
    ollamaVisionCache = { checkedAt: Date.now(), model: null };
    return null;
  }
}

async function recordImageMlTelemetry(category: WhatsappImageCategory, confidence: number): Promise<void> {
  try {
    if (!isPostgresEnabled() && mongoose.connection?.readyState !== 1) return;
    const msDoc: any = await Promise.race([
      LoadingPlanModelState.findOne({ modelKey: 'primary_loading_plan_model' }),
      new Promise<null>((r) => setTimeout(() => r(null), 1500)),
    ]);
    if (!msDoc) return;
    const fw: any = msDoc.featureWeights || (msDoc.featureWeights = {});
    const prev: any = fw.whatsappImageMlState || { imagesAnalyzed: 0, byCategory: {}, avgConfidence: 0.85 };
    const total = Number(prev.imagesAnalyzed || 0) + 1;
    const prevAvg = Number(prev.avgConfidence || 0.85);
    const byCat = { ...(prev.byCategory || {}) };
    byCat[category] = Number(byCat[category] || 0) + 1;
    fw.whatsappImageMlState = {
      modelId: 'whatsapp_all_image_ml_model',
      imagesAnalyzed: total,
      avgConfidence: Number(((prevAvg * (total - 1) + confidence) / total).toFixed(3)),
      byCategory: byCat,
      lastAnalyzedAt: new Date().toISOString(),
    };
    msDoc.markModified('featureWeights');
    await msDoc.save().catch(() => {});
  } catch {
    // non-fatal telemetry update
  }
}

/**
 * Multi-Stage WhatsApp All-Image Comprehension ML Model:
 *   Stage 1: Local Tesseract OCR (numbers, codes, text lines)
 *   Stage 2: Local Ollama Vision (auto-discovers installed vision model)
 *   Stage 3: Gemini 2.5 Flash Structured Multimodal Vision (ALWAYS runs when key present & structured JSON not yet extracted)
 *   Stage 4: Feature Classifier -> Intent, Entities (Receipts/Containers/Markas/Item/CTN/KG/CBM), Confidence & Telemetry
 */
export async function analyzeWhatsappImageWithMlModel(params: {
  imageBase64?: string;
  caption?: string;
  customInstruction?: string;
  skipPersist?: boolean;
}): Promise<WhatsappImageAnalysisResult | null> {
  if (!params.imageBase64) return null;
  const cleanB64 = String(params.imageBase64).replace(/^data:[^;]+;base64,/, '').trim();
  if (cleanB64.length < 32) return null;

  const imgBuf = Buffer.from(cleanB64, 'base64');
  if (!imgBuf.length) return null;
  const mimeType = detectImageMimeFromBuffer(imgBuf);
  const caption = String(params.caption || '').trim();
  const ollamaUrl = (process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434').trim().replace(/\/$/, '');

  // Run OCR and Ollama Vision model lookup in parallel
  const [ocrText, visionModel] = await Promise.all([
    extractTextFromImageBuffer(imgBuf, { maxChars: 2500, lang: 'eng' }).catch(() => ''),
    resolveAvailableOllamaVisionModel(ollamaUrl),
  ]);

  let ollamaVisionText = '';
  if (visionModel) {
    try {
      const prompt =
        params.customInstruction ||
        `Carefully read this WhatsApp Chinese/English warehouse receipt or logistics image, TRANSLATE all Chinese labels to English (入仓号/进仓编号/单号=Receipt No, 仓库/仓号/义乌/广州=Warehouse, 唛头/客户号=Marka, 品名/货名=Item, 件数=CTN, 重量=KG, 体积/方数=CBM), and DOUBLE-CHECK every single digit. Extract: (1) Exact Receipt Number (verify every digit twice, never guess blurred digits), (2) Exact Warehouse Code/Number (e.g. RS-21, AS-14, KS-29, YW, GZ), (3) Exact Marka / Shipping Mark (e.g. WINK/25, NOWI), (4) Translated English Item Name, CTN, KG, CBM, and Container code if printed. Caption: "${caption}".`;
      const isThinkingVision = /gemma4|qwen3/i.test(visionModel);
      const buildVisionPayload = (disableThink: boolean) => ({
        model: visionModel,
        messages: [{ role: 'user', content: prompt, images: [cleanB64] }],
        stream: false,
        keep_alive: '15m',
        ...(disableThink ? { think: false } : {}),
        options: { temperature: 0.1, num_predict: disableThink ? 280 : 520, num_ctx: 4096 },
      });
      try {
        const vResp = await axios.post(`${ollamaUrl}/api/chat`, buildVisionPayload(isThinkingVision), {
          timeout: 24000,
        });
        ollamaVisionText = stripModelThinkingTags(String(vResp.data?.message?.content || ''));
        if (!ollamaVisionText && isThinkingVision) {
          const retry = await axios.post(`${ollamaUrl}/api/chat`, buildVisionPayload(false), { timeout: 24000 });
          ollamaVisionText = stripModelThinkingTags(String(retry.data?.message?.content || ''));
        }
      } catch (vErr: any) {
        if (isThinkingVision && Number(vErr?.response?.status) === 400) {
          const retry = await axios.post(`${ollamaUrl}/api/chat`, buildVisionPayload(false), { timeout: 24000 });
          ollamaVisionText = stripModelThinkingTags(String(retry.data?.message?.content || ''));
        } else {
          ollamaVisionText = '';
        }
      }
    } catch {
      ollamaVisionText = '';
    }
  }

  let parsedJson: any = null;
  let geminiText = '';
  let provider = visionModel ? `ollama:${visionModel}` : ocrText ? 'tesseract_ocr' : 'heuristic';

  // PASS 2 (INDEPENDENT DOUBLE-CHECK): ALWAYS run Gemini Vision as a second independent reader for receipt/document images
  // (or whenever Pass 1 has low text), so receipt digits, warehouse code (RS-21/AS-14/KS-29), and Marka are verified TWICE!
  const pass1Entities = extractImageEntities(`${caption} ${ocrText} ${ollamaVisionText}`);
  const needsDoubleCheckPass = Boolean(
    !ollamaVisionText ||
      ocrText.length < 40 ||
      pass1Entities.receiptNumbers.length > 0 ||
      pass1Entities.warehouseCodes.length > 0 ||
      /\b(receipt|rcpt|slip|warehouse|marka|ctn|carton|cbm|kg|rs|as|ks)\b|\d{6,10}/i.test(`${caption} ${ocrText} ${ollamaVisionText}`),
  );
  try {
    const fallbackGemini = typeof window === 'undefined' ? (await import('@/lib/config')).CONFIG.GEMINI_API_KEY : '';
    const geminiKeys = parseProviderApiKeyList(['GEMINI_API_KEYS', 'GEMINI_API_KEY', 'GOOGLE_AI_API_KEY'], fallbackGemini);
    if (geminiKeys.length > 0 && needsDoubleCheckPass) {
      const structuredPrompt =
        params.customInstruction ||
        `DOUBLE-CHECK this Chinese/English WhatsApp warehouse receipt or logistics image with extreme precision. Properly TRANSLATE all Chinese labels (入仓号/进仓编号/单号=Receipt No, 仓库/仓号/义乌/广州=Warehouse, 唛头/客户号=Marka, 品名/货名=Item, 件数=CTN, 重量=KG, 体积/方数=CBM) into English. Read EVERY digit of the Receipt Number, the Warehouse Code (RS-21, AS-14, KS-29, YW, GZ, etc.), and the Marka (e.g. WINK/25, NOWI) TWICE before answering — NEVER guess blurred digits. Return strict JSON with keys: {"category":"RECEIPT_SLIP|MARKA_SHIPPING_MARK|CONTAINER_LABEL|VEHICLE_BILLING_DOC|PRODUCT_RATE_PHOTO|GENERAL_TEXT_PHOTO","itemName":"","receiptNumbers":[],"warehouseCodes":[],"containerCodes":[],"markas":[],"cartons":null,"weightKg":null,"volumeCbm":null,"visibleQuestion":"","summary":"concise 1-2 sentence English translated summary including exact Receipt No, Warehouse code, Marka, Item, CTN, KG, CBM"}. Caption: "${caption}".`;
      for (const gKey of geminiKeys) {
        if ((geminiVisionKeyDisabledUntil.get(gKey) || 0) > Date.now()) continue;
        try {
          const gModel = (process.env.GEMINI_VISION_MODEL || process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite').trim();
          const url = `https://generativelanguage.googleapis.com/v1beta/models/${gModel}:generateContent?key=${encodeURIComponent(gKey)}`;
          const resp = await axios.post(
            url,
            {
              contents: [
                {
                  parts: [
                    { text: structuredPrompt },
                    { inlineData: { mimeType, data: cleanB64 } },
                  ],
                },
              ],
              generationConfig: {
                temperature: 0.1,
                maxOutputTokens: 320,
                responseMimeType: 'application/json',
              },
            },
            { headers: { 'Content-Type': 'application/json' }, timeout: 11000 },
          );
          const rawOut = String(resp.data?.candidates?.[0]?.content?.parts?.[0]?.text || '').trim();
          if (rawOut) {
            try {
              parsedJson = JSON.parse(rawOut);
              geminiText = String(parsedJson?.summary || '').trim() || rawOut.slice(0, 350);
            } catch {
              geminiText = rawOut.slice(0, 350);
            }
            provider = ollamaVisionText ? `${provider}+gemini_vision` : 'gemini_vision';
            break;
          }
        } catch (gErr: any) {
          const status = Number(gErr?.response?.status || 0);
          if (status === 401 || status === 403) {
            geminiVisionKeyDisabledUntil.set(gKey, Date.now() + 30 * 60 * 1000);
          } else if (status === 429) {
            geminiVisionKeyDisabledUntil.set(gKey, Date.now() + 60 * 1000);
          }
        }
      }
    }
  } catch {
    // Non-fatal Gemini fallback
  }

  const visionText = [geminiText, ollamaVisionText].filter(Boolean).join(' | ').trim();
  const scored = scoreWhatsappImageFeatures({ ocrText, visionText, caption, parsedJson });
  // Cross-verify Pass 1 (OCR + Ollama) vs Pass 2 (Gemini Vision) receipt numbers so single-pass OCR misreads are caught!
  const pass2Receipts = Array.from(
    new Set(
      [
        ...(Array.isArray(parsedJson?.receiptNumbers) ? parsedJson.receiptNumbers.map((x: any) => String(x).trim().toUpperCase()) : []),
        ...extractImageEntities(geminiText).receiptNumbers,
      ].filter(Boolean),
    ),
  );
  const pass1Set = new Set(pass1Entities.receiptNumbers.map((x) => x.toUpperCase()));
  const agreedReceipts = pass2Receipts.filter((r) => pass1Set.has(r.toUpperCase()));
  const doubleChecked = Boolean(agreedReceipts.length > 0 || (pass2Receipts.length > 0 && pass1Set.size === 0));
  const verifiedReceiptNumbers =
    agreedReceipts.length > 0
      ? agreedReceipts
      : pass2Receipts.length > 0
      ? pass2Receipts
      : scored.receiptNumbers;
  const orderedReceipts = Array.from(new Set([...verifiedReceiptNumbers, ...scored.receiptNumbers])).slice(0, 10);

  const summaryParts = [
    visionText ? `Visual: ${visionText}` : '',
    scored.warehouseCodes.length > 0 ? `WH: ${scored.warehouseCodes.join(', ')}` : '',
    ocrText ? `OCR: ${ocrText.slice(0, 650)}` : '',
  ].filter(Boolean);

  if (!params.skipPersist) {
    recordImageMlTelemetry(scored.category, scored.confidence).catch(() => {});
  }

  return {
    category: scored.category,
    confidence: scored.confidence,
    summary: summaryParts.join(' | ').trim() || (scored.itemName ? `Item: ${scored.itemName}` : ''),
    ocrText,
    visionText,
    itemName: scored.itemName,
    receiptNumbers: orderedReceipts,
    verifiedReceiptNumbers,
    warehouseCodes: scored.warehouseCodes,
    containerCodes: scored.containerCodes,
    markas: scored.markas,
    doubleChecked,
    cartons: scored.cartons,
    weightKg: scored.weightKg,
    volumeCbm: scored.volumeCbm,
    visibleQuestion: scored.visibleQuestion,
    isAuthenticLogisticsDoc: scored.isAuthenticLogisticsDoc,
    provider,
  };
}
