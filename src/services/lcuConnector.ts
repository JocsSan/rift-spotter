import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import { config } from '../config.js';
import type { LcuChampSelectState, LcuItemSetBlock, LcuRunePagePayload, LcuTeamSlot, Role } from '../types/lol.js';
import { localHttpsRequest } from '../utils/localHttps.js';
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

const DEFAULT_LOCKFILE_PATHS = [
  '/lol/lockfile',
  'C:\\Riot Games\\League of Legends\\lockfile',
  'D:\\Riot Games\\League of Legends\\lockfile',
  'E:\\Riot Games\\League of Legends\\lockfile',
  'C:\\Program Files\\Riot Games\\League of Legends\\lockfile',
  'C:\\Program Files (x86)\\Riot Games\\League of Legends\\lockfile',
];

export class LcuConnectorService extends EventEmitter {
  private timer: NodeJS.Timeout | null = null;
  private credentials: LockfileCredentials | null = null;
  private connected = false;
  private currentPhase = 'None';
  private champSelectState: LcuChampSelectState | null = null;
  private mockChampSelect: LcuChampSelectState | null = null;
  private pollingInFlight = false;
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
    return this.mockChampSelect ? 'ChampSelect' : this.currentPhase;
  }

  getChampSelectState(): LcuChampSelectState | null {
    return this.mockChampSelect ?? this.champSelectState;
  }

  setMockChampSelect(state: LcuChampSelectState | null): void {
    this.mockChampSelect = state;
    this.emit('champSelectUpdate', this.getChampSelectState());
  }

  private async readLockfile(): Promise<LockfileCredentials | null> {
    const candidates = config.lolLockfilePath
      ? [config.lolLockfilePath, ...DEFAULT_LOCKFILE_PATHS]
      : DEFAULT_LOCKFILE_PATHS;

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

  private async poll(): Promise<void> {
    if (this.pollingInFlight) return;
    this.pollingInFlight = true;

    try {
      const creds = await this.readLockfile();
      if (!creds) {
        if (this.connected) {
          this.connected = false;
          this.credentials = null;
          this.currentPhase = 'None';
          this.champSelectState = null;
          this.emit('disconnected');
        }
        return;
      }

      this.credentials = creds;
      const phase = await this.lcuRequest<string>('/lol-gameflow/v1/gameflow-phase');

      if (!this.connected) {
        this.connected = true;
        this.emit('connected');
      }

      if (phase !== this.currentPhase) {
        this.currentPhase = phase;
        this.emit('phaseChange', phase);
      }

      if (phase === 'ChampSelect') {
        const rawSession = await this.lcuRequest<RawLcuSession>('/lol-champ-select/v1/session');
        const mapped = this.mapSession(rawSession);
        this.champSelectState = mapped;
        this.emit('champSelectUpdate', mapped);
      } else if (this.champSelectState !== null) {
        this.champSelectState = null;
        this.emit('champSelectUpdate', null);
      }
    } catch {
      if (this.connected) {
        this.connected = false;
        this.credentials = null;
        this.currentPhase = 'None';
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

  /**
   * Creates/updates an item set for the selected champion in League Client.
   */
  async applyItemSet(
    championId: number,
    title: string,
    blocks: LcuItemSetBlock[],
  ): Promise<{ ok: boolean; message: string }> {
    if (this.mockChampSelect && !this.connected) {
      return {
        ok: true,
        message: `[Demo] Tienda "${title}" lista.`,
      };
    }

    if (!this.connected) {
      return { ok: false, message: 'Cliente de LoL no detectado.' };
    }

    const summoner = await this.lcuRequest<{ summonerId: number }>('/lol-summoner/v1/current-summoner');
    if (!summoner?.summonerId) {
      return { ok: false, message: 'No se pudo obtener tu summonerId desde el cliente.' };
    }

    const currentSetsResp = await this.lcuRequest<{
      accountId?: number;
      itemSets?: Array<{ uid?: string; title?: string; [key: string]: unknown }>;
    }>(`/lol-item-sets/v1/item-sets/${summoner.summonerId}/sets`);

    const filteredSets = (currentSetsResp?.itemSets ?? []).filter((s) => s.uid !== 'lol-copiloto-dynamic');
    const newSet = {
      uid: 'lol-copiloto-dynamic',
      title,
      type: 'custom',
      map: 'SR',
      mode: 'any',
      associatedChampions: championId > 0 ? [championId] : [],
      associatedMaps: [11, 12],
      blocks,
      sortrank: 0,
    };

    await this.lcuRequest(`/lol-item-sets/v1/item-sets/${summoner.summonerId}/sets`, 'PUT', {
      accountId: currentSetsResp?.accountId ?? summoner.summonerId,
      itemSets: [newSet, ...filteredSets],
    });

    return { ok: true, message: `Tienda "${title}" lista.` };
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
