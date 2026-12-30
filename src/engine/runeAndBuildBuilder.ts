import { getMetaChampion } from '../data/metaChampionStats.js';
import type { OpggChampionBuild, OpggMatchupGuide } from '../services/opggMetaService.js';
import type { PatchSyncService } from '../services/patchSync.js';
import type { LcuItemSetBlock, LcuRunePagePayload, MatchupArchetype, Role } from '../types/lol.js';
import { deduplicateExclusiveItemList, hasMutualExclusivityConflict } from './itemExclusivity.js';

export interface ChampSetupContext {
  championName: string;
  role: Role;
  enemyHasHighHeal: boolean;
  enemyHeavyCc: boolean;
  enemyHeavyAp: boolean;
  enemyHeavyAd: boolean;
  enemyTankCount?: number;
  enemyHasShields?: boolean;
  opggBuild?: OpggChampionBuild | null;
  opggMatchup?: OpggMatchupGuide | null;
  opponentChampion?: string;
  opponentArchetype?: MatchupArchetype;
  ownedItemIds?: number[];
}

const RANGED_POKE_OPPONENTS = new Set([
  'teemo', 'quinn', 'vayne', 'kayle', 'jayce', 'kennen', 'gnar', 'cassiopeia',
  'azir', 'viktor', 'xerath', 'lux', 'velkoz', 'ziggs', 'syndra', 'brand',
  'caitlyn', 'ashe', 'ezreal', 'varus', 'hwei', 'karma', 'aurora', 'smolder',
  'heimerdinger', 'orianna', 'twitch', 'jinx', 'jhin', 'aphelios', 'missfortune',
  'sivir', 'tristana', 'kaisa', 'lucian', 'draven', 'zeri', 'kogmaw', 'kalista',
  'corki', 'akshan', 'neeko', 'malzahar', 'zoe', 'anivia', 'ryze', 'taliyah',
  'senna', 'mel', 'lissandra', 'ahri', 'swain', 'vladimir',
]);

const MELEE_ALL_IN_OPPONENTS = new Set([
  'darius', 'renekton', 'riven', 'pantheon', 'jax', 'fiora', 'irelia', 'yasuo',
  'yone', 'sett', 'olaf', 'tryndamere', 'kled', 'aatrox', 'camille', 'ambessa',
  'talon', 'zed', 'fizz', 'qiyana', 'warwick', 'briar', 'masteryi', 'maestroyi',
  'rengar', 'khazix', 'katarina', 'akali', 'sylas', 'ekko', 'garen', 'mordekaiser',
  'illaoi', 'volibear', 'trundle', 'urgot', 'nasus', 'vi', 'nocturne', 'leesin',
]);

const MELEE_TANK_OPPONENTS = new Set([
  'ornn', 'malphite', 'sion', 'maokai', 'chogath', 'shen', 'drmundo', 'tahmkench',
  'zac', 'sejuani', 'amumu', 'ksante', 'poppy', 'nautilus', 'leona', 'alistar',
  'braum', 'thresh', 'rell', 'rammus', 'skarn', 'skarner', 'galio',
]);

const SLOW_KITE_BRUISERS = new Set(['darius', 'nasus', 'sett', 'mordekaiser', 'garen', 'ashe', 'singed', 'olaf']);
const HEAL_JUGGERNAUTS = new Set(['darius', 'aatrox', 'warwick', 'illaoi', 'drmundo', 'fiora', 'irelia', 'vladimir', 'briar']);
const DUEL_PRESSURE_TOPS = new Set(['gangplank', 'riven', 'fiora', 'camille', 'sett', 'garen', 'jax', 'renekton', 'darius', 'olaf', 'pantheon']);

export function classifyLaneOpponentArchetype(
  opponentChampion: string | undefined,
  patchService: PatchSyncService,
): MatchupArchetype {
  if (!opponentChampion || opponentChampion === 'Sin elegir') return 'STANDARD';
  const k = norm(opponentChampion);
  if (RANGED_POKE_OPPONENTS.has(k)) return 'RANGED_POKE';
  if (MELEE_ALL_IN_OPPONENTS.has(k)) return 'MELEE_ALL_IN';
  if (MELEE_TANK_OPPONENTS.has(k)) return 'MELEE_TANK';
  const tags = patchService.getChampionTags(opponentChampion);
  if (tags.isTank) return 'MELEE_TANK';
  if (tags.damageProfile === 'AP') return 'BURST_MAGE';
  return 'STANDARD';
}

export interface OrderedChampionBuildPlan {
  starterIds: number[];
  cheapBackComponentIds: number[];
  bootsId: number;
  coreRouteIds: number[];
  situationalIds: number[];
  alternateItemIds: number[];
  optionalItemIds: number[];
  supportEvolutionId?: number;
  supportAlternateEvolutionId?: number;
}

export interface RecommendedSummonerSpells {
  spell1Id: number; // Default D: Flash (4)
  spell2Id: number; // Default F: Role spell
  label: string;
}

export interface GeneratedChampSetup {
  archetypeLabel: string;
  runePage: LcuRunePagePayload;
  buildPlan: OrderedChampionBuildPlan;
  recommendedSpells: RecommendedSummonerSpells;
  decisionNotes?: string[];
  itemSet: {
    title: string;
    blocks: LcuItemSetBlock[];
  };
}

const SUPPORT_ONLY_IDS = new Set([
  3865, 3866, 3867, 3869, 3870, 3871, 3876, 3877,
  3190, 3109, 3107, 3050, 3222, 4643, 2065, 3504, 6617, 6620, 6621, 2524,
]);
const AD_SUPPORT_BLOODSONG_SET = new Set([
  'pantheon', 'pyke', 'senna', 'poppy', 'camille', 'ashe', 'shaco', 'blitzcrank',
]);
const AP_MAGE_SUPPORT_SET = new Set([
  'brand', 'zyra', 'xerath', 'velkoz', 'lux', 'morgana', 'neeko', 'swain', 'hwei',
  'elise', 'fiddlesticks', 'heimerdinger', 'leblanc', 'zoe', 'vex', 'annie', 'malzahar', 'mel',
]);

export interface SupportQuestEvolutionRecommendation {
  primaryId: number;
  alternateId: number;
  primaryReason: string;
  alternateBadge: string;
  alternateReason: string;
}

export function recommendSupportQuestEvolution(
  ctx: {
    championName: string;
    enemyBurstThreat?: boolean;
    isBehindOrDying?: boolean;
    existingItemIds?: Iterable<number>;
  },
  patchService: PatchSyncService,
): SupportQuestEvolutionRecommendation {
  const key = norm(ctx.championName);
  const tags = patchService.getChampionTags(ctx.championName);
  const existing = ctx.existingItemIds ? new Set(ctx.existingItemIds) : new Set<number>();
  const highBurstOrBehind = Boolean(ctx.enemyBurstThreat || ctx.isBehindOrDying);

  // 1. Enchanters (and Taric): Dream Maker (3870) / alt Celestial Opposition (3869)
  if (ENCHANTER_SET.has(key) || key === 'taric') {
    return {
      primaryId: 3870,
      alternateId: 3869,
      primaryReason: 'Burbujas de curación y daño para aliados',
      alternateBadge: '🛡️ EVOLUCIÓN ANTI-BURST',
      alternateReason: 'Elígela al evolucionar Mapamundi si te deletean de un combo.',
    };
  }

  // 2. AD / Skirmish / Auto-attack Supports: Bloodsong (3877) with Spellblade conflict guard
  if (AD_SUPPORT_BLOODSONG_SET.has(key)) {
    const conflictsSpellblade = hasMutualExclusivityConflict(3877, existing, patchService);
    if (!conflictsSpellblade) {
      return {
        primaryId: 3877,
        alternateId: 3869,
        primaryReason: 'Amplifica daño tras habilidad (Brillo)',
        alternateBadge: '🛡️ EVOLUCIÓN ANTI-BURST',
        alternateReason: 'Elígela al evolucionar Mapamundi si necesitas aguantar burst en vez de daño extra.',
      };
    }
    return {
      primaryId: 3869,
      alternateId: 3876,
      primaryReason: 'Evita conflicto con tu ítem de Brillo y te da escudo anti-burst',
      alternateBadge: '⚡ EVOLUCIÓN ENGAGE',
      alternateReason: 'Alternativa sin pasiva Brillo: velocidad y curación al aplicar CC.',
    };
  }

  // 3. AP Mage / Poke Supports: Zaz'Zak's Realmspike (3871) / alt Celestial Opposition (3869)
  if (AP_MAGE_SUPPORT_SET.has(key) || (tags.damageProfile === 'AP' && !tags.isTank && !ENCHANTER_SET.has(key))) {
    return {
      primaryId: 3871,
      alternateId: 3869,
      primaryReason: 'Daño explosivo extra al acertar poke/habilidades',
      alternateBadge: '🛡️ EVOLUCIÓN ANTI-ASESINOS',
      alternateReason: 'Elígela al evolucionar Mapamundi si asesinos enemigos te saltan encima.',
    };
  }

  // 4. Tank / Engage / Warden Supports (Maokai, Nautilus, Leona, Thresh, Rell, Alistar, Braum, Rakan, etc.)
  if (highBurstOrBehind) {
    return {
      primaryId: 3869,
      alternateId: 3876,
      primaryReason: 'Escudo anti-burst al iniciar',
      alternateBadge: '⚡ EVOLUCIÓN ENGAGE',
      alternateReason: 'Elígela al evolucionar Mapamundi si vas cómodo y quieres curar y dar velocidad con tu CC.',
    };
  }

  return {
    primaryId: 3876,
    alternateId: 3869,
    primaryReason: 'Velocidad + curación al aplicar CC',
    alternateBadge: '🛡️ EVOLUCIÓN ANTI-BURST',
    alternateReason: 'Elígela al evolucionar Mapamundi si el rival tiene mucho burst/asesinos al iniciar.',
  };
}
const CRIT_ITEM_IDS = new Set([3031, 6676, 3508, 3036, 3033, 3085, 3046, 3094, 6673, 6675, 3032]);
const SERPENTS_FANG_ID = 6695;

function norm(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, '');
}

const ENCHANTER_SET = new Set([
  'lulu', 'soraka', 'nami', 'janna', 'karma', 'sona', 'milio', 'yuumi', 'seraphine', 'renata', 'ivern', 'zilean',
]);

const ENGAGE_TANK_SET = new Set([
  'thresh', 'nautilus', 'leona', 'alistar', 'braum', 'rell', 'blitzcrank', 'rakan', 'taric',
  'amumu', 'zac', 'sejuani', 'rammus', 'maokai', 'skarner', 'nunu', 'poppy', 'shen', 'malphite', 'galio',
]);

const GRASP_TANK_SET = new Set([
  'ornn', 'drmundo', 'sion', 'chogath', 'tahmkench', 'ksante', 'singed', 'yorick', 'nasus',
]);

const AD_ASSASSIN_SET = new Set([
  'khazix', 'zed', 'talon', 'rengar', 'qiyana', 'naafiri', 'pyke', 'shaco', 'kayn', 'bluekayn', 'pantheon',
]);

const AP_ASSASSIN_OR_BURST_JUNGLE_SET = new Set([
  'evelynn', 'elise', 'nidalee', 'ekko', 'fizz', 'katarina', 'akali', 'leblanc', 'fiddlesticks', 'taliyah',
]);

const AP_FIGHTER_CONQUEROR_SET = new Set([
  'diana', 'sylas', 'lillia', 'mordekaiser', 'gwen', 'vladimir', 'swain', 'rumble', 'volibear', 'udyr',
]);

const PTA_OR_FLEET_MARKSMAN_SET = new Set([
  'urgot', 'ezreal', 'lucian', 'missfortune', 'jhin', 'caitlyn', 'vayne', 'tristana', 'akshan', 'kaisa',
]);

const LETHAL_TEMPO_SET = new Set([
  'jinx', 'ashe', 'kogmaw', 'twitch', 'sivir', 'xayah', 'varus', 'aphelios', 'zeri', 'kalista', 'draven',
  'masteryi', 'yasuo', 'yone', 'tryndamere', 'belveth', 'nocturne', 'trundle', 'warwick',
]);

const SPELL_LABELS: Record<number, string> = {
  4: 'Destello',
  11: 'Castigo',
  12: 'Teleportación',
  14: 'Ignición',
  3: 'Extenuación',
  6: 'Fantasmal',
  7: 'Curación',
  21: 'Barrera',
  1: 'Limpiar',
};

export function recommendSummonerSpells(ctx: ChampSetupContext): RecommendedSummonerSpells {
  // Situational Cleanse (1) override for ADC/MID vs heavy hard-CC compositions
  if (ctx.enemyHeavyCc && (ctx.role === 'BOTTOM' || ctx.role === 'MIDDLE')) {
    return { spell1Id: 4, spell2Id: 1, label: 'Destello (D) + Limpiar (F · vs CC)' };
  }
  const matchupSpells = ctx.opggMatchup?.summonerSpellIds;
  if (matchupSpells) {
    const [s1, s2] = matchupSpells;
    const spell1Id = s2 === 4 ? s2 : s1;
    const spell2Id = s2 === 4 ? s1 : s2;
    const l1 = SPELL_LABELS[spell1Id] ?? `Hechizo ${spell1Id}`;
    const l2 = SPELL_LABELS[spell2Id] ?? `Hechizo ${spell2Id}`;
    return { spell1Id, spell2Id, label: `${l1} (D) + ${l2} (F · vs ${ctx.opponentChampion ?? 'Matchup'})` };
  }
  const key = norm(ctx.championName);
  const oppKey = ctx.opponentChampion ? norm(ctx.opponentChampion) : '';
  // TOP 1v1 duel-pressure Ignite override vs healing juggernauts when no matchup guide locks TP
  if (
    ctx.role === 'TOP' &&
    DUEL_PRESSURE_TOPS.has(key) &&
    oppKey &&
    HEAL_JUGGERNAUTS.has(oppKey) &&
    (!ctx.opggBuild?.summonerSpellIds || ctx.opggBuild.summonerSpellIds.includes(14))
  ) {
    return { spell1Id: 4, spell2Id: 14, label: `Destello (D) + Ignición (F · vs ${ctx.opponentChampion})` };
  }
  if (ctx.opggBuild?.summonerSpellIds) {
    const [s1, s2] = ctx.opggBuild.summonerSpellIds;
    // Keep Flash (4) on D by default
    const spell1Id = s2 === 4 ? s2 : s1;
    const spell2Id = s2 === 4 ? s1 : s2;
    const l1 = SPELL_LABELS[spell1Id] ?? `Hechizo ${spell1Id}`;
    const l2 = SPELL_LABELS[spell2Id] ?? `Hechizo ${spell2Id}`;
    return { spell1Id, spell2Id, label: `${l1} (D) + ${l2} (F)` };
  }
  // Flash (4) on D, secondary spell on F
  if (ctx.role === 'JUNGLE') {
    return { spell1Id: 4, spell2Id: 11, label: 'Destello (D) + Castigo (F)' };
  }
  if (ctx.role === 'UTILITY') {
    if (ENCHANTER_SET.has(key)) {
      return { spell1Id: 4, spell2Id: 3, label: 'Destello (D) + Extenuación (F)' };
    }
    return ctx.enemyHeavyAd
      ? { spell1Id: 4, spell2Id: 3, label: 'Destello (D) + Extenuación (F)' }
      : { spell1Id: 4, spell2Id: 14, label: 'Destello (D) + Ignición (F)' };
  }
  if (ctx.role === 'BOTTOM') {
    return { spell1Id: 4, spell2Id: 21, label: 'Destello (D) + Barrera (F)' };
  }
  if (ctx.role === 'MIDDLE') {
    if (AD_ASSASSIN_SET.has(key) || AP_ASSASSIN_OR_BURST_JUNGLE_SET.has(key) || key === 'yasuo') {
      return { spell1Id: 4, spell2Id: 14, label: 'Destello (D) + Ignición (F)' };
    }
    return { spell1Id: 4, spell2Id: 12, label: 'Destello (D) + Teleportación (F)' };
  }
  // TOP
  if (key === 'darius' || key === 'olaf' || key === 'pantheon') {
    return { spell1Id: 4, spell2Id: 14, label: 'Destello (D) + Ignición (F)' };
  }
  return { spell1Id: 4, spell2Id: 12, label: 'Destello (D) + Teleportación (F)' };
}

export function getOrderedChampionBuildPlan(
  ctx: ChampSetupContext,
  patchService: PatchSyncService,
): OrderedChampionBuildPlan {
  const key = norm(ctx.championName);
  const meta = getMetaChampion(ctx.championName);
  const tags = patchService.getChampionTags(ctx.championName);
  const isSupport = ctx.role === 'UTILITY';
  const isJungle = ctx.role === 'JUNGLE';
  const isAp = tags.damageProfile === 'AP';
  const isPureTank = tags.isTank;

  const opgg = ctx.opggBuild ?? null;
  const matchup = ctx.opggMatchup ?? null;
  const oppKey = ctx.opponentChampion ? norm(ctx.opponentChampion) : '';
  const oppArchetype: MatchupArchetype =
    ctx.opponentArchetype ?? classifyLaneOpponentArchetype(ctx.opponentChampion, patchService);
  const isMeleeLaner = !isJungle && !isSupport && !RANGED_POKE_OPPONENTS.has(key);

  // 1. Starters (500g) - prefer OP.GG matchup guide, then melee vs ranged Doran's Shield adaptation, then OP.GG meta
  const JUNGLE_PET_IDS = new Set([1101, 1102, 1103]);
  const LANE_STARTER_IDS = new Set([1054, 1055, 1056, 1082, 1083]);
  const SUPPORT_STARTER_IDS = new Set([3865]);

  let starterIds: number[];
  const validMatchupStarters = (matchup?.starterIds ?? []).filter((id) => patchService.isValidItemId(id));
  const validOpggStarters = (opgg?.starterIds ?? []).filter((id) => patchService.isValidItemId(id));
  if (isJungle) {
    const jungleFiltered = [...validMatchupStarters, ...validOpggStarters].filter(
      (id) => !LANE_STARTER_IDS.has(id) && !SUPPORT_STARTER_IDS.has(id),
    );
    if (jungleFiltered.some((id) => JUNGLE_PET_IDS.has(id))) {
      starterIds = jungleFiltered;
    } else {
      starterIds = isPureTank
        ? [1103, 2003]
        : AD_ASSASSIN_SET.has(key) || key === 'ekko' || key === 'masteryi' || key === 'maestroyi'
          ? [1102, 2003]
          : [1101, 2003];
    }
  } else if (isSupport) {
    const supFiltered = [...validMatchupStarters, ...validOpggStarters].filter((id) => !JUNGLE_PET_IDS.has(id));
    starterIds = supFiltered.some((id) => SUPPORT_STARTER_IDS.has(id)) ? supFiltered : [3865, 2003, 2003];
  } else {
    const laneMatchupFiltered = validMatchupStarters.filter(
      (id) => !JUNGLE_PET_IDS.has(id) && !SUPPORT_STARTER_IDS.has(id),
    );
    const laneFiltered = validOpggStarters.filter(
      (id) => !JUNGLE_PET_IDS.has(id) && !SUPPORT_STARTER_IDS.has(id),
    );
    if (laneMatchupFiltered.length > 0) {
      starterIds = laneMatchupFiltered;
    } else if (isMeleeLaner && oppArchetype === 'RANGED_POKE' && !isAp) {
      starterIds = [1054, 2003];
    } else if (laneFiltered.length > 0) {
      starterIds = laneFiltered;
    } else if (isAp) {
      starterIds = [1056, 2003, 2003];
    } else if (isPureTank || key === 'urgot' || key === 'darius' || key === 'garen' || key === 'sett') {
      starterIds = [1054, 2003];
    } else {
      starterIds = [1055, 2003];
    }
  }

  // 2. Boots (threat & matchup-adaptive: respects Swiftness 3009 vs slow/kite bruisers!)
  let bootsId = 3047;
  const keepSwiftness =
    (key === 'gangplank' || key === 'jhin') && (SLOW_KITE_BRUISERS.has(oppKey) || matchup?.bootsId === 3009);
  if (matchup?.bootsId && patchService.isValidItemId(matchup.bootsId)) {
    bootsId = matchup.bootsId;
  } else if (keepSwiftness && patchService.isValidItemId(3009)) {
    bootsId = 3009;
  } else if (opgg?.bootsId && patchService.isValidItemId(opgg.bootsId)) {
    bootsId = opgg.bootsId;
  } else if (isSupport && (ENCHANTER_SET.has(key) || ENGAGE_TANK_SET.has(key))) {
    bootsId = ctx.enemyHeavyCc ? 3111 : 3158;
  } else if (isAp) {
    bootsId = ctx.enemyHeavyCc ? 3111 : 3020;
  } else if (ctx.role === 'BOTTOM' || LETHAL_TEMPO_SET.has(key)) {
    bootsId = key === 'jhin' ? 3009 : 3006;
    if (!patchService.isValidItemId(bootsId)) bootsId = 3006;
  } else if (ctx.enemyHeavyCc || ctx.enemyHeavyAp) {
    bootsId = 3111;
  } else {
    bootsId = 3047;
  }
  // Override boots reactively against heavy enemy CC/AP or heavy AD (global 5v5 CC/AP wins over 1v1 Tabi; preserves Swiftness vs kite matchups & ADC boots)
  if (!isSupport && ctx.role !== 'BOTTOM' && !isAp && !keepSwiftness) {
    if (ctx.enemyHeavyCc || ctx.enemyHeavyAp) bootsId = 3111;
    else if (ctx.enemyHeavyAd && !matchup?.bootsId && bootsId !== 3006 && bootsId !== 3009) bootsId = 3047;
  } else if (isAp && ctx.enemyHeavyCc) {
    bootsId = 3111;
  }

  // 3. Ordered Core Route (OP.GG live first, normalizing transformed Tear IDs and excluding 400g components like 3070!)
  const TEAR_TRANSFORMED_TO_PURCHASABLE: Record<number, number> = {
    3040: 3003, // Seraph's Embrace -> Archangel's Staff
    3042: 3004, // Muramana -> Manamune
    3121: 3119, // Fimbulwinter -> Winter's Approach
  };
  const opggWantsEarlyTear =
    Boolean(opgg?.coreItemIds?.includes(3070)) || Boolean(matchup?.coreItemIds?.includes(3070));

  let baseCore: number[];
  if (opgg && opgg.coreItemIds.length > 0) {
    baseCore = [
      ...(matchup?.coreItemIds ?? []),
      ...opgg.coreItemIds,
      ...opgg.fourthItemIds,
      ...opgg.fifthItemIds,
    ]
      .map((id) => TEAR_TRANSFORMED_TO_PURCHASABLE[id] ?? id)
      .filter((id) => isSupport || !SUPPORT_ONLY_IDS.has(id));
  } else if (isSupport) {
    if (ENCHANTER_SET.has(key)) {
      baseCore = [3107, 3190, 3222, 4643];
    } else if (isAp) {
      baseCore = [3116, 3165, 3157, 3137];
    } else {
      baseCore = [3190, 3109, 3050, 3075];
    }
  } else if (meta && meta.coreItems.length > 0) {
    baseCore = meta.coreItems.filter((id) => !SUPPORT_ONLY_IDS.has(id));
  } else if (isPureTank) {
    baseCore = [3084, 3075, 3065, 6665, 3143];
  } else if (isAp) {
    baseCore = [6655, 3157, 3137, 3135];
  } else if (ctx.role === 'BOTTOM') {
    baseCore = [6676, 3031, 3036, 3072, 3026];
  } else if (AD_ASSASSIN_SET.has(key)) {
    baseCore = [3071, 6333, 3156, 3036, 3026];
  } else {
    // AD Fighter / Bruiser / Juggernaut
    baseCore = [3071, 6610, 3053, 6333, 3026];
  }

  const validCoreCandidates = baseCore.filter((id) => {
    if (!patchService.isValidItemId(id)) return false;
    const it = patchService.getItemById(id);
    // Strictly prevent cheap components (e.g. 3070 Tear 400g, 1082 Dark Seal 350g) or boots from occupying main Legendary slots!
    if (!it || it.isBoots || it.goldTotal < 2000) return false;
    if (id === SERPENTS_FANG_ID && !ctx.enemyHasShields && !ctx.ownedItemIds?.includes(SERPENTS_FANG_ID)) {
      return false;
    }
    return true;
  });
  const isCritBuild =
    ctx.role === 'BOTTOM' || validCoreCandidates.slice(0, 3).some((id) => CRIT_ITEM_IDS.has(id));

  let coreRouteIds = deduplicateExclusiveItemList(
    validCoreCandidates,
    ctx.ownedItemIds ?? [],
    patchService,
  ).slice(0, 5);

  // Swap Lord Dominik (3036) -> Mortal Reminder (3033) for Crit builds vs high-healing drafts
  if (ctx.enemyHasHighHeal && isCritBuild && patchService.isValidItemId(3033)) {
    const ldrIdx = coreRouteIds.indexOf(3036);
    if (ldrIdx !== -1 && !coreRouteIds.includes(3033)) {
      coreRouteIds = [...coreRouteIds];
      coreRouteIds[ldrIdx] = 3033;
    }
  }

  // 4. Cheap Early-Back Components (300g - 1300g) derived from 1st core item recipe + tier-1 boots + early Tear + cheap anti-heal
  const cheapSet = new Set<number>([1001]);
  if (opggWantsEarlyTear && patchService.isValidItemId(3070)) {
    cheapSet.add(3070);
  }
  const firstCore = coreRouteIds[0] ? patchService.getItemById(coreRouteIds[0]) : undefined;
  for (const subIdStr of firstCore?.from ?? []) {
    const subId = Number.parseInt(subIdStr, 10);
    if (patchService.isValidItemId(subId)) {
      cheapSet.add(subId);
      const subItem = patchService.getItemById(subId);
      for (const leafStr of subItem?.from ?? []) {
        const leafId = Number.parseInt(leafStr, 10);
        if (patchService.isValidItemId(leafId)) cheapSet.add(leafId);
      }
    }
  }

  if (isAp) {
    cheapSet.add(1052);
    if (ctx.enemyHasHighHeal) cheapSet.add(3916);
  } else if (isPureTank || isSupport) {
    cheapSet.add(1028);
    cheapSet.add(1029);
    if (ctx.enemyHasHighHeal) cheapSet.add(3076);
  } else {
    cheapSet.add(1036);
    cheapSet.add(1028);
    if (ctx.enemyHasHighHeal) cheapSet.add(3123);
    if (ctx.enemyHeavyAp) cheapSet.add(3155);
  }

  const cheapBackComponentIds = Array.from(cheapSet)
    .filter((id) => patchService.isValidItemId(id) && (isSupport || !SUPPORT_ONLY_IDS.has(id)))
    .sort((a, b) => (patchService.getItemById(a)?.goldTotal ?? 0) - (patchService.getItemById(b)?.goldTotal ?? 0))
    .slice(0, 6);

  // 5. Situational adaptations
  const sitSet = new Set<number>();
  if (isSupport) {
    sitSet.add(3222);
    sitSet.add(ctx.enemyHasHighHeal ? 3916 : 4643);
  } else if (isAp) {
    sitSet.add(3165);
    sitSet.add(3157);
    sitSet.add(3135);
  } else if (isPureTank) {
    sitSet.add(3075);
    sitSet.add(4401);
    sitSet.add(3143);
  } else if (ctx.role === 'BOTTOM') {
    sitSet.add(3033);
    sitSet.add(3036);
    sitSet.add(3026);
  } else {
    sitSet.add(6609);
    sitSet.add(3156);
    sitSet.add(6333);
    sitSet.add(3742);
  }

  const situationalIds = deduplicateExclusiveItemList(
    Array.from(sitSet).filter(
      (id) =>
        patchService.isValidItemId(id) &&
        (isSupport || !SUPPORT_ONLY_IDS.has(id)) &&
        (id !== SERPENTS_FANG_ID || Boolean(ctx.enemyHasShields)),
    ),
    [...(ctx.ownedItemIds ?? []), ...coreRouteIds],
    patchService,
  ).slice(0, 4);

  // 6. Alternate Items (iTero-style: 6-8 distinct full items from OP.GG 4th/5th + archetype/survival/counter options)
  const coreSet = new Set<number>([...coreRouteIds, bootsId]);
  const altRawPool: number[] = [
    ...(opgg?.fourthItemIds ?? []),
    ...(opgg?.fifthItemIds ?? []),
    ...situationalIds,
    ...(isSupport
      ? [3190, 3107, 3109, 3050, 3222, 4643, 3504, 6617]
      : isPureTank
        ? [3075, 4401, 3143, 3065, 3742, 6665, 3084, 3068]
        : isAp
          ? [3157, 3102, 3135, 3137, 3165, 3089, 4645, 3116]
          : isCritBuild
            ? [3033, 3036, 6673, 3072, 3026, 3156, 3139, 3085, 3078]
            : [6333, 3156, 3053, 3026, 6609, 3071, 6692, 6699, 3814, 3742]),
  ];
  const alternateItemIds: number[] = [];
  for (const id of altRawPool) {
    if (alternateItemIds.length >= 8) break;
    if (coreSet.has(id) || alternateItemIds.includes(id)) continue;
    if (!isSupport && SUPPORT_ONLY_IDS.has(id)) continue;
    if (id === SERPENTS_FANG_ID && !ctx.enemyHasShields) continue;
    if (!patchService.isValidItemId(id)) continue;
    const item = patchService.getItemById(id);
    if (!item || item.isBoots || item.goldTotal < 2100) continue;
    alternateItemIds.push(id);
  }

  // 7. Potions & Optionals (early components + reactive components + alternate boots + Dark Seal + Elixirs)
  const optionalSet = new Set<number>(cheapBackComponentIds);
  const isTankSupport = isSupport && (isPureTank || ENGAGE_TANK_SET.has(key));
  const isAdSupport = isSupport && AD_SUPPORT_BLOODSONG_SET.has(key) && !isTankSupport;
  const reactiveCompCandidates = isAp
    ? [3916, 1082, 3111, 3158, 3020]
    : isPureTank || isTankSupport
      ? [3076, 3047, 3111, 3158]
      : isSupport
        ? [isAdSupport ? 3123 : 3916, 3111, 3158, 3047]
        : [3123, 3155, 3140, 3047, 3111, 3006];
  for (const id of reactiveCompCandidates) {
    if (id === bootsId) continue;
    if (!patchService.isValidItemId(id)) continue;
    optionalSet.add(id);
  }
  for (const elixirId of [2138, 2139, 2140]) {
    if (patchService.isValidItemId(elixirId)) optionalSet.add(elixirId);
  }
  const optionalItemIds = Array.from(optionalSet).filter(
    (id) => isSupport || !SUPPORT_ONLY_IDS.has(id),
  );

  const supportEvo = isSupport
    ? recommendSupportQuestEvolution(
        {
          championName: ctx.championName,
          enemyBurstThreat: false,
          isBehindOrDying: false,
          existingItemIds: [...(ctx.ownedItemIds ?? []), ...coreRouteIds],
        },
        patchService,
      )
    : null;

  return {
    starterIds,
    cheapBackComponentIds,
    bootsId,
    coreRouteIds,
    situationalIds,
    alternateItemIds,
    optionalItemIds,
    ...(supportEvo
      ? {
          supportEvolutionId: supportEvo.primaryId,
          supportAlternateEvolutionId: supportEvo.alternateId,
        }
      : {}),
  };
}

/**
 * Generates patch-16.24.1-verified Perk IDs, 4-Block Shop Item Sets, and Summoner Spells tailored to the exact champion.
 */
export function buildChampionRuneAndItemSetup(
  ctx: ChampSetupContext,
  patchService: PatchSyncService,
): GeneratedChampSetup {
  const key = norm(ctx.championName);
  const tags = patchService.getChampionTags(ctx.championName);
  const champLabel = ctx.championName && ctx.championName !== 'Sin elegir' ? ctx.championName : ctx.role;
  const defShard = ctx.enemyHeavyCc ? 5013 : 5001;
  const buildPlan = getOrderedChampionBuildPlan(ctx, patchService);
  const recommendedSpells = recommendSummonerSpells(ctx);

  const isJungleRole = ctx.role === 'JUNGLE';
  const isSupportRole = ctx.role === 'UTILITY';
  const starterPool = new Set<number>(buildPlan.starterIds);
  if (isJungleRole) {
    for (const petId of [1101, 1102, 1103]) starterPool.add(petId);
  } else if (isSupportRole) {
    starterPool.add(3865);
  } else {
    for (const laneStart of [1054, 1055, 1056, 1083]) starterPool.add(laneStart);
  }
  for (const consId of [2003, 2031, 2055]) {
    if (patchService.isValidItemId(consId)) starterPool.add(consId);
  }
  const startingItemsList = Array.from(starterPool)
    .filter((id) => patchService.isValidItemId(id))
    .map((id) => ({ id: String(id), count: 1 }));

  const mainBuildIds = (
    isSupportRole && buildPlan.supportEvolutionId
      ? [buildPlan.supportEvolutionId, buildPlan.bootsId, ...buildPlan.coreRouteIds.slice(0, 4)]
      : [buildPlan.coreRouteIds[0], buildPlan.bootsId, ...buildPlan.coreRouteIds.slice(1)]
  ).filter((id): id is number => typeof id === 'number');

  const baseAltIds = buildPlan.alternateItemIds.length > 0 ? buildPlan.alternateItemIds : buildPlan.situationalIds;
  const finalAltIds =
    isSupportRole && buildPlan.supportAlternateEvolutionId
      ? [
          buildPlan.supportAlternateEvolutionId,
          ...baseAltIds.filter((id) => id !== buildPlan.supportAlternateEvolutionId && !mainBuildIds.includes(id)),
        ]
      : baseAltIds;

  const blocks: LcuItemSetBlock[] = [
    {
      type: '1. Starting Items · Inicio',
      items: startingItemsList,
    },
    {
      type: '2. Main Build · Ruta Principal',
      items: mainBuildIds.map((id) => ({ id: String(id), count: 1 })),
    },
    {
      type: '3. Alternate Items · Alternativas y Counters',
      items: finalAltIds.map((id) => ({ id: String(id), count: 1 })),
    },
    {
      type: '4. Potions & Optionals · Componentes y Elixires',
      items: (buildPlan.optionalItemIds.length > 0 ? buildPlan.optionalItemIds : buildPlan.cheapBackComponentIds).map(
        (id) => ({ id: String(id), count: 1 }),
      ),
    },
  ];

  let archetypeLabel = 'Luchador / Jungla AD (Conquistador)';
  let runePage: LcuRunePagePayload;
  const decisionNotes: string[] = [];
  const oppArchetype: MatchupArchetype =
    ctx.opponentArchetype ?? classifyLaneOpponentArchetype(ctx.opponentChampion, patchService);
  const isMeleeChamp = ctx.role !== 'JUNGLE' && ctx.role !== 'UTILITY' && !RANGED_POKE_OPPONENTS.has(key);

  if (ctx.opggMatchup?.runePage && ctx.opggMatchup.runePage.selectedPerkIds.length === 9) {
    const adaptedPerks = [...ctx.opggMatchup.runePage.selectedPerkIds];
    const adaptNotes: string[] = [];
    if (ctx.enemyHeavyCc && adaptedPerks[8] !== 5013) {
      adaptedPerks[8] = 5013;
      adaptNotes.push('+Tenacidad vs CC');
    }
    if (
      (ctx.enemyTankCount ?? 0) >= 2 &&
      (ctx.opggMatchup.runePage.primaryStyleId === 8000 || ctx.opggMatchup.runePage.subStyleId === 8000)
    ) {
      const coupIdx = adaptedPerks.indexOf(8014);
      if (coupIdx >= 0 && coupIdx < 6) {
        adaptedPerks[coupIdx] = 8017;
        adaptNotes.push('+Derribado vs Tanques');
      }
    }
    archetypeLabel = `OP.GG vs ${ctx.opponentChampion ?? 'Matchup'}${adaptNotes.length > 0 ? ` (${adaptNotes.join(' · ')})` : ''}`;
    decisionNotes.push(`Runas base cargadas del duelo directo OP.GG vs ${ctx.opponentChampion ?? 'rival'}.`);
    runePage = {
      name: `Copiloto: ${champLabel}`,
      primaryStyleId: ctx.opggMatchup.runePage.primaryStyleId,
      subStyleId: ctx.opggMatchup.runePage.subStyleId,
      selectedPerkIds: adaptedPerks,
      current: true,
    };
  } else if (ctx.opggBuild?.runePage && ctx.opggBuild.runePage.selectedPerkIds.length === 9) {
    const adaptedPerks = [...ctx.opggBuild.runePage.selectedPerkIds];
    const adaptNotes: string[] = [];

    // Always adapt defensive stat shard (index 8) to enemy composition
    if (ctx.enemyHeavyCc && adaptedPerks[8] !== 5013) {
      adaptedPerks[8] = 5013;
      adaptNotes.push('+Tenacidad vs CC');
    } else if (!ctx.enemyHeavyCc && (ctx.enemyHeavyAp || ctx.enemyHeavyAd) && adaptedPerks[8] === 5013) {
      adaptedPerks[8] = 5001;
      adaptNotes.push('+Vida escalable');
    }

    // Precision tree (8000): swap Coup de Grace (8014) -> Cut Down (8017) against 2+ enemy tanks
    if (
      (ctx.enemyTankCount ?? 0) >= 2 &&
      (ctx.opggBuild.runePage.primaryStyleId === 8000 || ctx.opggBuild.runePage.subStyleId === 8000)
    ) {
      const coupIdx = adaptedPerks.indexOf(8014);
      if (coupIdx >= 0 && coupIdx < 6) {
        adaptedPerks[coupIdx] = 8017;
        adaptNotes.push('+Derribado vs Tanques');
      }
    }

    archetypeLabel =
      adaptNotes.length > 0
        ? `OP.GG Meta (${adaptNotes.join(' · ')})`
        : 'OP.GG Meta Recomendado';
    decisionNotes.push(`Runas base desde OP.GG (${ctx.role})${adaptNotes.length > 0 ? `: ${adaptNotes.join(', ')}` : ''}.`);
    runePage = {
      name: `Copiloto: ${champLabel}`,
      primaryStyleId: ctx.opggBuild.runePage.primaryStyleId,
      subStyleId: ctx.opggBuild.runePage.subStyleId,
      selectedPerkIds: adaptedPerks,
      current: true,
    };
  } else if (ENCHANTER_SET.has(key) || (ctx.role === 'UTILITY' && tags.damageProfile === 'UTILITY' && !tags.isTank)) {
    archetypeLabel = 'Soporte Encantador (Aery)';
    runePage = {
      name: `Copiloto: ${champLabel}`,
      primaryStyleId: 8200,
      subStyleId: 8400,
      selectedPerkIds: [8214, 8226, 8210, 8237, 8473, 8453, 5007, 5008, 5011],
      current: true,
    };
  } else if (ENGAGE_TANK_SET.has(key) || (ctx.role === 'UTILITY' && tags.isTank)) {
    const subPerk1 = ctx.role === 'UTILITY' ? 8306 : 8304;
    archetypeLabel = 'Tanque Iniciador (Réplica)';
    runePage = {
      name: `Copiloto: ${champLabel}`,
      primaryStyleId: 8400,
      subStyleId: 8300,
      selectedPerkIds: [8439, 8463, 8473, 8242, subPerk1, 8347, 5007, 5010, defShard],
      current: true,
    };
  } else if (GRASP_TANK_SET.has(key) || (tags.isTank && ctx.role === 'TOP')) {
    archetypeLabel = 'Tanque de Escalado (Agarre)';
    runePage = {
      name: `Copiloto: ${champLabel}`,
      primaryStyleId: 8400,
      subStyleId: 8300,
      selectedPerkIds: [8437, 8446, 8444, 8451, 8304, 8345, 5007, 5001, defShard],
      current: true,
    };
  } else if (AD_ASSASSIN_SET.has(key)) {
    const keystone = ctx.role === 'JUNGLE' ? 8128 : 8112;
    archetypeLabel = 'Asesino AD (Burst)';
    runePage = {
      name: `Copiloto: ${champLabel}`,
      primaryStyleId: 8100,
      subStyleId: 8000,
      selectedPerkIds: [keystone, 8143, 8140, 8105, 9111, 8014, 5008, 5008, 5011],
      current: true,
    };
  } else if (AP_FIGHTER_CONQUEROR_SET.has(key) || AP_ASSASSIN_OR_BURST_JUNGLE_SET.has(key) || tags.damageProfile === 'AP') {
    if (AP_FIGHTER_CONQUEROR_SET.has(key)) {
      archetypeLabel = 'Peleador AP (Conquistador)';
      runePage = {
        name: `Copiloto: ${champLabel}`,
        primaryStyleId: 8000,
        subStyleId: 8400,
        selectedPerkIds: [8010, 9111, 9105, 8299, 8473, 8451, 5008, 5008, defShard],
        current: true,
      };
    } else if (AP_ASSASSIN_OR_BURST_JUNGLE_SET.has(key)) {
      archetypeLabel = 'Asesino / Burst AP (Electrocutar)';
      runePage = {
        name: `Copiloto: ${champLabel}`,
        primaryStyleId: 8100,
        subStyleId: 8200,
        selectedPerkIds: [8112, 8143, 8140, 8106, 8210, 8236, 5008, 5008, 5011],
        current: true,
      };
    } else {
      archetypeLabel = 'Mago de Control (Cometa Arcano)';
      runePage = {
        name: `Copiloto: ${champLabel}`,
        primaryStyleId: 8200,
        subStyleId: 8300,
        selectedPerkIds: [8229, 8226, 8210, 8237, 8345, 8347, 5008, 5008, 5011],
        current: true,
      };
    }
  } else if (ctx.role === 'BOTTOM' || LETHAL_TEMPO_SET.has(key) || PTA_OR_FLEET_MARKSMAN_SET.has(key)) {
    const keystone =
      key === 'jhin' || key === 'caitlyn'
        ? 8021
        : PTA_OR_FLEET_MARKSMAN_SET.has(key)
          ? 8005
          : 8008;
    const isUrgot = key === 'urgot';
    archetypeLabel = isUrgot ? 'Coloso AD (Ataque Intensificado)' : 'Tirador / DPS (Precisión)';
    runePage = {
      name: `Copiloto: ${champLabel}`,
      primaryStyleId: 8000,
      subStyleId: isUrgot ? 8400 : 8200,
      selectedPerkIds: isUrgot
        ? [8005, 9111, 9104, 8299, 8473, 8451, 5008, 5008, defShard]
        : [keystone, 9101, 9103, 8014, 8234, 8236, 5005, 5008, 5001],
      current: true,
    };
  } else {
    runePage = {
      name: `Copiloto: ${champLabel}`,
      primaryStyleId: 8000,
      subStyleId: 8300,
      selectedPerkIds: [8010, 9111, 9104, 8299, 8304, 8347, 5005, 5008, defShard],
      current: true,
    };
  }

  // 1v1 Resolve adaptation: Bone Plating (8473) vs Second Wind (8444)
  if (runePage.primaryStyleId === 8400 || runePage.subStyleId === 8400) {
    if (oppArchetype === 'RANGED_POKE') {
      const bpIdx = runePage.selectedPerkIds.indexOf(8473);
      if (bpIdx >= 0 && bpIdx < 6) {
        runePage.selectedPerkIds = [...runePage.selectedPerkIds];
        runePage.selectedPerkIds[bpIdx] = 8444;
        const note = `+Segundo Aire vs Poke${ctx.opponentChampion ? ` (${ctx.opponentChampion})` : ''}`;
        archetypeLabel = `${archetypeLabel} · ${note}`;
        decisionNotes.push(`Cambio 1v1: Coraza Ósea (8473) -> Segundo Aire (8444) contra rival de rango/poke.`);
      }
    } else if (oppArchetype === 'MELEE_ALL_IN') {
      const swIdx = runePage.selectedPerkIds.indexOf(8444);
      if (swIdx >= 0 && swIdx < 6) {
        runePage.selectedPerkIds = [...runePage.selectedPerkIds];
        runePage.selectedPerkIds[swIdx] = 8473;
        const note = `+Coraza Ósea vs All-In${ctx.opponentChampion ? ` (${ctx.opponentChampion})` : ''}`;
        archetypeLabel = `${archetypeLabel} · ${note}`;
        decisionNotes.push(`Cambio 1v1: Segundo Aire (8444) -> Coraza Ósea (8473) contra rival melee explosivo.`);
      }
    }
  }

  if (isMeleeChamp && oppArchetype === 'RANGED_POKE' && buildPlan.starterIds.includes(1054)) {
    decisionNotes.push(`Starter adaptado: Escudo de Doran (1054) para aguantar poke de ${ctx.opponentChampion ?? 'rango'}.`);
  }
  if (buildPlan.bootsId === 3009 && SLOW_KITE_BRUISERS.has(ctx.opponentChampion ? norm(ctx.opponentChampion) : '')) {
    decisionNotes.push(`Botas de Rapidez (3009) protegidas para kitear ralentizaciones de ${ctx.opponentChampion}.`);
  }
  decisionNotes.push(`Hechizos: ${recommendedSpells.label}.`);

  return {
    archetypeLabel,
    runePage,
    buildPlan,
    recommendedSpells,
    decisionNotes,
    itemSet: {
      title: `Rift Spotter: ${champLabel} (${ctx.role === 'UNKNOWN' ? 'Flex' : ctx.role})`,
      blocks,
    },
  };
}
