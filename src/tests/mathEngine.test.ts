import assert from 'node:assert/strict';
import test from 'node:test';
import { hasMutualExclusivityConflict } from '../engine/itemExclusivity.js';
import {
  analyzeDraftComposition,
  buildDeterministicFallbackAdvice,
  buildGameMathSnapshot,
  buildHomeDashboard,
  computeBuildRoute,
  computeCandidateItems,
  computeLanePowerDeltas,
  computeThreatAnalysis,
} from '../engine/mathEngine.js';
import { getOrderedChampionBuildPlan } from '../engine/runeAndBuildBuilder.js';
import { buildSkillOrderPlan } from '../engine/skillOrderBuilder.js';
import { getDemoScenario } from '../services/mockScenarios.js';
import { parseOpggConstructorText } from '../services/opggMetaService.js';
import { PatchSyncService } from '../services/patchSync.js';
import { PlayerStatsSyncService } from '../services/playerStatsSync.js';
import type { LiveGameData, Role } from '../types/lol.js';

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






