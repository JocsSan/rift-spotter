import os from 'node:os';
import path from 'node:path';

export interface LockfilePathOptions {
  installDir?: string;
  platform?: NodeJS.Platform;
  homeDir?: string;
}

const WINDOWS_LOCKFILE_PATHS = [
  'C:\\Riot Games\\League of Legends\\lockfile',
  'D:\\Riot Games\\League of Legends\\lockfile',
  'E:\\Riot Games\\League of Legends\\lockfile',
  'C:\\Program Files\\Riot Games\\League of Legends\\lockfile',
  'C:\\Program Files (x86)\\Riot Games\\League of Legends\\lockfile',
];

function macLockfilePaths(homeDir: string): string[] {
  return [
    '/Applications/League of Legends.app/Contents/LoL/lockfile',
    path.join(homeDir, 'Applications', 'League of Legends.app', 'Contents', 'LoL', 'lockfile'),
    '/Users/Shared/Riot Games/League of Legends/lockfile',
  ];
}

export function getDefaultLockfilePaths(options: LockfilePathOptions = {}): string[] {
  const homeDir = options.homeDir ?? os.homedir();
  const installDir = (options.installDir ?? process.env.LOL_INSTALL_DIR ?? '').trim();
  const paths: string[] = [];

  if (installDir) {
    paths.push(path.join(installDir, 'lockfile'));
    paths.push(path.join(installDir, 'Contents', 'LoL', 'lockfile'));
  }

  // Docker monta la carpeta de LoL en /lol.
  paths.push('/lol/lockfile');
  paths.push(...WINDOWS_LOCKFILE_PATHS);
  paths.push(...macLockfilePaths(homeDir));

  return [...new Set(paths)];
}
