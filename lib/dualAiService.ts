import axios from 'axios';
import ApiUsageLog from '@/models/ApiUsageLog';
import { executeBalancedAiCompletion } from '@/lib/aiGatewayBalancer';

const GROQ_FAILOVER_MODELS = ['openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'qwen/qwen3.8-27b'];

/**
 * Universal Multi-Engine Caller (Balanced via AiGatewayBalancerModel):
 * Proactively checks RPM/OTPM headroom, cooldowns, latency EMA & prompt cache across
 * Groq (`openai/gpt-oss-120b`, `openai/gpt-oss-20b`), xAI Grok, NVIDIA Nemotron, and Gemini
 * BEFORE firing API requests, eliminating 429 spikes & 12s stalls.
 */
export async function executeDualAiCompletion(params: {
  systemPrompt: string;
  userPrompt: string;
  temperature?: number;
  maxTokens?: number;
  actionContext?: string;
  preferLocal?: boolean;
}): Promise<{ text: string; provider: 'groq' | 'xai' | 'nvidia' | 'gemini' | 'claude' | 'ollama' | 'none' }> {
  const res = await executeBalancedAiCompletion({
    systemPrompt: params.systemPrompt,
    userPrompt: params.userPrompt,
    temperature: params.temperature,
    maxTokens: params.maxTokens,
    actionContext: params.actionContext,
    preferLocal: params.preferLocal,
  });
  return { text: res.text, provider: res.provider };
}

export interface IShipmentDetailItem {
  receipt: string;
  container: string;
  commodity: string;
  status: string;
  isDelivered?: boolean;
  deliveryDate?: string;
  portDate?: string;
  rawEta?: string;
  eta?: string;
  warehouse?: string;
  quantity?: number;
  loadedQuantity?: number;
  remainingQuantity?: number;
  loadingDate?: string;
  currentLocation?: string;
  vesselName?: string;
  mlPredictedEta?: string;
  mlConfidenceNote?: string;
  bisRequired?: boolean;
  clearanceRiskPct?: number;
  movementStatus?: string;
  loadingPlanQueueNote?: string;
}

/**
 * Human-sounding, empathetic customer query answer generator
 * Strictly verifies current status against database records, compares with today's date,
 * blends ML model transit/loading intelligence, and mirrors customer language warmly.
 */
export async function generateHumanCustomerReply(params: {
  customerName?: string;
  receiptNo: string;
  marka?: string;
  customerMessage: string;
  todayDate?: string;
  shipmentDetails?: IShipmentDetailItem[];
  smartExcuse?: string;
  newsContext?: string;
  mlExperienceContext?: string;
  commodity?: string;
  containerNo?: string;
  portDate?: string;
  eta?: string;
  status?: string;
}): Promise<string> {
  const {
    customerName,
    receiptNo,
    marka,
    customerMessage,
    todayDate = new Date().toISOString().slice(0, 10),
    shipmentDetails = [],
    smartExcuse,
    newsContext,
    mlExperienceContext,
    commodity,
    containerNo,
    portDate,
    eta,
    status = 'In Transit',
  } = params;

  // Detect language of customerMessage for strict mirroring
  const isDevanagari = /[\u0900-\u097F]/.test(customerMessage);
  const isHinglish = !isDevanagari && /\b(mera|meri|maal|mala|kitna|kitana|kab|kahan|kya|kiya|hai|aayega|aayegi|bhai|sir|nahi|ho|gaya|milega|batao|dena|karo|bhej)\b/i.test(customerMessage);
  const detectedLang = isDevanagari ? 'Hindi (Devanagari)' : (isHinglish ? 'Hinglish (Roman Hindi)' : 'English');

  const greeting = isDevanagari
    ? (customerName ? `नमस्ते ${customerName} जी,` : 'नमस्ते,')
    : (isHinglish
      ? (customerName ? `Namaste ${customerName} ji,` : 'Namaste ji,')
      : (customerName ? `Dear ${customerName},` : 'Hello,'));

  // Format verified shipment & warehouse split items with live + ML model signals
  let shipmentsSummaryText = '';
  if (shipmentDetails.length > 0) {
    shipmentsSummaryText = shipmentDetails
      .map((s, i) => {
        const parts: string[] = [
          `${i + 1}. Receipt #${s.receipt} (${s.container}${s.warehouse ? ` • WH: ${s.warehouse}` : ''}, Commodity: ${s.commodity}${s.quantity ? `, ${s.quantity} CTN` : ''}) -> Current Status: ${s.status}`,
        ];
        if (s.isDelivered || s.deliveryDate) {
          parts.push(`[ALREADY DELIVERED on ${s.deliveryDate || 'recorded date'}]`);
        } else if (s.remainingQuantity && s.remainingQuantity > 0 && /warehouse/i.test(s.status)) {
          parts.push(`[In China Warehouse: ${s.remainingQuantity} CTN remaining | ${s.movementStatus || 'Cleared'}${s.clearanceRiskPct !== undefined ? ` | Customs Risk ${s.clearanceRiskPct}%` : ''}${s.loadingPlanQueueNote ? ` | ${s.loadingPlanQueueNote}` : ''}]`);
        } else {
          parts.push(`[Loaded: ${s.loadingDate || 'Scheduled'} | Carrier ETA: ${s.eta || 'Pending'}${s.mlPredictedEta ? ` | ML Predicted ETA: ${s.mlPredictedEta}` : ''}${s.currentLocation ? ` | Location: ${s.currentLocation}` : ''}${s.mlConfidenceNote ? ` | ${s.mlConfidenceNote}` : ''}]`);
        }
        return parts.join(' ');
      })
      .join('\n');
  } else {
    shipmentsSummaryText = `Receipt #${receiptNo} (Container: ${containerNo || 'Scheduled'}, Commodity: ${commodity || 'General Cargo'}) -> Current Status: ${status} [ETA: ${eta || 'Under tracking'}, Port: ${portDate || 'En route'}]`;
  }

  const allDelivered =
    shipmentDetails.length > 0
      ? shipmentDetails.every((s) => s.isDelivered || s.status.toLowerCase().includes('deliver'))
      : status.toLowerCase().includes('deliver');

  const systemPrompt = `You are a seasoned, warm Senior Operations Specialist at US International Logistics (China-to-India Sea/Land Freight & Customs).
Write a helpful, reassuring reply with genuine human warmth—not robotic—grounded in our live container tracking updates and ML route experience.

CRITICAL INSTRUCTIONS & CHAT POLICY:
1. TODAY'S EXACT DATE IS: ${todayDate}. Compare all loading dates, ETAs, and delivery dates strictly against today.
2. VERIFIED STATUS & SPLIT HANDLING:
   - IF ALREADY DELIVERED: Confirm warmly with the exact delivery date and container number (${todayDate} vs deliveryDate). Never give a future ETA for already delivered goods.
   - IF STILL IN CHINA WAREHOUSE / PARTLY LOADED: State clearly which cartons are already loaded in which container (with ETA) and confirm the remaining cartons are safely in the China warehouse, sharing realistic container-loading readiness based on customs clearance & our ML loading schedule.
   - IF IN TRANSIT / DELAYED AT PORT: Explain calmly with real experienced port/customs operational insight (customs RMS checks, Nhava Sheva/Mundra berth sequencing, transshipment, or ICEGATE clearance windows) plus realistic upcoming ETA windows.
${mlExperienceContext ? `   - Live ML Model Experience & Transit Calibration: "${mlExperienceContext}"` : ''}
${smartExcuse ? `   - Verified Logistics Context: "${smartExcuse}"` : ''}
${newsContext ? `   - Live Port / Trade News: "${newsContext}"` : ''}
3. STRICT LANGUAGE MIRRORING (MANDATORY):
   - Customer wrote in: ${detectedLang}.
   - Reply ONLY in ${detectedLang} (warm natural English for English; polite Devanagari Hindi for Hindi; natural Roman Hinglish for Hinglish).
4. HUMAN TOUCH & STRICT 5-TO-20 WORD LIMIT (MANDATORY):
   - NEVER use rigid slogans like "45 days standard time".
   - STRICTLY FORBIDDEN TO EXPOSE INTERNAL TERMS: NEVER mention "ML model", "active ML plans", "risk %", "FIFO queue", or "AI".
   - REPLY LENGTH MUST BE STRICTLY BETWEEN 5 AND 20 WORDS TOTAL (1 crisp natural human sentence ONLY — NEVER exceed 20 words!).
   - Verify Delivered vs In Transit vs In China Warehouse accurately before writing, mentioning the exact container (e.g. USSI-301) or origin warehouse cleanly within those 5–20 words.`;

  const userPrompt = `Customer Inquiry: "${customerMessage}"
Customer Name / Marka: ${customerName || marka || 'Client'}
Detected Customer Language: ${detectedLang}
Today's Date: ${todayDate}
Are All Shipments Already Delivered?: ${allDelivered ? 'YES' : 'NO'}

Live Database + ML Tracking Details:
${shipmentsSummaryText}

Write ONE natural human-touch sentence in ${detectedLang} strictly between 5 and 20 words total (max 20 words).`;

  const { text } = await executeDualAiCompletion({
    systemPrompt,
    userPrompt,
    temperature: 0.3,
    maxTokens: 500,
    actionContext: 'customer_query_reply',
  });

  const enforceWordWindow = (raw: string): string => {
    const clean = String(raw || '').replace(/\s+/g, ' ').trim();
    if (!clean) return '';
    const words = clean.split(' ').filter(Boolean);
    if (words.length <= 20) return clean;
    // Prefer ending on first complete sentence if within 5..20 words
    const firstSentence = clean.split(/(?<=[.!?।])\s+/)[0]?.trim() || '';
    const fsWords = firstSentence.split(' ').filter(Boolean);
    if (fsWords.length >= 5 && fsWords.length <= 20) return firstSentence;
    const sliced = words.slice(0, 20).join(' ').replace(/[,;:\-]+$/, '');
    return /[.!?।]$/.test(sliced) ? sliced : `${sliced}.`;
  };

  if (text) {
    const bounded = enforceWordWindow(text);
    if (bounded.split(/\s+/).filter(Boolean).length >= 5) return bounded;
  }

  // Verified 5-to-20 word deterministic fallback if AI is offline
  if (detectedLang === 'English') {
    if (allDelivered) {
      return `${greeting} Receipt #${receiptNo} is already delivered cleanly on record. Thank you!`;
    }
    return `${greeting} Receipt #${receiptNo} is safe and moving smoothly on schedule; update follows soon.`;
  }

  if (detectedLang === 'Hinglish (Roman Hindi)') {
    if (allDelivered) {
      return `${greeting} Receipt #${receiptNo} records ke hisaab se pehle hi deliver ho chuki hai. Dhanyawad!`;
    }
    return `${greeting} Receipt #${receiptNo} bilkul surakshit hai aur process mein hai, jaldi update milega.`;
  }

  if (allDelivered) {
    return `${greeting} रसीद #${receiptNo} रिकॉर्ड्स के अनुसार पहले ही सुरक्षित डिलीवर हो चुकी है। धन्यवाद!`;
  }

  return `${greeting} रसीद #${receiptNo} का माल पूरी तरह सुरक्षित है और प्रक्रिया में है, जल्द अपडेट मिलेगा।`;
}

/**
 * High-accuracy translation using Dual AI (NVIDIA + Gemini) for Chinese cargo descriptions
 */
export async function translateTextWithDualAi(
  text: string,
  from: string = 'zh-CN',
  to: string = 'en'
): Promise<{ translated: string; provider: string }> {
  const clean = text.trim();
  if (!clean) return { translated: '', provider: 'none' };

  const systemPrompt = `You are a professional logistics and customs translation engine for China-to-India international freight.
Translate the input accurately from ${from} to ${to}.
Provide only the exact translated English cargo description. No explanations or extra text.`;

  const { text: translated, provider } = await executeDualAiCompletion({
    systemPrompt,
    userPrompt: clean,
    temperature: 0.1,
    maxTokens: 100,
    actionContext: 'dual_ai_translation',
  });

  if (translated) {
    return { translated, provider: provider === 'nvidia' ? 'NVIDIA AI Nemotron' : 'Google Gemini AI' };
  }

  return { translated: clean, provider: 'fallback' };
}
