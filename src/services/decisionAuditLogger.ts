import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.js';
import type {
  DecisionAuditEntry,
  DecisionNote,
  GameMathSnapshot,
  LiveGameData,
  MatchAuditLogSummary,
  Role,
} from '../types/lol.js';

export interface MatchAuditLogFile extends MatchAuditLogSummary {
  allies?: Array<{ championName: string; role: Role }>;
  enemies?: Array<{ championName: string; role: Role; finalGold?: number; finalItems?: number[] }>;
  finalItems?: number[];
  decisions: DecisionAuditEntry[];
}

const MAX_SAVED_MATCHES = 15;

function safeSlug(raw: string): string {
  return (raw || 'unknown')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '')
    .slice(0, 20) || 'unknown';
}

function formatStampId(date: Date, championName: string, role: Role): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const d =
    `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}-` +
    `${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}`;
  return `${d}_${safeSlug(championName)}_${role.toLowerCase()}`;
}

export class DecisionAuditLogger {
  private readonly logsDir: string;
  private readonly indexPath: string;
  private readonly persistToDisk: boolean;

  private currentLog: MatchAuditLogFile | null = null;
  private savedIndex: MatchAuditLogSummary[] = [];
  private indexLoaded = false;

  // Deduplication signatures so 750ms polling never spams identical entries
  private lastBuildSig = '';
  private lastStanceSig = '';
  private lastSkillSig = '';
  private lastSetupSig = '';
  private seenVoiceEventIds = new Set<string>();
  private writeTimer: NodeJS.Timeout | null = null;

  constructor(options?: { logsDir?: string; persistToDisk?: boolean }) {
    this.logsDir = options?.logsDir ?? path.join(config.dataDir, 'match-logs');
    this.indexPath = path.join(this.logsDir, 'index.json');
    this.persistToDisk = options?.persistToDisk ?? true;
  }

  private async ensureIndexLoaded(): Promise<void> {
    if (this.indexLoaded || !this.persistToDisk) {
      this.indexLoaded = true;
      return;
    }
    try {
      const raw = await fs.readFile(this.indexPath, 'utf8');
      const parsed = JSON.parse(raw) as MatchAuditLogSummary[];
      if (Array.isArray(parsed)) this.savedIndex = parsed;
    } catch {
      this.savedIndex = [];
    }
    this.indexLoaded = true;
  }

  private ensureCurrentMatch(championName: string, role: Role, opponentChampion?: string | null): MatchAuditLogFile {
    if (
      !this.currentLog ||
      this.currentLog.endedAt ||
      safeSlug(this.currentLog.championName) !== safeSlug(championName)
    ) {
      const now = new Date();
      this.lastBuildSig = '';
      this.lastStanceSig = '';
      this.lastSkillSig = '';
      this.seenVoiceEventIds.clear();
      this.currentLog = {
        matchId: formatStampId(now, championName, role),
        startedAt: now.toISOString(),
        championName,
        role,
        opponentChampion: opponentChampion ?? null,
        decisionCount: 0,
        decisions: [],
      };
    } else if (opponentChampion && !this.currentLog.opponentChampion) {
      this.currentLog.opponentChampion = opponentChampion;
    }
    return this.currentLog;
  }

  private appendEntry(log: MatchAuditLogFile, entry: Omit<DecisionAuditEntry, 'timestamp'>): void {
    if (log.decisions.length >= 250) return;
    log.decisions.push({
      timestamp: new Date().toISOString(),
      ...entry,
    });
    log.decisionCount = log.decisions.length;
    this.scheduleFlush();
  }

  private scheduleFlush(): void {
    if (!this.persistToDisk || this.writeTimer) return;
    this.writeTimer = setTimeout(() => {
      this.writeTimer = null;
      void this.flush().catch(() => {});
    }, 600);
  }

  async flush(): Promise<void> {
    if (!this.persistToDisk || !this.currentLog) return;
    await this.ensureIndexLoaded();
    await fs.mkdir(this.logsDir, { recursive: true });

    const filePath = path.join(this.logsDir, `${this.currentLog.matchId}.json`);
    await fs.writeFile(filePath, JSON.stringify(this.currentLog, null, 2), 'utf8');

    const summary: MatchAuditLogSummary = {
      matchId: this.currentLog.matchId,
      startedAt: this.currentLog.startedAt,
      endedAt: this.currentLog.endedAt,
      championName: this.currentLog.championName,
      role: this.currentLog.role,
      opponentChampion: this.currentLog.opponentChampion,
      finalKda: this.currentLog.finalKda,
      decisionCount: this.currentLog.decisionCount,
    };

    this.savedIndex = [summary, ...this.savedIndex.filter((m) => m.matchId !== summary.matchId)];
    const overflow = this.savedIndex.splice(MAX_SAVED_MATCHES);
    await fs.writeFile(this.indexPath, JSON.stringify(this.savedIndex, null, 2), 'utf8');

    for (const old of overflow) {
      await fs.unlink(path.join(this.logsDir, `${old.matchId}.json`)).catch(() => {});
    }
  }

  recordChampSelectSetup(params: {
    championName: string;
    role: Role;
    opponentChampion?: string | null;
    archetypeLabel: string;
    spellsLabel?: string;
    skillSummary?: string;
    skillMatchupNote?: string;
    starterIds?: number[];
    bootsId?: number;
    decisionNotes?: string[];
  }): void {
    if (!params.championName || params.championName === 'Sin elegir') return;
    const sig = [
      params.championName,
      params.role,
      params.opponentChampion ?? '',
      params.archetypeLabel,
      params.spellsLabel ?? '',
      params.skillSummary ?? '',
      params.bootsId ?? '',
    ].join('|');
    if (sig === this.lastSetupSig) return;
    this.lastSetupSig = sig;

    const log = this.ensureCurrentMatch(params.championName, params.role, params.opponentChampion);
    const notes: DecisionNote[] = (params.decisionNotes ?? []).map((d) => ({
      kind: 'RUNES',
      title: params.archetypeLabel,
      detail: d,
    }));
    if (params.skillMatchupNote) {
      notes.push({
        kind: 'SKILLS',
        title: params.skillSummary ?? 'Habilidades',
        detail: params.skillMatchupNote,
      });
    }

    this.appendEntry(log, {
      gameTimeSec: 0,
      event: 'CHAMP_SELECT_SETUP',
      summary: `Setup ${params.championName} (${params.role}) vs ${params.opponentChampion ?? 'rival desconocido'}`,
      reason: params.archetypeLabel,
      metrics: {
        spells: params.spellsLabel ?? null,
        skillPlan: params.skillSummary ?? null,
        bootsId: params.bootsId ?? null,
        starterId: params.starterIds?.[0] ?? null,
      },
      notes,
    });
  }

  recordLiveSnapshot(snapshot: GameMathSnapshot, liveData?: LiveGameData | null): void {
    const isNew =
      !this.currentLog ||
      Boolean(this.currentLog.endedAt) ||
      safeSlug(this.currentLog.championName) !== safeSlug(snapshot.myChampion);

    const log = this.ensureCurrentMatch(snapshot.myChampion, snapshot.myRole, snapshot.directLaneOpponent);

    if (isNew) {
      if (liveData) {
        const activeName = liveData.activePlayer.riotIdGameName || liveData.activePlayer.summonerName;
        const me = liveData.allPlayers.find(
          (p) => p.riotIdGameName === activeName || p.summonerName === liveData.activePlayer.summonerName,
        );
        if (me) {
          log.allies = liveData.allPlayers
            .filter((p) => p.team === me.team)
            .map((p) => ({ championName: p.championName, role: p.position as Role }));
          log.enemies = liveData.allPlayers
            .filter((p) => p.team !== me.team)
            .map((p) => ({ championName: p.championName, role: p.position as Role }));
        }
      }
      this.appendEntry(log, {
        gameTimeSec: snapshot.gameTimeSec,
        event: 'MATCH_START',
        summary: `Inicio registro: ${snapshot.myChampion} (${snapshot.myRole}) vs ${snapshot.directLaneOpponent ?? 'desconocido'}`,
        reason: `Fuente de build: ${snapshot.dataSource ?? 'local'} · Parche ${snapshot.patchVersion}`,
        metrics: {
          adThreatPct: snapshot.threatAnalysis.adThreatPct,
          apThreatPct: snapshot.threatAnalysis.apThreatPct,
          gold: snapshot.currentGold,
        },
      });
    }

    // 1. Build route mutation
    const buildSig = snapshot.buildRoute.map((s) => `${s.itemId}:${s.dynamicTag ?? ''}`).join(',');
    if (buildSig !== this.lastBuildSig) {
      this.lastBuildSig = buildSig;
      const buildNotes = (snapshot.decisionNotes ?? []).filter((n) => n.kind === 'BUILD');
      this.appendEntry(log, {
        gameTimeSec: snapshot.gameTimeSec,
        event: 'BUILD_MUTATION',
        summary: `Ruta ítems: ${snapshot.buildRoute.map((s) => s.name).join(' → ')}`,
        reason:
          buildNotes.length > 0
            ? buildNotes.map((n) => n.detail).join(' | ')
            : `AD ${snapshot.threatAnalysis.adThreatPct}% / AP ${snapshot.threatAnalysis.apThreatPct}%`,
        metrics: {
          kda: `${snapshot.myKills}/${snapshot.myDeaths}/${snapshot.myAssists}`,
          gold: snapshot.currentGold,
          adThreatPct: snapshot.threatAnalysis.adThreatPct,
          apThreatPct: snapshot.threatAnalysis.apThreatPct,
          needsAntiHeal: snapshot.threatAnalysis.needsAntiHeal,
          needsArmorPen: snapshot.threatAnalysis.needsArmorPen,
          needsMagicPen: snapshot.threatAnalysis.needsMagicPen,
        },
        notes: buildNotes,
      });
    }

    // 2. Playstyle stance change
    const stance = snapshot.tacticalPlan.playstyleStance;
    if (stance) {
      const stanceSig = stance.mode;
      if (stanceSig !== this.lastStanceSig) {
        this.lastStanceSig = stanceSig;
        this.appendEntry(log, {
          gameTimeSec: snapshot.gameTimeSec,
          event: 'STANCE_CHANGE',
          summary: `Postura: ${stance.badge} (${stance.mode})`,
          reason: stance.reason,
          metrics: {
            score: stance.score ?? null,
            kda: `${snapshot.myKills}/${snapshot.myDeaths}/${snapshot.myAssists}`,
          },
        });
      }
    }

    // 3. Skill adaptation / matchup note
    const skillSig = `${snapshot.skillPlan.summaryLabel}|${Boolean(snapshot.skillPlan.adaptedFromMistake)}`;
    if (skillSig !== this.lastSkillSig) {
      this.lastSkillSig = skillSig;
      this.appendEntry(log, {
        gameTimeSec: snapshot.gameTimeSec,
        event: 'SKILL_ADAPTATION',
        summary: snapshot.skillPlan.summaryLabel,
        reason: snapshot.skillPlan.matchupNote ?? (snapshot.skillPlan.adaptedFromMistake ? 'Auto-corregida por orden real del jugador.' : snapshot.skillPlan.sourceLabel ?? 'Plan base'),
        metrics: {
          source: snapshot.skillPlan.sourceLabel ?? null,
          adaptedFromMistake: Boolean(snapshot.skillPlan.adaptedFromMistake),
        },
      });
    }

    // 4. Rally Spotter voice events
    for (const ev of snapshot.tacticalVoiceEvents ?? []) {
      const dedupKey = `${ev.id}@${ev.gameTimeSec}`;
      if (this.seenVoiceEventIds.has(dedupKey)) continue;
      this.seenVoiceEventIds.add(dedupKey);
      this.appendEntry(log, {
        gameTimeSec: ev.gameTimeSec,
        event: 'TACTICAL_VOICE_EVENT',
        summary: `[${ev.category}] "${ev.text}"`,
        reason: ev.reason,
        metrics: { priority: ev.priority, cooldownSec: ev.cooldownSec },
      });
    }
  }

  async finalizeMatch(snapshot?: GameMathSnapshot | null, liveData?: LiveGameData | null): Promise<void> {
    if (!this.currentLog) return;
    if (snapshot) {
      this.currentLog.finalKda = `${snapshot.myKills}/${snapshot.myDeaths}/${snapshot.myAssists}`;
      this.currentLog.finalItems = snapshot.myItemIds;
    }
    if (liveData) {
      const activeName = liveData.activePlayer.riotIdGameName || liveData.activePlayer.summonerName;
      const me = liveData.allPlayers.find(
        (p) => p.riotIdGameName === activeName || p.summonerName === liveData.activePlayer.summonerName,
      );
      if (me) {
        this.currentLog.finalKda = `${me.scores.kills}/${me.scores.deaths}/${me.scores.assists}`;
        this.currentLog.finalItems = me.items.map((i) => i.itemID).filter((id) => id > 0);
        this.currentLog.enemies = liveData.allPlayers
          .filter((p) => p.team !== me.team)
          .map((p) => ({
            championName: p.championName,
            role: p.position as Role,
            finalItems: p.items.map((i) => i.itemID).filter((id) => id > 0),
          }));
      }
    }
    this.currentLog.endedAt = new Date().toISOString();
    this.appendEntry(this.currentLog, {
      gameTimeSec: snapshot?.gameTimeSec ?? 0,
      event: 'MATCH_END',
      summary: `Partida finalizada (${this.currentLog.finalKda ?? 's/d'})`,
    });
    if (this.writeTimer) {
      clearTimeout(this.writeTimer);
      this.writeTimer = null;
    }
    await this.flush();
  }

  async listRecentMatches(limit = MAX_SAVED_MATCHES): Promise<MatchAuditLogSummary[]> {
    await this.ensureIndexLoaded();
    const list = [...this.savedIndex];
    if (this.currentLog && !list.some((m) => m.matchId === this.currentLog!.matchId)) {
      list.unshift({
        matchId: this.currentLog.matchId,
        startedAt: this.currentLog.startedAt,
        endedAt: this.currentLog.endedAt,
        championName: this.currentLog.championName,
        role: this.currentLog.role,
        opponentChampion: this.currentLog.opponentChampion,
        finalKda: this.currentLog.finalKda,
        decisionCount: this.currentLog.decisionCount,
      });
    }
    return list.slice(0, limit);
  }

  async getMatchLog(matchId?: string): Promise<MatchAuditLogFile | null> {
    await this.ensureIndexLoaded();
    if (!matchId && this.currentLog) {
      return this.currentLog;
    }
    const targetId = matchId || this.savedIndex[0]?.matchId;
    if (!targetId) return this.currentLog;
    if (this.currentLog?.matchId === targetId) return this.currentLog;
    if (!this.persistToDisk) return null;

    // Sanitize matchId against path traversal
    if (!/^[a-zA-Z0-9_-]+$/.test(targetId)) return null;
    try {
      const raw = await fs.readFile(path.join(this.logsDir, `${targetId}.json`), 'utf8');
      return JSON.parse(raw) as MatchAuditLogFile;
    } catch {
      return null;
    }
  }
}
