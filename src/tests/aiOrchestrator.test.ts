import assert from 'node:assert/strict';
import test from 'node:test';
import { buildGameMathSnapshot } from '../engine/mathEngine.js';
import { AiOrchestratorService } from '../services/aiOrchestrator.js';
import { getDemoScenario } from '../services/mockScenarios.js';
import { PatchSyncService } from '../services/patchSync.js';

const patchService = new PatchSyncService();

test('AiOrchestratorService caches identical fingerprint within TTL and falls back cleanly without keys', async () => {
  const { liveData } = getDemoScenario('jungle_midgame');
  assert.ok(liveData);
  const snapshot = buildGameMathSnapshot(liveData, patchService);

  const orchestrator = new AiOrchestratorService(patchService, {
    geminiApiKey: '',
    ollamaUrl: '',
    cacheTtlMs: 20000,
  });

  const first = await orchestrator.getLiveAdvice(snapshot, 'build', liveData);
  assert.equal(first.provider, 'math-fallback');
  assert.equal(first.cached, false);

  const second = await orchestrator.getLiveAdvice(snapshot, 'build', liveData);
  assert.equal(second.cached, true);
  assert.equal(second.headline, first.headline);
});

test('AiOrchestratorService cascades from gemini-3.5-flash-lite (429) -> gemini-flash-latest and filters hallucinated itemIds (RNF-04)', async () => {
  const { liveData } = getDemoScenario('jungle_midgame');
  assert.ok(liveData);
  const snapshot = buildGameMathSnapshot(liveData, patchService);

  const calledUrls: string[] = [];
  const mockFetch: typeof fetch = async (input) => {
    const url = String(input);
    calledUrls.push(url);

    if (url.includes('gemini-3.5-flash-lite:')) {
      return new Response('Rate limited', { status: 429 });
    }

    if (url.includes('gemini-flash-latest:')) {
      const payload = {
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    headline: 'Compra Cortacuras y Resistencia Mágica',
                    spokenSummary: 'Vladimir va muy fuerte. Arma Llamado del Verdugo o Sorbechizos.',
                    options: [
                      {
                        title: 'Ítem Inventado 999999',
                        rationale: 'Prueba de filtro anti-alucinación.',
                        itemId: 999999,
                        priority: 'PRIMARY',
                      },
                      {
                        title: 'Sorbechizos (1300g)',
                        rationale: 'Escudo anti-magia contra Vladimir.',
                        itemId: 3155,
                        priority: 'ALTERNATIVE',
                      },
                    ],
                  }),
                },
              ],
            },
          },
        ],
      };
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    return new Response('Not found', { status: 404 });
  };

  const orchestrator = new AiOrchestratorService(patchService, {
    geminiApiKey: 'test-key',
    ollamaUrl: '',
    fetchImpl: mockFetch,
  });

  const advice = await orchestrator.getLiveAdvice(snapshot, 'build', liveData);
  assert.equal(advice.provider, 'gemini-flash-latest');
  assert.equal(calledUrls.length, 2);
  assert.equal(advice.options.length, 2);

  // RNF-04: Hallucinated itemId 999999 must NEVER pass through
  for (const opt of advice.options) {
    assert.notEqual(opt.itemId, 999999);
    if (opt.itemId !== undefined) {
      assert.equal(patchService.isValidItemId(opt.itemId), true);
      assert.ok(opt.itemIconUrl?.includes(String(opt.itemId)));
    }
  }
});
