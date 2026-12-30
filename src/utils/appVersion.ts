import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PACKAGE_NAME = 'lol-copiloto';
const FALLBACK_VERSION = '0.0.0';
const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;

export interface AppVersionOptions {
  startDir?: string;
  envVersion?: string;
}

function isValidVersion(value: string): boolean {
  return VERSION_PATTERN.test(value);
}

function readVersionFromPackageJson(filePath: string): string | null {
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as { name?: string; version?: string };
    if (raw.name !== PACKAGE_NAME) return null;
    const version = (raw.version ?? '').trim();
    return isValidVersion(version) ? version : null;
  } catch {
    return null;
  }
}

export function findAppPackageJson(startDir: string): string | null {
  let dir = path.resolve(startDir);

  for (let i = 0; i < 8; i += 1) {
    const candidate = path.join(dir, 'package.json');
    if (fs.existsSync(candidate) && readVersionFromPackageJson(candidate)) {
      return candidate;
    }

    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }

  return null;
}

export function readAppVersion(options: AppVersionOptions = {}): string {
  const fromEnv = (options.envVersion ?? process.env.RIFT_SPOTTER_VERSION ?? '').trim();
  if (isValidVersion(fromEnv)) return fromEnv;

  const startDir = options.startDir ?? path.dirname(fileURLToPath(import.meta.url));
  const packagePath = findAppPackageJson(startDir);
  if (!packagePath) return FALLBACK_VERSION;
  return readVersionFromPackageJson(packagePath) ?? FALLBACK_VERSION;
}

export const APP_VERSION = readAppVersion();
