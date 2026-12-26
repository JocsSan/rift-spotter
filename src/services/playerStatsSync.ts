import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.js';
import type { LcuConnectorService } from './lcuConnector.js';
import type { PatchSyncService } from './patchSync.js';

export interface PlayerChampionPersonalStats {
  championId: number;
  championName: string;
  masteryLevel: number;
  masteryPoints: number;
  recentGames: number;
  recentWins: number;
  recentWinratePct: number | null;
  avgKda: string | null;
  riftGames?: number;
}

export interface AccountMacroMetrics {
  totalGames: number;
  overallWinratePct: number;
  avgCsPerMin: number;
  avgVisionPerMin: number;
  avgDeaths: number;
  avgGoldPerMin: number;
  avgTurretDamage: number;
  avgObjectiveDamage: number;
}

export interface LastMatchSummary {
  championName: string;
  win: boolean;
  kills: number;
  deaths: number;
  assists: number;
  csPerMin: number;
  visionPerMin: number;
  durationMin: number;
  takeaways: string[];
}

export interface MacroCoachReport {
  hasData: boolean;
  metrics: AccountMacroMetrics | null;
  strengths: Array<{ title: string; detail: string }>;
  improvements: Array<{ title: string; detail: string }>;
  lastMatch: LastMatchSummary | null;
}

export interface PlayerAccountStatsSnapshot {
  summonerName: string;
  puuid: string;
  syncedAt: string;
  champions: Record<string, PlayerChampionPersonalStats>;
  macroMetrics?: AccountMacroMetrics;
  lastMatch?: LastMatchSummary | null;
}

interface RawMasteryEntry {
  championId: number;
  championLevel: number;
  championPoints: number;
}

interface RawMatchHistoryPage {
  games?: {
    games?: Array<{
      gameId?: number;
      gameDuration?: number;
      gameMode?: string;
      participants?: Array<{
        championId?: number;
        stats?: {
          win?: boolean;
          kills?: number;
          deaths?: number;
          assists?: number;
          totalMinionsKilled?: number;
          neutralMinionsKilled?: number;
          visionScore?: number;
          goldEarned?: number;
          damageDealtToTurrets?: number;
          damageDealtToObjectives?: number;
        };
      }>;
    }>;
  };
}

function normKey(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, '');
}

const VALID_PVP_MODES = new Set(['CLASSIC', 'SWIFTPLAY', 'ARAM', 'KIWI', 'CHERRY']);
const RIFT_MODES = new Set(['CLASSIC', 'SWIFTPLAY']);

export class PlayerStatsSyncService {
  private readonly cachePath = path.join(config.dataDir, 'player-stats.json');
  private snapshot: PlayerAccountStatsSnapshot | null = null;
  private lastSyncAt = 0;

  constructor(private readonly patchService: PatchSyncService) {}

  async loadCached(): Promise<PlayerAccountStatsSnapshot | null> {
    try {
      const raw = await fs.readFile(this.cachePath, 'utf8');
      this.snapshot = JSON.parse(raw) as PlayerAccountStatsSnapshot;
      return this.snapshot;
    } catch {
      return null;
    }
  }

  getSnapshot(): PlayerAccountStatsSnapshot | null {
    return this.snapshot;
  }

  getChampionPersonalStats(championName: string): PlayerChampionPersonalStats | undefined {
    if (!this.snapshot) return undefined;
    return this.snapshot.champions[normKey(championName)];
  }

  getTopPlayedChampions(limit = 30): PlayerChampionPersonalStats[] {
    if (!this.snapshot) return [];
    return Object.values(this.snapshot.champions)
      .sort((a, b) => b.masteryPoints + b.recentGames * 15000 - (a.masteryPoints + a.recentGames * 15000))
      .slice(0, limit);
  }

  /**
   * Syncs real personal mastery and last ~100 PvP games directly from the local League Client (LCU API).
   */
  async syncFromLcu(lcu: LcuConnectorService, force = false): Promise<PlayerAccountStatsSnapshot | null> {
    if (!lcu.isConnected()) return this.snapshot;
    if (!force && Date.now() - this.lastSyncAt < 120000 && this.snapshot) {
      return this.snapshot;
    }

    try {
      const summoner = await lcu.rawGet<{ puuid?: string; gameName?: string; displayName?: string }>(
        '/lol-summoner/v1/current-summoner',
      );
      if (!summoner?.puuid) return this.snapshot;

      const masteries = await lcu
        .rawGet<RawMasteryEntry[]>(`/lol-champion-mastery/v1/${summoner.puuid}/champion-mastery`)
        .catch(() => [] as RawMasteryEntry[]);

      // Fetch up to 5 pages (100 games) from local LCU match history
      const pages = await Promise.all(
        [0, 20, 40, 60, 80].map((beg) =>
          lcu
            .rawGet<RawMatchHistoryPage>(
              `/lol-match-history/v1/products/lol/current-summoner/matches?begIndex=${beg}&endIndex=${beg + 19}`,
            )
            .catch(() => null),
        ),
      );

      const srAgg = new Map<number, { games: number; wins: number; k: number; d: number; a: number }>();
      const funAgg = new Map<number, { games: number; wins: number; k: number; d: number; a: number }>();
      const seenGameCount = new Set<string>();
      let macroGames = 0;
      let macroWins = 0;
      let sumCsPerMin = 0;
      let sumVisionPerMin = 0;
      let sumDeaths = 0;
      let sumGoldPerMin = 0;
      let sumTurretDmg = 0;
      let sumObjDmg = 0;
      let lastMatch: LastMatchSummary | null = null;

      for (const page of pages) {
        for (const g of page?.games?.games ?? []) {
          if ((g.gameDuration ?? 0) < 300) continue;
          const mode = (g.gameMode ?? '').toUpperCase();
          if (!VALID_PVP_MODES.has(mode)) continue;

          const p = g.participants?.[0];
          if (!p?.championId) continue;

          const dedupKey = g.gameId
            ? String(g.gameId)
            : `${p.championId}:${g.gameDuration}:${p.stats?.kills}:${p.stats?.deaths}:${p.stats?.assists}`;
          if (seenGameCount.has(dedupKey)) continue;
          seenGameCount.add(dedupKey);

          const targetMap = RIFT_MODES.has(mode) ? srAgg : funAgg;
          const cur = targetMap.get(p.championId) ?? { games: 0, wins: 0, k: 0, d: 0, a: 0 };
          cur.games += 1;
          if (p.stats?.win) cur.wins += 1;
          cur.k += p.stats?.kills ?? 0;
          cur.d += p.stats?.deaths ?? 0;
          cur.a += p.stats?.assists ?? 0;
          targetMap.set(p.championId, cur);

          const durMin = Math.max(5, (g.gameDuration ?? 1800) / 60);
          const csTotal = (p.stats?.totalMinionsKilled ?? 0) + (p.stats?.neutralMinionsKilled ?? 0);
          const csPm = csTotal / durMin;
          const visPm = (p.stats?.visionScore ?? 0) / durMin;
          const goldPm = (p.stats?.goldEarned ?? 0) / durMin;
          const kills = p.stats?.kills ?? 0;
          const deaths = p.stats?.deaths ?? 0;
          const assists = p.stats?.assists ?? 0;

          macroGames += 1;
          if (p.stats?.win) macroWins += 1;
          sumCsPerMin += csPm;
          sumVisionPerMin += visPm;
          sumDeaths += deaths;
          sumGoldPerMin += goldPm;
          sumTurretDmg += p.stats?.damageDealtToTurrets ?? 0;
          sumObjDmg += p.stats?.damageDealtToObjectives ?? 0;

          if (!lastMatch) {
            const cMeta = this.patchService.getChampionByNumericId(p.championId);
            const takeaways: string[] = [];
            if (deaths >= 7) takeaways.push(`Muertes altas (${deaths}): revisa tus backs y respeto al jungla rival.`);
            if (csPm < 5.5 && mode === 'CLASSIC') takeaways.push(`Farmeo bajo (${csPm.toFixed(1)} CS/m): prioriza oleadas laterales entre objetivos.`);
            if (visPm < 0.7 && mode === 'CLASSIC') takeaways.push(`Visión baja (${visPm.toFixed(2)}/m): compra más Wards de Control antes de Dragón/Barón.`);
            if (takeaways.length === 0) takeaways.push('Partida sólida en muertes, ritmo de farmeo y presencia en mapa.');

            lastMatch = {
              championName: cMeta?.name ?? `Champ#${p.championId}`,
              win: Boolean(p.stats?.win),
              kills,
              deaths,
              assists,
              csPerMin: Number(csPm.toFixed(1)),
              visionPerMin: Number(visPm.toFixed(2)),
              durationMin: Math.round(durMin),
              takeaways,
            };
          }
        }
      }

      const championsMap: Record<string, PlayerChampionPersonalStats> = {};
      const allIds = new Set<number>([
        ...masteries.map((m) => m.championId),
        ...Array.from(srAgg.keys()),
        ...Array.from(funAgg.keys()),
      ]);

      const masteryById = new Map(masteries.map((m) => [m.championId, m]));

      for (const champId of allIds) {
        const champ = this.patchService.getChampionByNumericId(champId);
        if (!champ) continue;

        const m = masteryById.get(champId);
        const srRec = srAgg.get(champId);
        const funRec = funAgg.get(champId);
        // Prefer Summoner's Rift stats so ARAM/Arena never pollute ranked/draft winrates
        const rec = srRec && srRec.games > 0 ? srRec : funRec;
        const games = rec?.games ?? 0;
        const wins = rec?.wins ?? 0;
        const riftGames = srRec?.games ?? 0;

        if ((m?.championPoints ?? 0) < 1500 && games === 0) continue;

        const winratePct = games > 0 ? Math.round((wins / games) * 100) : null;
        const avgKda =
          games > 0 && rec
            ? `${(rec.k / games).toFixed(1)}/${(rec.d / games).toFixed(1)}/${(rec.a / games).toFixed(1)}`
            : null;

        championsMap[normKey(champ.name)] = {
          championId: champId,
          championName: champ.name,
          masteryLevel: m?.championLevel ?? 0,
          masteryPoints: m?.championPoints ?? 0,
          recentGames: games,
          recentWins: wins,
          recentWinratePct: winratePct,
          avgKda,
          riftGames,
        };
      }

      const macroMetrics: AccountMacroMetrics | undefined =
        macroGames > 0
          ? {
              totalGames: macroGames,
              overallWinratePct: Math.round((macroWins / macroGames) * 100),
              avgCsPerMin: Number((sumCsPerMin / macroGames).toFixed(1)),
              avgVisionPerMin: Number((sumVisionPerMin / macroGames).toFixed(2)),
              avgDeaths: Number((sumDeaths / macroGames).toFixed(1)),
              avgGoldPerMin: Math.round(sumGoldPerMin / macroGames),
              avgTurretDamage: Math.round(sumTurretDmg / macroGames),
              avgObjectiveDamage: Math.round(sumObjDmg / macroGames),
            }
          : undefined;

      this.snapshot = {
        summonerName: summoner.gameName || summoner.displayName || 'Jugador',
        puuid: summoner.puuid,
        syncedAt: new Date().toISOString(),
        champions: championsMap,
        macroMetrics,
        lastMatch,
      };
      this.lastSyncAt = Date.now();

      await fs.mkdir(path.dirname(this.cachePath), { recursive: true });
      await fs.writeFile(this.cachePath, JSON.stringify(this.snapshot, null, 2), 'utf8');
      return this.snapshot;
    } catch {
      return this.snapshot;
    }
  }
}

export function buildMacroCoachReport(snapshot: PlayerAccountStatsSnapshot | null): MacroCoachReport {
  const m = snapshot?.macroMetrics ?? null;
  if (!m || m.totalGames === 0) {
    return {
      hasData: false,
      metrics: null,
      strengths: [],
      improvements: [],
      lastMatch: snapshot?.lastMatch ?? null,
    };
  }

  const strengths: Array<{ title: string; detail: string }> = [];
  const improvements: Array<{ title: string; detail: string }> = [];

  if (m.avgDeaths <= 4.8) {
    strengths.push({
      title: 'Excelente supervivencia',
      detail: `Promedias solo ${m.avgDeaths} muertes por partida, evitando regalar bounties.`,
    });
  } else if (m.avgDeaths >= 6.2) {
    improvements.push({
      title: 'Reducir muertes innecesarias',
      detail: `Promedias ${m.avgDeaths} muertes/partida. Respeta el radar de jungla y backea con ventaja.`,
    });
  }

  if (m.avgCsPerMin >= 6.5) {
    strengths.push({
      title: 'Buen ritmo de farmeo',
      detail: `${m.avgCsPerMin} CS/min te garantiza llegar a tiempo a tus picos de 2-3 ítems.`,
    });
  } else if (m.avgCsPerMin < 5.5) {
    improvements.push({
      title: 'Subir CS/min en mid-game',
      detail: `Tu promedio es ${m.avgCsPerMin} CS/min. Recoge oleadas laterales antes de agrupar.`,
    });
  }

  if (m.avgVisionPerMin >= 1.0) {
    strengths.push({
      title: 'Control de visión sólido',
      detail: `${m.avgVisionPerMin} visión/min facilita asegurar Dragones y Barones sin facecheck.`,
    });
  } else if (m.avgVisionPerMin < 0.75) {
    improvements.push({
      title: 'Mejorar visión alrededor de objetivos',
      detail: `${m.avgVisionPerMin} visión/min es bajo. Planta visión 45s antes de cada objetivo épico.`,
    });
  }

  if (m.avgTurretDamage >= 3200) {
    strengths.push({
      title: 'Conversión de ventaja en torres',
      detail: `${m.avgTurretDamage} daño promedio a estructuras acelera el cierre de partidas.`,
    });
  } else if (m.avgTurretDamage < 1600) {
    improvements.push({
      title: 'Convertir kills en torres',
      detail: `Solo ${m.avgTurretDamage} daño a torres/partida. Tras ganar pelea, golpea placas o T1/T2.`,
    });
  }

  if (m.overallWinratePct >= 53) {
    strengths.push({
      title: 'Tendencia positiva de escalada',
      detail: `${m.overallWinratePct}% WR en tus últimas ${m.totalGames} partidas.`,
    });
  }

  return {
    hasData: true,
    metrics: m,
    strengths: strengths.slice(0, 3),
    improvements: improvements.slice(0, 3),
    lastMatch: snapshot?.lastMatch ?? null,
  };
}
