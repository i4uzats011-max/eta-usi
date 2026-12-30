import test from 'node:test';
import assert from 'node:assert/strict';
import { canonicalWarehouseGroup, computeCanonicalReceiptInventory } from '../lib/warehouseStockReconciler';
import { isRawInternalContainerQuery, maskContainerForPublic } from '../lib/containerPrivacy';
import { validateLdbForContainerVoyage } from '../lib/containerTrackingAgent';
import { reconstructActualVoyageMilestones } from '../lib/dateUtils';

test('Warehouse Stock Reconciler enforces Received - Loaded in Container = Available to Load', () => {
  const whDoc = {
    _id: 'w1',
    receipt: '261220015',
    warehouse: 'RS-21',
    quantity: 100,
    volume: '12.5',
    weight: '420',
    loadedQuantity: 200, // corrupted 2x double-count
    remainingQuantity: 0,
    commodity: 'Top Boxes',
  };

  // Scenario A: Loaded 100 CTN in USSI-400 (stored under alias "GZ")
  const resFull = computeCanonicalReceiptInventory(whDoc, [
    { container: 'USSI-400', warehouse: 'GZ', quantity: '100', volume: '12.5', weight: '420' },
  ]);
  assert.equal(resFull.quantity, 100);
  assert.equal(resFull.loadedQuantity, 100);
  assert.equal(resFull.remainingQuantity, 0);
  assert.equal(resFull.status, 'Fully Loaded');

  // Scenario B: Partial load 38 + 29 = 67 of 100 -> Available = 33
  const resPartial = computeCanonicalReceiptInventory(whDoc, [
    { container: 'USSI-292', warehouse: 'RS-21', quantity: '38', volume: '4', weight: '100' },
    { container: 'USSI-279', warehouse: 'Guangzhou', quantity: '29', volume: '3', weight: '90' },
  ]);
  assert.equal(resPartial.loadedQuantity, 67);
  assert.equal(resPartial.remainingQuantity, 33);
  assert.equal(resPartial.remainingVolume, 5.5);
  assert.equal(resPartial.remainingWeight, 230);
  assert.equal(resPartial.status, 'Partially Loaded');

  // Scenario C: No shipments loaded in any container -> Loaded = 0, Available = Received (100)
  const resUnloaded = computeCanonicalReceiptInventory(whDoc, []);
  assert.equal(resUnloaded.loadedQuantity, 0);
  assert.equal(resUnloaded.remainingQuantity, 100);
  assert.equal(resUnloaded.status, 'Received in Warehouse');

  assert.equal(canonicalWarehouseGroup('GZ'), 'RS-21');
  assert.equal(canonicalWarehouseGroup('Guangzhou'), 'RS-21');
  assert.equal(canonicalWarehouseGroup('YW'), 'AS-14');
  assert.equal(canonicalWarehouseGroup('Yiwu'), 'AS-14');
});

test('Public container privacy shows plain container numbers while hiding ISO serials and removing SUNDAYKITE encoding', () => {
  assert.equal(maskContainerForPublic('USSI-371'), 'USSI-371');
  assert.equal(maskContainerForPublic('USSI-371 (COSCO)'), 'USSI-371');
  assert.equal(maskContainerForPublic('CMAU9267456'), '');
  assert.equal(maskContainerForPublic('cmau 9267456'), '');
  assert.equal(maskContainerForPublic('25dec26-1'), '25DEC26-01');
  assert.equal(maskContainerForPublic('Pending'), 'Pending');
  assert.equal(isRawInternalContainerQuery('USSI-371'), true);
  assert.equal(isRawInternalContainerQuery('371'), true);
  assert.equal(isRawInternalContainerQuery('25DEC26-01'), false);
});

test('LDB voyage validator blocks stale Nhava Sheva LDB hit for Mundra/Transhipment CMAU9267456', () => {
  const filtered = validateLdbForContainerVoyage(
    {
      found: true,
      orgName: 'Nhava Sheva International Container Terminal (NSICT)',
      statusType: 'SEA_PORT',
      message: 'Stationed at sea port',
    },
    {
      loadingDate: '2026-11-30',
      shippedTo: 'MUNDRA (IN) ➔ KATHUWAS, RJ (IN)',
      stageTrackingMeta: {
        carrierVerifiedSchedule: {
          podKey: 'MUNDRA',
          podName: 'Mundra Port (Gujarat)',
          podEtaYmd: '2027-01-16',
          inChinaOrTransshipment: true,
        },
      },
    }
  );
  assert.equal(filtered.found, false);
  assert.equal(filtered.staleVoyageFiltered, true);
});

test('reconstructActualVoyageMilestones rejects pre-ocean-arrival stale LDB traces when minIndiaDateYmd is provided (USSI-360 case)', () => {
  const rec = reconstructActualVoyageMilestones({
    loadingDate: '2026-11-25',
    shippedTo: 'Mundra -> ICD Kathuwas',
    minIndiaDateYmd: '2026-12-23',
    remarks: [
      {
        date: '2026-12-05',
        createdAt: '2026-12-17T07:35:00.000Z',
        remarks: '[⚓ Indian Railway LDB Track] Container stationed at Gateway Sea Port terminal: Adani CMA Mundra Terminal (ACMTPL).',
      },
      {
        date: '2026-12-12',
        createdAt: '2026-12-12T10:00:00.000Z',
        remarks: '[🚆 Indian Railway LDB Track] Container RAILED OUT & located at: NEW KISHANGARH.',
      },
    ],
    existingPortDate: '2026-12-26',
  });
  assert.equal(rec.actualSeaPortDate, '');
  assert.equal(rec.actualRailOutDate, '');
  assert.equal(rec.actualDryPortDate, '');
});
