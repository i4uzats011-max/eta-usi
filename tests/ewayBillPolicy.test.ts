import assert from 'node:assert/strict';
import test from 'node:test';
import {
  OFFICIAL_EWAY_GST_POLICY_RULES,
  evaluateEwayCancelPolicy,
  evaluateEwayExtendPolicy,
  evaluateEwayGeneratePolicy,
  isHumanEwayOperator,
  parseEwayIstDateTime,
} from '../lib/ewayBillPolicy';
import {
  isEwayAutoCancelEnabled,
  isEwayAutoExtendEnabled,
  runPendingEwayAutomations,
  scheduleAutoCancel,
  scheduleAutoExtend,
} from '../lib/ewayBillAutomationAgent';

test('parseEwayIstDateTime parses NIC, ISO, and date-only timestamps accurately in IST', () => {
  const ampm = parseEwayIstDateTime('30/12/2026 02:15:30 PM');
  assert.ok(ampm);
  assert.equal(ampm!.toISOString(), '2026-12-30T08:45:30.000Z');

  const h24 = parseEwayIstDateTime('30/12/2026 00:05:00');
  assert.ok(h24);
  assert.equal(h24!.toISOString(), '2026-12-29T18:35:00.000Z');

  const eod = parseEwayIstDateTime('31/12/2026', { endOfDayIfDateOnly: true });
  assert.ok(eod);
  assert.equal(eod!.toISOString(), '2026-12-31T18:29:59.000Z');

  const iso = parseEwayIstDateTime('2026-12-30T10:00:00.000Z');
  assert.ok(iso);
  assert.equal(iso!.toISOString(), '2026-12-30T10:00:00.000Z');

  assert.equal(parseEwayIstDateTime('32/01/2026 10:00 AM'), null);
  assert.equal(parseEwayIstDateTime(''), null);
});

test('evaluateEwayCancelPolicy strictly enforces GST Rule 138(9) 24-hour window before API call', () => {
  const created = '30/12/2026 10:00:00 AM'; // 2026-12-30T04:30:00Z
  const bill = { eWayBillNo: '123456789012', eWayBillDate: created, eWayBillStatus: 'ACTIVE' };

  const within = evaluateEwayCancelPolicy(bill, new Date('2026-12-31T04:29:59.000Z'));
  assert.equal(within.allowed, true);
  assert.equal(within.status, 'ELIGIBLE');
  assert.equal(within.timestampSource, 'eWayBillDate');

  const expired = evaluateEwayCancelPolicy(bill, new Date('2026-12-31T04:30:01.000Z'));
  assert.equal(expired.allowed, false);
  assert.equal(expired.status, 'EXPIRED_24H');
  assert.match(expired.reason, /Rule 138\(9\)/);
  assert.match(expired.reason, /blocked before calling the API/i);

  assert.equal(evaluateEwayCancelPolicy(null).status, 'NOT_FOUND');
  assert.equal(
    evaluateEwayCancelPolicy({ ...bill, eWayBillStatus: 'CANCELLED' }).status,
    'ALREADY_CANCELLED'
  );
  assert.equal(
    evaluateEwayCancelPolicy({ ...bill, eWayBillVerifiedInTransit: true }).status,
    'VERIFIED_IN_TRANSIT'
  );
  assert.equal(
    evaluateEwayCancelPolicy({ eWayBillNo: '123456789012', eWayBillStatus: 'ACTIVE' }).status,
    'MISSING_TIMESTAMP'
  );

  // Fallback to createdAt only when eWayBillDate is blank
  const fallback = evaluateEwayCancelPolicy(
    { eWayBillNo: '123456789012', eWayBillDate: '', eWayBillStatus: 'ACTIVE', createdAt: new Date('2026-12-30T05:00:00Z') },
    new Date('2026-12-30T10:00:00Z')
  );
  assert.equal(fallback.allowed, true);
  assert.equal(fallback.timestampSource, 'createdAt');
});

test('evaluateEwayExtendPolicy strictly enforces GST Rule 138(10) -8h/+8h window before API call', () => {
  const bill = {
    eWayBillNo: '123456789012',
    eWayBillValidUpto: '31/12/2026 06:00:00 PM', // 2026-12-31T12:30:00Z
    eWayBillStatus: 'ACTIVE',
  };

  assert.equal(evaluateEwayExtendPolicy(bill, new Date('2026-12-31T04:29:59Z')).status, 'BEFORE_WINDOW');
  assert.equal(evaluateEwayExtendPolicy(bill, new Date('2026-12-31T04:30:00Z')).allowed, true);
  assert.equal(evaluateEwayExtendPolicy(bill, new Date('2026-12-31T20:30:00Z')).allowed, true);
  assert.equal(evaluateEwayExtendPolicy(bill, new Date('2026-12-31T20:30:01Z')).status, 'AFTER_WINDOW');
  assert.equal(evaluateEwayExtendPolicy({ ...bill, eWayBillStatus: 'CANCELLED' }).status, 'ALREADY_CANCELLED');
  assert.equal(evaluateEwayExtendPolicy({ eWayBillNo: '123', eWayBillStatus: 'ACTIVE' }).status, 'MISSING_TIMESTAMP');
});

test('isHumanEwayOperator blocks agents/bots/crons and allows human operators', () => {
  assert.equal(isHumanEwayOperator({ username: 'ramesh', role: 'biller' }), true);
  assert.equal(isHumanEwayOperator({ username: 'admin', role: 'developer' }), true);
  assert.equal(isHumanEwayOperator({ username: 'E-Way Bill Auto Agent', role: 'agent' }), false);
  assert.equal(isHumanEwayOperator({ username: 'worker', role: 'cron' }), false);
  assert.equal(isHumanEwayOperator({ username: 'bot', role: 'biller' }), false);
  assert.equal(isHumanEwayOperator(null), false);
});

test('Both agent auto-cancel and agent auto-extend are permanently removed', async () => {
  assert.equal(isEwayAutoCancelEnabled(), false);
  assert.equal(isEwayAutoExtendEnabled(), false);
  const runRes = await runPendingEwayAutomations();
  assert.deepEqual(runRes, { cancelledCount: 0, extendedCount: 0, results: [] });

  await assert.rejects(
    () => scheduleAutoCancel({ billId: 'abc', cancelAt: new Date(Date.now() + 3600_000) }),
    /permanently removed/i
  );
  await assert.rejects(
    () => scheduleAutoExtend({ billId: 'abc', extendAt: new Date(Date.now() + 3600_000) }),
    /permanently removed/i
  );
});

test('NIC Jan 1, 2025 180-day generation rule and 360-day extension cap are enforced deterministically', () => {
  assert.equal(OFFICIAL_EWAY_GST_POLICY_RULES.cancelWindowHours, 24);
  assert.equal(OFFICIAL_EWAY_GST_POLICY_RULES.maxBaseDocumentAgeDays, 180);
  assert.equal(OFFICIAL_EWAY_GST_POLICY_RULES.maxTotalExtensionDaysFromGeneration, 360);
  assert.equal(OFFICIAL_EWAY_GST_POLICY_RULES.regularCargoKmPerDay, 200);

  const now = new Date('2026-12-30T10:00:00Z');
  assert.equal(evaluateEwayGeneratePolicy('30/12/2026', now).allowed, true);
  assert.equal(evaluateEwayGeneratePolicy('03/07/2026', now).allowed, true); // 180 days old
  const tooOld = evaluateEwayGeneratePolicy('01/07/2026', now); // 182 days old
  assert.equal(tooOld.allowed, false);
  assert.equal(tooOld.status, 'DOC_OLDER_THAN_180_DAYS');
  assert.match(tooOld.reason, /180 days/);
  assert.equal(evaluateEwayGeneratePolicy('', now).status, 'MISSING_DOC_DATE');

  // 360-day cap from original EWB generation blocks extension even inside expiry ±8h
  const capped = evaluateEwayExtendPolicy(
    {
      eWayBillNo: '123456789012',
      eWayBillDate: '01/01/2026 10:00:00 AM', // 363 days before Dec 30, 2026
      eWayBillValidUpto: '30/12/2026 06:00:00 PM',
      eWayBillStatus: 'ACTIVE',
    },
    now
  );
  assert.equal(capped.allowed, false);
  assert.equal(capped.status, 'EXCEEDED_360D_CAP');
  assert.match(capped.reason, /360 days/);
});
