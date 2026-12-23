import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  applyLearnedWhatsappTypoCorrections,
  isSafeTypoLearnPair,
  sanitizeLearnedTypoMap,
} from '@/lib/whatsappUserPreferenceMl';
import {
  analyzeAndRespondWhatsappQuery,
  isNonActionableHumanChatter,
  isVipRulesListQuery,
  parseDeveloperWhatsappRuleCommand,
} from '@/lib/whatsappVectorMlModel';
import { resumeUnreachedCampaign } from '@/lib/whatsappBroadcastOptimizer';
import { healWhatsappRuntimeConfigsAndProblems } from '@/lib/nightlySelfHealingMlModel';

test('Typo ML blocks common English/Hindi stopwords from corrupting rules and messages', async () => {
  const { cleaned, removedKeys } = sanitizeLearnedTypoMap({
    not: 'YOU',
    are: 'NAME',
    can: 'CTNS',
    hai: 'HEAT',
    link: 'RING',
    make: 'MARK',
    plz: 'PCS',
    car: 'PAR',
    usii: 'USSI',
  });
  assert.equal(cleaned.usii?.corrected, 'USSI');
  assert.equal(cleaned.not, undefined);
  assert.equal(cleaned.are, undefined);
  assert.equal(cleaned.link, undefined);
  assert.ok(removedKeys.includes('not'));
  assert.ok(removedKeys.includes('are'));
  assert.equal(isSafeTypoLearnPair('not', 'YOU'), false);
  assert.equal(isSafeTypoLearnPair('usii', 'USSI'), true);

  const sampleRule = 'Rules : you are not able to make link and can track light';
  const rewritten = await applyLearnedWhatsappTypoCorrections(sampleRule);
  assert.equal(rewritten, sampleRule);
});

test('Plural Rules command parser, cooldown extractor, and rules-list query work cleanly', async () => {
  const parsed = parseDeveloperWhatsappRuleCommand(
    'Rules : if two persons are talking in 1-on-1 wait 3 min and in group wait 5 min; only reply if machine can reply',
  );
  assert.equal(parsed.isRuleCommand, true);
  assert.equal(parsed.configOverrides.cooldown1on1Sec, 180);
  assert.equal(parsed.configOverrides.cooldownGroupSec, 300);
  assert.equal(parsed.configOverrides.waitWhenHumanConversing, true);
  assert.equal(parsed.configOverrides.onlyReplyWhenCapable, true);

  assert.equal(isVipRulesListQuery('Give list of rules which is currently working on whatsapp bot and ml system'), true);
  assert.equal(isVipRulesListQuery('Rules : do not reply during group chat'), false);

  const vipRuleAns = await analyzeAndRespondWhatsappQuery({
    chatKey: 'Shahabuddin Bhaiya',
    senderName: 'Shahabuddin Bhaiya',
    senderPhone: '9266120876',
    messageText: 'Rules : wait 3 minutes in 1-on-1 human chat and 5 minutes in group chat',
    dryRun: true,
    noCopy: true,
  });
  assert.equal(vipRuleAns.shouldReply, true);
  assert.match(vipRuleAns.replyText, /Developer rule saved/i);
  assert.match(vipRuleAns.replyText, /180s/);
  assert.match(vipRuleAns.replyText, /300s/);

  const vipListAns = await analyzeAndRespondWhatsappQuery({
    chatKey: 'Shahabuddin Bhaiya',
    senderName: 'Shahabuddin Bhaiya',
    senderPhone: '9266120876',
    messageText: 'Give list of rules which is currently working on whatsapp bot and ml system',
    dryRun: true,
    noCopy: true,
  });
  assert.equal(vipListAns.shouldReply, true);
  assert.match(vipListAns.replyText, /Active WhatsApp Bot & ML System Rules/i);
  assert.match(vipListAns.replyText, /180s/);
  assert.match(vipListAns.replyText, /300s/);
});

test('Selective reply gate stays silent on non-actionable human chatter and track light fragments', async () => {
  assert.equal(isNonActionableHumanChatter('track light'), true);
  assert.equal(isNonActionableHumanChatter('on line talk'), true);
  assert.equal(isNonActionableHumanChatter('confirm from cavin'), true);
  assert.equal(isNonActionableHumanChatter('ok sir'), true);
  assert.equal(isNonActionableHumanChatter('USSI 105 kab aayega?'), false);
  assert.equal(isNonActionableHumanChatter('receipt 261215042 status'), false);

  for (const msg of ['track light', 'on line talk', 'confirm from cavin']) {
    const res = await analyzeAndRespondWhatsappQuery({
      chatKey: 'Human Chatter Test',
      senderPhone: '9811122233',
      messageText: msg,
      chatWasOpenedOnWhatsapp: false,
      dryRun: true,
      noCopy: true,
    });
    assert.equal(res.shouldReply, false, `Expected silence for "${msg}"`);
    assert.equal(res.replyText, '');
  }
});

test('resumeUnreachedCampaign preserves already-reached members and keeps distinct mobile numbers with identical names', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-resume-test-'));
  try {
    const campId = 'camp_opt_test_1';
    fs.writeFileSync(
      path.join(tmpDir, 'whatsapp_broadcast_campaign.json'),
      JSON.stringify({
        campaignId: campId,
        status: 'completed',
        templateText: 'Hello {name}, update from US International.',
        languageMode: 'hinglish',
        includeGroups: true,
        includeContacts: true,
        skipGroupMembers: true,
      }),
    );
    fs.writeFileSync(
      path.join(tmpDir, 'whatsapp_bot_state.json'),
      JSON.stringify({
        account_owner_phone: '919999999999',
        broadcast_campaign_sent_phones: {
          [campId]: { '9800000001': { name: 'Already Sent', sentAt: '2026-12-22T01:00:00Z' } },
        },
        broadcast_group_covered_members: {
          [campId]: {
            '9800000002': { groupName: 'Sent Group', memberName: 'Group Covered', coveredAt: '2026-12-22T01:05:00Z' },
          },
        },
        broadcast_campaign_handled: {
          [campId]: {
            'num:9800000001': 1,
            'grp:missing group': 1,
          },
        },
      }),
    );
    fs.writeFileSync(
      path.join(tmpDir, 'whatsapp_broadcast_log.json'),
      JSON.stringify([
        { campaignId: campId, targetType: 'group', name: 'Sent Group', status: 'sent', sentOrder: 1 },
        { campaignId: campId, targetType: 'group', name: 'Missing Group', status: 'not_sent', reason: 'Skipped (not_found)' },
        {
          campaignId: campId,
          targetType: 'contact',
          name: '优斯国际贸易',
          phone: '919800000003',
          status: 'queued',
        },
        {
          campaignId: campId,
          targetType: 'contact',
          name: '优斯国际贸易',
          phone: '919800000004',
          status: 'queued',
        },
      ]),
    );
    fs.writeFileSync(path.join(tmpDir, 'whatsapp_notification_queue.json'), '[]');

    const res = resumeUnreachedCampaign({
      dataDir: tmpDir,
      includeGroups: true,
      discoveredGroups: [
        { targetKey: 'grp:Sent Group', name: 'Sent Group', chatKey: 'Sent Group', memberPhones10: ['9800000002'] },
        { targetKey: 'grp:Missing Group', name: 'Missing Group', chatKey: 'Missing Group', memberPhones10: ['9800000005'] },
      ],
      discoveredContacts: [
        { targetKey: 'num:9800000001', name: 'Already Sent', phone: '919800000001', chatKey: '919800000001' },
        { targetKey: 'num:9800000002', name: 'Group Covered', phone: '919800000002', chatKey: '919800000002' },
        { targetKey: 'num:9800000003', name: '优斯国际贸易', phone: '919800000003', chatKey: '优斯国际贸易' },
        { targetKey: 'num:9800000004', name: '优斯国际贸易', phone: '919800000004', chatKey: '优斯国际贸易' },
      ],
    });

    assert.equal(res.success, true);
    assert.equal(res.preservedAlreadyReached, 2);
    assert.equal(res.groupsQueued, 1);
    assert.equal(res.contactsQueued, 2);
    const nextQ = JSON.parse(fs.readFileSync(path.join(tmpDir, 'whatsapp_notification_queue.json'), 'utf-8'));
    const queuedPhones = nextQ.filter((x: any) => !x.isGroup).map((x: any) => x.phone);
    assert.ok(queuedPhones.includes('919800000003'));
    assert.ok(queuedPhones.includes('919800000004'));
    assert.ok(!queuedPhones.includes('919800000001'));
    assert.ok(!queuedPhones.includes('919800000002'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('healWhatsappRuntimeConfigsAndProblems removes polluted typos and marks VIP problem logs verified', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-heal-test-'));
  const dataDir = path.join(tmpRoot, 'ml_customs', 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  try {
    fs.writeFileSync(
      path.join(dataDir, 'whatsapp_typo_ml_map.json'),
      JSON.stringify({ not: 'YOU', are: 'NAME', usii: 'USSI' }),
    );
    fs.writeFileSync(
      path.join(dataDir, 'developer_whatsapp_rules.json'),
      JSON.stringify([{ rule: 'machine will YES disturb humans', addedBy: '9266120876' }, { rule: 'Always verify receipt number', addedBy: '9266120876' }]),
    );
    fs.writeFileSync(
      path.join(dataDir, 'vip_problem_learning_log.json'),
      JSON.stringify([{ id: 'p1', problemText: 'Machine sent reply to track light during human conversation', status: 'logged_for_self_healing' }]),
    );

    const summary = await healWhatsappRuntimeConfigsAndProblems(tmpRoot, false);
    assert.equal(summary.typosRemovedCount, 2);
    assert.equal(summary.rulesSanitizedCount, 1);
    assert.equal(summary.rulesConfigEnsured, true);
    assert.equal(summary.vipProblemsVerifiedCount, 1);

    const nextProbs = JSON.parse(fs.readFileSync(path.join(dataDir, 'vip_problem_learning_log.json'), 'utf-8'));
    assert.equal(nextProbs[0].status, 'healed_verified');
    assert.equal(fs.existsSync(path.join(dataDir, 'developer_whatsapp_rules_config.json')), true);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
