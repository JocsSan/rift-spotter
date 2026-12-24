import type { PatchSyncService } from '../services/patchSync.js';

/**
 * Mutually exclusive item groups enforced by League of Legends shop rules.
 * Items in the same group cannot be stacked together (either hard-blocked by Riot
 * or sharing a Unique Passive like Spellblade / Lifeline that wastes the second item).
 *
 * Note on Season 2026 Tear items: Riot allows owning multiple Tear items once the first
 * transforms into its stacked form (3040 Seraph's / 3042 Muramana / 3121 Fimbulwinter),
 * so Tear upgrades are NOT mutually exclusive in a full build plan (only holding two
 * unstacked Tear items simultaneously in live inventory is blocked).
 */
const SPELLBLADE_BASE_IDS = new Set([3057, 3078, 3508, 3100, 6662, 6632, 2510, 3877]);
const UNSTACKED_TEAR_IDS = new Set([3070, 3003, 3004, 3119]);

const EXCLUSIVE_GROUPS: Array<{ name: string; ids: Set<number> }> = [
  // Spellblade / Sheen ("Brillo" / "Espada Encantada"): Trinity, Essence Reaver, Lich Bane, Iceborn, Dawn & Dusk, Bloodsong
  { name: 'SPELLBLADE', ids: SPELLBLADE_BASE_IDS },
  // Armor Pen / Armor Shred family (Black Cleaver + Lord Dominik's / Mortal Reminder / Serylda's / Terminus / Last Whisper)
  { name: 'ARMOR_PEN', ids: new Set([3071, 3036, 3033, 6694, 3302, 3035]) },
  // Lifeline shield passive (Sterak's / Maw / Immortal Shieldbow / Hexdrinker / Seraph's Embrace / Archangel's)
  { name: 'LIFELINE', ids: new Set([3053, 3156, 6673, 3155, 3040, 3003]) },
  // Hydra / Tiamat family
  { name: 'HYDRA', ids: new Set([3074, 3748, 6698, 6631, 3077]) },
  // Blight / Magic Pen family
  { name: 'MAGIC_PEN', ids: new Set([3135, 3137, 3302, 4630]) },
  // Quicksilver Sash upgrades
  { name: 'QUICKSILVER', ids: new Set([3139, 3140]) },
  // Jungle Starter Pets
  { name: 'JUNGLE_STARTER', ids: new Set([1101, 1102, 1103]) },
  // Support Starter Quest items
  { name: 'SUPPORT_STARTER', ids: new Set([3865, 3866, 3867, 3869, 3870, 3871, 3876, 3877]) },
];

// Component -> completed items it is allowed to build directly into (self-upgrade is NOT a conflict!)
const COMPONENT_UPGRADES: Record<number, Set<number>> = {
  3057: new Set([3078, 3508, 3100, 6662, 6632, 2510]), // Sheen -> Spellblade upgrades
  3035: new Set([3036, 3033, 6694]),                   // Last Whisper -> LDR / Mortal / Serylda
  3155: new Set([3156]),                               // Hexdrinker -> Maw of Malmortius
  3003: new Set([3040]),                               // Archangel's -> Seraph's Embrace
  3070: new Set([3003, 3004, 3119]),                   // Tear -> Archangel's / Manamune / Winter's Approach
  3077: new Set([3074, 3748, 6698, 6631]),             // Tiamat -> Hydras
  4630: new Set([3135, 3137]),                         // Blighting Jewel -> Void / Cryptbloom
  3865: new Set([3866, 3867, 3869, 3870, 3871, 3876, 3877]), // World Atlas -> Support Quest chain
  3866: new Set([3867, 3869, 3870, 3871, 3876, 3877]),       // Runic Compass -> Support Quest chain
  3867: new Set([3869, 3870, 3871, 3876, 3877]),             // Bounty of Worlds -> Final evolutions
};

export function isSpellbladeItem(itemId: number, patchService?: PatchSyncService): boolean {
  if (SPELLBLADE_BASE_IDS.has(itemId)) return true;
  if (!patchService) return false;
  const item = patchService.getItemById(itemId);
  return Boolean(item?.from?.includes('3057'));
}

export function isCompletedBoots(itemId: number, patchService?: PatchSyncService): boolean {
  if (!patchService) return false;
  const item = patchService.getItemById(itemId);
  return Boolean(item?.isBoots && item.goldTotal >= 900);
}

/**
 * Returns true if `a` and `b` belong to the same mutually exclusive item family
 * (useful for in-place reactive swaps like Lord Dominik 3036 -> Recordatorio Mortal 3033).
 */
export function areItemsInSameExclusiveFamily(
  a: number,
  b: number,
  patchService?: PatchSyncService,
): boolean {
  if (a === b) return true;
  if (isSpellbladeItem(a, patchService) && isSpellbladeItem(b, patchService)) return true;
  for (const group of EXCLUSIVE_GROUPS) {
    if (group.ids.has(a) && group.ids.has(b)) return true;
  }
  return false;
}

/**
 * Returns true if `candidateId` conflicts with any item already owned or earlier in the build plan.
 */
export function hasMutualExclusivityConflict(
  candidateId: number,
  existingIds: Iterable<number>,
  patchService?: PatchSyncService,
  options?: { allowMultipleTearInPlan?: boolean },
): boolean {
  const existing = existingIds instanceof Set ? existingIds : new Set(existingIds);
  if (existing.size === 0) return false;

  // Duplicate completed boots check
  if (isCompletedBoots(candidateId, patchService)) {
    for (const ex of existing) {
      if (ex !== candidateId && isCompletedBoots(ex, patchService)) return true;
    }
  }

  // Dynamic Spellblade check (covers any patch item built from Sheen 3057)
  if (isSpellbladeItem(candidateId, patchService)) {
    for (const ex of existing) {
      if (ex === candidateId) continue;
      if (!isSpellbladeItem(ex, patchService)) continue;
      // Allow completing owned Sheen (3057) into a Spellblade upgrade
      if (ex === 3057 && candidateId !== 3057) continue;
      return true;
    }
  }

  // Season 2026 Tear rule: you CAN own multiple Tear items once earlier ones transform (3040/3042/3121),
  // and full build plans can include 2 Tear items; only block buying a second UNSTACKED Tear simultaneously.
  if (!options?.allowMultipleTearInPlan && UNSTACKED_TEAR_IDS.has(candidateId)) {
    for (const ex of existing) {
      if (ex === candidateId) continue;
      if (!UNSTACKED_TEAR_IDS.has(ex)) continue;
      if (COMPONENT_UPGRADES[ex]?.has(candidateId)) continue;
      return true;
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
 * Allows multiple Tear items in a planned build route (Season 2026 multi-Tear support).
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
    if (hasMutualExclusivityConflict(id, seen, patchService, { allowMultipleTearInPlan: true })) continue;
    result.push(id);
    seen.add(id);
  }

  return result;
}
