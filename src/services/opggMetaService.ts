import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.js';
import type { Role, SkillKey } from '../types/lol.js';

export interface OpggLaneMetaEntry {
  championName: string;
  role: Role;
  play: number;
  winRatePct: number;
  pickRatePct: number;
  banRatePct: number;
  opggTier: number;
  tier: 'S+' | 'S' | 'A' | 'B';
  rank: number;
}

export interface OpggMatchupGuide {
  championName: string;
  opponentName: string;
  role: Role;
  fetchedAt: string;
  winRatePct?: number;
  starterIds?: number[];
  bootsId?: number;
  coreItemIds?: number[];
  runePage?: OpggChampionBuild['runePage'];
  skillOrder?: SkillKey[];
  summonerSpellIds?: [number, number] | null;
  tips?: string[];
}

export interface OpggChampionBuild {
  championName: string;
  role: Role;
  source: 'opgg';
  fetchedAt: string;
  starterIds: number[];
  bootsId: number;
  coreItemIds: number[];
  fourthItemIds: number[];
  fifthItemIds: number[];
  runePage: {
    primaryStyleId: number;
    subStyleId: number;
    selectedPerkIds: number[];
  } | null;
  skillOrder: SkillKey[];
  summonerSpellIds: [number, number] | null;
  weakCounters: Array<{
    championName: string;
    myWinRatePct: number;
    counterWinRatePct: number;
    play: number;
  }>;
  strongCounters?: Array<{
    championName: string;
    myWinRatePct: number;
    counterWinRatePct: number;
    play: number;
  }>;
}

interface ParsedCtor {
  __ctor: string;
  args: unknown[];
}

interface OpggLaneMetaCacheFile {
  syncedAt: string;
  lang: string;
  byRole: Record<'TOP' | 'JUNGLE' | 'MIDDLE' | 'BOTTOM' | 'UTILITY', OpggLaneMetaEntry[]>;
}

const OPGG_MCP_URL = 'https://mcp-api.op.gg/mcp';
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const FAILED_BUILD_RETRY_MS = 5 * 60 * 1000;
const OPGG_ROLES: Array<'TOP' | 'JUNGLE' | 'MIDDLE' | 'BOTTOM' | 'UTILITY'> = [
  'TOP',
  'JUNGLE',
  'MIDDLE',
  'BOTTOM',
  'UTILITY',
];

const ROLE_TO_OPGG: Partial<Record<Role, string>> = {
  TOP: 'top',
  JUNGLE: 'jungle',
  MIDDLE: 'mid',
  BOTTOM: 'adc',
  UTILITY: 'support',
};

const OPGG_KEY_TO_ROLE: Record<string, 'TOP' | 'JUNGLE' | 'MIDDLE' | 'BOTTOM' | 'UTILITY'> = {
  top: 'TOP',
  jungle: 'JUNGLE',
  mid: 'MIDDLE',
  adc: 'BOTTOM',
  support: 'UTILITY',
};

const OPGG_CHAMP_OVERRIDES: Record<string, string> = {
  leesin: 'LEE_SIN',
  khazix: 'KHAZIX',
  drmundo: 'DR_MUNDO',
  chogath: 'CHOGATH',
  kaisa: 'KAISA',
  missfortune: 'MISS_FORTUNE',
  jarvaniv: 'JARVAN_IV',
  masteryi: 'MASTER_YI',
  maestroyi: 'MASTER_YI',
  bardo: 'BARD',
  nunuywillump: 'NUNU',
  nunuwillump: 'NUNU',
  nunu: 'NUNU',
  wukong: 'MONKEYKING',
  twistedfate: 'TWISTED_FATE',
  xinzhao: 'XIN_ZHAO',
  tahmkench: 'TAHM_KENCH',
  aurelionsol: 'AURELION_SOL',
  reksai: 'REKSAI',
  ksante: 'KSANTE',
  kogmaw: 'KOGMAW',
  velkoz: 'VELKOZ',
  belveth: 'BELVETH',
  renataglasc: 'RENATA',
};

function normKey(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, '');
}

export function toOpggChampionEnum(championName: string): string {
  const norm = normKey(championName);
  if (OPGG_CHAMP_OVERRIDES[norm]) return OPGG_CHAMP_OVERRIDES[norm];
  return championName
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/['’.]/g, '')
    .trim()
    .replace(/\s+/g, '_')
    .toUpperCase();
}

function mapOpggTier(opggTier: number, winRatePct: number, pickRatePct = 5): 'S+' | 'S' | 'A' | 'B' {
  if (opggTier === 0 || (opggTier === 1 && winRatePct >= 52.5 && pickRatePct >= 3.0)) return 'S+';
  if (opggTier === 1 || (opggTier === 2 && winRatePct >= 51.5 && pickRatePct >= 2.5)) return 'S';
  if (opggTier === 2 || (winRatePct >= 50.0 && pickRatePct >= 1.5)) return 'A';
  return 'B';
}

/**
 * Deterministic recursive parser for OP.GG MCP's compact constructor text format:
 * e.g. LolGetChampionAnalysis(Data([WeakCounter("Cho'Gath",642,0.44,0.56)], CoreItems([6672,6676],...)))
 */
export function parseOpggConstructorText(text: string): {
  schemas: Record<string, string[]>;
  root: ParsedCtor | null;
} {
  const schemas: Record<string, string[]> = {};
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  let bodyLine = '';

  for (const line of lines) {
    const classMatch = line.match(/^class\s+([A-Za-z0-9_]+):\s*(.*)$/);
    if (classMatch) {
      schemas[classMatch[1]] = classMatch[2]
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    } else {
      bodyLine += line;
    }
  }

  if (!bodyLine) return { schemas, root: null };

  let pos = 0;
  const skipWs = () => {
    while (pos < bodyLine.length && /\s/.test(bodyLine[pos])) pos++;
  };

  const parseString = (): string => {
    pos++; // skip opening "
    let out = '';
    while (pos < bodyLine.length) {
      const ch = bodyLine[pos++];
      if (ch === '\\' && pos < bodyLine.length) {
        out += bodyLine[pos++];
      } else if (ch === '"') {
        break;
      } else {
        out += ch;
      }
    }
    return out;
  };

  const parseValue = (): unknown => {
    skipWs();
    if (pos >= bodyLine.length) return null;
    const ch = bodyLine[pos];

    if (ch === '"') return parseString();
    if (ch === '[') {
      pos++; // skip [
      const arr: unknown[] = [];
      skipWs();
      while (pos < bodyLine.length && bodyLine[pos] !== ']') {
        const before = pos;
        arr.push(parseValue());
        skipWs();
        if (bodyLine[pos] === ',') pos++;
        skipWs();
        if (pos <= before) {
          pos++;
          continue;
        }
      }
      if (bodyLine[pos] === ']') pos++;
      return arr;
    }

    if (/[A-Za-z_]/.test(ch)) {
      const start = pos;
      while (pos < bodyLine.length && /[A-Za-z0-9_]/.test(bodyLine[pos])) pos++;
      const ident = bodyLine.slice(start, pos);
      skipWs();
      if (bodyLine[pos] === '(') {
        pos++; // skip (
        const args: unknown[] = [];
        skipWs();
        while (pos < bodyLine.length && bodyLine[pos] !== ')') {
          const before = pos;
          args.push(parseValue());
          skipWs();
          if (bodyLine[pos] === ',') pos++;
          skipWs();
          if (pos <= before) {
            pos++;
            continue;
          }
        }
        if (bodyLine[pos] === ')') pos++;
        return { __ctor: ident, args } satisfies ParsedCtor;
      }
      if (ident === 'true') return true;
      if (ident === 'false') return false;
      if (ident === 'null' || ident === 'None') return null;
      return ident;
    }

    // Number
    const start = pos;
    while (pos < bodyLine.length && /[0-9eE+\-.]/.test(bodyLine[pos])) pos++;
    if (pos === start) {
      pos++;
      return null;
    }
    const numStr = bodyLine.slice(start, pos);
    const num = Number(numStr);
    return Number.isFinite(num) ? num : numStr;
  };

  const parsed = parseValue();
  const root =
    parsed && typeof parsed === 'object' && '__ctor' in parsed ? (parsed as ParsedCtor) : null;
  return { schemas, root };
}

function ctorToObject(val: unknown, schemas: Record<string, string[]>): Record<string, unknown> | null {
  if (!val || typeof val !== 'object' || !('__ctor' in val)) return null;
  const ctor = val as ParsedCtor;
  const fields = schemas[ctor.__ctor] ?? [];
  const obj: Record<string, unknown> = {};
  for (let i = 0; i < fields.length; i++) {
    obj[fields[i]] = ctor.args[i];
  }
  return obj;
}

function toNumArray(val: unknown): number[] {
  if (!Array.isArray(val)) return [];
  return val.map((n) => Number(n)).filter((n) => Number.isFinite(n) && n > 0);
}

/**
 * Selects the best variant from an OP.GG list using winrate weighted by sample size,
 * discarding tiny samples when solid alternatives exist (Lolalytics-style).
 */
export function pickBestVariantByWinrate(
  items: unknown[],
  schemas: Record<string, string[]>,
  minPlay = 80,
): Record<string, unknown> | null {
  const objs = items
    .map((x) => ctorToObject(x, schemas) ?? (x && typeof x === 'object' ? (x as Record<string, unknown>) : null))
    .filter((o): o is Record<string, unknown> => Boolean(o));
  if (objs.length === 0) return null;

  const scored = objs.map((o, idx) => {
    const play = Number(o.play ?? 0);
    const winRaw = Number(o.win ?? 0);
    const hasStats = Number.isFinite(play) && play > 0 && Number.isFinite(winRaw) && winRaw >= 0;
    const wrPct = hasStats ? (winRaw <= 1 && winRaw > 0 ? winRaw * 100 : (winRaw / play) * 100) : 50;
    const score = hasStats
      ? wrPct + Math.min(2.5, Math.log10(Math.max(10, play)) * 0.7)
      : 50 - idx * 0.01;
    return { o, play, score, hasStats, idx };
  });

  const qualified = scored.filter((s) => s.hasStats && s.play >= minPlay);
  const pool = qualified.length > 0 ? qualified : scored;
  pool.sort((a, b) => b.score - a.score || b.play - a.play || a.idx - b.idx);
  return pool[0]?.o ?? objs[0];
}

function scoreVariantList(
  items: unknown[],
  schemas: Record<string, string[]>,
  minPlay = 80,
): Array<Record<string, unknown>> {
  const objs = items
    .map((x) => ctorToObject(x, schemas) ?? (x && typeof x === 'object' ? (x as Record<string, unknown>) : null))
    .filter((o): o is Record<string, unknown> => Boolean(o));
  return objs
    .map((o, idx) => {
      const play = Number(o.play ?? 0);
      const winRaw = Number(o.win ?? 0);
      const hasStats = Number.isFinite(play) && play > 0 && Number.isFinite(winRaw) && winRaw >= 0;
      const wrPct = hasStats ? (winRaw <= 1 && winRaw > 0 ? winRaw * 100 : (winRaw / play) * 100) : 50;
      const qualified = hasStats && play >= minPlay;
      const score = qualified
        ? wrPct + Math.min(2.5, Math.log10(Math.max(10, play)) * 0.7)
        : 45 + (hasStats ? wrPct * 0.05 : 0) - idx * 0.05;
      return { o, score, play, idx };
    })
    .sort((a, b) => b.score - a.score || b.play - a.play || a.idx - b.idx)
    .map((x) => x.o);
}

function parseOpggRuneObj(runesObj: Record<string, unknown> | null): OpggChampionBuild['runePage'] {
  if (!runesObj) return null;
  const primaryStyleId = Number(runesObj.primary_page_id ?? 0);
  const subStyleId = Number(runesObj.secondary_page_id ?? 0);
  const selectedPerkIds = [
    ...toNumArray(runesObj.primary_rune_ids),
    ...toNumArray(runesObj.secondary_rune_ids),
    ...toNumArray(runesObj.stat_mod_ids),
  ];
  if (primaryStyleId > 0 && subStyleId > 0 && selectedPerkIds.length === 9) {
    return { primaryStyleId, subStyleId, selectedPerkIds };
  }
  return null;
}

function parseOpggSkillArray(val: unknown): SkillKey[] {
  if (!Array.isArray(val)) return [];
  return val
    .map((s) => String(s).toUpperCase().trim())
    .filter((s): s is SkillKey => s === 'Q' || s === 'W' || s === 'E' || s === 'R');
}

function extractMatchupTips(dataObj: Record<string, unknown>, schemas: Record<string, string[]>): string[] {
  const tips: string[] = [];
  const pushTip = (v: unknown) => {
    if (typeof v === 'string') {
      const cleaned = v.replace(/\s+/g, ' ').trim();
      if (cleaned.length >= 6 && cleaned.length <= 240 && !tips.includes(cleaned)) {
        tips.push(cleaned);
      }
    } else if (Array.isArray(v)) {
      for (const item of v) pushTip(item);
    } else if (v && typeof v === 'object') {
      const obj = ctorToObject(v, schemas) ?? (v as Record<string, unknown>);
      for (const k of ['tip', 'summary', 'description', 'advice', 'text', 'title', 'content']) {
        if (k in obj) pushTip(obj[k]);
      }
    }
  };
  for (const field of ['tips', 'guide', 'matchup_tips', 'summary', 'laning_tips', 'strategy']) {
    if (field in dataObj) pushTip(dataObj[field]);
  }
  return tips.slice(0, 6);
}

export class OpggMetaService {
  private readonly cacheDir = path.join(config.dataDir, 'opgg-cache');
  private readonly buildsDir = path.join(config.dataDir, 'opgg-cache', 'builds');
  private readonly matchupsDir = path.join(config.dataDir, 'opgg-cache', 'matchups');
  private readonly laneMetaPath = path.join(config.dataDir, 'opgg-cache', 'lane-meta.json');

  private laneMetaByRole: Record<'TOP' | 'JUNGLE' | 'MIDDLE' | 'BOTTOM' | 'UTILITY', OpggLaneMetaEntry[]> = {
    TOP: [],
    JUNGLE: [],
    MIDDLE: [],
    BOTTOM: [],
    UTILITY: [],
  };
  private laneMetaLoaded = false;
  private buildsByKey = new Map<string, OpggChampionBuild>();
  private buildFetchInFlight = new Set<string>();
  private buildFailedUntil = new Map<string, number>();
  private matchupsByKey = new Map<string, OpggMatchupGuide>();
  private matchupFetchInFlight = new Set<string>();
  private matchupFailedUntil = new Map<string, number>();
  private metaSyncInFlight = false;

  isLiveMetaLoaded(): boolean {
    return this.laneMetaLoaded;
  }

  getSourceLabel(): string {
    return this.laneMetaLoaded ? 'OP.GG en vivo' : 'Base local';
  }

  getLaneMeta(role: Role): OpggLaneMetaEntry[] {
    if (role === 'UNKNOWN') return [];
    return this.laneMetaByRole[role] ?? [];
  }

  getChampionLaneMeta(championName: string, role?: Role): OpggLaneMetaEntry | undefined {
    const target = normKey(championName);
    if (role && role !== 'UNKNOWN') {
      return this.laneMetaByRole[role]?.find((e) => normKey(e.championName) === target);
    }
    let best: OpggLaneMetaEntry | undefined;
    for (const r of OPGG_ROLES) {
      const hit = this.laneMetaByRole[r].find((e) => normKey(e.championName) === target);
      if (hit && (!best || hit.play > best.play)) best = hit;
    }
    return best;
  }

  hasChampionBuild(championName: string, role: Role): boolean {
    if (!championName || championName === 'Sin elegir' || role === 'UNKNOWN') return false;
    return this.buildsByKey.has(`${normKey(championName)}_${role}`);
  }

  getChampionBuild(championName: string, role: Role): OpggChampionBuild | null {
    if (!championName || championName === 'Sin elegir' || role === 'UNKNOWN') return null;
    const key = `${normKey(championName)}_${role}`;
    const cached = this.buildsByKey.get(key);
    if (cached) return cached;
    void this.ensureChampionBuildLoaded(championName, role);
    return null;
  }

  private matchupKey(championName: string, opponentName: string, role: Role): string {
    return `${normKey(championName)}_vs_${normKey(opponentName)}_${role}`;
  }

  hasMatchupGuide(championName: string, opponentName: string, role: Role): boolean {
    if (!championName || !opponentName || championName === 'Sin elegir' || role === 'UNKNOWN') return false;
    return this.matchupsByKey.has(this.matchupKey(championName, opponentName, role));
  }

  getMatchupGuide(championName: string, opponentName: string, role: Role): OpggMatchupGuide | null {
    if (!championName || !opponentName || championName === 'Sin elegir' || role === 'UNKNOWN') return null;
    return this.matchupsByKey.get(this.matchupKey(championName, opponentName, role)) ?? null;
  }

  async ensureMatchupGuideLoaded(
    championName: string,
    opponentName: string,
    role: Role,
  ): Promise<OpggMatchupGuide | null> {
    if (!championName || !opponentName || championName === 'Sin elegir' || role === 'UNKNOWN') return null;
    const key = this.matchupKey(championName, opponentName, role);
    const existing = this.matchupsByKey.get(key);
    if (existing) return existing;
    if (this.matchupFetchInFlight.has(key)) return null;
    const failedUntil = this.matchupFailedUntil.get(key) ?? 0;
    if (Date.now() < failedUntil) return null;

    this.matchupFetchInFlight.add(key);
    const cacheFile = path.join(this.matchupsDir, `${key}.json`);
    try {
      // 1. Check disk cache
      try {
        const rawDisk = await fs.readFile(cacheFile, 'utf8');
        const cached = JSON.parse(rawDisk) as OpggMatchupGuide;
        if (cached?.championName && Date.now() - new Date(cached.fetchedAt).getTime() < CACHE_TTL_MS) {
          this.matchupsByKey.set(key, cached);
          this.matchupFailedUntil.delete(key);
          return cached;
        }
      } catch {
        // Cache miss
      }

      const opggPos = ROLE_TO_OPGG[role];
      if (!opggPos) {
        this.matchupFailedUntil.set(key, Date.now() + FAILED_BUILD_RETRY_MS);
        return null;
      }

      const text = await this.callMcpTool('lol_get_lane_matchup_guide', {
        champion: toOpggChampionEnum(championName),
        opponent_champion: toOpggChampionEnum(opponentName),
        position: opggPos,
        lang: config.lolLang,
      });
      if (!text) {
        this.matchupFailedUntil.set(key, Date.now() + FAILED_BUILD_RETRY_MS);
        return null;
      }

      let schemas: Record<string, string[]> = {};
      let dataObj: Record<string, unknown> | null = null;
      try {
        const trimmed = text.trim();
        if (trimmed.startsWith('{')) {
          const parsedJson = JSON.parse(trimmed) as Record<string, unknown>;
          const inner = parsedJson.data;
          dataObj = inner && typeof inner === 'object' ? (inner as Record<string, unknown>) : parsedJson;
        } else {
          const parsed = parseOpggConstructorText(text);
          schemas = parsed.schemas;
          const rootObj = ctorToObject(parsed.root, schemas);
          dataObj = ctorToObject(rootObj?.data, schemas) ?? rootObj;
        }
      } catch {
        dataObj = null;
      }

      if (!dataObj) {
        this.matchupFailedUntil.set(key, Date.now() + FAILED_BUILD_RETRY_MS);
        return null;
      }

      const resolveFieldObj = (val: unknown): Record<string, unknown> | null => {
        if (Array.isArray(val)) return pickBestVariantByWinrate(val, schemas, 30);
        return ctorToObject(val, schemas) ?? (val && typeof val === 'object' ? (val as Record<string, unknown>) : null);
      };

      const starterObj = resolveFieldObj(dataObj.starter_items);
      const bootsObj = resolveFieldObj(dataObj.boots);
      const coreObj = resolveFieldObj(dataObj.core_items);
      const runesObj = resolveFieldObj(dataObj.runes);
      const skillsObj = resolveFieldObj(dataObj.skills);
      const spellsObj = resolveFieldObj(dataObj.summoner_spells);

      const rawWr = Number(dataObj.win_rate ?? dataObj.my_win_rate ?? NaN);
      const winRatePct = Number.isFinite(rawWr) && rawWr > 0
        ? Number((rawWr <= 1 ? rawWr * 100 : rawWr).toFixed(1))
        : undefined;
      const starterIds = toNumArray(starterObj?.ids);
      const bootsArr = toNumArray(bootsObj?.ids);
      const coreItemIds = toNumArray(coreObj?.ids);
      const runePage = parseOpggRuneObj(runesObj);
      const skillOrder = parseOpggSkillArray(skillsObj?.order ?? dataObj.skill_order);
      const spellIds = toNumArray(spellsObj?.ids);
      const summonerSpellIds: [number, number] | null = spellIds.length >= 2 ? [spellIds[0], spellIds[1]] : null;
      const tips = extractMatchupTips(dataObj, schemas);

      const guide: OpggMatchupGuide = {
        championName,
        opponentName,
        role,
        fetchedAt: new Date().toISOString(),
        ...(winRatePct !== undefined ? { winRatePct } : {}),
        ...(starterIds.length > 0 ? { starterIds } : {}),
        ...(bootsArr[0] ? { bootsId: bootsArr[0] } : {}),
        ...(coreItemIds.length > 0 ? { coreItemIds } : {}),
        ...(runePage ? { runePage } : {}),
        ...(skillOrder.length > 0 ? { skillOrder } : {}),
        ...(summonerSpellIds ? { summonerSpellIds } : {}),
        ...(tips.length > 0 ? { tips } : {}),
      };

      this.matchupsByKey.set(key, guide);
      this.matchupFailedUntil.delete(key);
      await fs.mkdir(this.matchupsDir, { recursive: true });
      await fs.writeFile(cacheFile, JSON.stringify(guide, null, 2), 'utf8');
      return guide;
    } catch {
      this.matchupFailedUntil.set(key, Date.now() + FAILED_BUILD_RETRY_MS);
      return null;
    } finally {
      this.matchupFetchInFlight.delete(key);
    }
  }

  private async callMcpTool(name: string, args: Record<string, unknown>, timeoutMs = 5500): Promise<string | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(OPGG_MCP_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        signal: controller.signal,
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name,
            arguments: {
              ...args,
              client_app: 'LoLCopiloto/1.0',
            },
          },
        }),
      });
      if (!res.ok) return null;
      const json = (await res.json()) as {
        result?: { content?: Array<{ type?: string; text?: string }> };
      };
      return json.result?.content?.[0]?.text ?? null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  async loadCachedLaneMeta(): Promise<boolean> {
    try {
      const raw = await fs.readFile(this.laneMetaPath, 'utf8');
      const parsed = JSON.parse(raw) as OpggLaneMetaCacheFile;
      if (parsed?.byRole && parsed.byRole.JUNGLE?.length > 0) {
        this.laneMetaByRole = parsed.byRole;
        this.laneMetaLoaded = true;
        return Date.now() - new Date(parsed.syncedAt).getTime() < CACHE_TTL_MS;
      }
      return false;
    } catch {
      return false;
    }
  }

  async syncLaneMeta(force = false): Promise<boolean> {
    if (this.metaSyncInFlight) return this.laneMetaLoaded;
    this.metaSyncInFlight = true;
    try {
      const cacheFresh = await this.loadCachedLaneMeta();
      if (!force && cacheFresh) return true;

      const text = await this.callMcpTool('lol_list_lane_meta_champions', {
        position: 'all',
        lang: config.lolLang,
        desired_output_fields: [
          'data.positions.top[].{champion,tier,win_rate,pick_rate,ban_rate,play,rank}',
          'data.positions.jungle[].{champion,tier,win_rate,pick_rate,ban_rate,play,rank}',
          'data.positions.mid[].{champion,tier,win_rate,pick_rate,ban_rate,play,rank}',
          'data.positions.adc[].{champion,tier,win_rate,pick_rate,ban_rate,play,rank}',
          'data.positions.support[].{champion,tier,win_rate,pick_rate,ban_rate,play,rank}',
        ],
      });
      if (!text) return this.laneMetaLoaded;

      const { schemas, root } = parseOpggConstructorText(text);
      const rootObj = ctorToObject(root, schemas);
      const dataObj = ctorToObject(rootObj?.data, schemas);
      const posObj = ctorToObject(dataObj?.positions, schemas);
      if (!posObj) return this.laneMetaLoaded;

      const nextByRole: OpggLaneMetaCacheFile['byRole'] = {
        TOP: [],
        JUNGLE: [],
        MIDDLE: [],
        BOTTOM: [],
        UTILITY: [],
      };

      let total = 0;
      for (const [opggKey, role] of Object.entries(OPGG_KEY_TO_ROLE)) {
        const list = Array.isArray(posObj[opggKey]) ? (posObj[opggKey] as unknown[]) : [];
        nextByRole[role] = list
          .map((item) => {
            const o = ctorToObject(item, schemas);
            if (!o || typeof o.champion !== 'string') return null;
            const winRaw = Number(o.win_rate ?? 0.5);
            const winRatePct = Number((winRaw <= 1 ? winRaw * 100 : winRaw).toFixed(1));
            const pickRaw = Number(o.pick_rate ?? 0);
            const pickRatePct = Number((pickRaw <= 1 ? pickRaw * 100 : pickRaw).toFixed(1));
            const banRaw = Number(o.ban_rate ?? 0);
            const opggTier = Number(o.tier ?? 3);
            total += 1;
            return {
              championName: o.champion,
              role: role as Role,
              play: Math.round(Number(o.play ?? 0)),
              winRatePct,
              pickRatePct,
              banRatePct: Number((banRaw <= 1 ? banRaw * 100 : banRaw).toFixed(1)),
              opggTier,
              tier: mapOpggTier(opggTier, winRatePct, pickRatePct),
              rank: Math.round(Number(o.rank ?? 99)),
            } as OpggLaneMetaEntry;
          })
          .filter((x): x is OpggLaneMetaEntry => x !== null);
      }

      if (total === 0) return this.laneMetaLoaded;

      this.laneMetaByRole = nextByRole;
      this.laneMetaLoaded = true;

      await fs.mkdir(this.cacheDir, { recursive: true });
      const payload: OpggLaneMetaCacheFile = {
        syncedAt: new Date().toISOString(),
        lang: config.lolLang,
        byRole: nextByRole,
      };
      await fs.writeFile(this.laneMetaPath, JSON.stringify(payload, null, 2), 'utf8');
      return true;
    } catch {
      return this.laneMetaLoaded;
    } finally {
      this.metaSyncInFlight = false;
    }
  }

  async ensureChampionBuildLoaded(championName: string, role: Role): Promise<OpggChampionBuild | null> {
    if (!championName || championName === 'Sin elegir' || role === 'UNKNOWN') return null;
    const key = `${normKey(championName)}_${role}`;
    const existing = this.buildsByKey.get(key);
    if (existing) return existing;
    if (this.buildFetchInFlight.has(key)) return null;
    const failedUntil = this.buildFailedUntil.get(key) ?? 0;
    if (Date.now() < failedUntil) return null;

    this.buildFetchInFlight.add(key);
    const cacheFile = path.join(this.buildsDir, `${key}.json`);

    try {
      // 1. Check disk cache
      try {
        const rawDisk = await fs.readFile(cacheFile, 'utf8');
        const cached = JSON.parse(rawDisk) as OpggChampionBuild;
        if (cached?.coreItemIds?.length > 0 && Date.now() - new Date(cached.fetchedAt).getTime() < CACHE_TTL_MS) {
          this.buildsByKey.set(key, cached);
          this.buildFailedUntil.delete(key);
          return cached;
        }
      } catch {
        // Cache miss
      }

      // 2. Fetch live from OP.GG MCP
      const opggChamp = toOpggChampionEnum(championName);
      const opggPos = ROLE_TO_OPGG[role];
      if (!opggPos) {
        this.buildFailedUntil.set(key, Date.now() + FAILED_BUILD_RETRY_MS);
        return null;
      }

      const text = await this.callMcpTool('lol_get_champion_analysis', {
        game_mode: 'ranked',
        champion: opggChamp,
        position: opggPos,
        lang: config.lolLang,
        desired_output_fields: [
          'data.starter_items.{ids[],ids_names[],pick_rate,play,win}',
          'data.boots.{ids[],ids_names[],pick_rate,play,win}',
          'data.core_items.{ids[],ids_names[],pick_rate,play,win}',
          'data.fourth_items[].{ids[],ids_names[],pick_rate,play,win}',
          'data.fifth_items[].{ids[],ids_names[],pick_rate,play,win}',
          'data.runes.{primary_page_id,primary_rune_ids[],secondary_page_id,secondary_rune_ids[],stat_mod_ids[],pick_rate,play,win}',
          'data.skills.{order[],pick_rate,play,win}',
          'data.summoner_spells.{ids[],pick_rate,play,win}',
          'data.weak_counters[].{champion_name,my_win_rate,counter_win_rate,play}',
          'data.strong_counters[].{champion_name,my_win_rate,counter_win_rate,play}',
        ],
      });
      if (!text) {
        this.buildFailedUntil.set(key, Date.now() + FAILED_BUILD_RETRY_MS);
        return null;
      }

      const { schemas, root } = parseOpggConstructorText(text);
      const rootObj = ctorToObject(root, schemas);
      const dataObj = ctorToObject(rootObj?.data, schemas);
      if (!dataObj) {
        this.buildFailedUntil.set(key, Date.now() + FAILED_BUILD_RETRY_MS);
        return null;
      }

      const resolveBestObj = (val: unknown, minPlay = 80): Record<string, unknown> | null =>
        Array.isArray(val) ? pickBestVariantByWinrate(val, schemas, minPlay) : ctorToObject(val, schemas);

      const starterObj = resolveBestObj(dataObj.starter_items, 80);
      const bootsObj = resolveBestObj(dataObj.boots, 80);
      const coreObj = resolveBestObj(dataObj.core_items, 80);
      const runesObj = resolveBestObj(dataObj.runes, 80);
      const skillsObj = resolveBestObj(dataObj.skills, 80);
      const spellsObj = resolveBestObj(dataObj.summoner_spells, 80);

      const fourthArr = Array.isArray(dataObj.fourth_items) ? dataObj.fourth_items : [];
      const fifthArr = Array.isArray(dataObj.fifth_items) ? dataObj.fifth_items : [];
      const countersArr = Array.isArray(dataObj.weak_counters) ? dataObj.weak_counters : [];
      const strongCountersArr = Array.isArray(dataObj.strong_counters) ? dataObj.strong_counters : [];

      const starterIds = toNumArray(starterObj?.ids);
      const bootsIds = toNumArray(bootsObj?.ids);
      const coreItemIds = toNumArray(coreObj?.ids);

      const fourthItemIds = scoreVariantList(fourthArr, schemas, 80)
        .flatMap((o) => toNumArray(o.ids))
        .filter((id, idx, arr) => arr.indexOf(id) === idx);
      const fifthItemIds = scoreVariantList(fifthArr, schemas, 80)
        .flatMap((o) => toNumArray(o.ids))
        .filter((id, idx, arr) => arr.indexOf(id) === idx);

      const runePage = parseOpggRuneObj(runesObj);
      const skillOrder = parseOpggSkillArray(skillsObj?.order);

      const spellIds = toNumArray(spellsObj?.ids);
      const summonerSpellIds: [number, number] | null =
        spellIds.length >= 2 ? [spellIds[0], spellIds[1]] : null;

      const parseCounters = (arr: unknown[]) =>
        arr
          .map((c) => {
            const o = ctorToObject(c, schemas);
            if (!o || typeof o.champion_name !== 'string') return null;
            const myWr = Number(o.my_win_rate ?? 0.5);
            const cWr = Number(o.counter_win_rate ?? 0.5);
            return {
              championName: o.champion_name,
              myWinRatePct: Number((myWr <= 1 ? myWr * 100 : myWr).toFixed(1)),
              counterWinRatePct: Number((cWr <= 1 ? cWr * 100 : cWr).toFixed(1)),
              play: Math.round(Number(o.play ?? 0)),
            };
          })
          .filter((x): x is NonNullable<typeof x> => Boolean(x))
          .slice(0, 6);

      const weakCounters = parseCounters(countersArr);
      const strongCounters = parseCounters(strongCountersArr);

      if (coreItemIds.length === 0) {
        this.buildFailedUntil.set(key, Date.now() + FAILED_BUILD_RETRY_MS);
        return null;
      }

      const build: OpggChampionBuild = {
        championName,
        role,
        source: 'opgg',
        fetchedAt: new Date().toISOString(),
        starterIds,
        bootsId: bootsIds[0] ?? 0,
        coreItemIds,
        fourthItemIds,
        fifthItemIds,
        runePage,
        skillOrder,
        summonerSpellIds,
        weakCounters,
        strongCounters,
      };

      this.buildsByKey.set(key, build);
      this.buildFailedUntil.delete(key);
      await fs.mkdir(this.buildsDir, { recursive: true });
      await fs.writeFile(cacheFile, JSON.stringify(build, null, 2), 'utf8');
      return build;
    } catch {
      this.buildFailedUntil.set(key, Date.now() + FAILED_BUILD_RETRY_MS);
      return null;
    } finally {
      this.buildFetchInFlight.delete(key);
    }
  }
}
