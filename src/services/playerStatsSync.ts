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
}

export interface PlayerAccountStatsSnapshot {
  summonerName: string;
  puuid: string;
  syncedAt: string;
  champions: Record<string, PlayerChampionPersonalStats>;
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
        };
      }>;
    }>;
  };
}

function normKey(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, '');
}

const VALID_PVP_MODES = new Set(['CLASSIC', 'SWIFTPLAY', 'ARAM', 'KIWI', 'CHERRY']);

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

      const recentAgg = new Map<number, { games: number; wins: number; k: number; d: number; a: number }>();
      const seenGameCount = new Set<string>();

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

          const cur = recentAgg.get(p.championId) ?? { games: 0, wins: 0, k: 0, d: 0, a: 0 };
          cur.games += 1;
          if (p.stats?.win) cur.wins += 1;
          cur.k += p.stats?.kills ?? 0;
          cur.d += p.stats?.deaths ?? 0;
          cur.a += p.stats?.assists ?? 0;
          recentAgg.set(p.championId, cur);
        }
      }

      const championsMap: Record<string, PlayerChampionPersonalStats> = {};
      const allIds = new Set<number>([
        ...masteries.map((m) => m.championId),
        ...Array.from(recentAgg.keys()),
      ]);

      const masteryById = new Map(masteries.map((m) => [m.championId, m]));

      for (const champId of allIds) {
        const champ = this.patchService.getChampionByNumericId(champId);
        if (!champ) continue;

        const m = masteryById.get(champId);
        const rec = recentAgg.get(champId);
        const games = rec?.games ?? 0;
        const wins = rec?.wins ?? 0;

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
        };
      }

      this.snapshot = {
        summonerName: summoner.gameName || summoner.displayName || 'Jugador',
        puuid: summoner.puuid,
        syncedAt: new Date().toISOString(),
        champions: championsMap,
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
