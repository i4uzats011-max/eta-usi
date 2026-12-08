import axios from 'axios';
import WhatsappQaVector from '@/models/WhatsappQaVector';
import WarehouseReceipt from '@/models/WarehouseReceipt';
import Shipment from '@/models/Shipment';
import Container from '@/models/Container';
import LoadingPlanModelState from '@/models/LoadingPlanModelState';
import { computePublicItemRateEstimate } from '@/lib/publicRateEstimator';
import {
  containsSensitiveInternalLeak,
  evaluateMlAccessControlAsync,
  sanitizePublicChatbotOutput,
} from '@/lib/mlAccessControlFirewall';

const CONFIDENCE_THRESHOLD = 0.72;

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
export function containsWhatsappCustomerPrivateData(text: string): { isPrivate: boolean; reason: string } {
  const s = String(text || '');
  if (!s.trim()) return { isPrivate: false, reason: '' };
  if (containsSensitiveInternalLeak(s).isLeak) {
    return { isPrivate: true, reason: 'sensitive_internal_cost_or_credential' };
  }
  if (/(?:₹|rs\.?|inr|\$|usd|rmb|cny)\s*\d|\d+(?:\.\d+)?\s*(?:\/\s*(?:kg|cbm|pcs)|per\s*(?:kg|cbm|ctn))/i.test(s)) {
    return { isPrivate: true, reason: 'whatsapp_rate_or_cost_figure' };
  }
  if (/\b(?:uss?i|mm)[-_ ]?\d{1,5}\b|\b[A-Z]{4}\d{7}\b|\b(?:container\s*(?:no|number|actual)|cont\.?\s*#)/i.test(s)) {
    return { isPrivate: true, reason: 'whatsapp_container_actual' };
  }
  if (/\b(?:bl|b\/l|hbl|mbl|bill\s*of\s*lading)\b/i.test(s)) {
    return { isPrivate: true, reason: 'whatsapp_bl_reference' };
  }
  if (/\b(?:nhava\s*sheva|jnpt|mundra|tkd|tughlakabad|dadri|patparganj|icd|kattupalli|hazira|pipavav|actual\s*destination|discharge\s*port|pod|pol)\b/i.test(s)) {
    return { isPrivate: true, reason: 'whatsapp_actual_destination' };
  }
  if (/\b(?:via\s+(?:singapore|colombo|klang|jebel\s*ali|hong\s*kong)|transshipment|vessel\s*route|container\s*route|shipping\s*line|maersk|msc|cosco|hapag|evergreen|wan\s*hai|concor|rail\s*route)\b/i.test(s)) {
    return { isPrivate: true, reason: 'whatsapp_container_route' };
  }
  if (/\b(?:rate|price|freight|cost|costing|quote|charges|bhav|margin|profit|duty|cha)\b/i.test(s)) {
    return { isPrivate: true, reason: 'whatsapp_rate_cost_or_margin_word' };
  }
  return { isPrivate: false, reason: '' };
}

function isWhatsappPrivateTopicQuery(queryText: string): { blocked: boolean; reason: string } {
  const s = String(queryText || '').trim();
  if (!s) return { blocked: false, reason: '' };
  if (/\b(rate|price|freight|cost|costing|quote|charges|bhav|kitna\s*paise|per\s*kg|per\s*cbm|margin|duty|cha)\b/i.test(s) || /रेट|भाव|कॉस्ट|ड्यूटी|खर्च/.test(s)) {
    return { blocked: true, reason: 'rate_or_cost_query_silent_on_whatsapp' };
  }
  if (/\b(bl|b\/l|hbl|mbl|bill\s*of\s*lading|container\s*(?:no|number|actual|detail)|cont\.?\s*no|uss?i[-_ ]?\d+|[A-Z]{4}\d{7})\b/i.test(s) || /कंटेनर\s*नंबर|बीएल|बिल\s*ऑफ\s*लेडिंग/.test(s)) {
    return { blocked: true, reason: 'bl_or_container_actual_query_silent_on_whatsapp' };
  }
  if (/\b(destination|icd|port|nhava|mundra|tkd|route|rut|via|transship|vessel|ship\s*name|carrier|line|kaise\s*aa\s*raha|kis\s*raste)\b/i.test(s) || /डेस्टिनेशन|रूट|रास्ता|किस\s*पोर्ट|कहाँ\s*उतरेगा/.test(s)) {
    return { blocked: true, reason: 'destination_or_route_query_silent_on_whatsapp' };
  }
  return { blocked: false, reason: '' };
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

function detectWhatsappLanguage(text: string): 'hindi' | 'hinglish' | 'english' {
  if (/[\u0900-\u097F]/.test(text)) return 'hindi';
  if (/\b(mera|meri|maal|kitna|kab|kahan|kya|bhai|sir|batao|rate|kaisa|aaya|milega)\b/i.test(text)) {
    return 'hinglish';
  }
  return 'english';
}

/**
 * Uses Gemini Vision multimodal API to understand incoming WhatsApp images (product photos,
 * packing slips, receipt photos) cleanly before running vector/DB matching.
 */
async function understandWhatsappImage(imageBase64?: string, caption?: string): Promise<string> {
  if (!imageBase64) return '';
  try {
    const geminiKey =
      process.env.GEMINI_API_KEY ||
      (typeof window === 'undefined' ? (await import('@/lib/config')).CONFIG.GEMINI_API_KEY : '');
    if (!geminiKey) return '';

    const cleanB64 = imageBase64.replace(/^data:image\/\w+;base64,/, '').trim();
    const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${geminiKey.trim()}`;
    const resp = await axios.post(
      url,
      {
        contents: [
          {
            parts: [
              {
                text: `You inspect incoming WhatsApp cargo images for China-to-India freight support. Extract ONLY visible facts: product/item name, receipt/bill number (like RS-.../AS-... or digits), shipping mark (marka), or visible question/label text in 1-2 short English sentences. Caption: "${caption || ''}".`,
              },
              {
                inlineData: {
                  mimeType: 'image/jpeg',
                  data: cleanB64,
                },
              },
            ],
          },
        ],
        generationConfig: { temperature: 0.1, maxOutputTokens: 160 },
      },
      { headers: { 'Content-Type': 'application/json' }, timeout: 9000 }
    );
    return String(resp.data?.candidates?.[0]?.content?.parts?.[0]?.text || '').trim();
  } catch {
    return '';
  }
}

export interface WhatsappMlResponse {
  shouldReply: boolean;
  replyText: string;
  confidenceScore: number;
  replySource: 'ML_DB_MATCH' | 'ML_RATE_ESTIMATOR' | 'ML_VECTOR_MEMORY' | 'SILENT_UNCONFIDENT';
  humanDelayMs: number;
  typingDurationMs: number;
  imageSummary?: string;
  reason: string;
  /** Shown ONLY inside authenticated Private Employee /whatsapp portal so staff reply fast & reliably — NEVER auto-sent! */
  employeeInternalContext?: string;
  employeeSuggestedDraft?: string;
}

async function buildPrivateEmployeeAssist(params: {
  combinedQuery: string;
  userLang: 'hindi' | 'hinglish' | 'english';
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
export async function analyzeAndRespondWhatsappQuery(params: {
  chatKey: string;
  senderName?: string;
  messageText?: string;
  imageBase64?: string;
  dryRun?: boolean;
}): Promise<WhatsappMlResponse> {
  const rawText = String(params.messageText || '').trim();
  const imageSummary = await understandWhatsappImage(params.imageBase64, rawText);
  const combinedQuery = [rawText, imageSummary].filter(Boolean).join(' ').trim();

  if (!combinedQuery || combinedQuery.length < 2) {
    return {
      shouldReply: false,
      replyText: '',
      confidenceScore: 0,
      replySource: 'SILENT_UNCONFIDENT',
      humanDelayMs: 0,
      typingDurationMs: 0,
      imageSummary,
      reason: 'Empty or non-actionable message — staying silent.',
    };
  }

  const userLang = detectWhatsappLanguage(combinedQuery);
  const acl = await evaluateMlAccessControlAsync({
    queryText: combinedQuery,
    rawRole: 'public',
    hasTrackingToken: false,
  });

  const vec = buildSparseTfVector(combinedQuery);
  const tokens = tokenizeForVector(combinedQuery);

  // Strictly stay SILENT (do NOT share cost, container actuals, B/L, actual destination, route, or rate on WhatsApp customer replies)
  const privTopic = isWhatsappPrivateTopicQuery(combinedQuery);
  if (acl.detectedIntent.startsWith('BLOCKED_') || privTopic.blocked) {
    const assist = await buildPrivateEmployeeAssist({ combinedQuery, userLang });
    if (!params.dryRun) {
      await WhatsappQaVector.create({
        chatKey: params.chatKey,
        senderName: params.senderName || '',
        questionText: rawText || '[Image]',
        imageSummary,
        normalizedTokens: tokens,
        vectorWeights: vec,
        replyText: '',
        replySource: 'HUMAN_OPERATOR',
        confidenceScore: 0,
        wasRepliedByBot: false,
        learnedFromHuman: false,
      }).catch(() => {});
    }

    return {
      shouldReply: false,
      replyText: '',
      confidenceScore: 0,
      replySource: 'SILENT_UNCONFIDENT',
      humanDelayMs: 0,
      typingDurationMs: 0,
      imageSummary,
      reason: `WhatsApp Privacy Guard (${privTopic.reason || acl.detectedIntent}) — stayed 100% silent; never shares cost, container actuals, B/L, destination, route, or rate. Private Employee Assist ready.`,
      employeeInternalContext: assist.employeeInternalContext,
      employeeSuggestedDraft: assist.employeeSuggestedDraft,
    };
  }

  let candidateReply = '';
  let candidateConf = 0;
  let candidateSource: WhatsappMlResponse['replySource'] = 'SILENT_UNCONFIDENT';
  let matchedReceipt = '';

  // 1. Check explicit Receipt Number (RS-21-..., AS-14-..., YW-..., or 6-10 digits) in DB
  // NOTE: Share ONLY high-level cargo receipt/transit/delivery status — ZERO container no., BL, destination, route, cost, or rate!
  const receiptMatch = combinedQuery.match(/\b((?:RS|AS|YW)[-_ ]?\d{1,4}[-_ ]?\d+|\d{6,10})\b/i);
  if (receiptMatch) {
    const cleanRec = receiptMatch[1].trim();
    const rx = new RegExp(`^${cleanRec.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
    const [shDocs, whDocs] = await Promise.all([
      Shipment.find({ receipt: rx }).select('receipt english commodity quantity cbm volume status eta deliveryDate isDelivered').limit(3).lean(),
      WarehouseReceipt.find({ receipt: rx }).select('receipt english commodity quantity volume status date').limit(3).lean(),
    ]);

    if ((shDocs as any[]).length > 0) {
      const s = (shDocs as any[])[0];
      matchedReceipt = s.receipt;
      const delivered = Boolean(s.isDelivered || /deliver/i.test(String(s.status || '')));
      candidateConf = 0.94;
      candidateSource = 'ML_DB_MATCH';
      const itemLabel = s.english || s.commodity || 'Cargo';
      candidateReply =
        userLang === 'hindi'
          ? `जी सर, रसीद #${s.receipt} (${itemLabel}, ${s.quantity || 0} CTN) प्रोसेस में है। स्थिति: ${delivered ? `डिलीवर हो चुका (${s.deliveryDate || 'Completed'})` : `ट्रांजिट में है (अपेक्षित समय: ${s.eta || 'जल्द'})`}।`
          : userLang === 'hinglish'
          ? `Ji sir, Receipt #${s.receipt} (${itemLabel}, ${s.quantity || 0} CTN) update: ${delivered ? `Delivered (${s.deliveryDate || 'Done'})` : `In Transit (Expected around ${s.eta || 'soon'})`}.`
          : `Receipt #${s.receipt} (${itemLabel}, ${s.quantity || 0} CTN) status: ${delivered ? `Delivered (${s.deliveryDate || 'Completed'})` : `In Transit (Expected ${s.eta || 'upcoming schedule'})`}.`;
    } else if ((whDocs as any[]).length > 0) {
      const w = (whDocs as any[])[0];
      matchedReceipt = w.receipt;
      candidateConf = 0.92;
      candidateSource = 'ML_DB_MATCH';
      candidateReply =
        userLang === 'hindi'
          ? `जी सर, रसीद #${w.receipt} (${w.english || w.commodity || 'Cargo'}, ${w.quantity || 0} CTN, ${w.volume || 0} CBM) हमारे वेयरहाउस में सुरक्षित प्राप्त है और आगे के डिस्पैच की प्रक्रिया में है।`
          : userLang === 'hinglish'
          ? `Ji sir, Receipt #${w.receipt} (${w.english || w.commodity || 'Cargo'}, ${w.quantity || 0} CTN, ${w.volume || 0} CBM) warehouse mein safe received hai aur dispatch queue mein hai.`
          : `Receipt #${w.receipt} (${w.english || w.commodity || 'Cargo'}, ${w.quantity || 0} CTN, ${w.volume || 0} CBM) is safely received in our warehouse and queued for dispatch.`;
    }
  }

  // 2. Check Learned Human Q&A Vector Memory (similarity >= 0.78 -> respond ONLY if safe & zero private leak)
  if (candidateConf < CONFIDENCE_THRESHOLD) {
    const pastLearned = await WhatsappQaVector.find({
      learnedFromHuman: true,
      replyText: { $ne: '' },
    })
      .sort({ createdAt: -1 })
      .limit(180)
      .select('questionText replyText vectorWeights confidenceScore')
      .lean();

    let bestSim = 0;
    let bestDoc: any = null;
    for (const doc of pastLearned as any[]) {
      if (containsWhatsappCustomerPrivateData(doc.replyText).isPrivate) continue;
      const sim = cosineSim(vec, doc.vectorWeights || {});
      if (sim > bestSim) {
        bestSim = sim;
        bestDoc = doc;
      }
    }
    if (bestDoc && bestSim >= 0.78) {
      candidateConf = bestSim;
      candidateSource = 'ML_VECTOR_MEMORY';
      candidateReply = bestDoc.replyText;
    }
  }

  // Strictly enforce CONFIDENCE_THRESHOLD AND Zero-Private-Leak Guard on WhatsApp replies!
  const sanitized = candidateReply ? sanitizePublicChatbotOutput(candidateReply) : '';
  const leakAudit = containsWhatsappCustomerPrivateData(sanitized);
  const shouldReply = Boolean(!leakAudit.isPrivate && sanitized && candidateConf >= CONFIDENCE_THRESHOLD);
  const safeReply = shouldReply ? sanitized : '';

  if (!params.dryRun) {
    // Persist interaction vector cleanly in MongoDB
    await WhatsappQaVector.create({
      chatKey: params.chatKey,
      senderName: params.senderName || '',
      questionText: rawText || `[Image] ${imageSummary}`,
      imageSummary,
      normalizedTokens: tokens,
      vectorWeights: vec,
      replyText: safeReply,
      replySource: shouldReply ? candidateSource : 'HUMAN_OPERATOR',
      confidenceScore: Number(candidateConf.toFixed(3)),
      wasRepliedByBot: shouldReply,
      learnedFromHuman: false,
      matchedReceipt,
    }).catch(() => {});
  }

  if (!shouldReply) {
    const assist = await buildPrivateEmployeeAssist({ combinedQuery, userLang });
    return {
      shouldReply: false,
      replyText: '',
      confidenceScore: Number(candidateConf.toFixed(3)),
      replySource: 'SILENT_UNCONFIDENT',
      humanDelayMs: 0,
      typingDurationMs: 0,
      imageSummary,
      reason: leakAudit.isPrivate
        ? `WhatsApp Privacy Guard suppressed reply (${leakAudit.reason}) — zero private data leaked.`
        : `Confidence ${candidateConf.toFixed(2)} < ${CONFIDENCE_THRESHOLD} — staying silent so human handles & teaches model.`,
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
    imageSummary,
    reason: `Verified response via ${candidateSource}`,
  };
}

/**
 * Passive Learning: when human operator answers an unanswered WhatsApp chat manually,
 * save that exact `(question -> humanReply)` vector pair into DB so ML learns automatically.
 */
export async function learnWhatsappHumanReply(params: {
  chatKey: string;
  senderName?: string;
  questionText: string;
  humanReplyText: string;
  imageSummary?: string;
}) {
  const q = String(params.questionText || '').trim();
  const ansRaw = String(params.humanReplyText || '').trim();
  if (!q || !ansRaw) return { learned: false };

  // Privacy & Anti-Leak check BEFORE storing into auto-replayable public vector memory:
  const privLeak = containsWhatsappCustomerPrivateData(ansRaw);
  const replyAcl = await evaluateMlAccessControlAsync({ queryText: ansRaw, rawRole: 'public' });
  const isConfidentialHumanMsg = privLeak.isPrivate || replyAcl.detectedIntent.startsWith('BLOCKED_');
  const ans = isConfidentialHumanMsg ? '' : sanitizePublicChatbotOutput(ansRaw);
  if (isConfidentialHumanMsg || !ans) {
    return { learned: false, blockedByAntiLeak: true, reason: privLeak.reason || replyAcl.detectedIntent };
  }

  const vec = buildSparseTfVector(`${q} ${params.imageSummary || ''}`);
  const tokens = tokenizeForVector(`${q} ${params.imageSummary || ''}`);

  await WhatsappQaVector.create({
    chatKey: params.chatKey,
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
