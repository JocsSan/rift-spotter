import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { getDefaultLockfilePaths } from '../utils/lolPaths.js';

test('incluye rutas de lockfile de Windows, macOS y Docker', () => {
  const paths = getDefaultLockfilePaths({
    homeDir: '/Users/demo',
    installDir: '',
  });

  assert.ok(paths.includes('/lol/lockfile'));
  assert.ok(paths.includes('C:\\Riot Games\\League of Legends\\lockfile'));
  assert.ok(paths.includes('/Applications/League of Legends.app/Contents/LoL/lockfile'));
  assert.ok(
    paths.includes(path.join('/Users/demo', 'Applications', 'League of Legends.app', 'Contents', 'LoL', 'lockfile')),
  );
});

test('prioriza LOL_INSTALL_DIR cuando viene definido', () => {
  const installDir = path.join('D:', 'Games', 'League of Legends');
  const paths = getDefaultLockfilePaths({
    installDir,
    homeDir: '/Users/demo',
  });

  assert.equal(paths[0], path.join(installDir, 'lockfile'));
  assert.ok(paths.includes(path.join(installDir, 'Contents', 'LoL', 'lockfile')));
});
