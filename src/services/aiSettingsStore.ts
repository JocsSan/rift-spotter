import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.js';

export type AiProviderMode = 'gemini' | 'ollama' | 'math';

export interface AiSettings {
  mode: AiProviderMode;
  geminiApiKey: string;
  ollamaUrl: string;
  ollamaLiveModel: string;
}

export interface PublicAiSettings {
  mode: AiProviderMode;
  geminiConfigured: boolean;
  geminiKeyHint: string;
  ollamaUrl: string;
  ollamaLiveModel: string;
}

const SETTINGS_PATH = path.join(config.dataDir, 'ai-settings.json');

function defaultMode(): AiProviderMode {
  return config.geminiApiKey ? 'gemini' : 'ollama';
}

function sanitizeMode(value: unknown): AiProviderMode {
  return value === 'gemini' || value === 'ollama' || value === 'math' ? value : defaultMode();
}

function sanitizeUrl(value: unknown, fallback: string): string {
  const raw = typeof value === 'string' ? value.trim().replace(/\/+$/, '') : '';
  if (!raw) return fallback;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return fallback;
    return parsed.toString().replace(/\/+$/, '');
  } catch {
    return fallback;
  }
}

function maskKey(key: string): string {
  if (!key) return '';
  if (key.length <= 4) return '••••';
  return `••••${key.slice(-4)}`;
}

export class AiSettingsStore {
  private settings: AiSettings = {
    mode: defaultMode(),
    geminiApiKey: config.geminiApiKey,
    ollamaUrl: config.ollamaUrl,
    ollamaLiveModel: config.ollamaLiveModel,
  };

  async load(): Promise<AiSettings> {
    try {
      const raw = await fs.readFile(SETTINGS_PATH, 'utf8');
      const parsed = JSON.parse(raw) as Partial<AiSettings>;
      this.settings = {
        mode: sanitizeMode(parsed.mode),
        geminiApiKey: typeof parsed.geminiApiKey === 'string' ? parsed.geminiApiKey.trim() : config.geminiApiKey,
        ollamaUrl: sanitizeUrl(parsed.ollamaUrl, config.ollamaUrl),
        ollamaLiveModel:
          typeof parsed.ollamaLiveModel === 'string' && parsed.ollamaLiveModel.trim()
            ? parsed.ollamaLiveModel.trim()
            : config.ollamaLiveModel,
      };
    } catch {
      // Keep env/default settings in memory until the user saves from the UI.
    }
    return this.settings;
  }

  getSettings(): AiSettings {
    return this.settings;
  }

  getPublicSettings(): PublicAiSettings {
    return {
      mode: this.settings.mode,
      geminiConfigured: Boolean(this.settings.geminiApiKey),
      geminiKeyHint: maskKey(this.settings.geminiApiKey),
      ollamaUrl: this.settings.ollamaUrl,
      ollamaLiveModel: this.settings.ollamaLiveModel,
    };
  }

  async save(next: {
    mode?: unknown;
    geminiApiKey?: unknown;
    clearGeminiKey?: unknown;
    ollamaUrl?: unknown;
    ollamaLiveModel?: unknown;
  }): Promise<AiSettings> {
    const mode = next.mode === undefined ? this.settings.mode : sanitizeMode(next.mode);
    let geminiApiKey = this.settings.geminiApiKey;

    if (next.clearGeminiKey === true) {
      geminiApiKey = '';
    } else if (typeof next.geminiApiKey === 'string' && next.geminiApiKey.trim()) {
      geminiApiKey = next.geminiApiKey.trim();
    }

    if (mode === 'gemini' && !geminiApiKey) {
      throw new Error('Para usar Gemini necesitas pegar tu API key.');
    }

    this.settings = {
      mode,
      geminiApiKey,
      ollamaUrl: next.ollamaUrl === undefined ? this.settings.ollamaUrl : sanitizeUrl(next.ollamaUrl, this.settings.ollamaUrl),
      ollamaLiveModel:
        typeof next.ollamaLiveModel === 'string' && next.ollamaLiveModel.trim()
          ? next.ollamaLiveModel.trim()
          : this.settings.ollamaLiveModel,
    };

    await fs.mkdir(path.dirname(SETTINGS_PATH), { recursive: true });
    const tmpPath = `${SETTINGS_PATH}.tmp`;
    await fs.writeFile(tmpPath, JSON.stringify(this.settings, null, 2), 'utf8');
    await fs.rename(tmpPath, SETTINGS_PATH);
    return this.settings;
  }
}
