import type { DamageProfile, Role } from '../types/lol.js';

export interface MetaChampionEntry {
  key: string;
  name: string;
  damageProfile: DamageProfile;
  isTank: boolean;
  hasHardCC: boolean;
  hasMobility: boolean;
  highHealing: boolean;
  roles: Role[];
  winrateByRole: Partial<Record<Role, number>>;
  tier: 'S' | 'A' | 'B';
  /** Ordered core completed items (excluding starter & boots, which are added per role/threat) */
  coreItems: number[];
}

export const META_CHAMPIONS: MetaChampionEntry[] = [
  // TOP & FIGHTERS / TANKS
  {
    key: 'urgot', name: 'Urgot', damageProfile: 'AD', isTank: false, hasHardCC: true, hasMobility: true, highHealing: false,
    roles: ['TOP'], winrateByRole: { TOP: 52.7 }, tier: 'S',
    coreItems: [3071, 3053, 3748, 6665, 3026],
  },
  {
    key: 'sion', name: 'Sion', damageProfile: 'TANK', isTank: true, hasHardCC: true, hasMobility: false, highHealing: false,
    roles: ['TOP', 'JUNGLE'], winrateByRole: { TOP: 51.4, JUNGLE: 50.9 }, tier: 'A',
    coreItems: [3084, 3748, 3075, 6665, 4401],
  },
  {
    key: 'maokai', name: 'Maokai', damageProfile: 'TANK', isTank: true, hasHardCC: true, hasMobility: false, highHealing: true,
    roles: ['UTILITY', 'TOP', 'JUNGLE'], winrateByRole: { UTILITY: 52.4, TOP: 51.5, JUNGLE: 51.8 }, tier: 'S',
    coreItems: [3065, 3742, 3075, 6665, 3143],
  },
  {
    key: 'olaf', name: 'Olaf', damageProfile: 'AD', isTank: false, hasHardCC: false, hasMobility: false, highHealing: true,
    roles: ['TOP', 'JUNGLE'], winrateByRole: { TOP: 52.1, JUNGLE: 50.6 }, tier: 'A',
    coreItems: [3078, 6610, 3053, 6333, 3065],
  },
  {
    key: 'pantheon', name: 'Pantheon', damageProfile: 'AD', isTank: false, hasHardCC: true, hasMobility: true, highHealing: false,
    roles: ['TOP', 'MIDDLE', 'JUNGLE', 'UTILITY'], winrateByRole: { TOP: 51.6, MIDDLE: 52.0, JUNGLE: 50.5, UTILITY: 50.8 }, tier: 'A',
    coreItems: [3071, 6610, 3053, 6333, 3026],
  },
  {
    key: 'warwick', name: 'Warwick', damageProfile: 'HYBRID', isTank: false, hasHardCC: true, hasMobility: true, highHealing: true,
    roles: ['JUNGLE', 'TOP'], winrateByRole: { JUNGLE: 52.5, TOP: 51.9 }, tier: 'S',
    coreItems: [3153, 3748, 3065, 3075, 3053],
  },
  {
    key: 'darius', name: 'Darius', damageProfile: 'AD', isTank: false, hasHardCC: true, hasMobility: false, highHealing: true,
    roles: ['TOP'], winrateByRole: { TOP: 51.6 }, tier: 'A',
    coreItems: [3078, 3053, 3742, 4401, 6333],
  },
  {
    key: 'garen', name: 'Garen', damageProfile: 'AD', isTank: false, hasHardCC: false, hasMobility: false, highHealing: true,
    roles: ['TOP'], winrateByRole: { TOP: 52.0 }, tier: 'A',
    coreItems: [3078, 3742, 3053, 3071, 4401],
  },
  {
    key: 'ornn', name: 'Ornn', damageProfile: 'TANK', isTank: true, hasHardCC: true, hasMobility: false, highHealing: false,
    roles: ['TOP'], winrateByRole: { TOP: 52.3 }, tier: 'S',
    coreItems: [3075, 6665, 3065, 3143, 4401],
  },
  {
    key: 'malphite', name: 'Malphite', damageProfile: 'TANK', isTank: true, hasHardCC: true, hasMobility: true, highHealing: false,
    roles: ['TOP'], winrateByRole: { TOP: 52.2 }, tier: 'S',
    coreItems: [3110, 3075, 6665, 4401, 3143],
  },
  {
    key: 'drmundo', name: 'Dr. Mundo', damageProfile: 'TANK', isTank: true, hasHardCC: false, hasMobility: false, highHealing: true,
    roles: ['TOP', 'JUNGLE'], winrateByRole: { TOP: 52.4, JUNGLE: 51.2 }, tier: 'S',
    coreItems: [3084, 3065, 3748, 3075, 4401],
  },
  {
    key: 'mordekaiser', name: 'Mordekaiser', damageProfile: 'AP', isTank: false, hasHardCC: true, hasMobility: false, highHealing: true,
    roles: ['TOP', 'JUNGLE'], winrateByRole: { TOP: 51.8, JUNGLE: 51.3 }, tier: 'A',
    coreItems: [3116, 4633, 3157, 3065, 3075],
  },
  {
    key: 'sett', name: 'Sett', damageProfile: 'AD', isTank: false, hasHardCC: true, hasMobility: false, highHealing: false,
    roles: ['TOP'], winrateByRole: { TOP: 51.4 }, tier: 'A',
    coreItems: [3071, 6610, 3053, 3748, 6333],
  },
  {
    key: 'aatrox', name: 'Aatrox', damageProfile: 'AD', isTank: false, hasHardCC: true, hasMobility: true, highHealing: true,
    roles: ['TOP'], winrateByRole: { TOP: 50.8 }, tier: 'A',
    coreItems: [6610, 3071, 3053, 6333, 3065],
  },
  {
    key: 'renekton', name: 'Renekton', damageProfile: 'AD', isTank: false, hasHardCC: true, hasMobility: true, highHealing: true,
    roles: ['TOP'], winrateByRole: { TOP: 50.4 }, tier: 'B',
    coreItems: [3071, 3053, 6610, 6333, 3065],
  },
  {
    key: 'jax', name: 'Jax', damageProfile: 'HYBRID', isTank: false, hasHardCC: true, hasMobility: true, highHealing: false,
    roles: ['TOP', 'JUNGLE'], winrateByRole: { TOP: 51.3, JUNGLE: 50.9 }, tier: 'A',
    coreItems: [3078, 6610, 3157, 3053, 3110],
  },
  {
    key: 'camille', name: 'Camille', damageProfile: 'AD', isTank: false, hasHardCC: true, hasMobility: true, highHealing: false,
    roles: ['TOP'], winrateByRole: { TOP: 51.6 }, tier: 'A',
    coreItems: [3078, 6610, 3053, 6333, 3026],
  },
  {
    key: 'volibear', name: 'Volibear', damageProfile: 'HYBRID', isTank: false, hasHardCC: true, hasMobility: false, highHealing: true,
    roles: ['TOP', 'JUNGLE'], winrateByRole: { TOP: 51.5, JUNGLE: 52.0 }, tier: 'A',
    coreItems: [3065, 3110, 4633, 6665, 3053],
  },
  // JUNGLE
  {
    key: 'ekko', name: 'Ekko', damageProfile: 'AP', isTank: false, hasHardCC: true, hasMobility: true, highHealing: true,
    roles: ['JUNGLE', 'MIDDLE'], winrateByRole: { JUNGLE: 51.9, MIDDLE: 51.5 }, tier: 'S',
    coreItems: [3100, 3152, 3157, 3135, 3137],
  },
  {
    key: 'khazix', name: "Kha'Zix", damageProfile: 'AD', isTank: false, hasHardCC: false, hasMobility: true, highHealing: false,
    roles: ['JUNGLE'], winrateByRole: { JUNGLE: 51.7 }, tier: 'A',
    coreItems: [3071, 6333, 3156, 3036, 3026],
  },
  {
    key: 'rengar', name: 'Rengar', damageProfile: 'AD', isTank: false, hasHardCC: false, hasMobility: true, highHealing: true,
    roles: ['JUNGLE', 'TOP'], winrateByRole: { JUNGLE: 50.3, TOP: 49.8 }, tier: 'B',
    coreItems: [6676, 3071, 3036, 3156, 3026],
  },
  {
    key: 'graves', name: 'Graves', damageProfile: 'AD', isTank: false, hasHardCC: false, hasMobility: true, highHealing: false,
    roles: ['JUNGLE'], winrateByRole: { JUNGLE: 50.6 }, tier: 'B',
    coreItems: [6676, 3071, 3031, 3036, 3156],
  },
  {
    key: 'viego', name: 'Viego', damageProfile: 'AD', isTank: false, hasHardCC: true, hasMobility: true, highHealing: true,
    roles: ['JUNGLE'], winrateByRole: { JUNGLE: 50.8 }, tier: 'A',
    coreItems: [3153, 6610, 3053, 6333, 3026],
  },
  {
    key: 'amumu', name: 'Amumu', damageProfile: 'TANK', isTank: true, hasHardCC: true, hasMobility: true, highHealing: false,
    roles: ['JUNGLE', 'UTILITY'], winrateByRole: { JUNGLE: 52.8, UTILITY: 51.0 }, tier: 'S',
    coreItems: [3116, 6665, 3075, 4401, 3110],
  },
  {
    key: 'zac', name: 'Zac', damageProfile: 'TANK', isTank: true, hasHardCC: true, hasMobility: true, highHealing: true,
    roles: ['JUNGLE', 'TOP'], winrateByRole: { JUNGLE: 52.2, TOP: 51.4 }, tier: 'S',
    coreItems: [3065, 3075, 6665, 3143, 4401],
  },
  {
    key: 'nocturne', name: 'Nocturne', damageProfile: 'AD', isTank: false, hasHardCC: true, hasMobility: true, highHealing: false,
    roles: ['JUNGLE'], winrateByRole: { JUNGLE: 52.4 }, tier: 'S',
    coreItems: [3071, 6333, 3053, 3156, 3026],
  },
  {
    key: 'vi', name: 'Vi', damageProfile: 'AD', isTank: false, hasHardCC: true, hasMobility: true, highHealing: false,
    roles: ['JUNGLE'], winrateByRole: { JUNGLE: 51.3 }, tier: 'A',
    coreItems: [6610, 3071, 3053, 6333, 3026],
  },
  {
    key: 'jarvaniv', name: 'Jarvan IV', damageProfile: 'AD', isTank: false, hasHardCC: true, hasMobility: true, highHealing: false,
    roles: ['JUNGLE'], winrateByRole: { JUNGLE: 51.8 }, tier: 'S',
    coreItems: [6610, 3071, 3110, 3065, 3053],
  },
  {
    key: 'diana', name: 'Diana', damageProfile: 'AP', isTank: false, hasHardCC: true, hasMobility: true, highHealing: false,
    roles: ['JUNGLE', 'MIDDLE'], winrateByRole: { JUNGLE: 51.9, MIDDLE: 51.4 }, tier: 'A',
    coreItems: [3115, 3157, 4633, 3135, 3137],
  },
  {
    key: 'briar', name: 'Briar', damageProfile: 'AD', isTank: false, hasHardCC: true, hasMobility: true, highHealing: true,
    roles: ['JUNGLE'], winrateByRole: { JUNGLE: 52.0 }, tier: 'A',
    coreItems: [3153, 3071, 3053, 6333, 3065],
  },
  {
    key: 'leesin', name: 'Lee Sin', damageProfile: 'AD', isTank: false, hasHardCC: true, hasMobility: true, highHealing: false,
    roles: ['JUNGLE'], winrateByRole: { JUNGLE: 49.4 }, tier: 'B',
    coreItems: [6610, 3071, 3053, 6333, 3156],
  },
  {
    key: 'kayn', name: 'Kayn', damageProfile: 'AD', isTank: false, hasHardCC: true, hasMobility: true, highHealing: true,
    roles: ['JUNGLE'], winrateByRole: { JUNGLE: 50.9 }, tier: 'A',
    coreItems: [3071, 6610, 6333, 3053, 3065],
  },
  {
    key: 'masteryi', name: 'Master Yi', damageProfile: 'AD', isTank: false, hasHardCC: false, hasMobility: true, highHealing: true,
    roles: ['JUNGLE'], winrateByRole: { JUNGLE: 51.2 }, tier: 'A',
    coreItems: [3153, 6333, 3053, 3156, 3026],
  },
  {
    key: 'sejuani', name: 'Sejuani', damageProfile: 'TANK', isTank: true, hasHardCC: true, hasMobility: true, highHealing: false,
    roles: ['JUNGLE'], winrateByRole: { JUNGLE: 50.5 }, tier: 'B',
    coreItems: [3084, 3075, 6665, 3065, 3143],
  },
  // MIDDLE
  {
    key: 'yasuo', name: 'Yasuo', damageProfile: 'AD', isTank: false, hasHardCC: true, hasMobility: true, highHealing: false,
    roles: ['MIDDLE', 'TOP'], winrateByRole: { MIDDLE: 50.4, TOP: 48.6 }, tier: 'B',
    coreItems: [3153, 3031, 6333, 3026, 3156],
  },
  {
    key: 'yone', name: 'Yone', damageProfile: 'HYBRID', isTank: false, hasHardCC: true, hasMobility: true, highHealing: false,
    roles: ['MIDDLE', 'TOP'], winrateByRole: { MIDDLE: 49.7, TOP: 49.2 }, tier: 'B',
    coreItems: [3153, 3031, 6333, 3156, 3026],
  },
  {
    key: 'ahri', name: 'Ahri', damageProfile: 'AP', isTank: false, hasHardCC: true, hasMobility: true, highHealing: true,
    roles: ['MIDDLE'], winrateByRole: { MIDDLE: 52.1 }, tier: 'S',
    coreItems: [6655, 3100, 3157, 3137, 3135],
  },
  {
    key: 'syndra', name: 'Syndra', damageProfile: 'AP', isTank: false, hasHardCC: true, hasMobility: false, highHealing: false,
    roles: ['MIDDLE'], winrateByRole: { MIDDLE: 51.4 }, tier: 'A',
    coreItems: [6655, 3157, 3135, 3137, 3165],
  },
  {
    key: 'lux', name: 'Lux', damageProfile: 'AP', isTank: false, hasHardCC: true, hasMobility: false, highHealing: false,
    roles: ['MIDDLE', 'UTILITY'], winrateByRole: { MIDDLE: 51.7, UTILITY: 51.2 }, tier: 'A',
    coreItems: [6655, 3157, 3135, 3137, 3165],
  },
  {
    key: 'brand', name: 'Brand', damageProfile: 'AP', isTank: false, hasHardCC: true, hasMobility: false, highHealing: false,
    roles: ['UTILITY', 'MIDDLE', 'JUNGLE'], winrateByRole: { UTILITY: 51.8, MIDDLE: 51.6, JUNGLE: 51.3 }, tier: 'A',
    coreItems: [3116, 3165, 3157, 3135, 3137],
  },
  {
    key: 'vladimir', name: 'Vladimir', damageProfile: 'AP', isTank: false, hasHardCC: false, hasMobility: false, highHealing: true,
    roles: ['MIDDLE', 'TOP'], winrateByRole: { MIDDLE: 51.2, TOP: 50.9 }, tier: 'A',
    coreItems: [3152, 4633, 3157, 3135, 3065],
  },
  {
    key: 'zed', name: 'Zed', damageProfile: 'AD', isTank: false, hasHardCC: false, hasMobility: true, highHealing: false,
    roles: ['MIDDLE', 'JUNGLE'], winrateByRole: { MIDDLE: 50.2, JUNGLE: 49.1 }, tier: 'B',
    coreItems: [3071, 6333, 3156, 3036, 3026],
  },
  {
    key: 'sylas', name: 'Sylas', damageProfile: 'AP', isTank: false, hasHardCC: true, hasMobility: true, highHealing: true,
    roles: ['MIDDLE', 'JUNGLE'], winrateByRole: { MIDDLE: 50.7, JUNGLE: 49.5 }, tier: 'A',
    coreItems: [3152, 3100, 3157, 3137, 3135],
  },
  {
    key: 'lissandra', name: 'Lissandra', damageProfile: 'AP', isTank: false, hasHardCC: true, hasMobility: true, highHealing: false,
    roles: ['MIDDLE'], winrateByRole: { MIDDLE: 51.5 }, tier: 'A',
    coreItems: [6655, 3157, 3137, 3135, 3165],
  },
  // BOTTOM (ADC)
  {
    key: 'jhin', name: 'Jhin', damageProfile: 'AD', isTank: false, hasHardCC: true, hasMobility: false, highHealing: false,
    roles: ['BOTTOM'], winrateByRole: { BOTTOM: 52.0 }, tier: 'S',
    coreItems: [6676, 3031, 3036, 3072, 3026],
  },
  {
    key: 'jinx', name: 'Jinx', damageProfile: 'AD', isTank: false, hasHardCC: true, hasMobility: false, highHealing: false,
    roles: ['BOTTOM'], winrateByRole: { BOTTOM: 52.3 }, tier: 'S',
    coreItems: [3031, 3036, 3072, 3033, 3026],
  },
  {
    key: 'missfortune', name: 'Miss Fortune', damageProfile: 'AD', isTank: false, hasHardCC: false, hasMobility: false, highHealing: false,
    roles: ['BOTTOM'], winrateByRole: { BOTTOM: 52.4 }, tier: 'S',
    coreItems: [6676, 3031, 3036, 3072, 3026],
  },
  {
    key: 'ashe', name: 'Ashe', damageProfile: 'AD', isTank: false, hasHardCC: true, hasMobility: false, highHealing: false,
    roles: ['BOTTOM'], winrateByRole: { BOTTOM: 52.1 }, tier: 'S',
    coreItems: [3153, 3031, 3036, 3072, 3026],
  },
  {
    key: 'caitlyn', name: 'Caitlyn', damageProfile: 'AD', isTank: false, hasHardCC: true, hasMobility: true, highHealing: false,
    roles: ['BOTTOM'], winrateByRole: { BOTTOM: 51.1 }, tier: 'A',
    coreItems: [6676, 3031, 3036, 3072, 3026],
  },
  {
    key: 'kaisa', name: "Kai'Sa", damageProfile: 'HYBRID', isTank: false, hasHardCC: false, hasMobility: true, highHealing: false,
    roles: ['BOTTOM'], winrateByRole: { BOTTOM: 50.8 }, tier: 'A',
    coreItems: [3153, 3115, 3157, 3135, 3026],
  },
  {
    key: 'twitch', name: 'Twitch', damageProfile: 'AD', isTank: false, hasHardCC: false, hasMobility: false, highHealing: false,
    roles: ['BOTTOM'], winrateByRole: { BOTTOM: 50.7 }, tier: 'B',
    coreItems: [3153, 6676, 3031, 3036, 3072],
  },
  {
    key: 'ezreal', name: 'Ezreal', damageProfile: 'AD', isTank: false, hasHardCC: false, hasMobility: true, highHealing: false,
    roles: ['BOTTOM'], winrateByRole: { BOTTOM: 49.6 }, tier: 'B',
    coreItems: [3078, 3153, 3036, 3156, 3026],
  },
  // UTILITY (SUPPORT)
  {
    key: 'nautilus', name: 'Nautilus', damageProfile: 'TANK', isTank: true, hasHardCC: true, hasMobility: true, highHealing: false,
    roles: ['UTILITY'], winrateByRole: { UTILITY: 51.7 }, tier: 'S',
    coreItems: [3190, 3109, 3050, 3075, 4643],
  },
  {
    key: 'thresh', name: 'Thresh', damageProfile: 'UTILITY', isTank: true, hasHardCC: true, hasMobility: false, highHealing: false,
    roles: ['UTILITY'], winrateByRole: { UTILITY: 51.5 }, tier: 'A',
    coreItems: [3190, 3109, 3107, 3050, 4643],
  },
  {
    key: 'leona', name: 'Leona', damageProfile: 'TANK', isTank: true, hasHardCC: true, hasMobility: true, highHealing: false,
    roles: ['UTILITY'], winrateByRole: { UTILITY: 52.2 }, tier: 'S',
    coreItems: [3190, 3050, 3109, 3075, 4643],
  },
  {
    key: 'braum', name: 'Braum', damageProfile: 'TANK', isTank: true, hasHardCC: true, hasMobility: true, highHealing: false,
    roles: ['UTILITY'], winrateByRole: { UTILITY: 52.1 }, tier: 'S',
    coreItems: [3190, 3109, 3107, 3110, 4643],
  },
  {
    key: 'lulu', name: 'Lulu', damageProfile: 'UTILITY', isTank: false, hasHardCC: true, hasMobility: false, highHealing: false,
    roles: ['UTILITY'], winrateByRole: { UTILITY: 51.9 }, tier: 'S',
    coreItems: [3107, 3190, 3222, 4643, 3165],
  },
  {
    key: 'nami', name: 'Nami', damageProfile: 'UTILITY', isTank: false, hasHardCC: true, hasMobility: false, highHealing: true,
    roles: ['UTILITY'], winrateByRole: { UTILITY: 52.3 }, tier: 'S',
    coreItems: [3107, 3222, 3190, 4643, 3165],
  },
  {
    key: 'soraka', name: 'Soraka', damageProfile: 'UTILITY', isTank: false, hasHardCC: false, hasMobility: false, highHealing: true,
    roles: ['UTILITY'], winrateByRole: { UTILITY: 52.1 }, tier: 'S',
    coreItems: [3107, 3190, 3065, 3222, 4643],
  },
  {
    key: 'blitzcrank', name: 'Blitzcrank', damageProfile: 'TANK', isTank: true, hasHardCC: true, hasMobility: false, highHealing: false,
    roles: ['UTILITY'], winrateByRole: { UTILITY: 51.5 }, tier: 'A',
    coreItems: [3190, 3050, 3109, 3110, 4643],
  },
  {
    key: 'karma', name: 'Karma', damageProfile: 'AP', isTank: false, hasHardCC: true, hasMobility: false, highHealing: false,
    roles: ['UTILITY', 'MIDDLE'], winrateByRole: { UTILITY: 50.9, MIDDLE: 50.6 }, tier: 'A',
    coreItems: [3107, 3190, 3222, 3165, 4643],
  },
  {
    key: 'alistar', name: 'Alistar', damageProfile: 'TANK', isTank: true, hasHardCC: true, hasMobility: true, highHealing: true,
    roles: ['UTILITY'], winrateByRole: { UTILITY: 51.4 }, tier: 'A',
    coreItems: [3190, 3050, 3109, 3075, 4643],
  },
  {
    key: 'janna', name: 'Janna', damageProfile: 'UTILITY', isTank: false, hasHardCC: true, hasMobility: false, highHealing: true,
    roles: ['UTILITY'], winrateByRole: { UTILITY: 52.2 }, tier: 'S',
    coreItems: [3107, 3190, 3222, 4643, 3165],
  },
];

const META_MAP = new Map<string, MetaChampionEntry>();
for (const entry of META_CHAMPIONS) {
  META_MAP.set(entry.key, entry);
  META_MAP.set(entry.name.toLowerCase().replace(/[^a-z0-9]/g, ''), entry);
}

const LOCALIZED_META_ALIASES: Record<string, string> = {
  maestroyi: 'masteryi',
  bardo: 'bard',
  nunuywillump: 'nunu',
  nunuwillump: 'nunu',
  monkeyking: 'wukong',
};
for (const [alias, targetKey] of Object.entries(LOCALIZED_META_ALIASES)) {
  const target = META_MAP.get(targetKey);
  if (target) META_MAP.set(alias, target);
}

export function getMetaChampion(championNameOrKey: string): MetaChampionEntry | undefined {
  return META_MAP.get(championNameOrKey.toLowerCase().replace(/[^a-z0-9]/g, ''));
}

export function getMetaChampionsForRole(role: Role): MetaChampionEntry[] {
  if (role === 'UNKNOWN') return META_CHAMPIONS;
  return META_CHAMPIONS.filter((c) => c.roles.includes(role));
}
