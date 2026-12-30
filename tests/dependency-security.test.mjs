import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
const manifest = (file) => JSON.parse(read(file));
// pnpm 12 prepends a package-manager boot document; audit application packages.
const lockDocuments = read('pnpm-lock.yaml').split(/^---\s*$/m);
const lock = lockDocuments.at(-1).split('\nsnapshots:')[0];
const versions = (name) => [...lock.matchAll(/^  '?([^\s']+)@(\d[^\s:']*)'?:$/gm)]
  .filter((match) => match[1] === name).map((match) => match[2]);

test('auth client, server and adapter share the vetted security release', () => {
  assert.equal(manifest('apps/api/package.json').dependencies['better-auth'], '1.7.16');
  assert.equal(manifest('apps/web/package.json').dependencies['better-auth'], '1.7.16');
  assert.equal(manifest('apps/api/package.json').dependencies['@better-auth/drizzle-adapter'], '1.7.16');
  assert.deepEqual(versions('better-auth'), ['1.7.16']);
  assert.deepEqual(versions('@better-auth/drizzle-adapter'), ['1.7.16']);
});

test('runtime and tooling lock branches retain vetted security fixes', () => {
  assert.equal(manifest('apps/api/package.json').dependencies.hono, '4.13.16');
  for (const [name, expected] of Object.entries({
    hono: ['4.13.16'], seroval: ['1.6.11'], 'proxy-addr': [],
    'cross-spawn': ['7.1.1'],
    ws: ['8.23.0'],
    mongodb: [],
    undici: ['7.30.1'], lodash: [], 'fast-uri': [],
    'brace-expansion': ['1.1.21', '5.0.12'],
    // Keep each affected branch visible. Vitest uses 4.0.7; Vite 8 now uses
    // 4.0.7 as well, while shadcn's fast-glob/micromatch branch uses 2.3.2.
    picomatch: ['2.3.2', '4.0.4', '4.0.7'],
    'deepmerge-ts': [], effect: [], postcss: ['8.5.23', '8.5.34'], nanoid: ['3.3.20'],
    'js-yaml': ['4.3.2'], '@modelcontextprotocol/sdk': [],
    '@modelcontextprotocol/server': ['2.4.0'], '@modelcontextprotocol/core': ['2.4.0'],
    defu: ['6.1.5'], browserslist: ['4.28.7'], mysql2: [],
    parse5: ['8.1.1'], domutils: ['4.1.0'],
    flatted: ['3.4.2'], 'source-map-js': ['1.2.2', '1.2.4'], 'body-parser': [],
    'path-to-regexp': ['6.3.0'], 'ip-address': ['10.7.4'],
    jose: ['6.2.13'], '@noble/ciphers': ['1.3.0', '2.4.0'],
    '@noble/hashes': ['1.8.0', '2.4.0'],
  })) assert.deepEqual(versions(name).sort(), expected.sort(), name);
  const workspace = read('pnpm-workspace.yaml');
  for (const resolution of [
    "'cross-spawn@>=7.0.0 <7.1.1': 7.1.1",
    "'ws@>=8.0.0 <8.23.0': 8.23.0",
    "'mongodb@>=7.0.0 <7.9.1': 7.9.1",
    "'mysql2@3.15.3': 3.25.0",
    "'parse5@8.0.0': 8.1.1",
    "'domutils@4.0.2': 4.1.0",
  ]) assert.ok(workspace.includes(resolution), resolution);
  const nodeServerBlock = lock.match(/^  '@hono\/node-server@1\.19\.14':\r?\n(?:(?!^  \S)[\s\S])*/m)?.[0];
  assert.ok(nodeServerBlock, 'node-server package metadata must exist');
  assert.match(nodeServerBlock, /    peerDependencies:\r?\n      hono: 4\.13\.16\r?\n/);
});

test('contracts and compatible upstream tooling use the vetted Zod 4 release', () => {
  for (const file of ['apps/api/package.json', 'apps/web/package.json', 'packages/contracts/package.json']) {
    assert.equal(manifest(file).dependencies.zod, '4.6.6', file);
  }
  assert.deepEqual(versions('zod'), ['4.6.6']);
  assert.equal(manifest('apps/web/package.json').devDependencies.shadcn, '4.23.0');
  assert.deepEqual(versions('shadcn'), ['4.23.0']);
  assert.deepEqual(versions('puppeteer'), ['25.14.0']);
});

test('shadcn uses its MCP server 2 dependency tree, not the prior SDK 1 tree', () => {
  assert.deepEqual(versions('@modelcontextprotocol/sdk'), []);
  assert.deepEqual(versions('@modelcontextprotocol/server'), ['2.4.0']);
  assert.deepEqual(versions('@modelcontextprotocol/core'), ['2.4.0']);
});

test('Vitest and its coverage provider share the vetted release', () => {
  assert.equal(manifest('package.json').devDependencies.vitest, '5.1.0');
  assert.equal(manifest('apps/api/package.json').devDependencies['@vitest/coverage-v8'], '5.1.0');
  assert.deepEqual(versions('vitest'), ['5.1.0']);
  assert.deepEqual(versions('@vitest/coverage-v8'), ['5.1.0']);
});

test('unused Next integration disappears without a cross-major crypto override', () => {
  assert.deepEqual(versions('next'), []);
  assert.deepEqual(versions('sharp'), []);
  assert.deepEqual(versions('prisma'), []);
  assert.deepEqual(versions('@prisma/client'), []);
  const workspace = read('pnpm-workspace.yaml');
  assert.doesNotMatch(workspace, /^\s+['"]?(?:tar|better-sqlite3-sqlcipher)@/m);
  assert.equal(manifest('apps/api/package.json').dependencies['better-sqlite3-sqlcipher'], undefined);
  assert.equal(manifest('apps/api/package.json').dependencies['better-sqlite3-multiple-ciphers'], '13.0.3');
  assert.deepEqual(versions('tar'), []);
  assert.deepEqual(versions('better-sqlite3-sqlcipher'), []);
});
