import type { ChampionSpellMeta, MatchupArchetype, Role, SkillKey, SkillLevelStep, SkillOrderPlan } from '../types/lol.js';

export type { SkillKey, SkillLevelStep, SkillOrderPlan };
export type BasicSkillKey = 'Q' | 'W' | 'E';

export interface LiveAbilitiesPayload {
  Q?: { abilityLevel?: number; displayName?: string };
  W?: { abilityLevel?: number; displayName?: string };
  E?: { abilityLevel?: number; displayName?: string };
  R?: { abilityLevel?: number; displayName?: string };
  [key: string]: { abilityLevel?: number; displayName?: string } | undefined;
}

interface ChampionSkillRule {
  start1to3: [BasicSkillKey, BasicSkillKey, BasicSkillKey];
  maxBasic: [BasicSkillKey, BasicSkillKey, BasicSkillKey];
  byRole?: Partial<
    Record<
      Role,
      {
        start1to3: [BasicSkillKey, BasicSkillKey, BasicSkillKey];
        maxBasic: [BasicSkillKey, BasicSkillKey, BasicSkillKey];
      }
    >
  >;
}

function normKey(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, '');
}

const SKILL_RULES: Record<string, ChampionSkillRule> = {
  // User's pool & Top / Fighter / Tank roster
  urgot: { start1to3: ['E', 'W', 'Q'], maxBasic: ['W', 'E', 'Q'] }, // Crucial: Urgot maxes W first for lvl 9 toggle!
  sion: { start1to3: ['Q', 'W', 'E'], maxBasic: ['Q', 'W', 'E'] },
  maokai: {
    start1to3: ['Q', 'W', 'E'],
    maxBasic: ['Q', 'W', 'E'],
    byRole: {
      UTILITY: { start1to3: ['W', 'Q', 'E'], maxBasic: ['Q', 'W', 'E'] },
    },
  },
  ekko: {
    start1to3: ['Q', 'E', 'W'],
    maxBasic: ['Q', 'E', 'W'],
    byRole: {
      JUNGLE: { start1to3: ['W', 'Q', 'E'], maxBasic: ['Q', 'E', 'W'] },
    },
  },
  khazix: { start1to3: ['Q', 'W', 'E'], maxBasic: ['Q', 'W', 'E'] },
  warwick: {
    start1to3: ['Q', 'W', 'E'],
    maxBasic: ['W', 'Q', 'E'],
    byRole: {
      TOP: { start1to3: ['Q', 'W', 'E'], maxBasic: ['Q', 'W', 'E'] },
    },
  },
  rengar: { start1to3: ['Q', 'W', 'E'], maxBasic: ['Q', 'E', 'W'] },
  graves: { start1to3: ['E', 'Q', 'W'], maxBasic: ['Q', 'E', 'W'] },
  pantheon: { start1to3: ['Q', 'W', 'E'], maxBasic: ['Q', 'E', 'W'] },
  nautilus: { start1to3: ['Q', 'W', 'E'], maxBasic: ['Q', 'W', 'E'] },
  brand: {
    start1to3: ['W', 'E', 'Q'],
    maxBasic: ['W', 'E', 'Q'],
    byRole: {
      JUNGLE: { start1to3: ['W', 'Q', 'E'], maxBasic: ['W', 'Q', 'E'] },
    },
  },
  jhin: { start1to3: ['Q', 'W', 'E'], maxBasic: ['Q', 'W', 'E'] },
  yasuo: { start1to3: ['Q', 'E', 'W'], maxBasic: ['Q', 'E', 'W'] },
  yone: { start1to3: ['Q', 'W', 'E'], maxBasic: ['Q', 'E', 'W'] },
  olaf: { start1to3: ['Q', 'E', 'W'], maxBasic: ['Q', 'E', 'W'] },
  viego: { start1to3: ['Q', 'W', 'E'], maxBasic: ['Q', 'E', 'W'] },
  darius: { start1to3: ['W', 'Q', 'E'], maxBasic: ['Q', 'E', 'W'] },
  garen: { start1to3: ['Q', 'E', 'W'], maxBasic: ['E', 'Q', 'W'] },
  ornn: { start1to3: ['Q', 'W', 'E'], maxBasic: ['W', 'Q', 'E'] },
  malphite: { start1to3: ['Q', 'E', 'W'], maxBasic: ['Q', 'E', 'W'] },
  drmundo: { start1to3: ['Q', 'E', 'W'], maxBasic: ['Q', 'E', 'W'] },
  mordekaiser: { start1to3: ['Q', 'E', 'W'], maxBasic: ['Q', 'E', 'W'] },
  sett: { start1to3: ['E', 'Q', 'W'], maxBasic: ['Q', 'W', 'E'] },
  aatrox: { start1to3: ['Q', 'E', 'W'], maxBasic: ['Q', 'E', 'W'] },
  renekton: { start1to3: ['Q', 'E', 'W'], maxBasic: ['Q', 'E', 'W'] },
  jax: { start1to3: ['E', 'Q', 'W'], maxBasic: ['W', 'Q', 'E'] },
  camille: { start1to3: ['W', 'Q', 'E'], maxBasic: ['Q', 'E', 'W'] },
  fiora: { start1to3: ['Q', 'E', 'W'], maxBasic: ['Q', 'E', 'W'] },
  illaoi: { start1to3: ['Q', 'W', 'E'], maxBasic: ['E', 'Q', 'W'] },
  volibear: {
    start1to3: ['E', 'W', 'Q'],
    maxBasic: ['W', 'Q', 'E'],
    byRole: {
      JUNGLE: { start1to3: ['W', 'E', 'Q'], maxBasic: ['W', 'Q', 'E'] },
    },
  },
  // Jungle
  amumu: { start1to3: ['W', 'E', 'Q'], maxBasic: ['E', 'Q', 'W'] },
  zac: { start1to3: ['W', 'Q', 'E'], maxBasic: ['E', 'W', 'Q'] },
  nocturne: { start1to3: ['Q', 'W', 'E'], maxBasic: ['Q', 'E', 'W'] },
  vi: { start1to3: ['W', 'E', 'Q'], maxBasic: ['Q', 'E', 'W'] },
  jarvaniv: { start1to3: ['E', 'Q', 'W'], maxBasic: ['Q', 'E', 'W'] },
  diana: { start1to3: ['Q', 'W', 'E'], maxBasic: ['Q', 'W', 'E'] },
  briar: { start1to3: ['W', 'Q', 'E'], maxBasic: ['W', 'Q', 'E'] },
  leesin: { start1to3: ['W', 'Q', 'E'], maxBasic: ['Q', 'W', 'E'] },
  kayn: { start1to3: ['Q', 'E', 'W'], maxBasic: ['Q', 'W', 'E'] },
  masteryi: { start1to3: ['Q', 'E', 'W'], maxBasic: ['Q', 'E', 'W'] },
  sejuani: { start1to3: ['W', 'Q', 'E'], maxBasic: ['W', 'E', 'Q'] },
  // Mid
  ahri: { start1to3: ['W', 'Q', 'E'], maxBasic: ['Q', 'W', 'E'] },
  syndra: { start1to3: ['Q', 'E', 'W'], maxBasic: ['Q', 'W', 'E'] },
  lux: { start1to3: ['E', 'Q', 'W'], maxBasic: ['E', 'Q', 'W'] },
  vladimir: { start1to3: ['Q', 'E', 'W'], maxBasic: ['Q', 'E', 'W'] },
  zed: { start1to3: ['Q', 'W', 'E'], maxBasic: ['Q', 'E', 'W'] },
  sylas: { start1to3: ['E', 'W', 'Q'], maxBasic: ['W', 'E', 'Q'] },
  lissandra: { start1to3: ['Q', 'W', 'E'], maxBasic: ['Q', 'W', 'E'] },
  // ADC
  jinx: { start1to3: ['Q', 'W', 'E'], maxBasic: ['Q', 'W', 'E'] },
  missfortune: { start1to3: ['Q', 'W', 'E'], maxBasic: ['Q', 'W', 'E'] },
  ashe: { start1to3: ['W', 'Q', 'E'], maxBasic: ['W', 'Q', 'E'] },
  caitlyn: { start1to3: ['Q', 'W', 'E'], maxBasic: ['Q', 'W', 'E'] },
  kaisa: { start1to3: ['Q', 'W', 'E'], maxBasic: ['Q', 'E', 'W'] },
  twitch: { start1to3: ['E', 'Q', 'W'], maxBasic: ['E', 'Q', 'W'] },
  ezreal: { start1to3: ['Q', 'E', 'W'], maxBasic: ['Q', 'E', 'W'] },
  // Support
  thresh: { start1to3: ['E', 'Q', 'W'], maxBasic: ['Q', 'E', 'W'] },
  leona: { start1to3: ['Q', 'E', 'W'], maxBasic: ['W', 'E', 'Q'] },
  braum: { start1to3: ['Q', 'E', 'W'], maxBasic: ['Q', 'E', 'W'] },
  lulu: { start1to3: ['E', 'Q', 'W'], maxBasic: ['E', 'W', 'Q'] },
  nami: { start1to3: ['W', 'E', 'Q'], maxBasic: ['W', 'E', 'Q'] },
  soraka: { start1to3: ['Q', 'W', 'E'], maxBasic: ['W', 'Q', 'E'] },
  blitzcrank: { start1to3: ['Q', 'E', 'W'], maxBasic: ['Q', 'E', 'W'] },
  karma: { start1to3: ['Q', 'E', 'W'], maxBasic: ['Q', 'E', 'W'] },
  alistar: { start1to3: ['Q', 'W', 'E'], maxBasic: ['Q', 'W', 'E'] },
  janna: { start1to3: ['W', 'Q', 'E'], maxBasic: ['E', 'W', 'Q'] },
};

interface MatchupSkillOverrideRule {
  matchArchetypes?: MatchupArchetype[];
  matchOpponents?: string[];
  exactPrefix?: SkillKey[];
  start1to3?: [BasicSkillKey, BasicSkillKey, BasicSkillKey];
  maxBasic?: [BasicSkillKey, BasicSkillKey, BasicSkillKey];
  note: string;
}

const MATCHUP_SKILL_OVERRIDES: Record<string, MatchupSkillOverrideRule[]> = {
  gangplank: [
    {
      matchOpponents: ['darius', 'sett', 'renekton', 'garen', 'mordekaiser', 'illaoi', 'volibear', 'trundle'],
      exactPrefix: ['Q', 'E', 'Q', 'W'],
      maxBasic: ['Q', 'E', 'W'],
      note: '2 pts en Q al Nv 3 para desgastar fuera del rango de agarre/all-in.',
    },
    {
      matchArchetypes: ['RANGED_POKE'],
      exactPrefix: ['Q', 'E', 'W', 'Q'],
      maxBasic: ['Q', 'E', 'W'],
      note: 'Barril (E) temprano al Nv 2 para contestar rango y oleada.',
    },
  ],
  malphite: [
    {
      matchArchetypes: ['MELEE_ALL_IN'],
      matchOpponents: ['tryndamere', 'jax', 'irelia', 'fiora', 'yasuo', 'yone', 'darius', 'renekton'],
      start1to3: ['W', 'E', 'Q'],
      maxBasic: ['W', 'E', 'Q'],
      note: 'Max W/E vs luchador AD cuerpo a cuerpo (armadura y reducción de vel. ataque).',
    },
    {
      matchArchetypes: ['RANGED_POKE'],
      start1to3: ['Q', 'E', 'W'],
      maxBasic: ['Q', 'E', 'W'],
      note: 'Max Q para poke y sustain de línea vs rival de rango.',
    },
  ],
  nasus: [
    {
      matchOpponents: ['darius', 'teemo', 'vayne', 'quinn', 'kennen', 'jayce', 'olaf'],
      matchArchetypes: ['RANGED_POKE'],
      exactPrefix: ['E', 'Q', 'W', 'E'],
      maxBasic: ['Q', 'E', 'W'],
      note: 'Puntos tempranos en E para farmear seguro vs lane bully/rango.',
    },
  ],
  yasuo: [
    {
      matchArchetypes: ['RANGED_POKE'],
      start1to3: ['Q', 'E', 'W'],
      maxBasic: ['Q', 'E', 'W'],
      note: 'Muro (W) asegurado al Nv 3 contra poke de rango.',
    },
    {
      matchArchetypes: ['MELEE_ALL_IN'],
      exactPrefix: ['Q', 'E', 'Q', 'W'],
      maxBasic: ['Q', 'E', 'W'],
      note: '2 pts en Q al Nv 3 para trades cortos vs melee all-in.',
    },
  ],
  irelia: [
    {
      matchArchetypes: ['RANGED_POKE'],
      start1to3: ['Q', 'E', 'W'],
      maxBasic: ['Q', 'W', 'E'],
      note: 'Q/E tempranos para all-in sobre rival de rango.',
    },
  ],
  jax: [
    {
      matchArchetypes: ['RANGED_POKE'],
      start1to3: ['E', 'Q', 'W'],
      maxBasic: ['W', 'Q', 'E'],
      note: 'E y Q en Nv 1-2 para saltar y mitigar poke de rango.',
    },
  ],
};

function complete1to18FromPrefix(
  prefix: SkillKey[],
  maxBasic: [BasicSkillKey, BasicSkillKey, BasicSkillKey],
): SkillKey[] {
  const ranks: Record<SkillKey, number> = { Q: 0, W: 0, E: 0, R: 0 };
  const seq: SkillKey[] = [];

  for (let i = 0; i < Math.min(18, prefix.length); i++) {
    const lvl = i + 1;
    const raw = prefix[i];
    const allowedR = lvl >= 16 ? 3 : lvl >= 11 ? 2 : lvl >= 6 ? 1 : 0;
    const maxBasicAllowed = Math.min(5, Math.ceil(lvl / 2));

    const isLegal =
      raw === 'R'
        ? ranks.R < allowedR
        : ranks[raw] < maxBasicAllowed && ranks[raw] < 5;

    if (isLegal) {
      ranks[raw] += 1;
      seq.push(raw);
    } else {
      const next = pickLiveNextSkill(lvl, ranks, ['Q', 'W', 'E'], maxBasic);
      ranks[next] += 1;
      seq.push(next);
    }
  }

  for (let lvl = seq.length + 1; lvl <= 18; lvl++) {
    const allowedR = lvl >= 16 ? 3 : lvl >= 11 ? 2 : lvl >= 6 ? 1 : 0;
    if (ranks.R < allowedR) {
      ranks.R += 1;
      seq.push('R');
      continue;
    }
    const maxBasicAllowed = Math.min(5, Math.ceil(lvl / 2));
    let chosen: BasicSkillKey = maxBasic[0];
    for (const candidate of maxBasic) {
      if (ranks[candidate] < maxBasicAllowed && ranks[candidate] < 5) {
        chosen = candidate;
        break;
      }
    }
    if (ranks[chosen] >= 5) {
      chosen = maxBasic.find((c) => ranks[c] < 5) ?? maxBasic[0];
    }
    ranks[chosen] += 1;
    seq.push(chosen);
  }

  return seq;
}

function generate1to18Sequence(
  start1to3: [BasicSkillKey, BasicSkillKey, BasicSkillKey],
  maxBasic: [BasicSkillKey, BasicSkillKey, BasicSkillKey],
): SkillKey[] {
  const ranks: Record<SkillKey, number> = { Q: 0, W: 0, E: 0, R: 0 };
  const seq: SkillKey[] = [];

  for (let lvl = 1; lvl <= 18; lvl++) {
    if (lvl <= 3) {
      const k = start1to3[lvl - 1];
      ranks[k] += 1;
      seq.push(k);
      continue;
    }

    if ((lvl === 6 || lvl === 11 || lvl === 16) && ranks.R < 3) {
      ranks.R += 1;
      seq.push('R');
      continue;
    }

    const maxRankAllowedAtLvl = Math.min(5, Math.ceil(lvl / 2));
    let chosen: BasicSkillKey = maxBasic[0];
    for (const candidate of maxBasic) {
      if (ranks[candidate] < maxRankAllowedAtLvl) {
        chosen = candidate;
        break;
      }
    }
    ranks[chosen] += 1;
    seq.push(chosen);
  }

  return seq;
}

function pickLiveNextSkill(
  targetLevel: number,
  currentRanks: Record<SkillKey, number>,
  start1to3: [BasicSkillKey, BasicSkillKey, BasicSkillKey],
  maxBasic: [BasicSkillKey, BasicSkillKey, BasicSkillKey],
  idealSeq?: SkillKey[],
): SkillKey {
  const allowedR = targetLevel >= 16 ? 3 : targetLevel >= 11 ? 2 : targetLevel >= 6 ? 1 : 0;
  if (currentRanks.R < allowedR) {
    return 'R';
  }

  // Respect exact early skill sequence (including 2-point Lv 3 patterns like GP Q-E-Q-W)
  if (idealSeq && idealSeq.length >= Math.min(4, targetLevel)) {
    const maxBasicAllowed = Math.min(5, Math.ceil(targetLevel / 2));
    const earlyEnd = Math.min(4, targetLevel, idealSeq.length);
    const desiredPrefix = countRanksInSequence(idealSeq.slice(0, earlyEnd));
    for (let i = 0; i < earlyEnd; i++) {
      const k = idealSeq[i];
      if (k === 'R') continue;
      if (currentRanks[k] < desiredPrefix[k] && currentRanks[k] < maxBasicAllowed && currentRanks[k] < 5) {
        return k;
      }
    }
  }

  if (targetLevel <= 3) {
    for (const k of start1to3) {
      if (currentRanks[k] === 0) return k;
    }
  } else {
    // Ensure at least 1 point in every basic ability by level 4 if missed
    for (const k of start1to3) {
      if (currentRanks[k] === 0) return k;
    }
  }

  const maxBasicAllowed = Math.min(5, Math.ceil(targetLevel / 2));
  for (const k of maxBasic) {
    if (currentRanks[k] < maxBasicAllowed) return k;
  }

  for (const k of maxBasic) {
    if (currentRanks[k] < 5) return k;
  }

  return maxBasic[0];
}

function countRanksInSequence(seq: SkillKey[]): Record<SkillKey, number> {
  const counts: Record<SkillKey, number> = { Q: 0, W: 0, E: 0, R: 0 };
  for (const k of seq) counts[k] += 1;
  return counts;
}

function sameRanks(a: Record<SkillKey, number>, b: Record<SkillKey, number>): boolean {
  return a.Q === b.Q && a.W === b.W && a.E === b.E && a.R === b.R;
}

function reconstructSpentOrder(
  idealSeq: SkillKey[],
  actualRanks: Record<SkillKey, number>,
  spentPoints: number,
  providedOrder?: SkillKey[],
): SkillKey[] {
  if (providedOrder && providedOrder.length === spentPoints && sameRanks(countRanksInSequence(providedOrder), actualRanks)) {
    return [...providedOrder];
  }

  const remaining: Record<SkillKey, number> = { ...actualRanks };
  const result: Array<SkillKey | null> = Array.from({ length: spentPoints }, () => null);

  // First place ideal matches where the player actually has a rank
  for (let i = 0; i < spentPoints; i++) {
    const idealKey = idealSeq[i];
    if (remaining[idealKey] > 0) {
      result[i] = idealKey;
      remaining[idealKey] -= 1;
    }
  }

  // Fill remaining slots with the extra/misallocated ranks
  const extras: SkillKey[] = [];
  for (const k of ['Q', 'W', 'E', 'R'] as SkillKey[]) {
    for (let c = 0; c < remaining[k]; c++) extras.push(k);
  }

  let extraIdx = 0;
  for (let i = 0; i < spentPoints; i++) {
    if (result[i] === null) {
      result[i] = extras[extraIdx++] ?? idealSeq[i];
    }
  }

  return result as SkillKey[];
}

function deriveRulesFromOpggOrder(
  order?: SkillKey[],
): {
  start1to3: [BasicSkillKey, BasicSkillKey, BasicSkillKey];
  maxBasic: [BasicSkillKey, BasicSkillKey, BasicSkillKey];
} | null {
  if (!order || order.length < 9) return null;
  const basics = order.filter((k): k is BasicSkillKey => k === 'Q' || k === 'W' || k === 'E');
  if (basics.length < 6) return null;

  const startSet: BasicSkillKey[] = [];
  for (const k of basics) {
    if (!startSet.includes(k)) startSet.push(k);
    if (startSet.length === 3) break;
  }
  for (const fallback of ['Q', 'W', 'E'] as BasicSkillKey[]) {
    if (!startSet.includes(fallback)) startSet.push(fallback);
  }

  // Max order = order in which each basic skill reaches 5 points (or count by level 13)
  const counts: Record<BasicSkillKey, number> = { Q: 0, W: 0, E: 0 };
  const finishedOrder: BasicSkillKey[] = [];
  for (const k of basics) {
    counts[k] += 1;
    if (counts[k] === 5 && !finishedOrder.includes(k)) finishedOrder.push(k);
  }
  const remaining = (['Q', 'W', 'E'] as BasicSkillKey[])
    .filter((k) => !finishedOrder.includes(k))
    .sort((a, b) => counts[b] - counts[a]);
  const maxBasic = [...finishedOrder, ...remaining].slice(0, 3) as [BasicSkillKey, BasicSkillKey, BasicSkillKey];

  return {
    start1to3: startSet.slice(0, 3) as [BasicSkillKey, BasicSkillKey, BasicSkillKey],
    maxBasic,
  };
}

export function buildSkillOrderPlan(
  championName: string,
  role: Role,
  liveLevel = 0,
  liveAbilities?: LiveAbilitiesPayload,
  spellsMeta?: ChampionSpellMeta[],
  actualSpentOrder?: SkillKey[],
  opggSkillOrder?: SkillKey[],
  opponentChampion?: string,
  opponentArchetype?: MatchupArchetype,
  opggMatchupSkillOrder?: SkillKey[],
): SkillOrderPlan {
  const champNorm = normKey(championName);
  const oppNorm = opponentChampion ? normKey(opponentChampion) : '';
  const rule = SKILL_RULES[champNorm];
  const roleOverride = rule?.byRole?.[role];

  // Resolve matchup override when no dedicated OP.GG matchup guide sequence overrides it
  const matchupCandidates = MATCHUP_SKILL_OVERRIDES[champNorm] ?? [];
  const matchedOverride =
    opponentChampion || opponentArchetype
      ? matchupCandidates.find((m) => oppNorm && m.matchOpponents?.includes(oppNorm)) ??
        matchupCandidates.find((m) => opponentArchetype && m.matchArchetypes?.includes(opponentArchetype)) ??
        null
      : null;

  const effectiveRawOrder =
    opggMatchupSkillOrder && opggMatchupSkillOrder.length >= 9
      ? opggMatchupSkillOrder
      : opggSkillOrder && opggSkillOrder.length >= 9
        ? opggSkillOrder
        : null;

  const opggDerived = deriveRulesFromOpggOrder(effectiveRawOrder ?? undefined);
  const hasMatchupOpgg = Boolean(opggMatchupSkillOrder && opggMatchupSkillOrder.length >= 9);

  const maxBasic: [BasicSkillKey, BasicSkillKey, BasicSkillKey] =
    hasMatchupOpgg && opggDerived
      ? opggDerived.maxBasic
      : matchedOverride?.maxBasic ?? opggDerived?.maxBasic ?? roleOverride?.maxBasic ?? rule?.maxBasic ?? ['Q', 'W', 'E'];

  let idealSeq: SkillKey[];
  let sourceLabel: string | undefined;
  let matchupNote: string | undefined;

  if (hasMatchupOpgg && opggMatchupSkillOrder) {
    idealSeq = complete1to18FromPrefix(opggMatchupSkillOrder, maxBasic);
    sourceLabel = opponentChampion ? `OP.GG vs ${opponentChampion}` : 'OP.GG Matchup';
    matchupNote = opponentChampion
      ? `Secuencia OP.GG específica contra ${opponentChampion}.`
      : 'Secuencia OP.GG de duelo directo.';
  } else if (matchedOverride?.exactPrefix) {
    idealSeq = complete1to18FromPrefix(matchedOverride.exactPrefix, maxBasic);
    sourceLabel = opponentChampion ? `Matchup vs ${opponentChampion}` : 'Matchup 1v1';
    matchupNote = matchedOverride.note;
  } else if (matchedOverride?.start1to3) {
    idealSeq = generate1to18Sequence(matchedOverride.start1to3, maxBasic);
    sourceLabel = opponentChampion ? `Matchup vs ${opponentChampion}` : 'Matchup 1v1';
    matchupNote = matchedOverride.note;
  } else if (opggSkillOrder && opggSkillOrder.length >= 11) {
    // Preserve exact real OP.GG sequence including 2-point Lv 3 tricks (e.g. Q-E-Q-W)!
    idealSeq = complete1to18FromPrefix(opggSkillOrder, maxBasic);
    sourceLabel = 'OP.GG en vivo';
  } else {
    const startFallback = opggDerived?.start1to3 ?? roleOverride?.start1to3 ?? rule?.start1to3 ?? ['Q', 'W', 'E'];
    idealSeq = generate1to18Sequence(startFallback, maxBasic);
    sourceLabel = opggSkillOrder && opggSkillOrder.length > 0 ? 'OP.GG en vivo' : 'Base local';
  }

  const start1to3 = [
    (idealSeq[0] === 'R' ? 'Q' : idealSeq[0]) as BasicSkillKey,
    (idealSeq[1] === 'R' ? 'W' : idealSeq[1]) as BasicSkillKey,
    (idealSeq[2] === 'R' ? 'E' : idealSeq[2]) as BasicSkillKey,
  ] as [BasicSkillKey, BasicSkillKey, BasicSkillKey];

  const maxOrder: SkillKey[] = ['R', ...maxBasic];

  const currentRanks: Record<SkillKey, number> = {
    Q: Math.max(0, liveAbilities?.Q?.abilityLevel ?? 0),
    W: Math.max(0, liveAbilities?.W?.abilityLevel ?? 0),
    E: Math.max(0, liveAbilities?.E?.abilityLevel ?? 0),
    R: Math.max(0, liveAbilities?.R?.abilityLevel ?? 0),
  };

  const hasLiveAbilities = Boolean(liveAbilities && (liveAbilities.Q || liveAbilities.W || liveAbilities.E));
  const spentPoints = hasLiveAbilities
    ? Math.min(18, currentRanks.Q + currentRanks.W + currentRanks.E + currentRanks.R)
    : Math.max(0, Math.min(18, liveLevel));

  const clampedLevel = Math.max(0, Math.min(18, liveLevel));
  const unspentPoints = hasLiveAbilities ? Math.max(0, clampedLevel - spentPoints) : 0;

  // Detect if actual spent ranks deviate from the ideal prefix (mistake correction!)
  const idealPrefixCounts = countRanksInSequence(idealSeq.slice(0, spentPoints));
  const adaptedFromMistake = hasLiveAbilities && spentPoints > 0 && !sameRanks(currentRanks, idealPrefixCounts);

  const levels1to18: SkillLevelStep[] = [];
  if (hasLiveAbilities && spentPoints > 0) {
    const spentHistory = reconstructSpentOrder(idealSeq, currentRanks, spentPoints, actualSpentOrder);
    for (let i = 0; i < spentPoints; i++) {
      const key = spentHistory[i];
      const deviated = key !== idealSeq[i];
      levels1to18.push({
        level: i + 1,
        key,
        status: deviated ? 'MISTAKE_DONE' : 'DONE',
      });
    }

    // Dynamically simulate ALL remaining levels from actual currentRanks
    const simRanks: Record<SkillKey, number> = { ...currentRanks };
    for (let lvl = spentPoints + 1; lvl <= 18; lvl++) {
      const pick = pickLiveNextSkill(lvl, simRanks, start1to3, maxBasic, idealSeq);
      simRanks[pick] = Math.min(pick === 'R' ? 3 : 5, simRanks[pick] + 1);
      let status: SkillLevelStep['status'] = 'FUTURE';
      if (unspentPoints > 0 && lvl === spentPoints + 1) {
        status = 'UPGRADE_NOW';
      } else if (unspentPoints === 0 && clampedLevel > 0 && lvl === clampedLevel + 1) {
        status = 'NEXT';
      }
      levels1to18.push({ level: lvl, key: pick, status });
    }
  } else {
    for (let idx = 0; idx < idealSeq.length; idx++) {
      const lvl = idx + 1;
      let status: SkillLevelStep['status'] = 'FUTURE';
      if (lvl <= spentPoints) {
        status = 'DONE';
      } else if (unspentPoints > 0 && lvl === spentPoints + 1) {
        status = 'UPGRADE_NOW';
      } else if (unspentPoints === 0 && clampedLevel > 0 && lvl === clampedLevel + 1) {
        status = 'NEXT';
      } else if (clampedLevel === 0 && lvl === 1) {
        status = 'NEXT';
      }
      levels1to18.push({
        level: lvl,
        key: idealSeq[idx],
        status,
      });
    }
  }

  // Which skill level slot are we recommending right now?
  const targetPointLevel =
    clampedLevel === 0
      ? 1
      : unspentPoints > 0
        ? Math.min(18, spentPoints + 1)
        : Math.min(18, clampedLevel + 1);

  const recommendNowKey = hasLiveAbilities
    ? pickLiveNextSkill(targetPointLevel, currentRanks, start1to3, maxBasic, idealSeq)
    : idealSeq[targetPointLevel - 1] ?? start1to3[0];

  const mergedSpells: ChampionSpellMeta[] = (['Q', 'W', 'E', 'R'] as SkillKey[]).map((key) => {
    const meta = spellsMeta?.find((s) => s.key === key);
    const liveName = liveAbilities?.[key]?.displayName?.trim();
    return {
      key,
      id: meta?.id ?? key,
      name: liveName || meta?.name || `Habilidad ${key}`,
      iconUrl: meta?.iconUrl ?? '',
    };
  });

  const rawAbilityName =
    liveAbilities?.[recommendNowKey]?.displayName?.trim() ||
    mergedSpells.find((s) => s.key === recommendNowKey && s.iconUrl)?.name ||
    null;

  const summaryLabel = `Max: R > ${maxBasic.join(' > ')} · Nv 1-3: ${start1to3.join(' → ')}`;

  let recommendNowText: string;
  if (clampedLevel === 0) {
    recommendNowText = `Empieza Nv 1 con [${start1to3[0]}] (${summaryLabel})`;
  } else if (unspentPoints > 0) {
    recommendNowText = adaptedFromMistake
      ? `🔄 CORRIGE AHORA (Nv ${targetPointLevel}): [${recommendNowKey}]${rawAbilityName ? ` ${rawAbilityName}` : ''}`
      : `⬆️ SUBE AHORA (Nv ${targetPointLevel}): [${recommendNowKey}]${rawAbilityName ? ` ${rawAbilityName}` : ''}`;
  } else if (clampedLevel >= 18) {
    recommendNowText = `Nivel 18 completo (${summaryLabel})`;
  } else {
    recommendNowText = adaptedFromMistake
      ? `🔄 Próximo corregido (Nv ${targetPointLevel}): [${recommendNowKey}]${rawAbilityName ? ` ${rawAbilityName}` : ''}`
      : `Próximo Nv ${targetPointLevel}: [${recommendNowKey}]${rawAbilityName ? ` ${rawAbilityName}` : ''}`;
  }

  return {
    maxOrder,
    start1to3,
    summaryLabel,
    unspentPoints,
    recommendNowKey,
    recommendNowLevel: targetPointLevel,
    recommendNowAbilityName: rawAbilityName,
    recommendNowText,
    adaptedFromMistake,
    ...(matchupNote ? { matchupNote } : {}),
    ...(sourceLabel ? { sourceLabel } : {}),
    spells: mergedSpells,
    currentRanks,
    levels1to18,
  };
}
