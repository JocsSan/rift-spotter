import { getMetaChampion } from '../data/metaChampionStats.js';
import type { OpggChampionBuild } from '../services/opggMetaService.js';
import type { PatchSyncService } from '../services/patchSync.js';
import type { LcuItemSetBlock, LcuRunePagePayload, Role } from '../types/lol.js';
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
  ownedItemIds?: number[];
  gameMode?: string;
}

const GUARDIAN_STARTER_IDS = {
  HORN: 2051,
  ORB: 3112,
  BLADE: 3177,
  HAMMER: 3184,
} as const;

function isSwiftplayMode(gameMode?: string): boolean {
  return (gameMode ?? '').toUpperCase() === 'SWIFTPLAY';
}

function remapSwiftplayStarter(starterId: number, ctx: ChampSetupContext, isAp: boolean, isPureTank: boolean): number {
  if (!isSwiftplayMode(ctx.gameMode)) return starterId;
  if (starterId === 1056 || isAp) return GUARDIAN_STARTER_IDS.ORB;
  if (starterId === 1054 || isPureTank) return GUARDIAN_STARTER_IDS.HORN;
  if (starterId === 1055 && (ctx.role === 'BOTTOM' || ctx.role === 'MIDDLE')) return GUARDIAN_STARTER_IDS.HAMMER;
  if (starterId === 1055) return GUARDIAN_STARTER_IDS.BLADE;
  return starterId;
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
  if (ctx.opggBuild?.summonerSpellIds) {
    const [s1, s2] = ctx.opggBuild.summonerSpellIds;
    // Keep Flash (4) on D by default
    const spell1Id = s2 === 4 ? s2 : s1;
    const spell2Id = s2 === 4 ? s1 : s2;
    const l1 = SPELL_LABELS[spell1Id] ?? `Hechizo ${spell1Id}`;
    const l2 = SPELL_LABELS[spell2Id] ?? `Hechizo ${spell2Id}`;
    return { spell1Id, spell2Id, label: `${l1} (D) + ${l2} (F)` };
  }
  const key = norm(ctx.championName);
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

  // 1. Starters (500g) - prefer OP.GG live starter when valid, enforcing strict role invariants
  const JUNGLE_PET_IDS = new Set([1101, 1102, 1103]);
  const LANE_STARTER_IDS = new Set([1054, 1055, 1056, 1082, 1083]);
  const SUPPORT_STARTER_IDS = new Set([3865]);

  let starterIds: number[];
  const validOpggStarters = (opgg?.starterIds ?? []).filter((id) => patchService.isValidItemId(id));
  if (isJungle) {
    const jungleFiltered = validOpggStarters.filter(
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
    const supFiltered = validOpggStarters.filter((id) => !JUNGLE_PET_IDS.has(id));
    starterIds = supFiltered.some((id) => SUPPORT_STARTER_IDS.has(id)) ? supFiltered : [3865, 2003, 2003];
  } else {
    const laneFiltered = validOpggStarters.filter(
      (id) => !JUNGLE_PET_IDS.has(id) && !SUPPORT_STARTER_IDS.has(id),
    );
    if (laneFiltered.length > 0) {
      starterIds = laneFiltered;
    } else if (isAp) {
      starterIds = [1056, 2003, 2003];
    } else if (isPureTank || key === 'urgot' || key === 'darius' || key === 'garen' || key === 'sett') {
      starterIds = [1054, 2003];
    } else {
      starterIds = [1055, 2003];
    }
  }

  if (isSwiftplayMode(ctx.gameMode) && !isJungle && !isSupport) {
    starterIds = starterIds.map((id, idx) => (idx === 0 ? remapSwiftplayStarter(id, ctx, isAp, isPureTank) : id));
    if (starterIds[0] === 1054 || starterIds[0] === 1055 || starterIds[0] === 1056) {
      starterIds[0] = remapSwiftplayStarter(starterIds[0], ctx, isAp, isPureTank);
    }
  }

  // 2. Boots (threat-adaptive overrides even over OP.GG default boots!)
  let bootsId = 3047;
  if (opgg?.bootsId && patchService.isValidItemId(opgg.bootsId)) {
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
  // Override boots reactively against heavy enemy CC/AP or heavy AD (except ADC Berserker/Swiftness core)
  if (!isSupport && ctx.role !== 'BOTTOM' && !isAp) {
    if (ctx.enemyHeavyCc || ctx.enemyHeavyAp) bootsId = 3111;
    else if (ctx.enemyHeavyAd && bootsId !== 3006) bootsId = 3047;
  } else if (isAp && ctx.enemyHeavyCc) {
    bootsId = 3111;
  }

  // 3. Ordered Core Route (OP.GG live first, strictly banning support items outside UTILITY & mutually exclusive pairs!)
  let baseCore: number[];
  if (opgg && opgg.coreItemIds.length > 0) {
    baseCore = [
      ...opgg.coreItemIds,
      ...opgg.fourthItemIds,
      ...opgg.fifthItemIds,
    ].filter((id) => isSupport || !SUPPORT_ONLY_IDS.has(id));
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

  const validCoreCandidates = baseCore.filter(
    (id) =>
      patchService.isValidItemId(id) &&
      (id !== SERPENTS_FANG_ID || Boolean(ctx.enemyHasShields) || Boolean(ctx.ownedItemIds?.includes(SERPENTS_FANG_ID))),
  );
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

  // 4. Cheap Early-Back Components (300g - 1300g) derived from 1st core item recipe + tier-1 boots + cheap anti-heal
  const cheapSet = new Set<number>([1001]);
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
  const reactiveCompCandidates = isAp
    ? [3916, 1082, 3111, 3158, 3020]
    : isPureTank
      ? [3076, 3047, 3111, 3158]
      : isSupport
        ? [3916, 3076, 3111, 3158, 3047]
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
    if (isSwiftplayMode(ctx.gameMode)) {
      for (const guardianId of [2051, 3112, 3177, 3184]) starterPool.add(guardianId);
    } else {
      for (const laneStart of [1054, 1055, 1056, 1083]) starterPool.add(laneStart);
    }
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

  if (ctx.opggBuild?.runePage && ctx.opggBuild.runePage.selectedPerkIds.length === 9) {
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

  return {
    archetypeLabel,
    runePage,
    buildPlan,
    recommendedSpells,
    itemSet: {
      title: `Rift Spotter: ${champLabel} (${ctx.role === 'UNKNOWN' ? 'Flex' : ctx.role})`,
      blocks,
    },
  };
}
