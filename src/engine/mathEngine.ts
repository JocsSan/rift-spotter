import { getMetaChampion, getMetaChampionsForRole, META_CHAMPIONS } from '../data/metaChampionStats.js';
import type { OpggChampionBuild, OpggMatchupGuide, OpggMetaService } from '../services/opggMetaService.js';
import type { PatchSyncService } from '../services/patchSync.js';
import type { PlayerStatsSyncService } from '../services/playerStatsSync.js';
import {
  areItemsInSameExclusiveFamily,
  deduplicateExclusiveItemList,
  hasMutualExclusivityConflict,
  isSpellbladeItem,
} from './itemExclusivity.js';
import type {
  AdviceType,
  AllyGankWindow,
  BanRecommendationEntry,
  BaronBuffState,
  BuildAlternativeOption,
  BuildRouteStep,
  CandidateItem,
  CopilotAdviceOption,
  CopilotAdviceResponse,
  DangerAlertCard,
  DecisionNote,
  DraftFactorBreakdown,
  DraftRecommendation,
  DraftSuggestionEntry,
  EnemyThreatEntry,
  GameMathSnapshot,
  GankRiskAssessment,
  GlanceableTacticalPlan,
  HomeChampionCard,
  HomeDashboardData,
  JungleCampStep,
  JungleDirection,
  LanePowerDelta,
  LcuChampSelectState,
  LiveGameData,
  LiveItem,
  LivePlayer,
  LiveTrackerContext,
  LobbyScoutEntry,
  MatchupLevelPlan,
  ObjectiveTimerEntry,
  PlaystyleStance,
  Role,
  SkillKey,
  SkillOrderPlan,
  TacticalComboCard,
  TacticalFlowStep,
  TacticalVoiceEvent,
  ThreatAnalysis,
  TowerStateSummary,
  UserProfile,
} from '../types/lol.js';
import {
  buildChampionRuneAndItemSetup,
  classifyLaneOpponentArchetype,
  getOrderedChampionBuildPlan,
  recommendSupportQuestEvolution,
} from './runeAndBuildBuilder.js';
import { buildSkillOrderPlan } from './skillOrderBuilder.js';

const ROLES_ORDER: Role[] = ['TOP', 'JUNGLE', 'MIDDLE', 'BOTTOM', 'UTILITY'];
const JUNGLE_STARTER_IDS = new Set([1101, 1102, 1103]);
const CONSUMABLE_OR_TRINKET_IDS = new Set([2003, 2031, 2055, 2138, 2139, 2140, 3340, 3363, 3364]);

function getRealEquipmentItems(items: LivePlayer['items']): LivePlayer['items'] {
  return items.filter(
    (i) => i.slot !== 6 && !i.consumable && !CONSUMABLE_OR_TRINKET_IDS.has(i.itemID),
  );
}
const SUPPORT_STARTER_IDS = new Set([3865, 3866, 3867, 3869, 3870, 3871, 3876, 3877]);
const SUPPORT_FINAL_EVOLUTION_IDS = new Set([3869, 3870, 3871, 3876, 3877]);
const BURST_ASSASSIN_CHAMPS = new Set([
  'zed', 'talon', 'khazix', 'rengar', 'evelynn', 'fizz', 'leblanc', 'qiyana',
  'katarina', 'akali', 'kayn', 'naafiri', 'ekko', 'nocturne', 'diana', 'shaco', 'pyke',
]);
const SUPPORT_PEEL_KEY_MAP: Record<string, SkillKey> = {
  maokai: 'Q',
  nautilus: 'Q',
  morgana: 'Q',
  lux: 'Q',
  bard: 'Q',
  bardo: 'Q',
  zyra: 'E',
  nami: 'Q',
  alistar: 'Q',
  rell: 'Q',
  braum: 'Q',
  blitzcrank: 'Q',
  pyke: 'Q',
  janna: 'Q',
  karma: 'Q',
  lulu: 'W',
  renata: 'W',
  renataglasc: 'W',
  rakan: 'W',
  milio: 'W',
  tahmkench: 'W',
};
const SUPPORT_ONLY_IDS = new Set([
  3865, 3866, 3867, 3869, 3870, 3871, 3876, 3877,
  3190, 3109, 3107, 3050, 3222, 4643, 2065, 3504, 6617, 6620, 6621, 2524,
]);

function isEnemyBurstHighForSupport(threatAnalysis: ThreatAnalysis, me: LivePlayer): boolean {
  let burstCount = 0;
  for (const enemy of threatAnalysis.enemies) {
    const key = normKey(enemy.championName);
    if (BURST_ASSASSIN_CHAMPS.has(key)) {
      burstCount += 1;
      if (enemy.kills >= 3) return true;
    }
  }
  if (burstCount >= 2) return true;
  const top = threatAnalysis.topEnemyThreats[0];
  if (top && top.kills >= 4 && me.scores.deaths >= 2) return true;
  return false;
}

const LIFESTEAL_OR_HEAL_ITEM_IDS = new Set([3153, 3074, 3072, 6610, 3065, 6617, 3107, 3115, 3152, 6630]);
const CRIT_ITEM_IDS = new Set([3031, 6676, 3508, 3036, 3033, 3085, 3046, 3094, 6673, 6675, 3032]);
const SERPENTS_FANG_ID = 6695;
const SHIELD_ITEM_IDS = new Set([3053, 6692, 6673, 3190, 3040, 3156]);
const HEAVY_SHIELD_CHAMPS = new Set([
  'sett', 'tahmkench', 'mordekaiser', 'shen', 'karma', 'lulu', 'janna', 'milio',
  'riven', 'ambessa', 'seraphine', 'lux', 'orianna', 'morgana', 'nautilus',
  'ivern', 'skarner', 'udyr', 'sion', 'yone', 'yasuo', 'viktor', 'rumble',
]);

const CS_TARGET_BY_ROLE: Record<Role, number> = {
  TOP: 7.0,
  JUNGLE: 6.2,
  MIDDLE: 7.0,
  BOTTOM: 7.2,
  UTILITY: 1.2,
  UNKNOWN: 6.5,
};

function normKey(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function formatPoints(pts: number): string {
  if (pts >= 1000) return `${Math.round(pts / 1000)}k pts`;
  return `${pts} pts`;
}

export function normalizeRole(raw?: string): Role {
  const val = (raw ?? '').toUpperCase().trim();
  if (val === 'TOP') return 'TOP';
  if (val === 'JUNGLE') return 'JUNGLE';
  if (val === 'MIDDLE' || val === 'MID') return 'MIDDLE';
  if (val === 'BOTTOM' || val === 'BOT' || val === 'ADC') return 'BOTTOM';
  if (val === 'UTILITY' || val === 'SUPPORT') return 'UTILITY';
  return 'UNKNOWN';
}

const SMITE_REGEX = /smite|aplastar|golpear/i;
const TELEPORT_REGEX = /teleport|teleportaci/i;
const EXHAUST_REGEX = /exhaust|extenuaci/i;
const HEAL_BARRIER_REGEX = /heal|curaci|barrier|barrera|cleanse|purificar/i;
const TRANSFORMED_FULL_ITEM_IDS = new Set([3040, 3042, 3121, 3869, 3870, 3871, 3876, 3877]);
const CHAMPION_UPGRADE_ZERO_GOLD_IDS = new Set([3901, 3902, 3903]);
const ROLE_QUEST_ROLE_BY_ITEM_ID: Record<number, Role> = {
  1090: 'TOP',
  1200: 'TOP',
  1220: 'TOP',
  1221: 'TOP',
  1222: 'TOP',
  1091: 'MIDDLE',
  1201: 'MIDDLE',
  1206: 'MIDDLE',
  1092: 'BOTTOM',
  1202: 'BOTTOM',
  1207: 'BOTTOM',
  1093: 'UTILITY',
  1203: 'UTILITY',
  1208: 'UTILITY',
  1094: 'JUNGLE',
  1204: 'JUNGLE',
  1205: 'JUNGLE',
  1209: 'JUNGLE',
  1210: 'JUNGLE',
  1211: 'JUNGLE',
};

function isNonInventoryQuestOrTrinketItem(item: LiveItem, patchService: PatchSyncService): boolean {
  if (item.slot === 6) return true;
  if (ROLE_QUEST_ROLE_BY_ITEM_ID[item.itemID] !== undefined) return true;
  if (CHAMPION_UPGRADE_ZERO_GOLD_IDS.has(item.itemID)) return true;

  const patchItem = patchService.getItemById(item.itemID);
  const goldTotal = patchItem?.goldTotal ?? 0;

  if (
    !TRANSFORMED_FULL_ITEM_IDS.has(item.itemID) &&
    (item.price ?? 0) === 0 &&
    goldTotal === 0 &&
    Boolean(patchItem?.tags.includes('Lane'))
  ) {
    return true;
  }

  if (item.slot >= 7 && !TRANSFORMED_FULL_ITEM_IDS.has(item.itemID)) {
    const isCompletedBoots = Boolean(patchItem?.isBoots && goldTotal >= 900);
    if (!isCompletedBoots && goldTotal < 2100) return true;
  }

  return false;
}

function getMainInventoryItems(me: LivePlayer, patchService: PatchSyncService): LiveItem[] {
  return me.items.filter((i) => i.slot >= 0 && i.slot <= 5 && !isNonInventoryQuestOrTrinketItem(i, patchService));
}

function getOwnedBuildItems(me: LivePlayer, patchService: PatchSyncService): LiveItem[] {
  return me.items.filter((i) => !isNonInventoryQuestOrTrinketItem(i, patchService));
}

function hasAdcExtraBootsSlot(me: LivePlayer, myRole: Role, patchService: PatchSyncService): boolean {
  if (myRole === 'UTILITY') return false;
  const hasBootsInExtraSlot = me.items.some((i) => {
    if (i.slot < 7) return false;
    const patchItem = patchService.getItemById(i.itemID);
    return Boolean(patchItem?.isBoots && patchItem.goldTotal >= 900);
  });
  if (hasBootsInExtraSlot) return true;
  return myRole === 'BOTTOM' && me.items.some((i) => i.itemID === 1207);
}

function getPlayerRoleFromQuestItem(player: LivePlayer): Role | null {
  for (const item of player.items) {
    const role = ROLE_QUEST_ROLE_BY_ITEM_ID[item.itemID];
    if (role) return role;
  }
  return null;
}

function isSubcomponentOfAny(
  leafId: number,
  targetIds: Iterable<number>,
  patchService: PatchSyncService,
  maxDepth = 2,
): boolean {
  const matchesTarget = (itemId: number, depth: number): boolean => {
    const item = patchService.getItemById(itemId);
    if (!item?.from?.length || depth <= 0) return false;
    for (const subStr of item.from) {
      const subId = Number.parseInt(subStr, 10);
      if (!Number.isFinite(subId)) continue;
      if (subId === leafId) return true;
      if (matchesTarget(subId, depth - 1)) return true;
    }
    return false;
  };
  for (const tid of targetIds) {
    if (tid === leafId || matchesTarget(tid, maxDepth)) return true;
  }
  return false;
}

function getPlayerSpellText(player: LivePlayer): string {
  const sp = player.summonerSpells;
  if (!sp) return '';
  return [sp.summonerSpellOne, sp.summonerSpellTwo]
    .filter(Boolean)
    .map((s) => `${s?.rawDisplayName ?? ''} ${s?.displayName ?? ''} ${s?.rawDescription ?? ''}`)
    .join(' ');
}

function hasSummonerSpellsInfo(player: LivePlayer): boolean {
  const sp = player.summonerSpells;
  if (!sp) return false;
  return Boolean(
    sp.summonerSpellOne?.displayName ||
      sp.summonerSpellOne?.rawDisplayName ||
      sp.summonerSpellTwo?.displayName ||
      sp.summonerSpellTwo?.rawDisplayName,
  );
}

function playerHasSmite(player: LivePlayer): boolean {
  return SMITE_REGEX.test(getPlayerSpellText(player));
}

function playerHasTeleport(player: LivePlayer): boolean {
  return TELEPORT_REGEX.test(getPlayerSpellText(player));
}

function playerHasExhaust(player: LivePlayer): boolean {
  return EXHAUST_REGEX.test(getPlayerSpellText(player));
}

function playerHasHealOrBarrier(player: LivePlayer): boolean {
  return HEAL_BARRIER_REGEX.test(getPlayerSpellText(player));
}

function extractCanonicalChampionName(rawChampionName?: string): string {
  if (!rawChampionName) return '';
  return rawChampionName.replace(/^game_character_displayname_/i, '').trim();
}

export function isPlayerFullBuild(me: LivePlayer, patchService: PatchSyncService): boolean {
  const mainSlots = getMainInventoryItems(me, patchService);
  if (mainSlots.length < 6) return false;
  return mainSlots.every((i) => {
    if (TRANSFORMED_FULL_ITEM_IDS.has(i.itemID)) return true;
    const p = patchService.getItemById(i.itemID);
    return Boolean(p && ((p.isBoots && p.goldTotal >= 900) || p.goldTotal >= 2100));
  });
}

export function inferLivePlayerRole(
  player: LivePlayer,
  patchService: PatchSyncService,
  opts?: { forbidJungle?: boolean; forbidRoles?: Set<Role> },
): Role {
  // Highest priority: Smite always means Jungler (unless explicitly forbidden by team override)
  if (!opts?.forbidJungle && playerHasSmite(player)) return 'JUNGLE';

  const cannotBeJungle = Boolean(
    opts?.forbidJungle || (hasSummonerSpellsInfo(player) && !playerHasSmite(player)),
  );
  const isAllowed = (r: Role): boolean => {
    if (r === 'UNKNOWN') return false;
    if (r === 'JUNGLE' && cannotBeJungle) return false;
    if (opts?.forbidRoles?.has(r)) return false;
    return true;
  };

  const questRole = getPlayerRoleFromQuestItem(player);
  if (questRole && isAllowed(questRole)) return questRole;

  const explicit = normalizeRole(player.position);
  if (isAllowed(explicit)) return explicit;

  for (const item of player.items) {
    if (JUNGLE_STARTER_IDS.has(item.itemID) && isAllowed('JUNGLE')) return 'JUNGLE';
    if (SUPPORT_STARTER_IDS.has(item.itemID) && isAllowed('UTILITY')) return 'UTILITY';
  }

  const canonical = extractCanonicalChampionName(player.rawChampionName);
  const meta = getMetaChampion(player.championName) ?? (canonical ? getMetaChampion(canonical) : undefined);
  const tags = patchService.getChampionTags(player.championName);
  const canonicalTags = canonical ? patchService.getChampionTags(canonical) : undefined;

  const candidateRoles: Role[] = [];
  for (const r of [...(meta?.roles ?? []), ...tags.roles, ...(canonicalTags?.roles ?? [])]) {
    if (isAllowed(r) && !candidateRoles.includes(r)) candidateRoles.push(r);
  }

  if (candidateRoles.length > 1) {
    if (playerHasExhaust(player) && candidateRoles.includes('UTILITY')) return 'UTILITY';
    if (playerHasHealOrBarrier(player) && candidateRoles.includes('BOTTOM')) return 'BOTTOM';
    if (playerHasTeleport(player)) {
      if (candidateRoles.includes('TOP')) return 'TOP';
      if (candidateRoles.includes('MIDDLE')) return 'MIDDLE';
    }
  }

  if (candidateRoles.length > 0) return candidateRoles[0];

  const fallbackOrder: Role[] = cannotBeJungle
    ? ['TOP', 'MIDDLE', 'BOTTOM', 'UTILITY']
    : ['TOP', 'JUNGLE', 'MIDDLE', 'BOTTOM', 'UTILITY'];
  for (const r of fallbackOrder) {
    if (isAllowed(r)) return r;
  }
  return cannotBeJungle ? 'TOP' : 'TOP';
}

export function resolveTeamRoles(
  teamPlayers: LivePlayer[],
  patchService: PatchSyncService,
  overrides?: Map<LivePlayer, Role>,
): Map<LivePlayer, Role> {
  const assigned = new Map<LivePlayer, Role>();
  const taken = new Set<Role>();

  const lock = (player: LivePlayer, role: Role) => {
    assigned.set(player, role);
    taken.add(role);
  };

  // Pass 1: Explicit caller overrides (e.g. manual user role override / inherited LCU role)
  if (overrides) {
    for (const p of teamPlayers) {
      const ov = overrides.get(p);
      if (ov && ov !== 'UNKNOWN' && !taken.has(ov)) {
        lock(p, ov);
      }
    }
  }

  // Pass 2: True Jungler(s) — Smite or Jungle Starter Pet
  for (const p of teamPlayers) {
    if (assigned.has(p) || taken.has('JUNGLE')) continue;
    const hasPet = p.items.some((i) => JUNGLE_STARTER_IDS.has(i.itemID));
    if (playerHasSmite(p) || hasPet) {
      lock(p, 'JUNGLE');
    }
  }

  // Pass 3: True Support — Support Starter Quest Item (Atlas)
  for (const p of teamPlayers) {
    if (assigned.has(p) || taken.has('UTILITY')) continue;
    const hasSupItem = p.items.some((i) => SUPPORT_STARTER_IDS.has(i.itemID));
    if (hasSupItem) {
      lock(p, 'UTILITY');
    }
  }

  // Pass 3b: Season 2026 Role Quest Item (1090-1094, 1200-1222)
  for (const p of teamPlayers) {
    if (assigned.has(p)) continue;
    const questRole = getPlayerRoleFromQuestItem(p);
    if (!questRole || taken.has(questRole)) continue;
    if (questRole === 'JUNGLE' && hasSummonerSpellsInfo(p) && !playerHasSmite(p)) continue;
    lock(p, questRole);
  }

  // Pass 4: Riot explicit position (if not already taken, and never JUNGLE without Smite when spells exist)
  for (const p of teamPlayers) {
    if (assigned.has(p)) continue;
    const explicit = normalizeRole(p.position);
    if (explicit === 'UNKNOWN' || taken.has(explicit)) continue;
    if (explicit === 'JUNGLE' && hasSummonerSpellsInfo(p) && !playerHasSmite(p)) continue;
    lock(p, explicit);
  }

  // Pass 5: Resolve remaining flex/empty-position players without duplicating roles
  for (const p of teamPlayers) {
    if (assigned.has(p)) continue;
    const forbidJungle = taken.has('JUNGLE') || (hasSummonerSpellsInfo(p) && !playerHasSmite(p));
    const role = inferLivePlayerRole(p, patchService, { forbidJungle, forbidRoles: taken });
    lock(p, role);
  }

  return assigned;
}

export function findActivePlayer(liveData: LiveGameData): LivePlayer {
  const activeName = liveData.activePlayer.riotIdGameName || liveData.activePlayer.summonerName;
  const found = liveData.allPlayers.find(
    (p) =>
      (activeName && (p.riotIdGameName === activeName || p.summonerName === activeName)) ||
      p.summonerName === liveData.activePlayer.summonerName,
  );
  return found ?? liveData.allPlayers[0];
}

function getPlayerItemGold(player: LivePlayer, patchService: PatchSyncService): number {
  let sum = 0;
  for (const item of player.items) {
    if (item.slot === 6) continue;
    const patchItem = patchService.getItemById(item.itemID);
    // Riot's Live Client API `item.price` is the combine/recipe cost, NOT the total item cost.
    // Always prefer Data Dragon's `goldTotal` when available.
    const unitCost = patchItem && patchItem.goldTotal > 0 ? patchItem.goldTotal : item.price > 0 ? item.price : 0;
    sum += unitCost * Math.max(1, item.count);
  }
  return sum;
}

function formatGameTime(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

export function computeThreatAnalysis(liveData: LiveGameData, patchService: PatchSyncService): ThreatAnalysis {
  const me = findActivePlayer(liveData);
  const enemiesRaw = liveData.allPlayers.filter((p) => p.team !== me.team);

  let adWeight = 0;
  let apWeight = 0;
  let healingThreatScore = 0;
  const highHealSources: string[] = [];
  let shieldChampCount = 0;
  let shieldItemCount = 0;
  const shieldSources: string[] = [];
  const offMetaAlerts: string[] = [];
  let armorBuilders = 0;
  let mrBuilders = 0;

  const enemies: EnemyThreatEntry[] = enemiesRaw.map((enemy) => {
    const tags = patchService.getChampionTags(enemy.championName);
    const itemGoldSpent = getPlayerItemGold(enemy, patchService);
    const kills = enemy.scores.kills;
    const deaths = enemy.scores.deaths;
    const assists = enemy.scores.assists;

    const threatWeight = Number(
      (1 + itemGoldSpent / 3000 + Math.max(0, kills - deaths) * 0.28 + enemy.level / 10).toFixed(2),
    );

    let enemyAdItems = 0;
    let enemyApItems = 0;
    let enemyArmorItems = 0;
    let enemyMrItems = 0;
    let apBuildGold = 0;
    let adBuildGold = 0;
    let pureTankBuildGold = 0;
    let enemyHasHealItem = false;
    let enemyHasShieldItem = false;

    for (const item of enemy.items) {
      if (item.slot === 6) continue;
      const pItem = patchService.getItemById(item.itemID);
      const isApStat = Boolean(pItem?.tags.includes('SpellDamage') || (pItem?.stats.FlatMagicDamageMod ?? 0) > 0);
      const isAdStat = Boolean(
        pItem?.tags.includes('Damage') ||
          pItem?.tags.includes('CriticalStrike') ||
          (pItem?.stats.FlatPhysicalDamageMod ?? 0) > 0,
      );
      if (isApStat) enemyApItems++;
      if (isAdStat) enemyAdItems++;
      if (pItem?.isArmor) enemyArmorItems++;
      if (pItem?.isMagicResist) enemyMrItems++;
      if (LIFESTEAL_OR_HEAL_ITEM_IDS.has(item.itemID)) enemyHasHealItem = true;
      if (SHIELD_ITEM_IDS.has(item.itemID)) {
        enemyHasShieldItem = true;
        shieldItemCount++;
      }

      // Sum non-starter, non-boots, non-consumable gold to detect real-time build pivots (e.g. AP Malphite, Hybrid Volibear)
      if (pItem && !pItem.isBoots && !pItem.tags.includes('Consumable') && pItem.goldTotal >= 700) {
        const g = pItem.goldTotal * Math.max(1, item.count);
        if (isApStat) apBuildGold += g;
        if (isAdStat) adBuildGold += g;
        if (!isApStat && !isAdStat && (pItem.isArmor || pItem.isMagicResist || pItem.tags.includes('Health'))) {
          pureTankBuildGold += g;
        }
      }
    }

    // Dynamic real-time build profile override based on what the enemy is ACTUALLY buying
    let effectiveProfile = tags.damageProfile;
    let effectiveIsTank = tags.isTank;
    let detectedBuildLabel: string | undefined;
    let isOffMetaBuild = false;

    if (apBuildGold >= 800 && (adBuildGold >= 800 || (tags.isTank && pureTankBuildGold >= 800 && apBuildGold >= 1200))) {
      effectiveProfile = 'HYBRID';
      detectedBuildLabel = 'Híbrido';
      if (tags.damageProfile !== 'HYBRID') {
        isOffMetaBuild = true;
        offMetaAlerts.push(`🔄 ${enemy.championName} va Híbrido`);
      }
    } else if (apBuildGold >= 850 && apBuildGold > Math.max(adBuildGold, pureTankBuildGold) * 1.15 && enemyArmorItems === 0) {
      effectiveProfile = 'AP';
      effectiveIsTank = false;
      detectedBuildLabel = 'AP';
      if (tags.damageProfile !== 'AP') {
        isOffMetaBuild = true;
        offMetaAlerts.push(`🔄 ${enemy.championName} va AP (no Tanque/AD)`);
      }
    } else if (adBuildGold >= 950 && adBuildGold > Math.max(apBuildGold, pureTankBuildGold) * 1.15 && enemyArmorItems === 0) {
      effectiveProfile = 'AD';
      effectiveIsTank = false;
      detectedBuildLabel = 'AD';
      if (tags.damageProfile !== 'AD') {
        isOffMetaBuild = true;
        offMetaAlerts.push(`🔄 ${enemy.championName} va AD`);
      }
    } else if (
      pureTankBuildGold >= 1800 &&
      pureTankBuildGold > Math.max(adBuildGold, apBuildGold) * 1.3 &&
      enemyArmorItems + enemyMrItems >= 2
    ) {
      effectiveProfile = 'TANK';
      effectiveIsTank = true;
      detectedBuildLabel = 'Tanque';
      if (!tags.isTank) {
        isOffMetaBuild = true;
        offMetaAlerts.push(`🔄 ${enemy.championName} va Tanque`);
      }
    }

    if (HEAVY_SHIELD_CHAMPS.has(normKey(enemy.championName))) {
      shieldChampCount++;
      shieldSources.push(enemy.championName);
    } else if (enemyHasShieldItem) {
      shieldSources.push(`${enemy.championName} (ítems)`);
    }

    // Only count as armor builder if actually building armor (or base tank early before pivoting to AP/AD!)
    if (enemyArmorItems >= 2 || (effectiveIsTank && (enemyArmorItems >= 1 || itemGoldSpent < 900))) {
      armorBuilders++;
    }
    if (enemyMrItems >= 2) mrBuilders++;

    if (effectiveProfile === 'AP') {
      apWeight += threatWeight * (1 + enemyApItems * 0.12);
    } else if (effectiveProfile === 'AD') {
      adWeight += threatWeight * (1 + enemyAdItems * 0.12);
    } else if (effectiveProfile === 'HYBRID') {
      adWeight += threatWeight * (0.55 + enemyAdItems * 0.08);
      apWeight += threatWeight * (0.6 + enemyApItems * 0.1);
    } else if (effectiveProfile === 'TANK') {
      adWeight += threatWeight * 0.45;
      apWeight += threatWeight * 0.45;
    } else {
      apWeight += threatWeight * 0.35;
    }

    if (tags.highHealing) {
      const bonus = 1.15 + Math.max(0, kills - deaths) * 0.18 + (enemyHasHealItem ? 0.5 : 0);
      healingThreatScore += bonus;
      highHealSources.push(enemy.championName);
    } else if (enemyHasHealItem) {
      healingThreatScore += 0.7;
      highHealSources.push(`${enemy.championName} (ítems)`);
    }

    return {
      championName: enemy.championName,
      role: inferLivePlayerRole(enemy, patchService),
      level: enemy.level,
      kills,
      deaths,
      assists,
      itemGoldSpent,
      damageProfile: effectiveProfile,
      detectedBuildLabel,
      isOffMetaBuild,
      threatWeight,
      highHealing: tags.highHealing || enemyHasHealItem,
      isTank: effectiveIsTank,
      iconUrl: patchService.getChampionIconUrl(enemy.championName),
    };
  });

  // Fix 0-enemy Practice Tool edge case: default to 50% AD / 50% AP instead of 0% / 100%!
  const totalDamageWeight = adWeight + apWeight;
  const adThreatPct = totalDamageWeight > 0 ? Math.round((adWeight / totalDamageWeight) * 100) : 50;
  const apThreatPct = 100 - adThreatPct;
  const needsAntiHeal = healingThreatScore >= 1.5;
  const needsAntiShield =
    shieldChampCount >= 2 || (shieldChampCount >= 1 && shieldItemCount >= 1) || shieldItemCount >= 2;

  const sortedEnemies = [...enemies].sort((a, b) => b.threatWeight - a.threatWeight);

  return {
    adThreatPct,
    apThreatPct,
    needsAntiHeal,
    antiHealReason: needsAntiHeal
      ? `Alta curación activa en ${highHealSources.slice(0, 3).join(', ')}.`
      : 'Curación enemiga moderada por ahora.',
    needsAntiShield,
    antiShieldReason: needsAntiShield
      ? `Escudos fuertes en ${shieldSources.slice(0, 3).join(', ')}.`
      : 'Sin escudos enemigos relevantes.',
    needsArmorPen: armorBuilders >= 2,
    needsMagicPen: mrBuilders >= 2,
    healingThreatScore: Number(healingThreatScore.toFixed(2)),
    offMetaAlerts,
    topEnemyThreats: sortedEnemies.slice(0, 2),
    enemies: sortedEnemies,
  };
}

export function computeLanePowerDeltas(
  liveData: LiveGameData,
  patchService: PatchSyncService,
  myRoleOverride?: Role,
): LanePowerDelta[] {
  const me = findActivePlayer(liveData);
  const allies = liveData.allPlayers.filter((p) => p.team === me.team);
  const enemies = liveData.allPlayers.filter((p) => p.team !== me.team);
  const hasExplicitMyRole = Boolean(myRoleOverride && myRoleOverride !== 'UNKNOWN');

  const deltas: LanePowerDelta[] = [];

  const buildDelta = (role: Role, ally: LivePlayer, enemy: LivePlayer): LanePowerDelta => {
    const allyItemGold = getPlayerItemGold(ally, patchService);
    const enemyItemGold = getPlayerItemGold(enemy, patchService);
    const goldDiffItems = allyItemGold - enemyItemGold;
    const levelDiff = ally.level - enemy.level;
    const kdaDiff =
      ally.scores.kills + ally.scores.assists * 0.5 - ally.scores.deaths -
      (enemy.scores.kills + enemy.scores.assists * 0.5 - enemy.scores.deaths);

    let status: LanePowerDelta['status'] = 'EVEN';
    if (levelDiff <= -2 || (goldDiffItems <= -1800 && enemy.scores.kills >= 3)) {
      status = 'DANGER_1V2';
    } else if (goldDiffItems <= -900 || levelDiff <= -1) {
      status = 'LOSING';
    } else if (goldDiffItems >= 900 || levelDiff >= 1) {
      status = 'WINNING';
    }

    const allyTags = patchService.getChampionTags(ally.championName);
    const enemyTags = patchService.getChampionTags(enemy.championName);

    let gankSetupScore = 50;
    if (allyTags.hasHardCC) gankSetupScore += 25;
    if (!enemyTags.hasMobility) gankSetupScore += 15;
    else gankSetupScore -= 15;

    if (status === 'WINNING') gankSetupScore += 10;
    else if (status === 'LOSING') gankSetupScore -= 15;
    else if (status === 'DANGER_1V2') gankSetupScore -= 45;

    gankSetupScore = Math.max(0, Math.min(100, gankSetupScore));

    const notesParts: string[] = [];
    if (status === 'DANGER_1V2') {
      notesParts.push(`Peligro 1v2: ${enemy.championName} saca ${Math.abs(levelDiff)} niv y ${Math.abs(goldDiffItems)}g`);
    } else if (status === 'WINNING') {
      notesParts.push(`Ventaja aliada (+${goldDiffItems}g en ítems)`);
    } else if (status === 'LOSING') {
      notesParts.push(`Línea atrás (${goldDiffItems}g en ítems)`);
    } else {
      notesParts.push('Línea pareja');
    }

    if (allyTags.hasHardCC) notesParts.push('CC aliado');
    if (!enemyTags.hasMobility) notesParts.push('rival sin movilidad');

    return {
      role,
      allyChampion: ally.championName,
      enemyChampion: enemy.championName,
      allyIconUrl: patchService.getChampionIconUrl(ally.championName),
      enemyIconUrl: patchService.getChampionIconUrl(enemy.championName),
      allyLevel: ally.level,
      enemyLevel: enemy.level,
      levelDiff,
      allyItemGold,
      enemyItemGold,
      goldDiffItems,
      kdaDiff: Number(kdaDiff.toFixed(1)),
      status,
      gankSetupScore,
      notes: notesParts.join(' · '),
    };
  };

  const allyOverrides = new Map<LivePlayer, Role>();
  if (hasExplicitMyRole && myRoleOverride) {
    allyOverrides.set(me, myRoleOverride);
  }
  const allyRoles = resolveTeamRoles(allies, patchService, allyOverrides);
  const enemyRoles = resolveTeamRoles(enemies, patchService);

  for (const role of ROLES_ORDER) {
    const ally = allies.find((p) => allyRoles.get(p) === role);
    const enemy = enemies.find((p) => enemyRoles.get(p) === role);
    if (!ally || !enemy) continue;
    deltas.push(buildDelta(role, ally, enemy));
  }

  if (deltas.length === 0 && allies.length > 0 && enemies.length > 0) {
    const pairCount = Math.min(allies.length, enemies.length);
    for (let i = 0; i < pairCount; i++) {
      const assignedRole =
        hasExplicitMyRole && allies[i] === me
          ? myRoleOverride!
          : allyRoles.get(allies[i]) ?? inferLivePlayerRole(allies[i], patchService);
      deltas.push(buildDelta(assignedRole, allies[i], enemies[i]));
    }
  }

  return deltas;
}

function computeRemainingCombineCost(
  targetItemId: number,
  ownedCounts: Map<number, number>,
  patchService: PatchSyncService,
): number {
  const item = patchService.getItemById(targetItemId);
  if (!item) return 0;
  if ((ownedCounts.get(targetItemId) ?? 0) > 0) return 0;

  const workingOwned = new Map(ownedCounts);
  let discount = 0;

  const consumeSub = (subId: number): boolean => {
    const count = workingOwned.get(subId) ?? 0;
    const subItem = patchService.getItemById(subId);
    if (!subItem) return false;
    if (count > 0) {
      workingOwned.set(subId, count - 1);
      discount += subItem.goldTotal;
      return true;
    }
    for (const leafStr of subItem.from ?? []) {
      const leafId = Number.parseInt(leafStr, 10);
      if (Number.isFinite(leafId)) consumeSub(leafId);
    }
    return false;
  };

  for (const subStr of item.from ?? []) {
    const subId = Number.parseInt(subStr, 10);
    if (Number.isFinite(subId)) consumeSub(subId);
  }

  return Math.max(0, item.goldTotal - discount);
}

const RANGED_MARKSMAN_KEYS = new Set([
  'jhin', 'jinx', 'caitlyn', 'twitch', 'ashe', 'kaisa', 'vayne', 'xayah',
  'tristana', 'sivir', 'draven', 'aphelios', 'lucian', 'missfortune', 'ezreal',
  'smolder', 'zeri', 'kogmaw', 'varus', 'kalista', 'corki', 'kindred', 'graves',
  'akshan', 'quinn', 'senna',
]);
const MELEE_BOT_EXCEPTIONS = new Set(['yasuo', 'yone', 'nilah', 'irelia', 'mordekaiser']);

export function isRangedCritCarry(
  championName: string,
  myRole: Role,
  isCritBuild: boolean,
): boolean {
  const k = normKey(championName);
  if (MELEE_BOT_EXCEPTIONS.has(k)) return false;
  if (RANGED_MARKSMAN_KEYS.has(k)) return true;
  if (myRole === 'BOTTOM' && isCritBuild) return true;
  return false;
}

export function computeBuildRoute(
  liveData: LiveGameData,
  patchService: PatchSyncService,
  myRole: Role,
  threatAnalysis: ThreatAnalysis,
  opggBuild?: OpggChampionBuild | null,
  opts?: {
    opponentChampion?: string;
    opggMatchup?: OpggMatchupGuide | null;
    decisionNotesOut?: DecisionNote[];
  },
): BuildRouteStep[] {
  const me = findActivePlayer(liveData);
  const nonTrinketItems = getOwnedBuildItems(me, patchService);
  const mainSlotItems = getMainInventoryItems(me, patchService);
  const ownedIds = new Set(nonTrinketItems.map((i) => i.itemID));
  // Normalize transformed Tear items (3040 Seraph's -> 3003 Archangel's, 3042 Muramana -> 3004 Manamune, 3121 Fimbulwinter -> 3119 Winter's Approach)
  const TEAR_TRANSFORMED_TO_BASE: Record<number, number> = { 3040: 3003, 3042: 3004, 3121: 3119 };
  for (const [stackedIdStr, baseId] of Object.entries(TEAR_TRANSFORMED_TO_BASE)) {
    if (ownedIds.has(Number(stackedIdStr))) {
      ownedIds.add(baseId);
    }
  }
  const ownedCompletedIds = nonTrinketItems
    .map((i) => TEAR_TRANSFORMED_TO_BASE[i.itemID] ?? i.itemID)
    .filter((id) => {
      if (TRANSFORMED_FULL_ITEM_IDS.has(id)) return true;
      const p = patchService.getItemById(id);
      return Boolean(p && !p.isBoots && p.goldTotal >= 2000);
    });
  const ownedBootsItem = nonTrinketItems.find((i) => {
    const p = patchService.getItemById(i.itemID);
    return Boolean(p?.isBoots && p.goldTotal >= 900);
  });
  const hasUpgradedBoots = Boolean(ownedBootsItem);

  const plan = getOrderedChampionBuildPlan(
    {
      championName: me.championName,
      role: myRole,
      enemyHasHighHeal: threatAnalysis.needsAntiHeal,
      enemyHeavyCc: false,
      enemyHeavyAp: threatAnalysis.apThreatPct >= 52,
      enemyHeavyAd: threatAnalysis.adThreatPct >= 58,
      enemyHasShields: threatAnalysis.needsAntiShield,
      opggBuild,
      opggMatchup: opts?.opggMatchup,
      opponentChampion: opts?.opponentChampion,
      opponentArchetype: opts?.opponentChampion
        ? classifyLaneOpponentArchetype(opts.opponentChampion, patchService)
        : undefined,
      ownedItemIds: ownedCompletedIds,
    },
    patchService,
  );

  const tags = patchService.getChampionTags(me.championName);
  const isSupport = myRole === 'UTILITY';
  const ownedSupportQuestItem = isSupport
    ? nonTrinketItems.find((i) => SUPPORT_STARTER_IDS.has(i.itemID))
    : undefined;
  const adcExtraBootSlot = hasAdcExtraBootsSlot(me, myRole, patchService);
  const targetCoreCount = isSupport ? 4 : adcExtraBootSlot ? 6 : 5;
  const isAp = tags.damageProfile === 'AP';
  const isTank = tags.isTank;
  const isCritBuild =
    myRole === 'BOTTOM' ||
    Array.from(ownedIds).some((id) => CRIT_ITEM_IDS.has(id)) ||
    plan.coreRouteIds.slice(0, 3).some((id) => CRIT_ITEM_IDS.has(id));
  const isRangedAdc = isRangedCritCarry(me.championName, myRole, isCritBuild);
  const isSnowballing =
    me.scores.kills - me.scores.deaths >= 3 || (me.scores.kills >= 5 && me.scores.deaths <= 2);
  const isStruggling = me.scores.deaths >= 4 && me.scores.deaths >= me.scores.kills + 2;
  const decisionNotes = opts?.decisionNotesOut;

  // Steer route from mid-tier components the player ALREADY bought (e.g. Executioner's 3123, Sheen 3057, Hexdrinker 3155)
  const steeredFromComponents: number[] = [];
  const dynamicTagById = new Map<number, string>();
  if (ownedIds.has(3123)) {
    const targetAntiHeal =
      isCritBuild && !hasMutualExclusivityConflict(3033, ownedCompletedIds, patchService) ? 3033 : 6609;
    steeredFromComponents.push(targetAntiHeal);
    dynamicTagById.set(targetAntiHeal, targetAntiHeal === 3033 ? '🩸 ANTI-CURA + PEN' : '🩸 ANTI-CURA');
  }
  if (ownedIds.has(3035) && !ownedIds.has(3123)) {
    const lwUpgrade = threatAnalysis.needsAntiHeal && isCritBuild ? 3033 : 3036;
    steeredFromComponents.push(lwUpgrade);
    if (lwUpgrade === 3033) dynamicTagById.set(3033, '🩸 ANTI-CURA + PEN');
  }
  if (ownedIds.has(3155) && !hasMutualExclusivityConflict(3156, ownedCompletedIds, patchService)) {
    steeredFromComponents.push(3156);
    dynamicTagById.set(3156, '🛡️ ANTI-AP');
  }
  if (ownedIds.has(3916)) {
    steeredFromComponents.push(3165);
    dynamicTagById.set(3165, '🩸 ANTI-CURA');
  }
  if (ownedIds.has(3076)) {
    steeredFromComponents.push(3075);
    dynamicTagById.set(3075, '🩸 ANTI-CURA');
  }
  if (
    ownedIds.has(3057) &&
    !ownedCompletedIds.some((id) => isSpellbladeItem(id, patchService)) &&
    !plan.coreRouteIds.some((id) => isSpellbladeItem(id, patchService))
  ) {
    steeredFromComponents.push(isAp ? 3100 : isTank ? 6662 : isCritBuild ? 3508 : 3078);
  }

  // Preserve completed items & component-steered upgrades, strictly respecting all owned items for exclusivity!
  const plannedCorePool = deduplicateExclusiveItemList(
    [...ownedCompletedIds, ...steeredFromComponents, ...plan.coreRouteIds, ...plan.situationalIds],
    ownedIds,
    patchService,
  ).filter((id) => {
    if (SUPPORT_STARTER_IDS.has(id)) return false;
    if (!isSupport && SUPPORT_ONLY_IDS.has(id)) return false;
    if (!patchService.isValidItemId(id)) return false;
    const item = patchService.getItemById(id);
    // Never let cheap components (e.g. 3070 Tear 400g) enter main Legendary core slots!
    if (!item || item.isBoots || item.goldTotal < 2000) return false;
    if (id === SERPENTS_FANG_ID && !threatAnalysis.needsAntiShield && !ownedIds.has(SERPENTS_FANG_ID)) {
      return false;
    }
    return true;
  });

  const compReasonById = new Map<number, string>();

  const topAdNames = threatAnalysis.enemies
    .filter((e) => e.damageProfile === 'AD')
    .slice(0, 2)
    .map((e) => e.championName)
    .join(', ');
  const topApNames = threatAnalysis.enemies
    .filter((e) => e.damageProfile === 'AP')
    .slice(0, 2)
    .map((e) => e.championName)
    .join(', ');
  const tankNames = threatAnalysis.enemies
    .filter((e) => e.isTank)
    .slice(0, 2)
    .map((e) => e.championName)
    .join(', ');

  const antiHealWhy = threatAnalysis.antiHealReason || 'Alta curación en el equipo rival.';
  const antiShieldWhy = threatAnalysis.antiShieldReason || 'Escudos fuertes en el equipo rival.';
  const antiAdWhy = topAdNames
    ? `${threatAnalysis.adThreatPct}% daño físico rival (${topAdNames}).`
    : `${threatAnalysis.adThreatPct}% daño físico en el equipo rival.`;
  const antiApWhy = topApNames
    ? `${threatAnalysis.apThreatPct}% daño mágico rival (${topApNames}).`
    : `${threatAnalysis.apThreatPct}% daño mágico en el equipo rival.`;
  const antiArmorWhy = tankNames
    ? `Rivales acumulando Armadura (${tankNames}).`
    : '2 o más rivales acumulando Armadura.';
  const antiMrWhy = tankNames
    ? `Rivales acumulando Resist. Mágica (${tankNames}).`
    : '2 o más rivales acumulando Resist. Mágica.';

  if (threatAnalysis.needsAntiShield && plannedCorePool.includes(SERPENTS_FANG_ID)) {
    dynamicTagById.set(SERPENTS_FANG_ID, '🛡️ ANTI-ESCUDOS');
    compReasonById.set(SERPENTS_FANG_ID, antiShieldWhy);
  }
  const injectReactiveItem = (
    itemId: number,
    tagLabel: string,
    reason: string,
    preferSlot: number,
    opts?: { allowFamilySwap?: boolean },
  ) => {
    const existingIdx = plannedCorePool.indexOf(itemId);
    if (existingIdx !== -1 && existingIdx < targetCoreCount) {
      dynamicTagById.set(itemId, tagLabel);
      compReasonById.set(itemId, reason);
      return;
    }
    if (existingIdx >= targetCoreCount) {
      plannedCorePool.splice(existingIdx, 1);
    }
    // never conflict with items the player ALREADY owns in inventory
    if (hasMutualExclusivityConflict(itemId, ownedIds, patchService, { allowMultipleTearInPlan: true })) return;

    // Check if an UNOWNED planned item belongs to the same exclusive family (e.g. swapping Lord Dominik 3036 -> Mortal Reminder 3033!)
    const familyConflictIdx = plannedCorePool.findIndex(
      (exId) => !ownedIds.has(exId) && areItemsInSameExclusiveFamily(itemId, exId, patchService),
    );
    if (familyConflictIdx !== -1) {
      if (opts?.allowFamilySwap) {
        plannedCorePool[familyConflictIdx] = itemId;
        dynamicTagById.set(itemId, tagLabel);
        compReasonById.set(itemId, reason);
      }
      return;
    }

    const existingWithoutSlot = plannedCorePool.slice(0, targetCoreCount).filter((_, idx) => idx !== preferSlot);
    if (hasMutualExclusivityConflict(itemId, existingWithoutSlot, patchService, { allowMultipleTearInPlan: true })) {
      return;
    }
    // Never overwrite an item the player already owns!
    const targetIdx = plannedCorePool.findIndex((id, idx) => idx >= preferSlot && idx < targetCoreCount && !ownedIds.has(id));
    if (targetIdx !== -1) {
      plannedCorePool[targetIdx] = itemId;
    } else if (plannedCorePool.length < targetCoreCount) {
      plannedCorePool.push(itemId);
    }
    dynamicTagById.set(itemId, tagLabel);
    compReasonById.set(itemId, reason);
  };

  // Truly dynamic threat-reactive adaptation on the actual visible core slots
  const topFive = () => plannedCorePool.slice(0, targetCoreCount);
const AD_SUPPORT_CHAMP_KEYS = new Set([
  'pyke', 'senna', 'pantheon', 'ashe', 'poppy', 'camille', 'kalista', 'caitlyn', 'missfortune',
]);

  if (threatAnalysis.needsAntiHeal && !topFive().some((id) => patchService.getItemById(id)?.isAntiHeal)) {
    let antiHealId: number;
    let tag = '🩸 ANTI-CURA';
    let allowFamilySwap = false;
    const champKey = normKey(me.championName);
    const isApOrEnchanterSupport = isSupport && !isTank && !AD_SUPPORT_CHAMP_KEYS.has(champKey);
    if (isTank) {
      antiHealId = 3075;
    } else if (isAp || isApOrEnchanterSupport) {
      // AP Mages + Enchanter/AP Supports (Seraphine, Lulu, Soraka, Nami, Lux, Brand, Zyra, Karma, Milio...) -> Morellonomicon!
      antiHealId = 3165;
    } else if (isCritBuild && !hasMutualExclusivityConflict(3033, ownedIds, patchService)) {
      // Crit users (including Gangplank TOP, Yasuo/Yone MID, ADCs): swap Lord Dominik -> Mortal Reminder in-place!
      antiHealId = 3033;
      tag = '🩸 ANTI-CURA + PEN';
      allowFamilySwap = true;
    } else {
      antiHealId = 6609;
    }
    injectReactiveItem(antiHealId, tag, antiHealWhy, 2, { allowFamilySwap });
  }
  if (!isSupport && threatAnalysis.apThreatPct >= 56 && !topFive().some((id) => patchService.getItemById(id)?.isMagicResist)) {
    const mrId = isTank ? 4401 : isAp ? 3102 : hasMutualExclusivityConflict(3156, ownedIds, patchService) ? 3139 : 3156;
    const mrSlot = isRangedAdc && isSnowballing ? (adcExtraBootSlot ? 4 : 3) : 2;
    injectReactiveItem(mrId, '🛡️ ANTI-AP', antiApWhy, mrSlot);
    decisionNotes?.push({
      kind: 'BUILD',
      title: `Anti-AP (${patchService.getItemById(mrId)?.name ?? mrId})`,
      detail:
        isRangedAdc && isSnowballing
          ? `${me.championName} va ${me.scores.kills}/${me.scores.deaths} (snowball): se protegen los 3 ítems core y se mueve defensa AP a slot ${mrSlot + 1}.`
          : `Amenaza mágica rival en ${threatAnalysis.apThreatPct}%: ${antiApWhy}`,
      metrics: { itemId: mrId, apThreatPct: threatAnalysis.apThreatPct, slot: mrSlot + 1, isSnowballing },
    });
  }
  if (!isSupport && threatAnalysis.adThreatPct >= 62 && !topFive().some((id) => patchService.getItemById(id)?.isArmor)) {
    let armorId: number;
    let armorSlot: number;
    if (isTank) {
      armorId = 3075;
      armorSlot = 2;
    } else if (isAp) {
      armorId = 3157;
      armorSlot = isSnowballing ? 3 : 2;
    } else if (isRangedAdc) {
      // NEVER inject Death's Dance (6333) on ranged crit carries (nerfed to 10% dmg delay & 0% crit!)
      const shieldbowOk =
        !isSnowballing &&
        !ownedIds.has(3156) &&
        patchService.isValidItemId(6673) &&
        !hasMutualExclusivityConflict(6673, ownedIds, patchService);
      armorId = shieldbowOk ? 6673 : 3026;
      armorSlot = isStruggling ? 2 : adcExtraBootSlot && isSnowballing ? 4 : 3;
      decisionNotes?.push({
        kind: 'BUILD',
        title: `Protección ADC (${patchService.getItemById(armorId)?.name ?? armorId})`,
        detail: isSnowballing
          ? `${me.championName} (ADC Crítico) va ${me.scores.kills}/${me.scores.deaths} (snowball): se protegen los 3 ítems core; ${patchService.getItemById(armorId)?.name ?? armorId} (${armorId}) va en slot ${armorSlot + 1} en vez de Danza de la Muerte (6333, nerf 10% en rango y 0% crítico).`
          : `${me.championName} (ADC Crítico) ante ${threatAnalysis.adThreatPct}% AD rival: usa ${patchService.getItemById(armorId)?.name ?? armorId} (${armorId}) en slot ${armorSlot + 1} en vez de Danza de la Muerte (6333).`,
        metrics: {
          itemId: armorId,
          adThreatPct: threatAnalysis.adThreatPct,
          slot: armorSlot + 1,
          kills: me.scores.kills,
          deaths: me.scores.deaths,
          isSnowballing,
          isRangedAdc: true,
        },
      });
    } else {
      armorId = 6333;
      armorSlot = isSnowballing ? 3 : 2;
      decisionNotes?.push({
        kind: 'BUILD',
        title: `Anti-AD Melee (${patchService.getItemById(armorId)?.name ?? armorId})`,
        detail: `Amenaza física rival en ${threatAnalysis.adThreatPct}%: Danza de la Muerte (${armorId}) en slot ${armorSlot + 1} para campeón cuerpo a cuerpo.`,
        metrics: { itemId: armorId, adThreatPct: threatAnalysis.adThreatPct, slot: armorSlot + 1, isSnowballing },
      });
    }
    injectReactiveItem(armorId, '🛡️ ANTI-AD', antiAdWhy, armorSlot);
  }
  if (
    !isSupport &&
    !isTank &&
    threatAnalysis.needsArmorPen &&
    !isAp &&
    !topFive().some((id) => patchService.getItemById(id)?.isArmorPen)
  ) {
    const penId = isCritBuild ? 3036 : 3071;
    injectReactiveItem(penId, '🗡️ ANTI-TANQUE', antiArmorWhy, 3);
  }
  if (!isSupport && !isTank && threatAnalysis.needsMagicPen && isAp && !topFive().some((id) => patchService.getItemById(id)?.isMagicPen)) {
    injectReactiveItem(3135, '🔮 PEN. MÁGICA', antiMrWhy, 3);
  }

  // Also tag core items already in the build when they directly counter this match's composition
  for (const id of plannedCorePool) {
    if (dynamicTagById.has(id)) continue;
    const item = patchService.getItemById(id);
    if (!item) continue;
    let tag: string | null = null;
    let reason = '';
    if (threatAnalysis.needsAntiHeal && item.isAntiHeal) {
      tag = '🩸 ANTI-CURA';
      reason = antiHealWhy;
    } else if (!isSupport && threatAnalysis.needsArmorPen && !isAp && item.isArmorPen) {
      tag = '🗡️ ANTI-TANQUE';
      reason = antiArmorWhy;
    } else if (!isSupport && threatAnalysis.needsMagicPen && isAp && item.isMagicPen) {
      tag = '🔮 PEN. MÁGICA';
      reason = antiMrWhy;
    } else if (!isSupport && threatAnalysis.apThreatPct >= 52 && item.isMagicResist) {
      tag = '🛡️ ANTI-AP';
      reason = antiApWhy;
    } else if (!isSupport && threatAnalysis.adThreatPct >= 58 && item.isArmor) {
      tag = '🛡️ ANTI-AD';
      reason = antiAdWhy;
    }
    if (tag) {
      dynamicTagById.set(id, tag);
      compReasonById.set(id, reason);
      decisionNotes?.push({
        kind: 'BUILD',
        title: `${tag} (${item.name})`,
        detail: reason,
        metrics: { itemId: id },
      });
    }
  }

  let dedupedCore = deduplicateExclusiveItemList(plannedCorePool, [], patchService);
  if (adcExtraBootSlot && dedupedCore.length < 6) {
    const adcExtraCandidates = [3031, 6676, 3036, 3094, 3072, 3026, 6673, 3046];
    for (const extraId of adcExtraCandidates) {
      if (dedupedCore.length >= 6) break;
      if (dedupedCore.includes(extraId)) continue;
      if (!patchService.isValidItemId(extraId)) continue;
      if (hasMutualExclusivityConflict(extraId, dedupedCore, patchService, { allowMultipleTearInPlan: true })) continue;
      dedupedCore.push(extraId);
    }
  }
  const finalCore = dedupedCore.slice(0, targetCoreCount);

  const rawSteps: Array<{
    label: string;
    itemId: number;
    customOwned?: boolean;
    dynamicTag?: string;
    compReason?: string;
    statusNote?: string;
    isQuestEvolution?: boolean;
    skipAsCurrentTarget?: boolean;
    forceCurrentTarget?: boolean;
  }> = [];
  if (plan.starterIds[0]) {
    rawSteps.push({
      label: 'Inicio',
      itemId: plan.starterIds[0],
      customOwned:
        ownedIds.has(plan.starterIds[0]) ||
        Boolean(ownedSupportQuestItem) ||
        getOwnedBuildItems(me, patchService).some((i) => !i.consumable && !CONSUMABLE_OR_TRINKET_IDS.has(i.itemID)) ||
        liveData.gameData.gameTime > 150,
    });
  }
  const effectiveBootsId = ownedBootsItem?.itemID ?? plan.bootsId;
  const bootsDynamicTag =
    !hasUpgradedBoots && effectiveBootsId === 3111 && threatAnalysis.apThreatPct >= 54
      ? '🛡️ ANTI-AP'
      : !hasUpgradedBoots && effectiveBootsId === 3047 && threatAnalysis.adThreatPct >= 62
        ? '🛡️ ANTI-AD'
        : undefined;
  if (bootsDynamicTag) {
    compReasonById.set(effectiveBootsId, bootsDynamicTag === '🛡️ ANTI-AP' ? antiApWhy : antiAdWhy);
  }

  if (isSupport) {
    const isBehindOrDying = me.scores.deaths >= 3 && me.scores.deaths > me.scores.kills;
    const evo = recommendSupportQuestEvolution(
      {
        championName: me.championName,
        enemyBurstThreat: isEnemyBurstHighForSupport(threatAnalysis, me),
        isBehindOrDying,
        existingItemIds: [...ownedIds, ...finalCore],
      },
      patchService,
    );

    if (ownedSupportQuestItem && SUPPORT_FINAL_EVOLUTION_IDS.has(ownedSupportQuestItem.itemID)) {
      // State D: Already evolved (3869..3877)
      rawSteps.push({
        label: 'Soporte',
        itemId: ownedSupportQuestItem.itemID,
        customOwned: true,
        isQuestEvolution: true,
        dynamicTag: '✨ EVOLUCIONADO',
      });
    } else if (ownedSupportQuestItem?.itemID === 3867) {
      // State C: Bounty of Worlds ready to evolve RIGHT NOW for free!
      rawSteps.push({
        label: 'Soporte',
        itemId: evo.primaryId,
        customOwned: false,
        isQuestEvolution: true,
        forceCurrentTarget: true,
        statusNote: '⚡ ¡ELIGE YA (GRATIS)!',
        dynamicTag: '🎯 EVOLUCIÓN LISTA',
      });
    } else if (ownedSupportQuestItem?.itemID === 3865 || ownedSupportQuestItem?.itemID === 3866) {
      // State B: Charging quest — show target evolution without stealing ARMANDO or shop gold!
      rawSteps.push({
        label: 'Soporte',
        itemId: evo.primaryId,
        customOwned: false,
        isQuestEvolution: true,
        skipAsCurrentTarget: true,
        statusNote: ownedSupportQuestItem.itemID === 3866 ? '⏳ Evoluciona de Brújula' : '⏳ Evoluciona de Mapamundi',
        dynamicTag: '🎯 ELIGE AL 800G',
      });
    } else {
      // State A: Level 1, no Support Quest item yet
      rawSteps.push({
        label: 'Soporte',
        itemId: evo.primaryId,
        customOwned: false,
        isQuestEvolution: true,
        skipAsCurrentTarget: true,
        statusNote: 'Evolución de Mapamundi',
        dynamicTag: '🎯 META EVOLUCIÓN',
      });
    }
    if (effectiveBootsId) {
      rawSteps.push({
        label: 'Botas',
        itemId: effectiveBootsId,
        customOwned: hasUpgradedBoots,
        dynamicTag: bootsDynamicTag,
      });
    }
    if (finalCore[0]) {
      rawSteps.push({ label: '1.º Core', itemId: finalCore[0], dynamicTag: dynamicTagById.get(finalCore[0]) });
    }
    if (finalCore[1]) {
      rawSteps.push({ label: '2.º Core', itemId: finalCore[1], dynamicTag: dynamicTagById.get(finalCore[1]) });
    }
    if (finalCore[2]) {
      rawSteps.push({ label: '3.º Core', itemId: finalCore[2], dynamicTag: dynamicTagById.get(finalCore[2]) });
    }
    if (finalCore[3]) {
      rawSteps.push({
        label: dynamicTagById.get(finalCore[3]) ? '4.º Situac.' : '4.º Late',
        itemId: finalCore[3],
        dynamicTag: dynamicTagById.get(finalCore[3]),
      });
    }
  } else {
    if (finalCore[0]) {
      rawSteps.push({ label: '1.º Core', itemId: finalCore[0], dynamicTag: dynamicTagById.get(finalCore[0]) });
    }
    if (effectiveBootsId) {
      rawSteps.push({
        label: 'Botas',
        itemId: effectiveBootsId,
        customOwned: hasUpgradedBoots,
        dynamicTag: bootsDynamicTag,
      });
    }
    if (finalCore[1]) {
      rawSteps.push({ label: '2.º Core', itemId: finalCore[1], dynamicTag: dynamicTagById.get(finalCore[1]) });
    }
    if (finalCore[2]) {
      rawSteps.push({ label: '3.º Core', itemId: finalCore[2], dynamicTag: dynamicTagById.get(finalCore[2]) });
    }
    if (finalCore[3]) {
      rawSteps.push({
        label: dynamicTagById.get(finalCore[3]) ? '4.º Situac.' : '4.º Core',
        itemId: finalCore[3],
        dynamicTag: dynamicTagById.get(finalCore[3]),
      });
    }
    if (finalCore[4]) {
      rawSteps.push({
        label: dynamicTagById.get(finalCore[4]) ? '5.º Situac.' : '5.º Late',
        itemId: finalCore[4],
        dynamicTag: dynamicTagById.get(finalCore[4]),
      });
    }
    if (adcExtraBootSlot && finalCore[5]) {
      rawSteps.push({
        label: '6.º Extra',
        itemId: finalCore[5],
        dynamicTag: dynamicTagById.get(finalCore[5]) ?? '⚡ 7.º SLOT',
      });
    }
  }

  let markedTarget = false;
  const steps: BuildRouteStep[] = [];

  for (const st of rawSteps) {
    const item = patchService.getItemById(st.itemId);
    if (!item) continue;
    const owned = st.customOwned ?? ownedIds.has(item.id);
    const isCurrentTarget = Boolean(
      st.forceCurrentTarget || (!owned && !st.skipAsCurrentTarget && !markedTarget),
    );
    if (isCurrentTarget && !st.forceCurrentTarget) markedTarget = true;

    steps.push({
      stepLabel: st.label,
      itemId: item.id,
      name: item.name,
      goldTotal: item.goldTotal,
      iconUrl: item.iconUrl,
      owned,
      isCurrentTarget,
      ...(st.dynamicTag ? { dynamicTag: st.dynamicTag } : {}),
      ...(compReasonById.has(item.id) ? { isCompAdapted: true, compReason: compReasonById.get(item.id) } : {}),
      ...(st.statusNote ? { statusNote: st.statusNote } : {}),
      ...(st.isQuestEvolution ? { isQuestEvolution: true } : {}),
    });
  }

  return steps;
}

export function computeCandidateItems(
  liveData: LiveGameData,
  patchService: PatchSyncService,
  myRole: Role,
  threatAnalysis: ThreatAnalysis,
  precomputedRoute?: BuildRouteStep[],
  opggBuild?: OpggChampionBuild | null,
): CandidateItem[] {
  const me = findActivePlayer(liveData);
  const myTags = patchService.getChampionTags(me.championName);
  const currentGold = Math.floor(liveData.activePlayer.currentGold);
  const mainSlots = getMainInventoryItems(me, patchService);
  // Real equipment = build items only (no quest/trinket slots, no potions/wards/consumables)
  const realEquipment = getOwnedBuildItems(me, patchService).filter(
    (i) => !i.consumable && !CONSUMABLE_OR_TRINKET_IDS.has(i.itemID),
  );
  const nonTrinket = getOwnedBuildItems(me, patchService);
  const ownedIds = new Set(nonTrinket.map((i) => i.itemID));
  const ownedCounts = new Map<number, number>();
  for (const i of nonTrinket) {
    ownedCounts.set(i.itemID, (ownedCounts.get(i.itemID) ?? 0) + Math.max(1, i.count));
  }
  // Normalize transformed Tear items so owning Seraph's (3040) / Muramana (3042) / Fimbulwinter (3121) satisfies base item & Tear!
  const TEAR_TRANSFORMED_TO_BASE_CAND: Record<number, number> = { 3040: 3003, 3042: 3004, 3121: 3119 };
  for (const [stackedStr, baseId] of Object.entries(TEAR_TRANSFORMED_TO_BASE_CAND)) {
    const stackedId = Number(stackedStr);
    if (ownedIds.has(stackedId)) {
      ownedIds.add(baseId);
      ownedCounts.set(baseId, Math.max(1, ownedCounts.get(baseId) ?? 0));
    }
  }
  const ownsAnyTearOrEvolution = [3070, 3003, 3040, 3004, 3042, 3119, 3121].some((id) => ownedIds.has(id));

  const isSupport = myRole === 'UTILITY';
  const isApUser = myTags.damageProfile === 'AP';
  const isTankUser = myTags.isTank;
  const isCritUser =
    myRole === 'BOTTOM' || nonTrinket.some((i) => CRIT_ITEM_IDS.has(i.itemID));
  const hasAnyBoots = nonTrinket.some((i) => i.itemID === 1001 || patchService.getItemById(i.itemID)?.isBoots);
  const hasAntiHeal = nonTrinket.some((i) => patchService.getItemById(i.itemID)?.isAntiHeal);

  // Full Build mode (6 completed slots excluding trinket): suggest ONLY the matching 500g Elixir!
  if (isPlayerFullBuild(me, patchService)) {
    const hasHealthItems = nonTrinket.filter((i) => {
      const p = patchService.getItemById(i.itemID);
      return Boolean(p && (p.stats.FlatHPPoolMod ?? 0) >= 200);
    }).length >= 2;
    const elixirId = isApUser
      ? 2139 // Elixir de Brujería
      : isTankUser || isSupport || (!isCritUser && hasHealthItems)
        ? 2138 // Elixir de Hierro
        : 2140; // Elixir de Furia
    const elixir = patchService.getItemById(elixirId);
    if (!elixir) return [];
    return [
      {
        itemId: elixir.id,
        name: elixir.name,
        goldTotal: elixir.goldTotal,
        remainingCost: elixir.goldTotal,
        canAffordNow: currentGold >= elixir.goldTotal,
        isComponent: false,
        reasonTag: 'Full Build · Elixir (500g)',
        plaintext: elixir.plaintext || elixir.name,
        iconUrl: elixir.iconUrl,
      },
    ];
  }

  const route = precomputedRoute ?? computeBuildRoute(liveData, patchService, myRole, threatAnalysis);
  const results: Array<CandidateItem & { priorityScore: number }> = [];
  const addedIds = new Set<number>();

  const pushCandidate = (
    itemId: number,
    reasonTag: string,
    priorityScore: number,
    opts?: { isComponent?: boolean; buildsIntoName?: string; allowDuplicateCheckBypass?: boolean },
  ) => {
    if (addedIds.has(itemId)) return;
    if (!opts?.allowDuplicateCheckBypass && ownedIds.has(itemId)) return;
    // Never suggest buying Tear of the Goddess (3070) again if player already holds 3070, or already upgraded/stacked Tear (unless specifically building a 2nd unowned Tear legendary)
    if (itemId === 3070) {
      if (ownedIds.has(3070)) return;
      if (ownsAnyTearOrEvolution && !opts?.buildsIntoName) return;
    }
    if (!isSupport && SUPPORT_ONLY_IDS.has(itemId)) return;
    if (!patchService.isValidItemId(itemId)) return;
    // Strictly enforce LoL shop mutual exclusivity (e.g., never suggest LDR/Mortal/Last Whisper if Black Cleaver owned, or Maw if Sterak owned!)
    if (hasMutualExclusivityConflict(itemId, ownedIds, patchService)) return;

    const item = patchService.getItemById(itemId);
    if (!item) return;

    const remainingCost = computeRemainingCombineCost(itemId, ownedCounts, patchService);
    const effectiveCost = remainingCost > 0 ? remainingCost : item.goldTotal;
    const canAffordNow = currentGold >= effectiveCost;

    addedIds.add(itemId);
    results.push({
      itemId: item.id,
      name: item.name,
      goldTotal: item.goldTotal,
      remainingCost: effectiveCost,
      canAffordNow,
      isComponent: opts?.isComponent,
      buildsIntoName: opts?.buildsIntoName,
      reasonTag,
      plaintext: item.plaintext || item.name,
      iconUrl: item.iconUrl,
      priorityScore: priorityScore + (canAffordNow ? 35 : 0),
    });
  };

  // 1. Level-1 Fountain Start (500g empty inventory): suggest exact Starter + Health Potion!
  if (realEquipment.length === 0 && liveData.gameData.gameTime < 150) {
    const plan = getOrderedChampionBuildPlan(
      {
        championName: me.championName,
        role: myRole,
        enemyHasHighHeal: threatAnalysis.needsAntiHeal,
        enemyHeavyCc: false,
        enemyHeavyAp: threatAnalysis.apThreatPct >= 52,
        enemyHeavyAd: threatAnalysis.adThreatPct >= 58,
        enemyHasShields: threatAnalysis.needsAntiShield,
        opggBuild,
      },
      patchService,
    );
    if (plan.starterIds[0]) {
      pushCandidate(plan.starterIds[0], 'Compra Inicial (Nivel 1)', 140, { allowDuplicateCheckBypass: true });
    }
    if (!ownedIds.has(2003)) {
      pushCandidate(2003, 'Consumible Inicial (50g)', 105, { isComponent: true, allowDuplicateCheckBypass: true });
    }
  }

  // 1b. Support Quest Evolution Ready (3867 Bounty of Worlds -> Free 0g pick!) or Missed World Atlas (3865)
  if (isSupport) {
    if (ownedIds.has(3867)) {
      const evo = recommendSupportQuestEvolution(
        {
          championName: me.championName,
          enemyBurstThreat: isEnemyBurstHighForSupport(threatAnalysis, me),
          isBehindOrDying: me.scores.deaths >= 3 && me.scores.deaths > me.scores.kills,
          existingItemIds: ownedIds,
        },
        patchService,
      );
      const evoItem = patchService.getItemById(evo.primaryId);
      if (evoItem && !addedIds.has(evoItem.id)) {
        addedIds.add(evoItem.id);
        results.push({
          itemId: evoItem.id,
          name: evoItem.name,
          goldTotal: 0,
          remainingCost: 0,
          canAffordNow: true,
          isComponent: false,
          reasonTag: '⚡ ¡Elige Evolución Gratis (0g)!',
          plaintext: evo.primaryReason,
          iconUrl: evoItem.iconUrl,
          priorityScore: 150 + 35,
        });
      }
    } else if (
      !nonTrinket.some((i) => SUPPORT_STARTER_IDS.has(i.itemID)) &&
      mainSlots.length < 6 &&
      liveData.gameData.gameTime >= 150
    ) {
      pushCandidate(3865, 'Compra Obligatoria Soporte (400g)', 110, { allowDuplicateCheckBypass: true });
    }
  }

  // 2. Urgent Cheap 800g Anti-Heal Component if enemy healing is out of control
  if (threatAnalysis.needsAntiHeal && !hasAntiHeal && liveData.gameData.gameTime >= 120) {
    const isAdSup = isSupport && new Set(['pyke', 'senna', 'pantheon', 'ashe', 'poppy', 'camille']).has(normKey(me.championName));
    const isApOrEnchanterSupport = isSupport && !isTankUser && !isAdSup;
    const cheapAntiHealId = isApUser || isApOrEnchanterSupport ? 3916 : isTankUser ? 3076 : 3123;
    pushCandidate(cheapAntiHealId, 'Cortacuras Urgente (800g)', 96, { isComponent: true });
  }

  // 3. Current Target Item in Build Route + its Affordable Recipe Components (300g - 1300g)!
  const unownedSteps = route.filter((s) => !s.owned && s.stepLabel !== 'Inicio' && !s.isQuestEvolution);
  const currentStep = unownedSteps[0];
  const nextStep = unownedSteps[1];

  let cheapestMissingDirectComponentGap = Number.POSITIVE_INFINITY;
  if (currentStep) {
    const targetItem = patchService.getItemById(currentStep.itemId);
    const targetRemaining = computeRemainingCombineCost(currentStep.itemId, ownedCounts, patchService);

    if (targetItem) {
      if (currentGold >= targetRemaining) {
        // Player can finish the full core item/boots right now!
        pushCandidate(currentStep.itemId, `Completar ${currentStep.stepLabel}`, 115);
      } else {
        // Decompose into recipe components so even with 300g - 1200g the player gets exact component advice!
        const tempOwned = new Map(ownedCounts);
        for (const subStr of targetItem.from ?? []) {
          const subId = Number.parseInt(subStr, 10);
          if (!Number.isFinite(subId)) continue;
          const haveCount = tempOwned.get(subId) ?? 0;
          if (haveCount > 0) {
            tempOwned.set(subId, haveCount - 1);
            continue;
          }

          const subItem = patchService.getItemById(subId);
          if (!subItem) continue;
          const subRem = computeRemainingCombineCost(subId, ownedCounts, patchService);

          if (currentGold >= subRem) {
            pushCandidate(subId, `Componente → ${targetItem.name}`, 94, {
              isComponent: true,
              buildsIntoName: targetItem.name,
              allowDuplicateCheckBypass: true,
            });
          } else {
            const gap = subRem - currentGold;
            if (gap < cheapestMissingDirectComponentGap) cheapestMissingDirectComponentGap = gap;
            // Check leaf 300g-400g components (Long Sword 350g, Ruby Crystal 400g, Amp Tome 400g, Cloth 300g)
            for (const leafStr of subItem.from ?? []) {
              const leafId = Number.parseInt(leafStr, 10);
              if (Number.isFinite(leafId)) {
                pushCandidate(leafId, `Pieza base → ${targetItem.name}`, 88, {
                  isComponent: true,
                  buildsIntoName: targetItem.name,
                  allowDuplicateCheckBypass: true,
                });
              }
            }
            // Still include the mid-tier component so player sees how close they are (ahead of full unaffordable core!)
            pushCandidate(subId, `Siguiente pieza → ${targetItem.name}`, 82, {
              isComponent: true,
              buildsIntoName: targetItem.name,
              allowDuplicateCheckBypass: true,
            });
          }
        }

        // Also include the full target item in the list as reference
        pushCandidate(currentStep.itemId, `Objetivo ${currentStep.stepLabel}`, 76);
      }
    }
  }

  // 4. Tier-1 Boots (300g) if player still has zero boots after first back
  if (!hasAnyBoots && liveData.gameData.gameTime >= 90) {
    pushCandidate(1001, 'Movilidad Base (300g)', 86, { isComponent: true });
  }

  // 5. Threat-Reactive Cheap Defensive Components (only if slots/route remain, without derailing winning carries!)
  const hasCompletedCore = nonTrinket.some((i) => {
    const p = patchService.getItemById(i.itemID);
    return Boolean(p && !p.isBoots && p.goldTotal >= 2100);
  });
  const hasFedApEnemy = threatAnalysis.enemies.some(
    (e) => (e.damageProfile === 'AP' || e.damageProfile === 'HYBRID') && (e.kills >= 3 || e.level >= me.level + 2),
  );
  const hasFedAdEnemy = threatAnalysis.enemies.some(
    (e) => e.damageProfile === 'AD' && (e.kills >= 3 || e.level >= me.level + 2),
  );
  const isBehindOrDying = me.scores.deaths >= 3 && me.scores.deaths > me.scores.kills;
  const isDamageCarry = isCritUser || isApUser;
  const unownedStepIds = unownedSteps.map((s) => s.itemId);

  if (unownedSteps.length > 0 && mainSlots.length < 6) {
    if (
      threatAnalysis.apThreatPct >= 52 &&
      !isSupport &&
      (hasCompletedCore || liveData.gameData.gameTime >= 600 || hasFedApEnemy)
    ) {
      const wantsHexdrinker =
        unownedStepIds.includes(3156) ||
        (hasFedApEnemy && threatAnalysis.apThreatPct >= 56 && isBehindOrDying);
      if (!isApUser && !isTankUser && wantsHexdrinker) {
        pushCandidate(3155, 'Escudo Anti-AP (1300g)', 75, { isComponent: true });
      }
      const mrBuildsIntoRoute = isSubcomponentOfAny(1033, unownedStepIds, patchService);
      const shouldOfferMrMantle =
        mrBuildsIntoRoute ||
        isTankUser ||
        (!isDamageCarry && isBehindOrDying) ||
        (isDamageCarry && isBehindOrDying && currentGold < 500);
      if (
        currentGold < 800 &&
        shouldOfferMrMantle &&
        (mrBuildsIntoRoute || cheapestMissingDirectComponentGap > 200)
      ) {
        pushCandidate(1033, 'Defensa Barata vs AP (400g)', 62, { isComponent: true });
      }
    } else if (
      threatAnalysis.adThreatPct >= 62 &&
      currentGold < 800 &&
      !isSupport &&
      (hasCompletedCore || liveData.gameData.gameTime >= 600 || hasFedAdEnemy)
    ) {
      const armorBuildsIntoRoute = isSubcomponentOfAny(1029, unownedStepIds, patchService);
      const shouldOfferCloth =
        armorBuildsIntoRoute ||
        isTankUser ||
        (!isDamageCarry && isBehindOrDying) ||
        (isDamageCarry && isBehindOrDying && currentGold < 500);
      if (shouldOfferCloth && (armorBuildsIntoRoute || cheapestMissingDirectComponentGap > 200)) {
        pushCandidate(1029, 'Defensa Barata vs AD (300g)', 62, { isComponent: true });
      }
    }
  }

  // 6. Next step in route + situational items
  if (nextStep) {
    pushCandidate(nextStep.itemId, `Ruta ${nextStep.stepLabel}`, 68);
  }
  for (const step of unownedSteps.slice(2)) {
    pushCandidate(step.itemId, `Ruta ${step.stepLabel}`, 55);
  }

  results.sort((a, b) => b.priorityScore - a.priorityScore || a.remainingCost - b.remainingCost);

  return results.slice(0, 8).map(({ priorityScore: _p, ...item }) => item);
}

export function computeTowerState(liveData: LiveGameData): TowerStateSummary {
  const me = findActivePlayer(liveData);
  const myTeam = me?.team ?? 'ORDER';
  const gameTimeSec = Math.max(1, Math.floor(liveData.gameData.gameTime));

  const byLane: TowerStateSummary['byLane'] = {
    TOP: { allyT1Alive: true, enemyT1Alive: true, allyDown: 0, enemyDown: 0 },
    MIDDLE: { allyT1Alive: true, enemyT1Alive: true, allyDown: 0, enemyDown: 0 },
    BOTTOM: { allyT1Alive: true, enemyT1Alive: true, allyDown: 0, enemyDown: 0 },
  };

  let totalAllyDown = 0;
  let totalEnemyDown = 0;

  const seenTurretKeys = new Set<string>();
  const latestNexusKillByKey = new Map<string, { team: 'ORDER' | 'CHAOS'; eventTime: number }>();

  for (const ev of liveData.events?.Events ?? []) {
    if (ev.EventName !== 'TurretKilled' || !ev.TurretKilled) continue;
    const raw = ev.TurretKilled;
    const turretTeam: 'ORDER' | 'CHAOS' | null =
      raw.includes('_T1_') || raw.includes('_TOrder_') || raw.includes('_T100_')
        ? 'ORDER'
        : raw.includes('_T2_') || raw.includes('_TChaos_') || raw.includes('_T200_')
          ? 'CHAOS'
          : null;
    if (!turretTeam) continue;

    const isNexusTurret = /_C_0[12]_|_P[45]_|Nexus/i.test(raw);
    if (isNexusTurret) {
      latestNexusKillByKey.set(raw, { team: turretTeam, eventTime: ev.EventTime });
      continue;
    }

    if (seenTurretKeys.has(raw)) continue;
    seenTurretKeys.add(raw);

    const isAllyTurret = turretTeam === myTeam;
    if (isAllyTurret) totalAllyDown += 1;
    else totalEnemyDown += 1;

    const lane: 'TOP' | 'MIDDLE' | 'BOTTOM' | null =
      raw.includes('_L_') || raw.includes('_L0_')
        ? 'TOP'
        : raw.includes('_C_') || raw.includes('_L1_')
          ? 'MIDDLE'
          : raw.includes('_R_') || raw.includes('_L2_')
            ? 'BOTTOM'
            : null;
    if (!lane) continue;

    const isOuterT1 = raw.includes('_03_') || raw.includes('_P3_') || raw.includes('Outer');
    if (isAllyTurret) {
      byLane[lane].allyDown += 1;
      if (isOuterT1) byLane[lane].allyT1Alive = false;
    } else {
      byLane[lane].enemyDown += 1;
      if (isOuterT1) byLane[lane].enemyT1Alive = false;
    }
  }

  // Count Nexus turrets currently down (they respawn after 180s in modern LoL)
  for (const { team, eventTime } of latestNexusKillByKey.values()) {
    if (gameTimeSec - Math.floor(eventTime) < 180) {
      if (team === myTeam) totalAllyDown += 1;
      else totalEnemyDown += 1;
    }
  }

  const allT1Alive =
    byLane.TOP.allyT1Alive &&
    byLane.TOP.enemyT1Alive &&
    byLane.MIDDLE.allyT1Alive &&
    byLane.MIDDLE.enemyT1Alive &&
    byLane.BOTTOM.allyT1Alive &&
    byLane.BOTTOM.enemyT1Alive;

  const totalDown = totalAllyDown + totalEnemyDown;
  const mapPhase: TowerStateSummary['mapPhase'] =
    gameTimeSec >= 1500 || totalDown >= 5
      ? 'LATE_MACRO'
      : gameTimeSec < 840 && allT1Alive
        ? 'PLATES_EARLY'
        : 'MID_ROTATIONS';

  return {
    allyTowersStanding: Math.max(0, 11 - totalAllyDown),
    enemyTowersStanding: Math.max(0, 11 - totalEnemyDown),
    mapPhase,
    byLane,
  };
}

export function computeEarlyMidLateBuild(
  buildRoute: BuildRouteStep[],
  liveData: LiveGameData,
  patchService: PatchSyncService,
  myRole: Role,
  threatAnalysis: ThreatAnalysis,
): { early: BuildRouteStep[]; mid: BuildRouteStep[]; late: BuildRouteStep[] } {
  const me = findActivePlayer(liveData);
  const ownedIds = new Set(getOwnedBuildItems(me, patchService).map((i) => i.itemID));
  const coreOnly = buildRoute.filter((s) => s.stepLabel !== 'Inicio');
  const existingIds = new Set(coreOnly.map((s) => s.itemId));

  // Ensure we always have 6 final items (or 7 when ADC unlocks the Season 2026 extra Boots slot)
  const adcExtraBootSlot = hasAdcExtraBootsSlot(me, myRole, patchService);
  const targetTotal = adcExtraBootSlot ? 7 : 6;
  const padded = [...coreOnly];
  if (padded.length < targetTotal) {
    const plan = getOrderedChampionBuildPlan(
      {
        championName: me.championName,
        role: myRole,
        enemyHasHighHeal: threatAnalysis.needsAntiHeal,
        enemyHeavyCc: false,
        enemyHeavyAp: threatAnalysis.apThreatPct >= 52,
        enemyHeavyAd: threatAnalysis.adThreatPct >= 58,
        enemyHasShields: threatAnalysis.needsAntiShield,
      },
      patchService,
    );
    const extras = [...plan.coreRouteIds, ...plan.situationalIds];
    for (const id of extras) {
      if (padded.length >= targetTotal) break;
      if (existingIds.has(id)) continue;
      if (SUPPORT_STARTER_IDS.has(id)) continue;
      if (myRole !== 'UTILITY' && SUPPORT_ONLY_IDS.has(id)) continue;
      if (hasMutualExclusivityConflict(id, existingIds, patchService, { allowMultipleTearInPlan: true })) continue;
      const item = patchService.getItemById(id);
      if (!item || !item.purchasable) continue;
      existingIds.add(id);
      padded.push({
        stepLabel: adcExtraBootSlot && padded.length === 6 ? '6.º Extra' : `${padded.length}.º Late`,
        itemId: item.id,
        name: item.name,
        goldTotal: item.goldTotal,
        iconUrl: item.iconUrl,
        owned: ownedIds.has(item.id),
        isCurrentTarget: false,
      });
    }
  }

  return {
    early: padded.slice(0, 2),
    mid: padded.slice(2, 4),
    late: padded.slice(4, targetTotal),
  };
}

export function computeBuildAlternatives(params: {
  liveData: LiveGameData;
  patchService: PatchSyncService;
  myRole: Role;
  threatAnalysis: ThreatAnalysis;
  earlyMidLateBuild: { early: BuildRouteStep[]; mid: BuildRouteStep[]; late: BuildRouteStep[] };
  laneDeltas: LanePowerDelta[];
  opggBuild?: OpggChampionBuild | null;
}): BuildAlternativeOption[] {
  const { liveData, patchService, myRole, threatAnalysis, earlyMidLateBuild, laneDeltas, opggBuild } = params;
  const me = findActivePlayer(liveData);
  const ownedIds = new Set(getOwnedBuildItems(me, patchService).map((i) => i.itemID));
  const plannedSteps = [...earlyMidLateBuild.early, ...earlyMidLateBuild.mid, ...earlyMidLateBuild.late];
  const plannedIds = new Set(plannedSteps.map((s) => s.itemId));

  const tags = patchService.getChampionTags(me.championName);
  const isSupport = myRole === 'UTILITY';
  const isAp = tags.damageProfile === 'AP';
  const isTank = tags.isTank;
  const isCritBuild =
    myRole === 'BOTTOM' ||
    Array.from(ownedIds).some((id) => CRIT_ITEM_IDS.has(id)) ||
    Array.from(plannedIds).some((id) => CRIT_ITEM_IDS.has(id));

  const myLaneDelta = laneDeltas.find((l) => l.role === myRole);
  const isSnowballing = me.scores.kills - me.scores.deaths >= 2 || myLaneDelta?.status === 'WINNING';

  const alts: BuildAlternativeOption[] = [];
  const addedAltIds = new Set<number>();
  const defaultReplaceTarget = plannedSteps
    .filter((s) => !s.owned && !patchService.getItemById(s.itemId)?.isBoots)
    .slice(-1)[0]?.name;

  const tryPushAlt = (itemId: number, badge: string, whenToBuy: string) => {
    if (alts.length >= 3) return;
    if (!Number.isFinite(itemId) || itemId <= 0) return;
    if (addedAltIds.has(itemId) || ownedIds.has(itemId) || plannedIds.has(itemId)) return;
    if (!isSupport && SUPPORT_ONLY_IDS.has(itemId)) return;
    if (itemId === SERPENTS_FANG_ID && !threatAnalysis.needsAntiShield) return;
    if (!patchService.isValidItemId(itemId)) return;
    // Strictly never conflict with items the player ALREADY owns in inventory!
    if (hasMutualExclusivityConflict(itemId, ownedIds, patchService)) return;

    const item = patchService.getItemById(itemId);
    if (!item || !item.purchasable || item.isBoots) return;

    const familyStep = plannedSteps.find(
      (s) => !s.owned && areItemsInSameExclusiveFamily(itemId, s.itemId, patchService),
    );
    addedAltIds.add(itemId);
    alts.push({
      itemId: item.id,
      name: item.name,
      goldTotal: item.goldTotal,
      iconUrl: item.iconUrl,
      badge,
      whenToBuy,
      replacesItemName: familyStep?.name ?? defaultReplaceTarget,
    });
  };

  // 0. Support Quest Evolution alternative (only BEFORE the player picks their evolution!)
  if (isSupport && !Array.from(ownedIds).some((id) => SUPPORT_FINAL_EVOLUTION_IDS.has(id))) {
    const isBehindOrDying = me.scores.deaths >= 3 && me.scores.deaths > me.scores.kills;
    const evo = recommendSupportQuestEvolution(
      {
        championName: me.championName,
        enemyBurstThreat: isEnemyBurstHighForSupport(threatAnalysis, me),
        isBehindOrDying,
        existingItemIds: [...ownedIds, ...plannedIds],
      },
      patchService,
    );
    const altEvoItem = patchService.getItemById(evo.alternateId);
    const primaryEvoItem = patchService.getItemById(evo.primaryId);
    if (altEvoItem && !addedAltIds.has(altEvoItem.id) && !ownedIds.has(altEvoItem.id)) {
      addedAltIds.add(altEvoItem.id);
      alts.push({
        itemId: altEvoItem.id,
        name: altEvoItem.name,
        goldTotal: 0,
        iconUrl: altEvoItem.iconUrl,
        badge: evo.alternateBadge,
        whenToBuy: evo.alternateReason,
        replacesItemName: primaryEvoItem?.name,
      });
    }
  }

  // 1. Hyper-reactive counter to an enemy pivoting off-meta (e.g. AP Malphite, Hybrid Volibear, AD Sion)
  const offMetaEnemies = threatAnalysis.enemies.filter((e) => e.isOffMetaBuild);
  for (const enemy of offMetaEnemies) {
    if (enemy.damageProfile === 'AP' || enemy.damageProfile === 'HYBRID') {
      const antiApCandidates = isSupport
        ? [3222, 3190]
        : isTank
          ? [4401, 6665, 3065]
          : isAp
            ? [3102, 3157]
            : isCritBuild
              ? [3156, 3139, 3026]
              : [3156, 6665, 4401, 3065];
      for (const cid of antiApCandidates) {
        const before = alts.length;
        tryPushAlt(
          cid,
          `🔄 VS ${enemy.championName.toUpperCase()} ${enemy.detectedBuildLabel?.toUpperCase() ?? 'AP'}`,
          `${enemy.championName} se armó ${enemy.detectedBuildLabel ?? 'AP'}: corta su daño mágico.`,
        );
        if (alts.length > before) break;
      }
    } else if (enemy.damageProfile === 'AD') {
      const antiAdCandidates = isTank ? [3143, 3075] : isAp ? [3157] : [6333, 3026, 3143];
      for (const cid of antiAdCandidates) {
        const before = alts.length;
        tryPushAlt(
          cid,
          `🔄 VS ${enemy.championName.toUpperCase()} AD`,
          `${enemy.championName} fue a daño físico: evita que te deletee.`,
        );
        if (alts.length > before) break;
      }
    } else if (enemy.isTank) {
      const penCandidates = isAp ? [3135, 3137] : isCritBuild ? [3036, 3033] : [3071, 6694];
      for (const cid of penCandidates) {
        const before = alts.length;
        tryPushAlt(
          cid,
          `🔄 VS ${enemy.championName.toUpperCase()} TANQUE`,
          `${enemy.championName} se cerró a resistencias: necesitas penetración.`,
        );
        if (alts.length > before) break;
      }
    }
  }

  const opggExtras = [...(opggBuild?.fourthItemIds ?? []), ...(opggBuild?.fifthItemIds ?? [])];

  // 2. Snowball offensive pivot if player is ahead
  if (isSnowballing && !isSupport) {
    const snowballPool = [
      ...opggExtras.filter((id) => {
        const it = patchService.getItemById(id);
        return Boolean(it && !it.isArmor && !it.isMagicResist);
      }),
      ...(isAp ? [3089, 4645] : isCritBuild ? [3031, 3072, 6699] : isTank ? [6662, 3068] : [6692, 6699, 3142]),
    ];
    for (const cid of snowballPool) {
      const before = alts.length;
      tryPushAlt(cid, '🔥 OPCIÓN SNOWBALL', 'Vas por delante: maximiza daño para cerrar la partida.');
      if (alts.length > before) break;
    }
  }

  // 3. Survival / Defensive pivot tailored to live AD/AP split
  const survivalPool = isSupport
    ? [3190, 3107, 3222]
    : threatAnalysis.apThreatPct >= 50
      ? isTank
        ? [4401, 6665, 3065]
        : isAp
          ? [3102, 3157]
          : isCritBuild
            ? [3156, 3139, 6673, 3026]
            : [3156, 6665, 6333]
      : isTank
        ? [3143, 3075, 6665]
        : isAp
          ? [3157, 3102]
          : isCritBuild || isRangedCritCarry(me.championName, myRole, isCritBuild)
            ? [3026, 6673, 3072]
            : [6333, 3026, 3053];
  for (const cid of survivalPool) {
    const before = alts.length;
    tryPushAlt(
      cid,
      '🛡️ SUPERVIVENCIA',
      threatAnalysis.apThreatPct >= 50
        ? 'Si el burst mágico enemigo no te deja pelear cómodo.'
        : 'Si te están focuseando con daño físico al entrar.',
    );
    if (alts.length > before) break;
  }

  // 4. Viable meta / archetype flex (e.g. Trinity vs Essence Reaver bruiser pivot, or unused OP.GG 4th/5th slot)
  if (!isAp && !isSupport && plannedIds.has(3508) && myRole !== 'BOTTOM') {
    tryPushAlt(3078, '⚔️ VARIANTE DUELO', 'Si prefieres más vida y peleas largas en vez de full crítico.');
  }
  for (const cid of opggExtras) {
    if (alts.length >= 3) break;
    tryPushAlt(cid, '📊 VARIANTE OP.GG', 'Alternativa meta sólida para 4.º o 5.º slot según la partida.');
  }

  return alts.slice(0, 3);
}

export function computeDangerAlerts(
  threatAnalysis: ThreatAnalysis,
  laneDeltas: LanePowerDelta[],
  towerState: TowerStateSummary,
  myRole: Role,
  patchService: PatchSyncService,
  gameTimeSec = 0,
): DangerAlertCard[] {
  const alerts: DangerAlertCard[] = [];
  const seenChamps = new Set<string>();

  // 1. Critical DANGER_1V2 lanes (adapts phrasing once T1 tower fell or post-14m laning phase!)
  for (const lane of laneDeltas) {
    if (lane.status !== 'DANGER_1V2') continue;
    const enemyStats = threatAnalysis.enemies.find((e) => e.championName === lane.enemyChampion);
    const kdaStr = enemyStats ? `${enemyStats.kills}/${enemyStats.deaths}` : '';
    const laneKey =
      lane.role === 'TOP' || lane.role === 'MIDDLE' || lane.role === 'BOTTOM' ? lane.role : null;
    const laneOpen = Boolean(
      (laneKey && (!towerState.byLane[laneKey].allyT1Alive || !towerState.byLane[laneKey].enemyT1Alive)) ||
      towerState.mapPhase !== 'PLATES_EARLY' ||
      gameTimeSec >= 840,
    );

    const title = laneOpen
      ? `🔥 PELIGRO #1: ${lane.enemyChampion.toUpperCase()}${kdaStr ? ` (${kdaStr})` : ''} · +${Math.abs(lane.levelDiff)} Niv`
      : `⚠️ CUIDADO ${lane.enemyChampion.toUpperCase()} ${lane.role}${kdaStr ? ` (${kdaStr})` : ''} · +${Math.abs(lane.levelDiff)} Niv`;

    const subtitle = laneOpen
      ? `Es el más peligroso del rival (+${Math.abs(lane.goldDiffItems)}g): no lo pelees solo, es posible que esté acompañado.`
      : myRole === 'JUNGLE'
        ? `NO gankees ${lane.role}: gana el 1v2 (${Math.abs(lane.goldDiffItems)}g de ventaja).`
        : myRole === 'UTILITY'
          ? `Guarda CC para cortar su entrada (${Math.abs(lane.goldDiffItems)}g de ventaja).`
          : `No pelees solo contra ${lane.enemyChampion} (${Math.abs(lane.goldDiffItems)}g de ventaja).`;

    seenChamps.add(lane.enemyChampion);
    alerts.push({
      championName: lane.enemyChampion,
      championIconUrl: patchService.getChampionIconUrl(lane.enemyChampion),
      role: lane.role,
      title,
      subtitle,
      severity: 'CRITICAL',
    });
  }

  // 2. High healing threat alert
  if (threatAnalysis.needsAntiHeal) {
    const healer = threatAnalysis.enemies.find((e) => e.highHealing) ?? threatAnalysis.topEnemyThreats[0];
    if (healer && !seenChamps.has(healer.championName)) {
      seenChamps.add(healer.championName);
      alerts.push({
        championName: healer.championName,
        championIconUrl: patchService.getChampionIconUrl(healer.championName),
        role: healer.role,
        title: `🩸 ${healer.championName.toUpperCase()} (${healer.kills}/${healer.deaths}) CURA MUCHO`,
        subtitle: 'Compra tu componente de Cortacuras (800g) antes de pelear objetivos.',
        severity: 'HIGH',
      });
    }
  }

  // 3. Top fed enemy threat if not already shown
  const topThreat = threatAnalysis.topEnemyThreats[0];
  if (
    topThreat &&
    !seenChamps.has(topThreat.championName) &&
    (topThreat.kills - topThreat.deaths >= 3 || topThreat.itemGoldSpent >= 5500)
  ) {
    const subtitle =
      myRole === 'UTILITY'
        ? 'NO inicies lejos: quédate pegado a tu carry y guarda CC defensivo.'
        : myRole === 'BOTTOM'
          ? 'Espera a ver sus habilidades clave antes de acercarte a pegar.'
          : 'Vigila su daño antes de comprometer pelea frontal.';
    alerts.push({
      championName: topThreat.championName,
      championIconUrl: patchService.getChampionIconUrl(topThreat.championName),
      role: topThreat.role,
      title: `🔥 AMENAZA #1: ${topThreat.championName.toUpperCase()} ${topThreat.role} (${topThreat.kills}/${topThreat.deaths})`,
      subtitle,
      severity: 'HIGH',
    });
  }

  return alerts.slice(0, 2);
}

function shortItemName(name: string): string {
  const words = name.replace(/^(Espada|Escudo|Botas|Calibrador|Medallón|Cinturón|Báculo)\s+(de\s+los?\s+|del?\s+|la\s+)?/i, '').trim();
  const compact = words.split(/\s+/).slice(0, 2).join(' ');
  return compact.length >= 3 ? compact : name.slice(0, 14);
}

function computeNextDragonInSec(liveData: LiveGameData): number {
  const gameTimeSec = Math.max(0, Math.floor(liveData.gameData.gameTime));
  const dragonKills = (liveData.events?.Events ?? []).filter((ev) => ev.EventName === 'DragonKill');
  if (dragonKills.length === 0) {
    return Math.max(0, Math.round(300 - gameTimeSec));
  }
  const lastKill = dragonKills[dragonKills.length - 1];
  return Math.max(0, Math.round(lastKill.EventTime + 300 - gameTimeSec));
}

function hasRecentPersonalFight(liveData: LiveGameData, me: LivePlayer): boolean {
  const gameTimeSec = liveData.gameData.gameTime;
  const myNames = new Set([me.summonerName, me.riotIdGameName].filter(Boolean) as string[]);
  if (myNames.size === 0) return false;
  return (liveData.events?.Events ?? []).some((ev) => {
    if (ev.EventName !== 'ChampionKill') return false;
    if (gameTimeSec - ev.EventTime > 45 || ev.EventTime > gameTimeSec + 2) return false;
    if (ev.KillerName && myNames.has(ev.KillerName)) return true;
    return Boolean(ev.Assisters?.some((a) => myNames.has(a)));
  });
}

export function computeGlanceableTacticalPlan(params: {
  me: LivePlayer;
  myRole: Role;
  currentGold: number;
  gameTimeSec: number;
  csPerMin: number;
  csTargetPerMin: number;
  threatAnalysis: ThreatAnalysis;
  laneDeltas: LanePowerDelta[];
  towerState: TowerStateSummary;
  candidateItems: CandidateItem[];
  skillPlan: SkillOrderPlan;
  dangerAlerts: DangerAlertCard[];
  patchService: PatchSyncService;
  liveData?: LiveGameData;
  tracker?: LiveTrackerContext;
  gankRisk?: GankRiskAssessment;
  teamGoldDiff?: number;
}): GlanceableTacticalPlan {
  const {
    me,
    myRole,
    currentGold,
    gameTimeSec,
    csPerMin,
    csTargetPerMin,
    threatAnalysis,
    laneDeltas,
    towerState,
    candidateItems,
    skillPlan,
    dangerAlerts,
    patchService,
    liveData,
    tracker,
    gankRisk,
    teamGoldDiff = 0,
  } = params;

  const mainSlots = getMainInventoryItems(me, patchService);
  // Real equipment = build items only (no quest/trinket slots, no potions/wards/consumables)
  const realEquipment = getOwnedBuildItems(me, patchService).filter(
    (i) => !i.consumable && !CONSUMABLE_OR_TRINKET_IDS.has(i.itemID),
  );
  const nonTrinket = getOwnedBuildItems(me, patchService);
  const fullBuild = isPlayerFullBuild(me, patchService);
  const hasAntiHeal = nonTrinket.some((i) => patchService.getItemById(i.itemID)?.isAntiHeal);
  const affordablePrimary = candidateItems.find((c) => c.canAffordNow);
  const canFinishCore = Boolean(!fullBuild && affordablePrimary && !affordablePrimary.isComponent && affordablePrimary.goldTotal >= 900);
  const lvl1Start = realEquipment.length === 0 && currentGold >= 450 && gameTimeSec < 120;
  const urgentAntiHealBack = !fullBuild && threatAnalysis.needsAntiHeal && !hasAntiHeal && currentGold >= 800;

  const lastPurchaseSec = tracker?.lastPurchaseGameTimeSec ?? -999;
  const justBoughtInShop = !lvl1Start && lastPurchaseSec >= 0 && gameTimeSec - lastPurchaseSec < 40;

  const shouldBackNow = Boolean(!fullBuild && !justBoughtInShop && (lvl1Start || urgentAntiHealBack || canFinishCore || currentGold >= 1100));
  const backReasonShort = fullBuild
    ? 'Full Build (6/6)'
    : justBoughtInShop
      ? 'Recién comprado'
      : lvl1Start
        ? 'Compra Inicial'
        : urgentAntiHealBack
          ? 'Cortacuras 800g'
          : canFinishCore && affordablePrimary
            ? shortItemName(affordablePrimary.name)
            : currentGold >= 1100
              ? `${currentGold}g listos`
              : 'Sigue en mapa';

  const laneOnlyDeltas = laneDeltas.filter((l) => l.role !== 'JUNGLE');
  const bestLane = [...laneOnlyDeltas]
    .filter((l) => l.status !== 'DANGER_1V2')
    .sort((a, b) => b.gankSetupScore - a.gankSetupScore)[0] ?? laneOnlyDeltas[0];
  const dangerLane = laneOnlyDeltas.find((l) => l.status === 'DANGER_1V2');
  const nextDragonInSec = liveData ? computeNextDragonInSec(liveData) : null;
  const eventsList = liveData?.events?.Events ?? [];
  let hordeKills = 0;
  let heraldKills = 0;
  let lastBaronKillSec: number | null = null;
  for (const ev of eventsList) {
    if (ev.EventName === 'HordeKill') hordeKills += 1;
    else if (ev.EventName === 'HeraldKill') heraldKills += 1;
    else if (ev.EventName === 'BaronKill') {
      if (lastBaronKillSec === null || ev.EventTime > lastBaronKillSec) lastBaronKillSec = ev.EventTime;
    }
  }
  const topObjActive =
    gameTimeSec >= 330 && gameTimeSec < 840 && hordeKills < 3
      ? '👾 LARVAS'
      : gameTimeSec >= 840 && gameTimeSec < 1200 && heraldKills === 0
        ? '👾 HERALDO'
        : gameTimeSec >= 1170 && (lastBaronKillSec === null || gameTimeSec - lastBaronKillSec >= 300)
          ? '👑 BARÓN'
          : null;

  const dragonLabel =
    nextDragonInSec === 0
      ? '🐉 DRAGÓN VIVO'
      : nextDragonInSec !== null && nextDragonInSec <= 90
        ? `🐉 DRAGÓN ${formatGameTime(nextDragonInSec)}`
        : null;
  const nextObjText =
    dragonLabel ??
    topObjActive ??
    (gameTimeSec < 300
      ? '🐉 DRAGÓN 5:00'
      : gameTimeSec < 840
        ? '🐉 DRAGÓN / LARVAS'
        : gameTimeSec < 1200
          ? '👾 HERALDO / DRAGÓN'
          : '👑 BARÓN / ALMA');

  // --- Postura (AGRESIVO / CONTROLADO / PASIVO) basada en mi rival directo de línea (cualquier rol) ---
  const myLaneKeyForStance = myRole === 'TOP' || myRole === 'MIDDLE' || myRole === 'BOTTOM' ? myRole : null;
  const myLaneTowerForStance = myLaneKeyForStance ? towerState.byLane[myLaneKeyForStance] : null;
  const rivalDelta = laneDeltas.find((l) => l.role === myRole) ?? null;
  const rivalPlayer = rivalDelta
    ? (liveData?.allPlayers.find((p) => p.team !== me.team && p.championName === rivalDelta.enemyChampion) ?? null)
    : null;
  const rivalThreat = rivalDelta
    ? (threatAnalysis.enemies.find((e) => e.championName === rivalDelta.enemyChampion) ?? null)
    : null;
  const enemyNameForStance = rivalDelta?.enemyChampion ?? 'tu rival';

  const kdaNetOf = (p: { scores: { kills: number; deaths: number; assists: number } }): number =>
    p.scores.kills + 0.25 * p.scores.assists - p.scores.deaths;
  const clampStance = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

  type StanceFactor = { value: number; text: string };
  const stanceFactors: StanceFactor[] = [];
  let stanceScore = 0;
  const addStanceFactor = (value: number, text: string): void => {
    if (Math.abs(value) < 0.2) return;
    stanceScore += value;
    stanceFactors.push({ value, text });
  };

  if (rivalDelta) {
    addStanceFactor(
      clampStance(rivalDelta.goldDiffItems / 1000, -3, 3),
      `${rivalDelta.goldDiffItems >= 0 ? '+' : ''}${rivalDelta.goldDiffItems}g en ítems vs ${enemyNameForStance}`,
    );
    addStanceFactor(
      clampStance(rivalDelta.levelDiff * 0.75, -2, 2),
      `${rivalDelta.levelDiff >= 0 ? '+' : ''}${rivalDelta.levelDiff} nivel(es) vs ${enemyNameForStance}`,
    );
    if (rivalPlayer) {
      const kdaEdge = clampStance((kdaNetOf(me) - kdaNetOf(rivalPlayer)) * 0.4, -2, 2);
      addStanceFactor(
        kdaEdge,
        `K/D/A ${me.scores.kills}/${me.scores.deaths}/${me.scores.assists} vs ${rivalPlayer.scores.kills}/${rivalPlayer.scores.deaths}/${rivalPlayer.scores.assists} de ${enemyNameForStance}`,
      );
    }
    if (rivalDelta.status === 'DANGER_1V2') {
      addStanceFactor(-1, `${enemyNameForStance} te supera 1v2 en tu línea`);
    }
    if (rivalThreat && rivalThreat.threatWeight >= 5) {
      addStanceFactor(-0.5, `${enemyNameForStance} es amenaza alta (peso ${rivalThreat.threatWeight.toFixed(1)})`);
    }
  }

  if (myLaneTowerForStance) {
    if (!myLaneTowerForStance.allyT1Alive) addStanceFactor(-1, 'tu torre T1 de línea cayó');
    if (!myLaneTowerForStance.enemyT1Alive) addStanceFactor(0.75, 'la T1 rival de tu línea cayó');
  }

  if (gankRisk?.applicable && gankRisk.level === 'HIGH') {
    addStanceFactor(-2, `riesgo de gank ALTO (${gankRisk.scorePct}%)`);
  } else if (gankRisk?.applicable && gankRisk.level === 'MEDIUM') {
    addStanceFactor(-0.5, `riesgo de gank medio (${gankRisk.scorePct}%)`);
  }
  if (gankRisk?.enemyJunglerDead) {
    addStanceFactor(myRole === 'JUNGLE' ? 1 : 0.5, `jungla rival muerta (${gankRisk.enemyJunglerName ?? 'JG'})`);
  }

  if (teamGoldDiff >= 2000) {
    addStanceFactor(0.5, `equipo +${Math.round(teamGoldDiff / 1000)}k de oro en objetos`);
  } else if (teamGoldDiff <= -2000) {
    addStanceFactor(-0.5, `equipo ${Math.round(teamGoldDiff / 1000)}k de oro en objetos`);
  }

  const rawStanceMode: PlaystyleStance['mode'] =
    stanceScore >= 2.5 ? 'AGGRESSIVE' : stanceScore <= -2 ? 'PASSIVE' : 'BALANCED';
  // Peligro crítico (gank alto o 1v2 en mi línea) baja a PASIVO de inmediato, sin histéresis.
  const criticalPassive =
    (gankRisk?.applicable && gankRisk.level === 'HIGH') || rivalDelta?.status === 'DANGER_1V2';

  // Histéresis en tiempo de juego: un cambio de modo debe sostenerse STANCE_HOLD_SEC segundos.
  const STANCE_HOLD_SEC = 10;
  const gameTimeNow = liveData?.gameData.gameTime ?? 0;
  let stanceMode: PlaystyleStance['mode'] = rawStanceMode;
  if (tracker) {
    const mem = tracker.stanceMemory;
    if (!mem || mem.championName !== me.championName || gameTimeNow < mem.lastGameTime) {
      tracker.stanceMemory = {
        championName: me.championName,
        mode: rawStanceMode,
        candidate: rawStanceMode,
        candidateSince: gameTimeNow,
        lastGameTime: gameTimeNow,
      };
    } else {
      mem.lastGameTime = gameTimeNow;
      if (criticalPassive) {
        mem.mode = 'PASSIVE';
        mem.candidate = 'PASSIVE';
        mem.candidateSince = gameTimeNow;
      } else if (rawStanceMode === mem.mode) {
        mem.candidate = rawStanceMode;
        mem.candidateSince = gameTimeNow;
      } else {
        if (mem.candidate !== rawStanceMode) {
          mem.candidate = rawStanceMode;
          mem.candidateSince = gameTimeNow;
        }
        if (gameTimeNow - mem.candidateSince >= STANCE_HOLD_SEC) {
          mem.mode = rawStanceMode;
          mem.candidateSince = gameTimeNow;
        }
      }
    }
    stanceMode = tracker.stanceMemory?.mode ?? rawStanceMode;
  } else if (criticalPassive) {
    stanceMode = 'PASSIVE';
  }

  // Motivo: solo factores que apoyan el modo mostrado (si no hay, los más fuertes).
  const dirForMode = stanceMode === 'AGGRESSIVE' ? 1 : stanceMode === 'PASSIVE' ? -1 : 0;
  const supporting = dirForMode === 0 ? [] : stanceFactors.filter((f) => Math.sign(f.value) === dirForMode);
  const pool = supporting.length > 0 ? supporting : stanceFactors;
  const topFactorTexts = [...pool]
    .sort((a, b) => Math.abs(b.value) - Math.abs(a.value))
    .slice(0, 2)
    .map((f) => f.text);
  const reasonCore = topFactorTexts.length > 0 ? topFactorTexts.join(' · ') : 'línea pareja y sin amenazas claras';
  const scoreLabel = `${stanceScore >= 0 ? '+' : ''}${stanceScore.toFixed(1)}`;

  const playstyleStance: PlaystyleStance =
    stanceMode === 'AGGRESSIVE'
      ? {
          mode: 'AGGRESSIVE',
          badge: '🔥 JUEGA AGRESIVO',
          headline: `Castiga a ${enemyNameForStance} y convierte tu ventaja`,
          reason: `${reasonCore} (puntaje ${scoreLabel})`,
          score: Number(stanceScore.toFixed(2)),
        }
      : stanceMode === 'PASSIVE'
        ? {
            mode: 'PASSIVE',
            badge: '🛡️ JUEGA PASIVO',
            headline: `Farm seguro y respeta a ${enemyNameForStance}`,
            reason: `${reasonCore} (puntaje ${scoreLabel})`,
            score: Number(stanceScore.toFixed(2)),
          }
        : {
            mode: 'BALANCED',
            badge: '⚖️ JUEGA CONTROLADO',
            headline: `Trades cortos y control de oleada vs ${enemyNameForStance}`,
            reason: `${reasonCore} (puntaje ${scoreLabel})`,
            score: Number(stanceScore.toFixed(2)),
          };

  const primaryBuy = affordablePrimary ?? candidateItems[0];
  const step1Buy: TacticalFlowStep = shouldBackNow && primaryBuy
    ? {
        step: lvl1Start ? '1. COMPRA INICIAL' : '1. BASE YA',
        title: shortItemName(primaryBuy.name).toUpperCase(),
        sub: `${primaryBuy.remainingCost}g`,
        tone: 'warn',
        itemIconUrl: primaryBuy.iconUrl,
      }
    : {
        step: justBoughtInShop ? '1. EN CAMINO' : '1. FARM',
        title: justBoughtInShop ? 'SAL A MAPA' : `${csPerMin}/${csTargetPerMin} CS`,
        sub: `${currentGold}g bolsa`,
        tone: 'primary',
        emoji: justBoughtInShop ? '🏃' : '🌾',
      };

  const flowSteps: TacticalFlowStep[] = [step1Buy];

  if (myRole === 'JUNGLE') {
    const manualDir: JungleDirection = tracker?.manualJungleDirection ?? 'AUTO';
    const recentFight = liveData ? hasRecentPersonalFight(liveData, me) : false;
    const csAtBase = tracker?.csAtLastBase ?? (gameTimeSec > 300 ? Math.max(0, me.scores.creepScore - (me.scores.creepScore % 20)) : 0);
    const campsClearedInCycle = Math.max(0, Math.min(5, Math.floor((me.scores.creepScore - csAtBase) / 4)));

    let activeDir: 'TOP_TO_BOT' | 'BOT_TO_TOP';
    let jungleRouteAdapted = false;

    if (manualDir === 'TOP_TO_BOT' || manualDir === 'BOT_TO_TOP') {
      activeDir = manualDir;
      jungleRouteAdapted = true;
    } else if (nextDragonInSec !== null && nextDragonInSec <= 75 && bestLane?.role !== 'TOP') {
      activeDir = 'TOP_TO_BOT';
      jungleRouteAdapted = true;
    } else if (
      topObjActive &&
      (nextDragonInSec === null || nextDragonInSec >= 110) &&
      bestLane?.role !== 'BOTTOM'
    ) {
      activeDir = 'BOT_TO_TOP';
      jungleRouteAdapted = true;
    } else if (bestLane?.role === 'TOP') {
      activeDir = 'BOT_TO_TOP';
    } else {
      activeDir = 'TOP_TO_BOT';
    }

    const isBlueTeam = me.team === 'ORDER';
    const clearTowardTop = activeDir === 'BOT_TO_TOP';
    const targetLaneLabel = clearTowardTop
      ? 'TOP'
      : bestLane?.role === 'MIDDLE'
        ? 'MID'
        : 'BOT';

    const BLUE_QUADRANT_TOP_TO_BOT = [
      { icon: '🐸', name: 'Sapo' },
      { icon: '🔵', name: 'Azul' },
      { icon: '🐺', name: 'Lobos' },
    ];
    const RED_QUADRANT_TOP_TO_BOT = [
      { icon: '🪨', name: 'Rocas' },
      { icon: '🔴', name: 'Rojo' },
      { icon: '🐦', name: 'Picuchillos' },
    ];
    const baseCamps = isBlueTeam
      ? clearTowardTop
        ? [
            { icon: '🪨', name: 'Rocas' },
            { icon: '🔴', name: 'Rojo' },
            { icon: '🐦', name: 'Picuchillos' },
            { icon: '🐺', name: 'Lobos' },
            { icon: '🐸', name: 'Sapo' },
          ]
        : [
            { icon: '🐸', name: 'Sapo' },
            { icon: '🔵', name: 'Azul' },
            { icon: '🐺', name: 'Lobos' },
            { icon: '🐦', name: 'Picuchillos' },
            { icon: '🔴', name: 'Rojo' },
          ]
      : clearTowardTop
        ? [
            { icon: '🐸', name: 'Sapo' },
            { icon: '🔵', name: 'Azul' },
            { icon: '🐺', name: 'Lobos' },
            { icon: '🐦', name: 'Picuchillos' },
            { icon: '🔴', name: 'Rojo' },
          ]
        : [
            { icon: '🪨', name: 'Rocas' },
            { icon: '🔴', name: 'Rojo' },
            { icon: '🐦', name: 'Picuchillos' },
            { icon: '🐺', name: 'Lobos' },
            { icon: '🐸', name: 'Sapo' },
          ];

    const isLateMacro = gameTimeSec >= 1080;
    const backCount = tracker?.backCount ?? 0;
    const isPostBackHalfClear = !isLateMacro && !recentFight && backCount >= 1 && campsClearedInCycle <= 3;

    let halfClearLabel = 'BOTSIDE';
    let halfClearCamps: Array<{ icon: string; name: string }> = [];
    let halfClearTarget = targetLaneLabel;

    if (isPostBackHalfClear) {
      if (bestLane?.role === 'MIDDLE') {
        const useBotside = nextDragonInSec !== null && nextDragonInSec <= 90;
        halfClearLabel = useBotside ? 'BOTSIDE' : 'REDSIDE';
        halfClearTarget = 'MID';
        halfClearCamps = useBotside
          ? isBlueTeam
            ? RED_QUADRANT_TOP_TO_BOT
            : BLUE_QUADRANT_TOP_TO_BOT.slice().reverse()
          : RED_QUADRANT_TOP_TO_BOT;
      } else if (clearTowardTop) {
        halfClearLabel = 'TOPSIDE';
        halfClearTarget = 'TOP';
        halfClearCamps = isBlueTeam ? BLUE_QUADRANT_TOP_TO_BOT : RED_QUADRANT_TOP_TO_BOT;
      } else {
        halfClearLabel = 'BOTSIDE';
        halfClearTarget = 'BOT';
        halfClearCamps = isBlueTeam ? RED_QUADRANT_TOP_TO_BOT : BLUE_QUADRANT_TOP_TO_BOT.slice().reverse();
      }
      jungleRouteAdapted = true;
    }

    const activeCampsPool = isPostBackHalfClear ? halfClearCamps : baseCamps;
    const totalCycleCamps = activeCampsPool.length;
    const camps: JungleCampStep[] = isLateMacro
      ? [
          { icon: '🌲', name: clearTowardTop ? 'Lado Top' : 'Lado Bot', status: campsClearedInCycle >= 2 ? 'DONE' : 'NEXT' },
          { icon: '👁️', name: 'Visión Río', status: campsClearedInCycle >= 4 ? 'DONE' : campsClearedInCycle >= 2 ? 'NEXT' : 'PENDING' },
          { icon: '⚔️', name: gameTimeSec >= 1200 ? 'Barón/Alma' : 'Objetivo', status: 'PENDING' },
        ]
      : activeCampsPool.map((c, idx) => ({
          ...c,
          status: idx < campsClearedInCycle ? 'DONE' : idx === campsClearedInCycle ? 'NEXT' : 'PENDING',
        }));

    const effectiveTargetLabel = isPostBackHalfClear ? halfClearTarget : targetLaneLabel;
    const remainingCamps = Math.max(0, totalCycleCamps - campsClearedInCycle);
    const nextCamp = activeCampsPool[Math.min(activeCampsPool.length - 1, campsClearedInCycle)];

    let visualRouteTitle: string;
    let voiceCue: string;
    const avoidPart = dangerLane
      ? gameTimeSec >= 840 || towerState.mapPhase !== 'PLATES_EARLY'
        ? ` Cuidado con ${dangerLane.enemyChampion}, es el más peligroso.`
        : ` No vayas ${dangerLane.role}.`
      : '';
    const buyPart =
      shouldBackNow && primaryBuy
        ? `Buen backeo con ${currentGold} de oro, compra ${primaryBuy.name}. `
        : '';

    if (recentFight) {
      jungleRouteAdapted = true;
      flowSteps.push(
        {
          step: '2. TRAS PELEA',
          title: 'COBRA OBJETIVO',
          sub: 'Ruta ajustada',
          tone: 'ok',
          emoji: '⚡',
        },
        {
          step: '3. LUEGO',
          title: shouldBackNow ? 'RESETEA YA' : 'ASEGURA RÍO',
          sub: shouldBackNow ? `${currentGold}g listos` : 'Visión segura',
          tone: shouldBackNow ? 'warn' : 'primary',
          emoji: shouldBackNow ? '🏠' : '👁️',
        },
      );
      visualRouteTitle = `⚡ RUTA ADAPTADA TRAS PELEA (${clearTowardTop ? 'LADO TOP' : 'LADO BOT'})`;
      voiceCue = `Buena pelea. Aprovecha la ventaja en río u objetivo${shouldBackNow ? ' y resetea para comprar' : ''}.${avoidPart}`;
    } else if (!isLateMacro && campsClearedInCycle >= totalCycleCamps) {
      jungleRouteAdapted = true;
      flowSteps.push(
        {
          step: '2. CLEAR LISTO',
          title: 'SIN CAMPOS',
          sub: 'Ciclo completo',
          tone: 'ok',
          emoji: '✅',
        },
        {
          step: '3. AHORA',
          title: bestLane && bestLane.gankSetupScore >= 60 ? `GANKEA ${effectiveTargetLabel}` : shouldBackNow ? 'BACKEA YA' : 'ROTA RÍO',
          sub: bestLane && bestLane.gankSetupScore >= 60 ? `${bestLane.gankSetupScore}% Éxito` : `${currentGold}g`,
          tone: bestLane && bestLane.gankSetupScore >= 60 ? 'ok' : 'warn',
          emoji: bestLane && bestLane.gankSetupScore >= 60 ? '🎯' : '🏠',
        },
      );
      visualRouteTitle = `✅ CICLO TERMINADO · RUTA ADAPTADA A ${effectiveTargetLabel}`;
      voiceCue = `${buyPart}Ya limpiaste tu ciclo. ${
        bestLane && bestLane.gankSetupScore >= 60
          ? `Busca gank en ${effectiveTargetLabel} con ${bestLane.allyChampion}`
          : 'Asegura río o backea'
      }.${avoidPart}`;
    } else if (isPostBackHalfClear) {
      flowSteps.push(
        {
          step: `2. BACK #${backCount}`,
          title: `LIMPIA ${halfClearLabel}`,
          sub: `Quedan ${remainingCamps} campo${remainingCamps === 1 ? '' : 's'}`,
          tone: 'primary',
          emoji: '🌲⚡',
        },
        {
          step: '3. DESPUÉS',
          title: `GANKEA ${halfClearTarget}`,
          sub: bestLane ? `${bestLane.gankSetupScore}% Éxito` : 'Río / Visión',
          tone: 'ok',
          emoji: '🎯',
        },
      );
      visualRouteTitle = `🔄 RUTA BACK #${backCount}: ${halfClearLabel} ➔ ${halfClearTarget}`;
      voiceCue = `${buyPart}Tras tu back, limpia ${halfClearLabel.toLowerCase()} empezando en ${nextCamp.name} y busca gank en ${halfClearTarget}.${avoidPart}`;
    } else {
      flowSteps.push(
        {
          step: '2. RUTA JG',
          title: clearTowardTop ? 'BOT ➔ TOP' : 'TOP ➔ BOT',
          sub: isLateMacro ? 'Macro de mapa' : `Quedan ${remainingCamps} campo${remainingCamps === 1 ? '' : 's'}`,
          tone: 'primary',
          emoji: clearTowardTop ? '🌲↗️' : '🌲↘️',
        },
        {
          step: '3. AL TERMINAR',
          title: bestLane && bestLane.gankSetupScore >= 60 ? `GANKEA ${effectiveTargetLabel}` : 'CONTROLA RÍO',
          sub: bestLane ? `${bestLane.gankSetupScore}% Éxito` : 'Visión segura',
          tone: bestLane && bestLane.gankSetupScore >= 60 ? 'ok' : 'primary',
          emoji: bestLane && bestLane.gankSetupScore >= 60 ? '🎯' : '👁️',
        },
      );
      visualRouteTitle = isLateMacro
        ? `🗺️ RUTA DINÁMICA (${clearTowardTop ? (topObjActive ?? 'TOP / HERALDO') : 'BOT / DRAGÓN'})`
        : `🌲 RUTA DINÁMICA (${clearTowardTop ? `BOT ➔ TOP${topObjActive ? ` · ${topObjActive}` : ''}` : `TOP ➔ BOT${dragonLabel ? ' · 🐉' : ''}`})`;
      voiceCue =
        campsClearedInCycle > 0 && !isLateMacro
          ? `${buyPart}Sigue en ${nextCamp.name} hacia ${effectiveTargetLabel}${
              bestLane && bestLane.gankSetupScore >= 60 ? ` y busca gank en ${effectiveTargetLabel}` : ''
            }.${avoidPart}`
          : `${buyPart}Limpia de ${activeCampsPool[0].name} hacia ${effectiveTargetLabel}${
              bestLane && bestLane.gankSetupScore >= 60
                ? ` y busca gank en ${effectiveTargetLabel} con ${bestLane.allyChampion}.`
                : ' y asegura río.'
            }${avoidPart}`;
    }

    return {
      shouldBackNow,
      backReasonShort,
      playstyleStance,
      flowSteps,
      visualRouteTitle,
      visualRouteType: 'camps',
      camps,
      campsEnd: { icon: '⚔️', label: effectiveTargetLabel },
      jungleDirection: activeDir,
      jungleDirectionOverride: manualDir,
      jungleRouteAdapted,
      campsClearedInCycle,
      nextDragonInSec,
      goalBanner: {
        leftBadge: bestLane ? `🎯 GANKEO ${targetLaneLabel}` : '🎯 RÍO',
        leftText: bestLane ? `${bestLane.allyChampion} (${bestLane.gankSetupScore}% setup)` : 'Juega por campamentos',
        rightBadge: nextObjText,
        tone: bestLane && bestLane.gankSetupScore >= 60 ? 'ok' : 'primary',
      },
      voiceCue,
    };
  }

  // Lane & Support roles: visual Trigger -> [SpellIcon] Action combos
  const myLaneDelta = laneDeltas.find((l) => l.role === myRole);
  const topThreat = dangerAlerts[0];
  const oppChamp = myLaneDelta?.enemyChampion ?? topThreat?.championName ?? '';
  const oppIconUrl = oppChamp ? patchService.getChampionIconUrl(oppChamp) : undefined;
  const keySpell: SkillKey = skillPlan.recommendNowKey === 'R' ? 'E' : skillPlan.recommendNowKey;

  const combos: TacticalComboCard[] = [];
  if (myRole === 'UTILITY') {
    const adcAlly = laneDeltas.find((l) => l.role === 'BOTTOM')?.allyChampion ?? 'tu carry';
    const peelKey: SkillKey = SUPPORT_PEEL_KEY_MAP[normKey(me.championName)] ?? 'E';
    flowSteps.push(
      {
        step: '2. MAPA',
        title: towerState.byLane.BOTTOM.enemyT1Alive ? 'ROTA A RÍO' : 'ROTA A MID',
        sub: 'Visión objetivo',
        tone: 'primary',
        emoji: '🐉👁️',
      },
      {
        step: '3. PELEA',
        title: `PEEL A ${adcAlly.slice(0, 6).toUpperCase()}`,
        sub: topThreat ? `Corta a ${topThreat.championName}` : 'Protege backline',
        tone: 'ok',
        spellKey: peelKey,
      },
    );
    combos.push(
      {
        triggerIcon: '🛡️❌',
        trigger: 'Rival gasta escudo / movilidad',
        actionSpellKey: 'Q',
        actionText: 'Busca ángulo de poke o engage',
      },
      {
        triggerChampIconUrl: topThreat?.championIconUrl ?? oppIconUrl,
        trigger: topThreat ? `Si ${topThreat.championName} entra` : 'Si saltan a tu carry',
        actionSpellKey: peelKey,
        actionText: 'Guarda CC para cortar entrada',
      },
    );
  } else if (myRole === 'TOP') {
    const t1Lost = !towerState.byLane.TOP.allyT1Alive;
    flowSteps.push(
      {
        step: '2. OLEADA',
        title:
          playstyleStance.mode === 'AGGRESSIVE'
            ? 'PRESIONA / TRADES'
            : playstyleStance.mode === 'PASSIVE'
              ? 'BAJO TORRE'
              : 'POKEO + FARM',
        sub: t1Lost ? 'Sin T1 no cruces' : playstyleStance.mode === 'AGGRESSIVE' ? 'Busca placas' : 'Cuida visión río',
        tone: playstyleStance.mode === 'PASSIVE' || t1Lost ? 'warn' : playstyleStance.mode === 'AGGRESSIVE' ? 'ok' : 'primary',
        emoji: playstyleStance.mode === 'PASSIVE' || t1Lost ? '🛡️🏰' : playstyleStance.mode === 'AGGRESSIVE' ? '🔥⚔️' : '🌊🏰',
      },
      {
        step: '3. PICO PODER',
        title: playstyleStance.mode === 'AGGRESSIVE' ? 'PLACAS / TORRE' : playstyleStance.mode === 'PASSIVE' ? 'NO CRUCES' : `MAX [${skillPlan.maxOrder[1] ?? 'Q'}]`,
        sub: `Nv ${Math.min(18, Math.max(9, me.level))}`,
        tone: playstyleStance.mode === 'PASSIVE' ? 'warn' : 'ok',
        spellKey: (skillPlan.maxOrder[1] ?? 'Q') as SkillKey,
      },
    );
    combos.push(
      {
        triggerIcon: '🌾🎯',
        trigger: 'Cuando vaya por un súbdito',
        actionSpellKey: keySpell,
        actionText: 'Pokea corto y retrocede',
      },
      {
        triggerChampIconUrl: oppIconUrl,
        trigger: oppChamp ? `Si ${oppChamp} gasta su combo` : 'Si el rival te busca pelea',
        actionSpellKey: 'E',
        actionText: t1Lost ? 'Retrocede hacia T2 segura' : 'Amortigua y vuelve a torre',
      },
    );
  } else if (myRole === 'MIDDLE') {
    const roamLane = bestLane && bestLane.role !== 'MIDDLE' ? bestLane.role : 'BOT';
    flowSteps.push(
      {
        step: '2. OLEADA',
        title:
          playstyleStance.mode === 'AGGRESSIVE'
            ? 'PRESIONA / TRADES'
            : playstyleStance.mode === 'PASSIVE'
              ? 'BAJO TORRE'
              : 'EMPUJA MID',
        sub: playstyleStance.mode === 'PASSIVE' ? 'Juega corto' : 'Limpia rápido',
        tone: playstyleStance.mode === 'PASSIVE' ? 'warn' : playstyleStance.mode === 'AGGRESSIVE' ? 'ok' : 'primary',
        emoji: playstyleStance.mode === 'PASSIVE' ? '🛡️🌊' : '🌊⚡',
      },
      {
        step: '3. ROTACIÓN',
        title: playstyleStance.mode === 'PASSIVE' ? 'NO CRUCES' : `ROTA ${roamLane}`,
        sub: playstyleStance.mode === 'PASSIVE' ? 'Vigila ganks' : 'Con tu Jungla',
        tone: playstyleStance.mode === 'PASSIVE' ? 'warn' : 'ok',
        emoji: playstyleStance.mode === 'PASSIVE' ? '⚠️' : '🧭',
      },
    );
    const myTags = patchService.getChampionTags(me.championName);
    const dangerCombo: TacticalComboCard = myTags.hasMobility
      ? {
          triggerChampIconUrl: topThreat?.championIconUrl ?? oppIconUrl,
          trigger: topThreat ? `Ojo con ${topThreat.championName}` : 'Si falta rival en mapa',
          actionSpellKey: 'E',
          actionText: 'Pingea y guarda escape',
        }
      : myTags.hasHardCC
        ? {
            triggerChampIconUrl: topThreat?.championIconUrl ?? oppIconUrl,
            trigger: topThreat ? `Ojo con ${topThreat.championName}` : 'Si falta rival en mapa',
            actionSpellKey: 'E',
            actionText: 'Pingea y guarda tu CC',
          }
        : {
            triggerChampIconUrl: topThreat?.championIconUrl ?? oppIconUrl,
            trigger: topThreat ? `Ojo con ${topThreat.championName}` : 'Si falta rival en mapa',
            actionSpellKey: 'W',
            actionText: 'Pingea MIA y respeta rango',
          };
    combos.push(
      {
        triggerIcon: '🌊',
        trigger: 'Antes de moverte al río',
        actionSpellKey: 'Q',
        actionText: 'Estrella oleada en torre rival',
      },
      dangerCombo,
    );
  } else {
    // BOTTOM (ADC)
    flowSteps.push(
      {
        step: '2. FARM',
        title:
          playstyleStance.mode === 'AGGRESSIVE'
            ? 'PRESIONA / TRADES'
            : playstyleStance.mode === 'PASSIVE'
              ? 'BAJO TORRE'
              : 'POKEO + FARM',
        sub: `Meta ${csTargetPerMin}/m`,
        tone: playstyleStance.mode === 'PASSIVE' ? 'warn' : playstyleStance.mode === 'AGGRESSIVE' ? 'ok' : 'primary',
        emoji: playstyleStance.mode === 'PASSIVE' ? '🛡️' : playstyleStance.mode === 'AGGRESSIVE' ? '🔥' : '🌾',
      },
      {
        step: '3. PELEA',
        title:
          playstyleStance.mode === 'AGGRESSIVE'
            ? 'PLACAS / TORRE'
            : playstyleStance.mode === 'PASSIVE'
              ? 'NO CRUCES'
              : 'ATRÁS FRONTLINE',
        sub: playstyleStance.mode === 'PASSIVE' ? 'No regales posición' : 'Pega con rango',
        tone: playstyleStance.mode === 'PASSIVE' ? 'warn' : 'ok',
        emoji: playstyleStance.mode === 'PASSIVE' ? '⚠️' : '🏹',
      },
    );
    combos.push(
      {
        triggerIcon: '🌾',
        trigger: 'Sin visión del jungla rival',
        actionSpellKey: 'Q',
        actionText: 'Farm seguro desde rango',
      },
      {
        triggerChampIconUrl: topThreat?.championIconUrl ?? oppIconUrl,
        trigger: topThreat ? `Espera habilidades de ${topThreat.championName}` : 'Espera iniciación rival',
        actionSpellKey: 'E',
        actionText: 'Reposiciona y pega al cercano',
      },
    );
  }

  const buyVoice =
    shouldBackNow && primaryBuy ? `Empuja y backea por ${primaryBuy.name}. ` : '';
  const threatVoice = topThreat
    ? `Cuídate de ${topThreat.championName}.`
    : 'Mantén buena visión antes de cruzar río.';
  const voiceCue = `${buyVoice}${myRole === 'UTILITY' ? 'Busca ventana de visión en río y protege a tu carry. ' : ''}${threatVoice}`.trim();

  const myLaneKey = myRole === 'TOP' || myRole === 'MIDDLE' || myRole === 'BOTTOM' ? myRole : 'BOTTOM';
  const allyT1Alive = towerState.byLane[myLaneKey].allyT1Alive;

  return {
    shouldBackNow,
    backReasonShort,
    playstyleStance,
    flowSteps,
    visualRouteTitle: `⚔️ CÓMO JUGAR ${myRole === 'UTILITY' ? 'BOT Y PELEAS' : `VS ${oppChamp || 'RIVAL'}`} (VISUAL)`,
    visualRouteType: 'combos',
    combos,
    goalBanner: {
      leftBadge: allyT1Alive ? '🏰 TORRE T1 VIVA' : '⚠️ T1 CAÍDA',
      leftText: allyT1Alive ? 'Si cae no cruces río sin visión' : 'Juega seguro cerca de T2 y agrupa',
      rightBadge: nextObjText,
      tone: allyT1Alive ? 'primary' : 'warn',
    },
    voiceCue,
  };
}

export function computeGankRisk(params: {
  liveData: LiveGameData;
  me: LivePlayer;
  myRole: Role;
  laneDeltas: LanePowerDelta[];
  towerState: TowerStateSummary;
  patchService: PatchSyncService;
}): GankRiskAssessment {
  const { liveData, me, myRole, laneDeltas, towerState, patchService } = params;

  if (myRole === 'JUNGLE') {
    return {
      applicable: false,
      level: 'LOW',
      scorePct: 0,
      enemyJunglerName: null,
      enemyJunglerIconUrl: null,
      enemyJunglerDead: false,
      enemyJunglerRespawnSec: 0,
      headline: '',
      actionTip: '',
      reasons: [],
      voiceWarning: null,
    };
  }

  const gameTimeSec = Math.max(1, Math.floor(liveData.gameData.gameTime));
  const enemies = liveData.allPlayers.filter((p) => p.team !== me.team);
  if (enemies.length === 0) {
    return {
      applicable: true,
      level: 'LOW',
      scorePct: 10,
      enemyJunglerName: null,
      enemyJunglerIconUrl: null,
      enemyJunglerDead: false,
      enemyJunglerRespawnSec: 0,
      headline: 'Sin enemigos activos',
      actionTip: 'Puedes practicar oleadas y combos libremente.',
      reasons: ['Sin rivales en el mapa'],
      voiceWarning: null,
    };
  }

  const alliesForRisk = liveData.allPlayers.filter((p) => p.team === me.team);
  const allyRolesMap = resolveTeamRoles(
    alliesForRisk,
    patchService,
    new Map([[me, myRole]]),
  );
  const enemyRolesMap = resolveTeamRoles(enemies, patchService);

  const enemyJgl = enemies.find((p) => enemyRolesMap.get(p) === 'JUNGLE') ?? null;
  const enemyMid = enemies.find((p) => enemyRolesMap.get(p) === 'MIDDLE') ?? null;
  const myTags = patchService.getChampionTags(me.championName);
  const myLaneDelta = laneDeltas.find((l) => l.role === myRole);
  const oppChampName = myLaneDelta?.enemyChampion ?? '';
  const oppTags = oppChampName ? patchService.getChampionTags(oppChampName) : null;
  const roleLabel =
    myRole === 'TOP' ? 'Top' : myRole === 'MIDDLE' ? 'Mid' : myRole === 'BOTTOM' ? 'Bot' : 'línea Bot';

  const mySide: 'TOP' | 'BOT' | 'MID' =
    myRole === 'TOP' ? 'TOP' : myRole === 'BOTTOM' || myRole === 'UTILITY' ? 'BOT' : 'MID';

  // Map known player names to their lane side for kill-event side inference (shared by enemy & ally jungler checks)
  const sideByPlayerName = new Map<string, 'TOP' | 'BOT' | 'MID'>();
  for (const [p, r] of [...allyRolesMap.entries(), ...enemyRolesMap.entries()]) {
    const s: 'TOP' | 'BOT' | 'MID' | null =
      r === 'TOP' ? 'TOP' : r === 'BOTTOM' || r === 'UTILITY' ? 'BOT' : r === 'MIDDLE' ? 'MID' : null;
    if (!s) continue;
    if (p.summonerName) sideByPlayerName.set(p.summonerName, s);
    if (p.riotIdGameName) sideByPlayerName.set(p.riotIdGameName, s);
  }

  const reasons: string[] = [];
  let score = 30;

  if (enemyJgl?.isDead) {
    const respawnSec = Math.max(0, Math.ceil(enemyJgl.respawnTimer || 0));
    score = 15;
    reasons.push(`💀 ${enemyJgl.championName} muerto${respawnSec > 0 ? ` (${respawnSec}s)` : ''}`);

    if (
      myRole !== 'MIDDLE' &&
      enemyMid &&
      !enemyMid.isDead &&
      patchService.getChampionTags(enemyMid.championName).hasMobility &&
      enemyMid.scores.kills - enemyMid.scores.deaths >= 3
    ) {
      score += 20;
      reasons.push(`🔥 ${enemyMid.championName} Mid puede rotar`);
    }
  } else {
    const jglNames = new Set(
      enemyJgl ? [enemyJgl.summonerName, enemyJgl.riotIdGameName].filter(Boolean) as string[] : [],
    );

    let lastJglEventTime = -999;
    let seenOppositeSide = false;
    let seenSameSide = false;

    for (const ev of liveData.events?.Events ?? []) {
      const ageSec = gameTimeSec - ev.EventTime;
      if (ageSec < -2 || ageSec > 120) continue;

      const involvesJgl =
        jglNames.size > 0 &&
        ((ev.KillerName && jglNames.has(ev.KillerName)) || Boolean(ev.Assisters?.some((a) => jglNames.has(a))));

      if (involvesJgl && ev.EventTime > lastJglEventTime) {
        lastJglEventTime = ev.EventTime;
      }

      if (ageSec > 35) continue;

      if (ev.EventName === 'DragonKill' && (involvesJgl || enemyJgl)) {
        if (mySide === 'TOP') seenOppositeSide = true;
        else if (mySide === 'BOT') seenSameSide = true;
      } else if ((ev.EventName === 'HeraldKill' || ev.EventName === 'HordeKill' || ev.EventName === 'BaronKill') && (involvesJgl || enemyJgl)) {
        if (mySide === 'BOT') seenOppositeSide = true;
        else if (mySide === 'TOP') seenSameSide = true;
      } else if (ev.EventName === 'ChampionKill' && involvesJgl) {
        const victimSide = ev.VictimName ? sideByPlayerName.get(ev.VictimName) : null;
        if (victimSide) {
          if (victimSide === mySide) seenSameSide = true;
          else if ((mySide === 'TOP' && victimSide === 'BOT') || (mySide === 'BOT' && victimSide === 'TOP')) {
            seenOppositeSide = true;
          }
        }
      }
    }

    if (enemyJgl) {
      if (seenOppositeSide && !seenSameSide) {
        score -= 22;
        reasons.push(`👁️ ${enemyJgl.championName} visto lado opuesto`);
      } else if (seenSameSide) {
        score += 32;
        reasons.push(`🚨 ${enemyJgl.championName} cerca de tu lado`);
      }

      if (gameTimeSec >= 165 && gameTimeSec <= 245) {
        score += 26;
        reasons.push('⏱️ Ventana primer clear (2:45-4:00)');
      }

      if (enemyJgl.level >= 6 && gameTimeSec >= 330 && gameTimeSec <= 480) {
        score += 18;
        reasons.push(`⚡ ${enemyJgl.championName} ya tiene R (Nv ${enemyJgl.level})`);
      }

      if (gameTimeSec >= 165 && !seenOppositeSide && !seenSameSide && gameTimeSec - lastJglEventTime > 45) {
        score += 14;
        reasons.push(`🌫️ ${enemyJgl.championName} sin rastro`);
      }

      const jglTags = patchService.getChampionTags(enemyJgl.championName);
      if (jglTags.hasHardCC || jglTags.hasMobility) {
        score += 8;
      }
    }

    const myLaneKey = myRole === 'TOP' || myRole === 'MIDDLE' || myRole === 'BOTTOM' ? myRole : 'BOTTOM';
    if (!towerState.byLane[myLaneKey].allyT1Alive) {
      score += 20;
      reasons.push('🏰 Sin Torre T1 (río peligroso)');
    }

    if (myLaneDelta?.status === 'WINNING') {
      score += 10;
      reasons.push('🌊 Vas ganando (posible gank rival)');
    }

    if (oppTags?.hasHardCC) {
      score += 10;
      reasons.push(`⛓️ ${oppChampName} tiene CC para setup`);
    }

    if (!myTags.hasMobility) {
      score += 8;
      reasons.push('🐢 Sin movilidad de escape');
    }

    const maxHp = Math.max(1, liveData.activePlayer.championStats.maxHealth || 1);
    const hpRatio = (liveData.activePlayer.championStats.currentHealth || maxHp) / maxHp;
    if (!me.isDead && hpRatio < 0.65) {
      score += 12;
      reasons.push('❤️ Vida baja (riesgo de dive)');
    }

    const mins = Math.max(1, gameTimeSec / 60);
    if (gameTimeSec >= 240 && me.scores.wardScore < mins * 0.55) {
      score += 8;
      reasons.push('👁️ Poca visión en río');
    }

    if (
      myRole !== 'MIDDLE' &&
      enemyMid &&
      !enemyMid.isDead &&
      patchService.getChampionTags(enemyMid.championName).hasMobility &&
      enemyMid.scores.kills - enemyMid.scores.deaths >= 3
    ) {
      score += 14;
      reasons.push(`🔥 ${enemyMid.championName} Mid puede rotar`);
    }

    if (gameTimeSec < 155) {
      score = Math.min(score, 25);
      reasons.unshift('🌲 Jungla en primeros campamentos');
    }
  }

  const scorePct = Math.max(5, Math.min(95, Math.round(score)));
  const level: GankRiskAssessment['level'] = scorePct >= 68 ? 'HIGH' : scorePct >= 42 ? 'MEDIUM' : 'LOW';
  const jglName = enemyJgl?.championName ?? 'el jungla rival';

  const headline =
    level === 'HIGH'
      ? `ALTO RIESGO DE GANK (${scorePct}%)`
      : level === 'MEDIUM'
        ? `RIESGO MODERADO (${scorePct}%)`
        : `RIESGO BAJO (${scorePct}%)`;

  const actionTip =
    level === 'HIGH'
      ? `NO te sobreextiendas en ${roleLabel}: juega cerca de tu torre y wardea río.`
      : level === 'MEDIUM'
        ? `Pon centinela en río antes de empujar contra ${oppChampName || 'tu rival'}.`
        : enemyJgl?.isDead
          ? `${jglName} está muerto: ventana segura para empujar o sacar placas.`
          : `Ventana relativamente segura, pero vigila el minimapa.`;

  const voiceWarning =
    level === 'HIGH'
      ? `Cuidado en ${roleLabel}, riesgo alto de gank de ${jglName}. No te sobreextiendas sin visión.`
      : null;

  // Ally Jungler gank window assessment (100% Riot Vanguard-safe live signals)
  const allyJgl =
    alliesForRisk.find((p) => p !== me && allyRolesMap.get(p) === 'JUNGLE') ?? null;

  let allyJungler: AllyGankWindow | null = null;
  if (allyJgl) {
    const allyRespawnSec = allyJgl.isDead ? Math.max(0, Math.ceil(allyJgl.respawnTimer || 0)) : 0;
    const allyJglTags = patchService.getChampionTags(allyJgl.championName);
    const allyNames = new Set([allyJgl.summonerName, allyJgl.riotIdGameName].filter(Boolean) as string[]);

    let allySeenSameSide = false;
    let allySeenOppositeSide = false;
    for (const ev of liveData.events?.Events ?? []) {
      const ageSec = gameTimeSec - ev.EventTime;
      if (ageSec < -2 || ageSec > 40) continue;
      const involvesAlly =
        allyNames.size > 0 &&
        ((ev.KillerName && allyNames.has(ev.KillerName)) || Boolean(ev.Assisters?.some((a) => allyNames.has(a))));
      if (!involvesAlly) continue;

      if (ev.EventName === 'DragonKill') {
        if (mySide === 'BOT') allySeenSameSide = true;
        else if (mySide === 'TOP') allySeenOppositeSide = true;
      } else if (ev.EventName === 'HordeKill' || ev.EventName === 'HeraldKill' || ev.EventName === 'BaronKill') {
        if (mySide === 'TOP') allySeenSameSide = true;
        else if (mySide === 'BOT') allySeenOppositeSide = true;
      } else if (ev.EventName === 'ChampionKill') {
        const victimSide = ev.VictimName ? sideByPlayerName.get(ev.VictimName) : null;
        if (victimSide) {
          if (victimSide === mySide) allySeenSameSide = true;
          else if ((mySide === 'TOP' && victimSide === 'BOT') || (mySide === 'BOT' && victimSide === 'TOP')) {
            allySeenOppositeSide = true;
          }
        }
      }
    }

    const baseSetup = myLaneDelta?.gankSetupScore ?? 55;
    const setupScorePct = Math.max(
      10,
      Math.min(
        95,
        Math.round(
          baseSetup + (allyJglTags.hasHardCC ? 10 : 0) + (allyJgl.level >= 6 ? 8 : 0) + (myTags.hasHardCC ? 8 : 0),
        ),
      ),
    );

    let status: AllyGankWindow['status'];
    let badge: string;
    let allyTip: string;

    if (allyJgl.isDead) {
      status = 'DEAD';
      badge = `💀 TU JG MUERTO${allyRespawnSec > 0 ? ` (${allyRespawnSec}s)` : ''}`;
      allyTip = `${allyJgl.championName} está muerto — juega solo sin forzar peleas.`;
    } else if (allySeenOppositeSide && !allySeenSameSide) {
      status = 'BUSY_OTHER_SIDE';
      badge = '🧭 TU JG EN OTRO LADO';
      allyTip = `${allyJgl.championName} fue visto en el lado opuesto — no esperes gank ahora.`;
    } else if (myLaneDelta?.status === 'DANGER_1V2') {
      status = 'DANGER_1V2';
      badge = '⚠️ NO LLAMES (1v2)';
      allyTip = `Rival muy fuerte en ${roleLabel} — no pidas gank a ${allyJgl.championName} sin apoyo extra.`;
    } else if (allySeenSameSide || setupScorePct >= 62 || (allyJgl.level >= 6 && allyJglTags.hasHardCC)) {
      status = 'READY';
      badge = allySeenSameSide ? '🤝 TU JG EN TU LADO' : '🤝 VENTANA GANK ALIADO';
      allyTip = allySeenSameSide
        ? `${allyJgl.championName} está jugando tu lado — prepara la oleada y CC para gank en ${roleLabel}.`
        : `Deja que empujen y pingea a ${allyJgl.championName} (Nv ${allyJgl.level}) — ${setupScorePct}% setup en ${roleLabel}.`;
    } else {
      status = 'FARMING';
      badge = '🌲 TU JG FARMEANDO';
      allyTip = `${allyJgl.championName} (Nv ${allyJgl.level}) en ciclo de jungla — baja vida al rival para abrir gank.`;
    }

    allyJungler = {
      championName: allyJgl.championName,
      iconUrl: patchService.getChampionIconUrl(allyJgl.championName),
      isDead: Boolean(allyJgl.isDead),
      respawnSec: allyRespawnSec,
      level: allyJgl.level,
      status,
      nearMySide: allySeenSameSide,
      setupScorePct,
      badge,
      actionTip: allyTip,
    };
  }

  return {
    applicable: true,
    level,
    scorePct,
    enemyJunglerName: enemyJgl?.championName ?? null,
    enemyJunglerIconUrl: enemyJgl ? patchService.getChampionIconUrl(enemyJgl.championName) : null,
    enemyJunglerDead: Boolean(enemyJgl?.isDead),
    enemyJunglerRespawnSec: enemyJgl?.isDead ? Math.max(0, Math.ceil(enemyJgl.respawnTimer || 0)) : 0,
    allyJungler,
    headline,
    actionTip,
    reasons: reasons.slice(0, 3),
    voiceWarning,
  };
}

export function computeObjectiveTimers(liveData: LiveGameData): {
  objectiveTimers: ObjectiveTimerEntry[];
  baronBuff: BaronBuffState | null;
  voiceAlert: string | null;
} {
  const gameTime = Math.max(0, Math.floor(liveData.gameData.gameTime));
  const events = liveData.events?.Events ?? [];
  const timers: ObjectiveTimerEntry[] = [];
  let voiceAlert: string | null = null;

  const fmtCountdown = (sec: number): string => {
    const s = Math.max(0, Math.ceil(sec));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${m}:${String(r).padStart(2, '0')}`;
  };

  // 1. Dragon timer (first spawn 5:00 = 300s, respawn 5:00 = 300s)
  const dragonKills = events.filter((e) => e.EventName === 'DragonKill');
  const lastDragon = dragonKills[dragonKills.length - 1];
  const nextDragonAt = lastDragon ? Math.floor(lastDragon.EventTime) + 300 : 300;
  const dragonRem = nextDragonAt - gameTime;
  if (dragonRem <= 0) {
    timers.push({
      id: 'dragon',
      label: 'Dragón',
      icon: '🐉',
      status: 'UP',
      remainingSec: 0,
      formattedTime: 'VIVO',
      tone: 'warn',
    });
  } else {
    const soon = dragonRem <= 50;
    timers.push({
      id: 'dragon',
      label: 'Dragón',
      icon: '🐉',
      status: soon ? 'SPAWNING_SOON' : 'COUNTDOWN',
      remainingSec: dragonRem,
      formattedTime: fmtCountdown(dragonRem),
      tone: soon ? 'warn' : 'primary',
    });
    if (dragonRem >= 35 && dragonRem <= 50) {
      voiceAlert = `Dragón en ${dragonRem} segundos. Busca back para gastar oro y preparar visión.`;
    }
  }

  // 2. Top pit: Voidgrubs (6:00) -> Herald (14:00) -> Baron (20:00, respawn 6:00)
  const baronKills = events.filter((e) => e.EventName === 'BaronKill');
  const lastBaron = baronKills[baronKills.length - 1];
  let baronBuff: BaronBuffState | null = null;

  if (lastBaron && gameTime - lastBaron.EventTime < 180) {
    const buffRem = Math.max(0, Math.floor(180 - (gameTime - lastBaron.EventTime)));
    const killerPlayer = liveData.allPlayers.find(
      (p) =>
        p.summonerName === lastBaron.KillerName ||
        p.riotIdGameName === lastBaron.KillerName,
    );
    const buffTeam: 'ORDER' | 'CHAOS' | 'UNKNOWN' = killerPlayer?.team ?? 'UNKNOWN';
    const deadAfterBaron = new Set(
      events
        .filter((e) => e.EventName === 'ChampionKill' && e.EventTime > lastBaron.EventTime && e.VictimName)
        .map((e) => e.VictimName!),
    );
    const holders =
      buffTeam !== 'UNKNOWN'
        ? liveData.allPlayers
            .filter(
              (p) =>
                p.team === buffTeam &&
                !p.isDead &&
                !deadAfterBaron.has(p.summonerName) &&
                (!p.riotIdGameName || !deadAfterBaron.has(p.riotIdGameName)),
            )
            .map((p) => p.championName)
        : [];

    baronBuff = {
      active: buffRem > 0,
      remainingSec: buffRem,
      team: buffTeam,
      holders,
    };

    timers.push({
      id: 'baron_buff',
      label: 'Buff Barón',
      icon: '🟣',
      status: 'ACTIVE_BUFF',
      remainingSec: buffRem,
      formattedTime: fmtCountdown(buffRem),
      detail: holders.length > 0 ? `${holders.length} activos` : undefined,
      tone: 'warn',
    });
  } else if (gameTime >= 1140 || lastBaron) {
    const nextBaronAt = lastBaron ? Math.floor(lastBaron.EventTime) + 360 : 1200;
    const baronRem = nextBaronAt - gameTime;
    if (baronRem <= 0) {
      timers.push({
        id: 'baron',
        label: 'Barón',
        icon: '🟣',
        status: 'UP',
        remainingSec: 0,
        formattedTime: 'VIVO',
        tone: 'warn',
      });
    } else {
      const soon = baronRem <= 50;
      timers.push({
        id: 'baron',
        label: 'Barón',
        icon: '🟣',
        status: soon ? 'SPAWNING_SOON' : 'COUNTDOWN',
        remainingSec: baronRem,
        formattedTime: fmtCountdown(baronRem),
        tone: soon ? 'warn' : 'primary',
      });
      if (!voiceAlert && baronRem >= 35 && baronRem <= 50) {
        voiceAlert = `Barón en ${baronRem} segundos. Prepara visión en río superior y limpia oleadas.`;
      }
    }
  } else if (gameTime < 840) {
    const hordeKills = events.filter((e) => e.EventName === 'HordeKill');
    if (hordeKills.length < 3) {
      const grubsRem = 360 - gameTime;
      timers.push({
        id: 'voidgrubs',
        label: 'Larvas',
        icon: '🪲',
        status: grubsRem <= 0 ? 'UP' : grubsRem <= 50 ? 'SPAWNING_SOON' : 'COUNTDOWN',
        remainingSec: Math.max(0, grubsRem),
        formattedTime: grubsRem <= 0 ? 'VIVAS' : fmtCountdown(grubsRem),
        tone: grubsRem <= 50 ? 'warn' : 'primary',
      });
    } else {
      const heraldRem = 840 - gameTime;
      timers.push({
        id: 'herald',
        label: 'Heraldo',
        icon: '👁️',
        status: heraldRem <= 50 ? 'SPAWNING_SOON' : 'COUNTDOWN',
        remainingSec: Math.max(0, heraldRem),
        formattedTime: fmtCountdown(heraldRem),
        tone: heraldRem <= 50 ? 'warn' : 'primary',
      });
    }
  } else {
    const heraldKilled = events.some((e) => e.EventName === 'HeraldKill');
    if (!heraldKilled) {
      timers.push({
        id: 'herald',
        label: 'Heraldo',
        icon: '👁️',
        status: 'UP',
        remainingSec: 0,
        formattedTime: 'VIVO',
        tone: 'warn',
      });
    }
  }

  // 3. Inhibitor respawns (5:00 = 300s)
  const inhibKills = events.filter((e) => e.EventName === 'InhibKilled');
  const latestInhibByKey = new Map<string, number>();
  for (const ev of inhibKills) {
    const key = ev.InhibKilled ?? ev.TurretKilled ?? `inhib_${ev.EventID}`;
    latestInhibByKey.set(key, ev.EventTime);
  }
  for (const [key, killTime] of latestInhibByKey.entries()) {
    const rem = Math.floor(killTime) + 300 - gameTime;
    if (rem > 0) {
      const laneTag =
        key.includes('_L_') || key.includes('_L0_')
          ? 'Top'
          : key.includes('_C_') || key.includes('_L1_')
            ? 'Mid'
            : key.includes('_R_') || key.includes('_L2_')
              ? 'Bot'
              : '';
      timers.push({
        id: `inhib_${key}`,
        label: laneTag ? `Inhib ${laneTag}` : 'Inhibidor',
        icon: '💎',
        status: rem <= 45 ? 'SPAWNING_SOON' : 'COUNTDOWN',
        remainingSec: rem,
        formattedTime: fmtCountdown(rem),
        tone: rem <= 45 ? 'warn' : 'ok',
      });
    }
  }

  // 4. Nexus Turret respawns (3:00 = 180s in modern LoL)
  const nexusTurretKills = events.filter(
    (e) =>
      e.EventName === 'TurretKilled' &&
      typeof e.TurretKilled === 'string' &&
      /_C_0[12]_|_P[45]_|Nexus/i.test(e.TurretKilled),
  );
  const latestNexusByKey = new Map<string, number>();
  for (const ev of nexusTurretKills) {
    latestNexusByKey.set(ev.TurretKilled!, ev.EventTime);
  }
  for (const [key, killTime] of latestNexusByKey.entries()) {
    const rem = Math.floor(killTime) + 180 - gameTime;
    if (rem > 0) {
      timers.push({
        id: `nexus_${key}`,
        label: 'Torre Nexo',
        icon: '🏰',
        status: rem <= 30 ? 'SPAWNING_SOON' : 'COUNTDOWN',
        remainingSec: rem,
        formattedTime: fmtCountdown(rem),
        tone: rem <= 30 ? 'warn' : 'ok',
      });
    }
  }

  return { objectiveTimers: timers.slice(0, 5), baronBuff, voiceAlert };
}

export function computeMatchupLevelPlan(
  me: LivePlayer,
  myRole: Role,
  laneDeltas: LanePowerDelta[],
  patchService: PatchSyncService,
  opggBuild?: OpggChampionBuild | null,
): MatchupLevelPlan | null {
  const myLane = laneDeltas.find((l) => l.role === myRole);
  const enemyName = myLane?.enemyChampion;
  if (!enemyName || enemyName === 'Desconocido') return null;

  const myTags = patchService.getChampionTags(me.championName);
  const enemyTags = patchService.getChampionTags(enemyName);
  const weakCounterHit = opggBuild?.weakCounters?.find((w) => normKey(w.championName) === normKey(enemyName));

  let difficulty: MatchupLevelPlan['difficulty'] = 'SKILL';
  if (weakCounterHit && weakCounterHit.counterWinRatePct >= 52) {
    difficulty = 'TOUGH';
  } else if (myTags.scaling === 'EARLY' && enemyTags.scaling === 'LATE') {
    difficulty = 'FAVORABLE';
  } else if (myTags.scaling === 'LATE' && enemyTags.scaling === 'EARLY') {
    difficulty = 'TOUGH';
  }

  const difficultyBadge =
    difficulty === 'TOUGH'
      ? weakCounterHit
        ? `⚠️ Counter (${weakCounterHit.counterWinRatePct}% WR rival)`
        : '⚠️ Matchup Difícil'
      : difficulty === 'FAVORABLE'
        ? '✅ Ventaja Early'
        : '⚖️ Matchup de Habilidad';

  const lv1to3 =
    difficulty === 'TOUGH'
      ? `Prioriza farmear seguro y mantener la oleada cerca de tu torre; evita trades largos contra ${enemyName}.`
      : difficulty === 'FAVORABLE'
        ? `Busca presión de oleada y trades cortos al subir a Nv 2 antes que ${enemyName}.`
        : `Intercambia solo cuando ${enemyName} gaste su habilidad principal en minions; controla el rebote de oleada.`;

  const lv6Spike =
    enemyTags.hasHardCC
      ? `Cuidado al Nv 6: ${enemyName} tiene all-in con CC duro. Guarda movilidad o Flash para su combo.`
      : myTags.scaling === 'EARLY'
        ? `Al Nv 6 tienes ventana fuerte de kill o roam; fuerza pelea si tienes ventaja de vida.`
        : `Al Nv 6 respeta su definitiva y prioriza push limpio para rotar con tu jungla.`;

  const firstItemSpike =
    myTags.scaling === 'LATE'
      ? `Tu pico real llega en 1-2 ítems; si sales parejo en CS de línea, escalas mejor que ${enemyName}.`
      : enemyTags.isTank
        ? `Con tu 1er ítem prioriza trades sostenidos o penetración; no desperdicies todo tu burst en su armadura.`
        : `Con 1er ítem completo busca forzar peleas en río/objetivos antes de que ${enemyName} cierre su core.`;

  const keyThreatTip = enemyTags.highHealing
    ? `🩸 ${enemyName} se cura mucho: contempla Cortacuras (800g) si empatas o vas detrás.`
    : enemyTags.hasHardCC
      ? `⛓️ Respeta el CC de ${enemyName}: no sobreextiendas sin visión del jungla rival.`
      : enemyTags.hasMobility
        ? `💨 ${enemyName} tiene alta movilidad: guarda tu CC/engage para cuando gaste su dash.`
        : `🎯 Trackea sus cooldowns clave y castiga cada vez que falle su poke.`;

  return {
    myChampion: me.championName,
    enemyChampion: enemyName,
    enemyIconUrl: patchService.getChampionIconUrl(enemyName),
    role: myRole,
    difficulty,
    difficultyBadge,
    lv1to3,
    lv6Spike,
    firstItemSpike,
    keyThreatTip,
  };
}

export function computeLobbyScouting(
  liveData: LiveGameData,
  me: LivePlayer,
  patchService: PatchSyncService,
): LobbyScoutEntry[] {
  const enemies = liveData.allPlayers.filter((p) => p.team !== me.team);
  return enemies.map((e) => {
    const role = inferLivePlayerRole(e, patchService);
    const champTags = patchService.getChampionTags(e.championName);
    const tags: string[] = [];

    if (e.scores.kills >= 4 && e.scores.kills >= e.scores.deaths + 2) {
      tags.push(`🔥 Fed (${e.scores.kills}/${e.scores.deaths})`);
    } else if (e.scores.deaths >= 4 && e.scores.kills <= 1) {
      tags.push(`❄️ Atrás (${e.scores.kills}/${e.scores.deaths})`);
    }
    if (champTags.scaling === 'EARLY') tags.push('⚔️ Agresivo Early');
    else if (champTags.scaling === 'LATE') tags.push('📈 Escala Late');
    if (champTags.highHealing) tags.push('🩸 Curación Alta');
    if (champTags.hasHardCC) tags.push('⛓️ CC Duro');
    if (champTags.isTank) tags.push('🛡️ Tanque');

    const threatLevel: LobbyScoutEntry['threatLevel'] =
      e.scores.kills >= 4 && e.scores.kills >= e.scores.deaths + 2
        ? 'HIGH'
        : e.scores.kills >= 2 || champTags.hasHardCC
          ? 'MEDIUM'
          : 'LOW';

    return {
      championName: e.championName,
      role,
      iconUrl: patchService.getChampionIconUrl(e.championName),
      threatLevel,
      tags: tags.slice(0, 3),
    };
  });
}

export function computeDynamicTacticalEvents(params: {
  liveData: LiveGameData;
  me: LivePlayer;
  myRole: Role;
  laneDeltas: LanePowerDelta[];
  gankRisk: GankRiskAssessment;
  objectiveTimers: ObjectiveTimerEntry[];
  tacticalPlan: GlanceableTacticalPlan;
  patchService: PatchSyncService;
  tracker: LiveTrackerContext;
}): TacticalVoiceEvent[] {
  const { liveData, me, myRole, laneDeltas, gankRisk, objectiveTimers, tacticalPlan, patchService, tracker } = params;
  const gameTimeSec = Math.max(1, Math.floor(liveData.gameData.gameTime));
  const events: TacticalVoiceEvent[] = [];

  if (!tracker.telemetry || tracker.telemetry.championName !== me.championName) {
    tracker.telemetry = {
      championName: me.championName,
      lastGameTimeSec: gameTimeSec,
      myCsSamples: [],
      enemySnapshots: {},
      myPrevLevel: me.level,
      rivalPrevLevel: 0,
      lastSpottedJglAt: -999,
      lastSpottedJglCs: 0,
      firedEventCooldowns: {},
    };
  }
  const tel = tracker.telemetry;

  const canFire = (key: string, cooldownSec: number): boolean => {
    const last = tel.firedEventCooldowns[key] ?? -999;
    return gameTimeSec - last >= cooldownSec;
  };
  const emitEvent = (ev: Omit<TacticalVoiceEvent, 'gameTimeSec'>) => {
    if (!canFire(ev.id, ev.cooldownSec)) return;
    tel.firedEventCooldowns[ev.id] = gameTimeSec;
    events.push({ ...ev, gameTimeSec });
  };

  const enemies = liveData.allPlayers.filter((p) => p.team !== me.team);
  const enemyRoles = resolveTeamRoles(enemies, patchService);
  const enemyJgl = enemies.find((p) => enemyRoles.get(p) === 'JUNGLE') ?? null;
  const enemyMid = enemies.find((p) => enemyRoles.get(p) === 'MIDDLE') ?? null;
  const myLaneDelta = laneDeltas.find((l) => l.role === myRole) ?? null;
  const rivalPlayer = myLaneDelta
    ? enemies.find((p) => p.championName === myLaneDelta.enemyChampion) ?? null
    : null;

  // Inspect enemy CS / item / level deltas (Fog-of-War reveal pings!)
  for (const e of enemies) {
    const k = normKey(e.championName);
    const eRole = enemyRoles.get(e) ?? 'UNKNOWN';
    const eCs = e.scores.creepScore;
    const eGold = getPlayerItemGold(e, patchService);
    const prev = tel.enemySnapshots[k];

    if (!prev) {
      tel.enemySnapshots[k] = {
        championName: e.championName,
        role: eRole,
        lastCs: eCs,
        lastCsChangedAt: gameTimeSec,
        lastItemGold: eGold,
        lastItemChangedAt: gameTimeSec,
        lastLevel: e.level,
        wasDead: Boolean(e.isDead),
      };
      continue;
    }

    // 1. JUNGLER_SPOTTED via Fog-of-War CS jump (>= 2 CS)
    if (enemyJgl && e === enemyJgl && !e.isDead && !me.isDead && eCs - prev.lastCs >= 2 && gameTimeSec >= 100) {
      const camps = Math.max(1, Math.round(eCs / 4));
      tel.lastSpottedJglAt = gameTimeSec;
      tel.lastSpottedJglCs = eCs;
      const reasonMsg = `${e.championName} CS saltó ${prev.lastCs} → ${eCs} (~${camps} campos)`;
      gankRisk.reasons = [`👁️ ${e.championName} asomó en visión (${eCs} CS)`, ...gankRisk.reasons].slice(0, 3);
      emitEvent({
        id: `jgl_spot_${k}`,
        category: 'JUNGLER_SPOTTED',
        priority: 88,
        text: `Ojo, ${e.championName} pisó visión, ${camps} campos.`,
        reason: reasonMsg,
        cooldownSec: 35,
      });
    }

    if (eCs !== prev.lastCs) {
      prev.lastCs = eCs;
      prev.lastCsChangedAt = gameTimeSec;
    }
    if (eGold !== prev.lastItemGold) {
      prev.lastItemGold = eGold;
      prev.lastItemChangedAt = gameTimeSec;
    }
    prev.lastLevel = e.level;
    prev.wasDead = Boolean(e.isDead);
    prev.role = eRole;
  }

  // 2. OVEREXTENDED: fast wave push (+5 CS in 14s) + low HP/mana + missing enemy jungler
  if (myRole !== 'JUNGLE' && !me.isDead && gameTimeSec >= 165) {
    const stats = liveData.activePlayer.championStats;
    const maxHp = Math.max(1, stats?.maxHealth ?? 1);
    const hpRatio = (stats?.currentHealth ?? maxHp) / maxHp;
    const maxRes = Math.max(0, stats?.resourceMax ?? 0);
    const manaRatio = maxRes > 0 ? (stats?.resourceValue ?? maxRes) / maxRes : 1;
    const sampleWindow = tel.myCsSamples.filter((s) => gameTimeSec - s.t <= 14);
    const oldest = sampleWindow[0];
    const csGained = oldest ? me.scores.creepScore - oldest.cs : 0;
    const lowResources = hpRatio < 0.48 || (maxRes > 0 && manaRatio < 0.22);
    const jglMissing = Boolean(
      enemyJgl &&
        !enemyJgl.isDead &&
        !gankRisk.reasons.some((r) => r.includes('lado opuesto')) &&
        gameTimeSec - tel.lastSpottedJglAt >= 35,
    );

    if (csGained >= 5 && lowResources && jglMissing) {
      gankRisk.scorePct = Math.min(95, gankRisk.scorePct + 12);
      gankRisk.level = gankRisk.scorePct >= 68 ? 'HIGH' : gankRisk.scorePct >= 42 ? 'MEDIUM' : 'LOW';
      emitEvent({
        id: `overext_${myRole}`,
        category: 'OVEREXTENDED',
        priority: 86,
        text: 'Empujaste sin recursos, retrocede y cubre río.',
        reason: `+${csGained} CS en ≤14s con ${Math.round(hpRatio * 100)}% HP / ${Math.round(manaRatio * 100)}% maná y JG sin rastro.`,
        cooldownSec: 55,
      });
    }
  }

  // 3 & 4. LEVEL_SPIKE_RIVAL / LEVEL_SPIKE_ME (Lv 2, 3, 6)
  if (myRole !== 'JUNGLE' && rivalPlayer && !me.isDead) {
    const spikeLevels = new Set([2, 3, 6]);
    const rivalPrev = tel.rivalPrevLevel > 0 ? tel.rivalPrevLevel : rivalPlayer.level;
    const myPrev = tel.myPrevLevel > 0 ? tel.myPrevLevel : me.level;

    if (rivalPlayer.level > rivalPrev && spikeLevels.has(rivalPlayer.level) && me.level < rivalPlayer.level) {
      emitEvent({
        id: `spike_rival_${rivalPlayer.level}`,
        category: 'LEVEL_SPIKE_RIVAL',
        priority: 84,
        text: `${rivalPlayer.championName} subió al ${rivalPlayer.level}, respeta rango.`,
        reason: `${rivalPlayer.championName} alcanzó Nv ${rivalPlayer.level} mientras tú estás Nv ${me.level}.`,
        cooldownSec: 45,
      });
    } else if (me.level > myPrev && spikeLevels.has(me.level) && me.level > rivalPlayer.level) {
      emitEvent({
        id: `spike_me_${me.level}`,
        category: 'LEVEL_SPIKE_ME',
        priority: 76,
        text: `Sacas nivel ${me.level} a ${rivalPlayer.championName}, busca tradeo.`,
        reason: `Ventaja de pico Nv ${me.level} vs Nv ${rivalPlayer.level} (${rivalPlayer.championName}).`,
        cooldownSec: 45,
      });
    }
    tel.rivalPrevLevel = rivalPlayer.level;
  }
  tel.myPrevLevel = me.level;

  // 5. ENEMY_MIA (Mid enemy alive with >= 15 CS and frozen CS >= 24s)
  if (
    (myRole === 'TOP' || myRole === 'BOTTOM' || myRole === 'UTILITY') &&
    !me.isDead &&
    enemyMid &&
    !enemyMid.isDead &&
    gameTimeSec >= 210 &&
    gameTimeSec <= 960
  ) {
    const midSnap = tel.enemySnapshots[normKey(enemyMid.championName)];
    if (midSnap && midSnap.lastCs >= 15 && gameTimeSec - midSnap.lastCsChangedAt >= 24) {
      const missingSec = Math.round(gameTimeSec - midSnap.lastCsChangedAt);
      emitEvent({
        id: `mia_mid_${normKey(enemyMid.championName)}`,
        category: 'ENEMY_MIA',
        priority: 74,
        text: 'Mid rival desaparecido, vigila río.',
        reason: `${enemyMid.championName} (Mid) vivo sin sumar CS por ${missingSec}s (último: ${midSnap.lastCs} CS).`,
        cooldownSec: 60,
      });
    }
  }

  // 6. OBJECTIVE_SETUP (Dragon / Voidgrubs / Herald in 30..50s with >= 900g unspent)
  const currentGold = Math.floor(liveData.activePlayer.currentGold);
  if (!me.isDead && currentGold >= 900) {
    const upcoming = objectiveTimers.find(
      (t) =>
        (t.id === 'dragon' || t.id === 'grubs' || t.id === 'herald' || t.id === 'baron') &&
        t.remainingSec >= 30 &&
        t.remainingSec <= 50,
    );
    if (upcoming) {
      emitEvent({
        id: `obj_setup_${upcoming.id}_${Math.floor(gameTimeSec / 180)}`,
        category: 'OBJECTIVE_SETUP',
        priority: 72,
        text: `${upcoming.label} en cuarenta segundos, empuja y compra.`,
        reason: `${upcoming.label} aparece en ${upcoming.remainingSec}s y llevas ${currentGold}g sin gastar.`,
        cooldownSec: 90,
      });
    }
  }

  // 7. STANCE_SHIFT (AGGRESSIVE <-> PASSIVE)
  const stanceMode = tacticalPlan.playstyleStance?.mode;
  const lastStanceKey = 'last_stance_mode';
  const prevStanceVal = (tracker as unknown as Record<string, string | undefined>)[lastStanceKey];
  if (stanceMode) {
    if (
      prevStanceVal &&
      prevStanceVal !== stanceMode &&
      ((prevStanceVal === 'AGGRESSIVE' && stanceMode === 'PASSIVE') ||
        (prevStanceVal === 'PASSIVE' && stanceMode === 'AGGRESSIVE'))
    ) {
      emitEvent({
        id: `stance_${stanceMode}`,
        category: 'STANCE_SHIFT',
        priority: 68,
        text:
          stanceMode === 'PASSIVE'
            ? 'Cambia a pasivo, protege vida.'
            : 'Ventaja tuya, juega agresivo.',
        reason: tacticalPlan.playstyleStance?.reason || `Transición ${prevStanceVal} → ${stanceMode}.`,
        cooldownSec: 90,
      });
    }
    (tracker as unknown as Record<string, string | undefined>)[lastStanceKey] = stanceMode;
  }

  return events.sort((a, b) => b.priority - a.priority);
}

export function buildGameMathSnapshot(
  liveData: LiveGameData,
  patchService: PatchSyncService,
  trackerOrHistory?: SkillKey[] | LiveTrackerContext,
  opggService?: OpggMetaService,
): GameMathSnapshot {
  const tracker: LiveTrackerContext = Array.isArray(trackerOrHistory)
    ? { spentSkillHistory: trackerOrHistory }
    : (trackerOrHistory ?? {});
  const spentSkillHistory = tracker.spentSkillHistory;

  const me = findActivePlayer(liveData);
  const allies = liveData.allPlayers.filter((p) => p.team === me.team);
  const enemies = liveData.allPlayers.filter((p) => p.team !== me.team);
  const allyRoles = resolveTeamRoles(allies, patchService);
  const manualRole = tracker.manualRoleOverride;
  const meCannotBeJungle = hasSummonerSpellsInfo(me) && !playerHasSmite(me);
  const explicitMePos = normalizeRole(me.position);
  const inheritedLcuRole =
    tracker.inheritedLcuRole &&
    tracker.inheritedLcuRole !== 'UNKNOWN' &&
    !(tracker.inheritedLcuRole === 'JUNGLE' && meCannotBeJungle)
      ? tracker.inheritedLcuRole
      : undefined;

  const myRole: Role =
    manualRole && manualRole !== 'AUTO'
      ? manualRole
      : playerHasSmite(me)
        ? 'JUNGLE'
        : explicitMePos !== 'UNKNOWN' && !(explicitMePos === 'JUNGLE' && meCannotBeJungle)
          ? explicitMePos
          : inheritedLcuRole ?? allyRoles.get(me) ?? inferLivePlayerRole(me, patchService);
  const opggBuild = opggService?.getChampionBuild(me.championName, myRole) ?? null;
  const gameTimeSec = Math.max(1, Math.floor(liveData.gameData.gameTime));
  const minutes = Math.max(1, gameTimeSec / 60);
  const csPerMin = Number((me.scores.creepScore / minutes).toFixed(1));
  const csTargetPerMin = CS_TARGET_BY_ROLE[myRole];

  const teamItemGoldAlly = allies.reduce((acc, p) => acc + getPlayerItemGold(p, patchService), 0);
  const teamItemGoldEnemy = enemies.reduce((acc, p) => acc + getPlayerItemGold(p, patchService), 0);

  const threatAnalysis = computeThreatAnalysis(liveData, patchService);
  const laneDeltas = computeLanePowerDeltas(liveData, patchService, myRole);
  const directLaneOpponent = laneDeltas.find((l) => l.role === myRole)?.enemyChampion ?? null;
  const opponentArchetype = directLaneOpponent
    ? classifyLaneOpponentArchetype(directLaneOpponent, patchService)
    : undefined;
  const opggMatchup =
    directLaneOpponent && opggService
      ? opggService.getMatchupGuide(me.championName, directLaneOpponent, myRole)
      : null;

  const decisionNotes: DecisionNote[] = [];
  const towerState = computeTowerState(liveData);
  const championSpells = patchService.getChampionSpells(me.championName);
  const skillPlan = buildSkillOrderPlan(
    me.championName,
    myRole,
    me.level,
    liveData.activePlayer.abilities,
    championSpells,
    spentSkillHistory,
    opggBuild?.skillOrder,
    directLaneOpponent ?? undefined,
    opponentArchetype,
    opggMatchup?.skillOrder,
  );
  if (skillPlan.matchupNote) {
    decisionNotes.push({
      kind: 'SKILLS',
      title: skillPlan.sourceLabel ?? 'Habilidades Matchup',
      detail: skillPlan.matchupNote,
    });
  }
  const buildRoute = computeBuildRoute(liveData, patchService, myRole, threatAnalysis, opggBuild, {
    opponentChampion: directLaneOpponent ?? undefined,
    opggMatchup,
    decisionNotesOut: decisionNotes,
  });
  const earlyMidLateBuild = computeEarlyMidLateBuild(buildRoute, liveData, patchService, myRole, threatAnalysis);
  const buildAlternatives = computeBuildAlternatives({
    liveData,
    patchService,
    myRole,
    threatAnalysis,
    earlyMidLateBuild,
    laneDeltas,
    opggBuild,
  });
  const candidateItems = computeCandidateItems(liveData, patchService, myRole, threatAnalysis, buildRoute, opggBuild);
  const dangerAlerts = computeDangerAlerts(threatAnalysis, laneDeltas, towerState, myRole, patchService, gameTimeSec);
  const gankRisk = computeGankRisk({
    liveData,
    me,
    myRole,
    laneDeltas,
    towerState,
    patchService,
  });
  const { objectiveTimers, baronBuff, voiceAlert: objectiveVoiceAlert } = computeObjectiveTimers(liveData);
  const matchupPlan = computeMatchupLevelPlan(me, myRole, laneDeltas, patchService, opggBuild);
  const lobbyScouting = computeLobbyScouting(liveData, me, patchService);
  const tacticalPlan = computeGlanceableTacticalPlan({
    me,
    myRole,
    currentGold: Math.floor(liveData.activePlayer.currentGold),
    gameTimeSec,
    csPerMin,
    csTargetPerMin,
    threatAnalysis,
    laneDeltas,
    towerState,
    candidateItems,
    skillPlan,
    dangerAlerts,
    patchService,
    liveData,
    tracker,
    gankRisk,
    teamGoldDiff: Math.round(teamItemGoldAlly - teamItemGoldEnemy),
  });
  if (objectiveVoiceAlert && !tacticalPlan.shouldBackNow) {
    tacticalPlan.voiceCue = objectiveVoiceAlert;
  }

  const tacticalVoiceEvents = computeDynamicTacticalEvents({
    liveData,
    me,
    myRole,
    laneDeltas,
    gankRisk,
    objectiveTimers,
    tacticalPlan,
    patchService,
    tracker,
  });
  for (const ev of tacticalVoiceEvents) {
    decisionNotes.push({
      kind: 'RADAR',
      title: ev.category,
      detail: ev.reason,
      metrics: { priority: ev.priority, gameTimeSec: ev.gameTimeSec },
    });
  }
  if (tacticalVoiceEvents.length > 0 && !tacticalPlan.shouldBackNow) {
    tacticalPlan.voiceCue = tacticalVoiceEvents[0].text;
  }

  const recentObjectives = (liveData.events?.Events ?? [])
    .filter((ev) => ['DragonKill', 'BaronKill', 'HeraldKill', 'HordeKill', 'TurretKilled'].includes(ev.EventName))
    .slice(-4)
    .map((ev) => `${ev.EventName} (${formatGameTime(ev.EventTime)})`);

  return {
    patchVersion: patchService.getPatchVersion(),
    dataSource: opggBuild ? 'OP.GG en vivo' : opggService?.getSourceLabel() ?? 'Base local',
    gameTimeSec,
    gameTimeFormatted: formatGameTime(gameTimeSec),
    myChampion: me.championName,
    myChampionIconUrl: patchService.getChampionIconUrl(me.championName),
    myRole,
    myLevel: me.level,
    myIsDead: Boolean(me.isDead),
    myKills: me.scores.kills,
    myDeaths: me.scores.deaths,
    myAssists: me.scores.assists,
    currentGold: Math.floor(liveData.activePlayer.currentGold),
    myCs: me.scores.creepScore,
    csPerMin,
    csTargetPerMin,
    myItemIds: me.items.map((i) => i.itemID),
    teamItemGoldAlly,
    teamItemGoldEnemy,
    teamGoldDiff: teamItemGoldAlly - teamItemGoldEnemy,
    threatAnalysis,
    laneDeltas,
    towerState,
    dangerAlerts,
    gankRisk,
    objectiveTimers,
    baronBuff,
    matchupPlan,
    directLaneOpponent,
    lobbyScouting,
    tacticalVoiceEvents,
    decisionNotes,
    tacticalPlan,
    skillPlan,
    buildRoute,
    earlyMidLateBuild,
    buildAlternatives,
    candidateItems,
    recentObjectives,
  };
}

export function buildDeterministicFallbackAdvice(
  snapshot: GameMathSnapshot,
  queryType: AdviceType,
): CopilotAdviceResponse {
  const { threatAnalysis, laneDeltas, candidateItems, buildRoute, myRole, currentGold, csPerMin, csTargetPerMin } =
    snapshot;
  const topThreat = threatAnalysis.topEnemyThreats[0];
  const currentRouteTarget = buildRoute.find((s) => s.isCurrentTarget);
  const options: CopilotAdviceOption[] = [];
  let headline = '';
  let spokenSummary = '';

  if (queryType === 'autopilot') {
    const buildAdvice = buildDeterministicFallbackAdvice(snapshot, 'build');
    const macroAdvice = buildDeterministicFallbackAdvice(snapshot, 'macro');
    const objAdvice = buildDeterministicFallbackAdvice(snapshot, 'objective');

    const topItemOpt = buildAdvice.options[0];
    const topMacroOpt = macroAdvice.options[0];
    const dangerOrObjOpt =
      macroAdvice.options.find((o) => o.priority === 'CAUTION') ?? objAdvice.options[0];

    headline = `${macroAdvice.headline}${topItemOpt?.itemName ? ` · Compra: ${topItemOpt.itemName}` : ''}`;
    spokenSummary = `${macroAdvice.spokenSummary} ${
      topItemOpt?.itemName ? `Con tus ${currentGold} de oro compra ${topItemOpt.itemName}.` : ''
    }`.trim();

    if (topItemOpt) options.push(topItemOpt);
    if (topMacroOpt) options.push({ ...topMacroOpt, priority: 'ALTERNATIVE' });
    if (dangerOrObjOpt) options.push(dangerOrObjOpt);

    return {
      type: 'autopilot',
      role: myRole,
      headline,
      spokenSummary,
      options: options.slice(0, 3),
      provider: 'math-fallback',
      cached: false,
      latencyMs: 2,
      generatedAt: new Date().toISOString(),
      patchVersion: snapshot.patchVersion,
    };
  }

  if (queryType === 'build' || queryType === 'auto_base') {
    const affordable = candidateItems.filter((c) => c.canAffordNow);
    const primary = affordable[0] ?? candidateItems[0];
    const secondary = candidateItems.find((c) => c.itemId !== primary?.itemId);

    headline = primary
      ? `${primary.canAffordNow ? 'Compra ya' : 'Ahorra para'} ${primary.name} (${primary.remainingCost}g)`
      : `Ruta hacia ${currentRouteTarget?.name ?? 'siguiente ítem'}`;

    if (primary) {
      options.push({
        title: `${primary.name} (${primary.remainingCost}g)`,
        rationale: `${primary.reasonTag}. ${
          primary.canAffordNow
            ? `Te alcanza ahora mismo con tus ${currentGold}g.`
            : `Te faltan ${primary.remainingCost - currentGold}g${
                currentRouteTarget ? ` en ruta a ${currentRouteTarget.name}` : ''
              }.`
        }`,
        itemId: primary.itemId,
        itemName: primary.name,
        itemCost: primary.remainingCost,
        itemIconUrl: primary.iconUrl,
        priority: 'PRIMARY',
      });
    }

    if (secondary) {
      options.push({
        title: `${secondary.name} (${secondary.remainingCost}g)`,
        rationale: `${secondary.reasonTag}. ${
          threatAnalysis.needsAntiHeal
            ? threatAnalysis.antiHealReason
            : `Amenaza rival: ${threatAnalysis.adThreatPct}% AD / ${threatAnalysis.apThreatPct}% AP.`
        }`,
        itemId: secondary.itemId,
        itemName: secondary.name,
        itemCost: secondary.remainingCost,
        itemIconUrl: secondary.iconUrl,
        priority: 'ALTERNATIVE',
      });
    }

    const threatMsg = topThreat
      ? `Amenaza principal: ${topThreat.championName} (${topThreat.kills}/${topThreat.deaths}).`
      : '';
    spokenSummary = primary
      ? `Tienes ${currentGold} de oro. ${primary.canAffordNow ? 'Compra' : 'Ve armando'} ${primary.name} (${primary.reasonTag.toLowerCase()}). ${threatMsg}`
      : `Sigue tu ruta hacia ${currentRouteTarget?.name ?? 'tu núcleo'}. ${threatMsg}`;
  } else if (queryType === 'objective') {
    const diff = snapshot.teamGoldDiff;
    if (diff >= 1500) {
      headline = `Ventaja de equipo (+${diff}g): pelea el objetivo`;
      spokenSummary = `Tu equipo lleva más ${diff} de oro en ítems. Limpia visión alrededor del objetivo y fuerza pelea ordenada.`;
      options.push(
        {
          title: `Pelear objetivo (+${diff}g ventaja)`,
          rationale: `Ventaja neta de +${diff}g en ítems comprados. Tu equipo tiene superioridad estadística.`,
          priority: 'PRIMARY',
        },
        {
          title: 'Controlar flancos antes de iniciar',
          rationale: topThreat
            ? `Vigila la entrada de ${topThreat.championName} antes de gastar habilidades clave.`
            : 'Coloca centinelas en accesos antes de comprometer la pelea.',
          priority: 'ALTERNATIVE',
        },
      );
    } else if (diff <= -1800) {
      headline = `Desventaja (${diff}g): NO fuerces 5v5 frontal`;
      spokenSummary = `El rival lleva ${Math.abs(diff)} de oro en ítems arriba. No regales pelea frontal; intercambia por torres o farmeo en el lado opuesto.`;
      options.push(
        {
          title: 'Ceder e intercambiar lado opuesto (Cross-Map)',
          rationale: `Desventaja de ${diff}g en ítems. Pelear 5v5 frontal es de muy baja probabilidad.`,
          priority: 'CAUTION',
        },
        {
          title: `Completar ${currentRouteTarget?.name ?? 'siguiente pico'}`,
          rationale: `Tienes ${currentGold}g en bolsa; cierra tu próximo ítem antes de forzar peleas.`,
          priority: 'PRIMARY',
        },
      );
    } else {
      headline = 'Objetivo parejo: decide por prioridad de visión';
      spokenSummary = `El oro en ítems está parejo. Llega 30 segundos antes a plantar visión o intercambia si falta un aliado.`;
      options.push(
        {
          title: 'Ganar arbustos 30s antes',
          rationale: `Diferencia mínima (${diff >= 0 ? '+' : ''}${diff}g). Quien plante visión primero domina la entrada.`,
          priority: 'PRIMARY',
        },
        {
          title: 'No pelear en inferioridad numérica',
          rationale: 'Si un aliado está empujando lejos sin TP, cede y cobra oleadas/placas.',
          priority: 'ALTERNATIVE',
        },
      );
    }
  } else {
    const bestGankLane = [...laneDeltas].sort((a, b) => b.gankSetupScore - a.gankSetupScore)[0];
    const dangerLane = laneDeltas.find((l) => l.status === 'DANGER_1V2');
    const winningAlly = laneDeltas.find((l) => l.status === 'WINNING');
    const lowCs = csPerMin < csTargetPerMin - 0.8 && snapshot.gameTimeSec > 180;

    if (myRole === 'JUNGLE') {
      if (lowCs) {
        headline = `Prioriza farmear campamentos (CS: ${csPerMin}/${csTargetPerMin})`;
        spokenSummary = `Tu farmeo está en ${csPerMin} por minuto. Limpia tus campamentos hacia ${
          bestGankLane?.role ?? 'Bot'
        }${dangerLane ? ` y evita ${dangerLane.role} por peligro uno contra dos` : ''}.`;
      } else if (bestGankLane && bestGankLane.gankSetupScore >= 65) {
        headline = `Juega hacia ${bestGankLane.role} (${bestGankLane.allyChampion} · ${bestGankLane.gankSetupScore}% setup)`;
        spokenSummary = `Tu mejor opción de gank es ${bestGankLane.role} con ${bestGankLane.allyChampion}. ${
          dangerLane ? `Evita ${dangerLane.role}, el ${dangerLane.enemyChampion} enemigo lleva ventaja peligrosa.` : ''
        }`;
      } else {
        headline = 'Ciclo completo de campamentos + control de río';
        spokenSummary = `Sin gank claro ahora mismo. Limpia campamentos en orden y respalda a tu línea más fuerte.`;
      }

      if (bestGankLane) {
        options.push({
          title: `Apoyar ${bestGankLane.role} (Prob. Setup ${bestGankLane.gankSetupScore}%)`,
          rationale: bestGankLane.notes,
          priority: bestGankLane.gankSetupScore >= 60 ? 'PRIMARY' : 'ALTERNATIVE',
        });
      }
      options.push({
        title: `Ciclo de Farmeo (Actual ${csPerMin} vs Meta ${csTargetPerMin} CS/m)`,
        rationale: lowCs ? 'Recupera oro y nivel limpiando campamentos antes de forzar.' : 'Buen ritmo de farmeo, no pierdas tempos de respawn.',
        priority: lowCs ? 'PRIMARY' : 'ALTERNATIVE',
      });
      if (dangerLane) {
        options.push({
          title: `Evitar gank directo en ${dangerLane.role}`,
          rationale: `${dangerLane.notes}. Riesgo alto de doble kill para ${dangerLane.enemyChampion}.`,
          priority: 'CAUTION',
        });
      }
    } else if (myRole === 'UTILITY') {
      const botLane = laneDeltas.find((l) => l.role === 'BOTTOM');
      const strongCarry =
        laneDeltas.find((l) => l.role === 'BOTTOM' && l.status === 'WINNING') ??
        laneDeltas.find((l) => l.role === 'MIDDLE' && l.status === 'WINNING') ??
        winningAlly;

      headline = strongCarry
        ? `Juega y haz Peel junto a ${strongCarry.allyChampion} (${strongCarry.role})`
        : 'Controla visión en río y busca roam puntual a Mid';

      spokenSummary = strongCarry
        ? `Tu condición de victoria es ${strongCarry.allyChampion}. Protégelo de ${
            topThreat?.championName ?? 'la amenaza rival'
          } y adelanta visión del próximo objetivo.`
        : `Bot está ${botLane?.status === 'LOSING' ? 'atrás' : 'pareja'}. Rota a río solo tras empujar oleada.`;

      options.push({
        title: strongCarry ? `Priorizar Peel a ${strongCarry.allyChampion}` : 'Proteger línea Bot y visión',
        rationale: topThreat
          ? `Amenaza #1 rival: ${topThreat.championName} (${topThreat.kills}/${topThreat.deaths}). Guarda CC defensivo para frenarlo.`
          : 'Asegura visión en río antes de avanzar en línea.',
        priority: 'PRIMARY',
      });
      options.push({
        title: 'Ventana de Roam a Mid / Río',
        rationale: 'Rota únicamente cuando tu tirador haya vuelto a base o con oleada bajo torre rival.',
        priority: 'ALTERNATIVE',
      });
    } else if (myRole === 'TOP') {
      const myLane = laneDeltas.find((l) => l.role === 'TOP');
      const winning = myLane?.status === 'WINNING';
      headline = winning ? 'Presiona Top y castiga placas / presión lateral' : 'Farmea seguro hacia tu siguiente ítem';
      spokenSummary = winning
        ? `Vas por delante en Top. Empuja oleadas para sacar placas o rotar con ventaja.`
        : `Concéntrate en mantener ${csTargetPerMin} CS por minuto y avanzar hacia ${currentRouteTarget?.name ?? 'tu core'}.`;
      options.push(
        {
          title: winning ? 'Splitpush y presión de torre' : `Farmear hacia ${currentRouteTarget?.name ?? '1.º Core'}`,
          rationale: myLane?.notes ?? `Ritmo actual: ${csPerMin} CS/min.`,
          priority: 'PRIMARY',
        },
        {
          title: 'Respetar niebla y rotación del Jungla rival',
          rationale: 'No tradees cuerpo a cuerpo sin visión en río/tribush.',
          priority: 'CAUTION',
        },
      );
    } else if (myRole === 'MIDDLE') {
      const myLane = laneDeltas.find((l) => l.role === 'MIDDLE');
      headline =
        myLane?.status === 'WINNING' && bestGankLane
          ? `Empuja Mid y rota hacia ${bestGankLane.role}`
          : 'Prioriza limpiar oleada (waveclear) y farm en Mid';
      spokenSummary =
        myLane?.status === 'WINNING'
          ? `Tienes prioridad en Mid. Limpia rápido y muévete con tu jungla hacia ${bestGankLane?.role ?? 'el río'}.`
          : `Llevas ${csPerMin} CS/min. Cobra oleadas seguras y no sigas rotaciones sin visión.`;
      options.push(
        {
          title: myLane?.status === 'WINNING' ? 'Push & Roam con tu Jungla' : `Asegurar CS (${csPerMin}/${csTargetPerMin}/m)`,
          rationale: myLane?.notes ?? 'Empujar primero en Mid desbloquea todo el río.',
          priority: 'PRIMARY',
        },
        {
          title: 'Apoyar objetivo del río con prioridad',
          rationale: 'Rota solo después de estrellar tu oleada en torre enemiga.',
          priority: 'ALTERNATIVE',
        },
      );
    } else {
      const myLane = laneDeltas.find((l) => l.role === 'BOTTOM');
      headline = lowCs
        ? `Farmeo estricto (${csPerMin}/${csTargetPerMin} CS/m) hacia tu pico`
        : 'Pega desde atrás de tu frontline sin regalar posición';
      spokenSummary = `Llevas ${csPerMin} CS/min y ${currentGold} de oro. ${
        topThreat
          ? `Mantén distancia hasta ver las habilidades de ${topThreat.championName}.`
          : `Juega seguro para cerrar ${currentRouteTarget?.name ?? 'tu próximo ítem'}.`
      }`;
      options.push(
        {
          title: `Farmear oleadas seguras → ${currentRouteTarget?.name ?? 'Core'}`,
          rationale: myLane?.notes ?? `Meta de farmeo: ${csTargetPerMin} CS/min.`,
          priority: 'PRIMARY',
        },
        {
          title: `Vigilar entrada de ${topThreat?.championName ?? 'asesinos'}`,
          rationale: 'Espera a que gasten su iniciación antes de comprometer tu posición.',
          priority: 'CAUTION',
        },
      );
    }
  }

  return {
    type: queryType,
    role: myRole,
    headline,
    spokenSummary,
    options: options.slice(0, 3),
    provider: 'math-fallback',
    cached: false,
    latencyMs: 2,
    generatedAt: new Date().toISOString(),
    patchVersion: snapshot.patchVersion,
  };
}

function resolveEffectiveOpggTier(
  opggTier: number,
  metaOpScore: number,
  pickRatePct: number,
): 'S+' | 'S' | 'A' | 'B' {
  if (opggTier === 0) return 'S+';
  if (opggTier === 1) return metaOpScore >= 82 && pickRatePct >= 4 ? 'S+' : 'S';
  if (opggTier === 2) return 'A';
  return 'B';
}

export function computeMetaOpScore(input: {
  winRatePct: number;
  pickRatePct: number;
  banRatePct: number;
  opggTier?: number;
}): number {
  const isLowSample = input.pickRatePct < 1.5;
  const sampleConfidence = isLowSample
    ? Math.min(0.25, Math.max(0.1, input.pickRatePct / 2.2))
    : Math.min(1, Math.max(0.35, input.pickRatePct / 2.2));
  const wrImpact = (input.winRatePct - 50) * 6.5 * sampleConfidence;
  const pickImpact =
    input.winRatePct >= 49.8 ? Math.min(14, input.pickRatePct * 0.72) : Math.min(4, input.pickRatePct * 0.2);
  const banImpact =
    input.winRatePct >= 49.5 ? Math.min(16, input.banRatePct * 0.45) : Math.min(5, input.banRatePct * 0.15);
  const tierBonus = input.opggTier === 0 ? 10 : input.opggTier === 1 ? 6 : input.opggTier === 2 ? 2 : 0;
  const lowSamplePenalty = isLowSample ? 8 : 0;
  return Math.max(
    15,
    Math.min(100, Math.round(50 + wrImpact + pickImpact + banImpact + tierBonus - lowSamplePenalty)),
  );
}

export function buildEffectiveChampionPool(
  profile: UserProfile | undefined,
  playerStats: PlayerStatsSyncService | undefined,
  patchService: PatchSyncService,
  opggService?: OpggMetaService,
): Record<'TOP' | 'JUNGLE' | 'MIDDLE' | 'BOTTOM' | 'UTILITY', string[]> {
  const roles: Array<'TOP' | 'JUNGLE' | 'MIDDLE' | 'BOTTOM' | 'UTILITY'> = [
    'TOP',
    'JUNGLE',
    'MIDDLE',
    'BOTTOM',
    'UTILITY',
  ];
  const customized = new Set(profile?.poolCustomizedRoles ?? []);
  const snap = playerStats?.getSnapshot() ?? null;
  const result = {} as Record<'TOP' | 'JUNGLE' | 'MIDDLE' | 'BOTTOM' | 'UTILITY', string[]>;

  for (const role of roles) {
    if (customized.has(role)) {
      result[role] = (profile?.championPool?.[role] ?? []).filter(Boolean);
      continue;
    }

    if (snap && Object.keys(snap.champions).length > 0) {
      const candidates: Array<{ name: string; score: number }> = [];
      for (const p of Object.values(snap.champions)) {
        const games = p.riftGames ?? p.recentGames;
        if (p.masteryPoints < 8000 && games < 2) continue;

        const opggLane = opggService?.getChampionLaneMeta(p.championName, role);
        const meta = getMetaChampion(p.championName);
        const tags = patchService.getChampionTags(p.championName);
        const playsRole =
          Boolean(opggLane && opggLane.pickRatePct >= 1.2) ||
          Boolean(meta?.roles.includes(role)) ||
          tags.roles.includes(role);
        if (!playsRole) continue;

        const score = games * 18000 + p.masteryPoints;
        candidates.push({ name: p.championName, score });
      }
      if (candidates.length > 0) {
        result[role] = candidates
          .sort((a, b) => b.score - a.score)
          .slice(0, 5)
          .map((c) => c.name);
        continue;
      }
    }

    result[role] = (profile?.championPool?.[role] ?? []).filter(Boolean);
  }

  return result;
}

export function inferEnemyDraftLaneRival(
  champSelect: LcuChampSelectState,
  myRole: Role,
  patchService: PatchSyncService,
  opggService?: OpggMetaService,
): { championName: string; iconUrl: string; isFlex: boolean } | null {
  if (myRole === 'UNKNOWN') return null;

  let best: { championName: string; iconUrl: string; isFlex: boolean; affinity: number } | null = null;
  for (const slot of champSelect.theirTeam) {
    if (slot.championId <= 0 || !slot.championName || slot.championName === 'Sin elegir') continue;
    const name = slot.championName;
    const opggEntry = opggService?.getChampionLaneMeta(name, myRole);
    const meta = getMetaChampion(name);
    const tags = patchService.getChampionTags(name);

    const roleSet = new Set<Role>([...(meta?.roles ?? []), ...tags.roles]);
    if (opggService?.isLiveMetaLoaded()) {
      for (const r of ['TOP', 'JUNGLE', 'MIDDLE', 'BOTTOM', 'UTILITY'] as const) {
        const e = opggService.getChampionLaneMeta(name, r);
        if (e && e.pickRatePct >= 1.5) roleSet.add(r);
      }
    }

    let affinity = 0;
    if (opggEntry && opggEntry.pickRatePct >= 1.5) {
      affinity = 100 + opggEntry.pickRatePct * 3;
    } else if (meta?.roles[0] === myRole) {
      affinity = 85;
    } else if (meta?.roles.includes(myRole)) {
      affinity = 65;
    } else if (tags.roles[0] === myRole) {
      affinity = 55;
    } else if (tags.roles.includes(myRole)) {
      affinity = 40;
    }

    if (affinity <= 0) continue;
    const isFlex = roleSet.size >= 2;
    if (!best || affinity > best.affinity) {
      best = {
        championName: name,
        iconUrl: patchService.getChampionIconUrl(name),
        isFlex,
        affinity,
      };
    }
  }

  return best ? { championName: best.championName, iconUrl: best.iconUrl, isFlex: best.isFlex } : null;
}

export function analyzeDraftComposition(
  champSelect: LcuChampSelectState,
  patchService: PatchSyncService,
  playerStats?: PlayerStatsSyncService,
  opggService?: OpggMetaService,
  userProfile?: UserProfile,
): DraftRecommendation {
  let adCount = 0;
  let apCount = 0;
  let tankCount = 0;
  let hardCcCount = 0;
  let earlyCount = 0;
  let midCount = 0;
  let lateCount = 0;

  const unavailableKeys = new Set<string>();
  const bannedNumericIds = new Set<number>([
    ...(champSelect.bans?.myTeamBans ?? []),
    ...(champSelect.bans?.theirTeamBans ?? []),
  ]);

  for (const banId of bannedNumericIds) {
    if (banId > 0) {
      const c = patchService.getChampionByNumericId(banId);
      if (c) unavailableKeys.add(normKey(c.name));
    }
  }

  for (const slot of [...champSelect.myTeam, ...champSelect.theirTeam]) {
    if (slot.championId > 0 && slot.championName && slot.championName !== 'Sin elegir' && !slot.isLocalPlayer) {
      unavailableKeys.add(normKey(slot.championName));
    }
  }

  for (const slot of champSelect.myTeam) {
    if (slot.championId <= 0 && (!slot.championName || slot.championName === 'Sin elegir')) continue;
    const tags = patchService.getChampionTags(slot.championName);
    if (tags.damageProfile === 'AD' || tags.damageProfile === 'HYBRID') adCount++;
    if (tags.damageProfile === 'AP' || tags.damageProfile === 'HYBRID') apCount++;
    if (tags.isTank) tankCount++;
    if (tags.hasHardCC) hardCcCount++;
    if (tags.scaling === 'EARLY') earlyCount++;
    else if (tags.scaling === 'LATE') lateCount++;
    else midCount++;
  }

  const teamScalingLabel =
    lateCount >= 2
      ? 'Escalado Late (juega por 2-3 ítems)'
      : earlyCount >= 2
        ? 'Tempo Early (busca snowball y objetivos)'
        : 'Curva Mid-Game equilibrada';
  const teamScalingCurve = {
    early: earlyCount,
    mid: midCount,
    late: lateCount,
    label: teamScalingLabel,
  };

  const alerts: string[] = [];
  if (adCount >= 3 && apCount === 0) {
    alerts.push('⚠️ Equipo cargado a daño AD (el rival podrá acumular Armadura).');
  }
  if (apCount >= 3 && adCount === 0) {
    alerts.push('⚠️ Equipo cargado a daño AP (el rival podrá acumular Resistencia Mágica).');
  }
  if (tankCount === 0) {
    alerts.push('🛡️ Falta Frontline / Tanque en tu equipo.');
  }
  if (hardCcCount <= 1) {
    alerts.push('⛓️ Poco CC duro: prioriza campeones con iniciación o control.');
  }
  if (alerts.length === 0) {
    alerts.push('✅ Composición equilibrada en daño mixto y CC.');
  }

  const myRole: Role = champSelect.localAssignedPosition === 'UNKNOWN' ? 'JUNGLE' : champSelect.localAssignedPosition;
  const enemyTags = champSelect.theirTeam
    .filter((s) => s.championId > 0)
    .map((s) => patchService.getChampionTags(s.championName));
  const enemyHasHighHeal = enemyTags.some((t) => t.highHealing);
  const enemyHeavyCc = enemyTags.filter((t) => t.hasHardCC).length >= 2;
  const enemyApCount = enemyTags.filter((t) => t.damageProfile === 'AP' || t.damageProfile === 'HYBRID').length;
  const enemyAdCount = enemyTags.filter((t) => t.damageProfile === 'AD' || t.damageProfile === 'HYBRID').length;
  const enemyTankCount = enemyTags.filter((t) => t.isTank).length;
  const enemyHeavyAp = enemyApCount >= 3;
  const enemyHeavyAd = enemyAdCount >= 3;

  if (enemyHasHighHeal) {
    alerts.push('🩸 Rival con alta curación: contempla Cortacuras (800g) temprano.');
  }

  // Evaluate FULL candidate universe: live OP.GG lane meta + effective champion pool + played champs + static fallback!
  const effectivePool = buildEffectiveChampionPool(userProfile, playerStats, patchService, opggService);
  const pinnedKeys = new Set(
    (effectivePool[myRole] ?? []).map((n) => normKey(n)),
  );
  const isCustomRole = Boolean(userProfile?.poolCustomizedRoles?.includes(myRole));

  interface UnifiedDraftCandidate {
    key: string;
    name: string;
    damageProfile: 'AD' | 'AP' | 'HYBRID' | 'UTILITY' | 'TANK';
    isTank: boolean;
    hasHardCC: boolean;
    roles: Role[];
    tier: 'S+' | 'S' | 'A' | 'B';
    winRatePct: number;
    pickRatePct: number;
    banRatePct: number;
    opggTier: number;
    metaOpScore: number;
    isPinnedComfort: boolean;
    scaling: 'EARLY' | 'MID' | 'LATE';
  }

  const candidateMap = new Map<string, UnifiedDraftCandidate>();
  const upsertCandidate = (name: string) => {
    const key = normKey(name);
    if (!key || unavailableKeys.has(key) || candidateMap.has(key)) return;

    const meta = getMetaChampion(name);
    const opggEntry = opggService?.getChampionLaneMeta(name, myRole);
    const tags = patchService.getChampionTags(name);
    const winRatePct =
      opggEntry?.winRatePct ?? meta?.winrateByRole[myRole] ?? (meta ? Object.values(meta.winrateByRole)[0] : undefined) ?? 50.2;
    const pickRatePct = opggEntry?.pickRatePct ?? (meta?.tier === 'S' ? 8.5 : meta?.tier === 'A' ? 5.0 : 2.5);
    const banRatePct = opggEntry?.banRatePct ?? (meta?.tier === 'S' ? 12.0 : 4.0);
    const opggTier = opggEntry?.opggTier ?? (meta?.tier === 'S' ? 1 : meta?.tier === 'A' ? 2 : 3);
    const metaOpScore = computeMetaOpScore({ winRatePct, pickRatePct, banRatePct, opggTier });
    const tier: 'S+' | 'S' | 'A' | 'B' = opggEntry
      ? resolveEffectiveOpggTier(opggEntry.opggTier, metaOpScore, opggEntry.pickRatePct)
      : computeTierFromWr(winRatePct, meta?.tier);

    candidateMap.set(key, {
      key,
      name: opggEntry?.championName ?? meta?.name ?? tags.name ?? name,
      damageProfile: meta?.damageProfile ?? tags.damageProfile,
      isTank: meta?.isTank ?? tags.isTank,
      hasHardCC: meta?.hasHardCC ?? tags.hasHardCC,
      roles: meta?.roles ?? (tags.roles.length > 0 ? tags.roles : [myRole]),
      tier,
      winRatePct,
      pickRatePct,
      banRatePct,
      opggTier,
      metaOpScore,
      isPinnedComfort: isCustomRole ? pinnedKeys.has(key) : false,
      scaling: tags.scaling,
    });
  };

  // 1. Live OP.GG lane meta (all champions in role — removes the 63-champ ceiling!)
  if (opggService) {
    for (const entry of opggService.getLaneMeta(myRole)) {
      upsertCandidate(entry.championName);
    }
  }
  // 2. Effective champion pool for this role
  for (const name of effectivePool[myRole] ?? []) {
    upsertCandidate(name);
  }
  // 3. Static meta fallback for this role
  const rolePool = getMetaChampionsForRole(myRole);
  for (const c of rolePool.length > 0 ? rolePool : META_CHAMPIONS) {
    upsertCandidate(c.name);
  }
  // 4. User's played champions that plausibly fit this role
  const accountSnap = playerStats?.getSnapshot();
  if (accountSnap) {
    for (const p of Object.values(accountSnap.champions)) {
      if (p.masteryPoints < 6000 && p.recentGames < 1) continue;
      const meta = getMetaChampion(p.championName);
      const tags = patchService.getChampionTags(p.championName);
      if (meta?.roles.includes(myRole) || tags.roles.includes(myRole)) {
        upsertCandidate(p.championName);
      }
    }
  }

  const candidates = Array.from(candidateMap.values());

  const alliesWithoutMe = champSelect.myTeam.filter((s) => !s.isLocalPlayer && s.championId > 0);
  const teamNeedsAp = alliesWithoutMe.length >= 2 && apCount === 0;
  const teamNeedsAd = alliesWithoutMe.length >= 2 && adCount === 0;
  const teamNeedsTank = tankCount === 0;
  const teamNeedsCc = hardCcCount <= 1;

  const enemyVisibleNames = champSelect.theirTeam
    .filter((s) => s.championId > 0 && s.championName && s.championName !== 'Sin elegir')
    .map((s) => s.championName);
  const enemyVisibleKeySet = new Set(enemyVisibleNames.map((n) => normKey(n)));

  const likelyLaneEnemy = inferEnemyDraftLaneRival(champSelect, myRole, patchService, opggService);
  const enemyBuild = likelyLaneEnemy ? opggService?.getChampionBuild(likelyLaneEnemy.championName, myRole) ?? null : null;
  const enemyWeakCounterMap = new Map<string, number>();
  for (const wc of enemyBuild?.weakCounters ?? []) {
    enemyWeakCounterMap.set(normKey(wc.championName), wc.counterWinRatePct);
  }
  const enemyStrongCounterMap = new Map<string, number>();
  for (const sc of enemyBuild?.strongCounters ?? []) {
    // In OP.GG strong_counters, myWinRatePct is the ENEMY's winrate against the listed champion
    const enemyWrVsCand = sc.myWinRatePct > 0 ? sc.myWinRatePct : 100 - sc.counterWinRatePct;
    enemyStrongCounterMap.set(normKey(sc.championName), enemyWrVsCand);
  }

  const evaluated = candidates.map((meta) => {
    const metaWr = meta.winRatePct;
    const personal = playerStats?.getChampionPersonalStats(meta.name);
    const candBuild = opggService?.getChampionBuild(meta.name, myRole);

    let fit = 68;
    const fitReasons: string[] = [];
    const factors: DraftFactorBreakdown[] = [];

    if (teamNeedsAp && (meta.damageProfile === 'AP' || meta.damageProfile === 'HYBRID')) {
      fit += 15;
      fitReasons.push('aporta el daño AP faltante');
      factors.push({ label: 'Cubre daño AP', deltaPct: 2.0 });
    } else if (adCount >= 3 && meta.damageProfile === 'AD' && !meta.isTank) {
      fit -= 14;
      fitReasons.push('recarga aún más de AD al equipo');
      factors.push({ label: 'Recarga AD', deltaPct: -2.2 });
    }

    if (teamNeedsAd && meta.damageProfile === 'AD') {
      fit += 14;
      fitReasons.push('balancea con daño físico AD');
      factors.push({ label: 'Balancea AD', deltaPct: 1.8 });
    }
    if (teamNeedsTank && meta.isTank) {
      fit += 14;
      fitReasons.push('cubre la falta de Frontline/Tanque');
      factors.push({ label: 'Aporta Frontline', deltaPct: 1.9 });
    }
    if (teamNeedsCc && meta.hasHardCC) {
      fit += 8;
      fitReasons.push('añade CC duro');
      factors.push({ label: 'Aporta CC duro', deltaPct: 1.1 });
    }
    if (
      enemyTankCount >= 2 &&
      (meta.key === 'urgot' ||
        meta.key === 'mordekaiser' ||
        meta.key === 'viego' ||
        meta.key === 'brand' ||
        meta.key === 'gwen' ||
        meta.key === 'vayne' ||
        meta.key === 'kogmaw')
    ) {
      fit += 9;
      fitReasons.push('fuerte derritiendo tanques');
      factors.push({ label: 'Anti-Tanques', deltaPct: 1.4 });
    }

    // Offensive counter check against likely direct lane enemy (OP.GG enemy weak_counters or candidate strong_counters)
    let countersEnemyName: string | undefined;
    let counterMatchupWrPct: number | undefined;
    if (likelyLaneEnemy) {
      const fromEnemyWeak = enemyWeakCounterMap.get(meta.key);
      if (fromEnemyWeak && fromEnemyWeak >= 51.0) {
        countersEnemyName = likelyLaneEnemy.championName;
        counterMatchupWrPct = fromEnemyWeak;
      } else {
        const fromCandStrong = (candBuild?.strongCounters ?? []).find(
          (sc) => normKey(sc.championName) === normKey(likelyLaneEnemy.championName) && sc.myWinRatePct >= 51.0,
        );
        if (fromCandStrong) {
          countersEnemyName = likelyLaneEnemy.championName;
          counterMatchupWrPct = fromCandStrong.myWinRatePct;
        }
      }
      if (countersEnemyName && counterMatchupWrPct) {
        fit += counterMatchupWrPct >= 53 ? 18 : 13;
        fitReasons.unshift(`counter de ${countersEnemyName} (${counterMatchupWrPct}% WR)`);
        factors.push({
          label: `Counter vs ${countersEnemyName}`,
          deltaPct: counterMatchupWrPct >= 53 ? 3.4 : 2.4,
        });
      }
    }

    // Defensive counter check against visible enemy team (enemy strong_counters or candidate weak_counters)
    let counteredByEnemyName: string | undefined;
    let counteredByWrPct = 0;
    if (likelyLaneEnemy) {
      const fromEnemyStrong = enemyStrongCounterMap.get(meta.key);
      if (fromEnemyStrong && fromEnemyStrong >= 51.5) {
        counteredByEnemyName = likelyLaneEnemy.championName;
        counteredByWrPct = fromEnemyStrong;
      }
    }
    if (!counteredByEnemyName) {
      for (const wc of candBuild?.weakCounters ?? []) {
        if (enemyVisibleKeySet.has(normKey(wc.championName))) {
          counteredByEnemyName = wc.championName;
          counteredByWrPct = wc.counterWinRatePct;
          break;
        }
      }
    }
    if (counteredByEnemyName) {
      const penalty = counteredByWrPct >= 53 ? -3.5 : -2.5;
      fit -= 14;
      fitReasons.push(`countereado por ${counteredByEnemyName}`);
      factors.push({ label: `Counter: ${counteredByEnemyName}`, deltaPct: penalty });
    }

    // Scaling balance check
    if (lateCount === 0 && meta.scaling === 'LATE') {
      fit += 5;
      factors.push({ label: 'Escalado Late', deltaPct: 0.9 });
    } else if (earlyCount === 0 && meta.scaling === 'EARLY') {
      fit += 4;
      factors.push({ label: 'Presión Early', deltaPct: 0.7 });
    }

    fit += Math.round((metaWr - 50) * 4);
    const fitScorePct = Math.max(38, Math.min(98, fit));

    const playedExperience = meta.isPinnedComfort || (personal?.masteryPoints ?? 0) >= 6000 || (personal?.recentGames ?? 0) >= 1;
    const personalWr = personal?.recentWinratePct ?? null;
    const recentGames = personal?.recentGames ?? 0;

    let personalSummary = meta.isPinnedComfort ? 'Fijado en tu Pool' : 'Sin partidas registradas en tu cuenta';
    if (personal) {
      const parts: string[] = [];
      if (personal.masteryLevel > 0) {
        parts.push(`Maestría ${personal.masteryLevel} (${formatPoints(personal.masteryPoints)})`);
      }
      if (recentGames > 0 && personalWr !== null) {
        parts.push(`Tu WR reciente: ${personalWr}% (${personal.recentWins}V-${recentGames - personal.recentWins}D)`);
      }
      if (parts.length > 0) personalSummary = parts.join(' · ');
    }

    const comfortBonus =
      (meta.isPinnedComfort ? 14 : 0) +
      (personal
        ? Math.min(22, Math.log10(Math.max(10, personal.masteryPoints)) * 4) +
          (personalWr !== null && recentGames >= 2 ? (personalWr - 50) * 0.25 : 0)
        : 0);

    if (personal && personal.masteryLevel >= 5) {
      factors.push({ label: `Confort M${personal.masteryLevel}`, deltaPct: 1.4 });
    }
    if (personalWr !== null && recentGames >= 3) {
      const wrDelta = Number((((personalWr - 50) / 10) * 0.8).toFixed(1));
      if (Math.abs(wrDelta) >= 0.4) {
        factors.push({ label: `Tu WR (${personalWr}%)`, deltaPct: wrDelta });
      }
    }

    const deltaSum = factors.reduce((acc, f) => acc + f.deltaPct, 0);
    const estimatedWinProbPct = Number(Math.max(42, Math.min(66, metaWr + deltaSum)).toFixed(1));

    const isHardCountered = Boolean(counteredByEnemyName && counteredByWrPct >= 53);
    const isRiskyPersonal =
      playedExperience &&
      (isHardCountered ||
        (recentGames >= 2 && personalWr !== null && personalWr < 45) ||
        metaWr < 49.5 ||
        fitScorePct <= 56);

    return {
      meta,
      metaWr,
      fitScorePct,
      fitReasons,
      factors: factors.slice(0, 4),
      estimatedWinProbPct,
      personal,
      playedExperience,
      personalWr,
      recentGames,
      personalSummary,
      isRiskyPersonal,
      isHardCountered,
      countersEnemyName,
      counterMatchupWrPct,
      counteredByEnemyName,
      counteredByWrPct,
      combinedPersonalMetaScore: fitScorePct + meta.metaOpScore * 0.5 + comfortBonus,
      pureMetaScore: meta.metaOpScore * 1.15 + fitScorePct * 0.75,
    };
  });

  const buildPickTags = (e: (typeof evaluated)[number], isWarning = false): string[] => {
    const tags: string[] = [];

    // 1. Matchup advantage or warning
    if (isWarning && e.counteredByEnemyName) {
      tags.push(`⚠️ Counter: ${e.counteredByEnemyName}`);
    } else if (e.countersEnemyName && e.counterMatchupWrPct) {
      tags.push(`🎯 ${e.counterMatchupWrPct}% vs ${e.countersEnemyName}`);
    }

    // 2. Direct team composition need ("Por qué" for THIS team)
    if (!isWarning) {
      if (teamNeedsAp && (e.meta.damageProfile === 'AP' || e.meta.damageProfile === 'HYBRID')) {
        tags.push('✨ Cubre AP');
      } else if (teamNeedsAd && e.meta.damageProfile === 'AD') {
        tags.push('⚔️ Cubre AD');
      }
      if (teamNeedsTank && e.meta.isTank) {
        tags.push('🛡️ Falta Tanque');
      } else if (teamNeedsCc && e.meta.hasHardCC) {
        tags.push('⛓️ Suma CC');
      }
      if (e.fitReasons.some((r) => r.includes('tanques'))) {
        tags.push('🔥 Anti-Tanques');
      }
    } else {
      if (e.recentGames >= 2 && e.personalWr !== null && e.personalWr < 45) {
        tags.push(`⚠️ Tú ${e.personalWr}% WR`);
      } else if (e.metaWr < 50) {
        tags.push('⚠️ WR bajo');
      }
      if (e.fitReasons.some((r) => r.includes('recarga'))) {
        tags.push('⚠️ Exceso AD');
      }
    }

    // 3. Account mastery / Pool / High ban proof
    if (!isWarning) {
      if (e.personal && e.personal.masteryLevel > 0) {
        const myWrBit = e.recentGames >= 2 && e.personalWr !== null ? ` · ${e.personalWr}% Tú` : '';
        tags.push(`⭐ M${e.personal.masteryLevel}${myWrBit}`);
      } else if (e.recentGames >= 1 && e.personalWr !== null) {
        tags.push(`📊 Tú ${e.personalWr}% WR`);
      } else if (e.meta.isPinnedComfort) {
        tags.push('📌 Tu Pool');
      } else if (e.meta.banRatePct >= 12) {
        tags.push(`🔥 ${e.meta.banRatePct}% Ban`);
      }
    }

    // 4. Always ensure at least 1-2 clear identity tags
    if (tags.length < 2) {
      if (e.meta.isTank && !tags.some((t) => t.includes('Tanque'))) tags.push('🛡️ Tanque');
      else if (e.meta.damageProfile === 'AP' && !tags.some((t) => t.includes('AP'))) tags.push('✨ Daño AP');
      else if (e.meta.damageProfile === 'HYBRID') tags.push('⚡ Híbrido');
      else if (e.meta.damageProfile === 'AD' && !tags.some((t) => t.includes('AD'))) tags.push('⚔️ Daño AD');
      if (tags.length < 2 && e.meta.hasHardCC && !tags.some((t) => t.includes('CC'))) tags.push('⛓️ CC Duro');
    }

    return tags.slice(0, 3);
  };

  const toSuggestion = (
    e: (typeof evaluated)[number],
    category: DraftSuggestionEntry['category'],
    categoryLabel: string,
    badgeText: string,
    shortWhy: string,
    reason: string,
  ): DraftSuggestionEntry => ({
    name: e.meta.name,
    iconUrl: patchService.getChampionIconUrl(e.meta.name),
    category,
    categoryLabel,
    tier: e.meta.tier,
    badgeText,
    metaWinratePct: e.metaWr,
    pickRatePct: e.meta.pickRatePct,
    banRatePct: e.meta.banRatePct,
    metaOpScore: e.meta.metaOpScore,
    countersEnemyName: e.countersEnemyName,
    counterMatchupWrPct: e.counterMatchupWrPct,
    counteredByEnemyName: e.counteredByEnemyName,
    isPinnedComfort: e.meta.isPinnedComfort,
    fitScorePct: e.fitScorePct,
    estimatedWinProbPct: e.estimatedWinProbPct,
    factorBreakdown: e.factors,
    personalSummary: e.personalSummary,
    tags: buildPickTags(e, category === 'POOL_WARNING'),
    shortWhy,
    reason,
  });

  const chosenNames = new Set<string>();
  const suggestedChampions: DraftSuggestionEntry[] = [];

  // 1. PERSONAL_BEST: Top comfort pick user plays/pinned + good meta/comp fit
  const bestPersonal = [...evaluated]
    .filter((e) => e.playedExperience && !e.isRiskyPersonal)
    .sort((a, b) => b.combinedPersonalMetaScore - a.combinedPersonalMetaScore)[0];

  if (bestPersonal) {
    chosenNames.add(bestPersonal.meta.name);
    const positiveReason = bestPersonal.fitReasons.find((r) => !r.includes('recarga') && !r.includes('countereado'));
    const whyFit = positiveReason ? ` y ${positiveReason}` : '';
    const isComfortCounter = Boolean(bestPersonal.countersEnemyName && bestPersonal.counterMatchupWrPct);
    suggestedChampions.push(
      toSuggestion(
        bestPersonal,
        'PERSONAL_BEST',
        isComfortCounter ? '👑 CONFORT + COUNTER' : '👑 TU CONFORT',
        `⭐ Confort · ${bestPersonal.metaWr}% WR · OP ${bestPersonal.meta.metaOpScore}`,
        isComfortCounter
          ? `Lo dominas y castiga a ${bestPersonal.countersEnemyName}.`
          : `Tu opción más segura${whyFit}.`,
        `Ya lo manejas (${bestPersonal.personalSummary})${whyFit}. Es tu opción más sólida y segura para ganar hoy.`,
      ),
    );
  }

  // 2. COUNTER_PICK: Up to 2 direct counters against inferred lane rival (prefers user's pool if close!)
  if (likelyLaneEnemy) {
    const counterCandidates = [...evaluated]
      .filter(
        (e) =>
          !chosenNames.has(e.meta.name) &&
          !e.isRiskyPersonal &&
          e.countersEnemyName &&
          (e.counterMatchupWrPct ?? 0) >= 51.5,
      )
      .sort((a, b) => {
        const aScore = (a.counterMatchupWrPct ?? 50) * 3 + (a.playedExperience ? 6 : 0) + a.meta.metaOpScore * 0.2;
        const bScore = (b.counterMatchupWrPct ?? 50) * 3 + (b.playedExperience ? 6 : 0) + b.meta.metaOpScore * 0.2;
        return bScore - aScore;
      })
      .slice(0, 2);

    for (const bestCounter of counterCandidates) {
      if (!bestCounter.countersEnemyName || !bestCounter.counterMatchupWrPct) continue;
      chosenNames.add(bestCounter.meta.name);
      suggestedChampions.push(
        toSuggestion(
          bestCounter,
          'COUNTER_PICK',
          `🎯 COUNTER`,
          `🎯 ${bestCounter.counterMatchupWrPct}% vs ${bestCounter.countersEnemyName} · OP ${bestCounter.meta.metaOpScore}`,
          `Gana el duelo vs ${bestCounter.countersEnemyName}${bestCounter.playedExperience ? ' y ya lo juegas' : ''}.`,
          `Counter directo contra ${bestCounter.countersEnemyName} (${bestCounter.counterMatchupWrPct}% WR en el matchup). Parche: ${bestCounter.metaWr}% WR · ${bestCounter.meta.pickRatePct}% Pick · ${bestCounter.meta.banRatePct}% Ban.`,
        ),
      );
    }
  }

  // 3. META_BEST: Top 4 truly broken meta picks by OP Score (WR + Pick% + Ban%) + comp fit
  const bestMetaList = [...evaluated]
    .filter((e) => !chosenNames.has(e.meta.name) && !e.isRiskyPersonal)
    .sort((a, b) => b.pureMetaScore - a.pureMetaScore)
    .slice(0, 4);

  for (const bm of bestMetaList) {
    chosenNames.add(bm.meta.name);
    const cleanFit = bm.fitReasons.filter((r) => !r.includes('recarga') && !r.includes('countereado')).slice(0, 2);
    const whyFit = cleanFit.length > 0 ? cleanFit.join(' + ') : 'domina el parche actual';
    suggestedChampions.push(
      toSuggestion(
        bm,
        'META_BEST',
        bm.meta.tier === 'S+' ? '🔥 ROTO S+' : `🔥 META ${bm.meta.tier}`,
        `🔥 ${bm.meta.tier} · ${bm.metaWr}% WR · OP ${bm.meta.metaOpScore}`,
        cleanFit.length > 0 ? `Fuerte en meta: ${whyFit}.` : 'Pick dominante del parche actual.',
        `Pick dominante del parche (${whyFit}). ${
          bm.playedExperience ? `Además ya tienes experiencia (${bm.personalSummary}).` : 'Úsalo si te sientes cómodo con su kit.'
        }`,
      ),
    );
  }

  // 4. POOL_ALT: Up to 3 additional comfort picks from user's pool
  const extraPersonalPool = [...evaluated]
    .filter((e) => !chosenNames.has(e.meta.name) && e.playedExperience && !e.isRiskyPersonal)
    .sort((a, b) => b.combinedPersonalMetaScore - a.combinedPersonalMetaScore)
    .slice(0, 3);

  for (const pick of extraPersonalPool) {
    chosenNames.add(pick.meta.name);
    const posReason = pick.fitReasons.find((r) => !r.includes('recarga') && !r.includes('countereado'));
    suggestedChampions.push(
      toSuggestion(
        pick,
        'POOL_ALT',
        '🛡️ TU POOL',
        `🛡️ Tu Pool · ${pick.metaWr}% WR · OP ${pick.meta.metaOpScore}`,
        posReason ? `Lo manejas y ${posReason}.` : 'Confort sólido de tu pool.',
        `También lo tienes dominado (${pick.personalSummary})${posReason ? ` y ${posReason}` : ''}.`,
      ),
    );
  }

  // 5. Check if there is a risky comfort pick to warn about (reserves 1 slot out of 12)
  const riskyInPool = [...evaluated]
    .filter((e) => !chosenNames.has(e.meta.name) && e.isRiskyPersonal)
    .sort((a, b) => {
      const aCounterBoost = a.isHardCountered ? 100000 : 0;
      const bCounterBoost = b.isHardCountered ? 100000 : 0;
      return bCounterBoost + (b.personal?.masteryPoints ?? 0) - (aCounterBoost + (a.personal?.masteryPoints ?? 0));
    })[0];

  // Fill remaining non-warning grid slots up to 11 (or 12 when no warning) balancing missing AP / Frontline / CC
  const TARGET_MAIN_PICKS = riskyInPool ? 11 : 12;
  const pickHasAp = (e: (typeof evaluated)[number]) =>
    e.meta.damageProfile === 'AP' || e.meta.damageProfile === 'HYBRID';
  const pickHasTankOrCc = (e: (typeof evaluated)[number]) => e.meta.isTank || e.meta.hasHardCC;

  while (suggestedChampions.length < TARGET_MAIN_PICKS) {
    const remaining = [...evaluated]
      .filter((e) => !chosenNames.has(e.meta.name) && !e.isRiskyPersonal)
      .sort((a, b) => b.pureMetaScore - a.pureMetaScore);
    if (remaining.length === 0) break;

    const chosenEval = evaluated.filter((e) => chosenNames.has(e.meta.name));
    let nextPick = remaining[0];

    if (apCount === 0 && !chosenEval.some(pickHasAp)) {
      const apOpt = remaining.find(pickHasAp);
      if (apOpt) nextPick = apOpt;
    } else if (tankCount === 0 && !chosenEval.some(pickHasTankOrCc)) {
      const tankOpt = remaining.find(pickHasTankOrCc);
      if (tankOpt) nextPick = tankOpt;
    }

    chosenNames.add(nextPick.meta.name);
    const isTopTier = nextPick.meta.tier === 'S+' || nextPick.meta.tier === 'S';
    const posReason =
      nextPick.fitReasons.find((r) => !r.includes('recarga') && !r.includes('countereado')) ?? 'equilibra tu composición';
    suggestedChampions.push(
      toSuggestion(
        nextPick,
        isTopTier ? 'META_BEST' : 'POOL_ALT',
        isTopTier ? `🔥 META ${nextPick.meta.tier}` : '🔄 SINERGIA',
        `OP ${nextPick.meta.metaOpScore} · ${nextPick.metaWr}% WR`,
        nextPick.playedExperience ? `Lo manejas y ${posReason}.` : `Buena sinergia: ${posReason}.`,
        nextPick.playedExperience
          ? `También lo tienes dominado (${nextPick.personalSummary}) y ${posReason}.`
          : `Buena alternativa para esta partida (${posReason}).`,
      ),
    );
  }

  // 6. POOL_WARNING: Honest warning for risky / hard-countered champion in user's pool
  if (riskyInPool && !chosenNames.has(riskyInPool.meta.name)) {
    const lowPersonalMsg = riskyInPool.counteredByEnemyName
      ? `sufre vs ${riskyInPool.counteredByEnemyName} (${riskyInPool.counteredByWrPct}% en contra)`
      : riskyInPool.recentGames >= 2 && riskyInPool.personalWr !== null && riskyInPool.personalWr < 45
        ? `llevas ${riskyInPool.personalWr}% WR reciente`
        : `WR bajo en ${myRole} (${riskyInPool.metaWr}%)`;
    const badFitMsg = riskyInPool.fitReasons.find((r) => r.includes('recarga')) ?? 'encaja peor en esta composición';

    suggestedChampions.push(
      toSuggestion(
        riskyInPool,
        'POOL_WARNING',
        '⚠️ EVITAR HOY',
        `⚠️ Evitar · ${riskyInPool.metaWr}% WR`,
        `Arriesgado: ${lowPersonalMsg}.`,
        `Lo has jugado (${riskyInPool.personalSummary}), pero hoy es más arriesgado: ${lowPersonalMsg} y ${badFitMsg}.`,
      ),
    );
  }

  const bestMeta = bestMetaList[0];

  const opggLocalBuild = opggService?.getChampionBuild(champSelect.localChampionName, myRole) ?? null;

  // Compute Top 3 recommended bans (OP.GG weakCounters of hovered/best personal champ -> high banRate/WR in role)
  const banCandidates: BanRecommendationEntry[] = [];
  const addedBanKeys = new Set<string>();
  const targetForCounters =
    champSelect.localChampionId > 0 && champSelect.localChampionName !== 'Sin elegir'
      ? champSelect.localChampionName
      : bestPersonal?.meta.name ?? bestMeta?.meta.name ?? '';
  const counterSourceBuild = targetForCounters
    ? opggService?.getChampionBuild(targetForCounters, myRole) ?? opggLocalBuild
    : opggLocalBuild;

  for (const counter of counterSourceBuild?.weakCounters ?? []) {
    const k = normKey(counter.championName);
    if (unavailableKeys.has(k) || addedBanKeys.has(k)) continue;
    addedBanKeys.add(k);
    const laneMeta = opggService?.getChampionLaneMeta(counter.championName, myRole);
    banCandidates.push({
      name: counter.championName,
      iconUrl: patchService.getChampionIconUrl(counter.championName),
      priority: counter.counterWinRatePct >= 52 ? 'HIGH' : 'MEDIUM',
      reason: `Counter directo de ${targetForCounters} (${counter.counterWinRatePct}% WR contra ti)`,
      counterWinRatePct: counter.counterWinRatePct,
      banRatePct: laneMeta?.banRatePct,
    });
  }

  if (banCandidates.length < 3) {
    const opggRoleList = opggService?.getLaneMeta(myRole) ?? [];
    const sortedMetaBans =
      opggRoleList.length > 0
        ? [...opggRoleList].sort((a, b) => b.banRatePct * 1.5 + b.winRatePct - (a.banRatePct * 1.5 + a.winRatePct))
        : candidates
            .map((c) => ({
              championName: c.name,
              winRatePct: c.winRatePct,
              banRatePct: c.banRatePct,
            }))
            .sort((a, b) => b.banRatePct * 1.5 + b.winRatePct - (a.banRatePct * 1.5 + a.winRatePct));

    for (const entry of sortedMetaBans) {
      if (banCandidates.length >= 3) break;
      const k = normKey(entry.championName);
      if (unavailableKeys.has(k) || addedBanKeys.has(k) || k === normKey(targetForCounters)) continue;
      addedBanKeys.add(k);
      banCandidates.push({
        name: entry.championName,
        iconUrl: patchService.getChampionIconUrl(entry.championName),
        priority: entry.winRatePct >= 52 || entry.banRatePct >= 15 ? 'HIGH' : 'MEDIUM',
        reason: `Amenaza S+ en ${myRole} (${entry.winRatePct}% WR${entry.banRatePct ? ` · ${entry.banRatePct}% Ban` : ''})`,
        banRatePct: entry.banRatePct,
      });
    }
  }
  const recommendedBans = banCandidates.slice(0, 3);
  const enemyHasShields =
    champSelect.theirTeam
      .filter((s) => s.championId > 0)
      .filter((s) => HEAVY_SHIELD_CHAMPS.has(normKey(s.championName))).length >= 2;

  const opponentName = likelyLaneEnemy?.championName;
  const opponentArchetype = opponentName
    ? classifyLaneOpponentArchetype(opponentName, patchService)
    : undefined;
  const opggMatchup =
    opponentName && opggService
      ? opggService.getMatchupGuide(champSelect.localChampionName, opponentName, myRole)
      : null;

  const setup = buildChampionRuneAndItemSetup(
    {
      championName: champSelect.localChampionName,
      role: myRole,
      enemyHasHighHeal,
      enemyHeavyCc,
      enemyHeavyAp,
      enemyHeavyAd,
      enemyTankCount,
      enemyHasShields,
      opggBuild: opggLocalBuild,
      opggMatchup,
      opponentChampion: opponentName,
      opponentArchetype,
    },
    patchService,
  );

  const skillPlan = buildSkillOrderPlan(
    champSelect.localChampionName,
    myRole,
    0,
    undefined,
    patchService.getChampionSpells(champSelect.localChampionName),
    undefined,
    opggLocalBuild?.skillOrder,
    opponentName,
    opponentArchetype,
    opggMatchup?.skillOrder,
  );

  return {
    localChampionIconUrl:
      champSelect.localChampionId > 0 && champSelect.localChampionName !== 'Sin elegir'
        ? patchService.getChampionIconUrl(champSelect.localChampionName)
        : undefined,
    dataSource: opggLocalBuild ? 'OP.GG en vivo' : opggService?.getSourceLabel() ?? 'Base local',
    archetypeLabel: setup.archetypeLabel,
    likelyLaneEnemy,
    alerts,
    recommendedBans,
    teamScalingCurve,
    teamDamageBalance: { adCount, apCount, tankCount, hardCcCount },
    suggestedChampions,
    recommendedRunePage: setup.runePage,
    recommendedSpells: setup.recommendedSpells,
    skillPlan,
    recommendedItemSet: setup.itemSet,
  };
}

export interface RolePoolGapReport {
  role: Role;
  champions: string[];
  hasAp: boolean;
  hasAd: boolean;
  hasTank: boolean;
  hasHardCc: boolean;
  hasLateScaling: boolean;
  gaps: string[];
  scorePct: number;
  suggestedAdditions: Array<{
    name: string;
    iconUrl: string;
    reason: string;
    metaWinratePct: number;
    metaOpScore: number;
  }>;
}

export function analyzeChampionPool(
  pool: Record<string, string[]>,
  patchService: PatchSyncService,
  opggService?: OpggMetaService,
): Record<'TOP' | 'JUNGLE' | 'MIDDLE' | 'BOTTOM' | 'UTILITY', RolePoolGapReport> {
  const roles: Array<'TOP' | 'JUNGLE' | 'MIDDLE' | 'BOTTOM' | 'UTILITY'> = [
    'TOP',
    'JUNGLE',
    'MIDDLE',
    'BOTTOM',
    'UTILITY',
  ];
  const result = {} as Record<'TOP' | 'JUNGLE' | 'MIDDLE' | 'BOTTOM' | 'UTILITY', RolePoolGapReport>;

  for (const role of roles) {
    const champs = (pool[role] ?? []).filter(Boolean);
    const ownedKeySet = new Set(champs.map((c) => normKey(c)));
    const tagsList = champs.map((c) => patchService.getChampionTags(c));
    const hasAp = tagsList.some((t) => t.damageProfile === 'AP' || t.damageProfile === 'HYBRID');
    const hasAd = tagsList.some((t) => t.damageProfile === 'AD' || t.damageProfile === 'HYBRID');
    const hasTank = tagsList.some((t) => t.isTank);
    const hasHardCc = tagsList.some((t) => t.hasHardCC);
    const hasLateScaling = tagsList.some((t) => t.scaling === 'LATE');

    const gaps: string[] = [];
    if (champs.length < 2) gaps.push('Añade al menos 2-3 campeones para evitar bans/picks robados.');
    if (!hasAp && role !== 'BOTTOM') gaps.push('Falta un campeón de daño AP para balancear equipos full AD.');
    if (!hasAd && role !== 'UTILITY') gaps.push('Falta un campeón de daño AD.');
    if (!hasTank && (role === 'TOP' || role === 'JUNGLE' || role === 'UTILITY')) {
      gaps.push('Falta un Tanque / Frontline con engage.');
    }
    if (!hasHardCc && role !== 'BOTTOM') gaps.push('Falta un pick con CC duro.');
    if (!hasLateScaling) gaps.push('Sin pick de escalado Late.');

    // Recommend up to 3 OP meta picks that actually fill the detected gaps
    const roleMeta = opggService?.getLaneMeta(role) ?? [];
    const poolCandidates =
      roleMeta.length > 0
        ? roleMeta.map((e) => ({
            name: e.championName,
            wr: e.winRatePct,
            opScore: computeMetaOpScore({
              winRatePct: e.winRatePct,
              pickRatePct: e.pickRatePct,
              banRatePct: e.banRatePct,
              opggTier: e.opggTier,
            }),
          }))
        : getMetaChampionsForRole(role).map((m) => ({
            name: m.name,
            wr: m.winrateByRole[role] ?? 50.5,
            opScore: computeMetaOpScore({
              winRatePct: m.winrateByRole[role] ?? 50.5,
              pickRatePct: m.tier === 'S' ? 9 : 4.5,
              banRatePct: m.tier === 'S' ? 14 : 4,
              opggTier: m.tier === 'S' ? 1 : 2,
            }),
          }));

    const suggestedAdditions: RolePoolGapReport['suggestedAdditions'] = [];
    const addedKeys = new Set<string>();
    const tryAddSuggestion = (
      matchFn: (tags: ReturnType<PatchSyncService['getChampionTags']>) => boolean,
      reason: string,
    ) => {
      if (suggestedAdditions.length >= 3) return;
      const pick = [...poolCandidates]
        .filter((c) => !ownedKeySet.has(normKey(c.name)) && !addedKeys.has(normKey(c.name)))
        .filter((c) => matchFn(patchService.getChampionTags(c.name)))
        .sort((a, b) => b.opScore - a.opScore)[0];
      if (!pick) return;
      addedKeys.add(normKey(pick.name));
      suggestedAdditions.push({
        name: pick.name,
        iconUrl: patchService.getChampionIconUrl(pick.name),
        reason,
        metaWinratePct: pick.wr,
        metaOpScore: pick.opScore,
      });
    };

    if (!hasAp && role !== 'BOTTOM') tryAddSuggestion((t) => t.damageProfile === 'AP', 'Cubre daño AP');
    if (!hasTank && (role === 'TOP' || role === 'JUNGLE' || role === 'UTILITY')) {
      tryAddSuggestion((t) => t.isTank, 'Aporta Frontline');
    }
    if (!hasHardCc && role !== 'BOTTOM') tryAddSuggestion((t) => t.hasHardCC, 'Suma CC duro');
    if (!hasAd && role !== 'UTILITY') tryAddSuggestion((t) => t.damageProfile === 'AD', 'Cubre daño AD');
    if (!hasLateScaling) tryAddSuggestion((t) => t.scaling === 'LATE', 'Escalado Late');
    while (suggestedAdditions.length < 2) {
      const before = suggestedAdditions.length;
      tryAddSuggestion(() => true, 'Top meta del parche');
      if (suggestedAdditions.length === before) break;
    }

    const scorePct = Math.max(25, Math.min(100, 100 - gaps.length * 16));
    result[role] = {
      role,
      champions: champs,
      hasAp,
      hasAd,
      hasTank,
      hasHardCc,
      hasLateScaling,
      gaps,
      scorePct,
      suggestedAdditions,
    };
  }

  return result;
}

export function computeTierFromWr(wr: number, baseTier?: 'S' | 'A' | 'B'): 'S+' | 'S' | 'A' | 'B' {
  if (wr >= 52.3) return 'S+';
  if (wr >= 51.7 || baseTier === 'S') return 'S';
  if (wr >= 50.8 || baseTier === 'A') return 'A';
  return 'B';
}

function buildCompactChampTags(
  damageProfile: string,
  isTank: boolean,
  hasHardCC: boolean,
  highHealing: boolean,
): string[] {
  const tags: string[] = [];
  if (isTank) tags.push('🛡️ Tanque');
  if (damageProfile === 'AP') tags.push('✨ AP');
  else if (damageProfile === 'AD') tags.push('⚔️ AD');
  else if (damageProfile === 'HYBRID') tags.push('⚡ Híbrido');
  if (hasHardCC) tags.push('⛓️ CC');
  else if (highHealing) tags.push('🩸 Sustain');
  return tags.slice(0, 3);
}

export function buildHomeDashboard(
  patchService: PatchSyncService,
  playerStats?: PlayerStatsSyncService,
  opggService?: OpggMetaService,
  userProfile?: UserProfile,
): HomeDashboardData {
  const snap = playerStats?.getSnapshot() ?? null;
  const totalTrackedChampions = snap ? Object.keys(snap.champions).length : 0;
  const effectivePool = buildEffectiveChampionPool(userProfile, playerStats, patchService, opggService);
  const pinnedByKey = new Set<string>(
    Object.values(effectivePool)
      .flat()
      .map((n) => normKey(n)),
  );

  // 1. Personal best champions (combine mastery + recent WR + current meta WR/OP from OP.GG when loaded!)
  const topPlayed = playerStats?.getTopPlayedChampions(24) ?? [];
  const myBestChampions: HomeChampionCard[] = topPlayed
    .map((p) => {
      const meta = getMetaChampion(p.championName);
      const opggBest = opggService?.getChampionLaneMeta(p.championName);
      const fallbackTags = patchService.getChampionTags(p.championName);
      const wrValues = meta ? Object.values(meta.winrateByRole).filter((v): v is number => typeof v === 'number') : [];
      const metaWinratePct = opggBest?.winRatePct ?? (wrValues.length > 0 ? Math.max(...wrValues) : 50.0);
      const pickRatePct = opggBest?.pickRatePct;
      const banRatePct = opggBest?.banRatePct;
      const metaOpScore = opggBest
        ? computeMetaOpScore({
            winRatePct: opggBest.winRatePct,
            pickRatePct: opggBest.pickRatePct,
            banRatePct: opggBest.banRatePct,
            opggTier: opggBest.opggTier,
          })
        : computeMetaOpScore({
            winRatePct: metaWinratePct,
            pickRatePct: meta?.tier === 'S' ? 8.5 : 4.5,
            banRatePct: meta?.tier === 'S' ? 12 : 4,
            opggTier: meta?.tier === 'S' ? 1 : 2,
          });
      const tier = opggBest
        ? resolveEffectiveOpggTier(opggBest.opggTier, metaOpScore, opggBest.pickRatePct)
        : computeTierFromWr(metaWinratePct, meta?.tier);
      const roles: Role[] =
        meta && meta.roles.length > 0
          ? meta.roles
          : opggBest
            ? [opggBest.role]
            : fallbackTags.roles.length > 0
              ? fallbackTags.roles
              : ['JUNGLE'];
      const damageProfile = meta?.damageProfile ?? fallbackTags.damageProfile;
      const tags = buildCompactChampTags(
        damageProfile,
        meta?.isTank ?? fallbackTags.isTank,
        meta?.hasHardCC ?? fallbackTags.hasHardCC,
        meta?.highHealing ?? fallbackTags.highHealing,
      );
      const isPinned = pinnedByKey.has(normKey(p.championName));

      let verdictBadge = '⭐ TU MAIN';
      let verdictTone: HomeChampionCard['verdictTone'] = 'main';
      if ((p.recentGames >= 2 && p.recentWinratePct !== null && p.recentWinratePct < 45) || metaWinratePct < 49.7) {
        verdictBadge = '⚠️ EN BAJA';
        verdictTone = 'warn';
      } else if (metaWinratePct >= 51.5 && (p.masteryPoints >= 15000 || (p.recentWinratePct ?? 0) >= 55)) {
        verdictBadge = '🔥 SUBE ELO';
        verdictTone = 'climb';
      }

      const card: HomeChampionCard = {
        name: p.championName,
        iconUrl: patchService.getChampionIconUrl(p.championName),
        roles,
        tier,
        metaWinratePct,
        pickRatePct,
        banRatePct,
        metaOpScore,
        isPinned,
        damageProfile,
        tags,
        youPlay: true,
        masteryLevel: p.masteryLevel,
        masteryPoints: p.masteryPoints,
        recentGames: p.recentGames,
        recentWins: p.recentWins,
        recentWinratePct: p.recentWinratePct,
        avgKda: p.avgKda,
        verdictBadge,
        verdictTone,
      };
      const sortScore = (isPinned ? 25000 : 0) + (metaWinratePct >= 51.5 ? 100000 : 0) + p.masteryPoints + p.recentGames * 15000;
      return { card, sortScore };
    })
    .sort((a, b) => b.sortScore - a.sortScore)
    .slice(0, 24)
    .map((x) => x.card);

  // 2. Meta Tier List per role sorted by OP Score (WR + Pick% + Ban%), cross-referenced with user's account
  const metaTierList = {
    TOP: [] as HomeChampionCard[],
    JUNGLE: [] as HomeChampionCard[],
    MIDDLE: [] as HomeChampionCard[],
    BOTTOM: [] as HomeChampionCard[],
    UTILITY: [] as HomeChampionCard[],
  };

  for (const role of ROLES_ORDER) {
    if (role === 'UNKNOWN') continue;
    const opggLane = opggService?.isLiveMetaLoaded() ? opggService.getLaneMeta(role) : [];
    const rolePinned = new Set((effectivePool[role] ?? []).map((n) => normKey(n)));
    if (opggLane.length > 0) {
      metaTierList[role] = opggLane
        .map((entry) => {
          const meta = getMetaChampion(entry.championName);
          const fTags = patchService.getChampionTags(entry.championName);
          const personal = playerStats?.getChampionPersonalStats(entry.championName);
          const isPinned = rolePinned.has(normKey(entry.championName));
          const youPlay = isPinned || Boolean(personal && (personal.masteryPoints >= 6000 || personal.recentGames >= 1));
          const damageProfile = meta?.damageProfile ?? fTags.damageProfile;
          const metaOpScore = computeMetaOpScore({
            winRatePct: entry.winRatePct,
            pickRatePct: entry.pickRatePct,
            banRatePct: entry.banRatePct,
            opggTier: entry.opggTier,
          });
          const effectiveTier = resolveEffectiveOpggTier(entry.opggTier, metaOpScore, entry.pickRatePct);
          return {
            name: entry.championName,
            iconUrl: patchService.getChampionIconUrl(entry.championName),
            roles: meta?.roles ?? [role],
            tier: effectiveTier,
            metaWinratePct: entry.winRatePct,
            pickRatePct: entry.pickRatePct,
            banRatePct: entry.banRatePct,
            metaOpScore,
            isPinned,
            damageProfile,
            tags: buildCompactChampTags(
              damageProfile,
              meta?.isTank ?? fTags.isTank,
              meta?.hasHardCC ?? fTags.hasHardCC,
              meta?.highHealing ?? fTags.highHealing,
            ),
            youPlay,
            masteryLevel: personal?.masteryLevel ?? 0,
            masteryPoints: personal?.masteryPoints ?? 0,
            recentGames: personal?.recentGames ?? 0,
            recentWins: personal?.recentWins ?? 0,
            recentWinratePct: personal?.recentWinratePct ?? null,
            avgKda: personal?.avgKda ?? null,
            verdictBadge: youPlay ? '⭐ LO JUEGAS' : effectiveTier === 'S+' ? '🔥 ROTO S+' : `TIER ${effectiveTier}`,
            verdictTone: youPlay ? 'main' : effectiveTier === 'S+' ? 'climb' : 'meta',
          } satisfies HomeChampionCard;
        })
        .sort((a, b) => (b.metaOpScore ?? 0) - (a.metaOpScore ?? 0))
        .slice(0, 20);
      continue;
    }

    const pool = getMetaChampionsForRole(role);
    metaTierList[role] = pool
      .map((meta) => {
        const metaWinratePct = meta.winrateByRole[role] ?? Object.values(meta.winrateByRole)[0] ?? 50.0;
        const tier = computeTierFromWr(metaWinratePct, meta.tier);
        const personal = playerStats?.getChampionPersonalStats(meta.name);
        const isPinned = rolePinned.has(normKey(meta.name));
        const youPlay = isPinned || Boolean(personal && (personal.masteryPoints >= 6000 || personal.recentGames >= 1));
        const pickRatePct = meta.tier === 'S' ? 9.0 : meta.tier === 'A' ? 5.0 : 2.5;
        const banRatePct = meta.tier === 'S' ? 14.0 : 4.0;
        const metaOpScore = computeMetaOpScore({
          winRatePct: metaWinratePct,
          pickRatePct,
          banRatePct,
          opggTier: meta.tier === 'S' ? 1 : meta.tier === 'A' ? 2 : 3,
        });
        return {
          name: meta.name,
          iconUrl: patchService.getChampionIconUrl(meta.name),
          roles: meta.roles,
          tier,
          metaWinratePct,
          pickRatePct,
          banRatePct,
          metaOpScore,
          isPinned,
          damageProfile: meta.damageProfile,
          tags: buildCompactChampTags(meta.damageProfile, meta.isTank, meta.hasHardCC, meta.highHealing),
          youPlay,
          masteryLevel: personal?.masteryLevel ?? 0,
          masteryPoints: personal?.masteryPoints ?? 0,
          recentGames: personal?.recentGames ?? 0,
          recentWins: personal?.recentWins ?? 0,
          recentWinratePct: personal?.recentWinratePct ?? null,
          avgKda: personal?.avgKda ?? null,
          verdictBadge: youPlay ? '⭐ LO JUEGAS' : tier === 'S+' ? '🔥 ROTO S+' : `TIER ${tier}`,
          verdictTone: youPlay ? 'main' : tier === 'S+' ? 'climb' : 'meta',
        } satisfies HomeChampionCard;
      })
      .sort((a, b) => (b.metaOpScore ?? 0) - (a.metaOpScore ?? 0))
      .slice(0, 20);
  }

  return {
    patchVersion: patchService.getPatchVersion(),
    dataSource: opggService?.getSourceLabel() ?? 'Base local',
    summonerName: snap?.summonerName ?? null,
    syncedAt: snap?.syncedAt ?? null,
    totalTrackedChampions,
    myBestChampions,
    metaTierList,
  };
}
