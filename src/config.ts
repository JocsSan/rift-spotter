import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

function parsePositiveInt(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export const config = {
  rootDir: ROOT_DIR,
  dataDir: path.join(ROOT_DIR, 'data'),
  patchCacheDir: path.join(ROOT_DIR, 'data', 'patch-cache'),
  profilePath: path.join(ROOT_DIR, 'data', 'profile.json'),
  publicDir: path.join(ROOT_DIR, 'public'),

  port: parsePositiveInt(process.env.PORT, 3000),
  livePollMs: parsePositiveInt(process.env.LIVE_POLL_MS, 2000),
  lcuPollMs: parsePositiveInt(process.env.LCU_POLL_MS, 2500),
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
