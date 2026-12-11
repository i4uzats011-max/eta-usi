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

  // 5. Verify Operation Head & Sales Head use Coding Container Number
  const opsPage = fs.readFileSync(path.join(root, 'app', 'operations', 'page.tsx'), 'utf8');
  const salesPage = fs.readFileSync(path.join(root, 'app', 'sales', 'page.tsx'), 'utf8');
  assert.ok(opsPage.includes('BoeHoverQuestionBadge'), 'Operations page missing click-to-open BOE container modal');
  assert.ok(opsPage.includes('preferCodingOnly'), 'Operations page must pass preferCodingOnly');
  assert.ok(salesPage.includes('preferCodingOnly'), 'Sales page must pass preferCodingOnly');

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
});
