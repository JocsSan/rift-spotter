import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts';

export interface LatinoVoiceOption {
  id: string;
  label: string;
  region: string;
  gender: 'M' | 'F';
}

export const DEFAULT_LATINO_VOICE = 'es-MX-JorgeNeural';

export const LATINO_VOICES: LatinoVoiceOption[] = [
  { id: 'es-MX-JorgeNeural', label: 'Jorge · México (Coach)', region: 'MX', gender: 'M' },
  { id: 'es-MX-DaliaNeural', label: 'Dalia · México', region: 'MX', gender: 'F' },
  { id: 'es-CO-GonzaloNeural', label: 'Gonzalo · Colombia', region: 'CO', gender: 'M' },
  { id: 'es-CO-SalomeNeural', label: 'Salomé · Colombia', region: 'CO', gender: 'F' },
  { id: 'es-AR-TomasNeural', label: 'Tomás · Argentina', region: 'AR', gender: 'M' },
  { id: 'es-CL-LorenzoNeural', label: 'Lorenzo · Chile', region: 'CL', gender: 'M' },
];

const VALID_VOICE_IDS = new Set(LATINO_VOICES.map((v) => v.id));
const MAX_CACHE_ENTRIES = 200;
const SYNTH_TIMEOUT_MS = 3200;

function sanitizeForSpeech(input: string): string {
  return input
    // Turn [Q], [W], [E], [R] into spoken letters
    .replace(/\[([QWER])\]/g, ' $1 ')
    // Replace arrows with natural spoken pauses
    .replace(/[➔→▸]+/g, ', ')
    // Strip pictographs / emojis / variation selectors
    .replace(/[\p{Extended_Pictographic}\uFE0F]/gu, ' ')
    // Strip markdown / bracket noise
    .replace(/[*_`~#<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 420);
}

export class TtsService {
  private readonly cache = new Map<string, Buffer>();
  private readonly inFlight = new Map<string, Promise<Buffer>>();

  getVoices(): { defaultVoice: string; voices: LatinoVoiceOption[] } {
    return {
      defaultVoice: DEFAULT_LATINO_VOICE,
      voices: LATINO_VOICES,
    };
  }

  resolveVoiceId(voiceId?: string): string {
    if (voiceId && VALID_VOICE_IDS.has(voiceId)) return voiceId;
    return DEFAULT_LATINO_VOICE;
  }

  async synthesize(text: string, voiceId = DEFAULT_LATINO_VOICE): Promise<Buffer> {
    const resolvedVoice = this.resolveVoiceId(voiceId);
    const cleanText = sanitizeForSpeech(text);
    if (!cleanText) {
      throw new Error('Texto vacío para síntesis de voz.');
    }

    const cacheKey = `${resolvedVoice}|${cleanText}`;
    const cached = this.cache.get(cacheKey);
    if (cached) {
      // Refresh LRU position
      this.cache.delete(cacheKey);
      this.cache.set(cacheKey, cached);
      return cached;
    }

    const existing = this.inFlight.get(cacheKey);
    if (existing) return existing;

    const job = this.synthesizeUncached(resolvedVoice, cleanText, cacheKey).finally(() => {
      this.inFlight.delete(cacheKey);
    });
    this.inFlight.set(cacheKey, job);
    return job;
  }

  private async synthesizeUncached(resolvedVoice: string, cleanText: string, cacheKey: string): Promise<Buffer> {
    const tts = new MsEdgeTTS({
      connectionTimeoutMs: SYNTH_TIMEOUT_MS,
      synthesisTimeoutMs: SYNTH_TIMEOUT_MS,
    });

    try {
      await tts.setMetadata(resolvedVoice, OUTPUT_FORMAT.AUDIO_24KHZ_96KBITRATE_MONO_MP3);
      const { audioStream } = tts.toStream(cleanText, { rate: '+10%' });

      const audioBuffer = await new Promise<Buffer>((resolve, reject) => {
        const chunks: Buffer[] = [];
        let settled = false;

        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          audioStream.destroy();
          reject(new Error('Tiempo agotado generando audio neural.'));
        }, SYNTH_TIMEOUT_MS);

        audioStream.on('data', (chunk: Buffer | Uint8Array) => {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        });

        audioStream.on('end', () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          const merged = Buffer.concat(chunks);
          if (merged.length === 0) {
            reject(new Error('El servicio TTS devolvió audio vacío.'));
            return;
          }
          resolve(merged);
        });

        audioStream.on('error', (err: Error) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          reject(err);
        });
      });

      this.cache.set(cacheKey, audioBuffer);
      if (this.cache.size > MAX_CACHE_ENTRIES) {
        const oldestKey = this.cache.keys().next().value;
        if (oldestKey) this.cache.delete(oldestKey);
      }

      return audioBuffer;
    } finally {
      try {
        tts.close();
      } catch {
        // Ignore close errors
      }
    }
  }
}
