import type { LcuChampSelectState, LiveGameData, LiveItem, LivePlayer } from '../types/lol.js';

export type DemoScenarioName = 'jungle_midgame' | 'support_midgame' | 'top_earlygame' | 'champ_select_demo';

function mkItem(itemID: number, displayName: string, price: number, slot: number): LiveItem {
  return {
    canUse: false,
    consumable: false,
    count: 1,
    displayName,
    itemID,
    price,
    rawDescription: '',
    rawDisplayName: displayName,
    slot,
  };
}

function mkPlayer(
  championName: string,
  position: string,
  team: 'ORDER' | 'CHAOS',
  level: number,
  k: number,
  d: number,
  a: number,
  cs: number,
  items: LiveItem[],
  summonerName: string,
): LivePlayer {
  return {
    championName,
    isBot: false,
    isDead: false,
    items,
    level,
    position,
    rawChampionName: championName,
    respawnTimer: 0,
    scores: { kills: k, deaths: d, assists: a, creepScore: cs, wardScore: 12 },
    skinID: 0,
    summonerName,
    riotIdGameName: summonerName,
    team,
  };
}

export function getDemoScenario(name: DemoScenarioName): {
  liveData: LiveGameData | null;
  champSelect: LcuChampSelectState | null;
} {
  if (name === 'jungle_midgame') {
    const liveData: LiveGameData = {
      activePlayer: {
        championStats: {
          abilityPower: 0,
          armor: 72,
          attackDamage: 158,
          attackSpeed: 1.28,
          currentHealth: 1620,
          magicResist: 48,
          maxHealth: 1650,
          moveSpeed: 390,
          resourceMax: 0,
          resourceValue: 0,
        },
        currentGold: 1450,
        level: 10,
        summonerName: 'TuJugador',
        riotIdGameName: 'TuJugador',
        abilities: {
          Q: { abilityLevel: 5, displayName: 'Espada del Rey Arruinado' },
          W: { abilityLevel: 1, displayName: 'Fauces Espectrales' },
          E: { abilityLevel: 2, displayName: 'Sendero Arruinado' },
          R: { abilityLevel: 1, displayName: 'Rompecorazones' },
        },
      },
      allPlayers: [
        // ORDER (Allies)
        mkPlayer('Garen', 'TOP', 'ORDER', 9, 0, 4, 1, 88, [mkItem(3078, 'Fuerza de la Trinidad', 3333, 0)], 'AllyTop'),
        mkPlayer('Viego', 'JUNGLE', 'ORDER', 10, 3, 2, 4, 92, [mkItem(3153, 'Espada del Rey Arruinado', 3200, 0)], 'TuJugador'),
        mkPlayer('Ahri', 'MIDDLE', 'ORDER', 10, 2, 3, 2, 108, [mkItem(3020, 'Botas de Hechicero', 1100, 0)], 'AllyMid'),
        mkPlayer('Jinx', 'BOTTOM', 'ORDER', 9, 2, 1, 3, 114, [mkItem(3006, 'Grebas de Berserker', 1100, 0), mkItem(3031, 'Filo del Infinito', 3600, 1)], 'AllyAdc'),
        mkPlayer('Nautilus', 'UTILITY', 'ORDER', 8, 0, 2, 5, 18, [mkItem(3190, 'Medallón de los Solari', 2200, 0)], 'AllySup'),
        // CHAOS (Enemies)
        mkPlayer(
          'Darius',
          'TOP',
          'CHAOS',
          11,
          4,
          0,
          1,
          118,
          [mkItem(3078, 'Fuerza de la Trinidad', 3333, 0), mkItem(3047, 'Punteras de Acero Revestidas', 1200, 1), mkItem(3053, 'Calibrador de Sterak', 3200, 2)],
          'EnemyTop',
        ),
        mkPlayer('Lee Sin', 'JUNGLE', 'CHAOS', 9, 2, 2, 3, 84, [mkItem(6610, 'Cielo Desgarrado', 3100, 0)], 'EnemyJgl'),
        mkPlayer(
          'Vladimir',
          'MIDDLE',
          'CHAOS',
          11,
          5,
          1,
          3,
          126,
          [mkItem(3152, 'Cinturón Cohete Hextech', 2600, 0), mkItem(3020, 'Botas de Hechicero', 1100, 1), mkItem(3135, 'Báculo del Vacío', 3000, 2)],
          'EnemyMid',
        ),
        mkPlayer('Caitlyn', 'BOTTOM', 'CHAOS', 9, 2, 2, 2, 112, [mkItem(3031, 'Filo del Infinito', 3600, 0)], 'EnemyAdc'),
        mkPlayer('Lux', 'UTILITY', 'CHAOS', 8, 1, 2, 4, 20, [mkItem(3020, 'Botas de Hechicero', 1100, 0)], 'EnemySup'),
      ],
      events: {
        Events: [
          { EventID: 1, EventName: 'DragonKill', EventTime: 425, DragonType: 'Infernal' },
          { EventID: 2, EventName: 'HordeKill', EventTime: 610 },
          { EventID: 3, EventName: 'TurretKilled', EventTime: 780, TurretKilled: 'Turret_T1_L_03_A' },
        ],
      },
      gameData: {
        gameMode: 'CLASSIC',
        gameTime: 860, // 14:20
        mapName: 'Map11',
        mapNumber: 11,
      },
    };
    return { liveData, champSelect: null };
  }

  if (name === 'support_midgame') {
    const liveData: LiveGameData = {
      activePlayer: {
        championStats: {
          abilityPower: 0,
          armor: 98,
          attackDamage: 72,
          attackSpeed: 0.78,
          currentHealth: 1750,
          magicResist: 54,
          maxHealth: 1780,
          moveSpeed: 385,
          resourceMax: 720,
          resourceValue: 690,
        },
        currentGold: 1150,
        level: 10,
        summonerName: 'TuJugador',
        riotIdGameName: 'TuJugador',
        abilities: {
          Q: { abilityLevel: 5, displayName: 'Sentencia de Muerte' },
          W: { abilityLevel: 1, displayName: 'Pasaje Oscuro' },
          E: { abilityLevel: 2, displayName: 'Despellejar' },
          R: { abilityLevel: 1, displayName: 'La Caja' },
        },
      },
      allPlayers: [
        // ORDER (Allies)
        mkPlayer('Ornn', 'TOP', 'ORDER', 12, 2, 2, 4, 134, [mkItem(3065, 'Rostro Espiritual', 2700, 0)], 'AllyTop'),
        mkPlayer('Vi', 'JUNGLE', 'ORDER', 11, 3, 3, 5, 108, [mkItem(3078, 'Fuerza de la Trinidad', 3333, 0)], 'AllyJgl'),
        mkPlayer('Syndra', 'MIDDLE', 'ORDER', 11, 1, 5, 2, 128, [mkItem(3020, 'Botas de Hechicero', 1100, 0)], 'AllyMid'),
        mkPlayer('Jinx', 'BOTTOM', 'ORDER', 11, 4, 1, 3, 152, [mkItem(3031, 'Filo del Infinito', 3600, 0), mkItem(3006, 'Grebas de Berserker', 1100, 1)], 'AllyAdc'),
        mkPlayer('Thresh', 'UTILITY', 'ORDER', 10, 1, 2, 9, 22, [mkItem(3158, 'Botas Jonias de la Lucidez', 900, 0)], 'TuJugador'),
        // CHAOS (Enemies)
        mkPlayer('Malphite', 'TOP', 'CHAOS', 12, 2, 2, 3, 130, [mkItem(3110, 'Corazón de Hielo', 2500, 0)], 'EnemyTop'),
        mkPlayer('Kayn', 'JUNGLE', 'CHAOS', 11, 3, 3, 4, 114, [mkItem(3071, 'Cuchilla Oscura', 3000, 0)], 'EnemyJgl'),
        mkPlayer(
          'Zed',
          'MIDDLE',
          'CHAOS',
          13,
          6,
          1,
          2,
          155,
          [mkItem(3047, 'Punteras de Acero Revestidas', 1200, 0), mkItem(3142, 'Filo Fantasmal de Youmuu', 2800, 1), mkItem(3071, 'Cuchilla Oscura', 3000, 2)],
          'EnemyMid',
        ),
        mkPlayer('Ezreal', 'BOTTOM', 'CHAOS', 11, 2, 3, 3, 138, [mkItem(3078, 'Fuerza de la Trinidad', 3333, 0)], 'EnemyAdc'),
        mkPlayer('Karma', 'UTILITY', 'CHAOS', 10, 1, 3, 6, 24, [mkItem(3107, 'Redención', 2300, 0)], 'EnemySup'),
      ],
      events: {
        Events: [
          { EventID: 1, EventName: 'DragonKill', EventTime: 520, DragonType: 'Ocean' },
          { EventID: 2, EventName: 'HeraldKill', EventTime: 920 },
          { EventID: 3, EventName: 'TurretKilled', EventTime: 860, TurretKilled: 'Turret_T1_C_03_A' },
          { EventID: 4, EventName: 'TurretKilled', EventTime: 980, TurretKilled: 'Turret_T2_R_03_A' },
        ],
      },
      gameData: {
        gameMode: 'CLASSIC',
        gameTime: 1090, // 18:10
        mapName: 'Map11',
        mapNumber: 11,
      },
    };
    return { liveData, champSelect: null };
  }

  if (name === 'top_earlygame') {
    const liveData: LiveGameData = {
      activePlayer: {
        championStats: {
          abilityPower: 0,
          armor: 46,
          attackDamage: 74,
          attackSpeed: 0.68,
          currentHealth: 780,
          magicResist: 34,
          maxHealth: 880,
          moveSpeed: 330,
          resourceMax: 420,
          resourceValue: 310,
        },
        currentGold: 1150,
        level: 3,
        summonerName: 'TuJugador',
        riotIdGameName: 'TuJugador',
        abilities: {
          Q: { abilityLevel: 1, displayName: 'Carga Corrosiva' },
          W: { abilityLevel: 1, displayName: 'Purga' },
          E: { abilityLevel: 0, displayName: 'Desdén' },
          R: { abilityLevel: 0, displayName: 'Miedo de Ultratumba' },
        },
      },
      allPlayers: [
        mkPlayer('Urgot', 'TOP', 'ORDER', 3, 0, 0, 0, 30, [mkItem(1054, 'Escudo de Doran', 450, 0)], 'TuJugador'),
        mkPlayer('Viego', 'JUNGLE', 'ORDER', 3, 1, 0, 0, 24, [mkItem(1101, 'Cría de Garras', 450, 0)], 'AllyJgl'),
        mkPlayer('Ahri', 'MIDDLE', 'ORDER', 3, 0, 0, 1, 28, [mkItem(1056, 'Anillo de Doran', 400, 0)], 'AllyMid'),
        mkPlayer('Jinx', 'BOTTOM', 'ORDER', 2, 1, 0, 0, 25, [mkItem(1055, 'Espada de Doran', 450, 0)], 'AllyAdc'),
        mkPlayer('Thresh', 'UTILITY', 'ORDER', 2, 0, 0, 1, 5, [mkItem(3865, 'Atlas Mundial', 400, 0)], 'AllySup'),
        mkPlayer('Darius', 'TOP', 'CHAOS', 3, 0, 0, 0, 29, [mkItem(1055, 'Espada de Doran', 450, 0)], 'EnemyTop'),
        mkPlayer('Lee Sin', 'JUNGLE', 'CHAOS', 3, 0, 1, 0, 20, [mkItem(1101, 'Cría de Garras', 450, 0)], 'EnemyJgl'),
        mkPlayer('Vladimir', 'MIDDLE', 'CHAOS', 3, 0, 0, 0, 26, [mkItem(1054, 'Escudo de Doran', 450, 0)], 'EnemyMid'),
        mkPlayer('Caitlyn', 'BOTTOM', 'CHAOS', 2, 0, 1, 0, 22, [mkItem(1055, 'Espada de Doran', 450, 0)], 'EnemyAdc'),
        mkPlayer('Lux', 'UTILITY', 'CHAOS', 2, 0, 0, 0, 4, [mkItem(3865, 'Atlas Mundial', 400, 0)], 'EnemySup'),
      ],
      events: { Events: [] },
      gameData: {
        gameMode: 'CLASSIC',
        gameTime: 250, // 4:10
        mapName: 'Map11',
        mapNumber: 11,
      },
    };
    return { liveData, champSelect: null };
  }

  // champ_select_demo: equipo full AD sin frontline
  const champSelect: LcuChampSelectState = {
    active: true,
    phase: 'ChampSelect',
    localPlayerCellId: 1,
    localAssignedPosition: 'JUNGLE',
    localChampionId: 234,
    localChampionName: 'Viego',
    localChampionLocked: true,
    myTeam: [
      { cellId: 0, championId: 122, championName: 'Darius', assignedPosition: 'TOP', spell1Id: 4, spell2Id: 6, isLocalPlayer: false },
      { cellId: 1, championId: 234, championName: 'Viego', assignedPosition: 'JUNGLE', spell1Id: 4, spell2Id: 11, isLocalPlayer: true },
      { cellId: 2, championId: 238, championName: 'Zed', assignedPosition: 'MIDDLE', spell1Id: 4, spell2Id: 14, isLocalPlayer: false },
      { cellId: 3, championId: 222, championName: 'Jinx', assignedPosition: 'BOTTOM', spell1Id: 4, spell2Id: 7, isLocalPlayer: false },
      { cellId: 4, championId: 16, championName: 'Soraka', assignedPosition: 'UTILITY', spell1Id: 4, spell2Id: 3, isLocalPlayer: false },
    ],
    theirTeam: [
      { cellId: 5, championId: 54, championName: 'Malphite', assignedPosition: 'TOP', spell1Id: 4, spell2Id: 12, isLocalPlayer: false },
      { cellId: 6, championId: 254, championName: 'Vi', assignedPosition: 'JUNGLE', spell1Id: 4, spell2Id: 11, isLocalPlayer: false },
      { cellId: 7, championId: 8, championName: 'Vladimir', assignedPosition: 'MIDDLE', spell1Id: 4, spell2Id: 6, isLocalPlayer: false },
      { cellId: 8, championId: 51, championName: 'Caitlyn', assignedPosition: 'BOTTOM', spell1Id: 4, spell2Id: 7, isLocalPlayer: false },
      { cellId: 9, championId: 89, championName: 'Leona', assignedPosition: 'UTILITY', spell1Id: 4, spell2Id: 14, isLocalPlayer: false },
    ],
    bans: {
      myTeamBans: [157, 777],
      theirTeamBans: [64, 141],
    },
    timerPhase: 'FINALIZATION',
  };

  return { liveData: null, champSelect };
}
