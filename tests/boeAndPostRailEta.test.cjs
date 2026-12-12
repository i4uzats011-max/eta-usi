const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('BOE Tracker, Midnight Cron, Operation Head Click Modal & 68 CBM Optimizer wiring verification', () => {
  const root = path.resolve(__dirname, '..');

  // 1. Verify Container model has BOE & Customs fields
  const containerModel = fs.readFileSync(path.join(root, 'models', 'Container.ts'), 'utf8');
  for (const field of ['boeNumber', 'boeDate', 'boeStatus', 'portCode', 'dutyAmountInr', 'railOutDate', 'oocDate']) {
    assert.ok(containerModel.includes(field), `Container model missing ${field}`);
  }

  // 2. Verify Post-Rail-Out 4-7 day holiday-aware ML buffer in dateUtils
  const dateUtils = fs.readFileSync(path.join(root, 'lib', 'dateUtils.ts'), 'utf8');
  assert.ok(dateUtils.includes('computeMlPostRailOutBufferEta'), 'Missing computeMlPostRailOutBufferEta');
  assert.ok(dateUtils.includes('Math.max(4, Math.min(7, rawDays))'), 'Buffer must clamp strictly between 4 and 7 days');

  // 3. Verify Midnight 12:00 AM IST cron (30 18 * * * UTC) in vercel.json & cron route
  const vercelJson = JSON.parse(fs.readFileSync(path.join(root, 'vercel.json'), 'utf8'));
  const midnightCron = vercelJson.crons.find((c) => c.path === '/api/cron/boe-midnight-sync');
  assert.ok(midnightCron, 'Missing /api/cron/boe-midnight-sync in vercel.json');
  assert.equal(midnightCron.schedule, '30 18 * * *');

  // 4. Verify Clearance Portal has Tab 5 BOE & Clearance Tracker and clearance_user role enabled
  const clearancePage = fs.readFileSync(path.join(root, 'app', 'clearance', 'page.tsx'), 'utf8');
  assert.ok(clearancePage.includes("'clearance_user'"), 'clearance_user role must be permitted in /clearance');
  assert.ok(clearancePage.includes('5. BOE &amp; Clearance Tracker'), 'Tab 5 BOE & Clearance Tracker missing');

  // 5. Verify Operation Head & Sales Head show BOTH Internal + Coding Container Numbers & 5-Stage Route/Clearance Stepper + 30m Cooldown
  const opsPage = fs.readFileSync(path.join(root, 'app', 'operations', 'page.tsx'), 'utf8');
  const salesPage = fs.readFileSync(path.join(root, 'app', 'sales', 'page.tsx'), 'utf8');
  assert.ok(opsPage.includes('BoeHoverQuestionBadge'), 'Operations page missing click-to-open BOE container modal');
  assert.ok(opsPage.includes('getRouteFiveStages'), 'Operations page missing 5-stage green-tick route & clearance timeline');
  assert.ok(opsPage.includes('1. China Cleared'), 'Operations page missing Stage 1 China Cleared');
  assert.ok(opsPage.includes('4. Duty Paid'), 'Operations page missing Stage 4 Duty Paid');
  assert.ok(opsPage.includes('handleRunLiveOperationsAgent'), 'Operations page missing live agent refresh button');
  assert.ok(salesPage.includes('SundayKiteCodeBadge'), 'Sales page missing Coding Container badge');

  // 6. Verify 68 CBM + 28T weight maximization, 3 Split Modes, Copy ML & Restricted blocking, and Nightly 12 AM ML Tagging Agent
  const optimizer = fs.readFileSync(path.join(root, 'lib', 'loadingOptimizer.ts'), 'utf8');
  assert.ok(optimizer.includes('Pass 1C: Weight-Maximizing 28-Ton Upgrade Swap Pass'), 'Missing 28T weight upgrade swap pass');
  assert.ok(optimizer.includes('Pass 2B: Aggressive Carton-Cut 68 CBM = 28T Weight Maximizer'), 'Missing Aggressive 68 CBM = 28T carton-cut optimizer');
  assert.ok(optimizer.includes('Pass 1B-2: In NO_SPLIT mode'), 'Missing NO_SPLIT 1-for-2 whole-lot closer');
  assert.ok(optimizer.includes('[RESTRICTED CARGO]'), 'Missing Restricted cargo marking');
  assert.ok(optimizer.includes('[COPY GOODS'), 'Missing Copy ML marking');

  const livePanel = fs.readFileSync(path.join(root, 'components', 'LiveAutoLoadingPlanPanel.tsx'), 'utf8');
  assert.ok(livePanel.includes('1. No Split'), 'Missing No Split option card');
  assert.ok(livePanel.includes('2. Exceptionally Split'), 'Missing Exceptionally Split option card');
  assert.ok(livePanel.includes('3. Normal / Optimize (68m³ = 28T)'), 'Missing Normal / Optimize 68m³ = 28T option card');

  const remarkEngine = fs.readFileSync(path.join(root, 'lib', 'salesClearanceRemarkEngine.ts'), 'utf8');
  assert.ok(remarkEngine.includes('runNightlyCustomsMlTaggingAgent'), 'Missing runNightlyCustomsMlTaggingAgent');
  const midnightRoute = fs.readFileSync(path.join(root, 'app', 'api', 'cron', 'boe-midnight-sync', 'route.ts'), 'utf8');
  assert.ok(midnightRoute.includes('runNightlyCustomsMlTaggingAgent'), 'Midnight cron must invoke runNightlyCustomsMlTaggingAgent');

  // 7. Verify ML BOE Archive stays intact for ML/Packing Lists while Live Tracker is strictly 100% Online Only
  const boeIdxPath = path.join(root, 'ml_customs', 'data', 'boe_enriched_index.json');
  assert.ok(fs.existsSync(boeIdxPath), 'ML Packing List training index ml_customs/data/boe_enriched_index.json must stay intact');

  const boeAgent = fs.readFileSync(path.join(root, 'lib', 'boeClearanceAgent.ts'), 'utf8');
  assert.ok(!boeAgent.includes('boe_enriched_index.json'), 'boeClearanceAgent.ts must NOT inject local archive data into online tracker');
  assert.ok(boeAgent.includes('fetchLdbTracking'), 'boeClearanceAgent.ts must fetch live online LDB Gatishakti data');

  const trackerTable = fs.readFileSync(path.join(root, 'components', 'ClearanceBoeTrackerTable.tsx'), 'utf8');
  assert.ok(trackerTable.includes('3 Container Nos (Internal USSI / Coding / Actual ISO)'), 'Clearance table must prominently show all 3 container numbers including USSI');
  assert.ok(trackerTable.includes('5. Clearance / Gate-Out Date'), 'Clearance table must show online Clearance / Gate-Out Date column');

  // 8. Verify 5-Stage Clearance Timestamps feed ML ETA Model
  const etaModel = fs.readFileSync(path.join(root, 'lib', 'etaPredictionModel.ts'), 'utf8');
  for (const stageKey of ['boe_filed', 'duty_paid', 'customs_ooc', 'rail_out']) {
    assert.ok(etaModel.includes(stageKey), `etaPredictionModel.ts missing stage timestamp key ${stageKey}`);
  }

  // 9. Verify Customer-Facing Endpoints Strictly Only Expose 'In Transit' or 'Delivered'
  const trackCont = fs.readFileSync(path.join(root, 'app', 'api', 'track', 'container', 'route.ts'), 'utf8');
  assert.ok(trackCont.includes("const publicSafeStatus = isDelivered ? 'Delivered' : 'In Transit'"), 'Public container status must only be In Transit or Delivered');
  const liveResolver = fs.readFileSync(path.join(root, 'lib', 'liveTrackingResolver.ts'), 'utf8');
  assert.ok(!liveResolver.includes('/deliver|arrived/i'), 'liveTrackingResolver must never treat Arrived as Delivered');

  // 10. Verify E-Way Bill Address-to-Pincode Auto-Extraction & MarkaAddress.addresses[] wiring
  const pinUtils = fs.readFileSync(path.join(root, 'lib', 'pincodeUtils.ts'), 'utf8');
  assert.ok(pinUtils.includes('resolvePincodeFromAddressAsync'), 'Missing resolvePincodeFromAddressAsync in pincodeUtils.ts');
  const billingMl = fs.readFileSync(path.join(root, 'lib', 'billingAutofillMlModel.ts'), 'utf8');
  assert.ok(billingMl.includes('primaryMaAddr.pincode'), 'billingAutofillMlModel must read MarkaAddress.addresses[].pincode');

  // 11. Verify Operations Fleet Table merged Status/History into 5-Stage Column & Red ML ETA cards show plain English reason
  assert.ok(!opsPage.includes('STATUS & LOCATION'), 'Operations Fleet table must remove STATUS & LOCATION column');
  assert.ok(opsPage.includes('🤖 ML ETA Activity'), 'Operations History modal must highlight ML ETA activity in red');
  assert.ok(opsPage.includes('buildSimpleEnglishSummary'), 'Operations History modal must render simple English ML ETA reason');

  // 12. Verify Loading Plan Receipt Split Suffix (-S1, -S2, -S3, -S4...)
  assert.ok(livePanel.includes('receiptSplitMeta'), 'Loading plan must compute per-receipt split slice count');
  assert.ok(livePanel.includes('-{splitTag}'), 'Loading plan must display <receipt>-S1/-S2/-S4 format');

  // 13. Verify Custom Uploaded & Frozen Loading Plans teach the ML Engine
  const mlEngine = fs.readFileSync(path.join(root, 'lib', 'loadingPlanMlEngine.ts'), 'utf8');
  assert.ok(mlEngine.includes('export async function learnFromFrozenOrCustomPlan'), 'Missing learnFromFrozenOrCustomPlan in loadingPlanMlEngine.ts');
  const freezeUploadRoute = fs.readFileSync(path.join(root, 'app', 'api', 'loading-plan', 'freeze-upload', 'route.ts'), 'utf8');
  assert.ok(freezeUploadRoute.includes('learnFromFrozenOrCustomPlan'), 'freeze-upload must train ML engine from uploaded custom plans');
  const generateRoute = fs.readFileSync(path.join(root, 'app', 'api', 'loading-plan', 'generate', 'route.ts'), 'utf8');
  assert.ok(generateRoute.includes('learnFromFrozenOrCustomPlan'), 'generate route must train ML engine on freeze_plan / freeze_all_plans / mark_loaded');

  // 14. Verify NO_SPLIT Mode ML Risky-Goods Split Suggestions
  assert.ok(livePanel.includes('noSplitRiskySuggestions'), 'Loading plan UI must compute noSplitRiskySuggestions in NO_SPLIT mode');
  assert.ok(livePanel.includes('ML Risk Split Suggestion'), 'Loading plan UI must display ML Risk Split Suggestion banner in NO_SPLIT mode');
});
