import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HUMAN_ETA_LOCK_DAYS,
  HUMAN_ETA_LOCK_MS,
  buildEtaAuditRemark,
  buildHumanEtaLockFields,
  computeDueOrOverdueExtendedEta,
  getHumanEtaLockStatus,
  hasActualEtaChange,
  isHumanEtaLocked,
} from '../lib/etaAuditAndLock';

test('7-day human ETA lock blocks agents for 7 days and unlocks automatically after 7 days', () => {
  const t0 = new Date('2026-12-20T10:00:00.000Z');
  const lockFields = buildHumanEtaLockFields({
    username: 'mukesh',
    role: 'admin',
    source: 'Manual ETA Portal',
    now: t0,
  });

  assert.equal(HUMAN_ETA_LOCK_DAYS, 7);
  assert.equal(lockFields.humanEtaLockedUntil.getTime() - t0.getTime(), HUMAN_ETA_LOCK_MS);
  assert.equal(lockFields.humanEtaEnteredBy, 'mukesh (admin)');

  const containerDoc = {
    container: 'USSI-999',
    eta: '2026-12-30',
    ...lockFields,
  };

  // Day 0: locked
  assert.equal(isHumanEtaLocked(containerDoc, new Date('2026-12-20T10:00:01.000Z')), true);

  // Day 6 + 23h59m: still locked
  const justBeforeExpiry = new Date(t0.getTime() + HUMAN_ETA_LOCK_MS - 60_000);
  const statusActive = getHumanEtaLockStatus(containerDoc, justBeforeExpiry);
  assert.equal(statusActive.isLocked, true);
  assert.equal(statusActive.reason, 'HUMAN_LOCK_ACTIVE');
  assert.equal(statusActive.enteredBy, 'mukesh (admin)');
  assert.equal(statusActive.remainingHours, 1);

  // Day 7 exact expiry: unlocked so machine can alter/update ETA
  const exactExpiry = new Date(t0.getTime() + HUMAN_ETA_LOCK_MS);
  const statusExpired = getHumanEtaLockStatus(containerDoc, exactExpiry);
  assert.equal(statusExpired.isLocked, false);
  assert.equal(statusExpired.reason, 'HUMAN_LOCK_EXPIRED');
  assert.equal(statusExpired.remainingMs, 0);

  // Day 9: remains unlocked for machine updates
  assert.equal(isHumanEtaLocked(containerDoc, new Date('2026-12-29T10:00:00.000Z')), false);
});

test('Re-updating ETA by human resets 7-day lock window; agent updates never lock against machines', () => {
  const day0 = new Date('2026-12-10T08:00:00.000Z');
  const day5HumanRefresh = new Date('2026-12-15T08:00:00.000Z');

  const refreshedDoc = {
    eta: '2026-12-28',
    ...buildHumanEtaLockFields({
      username: 'suresh',
      role: 'super_admin',
      source: 'Excel Bulk Update',
      now: day5HumanRefresh,
    }),
  };

  // On day 10 from day0 (only 5 days after day5 refresh), still locked!
  assert.equal(isHumanEtaLocked(refreshedDoc, new Date('2026-12-20T08:00:00.000Z')), true);
  // On day 12 from day0 (7 days after day5 refresh), unlocked!
  assert.equal(isHumanEtaLocked(refreshedDoc, new Date('2026-12-22T08:00:00.000Z')), false);

  // Agent updates do not trigger human lock
  const agentUpdatedDoc = {
    eta: '2026-12-29',
    etaUpdatedAt: day5HumanRefresh,
    lastModifiedBy: 'Tracking Agent (Auto)',
    lastModifiedByRole: 'agent',
  };
  const agentStatus = getHumanEtaLockStatus(agentUpdatedDoc, new Date('2026-12-15T09:00:00.000Z'));
  assert.equal(agentStatus.isLocked, false);
  assert.equal(agentStatus.reason, 'NO_HUMAN_LOCK');

  // Legacy userAnchorLocked respects 7-day expiry too
  const legacyExpiredAnchor = {
    stageTrackingMeta: {
      userAnchorLocked: true,
      userAnchorUpdatedAt: day0.toISOString(),
      userAnchorUpdatedBy: 'legacyUser',
    },
  };
  assert.equal(isHumanEtaLocked(legacyExpiredAnchor, new Date('2026-12-18T00:00:00.000Z')), false);
});

test('Auto ETA audit remark logs old ETA, new ETA, user, through path, and IST timestamp', () => {
  assert.equal(hasActualEtaChange('Pending', 'N/A'), false);
  assert.equal(hasActualEtaChange('2026-12-25', '2026-12-25'), false);
  assert.equal(hasActualEtaChange('2026-12-25', '2026-12-29'), true);

  const noChange = buildEtaAuditRemark({
    prevEta: '2026-12-25',
    newEta: '2026-12-25',
    changedBy: 'mukesh',
    changedByRole: 'admin',
    through: 'Manual ETA Portal',
  });
  assert.equal(noChange, null);

  const changedAt = new Date('2026-12-23T09:05:10.000Z'); // 14:35:10 PM IST (02:35:10 pm IST)
  const humanRemark = buildEtaAuditRemark({
    prevEta: '2026-12-20',
    newEta: '2026-12-28',
    changedBy: 'mukesh',
    changedByRole: 'admin',
    through: 'Manual ETA Portal',
    at: changedAt,
    extraNote: 'Vessel delayed at Mundra',
  });
  assert.ok(humanRemark);
  assert.equal(humanRemark.date, '2026-12-23');
  assert.match(humanRemark.remarks, /^\[ETA Altered\] Was: 2026-12-20 ➔ New: 2026-12-28/);
  assert.match(humanRemark.remarks, /User: mukesh \(admin\)/);
  assert.match(humanRemark.remarks, /Through: Manual ETA Portal/);
  assert.match(humanRemark.remarks, /Time: 23 Dec 2026.*IST/);
  assert.match(humanRemark.remarks, /Note: Vessel delayed at Mundra/);

  const agentRemark = buildEtaAuditRemark({
    prevEta: 'Pending',
    newEta: '2027-01-04',
    changedBy: 'Tracking Agent (Auto)',
    changedByRole: 'agent',
    through: 'Auto-Agent on Loading List Update (loading_list_upload_update)',
    at: changedAt,
  });
  assert.ok(agentRemark);
  assert.match(agentRemark.remarks, /Was: Pending ➔ New: 2027-01-04/);
  assert.match(agentRemark.remarks, /User: Tracking Agent \(Auto\)/);
  assert.match(agentRemark.remarks, /Through: Auto-Agent on Loading List Update \(loading_list_upload_update\)/);
});

test('Due-today and overdue non-delivered container ETAs auto-extend by +2 days', () => {
  const dueToday = computeDueOrOverdueExtendedEta({
    candidateEta: '2026-12-26',
    todayIst: '2026-12-26',
    isDelivered: false,
    extendDays: 2,
  });
  assert.equal(dueToday.extended, true);
  assert.equal(dueToday.eta, '2026-12-28');

  const overdue = computeDueOrOverdueExtendedEta({
    candidateEta: '2026-12-20',
    todayIst: '2026-12-26',
    isDelivered: false,
    extendDays: 2,
  });
  assert.equal(overdue.extended, true);
  assert.equal(overdue.eta, '2026-12-28');

  const future = computeDueOrOverdueExtendedEta({
    candidateEta: '2027-01-10',
    todayIst: '2026-12-26',
    isDelivered: false,
    extendDays: 2,
  });
  assert.equal(future.extended, false);
  assert.equal(future.eta, '2027-01-10');

  const delivered = computeDueOrOverdueExtendedEta({
    candidateEta: '2026-12-26',
    todayIst: '2026-12-26',
    isDelivered: true,
    extendDays: 2,
  });
  assert.equal(delivered.extended, false);
  assert.equal(delivered.eta, '2026-12-26');

  // High confidence (> 95%): holds T-2 ETA until eta === today
  const highConfT2 = computeDueOrOverdueExtendedEta({
    candidateEta: '2026-12-28',
    todayIst: '2026-12-26',
    isDelivered: false,
    extendDays: 2,
    confidencePct: 98,
  });
  assert.equal(highConfT2.extended, false);
  assert.equal(highConfT2.eta, '2026-12-28');

  // Lower confidence (<= 95%): pre-extends by +2d when ETA - 2d === today, once per IST day
  const lowConfT2 = computeDueOrOverdueExtendedEta({
    candidateEta: '2026-12-28',
    todayIst: '2026-12-26',
    isDelivered: false,
    extendDays: 2,
    confidencePct: 85,
  });
  assert.equal(lowConfT2.extended, true);
  assert.equal(lowConfT2.trigger, 'LOW_CONFIDENCE_T_MINUS_2');
  assert.equal(lowConfT2.eta, '2026-12-30');

  const lowConfSameNightIdempotent = computeDueOrOverdueExtendedEta({
    candidateEta: '2026-12-28',
    todayIst: '2026-12-26',
    isDelivered: false,
    extendDays: 2,
    confidencePct: 85,
    lastExtendedIstDate: '2026-12-26',
  });
  assert.equal(lowConfSameNightIdempotent.extended, false);
  assert.equal(lowConfSameNightIdempotent.eta, '2026-12-28');
});
