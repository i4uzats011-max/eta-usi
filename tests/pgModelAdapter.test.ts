import assert from 'node:assert/strict';
import test from 'node:test';
import mongoose from 'mongoose';
import { matchesFilter, applySelect } from '../lib/pgModelAdapter';

test('matchesFilter handles Date vs ISO string ranges cleanly', () => {
  const startOfToday = new Date('2026-12-19T00:00:00.000Z');
  const yesterdayDoc = { apiName: 'gemini', createdAt: '2026-12-18T23:59:59.000Z' };
  const todayDoc = { apiName: 'gemini', createdAt: '2026-12-19T12:30:00.000Z' };

  assert.equal(matchesFilter(yesterdayDoc, { apiName: 'gemini', createdAt: { $gte: startOfToday } }), false);
  assert.equal(matchesFilter(todayDoc, { apiName: 'gemini', createdAt: { $gte: startOfToday } }), true);
});

test('matchesFilter matches Mongoose ObjectId against string _id and reference fields', () => {
  const idHex = '67641234abcd5678ef901234';
  const oid = new mongoose.Types.ObjectId(idHex);
  const doc = { _id: idHex, ledgerId: idHex, tags: ['verified', 'priority'] };

  assert.equal(matchesFilter(doc, { _id: oid }), true);
  assert.equal(matchesFilter(doc, { ledgerId: oid }), true);
  assert.equal(matchesFilter(doc, { _id: { $ne: oid } }), false);
  assert.equal(matchesFilter(doc, { tags: 'verified' }), true);
  assert.equal(matchesFilter(doc, { tags: { $in: ['priority', 'other'] } }), true);
});

test('matchesFilter handles nested paths, regex, and $or/$and/$nin', () => {
  const doc = {
    receipt: 'RS-21-1001',
    status: 'In Transit',
    meta: { warehouse: 'GZ' },
    items: [{ hsn: '8517' }, { hsn: '3926' }],
  };

  assert.equal(matchesFilter(doc, { receipt: /^rs-21-1001$/i, status: { $nin: ['Delivered', ''] } }), true);
  assert.equal(matchesFilter(doc, { 'meta.warehouse': 'GZ' }), true);
  assert.equal(matchesFilter(doc, { items: { $elemMatch: { hsn: '3926' } } }), true);
  assert.equal(matchesFilter(doc, { $or: [{ status: 'Delivered' }, { 'meta.warehouse': 'GZ' }] }), true);
});

test('applySelect preserves array of subdocuments for dotted projections', () => {
  const doc = {
    _id: 'abc',
    token: 'trk_1',
    name: 'Test Link',
    receipts: [
      { receiptNo: '101', warehouse: 'GZ', secret: 'x' },
      { receiptNo: '102', warehouse: 'YW', secret: 'y' },
    ],
    extra: 'ignored',
  };

  const projected = applySelect(doc, 'token name receipts.receiptNo');
  assert.deepEqual(projected, {
    _id: 'abc',
    token: 'trk_1',
    name: 'Test Link',
    receipts: [{ receiptNo: '101' }, { receiptNo: '102' }],
  });
});
