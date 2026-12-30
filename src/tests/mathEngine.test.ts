import assert from 'node:assert/strict';
import test from 'node:test';
import { deduplicateExclusiveItemList, hasMutualExclusivityConflict } from '../engine/itemExclusivity.js';
import {
  analyzeChampionPool,
  analyzeDraftComposition,
  buildDeterministicFallbackAdvice,
  buildEffectiveChampionPool,
  buildGameMathSnapshot,
  buildHomeDashboard,
  computeBuildRoute,
  computeCandidateItems,
  computeDynamicTacticalEvents,
  computeLanePowerDeltas,
  computeMetaOpScore,
  computeThreatAnalysis,
  inferEnemyDraftLaneRival,
  isPlayerFullBuild,
  resolveTeamRoles,
} from '../engine/mathEngine.js';
import {
  buildChampionRuneAndItemSetup,
  classifyLaneOpponentArchetype,
  getOrderedChampionBuildPlan,
  recommendSupportQuestEvolution,
} from '../engine/runeAndBuildBuilder.js';
import { buildSkillOrderPlan } from '../engine/skillOrderBuilder.js';
import { getDemoScenario } from '../services/mockScenarios.js';
import {
  OpggMetaService,
  parseOpggConstructorText,
  pickBestVariantByWinrate,
  type OpggChampionBuild,
} from '../services/opggMetaService.js';
import { PatchSyncService } from '../services/patchSync.js';
import { PlayerStatsSyncService } from '../services/playerStatsSync.js';
import type { DecisionNote, LiveGameData, LiveTrackerContext, Role } from '../types/lol.js';

const patchService = new PatchSyncService();

test('jungle_midgame: Vladimir 5/1 elevates AP threat and triggers needsAntiHeal', () => {
  const { liveData } = getDemoScenario('jungle_midgame');
  assert.ok(liveData);

  const threat = computeThreatAnalysis(liveData, patchService);
  assert.equal(threat.needsAntiHeal, true);
  assert.ok(threat.apThreatPct >= 30, `Expected significant AP threat, got ${threat.apThreatPct}`);
  const topNames = threat.topEnemyThreats.map((t) => t.championName);
  assert.ok(topNames.includes('Vladimir') || topNames.includes('Darius'));
});

test('jungle_midgame: Darius +2 levels activates DANGER_1V2 in TOP and warns against ganking TOP', () => {
  const { liveData } = getDemoScenario('jungle_midgame');
  assert.ok(liveData);

  const lanes = computeLanePowerDeltas(liveData, patchService);
  const topLane = lanes.find((l) => l.role === 'TOP');
  assert.ok(topLane);
  assert.equal(topLane.status, 'DANGER_1V2');

  const snapshot = buildGameMathSnapshot(liveData, patchService);
  const advice = buildDeterministicFallbackAdvice(snapshot, 'macro');
  const combinedText = `${advice.headline} ${advice.spokenSummary} ${advice.options.map((o) => `${o.title} ${o.rationale}`).join(' ')}`;
  assert.match(combinedText, /TOP|Darius|doble kill|evita/i);
});

test('computeCandidateItems returns only valid purchasable items in active patch', () => {
  const { liveData } = getDemoScenario('jungle_midgame');
  assert.ok(liveData);

  const threat = computeThreatAnalysis(liveData, patchService);
  const candidates = computeCandidateItems(liveData, patchService, 'JUNGLE', threat);
  assert.ok(candidates.length > 0);
  for (const item of candidates) {
    assert.equal(patchService.isValidItemId(item.itemId), true, `Item ${item.itemId} should be valid in active patch`);
  }
});

test('buildDeterministicFallbackAdvice works across all 5 roles', () => {
  const { liveData } = getDemoScenario('support_midgame');
  assert.ok(liveData);
  const baseSnapshot = buildGameMathSnapshot(liveData, patchService);

  const roles: Role[] = ['TOP', 'JUNGLE', 'MIDDLE', 'BOTTOM', 'UTILITY'];
  for (const role of roles) {
    const snapshot = { ...baseSnapshot, myRole: role };
    const macro = buildDeterministicFallbackAdvice(snapshot, 'macro');
    const build = buildDeterministicFallbackAdvice(snapshot, 'build');
    const obj = buildDeterministicFallbackAdvice(snapshot, 'objective');

    assert.equal(macro.role, role);
    assert.ok(macro.headline.length > 3);
    assert.ok(macro.spokenSummary.length > 5);
    assert.ok(macro.options.length >= 1);
    assert.ok(build.options.length >= 1);
    assert.ok(obj.options.length >= 1);
  }
});

test('analyzeDraftComposition flags full-AD / no-tank team in champ_select_demo', () => {
  const { champSelect } = getDemoScenario('champ_select_demo');
  assert.ok(champSelect);

  const rec = analyzeDraftComposition(champSelect, patchService);
  assert.equal(rec.teamDamageBalance.tankCount, 0);
  assert.ok(rec.alerts.some((a) => /AD|Frontline|Tanque/i.test(a)));
  assert.ok(rec.suggestedChampions.length > 0);
  assert.ok(rec.recommendedRunePage.selectedPerkIds.length === 9);
  assert.ok(rec.recommendedItemSet.blocks.length >= 4);
});

test('Urgot TOP and Sion JUNGLE never receive Support items and get starters (500g) & cheap components (400g)', () => {
  const supportOnly = new Set([3865, 3190, 3109, 3107, 3050, 3222, 4643]);

  // 1. Urgot Level 1 with 500g in Practice Tool (0 enemies)
  const urgotStart: LiveGameData = {
    activePlayer: {
      currentGold: 500,
      level: 1,
      summonerName: 'FornitoGonzalezS',
      championStats: {
        abilityPower: 0, armor: 36, attackDamage: 63, attackSpeed: 0.62,
        currentHealth: 655, maxHealth: 655, magicResist: 32, moveSpeed: 330, resourceMax: 340, resourceValue: 340,
      },
    },
    allPlayers: [
      {
        championName: 'Urgot', isBot: false, isDead: false, items: [], level: 1, position: '',
        rawChampionName: 'Urgot', respawnTimer: 0, summonerName: 'FornitoGonzalezS', team: 'ORDER', skinID: 0,
        scores: { assists: 0, creepScore: 0, deaths: 0, kills: 0, wardScore: 0 },
      },
    ],
    events: { Events: [] },
    gameData: { gameMode: 'PRACTICETOOL', gameTime: 30, mapName: 'Map11', mapNumber: 11 },
  };

  const snapStart = buildGameMathSnapshot(urgotStart, patchService);
  assert.equal(snapStart.myRole, 'TOP');
  assert.equal(snapStart.threatAnalysis.adThreatPct, 50);
  assert.equal(snapStart.threatAnalysis.apThreatPct, 50);
  assert.ok(snapStart.buildRoute.length >= 5, 'Should expose full step-by-step build route');
  assert.ok(snapStart.candidateItems.some((c) => c.itemId === 1054 && c.canAffordNow), 'Should recommend Doran Shield at 500g');
  for (const c of snapStart.candidateItems) {
    assert.equal(supportOnly.has(c.itemId), false, `Urgot TOP must never get support item ${c.name}`);
  }

  // 2. Urgot early back at 4:00 with 400g (already bought Doran Shield) -> must suggest cheap 300g-400g components!
  const urgotEarlyBack: LiveGameData = {
    ...urgotStart,
    activePlayer: { ...urgotStart.activePlayer, currentGold: 400, level: 4 },
    allPlayers: [
      {
        ...urgotStart.allPlayers[0],
        level: 4,
        items: [
          {
            canUse: false, consumable: false, count: 1, displayName: 'Escudo de Doran',
            itemID: 1054, price: 450, rawDescription: '', rawDisplayName: '', slot: 0,
          },
        ],
      },
    ],
    gameData: { ...urgotStart.gameData, gameTime: 240 },
  };

  const snapBack = buildGameMathSnapshot(urgotEarlyBack, patchService);
  const affordableCheap = snapBack.candidateItems.filter((c) => c.canAffordNow && c.remainingCost <= 400);
  assert.ok(affordableCheap.length >= 2, 'Should suggest affordable 300g-400g components (Ruby Crystal / Long Sword / Boots)');
  for (const c of snapBack.candidateItems) {
    assert.equal(supportOnly.has(c.itemId), false, `Urgot TOP must never get support item ${c.name}`);
  }
});

test('analyzeDraftComposition integrates player mastery/WR with non-repetitive % categories', () => {
  const { champSelect } = getDemoScenario('champ_select_demo');
  assert.ok(champSelect);

  const topCs = {
    ...champSelect,
    localAssignedPosition: 'TOP' as const,
    localChampionId: 0,
    localChampionName: 'Sin elegir',
    myTeam: [
      { cellId: 0, championId: 0, championName: 'Sin elegir', assignedPosition: 'TOP' as const, spell1Id: 4, spell2Id: 12, isLocalPlayer: true },
      { cellId: 1, championId: 234, championName: 'Viego', assignedPosition: 'JUNGLE' as const, spell1Id: 4, spell2Id: 11, isLocalPlayer: false },
      { cellId: 2, championId: 238, championName: 'Zed', assignedPosition: 'MIDDLE' as const, spell1Id: 4, spell2Id: 14, isLocalPlayer: false },
      { cellId: 3, championId: 222, championName: 'Jinx', assignedPosition: 'BOTTOM' as const, spell1Id: 4, spell2Id: 21, isLocalPlayer: false },
      { cellId: 4, championId: 16, championName: 'Soraka', assignedPosition: 'UTILITY' as const, spell1Id: 4, spell2Id: 3, isLocalPlayer: false },
    ],
  };

  // Mock PlayerStatsSyncService with FornitoGonzalezS-like pool (Maokai high mastery, Pantheon mastery, Yasuo risky in Top)
  const playerStats = new PlayerStatsSyncService(patchService);
  Object.assign(playerStats, {
    snapshot: {
      summonerName: 'FornitoGonzalezS',
      puuid: 'test-puuid',
      syncedAt: new Date().toISOString(),
      champions: {
        maokai: { championId: 57, championName: 'Maokai', masteryLevel: 19, masteryPoints: 221442, recentGames: 3, recentWins: 2, recentWinratePct: 67, avgKda: '4/2/12' },
        warwick: { championId: 19, championName: 'Warwick', masteryLevel: 13, masteryPoints: 126968, recentGames: 2, recentWins: 1, recentWinratePct: 50, avgKda: '6/4/5' },
        yasuo: { championId: 157, championName: 'Yasuo', masteryLevel: 10, masteryPoints: 83213, recentGames: 4, recentWins: 1, recentWinratePct: 25, avgKda: '3/7/3' },
      },
    },
  });

  const rec = analyzeDraftComposition(topCs, patchService, playerStats);
  const names = rec.suggestedChampions.map((s) => s.name);
  // Expanded suggestions (7 main picks + 1 optional warning) with zero duplicates!
  assert.ok(rec.suggestedChampions.length >= 6, `Expected at least 6 draft suggestions, got ${rec.suggestedChampions.length}`);
  assert.equal(new Set(names).size, names.length);
  assert.ok(rec.suggestedChampions.some((s) => s.category === 'PERSONAL_BEST' && s.name === 'Maokai'));
  assert.ok(rec.suggestedChampions.some((s) => s.category === 'META_BEST'));
  assert.ok(rec.suggestedChampions.some((s) => s.category === 'POOL_WARNING' && s.name === 'Yasuo'));
  for (const s of rec.suggestedChampions) {
    assert.ok(s.metaWinratePct > 45 && s.metaWinratePct < 60);
    assert.ok(s.fitScorePct >= 38 && s.fitScorePct <= 99);
    assert.ok(s.iconUrl.startsWith('https://'), `Expected champion iconUrl for ${s.name}`);
    assert.ok(s.categoryLabel.length > 0);
    assert.ok(s.tier.length > 0);
    assert.ok(s.tags.length >= 1, `Expected visual tags for ${s.name}`);
    assert.ok(s.shortWhy.length > 5);
  }
});

test('buildSkillOrderPlan generates accurate 1-18 path and detects unspent live skill points (Urgot & Ekko)', () => {
  // Urgot Level 1 with 0 points spent (like Practice Tool spawn!)
  const urgotLvl1 = buildSkillOrderPlan('Urgot', 'TOP', 1, {
    Q: { abilityLevel: 0, displayName: 'Carga Corrosiva' },
    W: { abilityLevel: 0, displayName: 'Purga' },
    E: { abilityLevel: 0, displayName: 'Desdén' },
    R: { abilityLevel: 0, displayName: 'Miedo Más Allá de la Muerte' },
  });

  assert.equal(urgotLvl1.unspentPoints, 1);
  assert.equal(urgotLvl1.recommendNowKey, 'E');
  assert.match(urgotLvl1.recommendNowText, /SUBE AHORA.*\[E\].*Desdén/);
  assert.equal(urgotLvl1.levels1to18.length, 18);
  // R at 6, 11, 16
  assert.equal(urgotLvl1.levels1to18[5].key, 'R');
  assert.equal(urgotLvl1.levels1to18[10].key, 'R');
  assert.equal(urgotLvl1.levels1to18[15].key, 'R');
  // Urgot maxes W by level 9 (5 points in W within first 9 levels)
  const wPointsBy9 = urgotLvl1.levels1to18.slice(0, 9).filter((s) => s.key === 'W').length;
  assert.equal(wPointsBy9, 5);

  // Role-specific start: Ekko Jungle starts W, Ekko Mid starts Q
  const ekkoJg = buildSkillOrderPlan('Ekko', 'JUNGLE', 0);
  const ekkoMid = buildSkillOrderPlan('Ekko', 'MIDDLE', 0);
  assert.equal(ekkoJg.start1to3[0], 'W');
  assert.equal(ekkoMid.start1to3[0], 'Q');
});

test('buildSkillOrderPlan auto-corrects remaining 1-18 path when player levels wrong ability', () => {
  // Urgot ideal start is E -> W -> Q. Player leveled Q at lvl 1 by mistake and now has a point at lvl 2!
  const urgotMistake = buildSkillOrderPlan(
    'Urgot',
    'TOP',
    2,
    {
      Q: { abilityLevel: 1, displayName: 'Carga Corrosiva' },
      W: { abilityLevel: 0, displayName: 'Purga' },
      E: { abilityLevel: 0, displayName: 'Desdén' },
      R: { abilityLevel: 0, displayName: 'Miedo de Ultratumba' },
    },
    undefined,
    ['Q'],
  );

  assert.equal(urgotMistake.adaptedFromMistake, true);
  assert.equal(urgotMistake.unspentPoints, 1);
  assert.equal(urgotMistake.recommendNowKey, 'E');
  assert.match(urgotMistake.recommendNowText, /CORRIGE AHORA.*\[E\]/);
  assert.equal(urgotMistake.levels1to18[0].status, 'MISTAKE_DONE');
  assert.equal(urgotMistake.levels1to18[1].status, 'UPGRADE_NOW');
  assert.equal(urgotMistake.levels1to18[1].key, 'E');
  assert.equal(urgotMistake.levels1to18.length, 18);
  // Still finishes with valid max totals: Q=5, W=5, E=5, R=3
  const counts = { Q: 0, W: 0, E: 0, R: 0 };
  for (const s of urgotMistake.levels1to18) counts[s.key] += 1;
  assert.deepEqual(counts, { Q: 5, W: 5, E: 5, R: 3 });
});

test('GameMathSnapshot computes towerState, earlyMidLateBuild, dangerAlerts, and visual tacticalPlan for Jungla & Top', () => {
  // Jungla scenario (Viego)
  const jgScenario = getDemoScenario('jungle_midgame');
  assert.ok(jgScenario.liveData);
  const jgSnap = buildGameMathSnapshot(jgScenario.liveData, patchService);

  assert.equal(jgSnap.towerState.byLane.TOP.allyT1Alive, false);
  assert.equal(jgSnap.towerState.allyTowersStanding, 10);
  assert.ok(jgSnap.earlyMidLateBuild.early.length === 2);
  assert.ok(jgSnap.earlyMidLateBuild.mid.length === 2);
  assert.ok(jgSnap.earlyMidLateBuild.late.length >= 1);
  assert.ok(jgSnap.dangerAlerts.length >= 1);
  assert.match(jgSnap.dangerAlerts[0].title, /DARIUS/i);
  assert.equal(jgSnap.tacticalPlan.visualRouteType, 'camps');
  assert.ok((jgSnap.tacticalPlan.camps?.length ?? 0) === 5);
  assert.ok(jgSnap.tacticalPlan.flowSteps.length === 3);
  assert.ok(jgSnap.tacticalPlan.voiceCue.length > 10);

  // Top scenario (Urgot)
  const topScenario = getDemoScenario('top_earlygame');
  assert.ok(topScenario.liveData);
  const topSnap = buildGameMathSnapshot(topScenario.liveData, patchService);
  assert.equal(topSnap.myRole, 'TOP');
  assert.equal(topSnap.tacticalPlan.visualRouteType, 'combos');
  assert.ok((topSnap.tacticalPlan.combos?.length ?? 0) >= 2);
  assert.equal(topSnap.skillPlan.adaptedFromMistake, true);
  assert.equal(topSnap.skillPlan.recommendNowKey, 'E');
  assert.ok(topSnap.tacticalPlan.voiceCue.length > 10);
});

test('buildHomeDashboard ranks user best champions and cross-references metaTierList across all 5 roles', () => {
  const playerStats = new PlayerStatsSyncService(patchService);
  Object.assign(playerStats, {
    snapshot: {
      summonerName: 'FornitoGonzalezS',
      puuid: 'test-puuid',
      syncedAt: new Date().toISOString(),
      champions: {
        maokai: { championId: 57, championName: 'Maokai', masteryLevel: 19, masteryPoints: 221442, recentGames: 4, recentWins: 3, recentWinratePct: 75, avgKda: '3.2/2.1/11.0' },
        warwick: { championId: 19, championName: 'Warwick', masteryLevel: 13, masteryPoints: 126968, recentGames: 3, recentWins: 2, recentWinratePct: 67, avgKda: '7.0/3.5/6.0' },
        leesin: { championId: 64, championName: 'Lee Sin', masteryLevel: 5, masteryPoints: 26000, recentGames: 4, recentWins: 1, recentWinratePct: 25, avgKda: '3.0/6.0/4.0' },
      },
    },
  });

  const home = buildHomeDashboard(patchService, playerStats);
  assert.equal(home.summonerName, 'FornitoGonzalezS');
  assert.equal(home.totalTrackedChampions, 3);
  assert.ok(home.myBestChampions.length === 3);

  const maokaiCard = home.myBestChampions.find((c) => c.name === 'Maokai');
  const leeCard = home.myBestChampions.find((c) => c.name === 'Lee Sin');
  assert.ok(maokaiCard);
  assert.ok(maokaiCard.iconUrl.startsWith('https://'));
  assert.equal(maokaiCard.verdictTone, 'climb');
  assert.ok(leeCard);
  assert.equal(leeCard.verdictTone, 'warn');

  for (const r of ['TOP', 'JUNGLE', 'MIDDLE', 'BOTTOM', 'UTILITY'] as const) {
    assert.ok(home.metaTierList[r].length > 0, `Expected meta tier entries for ${r}`);
  }
  const wwMeta = home.metaTierList.JUNGLE.find((c) => c.name === 'Warwick');
  assert.ok(wwMeta);
  assert.equal(wwMeta.youPlay, true);
  assert.equal(wwMeta.masteryLevel, 13);
});

test('Dynamic Jungle route adapts to cleared camps, manual direction flip, post-purchase guard, and recent kills', () => {
  const jgBase = getDemoScenario('jungle_midgame').liveData;
  assert.ok(jgBase);

  // 1. After clearing 2 camps (+8 CS from csAtLastBase=84 -> 92 CS), first 2 camps DONE and 3rd NEXT
  const snapCleared = buildGameMathSnapshot(jgBase, patchService, {
    csAtLastBase: 84,
    manualJungleDirection: 'TOP_TO_BOT',
  });
  assert.equal(snapCleared.tacticalPlan.campsClearedInCycle, 2);
  assert.equal(snapCleared.tacticalPlan.camps?.[0].status, 'DONE');
  assert.equal(snapCleared.tacticalPlan.camps?.[1].status, 'DONE');
  assert.equal(snapCleared.tacticalPlan.camps?.[2].status, 'NEXT');

  // 2. Manual direction flip (BOT_TO_TOP): Blue team (ORDER) starts at Rocas, Red team (CHAOS) starts at Sapo
  const snapFlippedBlue = buildGameMathSnapshot(jgBase, patchService, {
    csAtLastBase: 92,
    manualJungleDirection: 'BOT_TO_TOP',
  });
  assert.equal(snapFlippedBlue.tacticalPlan.jungleDirection, 'BOT_TO_TOP');
  assert.equal(snapFlippedBlue.tacticalPlan.jungleRouteAdapted, true);
  assert.equal(snapFlippedBlue.tacticalPlan.camps?.[0].name, 'Rocas');
  assert.equal(snapFlippedBlue.tacticalPlan.campsEnd?.label, 'TOP');

  const jgRedTeam = {
    ...jgBase,
    allPlayers: jgBase.allPlayers.map((p) =>
      p.team === 'ORDER' ? { ...p, team: 'CHAOS' as const } : { ...p, team: 'ORDER' as const },
    ),
  };
  const snapFlippedRed = buildGameMathSnapshot(jgRedTeam, patchService, {
    csAtLastBase: 92,
    manualJungleDirection: 'BOT_TO_TOP',
  });
  assert.equal(snapFlippedRed.tacticalPlan.camps?.[0].name, 'Sapo');
  assert.equal(snapFlippedRed.tacticalPlan.campsEnd?.label, 'TOP');

  // 2b. Objective rotation: when Dragon was just killed at 8:00 (Larvas window), AUTO rotates BOT_TO_TOP
  const jgDragonDownLarvas = {
    ...jgBase,
    gameData: { ...jgBase.gameData, gameTime: 480 },
    events: {
      Events: [
        { EventID: 50, EventName: 'DragonKill', EventTime: 450, KillerName: 'TuJugador', DragonType: 'Cloud' },
      ],
    },
  };
  const snapObjRot = buildGameMathSnapshot(jgDragonDownLarvas, patchService, {
    csAtLastBase: 92,
    manualJungleDirection: 'AUTO',
  });
  assert.equal(snapObjRot.tacticalPlan.jungleDirection, 'BOT_TO_TOP');
  assert.equal(snapObjRot.tacticalPlan.jungleRouteAdapted, true);
  assert.match(snapObjRot.tacticalPlan.visualRouteTitle, /LARVAS/i);

  // 3. Recent shop purchase suppresses shouldBackNow for 40s even if gold >= 1100
  const snapPostBuy = buildGameMathSnapshot(jgBase, patchService, {
    csAtLastBase: 92,
    lastPurchaseGameTimeSec: jgBase.gameData.gameTime - 10,
  });
  assert.equal(snapPostBuy.tacticalPlan.shouldBackNow, false);

  // 4. Recent personal kill (< 45s ago) adapts Jungle plan to post-fight macro
  const jgWithFight = {
    ...jgBase,
    events: {
      Events: [
        ...jgBase.events.Events,
        {
          EventID: 99,
          EventName: 'ChampionKill',
          EventTime: jgBase.gameData.gameTime - 12,
          KillerName: 'TuJugador',
          VictimName: 'Lee Sin',
        },
      ],
    },
  };
  const snapFight = buildGameMathSnapshot(jgWithFight, patchService, { csAtLastBase: 92 });
  assert.equal(snapFight.tacticalPlan.jungleRouteAdapted, true);
  assert.match(snapFight.tacticalPlan.voiceCue, /Buena pelea/i);
});

test('GankRiskAssessment detects HIGH risk during first clear for laners, LOW when jungler dead or opposite side, and hides for JUNGLE', () => {
  // 1. JUNGLE should have applicable=false
  const jgData = getDemoScenario('jungle_midgame').liveData;
  assert.ok(jgData);
  const jgSnap = buildGameMathSnapshot(jgData, patchService);
  assert.equal(jgSnap.gankRisk?.applicable, false);

  // 2. TOP (Urgot at 3:15 = 195s with enemy Lee Sin alive & Darius CC & Urgot no mobility) -> HIGH risk!
  const topData = getDemoScenario('top_earlygame').liveData;
  assert.ok(topData);
  const topDanger = {
    ...topData,
    gameData: { ...topData.gameData, gameTime: 195 },
  };
  const topSnapHigh = buildGameMathSnapshot(topDanger, patchService);
  assert.equal(topSnapHigh.gankRisk?.applicable, true);
  assert.equal(topSnapHigh.gankRisk?.level, 'HIGH');
  assert.ok((topSnapHigh.gankRisk?.scorePct ?? 0) >= 68);
  assert.ok((topSnapHigh.gankRisk?.reasons.length ?? 0) >= 2);
  assert.ok(Boolean(topSnapHigh.gankRisk?.voiceWarning));

  // 3. TOP when enemy Jungler is DEAD -> LOW risk!
  const topDeadJgl = {
    ...topDanger,
    allPlayers: topDanger.allPlayers.map((p) =>
      p.championName === 'Lee Sin' ? { ...p, isDead: true, respawnTimer: 18 } : p,
    ),
  };
  const topSnapLowDead = buildGameMathSnapshot(topDeadJgl, patchService);
  assert.equal(topSnapLowDead.gankRisk?.level, 'LOW');
  assert.ok((topSnapLowDead.gankRisk?.scorePct ?? 100) <= 40);
  assert.equal(topSnapLowDead.gankRisk?.enemyJunglerDead, true);

  // 4. TOP when enemy Jungler just took DragonKill 10s ago -> reduced risk (not HIGH)
  const topOppSide = {
    ...topData,
    gameData: { ...topData.gameData, gameTime: 310 },
    events: {
      Events: [
        { EventID: 55, EventName: 'DragonKill', EventTime: 300, KillerName: 'EnemyJgl', DragonType: 'Infernal' },
      ],
    },
  };
  const topSnapOpp = buildGameMathSnapshot(topOppSide, patchService);
  assert.ok((topSnapOpp.gankRisk?.scorePct ?? 100) < (topSnapHigh.gankRisk?.scorePct ?? 0));
  assert.equal(topSnapOpp.gankRisk?.level, 'LOW');
});

test('Item mutual exclusivity strictly blocks Black Cleaver + Lord Dominik/Mortal/Last Whisper and Sterak + Maw/Hexdrinker', () => {
  // 1. Direct group checks
  assert.equal(hasMutualExclusivityConflict(3036, [3071], patchService), true); // LDR vs Black Cleaver
  assert.equal(hasMutualExclusivityConflict(3033, [3071], patchService), true); // Mortal Reminder vs Black Cleaver
  assert.equal(hasMutualExclusivityConflict(6694, [3071], patchService), true); // Serylda vs Black Cleaver
  assert.equal(hasMutualExclusivityConflict(3035, [3071], patchService), true); // Last Whisper vs Black Cleaver
  assert.equal(hasMutualExclusivityConflict(3156, [3053], patchService), true); // Maw vs Sterak
  assert.equal(hasMutualExclusivityConflict(3155, [3053], patchService), true); // Hexdrinker vs Sterak
  // Allowed upgrade: Hexdrinker (3155) -> Maw (3156)
  assert.equal(hasMutualExclusivityConflict(3156, [3155], patchService), false);

  // 2. End-to-end live snapshot: Urgot already owning Black Cleaver (3071) & Sterak (3053)
  const topBase = getDemoScenario('top_earlygame').liveData;
  assert.ok(topBase);
  const urgotLoaded = {
    ...topBase,
    gameData: { ...topBase.gameData, gameTime: 1200 },
    allPlayers: topBase.allPlayers.map((p) =>
      p.championName === 'Urgot'
        ? {
            ...p,
            items: [
              { canUse: false, consumable: false, count: 1, displayName: 'Cuchilla Oscura', itemID: 3071, price: 3000, rawDescription: '', rawDisplayName: '', slot: 0 },
              { canUse: false, consumable: false, count: 1, displayName: 'Guantelete de Sterak', itemID: 3053, price: 3200, rawDescription: '', rawDisplayName: '', slot: 1 },
            ],
          }
        : p,
    ),
  };
  const snap = buildGameMathSnapshot(urgotLoaded, patchService);
  const forbidden = new Set([3036, 3033, 6694, 3302, 3035, 3156, 6673, 3155]);
  for (const c of snap.candidateItems) {
    assert.equal(forbidden.has(c.itemId), false, `Must NOT suggest conflicting item ${c.name} (${c.itemId})`);
  }
  const allPlanned = [
    ...snap.earlyMidLateBuild.early,
    ...snap.earlyMidLateBuild.mid,
    ...snap.earlyMidLateBuild.late,
  ];
  for (const st of allPlanned) {
    assert.equal(forbidden.has(st.itemId), false, `Build route must NOT include conflicting item ${st.name} (${st.itemId})`);
  }
});

test('Post-back Jungle route switches to 3-camp half-clear and post-T1 danger alert warns about roam/accompaniment', () => {
  const jgBase = getDemoScenario('jungle_midgame').liveData;
  assert.ok(jgBase);

  // 1. Post-back (backCount=1) at 11:00 with T1 Top down -> 3-camp half-clear, NOT full 5-camp start!
  const jgPostBack = {
    ...jgBase,
    gameData: { ...jgBase.gameData, gameTime: 660 },
    allPlayers: jgBase.allPlayers.map((p) =>
      p.championName === 'Darius' ? p : p,
    ),
  };
  const snapBack = buildGameMathSnapshot(jgPostBack, patchService, {
    csAtLastBase: 92,
    backCount: 1,
    manualJungleDirection: 'AUTO',
  });
  assert.equal(snapBack.tacticalPlan.camps?.length, 3, 'Post-back route should be a 3-camp half-clear');
  assert.equal(snapBack.tacticalPlan.jungleRouteAdapted, true);
  assert.match(snapBack.tacticalPlan.visualRouteTitle, /BACK #1/i);
  assert.match(snapBack.tacticalPlan.voiceCue, /Tras tu back/i);

  // 2. Post-T1 fallen / post-14m danger alert should warn "más peligroso" / "acompañado" instead of "NO gankees TOP"
  const snapOpen = buildGameMathSnapshot(jgBase, patchService);
  assert.ok(snapOpen.dangerAlerts.length >= 1);
  assert.match(snapOpen.dangerAlerts[0].subtitle, /más peligroso|acompañado/i);
  assert.doesNotMatch(snapOpen.dangerAlerts[0].subtitle, /NO gankees TOP/i);
});

test('parseOpggConstructorText accurately parses OP.GG live response payloads including apostrophes and arrays', () => {
  const sample = `class LolListLaneMetaChampions: data
class Data: positions
class Positions: jungle
class Jungle: champion,play,win_rate,pick_rate,ban_rate,tier,rank
LolListLaneMetaChampions(Data(Positions([Jungle("Cho'Gath",39159,0.51,0.04,0.07,1,5),Jungle("Nunu y Willump",22000,0.53,0.02,0.01,0,1)])))`;
  const parsed = parseOpggConstructorText(sample);
  assert.ok(parsed.root);
  assert.equal(parsed.root.__ctor, 'LolListLaneMetaChampions');
  assert.deepEqual(parsed.schemas.Jungle, ['champion', 'play', 'win_rate', 'pick_rate', 'ban_rate', 'tier', 'rank']);
});

test('parseOpggConstructorText terminates cleanly on malformed unexpected characters without hanging', () => {
  const malformed = `LolGetChampionAnalysis({bad: 'val'}, [1, :, 2, $])`;
  const parsed = parseOpggConstructorText(malformed);
  assert.ok(parsed.root);
  assert.equal(parsed.root.__ctor, 'LolGetChampionAnalysis');
});

test('Level-1 Spanish Maestro Yi with Smite is detected as JUNGLE and never suggested Doran Blade', () => {
  const base = getDemoScenario('top_earlygame').liveData;
  assert.ok(base);
  const yiLive: LiveGameData = {
    ...base,
    gameData: { ...base.gameData, gameTime: 18 },
    activePlayer: {
      ...base.activePlayer,
      currentGold: 500,
      level: 1,
      summonerName: 'TestJg',
      riotIdGameName: 'TestJg',
    },
    allPlayers: base.allPlayers.map((p, idx) =>
      idx === 0
        ? {
            ...p,
            championName: 'Maestro Yi',
            rawChampionName: 'game_character_displayname_MasterYi',
            position: '',
            items: [],
            level: 1,
            summonerName: 'TestJg',
            riotIdGameName: 'TestJg',
            summonerSpells: {
              summonerSpellOne: { displayName: 'Destello', rawDisplayName: 'GeneratedTip_SummonerSpell_SummonerFlash_DisplayName' },
              summonerSpellTwo: { displayName: 'Aplastar', rawDisplayName: 'GeneratedTip_SummonerSpell_SummonerSmite_DisplayName' },
            },
          }
        : p,
    ),
  };

  const snap = buildGameMathSnapshot(yiLive, patchService);
  assert.equal(snap.myRole, 'JUNGLE');
  const junglePets = new Set([1101, 1102, 1103]);
  const forbiddenStarters = new Set([1054, 1055, 1056, 3865]);
  assert.ok(
    snap.candidateItems.some((c) => junglePets.has(c.itemId)),
    `Expected a jungle pet (1101/1102/1103) in candidateItems, got: ${snap.candidateItems.map((c) => `${c.name}(${c.itemId})`).join(', ')}`,
  );
  for (const c of snap.candidateItems) {
    assert.equal(forbiddenStarters.has(c.itemId), false, `Must NOT suggest lane/support starter ${c.name} (${c.itemId}) for JUNGLE`);
  }

  // Strict invariant: even if OP.GG build erroneously passes Doran's Blade (1055), JUNGLE must get a Jungle Pet
  const plan = getOrderedChampionBuildPlan(
    {
      championName: 'Maestro Yi',
      role: 'JUNGLE',
      enemyHasHighHeal: false,
      enemyHeavyCc: false,
      enemyHeavyAp: false,
      enemyHeavyAd: false,
      opggBuild: {
        championName: 'Maestro Yi',
        role: 'JUNGLE',
        source: 'opgg',
        fetchedAt: new Date().toISOString(),
        starterIds: [1055, 2003],
        bootsId: 3006,
        coreItemIds: [6672, 6676, 3036],
        fourthItemIds: [6333],
        fifthItemIds: [3026],
        runePage: null,
        skillOrder: ['Q', 'E', 'W'],
        summonerSpellIds: [4, 11],
        weakCounters: [],
      },
    },
    patchService,
  );
  assert.ok(junglePets.has(plan.starterIds[0]), `Expected jungle pet starter, got ${plan.starterIds[0]}`);
});

test('manualRoleOverride synchronizes myRole, gankRisk lane label, and laneDeltas matchup to MIDDLE', () => {
  const base = getDemoScenario('top_earlygame').liveData;
  assert.ok(base);
  const earlyMid = {
    ...base,
    gameData: { ...base.gameData, gameTime: 195 },
  };
  const snap = buildGameMathSnapshot(earlyMid, patchService, {
    manualRoleOverride: 'MIDDLE',
  });
  assert.equal(snap.myRole, 'MIDDLE');
  assert.equal(snap.gankRisk?.applicable, true);
  if (snap.gankRisk?.voiceWarning) {
    assert.match(snap.gankRisk.voiceWarning, /MID/i);
    assert.doesNotMatch(snap.gankRisk.voiceWarning, /TOP/i);
  }
  const midRow = snap.laneDeltas.find((d) => d.role === 'MIDDLE');
  assert.ok(midRow, 'Expected MIDDLE row in laneDeltas');
  assert.equal(midRow.allyChampion, snap.myChampion);
  const topRow = snap.laneDeltas.find((d) => d.role === 'TOP');
  assert.ok(!topRow || topRow.allyChampion !== snap.myChampion, 'Local player must not be duplicated in TOP row');
});

test('Anti-Shield (Serpent Fang 6695) is filtered out vs 0-shield teams and kept vs heavy shields', () => {
  const base = getDemoScenario('top_earlygame').liveData;
  assert.ok(base);
  const testPatch = new PatchSyncService();
  const origIsValid = testPatch.isValidItemId.bind(testPatch);
  const origGetItem = testPatch.getItemById.bind(testPatch);
  const extraItems: Record<number, { id: number; name: string; goldTotal: number }> = {
    6692: { id: 6692, name: 'Eclipse', goldTotal: 2900 },
    6695: { id: 6695, name: 'Colmillo de Serpiente', goldTotal: 2500 },
    3814: { id: 3814, name: 'Filo de la Noche', goldTotal: 3000 },
  };
  testPatch.isValidItemId = (id) => Boolean(extraItems[id]) || origIsValid(id);
  testPatch.getItemById = (id) =>
    extraItems[id]
      ? {
          id: extraItems[id].id,
          name: extraItems[id].name,
          plaintext: extraItems[id].name,
          description: extraItems[id].name,
          goldTotal: extraItems[id].goldTotal,
          goldBase: extraItems[id].goldTotal,
          purchasable: true,
          tags: ['Damage', 'ArmorPenetration'],
          stats: { FlatPhysicalDamageMod: 55 },
          from: [],
          into: [],
          isBoots: false,
          isAntiHeal: false,
          isArmor: false,
          isMagicResist: false,
          isArmorPen: false,
          isMagicPen: false,
          isSupportItem: false,
          iconUrl: '',
        }
      : origGetItem(id);

  const panthOpgg = {
    championName: 'Pantheon',
    role: 'TOP' as Role,
    source: 'opgg' as const,
    fetchedAt: new Date().toISOString(),
    starterIds: [1055, 2003],
    bootsId: 3047,
    coreItemIds: [6692, 3071, 6333],
    fourthItemIds: [6333, 6695, 3814],
    fifthItemIds: [3026, 6333, 3156],
    runePage: null,
    skillOrder: ['Q', 'W', 'E'] as Array<'Q' | 'W' | 'E' | 'R'>,
    summonerSpellIds: [4, 14] as [number, number],
    weakCounters: [],
  };

  // 1. No-shield enemy team -> 6695 MUST be excluded from route
  const noShieldGame: LiveGameData = {
    ...base,
    gameData: { ...base.gameData, gameTime: 900 },
    allPlayers: base.allPlayers.map((p) => {
      if (p.championName === 'Urgot') return { ...p, championName: 'Pantheon' };
      if (p.team === 'CHAOS') return { ...p, championName: 'Darius', items: [] };
      return p;
    }),
  };
  const threatNoShield = computeThreatAnalysis(noShieldGame, testPatch);
  assert.equal(threatNoShield.needsAntiShield, false);
  const routeNoShield = computeBuildRoute(noShieldGame, testPatch, 'TOP', threatNoShield, panthOpgg);
  assert.equal(routeNoShield.some((s) => s.itemId === 6695), false, 'Serpent Fang should NOT be recommended vs 0 shields');

  // 2. Heavy-shield enemy team (Sett + Lulu) -> 6695 IS kept and tagged ANTI-ESCUDOS
  let chaosSeen = 0;
  const shieldGame: LiveGameData = {
    ...noShieldGame,
    allPlayers: noShieldGame.allPlayers.map((p) => {
      if (p.team !== 'CHAOS') return p;
      const idx = chaosSeen++;
      if (idx === 0) return { ...p, championName: 'Sett', items: [] };
      if (idx === 1) return { ...p, championName: 'Lulu', items: [] };
      return { ...p, championName: 'Darius', items: [] };
    }),
  };
  const threatShield = computeThreatAnalysis(shieldGame, testPatch);
  assert.equal(threatShield.needsAntiShield, true);
  const routeShield = computeBuildRoute(shieldGame, testPatch, 'TOP', threatShield, panthOpgg);
  const fangStep = routeShield.find((s) => s.itemId === 6695);
  assert.ok(fangStep, 'Serpent Fang should be kept when enemy has Sett + Lulu');
  assert.match(fangStep.dynamicTag ?? '', /ANTI-ESCUDOS/i);
});

test('Early-game buy suggestions prioritize 1st core components over Sorbechizos (3155), and playstyleStance adapts dynamically', () => {
  const base = getDemoScenario('top_earlygame').liveData;
  assert.ok(base);

  // 1. Early game (3:47 = 227s, 82g, 0 completed items, enemy AP slightly ahead) -> no premature 3155 over 1st core!
  const earlyGame: LiveGameData = {
    ...base,
    gameData: { ...base.gameData, gameTime: 227 },
    activePlayer: { ...base.activePlayer, currentGold: 82, level: 3 },
  };
  const snapEarly = buildGameMathSnapshot(earlyGame, patchService);
  const hexIdx = snapEarly.candidateItems.findIndex((c) => c.itemId === 3155);
  assert.equal(hexIdx, -1, 'Should NOT suggest premature Hexdrinker (3155) at min 3:47 without fed AP or 1st core');

  // High gank risk early game -> PASSIVE playstyle stance
  assert.equal(snapEarly.tacticalPlan.playstyleStance?.mode, 'PASSIVE');

  // 2. Ahead in lane (+4 kills) with enemy Jungler DEAD -> AGGRESSIVE playstyle stance
  const winningGame: LiveGameData = {
    ...base,
    gameData: { ...base.gameData, gameTime: 480 },
    allPlayers: base.allPlayers.map((p) => {
      if (p.championName === 'Urgot') {
        return { ...p, level: 8, scores: { ...p.scores, kills: 4, deaths: 0, assists: 1 } };
      }
      if (p.championName === 'Lee Sin') {
        return { ...p, isDead: true, respawnTimer: 25 };
      }
      if (p.championName === 'Darius') {
        return { ...p, level: 6, scores: { ...p.scores, kills: 0, deaths: 3 } };
      }
      return p;
    }),
  };
  const snapWinning = buildGameMathSnapshot(winningGame, patchService);
  assert.equal(snapWinning.tacticalPlan.playstyleStance?.mode, 'AGGRESSIVE');
});

test('GankRiskAssessment tracks Ally Jungler gank window (READY near Top, BUSY_OTHER_SIDE, DEAD, DANGER_1V2)', () => {
  const base = getDemoScenario('top_earlygame').liveData;
  assert.ok(base);

  // 1. Ally Jungler (Viego) kills/assists on Top side (HordeKill) -> READY & nearMySide
  const allyTopGame: LiveGameData = {
    ...base,
    gameData: { ...base.gameData, gameTime: 400 },
    events: {
      Events: [
        { EventID: 1, EventName: 'HordeKill', EventTime: 385, KillerName: 'AllyJgl' },
      ],
    },
  };
  const snapReady = buildGameMathSnapshot(allyTopGame, patchService);
  assert.equal(snapReady.gankRisk?.allyJungler?.championName, 'Viego');
  assert.equal(snapReady.gankRisk?.allyJungler?.status, 'READY');
  assert.equal(snapReady.gankRisk?.allyJungler?.nearMySide, true);

  // 2. Ally Jungler seen on opposite side (Bot kill) -> BUSY_OTHER_SIDE
  const allyBotGame: LiveGameData = {
    ...base,
    gameData: { ...base.gameData, gameTime: 400 },
    events: {
      Events: [
        { EventID: 2, EventName: 'ChampionKill', EventTime: 385, KillerName: 'AllyJgl', VictimName: 'EnemyAdc' },
      ],
    },
  };
  const snapBusy = buildGameMathSnapshot(allyBotGame, patchService);
  assert.equal(snapBusy.gankRisk?.allyJungler?.status, 'BUSY_OTHER_SIDE');

  // 3. Ally Jungler DEAD -> DEAD with respawnSec > 0
  const allyDeadGame: LiveGameData = {
    ...base,
    allPlayers: base.allPlayers.map((p) =>
      p.championName === 'Viego' ? { ...p, isDead: true, respawnTimer: 22 } : p,
    ),
  };
  const snapDead = buildGameMathSnapshot(allyDeadGame, patchService);
  assert.equal(snapDead.gankRisk?.allyJungler?.status, 'DEAD');
  assert.equal(snapDead.gankRisk?.allyJungler?.respawnSec, 22);

  // 4. Local lane is DANGER_1V2 (Darius +2 levels) -> DANGER_1V2
  const dangerLaneGame: LiveGameData = {
    ...base,
    allPlayers: base.allPlayers.map((p) =>
      p.championName === 'Darius'
        ? { ...p, level: 6, scores: { ...p.scores, kills: 4, deaths: 0 } }
        : p,
    ),
  };
  const snapDanger = buildGameMathSnapshot(dangerLaneGame, patchService);
  assert.equal(snapDanger.gankRisk?.allyJungler?.status, 'DANGER_1V2');
});

test('Spellblade exclusivity blocks Trinity + Essence Reaver, Season 2026 allows multi-Tear, and Crit TOP swaps LDR -> Mortal Reminder', () => {
  // 1. Spellblade ("Brillo"): Trinity (3078) + Essence Reaver (3508) strictly conflict, while Sheen (3057) upgrades cleanly
  assert.equal(hasMutualExclusivityConflict(3508, [3078], patchService), true);
  assert.equal(hasMutualExclusivityConflict(3078, [3508], patchService), true);
  assert.equal(hasMutualExclusivityConflict(3078, [3057], patchService), false);
  assert.equal(hasMutualExclusivityConflict(3508, [3057], patchService), false);

  // 2. Season 2026 Multi-Tear rule: full build plans allow 2 Tear upgrades, and stacked Muramana (3042) allows buying another Tear
  assert.deepEqual(deduplicateExclusiveItemList([3004, 3003], [], patchService), [3004, 3003]);
  assert.equal(hasMutualExclusivityConflict(3003, [3042], patchService), false);
  assert.equal(hasMutualExclusivityConflict(3070, [3042], patchService), false);
  // Holding unstacked Manamune (3004) blocks simultaneously buying unstacked Archangel's (3003) in live shop
  assert.equal(hasMutualExclusivityConflict(3003, [3004], patchService), true);
  // Upgrading owned Tear (3070) into Manamune (3004) is allowed
  assert.equal(hasMutualExclusivityConflict(3004, [3070], patchService), false);

  // 3. Gangplank TOP with Trinity (3078) + Executioner's (3123) vs high-healing enemies:
  //    - drops Essence Reaver (3508) due to Spellblade conflict
  //    - swaps Lord Dominik (3036) in-place to Mortal Reminder (3033) instead of asking for both!
  const base = getDemoScenario('top_earlygame').liveData;
  assert.ok(base);
  const testPatch = new PatchSyncService();
  const origIsValid = testPatch.isValidItemId.bind(testPatch);
  const origGetItem = testPatch.getItemById.bind(testPatch);
  const extraItems: Record<number, { name: string; gold: number; isAntiHeal?: boolean; isArmorPen?: boolean; from?: string[] }> = {
    3078: { name: 'Fuerza de la Trinidad', gold: 3333, from: ['3057'] },
    3508: { name: 'Saqueador de Esencias', gold: 2900, from: ['3057'] },
    3033: { name: 'Recordatorio Mortal', gold: 3300, isAntiHeal: true, isArmorPen: true, from: ['3123', '3035'] },
    6699: { name: 'Espada Cicloespada Voltaica', gold: 3000 },
  };
  testPatch.isValidItemId = (id) => Boolean(extraItems[id]) || origIsValid(id);
  testPatch.getItemById = (id) =>
    extraItems[id]
      ? {
          id,
          name: extraItems[id].name,
          plaintext: extraItems[id].name,
          description: extraItems[id].name,
          goldTotal: extraItems[id].gold,
          goldBase: extraItems[id].gold,
          purchasable: true,
          tags: ['Damage', 'CriticalStrike'],
          stats: { FlatPhysicalDamageMod: 45 },
          from: extraItems[id].from ?? [],
          into: [],
          isBoots: false,
          isAntiHeal: Boolean(extraItems[id].isAntiHeal),
          isArmor: false,
          isMagicResist: false,
          isArmorPen: Boolean(extraItems[id].isArmorPen),
          isMagicPen: false,
          isSupportItem: false,
          iconUrl: '',
        }
      : origGetItem(id);

  const gpOpgg = {
    championName: 'Gangplank',
    role: 'TOP' as Role,
    source: 'opgg' as const,
    fetchedAt: new Date().toISOString(),
    starterIds: [1055, 2003],
    bootsId: 3047,
    coreItemIds: [3508, 6676, 3031],
    fourthItemIds: [3031, 3036, 6673],
    fifthItemIds: [6699, 3026],
    runePage: null,
    skillOrder: ['Q', 'E', 'W'] as Array<'Q' | 'W' | 'E' | 'R'>,
    summonerSpellIds: [4, 14] as [number, number],
    weakCounters: [],
  };

  const gpLive: LiveGameData = {
    ...base,
    gameData: { ...base.gameData, gameTime: 960 },
    allPlayers: base.allPlayers.map((p) => {
      if (p.championName === 'Urgot') {
        return {
          ...p,
          championName: 'Gangplank',
          items: [
            { canUse: false, consumable: false, count: 1, displayName: 'Fuerza de la Trinidad', itemID: 3078, price: 3333, rawDescription: '', rawDisplayName: '', slot: 0 },
            { canUse: false, consumable: false, count: 1, displayName: 'El Llamado del Verdugo', itemID: 3123, price: 800, rawDescription: '', rawDisplayName: '', slot: 1 },
          ],
        };
      }
      if (p.championName === 'Vladimir') {
        return { ...p, scores: { ...p.scores, kills: 6, deaths: 1 } };
      }
      return p;
    }),
  };

  const threat = computeThreatAnalysis(gpLive, testPatch);
  assert.equal(threat.needsAntiHeal, true);
  const route = computeBuildRoute(gpLive, testPatch, 'TOP', threat, gpOpgg);
  const routeIds = route.map((s) => s.itemId);
  assert.ok(routeIds.includes(3078), 'Owned Trinity Force (3078) must be preserved');
  assert.equal(routeIds.includes(3508), false, 'Essence Reaver (3508) must be dropped when Trinity (3078) is owned');
  assert.ok(routeIds.includes(3033), 'Mortal Reminder (3033) must be in route for Crit Gangplank with Executioner/AntiHeal');
  assert.equal(routeIds.includes(3036), false, 'Lord Dominik (3036) must NOT coexist with Mortal Reminder (3033)');
});

test('Live enemy build mutation detects Full-AP Malphite & Hybrid Volibear and generates reactive alternatives', () => {
  const base = getDemoScenario('top_earlygame').liveData;
  assert.ok(base);
  const testPatch = new PatchSyncService();
  const origIsValid = testPatch.isValidItemId.bind(testPatch);
  const origGetItem = testPatch.getItemById.bind(testPatch);
  const origGetTags = testPatch.getChampionTags.bind(testPatch);
  testPatch.isValidItemId = (id) => id === 3089 || origIsValid(id);
  testPatch.getItemById = (id) =>
    id === 3089
      ? {
          id: 3089,
          name: 'Sombrero Mortífero de Rabadon',
          plaintext: 'Sombrero Mortífero de Rabadon',
          description: 'Sombrero Mortífero de Rabadon',
          goldTotal: 3600,
          goldBase: 1100,
          purchasable: true,
          tags: ['SpellDamage'],
          stats: { FlatMagicDamageMod: 130 },
          from: [],
          into: [],
          isBoots: false,
          isAntiHeal: false,
          isArmor: false,
          isMagicResist: false,
          isArmorPen: false,
          isMagicPen: false,
          isSupportItem: false,
          iconUrl: '',
        }
      : origGetItem(id);
  testPatch.getChampionTags = (name) =>
    name.toLowerCase() === 'volibear'
      ? {
          championKey: 'volibear',
          name: 'Volibear',
          damageProfile: 'TANK',
          hasHardCC: true,
          hasMobility: false,
          highHealing: true,
          isTank: true,
          scaling: 'MID',
          roles: ['TOP', 'JUNGLE'],
        }
      : origGetTags(name);

  const mutatedGame: LiveGameData = {
    ...base,
    gameData: { ...base.gameData, gameTime: 1020 },
    allPlayers: base.allPlayers.map((p) => {
      if (p.championName === 'Darius') {
        // Malphite (normally TANK) builds Full AP (Rabadon 3089, 0 armor items)
        return {
          ...p,
          championName: 'Malphite',
          items: [
            { canUse: false, consumable: false, count: 1, displayName: 'Sombrero Mortífero de Rabadon', itemID: 3089, price: 3600, rawDescription: '', rawDisplayName: '', slot: 0 },
          ],
        };
      }
      if (p.championName === 'Lee Sin') {
        // Volibear (normally TANK) builds Hybrid (AP 3089 + AD 3071)
        return {
          ...p,
          championName: 'Volibear',
          items: [
            { canUse: false, consumable: false, count: 1, displayName: 'Sombrero Mortífero de Rabadon', itemID: 3089, price: 3600, rawDescription: '', rawDisplayName: '', slot: 0 },
            { canUse: false, consumable: false, count: 1, displayName: 'Cuchilla Oscura', itemID: 3071, price: 3000, rawDescription: '', rawDisplayName: '', slot: 1 },
          ],
        };
      }
      return p;
    }),
  };

  const snap = buildGameMathSnapshot(mutatedGame, testPatch);
  const malph = snap.threatAnalysis.enemies.find((e) => e.championName === 'Malphite');
  const voli = snap.threatAnalysis.enemies.find((e) => e.championName === 'Volibear');
  assert.ok(malph);
  assert.equal(malph.damageProfile, 'AP');
  assert.equal(malph.isTank, false);
  assert.equal(malph.isOffMetaBuild, true);

  assert.ok(voli);
  assert.equal(voli.damageProfile, 'HYBRID');
  assert.equal(voli.isOffMetaBuild, true);

  assert.ok((snap.threatAnalysis.offMetaAlerts ?? []).some((a) => /Malphite va AP/i.test(a)));
  assert.ok((snap.threatAnalysis.offMetaAlerts ?? []).some((a) => /Volibear va Híbrido/i.test(a)));
  assert.ok((snap.buildAlternatives ?? []).length >= 1, 'Expected dynamic build alternatives');
  assert.ok(
    (snap.buildAlternatives ?? []).some((a) => /MALPHITE|VOLIBEAR/i.test(a.badge)),
    `Expected reactive counter alternative vs mutated Malphite/Volibear, got: ${(snap.buildAlternatives ?? []).map((a) => a.badge).join(', ')}`,
  );
});

test('resolveTeamRoles resolves 5v5 flex picks without Smite as non-JUNGLE, tracks true enemy Jungler, and prevents self-gank target', () => {
  const base = getDemoScenario('top_earlygame').liveData;
  assert.ok(base);

  const mkSpell = (displayName: string, rawDisplayName: string) => ({ displayName, rawDisplayName });

  // 1. Warwick TOP without Smite (with Teleport) + ally Lee Sin with Smite + enemy Talon with Smite + enemy Warwick TOP without Smite
  const flexGame: LiveGameData = {
    ...base,
    gameData: { ...base.gameData, gameTime: 300 },
    allPlayers: [
      {
        ...base.allPlayers[0],
        championName: 'Warwick',
        position: '',
        items: [],
        summonerName: 'TuJugador',
        riotIdGameName: 'TuJugador',
        summonerSpells: {
          summonerSpellOne: mkSpell('Destello', 'SummonerFlash'),
          summonerSpellTwo: mkSpell('Teleportación', 'SummonerTeleport'),
        },
        team: 'ORDER',
      },
      {
        ...base.allPlayers[1],
        championName: 'Lee Sin',
        position: '',
        items: [],
        summonerName: 'AllyJgl',
        riotIdGameName: 'AllyJgl',
        summonerSpells: {
          summonerSpellOne: mkSpell('Destello', 'SummonerFlash'),
          summonerSpellTwo: mkSpell('Aplastar', 'SummonerSmite'),
        },
        team: 'ORDER',
      },
      {
        ...base.allPlayers[2],
        championName: 'Brand',
        position: '',
        items: [],
        summonerName: 'AllyMid',
        riotIdGameName: 'AllyMid',
        summonerSpells: {
          summonerSpellOne: mkSpell('Destello', 'SummonerFlash'),
          summonerSpellTwo: mkSpell('Prender', 'SummonerDot'),
        },
        team: 'ORDER',
      },
      {
        ...base.allPlayers[3],
        championName: 'Jinx',
        position: '',
        items: [],
        summonerName: 'AllyAdc',
        riotIdGameName: 'AllyAdc',
        summonerSpells: {
          summonerSpellOne: mkSpell('Destello', 'SummonerFlash'),
          summonerSpellTwo: mkSpell('Barrera', 'SummonerBarrier'),
        },
        team: 'ORDER',
      },
      {
        ...base.allPlayers[4],
        championName: 'Thresh',
        position: '',
        items: [{ canUse: false, consumable: false, count: 1, displayName: 'Mapamundi', itemID: 3865, price: 400, rawDescription: '', rawDisplayName: '', slot: 0 }],
        summonerName: 'AllySup',
        riotIdGameName: 'AllySup',
        summonerSpells: {
          summonerSpellOne: mkSpell('Destello', 'SummonerFlash'),
          summonerSpellTwo: mkSpell('Extenuación', 'SummonerExhaust'),
        },
        team: 'ORDER',
      },
      {
        ...base.allPlayers[5],
        championName: 'Warwick',
        position: '',
        items: [],
        summonerName: 'EnemyTop',
        riotIdGameName: 'EnemyTop',
        summonerSpells: {
          summonerSpellOne: mkSpell('Destello', 'SummonerFlash'),
          summonerSpellTwo: mkSpell('Teleportación', 'SummonerTeleport'),
        },
        team: 'CHAOS',
      },
      {
        ...base.allPlayers[6],
        championName: 'Talon',
        position: '',
        items: [],
        summonerName: 'EnemyJgl',
        riotIdGameName: 'EnemyJgl',
        summonerSpells: {
          summonerSpellOne: mkSpell('Destello', 'SummonerFlash'),
          summonerSpellTwo: mkSpell('Aplastar', 'SummonerSmite'),
        },
        team: 'CHAOS',
      },
      {
        ...base.allPlayers[7],
        championName: 'Ahri',
        position: '',
        items: [],
        summonerName: 'EnemyMid',
        riotIdGameName: 'EnemyMid',
        team: 'CHAOS',
      },
      {
        ...base.allPlayers[8],
        championName: 'Caitlyn',
        position: '',
        items: [],
        summonerName: 'EnemyAdc',
        riotIdGameName: 'EnemyAdc',
        team: 'CHAOS',
      },
      {
        ...base.allPlayers[9],
        championName: 'Lux',
        position: '',
        items: [{ canUse: false, consumable: false, count: 1, displayName: 'Mapamundi', itemID: 3865, price: 400, rawDescription: '', rawDisplayName: '', slot: 0 }],
        summonerName: 'EnemySup',
        riotIdGameName: 'EnemySup',
        team: 'CHAOS',
      },
    ],
  };

  const allyRoles = resolveTeamRoles(flexGame.allPlayers.slice(0, 5), patchService);
  assert.equal(allyRoles.get(flexGame.allPlayers[0]), 'TOP');
  assert.equal(allyRoles.get(flexGame.allPlayers[1]), 'JUNGLE');
  assert.equal(allyRoles.get(flexGame.allPlayers[2]), 'MIDDLE');
  assert.equal(allyRoles.get(flexGame.allPlayers[3]), 'BOTTOM');
  assert.equal(allyRoles.get(flexGame.allPlayers[4]), 'UTILITY');

  const snap = buildGameMathSnapshot(flexGame, patchService);
  assert.equal(snap.myRole, 'TOP', 'Warwick without Smite must be resolved as TOP, not JUNGLE');
  assert.equal(snap.gankRisk?.applicable, true, 'Gank risk radar must be active for Warwick TOP');
  assert.equal(snap.gankRisk?.enemyJunglerName, 'Talon', 'Enemy Jungler must be Talon (Smite), not Warwick TOP');
  assert.equal(snap.gankRisk?.allyJungler?.championName, 'Lee Sin', 'Ally Jungler must be Lee Sin (Smite)');
  assert.ok(snap.candidateItems.every((c) => ![1101, 1102, 1103].includes(c.itemId)), 'Must NEVER suggest Jungle pet without Smite');

  // 2. Practice Tool 1v0: Warwick without Smite must STILL never be assigned JUNGLE
  const pt1v0: LiveGameData = {
    ...flexGame,
    allPlayers: [flexGame.allPlayers[0]],
  };
  const ptSnap = buildGameMathSnapshot(pt1v0, patchService);
  assert.equal(ptSnap.myRole, 'TOP');

  // 3. Jungler bestLane must never target JUNGLE (themselves!)
  const jgBase = getDemoScenario('jungle_midgame').liveData;
  assert.ok(jgBase);
  const jgSnap = buildGameMathSnapshot(jgBase, patchService);
  assert.doesNotMatch(jgSnap.tacticalPlan.goalBanner.leftBadge, /JUNGLE/i);
  assert.doesNotMatch(jgSnap.tacticalPlan.goalBanner.leftText, new RegExp(jgSnap.myChampion, 'i'));
});

test('Full Build mode (6 completed slots) suppresses components & shouldBackNow and suggests matching 500g Elixir', () => {
  const base = getDemoScenario('top_earlygame').liveData;
  assert.ok(base);

  const mkFull = (id: number, name: string, slot: number, price = 3000) => ({
    canUse: false, consumable: false, count: 1, displayName: name, itemID: id, price, rawDescription: '', rawDisplayName: '', slot,
  });

  // 1. Bruiser Full Build (Warwick TOP with HP items + 10,713g) -> Elixir de Hierro (2138), NO Sorbechizos (3155), NO shouldBackNow
  const bruiserFull: LiveGameData = {
    ...base,
    gameData: { ...base.gameData, gameTime: 943 },
    activePlayer: { ...base.activePlayer, currentGold: 10713, level: 11 },
    allPlayers: base.allPlayers.map((p) =>
      p.championName === 'Urgot'
        ? {
            ...p,
            championName: 'Warwick',
            position: 'TOP',
            items: [
              mkFull(3071, 'Cuchilla Oscura', 0, 3000),
              mkFull(3111, 'Botas de Mercurio', 1, 1250),
              mkFull(3075, 'Cota de Espinas', 2, 2700),
              mkFull(3065, 'Apariencia Espiritual', 3, 2900),
              mkFull(3748, 'Hidra Titánica', 4, 3300),
              mkFull(6333, 'Danza de la Muerte', 5, 3300),
            ],
          }
        : p,
    ),
  };

  assert.equal(isPlayerFullBuild(bruiserFull.allPlayers[0], patchService), true);
  const snapFull = buildGameMathSnapshot(bruiserFull, patchService);
  assert.equal(snapFull.candidateItems.length, 1);
  assert.equal(snapFull.candidateItems[0].itemId, 2138, 'Bruiser/Tank full build should get Elixir de Hierro (2138)');
  assert.equal(snapFull.candidateItems.some((c) => c.itemId === 3155 || c.isComponent), false);
  assert.equal(snapFull.tacticalPlan.shouldBackNow, false, 'Full build must NOT spam shouldBackNow due to high gold');
  assert.equal(snapFull.tacticalPlan.backReasonShort, 'Full Build (6/6)');

  // 2. AP Full Build -> Elixir de Brujería (2139)
  const apFull: LiveGameData = {
    ...bruiserFull,
    allPlayers: bruiserFull.allPlayers.map((p) =>
      p.championName === 'Warwick'
        ? {
            ...p,
            championName: 'Ahri',
            items: [
              mkFull(6655, 'Compañero de Luden', 0, 2900),
              mkFull(3020, 'Botas de Hechicero', 1, 1100),
              mkFull(3157, 'Reloj de Arena de Zhonya', 2, 3250),
              mkFull(3135, 'Báculo del Vacío', 3, 3000),
              mkFull(3165, 'Morellonomicón', 4, 2950),
              mkFull(4633, 'Agrietador', 5, 3100),
            ],
          }
        : p,
    ),
  };
  const snapAp = buildGameMathSnapshot(apFull, patchService);
  assert.equal(snapAp.candidateItems[0].itemId, 2139, 'AP full build should get Elixir de Brujería (2139)');
});

test('buildChampionRuneAndItemSetup emits iTero-style 4-block shop set with alternates, optionals, and crit anti-heal swap', () => {
  const testPatch = new PatchSyncService();
  const origIsValid = testPatch.isValidItemId.bind(testPatch);
  const origGetItem = testPatch.getItemById.bind(testPatch);
  const extra: Record<number, { name: string; gold: number; isAntiHeal?: boolean; isArmorPen?: boolean }> = {
    6695: { name: 'Colmillo de Serpiente', gold: 2500 },
    3033: { name: 'Recordatorio Mortal', gold: 3300, isAntiHeal: true, isArmorPen: true },
  };
  testPatch.isValidItemId = (id) => Boolean(extra[id]) || origIsValid(id);
  testPatch.getItemById = (id) =>
    extra[id]
      ? {
          id,
          name: extra[id].name,
          plaintext: extra[id].name,
          description: extra[id].name,
          goldTotal: extra[id].gold,
          goldBase: extra[id].gold,
          purchasable: true,
          tags: ['Damage'],
          stats: { FlatPhysicalDamageMod: 45 },
          from: [],
          into: [],
          isBoots: false,
          isAntiHeal: Boolean(extra[id].isAntiHeal),
          isArmor: false,
          isMagicResist: false,
          isArmorPen: Boolean(extra[id].isArmorPen),
          isMagicPen: false,
          isSupportItem: false,
          iconUrl: '',
        }
      : origGetItem(id);

  const setup = buildChampionRuneAndItemSetup(
    {
      championName: 'Jinx',
      role: 'BOTTOM',
      enemyHasHighHeal: true,
      enemyHeavyCc: false,
      enemyHeavyAp: false,
      enemyHeavyAd: false,
      enemyHasShields: false,
      opggBuild: {
        championName: 'Jinx',
        role: 'BOTTOM',
        source: 'opgg',
        fetchedAt: new Date().toISOString(),
        starterIds: [1055, 2003],
        bootsId: 3006,
        coreItemIds: [6676, 3031, 3036],
        fourthItemIds: [3072, 6695, 3026],
        fifthItemIds: [3026, 6673, 3156],
        runePage: null,
        skillOrder: ['Q', 'W', 'E'],
        summonerSpellIds: [4, 21],
        weakCounters: [],
      },
    },
    testPatch,
  );

  assert.match(setup.itemSet.title, /^Rift Spotter: Jinx \(BOTTOM\)$/);
  assert.equal(setup.itemSet.blocks.length, 4);
  assert.match(setup.itemSet.blocks[0].type, /Starting Items/i);
  assert.match(setup.itemSet.blocks[1].type, /Main Build/i);
  assert.match(setup.itemSet.blocks[2].type, /Alternate Items/i);
  assert.match(setup.itemSet.blocks[3].type, /Potions & Optionals/i);

  const mainIds = setup.itemSet.blocks[1].items.map((i) => Number(i.id));
  const altIds = setup.itemSet.blocks[2].items.map((i) => Number(i.id));
  const optIds = setup.itemSet.blocks[3].items.map((i) => Number(i.id));

  assert.ok(mainIds.includes(3033), 'Crit build vs high healing must swap LDR (3036) -> Mortal Reminder (3033)');
  assert.equal(mainIds.includes(3036), false);
  assert.equal(altIds.includes(6695), false, 'Serpent Fang (6695) must be excluded when enemyHasShields is false');
  assert.ok(altIds.length >= 3, 'Expected multiple complete items in Alternate Items block');
  for (const id of altIds) {
    assert.equal(mainIds.includes(id), false, `Alternate item ${id} must not duplicate Main Build`);
  }
  assert.ok(optIds.includes(2140), 'Optionals block must include Elixirs');
  assert.ok(setup.itemSet.blocks[0].items.some((i) => i.id === '2031' || i.id === '2055'), 'Starting Items must include Refillable / Control Ward');
});

function createSeason26TestPatch(): PatchSyncService {
  const tp = new PatchSyncService();
  const origGetItem = tp.getItemById.bind(tp);
  const origIsValid = tp.isValidItemId.bind(tp);
  const extra: Record<
    number,
    {
      name: string;
      gold: number;
      purchasable?: boolean;
      tags?: string[];
      from?: string[];
      isBoots?: boolean;
      isMagicResist?: boolean;
      isArmor?: boolean;
      isArmorPen?: boolean;
    }
  > = {
    1090: { name: 'Misión: Carril superior', gold: 0, purchasable: false, tags: ['Lane'] },
    1091: { name: 'Misión: Carril central', gold: 0, purchasable: false, tags: ['Lane'] },
    1092: { name: 'Misión: Carril inferior', gold: 0, purchasable: false, tags: ['Lane'] },
    1206: { name: 'Recompensa de misión del carril central', gold: 0, purchasable: false, tags: ['Lane'] },
    1207: { name: 'Recompensa de misión del carril inferior', gold: 0, purchasable: false, tags: ['Lane'] },
    1208: { name: 'Recompensa de misión de soporte', gold: 0, purchasable: false, tags: ['Lane'] },
    1220: { name: 'Teleportación Desatada', gold: 0, purchasable: false, tags: ['Lane'] },
    2055: { name: 'Centinela de Control', gold: 75, purchasable: true, tags: ['Consumable', 'Vision'] },
    3869: { name: 'Oposición Celestial', gold: 400, purchasable: true, tags: ['Health', 'Vision', 'GoldPer', 'Lane'] },
    3094: { name: 'Cañón de Fuego Rápido', gold: 2650, purchasable: true, tags: ['AttackSpeed', 'CriticalStrike'] },
    3046: { name: 'Bailarín Espectral', gold: 2650, purchasable: true, tags: ['AttackSpeed', 'CriticalStrike'] },
    6673: { name: 'Arcoescudo Inmortal', gold: 3000, purchasable: true, tags: ['Damage', 'CriticalStrike'] },
    3171: { name: 'Botas de Lucidez Carmesí', gold: 900, purchasable: true, tags: ['Boots', 'CooldownReduction'], isBoots: true },
    6676: { name: 'El Coleccionista', gold: 3000, purchasable: true, tags: ['Damage', 'CriticalStrike', 'ArmorPenetration'], isArmorPen: true },
    3508: { name: 'Saqueador de Esencias', gold: 3050, purchasable: true, tags: ['Damage', 'CriticalStrike', 'AbilityHaste'] },
    3036: { name: 'Recuerdos de Lord Dominik', gold: 3300, purchasable: true, tags: ['Damage', 'CriticalStrike', 'ArmorPenetration'], isArmorPen: true },
    6699: { name: 'Cicloespada Voltaica', gold: 3000, purchasable: true, tags: ['Damage', 'ArmorPenetration'] },
    3031: { name: 'Filo del Infinito', gold: 3500, purchasable: true, tags: ['Damage', 'CriticalStrike'], from: ['1038', '1037', '1018'] },
    1038: { name: 'Espadón', gold: 1300, purchasable: true, tags: ['Damage'] },
    1037: { name: 'Picacha', gold: 875, purchasable: true, tags: ['Damage'] },
    1018: { name: 'Capa de Agilidad', gold: 600, purchasable: true, tags: ['CriticalStrike'] },
    1033: { name: 'Manto Anulamagia', gold: 400, purchasable: true, tags: ['SpellBlock'], isMagicResist: true },
    3155: { name: 'Sorbechizos', gold: 1300, purchasable: true, tags: ['Damage', 'SpellBlock'], isMagicResist: true },
    2140: { name: 'Elixir de Furia', gold: 500, purchasable: true, tags: ['Consumable', 'Damage'] },
  };
  tp.isValidItemId = (id) => (extra[id] ? extra[id].purchasable !== false : origIsValid(id));
  tp.getItemById = (id) => {
    const e = extra[id];
    if (!e) return origGetItem(id);
    return {
      id,
      name: e.name,
      plaintext: e.name,
      description: e.name,
      goldTotal: e.gold,
      goldBase: e.gold,
      purchasable: e.purchasable ?? true,
      tags: e.tags ?? [],
      stats: {},
      from: e.from,
      into: [],
      isBoots: Boolean(e.isBoots),
      isAntiHeal: false,
      isArmor: Boolean(e.isArmor),
      isMagicResist: Boolean(e.isMagicResist),
      isArmorPen: Boolean(e.isArmorPen),
      isMagicPen: false,
      isSupportUtility: false,
      iconUrl: '',
    };
  };
  return tp;
}

const mkLiveItem = (id: number, name: string, slot: number, price = 0) => ({
  canUse: false,
  consumable: false,
  count: 1,
  displayName: name,
  itemID: id,
  price,
  rawDescription: '',
  rawDisplayName: '',
  slot,
});

test('Season 2026 Full Build with Role Quest item (1206 in slot 7) + Tier-3 Boots (3171) returns ONLY Elixir de Furia', () => {
  const s26Patch = createSeason26TestPatch();
  const base = getDemoScenario('top_earlygame').liveData;
  assert.ok(base);

  const gpFull: LiveGameData = {
    ...base,
    gameData: { ...base.gameData, gameTime: 1800 },
    activePlayer: { ...base.activePlayer, currentGold: 2200, level: 18, summonerName: 'GP', riotIdGameName: 'GP' },
    allPlayers: [
      {
        ...base.allPlayers[0],
        summonerName: 'GP',
        riotIdGameName: 'GP',
        championName: 'Gangplank',
        position: 'MIDDLE',
        level: 18,
        scores: { kills: 8, deaths: 2, assists: 7, creepScore: 240, wardScore: 20 },
        items: [
          mkLiveItem(6676, 'El Coleccionista', 0, 3000),
          mkLiveItem(3171, 'Botas de Lucidez Carmesí', 1, 900),
          mkLiveItem(3508, 'Saqueador de Esencias', 2, 3050),
          mkLiveItem(3036, 'Recuerdos de Lord Dominik', 3, 3300),
          mkLiveItem(6699, 'Cicloespada Voltaica', 4, 3000),
          mkLiveItem(3031, 'Filo del Infinito', 5, 3500),
          mkLiveItem(3340, 'Centinela Invisible', 6, 0),
          mkLiveItem(1206, 'Recompensa de misión del carril central', 7, 0),
        ],
      },
      {
        ...base.allPlayers[0],
        team: 'CHAOS',
        summonerName: 'Anivia',
        riotIdGameName: 'Anivia',
        championName: 'Anivia',
        position: 'MIDDLE',
        level: 18,
        scores: { kills: 8, deaths: 5, assists: 5, creepScore: 210, wardScore: 15 },
        items: [mkLiveItem(6655, 'Luden', 0, 2900)],
      },
      {
        ...base.allPlayers[0],
        team: 'CHAOS',
        summonerName: 'Kayle',
        riotIdGameName: 'Kayle',
        championName: 'Kayle',
        position: 'TOP',
        level: 18,
        scores: { kills: 4, deaths: 4, assists: 3, creepScore: 200, wardScore: 10 },
        items: [mkLiveItem(3115, 'Nashor', 0, 3000)],
      },
      {
        ...base.allPlayers[0],
        team: 'CHAOS',
        summonerName: 'Karthus',
        riotIdGameName: 'Karthus',
        championName: 'Karthus',
        position: 'BOTTOM',
        level: 17,
        scores: { kills: 5, deaths: 6, assists: 8, creepScore: 190, wardScore: 10 },
        items: [mkLiveItem(4633, 'Agrietador', 0, 3100)],
      },
    ],
  };

  assert.equal(isPlayerFullBuild(gpFull.allPlayers[0], s26Patch), true);
  const snap = buildGameMathSnapshot(gpFull, s26Patch);
  assert.equal(snap.candidateItems.length, 1);
  assert.equal(snap.candidateItems[0].itemId, 2140, 'Full build GP should get ONLY Elixir de Furia (2140)');
  assert.equal(snap.candidateItems.some((c) => c.itemId === 3155), false, 'Must NEVER suggest Sorbechizos (3155) at full build');
  assert.equal(snap.tacticalPlan.shouldBackNow, false);
});

test('Season 2026 ADC Role Quest: Boots in slot 7 does not trigger full build until 6 legendaries in slots 0..5', () => {
  const s26Patch = createSeason26TestPatch();
  const base = getDemoScenario('top_earlygame').liveData;
  assert.ok(base);

  const fiveItems = {
    ...base.allPlayers[0],
    championName: 'Jinx',
    position: 'BOTTOM',
    items: [
      mkLiveItem(6676, 'El Coleccionista', 0, 3000),
      mkLiveItem(3508, 'Saqueador de Esencias', 1, 3050),
      mkLiveItem(3036, 'Recuerdos de Lord Dominik', 2, 3300),
      mkLiveItem(6699, 'Cicloespada Voltaica', 3, 3000),
      mkLiveItem(3031, 'Filo del Infinito', 4, 3500),
      mkLiveItem(3340, 'Centinela Invisible', 6, 0),
      mkLiveItem(3171, 'Botas de Lucidez Carmesí', 7, 900),
    ],
  };
  assert.equal(isPlayerFullBuild(fiveItems, s26Patch), false, '5 legendaries + Boots in slot 7 still has 1 open slot');

  const sixItems = {
    ...fiveItems,
    items: [
      ...fiveItems.items,
      mkLiveItem(3155, 'Sorbechizos', 5, 3100),
    ],
  };
  // Use a real 2100g+ legendary in slot 5
  sixItems.items[sixItems.items.length - 1] = mkLiveItem(3071, 'Cuchilla Oscura', 5, 3000);
  assert.equal(isPlayerFullBuild(sixItems, s26Patch), true, '6 legendaries in slots 0..5 + Boots in slot 7 is Full Build');
});

test('Season 2026 Level-1 with Role Quest item (1091 in slot 7) still suggests Starter + Health Potion (2003)', () => {
  const s26Patch = createSeason26TestPatch();
  const base = getDemoScenario('top_earlygame').liveData;
  assert.ok(base);

  const lvl1: LiveGameData = {
    ...base,
    gameData: { ...base.gameData, gameTime: 30 },
    activePlayer: { ...base.activePlayer, currentGold: 500, level: 1, summonerName: 'GP', riotIdGameName: 'GP' },
    allPlayers: [
      {
        ...base.allPlayers[0],
        summonerName: 'GP',
        riotIdGameName: 'GP',
        championName: 'Gangplank',
        position: 'MIDDLE',
        level: 1,
        items: [
          mkLiveItem(3340, 'Centinela Invisible', 6, 0),
          mkLiveItem(1091, 'Misión: Carril central', 7, 0),
        ],
      },
      ...base.allPlayers.filter((p) => p.team === 'CHAOS'),
    ],
  };

  const threat = computeThreatAnalysis(lvl1, s26Patch);
  const candidates = computeCandidateItems(lvl1, s26Patch, 'MIDDLE', threat);
  assert.ok(candidates.some((c) => c.itemId === 2003), 'Should still recommend Health Potion (2003) at level 1 with quest item 1091');
  assert.ok(candidates.some((c) => c.reasonTag.includes('Compra Inicial')), 'Should still recommend level-1 starter item');
});

test('Season 2026 Role Quest items resolve MIDDLE (1091/1206), BOTTOM (1092/1207), TOP (1090/1220) with empty positions', () => {
  const s26Patch = createSeason26TestPatch();
  const base = getDemoScenario('top_earlygame').liveData;
  assert.ok(base);

  const makeP = (name: string, questId: number) => ({
    ...base.allPlayers[0],
    summonerName: name,
    riotIdGameName: name,
    championName: name,
    position: '',
    summonerSpells: {
      summonerSpellOne: { displayName: 'Flash', rawDescription: '', rawDisplayName: 'SummonerFlash' },
      summonerSpellTwo: { displayName: 'Ignite', rawDescription: '', rawDisplayName: 'SummonerDot' },
    },
    items: [mkLiveItem(questId, 'Quest', 7, 0)],
  });

  const kayle = makeP('Kayle', 1091);
  const karthus = makeP('Karthus', 1207);
  const gp = makeP('Gangplank', 1220);

  const resolved = resolveTeamRoles([kayle, karthus, gp], s26Patch);
  assert.equal(resolved.get(kayle), 'MIDDLE');
  assert.equal(resolved.get(karthus), 'BOTTOM');
  assert.equal(resolved.get(gp), 'TOP');
});

test('Gangplank Mid with 486g building Infinity Edge (3031) vs heavy AP skips Null-Magic Mantle (1033) and ranks Cloak (1018) above IE', () => {
  const s26Patch = createSeason26TestPatch();
  const base = getDemoScenario('top_earlygame').liveData;
  assert.ok(base);

  const gpMid: LiveGameData = {
    ...base,
    gameData: { ...base.gameData, gameTime: 1100 },
    activePlayer: { ...base.activePlayer, currentGold: 486, level: 11, summonerName: 'GP', riotIdGameName: 'GP' },
    allPlayers: [
      {
        ...base.allPlayers[0],
        summonerName: 'GP',
        riotIdGameName: 'GP',
        championName: 'Gangplank',
        position: 'MIDDLE',
        level: 11,
        scores: { kills: 3, deaths: 1, assists: 2, creepScore: 140, wardScore: 10 },
        items: [
          mkLiveItem(6676, 'El Coleccionista', 0, 3000),
          mkLiveItem(3171, 'Botas de Lucidez Carmesí', 1, 900),
          mkLiveItem(3508, 'Saqueador de Esencias', 2, 3050),
          mkLiveItem(3340, 'Centinela Invisible', 6, 0),
          mkLiveItem(1091, 'Misión: Carril central', 7, 0),
        ],
      },
      {
        ...base.allPlayers[0],
        team: 'CHAOS',
        summonerName: 'Anivia',
        riotIdGameName: 'Anivia',
        championName: 'Anivia',
        position: 'MIDDLE',
        level: 13,
        scores: { kills: 4, deaths: 0, assists: 2, creepScore: 150, wardScore: 12 },
        items: [mkLiveItem(6655, 'Luden', 0, 2900)],
      },
      {
        ...base.allPlayers[0],
        team: 'CHAOS',
        summonerName: 'Kayle',
        riotIdGameName: 'Kayle',
        championName: 'Kayle',
        position: 'TOP',
        level: 11,
        scores: { kills: 1, deaths: 2, assists: 1, creepScore: 130, wardScore: 8 },
        items: [mkLiveItem(3115, 'Nashor', 0, 3000)],
      },
      {
        ...base.allPlayers[0],
        team: 'CHAOS',
        summonerName: 'Karthus',
        riotIdGameName: 'Karthus',
        championName: 'Karthus',
        position: 'BOTTOM',
        level: 10,
        scores: { kills: 1, deaths: 2, assists: 2, creepScore: 120, wardScore: 6 },
        items: [mkLiveItem(4633, 'Agrietador', 0, 3100)],
      },
    ],
  };

  const threat = computeThreatAnalysis(gpMid, s26Patch);
  const route = [
    { stepLabel: '1.º Core', itemId: 6676, name: 'El Coleccionista', goldTotal: 3000, iconUrl: '', owned: true, isCurrentTarget: false },
    { stepLabel: 'Botas', itemId: 3171, name: 'Botas de Lucidez Carmesí', goldTotal: 900, iconUrl: '', owned: true, isCurrentTarget: false },
    { stepLabel: '2.º Core', itemId: 3508, name: 'Saqueador de Esencias', goldTotal: 3050, iconUrl: '', owned: true, isCurrentTarget: false },
    { stepLabel: '3.º Core', itemId: 3031, name: 'Filo del Infinito', goldTotal: 3500, iconUrl: '', owned: false, isCurrentTarget: true },
    { stepLabel: '4.º Core', itemId: 3036, name: 'Recuerdos de Lord Dominik', goldTotal: 3300, iconUrl: '', owned: false, isCurrentTarget: false },
  ];
  const candidates = computeCandidateItems(gpMid, s26Patch, 'MIDDLE', threat, route);

  assert.equal(candidates.some((c) => c.itemId === 1033), false, 'Should NOT derail winning crit carry with off-route Null-Magic Mantle (1033)');
  const cloakIdx = candidates.findIndex((c) => c.itemId === 1018);
  const ieIdx = candidates.findIndex((c) => c.itemId === 3031);
  assert.ok(cloakIdx >= 0, 'Cloak of Agility (1018) must be suggested');
  assert.ok(ieIdx >= 0, 'Infinity Edge (3031) should still be present as target');
  assert.ok(cloakIdx < ieIdx, `Cloak (idx ${cloakIdx}) must outrank full IE (idx ${ieIdx})`);
});

test('Immobile Mid (Gangplank) combo card does not claim "guarda escape"', () => {
  const s26Patch = createSeason26TestPatch();
  const base = getDemoScenario('top_earlygame').liveData;
  assert.ok(base);

  const gpMid: LiveGameData = {
    ...base,
    gameData: { ...base.gameData, gameTime: 900 },
    activePlayer: { ...base.activePlayer, currentGold: 500, level: 10, summonerName: 'GP', riotIdGameName: 'GP' },
    allPlayers: [
      {
        ...base.allPlayers[0],
        summonerName: 'GP',
        riotIdGameName: 'GP',
        championName: 'Gangplank',
        position: 'MIDDLE',
        level: 10,
        items: [mkLiveItem(6676, 'El Coleccionista', 0, 3000)],
      },
      ...base.allPlayers.filter((p) => p.team === 'CHAOS'),
    ],
  };

  const snap = buildGameMathSnapshot(gpMid, s26Patch);
  const combined = (snap.tacticalPlan.combos ?? []).map((c) => c.actionText).join(' | ');
  assert.equal(/guarda escape/i.test(combined), false, `Immobile GP should not say "guarda escape", got: ${combined}`);
});

test('Support (UTILITY) Season 2026 6/6 route reserves slot 1 for Support item (3869) + Boots + 4 legendaries', () => {
  const s26Patch = createSeason26TestPatch();
  const base = getDemoScenario('top_earlygame').liveData;
  assert.ok(base);

  const supFull: LiveGameData = {
    ...base,
    gameData: { ...base.gameData, gameTime: 1900 },
    activePlayer: { ...base.activePlayer, currentGold: 1800, level: 16, summonerName: 'Naut', riotIdGameName: 'Naut' },
    allPlayers: [
      {
        ...base.allPlayers[0],
        summonerName: 'Naut',
        riotIdGameName: 'Naut',
        championName: 'Nautilus',
        position: 'UTILITY',
        level: 16,
        scores: { kills: 1, deaths: 4, assists: 19, creepScore: 28, wardScore: 72 },
        items: [
          mkLiveItem(3869, 'Oposición Celestial', 0, 400),
          mkLiveItem(3111, 'Botas de Mercurio', 1, 1250),
          mkLiveItem(3190, 'Relicario de los Solari de Hierro', 2, 2200),
          mkLiveItem(3109, 'Promesa del Caballero', 3, 2300),
          mkLiveItem(3107, 'Redención', 4, 2300),
          mkLiveItem(3050, 'Convergencia de Zeke', 5, 2200),
          mkLiveItem(3364, 'Lente del Oráculo', 6, 0),
          mkLiveItem(2055, 'Centinela de Control', 7, 75),
          mkLiveItem(1208, 'Recompensa de misión de soporte', 8, 0),
        ],
      },
      ...base.allPlayers.filter((p) => p.team === 'CHAOS'),
    ],
  };

  assert.equal(isPlayerFullBuild(supFull.allPlayers[0], s26Patch), true);
  const snap = buildGameMathSnapshot(supFull, s26Patch);
  const routeNoStart = snap.buildRoute.filter((s) => s.stepLabel !== 'Inicio');

  assert.equal(routeNoStart.length, 6, 'Support route must have exact 6 items (Soporte + Botas + 4 legendaries)');
  assert.equal(routeNoStart[0].stepLabel, 'Soporte');
  assert.equal(routeNoStart[0].itemId, 3869);
  assert.equal(routeNoStart.every((s) => s.owned), true, 'All 6 Support build route items must be marked owned');

  const eml = snap.earlyMidLateBuild;
  assert.equal(eml.early.length, 2);
  assert.equal(eml.mid.length, 2);
  assert.equal(eml.late.length, 2);
  assert.equal([...eml.early, ...eml.mid, ...eml.late].every((s) => s.owned), true);

  assert.equal(snap.candidateItems.length, 1);
  assert.ok(snap.candidateItems[0].itemId === 2138 || snap.candidateItems[0].itemId === 2139, 'Support full build must suggest Elixir');
  assert.equal(snap.tacticalPlan.shouldBackNow, false);
});

test('ADC (BOTTOM) Season 2026 7th-slot route adds a 6th legendary until all 6 main slots are filled', () => {
  const s26Patch = createSeason26TestPatch();
  const base = getDemoScenario('top_earlygame').liveData;
  assert.ok(base);

  const jinxFive: LiveGameData = {
    ...base,
    gameData: { ...base.gameData, gameTime: 2100 },
    activePlayer: { ...base.activePlayer, currentGold: 1500, level: 18, summonerName: 'Jinx', riotIdGameName: 'Jinx' },
    allPlayers: [
      {
        ...base.allPlayers[0],
        summonerName: 'Jinx',
        riotIdGameName: 'Jinx',
        championName: 'Jinx',
        position: 'BOTTOM',
        level: 18,
        scores: { kills: 12, deaths: 3, assists: 8, creepScore: 290, wardScore: 22 },
        items: [
          mkLiveItem(6676, 'El Coleccionista', 0, 3000),
          mkLiveItem(3508, 'Saqueador de Esencias', 1, 3050),
          mkLiveItem(3036, 'Recuerdos de Lord Dominik', 2, 3300),
          mkLiveItem(6699, 'Cicloespada Voltaica', 3, 3000),
          mkLiveItem(3031, 'Filo del Infinito', 4, 3500),
          mkLiveItem(3340, 'Centinela Invisible', 6, 0),
          mkLiveItem(3171, 'Botas de Lucidez Carmesí', 7, 900),
          mkLiveItem(1207, 'Recompensa de misión del carril inferior', 8, 0),
        ],
      },
      ...base.allPlayers.filter((p) => p.team === 'CHAOS'),
    ],
  };

  assert.equal(isPlayerFullBuild(jinxFive.allPlayers[0], s26Patch), false, '5 legendaries + Boots in slot 7 must not be full build');
  const snapFive = buildGameMathSnapshot(jinxFive, s26Patch);
  const routeNoStart = snapFive.buildRoute.filter((s) => s.stepLabel !== 'Inicio');

  assert.equal(routeNoStart.length, 7, 'ADC with unlocked 7th slot must show 7 items (6 legendaries + Boots)');
  const sixthStep = routeNoStart[routeNoStart.length - 1];
  assert.equal(sixthStep.stepLabel, '6.º Extra');
  assert.equal(sixthStep.owned, false);
  assert.equal(sixthStep.isCurrentTarget, true);

  assert.equal(snapFive.earlyMidLateBuild.early.length, 2);
  assert.equal(snapFive.earlyMidLateBuild.mid.length, 2);
  assert.equal(snapFive.earlyMidLateBuild.late.length, 3, 'LATE column should show 3 items when 7th slot is unlocked');

  assert.ok(snapFive.candidateItems.length > 0, 'Must suggest 6th legendary or its components');
  assert.equal(snapFive.candidateItems.some((c) => c.itemId === 2140), false, 'Must NOT suggest Elixir before 6th legendary is owned');

  const jinxSix: LiveGameData = {
    ...jinxFive,
    allPlayers: jinxFive.allPlayers.map((p) =>
      p.summonerName === 'Jinx'
        ? { ...p, items: [...p.items, mkLiveItem(3094, 'Cañón de Fuego Rápido', 5, 2650)] }
        : p,
    ),
  };

  assert.equal(isPlayerFullBuild(jinxSix.allPlayers[0], s26Patch), true, '6 legendaries + Boots in slot 7 must be full build');
  const snapSix = buildGameMathSnapshot(jinxSix, s26Patch);
  assert.equal(snapSix.candidateItems.length, 1);
  assert.equal(snapSix.candidateItems[0].itemId, 2140, 'Full 7-slot ADC must get ONLY Elixir de Furia (2140)');
});

test('Maokai Support holding Mapamundi (3865) shows Solstice Sleigh (3876), recommends Boots not 400g evo, offers 3869 alt, and uses [Q] peel', () => {
  const s26Patch = new PatchSyncService();
  const base = getDemoScenario('top_earlygame').liveData;
  assert.ok(base);

  const maokaiEarly: LiveGameData = {
    ...base,
    gameData: { ...base.gameData, gameTime: 180 },
    activePlayer: { ...base.activePlayer, currentGold: 85, level: 2, summonerName: 'Mao', riotIdGameName: 'Mao' },
    allPlayers: [
      {
        ...base.allPlayers[0],
        summonerName: 'Mao',
        riotIdGameName: 'Mao',
        championName: 'Maokai',
        position: 'UTILITY',
        level: 2,
        scores: { kills: 0, deaths: 0, assists: 0, creepScore: 2, wardScore: 4 },
        items: [mkLiveItem(3865, 'Mapamundi', 0, 400), mkLiveItem(3340, 'Centinela Invisible', 6, 0)],
      },
      {
        ...base.allPlayers[0],
        team: 'CHAOS',
        summonerName: 'Lux',
        riotIdGameName: 'Lux',
        championName: 'Lux',
        position: 'UTILITY',
        level: 2,
        scores: { kills: 0, deaths: 0, assists: 0, creepScore: 1, wardScore: 2 },
        items: [mkLiveItem(3865, 'Mapamundi', 0, 400)],
      },
    ],
  };

  const snap = buildGameMathSnapshot(maokaiEarly, s26Patch);
  const earlyCard1 = snap.earlyMidLateBuild.early[0];
  assert.equal(earlyCard1.itemId, 3876, 'Maokai Support holding Mapamundi must preview Solstice Sleigh (3876)');
  assert.equal(earlyCard1.owned, false);
  assert.equal(earlyCard1.isCurrentTarget, false, 'Charging quest must NOT steal ARMANDO from Boots');
  assert.match(earlyCard1.statusNote ?? '', /Mapamundi/i);
  assert.equal(earlyCard1.dynamicTag, '🎯 ELIGE AL 800G');

  // Buy box must recommend Boots (1001 or upgraded boots), NEVER asking to spend 400g on 3876!
  assert.equal(snap.candidateItems.some((c) => c.itemId === 3876), false, 'Must NOT ask to buy 3876 while charging 3865');
  assert.ok(
    snap.candidateItems.some((c) => c.itemId === 1001 || s26Patch.getItemById(c.itemId)?.isBoots),
    'Buy box should point straight to Boots',
  );

  // Alternatives must offer Celestial Opposition (3869) replacing Solstice Sleigh
  const altEvo = (snap.buildAlternatives ?? []).find((a) => a.itemId === 3869);
  assert.ok(altEvo, 'Should offer Celestial Opposition (3869) as alternate evolution');
  assert.equal(altEvo.goldTotal, 0);
  assert.match(altEvo.replacesItemName ?? '', /Trineo/i);

  // Support peel combo for Maokai must use Q (NOT E sapling!)
  const peelCombo = (snap.tacticalPlan.combos ?? []).find((c) => /Guarda CC/i.test(c.actionText));
  assert.ok(peelCombo);
  assert.equal(peelCombo.actionSpellKey, 'Q', 'Maokai peel CC key must be Q, not E');
});

test('Maokai Support vs fed assassins (Zed 5/0, Khazix 4/1) pivots primary evolution to Celestial Opposition (3869)', () => {
  const s26Patch = new PatchSyncService();
  const base = getDemoScenario('top_earlygame').liveData;
  assert.ok(base);

  const maokaiVsAssassins: LiveGameData = {
    ...base,
    gameData: { ...base.gameData, gameTime: 650 },
    activePlayer: { ...base.activePlayer, currentGold: 300, level: 7, summonerName: 'Mao', riotIdGameName: 'Mao' },
    allPlayers: [
      {
        ...base.allPlayers[0],
        summonerName: 'Mao',
        riotIdGameName: 'Mao',
        championName: 'Maokai',
        position: 'UTILITY',
        level: 7,
        scores: { kills: 0, deaths: 2, assists: 3, creepScore: 10, wardScore: 18 },
        items: [mkLiveItem(3866, 'Brújula Rúnica', 0, 400), mkLiveItem(3340, 'Centinela Invisible', 6, 0)],
      },
      {
        ...base.allPlayers[0],
        team: 'CHAOS',
        summonerName: 'Zed',
        riotIdGameName: 'Zed',
        championName: 'Zed',
        position: 'MIDDLE',
        level: 9,
        scores: { kills: 5, deaths: 0, assists: 2, creepScore: 100, wardScore: 6 },
        items: [mkLiveItem(6692, 'Eclipse', 0, 2900)],
      },
      {
        ...base.allPlayers[0],
        team: 'CHAOS',
        summonerName: 'Kha',
        riotIdGameName: 'Kha',
        championName: 'Khazix',
        position: 'JUNGLE',
        level: 8,
        scores: { kills: 4, deaths: 1, assists: 2, creepScore: 80, wardScore: 10 },
        items: [mkLiveItem(6692, 'Eclipse', 0, 2900)],
      },
    ],
  };

  const snap = buildGameMathSnapshot(maokaiVsAssassins, s26Patch);
  assert.equal(snap.earlyMidLateBuild.early[0].itemId, 3869, 'High burst threat must pivot Maokai to Celestial Opposition (3869)');
  assert.match(snap.earlyMidLateBuild.early[0].statusNote ?? '', /Brújula/i);
  assert.ok((snap.buildAlternatives ?? []).some((a) => a.itemId === 3876), 'Alternate evolution should pivot to Solstice Sleigh (3876)');
});

test('Maokai Support holding Bounty of Worlds (3867) highlights FREE (0g) evolution at #1 in buy box and EARLY', () => {
  const s26Patch = new PatchSyncService();
  const base = getDemoScenario('top_earlygame').liveData;
  assert.ok(base);

  const maokaiReady: LiveGameData = {
    ...base,
    gameData: { ...base.gameData, gameTime: 900 },
    activePlayer: { ...base.activePlayer, currentGold: 500, level: 9, summonerName: 'Mao', riotIdGameName: 'Mao' },
    allPlayers: [
      {
        ...base.allPlayers[0],
        summonerName: 'Mao',
        riotIdGameName: 'Mao',
        championName: 'Maokai',
        position: 'UTILITY',
        level: 9,
        scores: { kills: 0, deaths: 1, assists: 6, creepScore: 14, wardScore: 30 },
        items: [mkLiveItem(3867, 'Recompensa Mundial', 0, 400), mkLiveItem(3364, 'Lente del Oráculo', 6, 0)],
      },
      {
        ...base.allPlayers[0],
        team: 'CHAOS',
        summonerName: 'Lux',
        riotIdGameName: 'Lux',
        championName: 'Lux',
        position: 'UTILITY',
        level: 8,
        scores: { kills: 1, deaths: 2, assists: 3, creepScore: 12, wardScore: 20 },
        items: [mkLiveItem(3865, 'Mapamundi', 0, 400)],
      },
    ],
  };

  const snap = buildGameMathSnapshot(maokaiReady, s26Patch);
  assert.equal(snap.earlyMidLateBuild.early[0].itemId, 3876);
  assert.equal(snap.earlyMidLateBuild.early[0].isCurrentTarget, true);
  assert.equal(snap.earlyMidLateBuild.early[0].statusNote, '⚡ ¡ELIGE YA (GRATIS)!');
  assert.equal(snap.candidateItems[0].itemId, 3876);
  assert.equal(snap.candidateItems[0].remainingCost, 0);
  assert.equal(snap.candidateItems[0].canAffordNow, true);
});

test('recommendSupportQuestEvolution covers Enchanter, Mage, AD Bloodsong, and Spellblade conflict guard', () => {
  const s26Patch = new PatchSyncService();
  assert.equal(recommendSupportQuestEvolution({ championName: 'Lulu' }, s26Patch).primaryId, 3870);
  assert.equal(recommendSupportQuestEvolution({ championName: 'Brand' }, s26Patch).primaryId, 3871);
  assert.equal(recommendSupportQuestEvolution({ championName: 'Pantheon' }, s26Patch).primaryId, 3877);
  // Spellblade guard: owning Trinity Force (3078) must block Bloodsong (3877) and pick Celestial Opposition (3869)
  const conflictEvo = recommendSupportQuestEvolution({ championName: 'Pantheon', existingItemIds: [3078] }, s26Patch);
  assert.equal(conflictEvo.primaryId, 3869);
  assert.equal(conflictEvo.alternateId, 3876);
});

test('Post-evolution Support hides evolution alternatives, and LoL Shop Item Set places 3876 in Main Build & 3869 in Alternate', () => {
  const s26Patch = new PatchSyncService();
  const base = getDemoScenario('top_earlygame').liveData;
  assert.ok(base);

  const maokaiEvolved: LiveGameData = {
    ...base,
    gameData: { ...base.gameData, gameTime: 1000 },
    activePlayer: { ...base.activePlayer, currentGold: 600, level: 10, summonerName: 'Mao', riotIdGameName: 'Mao' },
    allPlayers: [
      {
        ...base.allPlayers[0],
        summonerName: 'Mao',
        riotIdGameName: 'Mao',
        championName: 'Maokai',
        position: 'UTILITY',
        level: 10,
        scores: { kills: 1, deaths: 1, assists: 8, creepScore: 18, wardScore: 38 },
        items: [mkLiveItem(3876, 'Trineo del Solsticio', 0, 400), mkLiveItem(3364, 'Lente del Oráculo', 6, 0)],
      },
      ...base.allPlayers.filter((p) => p.team === 'CHAOS'),
    ],
  };

  const snap = buildGameMathSnapshot(maokaiEvolved, s26Patch);
  assert.equal(snap.earlyMidLateBuild.early[0].itemId, 3876);
  assert.equal(snap.earlyMidLateBuild.early[0].owned, true);
  assert.equal(snap.earlyMidLateBuild.early[0].dynamicTag, '✨ EVOLUCIONADO');
  const evoSet = new Set([3869, 3870, 3871, 3876, 3877]);
  assert.equal((snap.buildAlternatives ?? []).some((a) => evoSet.has(a.itemId)), false, 'Must NOT suggest another evolution after evolving');

  const setup = buildChampionRuneAndItemSetup(
    {
      championName: 'Maokai',
      role: 'UTILITY',
      enemyHasHighHeal: false,
      enemyHeavyCc: false,
      enemyHeavyAp: false,
      enemyHeavyAd: false,
    },
    s26Patch,
  );
  const mainIds = setup.itemSet.blocks[1].items.map((i) => Number(i.id));
  const altIds = setup.itemSet.blocks[2].items.map((i) => Number(i.id));
  assert.equal(mainIds[0], 3876, 'Main Build block for Maokai Support must start with Solstice Sleigh (3876)');
  assert.equal(altIds[0], 3869, 'Alternate Items block for Maokai Support must start with Celestial Opposition (3869)');
});

test('Quick Wins: recommendedBans prioritizes OP.GG weakCounters, adapts OP.GG runes vs CC/Tanks, and computes objectiveTimers + Baron buff', async () => {
  const patchService = new PatchSyncService();

  // 1. Recommended Bans in Draft
  const csDemo = getDemoScenario('champ_select_demo');
  assert.ok(csDemo.champSelect);
  const draft = analyzeDraftComposition(csDemo.champSelect, patchService);
  assert.ok(Array.isArray(draft.recommendedBans));
  assert.equal(draft.recommendedBans!.length, 3);
  assert.ok(draft.recommendedBans!.every((b) => b.name && b.reason));

  // 2. OP.GG Rune Page shard & Cut Down adaptation
  const { buildChampionRuneAndItemSetup } = await import('../engine/runeAndBuildBuilder.js');
  const setup = buildChampionRuneAndItemSetup(
    {
      championName: 'Viego',
      role: 'JUNGLE',
      enemyHasHighHeal: false,
      enemyHeavyCc: true,
      enemyHeavyAp: false,
      enemyHeavyAd: false,
      enemyTankCount: 2,
      opggBuild: {
        championName: 'Viego',
        role: 'JUNGLE',
        source: 'opgg',
        fetchedAt: new Date().toISOString(),
        starterIds: [1101, 2003],
        bootsId: 3047,
        coreItemIds: [3153, 6610, 3053],
        fourthItemIds: [6333],
        fifthItemIds: [3026],
        runePage: {
          primaryStyleId: 8000,
          subStyleId: 8300,
          selectedPerkIds: [8010, 9111, 9104, 8014, 8304, 8347, 5005, 5008, 5001],
        },
        skillOrder: ['Q', 'W', 'E'],
        summonerSpellIds: [4, 11],
        weakCounters: [],
      },
    },
    patchService,
  );
  assert.equal(setup.runePage.selectedPerkIds[8], 5013, 'Should adapt defensive shard to Tenacity (5013) vs heavy CC');
  assert.equal(setup.runePage.selectedPerkIds[3], 8017, 'Should swap Coup de Grace (8014) -> Cut Down (8017) vs 2+ tanks');
  assert.ok(setup.archetypeLabel.includes('+Tenacidad vs CC'));

  // 3. Objective Timers: Dragon 45s warning, Baron buff active holders, Inhib & Nexus turret respawn
  const { computeObjectiveTimers } = await import('../engine/mathEngine.js');
  const baseLive = getDemoScenario('jungle_midgame').liveData!;
  const timerGame: LiveGameData = {
    ...baseLive,
    gameData: { ...baseLive.gameData, gameTime: 1300 },
    events: {
      Events: [
        { EventID: 1, EventName: 'DragonKill', EventTime: 1045 }, // next dragon at 1345 -> 45s away!
        { EventID: 2, EventName: 'BaronKill', EventTime: 1240, KillerName: baseLive.allPlayers[0].summonerName }, // 120s left
        { EventID: 3, EventName: 'InhibKilled', EventTime: 1100, TurretKilled: 'Turret_T2_L_01_A' }, // 100s left
        { EventID: 4, EventName: 'TurretKilled', EventTime: 1200, TurretKilled: 'Turret_T2_C_01_A' }, // 80s left
      ],
    },
  };
  const { objectiveTimers, baronBuff, voiceAlert } = computeObjectiveTimers(timerGame);
  assert.ok(voiceAlert && voiceAlert.includes('Dragón en 45 segundos'));
  assert.ok(baronBuff?.active && baronBuff.remainingSec === 120);
  assert.ok(objectiveTimers.some((t) => t.id === 'dragon' && t.status === 'SPAWNING_SOON'));
  assert.ok(objectiveTimers.some((t) => t.id === 'baron_buff' && t.status === 'ACTIVE_BUFF'));
  assert.ok(objectiveTimers.some((t) => t.id.startsWith('inhib_')));
  assert.ok(objectiveTimers.some((t) => t.id.startsWith('nexus_')));
});

test('Explainable Draft: computes teamScalingCurve, factorBreakdown/estimatedWinProbPct, and analyzeChampionPool gaps', async () => {
  const patchService = new PatchSyncService();
  const csDemo = getDemoScenario('champ_select_demo');
  const draft = analyzeDraftComposition(csDemo.champSelect!, patchService);

  assert.ok(draft.teamScalingCurve && typeof draft.teamScalingCurve.label === 'string');
  const topPick = draft.suggestedChampions[0];
  assert.ok(typeof topPick.estimatedWinProbPct === 'number' && topPick.estimatedWinProbPct >= 42);
  assert.ok(Array.isArray(topPick.factorBreakdown));

  const { analyzeChampionPool } = await import('../engine/mathEngine.js');
  const report = analyzeChampionPool(
    {
      JUNGLE: ['Viego', 'Vi'], // AD only, no AP, no Tank
      TOP: ['Ornn', 'Garen'],
      MIDDLE: ['Ahri', 'Syndra'],
      BOTTOM: ['Jinx', "Kai'Sa"],
      UTILITY: ['Thresh', 'Lulu'],
    },
    patchService,
  );
  assert.equal(report.JUNGLE.hasAp, false);
  assert.equal(report.JUNGLE.hasTank, false);
  assert.ok(report.JUNGLE.gaps.some((g) => g.includes('AP')));
  assert.ok(report.JUNGLE.gaps.some((g) => g.includes('Tanque')));
});

test('Matchup Plan by Level: generates lv1to3, lv6Spike, firstItemSpike, and keyThreatTip for direct lane opponent', () => {
  const patchService = new PatchSyncService();
  const topLive = getDemoScenario('jungle_midgame').liveData!;
  const snap = buildGameMathSnapshot(topLive, patchService);
  assert.ok(snap.matchupPlan, 'matchupPlan should be populated when direct lane opponent exists');
  assert.ok(snap.matchupPlan!.enemyChampion.length > 0);
  assert.ok(snap.matchupPlan!.lv1to3.length > 10);
  assert.ok(snap.matchupPlan!.lv6Spike.length > 10);
  assert.ok(snap.matchupPlan!.firstItemSpike.length > 10);
  assert.ok(snap.matchupPlan!.keyThreatTip.length > 10);
});

test('AI Macro Coach: buildMacroCoachReport identifies Top 3 strengths and Top 3 improvement areas', async () => {
  const { buildMacroCoachReport } = await import('../services/playerStatsSync.js');
  const report = buildMacroCoachReport({
    summonerName: 'Tester',
    puuid: 'puuid-1',
    syncedAt: new Date().toISOString(),
    champions: {},
    macroMetrics: {
      totalGames: 25,
      overallWinratePct: 56,
      avgCsPerMin: 7.1,
      avgVisionPerMin: 0.55,
      avgDeaths: 6.8,
      avgGoldPerMin: 410,
      avgTurretDamage: 1200,
      avgObjectiveDamage: 9000,
    },
    lastMatch: {
      championName: 'Viego',
      win: true,
      kills: 8,
      deaths: 7,
      assists: 9,
      csPerMin: 6.8,
      visionPerMin: 0.6,
      durationMin: 31,
      takeaways: ['Muertes altas (7): revisa tus backs y respeto al jungla rival.'],
    },
  });

  assert.equal(report.hasData, true);
  assert.ok(report.strengths.some((s) => s.title.includes('farmeo')));
  assert.ok(report.improvements.some((i) => i.title.includes('muertes')));
  assert.ok(report.improvements.some((i) => i.title.includes('visión')));
  assert.ok(report.improvements.some((i) => i.title.includes('torres')));
  assert.equal(report.lastMatch?.championName, 'Viego');
});

test('Reactive Spells & Lobby Scouting: recommends Cleanse vs heavy CC and produces actionable enemy tags', async () => {
  const patchService = new PatchSyncService();
  const { recommendSummonerSpells } = await import('../engine/runeAndBuildBuilder.js');
  const spells = recommendSummonerSpells({
    championName: 'Jinx',
    role: 'BOTTOM',
    enemyHasHighHeal: false,
    enemyHeavyCc: true,
    enemyHeavyAp: false,
    enemyHeavyAd: false,
  });
  assert.equal(spells.spell2Id, 1, 'ADC should get Cleanse (1) against heavy CC');
  assert.ok(spells.label.includes('Limpiar'));

  const live = getDemoScenario('jungle_midgame').liveData!;
  const snap = buildGameMathSnapshot(live, patchService);
  assert.ok(Array.isArray(snap.lobbyScouting) && snap.lobbyScouting!.length === 5);
  assert.ok(snap.lobbyScouting!.some((e) => e.tags.some((t) => t.includes('Fed'))));
});

test('Level-1 Starter Items: suggests starter even if player already holds a ward or potion in inventory', () => {
  const patchService = new PatchSyncService();
  const base = getDemoScenario('jungle_midgame').liveData!;
  const lvl1WithPotion: LiveGameData = {
    ...base,
    gameData: { ...base.gameData, gameTime: 25 },
    activePlayer: {
      ...base.activePlayer,
      level: 1,
      currentGold: 450,
    },
    allPlayers: base.allPlayers.map((p) =>
      p.summonerName === base.activePlayer.summonerName
        ? {
            ...p,
            level: 1,
            items: [
              {
                canUse: true,
                consumable: true,
                count: 1,
                displayName: 'Poción de vida',
                itemID: 2003,
                price: 50,
                rawDescription: '',
                rawDisplayName: '',
                slot: 0,
              },
              {
                canUse: true,
                consumable: false,
                count: 1,
                displayName: 'Tótem centinela',
                itemID: 3340,
                price: 0,
                rawDescription: '',
                rawDisplayName: '',
                slot: 6,
              },
            ],
          }
        : p,
    ),
  };

  const snap = buildGameMathSnapshot(lvl1WithPotion, patchService);
  assert.equal(snap.candidateItems[0]?.reasonTag, 'Compra Inicial (Nivel 1)');
  assert.equal(snap.tacticalPlan.flowSteps[0]?.step, '1. COMPRA INICIAL');
  assert.equal(snap.buildRoute[0]?.owned, false);
});

test('computeTowerState parses Season 16 Riot Turret_TOrder/Turret_TChaos_L{0|1|2}_P{2|3} event names accurately', () => {
  const jgBase = getDemoScenario('jungle_midgame').liveData;
  assert.ok(jgBase);
  const s16Data = {
    ...jgBase,
    gameData: { ...jgBase.gameData, gameTime: 1300 },
    events: {
      Events: [
        { EventID: 1, EventName: 'TurretKilled', EventTime: 941, TurretKilled: 'Turret_TChaos_L2_P3_2521511112_0_1073742026' },
        { EventID: 2, EventName: 'TurretKilled', EventTime: 1006, TurretKilled: 'Turret_TOrder_L1_P3_1242677625_0_1073742037' },
        { EventID: 3, EventName: 'TurretKilled', EventTime: 1080, TurretKilled: 'Turret_TChaos_L0_P3_511845594_0_1073742040' },
        { EventID: 4, EventName: 'TurretKilled', EventTime: 1190, TurretKilled: 'Turret_TOrder_L2_P3_1509986696_0_1073741864' },
        { EventID: 5, EventName: 'TurretKilled', EventTime: 1262, TurretKilled: 'Turret_TOrder_L1_P2_1225900006_0_1073741867' },
      ],
    },
  };
  const snap = buildGameMathSnapshot(s16Data, patchService);
  assert.equal(snap.towerState.allyTowersStanding, 8);
  assert.equal(snap.towerState.enemyTowersStanding, 9);
  assert.equal(snap.towerState.byLane.TOP.enemyT1Alive, false);
  assert.equal(snap.towerState.byLane.MIDDLE.allyT1Alive, false);
  assert.equal(snap.towerState.byLane.MIDDLE.allyDown, 2);
  assert.equal(snap.towerState.byLane.BOTTOM.allyT1Alive, false);
  assert.equal(snap.towerState.byLane.BOTTOM.enemyT1Alive, false);
});

test('computeMetaOpScore rewards high WR + Pick + Ban over low-pick OTP outliers', () => {
  const opMeta = computeMetaOpScore({ winRatePct: 52.8, pickRatePct: 14.5, banRatePct: 28.0, opggTier: 0 });
  const nicheOtp = computeMetaOpScore({ winRatePct: 53.0, pickRatePct: 0.6, banRatePct: 0.4, opggTier: 3 });
  assert.ok(opMeta >= 85, `Expected broken S+ meta OP score >= 85, got ${opMeta}`);
  assert.ok(opMeta > nicheOtp + 20, `Expected broken meta (${opMeta}) to clearly beat low-pick OTP (${nicheOtp})`);
});

test('analyzeDraftComposition includes live OP.GG meta champs outside static 63 and picks offensive COUNTER_PICK', () => {
  const baseCs = getDemoScenario('champ_select_demo').champSelect!;
  const topCs = {
    ...baseCs,
    localAssignedPosition: 'TOP' as Role,
    localChampionId: 0,
    localChampionName: 'Sin elegir',
    myTeam: baseCs.myTeam.map((s) => (s.isLocalPlayer ? { ...s, assignedPosition: 'TOP' as Role, championId: 0, championName: 'Sin elegir' } : s)),
    theirTeam: [
      { cellId: 10, championId: 122, championName: 'Darius', assignedPosition: 'UNKNOWN' as Role, spell1Id: 4, spell2Id: 12, isLocalPlayer: false },
    ],
  };

  const fakeOpgg = new OpggMetaService();
  fakeOpgg.isLiveMetaLoaded = () => true;
  fakeOpgg.getLaneMeta = (role) =>
    role === 'TOP'
      ? [
          { championName: 'Ambessa', role: 'TOP', play: 25000, winRatePct: 52.9, pickRatePct: 13.8, banRatePct: 31.2, opggTier: 0, tier: 'S+', rank: 1 },
          { championName: 'Kayle', role: 'TOP', play: 14000, winRatePct: 52.1, pickRatePct: 5.5, banRatePct: 3.1, opggTier: 1, tier: 'S', rank: 2 },
          { championName: 'Darius', role: 'TOP', play: 22000, winRatePct: 51.2, pickRatePct: 9.2, banRatePct: 18.0, opggTier: 1, tier: 'S', rank: 3 },
        ]
      : [];
  fakeOpgg.getChampionLaneMeta = (name, role) => {
    const list = fakeOpgg.getLaneMeta(role ?? 'TOP');
    return list.find((e) => e.championName.toLowerCase() === name.toLowerCase());
  };
  fakeOpgg.getChampionBuild = (name, role) => {
    if (name === 'Darius' && role === 'TOP') {
      return {
        championName: 'Darius',
        role: 'TOP',
        source: 'opgg',
        fetchedAt: new Date().toISOString(),
        starterIds: [1055],
        bootsId: 3047,
        coreItemIds: [3071],
        fourthItemIds: [],
        fifthItemIds: [],
        runePage: null,
        skillOrder: [],
        summonerSpellIds: null,
        weakCounters: [{ championName: 'Kayle', myWinRatePct: 44.8, counterWinRatePct: 55.2, play: 1200 }],
        strongCounters: [{ championName: 'Garen', myWinRatePct: 55.4, counterWinRatePct: 44.6, play: 1500 }],
      } satisfies OpggChampionBuild;
    }
    return null;
  };

  const fakeStats = new PlayerStatsSyncService(patchService);
  fakeStats.getSnapshot = () => ({
    summonerName: 'Tester',
    puuid: 'p1',
    syncedAt: new Date().toISOString(),
    champions: {
      garen: {
        championId: 86,
        championName: 'Garen',
        masteryLevel: 10,
        masteryPoints: 85000,
        recentGames: 6,
        recentWins: 4,
        recentWinratePct: 67,
        avgKda: '5.0/2.0/3.0',
        riftGames: 6,
      },
    },
  });
  fakeStats.getChampionPersonalStats = (n) => fakeStats.getSnapshot()?.champions[n.toLowerCase().replace(/[^a-z0-9]/g, '')];

  const rival = inferEnemyDraftLaneRival(topCs, 'TOP', patchService, fakeOpgg);
  assert.equal(rival?.championName, 'Darius');

  const rec = analyzeDraftComposition(topCs, patchService, fakeStats, fakeOpgg);
  assert.equal(rec.likelyLaneEnemy?.championName, 'Darius');
  assert.ok(rec.suggestedChampions.some((s) => s.name === 'Ambessa' && s.category === 'META_BEST'), 'Ambessa from live OP.GG meta must appear as META_BEST');
  const counterPick = rec.suggestedChampions.find((s) => s.category === 'COUNTER_PICK');
  assert.ok(counterPick, 'Expected offensive COUNTER_PICK against Darius');
  assert.equal(counterPick.name, 'Kayle');
  assert.equal(counterPick.counterMatchupWrPct, 55.2);
  const warning = rec.suggestedChampions.find((s) => s.name === 'Garen');
  assert.equal(warning?.category, 'POOL_WARNING', 'Hard-countered comfort pick Garen must be warned as POOL_WARNING');
  assert.equal(warning?.counteredByEnemyName, 'Darius');
});

test('buildEffectiveChampionPool auto-derives from account history and analyzeChampionPool returns OP suggestedAdditions', () => {
  const fakeStats = new PlayerStatsSyncService(patchService);
  fakeStats.getSnapshot = () => ({
    summonerName: 'Tester',
    puuid: 'p1',
    syncedAt: new Date().toISOString(),
    champions: {
      mordekaiser: { championId: 82, championName: 'Mordekaiser', masteryLevel: 8, masteryPoints: 60000, recentGames: 5, recentWins: 3, recentWinratePct: 60, avgKda: '6/3/5', riftGames: 5 },
      darius: { championId: 122, championName: 'Darius', masteryLevel: 6, masteryPoints: 35000, recentGames: 4, recentWins: 2, recentWinratePct: 50, avgKda: '5/4/3', riftGames: 4 },
    },
  });

  const poolAuto = buildEffectiveChampionPool(
    { mainRoles: ['TOP'], championPool: { TOP: ['Garen'] }, poolCustomizedRoles: [], autoVoiceOnBase: true, recentHistory: [] },
    fakeStats,
    patchService,
  );
  assert.deepEqual(poolAuto.TOP, ['Mordekaiser', 'Darius'], 'Auto pool should derive real account TOP mains');

  const poolPinned = buildEffectiveChampionPool(
    { mainRoles: ['TOP'], championPool: { TOP: ['Ornn'] }, poolCustomizedRoles: ['TOP'], autoVoiceOnBase: true, recentHistory: [] },
    fakeStats,
    patchService,
  );
  assert.deepEqual(poolPinned.TOP, ['Ornn'], 'Customized role must respect user pinned pool');

  const analysis = analyzeChampionPool({ TOP: ['Darius', 'Garen'] }, patchService);
  assert.equal(analysis.TOP.hasAp, false);
  assert.ok(analysis.TOP.suggestedAdditions.length >= 1, 'Pool analyzer must suggest OP meta additions filling gaps');
});

test('buildHomeDashboard demotes low-pick off-role outliers even with stale cached S+ tier', () => {
  const fakeOpgg = new OpggMetaService();
  fakeOpgg.isLiveMetaLoaded = () => true;
  fakeOpgg.getLaneMeta = (role) => {
    if (role === 'BOTTOM') {
      return [
        { championName: "Vel'Koz", role: 'BOTTOM', play: 900, winRatePct: 54.0, pickRatePct: 1.0, banRatePct: 3.0, opggTier: 4, tier: 'S+', rank: 1 },
        { championName: 'Karthus', role: 'BOTTOM', play: 800, winRatePct: 53.0, pickRatePct: 1.0, banRatePct: 1.0, opggTier: 4, tier: 'S+', rank: 2 },
        { championName: 'Jinx', role: 'BOTTOM', play: 18000, winRatePct: 51.0, pickRatePct: 10.0, banRatePct: 3.0, opggTier: 1, tier: 'S', rank: 3 },
      ];
    }
    if (role === 'TOP') {
      return [
        { championName: 'Malphite', role: 'TOP', play: 15000, winRatePct: 51.0, pickRatePct: 7.0, banRatePct: 18.0, opggTier: 1, tier: 'S', rank: 1 },
      ];
    }
    if (role === 'MIDDLE') {
      return [
        { championName: 'Ahri', role: 'MIDDLE', play: 22000, winRatePct: 51.0, pickRatePct: 11.0, banRatePct: 4.0, opggTier: 0, tier: 'S+', rank: 1 },
      ];
    }
    if (role === 'UTILITY') {
      return [
        { championName: 'Thresh', role: 'UTILITY', play: 24000, winRatePct: 51.0, pickRatePct: 13.0, banRatePct: 11.0, opggTier: 1, tier: 'S', rank: 1 },
      ];
    }
    return [];
  };

  const home = buildHomeDashboard(patchService, undefined, fakeOpgg);
  const botList = home.metaTierList.BOTTOM;
  const velkoz = botList.find((c) => c.name === "Vel'Koz");
  const karthus = botList.find((c) => c.name === 'Karthus');
  const jinx = botList.find((c) => c.name === 'Jinx');
  const malphite = home.metaTierList.TOP.find((c) => c.name === 'Malphite');
  const ahri = home.metaTierList.MIDDLE.find((c) => c.name === 'Ahri');
  const thresh = home.metaTierList.UTILITY.find((c) => c.name === 'Thresh');

  assert.ok(velkoz && karthus && jinx && malphite && ahri && thresh);
  assert.notEqual(velkoz.tier, 'S+', "Low-pick Vel'Koz BOT must not keep stale S+ tier");
  assert.notEqual(karthus.tier, 'S+', 'Low-pick Karthus BOT must not keep stale S+ tier');
  assert.equal(botList[0].name, 'Jinx', 'Jinx must lead BOTTOM metaTierList by OP score ahead of 1% pick outliers');
  assert.ok((jinx.metaOpScore ?? 0) > (velkoz.metaOpScore ?? 0));
  assert.ok((jinx.metaOpScore ?? 0) > (karthus.metaOpScore ?? 0));
  assert.ok((ahri.metaOpScore ?? 0) > (velkoz.metaOpScore ?? 0));
  assert.ok((malphite.metaOpScore ?? 0) > (velkoz.metaOpScore ?? 0));
  assert.ok((thresh.metaOpScore ?? 0) > (velkoz.metaOpScore ?? 0));
});

test('analyzeDraftComposition returns expanded 10-12 grid options with clean non-repetitive shortWhy and accurate CC tags', () => {
  const cs = getDemoScenario('champ_select_demo').champSelect!;
  const rec = analyzeDraftComposition(cs, patchService);
  assert.ok(
    rec.suggestedChampions.length >= 10 && rec.suggestedChampions.length <= 12,
    `Expected 10-12 grid options in Champ Select, got ${rec.suggestedChampions.length}`,
  );
  for (const s of rec.suggestedChampions) {
    assert.equal(
      /OP \d+ · \d+% WR/.test(s.shortWhy),
      false,
      `shortWhy for ${s.name} must not repeat raw OP/WR stat block: "${s.shortWhy}"`,
    );
    assert.ok(s.tags.length >= 1 && s.tags.length <= 3);
  }
});

test('Jhin 13/1 vs triple AD protects Core 1-3, never injects Death Dance (6333), and logs decisionNotes', () => {
  const mkItem = (itemID: number, displayName: string, slot: number, price: number) => ({
    itemID,
    count: 1,
    displayName,
    slot,
    price,
    canUse: false,
    consumable: false,
    rawDescription: '',
    rawDisplayName: displayName,
  });
  const jhinLive: LiveGameData = {
    activePlayer: {
      championStats: {
        attackDamage: 320,
        abilityPower: 0,
        armor: 65,
        magicResist: 42,
        attackSpeed: 0.9,
        moveSpeed: 390,
        currentHealth: 1500,
        maxHealth: 1650,
        resourceValue: 400,
        resourceMax: 700,
      },
      currentGold: 1850,
      level: 14,
      riotIdGameName: 'FornitoGonzalezz',
      summonerName: 'FornitoGonzalezz',
      abilities: {
        Q: { abilityLevel: 5 },
        W: { abilityLevel: 4 },
        E: { abilityLevel: 2 },
        R: { abilityLevel: 2 },
      },
    },
    allPlayers: [
      {
        championName: 'Jhin',
        isBot: false,
        rawChampionName: 'game_character_displayname_Jhin',
        skinID: 0,
        isDead: false,
        items: [
          mkItem(6676, 'The Collector', 0, 3000),
          mkItem(3153, 'Blade of the Ruined King', 1, 3200),
          mkItem(3009, 'Boots of Swiftness', 2, 1000),
        ],
        level: 14,
        position: 'BOTTOM',
        respawnTimer: 0,
        scores: { assists: 5, creepScore: 176, deaths: 1, kills: 13, wardScore: 12 },
        summonerName: 'FornitoGonzalezz',
        riotIdGameName: 'FornitoGonzalezz',
        team: 'ORDER',
      },
      { championName: 'Mordekaiser', isBot: false, rawChampionName: 'Mordekaiser', skinID: 0, isDead: false, items: [mkItem(3116, 'Rylai', 0, 2600)], level: 16, position: 'TOP', respawnTimer: 0, scores: { assists: 1, creepScore: 157, deaths: 3, kills: 3, wardScore: 8 }, summonerName: 'E1', team: 'CHAOS' },
      { championName: 'Master Yi', isBot: false, rawChampionName: 'MasterYi', skinID: 0, isDead: false, items: [mkItem(3153, 'BotRK', 0, 3200), mkItem(3091, 'Wits End', 1, 2800)], level: 12, position: 'JUNGLE', respawnTimer: 0, scores: { assists: 0, creepScore: 130, deaths: 8, kills: 1, wardScore: 5 }, summonerName: 'E2', team: 'CHAOS' },
      { championName: 'Caitlyn', isBot: false, rawChampionName: 'Caitlyn', skinID: 0, isDead: false, items: [mkItem(3031, 'IE', 0, 3400), mkItem(3036, 'LDR', 1, 3100)], level: 15, position: 'MIDDLE', respawnTimer: 0, scores: { assists: 1, creepScore: 205, deaths: 4, kills: 4, wardScore: 10 }, summonerName: 'E3', team: 'CHAOS' },
      { championName: 'Twitch', isBot: false, rawChampionName: 'Twitch', skinID: 0, isDead: false, items: [mkItem(3153, 'BotRK', 0, 3200), mkItem(3085, 'Runaan', 1, 2650)], level: 12, position: 'BOTTOM', respawnTimer: 0, scores: { assists: 1, creepScore: 175, deaths: 5, kills: 4, wardScore: 6 }, summonerName: 'E4', team: 'CHAOS' },
      { championName: 'Seraphine', isBot: false, rawChampionName: 'Seraphine', skinID: 0, isDead: false, items: [mkItem(3116, 'Rylai', 0, 2600)], level: 11, position: 'UTILITY', respawnTimer: 0, scores: { assists: 4, creepScore: 47, deaths: 8, kills: 2, wardScore: 22 }, summonerName: 'E5', team: 'CHAOS' },
    ],
    events: { Events: [] },
    gameData: { gameMode: 'CLASSIC', gameTime: 1680, mapName: 'Map11', mapNumber: 11 },
  };

  const jhinOpgg: OpggChampionBuild = {
    championName: 'Jhin',
    role: 'BOTTOM',
    source: 'opgg',
    fetchedAt: new Date().toISOString(),
    starterIds: [1055, 2003],
    bootsId: 3009,
    coreItemIds: [6676, 3153, 3031],
    fourthItemIds: [3036, 3072],
    fifthItemIds: [3072, 3142],
    runePage: null,
    skillOrder: ['Q', 'W', 'E', 'Q', 'Q', 'R', 'Q', 'W', 'Q', 'W', 'R', 'W', 'W', 'E', 'E'],
    summonerSpellIds: [4, 21],
    weakCounters: [],
  };

  const threat = {
    ...computeThreatAnalysis(jhinLive, patchService),
    adThreatPct: 70,
    apThreatPct: 30,
  };
  const notes: DecisionNote[] = [];
  const route = computeBuildRoute(jhinLive, patchService, 'BOTTOM', threat, jhinOpgg, { decisionNotesOut: notes });
  const itemIds = route.map((s) => s.itemId);

  assert.equal(itemIds.includes(6333), false, 'Ranged crit ADC Jhin must NEVER receive Death Dance (6333)');
  assert.ok(itemIds.includes(3026), 'Snowballing ranged crit ADC Jhin should inject Guardian Angel (3026) in Late slot');
  const ieIdx = itemIds.indexOf(3031);
  assert.ok(ieIdx >= 0 && ieIdx <= 4, 'Infinity Edge (3031) must remain in Core 1-3');
  assert.ok(notes.some((n) => n.kind === 'BUILD' && n.detail.includes('6333') && n.detail.includes('snowball')));

  // Verify melee AD bruiser still keeps 6333 as valid Anti-AD
  const wwScenario = getDemoScenario('jungle_midgame').liveData!;
  const wwThreat = {
    ...computeThreatAnalysis(wwScenario, patchService),
    adThreatPct: 72,
    apThreatPct: 28,
    needsAntiHeal: false,
  };
  const wwNotes: DecisionNote[] = [];
  const wwRoute = computeBuildRoute(wwScenario, patchService, 'JUNGLE', wwThreat, null, { decisionNotesOut: wwNotes });
  assert.ok(
    wwRoute.some((s) => s.itemId === 6333),
    'Melee AD bruiser Warwick should still receive Death Dance (6333) vs 72% AD',
  );
});

test('Skill order preserves real 2-point Lv 3 patterns (GP Q-E-Q-W) and adapts runes/starters per 1v1 matchup', () => {
  // 1. Preserve OP.GG exact early order (no flattening to Q-E-W!)
  const opggGpOrder: Array<'Q' | 'W' | 'E' | 'R'> = [
    'Q', 'E', 'Q', 'W', 'Q', 'R', 'Q', 'E', 'Q', 'E', 'R', 'E', 'E', 'W', 'W',
  ];
  const gpPlan = buildSkillOrderPlan('Gangplank', 'TOP', 2, { Q: { abilityLevel: 1 }, E: { abilityLevel: 1 }, W: { abilityLevel: 0 }, R: { abilityLevel: 0 } }, undefined, ['Q', 'E'], opggGpOrder);
  assert.equal(gpPlan.levels1to18[2].key, 'Q', 'Level 3 must recommend second point in Q (Q-E-Q-W)');
  assert.equal(gpPlan.levels1to18[3].key, 'W', 'Level 4 must unlock W after Q-E-Q');

  // 2. Curated matchup override: GP vs Darius (Q-E-Q-W) and Malphite vs Tryndamere (W/E max)
  const gpVsDarius = buildSkillOrderPlan('Gangplank', 'TOP', 0, undefined, undefined, undefined, undefined, 'Darius', classifyLaneOpponentArchetype('Darius', patchService));
  assert.equal(gpVsDarius.levels1to18[2].key, 'Q');
  assert.ok(gpVsDarius.matchupNote && gpVsDarius.matchupNote.length > 5);

  const malphVsTrynd = buildSkillOrderPlan('Malphite', 'TOP', 0, undefined, undefined, undefined, undefined, 'Tryndamere', classifyLaneOpponentArchetype('Tryndamere', patchService));
  assert.equal(malphVsTrynd.maxOrder[1], 'W', 'Malphite vs AD melee Tryndamere should max W first');

  // 3. Rune & starter 1v1 adaptation: Bone Plating (8473) -> Second Wind (8444) + Doran's Shield vs Ranged Poke (Teemo)
  const ornnVsTeemo = buildChampionRuneAndItemSetup(
    {
      championName: 'Ornn',
      role: 'TOP',
      enemyHasHighHeal: false,
      enemyHeavyCc: false,
      enemyHeavyAp: false,
      enemyHeavyAd: false,
      opggBuild: {
        championName: 'Ornn',
        role: 'TOP',
        source: 'opgg',
        fetchedAt: new Date().toISOString(),
        starterIds: [1055, 2003],
        bootsId: 3047,
        coreItemIds: [3068, 3075],
        fourthItemIds: [],
        fifthItemIds: [],
        runePage: {
          primaryStyleId: 8400,
          subStyleId: 8300,
          selectedPerkIds: [8437, 8446, 8473, 8451, 8304, 8345, 5007, 5001, 5001],
        },
        skillOrder: [],
        summonerSpellIds: [4, 12],
        weakCounters: [],
      },
      opponentChampion: 'Teemo',
      opponentArchetype: classifyLaneOpponentArchetype('Teemo', patchService),
    },
    patchService,
  );
  assert.ok(ornnVsTeemo.runePage.selectedPerkIds.includes(8444), 'Expected Second Wind (8444) vs Teemo poke');
  assert.equal(ornnVsTeemo.runePage.selectedPerkIds.includes(8473), false, 'Bone Plating (8473) must be swapped out vs Teemo poke');
  assert.ok(ornnVsTeemo.buildPlan.starterIds.includes(1054), 'Expected Doran Shield (1054) vs Teemo poke');
  assert.ok(ornnVsTeemo.decisionNotes && ornnVsTeemo.decisionNotes.some((n) => n.includes('8444')));

  // 4. Winrate-weighted variant selector ignores 5-game fluke over 500-game solid variant
  const picked = pickBestVariantByWinrate(
    [
      { ids: [1111], win: 5, play: 5 },     // 100% WR, tiny sample
      { ids: [2222], win: 250, play: 500 }, // 50% WR, solid sample
      { ids: [3333], win: 270, play: 500 }, // 54% WR, solid sample -> winner!
    ],
    {},
    80,
  );
  assert.deepEqual(picked?.ids, [3333]);
});

test('computeDynamicTacticalEvents detects Fog-of-War jungler CS jump, overextension, and rival Lv 6 spike', () => {
  const baseLive = getDemoScenario('top_earlygame').liveData!;
  const live: LiveGameData = JSON.parse(JSON.stringify(baseLive)) as LiveGameData;
  live.gameData.gameTime = 380;

  const activeName = live.activePlayer.riotIdGameName || live.activePlayer.summonerName;
  const me = live.allPlayers.find((p) => p.riotIdGameName === activeName || p.summonerName === live.activePlayer.summonerName)!;
  me.level = 5;
  me.scores.creepScore = 48;
  live.activePlayer.championStats.currentHealth = 350;
  live.activePlayer.championStats.maxHealth = 1000;
  live.activePlayer.championStats.resourceValue = 80;
  live.activePlayer.championStats.resourceMax = 600;

  const enemies = live.allPlayers.filter((p) => p.team !== me.team);
  const eRoles = resolveTeamRoles(enemies, patchService);
  const eJgl = enemies.find((p) => eRoles.get(p) === 'JUNGLE')!;
  const eTop = enemies.find((p) => eRoles.get(p) === 'TOP')!;
  eJgl.isDead = false;
  eJgl.scores.creepScore = 16;
  eTop.level = 5;

  const tracker: LiveTrackerContext = {
    telemetry: {
      championName: me.championName,
      lastGameTimeSec: 370,
      myCsSamples: [{ t: 370, cs: 42, hpRatio: 0.8, manaRatio: 0.7 }],
      enemySnapshots: {
        [eJgl.championName.toLowerCase().replace(/[^a-z0-9]/g, '')]: {
          championName: eJgl.championName,
          role: 'JUNGLE',
          lastCs: 16,
          lastCsChangedAt: 320,
          lastItemGold: 0,
          lastItemChangedAt: 320,
          lastLevel: 5,
          wasDead: false,
        },
        [eTop.championName.toLowerCase().replace(/[^a-z0-9]/g, '')]: {
          championName: eTop.championName,
          role: 'TOP',
          lastCs: 40,
          lastCsChangedAt: 365,
          lastItemGold: 0,
          lastItemChangedAt: 300,
          lastLevel: 5,
          wasDead: false,
        },
      },
      myPrevLevel: 5,
      rivalPrevLevel: 5,
      lastSpottedJglAt: 280,
      lastSpottedJglCs: 12,
      firedEventCooldowns: {},
    },
  };

  // Tick 1: Enemy jungler still missing in fog (CS unchanged 16) + fast push (+6 CS in 10s) + low HP/mana -> OVEREXTENDED
  const gankRisk = {
    applicable: true,
    level: 'MEDIUM' as const,
    scorePct: 50,
    enemyJunglerName: eJgl.championName,
    enemyJunglerIconUrl: null,
    enemyJunglerDead: false,
    enemyJunglerRespawnSec: 0,
    headline: '',
    actionTip: '',
    reasons: [],
    voiceWarning: null,
  };
  const basePlan = {
    shouldBackNow: false,
    backReasonShort: '',
    flowSteps: [],
    visualRouteTitle: '',
    visualRouteType: 'combos' as const,
    goalBanner: { leftBadge: '', leftText: '', rightBadge: '', tone: 'ok' as const },
    voiceCue: '',
  };
  const laneDeltas = computeLanePowerDeltas(live, patchService, 'TOP');

  const eventsOverext = computeDynamicTacticalEvents({
    liveData: live,
    me,
    myRole: 'TOP',
    laneDeltas,
    gankRisk,
    objectiveTimers: [],
    tacticalPlan: basePlan,
    patchService,
    tracker,
  });
  assert.ok(eventsOverext.some((e) => e.category === 'OVEREXTENDED'), 'Expected OVEREXTENDED on +6 CS in 10s with low HP/mana and missing JG');

  // Tick 2: Enemy jungler jumps CS (16 -> 20) in fog + rival hits Lv 6 -> JUNGLER_SPOTTED & LEVEL_SPIKE_RIVAL
  live.gameData.gameTime = 381;
  eJgl.scores.creepScore = 20;
  eTop.level = 6;
  const events1 = computeDynamicTacticalEvents({
    liveData: live,
    me,
    myRole: 'TOP',
    laneDeltas,
    gankRisk,
    objectiveTimers: [],
    tacticalPlan: basePlan,
    patchService,
    tracker,
  });

  assert.ok(events1.some((e) => e.category === 'JUNGLER_SPOTTED'), 'Expected JUNGLER_SPOTTED on CS jump 16->20');
  assert.ok(events1.some((e) => e.category === 'LEVEL_SPIKE_RIVAL'), 'Expected LEVEL_SPIKE_RIVAL on rival hitting Lv 6');

  // Tick 3: Next tick right after must respect cooldowns (no duplicate spam!)
  live.gameData.gameTime = 383;
  const events2 = computeDynamicTacticalEvents({
    liveData: live,
    me,
    myRole: 'TOP',
    laneDeltas,
    gankRisk,
    objectiveTimers: [],
    tacticalPlan: basePlan,
    patchService,
    tracker,
  });
  assert.equal(events2.length, 0, 'Repeated tick inside cooldown must emit zero duplicate Rally voice events');
});

test('Seraphine Support never gets Tear (3070) as a Late Core slot or re-buy prompt, and Enchanter/AP Supports get Morello (3165) instead of Thornmail (3075)', () => {
  const mk = (itemID: number, displayName: string, slot: number, price: number) => ({
    itemID,
    count: 1,
    displayName,
    slot,
    price,
    canUse: false,
    consumable: false,
    rawDescription: '',
    rawDisplayName: displayName,
  });

  const seraLive: LiveGameData = {
    activePlayer: {
      championStats: {
        attackDamage: 65,
        abilityPower: 180,
        armor: 55,
        magicResist: 40,
        attackSpeed: 0.7,
        moveSpeed: 380,
        currentHealth: 1300,
        maxHealth: 1400,
        resourceValue: 900,
        resourceMax: 1100,
      },
      currentGold: 4500,
      level: 11,
      riotIdGameName: 'SeraTester',
      summonerName: 'SeraTester',
      abilities: { Q: { abilityLevel: 5 }, W: { abilityLevel: 3 }, E: { abilityLevel: 1 }, R: { abilityLevel: 2 } },
    },
    allPlayers: [
      {
        championName: 'Seraphine',
        isBot: false,
        rawChampionName: 'Seraphine',
        skinID: 0,
        isDead: false,
        items: [
          mk(3870, 'Dream Maker', 0, 400),
          mk(3158, 'Ionian Boots', 1, 900),
          mk(3107, 'Redemption', 2, 2300),
          mk(3040, 'Seraphs Embrace', 3, 2900),
        ],
        level: 11,
        position: 'UTILITY',
        respawnTimer: 0,
        scores: { assists: 14, creepScore: 28, deaths: 1, kills: 3, wardScore: 34 },
        summonerName: 'SeraTester',
        riotIdGameName: 'SeraTester',
        team: 'ORDER',
      },
      {
        championName: 'Warwick',
        isBot: false,
        rawChampionName: 'Warwick',
        skinID: 0,
        isDead: false,
        items: [mk(3153, 'BotRK', 0, 3200)],
        level: 12,
        position: 'JUNGLE',
        respawnTimer: 0,
        scores: { assists: 2, creepScore: 140, deaths: 2, kills: 6, wardScore: 8 },
        summonerName: 'EnemyWW',
        team: 'CHAOS',
      },
    ],
    events: { Events: [] },
    gameData: { gameMode: 'CLASSIC', gameTime: 1088, mapName: 'Map11', mapNumber: 11 },
  };

  // Real OP.GG shape where 3070 (Tear 400g) & 3040 (stacked Seraph's) appear in coreItemIds
  const seraOpgg: OpggChampionBuild = {
    championName: 'Seraphine',
    role: 'UTILITY',
    source: 'opgg',
    fetchedAt: new Date().toISOString(),
    starterIds: [2003, 2003],
    bootsId: 3158,
    coreItemIds: [3070, 3040, 3107, 3190],
    fourthItemIds: [3222, 3116],
    fifthItemIds: [3116, 3157],
    runePage: null,
    skillOrder: [],
    summonerSpellIds: [4, 7],
    weakCounters: [],
  };

  const threatHighHeal = {
    ...computeThreatAnalysis(seraLive, patchService),
    needsAntiHeal: true,
    antiHealReason: 'Alta curación en Warwick.',
  };

  const seraRoute = computeBuildRoute(seraLive, patchService, 'UTILITY', threatHighHeal, seraOpgg);
  const routeIds = seraRoute.map((s) => s.itemId);

  assert.equal(routeIds.includes(3070), false, 'Tear (3070, 400g) must NEVER occupy a main Legendary slot in buildRoute');
  assert.equal(routeIds.includes(3075), false, 'Seraphine Support must NEVER receive Thornmail (3075)');
  assert.equal(routeIds.includes(3165), true, 'Seraphine Support vs high healing must receive Morellonomicon (3165)');

  const candidates = computeCandidateItems(seraLive, patchService, 'UTILITY', threatHighHeal, seraRoute, seraOpgg);
  const candIds = candidates.map((c) => c.itemId);
  assert.equal(candIds.includes(3070), false, 'Compra ahora must NEVER ask to re-buy Tear (3070) after owning/stacking Seraphs (3040)');
  assert.equal(candIds.includes(3076), false, 'Seraphine Support must NEVER receive Bramble Vest (3076)');
  assert.equal(candIds.includes(3916), true, 'Seraphine Support urgent 800g anti-heal must be Oblivion Orb (3916)');

  // Also verify pureILITY Enchanter (Lulu) gets Morello (3165) & Oblivion Orb (3916), while Tank Support (Leona) gets Thornmail (3075)
  const luluLive: LiveGameData = JSON.parse(JSON.stringify(seraLive)) as LiveGameData;
  luluLive.allPlayers[0].championName = 'Lulu';
  luluLive.allPlayers[0].items = [mk(3870, 'Dream Maker', 0, 400), mk(3158, 'Ionian', 1, 900)];
  const luluRoute = computeBuildRoute(luluLive, patchService, 'UTILITY', threatHighHeal, null);
  assert.equal(luluRoute.some((s) => s.itemId === 3075), false, 'Lulu Support must NOT get Thornmail (3075)');
  assert.equal(luluRoute.some((s) => s.itemId === 3165), true, 'Lulu Support vs healing must get Morellonomicon (3165)');

  const leonaLive: LiveGameData = JSON.parse(JSON.stringify(seraLive)) as LiveGameData;
  leonaLive.allPlayers[0].championName = 'Leona';
  leonaLive.allPlayers[0].items = [mk(3869, 'Celestial', 0, 400), mk(3111, 'Mercs', 1, 1250)];
  const leonaRoute = computeBuildRoute(leonaLive, patchService, 'UTILITY', threatHighHeal, null);
  assert.equal(leonaRoute.some((s) => s.itemId === 3075), true, 'Tank Support Leona SHOULD get Thornmail (3075) vs healing');
});






