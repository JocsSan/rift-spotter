import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import { config } from '../config.js';
import type {
  LcuChampSelectState,
  LcuItemSetBlock,
  LcuRunePagePayload,
  LcuTeamSlot,
  Role,
  SwiftplayLoadoutSlot,
} from '../types/lol.js';
import { localHttpsRequest } from '../utils/localHttps.js';
import { getDefaultLockfilePaths } from '../utils/lolPaths.js';
import type { PatchSyncService } from './patchSync.js';

interface LockfileCredentials {
  port: number;
  password: string;
  authHeader: string;
}

interface RawLcuSlot {
  cellId: number;
  championId: number;
  championPickIntent?: number;
  assignedPosition?: string;
  spell1Id?: number;
  spell2Id?: number;
  summonerId?: number;
}

interface RawLcuAction {
  id?: number;
  actorCellId?: number;
  championId?: number;
  type?: string;
  completed?: boolean;
  isInProgress?: boolean;
}

export interface RawLcuSession {
  localPlayerCellId: number;
  myTeam?: RawLcuSlot[];
  theirTeam?: RawLcuSlot[];
  actions?: RawLcuAction[][];
  bans?: {
    myTeamBans?: number[];
    theirTeamBans?: number[];
  };
  timer?: {
    phase?: string;
  };
  skipChampionSelect?: boolean;
}

export interface RawLobbySlot {
  championId?: number;
  positionPreference?: string;
  spell1?: number;
  spell2?: number;
  spell1Id?: number;
  spell2Id?: number;
  skinId?: number;
  perks?: unknown;
}

export interface RawLobbyMember {
  summonerId?: number;
  puuid?: string;
  firstPositionPreference?: string;
  secondPositionPreference?: string;
  playerSlots?: RawLobbySlot[];
  isBot?: boolean;
}

export interface RawLobby {
  gameConfig?: {
    queueId?: number;
    gameMode?: string;
    showQuickPlaySlotSelection?: boolean;
  };
  localMember?: RawLobbyMember;
  members?: RawLobbyMember[];
}

interface RawGameflowSession {
  phase?: string;
  gameData?: {
    queue?: {
      id?: number;
      gameMode?: string;
    };
  };
}

const SWIFTPLAY_QUEUE_ID = 480;
const SWIFTPLAY_PREGAME_PHASES = new Set(['Lobby', 'Matchmaking', 'ReadyCheck', 'ChampSelect', 'GameStart']);
const COPILOT_ITEM_SET_UID = 'lol-copiloto-dynamic';

export interface SwiftplaySlotLoadoutPatch {
  slotIndex: number;
  championId?: number;
  role?: Role;
  spell1Id?: number;
  spell2Id?: number;
  runePage?: LcuRunePagePayload;
}

export interface CopilotItemSetApply {
  championId: number;
  title: string;
  blocks: LcuItemSetBlock[];
  uid?: string;
  role?: Role;
}

interface LcuRunePageRecord {
  id: number;
  name: string;
  isEditable?: boolean;
  isDeletable?: boolean;
  current?: boolean;
}

export type LcuRequestFn = <T>(
  path: string,
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  body?: unknown,
) => Promise<T>;

const SMITE_SPELL_ID = 11;

function mapLcuRole(raw?: string): Role {
  const val = (raw ?? '').toUpperCase().trim();
  if (val === 'TOP') return 'TOP';
  if (val === 'JUNGLE') return 'JUNGLE';
  if (val === 'MIDDLE' || val === 'MID') return 'MIDDLE';
  if (val === 'BOTTOM' || val === 'BOT' || val === 'ADC') return 'BOTTOM';
  if (val === 'UTILITY' || val === 'SUPPORT') return 'UTILITY';
  return 'UNKNOWN';
}

export class LcuConnectorService extends EventEmitter {
  private timer: NodeJS.Timeout | null = null;
  private credentials: LockfileCredentials | null = null;
  private connected = false;
  private currentPhase = 'None';
  private champSelectState: LcuChampSelectState | null = null;
  private mockChampSelect: LcuChampSelectState | null = null;
  private pollingInFlight = false;
  private currentQueueId = 0;
  private currentGameMode = '';
  private lobbySlots: RawLobbySlot[] = [];
  private readonly customRequester?: LcuRequestFn;

  constructor(
    private readonly patchService: PatchSyncService,
    options?: { customRequester?: LcuRequestFn; forceConnected?: boolean },
  ) {
    super();
    this.customRequester = options?.customRequester;
    if (options?.forceConnected) {
      this.connected = true;
    }
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.poll();
    }, config.lcuPollMs);
    void this.poll();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  isConnected(): boolean {
    return this.connected;
  }

  getPhase(): string {
    if (this.champSelectState?.active) return this.currentPhase;
    return this.mockChampSelect ? 'ChampSelect' : this.currentPhase;
  }

  getChampSelectState(): LcuChampSelectState | null {
    if (this.champSelectState?.active) return this.champSelectState;
    return this.mockChampSelect ?? this.champSelectState;
  }

  hasRealChampSelect(): boolean {
    return Boolean(this.champSelectState?.active);
  }

  hasMockChampSelect(): boolean {
    return this.mockChampSelect !== null;
  }

  getQueueId(): number {
    return this.currentQueueId;
  }

  getGameMode(): string {
    return this.currentGameMode;
  }

  setMockChampSelect(state: LcuChampSelectState | null): void {
    this.mockChampSelect = state;
    this.emit('champSelectUpdate', this.getChampSelectState());
  }

  private async readLockfile(): Promise<LockfileCredentials | null> {
    const defaultPaths = getDefaultLockfilePaths();
    const candidates = config.lolLockfilePath
      ? [config.lolLockfilePath, ...defaultPaths]
      : defaultPaths;

    for (const candidate of candidates) {
      try {
        const raw = await fs.readFile(candidate, 'utf8');
        const parts = raw.trim().split(':');
        if (parts.length < 5) continue;
        const port = Number.parseInt(parts[2], 10);
        const password = parts[3];
        if (!Number.isFinite(port) || !password) continue;

        const token = Buffer.from(`riot:${password}`, 'utf8').toString('base64');
        return {
          port,
          password,
          authHeader: `Basic ${token}`,
        };
      } catch {
        // Lockfile not present at this path
      }
    }
    return null;
  }

  async rawGet<T>(path: string): Promise<T> {
    return this.lcuRequest<T>(path, 'GET');
  }

  private async lcuRequest<T>(
    path: string,
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' = 'GET',
    body?: unknown,
  ): Promise<T> {
    if (this.customRequester) {
      return this.customRequester<T>(path, method, body);
    }
    if (!this.credentials) {
      throw new Error('LCU no conectado (no se encontró lockfile activo de League of Legends).');
    }
    return localHttpsRequest<T>({
      port: config.lolLcuProxyPort > 0 ? config.lolLcuProxyPort : this.credentials.port,
      path,
      method,
      headers: {
        Authorization: this.credentials.authHeader,
        Host: `127.0.0.1:${this.credentials.port}`,
      },
      body,
      timeoutMs: 1500,
    });
  }

  private isSwiftplayContext(lobby?: RawLobby | null): boolean {
    const mode = (lobby?.gameConfig?.gameMode ?? this.currentGameMode ?? '').toUpperCase();
    const queueId = lobby?.gameConfig?.queueId ?? this.currentQueueId;
    return mode === 'SWIFTPLAY' || queueId === SWIFTPLAY_QUEUE_ID || lobby?.gameConfig?.showQuickPlaySlotSelection === true;
  }

  private slotSpellIds(slot: RawLobbySlot | undefined): { spell1Id: number; spell2Id: number } {
    return {
      spell1Id: slot?.spell1Id ?? slot?.spell1 ?? 0,
      spell2Id: slot?.spell2Id ?? slot?.spell2 ?? 0,
    };
  }

  private pickPrimaryLobbySlot(slots: RawLobbySlot[], firstPreference?: string): RawLobbySlot | undefined {
    const preferred = mapLcuRole(firstPreference);
    if (preferred !== 'UNKNOWN') {
      const matched = slots.find((slot) => mapLcuRole(slot.positionPreference) === preferred && (slot.championId ?? 0) > 0);
      if (matched) return matched;
    }
    return slots.find((slot) => (slot.championId ?? 0) > 0) ?? slots[0];
  }

  private slotAssignedRole(slot: RawLobbySlot | undefined, index: number, lobby: RawLobby): Role {
    const fromSlot = mapLcuRole(slot?.positionPreference);
    if (fromSlot !== 'UNKNOWN') return fromSlot;
    if (index === 0) return mapLcuRole(lobby.localMember?.firstPositionPreference);
    if (index === 1) return mapLcuRole(lobby.localMember?.secondPositionPreference);
    return 'UNKNOWN';
  }

  private championNameForId(championId: number): string {
    if (championId <= 0) return 'Sin elegir';
    return this.patchService.getChampionByNumericId(championId)?.name ?? `Champ#${championId}`;
  }

  mapSwiftplaySlots(lobby: RawLobby, slots: RawLobbySlot[]): SwiftplayLoadoutSlot[] {
    return slots.map((slot, slotIndex) => {
      const championId = slot.championId ?? 0;
      const spells = this.slotSpellIds(slot);
      return {
        slotIndex,
        championId,
        championName: this.championNameForId(championId),
        assignedPosition: this.slotAssignedRole(slot, slotIndex, lobby),
        spell1Id: spells.spell1Id,
        spell2Id: spells.spell2Id,
      };
    });
  }

  mapLobbyToChampSelect(lobby: RawLobby, slots: RawLobbySlot[]): LcuChampSelectState {
    const primary = this.pickPrimaryLobbySlot(slots, lobby.localMember?.firstPositionPreference);
    const spells = this.slotSpellIds(primary);
    const championId = primary?.championId ?? 0;
    const championName = this.championNameForId(championId);
    const assigned =
      mapLcuRole(primary?.positionPreference) !== 'UNKNOWN'
        ? mapLcuRole(primary?.positionPreference)
        : mapLcuRole(lobby.localMember?.firstPositionPreference);

    const localSlot: LcuTeamSlot = {
      cellId: 0,
      championId,
      championName,
      assignedPosition: assigned,
      spell1Id: spells.spell1Id,
      spell2Id: spells.spell2Id,
      summonerId: lobby.localMember?.summonerId,
      isLocalPlayer: true,
    };

    const allySlots: LcuTeamSlot[] = [localSlot];
    for (const member of lobby.members ?? []) {
      if (member.isBot) continue;
      if (lobby.localMember?.summonerId && member.summonerId === lobby.localMember.summonerId) continue;
      if (lobby.localMember?.puuid && member.puuid && member.puuid === lobby.localMember.puuid) continue;
      const memberSlot = this.pickPrimaryLobbySlot(member.playerSlots ?? [], member.firstPositionPreference);
      const memberChampId = memberSlot?.championId ?? 0;
      const memberChamp = memberChampId > 0 ? this.patchService.getChampionByNumericId(memberChampId) : undefined;
      allySlots.push({
        cellId: allySlots.length,
        championId: memberChampId,
        championName: memberChamp?.name ?? (memberChampId > 0 ? `Champ#${memberChampId}` : 'Sin elegir'),
        assignedPosition:
          mapLcuRole(memberSlot?.positionPreference) !== 'UNKNOWN'
            ? mapLcuRole(memberSlot?.positionPreference)
            : mapLcuRole(member.firstPositionPreference),
        spell1Id: this.slotSpellIds(memberSlot).spell1Id,
        spell2Id: this.slotSpellIds(memberSlot).spell2Id,
        summonerId: member.summonerId,
        isLocalPlayer: false,
      });
    }

    return {
      active: true,
      phase: this.currentPhase || 'Lobby',
      localPlayerCellId: 0,
      localAssignedPosition: assigned,
      localChampionId: championId,
      localChampionName: championName,
      localChampionLocked: championId > 0,
      myTeam: allySlots,
      theirTeam: [],
      bans: { myTeamBans: [], theirTeamBans: [] },
      timerPhase: 'SWIFTPLAY',
      gameMode: 'SWIFTPLAY',
      queueId: lobby.gameConfig?.queueId ?? SWIFTPLAY_QUEUE_ID,
      swiftplaySlots: this.mapSwiftplaySlots(lobby, slots),
    };
  }

  private parsePlayerSlots(raw: unknown): RawLobbySlot[] {
    if (Array.isArray(raw)) return raw as RawLobbySlot[];
    if (raw && typeof raw === 'object' && Array.isArray((raw as { playerSlots?: unknown }).playerSlots)) {
      return (raw as { playerSlots: RawLobbySlot[] }).playerSlots;
    }
    if (typeof raw === 'string' && raw.trim()) {
      try {
        return this.parsePlayerSlots(JSON.parse(raw) as unknown);
      } catch {
        return [];
      }
    }
    return [];
  }

  private async readRemoteSwiftplaySlots(): Promise<RawLobbySlot[]> {
    const remoteSlots = await this.lcuRequest<unknown>('/lol-lobby/v1/lobby/members/localMember/player-slots').catch(
      () => null,
    );
    return this.parsePlayerSlots(remoteSlots);
  }

  private async readSwiftplayChampSelect(): Promise<LcuChampSelectState | null> {
    const lobby = await this.lcuRequest<RawLobby>('/lol-lobby/v2/lobby').catch(() => null);
    if (lobby && this.isSwiftplayContext(lobby)) {
      let slots = this.parsePlayerSlots(lobby.localMember?.playerSlots);
      if (slots.length === 0) {
        slots = await this.readRemoteSwiftplaySlots();
      }
      this.lobbySlots = slots;
      this.currentQueueId = lobby.gameConfig?.queueId ?? this.currentQueueId;
      this.currentGameMode = (lobby.gameConfig?.gameMode ?? this.currentGameMode).toUpperCase();
      return this.mapLobbyToChampSelect(lobby, slots);
    }

    if (!this.isSwiftplayContext()) return null;
    const slots = await this.readRemoteSwiftplaySlots();
    if (slots.length === 0) return null;
    this.lobbySlots = slots;
    return this.mapLobbyToChampSelect(
      {
        gameConfig: { queueId: this.currentQueueId || SWIFTPLAY_QUEUE_ID, gameMode: this.currentGameMode || 'SWIFTPLAY' },
        localMember: { playerSlots: slots },
      },
      slots,
    );
  }

  private setChampSelectState(next: LcuChampSelectState | null): void {
    const prevSig = JSON.stringify(this.champSelectState);
    const nextSig = JSON.stringify(next);
    this.champSelectState = next;
    if (prevSig !== nextSig) {
      this.emit('champSelectUpdate', this.getChampSelectState());
    }
  }

  private async poll(): Promise<void> {
    if (this.pollingInFlight) return;
    this.pollingInFlight = true;

    try {
      if (!this.customRequester) {
        const creds = await this.readLockfile();
        if (!creds) {
          if (this.connected) {
            this.connected = false;
            this.credentials = null;
            this.currentPhase = 'None';
            this.currentQueueId = 0;
            this.currentGameMode = '';
            this.lobbySlots = [];
            this.champSelectState = null;
            this.emit('disconnected');
          }
          return;
        }
        this.credentials = creds;
      }

      const phase = await this.lcuRequest<string>('/lol-gameflow/v1/gameflow-phase');

      if (!this.connected) {
        this.connected = true;
        this.emit('connected');
      }

      if (phase !== this.currentPhase) {
        this.currentPhase = phase;
        this.emit('phaseChange', phase);
      }

      const session = await this.lcuRequest<RawGameflowSession>('/lol-gameflow/v1/session').catch(() => null);
      if (session?.gameData?.queue?.id) this.currentQueueId = session.gameData.queue.id;
      if (session?.gameData?.queue?.gameMode) this.currentGameMode = session.gameData.queue.gameMode.toUpperCase();

      if (phase === 'ChampSelect') {
        try {
          const rawSession = await this.lcuRequest<RawLcuSession>('/lol-champ-select/v1/session');
          const skipSelect = Boolean(rawSession?.skipChampionSelect) || this.isSwiftplayContext();
          if (skipSelect) {
            const lobbyState = await this.readSwiftplayChampSelect();
            if (lobbyState) {
              this.setChampSelectState(lobbyState);
            } else if (this.champSelectState?.timerPhase !== 'SWIFTPLAY') {
              this.setChampSelectState(null);
            }
          } else {
            this.setChampSelectState(this.mapSession(rawSession));
          }
        } catch {
          const lobbyState = this.isSwiftplayContext() || SWIFTPLAY_PREGAME_PHASES.has(phase)
            ? await this.readSwiftplayChampSelect()
            : null;
          this.setChampSelectState(lobbyState);
        }
      } else if (phase === 'Lobby' || phase === 'Matchmaking' || phase === 'ReadyCheck' || phase === 'GameStart') {
        const lobbyState = await this.readSwiftplayChampSelect();
        if (lobbyState) {
          this.setChampSelectState(lobbyState);
        } else if (
          this.champSelectState?.timerPhase === 'SWIFTPLAY' &&
          (phase === 'Matchmaking' || phase === 'ReadyCheck' || phase === 'GameStart')
        ) {
          // Keep the last Swiftplay loadout while queue/ready-check briefly hide the lobby payload.
        } else if (this.champSelectState !== null) {
          this.setChampSelectState(null);
        }
      } else if (this.champSelectState !== null) {
        this.setChampSelectState(null);
      }
    } catch {
      if (this.connected) {
        this.connected = false;
        this.credentials = null;
        this.currentPhase = 'None';
        this.currentQueueId = 0;
        this.currentGameMode = '';
        this.lobbySlots = [];
        this.champSelectState = null;
        this.emit('disconnected');
      }
    } finally {
      this.pollingInFlight = false;
    }
  }

  mapSession(raw: RawLcuSession): LcuChampSelectState {
    const localCell = raw.localPlayerCellId ?? -1;

    // Extract active or completed pick actions per cellId so hovered picks are recognized immediately
    const pickByCell = new Map<number, { championId: number; completed: boolean }>();
    for (const group of raw.actions ?? []) {
      for (const act of group ?? []) {
        if (act.type === 'pick' && typeof act.actorCellId === 'number' && (act.championId ?? 0) > 0) {
          pickByCell.set(act.actorCellId, {
            championId: act.championId!,
            completed: Boolean(act.completed),
          });
        }
      }
    }

    const inferSlotRole = (slot: RawLcuSlot, champName: string): Role => {
      const explicit = mapLcuRole(slot.assignedPosition);
      if (explicit !== 'UNKNOWN') return explicit;
      if (slot.spell1Id === SMITE_SPELL_ID || slot.spell2Id === SMITE_SPELL_ID) {
        return 'JUNGLE';
      }
      if (champName && champName !== 'Sin elegir' && !champName.startsWith('Champ#')) {
        const tags = this.patchService.getChampionTags(champName);
        if (tags.roles.length > 0) return tags.roles[0];
      }
      return 'UNKNOWN';
    };

    const mapSlot = (slot: RawLcuSlot): LcuTeamSlot & { locked: boolean } => {
      const actionInfo = pickByCell.get(slot.cellId);
      const effectiveChampId =
        (slot.championId ?? 0) > 0
          ? slot.championId
          : (actionInfo?.championId ?? 0) > 0
            ? actionInfo!.championId
            : slot.championPickIntent ?? 0;

      const locked =
        (slot.championId ?? 0) > 0 && (actionInfo ? actionInfo.completed : true);

      const champ = effectiveChampId > 0 ? this.patchService.getChampionByNumericId(effectiveChampId) : undefined;
      const championName =
        champ?.name ?? (effectiveChampId > 0 ? `Champ#${effectiveChampId}` : 'Sin elegir');

      return {
        cellId: slot.cellId,
        championId: effectiveChampId,
        championName,
        assignedPosition: inferSlotRole(slot, championName),
        spell1Id: slot.spell1Id ?? 0,
        spell2Id: slot.spell2Id ?? 0,
        summonerId: slot.summonerId,
        isLocalPlayer: slot.cellId === localCell,
        locked,
      };
    };

    const myTeamMapped = (raw.myTeam ?? []).map(mapSlot);
    const theirTeamMapped = (raw.theirTeam ?? []).map(mapSlot);

    // Deduce local player's role if still UNKNOWN and 3-4 teammates already cover roles
    const localSlot = myTeamMapped.find((s) => s.isLocalPlayer);
    if (localSlot && localSlot.assignedPosition === 'UNKNOWN') {
      const takenRoles = new Set(
        myTeamMapped.filter((s) => !s.isLocalPlayer && s.assignedPosition !== 'UNKNOWN').map((s) => s.assignedPosition),
      );
      const allRoles: Role[] = ['JUNGLE', 'UTILITY', 'TOP', 'MIDDLE', 'BOTTOM'];
      const remaining = allRoles.filter((r) => !takenRoles.has(r));
      if (remaining.length === 1) {
        localSlot.assignedPosition = remaining[0];
      }
    }

    const stripLocked = ({ locked: _locked, ...rest }: LcuTeamSlot & { locked: boolean }): LcuTeamSlot => rest;

    return {
      active: true,
      phase: 'ChampSelect',
      localPlayerCellId: localCell,
      localAssignedPosition: localSlot?.assignedPosition ?? 'UNKNOWN',
      localChampionId: localSlot?.championId ?? 0,
      localChampionName: localSlot?.championName ?? 'Sin elegir',
      localChampionLocked: Boolean(localSlot?.locked || raw.timer?.phase === 'FINALIZATION'),
      myTeam: myTeamMapped.map(stripLocked),
      theirTeam: theirTeamMapped.map(stripLocked),
      bans: {
        myTeamBans: raw.bans?.myTeamBans ?? [],
        theirTeamBans: raw.bans?.theirTeamBans ?? [],
      },
      timerPhase: raw.timer?.phase ?? 'PLANNING',
      gameMode: this.currentGameMode || undefined,
      queueId: this.currentQueueId || undefined,
    };
  }

  /**
   * Loads recommended rune page into League Client.
   * Automatically handles "Max pages reached" (HTTP 400) by reusing an existing Copiloto page
   * or the currently selected/last editable rune page (never touches Riot's locked preset pages).
   */
  async applyRunePage(payload: LcuRunePagePayload): Promise<{ ok: boolean; message: string }> {
    if (this.mockChampSelect && !this.connected) {
      return {
        ok: true,
        message: `[Demo] Runas "${payload.name}" listas.`,
      };
    }

    if (!this.connected) {
      return { ok: false, message: 'Cliente de LoL no detectado.' };
    }

    const pages = await this.lcuRequest<LcuRunePageRecord[]>('/lol-perks/v1/pages');
    const editablePages = pages.filter((p) => p.isEditable !== false && p.isDeletable !== false);

    const existingCopilot = editablePages.find(
      (p) =>
        p.name === payload.name ||
        p.name.startsWith('Copiloto:') ||
        p.name.startsWith('LoL Copiloto'),
    );

    const body = {
      name: payload.name,
      primaryStyleId: payload.primaryStyleId,
      subStyleId: payload.subStyleId,
      selectedPerkIds: payload.selectedPerkIds,
      current: true,
    };

    const replacePage = async (target: LcuRunePageRecord): Promise<number> => {
      try {
        const updated = await this.lcuRequest<{ id?: number }>(`/lol-perks/v1/pages/${target.id}`, 'PUT', {
          ...target,
          ...body,
        });
        return updated?.id ?? target.id;
      } catch {
        await this.lcuRequest(`/lol-perks/v1/pages/${target.id}`, 'DELETE');
        const created = await this.lcuRequest<{ id: number }>('/lol-perks/v1/pages', 'POST', body);
        return created.id;
      }
    };

    let activePageId: number | undefined;

    if (existingCopilot) {
      activePageId = await replacePage(existingCopilot);
    } else {
      try {
        const created = await this.lcuRequest<{ id: number }>('/lol-perks/v1/pages', 'POST', body);
        activePageId = created?.id;
      } catch {
        // Max pages reached (or slot full): reuse current editable page or last editable page
        const victim = editablePages.find((p) => p.current) ?? editablePages[editablePages.length - 1];
        if (!victim) {
          return {
            ok: false,
            message: 'Tu cuenta no tiene páginas de runas editables disponibles.',
          };
        }
        activePageId = await replacePage(victim);
      }
    }

    if (activePageId) {
      await this.lcuRequest('/lol-perks/v1/currentpage', 'PUT', activePageId).catch(() => {});
    }

    return { ok: true, message: `Runas "${payload.name}" activadas en LoL.` };
  }

  private isCopilotItemSetUid(uid?: string): boolean {
    return uid === COPILOT_ITEM_SET_UID || Boolean(uid?.startsWith('lol-copiloto-'));
  }

  private encodeSlotPerks(page: LcuRunePagePayload): string {
    return JSON.stringify({
      perkIds: page.selectedPerkIds,
      perkStyle: page.primaryStyleId,
      perkSubStyle: page.subStyleId,
    });
  }

  private serializeSlotForWrite(slot: RawLobbySlot): RawLobbySlot {
    const spells = this.slotSpellIds(slot);
    const perks =
      typeof slot.perks === 'string'
        ? slot.perks
        : slot.perks
          ? JSON.stringify(slot.perks)
          : '';
    return {
      championId: slot.championId ?? 0,
      positionPreference: slot.positionPreference,
      skinId: slot.skinId,
      perks,
      spell1: spells.spell1Id,
      spell2: spells.spell2Id,
    };
  }

  /**
   * Creates/updates an item set for the selected champion in League Client.
   */
  async applyItemSet(
    championId: number,
    title: string,
    blocks: LcuItemSetBlock[],
  ): Promise<{ ok: boolean; message: string }> {
    return this.applyItemSets([{ championId, title, blocks, uid: COPILOT_ITEM_SET_UID }]);
  }

  async applyItemSets(sets: CopilotItemSetApply[]): Promise<{ ok: boolean; message: string }> {
    const titles = sets.map((s) => s.title).filter(Boolean);
    if (this.mockChampSelect && !this.connected) {
      return {
        ok: true,
        message: `[Demo] Tienda "${titles.join(' · ') || 'lista'}" lista.`,
      };
    }

    if (!this.connected) {
      return { ok: false, message: 'Cliente de LoL no detectado.' };
    }
    if (sets.length === 0) {
      return { ok: false, message: 'No hay tiendas para cargar.' };
    }

    const summoner = await this.lcuRequest<{ summonerId: number }>('/lol-summoner/v1/current-summoner');
    if (!summoner?.summonerId) {
      return { ok: false, message: 'No se pudo obtener tu summonerId desde el cliente.' };
    }

    const currentSetsResp = await this.lcuRequest<{
      accountId?: number;
      itemSets?: Array<{ uid?: string; title?: string; [key: string]: unknown }>;
    }>(`/lol-item-sets/v1/item-sets/${summoner.summonerId}/sets`);

    const filteredSets = (currentSetsResp?.itemSets ?? []).filter((s) => !this.isCopilotItemSetUid(s.uid));
    const newSets = sets.map((set, index) => ({
      uid:
        set.uid ??
        (set.role && set.role !== 'UNKNOWN'
          ? `lol-copiloto-${set.championId}-${set.role}`
          : `lol-copiloto-${set.championId || index}`),
      title: set.title,
      type: 'custom',
      map: 'SR',
      mode: 'any',
      associatedChampions: set.championId > 0 ? [set.championId] : [],
      associatedMaps: [11, 12],
      blocks: set.blocks,
      sortrank: index,
    }));

    await this.lcuRequest(`/lol-item-sets/v1/item-sets/${summoner.summonerId}/sets`, 'PUT', {
      accountId: currentSetsResp?.accountId ?? summoner.summonerId,
      itemSets: [...newSets, ...filteredSets],
    });

    return {
      ok: true,
      message: titles.length > 1 ? `Tiendas "${titles.join('" y "')}" listas.` : `Tienda "${titles[0]}" lista.`,
    };
  }

  /**
   * Optional auto-summoner-spells setter: respects the player's current Flash key (D or F).
   */
  async applySummonerSpells(
    defaultFlashSpell1Id: number,
    secondarySpell2Id: number,
  ): Promise<{ ok: boolean; message: string }> {
    if (this.mockChampSelect && !this.connected) {
      return { ok: true, message: '[Demo] Hechizos listos.' };
    }
    if (!this.connected) {
      return { ok: false, message: 'Cliente de LoL no detectado.' };
    }

    const cs = this.getChampSelectState();
    if (cs?.timerPhase === 'SWIFTPLAY' || this.isSwiftplayContext()) {
      return this.applySwiftplayLobbySpells(defaultFlashSpell1Id, secondarySpell2Id);
    }
    const localSlot = cs?.myTeam.find((s) => s.isLocalPlayer);

    // Preserve user's preferred Flash slot if Flash (4) is currently on F (spell2Id)
    let spell1Id = defaultFlashSpell1Id;
    let spell2Id = secondarySpell2Id;
    if (localSlot && localSlot.spell2Id === 4 && defaultFlashSpell1Id === 4) {
      spell1Id = secondarySpell2Id;
      spell2Id = 4;
    }

    if (localSlot && localSlot.spell1Id === spell1Id && localSlot.spell2Id === spell2Id) {
      return { ok: true, message: 'Hechizos ya configurados.' };
    }

    await this.lcuRequest('/lol-champ-select/v1/session/my-selection', 'PATCH', {
      spell1Id,
      spell2Id,
    });

    return { ok: true, message: 'Hechizos ajustados.' };
  }

  private flashAwareSpells(
    currentSpell2Id: number,
    defaultFlashSpell1Id: number,
    secondarySpell2Id: number,
  ): { spell1Id: number; spell2Id: number } {
    if (currentSpell2Id === 4 && defaultFlashSpell1Id === 4) {
      return { spell1Id: secondarySpell2Id, spell2Id: 4 };
    }
    return { spell1Id: defaultFlashSpell1Id, spell2Id: secondarySpell2Id };
  }

  private async applySwiftplayLobbySpells(
    defaultFlashSpell1Id: number,
    secondarySpell2Id: number,
  ): Promise<{ ok: boolean; message: string }> {
    const targetRole = this.getChampSelectState()?.localAssignedPosition;
    const slots = this.getChampSelectState()?.swiftplaySlots ?? [];
    const patches: SwiftplaySlotLoadoutPatch[] = slots
      .filter((slot) => slot.championId > 0 && (!targetRole || targetRole === 'UNKNOWN' || slot.assignedPosition === targetRole))
      .map((slot) => ({
        slotIndex: slot.slotIndex,
        championId: slot.championId,
        role: slot.assignedPosition,
        spell1Id: defaultFlashSpell1Id,
        spell2Id: secondarySpell2Id,
      }));
    if (patches.length === 0) {
      return this.applySwiftplaySlotLoadouts(
        [
          {
            slotIndex: 0,
            spell1Id: defaultFlashSpell1Id,
            spell2Id: secondarySpell2Id,
          },
        ],
        true,
      );
    }
    return this.applySwiftplaySlotLoadouts(patches, true);
  }

  async applySwiftplaySlotLoadouts(
    patches: SwiftplaySlotLoadoutPatch[],
    applySpells: boolean,
  ): Promise<{ ok: boolean; message: string }> {
    if (this.mockChampSelect && !this.connected) {
      return { ok: true, message: '[Demo] Builds de Modo rápido listas.' };
    }
    if (!this.connected) {
      return { ok: false, message: 'Cliente de LoL no detectado.' };
    }

    let slots = await this.readRemoteSwiftplaySlots();
    if (slots.length === 0) slots = this.lobbySlots;
    if (slots.length === 0) {
      return { ok: false, message: 'No se encontraron slots de Modo rápido en el lobby.' };
    }

    const nextSlots = slots.map((slot, index) => {
      const patch = patches.find((entry) => entry.slotIndex === index);
      const written = this.serializeSlotForWrite(slot);
      if (!patch) return written;
      if (patch.championId && (slot.championId ?? 0) > 0 && patch.championId !== slot.championId) {
        return written;
      }

      if (applySpells && patch.spell1Id && patch.spell2Id) {
        const current = this.slotSpellIds(slot);
        const spells = this.flashAwareSpells(current.spell2Id, patch.spell1Id, patch.spell2Id);
        written.spell1 = spells.spell1Id;
        written.spell2 = spells.spell2Id;
      }
      if (patch.runePage && patch.runePage.selectedPerkIds.length === 9) {
        written.perks = this.encodeSlotPerks(patch.runePage);
      }
      return written;
    });

    await this.lcuRequest('/lol-lobby/v1/lobby/members/localMember/player-slots', 'PUT', nextSlots);
    this.lobbySlots = nextSlots;
    return { ok: true, message: 'Runas y hechizos de cada rol listos en Modo rápido.' };
  }

  /**
   * Optional manual hover ONLY (NEVER auto-locks: completed is hardcoded to false).
   * Supports active Draft turn (isInProgress: true), Draft PLANNING / pre-turn Pick Intent
   * and Blind/Practice/Custom pick actions (isInProgress: false), plus ARAM bench swaps.
   * Never touches 'ban' actions and never fakes success via /my-selection.
   */
  async hoverChampionInChampSelect(championId: number): Promise<{ ok: boolean; message: string }> {
    const champ = this.patchService.getChampionByNumericId(championId);
    const champName = champ?.name ?? `Champ#${championId}`;

    if (this.mockChampSelect && !this.connected) {
      this.mockChampSelect = {
        ...this.mockChampSelect,
        localChampionId: championId,
        localChampionName: champName,
        myTeam: this.mockChampSelect.myTeam.map((s) =>
          s.isLocalPlayer ? { ...s, championId, championName: champName } : s,
        ),
      };
      this.emit('champSelectUpdate', this.getChampSelectState());
      return { ok: true, message: `[Demo] Pre-seleccionado (Hover): ${champName}.` };
    }

    if (!this.connected) {
      return { ok: false, message: 'Cliente de LoL no detectado.' };
    }

    if (this.getChampSelectState()?.timerPhase === 'SWIFTPLAY' || this.isSwiftplayContext()) {
      return {
        ok: false,
        message: `En Modo rápido el campeón se elige en el lobby de LoL. Runas y tienda de ${champName} ya se pueden cargar.`,
      };
    }

    const session = await this.lcuRequest<
      RawLcuSession & { benchEnabled?: boolean; benchChampions?: Array<{ championId?: number }> }
    >('/lol-champ-select/v1/session');
    const localCell = session.localPlayerCellId ?? -1;

    let activePickActionId: number | null = null;
    let pendingPickActionId: number | null = null;
    let hasCompletedPick = false;
    let hasActiveBanTurn = false;

    for (const group of session.actions ?? []) {
      for (const act of group ?? []) {
        if (act.actorCellId !== localCell) continue;
        if (act.type === 'ban' && !act.completed && act.isInProgress) {
          hasActiveBanTurn = true;
        }
        if (act.type === 'pick') {
          if (act.completed) {
            hasCompletedPick = true;
          } else if (typeof act.id === 'number') {
            if (act.isInProgress && activePickActionId === null) {
              activePickActionId = act.id;
            } else if (pendingPickActionId === null) {
              pendingPickActionId = act.id;
            }
          }
        }
      }
    }

    const targetActionId = activePickActionId ?? pendingPickActionId;
    const isTurnNow = activePickActionId !== null;

    if (targetActionId !== null) {
      try {
        try {
          await this.lcuRequest(`/lol-champ-select/v1/session/actions/${targetActionId}`, 'PATCH', {
            championId,
            completed: false,
          });
        } catch (firstErr) {
          if (!isTurnNow) {
            // Some LCU phases accept { championId } without 'completed' for pre-turn pick intent
            await this.lcuRequest(`/lol-champ-select/v1/session/actions/${targetActionId}`, 'PATCH', {
              championId,
            });
          } else {
            throw firstErr;
          }
        }

        const refreshed = await this.lcuRequest<RawLcuSession>('/lol-champ-select/v1/session').catch(() => null);
        if (refreshed) {
          this.champSelectState = this.mapSession(refreshed);
          this.emit('champSelectUpdate', this.champSelectState);
        }

        return {
          ok: true,
          message: isTurnNow
            ? `Pre-seleccionado en LoL: ${champName} (confirma "Fijar" en el cliente).`
            : `Intención (Hover) marcada en LoL: ${champName}.`,
        };
      } catch {
        const pickable = await this.lcuRequest<number[]>('/lol-champ-select/v1/pickable-champion-ids').catch(
          () => null,
        );
        if (Array.isArray(pickable) && pickable.length > 0 && !pickable.includes(championId)) {
          return {
            ok: false,
            message: `${champName} no está disponible en LoL (no comprado, o ya elegido/baneado).`,
          };
        }
        if (hasActiveBanTurn) {
          return {
            ok: false,
            message: `Termina tu turno de BAN en LoL primero; runas y tienda de ${champName} ya están listas.`,
          };
        }
        return {
          ok: false,
          message: `LoL aún no permite Hover en esta sub-fase; runas y tienda de ${champName} ya quedaron listas.`,
        };
      }
    }

    if (hasCompletedPick) {
      return {
        ok: false,
        message: 'Ya fijaste tu campeón en LoL; solo se actualizaron runas y tienda.',
      };
    }

    if (
      session.benchEnabled &&
      Array.isArray(session.benchChampions) &&
      session.benchChampions.some((b) => b.championId === championId)
    ) {
      try {
        await this.lcuRequest(`/lol-champ-select/v1/session/bench/swap/${championId}`, 'POST');
        return { ok: true, message: `Cambiado desde la banca en LoL: ${champName}.` };
      } catch {
        // fall through
      }
    }

    return {
      ok: false,
      message: `Esta cola no soporta Hover automático; nombre copiado y runas/tienda de ${champName} listas.`,
    };
  }
}
