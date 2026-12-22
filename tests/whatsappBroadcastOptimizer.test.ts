import test from 'node:test';
import assert from 'node:assert/strict';
import { optimizeBroadcastCoveragePlan } from '@/lib/whatsappBroadcastOptimizer';

test('Set-cover picks superset group {A,B,C} before subset group {A,B} and skips redundant sends with zero omissions', () => {
  const plan = optimizeBroadcastCoveragePlan({
    groups: [
      {
        targetKey: 'grp:ab',
        chatKey: 'Group AB',
        name: 'Group AB',
        memberPhones10: ['9811111111', '9822222222'],
        unresolvedCount: 0,
      },
      {
        targetKey: 'grp:abc',
        chatKey: 'Group ABC',
        name: 'Group ABC',
        memberPhones10: ['9811111111', '9822222222', '9833333333'],
        unresolvedCount: 0,
      },
    ],
    contacts: [
      { targetKey: 'num:9811111111', phone: '919811111111', chatKey: 'Person A', name: 'Person A', priorityTier: 2 },
      { targetKey: 'num:9822222222', phone: '919822222222', chatKey: 'Person B', name: 'Person B', priorityTier: 3 },
      { targetKey: 'num:9833333333', phone: '919833333333', chatKey: 'Person C', name: 'Person C', priorityTier: 4 },
      { targetKey: 'num:9844444444', phone: '919844444444', chatKey: 'Person D', name: 'Person D', priorityTier: 4 },
    ],
    skipGroupMembers: true,
  });

  // Group ABC (3 members) MUST rank #1 ahead of Group AB (2 members)
  assert.equal(plan.orderedGroups[0].group.name, 'Group ABC');
  assert.equal(plan.orderedGroups[0].likelyRedundantSubset, false);
  assert.equal(plan.orderedGroups[0].newMembersCovered, 3);

  // Group AB becomes 100% covered by Group ABC -> marked redundant/skippable
  assert.equal(plan.orderedGroups[1].group.name, 'Group AB');
  assert.equal(plan.orderedGroups[1].likelyRedundantSubset, true);
  assert.deepEqual(plan.orderedGroups[1].coveredByGroups, ['Group ABC']);

  // Only Group ABC (1 group) + Person D (1 personal) = 2 sends instead of 2+4 = 6 (4 messages saved!)
  assert.equal(plan.stats.activeGroupsNeededCount, 1);
  assert.equal(plan.stats.redundantGroupsSkippableCount, 1);
  assert.equal(plan.stats.contactsCoveredViaGroupsCount, 3);
  assert.equal(plan.stats.directOnlyContactsCount, 1);
  assert.equal(plan.stats.estimatedMessagesSaved, 4);
  assert.equal(plan.stats.zeroOmissionVerified, true);
});

test('Groups with unknown/unresolved members are never marked redundant (zero omissions)', () => {
  const plan = optimizeBroadcastCoveragePlan({
    groups: [
      {
        targetKey: 'grp:abc',
        chatKey: 'Group ABC',
        name: 'Group ABC',
        memberPhones10: ['9811111111', '9822222222', '9833333333'],
        unresolvedCount: 0,
      },
      {
        targetKey: 'grp:partial',
        chatKey: 'Group Partial Known',
        name: 'Group Partial Known',
        memberPhones10: ['9811111111'],
        unresolvedCount: 3,
      },
    ],
    contacts: [],
    skipGroupMembers: true,
  });

  const partial = plan.orderedGroups.find((g) => g.group.name === 'Group Partial Known');
  assert.ok(partial);
  assert.equal(partial.likelyRedundantSubset, false);
  assert.equal(plan.stats.redundantGroupsSkippableCount, 0);
});
