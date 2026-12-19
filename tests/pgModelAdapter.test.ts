import assert from 'node:assert/strict';
import test from 'node:test';
import mongoose from 'mongoose';
import { matchesFilter, applySelect, buildSqlPushdown, isSimpleCreatedAtDescSort, getPgCollection, createPgAwareModel } from '../lib/pgModelAdapter';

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

test('buildSqlPushdown pushes down $or case-insensitive filters and _id/-createdAt sorts', () => {
  const plan = buildSqlPushdown('shipments', {
    $or: [
      { mainMarka: { $in: [/^ecg$/i] } },
      { subMarka: { $in: [/^ecg$/i] } },
      { party: { $in: [/^ecg$/i] } },
    ],
  });
  assert.equal(plan.table, 'shipments');
  assert.equal(plan.fullyPushed, true);
  assert.match(plan.whereSql, /LOWER\(main_marka\) = ANY/);
  assert.equal(isSimpleCreatedAtDescSort({ _id: -1 }), true);
  assert.equal(isSimpleCreatedAtDescSort({ createdAt: -1 }), true);
  assert.equal(isSimpleCreatedAtDescSort({ receipt: 1 }), false);

  const manyIds = Array.from({ length: 40 }, (_, i) => `67641234abcd5678ef90${String(i).padStart(4, '0')}`);
  const shPlan = buildSqlPushdown('shipments', {
    $or: [{ receiptId: { $in: manyIds } }, { receipt: { $in: ['261109021', '261109022'] } }],
  });
  assert.equal(shPlan.fullyPushed, true);
  assert.match(shPlan.whereSql, /receipt_id = ANY\(/);
  assert.match(shPlan.whereSql, /LOWER\(receipt\) = ANY\(/);
  assert.doesNotMatch(shPlan.whereSql, /raw_doc @>/);

  const whQtyPlan = buildSqlPushdown('warehousereceipts', { quantity: { $gt: 0 } });
  assert.equal(whQtyPlan.fullyPushed, true);
  assert.match(whQtyPlan.whereSql, /quantity > \$1/);

  // Mixed $or (one pushable branch + one unpushable branch) must roll back params cleanly
  const mixedOrPlan = buildSqlPushdown('warehousereceipts', {
    $or: [{ receipt: '261109021' }, { someCustomField: { $regex: 'abc' } }],
  });
  assert.equal(mixedOrPlan.fullyPushed, false);
  assert.equal(mixedOrPlan.whereSql, '');
  assert.equal(mixedOrPlan.params.length, 0);

  // Full SQL pushdown for Stock Warehouse 15-day recent window query + timestamp ranges on aux logs
  const whRecentPlan = buildSqlPushdown('warehousereceipts', {
    quantity: { $gt: 0 },
    $or: [{ date: { $gte: '2026-12-04' } }, { uploadedAt: { $gte: new Date('2026-12-04T00:00:00.000Z') } }],
  });
  assert.equal(whRecentPlan.fullyPushed, true);
  assert.match(whRecentPlan.whereSql, /quantity > \$1 AND \(date >= \$2 OR uploaded_at >= \$3\)/);

  const auxLogPlan = buildSqlPushdown('apiusagelogs', {
    apiName: 'gemini',
    createdAt: { $gte: new Date('2026-12-19T00:00:00.000Z') },
  });
  assert.equal(auxLogPlan.fullyPushed, true);
  assert.match(auxLogPlan.whereSql, /collection_name = \$1 AND \(raw_doc @> \$2::jsonb OR raw_doc @> \$3::jsonb\) AND created_at >= \$4/);
});

test('PgQueryBuilder, PgActionChain, and pgCollection support .catch(), .finally(), .lean(), and dropIndex()', async () => {
  const col = getPgCollection('warehousereceipts');
  const dropRes = await col.dropIndex('receipt_1_warehouse_1');
  assert.equal(dropRes.ok, 1);

  const prevUrl = process.env.DATABASE_URL;
  process.env.DATABASE_URL = 'postgres://127.0.0.1:59999/nonexistent_test';
  try {
    const fakeModel: any = { collection: { collectionName: 'loadingplanmodelstates' } };
    const Wrapped: any = createPgAwareModel(fakeModel, 'loadingplanmodelstates');
    let finallyRan = false;
    const q = Wrapped.findOne({ modelKey: 'x' })
      .lean()
      .catch(() => null)
      .finally(() => {
        finallyRan = true;
      });
    assert.equal(await q, null);
    assert.equal(finallyRan, true);

    const updated = await Wrapped.findOneAndUpdate({ modelKey: 'x' }, { $set: { a: 1 } }, { new: true })
      .lean()
      .catch(() => 'caught');
    assert.equal(updated, 'caught');
  } finally {
    if (prevUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevUrl;
  }
});
