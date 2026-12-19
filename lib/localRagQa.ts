import { connectToDatabase } from '@/lib/mongodb';
import { pgQuery, isPostgresEnabled } from '@/lib/postgres';
import ReceiptTracking from '@/models/ReceiptTracking';
import { resolveLiveReceiptsForTrackingDoc } from '@/lib/liveTrackingResolver';
import { executeBalancedAiCompletion, type AiProviderName } from '@/lib/aiGatewayBalancer';
import { extractPdfTextWithFallback, type PdfExtractResult } from '@/lib/pdfExtractor';
import { searchLiveWeb, type WebSearchSnippet } from '@/lib/webSearchTool';
import {
  buildAccessDeniedCalculationReply,
  containsSensitiveInternalLeak,
  evaluateMlAccessControlAsync,
  sanitizePublicChatbotOutput,
} from '@/lib/mlAccessControlFirewall';
import { computePublicItemRateEstimate } from '@/lib/publicRateEstimator';
import {
  decodeSundayKiteContainer,
  isRawInternalContainerQuery,
  maskContainerForPublic,
} from '@/lib/sundayKiteContainer';

export interface RagQaRequest {
  question: string;
  isAuthenticated: boolean;
  userRole?: string | null;
  trackingToken?: string | null;
  pdfBuffer?: Buffer | null;
  pdfText?: string | null;
  useWebSearch?: boolean;
  persistWebUpdates?: boolean;
  preferLocalOllama?: boolean;
  modelOverride?: string | null;
}

export interface RagQaResponse {
  success: boolean;
  scope: 'public_token_scoped' | 'public_rate_only' | 'internal_full_db';
  answer: string;
  provider: AiProviderName | 'rules-engine' | 'ml-firewall' | 'none';
  modelUsed?: string;
  latencyMs: number;
  matchedCounts: {
    receipts: number;
    shipments: number;
    containers: number;
    hsns: number;
    tradeNews: number;
    webResults: number;
  };
  pdfExtracted?: Pick<PdfExtractResult, 'method' | 'pageImagesOcred'> & { chars: number };
  webResults?: WebSearchSnippet[];
  savedWebUpdatesCount?: number;
  securityBlocked?: boolean;
  error?: string;
}

const STOP_WORDS = new Set([
  'what', 'when', 'where', 'which', 'whose', 'whom', 'about', 'please', 'tell', 'show', 'give',
  'find', 'check', 'status', 'latest', 'update', 'information', 'details', 'container', 'receipt',
  'from', 'with', 'this', 'that', 'these', 'those', 'have', 'has', 'had', 'will', 'would', 'could',
  'should', 'mera', 'meri', 'mere', 'kab', 'kahan', 'kya', 'kaun', 'kitna', 'kitne', 'batao',
  'bataye', 'bataiye', 'hai', 'hain', 'ka', 'ki', 'ke', 'ko', 'mein', 'par', 'aur', 'the', 'and',
  'for', 'are', 'not', 'pdf', 'read', 'summarize', 'explain',
]);

function detectQuestionLang(text: string): 'hindi' | 'hinglish' | 'english' {
  if (/[\u0900-\u097F]/.test(text)) return 'hindi';
  if (/\b(mera|meri|maal|mala|kitna|kitne|kab|kahan|kya|hai|hain|aayega|bhai|sir|batao|dena|karo|nahi|milega)\b/i.test(text)) {
    return 'hinglish';
  }
  return 'english';
}

function extractQuerySignals(question: string) {
  const receiptTokens = Array.from(
    new Set(
      (question.match(/\b(?:rs|as|yw|sh|uk|ghm)[-_ ]?\d{2,10}\b|\b\d{6,10}\b/gi) || [])
        .map((s) => s.trim())
        .slice(0, 6),
    ),
  );
  const containerTokens = Array.from(
    new Set(
      (question.match(/\b(?:ussi[-_ ]?\d{2,5}|[A-Z]{4}\d{7})\b/gi) || [])
        .map((s) => s.trim())
        .slice(0, 6),
    ),
  );
  const hsnTokens = Array.from(
    new Set(
      (question.match(/\b\d{4,8}\b/g) || [])
        .filter((d) => !receiptTokens.some((r) => r.includes(d)))
        .slice(0, 4),
    ),
  );
  const words = question
    .replace(/[^\p{L}\p{N}\-_ ]+/gu, ' ')
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 3 && !STOP_WORDS.has(w.toLowerCase()))
    .slice(0, 6);

  return { receiptTokens, containerTokens, hsnTokens, words };
}

function asksForRestrictedPublicContainer(text: string): boolean {
  const q = text.toLowerCase();
  return (
    /\b(?:actual\s*container|real\s*container|original\s*container|iso\s*container|container\s*(?:no|number)|serial|b\/?l\s*(?:no|number)|bill\s*of\s*lading|discharge\s*port|destination\s*port|clearance\s*(?:port|station|icd)|khatuwas|cmlp|garhi\s*harsaru|tugh?lakabad|dadri|nhava\s*sheva|mundra|pipavav|jnpt|exact\s*location|gps)\b/i.test(
      q,
    ) ||
    /(?:असली|वास्तविक|एक्चुअल)\s*कंटेनर|(?:खाटूवास|क्लीयरेंस\s*(?:कहाँ|कहां|पोर्ट)|कौन\s*से\s*पोर्ट)/i.test(q) ||
    isRawInternalContainerQuery(text) ||
    /\bussi[-_ ]?\d{1,5}\b/i.test(text)
  );
}

async function runPublicScopedRagQa(
  req: RagQaRequest,
  t0: number,
  userLang: 'hindi' | 'hinglish' | 'english',
): Promise<RagQaResponse> {
  const question = req.question.trim();
  const hasToken = Boolean(req.trackingToken && req.trackingToken.trim());

  const acl = await evaluateMlAccessControlAsync({
    queryText: question,
    rawRole: 'public',
    hasTrackingToken: hasToken,
  });

  if (acl.detectedIntent.startsWith('BLOCKED_')) {
    return {
      success: true,
      scope: hasToken ? 'public_token_scoped' : 'public_rate_only',
      answer: buildAccessDeniedCalculationReply({ userLang, classification: acl }),
      provider: 'ml-firewall',
      latencyMs: Date.now() - t0,
      matchedCounts: { receipts: 0, shipments: 0, containers: 0, hsns: 0, tradeNews: 0, webResults: 0 },
      securityBlocked: true,
    };
  }

  if (asksForRestrictedPublicContainer(question)) {
    const blockedMsg =
      userLang === 'hindi'
        ? 'सुरक्षा नीति के अनुसार वास्तविक कंटेनर नंबर, ISO सीरियल, B/L या डिस्चार्ज पोर्ट पब्लिक लिंक में साझा नहीं किए जाते हैं। आप अपने लिंक पर दिख रहे पब्लिक कंटेनर कोड (SUNDAYKITE) व डिलीवरी स्टेटस की जानकारी देख सकते हैं।'
        : userLang === 'hinglish'
        ? 'Security policy ke mutabik actual container number, ISO serial, B/L ya port details public link par share nahi ki ja sakti. Aap apne link par dikh rahe public container code aur status ki jankari dekh sakte hain.'
        : 'Under confidentiality rules, actual internal container numbers, ISO serials, B/L numbers, and ports are strictly restricted and never shared on public links. Only your masked public container reference and delivery ETA are shown.';

    return {
      success: true,
      scope: hasToken ? 'public_token_scoped' : 'public_rate_only',
      answer: blockedMsg,
      provider: 'ml-firewall',
      latencyMs: Date.now() - t0,
      matchedCounts: { receipts: 0, shipments: 0, containers: 0, hsns: 0, tradeNews: 0, webResults: 0 },
      securityBlocked: true,
    };
  }

  if (!hasToken) {
    // Unauthenticated public user without a verified tracking link: only public rate estimation allowed
    const rateEst = await computePublicItemRateEstimate({ itemName: question.slice(0, 80) }).catch(() => null);
    const rateAnswer = rateEst
      ? userLang === 'hindi'
        ? `"${rateEst.itemName}" का अनुमानित पब्लिक रेट: ₹${rateEst.ratePerKg.low}–₹${rateEst.ratePerKg.high}/kg या ₹${rateEst.ratePerCbm.low}–₹${rateEst.ratePerCbm.high}/CBM है। अपनी शिपमेंट रसीद ट्रैक करने के लिए कृपया अपना पब्लिक ट्रैकिंग लिंक खोलें।`
        : userLang === 'hinglish'
        ? `"${rateEst.itemName}" ka estimated rate ₹${rateEst.ratePerKg.low}-₹${rateEst.ratePerKg.high}/kg ya ₹${rateEst.ratePerCbm.low}-₹${rateEst.ratePerCbm.high}/CBM hai. Apne shipment status ke liye tracking link use karein.`
        : `Estimated freight rate for "${rateEst.itemName}": INR ${rateEst.ratePerKg.low}-${rateEst.ratePerKg.high}/kg or INR ${rateEst.ratePerCbm.low}-${rateEst.ratePerCbm.high}/CBM. Please use your public tracking link to ask about listed receipts.`
      : 'Please open your public tracking link to ask about your listed receipts.';

    return {
      success: true,
      scope: 'public_rate_only',
      answer: sanitizePublicChatbotOutput(rateAnswer),
      provider: 'rules-engine',
      latencyMs: Date.now() - t0,
      matchedCounts: { receipts: 0, shipments: 0, containers: 0, hsns: 0, tradeNews: 0, webResults: 0 },
    };
  }

  await connectToDatabase();
  const trackingDoc: any = await ReceiptTracking.findOne({ token: req.trackingToken!.trim() }).lean();
  if (!trackingDoc) {
    return {
      success: false,
      scope: 'public_token_scoped',
      answer:
        userLang === 'hindi'
          ? 'यह पब्लिक ट्रैकिंग लिंक मान्य नहीं मिला।'
          : 'This public tracking link could not be verified.',
      provider: 'ml-firewall',
      latencyMs: Date.now() - t0,
      matchedCounts: { receipts: 0, shipments: 0, containers: 0, hsns: 0, tradeNews: 0, webResults: 0 },
      securityBlocked: true,
    };
  }

  const authorizedReceipts = await resolveLiveReceiptsForTrackingDoc(trackingDoc, {
    includeAdminFields: false,
  });
  const allowedNorms = new Set(
    authorizedReceipts.map((r) => String(r.receiptNo || '').replace(/[-_ ]/g, '').toLowerCase()).filter(Boolean),
  );

  // Reject cross-receipt probing outside the tracking link's listed receipts
  const mentionedReceipts = question.match(/\b(?:rs|as|yw|sh|uk)[-_ ]?\d{2,10}\b|\b\d{6,10}\b/gi) || [];
  for (const mr of mentionedReceipts) {
    const norm = mr.replace(/[-_ ]/g, '').toLowerCase();
    if (!allowedNorms.has(norm)) {
      return {
        success: true,
        scope: 'public_token_scoped',
        answer:
          userLang === 'hindi'
            ? 'यह रिसीट नंबर आपके पब्लिक लिंक की लिस्ट में नहीं है। गोपनीयता नियमों के अनुसार आप केवल इसी लिंक में लिस्ट की गई रिसीट्स की जानकारी पूछ सकते हैं।'
            : userLang === 'hinglish'
            ? 'Yeh receipt number aapke public link ki list mein nahi hai. Privacy rules ke mutabik aap sirf is link mein listed receipts ke baare mein puch sakte hain.'
            : 'This receipt number is not in the authorized list for your tracking link. You can only query receipts listed on this link.',
        provider: 'ml-firewall',
        latencyMs: Date.now() - t0,
        matchedCounts: { receipts: 0, shipments: 0, containers: 0, hsns: 0, tradeNews: 0, webResults: 0 },
        securityBlocked: true,
      };
    }
  }

  // Filter authorized receipts further if a specific listed receipt or SUNDAYKITE code is mentioned
  const skCodes = new Set(
    (question.toUpperCase().match(/\b[A-Z]{4,9}\b/g) || []).filter((c) => decodeSundayKiteContainer(c).valid),
  );
  const narrowed = authorizedReceipts.filter((r) => {
    const normR = String(r.receiptNo || '').replace(/[-_ ]/g, '').toLowerCase();
    const maskCode = maskContainerForPublic(r.containerNo || '').toUpperCase();
    if (mentionedReceipts.length > 0 && mentionedReceipts.some((m) => m.replace(/[-_ ]/g, '').toLowerCase() === normR)) {
      return true;
    }
    if (skCodes.size > 0 && maskCode && skCodes.has(maskCode)) return true;
    return mentionedReceipts.length === 0 && skCodes.size === 0;
  });

  const scopedRows = (narrowed.length > 0 ? narrowed : authorizedReceipts).slice(0, 25).map((r) => ({
    receiptNo: r.receiptNo,
    marka: r.marka,
    itemName: r.itemName,
    ctn: r.ctn,
    cbm: r.cbm,
    status: r.status,
    eta: r.eta || 'Scheduled',
    publicContainerCode: maskContainerForPublic(r.containerNo || '') || 'In Planning',
  }));

  const contextText =
    scopedRows.length > 0
      ? scopedRows
          .map(
            (r, idx) =>
              `${idx + 1}. Receipt ${r.receiptNo} | Marka: ${r.marka} | Item: ${r.itemName} | ${r.ctn} CTN | ${r.cbm} CBM | Code: ${r.publicContainerCode} | Status: ${r.status} | ETA: ${r.eta}`,
          )
          .join('\n')
      : 'No receipts currently listed in this tracking link.';

  const langRule =
    userLang === 'hindi'
      ? 'Reply strictly in polite, short Hindi (Devanagari script).'
      : userLang === 'hinglish'
      ? 'Reply strictly in polite, conversational Hinglish (Roman Hindi).'
      : 'Reply strictly in polite, concise English.';

  const systemPrompt = `You are customer cargo support answering ONLY from the authorized listed receipts for this tracking link.
${langRule}
CONFIDENTIALITY RULES (MANDATORY):
- Mention ONLY Receipt No, Item Name, Cartons (CTN), CBM, Status, ETA, and the masked Code shown below.
- NEVER invent numbers, NEVER disclose any USSI-... container number, ISO container serial, warehouse address, discharge port, B/L number, or price/margin.
- Keep reply concise (2-3 short sentences).`;

  const aiRes = await executeBalancedAiCompletion({
    systemPrompt,
    userPrompt: `Listed Receipts for Link "${trackingDoc.name || 'Client'}":\n${contextText}\n\nCustomer Question: ${question}`,
    temperature: 0.2,
    maxTokens: 260,
    actionContext: 'public_scoped_rag_qa',
    preferLocal: req.preferLocalOllama !== false,
    modelOverride: req.modelOverride || undefined,
  });

  const safeText = sanitizePublicChatbotOutput(
    aiRes.text ||
      (scopedRows[0]
        ? `Receipt ${scopedRows[0].receiptNo} (${scopedRows[0].ctn} CTN, ${scopedRows[0].itemName}): Status ${scopedRows[0].status}, Code ${scopedRows[0].publicContainerCode}, ETA ${scopedRows[0].eta}.`
        : 'No matching receipt found in this link.'),
  );
  const leakCheck = containsSensitiveInternalLeak(safeText);
  const finalAnswer = leakCheck.isLeak
    ? 'Your shipment status is safely displayed in your tracking link summary above.'
    : safeText;

  return {
    success: true,
    scope: 'public_token_scoped',
    answer: finalAnswer,
    provider: leakCheck.isLeak ? 'ml-firewall' : aiRes.text ? aiRes.provider : 'rules-engine',
    modelUsed: aiRes.modelUsed,
    latencyMs: Date.now() - t0,
    matchedCounts: {
      receipts: scopedRows.length,
      shipments: 0,
      containers: 0,
      hsns: 0,
      tradeNews: 0,
      webResults: 0,
    },
  };
}

/**
 * Role-aware Database RAG + PDF Reading + Web Search Q&A Engine:
 * - Public callers: strictly isolated to their tracking link's listed receipts with container masking & ML firewall.
 * - Authenticated internal callers: full PostgreSQL RAG across receipts, shipments, containers, HSN, ML vectors,
 *   uploaded PDFs (pdftotext + Tesseract OCR), live web search updates, and local Ollama inference.
 */
export async function answerDatabaseRagQuestion(req: RagQaRequest): Promise<RagQaResponse> {
  const t0 = Date.now();
  const question = String(req.question || '').trim();
  const userLang = detectQuestionLang(question);

  if (!question) {
    return {
      success: false,
      scope: req.isAuthenticated ? 'internal_full_db' : 'public_rate_only',
      answer: 'Question is required.',
      provider: 'none',
      latencyMs: Date.now() - t0,
      matchedCounts: { receipts: 0, shipments: 0, containers: 0, hsns: 0, tradeNews: 0, webResults: 0 },
      error: 'Question is required',
    };
  }

  // Strict privacy & receipt-list isolation for public callers (or when explicitly scoped to a tracking token)
  if (!req.isAuthenticated || (req.trackingToken && req.userRole === 'public')) {
    return runPublicScopedRagQa(req, t0, userLang);
  }

  // Authenticated Internal Full PostgreSQL RAG + PDF + Live Web Search
  await connectToDatabase().catch(() => null);
  const { receiptTokens, containerTokens, hsnTokens, words } = extractQuerySignals(question);

  let receiptsRows: any[] = [];
  let shipmentRows: any[] = [];
  let containerRows: any[] = [];
  let hsnRows: any[] = [];
  let newsRows: any[] = [];
  let summaryNote = '';

  if (isPostgresEnabled()) {
    const receiptLikes = receiptTokens.map((t) => `%${t.toLowerCase()}%`);
    const containerLikes = containerTokens.map((t) => `%${t.toLowerCase()}%`);
    const keywordLikes = words.map((w) => `%${w.toLowerCase()}%`);
    const allTerms = Array.from(new Set([...receiptLikes, ...containerLikes, ...keywordLikes])).slice(0, 8);

    const tasks: Promise<void>[] = [];

    if (allTerms.length > 0) {
      tasks.push(
        pgQuery<any>(
          `SELECT receipt, main_marka, sub_marka, party, commodity, english, quantity, cbm, weight, status, warehouse, date
           FROM warehouse_receipts
           WHERE LOWER(COALESCE(receipt,'')) LIKE ANY($1::text[])
              OR LOWER(COALESCE(main_marka,'')) LIKE ANY($1::text[])
              OR LOWER(COALESCE(sub_marka,'')) LIKE ANY($1::text[])
              OR LOWER(COALESCE(party,'')) LIKE ANY($1::text[])
              OR LOWER(COALESCE(commodity,'')) LIKE ANY($1::text[])
              OR LOWER(COALESCE(english,'')) LIKE ANY($1::text[])
           ORDER BY updated_at DESC
           LIMIT 12`,
          [allTerms],
        )
          .then((r) => {
            receiptsRows = r.rows;
          })
          .catch(() => {}),
      );

      tasks.push(
        pgQuery<any>(
          `SELECT receipt, container, container_number, main_marka, party, commodity, english, quantity, cbm, weight, status, eta, is_delivered, delivery_date
           FROM shipments
           WHERE LOWER(COALESCE(receipt,'')) LIKE ANY($1::text[])
              OR LOWER(COALESCE(container,'')) LIKE ANY($1::text[])
              OR LOWER(COALESCE(container_number,'')) LIKE ANY($1::text[])
              OR LOWER(COALESCE(main_marka,'')) LIKE ANY($1::text[])
              OR LOWER(COALESCE(party,'')) LIKE ANY($1::text[])
              OR LOWER(COALESCE(commodity,'')) LIKE ANY($1::text[])
           ORDER BY updated_at DESC
           LIMIT 12`,
          [allTerms],
        )
          .then((r) => {
            shipmentRows = r.rows;
          })
          .catch(() => {}),
      );

      const contPatterns = (containerLikes.length > 0 ? containerLikes : keywordLikes).slice(0, 6);
      if (contPatterns.length > 0) {
        tasks.push(
          pgQuery<any>(
            `SELECT container, container_number, shipping_line, status, eta, port_date, rail_out_date, delivery_date, current_location, is_delivered
             FROM containers
             WHERE LOWER(COALESCE(container,'')) LIKE ANY($1::text[])
                OR LOWER(COALESCE(container_number,'')) LIKE ANY($1::text[])
                OR LOWER(COALESCE(shipping_line,'')) LIKE ANY($1::text[])
             ORDER BY updated_at DESC
             LIMIT 10`,
            [contPatterns],
          )
            .then((r) => {
              containerRows = r.rows;
            })
            .catch(() => {}),
        );
      }

      const hsnPatterns = [...hsnTokens.map((h) => `%${h}%`), ...keywordLikes].slice(0, 6);
      if (hsnPatterns.length > 0) {
        tasks.push(
          pgQuery<any>(
            `SELECT item_name, hsn_code, category, source, raw_doc->>'gstRate' AS gst_rate, raw_doc->>'dutyRate' AS duty_rate
             FROM item_hsns
             WHERE LOWER(COALESCE(item_name,'')) LIKE ANY($1::text[])
                OR COALESCE(hsn_code,'') LIKE ANY($1::text[])
             ORDER BY updated_at DESC
             LIMIT 8`,
            [hsnPatterns],
          )
            .then((r) => {
              hsnRows = r.rows;
            })
            .catch(() => {}),
        );
      }
    }

    if (req.useWebSearch || /\b(news|customs|bis|port|delay|policy|tariff|weather|red sea)\b/i.test(question)) {
      tasks.push(
        pgQuery<any>(
          `SELECT title, source, published_at, raw_doc->>'description' AS description
           FROM trade_news
           ORDER BY published_at DESC NULLS LAST, updated_at DESC
           LIMIT 4`,
        )
          .then((r) => {
            newsRows = r.rows;
          })
          .catch(() => {}),
      );
    }

    if (/\b(total|how many|count|kitne|kitni|summary|overview)\b/i.test(question)) {
      tasks.push(
        pgQuery<any>(
          `SELECT
             (SELECT COUNT(*)::int FROM warehouse_receipts) AS total_receipts,
             (SELECT COUNT(*)::int FROM shipments) AS total_shipments,
             (SELECT COUNT(*)::int FROM containers WHERE is_delivered IS NOT TRUE) AS active_containers,
             (SELECT COUNT(*)::int FROM containers WHERE is_delivered IS TRUE) AS delivered_containers,
             (SELECT COUNT(*)::int FROM item_hsns) AS total_hsns`,
        )
          .then((r) => {
            const s = r.rows[0];
            if (s) {
              summaryNote = `DB Totals: warehouse_receipts=${s.total_receipts}, shipments=${s.total_shipments}, active_containers=${s.active_containers}, delivered_containers=${s.delivered_containers}, item_hsns=${s.total_hsns}`;
            }
          })
          .catch(() => {}),
      );
    }

    await Promise.all(tasks);
  }

  let pdfMeta: RagQaResponse['pdfExtracted'] | undefined;
  let pdfSnippet = String(req.pdfText || '').trim().slice(0, 8000);
  if (req.pdfBuffer && req.pdfBuffer.length > 0) {
    const ext = await extractPdfTextWithFallback(req.pdfBuffer, { maxChars: 8000 });
    if (ext.text) {
      pdfSnippet = `${ext.text}\n${pdfSnippet}`.trim().slice(0, 8000);
    }
    pdfMeta = { method: ext.method, pageImagesOcred: ext.pageImagesOcred, chars: ext.text.length };
  }

  let webResults: WebSearchSnippet[] = [];
  let savedWebUpdatesCount = 0;
  if (req.useWebSearch) {
    const webRes = await searchLiveWeb(question, {
      maxResults: 4,
      persistTradeNews: req.persistWebUpdates !== false,
    });
    webResults = webRes.results;
    savedWebUpdatesCount = webRes.savedToDbCount;
  }

  const contextSections: string[] = [];
  if (summaryNote) contextSections.push(`[DATABASE SUMMARY]\n${summaryNote}`);
  if (containerRows.length > 0) {
    contextSections.push(
      `[CONTAINERS (${containerRows.length})]\n` +
        containerRows
          .map(
            (c) =>
              `- ${c.container} (${c.container_number || 'N/A'}) | Line: ${c.shipping_line || '-'} | Status: ${c.status || '-'} | ETA: ${c.eta || '-'} | Port: ${c.port_date || '-'} | RailOut: ${c.rail_out_date || '-'} | Deliv: ${c.delivery_date || '-'} | Loc: ${c.current_location || '-'}`,
          )
          .join('\n'),
    );
  }
  if (shipmentRows.length > 0) {
    contextSections.push(
      `[SHIPMENTS (${shipmentRows.length})]\n` +
        shipmentRows
          .map(
            (s) =>
              `- Receipt ${s.receipt} | Container: ${s.container || '-'} (${s.container_number || '-'}) | Marka: ${s.main_marka || s.party || '-'} | Item: ${s.english || s.commodity || '-'} | ${s.quantity || 0} CTN | ${s.cbm || 0} CBM | ${s.weight || 0} KG | Status: ${s.status || '-'} | ETA: ${s.eta || '-'}`,
          )
          .join('\n'),
    );
  }
  if (receiptsRows.length > 0) {
    contextSections.push(
      `[WAREHOUSE RECEIPTS (${receiptsRows.length})]\n` +
        receiptsRows
          .map(
            (r) =>
              `- Receipt ${r.receipt} | WH: ${r.warehouse || '-'} | Date: ${r.date || '-'} | Marka: ${r.main_marka || r.party || '-'} | Item: ${r.english || r.commodity || '-'} | ${r.quantity || 0} CTN | ${r.cbm || 0} CBM | ${r.weight || 0} KG | Status: ${r.status || '-'}`,
          )
          .join('\n'),
    );
  }
  if (hsnRows.length > 0) {
    contextSections.push(
      `[HSN / CUSTOMS REFERENCES (${hsnRows.length})]\n` +
        hsnRows
          .map(
            (h) =>
              `- ${h.item_name} | HSN: ${h.hsn_code} | Category: ${h.category || '-'}${h.duty_rate ? ` | Duty: ${h.duty_rate}` : ''}${h.gst_rate ? ` | GST: ${h.gst_rate}` : ''}`,
          )
          .join('\n'),
    );
  }
  if (newsRows.length > 0) {
    contextSections.push(
      `[TRADE NEWS CACHE (${newsRows.length})]\n` +
        newsRows.map((n) => `- ${n.title} (${n.source || 'news'}): ${String(n.description || '').slice(0, 180)}`).join('\n'),
    );
  }
  if (webResults.length > 0) {
    contextSections.push(
      `[LIVE WEB SEARCH RESULTS (${webResults.length})]\n` +
        webResults.map((w) => `- ${w.title} (${w.url}): ${w.snippet}`).join('\n'),
    );
  }
  if (pdfSnippet) {
    contextSections.push(`[EXTRACTED PDF DOCUMENT TEXT]\n${pdfSnippet.slice(0, 5000)}`);
  }

  const langRule =
    userLang === 'hindi'
      ? 'Reply clearly and accurately in natural Hindi (Devanagari).'
      : userLang === 'hinglish'
      ? 'Reply clearly and accurately in conversational Hinglish.'
      : 'Reply clearly and concisely in English.';

  const contextPayload =
    contextSections.length > 0
      ? contextSections.join('\n\n')
      : 'No matching rows found in PostgreSQL tables for those search tokens.';

  const aiRes = await executeBalancedAiCompletion({
    systemPrompt: `You are the internal Logistics & Operations AI Assistant with access to the local PostgreSQL cargo database, uploaded PDF documents, and verified web search updates.
${langRule}
RULES:
- Base every receipt number, container number, ETA, quantity, weight, HSN code, and PDF figure strictly on the context provided below.
- Never fabricate missing records; if data is missing from the context, state clearly what is missing.`,
    userPrompt: `${contextPayload}\n\nUser Question: ${question}`,
    temperature: 0.15,
    maxTokens: 450,
    actionContext: 'internal_postgresql_rag_qa',
    preferLocal: req.preferLocalOllama !== false,
    modelOverride: req.modelOverride || undefined,
  });

  const fallbackAnswer =
    contextSections.length > 0
      ? `Found ${shipmentRows.length} shipments, ${receiptsRows.length} warehouse receipts, ${containerRows.length} containers, ${hsnRows.length} HSN records, and ${webResults.length} web results:\n${contextSections[0]}`
      : 'No matching database records found for your query.';

  return {
    success: true,
    scope: 'internal_full_db',
    answer: aiRes.text || fallbackAnswer,
    provider: aiRes.text ? aiRes.provider : 'rules-engine',
    modelUsed: aiRes.modelUsed,
    latencyMs: Date.now() - t0,
    matchedCounts: {
      receipts: receiptsRows.length,
      shipments: shipmentRows.length,
      containers: containerRows.length,
      hsns: hsnRows.length,
      tradeNews: newsRows.length,
      webResults: webResults.length,
    },
    ...(pdfMeta ? { pdfExtracted: pdfMeta } : {}),
    ...(webResults.length > 0 ? { webResults, savedWebUpdatesCount } : {}),
  };
}
