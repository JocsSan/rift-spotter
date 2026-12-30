import { EventEmitter } from 'node:events';
import { config } from '../config.js';
import type { BaseTriggerEvent, JungleDirection, LiveGameData, LivePlayer, LiveTrackerContext, Role, RoleOverride, SkillKey } from '../types/lol.js';
import { localHttpsRequest } from '../utils/localHttps.js';

function normalizeLivePlayer(player: LivePlayer): LivePlayer {
  return {
    ...player,
    items: Array.isArray(player.items) ? player.items : [],
    scores: {
      assists: player.scores?.assists ?? 0,
      creepScore: player.scores?.creepScore ?? 0,
      deaths: player.scores?.deaths ?? 0,
      kills: player.scores?.kills ?? 0,
      wardScore: player.scores?.wardScore ?? 0,
    },
    championName: player.championName || player.rawChampionName || 'Unknown',
    summonerName: player.summonerName || player.riotIdGameName || '',
    team: player.team === 'CHAOS' ? 'CHAOS' : 'ORDER',
    level: player.level ?? 1,
    position: player.position ?? '',
    isBot: Boolean(player.isBot),
    isDead: Boolean(player.isDead),
    respawnTimer: player.respawnTimer ?? 0,
    skinID: player.skinID ?? 0,
  };
}

export function normalizeLiveGameData(raw: LiveGameData | null | undefined): LiveGameData | null {
  if (!raw?.activePlayer || !Array.isArray(raw.allPlayers) || raw.allPlayers.length === 0) return null;
  const stats = raw.activePlayer.championStats ?? ({} as LiveGameData['activePlayer']['championStats']);
  return {
    ...raw,
    activePlayer: {
      ...raw.activePlayer,
      championStats: {
        abilityPower: stats.abilityPower ?? 0,
        armor: stats.armor ?? 0,
        attackDamage: stats.attackDamage ?? 0,
        attackSpeed: stats.attackSpeed ?? 0,
        currentHealth: stats.currentHealth ?? 0,
        magicResist: stats.magicResist ?? 0,
        maxHealth: stats.maxHealth ?? 1,
        moveSpeed: stats.moveSpeed ?? 0,
        resourceMax: stats.resourceMax ?? 0,
        resourceValue: stats.resourceValue ?? 0,
      },
      currentGold: raw.activePlayer.currentGold ?? 0,
      level: raw.activePlayer.level ?? 1,
      summonerName: raw.activePlayer.summonerName || raw.activePlayer.riotIdGameName || '',
    },
    allPlayers: raw.allPlayers.map((player) => normalizeLivePlayer(player)),
    events: { Events: Array.isArray(raw.events?.Events) ? raw.events.Events : [] },
    gameData: {
      gameMode: raw.gameData?.gameMode || 'CLASSIC',
      gameTime: raw.gameData?.gameTime ?? 0,
      mapName: raw.gameData?.mapName || 'Map11',
      mapNumber: raw.gameData?.mapNumber ?? 11,
    },
  };
}

export class LiveClientMonitorService extends EventEmitter {
  private timer: NodeJS.Timeout | null = null;
  private liveConnected = false;
  private liveData: LiveGameData | null = null;
  private mockData: LiveGameData | null = null;
  private pollingInFlight = false;

  private lastWasDead = false;
  private lastHealth = 0;
  private lastBaseTriggerAt = 0;
  private spentSkillHistory: SkillKey[] = [];
  private prevAbilityRanks: Record<SkillKey, number> = { Q: 0, W: 0, E: 0, R: 0 };
  private trackedChampion = '';
  private csAtLastBase = 0;
  private lastPurchaseGameTimeSec = -999;
  private prevGold = 0;
  private prevItemIdsSig = '';
  private prevWasDeadForReset = false;
  private manualJungleDirection: JungleDirection = 'AUTO';
  private manualRoleOverride: RoleOverride = 'AUTO';
  private inheritedLcuRole: Role | null = null;
  private trackedProgressChampion = '';
  private backCount = 0;
  private prevTrackHealth = 0;
  private prevTrackCs = 0;
  private lastCycleResetGameTimeSec = -999;
  private readonly trackerContext: LiveTrackerContext = {};

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.poll();
    }, config.livePollMs);
    void this.poll();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  isConnected(): boolean {
    return this.liveConnected;
  }

  getCurrentData(): LiveGameData | null {
    return this.liveData ?? this.mockData;
  }

  getLiveData(): LiveGameData | null {
    return this.liveData;
  }

  hasMockData(): boolean {
    return this.mockData !== null;
  }

  getSpentSkillHistory(): SkillKey[] {
    return [...this.spentSkillHistory];
  }

  getTrackerContext(): LiveTrackerContext {
    // Single persistent object so engine-side memory (e.g. stance hysteresis) survives across polls.
    Object.assign(this.trackerContext, {
      spentSkillHistory: this.getSpentSkillHistory(),
      csAtLastBase: this.csAtLastBase,
      lastPurchaseGameTimeSec: this.lastPurchaseGameTimeSec,
      manualJungleDirection: this.manualJungleDirection,
      manualRoleOverride: this.manualRoleOverride,
      inheritedLcuRole: this.inheritedLcuRole ?? undefined,
      backCount: this.backCount,
    });
    return this.trackerContext;
  }

  setInheritedLcuRole(role: Role | null): void {
    this.inheritedLcuRole = role && role !== 'UNKNOWN' ? role : null;
  }

  setJungleDirectionOverride(direction: JungleDirection): void {
    this.manualJungleDirection = direction;
    this.emit('dataUpdate', this.getCurrentData());
  }

  setRoleOverride(role: RoleOverride): void {
    this.manualRoleOverride = role;
    this.emit('dataUpdate', this.getCurrentData());
  }

  private trackLiveProgress(data: LiveGameData | null): void {
    if (!data) {
      this.csAtLastBase = 0;
      this.lastPurchaseGameTimeSec = -999;
      this.prevGold = 0;
      this.prevItemIdsSig = '';
      this.prevWasDeadForReset = false;
      this.manualJungleDirection = 'AUTO';
      this.trackedProgressChampion = '';
      this.backCount = 0;
      this.prevTrackHealth = 0;
      this.prevTrackCs = 0;
      this.lastCycleResetGameTimeSec = -999;
      return;
    }

    const activeName = data.activePlayer.riotIdGameName || data.activePlayer.summonerName;
    const me =
      data.allPlayers.find(
        (p) => p.riotIdGameName === activeName || p.summonerName === data.activePlayer.summonerName,
      ) ?? data.allPlayers[0];
    if (!me) return;

    const champ = me.championName ?? '';
    const gameTime = data.gameData.gameTime;
    const currentGold = Math.floor(data.activePlayer.currentGold);
    const currentCs = me.scores.creepScore;
    const stats = data.activePlayer.championStats;
    const maxHealth = Math.max(0, stats?.maxHealth ?? 0);
    const currentHealth = Math.max(0, stats?.currentHealth ?? 0);
    const itemSig = me.items
      .filter((i) => {
        if (i.slot === 6) return false;
        if (i.itemID >= 1090 && i.itemID <= 1094) return false;
        if (i.itemID >= 1200 && i.itemID <= 1222) return false;
        if (i.itemID >= 3901 && i.itemID <= 3903) return false;
        if (i.slot >= 7 && (i.price ?? 0) === 0) return false;
        return true;
      })
      .map((i) => `${i.itemID}x${i.count}`)
      .sort()
      .join(',');

    // Reset tracker on new game or champion switch
    if (champ !== this.trackedProgressChampion || gameTime < 15) {
      this.trackedProgressChampion = champ;
      this.csAtLastBase = gameTime > 300 ? Math.max(0, currentCs - (currentCs % 20)) : currentCs;
      this.lastPurchaseGameTimeSec = -999;
      this.prevGold = currentGold;
      this.prevItemIdsSig = itemSig;
      this.prevWasDeadForReset = Boolean(me.isDead);
      this.manualJungleDirection = 'AUTO';
      this.backCount = 0;
      this.prevTrackHealth = currentHealth;
      this.prevTrackCs = currentCs;
      this.lastCycleResetGameTimeSec = -999;
      return;
    }

    // Detect shop purchase: items changed and gold dropped meaningfully (including wards/potions >= 50g)
    const boughtSomething =
      !me.isDead &&
      this.prevItemIdsSig !== '' &&
      itemSig !== this.prevItemIdsSig &&
      currentGold <= this.prevGold - 50;

    // Detect fountain heal recall while alive (strict guard so Smite / Honeyfruit / heals never reset mid-jungle)
    const resourceMax = Math.max(0, stats?.resourceMax ?? 0);
    const resourceValue = Math.max(0, stats?.resourceValue ?? 0);
    const resourceFull = resourceMax <= 0 || resourceValue >= resourceMax * 0.98;
    const fountainHealed =
      !me.isDead &&
      gameTime >= 150 &&
      currentCs === this.prevTrackCs &&
      maxHealth > 0 &&
      currentHealth >= maxHealth * 0.99 &&
      this.prevTrackHealth > 0 &&
      currentHealth - this.prevTrackHealth >= maxHealth * 0.45 &&
      resourceFull &&
      gameTime - this.lastCycleResetGameTimeSec >= 60;

    if (boughtSomething) {
      // Ignore Level-1 fountain starter buys (< 75s) for the 40s post-purchase cooldown so starter/route updates stay instant
      if (gameTime >= 75) {
        this.lastPurchaseGameTimeSec = gameTime;
      }
      this.csAtLastBase = currentCs;
      this.lastCycleResetGameTimeSec = gameTime;
      if (gameTime >= 120) this.backCount += 1;
    } else if (this.prevWasDeadForReset && !me.isDead) {
      // Respawned from death: start a fresh jungle cycle
      this.csAtLastBase = currentCs;
      this.lastCycleResetGameTimeSec = gameTime;
      if (gameTime >= 120) this.backCount += 1;
    } else if (fountainHealed) {
      this.csAtLastBase = currentCs;
      this.lastCycleResetGameTimeSec = gameTime;
      this.backCount += 1;
    } else if (!me.isDead && gameTime >= 240 && currentCs - this.csAtLastBase >= 24) {
      // Continuous clear without backing (6+ camps): roll over cycle so progress never freezes at 5/5
      this.csAtLastBase = currentCs - ((currentCs - this.csAtLastBase) % 20);
      this.lastCycleResetGameTimeSec = gameTime;
    }

    this.prevGold = currentGold;
    this.prevItemIdsSig = itemSig;
    this.prevWasDeadForReset = Boolean(me.isDead);
    this.prevTrackHealth = currentHealth;
    this.prevTrackCs = currentCs;
  }

  private trackSkillHistory(data: LiveGameData | null): void {
    if (!data) {
      this.spentSkillHistory = [];
      this.prevAbilityRanks = { Q: 0, W: 0, E: 0, R: 0 };
      this.trackedChampion = '';
      return;
    }

    const activeName = data.activePlayer.riotIdGameName || data.activePlayer.summonerName;
    const me =
      data.allPlayers.find(
        (p) => p.riotIdGameName === activeName || p.summonerName === data.activePlayer.summonerName,
      ) ?? data.allPlayers[0];
    const champ = me?.championName ?? '';
    const abilities = data.activePlayer.abilities;
    if (!abilities) return;

    const current: Record<SkillKey, number> = {
      Q: Math.max(0, abilities.Q?.abilityLevel ?? 0),
      W: Math.max(0, abilities.W?.abilityLevel ?? 0),
      E: Math.max(0, abilities.E?.abilityLevel ?? 0),
      R: Math.max(0, abilities.R?.abilityLevel ?? 0),
    };

    const prevTotal = this.prevAbilityRanks.Q + this.prevAbilityRanks.W + this.prevAbilityRanks.E + this.prevAbilityRanks.R;
    const currTotal = current.Q + current.W + current.E + current.R;

    if (champ !== this.trackedChampion || currTotal < prevTotal) {
      this.trackedChampion = champ;
      this.spentSkillHistory = [];
      this.prevAbilityRanks = { Q: 0, W: 0, E: 0, R: 0 };
    }

    for (const key of ['Q', 'W', 'E', 'R'] as SkillKey[]) {
      const diff = current[key] - this.prevAbilityRanks[key];
      if (diff > 0) {
        for (let i = 0; i < diff; i++) this.spentSkillHistory.push(key);
      }
      this.prevAbilityRanks[key] = current[key];
    }
  }

  setMockState(data: LiveGameData | null): void {
    this.mockData = data;
    this.trackLiveProgress(data);
    this.trackSkillHistory(data);
    if (data) {
      this.lastWasDead = false;
      this.lastHealth = data.activePlayer.championStats.currentHealth;
    }
    this.emit('dataUpdate', this.getCurrentData());
  }

  private async poll(): Promise<void> {
    if (this.pollingInFlight) return;
    this.pollingInFlight = true;

    try {
      const raw = await localHttpsRequest<LiveGameData>({
        port: 2999,
        path: '/liveclientdata/allgamedata',
        method: 'GET',
        timeoutMs: 1200,
      });
      const data = normalizeLiveGameData(raw);
      if (!data) {
        throw new Error('Live Client Data incompleta.');
      }

      const wasConnected = this.liveConnected;
      this.liveConnected = true;
      this.liveData = data;

      if (!wasConnected) {
        this.lastWasDead = false;
        this.lastHealth = data.activePlayer.championStats.currentHealth;
        this.emit('connected');
      }

      try {
        this.trackLiveProgress(data);
        this.trackSkillHistory(data);
        this.evaluateBaseOrDeathTrigger(data);
      } catch {
        // Keep the live snapshot even if a tracker tick fails (Swiftplay payloads can be atypical).
      }
      this.emit('dataUpdate', data);
    } catch {
      if (this.liveConnected) {
        this.liveConnected = false;
        this.liveData = null;
        this.lastWasDead = false;
        this.lastHealth = 0;
        if (!this.mockData) {
          this.trackLiveProgress(null);
          this.trackSkillHistory(null);
        }
        this.emit('disconnected');
      }
    } finally {
      this.pollingInFlight = false;
    }
  }

  evaluateBaseOrDeathTrigger(data: LiveGameData, nowMs = Date.now()): BaseTriggerEvent | null {
    const activeName = data.activePlayer.riotIdGameName || data.activePlayer.summonerName;
    const me = data.allPlayers.find(
      (p) => p.riotIdGameName === activeName || p.summonerName === data.activePlayer.summonerName,
    );

    const isDead = me?.isDead ?? false;
    const stats = data.activePlayer?.championStats;
    if (!stats) return null;
    const maxHealth = Math.max(1, stats.maxHealth);
    const currentHealth = stats.currentHealth;
    const currentGold = data.activePlayer.currentGold;
    const gameTimeSec = data.gameData.gameTime;

    let trigger: BaseTriggerEvent | null = null;

    if (!this.lastWasDead && isDead && gameTimeSec > 60) {
      trigger = { reason: 'DEATH', currentGold, gameTimeSec };
    } else if (!isDead && gameTimeSec > 90) {
      const deltaHp = currentHealth - this.lastHealth;
      const healthRatio = currentHealth / maxHealth;
      const healedRapidly = deltaHp / maxHealth >= 0.08 && healthRatio >= 0.96;
      const cooldownPassed = nowMs - this.lastBaseTriggerAt >= config.baseTriggerCooldownMs;

      if (healedRapidly && currentGold >= 800 && cooldownPassed) {
        trigger = { reason: 'FOUNTAIN_RECALL', currentGold, gameTimeSec };
      }
    }

    this.lastWasDead = isDead;
    this.lastHealth = currentHealth;

    if (trigger) {
      this.lastBaseTriggerAt = nowMs;
      this.emit('baseTrigger', trigger);
    }

    return trigger;
  }
}
