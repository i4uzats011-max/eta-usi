import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildStatusAuditRemark,
  checkDeliveredDateChangeLock,
  hasActualStatusChange,
  normalizeDeliveryDateCompareValue,
} from '../lib/etaAuditAndLock';
import { computeContainerStatus } from '../lib/containerStatus';
import {
  formatKs29AirContainerName,
  formatKs29MonthlyPrefix,
  isKs29AirContainerRecord,
  isKs29MonthlyContainerName,
  isKs29Warehouse,
  normalizeKs29DateYmd,
} from '../lib/ks29AirWorkflow';
import { isRawInternalContainerQuery, maskContainerForPublic } from '../lib/sundayKiteContainer';

test('Delivered container deliveryDate lock requires 2-step confirmation to modify', () => {
  assert.equal(normalizeDeliveryDateCompareValue('23-12-2026'), '2026-12-23');
  assert.equal(normalizeDeliveryDateCompareValue('2026-12-11'), '2026-12-11');

  // Unchanged date is allowed without extra prompt
  const same = checkDeliveredDateChangeLock({
    isAlreadyDelivered: true,
    existingDeliveryDate: '2026-12-11',
    requestedDeliveryDate: '2026-12-11',
  });
  assert.equal(same.allowed, true);

  // Changing date without confirmations is blocked
  const blocked0 = checkDeliveredDateChangeLock({
    isAlreadyDelivered: true,
    existingDeliveryDate: '2026-12-11',
    requestedDeliveryDate: '2026-12-22',
  });
  assert.equal(blocked0.allowed, false);

  // Only step 1 confirmation is still blocked
  const blocked1 = checkDeliveredDateChangeLock({
    isAlreadyDelivered: true,
    existingDeliveryDate: '2026-12-11',
    requestedDeliveryDate: '2026-12-22',
    confirmStep1: true,
  });
  assert.equal(blocked1.allowed, false);

  // Mismatched step 2 confirmation date is blocked
  const blockedMismatch = checkDeliveredDateChangeLock({
    isAlreadyDelivered: true,
    existingDeliveryDate: '2026-12-11',
    requestedDeliveryDate: '2026-12-22',
    confirmStep1: true,
    confirmStep2Date: '2026-12-20',
  });
  assert.equal(blockedMismatch.allowed, false);

  // Both confirmations matching exact new date succeeds
  const allowed = checkDeliveredDateChangeLock({
    isAlreadyDelivered: true,
    existingDeliveryDate: '2026-12-11',
    requestedDeliveryDate: '2026-12-22',
    confirmStep1: true,
    confirmStep2Date: '2026-12-22',
  });
  assert.equal(allowed.allowed, true);
});

test('Status audit remark builder records meaningful transitions cleanly', () => {
  assert.equal(hasActualStatusChange('In Transit', 'in transit'), false);
  assert.equal(hasActualStatusChange('In Transit', 'Delivered'), true);

  const nullRem = buildStatusAuditRemark({
    prevStatus: 'Delivered',
    newStatus: 'Delivered',
    changedBy: 'admin',
    through: 'Manual ETA Portal',
  });
  assert.equal(nullRem, null);

  const rem = buildStatusAuditRemark({
    prevStatus: 'Processing for Clearance',
    newStatus: 'Delivered',
    changedBy: 'biller',
    changedByRole: 'biller',
    through: 'Biller Portal (Auto on Bill Creation)',
    at: new Date('2026-12-23T06:00:00.000Z'),
    extraNote: 'Delivery Date: 2026-12-23',
  });
  assert.ok(rem);
  assert.equal(rem!.date, '2026-12-23');
  assert.match(rem!.remarks, /\[Status Changed\] Was: Processing for Clearance ➔ New: Delivered/);
  assert.match(rem!.remarks, /User: biller/);
  assert.match(rem!.remarks, /Through: Biller Portal/);
  assert.match(rem!.remarks, /Delivery Date: 2026-12-23/);
});

test('KS-29 warehouse scoping, DDMMMYY-01 Air container naming, and status preservation', () => {
  assert.equal(isKs29Warehouse('KS-29'), true);
  assert.equal(isKs29Warehouse('ks29'), true);
  assert.equal(isKs29Warehouse('GZ-SEA'), true);
  assert.equal(isKs29Warehouse('RS-21'), false);
  assert.equal(isKs29Warehouse('AS-14'), false);
  assert.equal(isKs29Warehouse('YW-55'), false);

  assert.equal(normalizeKs29DateYmd('23-12-2026'), '2026-12-23');
  assert.equal(normalizeKs29DateYmd('23-12-26'), '2026-12-23');
  assert.equal(formatKs29MonthlyPrefix('2026-12-25'), '25DEC26');
  assert.equal(formatKs29MonthlyPrefix('2027-01-05'), '05JAN27');
  assert.equal(formatKs29AirContainerName('2026-12-25', 1), '25DEC26-01');
  assert.equal(formatKs29AirContainerName('2026-12-25', 2), '25DEC26-02');
  assert.equal(formatKs29AirContainerName('2026-12-01', 1), '01DEC26-01');
  assert.equal(formatKs29AirContainerName('2027-01-04', 1), '04JAN27-01');

  assert.equal(isKs29MonthlyContainerName('25DEC26-01'), true);
  assert.equal(isKs29MonthlyContainerName('25dec26-01'), true);
  assert.equal(isKs29MonthlyContainerName('04JAN27-01'), true);
  assert.equal(isKs29MonthlyContainerName('USSI-371'), false);

  assert.equal(isKs29AirContainerRecord('25DEC26-01'), true);
  assert.equal(isKs29AirContainerRecord('04JAN27-01'), true);
  assert.equal(isKs29AirContainerRecord('23-12-26-AIR'), true);
  assert.equal(isKs29AirContainerRecord({ container: 'USSI-354', warehouse: 'AS-14' }), false);
  assert.equal(isKs29AirContainerRecord({ container: '25DEC26-01', warehouse: 'KS-29' }), true);

  assert.equal(isRawInternalContainerQuery('25DEC26-01'), false);
  assert.equal(maskContainerForPublic('25dec26-1'), '25DEC26-01');
  assert.equal(maskContainerForPublic('04JAN27-01'), '04JAN27-01');
  assert.notEqual(maskContainerForPublic('25DEC26-01'), maskContainerForPublic('26DEC26-01'));

  const stage2 = computeContainerStatus({
    container: '25DEC26-01',
    containerNumber: '',
    warehouse: 'KS-29',
    shippingLine: 'AIR',
    status: 'Loaded in Container',
    isDelivered: false,
    deliveryDate: '',
  });
  assert.equal(stage2.status, 'Loaded in Container');

  const stage3 = computeContainerStatus({
    container: '25DEC26-01',
    containerNumber: '',
    warehouse: 'KS-29',
    shippingLine: 'AIR',
    status: 'Delivered',
    isDelivered: true,
    deliveryDate: '2026-12-25',
  });
  assert.equal(stage3.status, 'Delivered');
});
