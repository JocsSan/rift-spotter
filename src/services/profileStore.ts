import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.js';
import type { UserProfile } from '../types/lol.js';

const DEFAULT_PROFILE: UserProfile = {
  mainRoles: ['JUNGLE', 'UTILITY'],
  championPool: {
    JUNGLE: ['Viego', 'Amumu', 'Zac', 'Vi'],
    UTILITY: ['Thresh', 'Nautilus', 'Lulu', 'Leona'],
    TOP: ['Garen', 'Ornn'],
    MIDDLE: ['Ahri', 'Syndra'],
    BOTTOM: ['Jinx', "Kai'Sa"],
  },
  poolCustomizedRoles: [],
  autoVoiceOnBase: true,
  autoApplySetup: true,
  autoApplySpells: true,
  allowManualLcuHover: false,
  recentHistory: [],
};

export class ProfileStoreService {
  private profile: UserProfile = structuredClone(DEFAULT_PROFILE);

  async load(): Promise<UserProfile> {
    try {
      const raw = await fs.readFile(config.profilePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<UserProfile>;
      this.profile = {
        ...DEFAULT_PROFILE,
        ...parsed,
        championPool: {
          ...DEFAULT_PROFILE.championPool,
          ...(parsed.championPool ?? {}),
        },
        poolCustomizedRoles: Array.isArray(parsed.poolCustomizedRoles) ? parsed.poolCustomizedRoles : [],
      };
    } catch {
      await this.save(this.profile);
    }
    return this.profile;
  }

  getProfile(): UserProfile {
    return this.profile;
  }

  async save(next: Partial<UserProfile>): Promise<UserProfile> {
    this.profile = {
      ...this.profile,
      ...next,
      championPool: {
        ...this.profile.championPool,
        ...(next.championPool ?? {}),
      },
      ...(Array.isArray(next.poolCustomizedRoles)
        ? { poolCustomizedRoles: Array.from(new Set(next.poolCustomizedRoles)) }
        : {}),
    };
    await fs.mkdir(path.dirname(config.profilePath), { recursive: true });
    const tmpPath = `${config.profilePath}.tmp`;
    await fs.writeFile(tmpPath, JSON.stringify(this.profile, null, 2), 'utf8');
    await fs.rename(tmpPath, config.profilePath);
    return this.profile;
  }
}
