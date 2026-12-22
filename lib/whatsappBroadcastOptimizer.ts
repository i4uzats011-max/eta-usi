/**
 * Intelligent Set-Cover & Zero-Omission Broadcast Coverage Model.
 *
 * Goals:
 * 1. Zero Omissions: Every selected contact and every reachable group member MUST receive
 *    the broadcast (either via an overlapping group or via Stage-2 personal dispatch).
 * 2. Minimum Messages (Max-Cover Priority): Select / order groups dynamically by greedy
 *    maximum unreached-member gain (e.g., send group {A, B, C} BEFORE group {A, B} so
 *    {A, B} becomes 100% covered and is skipped automatically — 1 send instead of 2+3).
 * 3. Redundancy Elimination: Never send to a group when 100% of its confirmed non-owner
 *    members have already received the message, and never send personally after group cover.
 */

export interface OptimizerGroupInput {
  targetKey: string;
  groupJid?: string;
  chatKey: string;
  name: string;
  memberPhones10?: string[];
  memberCount?: number;
  unresolvedCount?: number;
  priorityTier?: number;
  priorityLabel?: string;
  hasIncomingText?: boolean;
  isSavedContact?: boolean;
  preferredLang?: string;
  source?: string;
}

export interface OptimizerContactInput {
  targetKey: string;
  phone: string;
  chatKey: string;
  name: string;
  priorityTier?: number;
  priorityLabel?: string;
  hasIncomingText?: boolean;
  isSavedContact?: boolean;
  preferredLang?: string;
  groupNames?: string[];
  source?: string;
}

export interface RankedGroupPlan<G extends OptimizerGroupInput> {
  group: G;
  coverRank: number;
  newMembersCovered: number;
  newSelectedContactsCovered: number;
  totalKnownMembers: number;
  unresolvedCount: number;
  likelyRedundantSubset: boolean;
  coveredByGroups: string[];
}

export interface BroadcastCoveragePlan<
  G extends OptimizerGroupInput = OptimizerGroupInput,
  C extends OptimizerContactInput = OptimizerContactInput,
> {
  orderedGroups: RankedGroupPlan<G>[];
  orderedContacts: C[];
  stats: {
    totalUniqueReachablePhones: number;
    selectedContactsCount: number;
    selectedGroupsCount: number;
    activeGroupsNeededCount: number;
    redundantGroupsSkippableCount: number;
    contactsCoveredViaGroupsCount: number;
    directOnlyContactsCount: number;
    estimatedTotalSends: number;
    estimatedMessagesSaved: number;
    zeroOmissionVerified: boolean;
  };
}

function normPhone10(raw: string | undefined | null): string {
  const d = String(raw || '').replace(/\D/g, '');
  return d.length >= 10 ? d.slice(-10) : '';
}

/**
 * Computes the optimal Stage-1 Group dispatch order using greedy Weighted Set-Cover
 * so superset groups (like {A,B,C}) run before subsets (like {A,B}), while preserving
 * Stage-2 personal fallback targets to guarantee zero omissions even if a group fails.
 */
export function optimizeBroadcastCoveragePlan<
  G extends OptimizerGroupInput,
  C extends OptimizerContactInput,
>(params: {
  groups: G[];
  contacts: C[];
  alreadyCoveredPhones10?: Set<string> | string[];
  skipGroupMembers?: boolean;
}): BroadcastCoveragePlan<G, C> {
  const skipGroupMembers = params.skipGroupMembers !== false;
  const initialCovered = new Set<string>(
    Array.isArray(params.alreadyCoveredPhones10)
      ? params.alreadyCoveredPhones10.map((p) => normPhone10(p)).filter(Boolean)
      : Array.from(params.alreadyCoveredPhones10 || []).map((p) => normPhone10(p)).filter(Boolean)
  );

  const selectedContactPhones = new Set<string>();
  for (const c of params.contacts) {
    const p10 = normPhone10(c.phone);
    if (p10) selectedContactPhones.add(p10);
  }

  const normalizedGroups = params.groups.map((g, idx) => {
    const uniqMembers = Array.from(
      new Set((g.memberPhones10 || []).map((p) => normPhone10(p)).filter(Boolean))
    );
    const unresolvedCount = Math.max(0, Number(g.unresolvedCount || 0));
    return {
      idx,
      group: g,
      members: uniqMembers,
      unresolvedCount,
      confirmedComplete: uniqMembers.length > 0 && unresolvedCount === 0,
    };
  });

  const targetUniverse = new Set<string>(selectedContactPhones);
  for (const g of normalizedGroups) {
    for (const p10 of g.members) targetUniverse.add(p10);
  }

  const covered = new Set<string>(initialCovered);
  const coveredBySource = new Map<string, string[]>();
  const remaining = [...normalizedGroups];
  const orderedGroups: RankedGroupPlan<G>[] = [];

  let rank = 1;
  while (remaining.length > 0) {
    let bestIdx = 0;
    let bestScore = -999999;
    let bestNewMembers = 0;
    let bestNewContacts = 0;

    for (let i = 0; i < remaining.length; i++) {
      const item = remaining[i];
      let newAll = 0;
      let newContacts = 0;
      for (const p10 of item.members) {
        if (!covered.has(p10)) {
          newAll += 1;
          if (selectedContactPhones.has(p10)) newContacts += 1;
        }
      }
      // Prioritize groups that cover more unreached Stage-2 contacts and more unreached members overall.
      // Unknown-roster groups get a small baseline (>0) so they rank after high-yield known supersets
      // yet are NEVER skipped (zero omissions).
      const hasUnknownMembers = item.members.length === 0 || item.unresolvedCount > 0;
      const effectiveGain =
        newAll > 0
          ? newAll * 100 + newContacts * 25 + item.members.length
          : hasUnknownMembers
          ? 10
          : -1;

      const isBetter =
        i === 0 ||
        effectiveGain > bestScore ||
        (effectiveGain === bestScore && newAll > bestNewMembers) ||
        (effectiveGain === bestScore &&
          newAll === bestNewMembers &&
          item.group.name.localeCompare(remaining[bestIdx].group.name) < 0);

      if (isBetter) {
        bestIdx = i;
        bestScore = effectiveGain;
        bestNewMembers = newAll;
        bestNewContacts = newContacts;
      }
    }

    const picked = remaining.splice(bestIdx, 1)[0];
    const priorCoveringGroups: string[] = [];
    for (const p10 of picked.members) {
      for (const gNm of coveredBySource.get(p10) || []) {
        if (!priorCoveringGroups.includes(gNm)) priorCoveringGroups.push(gNm);
      }
    }

    const likelyRedundantSubset =
      skipGroupMembers && picked.confirmedComplete && bestNewMembers === 0;

    orderedGroups.push({
      group: picked.group,
      coverRank: rank++,
      newMembersCovered: bestNewMembers,
      newSelectedContactsCovered: bestNewContacts,
      totalKnownMembers: Math.max(picked.members.length, Number(picked.group.memberCount || 0)),
      unresolvedCount: picked.unresolvedCount,
      likelyRedundantSubset,
      coveredByGroups: priorCoveringGroups.slice(0, 3),
    });

    if (skipGroupMembers && !likelyRedundantSubset) {
      for (const p10 of picked.members) {
        covered.add(p10);
        const list = coveredBySource.get(p10) || [];
        if (!list.includes(picked.group.name)) {
          list.push(picked.group.name);
          coveredBySource.set(p10, list);
        }
      }
    }
  }

  const orderedContacts = [...params.contacts].sort(
    (a, b) =>
      Number(a.priorityTier || 4) - Number(b.priorityTier || 4) ||
      Number(Boolean(b.isSavedContact)) - Number(Boolean(a.isSavedContact)) ||
      a.name.localeCompare(b.name)
  );

  let contactsCoveredViaGroupsCount = 0;
  let directOnlyContactsCount = 0;
  for (const p10 of selectedContactPhones) {
    if (skipGroupMembers && covered.has(p10)) {
      contactsCoveredViaGroupsCount += 1;
    } else {
      directOnlyContactsCount += 1;
    }
  }

  const redundantGroupsSkippableCount = orderedGroups.filter((g) => g.likelyRedundantSubset).length;
  const activeGroupsNeededCount = orderedGroups.length - redundantGroupsSkippableCount;
  const estimatedTotalSends = activeGroupsNeededCount + directOnlyContactsCount;
  const naiveSends = normalizedGroups.length + selectedContactPhones.size;
  const estimatedMessagesSaved = Math.max(0, naiveSends - estimatedTotalSends);

  // Zero-omission verification: every phone in targetUniverse is covered via either
  // an active group OR a direct Stage-2 contact send.
  const reachableCheckSet = new Set<string>(covered);
  for (const c of orderedContacts) {
    const p10 = normPhone10(c.phone);
    if (p10) reachableCheckSet.add(p10);
  }
  const zeroOmissionVerified = Array.from(targetUniverse).every((p10) => reachableCheckSet.has(p10));

  return {
    orderedGroups,
    orderedContacts,
    stats: {
      totalUniqueReachablePhones: targetUniverse.size,
      selectedContactsCount: selectedContactPhones.size,
      selectedGroupsCount: normalizedGroups.length,
      activeGroupsNeededCount,
      redundantGroupsSkippableCount,
      contactsCoveredViaGroupsCount,
      directOnlyContactsCount,
      estimatedTotalSends,
      estimatedMessagesSaved,
      zeroOmissionVerified,
    },
  };
}
