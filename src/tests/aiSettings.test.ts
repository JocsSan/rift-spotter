import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { config } from '../config.js';
import { createCopilotServer } from '../server.js';
import { AiOrchestratorService } from '../services/aiOrchestrator.js';
import { PatchSyncService } from '../services/patchSync.js';

test('AI settings can switch engines and never return the raw Gemini key', async () => {
  const settingsPath = path.join(config.dataDir, 'ai-settings.json');
  let previousSettings: string | null = null;
  try {
    previousSettings = await fs.readFile(settingsPath, 'utf8');
  } catch {
    previousSettings = null;
  }

  const patchService = new PatchSyncService();
  const server = createCopilotServer({
    patchService,
    aiOrchestrator: new AiOrchestratorService(patchService, {
      geminiApiKey: '',
      ollamaUrl: '',
    }),
    port: 0,
  });

  const port = await server.start(false);
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const missingKey = await fetch(`${baseUrl}/api/settings/ai`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'gemini', clearGeminiKey: true }),
    });
    assert.equal(missingKey.status, 400);

    const saved = await fetch(`${baseUrl}/api/settings/ai`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'gemini',
        geminiApiKey: 'test-gemini-key-9876',
        ollamaUrl: 'http://127.0.0.1:11434',
        ollamaLiveModel: 'qwen2.5:3b',
      }),
    });
    assert.equal(saved.status, 200);
    const savedBody = (await saved.json()) as {
      settings: { mode: string; geminiConfigured: boolean; geminiKeyHint: string; geminiApiKey?: string };
    };
    assert.equal(savedBody.settings.mode, 'gemini');
    assert.equal(savedBody.settings.geminiConfigured, true);
    assert.equal(savedBody.settings.geminiKeyHint, '••••9876');
    assert.equal(savedBody.settings.geminiApiKey, undefined);

    const math = await fetch(`${baseUrl}/api/settings/ai`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'math' }),
    });
    assert.equal(math.status, 200);
    const mathBody = (await math.json()) as { settings: { mode: string }; state: { aiProviders: { mode: string } } };
    assert.equal(mathBody.settings.mode, 'math');
    assert.equal(mathBody.state.aiProviders.mode, 'math');
  } finally {
    await server.stop();
    if (previousSettings === null) {
      await fs.rm(settingsPath, { force: true });
    } else {
      await fs.writeFile(settingsPath, previousSettings, 'utf8');
    }
  }
});
