import cors from 'cors';
import express from 'express';
import http from 'node:http';
import path from 'node:path';
import QRCode from 'qrcode';
import { WebSocket, WebSocketServer } from 'ws';
import { config } from './config.js';
import {
  analyzeChampionPool,
  analyzeDraftComposition,
  buildEffectiveChampionPool,
  buildGameMathSnapshot,
  buildHomeDashboard,
} from './engine/mathEngine.js';
import { buildChampionRuneAndItemSetup } from './engine/runeAndBuildBuilder.js';
import { AiOrchestratorService } from './services/aiOrchestrator.js';
import { AiSettingsStore } from './services/aiSettingsStore.js';
import { LcuConnectorService } from './services/lcuConnector.js';
import { LiveClientMonitorService } from './services/liveClientMonitor.js';
import { OpggMetaService } from './services/opggMetaService.js';
import { PatchSyncService } from './services/patchSync.js';
import { buildMacroCoachReport, PlayerStatsSyncService } from './services/playerStatsSync.js';
import { ProfileStoreService } from './services/profileStore.js';
import { TtsService } from './services/ttsService.js';
import type {
  AdviceType,
  AppMode,
  AppStatePayload,
  AutoSetupStatus,
  CopilotAdviceResponse,
  LcuChampSelectState,
  Role,
  RoleOverride,
} from './types/lol.js';
import { getLanIpAddress } from './utils/localHttps.js';

export interface ServerDeps {
  patchService?: PatchSyncService;
  lcuConnector?: LcuConnectorService;
  liveMonitor?: LiveClientMonitorService;
  aiOrchestrator?: AiOrchestratorService;
  aiSettingsStore?: AiSettingsStore;
  profileStore?: ProfileStoreService;
  playerStats?: PlayerStatsSyncService;
  ttsService?: TtsService;
  opggService?: OpggMetaService;
  port?: number;
}

const LIVE_SILENT_REFRESH_MS = 75000;

export function createCopilotServer(deps: ServerDeps = {}) {
  const patchService = deps.patchService ?? new PatchSyncService();
  const lcuConnector = deps.lcuConnector ?? new LcuConnectorService(patchService);
  const liveMonitor = deps.liveMonitor ?? new LiveClientMonitorService();
  const aiOrchestrator = deps.aiOrchestrator ?? new AiOrchestratorService(patchService);
  const aiSettingsStore = deps.aiSettingsStore ?? new AiSettingsStore();
  const profileStore = deps.profileStore ?? new ProfileStoreService();
  const playerStats = deps.playerStats ?? new PlayerStatsSyncService(patchService);
  const ttsService = deps.ttsService ?? new TtsService();
  const opggService = deps.opggService ?? new OpggMetaService();
  const listenPort = deps.port ?? config.port;

  let lastAdvice: CopilotAdviceResponse | null = null;
  let autoApplySetup = true;
  let autoApplySpells = true;
  let allowManualLcuHover = false;
  let autoSetupStatus: AutoSetupStatus | null = null;
  let autopilotEnabled = false;
  let manualRoleOverride: RoleOverride = 'AUTO';
  let lastLcuAssignedRole: Role | null = null;

  // Autopilot deduplication & timers
  let lastAutoAppliedSig = '';
  let lastDraftAdviceSig = '';
  let hasSentInitialGameplan = false;
  let lastLiveAutoAdviceAt = 0;
  let liveAutoInFlight = false;
  let draftDebounceTimer: NodeJS.Timeout | null = null;
  let setupDebounceTimer: NodeJS.Timeout | null = null;

  const app = express();
  app.use(cors());
  app.use(express.json());

  const httpServer = http.createServer(app);
  const wss = new WebSocketServer({ server: httpServer });

  function getMobileUrl(): string {
    const addr = httpServer.address();
    const boundPort = typeof addr === 'object' && addr ? addr.port : listenPort;
    const activePort = config.publicPort > 0 ? config.publicPort : boundPort;
    const lanIp = getLanIpAddress();
    return `http://${lanIp}:${activePort}`;
  }

  const opggRefreshInFlight = new Set<string>();

  function scheduleOpggBuildRefresh(championName: string, role: Role): void {
    if (!autopilotEnabled || !championName || championName === 'Sin elegir' || role === 'UNKNOWN') return;
    if (opggService.hasChampionBuild(championName, role)) return;
    const key = `${championName.toLowerCase()}_${role}`;
    if (opggRefreshInFlight.has(key)) return;
    opggRefreshInFlight.add(key);
    void opggService
      .ensureChampionBuildLoaded(championName, role)
      .then((build) => {
        if (build) {
          broadcast('state', computeState());
          if (getEffectiveChampSelect()?.active) {
            handleChampSelectAutopilot();
          }
        }
      })
      .finally(() => {
        opggRefreshInFlight.delete(key);
      });
  }

  function getEffectiveChampSelect(): LcuChampSelectState | null {
    const raw = lcuConnector.getChampSelectState();
    const swiftplayRoles = new Set(
      (raw?.swiftplaySlots ?? [])
        .map((slot) => slot.assignedPosition)
        .filter((role) => role !== 'UNKNOWN'),
    );
    if (raw?.active && swiftplayRoles.size > 1) {
      lastLcuAssignedRole = null;
      liveMonitor.setInheritedLcuRole(null);
    } else if (raw?.active && raw.localAssignedPosition !== 'UNKNOWN') {
      lastLcuAssignedRole = raw.localAssignedPosition;
      liveMonitor.setInheritedLcuRole(lastLcuAssignedRole);
    }
    if (!raw || manualRoleOverride === 'AUTO') return raw;
    const forcedRole: Role = manualRoleOverride;
    return {
      ...raw,
      localAssignedPosition: forcedRole,
      myTeam: raw.myTeam.map((s) =>
        s.isLocalPlayer ? { ...s, assignedPosition: forcedRole } : s,
      ),
    };
  }

  function clearInjectedMocks(): void {
    const hadLiveMock = liveMonitor.hasMockData();
    const hadChampSelectMock = lcuConnector.hasMockChampSelect();
    if (!hadLiveMock && !hadChampSelectMock) return;
    if (hadLiveMock) liveMonitor.setMockState(null);
    if (hadChampSelectMock) lcuConnector.setMockChampSelect(null);
  }

  function computeState(): AppStatePayload {
    const realLive = Boolean(liveMonitor.getLiveData());
    const realChampSelect = lcuConnector.hasRealChampSelect();
    if (realLive || realChampSelect) {
      clearInjectedMocks();
    }

    const liveData = liveMonitor.getCurrentData();
    const champSelect = getEffectiveChampSelect();

    let mode: AppMode = 'IDLE';
    if (realLive || liveData) {
      mode = 'IN_GAME';
    } else if (realChampSelect || champSelect?.active) {
      mode = 'CHAMP_SELECT';
    }

    let mathSnapshot = null;
    if (liveData) {
      try {
        mathSnapshot = buildGameMathSnapshot(liveData, patchService, liveMonitor.getTrackerContext(), opggService);
      } catch {
        mathSnapshot = null;
      }
    }
    if (mathSnapshot?.myChampion) {
      void patchService.ensureChampionSpellsLoaded(mathSnapshot.myChampion);
      scheduleOpggBuildRefresh(mathSnapshot.myChampion, mathSnapshot.myRole);
    }
    if (champSelect?.active && champSelect.localChampionName && champSelect.localChampionName !== 'Sin elegir') {
      void patchService.ensureChampionSpellsLoaded(champSelect.localChampionName);
      scheduleOpggBuildRefresh(champSelect.localChampionName, champSelect.localAssignedPosition);
    }
    if (champSelect?.active) {
      for (const slot of champSelect.swiftplaySlots ?? []) {
        if (slot.championId <= 0 || !slot.championName || slot.championName === 'Sin elegir') continue;
        void patchService.ensureChampionSpellsLoaded(slot.championName);
        scheduleOpggBuildRefresh(slot.championName, slot.assignedPosition);
      }
    }
    const currentProfile = profileStore.getProfile();
    const draftRecommendation = champSelect?.active
      ? analyzeDraftComposition(champSelect, patchService, playerStats, opggService, currentProfile)
      : null;

    if (champSelect?.active) {
      const targetRole: Role =
        champSelect.localAssignedPosition === 'UNKNOWN' ? 'JUNGLE' : champSelect.localAssignedPosition;
      // Preload OP.GG counters for likely direct lane rival
      if (draftRecommendation?.likelyLaneEnemy?.championName) {
        scheduleOpggBuildRefresh(draftRecommendation.likelyLaneEnemy.championName, targetRole);
      }
      // Preload up to 2 other visible enemies for defensive counter checks
      let enemyPrefetched = 0;
      for (const slot of champSelect.theirTeam) {
        if (enemyPrefetched >= 2) break;
        if (slot.championId <= 0 || !slot.championName || slot.championName === 'Sin elegir') continue;
        if (slot.championName === draftRecommendation?.likelyLaneEnemy?.championName) continue;
        const guessRole =
          patchService.getChampionTags(slot.championName).roles[0] ?? targetRole;
        scheduleOpggBuildRefresh(slot.championName, guessRole);
        enemyPrefetched++;
      }
      // Preload up to 3 top comfort/pinned picks of user's role
      const effPool = buildEffectiveChampionPool(currentProfile, playerStats, patchService, opggService);
      for (const champName of (effPool[targetRole] ?? []).slice(0, 3)) {
        scheduleOpggBuildRefresh(champName, targetRole);
      }
    }

    return {
      mode,
      appVersion: config.appVersion,
      patchVersion: patchService.getPatchVersion(),
      summonerName: playerStats.getSnapshot()?.summonerName,
      lcuConnected: lcuConnector.isConnected(),
      lcuPhase: lcuConnector.getPhase(),
      liveConnected: liveMonitor.isConnected(),
      autoApplySetup,
      autoApplySpells,
      allowManualLcuHover,
      manualRoleOverride,
      autoSetupStatus,
      champSelect,
      draftRecommendation,
      mathSnapshot,
      lastAdvice,
      aiProviders: {
        mode: aiOrchestrator.getMode(),
        geminiConfigured: aiSettingsStore.getPublicSettings().geminiConfigured,
        ollamaUrl: aiSettingsStore.getSettings().ollamaUrl,
        ollamaLiveModel: aiSettingsStore.getSettings().ollamaLiveModel,
        riotApiConfigured: Boolean(config.riotApiKey),
      },
    };
  }

  function broadcast(event: string, data: unknown): void {
    const msg = JSON.stringify({ event, data });
    for (const client of wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(msg);
      }
    }
  }

  function isSwiftplayChampSelect(cs: LcuChampSelectState | null | undefined): boolean {
    return Boolean(cs && (cs.timerPhase === 'SWIFTPLAY' || cs.gameMode === 'SWIFTPLAY'));
  }

  function enemySetupFlags(cs: LcuChampSelectState): {
    enemyHasHighHeal: boolean;
    enemyHeavyCc: boolean;
    enemyHeavyAp: boolean;
    enemyHeavyAd: boolean;
    enemyTankCount: number;
  } {
    const enemyTags = (cs.theirTeam ?? [])
      .filter((s) => s.championId > 0)
      .map((s) => patchService.getChampionTags(s.championName));
    return {
      enemyHasHighHeal: enemyTags.some((t) => t.highHealing),
      enemyHeavyCc: enemyTags.filter((t) => t.hasHardCC).length >= 2,
      enemyHeavyAp: enemyTags.filter((t) => t.damageProfile === 'AP' || t.damageProfile === 'HYBRID').length >= 3,
      enemyHeavyAd: enemyTags.filter((t) => t.damageProfile === 'AD' || t.damageProfile === 'HYBRID').length >= 3,
      enemyTankCount: enemyTags.filter((t) => t.isTank).length,
    };
  }

  function buildSetupForChampionRole(
    championName: string,
    role: Role,
    cs: LcuChampSelectState,
  ) {
    const flags = enemySetupFlags(cs);
    return buildChampionRuneAndItemSetup(
      {
        championName,
        role: role === 'UNKNOWN' ? 'MIDDLE' : role,
        ...flags,
        opggBuild: opggService.getChampionBuild(championName, role === 'UNKNOWN' ? 'MIDDLE' : role),
        gameMode: cs.gameMode ?? lcuConnector.getGameMode(),
      },
      patchService,
    );
  }

  async function executeSetupApply(): Promise<{
    ok: boolean;
    runeResult?: { ok: boolean; message: string };
    itemResult?: { ok: boolean; message: string };
    error?: string;
  }> {
    const state = computeState();
    if (!state.champSelect || !state.draftRecommendation) {
      return { ok: false, error: 'No hay Champ Select activo.' };
    }

    const cs = state.champSelect;
    const swiftplaySlots = (cs.swiftplaySlots ?? []).filter((slot) => slot.championId > 0 && slot.championName !== 'Sin elegir');
    if (isSwiftplayChampSelect(cs) && swiftplaySlots.length > 0) {
      const prepared = swiftplaySlots.map((slot) => {
        const role = slot.assignedPosition === 'UNKNOWN' ? cs.localAssignedPosition : slot.assignedPosition;
        const setup = buildSetupForChampionRole(slot.championName, role, cs);
        return { slot, role, setup };
      });
      const primary =
        prepared.find((entry) => entry.slot.championId === cs.localChampionId && entry.role === cs.localAssignedPosition) ??
        prepared[0];

      const runeResult = await lcuConnector.applyRunePage(primary.setup.runePage);
      const itemResult = await lcuConnector.applyItemSets(
        prepared.map((entry) => ({
          championId: entry.slot.championId,
          title: entry.setup.itemSet.title,
          blocks: entry.setup.itemSet.blocks,
          role: entry.role,
        })),
      );
      const slotResult = await lcuConnector.applySwiftplaySlotLoadouts(
        prepared.map((entry) => ({
          slotIndex: entry.slot.slotIndex,
          championId: entry.slot.championId,
          role: entry.role,
          spell1Id: entry.setup.recommendedSpells.spell1Id,
          spell2Id: entry.setup.recommendedSpells.spell2Id,
          runePage: entry.setup.runePage,
        })),
        autoApplySpells,
      );

      const labels = prepared
        .map((entry) => `${entry.slot.championName} (${entry.role === 'UNKNOWN' ? 'Flex' : entry.role})`)
        .join(' + ');
      const spellMsg = autoApplySpells
        ? ` Hechizos por rol: ${prepared.map((entry) => `${entry.role}: ${entry.setup.recommendedSpells.label}`).join(' · ')}.`
        : '';
      const ok = runeResult.ok && itemResult.ok && slotResult.ok;

      autoSetupStatus = {
        ok,
        championId: cs.localChampionId,
        championName: cs.localChampionName,
        archetypeLabel: primary.setup.archetypeLabel ?? 'Adaptativo',
        message: `${itemResult.message} ${slotResult.message} Builds: ${labels}.${spellMsg}`.trim(),
        updatedAt: new Date().toISOString(),
      };

      broadcast('state', computeState());
      broadcast('auto_setup', autoSetupStatus);
      return { ok, runeResult, itemResult };
    }

    const runeResult = await lcuConnector.applyRunePage(state.draftRecommendation.recommendedRunePage);
    const itemResult = await lcuConnector.applyItemSet(
      state.champSelect.localChampionId,
      state.draftRecommendation.recommendedItemSet.title,
      state.draftRecommendation.recommendedItemSet.blocks,
    );

    let spellMsg = '';
    if (
      autoApplySpells &&
      state.champSelect.localAssignedPosition !== 'UNKNOWN' &&
      state.draftRecommendation.recommendedSpells
    ) {
      const sp = state.draftRecommendation.recommendedSpells;
      const spellRes = await lcuConnector
        .applySummonerSpells(sp.spell1Id, sp.spell2Id)
        .catch(() => ({ ok: false, message: '' }));
      if (spellRes.ok) {
        spellMsg = ` Hechizos: ${sp.label}.`;
      }
    }

    const ok = runeResult.ok && itemResult.ok;

    autoSetupStatus = {
      ok,
      championId: state.champSelect.localChampionId,
      championName: state.champSelect.localChampionName,
      archetypeLabel: state.draftRecommendation.archetypeLabel ?? 'Adaptativo',
      message: `${runeResult.message} ${itemResult.message}${spellMsg}`.trim(),
      updatedAt: new Date().toISOString(),
    };

    broadcast('state', computeState());
    broadcast('auto_setup', autoSetupStatus);

    return { ok, runeResult, itemResult };
  }

  async function triggerLiveAutopilotAdvice(speak: boolean): Promise<void> {
    if (liveAutoInFlight) return;
    const liveData = liveMonitor.getCurrentData();
    if (!liveData) return;

    liveAutoInFlight = true;
    try {
      const snapshot = buildGameMathSnapshot(liveData, patchService, liveMonitor.getTrackerContext(), opggService);
      const advice = await aiOrchestrator.getLiveAdvice(snapshot, 'autopilot', liveData);
      lastAdvice = advice;
      lastLiveAutoAdviceAt = Date.now();
      broadcast('state', computeState());
      broadcast(speak ? 'auto_base' : 'advice', advice);
    } catch {
      // Safe no-op on transient errors
    } finally {
      liveAutoInFlight = false;
    }
  }

  function handleChampSelectAutopilot(): void {
    const cs = getEffectiveChampSelect();
    if (!cs || !cs.active) {
      lastAutoAppliedSig = '';
      lastDraftAdviceSig = '';
      autoSetupStatus = null;
      return;
    }

    if (!autopilotEnabled) return;

    const draftRec = analyzeDraftComposition(cs, patchService, playerStats, opggService);

    // 1. Zero-click Auto-Runes, Shop Item Set & optional Spells whenever champion, role, OP.GG runes, or draft-reactive item set changes
    const swiftplayFilled = (cs.swiftplaySlots ?? []).filter((slot) => slot.championId > 0 && slot.championName !== 'Sin elegir');
    const hasSetupTarget =
      (cs.localChampionId > 0 && cs.localChampionName !== 'Sin elegir') || swiftplayFilled.length > 0;
    if (autoApplySetup && hasSetupTarget) {
      const itemBlocksSig = draftRec.recommendedItemSet.blocks
        .map((b) => b.items.map((i) => i.id).join(','))
        .join('|');
      const swiftplaySig = swiftplayFilled
        .map((slot) => {
          const build = opggService.getChampionBuild(slot.championName, slot.assignedPosition);
          return `${slot.slotIndex}:${slot.championId}:${slot.assignedPosition}:${build?.coreItemIds?.join(',') ?? ''}:${build?.runePage?.selectedPerkIds?.join(',') ?? ''}`;
        })
        .join('|');
      const setupSig = `${cs.localChampionId}:${cs.localAssignedPosition}:${autoApplySpells}:${draftRec.recommendedRunePage.selectedPerkIds.join(',')}:${itemBlocksSig}:${swiftplaySig}`;
      if (setupSig !== lastAutoAppliedSig) {
        if (setupDebounceTimer) clearTimeout(setupDebounceTimer);
        setupDebounceTimer = setTimeout(() => {
          lastAutoAppliedSig = setupSig;
          void executeSetupApply().catch((err: Error) => {
            autoSetupStatus = {
              ok: false,
              championId: cs.localChampionId,
              championName: cs.localChampionName,
              archetypeLabel: draftRec.archetypeLabel ?? '',
              message: `No se pudo auto-cargar: ${err.message}`,
              updatedAt: new Date().toISOString(),
            };
            broadcast('state', computeState());
          });
        }, 850);
      }
    }

    // 2. Zero-click Auto-Draft AI Analysis when team/enemy picks change
    const draftSig = [
      cs.localAssignedPosition,
      cs.myTeam.map((s) => s.championId).join(','),
      cs.theirTeam.map((s) => s.championId).join(','),
    ].join('|');

    if (draftSig !== lastDraftAdviceSig) {
      if (draftDebounceTimer) clearTimeout(draftDebounceTimer);
      draftDebounceTimer = setTimeout(async () => {
        const latestCs = getEffectiveChampSelect();
        if (!latestCs?.active) return;
        lastDraftAdviceSig = draftSig;
        const latestRec = analyzeDraftComposition(latestCs, patchService, playerStats, opggService);
        const advice = await aiOrchestrator.getDraftAdvice(latestCs, latestRec);
        lastAdvice = advice;
        broadcast('state', computeState());
        broadcast('auto_base', advice);
      }, 2400);
    }
  }

  // Forward live events to connected phones + Zero-click Autopilot
  liveMonitor.on('connected', () => {
    clearInjectedMocks();
    broadcast('state', computeState());
  });

  liveMonitor.on('dataUpdate', () => {
    if (liveMonitor.getLiveData()) {
      clearInjectedMocks();
    }
    const state = computeState();
    broadcast('state', state);

    if (!autopilotEnabled) return;
    const liveData = liveMonitor.getCurrentData();
    if (!liveData) {
      hasSentInitialGameplan = false;
      return;
    }

    if (!hasSentInitialGameplan) {
      hasSentInitialGameplan = true;
      void triggerLiveAutopilotAdvice(true);
    } else if (Date.now() - lastLiveAutoAdviceAt >= LIVE_SILENT_REFRESH_MS) {
      void triggerLiveAutopilotAdvice(false);
    }
  });

  liveMonitor.on('disconnected', () => {
    hasSentInitialGameplan = false;
    manualRoleOverride = 'AUTO';
    lastLcuAssignedRole = null;
    liveMonitor.setInheritedLcuRole(null);
    liveMonitor.setRoleOverride('AUTO');
    broadcast('state', computeState());
    setTimeout(() => {
      void playerStats.syncFromLcu(lcuConnector, true).then(() => {
        broadcast('macroCoach', buildMacroCoachReport(playerStats.getSnapshot()));
        broadcast('state', computeState());
      });
    }, 4500);
  });

  lcuConnector.on('connected', () => {
    void playerStats.syncFromLcu(lcuConnector).then(() => {
      broadcast('macroCoach', buildMacroCoachReport(playerStats.getSnapshot()));
      broadcast('state', computeState());
    });
  });

  lcuConnector.on('champSelectUpdate', () => {
    if (lcuConnector.hasRealChampSelect()) {
      clearInjectedMocks();
    }
    const rawCs = lcuConnector.getChampSelectState();
    const swiftplayRoles = new Set(
      (rawCs?.swiftplaySlots ?? [])
        .map((slot) => slot.assignedPosition)
        .filter((role) => role !== 'UNKNOWN'),
    );
    if (rawCs?.active && swiftplayRoles.size > 1) {
      // Two Swiftplay roles: wait for Live Client position/spells instead of locking the first preference.
      lastLcuAssignedRole = null;
      liveMonitor.setInheritedLcuRole(null);
    } else if (rawCs?.active && rawCs.localAssignedPosition !== 'UNKNOWN') {
      lastLcuAssignedRole = rawCs.localAssignedPosition;
      liveMonitor.setInheritedLcuRole(lastLcuAssignedRole);
    }
    void playerStats.syncFromLcu(lcuConnector);
    broadcast('state', computeState());
    handleChampSelectAutopilot();
  });

  lcuConnector.on('phaseChange', (phase: string) => {
    broadcast('state', computeState());
    if (phase === 'EndOfGame' || phase === 'WaitingForStats' || phase === 'PreEndOfGame') {
      const syncAndPush = () => {
        void playerStats.syncFromLcu(lcuConnector, true).then(() => {
          broadcast('macroCoach', buildMacroCoachReport(playerStats.getSnapshot()));
          broadcast('state', computeState());
        });
      };
      syncAndPush();
      setTimeout(syncAndPush, 4500);
    }
  });

  liveMonitor.on('baseTrigger', () => {
    void triggerLiveAutopilotAdvice(true);
  });

  wss.on('connection', (socket) => {
    socket.send(JSON.stringify({ event: 'state', data: computeState() }));
  });

  // REST Endpoints
  app.get('/api/status', (_req, res) => {
    res.json({
      ...computeState(),
      mobileUrl: getMobileUrl(),
    });
  });

  app.get('/api/home', (_req, res) => {
    res.json(buildHomeDashboard(patchService, playerStats, opggService, profileStore.getProfile()));
  });

  app.get('/api/macro-coach', (_req, res) => {
    res.json(buildMacroCoachReport(playerStats.getSnapshot()));
  });

  app.post('/api/player/sync', async (_req, res) => {
    await Promise.all([
      playerStats.syncFromLcu(lcuConnector, true),
      opggService.syncLaneMeta(true),
    ]);
    const home = buildHomeDashboard(patchService, playerStats, opggService, profileStore.getProfile());
    broadcast('state', computeState());
    res.json({ ok: true, home });
  });

  app.get('/api/qr', async (_req, res) => {
    const url = getMobileUrl();
    const qrDataUrl = await QRCode.toDataURL(url, {
      margin: 2,
      width: 320,
      color: { dark: '#F0E6D2', light: '#090E1A' },
    });
    res.json({ url, qrDataUrl });
  });

  app.get('/api/settings/ai', (_req, res) => {
    res.json(aiSettingsStore.getPublicSettings());
  });

  app.post('/api/settings/ai', async (req, res) => {
    try {
      const saved = await aiSettingsStore.save({
        mode: req.body?.mode,
        geminiApiKey: req.body?.geminiApiKey,
        clearGeminiKey: req.body?.clearGeminiKey,
        ollamaUrl: req.body?.ollamaUrl,
        ollamaLiveModel: req.body?.ollamaLiveModel,
      });
      aiOrchestrator.applySettings(saved);
      const state = computeState();
      broadcast('state', state);
      res.json({ ok: true, settings: aiSettingsStore.getPublicSettings(), state });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'No se pudieron guardar los ajustes de IA.' });
    }
  });

  app.post('/api/settings/autopilot', async (req, res) => {
    if (typeof req.body?.autoApplySetup === 'boolean') {
      autoApplySetup = req.body.autoApplySetup;
    }
    if (typeof req.body?.autoApplySpells === 'boolean') {
      autoApplySpells = req.body.autoApplySpells;
    }
    if (typeof req.body?.allowManualLcuHover === 'boolean') {
      allowManualLcuHover = req.body.allowManualLcuHover;
    }
    await profileStore.save({ autoApplySetup, autoApplySpells, allowManualLcuHover });
    if (autoApplySetup) {
      lastAutoAppliedSig = '';
      handleChampSelectAutopilot();
    }
    const state = computeState();
    broadcast('state', state);
    res.json({ ok: true, autoApplySetup, autoApplySpells, allowManualLcuHover, state });
  });

  app.post('/api/advice/:type', async (req, res) => {
    const rawType = req.params.type as AdviceType;
    if (!['build', 'macro', 'objective', 'draft', 'auto_base', 'autopilot'].includes(rawType)) {
      res.status(400).json({ error: 'Tipo de consulta inválido.' });
      return;
    }

    const state = computeState();
    if (rawType === 'draft' || state.mode === 'CHAMP_SELECT') {
      if (!state.champSelect || !state.draftRecommendation) {
        res.status(409).json({ error: 'No hay Selección de Campeones activa.' });
        return;
      }
      const advice = await aiOrchestrator.getDraftAdvice(state.champSelect, state.draftRecommendation);
      lastAdvice = advice;
      broadcast('advice', advice);
      res.json(advice);
      return;
    }

    const liveData = liveMonitor.getCurrentData();
    if (!liveData || !state.mathSnapshot) {
      res.status(409).json({ error: 'No hay partida activa detectada.' });
      return;
    }

    const advice = await aiOrchestrator.getLiveAdvice(state.mathSnapshot, rawType, liveData);
    lastAdvice = advice;
    lastLiveAutoAdviceAt = Date.now();
    broadcast('advice', advice);
    res.json(advice);
  });

  app.post('/api/lcu/apply-setup', async (_req, res) => {
    const state = computeState();
    if (!state.champSelect || !state.draftRecommendation) {
      res.status(409).json({ error: 'No hay Champ Select activo para aplicar runas y tienda.' });
      return;
    }

    try {
      const result = await executeSetupApply();
      res.json(result);
    } catch (err) {
      res.status(500).json({ ok: false, error: (err as Error).message });
    }
  });

  // 100% Riot-safe: pre-loads runes, shop item set, and spells for a clicked suggested champion
  // WITHOUT touching /lol-champ-select/v1/session/actions!
  app.post('/api/lcu/preselect-setup', async (req, res) => {
    const championName = typeof req.body?.championName === 'string' ? req.body.championName.trim() : '';
    if (!championName) {
      res.status(400).json({ ok: false, error: 'Falta championName.' });
      return;
    }
    const cs = getEffectiveChampSelect();
    if (isSwiftplayChampSelect(cs) && (cs?.swiftplaySlots ?? []).some((slot) => slot.championId > 0)) {
      try {
        const result = await executeSetupApply();
        const state = computeState();
        res.json({
          ok: result.ok,
          message: state.autoSetupStatus?.message ?? 'Builds de Modo rápido aplicadas por rol.',
          championName,
          state,
        });
      } catch (err) {
        res.status(500).json({ ok: false, error: (err as Error).message });
      }
      return;
    }
    const rawRole = typeof req.body?.role === 'string' ? req.body.role.toUpperCase().trim() : '';
    const role: Role = ['TOP', 'JUNGLE', 'MIDDLE', 'BOTTOM', 'UTILITY'].includes(rawRole)
      ? (rawRole as Role)
      : cs?.localAssignedPosition && cs.localAssignedPosition !== 'UNKNOWN'
        ? cs.localAssignedPosition
        : 'JUNGLE';

    const champMeta = patchService.getChampionByName(championName);
    const champId = champMeta?.key ? Number.parseInt(champMeta.key, 10) : 0;
    const enemyTags = (cs?.theirTeam ?? [])
      .filter((s) => s.championId > 0)
      .map((s) => patchService.getChampionTags(s.championName));
    const enemyHasHighHeal = enemyTags.some((t) => t.highHealing);
    const enemyHeavyCc = enemyTags.filter((t) => t.hasHardCC).length >= 2;
    const enemyHeavyAp = enemyTags.filter((t) => t.damageProfile === 'AP' || t.damageProfile === 'HYBRID').length >= 3;
    const enemyHeavyAd = enemyTags.filter((t) => t.damageProfile === 'AD' || t.damageProfile === 'HYBRID').length >= 3;
    const enemyTankCount = enemyTags.filter((t) => t.isTank).length;
    const opggBuild = opggService.getChampionBuild(championName, role);

    const setup = buildChampionRuneAndItemSetup(
      {
        championName,
        role,
        enemyHasHighHeal,
        enemyHeavyCc,
        enemyHeavyAp,
        enemyHeavyAd,
        enemyTankCount,
        opggBuild,
        gameMode: cs?.gameMode ?? lcuConnector.getGameMode(),
      },
      patchService,
    );

    try {
      const runeResult = await lcuConnector.applyRunePage(setup.runePage);
      const itemResult = await lcuConnector.applyItemSet(champId, setup.itemSet.title, setup.itemSet.blocks);
      let spellMsg = '';
      if (autoApplySpells && cs?.active && role !== 'UNKNOWN' && setup.recommendedSpells) {
        const spellRes = await lcuConnector
          .applySummonerSpells(setup.recommendedSpells.spell1Id, setup.recommendedSpells.spell2Id)
          .catch(() => ({ ok: false, message: '' }));
        if (spellRes.ok) spellMsg = ` Hechizos: ${setup.recommendedSpells.label}.`;
      }
      const ok = runeResult.ok && itemResult.ok;
      const msg = ok
        ? `Runas, tienda y hechizos listos para ${championName}.${spellMsg}`
        : `${runeResult.message} ${itemResult.message}`.trim();
      autoSetupStatus = {
        ok,
        championId: champId,
        championName,
        archetypeLabel: setup.archetypeLabel,
        message: msg,
        updatedAt: new Date().toISOString(),
      };
      broadcast('state', computeState());
      res.json({ ok, message: msg, championName, setup });
    } catch (err) {
      res.status(500).json({ ok: false, error: (err as Error).message });
    }
  });

  // Optional opt-in manual Hover ONLY (disabled by default; NEVER auto-locks!)
  app.post('/api/lcu/hover', async (req, res) => {
    const profile = profileStore.getProfile();
    if (!allowManualLcuHover && !profile.allowManualLcuHover) {
      res.status(403).json({
        ok: false,
        error:
          'Hover manual en LoL desactivado (modo 100% seguro). Actívalo en "Runas, hechizos y bans" si deseas pre-seleccionar con clic manual.',
      });
      return;
    }
    const championName = typeof req.body?.championName === 'string' ? req.body.championName.trim() : '';
    const champMeta = patchService.getChampionByName(championName);
    const champId = champMeta?.key ? Number.parseInt(champMeta.key, 10) : 0;
    if (!Number.isFinite(champId) || champId <= 0) {
      res.status(400).json({ ok: false, error: `No se encontró ID numérico para "${championName}".` });
      return;
    }
    try {
      const result = await lcuConnector.hoverChampionInChampSelect(champId);
      broadcast('state', computeState());
      res.json(result);
    } catch (err) {
      res.status(500).json({ ok: false, error: (err as Error).message });
    }
  });

  app.post('/api/settings/role', (req, res) => {
    const raw = typeof req.body?.role === 'string' ? req.body.role.toUpperCase().trim() : '';
    if (!['AUTO', 'TOP', 'JUNGLE', 'MIDDLE', 'BOTTOM', 'UTILITY'].includes(raw)) {
      res.status(400).json({ error: 'Rol inválido. Usa AUTO, TOP, JUNGLE, MIDDLE, BOTTOM o UTILITY.' });
      return;
    }
    const role = raw as RoleOverride;
    manualRoleOverride = role;
    liveMonitor.setRoleOverride(role);
    aiOrchestrator.clearCache();
    lastAutoAppliedSig = '';
    lastDraftAdviceSig = '';
    if (getEffectiveChampSelect()?.active && autopilotEnabled) {
      handleChampSelectAutopilot();
    }
    const state = computeState();
    broadcast('state', state);
    res.json({ ok: true, role, state });
  });

  app.post('/api/tactics/jungle-direction', (req, res) => {
    const dir = typeof req.body?.direction === 'string' ? req.body.direction.toUpperCase().trim() : '';
    if (dir !== 'AUTO' && dir !== 'TOP_TO_BOT' && dir !== 'BOT_TO_TOP') {
      res.status(400).json({ error: 'Dirección inválida. Usa AUTO, TOP_TO_BOT o BOT_TO_TOP.' });
      return;
    }
    liveMonitor.setJungleDirectionOverride(dir);
    const state = computeState();
    broadcast('state', state);
    res.json({ ok: true, direction: dir, state });
  });

  app.get('/api/profile', (_req, res) => {
    res.json(profileStore.getProfile());
  });

  app.get('/api/pool-analysis', (_req, res) => {
    const profile = profileStore.getProfile();
    const effectivePool = buildEffectiveChampionPool(profile, playerStats, patchService, opggService);
    res.json({
      championPool: effectivePool,
      customRoles: profile.poolCustomizedRoles ?? [],
      analysis: analyzeChampionPool(effectivePool, patchService, opggService),
    });
  });

  app.post('/api/profile/pool/toggle', async (req, res) => {
    const body = (req.body ?? {}) as { role?: string; championName?: string };
    const role = String(body.role ?? '').toUpperCase().trim();
    const championName = String(body.championName ?? '').trim();
    if (!['TOP', 'JUNGLE', 'MIDDLE', 'BOTTOM', 'UTILITY'].includes(role) || !championName) {
      res.status(400).json({ ok: false, error: 'Rol o campeón inválido.' });
      return;
    }
    const profile = profileStore.getProfile();
    const effectivePool = buildEffectiveChampionPool(profile, playerStats, patchService, opggService);
    const typedRole = role as 'TOP' | 'JUNGLE' | 'MIDDLE' | 'BOTTOM' | 'UTILITY';
    const currentList = [...(effectivePool[typedRole] ?? [])];
    const targetNorm = championName.toLowerCase().replace(/[^a-z0-9]/g, '');
    const existingIdx = currentList.findIndex(
      (c) => c.toLowerCase().replace(/[^a-z0-9]/g, '') === targetNorm,
    );
    let pinned = false;
    if (existingIdx >= 0) {
      currentList.splice(existingIdx, 1);
    } else {
      currentList.push(championName);
      pinned = true;
    }
    const nextCustomRoles = Array.from(new Set([...(profile.poolCustomizedRoles ?? []), typedRole]));
    const updated = await profileStore.save({
      championPool: {
        ...profile.championPool,
        [typedRole]: currentList.slice(0, 10),
      },
      poolCustomizedRoles: nextCustomRoles,
    });
    const nextEffective = buildEffectiveChampionPool(updated, playerStats, patchService, opggService);
    const home = buildHomeDashboard(patchService, playerStats, opggService, updated);
    broadcast('state', computeState());
    res.json({
      ok: true,
      pinned,
      role: typedRole,
      championName,
      championPool: nextEffective,
      customRoles: updated.poolCustomizedRoles ?? [],
      analysis: analyzeChampionPool(nextEffective, patchService, opggService),
      home,
    });
  });

  app.post('/api/profile/pool', async (req, res) => {
    const body = (req.body ?? {}) as { role?: string; champions?: string[] };
    const role = String(body.role ?? '').toUpperCase().trim();
    if (!['TOP', 'JUNGLE', 'MIDDLE', 'BOTTOM', 'UTILITY'].includes(role) || !Array.isArray(body.champions)) {
      res.status(400).json({ error: 'Rol o lista de campeones inválida.' });
      return;
    }
    const clean = body.champions.map((c) => String(c).trim()).filter(Boolean).slice(0, 10);
    const profile = profileStore.getProfile();
    const updated = await profileStore.save({
      championPool: {
        ...profile.championPool,
        [role]: clean,
      },
      poolCustomizedRoles: Array.from(new Set([...(profile.poolCustomizedRoles ?? []), role])),
    });
    const nextEffective = buildEffectiveChampionPool(updated, playerStats, patchService, opggService);
    res.json({
      championPool: nextEffective,
      customRoles: updated.poolCustomizedRoles ?? [],
      analysis: analyzeChampionPool(nextEffective, patchService, opggService),
    });
  });

  app.put('/api/profile', async (req, res) => {
    const saved = await profileStore.save(req.body ?? {});
    if (typeof saved.autoApplySetup === 'boolean') {
      autoApplySetup = saved.autoApplySetup;
    }
    if (typeof saved.allowManualLcuHover === 'boolean') {
      allowManualLcuHover = saved.allowManualLcuHover;
    }
    res.json(saved);
  });

  app.get('/api/tts/voices', (_req, res) => {
    res.json(ttsService.getVoices());
  });

  app.post('/api/tts', async (req, res) => {
    const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
    const voice = typeof req.body?.voice === 'string' ? req.body.voice.trim() : undefined;
    if (!text) {
      res.status(400).json({ error: 'Falta texto para sintetizar.' });
      return;
    }
    try {
      const audio = await ttsService.synthesize(text, voice);
      res.setHeader('Content-Type', 'audio/mpeg');
      res.setHeader('Cache-Control', 'no-store');
      res.send(audio);
    } catch (err) {
      res.status(503).json({ error: (err as Error).message || 'TTS neural no disponible.' });
    }
  });

  app.get('/pc', (_req, res) => {
    res.sendFile(path.join(config.publicDir, 'pc.html'));
  });

  app.use(
    express.static(config.publicDir, {
      etag: false,
      lastModified: false,
      setHeaders: (res) => {
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      },
    }),
  );

  async function start(startPollers = true): Promise<number> {
    const loadedProfile = await profileStore.load();
    autoApplySetup = loadedProfile.autoApplySetup !== false;
    autoApplySpells = loadedProfile.autoApplySpells !== false;
    allowManualLcuHover = loadedProfile.allowManualLcuHover === true;
    autopilotEnabled = startPollers;

    if (!deps.aiOrchestrator) {
      const aiSettings = await aiSettingsStore.load();
      aiOrchestrator.applySettings(aiSettings);
    } else {
      await aiSettingsStore.load();
    }

    await patchService.syncPatch();
    await playerStats.loadCached();
    await opggService.loadCachedLaneMeta();

    if (startPollers) {
      // Refresh live OP.GG lane meta in background without blocking startup
      void opggService.syncLaneMeta().then((ok) => {
        if (ok) broadcast('state', computeState());
      });
      lcuConnector.start();
      liveMonitor.start();
    }

    return new Promise<number>((resolve) => {
      httpServer.listen(listenPort, '0.0.0.0', () => {
        const addr = httpServer.address();
        const boundPort = typeof addr === 'object' && addr ? addr.port : listenPort;
        resolve(boundPort);
      });
    });
  }

  async function stop(): Promise<void> {
    autopilotEnabled = false;
    if (draftDebounceTimer) {
      clearTimeout(draftDebounceTimer);
      draftDebounceTimer = null;
    }
    if (setupDebounceTimer) {
      clearTimeout(setupDebounceTimer);
      setupDebounceTimer = null;
    }
    lcuConnector.stop();
    liveMonitor.stop();
    for (const client of wss.clients) {
      client.close();
    }
    await new Promise<void>((resolve) => {
      wss.close(() => resolve());
    });
    await new Promise<void>((resolve) => {
      httpServer.close(() => resolve());
    });
  }

  return {
    app,
    httpServer,
    wss,
    patchService,
    lcuConnector,
    liveMonitor,
    aiOrchestrator,
    profileStore,
    computeState,
    start,
    stop,
  };
}
