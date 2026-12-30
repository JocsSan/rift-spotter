import { z } from 'zod';
import { config } from '../config.js';
import { hasMutualExclusivityConflict } from '../engine/itemExclusivity.js';
import { buildDeterministicFallbackAdvice } from '../engine/mathEngine.js';
import type {
  AdviceType,
  CopilotAdviceOption,
  CopilotAdviceResponse,
  DraftRecommendation,
  GameMathSnapshot,
  LcuChampSelectState,
  LiveGameData,
} from '../types/lol.js';
import type { PatchSyncService } from './patchSync.js';

const normalizePriority = (val: unknown): 'PRIMARY' | 'ALTERNATIVE' | 'CAUTION' => {
  if (val === 1 || val === '1') return 'PRIMARY';
  if (val === 2 || val === '2') return 'ALTERNATIVE';
  if (val === 3 || val === '3') return 'CAUTION';
  const upper = typeof val === 'string' ? val.toUpperCase().trim() : '';
  if (upper === 'PRIMARY' || upper === 'ALTERNATIVE' || upper === 'CAUTION') return upper;
  return 'ALTERNATIVE';
};

const AiOptionSchema = z.object({
  title: z.string().min(2),
  rationale: z.string().min(3),
  itemId: z.number().int().positive().nullable().optional(),
  priority: z.preprocess(normalizePriority, z.enum(['PRIMARY', 'ALTERNATIVE', 'CAUTION'])).default('PRIMARY'),
});

const AiOutputSchema = z.object({
  headline: z.string().min(3),
  spokenSummary: z.string().min(5),
  options: z.array(AiOptionSchema).min(1).max(4),
});

interface CacheEntry {
  expiresAt: number;
  response: CopilotAdviceResponse;
}

export type AiProviderMode = 'gemini' | 'ollama' | 'math';

export interface OrchestratorDeps {
  mode?: AiProviderMode;
  geminiApiKey?: string;
  geminiPrimaryModel?: string;
  geminiFallbackModel?: string;
  ollamaUrl?: string;
  ollamaLiveModel?: string;
  cacheTtlMs?: number;
  fetchImpl?: typeof fetch;
}

export interface OrchestratorSettings {
  mode: AiProviderMode;
  geminiApiKey: string;
  ollamaUrl: string;
  ollamaLiveModel: string;
}

function buildFingerprint(
  queryType: AdviceType,
  snapshot: GameMathSnapshot,
  liveData?: LiveGameData,
): string {
  const totalKills = liveData
    ? liveData.allPlayers.reduce((sum, p) => sum + p.scores.kills, 0)
    : snapshot.myKills;
  const totalItemsCount = liveData
    ? liveData.allPlayers.reduce((sum, p) => sum + p.items.length, 0)
    : snapshot.myItemIds.length;

  const bucketTime = Math.floor(snapshot.gameTimeSec / 20);
  const bucketGold = Math.floor(snapshot.currentGold / 150);

  return `${queryType}:${snapshot.myRole}:${bucketTime}:${bucketGold}:${totalKills}:${totalItemsCount}`;
}

export class AiOrchestratorService {
  private cache = new Map<string, CacheEntry>();
  private mode: AiProviderMode;
  private geminiApiKey: string;
  private readonly geminiPrimaryModel: string;
  private readonly geminiFallbackModel: string;
  private ollamaUrl: string;
  private ollamaLiveModel: string;
  private readonly cacheTtlMs: number;
  private readonly fetchFn: typeof fetch;

  constructor(private readonly patchService: PatchSyncService, deps: OrchestratorDeps = {}) {
    this.geminiApiKey = deps.geminiApiKey ?? config.geminiApiKey;
    this.geminiPrimaryModel = deps.geminiPrimaryModel ?? config.geminiPrimaryModel;
    this.geminiFallbackModel = deps.geminiFallbackModel ?? config.geminiFallbackModel;
    this.ollamaUrl = deps.ollamaUrl ?? config.ollamaUrl;
    this.ollamaLiveModel = deps.ollamaLiveModel ?? config.ollamaLiveModel;
    this.cacheTtlMs = deps.cacheTtlMs ?? config.adviceCacheTtlMs;
    this.fetchFn = deps.fetchImpl ?? fetch;
    this.mode = deps.mode ?? (this.geminiApiKey ? 'gemini' : this.ollamaUrl ? 'ollama' : 'math');
  }

  applySettings(settings: OrchestratorSettings): void {
    this.mode = settings.mode;
    this.geminiApiKey = settings.geminiApiKey;
    this.ollamaUrl = settings.ollamaUrl;
    this.ollamaLiveModel = settings.ollamaLiveModel;
    this.clearCache();
  }

  getMode(): AiProviderMode {
    return this.mode;
  }

  clearCache(): void {
    this.cache.clear();
  }

  private canUseGemini(): boolean {
    return this.mode === 'gemini' && Boolean(this.geminiApiKey);
  }

  private canUseOllama(): boolean {
    return this.mode === 'ollama' && Boolean(this.ollamaUrl);
  }

  async getLiveAdvice(
    snapshot: GameMathSnapshot,
    queryType: AdviceType,
    liveData?: LiveGameData,
  ): Promise<CopilotAdviceResponse> {
    const start = Date.now();
    const key = buildFingerprint(queryType, snapshot, liveData);
    const cached = this.cache.get(key);
    if (cached && cached.expiresAt > Date.now()) {
      return {
        ...cached.response,
        cached: true,
        latencyMs: Date.now() - start,
      };
    }

    const systemPrompt = this.buildSystemPrompt(queryType, snapshot);
    const userPrompt = this.buildCompactUserContext(snapshot, queryType);

    let parsedRaw: z.infer<typeof AiOutputSchema> | null = null;
    let usedProvider: CopilotAdviceResponse['provider'] = 'math-fallback';

    // 1. Primary Cloud: configured Gemini primary model
    if (this.canUseGemini()) {
      try {
        parsedRaw = await this.callGemini(this.geminiPrimaryModel, systemPrompt, userPrompt, 9000);
        usedProvider = this.geminiPrimaryModel;
      } catch {
        // 2. Fallback Cloud: configured Gemini fallback model
        try {
          parsedRaw = await this.callGemini(this.geminiFallbackModel, systemPrompt, userPrompt, 9000);
          usedProvider = this.geminiFallbackModel;
        } catch {
          parsedRaw = null;
        }
      }
    }

    // 3. Local Fallback: Ollama
    if (!parsedRaw && this.canUseOllama()) {
      try {
        parsedRaw = await this.callOllama(systemPrompt, userPrompt, 7000);
        usedProvider = 'ollama-local';
      } catch {
        parsedRaw = null;
      }
    }

    let finalResponse: CopilotAdviceResponse;
    if (parsedRaw) {
      finalResponse = this.sanitizeAndGroundResponse(parsedRaw, snapshot, queryType, usedProvider, Date.now() - start);
    } else {
      finalResponse = buildDeterministicFallbackAdvice(snapshot, queryType);
      finalResponse.latencyMs = Math.max(1, Date.now() - start);
    }

    this.cache.set(key, {
      expiresAt: Date.now() + this.cacheTtlMs,
      response: finalResponse,
    });

    return finalResponse;
  }

  async getDraftAdvice(
    champSelect: LcuChampSelectState,
    draftRec: DraftRecommendation,
  ): Promise<CopilotAdviceResponse> {
    const start = Date.now();
    const myTeamStr = champSelect.myTeam
      .map((s) => `${s.assignedPosition}:${s.championName}${s.isLocalPlayer ? '(TÚ)' : ''}`)
      .join(', ');
    const theirTeamStr = champSelect.theirTeam
      .filter((s) => s.championId > 0)
      .map((s) => `${s.assignedPosition}:${s.championName}`)
      .join(', ');

    const hasPickedChamp = champSelect.localChampionId > 0 && champSelect.localChampionName !== 'Sin elegir';
    const topPick = draftRec.suggestedChampions[0];

    const fallback: CopilotAdviceResponse = {
      type: 'draft',
      role: champSelect.localAssignedPosition,
      headline: hasPickedChamp
        ? `Plan de partida con ${champSelect.localChampionName} (${draftRec.archetypeLabel ?? ''})`
        : topPick
          ? `Recomendado: ${topPick.name} (${topPick.metaWinratePct}% WR · ${topPick.fitScorePct}% Sinergia)`
          : (draftRec.alerts[0] ?? 'Análisis de Draft listo'),
      spokenSummary: hasPickedChamp
        ? `Elegiste ${champSelect.localChampionName}. ${draftRec.alerts[0] ?? ''} Runas y ruta completa de tienda listas.`
        : `${topPick ? `Tu mejor opción es ${topPick.name} con ${topPick.metaWinratePct} por ciento de winrate. ` : ''}${draftRec.alerts[0] ?? ''}`.trim(),
      options: draftRec.suggestedChampions.slice(0, 5).map((c) => ({
        title: `${c.name} · ${c.metaWinratePct}% WR (${c.fitScorePct}% Sinergia)`,
        rationale: c.reason,
        priority:
          c.category === 'POOL_WARNING'
            ? ('CAUTION' as const)
            : c.category === 'PERSONAL_BEST'
              ? ('PRIMARY' as const)
              : ('ALTERNATIVE' as const),
      })),
      provider: 'math-fallback',
      cached: false,
      latencyMs: 2,
      generatedAt: new Date().toISOString(),
      patchVersion: this.patchService.getPatchVersion(),
    };

    if (!this.canUseGemini() && !this.canUseOllama()) {
      return fallback;
    }

    const systemPrompt = hasPickedChamp
      ? 'Eres un coach táctico de LoL en Español. El jugador YA seleccionó su campeón: dale en 3 puntos concretos su Plan de los primeros 10 minutos, su Ruta de Ítems inicial/core y a quién cuidar del rival, citando porcentajes reales proporcionados. Responde SOLO JSON {headline, spokenSummary, options:[{title, rationale, priority}]}. spokenSummary máximo 2 frases.'
      : 'Eres un coach táctico de LoL en Español. Recomienda 4 a 5 opciones NO repetitivas usando OBLIGATORIAMENTE los números exactos proporcionados (% WR del parche, % Sinergia, Maestría/Puntos del jugador y % WR personal): distingue entre (1) lo que el jugador ya domina en su cuenta, (2) el mejor pick meta estadístico, y (3) alternativas o advertencias si un campeón de su pool tiene bajo WR/mal encaje. Responde SOLO JSON {headline, spokenSummary, options:[{title, rationale, priority}]}. spokenSummary máximo 2 frases.';

    const userPrompt = `Draft actual (Rol: ${champSelect.localAssignedPosition}, Campeón actual: ${champSelect.localChampionName}):
Aliados: ${myTeamStr}
Rivales visibles: ${theirTeamStr || 'ninguno aún'}
Balance aliado: ${JSON.stringify(draftRec.teamDamageBalance)}
Alertas: ${draftRec.alerts.join(' | ')}
Candidatos evaluados con estadísticas reales:
${draftRec.suggestedChampions.map((c) => `- [${c.category}] ${c.name}: ${c.metaWinratePct}% WR Parche | ${c.fitScorePct}% Sinergia | Cuenta jugador: ${c.personalSummary} | Nota: ${c.reason}`).join('\n')}`;

    try {
      const parsed = this.canUseGemini()
        ? await this.callGemini(this.geminiPrimaryModel, systemPrompt, userPrompt, 9000)
        : await this.callOllama(systemPrompt, userPrompt, 7000);
      return {
        type: 'draft',
        role: champSelect.localAssignedPosition,
        headline: parsed.headline,
        spokenSummary: parsed.spokenSummary,
        options: parsed.options.map((o) => ({
          title: o.title,
          rationale: o.rationale,
          priority: o.priority,
        })),
        provider: this.canUseGemini() ? this.geminiPrimaryModel : 'ollama-local',
        cached: false,
        latencyMs: Date.now() - start,
        generatedAt: new Date().toISOString(),
        patchVersion: this.patchService.getPatchVersion(),
      };
    } catch {
      return fallback;
    }
  }

  private buildSystemPrompt(queryType: AdviceType, snapshot: GameMathSnapshot): string {
    const roleGuidance: Record<string, string> = {
      JUNGLE:
        'Rol JUNGLA: evalúa si conviene gankear una línea (según gankSetupScore y nivel/oro) o hacer ciclo de campamentos para subir CS/min. Advierte explícitamente líneas DANGER_1V2.',
      UTILITY:
        'Rol SUPPORT: evalúa si hacer roam a Mid/Río o proteger al ADC, y define a quién hacer peel vs sobre quién hacer engage según la mayor amenaza rival.',
      TOP: 'Rol TOP: evalúa el 1v1 en nivel/ítems, cuándo congelar/farmear seguro y cuándo presionar lateral (splitpush) o bajar con TP.',
      MIDDLE: 'Rol MID: evalúa prioridad de oleada (waveclear), ventanas de roam hacia líneas fuertes o farmeo seguro.',
      BOTTOM: 'Rol ADC: evalúa seguridad frente a asesinos rivales, meta de farmeo y oro faltante para picos de 2-3 ítems.',
      UNKNOWN: 'Adapta la recomendación de macro al campeón y ventaja actual.',
    };

    const itemRule =
      queryType === 'autopilot'
        ? `MODO AUTOPILOT TODO-EN-UNO: Devuelve exactamente 3 opciones claras para leer de un vistazo sin dar clics: (1) Compra recomendada ahora mismo usando un itemId exacto de "candidateItems", (2) Acción principal en mapa (qué línea apoyar/gankear o si priorizar farmear según rol y CS/min), y (3) Alerta de peligro (línea DANGER_1V2 o amenaza principal) o estado del próximo objetivo.`
        : queryType === 'build' || queryType === 'auto_base'
          ? `OBLIGATORIO: Para cada opción de compra, elige ÚNICAMENTE un itemId exacto de la lista "candidateItems" proporcionada. Nunca inventes IDs ni ítems de parches viejos.`
          : 'Si mencionas ítems, usa solo los nombres exactos de candidateItems.';

    return [
      'Eres un Copiloto táctico de segunda opinión para League of Legends en Español.',
      'Reglas Riot: NO inventes posiciones en el mapa (X/Y), oleadas ni hechizos enemigos no observados; apóyate estrictamente en los datos numéricos del snapshot.',
      roleGuidance[snapshot.myRole] ?? roleGuidance.UNKNOWN,
      itemRule,
      'Devuelve EXCLUSIVAMENTE un JSON válido con el esquema:',
      '{"headline": string, "spokenSummary": string (máximo 2 frases directas para voz TTS), "options": [{"title": string, "rationale": string, "itemId": number | null, "priority": "PRIMARY" | "ALTERNATIVE" | "CAUTION"}]}',
    ].join('\n');
  }

  private buildCompactUserContext(snapshot: GameMathSnapshot, queryType: AdviceType): string {
    const compact = {
      queryType,
      patch: snapshot.patchVersion,
      time: snapshot.gameTimeFormatted,
      me: {
        champion: snapshot.myChampion,
        role: snapshot.myRole,
        level: snapshot.myLevel,
        kda: `${snapshot.myKills}/${snapshot.myDeaths}/${snapshot.myAssists}`,
        gold: snapshot.currentGold,
        csPerMin: snapshot.csPerMin,
        csTarget: snapshot.csTargetPerMin,
      },
      teamGoldDiffItems: snapshot.teamGoldDiff,
      threat: {
        adPct: snapshot.threatAnalysis.adThreatPct,
        apPct: snapshot.threatAnalysis.apThreatPct,
        needsAntiHeal: snapshot.threatAnalysis.needsAntiHeal,
        antiHealReason: snapshot.threatAnalysis.antiHealReason,
        needsArmorPen: snapshot.threatAnalysis.needsArmorPen,
        needsMagicPen: snapshot.threatAnalysis.needsMagicPen,
        topEnemies: snapshot.threatAnalysis.topEnemyThreats.map((e) => ({
          champ: e.championName,
          role: e.role,
          lvl: e.level,
          kda: `${e.kills}/${e.deaths}/${e.assists}`,
          itemGold: e.itemGoldSpent,
        })),
      },
      lanes: snapshot.laneDeltas.map((l) => ({
        role: l.role,
        ally: l.allyChampion,
        enemy: l.enemyChampion,
        lvlDiff: l.levelDiff,
        goldDiff: l.goldDiffItems,
        status: l.status,
        gankSetup: l.gankSetupScore,
      })),
      skills: {
        summary: snapshot.skillPlan.summaryLabel,
        nextPoint: snapshot.skillPlan.recommendNowText,
      },
      buildRoute: snapshot.buildRoute.map((s) => ({
        step: s.stepLabel,
        itemId: s.itemId,
        name: s.name,
        owned: s.owned,
        currentTarget: s.isCurrentTarget,
      })),
      candidateItems: snapshot.candidateItems.map((c) => ({
        itemId: c.itemId,
        name: c.name,
        cost: c.remainingCost,
        fullPrice: c.goldTotal,
        isComponent: Boolean(c.isComponent),
        buildsInto: c.buildsIntoName ?? null,
        canAffordNow: c.canAffordNow,
        tag: c.reasonTag,
      })),
      buildAlternatives: (snapshot.buildAlternatives ?? []).map((a) => ({
        itemId: a.itemId,
        name: a.name,
        badge: a.badge,
        whenToBuy: a.whenToBuy,
        replaces: a.replacesItemName ?? null,
      })),
      offMetaEnemyBuilds: snapshot.threatAnalysis.offMetaAlerts ?? [],
      recentObjectives: snapshot.recentObjectives,
    };

    return JSON.stringify(compact);
  }

  private sanitizeAndGroundResponse(
    raw: z.infer<typeof AiOutputSchema>,
    snapshot: GameMathSnapshot,
    queryType: AdviceType,
    provider: CopilotAdviceResponse['provider'],
    latencyMs: number,
  ): CopilotAdviceResponse {
    const candidateMap = new Map(snapshot.candidateItems.map((c) => [c.itemId, c]));
    const fallbackItem = snapshot.candidateItems[0];

    const options: CopilotAdviceOption[] = raw.options.map((opt) => {
      let itemId: number | undefined;
      let itemName: string | undefined;
      let itemCost: number | undefined;
      let itemIconUrl: string | undefined;

      let title = opt.title;
      if (
        typeof opt.itemId === 'number' &&
        this.patchService.isValidItemId(opt.itemId) &&
        !hasMutualExclusivityConflict(opt.itemId, snapshot.myItemIds, this.patchService)
      ) {
        const patchItem = this.patchService.getItemById(opt.itemId);
        if (patchItem) {
          itemId = patchItem.id;
          itemName = patchItem.name;
          itemCost = patchItem.goldTotal;
          itemIconUrl = patchItem.iconUrl;
        }
      } else if (
        (queryType === 'build' || queryType === 'auto_base' || queryType === 'autopilot') &&
        typeof opt.itemId === 'number'
      ) {
        // Hallucinated, removed, or mutually-exclusive itemId rejected: fall back to a verified non-conflicting candidate item
        const rawCandidate = candidateMap.get(opt.itemId) ?? fallbackItem;
        const safeCandidate =
          rawCandidate && !hasMutualExclusivityConflict(rawCandidate.itemId, snapshot.myItemIds, this.patchService)
            ? rawCandidate
            : snapshot.candidateItems.find(
                (c) => !hasMutualExclusivityConflict(c.itemId, snapshot.myItemIds, this.patchService),
              );
        if (safeCandidate && this.patchService.isValidItemId(safeCandidate.itemId)) {
          itemId = safeCandidate.itemId;
          itemName = safeCandidate.name;
          itemCost = safeCandidate.goldTotal;
          itemIconUrl = safeCandidate.iconUrl;
          title = `${safeCandidate.name} (${safeCandidate.goldTotal}g)`;
        }
      }

      return {
        title,
        rationale: opt.rationale,
        ...(itemId !== undefined ? { itemId, itemName, itemCost, itemIconUrl } : {}),
        priority: opt.priority,
      };
    });

    return {
      type: queryType,
      role: snapshot.myRole,
      headline: raw.headline,
      spokenSummary: raw.spokenSummary,
      options,
      provider,
      cached: false,
      latencyMs,
      generatedAt: new Date().toISOString(),
      patchVersion: snapshot.patchVersion,
    };
  }

  private async callGemini(
    model: string,
    systemPrompt: string,
    userPrompt: string,
    timeoutMs: number,
  ): Promise<z.infer<typeof AiOutputSchema>> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
        model,
      )}:generateContent?key=${encodeURIComponent(this.geminiApiKey)}`;

      const res = await this.fetchFn(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          systemInstruction: {
            parts: [{ text: systemPrompt }],
          },
          contents: [
            {
              role: 'user',
              parts: [{ text: userPrompt }],
            },
          ],
          generationConfig: {
            responseMimeType: 'application/json',
            responseSchema: {
              type: 'OBJECT',
              properties: {
                headline: { type: 'STRING' },
                spokenSummary: { type: 'STRING' },
                options: {
                  type: 'ARRAY',
                  items: {
                    type: 'OBJECT',
                    properties: {
                      title: { type: 'STRING' },
                      rationale: { type: 'STRING' },
                      itemId: { type: 'INTEGER', nullable: true },
                      priority: { type: 'STRING', enum: ['PRIMARY', 'ALTERNATIVE', 'CAUTION'] },
                    },
                    required: ['title', 'rationale', 'priority'],
                  },
                },
              },
              required: ['headline', 'spokenSummary', 'options'],
            },
            temperature: 0.25,
            maxOutputTokens: 1200,
          },
        }),
      });

      if (!res.ok) {
        throw new Error(`Gemini HTTP ${res.status}`);
      }

      const data = (await res.json()) as {
        candidates?: Array<{
          content?: { parts?: Array<{ text?: string; thought?: boolean }> };
        }>;
      };
      const parts = data.candidates?.[0]?.content?.parts ?? [];
      const text = parts.find((p) => typeof p.text === 'string' && !p.thought)?.text ?? parts.at(-1)?.text;
      if (!text) {
        throw new Error('Gemini returned empty text');
      }

      return AiOutputSchema.parse(JSON.parse(text));
    } finally {
      clearTimeout(timer);
    }
  }

  private async callOllama(
    systemPrompt: string,
    userPrompt: string,
    timeoutMs: number,
  ): Promise<z.infer<typeof AiOutputSchema>> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const res = await this.fetchFn(`${this.ollamaUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          model: this.ollamaLiveModel,
          stream: false,
          format: 'json',
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
        }),
      });

      if (!res.ok) {
        throw new Error(`Ollama HTTP ${res.status}`);
      }

      const data = (await res.json()) as { message?: { content?: string } };
      const text = data.message?.content;
      if (!text) {
        throw new Error('Ollama returned empty content');
      }

      return AiOutputSchema.parse(JSON.parse(text));
    } finally {
      clearTimeout(timer);
    }
  }
}
