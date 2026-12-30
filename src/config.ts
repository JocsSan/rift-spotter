import dotenv from 'dotenv';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readAppVersion } from './utils/appVersion.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function resolveRootDir(): string {
  const configured = (process.env.RIFT_SPOTTER_ROOT ?? '').trim();
  if (configured) return path.resolve(configured);
  return path.resolve(__dirname, '..');
}

function loadEnvFiles(rootDir: string): void {
  const candidates = [
    process.env.RIFT_SPOTTER_ENV,
    path.join(process.cwd(), '.env'),
    path.join(rootDir, '.env'),
  ];

  for (const candidate of candidates) {
    const filePath = (candidate ?? '').trim();
    if (!filePath || !fs.existsSync(filePath)) continue;
    dotenv.config({ path: filePath });
  }
}

function parsePositiveInt(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

const ROOT_DIR = resolveRootDir();
loadEnvFiles(ROOT_DIR);

const DATA_DIR = (process.env.RIFT_SPOTTER_DATA ?? '').trim()
  ? path.resolve(process.env.RIFT_SPOTTER_DATA as string)
  : path.join(ROOT_DIR, 'data');

export const config = {
  appVersion: readAppVersion(),
  rootDir: ROOT_DIR,
  dataDir: DATA_DIR,
  patchCacheDir: path.join(DATA_DIR, 'patch-cache'),
  profilePath: path.join(DATA_DIR, 'profile.json'),
  publicDir: path.join(ROOT_DIR, 'public'),

  port: parsePositiveInt(process.env.PORT, 3000),
  livePollMs: parsePositiveInt(process.env.LIVE_POLL_MS, 400),
  lcuPollMs: parsePositiveInt(process.env.LCU_POLL_MS, 1200),
  adviceCacheTtlMs: parsePositiveInt(process.env.ADVICE_CACHE_TTL_MS, 20000),
  baseTriggerCooldownMs: parsePositiveInt(process.env.BASE_TRIGGER_COOLDOWN_MS, 45000),

  geminiApiKey: (process.env.GEMINI_API_KEY ?? '').trim(),
  geminiPrimaryModel: (process.env.GEMINI_PRIMARY_MODEL ?? 'gemini-3.5-flash-lite').trim(),
  geminiFallbackModel: (process.env.GEMINI_FALLBACK_MODEL ?? 'gemini-flash-latest').trim(),

  ollamaUrl: (process.env.OLLAMA_URL ?? 'http://127.0.0.1:11434').trim().replace(/\/+$/, ''),
  ollamaLiveModel: (process.env.OLLAMA_LIVE_MODEL ?? 'qwen2.5:3b').trim(),
  ollamaPostgameModel: (process.env.OLLAMA_POSTGAME_MODEL ?? 'qwen2.5:7b').trim(),

  riotApiKey: (process.env.RIOT_API_KEY ?? '').trim(),
  lolLang: (process.env.LOL_LANG ?? 'es_MX').trim(),
  lolLockfilePath: (process.env.LOL_LOCKFILE_PATH ?? '').trim(),
  lolHost: (process.env.LOL_HOST ?? '127.0.0.1').trim(),
  lolLcuProxyPort: parsePositiveInt(process.env.LOL_LCU_PROXY_PORT, 0),
  publicHost: (process.env.PUBLIC_HOST ?? '').trim(),
  publicPort: parsePositiveInt(process.env.PUBLIC_PORT, 0),
} as const;
