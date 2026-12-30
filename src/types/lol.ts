export type Role = 'TOP' | 'JUNGLE' | 'MIDDLE' | 'BOTTOM' | 'UTILITY' | 'UNKNOWN';

export type DamageProfile = 'AD' | 'AP' | 'HYBRID' | 'TANK' | 'UTILITY';
export type ScalingProfile = 'EARLY' | 'MID' | 'LATE';

export interface ChampionTacticalTags {
  championKey: string;
  name: string;
  damageProfile: DamageProfile;
  hasHardCC: boolean;
  hasMobility: boolean;
  highHealing: boolean;
  isTank: boolean;
  scaling: ScalingProfile;
  roles: Role[];
}

export interface PatchItem {
  id: number;
  name: string;
  plaintext: string;
  description: string;
  goldTotal: number;
  goldBase: number;
  purchasable: boolean;
  tags: string[];
  stats: Record<string, number>;
  from?: string[];
  into?: string[];
  maps?: Record<string, boolean>;
  inStore?: boolean;
  iconUrl: string;
  // Derived tactical flags
  isAntiHeal?: boolean;
  isArmor?: boolean;
  isMagicResist?: boolean;
  isArmorPen?: boolean;
  isMagicPen?: boolean;
  isBoots?: boolean;
  isSupportUtility?: boolean;
}

export interface PatchChampion {
  id: string;
  key: string;
  name: string;
  title: string;
  tags: string[];
  iconUrl: string;
}

export interface LcuTeamSlot {
  cellId: number;
  championId: number;
  championName: string;
  assignedPosition: Role;
  spell1Id: number;
  spell2Id: number;
  summonerId?: number;
  isLocalPlayer: boolean;
}

export interface LcuChampSelectState {
  active: boolean;
  phase: string;
  localPlayerCellId: number;
  localAssignedPosition: Role;
  localChampionId: number;
  localChampionName: string;
  localChampionLocked?: boolean;
  myTeam: LcuTeamSlot[];
  theirTeam: LcuTeamSlot[];
  bans: {
    myTeamBans: number[];
    theirTeamBans: number[];
  };
  timerPhase: string;
}

export interface LcuRunePagePayload {
  name: string;
  primaryStyleId: number;
  subStyleId: number;
  selectedPerkIds: number[];
  current?: boolean;
}

export interface LcuItemSetBlock {
  type: string;
  items: Array<{ id: string; count: number }>;
}

export interface LiveItem {
  canUse: boolean;
  consumable: boolean;
  count: number;
  displayName: string;
  itemID: number;
  price: number;
  rawDescription: string;
  rawDisplayName: string;
  slot: number;
}

export interface LivePlayer {
  championName: string;
  isBot: boolean;
  isDead: boolean;
  items: LiveItem[];
  level: number;
  position: string;
  rawChampionName: string;
  respawnTimer: number;
  scores: {
    assists: number;
    creepScore: number;
    deaths: number;
    kills: number;
    wardScore: number;
  };
  skinID: number;
  summonerName: string;
  riotIdGameName?: string;
  summonerSpells?: {
    summonerSpellOne?: { displayName?: string; rawDisplayName?: string; rawDescription?: string };
    summonerSpellTwo?: { displayName?: string; rawDisplayName?: string; rawDescription?: string };
  };
  team: 'ORDER' | 'CHAOS';
}

export interface LiveEvent {
  EventID: number;
  EventName: string;
  EventTime: number;
  KillerName?: string;
  VictimName?: string;
  Assisters?: string[];
  DragonType?: string;
  Stolen?: string;
  TurretKilled?: string;
  InhibKilled?: string;
}

export interface LiveGameData {
  activePlayer: {
    abilities?: Record<
      string,
      {
        abilityLevel?: number;
        displayName?: string;
        id?: string;
      }
    >;
    championStats: {
      abilityPower: number;
      armor: number;
      attackDamage: number;
      attackSpeed: number;
      currentHealth: number;
      magicResist: number;
      maxHealth: number;
      moveSpeed: number;
      resourceMax: number;
      resourceValue: number;
      [key: string]: number;
    };
    currentGold: number;
    level: number;
    summonerName: string;
    riotIdGameName?: string;
  };
  allPlayers: LivePlayer[];
  events: {
    Events: LiveEvent[];
  };
  gameData: {
    gameMode: string;
    gameTime: number;
    mapName: string;
    mapNumber: number;
  };
}

export interface EnemyThreatEntry {
  championName: string;
  role: Role;
  level: number;
  kills: number;
  deaths: number;
  assists: number;
  itemGoldSpent: number;
  damageProfile: DamageProfile;
  detectedBuildLabel?: string;
  isOffMetaBuild?: boolean;
  threatWeight: number;
  highHealing: boolean;
  isTank: boolean;
  iconUrl?: string;
}

export interface ThreatAnalysis {
  adThreatPct: number;
  apThreatPct: number;
  needsAntiHeal: boolean;
  antiHealReason: string;
  needsAntiShield?: boolean;
  antiShieldReason?: string;
  needsArmorPen: boolean;
  needsMagicPen: boolean;
  healingThreatScore: number;
  offMetaAlerts?: string[];
  topEnemyThreats: EnemyThreatEntry[];
  enemies: EnemyThreatEntry[];
}

export interface LanePowerDelta {
  role: Role;
  allyChampion: string;
  enemyChampion: string;
  allyIconUrl?: string;
  enemyIconUrl?: string;
  allyLevel: number;
  enemyLevel: number;
  levelDiff: number;
  allyItemGold: number;
  enemyItemGold: number;
  goldDiffItems: number;
  kdaDiff: number;
  status: 'DANGER_1V2' | 'LOSING' | 'EVEN' | 'WINNING';
  gankSetupScore: number;
  notes: string;
}

export interface CandidateItem {
  itemId: number;
  name: string;
  goldTotal: number;
  remainingCost: number;
  canAffordNow: boolean;
  isComponent?: boolean;
  buildsIntoName?: string;
  reasonTag: string;
  plaintext: string;
  iconUrl: string;
}

export type SkillKey = 'Q' | 'W' | 'E' | 'R';

export type MatchupArchetype =
  | 'RANGED_POKE'
  | 'MELEE_ALL_IN'
  | 'MELEE_TANK'
  | 'BURST_MAGE'
  | 'STANDARD';

export interface TacticalVoiceEvent {
  id: string;
  category:
    | 'JUNGLER_SPOTTED'
    | 'OVEREXTENDED'
    | 'ENEMY_MIA'
    | 'LEVEL_SPIKE_RIVAL'
    | 'LEVEL_SPIKE_ME'
    | 'OBJECTIVE_SETUP'
    | 'STANCE_SHIFT';
  priority: number;
  text: string;
  reason: string;
  cooldownSec: number;
  gameTimeSec: number;
}

export interface DecisionNote {
  kind: 'BUILD' | 'RUNES' | 'SKILLS' | 'STANCE' | 'RADAR';
  title: string;
  detail: string;
  metrics?: Record<string, number | string | boolean>;
}

export interface DecisionAuditEntry {
  timestamp: string;
  gameTimeSec: number;
  event:
    | 'MATCH_START'
    | 'CHAMP_SELECT_SETUP'
    | 'BUILD_MUTATION'
    | 'STANCE_CHANGE'
    | 'SKILL_ADAPTATION'
    | 'TACTICAL_VOICE_EVENT'
    | 'MATCH_END';
  summary: string;
  reason?: string;
  metrics?: Record<string, number | string | boolean | null>;
  notes?: DecisionNote[];
}

export interface MatchAuditLogSummary {
  matchId: string;
  startedAt: string;
  endedAt?: string;
  championName: string;
  role: Role;
  opponentChampion?: string | null;
  finalKda?: string;
  decisionCount: number;
}

export interface ChampionSpellMeta {
  key: SkillKey;
  id: string;
  name: string;
  iconUrl: string;
}

export interface SkillLevelStep {
  level: number;
  key: SkillKey;
  status: 'DONE' | 'MISTAKE_DONE' | 'UPGRADE_NOW' | 'NEXT' | 'FUTURE';
}

export interface SkillOrderPlan {
  maxOrder: SkillKey[];
  start1to3: ['Q' | 'W' | 'E', 'Q' | 'W' | 'E', 'Q' | 'W' | 'E'];
  summaryLabel: string;
  unspentPoints: number;
  recommendNowKey: SkillKey;
  recommendNowLevel: number;
  recommendNowAbilityName: string | null;
  recommendNowText: string;
  adaptedFromMistake?: boolean;
  matchupNote?: string;
  sourceLabel?: string;
  spells?: ChampionSpellMeta[];
  currentRanks: Record<SkillKey, number>;
  levels1to18: SkillLevelStep[];
}

export interface TowerLaneState {
  allyT1Alive: boolean;
  enemyT1Alive: boolean;
  allyDown: number;
  enemyDown: number;
}

export interface TowerStateSummary {
  allyTowersStanding: number;
  enemyTowersStanding: number;
  mapPhase: 'PLATES_EARLY' | 'MID_ROTATIONS' | 'LATE_MACRO';
  byLane: Record<'TOP' | 'MIDDLE' | 'BOTTOM', TowerLaneState>;
}

export interface DangerAlertCard {
  championName: string;
  championIconUrl: string;
  role: Role;
  title: string;
  subtitle: string;
  severity: 'CRITICAL' | 'HIGH';
}

export interface TacticalFlowStep {
  step: string;
  title: string;
  sub: string;
  tone: 'warn' | 'primary' | 'ok';
  itemIconUrl?: string;
  spellKey?: SkillKey;
  emoji?: string;
}

export interface TacticalComboCard {
  triggerIcon?: string;
  triggerChampIconUrl?: string;
  trigger: string;
  actionSpellKey: SkillKey;
  actionText: string;
}

export type JungleDirection = 'AUTO' | 'TOP_TO_BOT' | 'BOT_TO_TOP';

export interface JungleCampStep {
  icon: string;
  name: string;
  status?: 'DONE' | 'NEXT' | 'PENDING';
}

export type RoleOverride = 'AUTO' | 'TOP' | 'JUNGLE' | 'MIDDLE' | 'BOTTOM' | 'UTILITY';

export interface LiveTrackerContext {
  spentSkillHistory?: SkillKey[];
  csAtLastBase?: number;
  lastPurchaseGameTimeSec?: number;
  manualJungleDirection?: JungleDirection;
  manualRoleOverride?: RoleOverride;
  inheritedLcuRole?: Role;
  backCount?: number;
  /** Memoria de histéresis de la postura (se reinicia al cambiar de campeón o partida). */
  stanceMemory?: StanceMemory;
  /** Telemetría móvil (~30s) para eventos tácticos en vivo (ΔCS, sobreextensión, MIA, picos). */
  telemetry?: {
    championName: string;
    lastGameTimeSec: number;
    myCsSamples: Array<{ t: number; cs: number; hpRatio: number; manaRatio: number }>;
    enemySnapshots: Record<
      string,
      {
        championName: string;
        role: Role;
        lastCs: number;
        lastCsChangedAt: number;
        lastItemGold: number;
        lastItemChangedAt: number;
        lastLevel: number;
        wasDead: boolean;
      }
    >;
    myPrevLevel: number;
    rivalPrevLevel: number;
    lastSpottedJglAt: number;
    lastSpottedJglCs: number;
    firedEventCooldowns: Record<string, number>;
  };
}

export interface AllyGankWindow {
  championName: string;
  iconUrl: string;
  isDead: boolean;
  respawnSec: number;
  level: number;
  status: 'READY' | 'FARMING' | 'BUSY_OTHER_SIDE' | 'DEAD' | 'DANGER_1V2';
  nearMySide: boolean;
  setupScorePct: number;
  badge: string;
  actionTip: string;
}

export interface GankRiskAssessment {
  applicable: boolean;
  level: 'LOW' | 'MEDIUM' | 'HIGH';
  scorePct: number;
  enemyJunglerName: string | null;
  enemyJunglerIconUrl: string | null;
  enemyJunglerDead: boolean;
  enemyJunglerRespawnSec: number;
  allyJungler?: AllyGankWindow | null;
  headline: string;
  actionTip: string;
  reasons: string[];
  voiceWarning: string | null;
}

export interface PlaystyleStance {
  mode: 'AGGRESSIVE' | 'BALANCED' | 'PASSIVE';
  badge: string;
  headline: string;
  reason: string;
  /** Puntaje crudo del modelo (positivo = favorable a agresivo). */
  score?: number;
}

export interface StanceMemory {
  championName: string;
  mode: PlaystyleStance['mode'];
  candidate: PlaystyleStance['mode'];
  candidateSince: number;
  lastGameTime: number;
}

export interface GlanceableTacticalPlan {
  shouldBackNow: boolean;
  backReasonShort: string;
  playstyleStance?: PlaystyleStance;
  flowSteps: TacticalFlowStep[];
  visualRouteTitle: string;
  visualRouteType: 'camps' | 'combos';
  camps?: JungleCampStep[];
  campsEnd?: { icon: string; label: string };
  jungleDirection?: 'TOP_TO_BOT' | 'BOT_TO_TOP';
  jungleDirectionOverride?: JungleDirection;
  jungleRouteAdapted?: boolean;
  campsClearedInCycle?: number;
  nextDragonInSec?: number | null;
  combos?: TacticalComboCard[];
  goalBanner: {
    leftBadge: string;
    leftText: string;
    rightBadge: string;
    tone: 'ok' | 'warn' | 'primary';
  };
  voiceCue: string;
}

export interface BuildRouteStep {
  stepLabel: string;
  itemId: number;
  name: string;
  goldTotal: number;
  iconUrl: string;
  owned: boolean;
  isCurrentTarget: boolean;
  dynamicTag?: string;
﻿  compReason?: string;
  isCompAdapted?: boolean;
  statusNote?: string;
  isQuestEvolution?: boolean;
}

export interface BuildAlternativeOption {
  itemId: number;
  name: string;
  goldTotal: number;
  iconUrl: string;
  badge: string;
  whenToBuy: string;
  replacesItemName?: string;
}

export interface ObjectiveTimerEntry {
  id: string;
  label: string;
  icon: string;
  status: 'UP' | 'SPAWNING_SOON' | 'COUNTDOWN' | 'ACTIVE_BUFF';
  remainingSec: number;
  formattedTime: string;
  detail?: string;
  tone: 'warn' | 'primary' | 'ok';
}

export interface BaronBuffState {
  active: boolean;
  remainingSec: number;
  team: 'ORDER' | 'CHAOS' | 'UNKNOWN';
  holders: string[];
}

export interface MatchupLevelPlan {
  myChampion: string;
  enemyChampion: string;
  enemyIconUrl: string;
  role: Role;
  difficulty: 'FAVORABLE' | 'SKILL' | 'TOUGH';
  difficultyBadge: string;
  lv1to3: string;
  lv6Spike: string;
  firstItemSpike: string;
  keyThreatTip: string;
}

export interface LobbyScoutEntry {
  championName: string;
  role: Role;
  iconUrl: string;
  threatLevel: 'HIGH' | 'MEDIUM' | 'LOW';
  tags: string[];
}

export interface GameMathSnapshot {
  patchVersion: string;
  dataSource?: string;gameTimeSec: number;
  gameTimeFormatted: string;
  myChampion: string;
  myChampionIconUrl: string;
  myRole: Role;
  myLevel: number;
  myIsDead?: boolean;
  myKills: number;
  myDeaths: number;
  myAssists: number;
  currentGold: number;
  myCs: number;
  csPerMin: number;
  csTargetPerMin: number;
  myItemIds: number[];
  teamItemGoldAlly: number;
  teamItemGoldEnemy: number;
  teamGoldDiff: number;
  threatAnalysis: ThreatAnalysis;
  laneDeltas: LanePowerDelta[];
  towerState: TowerStateSummary;
  dangerAlerts: DangerAlertCard[];
  gankRisk?: GankRiskAssessment;
  objectiveTimers?: ObjectiveTimerEntry[];
  baronBuff?: BaronBuffState | null;
  matchupPlan?: MatchupLevelPlan | null;
  directLaneOpponent?: string | null;
  lobbyScouting?: LobbyScoutEntry[];
  tacticalVoiceEvents?: TacticalVoiceEvent[];
  decisionNotes?: DecisionNote[];
  tacticalPlan: GlanceableTacticalPlan;
  skillPlan: SkillOrderPlan;
  buildRoute: BuildRouteStep[];
  earlyMidLateBuild: {
    early: BuildRouteStep[];
    mid: BuildRouteStep[];
    late: BuildRouteStep[];
  };
  buildAlternatives?: BuildAlternativeOption[];
  candidateItems: CandidateItem[];
  recentObjectives: string[];
}

export type AdviceType = 'build' | 'macro' | 'objective' | 'draft' | 'auto_base' | 'autopilot';

export interface CopilotAdviceOption {
  title: string;
  rationale: string;
  itemId?: number;
  itemName?: string;
  itemCost?: number;
  itemIconUrl?: string;
  priority: 'PRIMARY' | 'ALTERNATIVE' | 'CAUTION';
}

export interface CopilotAdviceResponse {
  type: AdviceType;
  role: Role;
  headline: string;
  spokenSummary: string;
  options: CopilotAdviceOption[];
  provider: string;
  cached: boolean;
  latencyMs: number;
  generatedAt: string;
  patchVersion: string;
}

export interface DraftFactorBreakdown {
  label: string;
  deltaPct: number;
}

export interface DraftSuggestionEntry {
  name: string;
  iconUrl: string;
  category: 'PERSONAL_BEST' | 'META_BEST' | 'COUNTER_PICK' | 'POOL_ALT' | 'POOL_WARNING';
  categoryLabel: string;
  tier: string;
  badgeText: string;
  metaWinratePct: number;
  pickRatePct?: number;
  banRatePct?: number;
  metaOpScore?: number;
  countersEnemyName?: string;
  counterMatchupWrPct?: number;
  counteredByEnemyName?: string;
  isPinnedComfort?: boolean;
  fitScorePct: number;
  estimatedWinProbPct?: number;
  factorBreakdown?: DraftFactorBreakdown[];
  personalSummary: string;
  tags: string[];
  shortWhy: string;
  reason: string;
}

export interface BanRecommendationEntry {
  name: string;
  iconUrl: string;
  priority: 'HIGH' | 'MEDIUM';
  reason: string;
  counterWinRatePct?: number;
  banRatePct?: number;
}

export interface DraftRecommendation {
  localChampionIconUrl?: string;
  dataSource?: string;
  archetypeLabel?: string;
  likelyLaneEnemy?: {
    championName: string;
    iconUrl: string;
    isFlex: boolean;
  } | null;
  alerts: string[];
  recommendedBans?: BanRecommendationEntry[];
  teamScalingCurve?: {
    early: number;
    mid: number;
    late: number;
    label: string;
  };
  teamDamageBalance: {
    adCount: number;
    apCount: number;
    tankCount: number;
    hardCcCount: number;
  };
  suggestedChampions: DraftSuggestionEntry[];
  recommendedRunePage: LcuRunePagePayload;
  recommendedSpells?: {
    spell1Id: number;
    spell2Id: number;
    label: string;
  };
  skillPlan?: SkillOrderPlan;
  recommendedItemSet: {
    title: string;
    blocks: LcuItemSetBlock[];
  };
}

export type AppMode = 'IDLE' | 'CHAMP_SELECT' | 'IN_GAME' | 'DEMO_CHAMP_SELECT' | 'DEMO_IN_GAME';

export interface BaseTriggerEvent {
  reason: 'DEATH' | 'FOUNTAIN_RECALL';
  currentGold: number;
  gameTimeSec: number;
}

export interface AutoSetupStatus {
  ok: boolean;
  championId: number;
  championName: string;
  archetypeLabel: string;
  message: string;
  updatedAt: string;
}

export interface AppStatePayload {
  mode: AppMode;
  patchVersion: string;
  summonerName?: string;
  lcuConnected: boolean;
  lcuPhase: string;
  liveConnected: boolean;
  demoScenario: string | null;
  autoApplySetup: boolean;
  autoApplySpells: boolean;
  allowManualLcuHover?: boolean;
  manualRoleOverride?: RoleOverride;
  autoSetupStatus: AutoSetupStatus | null;
  champSelect: LcuChampSelectState | null;
  draftRecommendation: DraftRecommendation | null;
  mathSnapshot: GameMathSnapshot | null;
  lastAdvice: CopilotAdviceResponse | null;
  aiProviders: {
    geminiConfigured: boolean;
    ollamaUrl: string;
    riotApiConfigured: boolean;
  };
}

export interface HomeChampionCard {
  name: string;
  iconUrl: string;
  roles: Role[];
  tier: 'S+' | 'S' | 'A' | 'B';
  metaWinratePct: number;
  pickRatePct?: number;
  banRatePct?: number;
  metaOpScore?: number;
  isPinned?: boolean;
  damageProfile: DamageProfile;
  tags: string[];
  youPlay: boolean;
  masteryLevel: number;
  masteryPoints: number;
  recentGames: number;
  recentWins: number;
  recentWinratePct: number | null;
  avgKda: string | null;
  verdictBadge: string;
  verdictTone: 'climb' | 'main' | 'warn' | 'meta';
}

export interface HomeDashboardData {
  patchVersion: string;
  dataSource?: string;
  summonerName: string | null;
  syncedAt: string | null;
  totalTrackedChampions: number;
  myBestChampions: HomeChampionCard[];
  metaTierList: Record<'TOP' | 'JUNGLE' | 'MIDDLE' | 'BOTTOM' | 'UTILITY', HomeChampionCard[]>;
}

export interface UserProfile {
  mainRoles: Role[];
  championPool: Record<string, string[]>;
  poolCustomizedRoles?: string[];
  autoVoiceOnBase: boolean;
  ttsVoice?: string;
  autoApplySetup?: boolean;
  autoApplySpells?: boolean;
  allowManualLcuHover?: boolean;
  recentHistory: Array<{
    date: string;
    champion: string;
    role: Role;
    note: string;
  }>;
}
