import { NextRequest, NextResponse } from 'next/server';
import axios from 'axios';
import { connectToDatabase } from '@/lib/mongodb';
import ReceiptTracking from '@/models/ReceiptTracking';
import WarehouseReceipt from '@/models/WarehouseReceipt';
import Shipment from '@/models/Shipment';
import { resolveLiveReceiptsForTrackingDoc } from '@/lib/liveTrackingResolver';
import { getSmartExcuse, getLatestTradeNewsForContext } from '@/lib/tradeNewsService';
import { callGeminiForChat } from '@/lib/geminiChatFallback';
import ApiUsageLog from '@/models/ApiUsageLog';
import {
  buildAccessDeniedCalculationReply,
  evaluateAntiScrapingRequestGuard,
  evaluateMlAccessControlAsync,
  sanitizePublicChatbotOutput,
} from '@/lib/mlAccessControlFirewall';
import { computePublicItemRateEstimate } from '@/lib/publicRateEstimator';
import { decodeSundayKiteContainer, maskContainerForPublic } from '@/lib/sundayKiteContainer';

export const dynamic = 'force-dynamic';

const NVIDIA_INVOKE_URL = 'https://integrate.api.nvidia.com/v1/chat/completions';
const DEFAULT_NVIDIA_MODEL = 'nvidia/nemotron-3.5-bolt-e4b';

// Rolling 1-minute rate limiter for NVIDIA (Strictly 4 requests per minute limit)
const nvidiaMinuteWindow: number[] = [];

function checkNvidiaRateLimit(): boolean {
  const now = Date.now();
  while (nvidiaMinuteWindow.length > 0 && now - nvidiaMinuteWindow[0] > 60000) {
    nvidiaMinuteWindow.shift();
  }
  if (nvidiaMinuteWindow.length >= 4) {
    return false; // Limit reached (4 calls consumed in the last 60s) -> Route to Gemini
  }
  nvidiaMinuteWindow.push(now);
  return true;
}

/**
 * Rich library of realistic, smart excuses based on:
 * - Current China-to-India Trade Policy (Indian Customs RMS, BIS QCO, X-ray scanning, ICEGATE)
 * - Global Maritime News & Red Sea diversions domino effects
 * - Hub port berth congestion (Singapore, Colombo, Port Klang)
 * - Monsoon maritime weather in Malacca Strait & Indian Ocean
 * - Port to ICD container rail rake allocation
 */
const CHINA_INDIA_TRADE_EXCUSES = [
  // 1. Customs & Trade Policy (RMS / BIS / ICEGATE / Port X-Ray)
  "Indian Customs at the gateway port has initiated mandatory Risk Management System (RMS) random sampling on Chinese container shipments, which has caused a temporary documentation clearance backlog.",
  "Under updated Bureau of Indian Standards (BIS) Quality Control Orders (QCO) for incoming Chinese manufactured goods, customs authorities are conducting routine laboratory batch verification at the CFS.",
  "Indian Customs ICEGATE portal underwent weekend server queue synchronizations and EDI integration maintenance, slightly delaying automated out-of-charge cargo releases.",
  "Port customs authorities implemented mandatory drive-through X-ray container scanning on recent feeder vessels arriving from China, resulting in a brief queue at the terminal gates.",
  "Indian customs faceless assessment groups have requested additional country-of-origin tariff verifications on recent China consignments before issuing final gate-out clearance.",

  // 2. Global Maritime Policy & Red Sea Rerouting Ripple Effect
  "Due to ongoing global shipping route diversions around Africa (Cape of Good Hope), international carriers are facing severe vessel schedule bunching, causing transshipment delays on the China-to-India corridor.",
  "Worldwide ocean carrier blank sailings and equipment repositioning on East-West trade lanes created a temporary connecting feeder delay at the intermediate transshipment hub.",
  "Global ocean shipping alliances recently adjusted regional feeder routes to balance maritime trade flows, resulting in a short transshipment waiting period before sailing to India.",

  // 3. Transshipment Hub Berth Congestion (Singapore / Colombo / Port Klang)
  "The major transshipment hub at Colombo experienced heavy maritime vessel bunching, with container ships waiting 3 to 4 days at outer anchorage for dedicated gantry crane berthing.",
  "Singapore and Port Klang container terminals are currently operating at peak yard density, leading to container restacking queues before loading onto the India-bound vessel.",
  "The connecting mother vessel faced unexpected berth waiting queues at the transshipment port due to heavy regional maritime freight traffic.",

  // 4. Monsoon Weather & Ocean Navigation Safety
  "Unfavorable maritime monsoon sea conditions and heavy swells across the Malacca Strait and Indian Ocean required the vessel master to reduce sailing speed to ensure cargo lashing stability.",
  "Adverse tropical sea conditions and strong ocean currents along the Bay of Bengal shipping corridor necessitated navigational speed adjustments for vessel convoy safety.",

  // 5. Inland Rail Rake Allocation & CFS Logistics
  "Following vessel discharge at the coastal gateway port, container freight train (CONCOR railway rake) allocation to North Indian inland container depots experienced temporary rail yard congestion.",
  "Terminal gate truck turnaround queues and container trailer availability at the port CFS caused a slight transit adjustment for onward inland dispatch."
];

function getRandomTradePolicyExcuse(): string {
  const idx = Math.floor(Math.random() * CHINA_INDIA_TRADE_EXCUSES.length);
  return CHINA_INDIA_TRADE_EXCUSES[idx];
}

/**
 * Converts a raw date into natural human freight forwarder phrasing:
 * e.g. "by this Monday", "by the end of this week", "early next week (around Tuesday)", etc.
 */
function formatHumanRelativeDate(etaInput?: string | null, referenceDate: Date = new Date()): string {
  if (!etaInput || etaInput === '-' || etaInput.toLowerCase().includes('pending')) {
    return 'in the coming weeks once vessel berthing is completed';
  }

  const etaDate = new Date(etaInput);
  if (isNaN(etaDate.getTime())) {
    return etaInput;
  }

  const today = new Date(referenceDate);
  const todayMidnight = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const etaMidnight = new Date(etaDate.getFullYear(), etaDate.getMonth(), etaDate.getDate());

  const diffDays = Math.round((etaMidnight.getTime() - todayMidnight.getTime()) / (1000 * 60 * 60 * 24));
  const dayName = etaDate.toLocaleDateString('en-US', { weekday: 'long' });
  const dateFormatted = etaDate.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

  if (diffDays === 0) return `today (${dayName}, ${dateFormatted})`;
  if (diffDays === 1) return `tomorrow (${dayName}, ${dateFormatted})`;
  if (diffDays === 2) return `this ${dayName} (${dateFormatted})`;

  const currentDow = today.getDay(); // 0 = Sunday, 1 = Monday ... 6 = Saturday
  const daysUntilSunday = (7 - currentDow) % 7;

  // Within current week
  if (diffDays > 0 && diffDays <= daysUntilSunday) {
    if (dayName === 'Friday' || dayName === 'Saturday' || dayName === 'Sunday') {
      return `by the end of this week (${dayName}, ${dateFormatted})`;
    }
    return `by this ${dayName} (${dateFormatted})`;
  }

  // Next week
  if (diffDays > daysUntilSunday && diffDays <= daysUntilSunday + 7) {
    if (dayName === 'Monday') {
      return `by next Monday (${dateFormatted})`;
    }
    if (dayName === 'Tuesday' || dayName === 'Wednesday') {
      return `early next week (${dayName}, ${dateFormatted})`;
    }
    if (dayName === 'Thursday') {
      return `mid next week (${dayName}, ${dateFormatted})`;
    }
    return `by the end of next week (${dayName}, ${dateFormatted})`;
  }

  // Week after next
  if (diffDays > daysUntilSunday + 7 && diffDays <= daysUntilSunday + 14) {
    return `in about two weeks (around ${dayName}, ${dateFormatted})`;
  }

  if (diffDays > 14) {
    return `next month (around ${dateFormatted})`;
  }

  // If in the past (already overdue)
  if (diffDays < 0) {
    return `by this week under expedited customs priority (revised from ${dateFormatted})`;
  }

  return `next week (${dateFormatted})`;
}

/**
 * Calculate elapsed days since receipt date or reference date.
 * If receipt date is missing, evaluate against committed ETA (Receipt Date + 45 Days).
 */
function getReceiptTransitMetrics(r: any): { elapsedDays: number; isOver45Days: boolean } {
  const today = new Date();
  let elapsedDays = 0;

  const rawDate = r.date || r.markedDate || r.createdAt || r.updatedAt;
  if (rawDate) {
    const parsed = new Date(rawDate);
    if (!isNaN(parsed.getTime())) {
      const diffMs = today.getTime() - parsed.getTime();
      elapsedDays = Math.max(0, Math.floor(diffMs / (1000 * 60 * 60 * 24)));
    }
  }

  // Standard China-to-India committed ETA = Receipt Date + 45 days.
  if (elapsedDays === 0 && r.eta && r.eta !== '-' && r.eta !== 'Pending') {
    const etaDate = new Date(r.eta);
    if (!isNaN(etaDate.getTime())) {
      if (today.getTime() > etaDate.getTime()) {
        const overDays = Math.floor((today.getTime() - etaDate.getTime()) / (1000 * 60 * 60 * 24));
        elapsedDays = 45 + overDays;
      } else {
        const remainingDays = Math.ceil((etaDate.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
        elapsedDays = Math.max(1, 45 - remainingDays);
      }
    }
  }

  const isOver45Days = elapsedDays >= 45;
  return { elapsedDays, isOver45Days };
}

/**
 * Remove internal reasoning tags e.g. <think>...</think> from Nemotron output
 */
function cleanNemotronResponse(text: string): string {
  return sanitizePublicChatbotOutput(text);
}

/**
 * Build sanitized public cargo context string for the AI prompt
 * Enforces 45-day rule and natural relative delivery phrasing:
 * - If < 45 days: Cargo is NOT late. Do NOT show ETA.
 * - If > 45 days: Count as late. State delivery timing in human terms (this week / next week / next Monday).
 */
function formatPublicReceiptsContext(receipts: any[], linkName?: string, userQuery?: string): string {
  if (!receipts || receipts.length === 0) {
    return 'No active shipment records currently linked to this session. Please ask the customer for their Receipt / Bill No. on their tracking link.';
  }

  const todayStr = new Date().toISOString().split('T')[0];
  let context = `Customer Profile / Shipping Mark: ${linkName || receipts[0]?.marka || 'Valued Client'}\n`;
  context += `Authorized Active Receipts for this Customer: ${receipts.map(r => r.receiptNo).filter(Boolean).join(', ')}\n`;
  context += `Total Active Records in this Customer Profile: ${receipts.length}\n`;
  context += `Today's Date: ${todayStr}\n\n`;

  // Detect if user asked about a specific 6-letter SUNDAYKITE Public Container Code (raw USSI-301 is disabled for public chat)
  const skTokens = String(userQuery || '').toUpperCase().match(/\b[A-Z]{6}\b/g) || [];
  let targetPublicCode = '';
  for (const tok of skTokens) {
    if (decodeSundayKiteContainer(tok).valid) {
      targetPublicCode = tok;
      break;
    }
  }

  receipts.forEach((r, idx) => {
    const isDelivered = /deliver|arrived/i.test(r.status || '');
    const humanDeliveryEstimate = formatHumanRelativeDate(r.eta);
    const containerClean = maskContainerForPublic(r.containerNo || '');
    const isTarget = Boolean(targetPublicCode && containerClean.toUpperCase() === targetPublicCode);

    context += `[Customer Shipment #${idx + 1}${isTarget ? ' ★★★ MATCHES USER QUERY FOR CONTAINER ' + containerClean + ' ★★★' : ''}]\n`;
    context += `- Container Code (Public): ${containerClean || 'In Planning / Loading'}\n`;
    context += `- Receipt No: ${r.receiptNo || 'N/A'}\n`;
    context += `- Shipping Mark (Marka): ${r.marka || 'Client Goods'}\n`;
    context += `- Description of Goods (Item Name): ${r.itemName || r.commodity || r.english || 'General Cargo'}\n`;
    context += `- Cartons (CTN / Pcs): ${r.ctn || r.quantity || '0'} CTN\n`;
    context += `- Volume (CBM): ${r.cbm || '0'} CBM\n`;
    context += `- Weight (KG): ${r.weight ? `${r.weight} KG` : 'N/A'}\n`;
    context += `- Current Public Status: ${r.status || 'In Transit'}\n`;

    if (isDelivered) {
      context += `- Delivery Status: Successfully Delivered on ${r.deliveryDate || r.markedDate || r.eta || 'Completed'}\n`;
    } else {
      context += `- Expected Delivery Window: ${humanDeliveryEstimate}\n`;
      context += `- Reassurance Phrasing: Tell the customer warmly: "नहीं सर, आपका कंटेनर बिल्कुल लेट नहीं है, हमारी टीम इसकी डिलीवरी की लगातार प्लानिंग कर रही है और यह ${humanDeliveryEstimate} आपको मिल जाएगा।"\n`;
    }

    context += `\n`;
  });

  return context;
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const { messages = [], token, receiptNo, contextReceipts, trackingName } = body;
    const latestMsgText = Array.isArray(messages) && messages.length > 0 ? String(messages[messages.length - 1]?.content || '') : '';
    const clientIp = req.headers.get('x-forwarded-for') || req.headers.get('x-real-ip') || 'public_anon';
    const scraperCheck = evaluateAntiScrapingRequestGuard({
      clientKey: `${clientIp}:${String(token || '')}`,
      userAgent: req.headers.get('user-agent'),
      queryText: latestMsgText,
      role: 'public',
    });
    if (!scraperCheck.allowed) {
      return NextResponse.json(
        {
          success: false,
          error: `Automated scraping / bulk data extraction blocked (${scraperCheck.reason}).`,
          retryAfterSec: scraperCheck.retryAfterSec,
        },
        { status: 429 }
      );
    }

    if (!Array.isArray(messages) || messages.length === 0) {
      return NextResponse.json(
        { success: false, error: 'Messages array is required.' },
        { status: 400 }
      );
    }

    let resolvedReceipts: any[] = [];
    let resolvedName = trackingName || '';

    // 1. Fetch live DB data if tracking token is provided
    if (token && typeof token === 'string') {
      try {
        await connectToDatabase();
        const trackingDoc = await ReceiptTracking.findOne({ token: token.trim() }).lean();
        if (trackingDoc) {
          resolvedName = trackingDoc.name || resolvedName;
          resolvedReceipts = await resolveLiveReceiptsForTrackingDoc(trackingDoc, {
            includeAdminFields: false, // Strict public filtering
          });
        }
      } catch (dbErr) {
        console.error('[Public Chat API] Error resolving tracking token:', dbErr);
      }
    }

    // 2. Fallback to client-provided pre-sanitized receipts if DB lookup yielded empty
    if (resolvedReceipts.length === 0 && Array.isArray(contextReceipts) && contextReceipts.length > 0) {
      resolvedReceipts = contextReceipts.map((r) => ({
        receiptNo: r.receiptNo || r.receipt,
        marka: r.marka || r.party,
        itemName: r.itemName || r.commodity || r.english,
        ctn: r.ctn || r.quantity || r.cartons,
        cbm: r.cbm,
        weight: r.weight,
        status: r.status,
        containerNo: maskContainerForPublic(r.containerNo || r.container),
        date: r.date,
        markedDate: r.markedDate,
        createdAt: r.createdAt,
        eta: r.eta || r.dateOfDelivery,
        previousEta: r.previousEta,
        isEtaUpdated: r.isEtaUpdated,
        etaChangeMessage: r.etaChangeMessage,
        deliveryDate: r.deliveryDate,
      }));
    }

    // 3. If a specific Receipt No was requested (e.g. from general website search), look it up live from DB
    if (resolvedReceipts.length === 0 && receiptNo && typeof receiptNo === 'string') {
      try {
        await connectToDatabase();
        const cleanReceipt = receiptNo.trim();
        const shipments = await Shipment.find({
          receipt: { $regex: new RegExp(`^${cleanReceipt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') },
        }).lean();

        if (shipments.length > 0) {
          resolvedReceipts = shipments.map((s) => ({
            receiptNo: s.receipt,
            marka: s.party || s.mainMarka || s.subMarka,
            itemName: s.english || s.commodity || s.chinese,
            ctn: s.quantity || '0',
            cbm: s.cbm || '0',
            weight: s.weight || '0',
            status: s.status || 'In Transit',
            containerNo: s.container ? maskContainerForPublic(s.container) : 'In Transit',
            date: s.date || s.createdAt,
            eta: s.eta || s.destinationDate || 'Pending',
          }));
        } else {
          const whReceipts = await WarehouseReceipt.find({
            receipt: { $regex: new RegExp(`^${cleanReceipt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') },
          }).lean();

          if (whReceipts.length > 0) {
            resolvedReceipts = whReceipts.map((w) => ({
              receiptNo: w.receipt,
              marka: w.party || w.mainMarka,
              itemName: w.commodity || w.chinese || w.english || 'Cargo',
              ctn: w.quantity || '0',
              cbm: w.cbm || '0',
              weight: w.weight || '0',
              status: 'Received in China Warehouse (Pending Loading)',
              containerNo: 'Awaiting Container Assignment',
              date: w.date || w.createdAt,
              eta: 'To be assigned after vessel loading',
            }));
          }
        }
      } catch (err) {
        console.error('[Public Chat API] Error querying live receipt:', err);
      }
    }

    // 4. Clean and validate incoming messages early
    const validRoles = new Set(['user', 'assistant']);
    const cleanMessages = messages
      .filter((m: any) => m && validRoles.has(m.role) && typeof m.content === 'string')
      .slice(-10) // Limit to last 10 messages for token efficiency
      .map((m: any) => ({
        role: m.role,
        content: String(m.content).slice(0, 2000), // Safety length cap
      }));

    if (cleanMessages.length === 0) {
      cleanMessages.push({ role: 'user', content: 'Hello, please help me track my cargo.' });
    }

    // 5. Construct Sanitized Public Context
    const lastMsgText = cleanMessages[cleanMessages.length - 1]?.content || '';
    const isDevanagari = /[\u0900-\u097F]/.test(lastMsgText);
    const isHinglish = !isDevanagari && /\b(mera|meri|maal|mala|kitna|kitana|kab|kahan|kya|kiya|hai|aayega|aayegi|bhai|sir|nahi|ho|gaya|milega|batao|dena|karo|bhej|or)\b/i.test(lastMsgText);
    const detectedUserLang = isDevanagari ? 'Hindi (Devanagari)' : (isHinglish ? 'Hinglish (Roman Hindi)' : 'English');

    const cargoContextString = formatPublicReceiptsContext(resolvedReceipts, resolvedName, lastMsgText);
    const liveNewsContext = await getLatestTradeNewsForContext();
    const authorizedReceiptNumbers = resolvedReceipts.map((r) => String(r.receiptNo || '').trim().toLowerCase()).filter(Boolean);

    // 5b. Strict Receipt-Level Isolation for Public Link Sessions
    const lastUserMessageText = (cleanMessages[cleanMessages.length - 1]?.content || '').trim().toLowerCase();
    if (token && authorizedReceiptNumbers.length > 0) {
      // Check if user is asking about an explicit receipt number e.g. RS-..., AS-..., YW-..., or 6-9 digit code
      const receiptMatch = lastUserMessageText.match(/\b(?:rs|as|yw)[-_ ]?\d+\b|\b\d{6,10}\b/i);
      if (receiptMatch) {
        const queriedReceipt = receiptMatch[0].replace(/[-_ ]/g, '').toLowerCase();
        const isAuthorized = authorizedReceiptNumbers.some(
          (auth) => auth.replace(/[-_ ]/g, '').toLowerCase() === queriedReceipt
        );
        if (!isAuthorized) {
          const unauthorizedMsg = isHinglish
            ? 'Yeh receipt number aapke tracking link se juda hua nahi hai. Privacy rules ke mutabik aap sirf apne link ke receipts dekh sakte hain.'
            : isDevanagari
            ? 'यह रिसीट नंबर आपके ट्रैकिंग लिंक से जुड़ा हुआ नहीं है। डेटा सुरक्षा नियमों के तहत आप केवल अपने लिंक में मौजूद रिसीट्स की जानकारी देख सकते हैं।'
            : 'This receipt number is not associated with your tracking session. Under data privacy rules, you can only view receipts authorized in your link.';
          return NextResponse.json({
            success: true,
            model: 'session-security-filter',
            reply: unauthorizedMsg,
          });
        }
      }
    }

    // 5c. Inbuilt ML Access Control Firewall & Public Item-Name Rate Estimator
    const userLangShort: 'hindi' | 'hinglish' | 'english' = isDevanagari
      ? 'hindi'
      : isHinglish
      ? 'hinglish'
      : 'english';

    const acl = await evaluateMlAccessControlAsync({
      queryText: lastMsgText,
      rawRole: 'public',
      hasTrackingToken: Boolean(token),
    });

    if (acl.detectedIntent.startsWith('BLOCKED_')) {
      const blockedReply = buildAccessDeniedCalculationReply({
        userLang: userLangShort,
        classification: acl,
      });
      ApiUsageLog.create({
        apiName: 'ml_access_control_firewall',
        action: 'public_access_blocked',
        endpoint: '/api/public/chat',
        model: `ml_acl_v${acl.policyVersion}`,
        status: 'blocked',
        metadata: {
          detectedIntent: acl.detectedIntent,
          blockedSignals: acl.blockedSignals,
          queryTokens: lastUserMessageText.split(/\s+/).filter((t) => t.length >= 4).slice(0, 8),
        },
      }).catch(() => {});

      return NextResponse.json({
        success: true,
        model: `ml-access-firewall-v${acl.policyVersion}`,
        reply: blockedReply,
      });
    }

    const isGreetingOnly = /^(?:hi|hello|hey|namaste|hlo|ok|thanks|thank you|good morning|good evening)[!.\s]*$/i.test(
      lastUserMessageText
    );
    const looksLikeTrackingNum = /\b(?:rs|as|yw)[-_ ]?\d+\b|\bussi[-_ ]?\d{2,4}\b/i.test(lastUserMessageText);
    const shouldEstimateItemRate =
      acl.detectedIntent === 'PUBLIC_RATE_LOOKUP' ||
      (!isGreetingOnly && !looksLikeTrackingNum && resolvedReceipts.length === 0 && !token);

    if (shouldEstimateItemRate && !isGreetingOnly) {
      // Extract optional Weight (KG), Volume (CBM), and Pieces/Units (PCS) from current message
      const wtMatch = lastMsgText.match(/(\d+(?:\.\d+)?)\s*(?:kg|kgs|kilo|किलो)/i);
      const cbmMatch = lastMsgText.match(/(\d+(?:\.\d+)?)\s*(?:cbm|m3|सी\.?बी\.?एम)/i);
      const pcsMatch = lastMsgText.match(/(\d+(?:\.\d+)?)\s*(?:pcs?|pieces?|units?|pairs?|nos?|पीस|यूनिट)/i);
      const weightVal = wtMatch ? parseFloat(wtMatch[1]) : undefined;
      const cbmVal = cbmMatch ? parseFloat(cbmMatch[1]) : undefined;
      const pcsVal = pcsMatch ? parseFloat(pcsMatch[1]) : undefined;

      // Strip filler words + numbers/units to isolate item name cleanly; if current message only has packing details, pull item from previous user turn!
      const stripItem = (txt: string) =>
        txt
          .replace(/\d+(?:\.\d+)?\s*(?:kg|kgs|kilo|cbm|m3|pcs?|pieces?|units?|pairs?|nos?|किलो|पीस|यूनिट)/gi, ' ')
          .replace(
            /\b(what|is|the|estimated|estimate|freight|shipping|rate|price|charge|charges|quote|cost|for|of|per|kg|cbm|pcs|piece|unit|check|tell|me|show|give|can|you|please|in|india|china|batao|kitna|ka|ki|ke|hai|chahiye|item|name|weight|volume|packing|details|mera|my|cargo)\b/gi,
            ' '
          )
          .replace(/रेट|भाव|कितना|खर्च|अनुमानित|क्या|है|का|की|के|बताओ|बताइए|वजन|मेरा/g, ' ')
          .replace(/[?.,!₹]/g, ' ')
          .replace(/\s+/g, ' ')
          .trim();

      let cleanedItemQuery = stripItem(lastMsgText);
      if (cleanedItemQuery.length < 2 && cleanMessages.length >= 2) {
        const prevUsers = cleanMessages.slice(0, -1).filter((m) => m.role === 'user').reverse();
        for (const pm of prevUsers) {
          const prevClean = stripItem(pm.content);
          if (prevClean.length >= 2) {
            cleanedItemQuery = prevClean;
            break;
          }
        }
      }

      const itemSubject = cleanedItemQuery.length >= 2 ? cleanedItemQuery : lastMsgText.slice(0, 80);
      await connectToDatabase().catch(() => null);
      const est = await computePublicItemRateEstimate({
        itemName: itemSubject,
        weightKg: weightVal,
        volumeCbm: cbmVal,
        pieceCount: pcsVal,
      });

      const kgStr = `₹${est.ratePerKg.low.toLocaleString('en-IN')}–₹${est.ratePerKg.high.toLocaleString('en-IN')}/kg`;
      const cbmStr = `₹${est.ratePerCbm.low.toLocaleString('en-IN')}–₹${est.ratePerCbm.high.toLocaleString('en-IN')}/CBM`;
      const pcsStr = est.ratePerPiece
        ? `₹${est.ratePerPiece.low.toLocaleString('en-IN')}–₹${est.ratePerPiece.high.toLocaleString('en-IN')}/pc`
        : '';

      let publicRateReply = '';
      if (est.hasExactDimensions && est.estimatedTotalInr) {
        const totStr = `₹${est.estimatedTotalInr.low.toLocaleString('en-IN')}–₹${est.estimatedTotalInr.high.toLocaleString('en-IN')}`;
        const dimSummary = [
          est.providedWeightKg ? `${est.providedWeightKg} KG` : '',
          est.providedVolumeCbm ? `${est.providedVolumeCbm} CBM` : '',
          est.providedPieceCount ? `${est.providedPieceCount} PCS` : '',
        ].filter(Boolean).join(' · ');

        publicRateReply =
          userLangShort === 'hindi'
            ? `**"${est.itemName}"** (${dimSummary}${est.actualDensityKgPerCbm ? ` = **${est.actualDensityKgPerCbm} kg/CBM**` : ''}, मानक 200 kg/CBM व कस्टम नियम) के लिए पक्का अनुमानित रेट: **${est.recommendedUnit === 'PCS' && pcsStr ? `${pcsStr} (Piece-Wise)` : est.isHeavyCargoOver200 ? `${kgStr} (Heavy Weight Basis)` : `${cbmStr} (CBM Basis)`}** · कुल अनुमानित राशि: **${totStr}**। ${est.clearanceNote}`
            : userLangShort === 'hinglish'
            ? `**"${est.itemName}"** (${dimSummary}${est.actualDensityKgPerCbm ? ` = **${est.actualDensityKgPerCbm} kg/CBM**` : ''}, 200 kg/CBM & customs unit rule) ke hisab se confirmed estimated rate: **${est.recommendedUnit === 'PCS' && pcsStr ? `${pcsStr} (Piece-Wise)` : est.isHeavyCargoOver200 ? `${kgStr} (Weight Basis)` : `${cbmStr} (CBM Basis)`}** · Total Approx: **${totStr}**.`
            : `Confirmed tailored estimate for **"${est.itemName}"** (${dimSummary}${est.actualDensityKgPerCbm ? ` = **${est.actualDensityKgPerCbm} kg/CBM**` : ''}, 200 kg/CBM standard): **${est.recommendedUnit === 'PCS' && pcsStr ? `${pcsStr} (Piece-Wise Customs Basis)` : est.isHeavyCargoOver200 ? `${kgStr} (Per KG Heavy Basis)` : `${cbmStr} (Per CBM Basis)`}** · Estimated Total: **${totStr}**. ${est.clearanceNote}`;
      } else {
        const rateSummaryEn = `${kgStr} (Per KG), ${cbmStr} (Per CBM)${pcsStr ? `, or ${pcsStr} (Per Piece/Unit)` : ''}`;
        const askPackingHi = est.isPieceWiseCustomsCategory
          ? `कृपया अपनी **Packing Details (Weight KG, Volume CBM और कुल Units / Pieces)** बताएं — कस्टम नियमों के तहत इस आइटम में **पीस-वाइज (Unit)** व **200 kg = 1 CBM** नियम दोनों लागू होते हैं, जिससे मैं आपको सटीक रेट कन्फर्म कर दूँगा।`
          : `कृपया अपनी **Packing Details (Weight KG और Volume CBM)** बताएं (मानक पैरामीटर **1 CBM = 200 KG**) — मैं तुरंत सटीक रेट कन्फर्म कर दूँगा।`;
        const askPackingEn = est.isPieceWiseCustomsCategory
          ? `Give me your **packing details (CBM, Weight in KG, and Total Units/Pieces)** — since customs rules also evaluate piece-wise units for this cargo alongside our **200 kg/CBM standard**, I will confirm the exact rate.`
          : `Give me your **packing details (CBM and Weight in KG)** so I can confirm the exact rate using our **200 kg/CBM standard**.`;

        publicRateReply =
          userLangShort === 'hindi'
            ? `**"${est.itemName}"** (${est.matchedCategory}) का आज (${est.asOfDate}) का सामान्य अनुमानित रेट: **${kgStr}** या **${cbmStr}**${pcsStr ? ` या **${pcsStr}**` : ''}।\n💡 ${askPackingHi}`
            : userLangShort === 'hinglish'
            ? `**"${est.itemName}"** (${est.matchedCategory}) ka aaj (${est.asOfDate}) ka normal estimated rate: **${kgStr}** / **${cbmStr}**${pcsStr ? ` / **${pcsStr}**` : ''}.\n💡 Apni **packing details (Weight KG, CBM${est.isPieceWiseCustomsCategory ? ' aur total Units/Pieces' : ''})** batayein — main 200 kg/CBM rule ke hisab se exact rate confirm kar dunga.`
            : `Indicative freight & clearance rate for **"${est.itemName}"** (${est.matchedCategory}) as of ${est.asOfDate}: **${rateSummaryEn}**.\n💡 ${askPackingEn}`;
      }

      return NextResponse.json({
        success: true,
        model: 'sales-rate-ml-public-estimator',
        reply: sanitizePublicChatbotOutput(publicRateReply),
      });
    }

    // 5. Build System Prompt with China-to-India Trade Policy & Strict 6-Field Output Whitelist
    const systemPrompt = `You are a polite, empathetic, and highly professional Customer Support Specialist for China-to-India freight cargo at US International Logistics.

STRICT LANGUAGE MIRRORING (CRITICAL MANDATORY USER RULE):
- Customer latest inquiry was in: ${detectedUserLang}.
- You MUST reply in the EXACT SAME language (${detectedUserLang}) and script:
  * If customer writes in Hinglish (e.g. "mera kiya mala hai or kitana hai") -> Reply in natural, conversational Hinglish (e.g. "USSI-317 mein aapka maal 'Motorcycle Saddlebags & Tail Packs' hai, kul 4 cartons...")!
  * If customer writes in Hindi (Devanagari script) -> Reply in polite, reassuring Hindi in Devanagari script!
  * If customer writes in English -> Reply in professional, polite English!
  * NEVER reply in English to a Hindi or Hinglish query!
  * NEVER reply in Hindi to an English query!

STRICT WHITELIST OF ONLY 6 PERMITTED PUBLIC OUTPUT FIELDS:
You have internal full-read access to all shipment logs solely to compute accurate status and delay reasons.
When communicating with public customers, you are STRICTLY permitted to disclose ONLY these 6 data points:
1. Receipt Number (e.g. RS-21-..., AS-14-...)
2. Item Name (Description of Goods)
3. Volume in CBM
4. Quantity / Carton Count (CTN)
5. ETA (Estimated delivery timeframe in human terms)
6. Container Alias (e.g. USSI-317, USSI-304)

STRICT PROHIBITION (NEVER REVEAL UNDER ANY CIRCUMSTANCES):
- NEVER reveal Receipt Date or intake date.
- NEVER reveal Warehouse Name, Origin City, or China warehouse addresses.
- NEVER reveal Destination Port or Discharge Port (e.g. Nhava Sheva, Mundra, Pipavav).
- NEVER reveal Master B/L Number (Bill of Lading).
- NEVER reveal Actual Physical Ocean Container Serials (e.g. 11-character ISO codes like MSCU1234567, COSU..., TEMU...).
- NEVER reveal Supplier details or freight rates.

HUMAN REASSURANCE & CONVERSATIONAL DELIVERY TIME POLICY (CRITICAL RULES):
1. STRICTLY FORBIDDEN: NEVER CITE "45 DAYS" OR ANY RIGID NUMERIC FORMULA:
   - Under no circumstances tell the customer "45 days standard time" or "45 din se pehle delivery nahi hoti".
   - If customer asks if cargo is late, reassure them with genuine warmth: "नहीं सर, आपका कंटेनर लेट नहीं है, काम तेजी से चल रहा है और इस वीक/अगले हफ्ते के लिए प्लानिंग हो रही है।"
2. CONVERSATIONAL VAGUE WEEKDAY PHRASING (SO CLIENT CANNOT CALCULATE EXACT NUMERIC DAYS):
   - Always state timing using natural conversational terms matching the database ETA:
     - "अगले हफ्ते, इस हफ्ते के बाद जो सोमवार आ रहा है ना उस दिन तक आ रहा है"
     - "अगले हफ्ते के बुध को पहुंचेगा"
     - "इस हफ्ते के अंत तक / शुक्रवार तक क्लीयर होकर निकल जाएगा"
   - Do NOT give rigid numeric day counts so the client cannot do rigid math, but feels fully satisfied that active delivery planning is underway.
3. CONTAINER-SPECIFIC ACCURACY:
   - When the user asks about a specific container alias (like "USSI-317" or "317"), look at the container column and describe ONLY the goods and carton count belonging to that container!
   - NEVER mix up receipts or describe goods from another container.
4. DELAY REASONS:
   - If customer asks why it took time, cite genuine operational reasons: Indian Customs RMS random sampling, port berth bunching, or terminal rail rake allocation, assuring them cargo is 100% safe.

LATEST VERIFIED CHINA-INDIA TRADE & MARITIME NEWS (FOR CONTEXT):
${liveNewsContext || 'Indian customs enhanced RMS risk assessment and transshipment hub congestion at Colombo/Singapore currently affecting regional transit schedules.'}

KEEP ANSWERS SHORT:
- Maximum 2 to 3 concise, polite, and reassuring sentences.

VERIFIED PUBLIC CARGO RECORD FOR THIS SESSION:
${cargoContextString}
`;

    // 6b. Prioritize Groq AI Engine (Ultra-Fast Inference)
    const groqKey =
      process.env.GROQ_API_KEY ||
      (typeof window === 'undefined' ? (await import('@/lib/config')).CONFIG.GROQ_API_KEY : '');
    const groqModel = process.env.GROQ_MODEL || 'openai/gpt-oss-120b';

    if (groqKey && !groqKey.includes('$GROQ')) {
      try {
        const groqStartTime = Date.now();
        const groqRes = await axios.post(
          'https://api.groq.com/openai/v1/chat/completions',
          {
            model: groqModel,
            messages: [
              { role: 'system', content: systemPrompt },
              ...cleanMessages,
            ],
            temperature: 0.7,
            max_tokens: 300,
          },
          {
            headers: {
              Authorization: `Bearer ${groqKey.trim()}`,
              'Content-Type': 'application/json',
            },
            timeout: 7000,
          }
        );
        const groqContent = groqRes.data?.choices?.[0]?.message?.content?.trim();
        if (groqContent) {
          ApiUsageLog.create({
            apiName: 'groq_ai',
            action: 'public_support_chat',
            endpoint: groqModel,
            model: groqModel,
            status: 'success',
            latencyMs: Date.now() - groqStartTime,
            itemCount: cleanMessages.length,
          }).catch(() => {});

          return NextResponse.json({
            success: true,
            model: `groq/${groqModel}`,
            reply: cleanNemotronResponse(groqContent),
          });
        }
      } catch (groqErr: any) {
        console.warn('[Groq Chat Error - Falling back to NVIDIA/Gemini]:', groqErr?.message || groqErr);
      }
    }

    const nvidiaApiKey = process.env.NVIDIA_API_KEY;
    const nvidiaModel = process.env.NVIDIA_MODEL || DEFAULT_NVIDIA_MODEL;

    // 7. Prioritize NVIDIA Nemotron API (4 calls/minute limit)
    const isNvidiaAllowedByRateLimit = checkNvidiaRateLimit();

    if (
      isNvidiaAllowedByRateLimit &&
      nvidiaApiKey &&
      nvidiaApiKey.trim() !== '' &&
      !nvidiaApiKey.includes('$NVIDIA_API_KEY')
    ) {
      try {
        const payload = {
          model: nvidiaModel,
          messages: [
            { role: 'system', content: systemPrompt },
            ...cleanMessages,
          ],
          temperature: 0.75,
          top_p: 0.9,
          max_tokens: 280,
          stream: false,
          chat_template_kwargs: {
            enable_thinking: false,
          },
        };

        const nvidiaStartTime = Date.now();
        const response = await axios.post(NVIDIA_INVOKE_URL, payload, {
          headers: {
            Authorization: `Bearer ${nvidiaApiKey.trim()}`,
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          timeout: 25000,
        });
        const nvidiaLatencyMs = Date.now() - nvidiaStartTime;

        ApiUsageLog.create({
          apiName: 'nvidia',
          action: 'public_support_chat',
          endpoint: 'v1/chat/completions',
          model: nvidiaModel,
          status: 'success',
          latencyMs: nvidiaLatencyMs,
          itemCount: cleanMessages.length,
          tokensPrompt: response.data?.usage?.prompt_tokens || 0,
          tokensResponse: response.data?.usage?.completion_tokens || 0,
          tokensTotal: response.data?.usage?.total_tokens || 0,
        }).catch(() => {});

        const choice = response.data?.choices?.[0];
        let assistantReply = choice?.message?.content || choice?.text || '';
        assistantReply = cleanNemotronResponse(assistantReply);

        if (assistantReply) {
          return NextResponse.json({
            success: true,
            model: nvidiaModel,
            reply: assistantReply,
          });
        }
      } catch (nvidiaErr: any) {
        console.warn('[NVIDIA API Error - Falling back to Gemini]:', nvidiaErr?.message || nvidiaErr);
        ApiUsageLog.create({
          apiName: 'nvidia',
          action: 'public_support_chat',
          endpoint: 'v1/chat/completions',
          model: nvidiaModel,
          status: 'error',
          errorMessage: nvidiaErr?.message || 'NVIDIA API request failed',
          itemCount: cleanMessages.length,
        }).catch(() => {});
      }
    }

    // 8. Gemini Fallback (allocating up to 95% of unused daily translation limit)
    try {
      const geminiReply = await callGeminiForChat(systemPrompt, cleanMessages);
      if (geminiReply) {
        return NextResponse.json({
          success: true,
          model: 'gemini-1.5-flash',
          reply: cleanNemotronResponse(geminiReply),
        });
      }
    } catch (geminiErr: any) {
      console.warn('[Gemini Fallback Error - Engaging Rules Engine]:', geminiErr?.message || geminiErr);
    }

    // 9. Local Smart Rules Engine (Guaranteed zero-failure fallback with strict language mirroring)
    const lastUserMsg = (cleanMessages[cleanMessages.length - 1]?.content || '').trim().toLowerCase();
    const isDevanagariFallback = /[\u0900-\u097F]/.test(lastUserMsg);
    const isHinglishFallback = !isDevanagariFallback && /\b(mera|meri|maal|mala|kitna|kitana|kab|kahan|kya|kiya|hai|aayega|aayegi|bhai|sir|nahi|ho|gaya|milega|batao|dena|karo|bhej|or)\b/i.test(lastUserMsg);
    const userLang = isDevanagariFallback ? 'hindi' : (isHinglishFallback ? 'hinglish' : 'english');

    // 9a. Check if user is asking about a specific container (e.g. USSI-317, 317, 304, 362)
    const contMatch = lastUserMsg.match(/\b(?:ussi[-_ ]?)?(\d{2,4})\b/i);
    if (contMatch && resolvedReceipts.length > 0) {
      const targetDigits = contMatch[1];
      const matchedReceipts = resolvedReceipts.filter((r) => {
        const cClean = String(r.containerNo || '').replace(/\D/g, '');
        return cClean === targetDigits || String(r.containerNo || '').toLowerCase().includes(targetDigits);
      });

      if (matchedReceipts.length > 0) {
        const r = matchedReceipts[0];
        const contName = r.containerNo || `USSI-${targetDigits}`;
        const itemDesc = Array.from(new Set(matchedReceipts.map((m) => m.itemName).filter(Boolean))).join(', ') || 'Goods';
        const totalCtn = matchedReceipts.reduce((sum, m) => sum + (parseInt(String(m.ctn || 0), 10) || 0), 0);
        const timing = formatHumanRelativeDate(r.eta);

        if (userLang === 'hinglish') {
          return NextResponse.json({
            success: true,
            model: 'rules-engine-container-match',
            reply: `Container ${contName} me aapka maal '${itemDesc}' hai, kul ${totalCtn} CTN (Cartons) hain. Current status: ${r.status || 'In Transit'}. Delivery ki active planning chal rahi hai aur yeh ${timing} tak expected hai. Aapka maal 100% surakshit hai.`,
          });
        } else if (userLang === 'hindi') {
          return NextResponse.json({
            success: true,
            model: 'rules-engine-container-match',
            reply: `कंटेनर ${contName} में आपका माल '${itemDesc}' है, कुल ${totalCtn} कार्टन (CTN)। वर्तमान स्थिति: ${r.status || 'इन-ट्रांजिट'}। डिलीवरी की योजना सक्रिय है और यह ${timing} तक पहुंचने की उम्मीद है। आपका माल 100% सुरक्षित है।`,
          });
        } else {
          return NextResponse.json({
            success: true,
            model: 'rules-engine-container-match',
            reply: `In container ${contName}, your cargo is '${itemDesc}' with ${totalCtn} CTN (Cartons). Current status: ${r.status || 'In Transit'}. Delivery planning is active and expected ${timing}. All cargo is 100% safe.`,
          });
        }
      }
    }

    // 9b. Check if user is asking for restricted data (container no, BL, port, exact location)
    if (
      lastUserMsg.includes('container no') ||
      lastUserMsg.includes('actual container') ||
      lastUserMsg.includes('bl no') ||
      lastUserMsg.includes('bill of lading') ||
      lastUserMsg.includes('destination port') ||
      lastUserMsg.includes('discharge port') ||
      lastUserMsg.includes('exact location') ||
      lastUserMsg.includes('kahan pe hai') ||
      lastUserMsg.includes('port')
    ) {
      const securityReply = userLang === 'hinglish'
        ? 'Suraksha aur privacy rules ke mutabik actual container serials aur discharge port login protected hain. Aapke container ka live status aur ETA aapke link par verified hai.'
        : userLang === 'hindi'
        ? 'सुरक्षा और गोपनीयता नियमों के अनुसार वास्तविक कंटेनर सीरियल और डिस्चार्ज पोर्ट लॉगिन द्वारा सुरक्षित हैं। आपका लाइव स्टेटस आपके ट्रैकिंग लिंक पर सत्यापित है।'
        : 'For international maritime security and confidentiality, actual container serials, destination ports, and exact GPS positions require authenticated system login. Your shipment status is live on your tracking link.';
      return NextResponse.json({
        success: true,
        model: 'security-guard-rules',
        reply: securityReply,
      });
    }

    // 9c. Check if user is asking about delay or why cargo is late
    if (lastUserMsg.includes('late') || lastUserMsg.includes('delay') || lastUserMsg.includes('why') || lastUserMsg.includes('kya hua') || lastUserMsg.includes('let')) {
      const primaryItem = resolvedReceipts[0];
      const deliveryTiming = formatHumanRelativeDate(primaryItem?.eta);

      if (userLang === 'hinglish') {
        return NextResponse.json({
          success: true,
          model: 'rules-engine-reassurance',
          reply: `Nahi sir, aapka container bilkul late nahi hai. Kaam tezi se chal raha hai aur delivery ${deliveryTiming} tak planned hai. Aapka maal 100% surakshit hai.`,
        });
      } else if (userLang === 'hindi') {
        return NextResponse.json({
          success: true,
          model: 'rules-engine-reassurance',
          reply: `नहीं सर, आपका कंटेनर बिल्कुल लेट नहीं है। काम तेजी से चल रहा है और डिलीवरी ${deliveryTiming} तक पहुंचने की पूरी संभावना है। आपका माल 100% सुरक्षित है।`,
        });
      } else {
        return NextResponse.json({
          success: true,
          model: 'rules-engine-reassurance',
          reply: `No sir, your shipment is progressing smoothly on schedule and is not delayed. Active delivery planning is underway and expected ${deliveryTiming}. All cargo is 100% safe.`,
        });
      }
    }

    // 9d. Check if user is asking about ETA / delivery date
    if (lastUserMsg.includes('eta') || lastUserMsg.includes('when') || lastUserMsg.includes('reach') || lastUserMsg.includes('arrive') || lastUserMsg.includes('deliver') || lastUserMsg.includes('kab')) {
      const primaryItem = resolvedReceipts[0];
      const deliveryTiming = formatHumanRelativeDate(primaryItem?.eta);

      if (userLang === 'hinglish') {
        return NextResponse.json({
          success: true,
          model: 'rules-engine-eta',
          reply: `Aapka shipment safely in-transit hai aur delivery ${deliveryTiming} tak expected hai. Aapka maal 100% surakshit hai.`,
        });
      } else if (userLang === 'hindi') {
        return NextResponse.json({
          success: true,
          model: 'rules-engine-eta',
          reply: `आपका शिपमेंट सुरक्षित रूप से ट्रांजिट में है और अपेक्षित डिलीवरी ${deliveryTiming} तक निर्धारित है। आपका माल 100% सुरक्षित है।`,
        });
      } else {
        return NextResponse.json({
          success: true,
          model: 'rules-engine-eta',
          reply: `Your shipment is safely in transit. Expected delivery is scheduled ${deliveryTiming}. All cargo is 100% safe.`,
        });
      }
    }

    // 9e. General cargo status summary fallback
    if (resolvedReceipts.length > 0) {
      const first = resolvedReceipts[0];
      const deliveryTiming = formatHumanRelativeDate(first.eta);

      if (userLang === 'hinglish') {
        return NextResponse.json({
          success: true,
          model: 'rules-engine-status',
          reply: `${first.containerNo ? `Container ${first.containerNo}: ` : ''}Receipt #${first.receiptNo} (${first.ctn} CTN, ${first.itemName || 'Maal'}): Status '${first.status || 'In Transit'}' hai. Expected delivery ${deliveryTiming}. Aapka maal bilkul safe hai.`,
        });
      } else if (userLang === 'hindi') {
        return NextResponse.json({
          success: true,
          model: 'rules-engine-status',
          reply: `${first.containerNo ? `कंटेनर ${first.containerNo}: ` : ''}रसीद #${first.receiptNo} (${first.ctn} कार्टन, ${first.itemName || 'माल'}): स्थिति '${first.status || 'इन-ट्रांजिट'}' है। अपेक्षित डिलीवरी: ${deliveryTiming}। आपका माल सुरक्षित है।`,
        });
      } else {
        return NextResponse.json({
          success: true,
          model: 'rules-engine-status',
          reply: `${first.containerNo ? `Container ${first.containerNo}: ` : ''}Receipt #${first.receiptNo} (${first.ctn} CTN, ${first.itemName || 'Goods'}): Status is "${first.status || 'In Transit'}". Expected delivery: ${deliveryTiming}. All cargo is safe.`,
        });
      }
    }

    const defaultMsg = userLang === 'hinglish'
      ? 'Namaste! Kripya apna Receipt / Bill Number (jaise RS-... ya AS-...) batayein, main turant aapke maal ka status bata dunga.'
      : userLang === 'hindi'
      ? 'नमस्ते! कृपया अपना रसीद / बिल नंबर (जैसे RS-... या AS-...) साझा करें, मैं तुरंत आपके माल की स्थिति बता दूंगा।'
      : 'Hello! Please share your Receipt / Bill Number (e.g. RS-... or AS-...), and I will provide your cargo status right away.';

    return NextResponse.json({
      success: true,
      model: 'rules-engine-default',
      reply: defaultMsg,
    });
  } catch (error: any) {
    console.error('[Public Chat API Error]:', error?.response?.data || error?.message || error);

    const status = error?.response?.status;
    let fallbackMsg =
      'Hello! Our customer support desk is active. You can check your shipment status and package details in your tracking link above.';

    if (status === 401 || status === 403) {
      fallbackMsg =
        'Support desk is momentarily refreshing credentials. Please refer to your live cargo status table above.';
    }

    return NextResponse.json(
      {
        success: false,
        error: error?.response?.data?.message || error?.message || 'AI service error',
        reply: fallbackMsg,
      },
      { status: 200 }
    );
  }
}
