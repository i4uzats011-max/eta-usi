import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  applyValidatedAutonomousPatch,
  isFileAllowedForAutonomousPatch,
  runNightlySelfHealingCycle,
  scoreNightlyFailureClusters,
} from '@/lib/nightlySelfHealingMlModel';

test('Nightly Self-Healing ML clusters API errors, slow endpoints, WhatsApp misses, and bot log errors cleanly', () => {
  const clusters = scoreNightlyFailureClusters({
    apiLogs: [
      { apiName: 'ollama_local', status: 'error', latencyMs: 4200, errorMessage: 'timeout' },
      { apiName: 'ollama_local', status: 'error', latencyMs: 3900, errorMessage: 'timeout' },
      { apiName: 'shipments_get', status: 'ok', latencyMs: 3100 },
    ],
    waMisses: [
      { questionText: 'Receipt 261215042 rate?', confidenceScore: 0.42, replySource: 'HUMAN_OPERATOR' },
    ],
    botLogLines: ['Playwright TimeoutError waiting for selector #pane-side'],
  });

  assert.ok(clusters.length >= 3);
  assert.equal(clusters[0].clusterId, 'api_err::ollama_local');
  assert.equal(clusters[0].count, 2);
  assert.ok(clusters.some((c) => c.source === 'slow_endpoint'));
  assert.ok(clusters.some((c) => c.source === 'whatsapp_miss'));
  assert.ok(clusters.some((c) => c.source === 'bot_log'));
});

test('Autonomous nightly patch guard strictly blocks security/auth/firewall/workflow files while allowing safe source edits', () => {
  assert.equal(isFileAllowedForAutonomousPatch('lib/whatsappVectorMlModel.ts').allowed, true);
  assert.equal(isFileAllowedForAutonomousPatch('components/WhatsappLiveChatViewer.tsx').allowed, true);
  assert.equal(isFileAllowedForAutonomousPatch('whatsapp_bot/whatsapp_qr_bot.py').allowed, true);

  assert.equal(isFileAllowedForAutonomousPatch('lib/mlAccessControlFirewall.ts').allowed, false);
  assert.equal(isFileAllowedForAutonomousPatch('lib/whatsappAccessRegistry.ts').allowed, false);
  assert.equal(isFileAllowedForAutonomousPatch('.github/workflows/deploy-vps.yml').allowed, false);
  assert.equal(isFileAllowedForAutonomousPatch('.env').allowed, false);
  assert.equal(isFileAllowedForAutonomousPatch('app/api/auth/login/route.ts').allowed, false);
  assert.equal(isFileAllowedForAutonomousPatch('../outside.ts').allowed, false);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nightly-heal-'));
  try {
    fs.mkdirSync(path.join(tmpDir, 'lib'), { recursive: true });
    const sampleFile = path.join(tmpDir, 'lib', 'sampleHelper.ts');
    fs.writeFileSync(sampleFile, 'export function getDelayMs() {\n  return 5000;\n}\n', 'utf-8');

    const okRes = applyValidatedAutonomousPatch(tmpDir, {
      filePath: 'lib/sampleHelper.ts',
      target: 'export function getDelayMs() {\n  return 5000;\n}',
      replacement: 'export function getDelayMs() {\n  return 2500;\n}',
      rationale: 'Reduce unnecessary delay',
      category: 'performance',
    });
    assert.equal(okRes.applied, true);
    assert.match(fs.readFileSync(sampleFile, 'utf-8'), /return 2500;/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('runNightlySelfHealingCycle dryRun executes cleanly with zero external side effects', async () => {
  const report = await runNightlySelfHealingCycle({ dryRun: true, applyPatches: false });
  assert.equal(report.clustersFound, 0);
  assert.equal(report.patchesApplied.length, 0);
  assert.ok(report.healthScore >= 90);
});
