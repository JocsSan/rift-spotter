import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.js';
import { META_CHAMPIONS } from '../data/metaChampionStats.js';
import {
  FALLBACK_CHAMPIONS,
  FALLBACK_CHAMPION_TAGS,
  FALLBACK_ITEMS,
  FALLBACK_PATCH_VERSION,
} from '../data/fallbackPatchData.js';
import type {
  ChampionSpellMeta,
  ChampionTacticalTags,
  DamageProfile,
  PatchChampion,
  PatchItem,
  Role,
  SkillKey,
} from '../types/lol.js';

interface DDragonItemRaw {
  name: string;
  plaintext?: string;
  description?: string;
  gold?: { total?: number; base?: number; purchasable?: boolean };
  tags?: string[];
  stats?: Record<string, number>;
  from?: string[];
  into?: string[];
  maps?: Record<string, boolean>;
  inStore?: boolean;
}

interface DDragonChampionRaw {
  id: string;
  key: string;
  name: string;
  title: string;
  tags?: string[];
}

interface PatchMeta {
  version: string;
  lang: string;
  syncedAt: string;
}

const ANTI_HEAL_IDS = new Set([3123, 3916, 3076, 6609, 3033, 3075, 3165]);
const ARMOR_PEN_IDS = new Set([3071, 3036, 3033, 3142, 6694, 3035]);
const MAGIC_PEN_IDS = new Set([3135, 3137, 4645, 3020, 4630]);
const SUPPORT_UTILITY_IDS = new Set([3190, 3109, 3107, 3050, 3222, 4643, 2065, 3504, 6616, 6617, 6620, 6621]);
const SWIFTPLAY_STARTER_IDS = new Set([2051, 3112, 3177, 3184]);

function normalizeKey(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '');
}

async function fetchJsonWithTimeout<T>(url: string, timeoutMs = 4000): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} fetching ${url}`);
    }
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

const SKILL_KEYS: SkillKey[] = ['Q', 'W', 'E', 'R'];

const CHAMPION_DDRAGON_ID_OVERRIDES: Record<string, string> = {
  leesin: 'LeeSin',
  khazix: 'Khazix',
  drmundo: 'DrMundo',
  kaisa: 'Kaisa',
  missfortune: 'MissFortune',
  jarvaniv: 'JarvanIV',
  masteryi: 'MasterYi',
  maestroyi: 'MasterYi',
  bardo: 'Bard',
  twistedfate: 'TwistedFate',
  xinzhao: 'XinZhao',
  tahmkench: 'TahmKench',
  aurelionsol: 'AurelionSol',
  ksante: 'KSante',
  reksai: 'RekSai',
  chogath: 'Chogath',
  kogmaw: 'KogMaw',
  velkoz: 'Velkoz',
  belveth: 'Belveth',
  nunuwillump: 'Nunu',
  nunu: 'Nunu',
  wukong: 'MonkeyKing',
  renataglasc: 'Renata',
};

interface DDragonChampionDetailRaw {
  data?: Record<
    string,
    {
      spells?: Array<{
        id?: string;
        name?: string;
        image?: { full?: string };
      }>;
    }
  >;
}

export class PatchSyncService {
  private patchVersion = FALLBACK_PATCH_VERSION;
  private itemsById = new Map<number, PatchItem>();
  private championsByKey = new Map<string, PatchChampion>();
  private championsByNumericId = new Map<number, PatchChampion>();
  private tagsByKey = new Map<string, ChampionTacticalTags>();
  private spellsByChampKey = new Map<string, ChampionSpellMeta[]>();
  private spellFetchInFlight = new Set<string>();

  constructor() {
    this.loadFallbackData();
  }

  private loadFallbackData(): void {
    this.patchVersion = FALLBACK_PATCH_VERSION;
    this.itemsById.clear();
    for (const item of FALLBACK_ITEMS) {
      this.itemsById.set(item.id, item);
    }

    this.championsByKey.clear();
    this.championsByNumericId.clear();
    for (const champ of FALLBACK_CHAMPIONS) {
      this.championsByKey.set(normalizeKey(champ.name), champ);
      this.championsByKey.set(normalizeKey(champ.id), champ);
      const numId = Number.parseInt(champ.key, 10);
      if (Number.isFinite(numId)) this.championsByNumericId.set(numId, champ);
    }

    this.tagsByKey.clear();
    for (const tag of FALLBACK_CHAMPION_TAGS) {
      this.tagsByKey.set(normalizeKey(tag.championKey), tag);
      this.tagsByKey.set(normalizeKey(tag.name), tag);
    }
    for (const meta of META_CHAMPIONS) {
      const tag: ChampionTacticalTags = {
        championKey: normalizeKey(meta.key),
        name: meta.name,
        damageProfile: meta.damageProfile,
        hasHardCC: meta.hasHardCC,
        hasMobility: meta.hasMobility,
        highHealing: meta.highHealing,
        isTank: meta.isTank,
        scaling: 'MID',
        roles: meta.roles,
      };
      this.tagsByKey.set(normalizeKey(meta.key), tag);
      this.tagsByKey.set(normalizeKey(meta.name), tag);
    }
  }

  async syncPatch(): Promise<{ version: string; source: 'network' | 'cache' | 'fallback' }> {
    await fs.mkdir(config.patchCacheDir, { recursive: true });
    const metaPath = path.join(config.patchCacheDir, 'meta.json');
    const itemCachePath = path.join(config.patchCacheDir, 'item.json');
    const champCachePath = path.join(config.patchCacheDir, 'champion.json');
    const runesCachePath = path.join(config.patchCacheDir, 'runesReforged.json');
    const merakiCachePath = path.join(config.patchCacheDir, 'meraki-champions.json');

    let latestVersion: string | null = null;
    try {
      const versions = await fetchJsonWithTimeout<string[]>(
        'https://ddragon.leagueoflegends.com/api/versions.json',
        4000,
      );
      if (Array.isArray(versions) && versions.length > 0) {
        latestVersion = versions[0];
      }
    } catch {
      latestVersion = null;
    }

    // Check existing disk cache
    let cachedMeta: PatchMeta | null = null;
    try {
      const rawMeta = await fs.readFile(metaPath, 'utf8');
      cachedMeta = JSON.parse(rawMeta) as PatchMeta;
    } catch {
      cachedMeta = null;
    }

    if (
      cachedMeta &&
      cachedMeta.lang === config.lolLang &&
      (!latestVersion || cachedMeta.version === latestVersion)
    ) {
      try {
        const [rawItems, rawChamps] = await Promise.all([
          fs.readFile(itemCachePath, 'utf8'),
          fs.readFile(champCachePath, 'utf8'),
        ]);
        const rawMeraki = await fs.readFile(merakiCachePath, 'utf8').catch(() => null);
        this.ingestDDragon(
          cachedMeta.version,
          JSON.parse(rawItems) as { data: Record<string, DDragonItemRaw> },
          JSON.parse(rawChamps) as { data: Record<string, DDragonChampionRaw> },
          rawMeraki ? (JSON.parse(rawMeraki) as Record<string, unknown>) : null,
        );
        return { version: this.patchVersion, source: 'cache' };
      } catch {
        // Cache corrupt or incomplete, proceed to download or fallback
      }
    }

    if (latestVersion) {
      try {
        const baseUrl = `https://ddragon.leagueoflegends.com/cdn/${latestVersion}/data/${config.lolLang}`;
        const [itemsJson, champsJson, runesJson] = await Promise.all([
          fetchJsonWithTimeout<{ data: Record<string, DDragonItemRaw> }>(`${baseUrl}/item.json`, 4500),
          fetchJsonWithTimeout<{ data: Record<string, DDragonChampionRaw> }>(`${baseUrl}/champion.json`, 4500),
          fetchJsonWithTimeout<unknown>(`${baseUrl}/runesReforged.json`, 4500),
        ]);

        // Meraki is optional enrichment
        const merakiJson = await fetchJsonWithTimeout<Record<string, unknown>>(
          'https://cdn.merakianalytics.com/riot/lol/resources/latest/en-US/champions.json',
          4000,
        ).catch(() => null);

        const newMeta: PatchMeta = {
          version: latestVersion,
          lang: config.lolLang,
          syncedAt: new Date().toISOString(),
        };

        await Promise.all([
          fs.writeFile(metaPath, JSON.stringify(newMeta, null, 2)),
          fs.writeFile(itemCachePath, JSON.stringify(itemsJson)),
          fs.writeFile(champCachePath, JSON.stringify(champsJson)),
          fs.writeFile(runesCachePath, JSON.stringify(runesJson)),
          merakiJson ? fs.writeFile(merakiCachePath, JSON.stringify(merakiJson)) : Promise.resolve(),
        ]);

        this.ingestDDragon(latestVersion, itemsJson, champsJson, merakiJson);
        return { version: this.patchVersion, source: 'network' };
      } catch {
        // Fall through to fallback
      }
    }

    this.loadFallbackData();
    return { version: this.patchVersion, source: 'fallback' };
  }

  private ingestDDragon(
    version: string,
    itemsJson: { data: Record<string, DDragonItemRaw> },
    champsJson: { data: Record<string, DDragonChampionRaw> },
    merakiJson: Record<string, unknown> | null,
  ): void {
    this.patchVersion = version;
    this.itemsById.clear();

    for (const [idStr, raw] of Object.entries(itemsJson.data ?? {})) {
      const id = Number.parseInt(idStr, 10);
      if (!Number.isFinite(id)) continue;

      const map11 = raw.maps ? raw.maps['11'] !== false : true;
      const purchasable =
        SWIFTPLAY_STARTER_IDS.has(id) ||
        (Boolean(raw.gold?.purchasable ?? true) && raw.inStore !== false && map11);
      const tags = raw.tags ?? [];
      const stats = raw.stats ?? {};
      const desc = (raw.description ?? '').toLowerCase();

      const item: PatchItem = {
        id,
        name: raw.name,
        plaintext: raw.plaintext ?? '',
        description: raw.description ?? '',
        goldTotal: raw.gold?.total ?? 0,
        goldBase: raw.gold?.base ?? 0,
        purchasable,
        tags,
        stats,
        from: raw.from,
        into: raw.into,
        maps: raw.maps,
        inStore: raw.inStore,
        iconUrl: `https://ddragon.leagueoflegends.com/cdn/${version}/img/item/${id}.png`,
        isAntiHeal: ANTI_HEAL_IDS.has(id) || desc.includes('heridas graves') || desc.includes('grievous wounds'),
        isArmor: tags.includes('Armor') || (stats.FlatArmorMod ?? 0) > 0,
        isMagicResist: tags.includes('SpellBlock') || (stats.FlatSpellBlockMod ?? 0) > 0,
        isArmorPen: ANTI_HEAL_IDS.has(id) ? ARMOR_PEN_IDS.has(id) : ARMOR_PEN_IDS.has(id) || tags.includes('ArmorPenetration'),
        isMagicPen: MAGIC_PEN_IDS.has(id) || tags.includes('MagicPenetration'),
        isBoots: tags.includes('Boots'),
        isSupportUtility: SUPPORT_UTILITY_IDS.has(id),
      };
      this.itemsById.set(id, item);
    }

    // Ensure fallback core items remain indexed only if DDragon somehow lacks them? No, RNF-04: DDragon is authoritative when loaded!
    this.championsByKey.clear();
    this.championsByNumericId.clear();
    for (const raw of Object.values(champsJson.data ?? {})) {
      const champ: PatchChampion = {
        id: raw.id,
        key: raw.key,
        name: raw.name,
        title: raw.title,
        tags: raw.tags ?? [],
        iconUrl: `https://ddragon.leagueoflegends.com/cdn/${version}/img/champion/${raw.id}.png`,
      };
      this.championsByKey.set(normalizeKey(champ.id), champ);
      this.championsByKey.set(normalizeKey(champ.name), champ);
      const numId = Number.parseInt(raw.key, 10);
      if (Number.isFinite(numId)) {
        this.championsByNumericId.set(numId, champ);
      }

      // If not already in our curated tactical tags, derive baseline from DDragon + Meraki
      const keyNorm = normalizeKey(champ.id);
      if (!this.tagsByKey.has(keyNorm)) {
        const derived = this.deriveChampionTags(champ, merakiJson);
        this.tagsByKey.set(keyNorm, derived);
        this.tagsByKey.set(normalizeKey(champ.name), derived);
      }
    }
  }

  private static readonly NO_HARD_CC_DERIVED_KEYS = new Set([
    'teemo',
    'kayle',
    'vladimir',
    'ezreal',
    'katarina',
    'nidalee',
    'corki',
    'kassadin',
    'karthus',
    'kogmaw',
    'rumble',
    'gwen',
    'akali',
    'gangplank',
    'smolder',
    'kaisa',
    'lucian',
    'missfortune',
    'sivir',
    'zeri',
    'drmundo',
    'fiora',
    'illaoi',
    'nasus',
    'tryndamere',
    'shyvana',
    'masteryi',
    'olaf',
    'zed',
    'talon',
    'naafiri',
  ]);

  private static readonly AP_DERIVED_OVERRIDE_KEYS = new Set([
    'teemo',
    'kayle',
    'gwen',
    'rumble',
    'katarina',
    'akali',
    'vladimir',
    'karthus',
    'kassadin',
    'nidalee',
    'evelynn',
    'elise',
    'singed',
    'shyvana',
  ]);

  private deriveChampionTags(champ: PatchChampion, merakiJson: Record<string, unknown> | null): ChampionTacticalTags {
    const keyNorm = normalizeKey(champ.id);
    const ddragonTags = champ.tags;
    const primaryTag = ddragonTags[0] ?? 'Fighter';
    let damageProfile: DamageProfile = 'AD';
    // Only mark pure Tanks (primary tag 'Tank') as isTank; Fighters with secondary 'Tank' (Urgot, Darius, Garen) are AD Bruisers!
    const isTank = primaryTag === 'Tank' && keyNorm !== 'drmundo';
    if (isTank) damageProfile = 'TANK';
    else if (PatchSyncService.AP_DERIVED_OVERRIDE_KEYS.has(keyNorm)) damageProfile = 'AP';
    else if (primaryTag === 'Support' && !ddragonTags.includes('Mage')) damageProfile = 'UTILITY';
    else if (primaryTag === 'Mage') damageProfile = 'AP';
    else damageProfile = 'AD';

    let roles: Role[] = [];
    if (merakiJson) {
      const entry = merakiJson[champ.id] as { positions?: string[]; adaptiveType?: string } | undefined;
      if (entry?.adaptiveType === 'MAGIC_DAMAGE' && !isTank) damageProfile = 'AP';
      if (Array.isArray(entry?.positions)) {
        roles = entry.positions
          .map((pos) => pos.toUpperCase())
          .filter((pos): pos is Role => ['TOP', 'JUNGLE', 'MIDDLE', 'BOTTOM', 'UTILITY'].includes(pos));
      }
    }

    const hasHardCC =
      !PatchSyncService.NO_HARD_CC_DERIVED_KEYS.has(keyNorm) &&
      (isTank || ddragonTags.includes('Support') || primaryTag === 'Mage');

    return {
      championKey: keyNorm,
      name: champ.name,
      damageProfile,
      hasHardCC,
      hasMobility: ddragonTags.includes('Assassin'),
      highHealing: false,
      isTank,
      scaling: ddragonTags.includes('Marksman') || keyNorm === 'kayle' ? 'LATE' : 'MID',
      roles,
    };
  }

  getPatchVersion(): string {
    return this.patchVersion;
  }

  getItemById(id: number): PatchItem | undefined {
    return this.itemsById.get(id);
  }

  getPurchasableItems(): PatchItem[] {
    return Array.from(this.itemsById.values()).filter((item) => item.purchasable && item.goldTotal > 0);
  }

  getItemIconUrl(id: number): string {
    const item = this.itemsById.get(id);
    return item?.iconUrl ?? `https://ddragon.leagueoflegends.com/cdn/${this.patchVersion}/img/item/${id}.png`;
  }

  isValidItemId(id: number): boolean {
    const item = this.itemsById.get(id);
    return Boolean(item && (item.purchasable || SWIFTPLAY_STARTER_IDS.has(id)));
  }

  getChampionByNumericId(championId: number): PatchChampion | undefined {
    return this.championsByNumericId.get(championId);
  }

  getChampionByName(championName: string): PatchChampion | undefined {
    return this.championsByKey.get(normalizeKey(championName));
  }

  private resolveDDragonChampionId(championName: string): string {
    const norm = normalizeKey(championName);
    const known = this.championsByKey.get(norm);
    if (known?.id) return known.id;
    const override = CHAMPION_DDRAGON_ID_OVERRIDES[norm];
    if (override) return override;
    const cleaned = championName.replace(/[^a-zA-Z0-9]/g, '');
    return cleaned ? cleaned.charAt(0).toUpperCase() + cleaned.slice(1) : 'Garen';
  }

  getChampionIconUrl(championName: string): string {
    const norm = normalizeKey(championName);
    const known = this.championsByKey.get(norm);
    if (known?.iconUrl) return known.iconUrl;
    const champId = this.resolveDDragonChampionId(championName);
    return `https://ddragon.leagueoflegends.com/cdn/${this.patchVersion}/img/champion/${champId}.png`;
  }

  private buildFallbackSpells(): ChampionSpellMeta[] {
    return SKILL_KEYS.map((key) => ({
      key,
      id: key,
      name: `Habilidad ${key}`,
      iconUrl: '',
    }));
  }

  getChampionSpells(championName: string): ChampionSpellMeta[] {
    if (!championName || championName === 'Sin elegir') return this.buildFallbackSpells();
    const norm = normalizeKey(championName);
    const cached = this.spellsByChampKey.get(norm);
    if (cached) return cached;
    void this.ensureChampionSpellsLoaded(championName);
    return this.buildFallbackSpells();
  }

  async ensureChampionSpellsLoaded(championName: string): Promise<ChampionSpellMeta[] | null> {
    if (!championName || championName === 'Sin elegir') return null;
    const norm = normalizeKey(championName);
    const cached = this.spellsByChampKey.get(norm);
    if (cached) return cached;
    if (this.spellFetchInFlight.has(norm)) return null;

    this.spellFetchInFlight.add(norm);
    const champId = this.resolveDDragonChampionId(championName);
    const champsDir = path.join(config.patchCacheDir, 'champions');
    const cacheFile = path.join(champsDir, `${champId}.json`);

    try {
      let detail: DDragonChampionDetailRaw | null = null;
      try {
        const rawDisk = await fs.readFile(cacheFile, 'utf8');
        detail = JSON.parse(rawDisk) as DDragonChampionDetailRaw;
      } catch {
        detail = null;
      }

      if (!detail) {
        const url = `https://ddragon.leagueoflegends.com/cdn/${this.patchVersion}/data/${config.lolLang}/champion/${champId}.json`;
        detail = await fetchJsonWithTimeout<DDragonChampionDetailRaw>(url, 4000);
        await fs.mkdir(champsDir, { recursive: true });
        await fs.writeFile(cacheFile, JSON.stringify(detail));
      }

      const entry = detail?.data?.[champId] ?? Object.values(detail?.data ?? {})[0];
      const rawSpells = entry?.spells ?? [];
      if (rawSpells.length < 4) return null;

      const parsed: ChampionSpellMeta[] = SKILL_KEYS.map((key, idx) => {
        const sp = rawSpells[idx];
        const imgFull = sp?.image?.full ?? '';
        return {
          key,
          id: sp?.id ?? key,
          name: sp?.name ?? `Habilidad ${key}`,
          iconUrl: imgFull ? `https://ddragon.leagueoflegends.com/cdn/${this.patchVersion}/img/spell/${imgFull}` : '',
        };
      });

      this.spellsByChampKey.set(norm, parsed);
      return parsed;
    } catch {
      return null;
    } finally {
      this.spellFetchInFlight.delete(norm);
    }
  }

  getChampionTags(championName: string): ChampionTacticalTags {
    const norm = normalizeKey(championName);
    const found = this.tagsByKey.get(norm);
    if (found) return found;

    const champ = this.championsByKey.get(norm);
    if (champ) {
      return this.deriveChampionTags(champ, null);
    }

    return {
      championKey: norm,
      name: championName,
      damageProfile: 'AD',
      hasHardCC: false,
      hasMobility: false,
      highHealing: false,
      isTank: false,
      scaling: 'MID',
      roles: [],
    };
  }
}
