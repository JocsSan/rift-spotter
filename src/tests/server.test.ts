import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildChampionRuneAndItemSetup } from '../engine/runeAndBuildBuilder.js';
import { createCopilotServer } from '../server.js';
import { AiOrchestratorService } from '../services/aiOrchestrator.js';
import { DecisionAuditLogger } from '../services/decisionAuditLogger.js';
import { LcuConnectorService } from '../services/lcuConnector.js';
import { LiveClientMonitorService } from '../services/liveClientMonitor.js';
import { getDemoScenario } from '../services/mockScenarios.js';
import { OpggMetaService, type OpggChampionBuild } from '../services/opggMetaService.js';
import { PatchSyncService } from '../services/patchSync.js';

test('Server REST endpoints work end-to-end across demo scenarios including unified autopilot', async () => {
  const patchService = new PatchSyncService();
  const aiOrchestrator = new AiOrchestratorService(patchService, {
    geminiApiKey: '',
    ollamaUrl: '',
  });

  const server = createCopilotServer({
    patchService,
    aiOrchestrator,
    decisionLogger: new DecisionAuditLogger({ persistToDisk: false }),
    port: 0,
  });

  const port = await server.start(false);
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const statusRes = await fetch(`${baseUrl}/api/status`);
    assert.equal(statusRes.status, 200);
    const statusData = (await statusRes.json()) as { mode: string; patchVersion: string; autoApplySetup: boolean };
    assert.equal(statusData.mode, 'IDLE');
    assert.equal(statusData.autoApplySetup, true);

    const demoRes = await fetch(`${baseUrl}/api/demo/jungle_midgame`, { method: 'POST' });
    assert.equal(demoRes.status, 200);

    for (const type of ['autopilot', 'build', 'macro', 'objective']) {
      const advRes = await fetch(`${baseUrl}/api/advice/${type}`, { method: 'POST' });
      assert.equal(advRes.status, 200);
      const adv = (await advRes.json()) as { type: string; headline: string; options: unknown[] };
      assert.equal(adv.type, type);
      assert.ok(adv.headline.length > 3);
      assert.ok(adv.options.length >= 1);
    }

    const flipRes = await fetch(`${baseUrl}/api/tactics/jungle-direction`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ direction: 'BOT_TO_TOP' }),
    });
    assert.equal(flipRes.status, 200);
    const flipData = (await flipRes.json()) as {
      ok: boolean;
      state: { mathSnapshot: { tacticalPlan: { jungleDirection: string } } };
    };
    assert.equal(flipData.ok, true);
    assert.equal(flipData.state.mathSnapshot.tacticalPlan.jungleDirection, 'BOT_TO_TOP');

    const supRes = await fetch(`${baseUrl}/api/demo/support_midgame`, { method: 'POST' });
    assert.equal(supRes.status, 200);
    const supAdviceRes = await fetch(`${baseUrl}/api/advice/autopilot`, { method: 'POST' });
    assert.equal(supAdviceRes.status, 200);
    const supAdvice = (await supAdviceRes.json()) as { role: string };
    assert.equal(supAdvice.role, 'UTILITY');

    const csRes = await fetch(`${baseUrl}/api/demo/champ_select_demo`, { method: 'POST' });
    assert.equal(csRes.status, 200);
    const applyRes = await fetch(`${baseUrl}/api/lcu/apply-setup`, { method: 'POST' });
    assert.equal(applyRes.status, 200);
    const applyData = (await applyRes.json()) as { ok: boolean };
    assert.equal(applyData.ok, true);

    const topRes = await fetch(`${baseUrl}/api/demo/top_earlygame`, { method: 'POST' });
    assert.equal(topRes.status, 200);
    const topData = (await topRes.json()) as { state: { mathSnapshot: { myRole: string; skillPlan: { adaptedFromMistake?: boolean } } } };
    assert.equal(topData.state.mathSnapshot.myRole, 'TOP');
    assert.equal(topData.state.mathSnapshot.skillPlan.adaptedFromMistake, true);

    const voicesRes = await fetch(`${baseUrl}/api/tts/voices`);
    assert.equal(voicesRes.status, 200);
    const voicesData = (await voicesRes.json()) as { defaultVoice: string; voices: Array<{ id: string }> };
    assert.equal(voicesData.defaultVoice, 'es-MX-JorgeNeural');
    assert.ok(voicesData.voices.some((v) => v.id === 'es-MX-JorgeNeural'));

    const homeRes = await fetch(`${baseUrl}/api/home`);
    assert.equal(homeRes.status, 200);
    const homeData = (await homeRes.json()) as { patchVersion: string; metaTierList: { JUNGLE: unknown[] } };
    assert.ok(homeData.patchVersion.length > 0);
    assert.ok(homeData.metaTierList.JUNGLE.length > 0);

    const staticRes = await fetch(`${baseUrl}/app.js`);
    assert.equal(staticRes.status, 200);
    assert.match(staticRes.headers.get('cache-control') || '', /no-store/i);

    const offRes = await fetch(`${baseUrl}/api/demo/off`, { method: 'POST' });
    assert.equal(offRes.status, 200);
  } finally {
    await server.stop();
  }
});

test('LcuConnectorService.applyRunePage recovers from 400 Max pages reached by reusing an editable page', async () => {
  const patchService = new PatchSyncService();
  const calls: string[] = [];
  let maxPagesReached = true;

  const lcu = new LcuConnectorService(patchService, {
    forceConnected: true,
    customRequester: async <T>(path: string, method = 'GET'): Promise<T> => {
      calls.push(`${method} ${path}`);

      if (method === 'GET' && path === '/lol-perks/v1/pages') {
        return [
          { id: 50, name: 'Precision Preset', isEditable: false, isDeletable: false, current: false },
          { id: 101, name: 'Mi Pagina Vieja 1', isEditable: true, isDeletable: true, current: false },
          { id: 102, name: 'Mi Pagina Activa 2', isEditable: true, isDeletable: true, current: true },
        ] as T;
      }

      if (method === 'POST' && path === '/lol-perks/v1/pages') {
        if (maxPagesReached) {
          throw new Error('Local HTTPS POST /lol-perks/v1/pages failed with status 400: {"message":"Max pages reached"}');
        }
        return { id: 103 } as T;
      }

      // Simulate LCU rejecting PUT so it tests the full DELETE + POST recovery path too
      if (method === 'PUT' && path.startsWith('/lol-perks/v1/pages/')) {
        throw new Error('PUT not supported, use DELETE+POST');
      }

      if (method === 'DELETE' && path === '/lol-perks/v1/pages/102') {
        maxPagesReached = false;
        return undefined as T;
      }

      if (method === 'PUT' && path === '/lol-perks/v1/currentpage') {
        return undefined as T;
      }

      throw new Error(`Unexpected LCU call: ${method} ${path}`);
    },
  });

  const setup = buildChampionRuneAndItemSetup(
    {
      championName: 'Viego',
      role: 'JUNGLE',
      enemyHasHighHeal: true,
      enemyHeavyCc: true,
      enemyHeavyAp: false,
      enemyHeavyAd: true,
    },
    patchService,
  );

  const res = await lcu.applyRunePage(setup.runePage);
  assert.equal(res.ok, true);
  assert.ok(calls.includes('DELETE /lol-perks/v1/pages/102'), 'Should reuse editable page 102, never preset page 50');
  assert.ok(calls.includes('PUT /lol-perks/v1/currentpage'));
});

test('LcuConnectorService.mapSession infers JUNGLE from Smite and detects hovered champion from actions', () => {
  const patchService = new PatchSyncService();
  const lcu = new LcuConnectorService(patchService);

  const vChamp = patchService.getChampionTags('Viego');
  assert.equal(vChamp.name, 'Viego');

  const mapped = lcu.mapSession({
    localPlayerCellId: 2,
    myTeam: [
      { cellId: 2, championId: 0, assignedPosition: '', spell1Id: 4, spell2Id: 11 }, // Smite = 11, empty role
    ],
    actions: [
      [{ actorCellId: 2, championId: 1000, type: 'pick', completed: false, isInProgress: true }], // 1000 = Viego in fallback
    ],
    timer: { phase: 'BAN_PICK' },
  });

  assert.equal(mapped.localAssignedPosition, 'JUNGLE');
  assert.equal(mapped.localChampionName, 'Viego');
  assert.equal(mapped.localChampionLocked, false);
});

test('buildChampionRuneAndItemSetup generates distinct patch-valid rune trees per champion archetype', () => {
  const patchService = new PatchSyncService();

  const ahri = buildChampionRuneAndItemSetup(
    { championName: 'Ahri', role: 'MIDDLE', enemyHasHighHeal: false, enemyHeavyCc: false, enemyHeavyAp: false, enemyHeavyAd: false },
    patchService,
  );
  const lulu = buildChampionRuneAndItemSetup(
    { championName: 'Lulu', role: 'UTILITY', enemyHasHighHeal: false, enemyHeavyCc: false, enemyHeavyAp: false, enemyHeavyAd: false },
    patchService,
  );
  const thresh = buildChampionRuneAndItemSetup(
    { championName: 'Thresh', role: 'UTILITY', enemyHasHighHeal: false, enemyHeavyCc: true, enemyHeavyAp: false, enemyHeavyAd: false },
    patchService,
  );
  const khazix = buildChampionRuneAndItemSetup(
    { championName: "Kha'Zix", role: 'JUNGLE', enemyHasHighHeal: false, enemyHeavyCc: false, enemyHeavyAp: false, enemyHeavyAd: false },
    patchService,
  );

  assert.equal(ahri.runePage.primaryStyleId, 8200); // Sorcery (Comet)
  assert.equal(lulu.runePage.selectedPerkIds[0], 8214); // Summon Aery
  assert.equal(thresh.runePage.selectedPerkIds[0], 8439); // Aftershock
  assert.equal(khazix.runePage.primaryStyleId, 8100); // Domination
});

test('computeState does not enter an infinite microtask loop when OP.GG build resolves from cache under autopilot', async () => {
  const patchService = new PatchSyncService();
  patchService.syncPatch = async () => ({ version: patchService.getPatchVersion(), source: 'fallback' });

  const aiOrchestrator = new AiOrchestratorService(patchService, {
    geminiApiKey: '',
    ollamaUrl: '',
  });

  const lcuConnector = new LcuConnectorService(patchService);
  lcuConnector.start = () => {};
  lcuConnector.stop = () => {};

  const liveMonitor = new LiveClientMonitorService();
  liveMonitor.start = () => {};
  liveMonitor.stop = () => {};

  const opggService = new OpggMetaService();
  opggService.loadCachedLaneMeta = async () => false;
  opggService.syncLaneMeta = async () => false;

  const loadedKeys = new Set<string>();
  const callCounts = new Map<string, number>();
  const fakeBuild = (championName: string, role: OpggChampionBuild['role']): OpggChampionBuild => ({
    championName,
    role,
    source: 'opgg',
    fetchedAt: new Date().toISOString(),
    starterIds: [1101],
    bootsId: 3047,
    coreItemIds: [6672, 6676, 6673],
    fourthItemIds: [3053],
    fifthItemIds: [3026],
    runePage: null,
    skillOrder: ['Q', 'E', 'W', 'Q', 'Q', 'R'],
    summonerSpellIds: [4, 11],
    weakCounters: [],
  });

  opggService.hasChampionBuild = (championName, role) =>
    loadedKeys.has(`${championName.toLowerCase()}_${role}`);
  opggService.getChampionBuild = (championName, role) => {
    const key = `${championName.toLowerCase()}_${role}`;
    if (loadedKeys.has(key)) return fakeBuild(championName, role);
    void opggService.ensureChampionBuildLoaded(championName, role);
    return null;
  };
  opggService.ensureChampionBuildLoaded = async (championName, role) => {
    const key = `${championName.toLowerCase()}_${role}`;
    callCounts.set(key, (callCounts.get(key) ?? 0) + 1);
    if (loadedKeys.has(key)) return fakeBuild(championName, role);
    loadedKeys.add(key);
    return fakeBuild(championName, role);
  };

  const server = createCopilotServer({
    patchService,
    aiOrchestrator,
    lcuConnector,
    liveMonitor,
    opggService,
    decisionLogger: new DecisionAuditLogger({ persistToDisk: false }),
    port: 0,
  });

  const port = await server.start(true);
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const demo1 = await fetch(`${baseUrl}/api/demo/jungle_midgame`, { method: 'POST' });
    assert.equal(demo1.status, 200);
    await new Promise((r) => setTimeout(r, 100));

    const demo2 = await fetch(`${baseUrl}/api/demo/champ_select_demo`, { method: 'POST' });
    assert.equal(demo2.status, 200);
    await new Promise((r) => setTimeout(r, 100));

    for (const [key, count] of callCounts.entries()) {
      assert.ok(count <= 1, `Expected at most 1 OP.GG build fetch for ${key}, got ${count}`);
    }
    const statusRes = await fetch(`${baseUrl}/api/status`);
    assert.equal(statusRes.status, 200);
  } finally {
    await server.stop();
  }
});

test('POST /api/settings/role overrides champ select role, carries into live game, and resets on demo off', async () => {
  const patchService = new PatchSyncService();
  const aiOrchestrator = new AiOrchestratorService(patchService, {
    geminiApiKey: '',
    ollamaUrl: '',
  });
  const server = createCopilotServer({
    patchService,
    aiOrchestrator,
    decisionLogger: new DecisionAuditLogger({ persistToDisk: false }),
    port: 0,
  });

  const port = await server.start(false);
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const csDemo = await fetch(`${baseUrl}/api/demo/champ_select_demo`, { method: 'POST' });
    assert.equal(csDemo.status, 200);

    const roleRes = await fetch(`${baseUrl}/api/settings/role`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role: 'TOP' }),
    });
    assert.equal(roleRes.status, 200);
    const roleData = (await roleRes.json()) as {
      ok: boolean;
      role: string;
      state: {
        manualRoleOverride: string;
        champSelect: { localAssignedPosition: string };
        draftRecommendation: { suggestedChampions: Array<{ name: string }> };
      };
    };
    assert.equal(roleData.ok, true);
    assert.equal(roleData.state.manualRoleOverride, 'TOP');
    assert.equal(roleData.state.champSelect.localAssignedPosition, 'TOP');
    assert.ok(roleData.state.draftRecommendation.suggestedChampions.length >= 4);

    // Carry role override into a live game snapshot
    const liveDemo = getDemoScenario('jungle_midgame').liveData;
    assert.ok(liveDemo);
    server.liveMonitor.setMockState(liveDemo);
    server.lcuConnector.setMockChampSelect(null);
    const carriedState = server.computeState();
    assert.equal(carriedState.manualRoleOverride, 'TOP');
    assert.equal(carriedState.mathSnapshot?.myRole, 'TOP');

    // Reset on demo off
    const offRes = await fetch(`${baseUrl}/api/demo/off`, { method: 'POST' });
    assert.equal(offRes.status, 200);
    const offData = (await offRes.json()) as { state: { manualRoleOverride: string } };
    assert.equal(offData.state.manualRoleOverride, 'AUTO');
  } finally {
    await server.stop();
  }
});

test('Server inherits LCU role into IN_GAME on Auto and re-syncs shop item set when OP.GG build resolves', async () => {
  const patchService = new PatchSyncService();
  patchService.syncPatch = async () => ({ version: patchService.getPatchVersion(), source: 'fallback' });

  const aiOrchestrator = new AiOrchestratorService(patchService, {
    geminiApiKey: '',
    ollamaUrl: '',
  });

  const lcuConnector = new LcuConnectorService(patchService, { forceConnected: true });
  lcuConnector.start = () => {};
  lcuConnector.stop = () => {};
  lcuConnector.applyRunePage = async (payload) => ({ ok: true, message: `Runas ${payload.name}` });
  const itemSetCalls: Array<{ title: string; mainIds: string[] }> = [];
  lcuConnector.applyItemSet = async (_champId, title, blocks) => {
    itemSetCalls.push({ title, mainIds: (blocks[1]?.items ?? []).map((i) => i.id) });
    return { ok: true, message: `Tienda ${title}` };
  };
  lcuConnector.applySummonerSpells = async () => ({ ok: true, message: 'OK' });

  const liveMonitor = new LiveClientMonitorService();
  liveMonitor.start = () => {};
  liveMonitor.stop = () => {};

  const opggService = new OpggMetaService();
  opggService.loadCachedLaneMeta = async () => false;
  opggService.syncLaneMeta = async () => false;
  let loaded = false;
  let resolveOpgg!: (b: OpggChampionBuild) => void;
  const opggPromise = new Promise<OpggChampionBuild>((r) => {
    resolveOpgg = r;
  });
  opggService.hasChampionBuild = () => loaded;
  opggService.getChampionBuild = (championName, role) =>
    loaded
      ? {
          championName,
          role,
          source: 'opgg',
          fetchedAt: new Date().toISOString(),
          starterIds: [1054, 2003],
          bootsId: 3111,
          coreItemIds: [3071, 6333, 3065],
          fourthItemIds: [3075],
          fifthItemIds: [3742],
          runePage: {
            primaryStyleId: 8000,
            subStyleId: 8400,
            selectedPerkIds: [8010, 9111, 9104, 8299, 8473, 8451, 5008, 5008, 5001],
          },
          skillOrder: ['Q', 'W', 'E'],
          summonerSpellIds: [4, 12],
          weakCounters: [],
        }
      : null;
  opggService.ensureChampionBuildLoaded = async () => opggPromise;

  const server = createCopilotServer({
    patchService,
    aiOrchestrator,
    lcuConnector,
    liveMonitor,
    opggService,
    decisionLogger: new DecisionAuditLogger({ persistToDisk: false }),
    port: 0,
  });

  await server.start(true);
  try {
    // 1. Champ Select assigns TOP (even while manualRoleOverride === 'AUTO')
    const baseCs = getDemoScenario('champ_select_demo').champSelect!;
    lcuConnector.setMockChampSelect({
      ...baseCs,
      localAssignedPosition: 'TOP',
      localChampionId: 19,
      localChampionName: 'Warwick',
      myTeam: baseCs.myTeam.map((s) =>
        s.isLocalPlayer ? { ...s, assignedPosition: 'TOP', championId: 19, championName: 'Warwick' } : s,
      ),
    });

    await new Promise((r) => setTimeout(r, 950));
    const countBeforeOpgg = itemSetCalls.length;
    assert.ok(countBeforeOpgg >= 1, 'Expected initial auto item set apply in Champ Select');

    // 2. OP.GG build finishes loading -> setupSig MUST change and re-sync LCU item set!
    loaded = true;
    resolveOpgg(opggService.getChampionBuild('Warwick', 'TOP')!);
    await new Promise((r) => setTimeout(r, 1050));
    assert.ok(
      itemSetCalls.length > countBeforeOpgg,
      `Expected LCU item set re-sync after OP.GG loaded (before=${countBeforeOpgg}, after=${itemSetCalls.length})`,
    );

    // 3. Transition to live game with empty position & no spells -> MUST inherit TOP from LCU!
    const liveBase = getDemoScenario('top_earlygame').liveData!;
    lcuConnector.setMockChampSelect(null);
    liveMonitor.setMockState({
      ...liveBase,
      allPlayers: [
        {
          ...liveBase.allPlayers[0],
          championName: 'Warwick',
          position: '',
          items: [],
          summonerSpells: undefined,
        },
      ],
    });
    const inGameState = server.computeState();
    assert.equal(inGameState.mathSnapshot?.myRole, 'TOP', 'Must inherit TOP from LCU when live position is empty');
  } finally {
    await server.stop();
  }
});

test('POST /api/profile/pool/toggle, /api/lcu/preselect-setup (Riot-safe), and /api/lcu/hover (opt-in, completed: false)', async () => {
  const patchService = new PatchSyncService();
  patchService.syncPatch = async () => ({ version: patchService.getPatchVersion(), source: 'fallback' });

  const calls: Array<{ path: string; method?: string; body?: unknown }> = [];
  const lcuConnector = new LcuConnectorService(patchService, {
    forceConnected: true,
    customRequester: async <T>(p: string, method?: string, body?: unknown): Promise<T> => {
      calls.push({ path: p, method, body });
      if (p === '/lol-champ-select/v1/session') {
        return {
          localPlayerCellId: 1,
          actions: [[{ id: 42, actorCellId: 1, type: 'pick', championId: 0, completed: false, isInProgress: true }]],
          myTeam: [{ cellId: 1, championId: 0, assignedPosition: 'TOP', spell1Id: 4, spell2Id: 12 }],
          theirTeam: [],
        } as T;
      }
      if (p === '/lol-perks/v1/pages') return [] as T;
      if (p === '/lol-summoner/v1/current-summoner') return { summonerId: 123, puuid: 'p1' } as T;
      if (p.startsWith('/lol-item-sets/v1/item-sets/')) return { accountId: 123, itemSets: [] } as T;
      return { id: 99 } as T;
    },
  });
  lcuConnector.start = () => {};
  lcuConnector.stop = () => {};

  const server = createCopilotServer({
    patchService,
    lcuConnector,
    decisionLogger: new DecisionAuditLogger({ persistToDisk: false }),
    aiOrchestrator: new AiOrchestratorService(patchService, { geminiApiKey: '', ollamaUrl: '' }),
    port: 0,
  });

  const port = await server.start(false);
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    // 1. Toggle champion in pool
    const toggleRes = await fetch(`${baseUrl}/api/profile/pool/toggle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role: 'TOP', championName: 'Ornn' }),
    });
    assert.equal(toggleRes.status, 200);
    const toggleData = (await toggleRes.json()) as { ok: boolean; customRoles: string[] };
    assert.equal(toggleData.ok, true);
    assert.ok(toggleData.customRoles.includes('TOP'));

    // 2. Riot-safe preselect-setup must NOT touch /session/actions
    calls.length = 0;
    const preRes = await fetch(`${baseUrl}/api/lcu/preselect-setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ championName: 'Garen', role: 'TOP' }),
    });
    assert.equal(preRes.status, 200);
    const preData = (await preRes.json()) as { ok: boolean };
    assert.equal(preData.ok, true);
    assert.equal(calls.some((c) => c.path.includes('/session/actions')), false, 'preselect-setup must NEVER call /session/actions');

    // 3. Hover endpoint blocked (403) while allowManualLcuHover is false (default)
    await fetch(`${baseUrl}/api/settings/autopilot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ allowManualLcuHover: false }),
    });
    const blockedRes = await fetch(`${baseUrl}/api/lcu/hover`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ championName: 'Garen' }),
    });
    assert.equal(blockedRes.status, 403);

    // 4. When explicitly enabled, hover sends completed: false (NEVER auto-locks!)
    await fetch(`${baseUrl}/api/settings/autopilot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ allowManualLcuHover: true }),
    });
    calls.length = 0;
    const hoverRes = await fetch(`${baseUrl}/api/lcu/hover`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ championName: 'Garen' }),
    });
    assert.equal(hoverRes.status, 200);
    const actionPatch = calls.find((c) => c.path === '/lol-champ-select/v1/session/actions/42' && c.method === 'PATCH');
    assert.ok(actionPatch, 'Expected PATCH to local pick action');
    assert.equal((actionPatch.body as { completed?: boolean }).completed, false, 'Hover must ALWAYS set completed: false');
  } finally {
    await server.stop();
  }
});

test('LcuConnectorService.hoverChampionInChampSelect hovers during PLANNING / pre-turn (isInProgress: false, id: 0) and ignores ban actions', async () => {
  const patchService = new PatchSyncService();
  const patchedCalls: Array<{ path: string; method?: string; body?: unknown }> = [];

  const lcu = new LcuConnectorService(patchService, {
    forceConnected: true,
    customRequester: async <T>(p: string, method?: string, body?: unknown): Promise<T> => {
      patchedCalls.push({ path: p, method, body });
      if (p === '/lol-champ-select/v1/session') {
        return {
          localPlayerCellId: 0,
          actions: [
            [{ id: 7, actorCellId: 0, type: 'ban', championId: 0, completed: false, isInProgress: true }],
            [{ id: 0, actorCellId: 0, type: 'pick', championId: 39, completed: false, isInProgress: false }],
          ],
          myTeam: [{ cellId: 0, championId: 0, championPickIntent: 39, assignedPosition: 'TOP', spell1Id: 4, spell2Id: 12 }],
          theirTeam: [],
          timer: { phase: 'PLANNING' },
        } as T;
      }
      return undefined as T;
    },
  });

  const res = await lcu.hoverChampionInChampSelect(516);
  assert.equal(res.ok, true, 'Hover must succeed during PLANNING / non-inProgress pick action (including id: 0)');
  const pickPatch = patchedCalls.find((c) => c.path === '/lol-champ-select/v1/session/actions/0' && c.method === 'PATCH');
  assert.ok(pickPatch, 'Must PATCH pick action id 0, never skip id 0 or non-inProgress pick');
  assert.equal((pickPatch.body as { championId?: number; completed?: boolean }).championId, 516);
  assert.equal((pickPatch.body as { completed?: boolean }).completed, false);
  assert.equal(
    patchedCalls.some((c) => c.path === '/lol-champ-select/v1/session/actions/7'),
    false,
    'Must NEVER touch ban action id 7',
  );
  assert.equal(
    patchedCalls.some((c) => c.path.includes('/my-selection')),
    false,
    'Must NOT call /my-selection with fake selectedChampionId',
  );
});

test('DecisionAuditLogger deduplicates snapshots, persists to temp dir, and REST /api/logs/* expose decisions', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rift-spotter-logs-'));
  const patchService = new PatchSyncService();
  patchService.syncPatch = async () => ({ version: patchService.getPatchVersion(), source: 'fallback' });
  const decisionLogger = new DecisionAuditLogger({ logsDir: tmpDir, persistToDisk: true });
  const server = createCopilotServer({
    patchService,
    decisionLogger,
    aiOrchestrator: new AiOrchestratorService(patchService, { geminiApiKey: '', ollamaUrl: '' }),
    port: 0,
  });

  const port = await server.start(false);
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    // Trigger live demo snapshot twice — logger must deduplicate identical build/stance signatures
    await fetch(`${baseUrl}/api/demo/jungle_midgame`, { method: 'POST' });
    await fetch(`${baseUrl}/api/demo/jungle_midgame`, { method: 'POST' });
    await decisionLogger.flush();

    const listRes = await fetch(`${baseUrl}/api/logs/matches`);
    assert.equal(listRes.status, 200);
    const listData = (await listRes.json()) as { ok: boolean; matches: Array<{ matchId: string; championName: string; decisionCount: number }> };
    assert.equal(listData.ok, true);
    assert.ok(listData.matches.length >= 1, 'Expected at least 1 recorded match log');
    const firstId = listData.matches[0].matchId;

    const decRes = await fetch(`${baseUrl}/api/logs/decisions?matchId=${encodeURIComponent(firstId)}`);
    assert.equal(decRes.status, 200);
    const decData = (await decRes.json()) as { ok: boolean; decisions: Array<{ event: string }> };
    assert.equal(decData.ok, true);
    const buildMutations = decData.decisions.filter((d) => d.event === 'BUILD_MUTATION');
    assert.equal(buildMutations.length, 1, 'Identical consecutive snapshots must deduplicate BUILD_MUTATION to 1 entry');
    assert.ok(decData.decisions.some((d) => d.event === 'MATCH_START'));
  } finally {
    await server.stop();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
