import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { findAppPackageJson, readAppVersion } from '../utils/appVersion.js';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const packageJson = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8')) as {
  version: string;
};

test('lee la version de package.json del proyecto', () => {
  const found = findAppPackageJson(path.join(projectRoot, 'src', 'utils'));
  assert.equal(found, path.join(projectRoot, 'package.json'));
  assert.equal(readAppVersion({ startDir: path.join(projectRoot, 'src'), envVersion: '' }), packageJson.version);
});

test('prioriza RIFT_SPOTTER_VERSION cuando es SemVer valido', () => {
  assert.equal(readAppVersion({ startDir: projectRoot, envVersion: '2.3.4' }), '2.3.4');
});

test('ignora una version de entorno invalida y cae a package.json', () => {
  assert.equal(readAppVersion({ startDir: projectRoot, envVersion: 'not-a-version' }), packageJson.version);
});
