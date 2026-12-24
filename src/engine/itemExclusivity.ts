import type { PatchSyncService } from '../services/patchSync.js';

/**
 * Mutually exclusive item groups enforced by League of Legends shop rules.
 * Items in the same group cannot be stacked together (either hard-blocked by Riot
 * or sharing a Unique Passive like Lifeline that disables the second shield).
 */
const EXCLUSIVE_GROUPS: Array<{ name: string; ids: Set<number> }> = [
  // Armor Pen / Armor Shred family (Black Cleaver + Lord Dominik's / Mortal Reminder / Serylda's / Terminus / Last Whisper)
  { name: 'ARMOR_PEN', ids: new Set([3071, 3036, 3033, 6694, 3302, 3035]) },
  // Lifeline shield passive (Sterak's Gage / Maw of Malmortius / Immortal Shieldbow / Hexdrinker)
  { name: 'LIFELINE', ids: new Set([3053, 3156, 6673, 3155]) },
  // Hydra / Tiamat family
  { name: 'HYDRA', ids: new Set([3074, 3748, 6698, 6631, 3077]) },
  // Blight / Magic Pen family
  { name: 'MAGIC_PEN', ids: new Set([3135, 3137, 3302, 4630]) },
  // Tear upgrades
  { name: 'TEAR', ids: new Set([3003, 3040, 3004, 3042, 3119, 3121]) },
  // Quicksilver Sash upgrades
  { name: 'QUICKSILVER', ids: new Set([3139, 3140]) },
  // Jungle Starter Pets
  { name: 'JUNGLE_STARTER', ids: new Set([1101, 1102, 1103]) },
  // Support Starter Quest items
  { name: 'SUPPORT_STARTER', ids: new Set([3865, 3866, 3867, 3869, 3870, 3871, 3876, 3877]) },
];

// Component -> completed items it is allowed to build directly into (self-upgrade is NOT a conflict!)
const COMPONENT_UPGRADES: Record<number, Set<number>> = {
  3035: new Set([3036, 3033, 6694]), // Last Whisper -> LDR / Mortal / Serylda
  3155: new Set([3156]),             // Hexdrinker -> Maw of Malmortius
  3077: new Set([3074, 3748, 6698, 6631]), // Tiamat -> Hydras
  4630: new Set([3135, 3137]),       // Blighting Jewel -> Void / Cryptbloom
};

export function isCompletedBoots(itemId: number, patchService?: PatchSyncService): boolean {
  if (!patchService) return false;
  const item = patchService.getItemById(itemId);
  return Boolean(item?.isBoots && item.goldTotal >= 900);
}

/**
 * Returns true if `candidateId` conflicts with any item already owned or earlier in the build plan.
 */
export function hasMutualExclusivityConflict(
  candidateId: number,
  existingIds: Iterable<number>,
  patchService?: PatchSyncService,
): boolean {
  const existing = existingIds instanceof Set ? existingIds : new Set(existingIds);
  if (existing.size === 0) return false;

  // Duplicate completed boots check
  if (isCompletedBoots(candidateId, patchService)) {
    for (const ex of existing) {
      if (ex !== candidateId && isCompletedBoots(ex, patchService)) return true;
    }
  }

  for (const group of EXCLUSIVE_GROUPS) {
    if (!group.ids.has(candidateId)) continue;
    for (const ex of existing) {
      if (ex === candidateId) continue;
      if (!group.ids.has(ex)) continue;

      // Allow completing a component into its own valid upgrade (e.g., owning 3155 Hexdrinker -> buying 3156 Maw)
      if (COMPONENT_UPGRADES[ex]?.has(candidateId)) continue;

      return true;
    }
  }

  return false;
}

/**
 * Filters an ordered list of item IDs so no two items violate mutual exclusivity rules
 * against either `ownedIds` or earlier items in the returned list.
 */
export function deduplicateExclusiveItemList(
  itemIds: number[],
  ownedIds: Iterable<number> = [],
  patchService?: PatchSyncService,
): number[] {
  const seen = new Set<number>(ownedIds);
  const result: number[] = [];

  for (const id of itemIds) {
    if (!Number.isFinite(id) || id <= 0) continue;
    if (result.includes(id)) continue;
    if (hasMutualExclusivityConflict(id, seen, patchService)) continue;
    result.push(id);
    seen.add(id);
  }

  return result;
}
