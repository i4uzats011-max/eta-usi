import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { detectVipAdminQueryDomains } from '@/lib/vipRedisKnowledgeCache';
import {
  autoTagPhoneFromSinglePublicTrackingLink,
  extractPublicTrackingTokensFromText,
  extractSavedContactMarkaTokens,
  extractWhatsappStructuredEntities,
  isHumanArrivalNotificationMessage,
  scoreHumanArrivalNotificationReceipt,
  selectVerifiedPublicReceiptCandidate,
} from '@/lib/whatsappVectorMlModel';
import { evaluateAntiOverfitGuard, executeTransformedNestedLoop } from '@/lib/masterRecursiveMlController';
import {
  computeAdaptiveInferenceBudget,
  createReasoningTrail,
  evaluateKvm4ResourcePolicy,
  routeMixtureOfExperts,
  shouldRollbackDistillation,
} from '@/lib/adaptiveMoeDistillationEngine';
import {
  generateVipExcelReport,
  generateVipJpgReportSpec,
  generateVipPdfReport,
} from '@/lib/vipWhatsappReportExporter';
import {
  applyLearnedWhatsappTypoCorrections,
  applyUserPreferencesToReportRows,
  didUserExplicitlyRequestActualContainer,
  learnTypoCorrectionFromSelfCorrection,
  learnUserWhatsappPreferencesFromMessage,
  stripActualContainerFromText,
} from '@/lib/whatsappUserPreferenceMl';

test('VIP Redis domain router covers all 9 app tabs in Hindi, Hinglish, and English', () => {
  assert.ok(detectVipAdminQueryDomains('aaj ka pending dispatch aur gaadi detail do').includes('dispatch'));
  assert.ok(detectVipAdminQueryDomains('GST bill invoice summary bhejo').includes('billing'));
  assert.ok(detectVipAdminQueryDomains('khata aur party ledger outstanding balance kitna lena hai').includes('accounting'));
  assert.ok(detectVipAdminQueryDomains('exception report aur delayed containers dikhao').includes('exceptions'));
  assert.ok(detectVipAdminQueryDomains('khatuwas aur nhava sheva port clearance status').includes('clearance'));
  assert.ok(detectVipAdminQueryDomains('frozen loading plan list do').includes('loading_plans'));
  assert.ok(detectVipAdminQueryDomains('kitne active containers transit mein hain').includes('containers'));
  assert.ok(detectVipAdminQueryDomains('china warehouse total stock summary').includes('warehouses'));
  assert.ok(detectVipAdminQueryDomains('open pending tasks list').includes('tasks'));
  assert.ok(detectVipAdminQueryDomains('aaj ka full dashboard summary batao').includes('executive'));
});

test('Entity extractor parses USSI-380, ISO container codes, and excludes format words from markas', () => {
  const e1 = extractWhatsappStructuredEntities('USSI-380 loading list in JPG and PDF');
  assert.ok(e1.containers.includes('USSI-380'));
  assert.ok(!e1.markas.includes('JPG'));
  assert.ok(!e1.markas.includes('PDF'));
  assert.ok(!e1.markas.includes('LIST'));

  const e2 = extractWhatsappStructuredEntities('Check MSKU 1234567 and TCLU7654321 status');
  assert.ok(e2.containers.includes('MSKU1234567'));
  assert.ok(e2.containers.includes('TCLU7654321'));
});

test('Single Public Tracking Link 1-on-1 phone tagger strictly skips groups, VIPs, and multi-link chats', async () => {
  const toks = extractPublicTrackingTokensFromText(
    'Check https://eta-usi.vercel.app/track/trk_alpha123 and https://easyaccountindia.tech/track/trk_beta456',
  );
  assert.deepEqual(toks, ['trk_alpha123', 'trk_beta456']);

  const grp = await autoTagPhoneFromSinglePublicTrackingLink({
    chatKey: 'grp_1',
    senderPhone10: '9876543210',
    combinedText: 'https://eta-usi.vercel.app/track/trk_alpha123',
    recentCtx: '',
    isGroupChat: true,
    isVip: false,
    skipPersist: true,
  });
  assert.equal(grp.status, 'skipped_group');

  const vip = await autoTagPhoneFromSinglePublicTrackingLink({
    chatKey: 'vip_1',
    senderPhone10: '9266120876',
    combinedText: 'https://eta-usi.vercel.app/track/trk_alpha123',
    recentCtx: '',
    isGroupChat: false,
    isVip: true,
    skipPersist: true,
  });
  assert.equal(vip.status, 'skipped_vip');

  const staff = await autoTagPhoneFromSinglePublicTrackingLink({
    chatKey: 'John Sir',
    senderName: 'Office Dispatch Staff',
    senderPhone10: '9876543211',
    combinedText: 'https://eta-usi.vercel.app/track/trk_alpha123',
    recentCtx: '',
    isGroupChat: false,
    isVip: false,
    skipPersist: true,
  });
  assert.equal(staff.status, 'skipped_staff');

  const multi = await autoTagPhoneFromSinglePublicTrackingLink({
    chatKey: 'cust_multi',
    senderPhone10: '9876543210',
    combinedText: 'https://eta-usi.vercel.app/track/trk_alpha123',
    recentCtx: 'earlier: https://easyaccountindia.tech/track/trk_beta456',
    isGroupChat: false,
    isVip: false,
    skipPersist: true,
  });
  assert.equal(multi.status, 'skipped_multi_link');

  const single = await autoTagPhoneFromSinglePublicTrackingLink({
    chatKey: 'cust_single_unit_test_xyz',
    senderPhone10: '9811122233',
    combinedText: 'https://eta-usi.vercel.app/track/trk_onlyone99',
    recentCtx: 'https://easyaccountindia.tech/track/trk_onlyone99',
    isGroupChat: false,
    isVip: false,
    skipPersist: true,
  });
  assert.equal(single.status, 'linked');
  assert.equal(single.token, 'trk_onlyone99');
});

test('VIP Report Exporters generate valid Excel (.xlsx), PDF (.pdf + HTML), and JPG HTML spec', () => {
  const sampleRows = [
    { Receipt: '261205060', Warehouse: 'YW', Marka: 'TESTM', Party: 'Demo Party', Item: 'Shoes', CTN: 14, WeightKG: 218.9, CBM: 0.92, Status: 'In Transit' },
    { Receipt: '261205061', Warehouse: 'GZ', Marka: 'TESTM2', Party: 'Demo 2', Item: 'Bags', CTN: 10, WeightKG: 120.5, CBM: 0.65, Status: 'In Transit' },
  ];

  const xl = generateVipExcelReport({ title: 'USSI-380 Loading Sheet', filePrefix: 'test_ussi380', rows: sampleRows });
  assert.ok(xl && fs.existsSync(xl.filePath));
  const xlHead = fs.readFileSync(xl.filePath).subarray(0, 4).toString('hex');
  assert.equal(xlHead, '504b0304'); // Valid XLSX ZIP header
  fs.unlinkSync(xl.filePath);

  const pdf = generateVipPdfReport({ title: 'USSI-380 Loading Sheet', filePrefix: 'test_ussi380', rows: sampleRows, summaryLines: ['[CONTAINER USSI-380] ISO=MSKU123, TotalReceipts=2', 'Route: China -> India  •  ETA: 2026-12-28'] });
  assert.ok(pdf && fs.existsSync(pdf.filePath));
  assert.ok(fs.readFileSync(pdf.filePath).subarray(0, 5).toString('utf8') === '%PDF-');
  assert.ok(pdf.renderPdfHtml && pdf.renderPdfHtml.includes('TOTAL (2)') && pdf.renderPdfHtml.includes('@page{size:A4 landscape'));
  assert.ok(!pdf.renderPdfHtml.includes('ISO=MSKU123') && !pdf.renderPdfHtml.includes('[CONTAINER'));
  fs.unlinkSync(pdf.filePath);

  const jpg = generateVipJpgReportSpec({ title: 'USSI-380 Loading Sheet', filePrefix: 'test_ussi380', rows: sampleRows, summaryLines: ['[CONTAINER USSI-380] ISO=MSKU123, TotalReceipts=2', 'Route: China -> India  •  ETA: 2026-12-28'] });
  assert.ok(jpg && jpg.renderJpgHtml && jpg.renderJpgHtml.includes('TOTAL (2)') && jpg.renderJpgHtml.includes('#ffffff'));
  assert.ok(!jpg.renderJpgHtml.includes('ISO=MSKU123') && !jpg.renderJpgHtml.includes('[CONTAINER'));
});

test('On-Demand Actual Container (ISO) rule and per-user persistent ML preferences work accurately', async () => {
  assert.equal(didUserExplicitlyRequestActualContainer('ECG auto part in transit list do'), false);
  assert.equal(didUserExplicitlyRequestActualContainer('actual container number is list se hata do'), false);
  assert.equal(didUserExplicitlyRequestActualContainer('USSI-380 actual container number ke saath do'), true);
  assert.equal(didUserExplicitlyRequestActualContainer('Check CMAU4885493 status'), true);

  const learn = await learnUserWhatsappPreferencesFromMessage({
    phoneOrChatKey: '9900011223',
    rawText: 'actual container number aur rate is list se hata do aur hamesha JPG bhejna',
    skipPersist: true,
  });
  assert.equal(learn.learnedSomething, true);
  assert.equal(learn.profile.hideActualContainer, true);
  assert.equal(learn.profile.preferredFormat, 'jpg');
  assert.ok(learn.profile.excludedColumns.includes('Rate'));

  const rows = [{ Receipt: '261205060', Container: 'USSI-380', ISO: 'CMAU4885493', Marka: 'ECG', Rate: '120', CTN: 10 }];
  // Default (not on-demand): ISO MUST be stripped even with empty prefs!
  const defaultClean = applyUserPreferencesToReportRows(rows, {
    userKey: 'default',
    excludedColumns: [],
    includedColumns: [],
    hideActualContainer: false,
    preferredFormat: '',
    customInstructions: [],
    updatedAt: '',
  });
  assert.equal('ISO' in defaultClean[0], false);
  assert.equal(defaultClean[0].Container, 'USSI-380');

  // With user pref excluding Rate: both ISO and Rate removed!
  const userClean = applyUserPreferencesToReportRows(rows, learn.profile);
  assert.equal('ISO' in userClean[0], false);
  assert.equal('Rate' in userClean[0], false);

  // On-demand explicit request with default prefs: ISO IS included!
  const onDemand = applyUserPreferencesToReportRows(
    rows,
    { userKey: 'default', excludedColumns: [], includedColumns: [], hideActualContainer: false, preferredFormat: '', customInstructions: [], updatedAt: '' },
    { explicitActualContainer: true },
  );
  assert.equal(onDemand[0].ISO, 'CMAU4885493');

  const strippedTxt = stripActualContainerFromText('Container: USSI-380 (CMAU4885493) | ISO=CMAU4885493', true);
  assert.ok(!strippedTxt.includes('CMAU4885493'));
  assert.ok(strippedTxt.includes('USSI-380'));

  // Self-learning typo normalization & self-correction detection
  const normTypo = await applyLearnedWhatsappTypoCorrections('USII 105 aur USS 380 aur USSI 38O ka status');
  assert.ok(normTypo.includes('USSI-105'));
  assert.ok(normTypo.includes('USSI-380'));

  const learned = await learnTypoCorrectionFromSelfCorrection({
    currentText: 'ECG',
    recentCtx: 'User: EGC',
    skipPersist: true,
  });
  assert.deepEqual(learned.learnedPair, ['EGC', 'ECG']);

  const notContainerSwap = await learnTypoCorrectionFromSelfCorrection({
    currentText: 'USSI-385',
    recentCtx: 'User: USSI-380',
    skipPersist: true,
  });
  assert.equal(notContainerSwap.learnedPair, undefined);
});

test('Double-checked Warehouse + Saved Contact Marka Guard blocks WINK/NOWI mismatch and disambiguates duplicate receipts', () => {
  const winkTokens = extractSavedContactMarkaTokens({
    senderName: 'Mark WINK/25/AQZ/OMN',
    chatKey: 'Mark WINK/25/AQZ/OMN',
    profileMarkas: ['WINK/25', 'AQZ/OMN'],
  });
  assert.ok(winkTokens.includes('WINK'));
  assert.ok(winkTokens.includes('WINK25'));
  assert.ok(winkTokens.includes('AQZ'));
  assert.ok(winkTokens.includes('OMN'));

  // Exact real bug scenario: Mark WINK/25/AQZ/OMN must NEVER receive NOWI's receipt #261215042 (KS-29)!
  const mismatch = selectVerifiedPublicReceiptCandidate({
    docs: [{ receipt: '261215042', warehouse: 'KS-29', mainMarka: 'NOWI', english: 'Dresses & Gowns' }],
    warehouseHints: [],
    contactMarkas: winkTokens,
    fromImage: true,
    imageDoubleChecked: true,
  });
  assert.equal(mismatch.doc, null);
  assert.equal(mismatch.blockedReason, 'contact_marka_mismatch_silent_handoff');

  // Matching WINK25 receipt MUST pass 100%
  const matchOk = selectVerifiedPublicReceiptCandidate({
    docs: [{ receipt: '261202047', warehouse: 'RS-21', mainMarka: 'WINK25', english: 'Rubber Oil Shaft Seals' }],
    warehouseHints: ['RS-21'],
    contactMarkas: winkTokens,
    fromImage: true,
    imageDoubleChecked: true,
  });
  assert.equal(matchOk.blockedReason, '');
  assert.equal(matchOk.doc?.receipt, '261202047');

  // Duplicate receipt across 2 warehouses (AS-14:STARK vs KS-29:AKS02)
  const dupDocs = [
    { receipt: '260905007', warehouse: 'AS-14', mainMarka: 'STARK' },
    { receipt: '260905007', warehouse: 'KS-29', mainMarka: 'AKS02' },
  ];
  const byWh = selectVerifiedPublicReceiptCandidate({
    docs: dupDocs,
    warehouseHints: ['KS-29'],
    contactMarkas: [],
  });
  assert.equal(byWh.doc?.mainMarka, 'AKS02');

  const byContact = selectVerifiedPublicReceiptCandidate({
    docs: dupDocs,
    warehouseHints: [],
    contactMarkas: ['STARK'],
  });
  assert.equal(byContact.doc?.warehouse, 'AS-14');

  const ambiguous = selectVerifiedPublicReceiptCandidate({
    docs: dupDocs,
    warehouseHints: [],
    contactMarkas: [],
  });
  assert.equal(ambiguous.doc, null);
  assert.equal(ambiguous.blockedReason, 'ambiguous_multi_warehouse_silent_handoff');
});

test('Human Arrival Notification ML Learner scores >90% only for verified 1-on-1 matches and guards groups/staff/multi-link/mismatches', () => {
  assert.equal(
    isHumanArrivalNotificationMessage('Arrival Notification: Receipt #261202047 (Marka: WINK25, WH: RS-21, 108 CTN) has arrived and is ready for delivery.'),
    true,
  );
  assert.equal(
    isHumanArrivalNotificationMessage('Aapka maal aa gaya hai, Receipt 261202047 RS-21 godown se delivery ready hai.'),
    true,
  );
  assert.equal(isHumanArrivalNotificationMessage('Ok sir noted'), false);
  assert.equal(isHumanArrivalNotificationMessage('Apologies for the earlier wrong automated message.'), false);

  const highConf = scoreHumanArrivalNotificationReceipt({
    outgoingText: 'Arrival Notification: Receipt #261202047 | Marka: WINK25 | Warehouse: RS-21 | Container: USSI-377 has arrived.',
    chatKey: 'Mark WINK/25/AQZ/OMN',
    senderName: 'Mark WINK/25/AQZ/OMN',
    phone10: '9811223344',
    isGroupChat: false,
    isVip: false,
    historicalMarkasCount: 2,
    distinctTrackingTokensCount: 1,
    hasExistingSingleTrackingToken: true,
    savedContactMarkas: ['WINK', 'WINK25', 'AQZ', 'OMN'],
    extractedWarehouses: ['RS-21'],
    extractedContainers: ['USSI-377'],
    candidateRow: { receipt: '261202047', warehouse: 'RS-21', mainMarka: 'WINK25', container: 'USSI-377' },
    totalDbMatchesForReceipt: 1,
  });
  assert.ok(highConf.confidence > 0.90, `Expected >0.90, got ${highConf.confidence}`);
  assert.equal(highConf.eligibleForProfileTag, true);
  assert.equal(highConf.eligibleForPublicLinkAutoAdd, true);

  // No existing public link -> NEVER auto-create link, but profile tagging succeeds!
  const noLink = scoreHumanArrivalNotificationReceipt({
    outgoingText: 'Arrival Notification: Receipt #261202047 | Marka: WINK25 | Warehouse: RS-21 ready for delivery.',
    chatKey: 'Mark WINK/25/AQZ/OMN',
    senderName: 'Mark WINK/25/AQZ/OMN',
    phone10: '9811223344',
    distinctTrackingTokensCount: 0,
    hasExistingSingleTrackingToken: false,
    savedContactMarkas: ['WINK25'],
    extractedWarehouses: ['RS-21'],
    extractedContainers: [],
    candidateRow: { receipt: '261202047', warehouse: 'RS-21', mainMarka: 'WINK25' },
    totalDbMatchesForReceipt: 1,
  });
  assert.ok(noLink.confidence > 0.90);
  assert.equal(noLink.eligibleForProfileTag, true);
  assert.equal(noLink.eligibleForPublicLinkAutoAdd, false);

  // 2+ different public tracking links -> NEVER auto-add!
  const multiLink = scoreHumanArrivalNotificationReceipt({
    outgoingText: 'Arrival Notification: Receipt #261202047 | Marka: WINK25 | Warehouse: RS-21 ready for delivery.',
    chatKey: 'Mark WINK/25/AQZ/OMN',
    senderName: 'Mark WINK/25/AQZ/OMN',
    phone10: '9811223344',
    distinctTrackingTokensCount: 2,
    hasExistingSingleTrackingToken: false,
    savedContactMarkas: ['WINK25'],
    extractedWarehouses: ['RS-21'],
    extractedContainers: [],
    candidateRow: { receipt: '261202047', warehouse: 'RS-21', mainMarka: 'WINK25' },
    totalDbMatchesForReceipt: 1,
  });
  assert.equal(multiLink.eligibleForPublicLinkAutoAdd, false);

  // Marka contradiction -> drops way below threshold, BLOCKED!
  const contradiction = scoreHumanArrivalNotificationReceipt({
    outgoingText: 'Arrival Notification: Receipt #261215042 has arrived.',
    chatKey: 'Mark WINK/25/AQZ/OMN',
    senderName: 'Mark WINK/25/AQZ/OMN',
    phone10: '9811223344',
    distinctTrackingTokensCount: 1,
    hasExistingSingleTrackingToken: true,
    savedContactMarkas: ['WINK25'],
    extractedWarehouses: [],
    extractedContainers: [],
    candidateRow: { receipt: '261215042', warehouse: 'KS-29', mainMarka: 'NOWI' },
    totalDbMatchesForReceipt: 1,
  });
  assert.ok(contradiction.confidence < 0.50);
  assert.equal(contradiction.eligibleForProfileTag, false);
  assert.equal(contradiction.eligibleForPublicLinkAutoAdd, false);

  // Group chat, VIP, Staff, and Ambiguous Multi-Warehouse -> ALL BLOCKED!
  const grp = scoreHumanArrivalNotificationReceipt({
    outgoingText: 'Arrival Notification: Receipt #261202047 arrived.',
    chatKey: 'WINK Group',
    phone10: '9811223344',
    isGroupChat: true,
    distinctTrackingTokensCount: 1,
    hasExistingSingleTrackingToken: true,
    savedContactMarkas: ['WINK25'],
    extractedWarehouses: ['RS-21'],
    extractedContainers: [],
    candidateRow: { receipt: '261202047', warehouse: 'RS-21', mainMarka: 'WINK25' },
    totalDbMatchesForReceipt: 1,
  });
  assert.equal(grp.confidence, 0);
  assert.equal(grp.reason, 'skipped_group');

  const ambig = scoreHumanArrivalNotificationReceipt({
    outgoingText: 'Arrival Notification: Receipt #260905007 has arrived.',
    chatKey: '+91 98112 23344',
    phone10: '9811223344',
    distinctTrackingTokensCount: 1,
    hasExistingSingleTrackingToken: true,
    savedContactMarkas: [],
    extractedWarehouses: [],
    extractedContainers: [],
    candidateRow: { receipt: '260905007', warehouse: 'KS-29', mainMarka: 'AKS02' },
    totalDbMatchesForReceipt: 2,
  });
  assert.ok(ambig.confidence < 0.50);
  assert.equal(ambig.eligibleForProfileTag, false);
  assert.equal(ambig.eligibleForPublicLinkAutoAdd, false);
});

test('Central Master Recursive ML Controller anti-overfitting guard prevents drift, bloat, and over-training', () => {
  // 1. Healthy balanced state -> LOW risk, early-stops cleanly (prevents over-training!)
  const healthy = evaluateAntiOverfitGuard(
    {
      totalVectors: 120,
      humanLearnedPairs: 40,
      uniqueChatKeys: 25,
      recentAiCalls: 80,
      recentAiErrorRatePct: 4.5,
      typoRulesCount: 18,
      userPrefProfilesCount: 12,
      currentConfidenceThreshold: 0.72,
    },
    1,
  );
  assert.equal(healthy.overfitRisk, 'LOW');
  assert.equal(healthy.regularizationApplied, false);
  assert.equal(healthy.shouldEarlyStop, true);
  assert.equal(healthy.clampedConfidenceThreshold, 0.72);
  assert.equal(healthy.dampenedLearningRate, 1.0);

  // 2. High error spike + typo bloat + low confidence drift -> HIGH risk, L2 dampening + clamping!
  const overfit = evaluateAntiOverfitGuard(
    {
      totalVectors: 300,
      humanLearnedPairs: 290,
      uniqueChatKeys: 2,
      recentAiCalls: 50,
      recentAiErrorRatePct: 32.0,
      typoRulesCount: 550,
      userPrefProfilesCount: 5,
      currentConfidenceThreshold: 0.40,
    },
    2,
  );
  assert.equal(overfit.overfitRisk, 'HIGH');
  assert.equal(overfit.regularizationApplied, true);
  assert.equal(overfit.shouldEarlyStop, false);
  assert.ok(overfit.clampedConfidenceThreshold >= 0.65 && overfit.clampedConfidenceThreshold <= 0.92);
  assert.equal(overfit.dampenedLearningRate, 0.125); // 0.25 / 2^(2-1)
  assert.ok(overfit.reasons.some((r) => r.includes('elevated_ai_error_rate')));
  assert.ok(overfit.reasons.some((r) => r.includes('typo_map_bloat')));
  assert.ok(overfit.reasons.some((r) => r.includes('vector_chat_skew_detected')));

  // 3. Nested Learning (3 timescales) + Loop Transformation (invariant hoisting, O(1) trampoline, fusion, early stop)
  const nested = executeTransformedNestedLoop({
    moduleId: 'whatsapp_vector_ml',
    initialWeight: 0.72,
    targetWeight: 0.80,
    baseLearningRate: 0.40,
    l2Decay: 0.05,
    maxSteps: 8,
  });
  assert.equal(nested.stackDepthConstantO1, true);
  assert.ok(nested.transformationsApplied.includes('invariant_hoisting'));
  assert.ok(nested.transformationsApplied.includes('tail_call_trampoline'));
  assert.ok(nested.transformationsApplied.includes('loop_fusion_3_timescale'));
  assert.equal(nested.nestedLayers.length, 3);
  assert.ok(nested.nestedLayers[0].learningRate > nested.nestedLayers[1].learningRate);
  assert.ok(nested.nestedLayers[1].learningRate > nested.nestedLayers[2].learningRate);
  for (const layer of nested.nestedLayers) {
    assert.ok(layer.regularizedWeight >= 0.65 && layer.regularizedWeight <= 0.92);
  }
});

test('Adaptive Computation, MoE Sparse Router, Distillation Auto-Rollback, Reasoning Trail, and KVM 4 Resource Manager work cleanly', () => {
  // 1. KVM 4 Resource Manager Policy (GREEN vs RED self-protection)
  const greenKvm = evaluateKvm4ResourcePolicy({
    cpuCores: 4,
    cpuLoad1m: 1.2,
    totalRamBytes: 16 * 1024 ** 3,
    freeRamBytes: 12 * 1024 ** 3,
  });
  assert.equal(greenKvm.mode, 'GREEN');
  assert.equal(greenKvm.allowNightlyTraining, true);
  assert.equal(greenKvm.maxInferenceScaleFactor, 3);

  const redKvm = evaluateKvm4ResourcePolicy({
    cpuCores: 4,
    cpuLoad1m: 3.8,
    totalRamBytes: 16 * 1024 ** 3,
    freeRamBytes: 1.5 * 1024 ** 3,
  });
  assert.equal(redKvm.mode, 'RED');
  assert.equal(redKvm.allowNightlyTraining, false);
  assert.equal(redKvm.allowLocalOllamaHeavy, false);
  assert.equal(redKvm.maxInferenceScaleFactor, 1);

  // 2. Adaptive Computation + Inference-Time Compute (VIP 15-30s vs Public 30s-5min, throttled on RED KVM)
  const vipBudget = computeAdaptiveInferenceBudget({
    isVip: true,
    hasImageOrPdf: false,
    queryLength: 45,
    hasReceiptOrContainerToken: true,
    isExportReportRequest: true,
    resourcePolicy: greenKvm,
  });
  assert.equal(vipBudget.computeTier, 'tier2_vip_express');
  assert.ok(vipBudget.maxLatencyMs <= 30000);
  assert.equal(vipBudget.inferenceTimeScaleFactor, 2);

  const pubDeep = computeAdaptiveInferenceBudget({
    isVip: false,
    hasImageOrPdf: true,
    queryLength: 50,
    hasReceiptOrContainerToken: true,
    resourcePolicy: greenKvm,
  });
  assert.equal(pubDeep.computeTier, 'tier3_deep_inference_verify');
  assert.equal(pubDeep.inferenceTimeScaleFactor, 3);
  assert.equal(pubDeep.enableTwoPassVision, true);

  const pubThrottledOnRed = computeAdaptiveInferenceBudget({
    isVip: false,
    hasImageOrPdf: true,
    queryLength: 50,
    hasReceiptOrContainerToken: true,
    resourcePolicy: redKvm,
  });
  assert.equal(pubThrottledOnRed.inferenceTimeScaleFactor, 1);

  // 3. Mixture of Experts (MoE) Sparse Top-K Routing
  const imgMoe = routeMixtureOfExperts({
    queryText: 'Check this Chinese receipt photo',
    isVip: false,
    hasImageOrPdf: true,
    hasReceiptToken: true,
  });
  assert.equal(imgMoe.primaryExpert, 'receipt_ocr_vision_expert');
  assert.equal(imgMoe.selectedExperts.length, 2);

  const vipMoe = routeMixtureOfExperts({
    queryText: 'USSI-380 loading list excel and pdf bhejo',
    isVip: true,
    hasImageOrPdf: false,
    hasContainerToken: true,
  });
  assert.equal(vipMoe.primaryExpert, 'logistics_sql_vip_expert');

  // 4. Model Distillation Golden Eval Auto-Rollback Guard
  assert.equal(shouldRollbackDistillation({ newAccuracyPct: 86.0, previousBestAccuracyPct: 92.0, sampleCount: 25 }), true);
  assert.equal(shouldRollbackDistillation({ newAccuracyPct: 94.5, previousBestAccuracyPct: 92.0, sampleCount: 25 }), false);

  // 5. Reasoning Trail Creation
  const trail = createReasoningTrail({
    chatKey: 'Mark WINK/25/AQZ/OMN',
    isVip: false,
    queryText: 'Receipt 261202047 status',
    adaptivePlan: pubDeep,
    moeDecision: imgMoe,
  });
  assert.equal(trail.steps.length, 2);
  assert.equal(trail.moeDecision.primaryExpert, 'receipt_ocr_vision_expert');
});

test('VIP ETA JPG/Excel 8-column layout keeps Container visible and supports dynamic Add/Remove columns', async () => {
  const etaRows = [
    {
      Receipt: '261216001',
      Warehouse: 'YIWU',
      Container: 'USSI-380',
      Goods: 'Power Tools',
      CBM: 2.1,
      Weight: 300,
      Carton: 30,
      Date: '2027-01-12',
    },
    {
      Receipt: '261216002',
      Warehouse: 'GUANGZHOU',
      Container: 'USSI-383',
      Goods: 'Hardware Hinges',
      CBM: 3.4,
      Weight: 410,
      Carton: 50,
      Date: '2027-01-18',
    },
  ];

  // Exact column order + Container visibility + Weight/Carton totals in JPG table HTML
  assert.deepEqual(Object.keys(etaRows[0]), ['Receipt', 'Warehouse', 'Container', 'Goods', 'CBM', 'Weight', 'Carton', 'Date']);
  const etaJpg = generateVipJpgReportSpec({ title: 'H2A ETA Report', filePrefix: 'test_eta_cols', rows: etaRows });
  assert.ok(etaJpg && etaJpg.renderJpgHtml);
  assert.ok(etaJpg.renderJpgHtml.includes('>Container<'));
  assert.ok(etaJpg.renderJpgHtml.includes('USSI-380'));
  assert.ok(etaJpg.renderJpgHtml.includes('>Weight<'));
  assert.ok(etaJpg.renderJpgHtml.includes('>Carton<'));
  assert.ok(etaJpg.renderJpgHtml.includes('80 CTN') || etaJpg.renderJpgHtml.includes('>80<'));

  // Dynamic "remove the date" and "add the date" column preferences
  const prefPath = `${process.cwd()}/ml_customs/data/whatsapp_user_preferences.json`;
  const hadPref = fs.existsSync(prefPath);
  const prevPrefRaw = hadPref ? fs.readFileSync(prefPath, 'utf-8') : '';
  const uniqueUser = `eta_col_pref_${Date.now()}`;
  try {
    const removedPref = await learnUserWhatsappPreferencesFromMessage({
      phoneOrChatKey: uniqueUser,
      rawText: 'remove the date and remove warehouse',
    });
    assert.ok(removedPref.profile.excludedColumns.includes('Date'));
    assert.ok(removedPref.profile.excludedColumns.includes('Warehouse'));
    const afterRemove = applyUserPreferencesToReportRows(etaRows, removedPref.profile);
    assert.equal('Date' in afterRemove[0], false);
    assert.equal('Warehouse' in afterRemove[0], false);
    assert.equal(afterRemove[0].Container, 'USSI-380');
    assert.equal(afterRemove[0].Carton, 30);

    const addedBackPref = await learnUserWhatsappPreferencesFromMessage({
      phoneOrChatKey: uniqueUser,
      rawText: 'add the date',
    });
    assert.equal(addedBackPref.profile.excludedColumns.includes('Date'), false);
    assert.ok(addedBackPref.profile.excludedColumns.includes('Warehouse'));
    const afterAddBack = applyUserPreferencesToReportRows(etaRows, addedBackPref.profile);
    assert.equal(afterAddBack[0].Date, '2027-01-12');
    assert.equal('Warehouse' in afterAddBack[0], false);
  } finally {
    if (hadPref) fs.writeFileSync(prefPath, prevPrefRaw, 'utf-8');
    else if (fs.existsSync(prefPath)) fs.unlinkSync(prefPath);
  }
});
