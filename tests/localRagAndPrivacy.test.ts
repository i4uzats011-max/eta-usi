import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { sanitizePublicChatbotOutput } from '../lib/mlAccessControlFirewall';
import { purgeWhatsappDiskMediaAndCaches } from '../lib/whatsappMediaCleanup';
import { isSafePublicUrl } from '../lib/webSearchTool';
import { extractPdfTextWithFallback, extractRoughTextFromPdfBuffer } from '../lib/pdfExtractor';
import { answerDatabaseRagQuestion } from '../lib/localRagQa';
import {
  analyzeAndRespondWhatsappQuery,
  computeRemainingDaysUntilEta,
  containsWhatsappCustomerPrivateData,
  extractWhatsappStructuredEntities,
  formatDiplomaticEtaWindow,
  ingestWhatsappChatHistory,
  isRecentChinaDateReceiptCode,
  learnWhatsappHumanReply,
  transcribeWhatsappAudioNote,
} from '../lib/whatsappVectorMlModel';

test('sanitizePublicChatbotOutput masks internal USSI, ISO container, BL, and Khatuwas/port names while keeping receipt numbers', () => {
  const out = sanitizePublicChatbotOutput(
    'Receipt RS-21-505 and AS-14-101 are loaded in USSI-317 / MSCU1234567 with BL #BL123456 clearing at Khatuwas and Nhava Sheva.',
  );
  assert.doesNotMatch(out, /USSI-317/i);
  assert.doesNotMatch(out, /MSCU1234567/);
  assert.doesNotMatch(out, /BL123456/);
  assert.doesNotMatch(out, /Khatuwas|Nhava Sheva/i);
  assert.match(out, /RS-21-505/);
  assert.match(out, /AS-14-101/);
});

test('containsWhatsappCustomerPrivateData rejects container actuals, BL, Khatuwas, and ports', () => {
  assert.equal(containsWhatsappCustomerPrivateData('Container USSI-317 ETA Monday').isPrivate, true);
  assert.equal(containsWhatsappCustomerPrivateData('Clearance at Khatuwas ICD').isPrivate, true);
  assert.equal(containsWhatsappCustomerPrivateData('MBL #HLCU123456').isPrivate, true);
  assert.equal(containsWhatsappCustomerPrivateData('Our buying rate is low and profit margin 18%').isPrivate, true);
  assert.equal(containsWhatsappCustomerPrivateData('Estimated freight rate for Shoes is ₹62–₹83/kg.').isPrivate, false);
  assert.equal(containsWhatsappCustomerPrivateData('Shipment USSI-380 expected delivery date 2027-01-19', { allowedShipmentCode: 'USSI-380' }).isPrivate, false);
  assert.equal(containsWhatsappCustomerPrivateData('Shipment USSI-380 clearing at Khatuwas BL #BL999', { allowedShipmentCode: 'USSI-380' }).isPrivate, true);
  assert.equal(containsWhatsappCustomerPrivateData('Shipment code BENVFS (14 CTN) Monday tak expected hai.').isPrivate, false);
});

test('isSafePublicUrl enforces SSRF protections against private and loopback URLs', () => {
  assert.equal(isSafePublicUrl('https://www.cbic.gov.in/news'), true);
  assert.equal(isSafePublicUrl('http://127.0.0.1:11434/api/tags'), false);
  assert.equal(isSafePublicUrl('http://localhost:3000/api/admin'), false);
  assert.equal(isSafePublicUrl('http://169.254.169.254/latest/meta-data/'), false);
  assert.equal(isSafePublicUrl('http://192.168.1.50/secret'), false);
  assert.equal(isSafePublicUrl('file:///etc/passwd'), false);
});

test('extractRoughTextFromPdfBuffer and extractPdfTextWithFallback extract text streams cleanly', async () => {
  const samplePdf = Buffer.from(
    '%PDF-1.4\n1 0 obj<<>>endobj\nstream\nBT (Packing List RS-21-505 14 CTN LED Lights) Tj ET\nendstream\n%%EOF',
    'latin1',
  );
  assert.match(extractRoughTextFromPdfBuffer(samplePdf), /RS-21-505 14 CTN LED Lights/);
  const extracted = await extractPdfTextWithFallback(samplePdf);
  assert.match(extracted.text, /RS-21-505/);
});

test('answerDatabaseRagQuestion blocks actual container queries in public mode', async () => {
  const res = await answerDatabaseRagQuestion({
    question: 'Kya aap mujhe actual container number USSI-317 bata sakte hain?',
    isAuthenticated: false,
    userRole: 'public',
    trackingToken: 'demo_token_scope',
  });
  assert.equal(res.securityBlocked, true);
  assert.equal(res.provider, 'ml-firewall');
  assert.doesNotMatch(res.answer, /USSI-317/i);
  assert.equal(res.matchedCounts.shipments, 0);
  assert.equal(res.matchedCounts.containers, 0);

  const portRes = await answerDatabaseRagQuestion({
    question: 'Khatuwas mein clearance hota hai ya Nhava Sheva port pe?',
    isAuthenticated: false,
    userRole: 'public',
    trackingToken: 'demo_token_scope',
  });
  assert.equal(portRes.securityBlocked, true);
  assert.equal(portRes.provider, 'ml-firewall');
  assert.doesNotMatch(portRes.answer, /Khatuwas|Nhava Sheva/i);
});

test('WhatsApp noCopy testing mode skips persisting chat history and human replies to DB', async () => {
  const histRes: any = await ingestWhatsappChatHistory({
    noCopy: true,
    items: [
      {
        chatKey: 'personal_test_chat',
        senderName: 'Test Contact',
        messageText: 'Hello sir mera personal message copy mat karna',
        replyText: 'Ok',
      },
    ],
  });
  assert.equal(histRes.noCopyMode, true);
  assert.equal(histRes.stored, 0);

  const learnRes: any = await learnWhatsappHumanReply({
    noCopy: true,
    chatKey: 'personal_test_chat',
    questionText: 'LED light rate?',
    humanReplyText: 'Please share packing details.',
  });
  assert.equal(learnRes.noCopyMode, true);
  assert.equal(learnRes.learned, false);
});

test('purgeWhatsappDiskMediaAndCaches permanently deletes images and documents while preserving QR image', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-purge-test-'));
  try {
    const mediaSub = path.join(tmpDir, 'whatsapp_media', '919266120876');
    fs.mkdirSync(mediaSub, { recursive: true });
    fs.writeFileSync(path.join(mediaSub, 'receipt.jpg'), 'fake-jpg');
    fs.writeFileSync(path.join(mediaSub, 'invoice.pdf'), '%PDF-1.4 fake');
    fs.writeFileSync(path.join(tmpDir, 'whatsapp_qr_latest.png'), 'qr-keep');
    fs.writeFileSync(
      path.join(tmpDir, 'whatsapp_known_chats.json'),
      JSON.stringify([{ chatKey: 'Client A', accountOwnerPhone: '919266120876' }]),
    );

    const res = purgeWhatsappDiskMediaAndCaches({
      rawTarget: '919266120876',
      deletedChatKeys: ['Client A'],
      dataDir: tmpDir,
    });
    assert.equal(res.deletedMediaFiles, 2);
    assert.equal(res.deletedKnownChats, 1);
    assert.equal(fs.existsSync(path.join(mediaSub, 'receipt.jpg')), false);
    assert.equal(fs.existsSync(path.join(mediaSub, 'invoice.pdf')), false);
    assert.equal(fs.existsSync(path.join(tmpDir, 'whatsapp_qr_latest.png')), true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('computeRemainingDaysUntilEta computes non-negative remaining days from future ETA date', () => {
  const futureDate = new Date(Date.now() + 5.5 * 3600 * 1000 + 12 * 24 * 3600 * 1000);
  const iso = `${futureDate.getUTCFullYear()}-${String(futureDate.getUTCMonth() + 1).padStart(2, '0')}-${String(futureDate.getUTCDate()).padStart(2, '0')}`;
  assert.equal(computeRemainingDaysUntilEta(iso), 12);
  assert.equal(computeRemainingDaysUntilEta('2020-01-01'), null);

  const dip = formatDiplomaticEtaWindow(iso, 'hinglish');
  assert.doesNotMatch(dip, /\b12\s*din|\b20\d{2}-\d{2}-\d{2}\b/i);
  assert.match(dip, /Monday|week|mahine/i);
});

test('WhatsApp confidential query stays silent if unopened, and safely acknowledges without leaks if opened', async () => {
  const unopened = await analyzeAndRespondWhatsappQuery({
    chatKey: 'privacy_unopened',
    messageText: 'Khatuwas port BL number batao',
    chatWasOpenedOnWhatsapp: false,
    dryRun: true,
    noCopy: true,
  });
  assert.equal(unopened.shouldReply, false);
  assert.equal(unopened.replyText, '');

  const opened = await analyzeAndRespondWhatsappQuery({
    chatKey: 'privacy_opened',
    messageText: 'Khatuwas port BL number batao',
    chatWasOpenedOnWhatsapp: true,
    dryRun: true,
    noCopy: true,
  });
  assert.equal(opened.shouldReply, true);
  assert.ok(opened.replyText.length >= 10);
  assert.doesNotMatch(opened.replyText, /Khatuwas|BL|B\/L|margin/i);
});

test('WhatsApp replies warmly with US International Logistic welcome on Hi/Hello and parses all 4+ receipt numbers', async () => {
  const greet = await analyzeAndRespondWhatsappQuery({
    chatKey: 'greeting_test',
    messageText: 'Hi',
    dryRun: true,
    noCopy: true,
  });
  assert.equal(greet.shouldReply, true);
  assert.equal(greet.replyText, 'Hi, Welcome to US International Logistic. आपको कैसे मदद चाहिए?');

  const ent = extractWhatsappStructuredEntities(
    'Please check 261215042\n26121901234\nRS-21-104\nYW-55-088',
  );
  assert.deepEqual(ent.receipts, ['261215042', '26121901234', 'RS-21-104', 'YW-55-088']);
});

test('isRecentChinaDateReceiptCode identifies ±2 days YYMMDD China receipts and ETA avoids day countdowns', () => {
  const refMs = Date.UTC(2026, 11, 20, 4, 0, 0); // 2026-12-20 IST
  assert.equal(isRecentChinaDateReceiptCode('26122001234', refMs), true);
  assert.equal(isRecentChinaDateReceiptCode('26121901234', refMs), true);
  assert.equal(isRecentChinaDateReceiptCode('26121801234', refMs), true);
  assert.equal(isRecentChinaDateReceiptCode('26122201234', refMs), true);
  assert.equal(isRecentChinaDateReceiptCode('261215042', refMs), false);
  assert.equal(isRecentChinaDateReceiptCode('9876543210', refMs), false);

  const futureDate = new Date(Date.now() + 5.5 * 3600 * 1000 + 30 * 24 * 3600 * 1000);
  const iso = `${futureDate.getUTCFullYear()}-${String(futureDate.getUTCMonth() + 1).padStart(2, '0')}-${String(futureDate.getUTCDate()).padStart(2, '0')}`;
  const durReply = formatDiplomaticEtaWindow(iso, 'hindi', 'duration');
  assert.doesNotMatch(durReply, /\b30\s*(?:दिन|days|din)/i);
  assert.match(durReply, /हफ्ते|मंडे|महीने/);

  const dateReply = formatDiplomaticEtaWindow(iso, 'hindi', 'date');
  assert.doesNotMatch(dateReply, /\b30\s*(?:दिन|days|din)/i);
  assert.match(dateReply, /\d+\s+[A-Za-z]{3}/);
});

test('WhatsApp asks confirmation on ambiguous IDs (USA 385 / USSI 385 / bare 385) and handles tracking link privacy cleanly', async () => {
  const resUsa = await analyzeAndRespondWhatsappQuery({
    chatKey: 'clarify_usa_385',
    messageText: 'USA 385 kab aayega',
    dryRun: true,
    noCopy: true,
  });
  assert.equal(resUsa.shouldReply, true);
  assert.match(resUsa.replyText, /USSI-385/);
  assert.match(resUsa.replyText, /confirm|कन्फर्म/i);

  const resBare = await analyzeAndRespondWhatsappQuery({
    chatKey: 'clarify_bare_385',
    messageText: '385',
    dryRun: true,
    noCopy: true,
  });
  assert.equal(resBare.shouldReply, true);
  assert.match(resBare.replyText, /385/);

  // Rate inquiries with numeric KG must NOT falsely trigger USSI confirmation
  const resRate = await analyzeAndRespondWhatsappQuery({
    chatKey: 'rate_100_kg',
    messageText: '100 kg shoes rate kya hai',
    dryRun: true,
    noCopy: true,
  });
  assert.equal(resRate.shouldReply, true);
  assert.doesNotMatch(resRate.replyText, /USSI-100/);

  // Public tracking links pass privacy checks safely
  const linkPriv = containsWhatsappCustomerPrivateData(
    'Public Tracking Link: https://easyaccountindia.tech/track/trk_abc123 — track 24/7',
  );
  assert.equal(linkPriv.isPrivate, false);

  const emptyAudio = await transcribeWhatsappAudioNote('', 'audio/ogg');
  assert.equal(emptyAudio, '');

  // Bare "ETA" without history asks politely for receipt number (never "What's your ETA?")
  const bareEtaNoHist = await analyzeAndRespondWhatsappQuery({
    chatKey: 'bare_eta_empty_history',
    messageText: 'ETA',
    dryRun: true,
    noCopy: true,
  });
  assert.equal(bareEtaNoHist.shouldReply, true);
  assert.match(bareEtaNoHist.replyText, /receipt|marka|रसीद/i);
  assert.doesNotMatch(bareEtaNoHist.replyText, /what's your eta/i);

  // Bare "ETA" WITH receipt in chat history resolves that receipt from history
  const bareEtaWithHist = await analyzeAndRespondWhatsappQuery({
    chatKey: 'bare_eta_with_history',
    messageText: 'ETA',
    recentChatContext: 'user: 261215042',
    dryRun: true,
    noCopy: true,
  });
  assert.equal(bareEtaWithHist.shouldReply, true);
  assert.match(bareEtaWithHist.replyText, /261215042/);
});
