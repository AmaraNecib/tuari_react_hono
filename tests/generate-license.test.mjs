// generate-license.test.mjs — Tests for the license signing CLI
//
// Run: node --test tests/generate-license.test.mjs
//
// Every test mints with a throwaway keypair generated in a temp dir; the
// vendor key never appears in the repo or the test. Successful mints pass
// --allow-nonproduction-key because the CLI refuses any key that is not the
// app's embedded anchor by default.

import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { statSync, chmodSync } from 'node:fs';
import { mkdtemp, writeFile, readFile, rm, symlink, lstat, mkdir, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, toNamespacedPath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

import {
  parseSeatCount,
  normalizeLicenseType,
  normalizeValidUntil,
  assertExpiryForType,
  PRODUCTION_PUBLIC_KEY,
  main,
  writePrivateOutput,
} from '../scripts/generate-license.mjs';

const scriptPath = fileURLToPath(
  new URL('../scripts/generate-license.mjs', import.meta.url),
);
const NON_PRODUCTION = '--allow-nonproduction-key';

async function makeTestKey(dir) {
  const { privateKey } = generateKeyPairSync('ed25519');
  const keyPath = join(dir, 'test-signing.pem');
  await writeFile(keyPath, privateKey.export({ type: 'pkcs8', format: 'pem' }));
  return keyPath;
}

function runCli(args, env = process.env) {
  return spawnSync(process.execPath, [scriptPath, ...args], { encoding: 'utf8', env });
}

function readWindowsAcl(path) {
  const script = [
    "$acl = [IO.File]::GetAccessControl($env:TUARI_LICENSE_TEST_PATH)",
    "$identity = [Security.Principal.WindowsIdentity]::GetCurrent()",
    "$sid = $identity.User.Value",
    "$rules = @($acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]) | ForEach-Object { [pscustomobject]@{ sid = $_.IdentityReference.Value; type = $_.AccessControlType.ToString(); rights = [int]$_.FileSystemRights; inherited = $_.IsInherited } })",
    "[pscustomobject]@{ owner = $acl.GetOwner([Security.Principal.NTAccount]).Value; identity = $identity.Name; sid = $sid; rules = $rules } | ConvertTo-Json -Compress -Depth 4",
  ].join('; ');
  const powershell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const result = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    env: { ...process.env, TUARI_LICENSE_TEST_PATH: path },
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout.trim());
}

function decodePayload(license) {
  const [payloadB64] = license.trim().split('.');
  return JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
}

test('parseSeatCount accepts non-negative integers and rejects typos', () => {
  assert.equal(parseSeatCount(undefined), 1);
  assert.equal(parseSeatCount('0'), 0);
  assert.equal(parseSeatCount('10'), 10);
  // u32::MAX is the largest value the app can hold without wrapping.
  assert.equal(parseSeatCount('4294967295'), 4294967295);

  for (const bad of ['ten', '-1', '1.5', '1e3', ' 3', '0x10', '', '4294967296', '99999999999999999999']) {
    assert.throws(() => parseSeatCount(bad), /--max-users/, `accepted ${bad}`);
  }
});

test('normalizeLicenseType defaults to perpetual and rejects unknowns', () => {
  assert.equal(normalizeLicenseType(undefined), 'perpetual');
  assert.equal(normalizeLicenseType('trial'), 'trial');
  assert.throws(() => normalizeLicenseType('perpetual-ish'), /--license-type/);
});

test('normalizeValidUntil converts date-only to RFC 3339 and rejects garbage', () => {
  assert.equal(normalizeValidUntil(undefined), null);
  assert.equal(normalizeValidUntil('2027-01-01'), '2027-01-01T00:00:00Z');
  assert.equal(
    normalizeValidUntil('2027-01-01T12:30:00+02:00'),
    '2027-01-01T12:30:00+02:00',
  );
  // 2028 is a leap year, so the extra day is real.
  assert.equal(normalizeValidUntil('2028-02-29'), '2028-02-29T00:00:00Z');

  for (const bad of ['2027-01-01 00:00:00', '01/01/2027', '2027-02-30', 'soon']) {
    assert.throws(() => normalizeValidUntil(bad), /--valid-until/, `accepted ${bad}`);
  }
});

test('impossible RFC 3339 dates are rejected instead of rolling over', () => {
  // JavaScript's Date would roll 2027-02-30 into March; Rust cannot parse the
  // signed text and treats the license as perpetual, so it must be refused.
  for (const bad of [
    '2027-02-30T12:00:00Z',
    '2027-02-29T00:00:00Z',
    '2027-13-01T00:00:00Z',
    '2027-01-01T24:30:00Z',
    '2027-01-01T12:60:00Z',
    '2027-01-01T12:00:61Z',
    '2027-01-01T12:00:00+99:00',
  ]) {
    assert.throws(() => normalizeValidUntil(bad), /--valid-until/, `accepted ${bad}`);
  }
});

test('assertExpiryForType requires expiry for time-limited types', () => {
  assert.doesNotThrow(() => assertExpiryForType('perpetual', null));
  assert.doesNotThrow(() => assertExpiryForType('trial', '2027-01-01T00:00:00Z'));
  assert.throws(() => assertExpiryForType('trial', null), /--valid-until/);
  assert.throws(() => assertExpiryForType('subscription', null), /--valid-until/);
});

test('the script anchor matches the Rust embedded key', async () => {
  // Drift guard: if either copy of the public anchor changes, the signer would
  // start refusing the vendor key (or accept a wrong one). Fail loudly here.
  const licenseRs = await readFile(
    new URL('../apps/desktop/src-tauri/src/license.rs', import.meta.url),
    'utf8',
  );
  const arrayLiteral = licenseRs.match(
    /EMBEDDED_PUBLIC_KEY:\s*\[u8;\s*32\]\s*=\s*\[([\s\S]*?)\];/,
  );
  assert.ok(arrayLiteral, 'could not find EMBEDDED_PUBLIC_KEY in license.rs');

  const rustBytes = Buffer.from(
    (arrayLiteral[1].match(/0x[0-9a-fA-F]{2}/g) ?? []).map((hex) =>
      Number.parseInt(hex, 16),
    ),
  );
  assert.equal(
    rustBytes.toString('hex'),
    PRODUCTION_PUBLIC_KEY.toString('hex'),
    'generate-license.mjs PRODUCTION_PUBLIC_KEY drifted from license.rs',
  );
});

test('a non-production key is refused unless explicitly allowed', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'tuari-license-cli-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const key = await makeTestKey(dir);

  const refused = runCli([
    '--edition', 'professional',
    '--issued-to', 'Wrong Key Co',
    '--email', 'wrong-key@example.com',
    '--private-key', key,
  ]);
  assert.notEqual(refused.status, 0, 'a test key must not issue silently');
  assert.match(refused.stderr, /not the production license key/);
  assert.equal(refused.stdout, '');

  const allowed = runCli([
    '--edition', 'professional',
    '--issued-to', 'Wrong Key Co',
    '--email', 'wrong-key@example.com',
    '--private-key', key,
    NON_PRODUCTION,
  ]);
  assert.equal(allowed.status, 0, allowed.stderr);
  assert.equal(decodePayload(allowed.stdout).edition, 'professional');
});

test('a flag where a value is expected is rejected', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'tuari-license-cli-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const key = await makeTestKey(dir);

  const result = runCli([
    '--features', '--edition', 'professional',
    '--issued-to', 'Flag Value Co',
    '--email', 'flag-value@example.com',
    '--private-key', key,
    NON_PRODUCTION,
  ]);
  assert.notEqual(result.status, 0, 'a flag must not be consumed as a value');
  assert.match(result.stderr, /--features requires a value/);
  assert.equal(result.stdout, '');
});

test('trial/subscription without --valid-until are rejected', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'tuari-license-cli-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const key = await makeTestKey(dir);

  for (const type of ['trial', 'subscription']) {
    const result = runCli([
      '--edition', 'professional',
      '--issued-to', 'No Expiry Co',
      '--email', 'no-expiry@example.com',
      '--private-key', key,
      '--license-type', type,
    ]);
    assert.notEqual(result.status, 0, `${type} without expiry must fail`);
    assert.match(result.stderr, /--valid-until is required/);
    assert.equal(result.stdout, '', `${type} failure must not print a license`);
  }
});

test('non-integer seat counts are rejected before signing', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'tuari-license-cli-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const key = await makeTestKey(dir);

  for (const bad of ['ten', '-1', '1.5', '4294967296']) {
    const result = runCli([
      '--edition', 'professional',
      '--issued-to', 'Seat Typo Co',
      '--email', 'seats@example.com',
      '--private-key', key,
      '--max-users', bad,
    ]);
    assert.notEqual(result.status, 0, `--max-users ${bad} must fail`);
    assert.match(result.stderr, /--max-users/);
    assert.equal(result.stdout, '');
  }
});

test('seat counts at the u32 boundary are signed unchanged', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'tuari-license-cli-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const key = await makeTestKey(dir);

  const result = runCli([
    '--edition', 'professional',
    '--issued-to', 'Boundary Co',
    '--email', 'boundary@example.com',
    '--private-key', key,
    NON_PRODUCTION,
    '--max-users', '4294967295',
  ]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(decodePayload(result.stdout).maxUsers, 4294967295);
});

test('unknown license types are rejected', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'tuari-license-cli-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const key = await makeTestKey(dir);

  const result = runCli([
    '--edition', 'professional',
    '--issued-to', 'Bad Type Co',
    '--email', 'type@example.com',
    '--private-key', key,
    '--license-type', 'lifetime',
  ]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /--license-type/);
  assert.equal(result.stdout, '');
});

test('date-only expiry is normalised into the signed payload', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'tuari-license-cli-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const key = await makeTestKey(dir);

  const result = runCli([
    '--edition', 'professional',
    '--issued-to', 'Date Only Co',
    '--email', 'dates@example.com',
    '--private-key', key,
    NON_PRODUCTION,
    '--license-type', 'trial',
    '--valid-until', '2027-01-01',
  ]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(decodePayload(result.stdout).validUntil, '2027-01-01T00:00:00Z');
});

test('perpetual mint omits validUntil and keeps max-users explicit', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'tuari-license-cli-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const key = await makeTestKey(dir);

  const result = runCli([
    '--edition', 'enterprise',
    '--issued-to', 'Perpetual Co',
    '--email', 'perpetual@example.com',
    '--private-key', key,
    NON_PRODUCTION,
    '--max-users', '25',
  ]);
  assert.equal(result.status, 0, result.stderr);
  const payload = decodePayload(result.stdout);
  assert.equal(payload.licenseType, 'perpetual');
  assert.equal(payload.maxUsers, 25);
  assert.ok(!('validUntil' in payload), 'perpetual must not carry validUntil');
});

test('unlimited seats are only emitted when the operator passes 0', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'tuari-license-cli-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const key = await makeTestKey(dir);

  const result = runCli([
    '--edition', 'enterprise',
    '--issued-to', 'Unlimited Co',
    '--email', 'unlimited@example.com',
    '--private-key', key,
    NON_PRODUCTION,
    '--max-users', '0',
  ]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(decodePayload(result.stdout).maxUsers, 0);
});

test('stdout contains only the license value; the summary goes to stderr', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'tuari-license-cli-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const key = await makeTestKey(dir);

  const result = runCli([
    '--edition', 'standard',
    '--issued-to', 'Stdout Co',
    '--email', 'stdout@example.com',
    '--private-key', key,
    NON_PRODUCTION,
    '--license-type', 'perpetual',
  ]);
  assert.equal(result.status, 0, result.stderr);

  const lines = result.stdout.split('\n').filter(Boolean);
  assert.equal(lines.length, 1, `stdout must hold one line, got: ${result.stdout}`);
  const parts = lines[0].split('.');
  assert.equal(parts.length, 2, 'stdout must be <payload>.<signature>');
  assert.ok(!/\s/.test(lines[0]), 'licence value must not contain whitespace');
  assert.doesNotMatch(result.stdout, /Generated license|Edition:|Customer:/);
  assert.match(result.stderr, /Generated license/);
});

test('--output writes the same license stdout would print', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'tuari-license-cli-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const key = await makeTestKey(dir);
  const outPath = join(dir, 'Customer & (private).lic');
  await writeFile(outPath, 'pre-existing permissive contents');
  if (process.platform !== 'win32') chmodSync(outPath, 0o644);

  const result = runCli([
    '--edition', 'professional',
    '--issued-to', 'Output Co',
    '--email', 'output@example.com',
    '--private-key', key,
    NON_PRODUCTION,
    '--license-type', 'subscription',
    '--valid-until', '2027-06-30T00:00:00Z',
    '--output', outPath,
  ], process.platform === 'win32'
    ? { ...process.env, PSModulePath: join(dir, 'missing-powershell-modules') }
    : process.env);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '', '--output must not also echo the license');

  const fileContents = await readFile(outPath, 'utf8');
  assert.equal(fileContents.trim().split('.').length, 2);
  assert.match(result.stderr, /Signed license written to/);

  // The file carries customer identity; verify the platform's actual access control.
  if (process.platform === 'win32') {
    const acl = readWindowsAcl(outPath);
    assert.equal(acl.owner, acl.identity);
    assert.equal(acl.rules.length, 1);
    assert.deepEqual(acl.rules[0], {
      sid: acl.sid,
      type: 'Allow',
      rights: 2032127,
      inherited: false,
    });
  } else {
    assert.equal(statSync(outPath).mode & 0o777, 0o600);
  }
});

test('--output keeps the old file and emits no customer summary after a post-write publication failure', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'tuari-license-cli-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const key = await makeTestKey(dir);
  const destination = join(dir, 'existing.lic');
  await writeFile(destination, 'original license bytes');
  let capturedStderr = '';
  const originalWrite = process.stderr.write;
  process.stderr.write = function capture(chunk, ...args) {
    capturedStderr += chunk;
    return true;
  };
  try {
    assert.throws(() => main([
      '--edition', 'professional', '--issued-to', 'Output Co',
      '--email', 'output@example.com', '--private-key', key,
      NON_PRODUCTION, '--output', destination,
    ], {
      writeOutput: (path, contents) => writePrivateOutput(path, contents, {
        renameSync: () => { throw new Error('injected rename failure'); },
      }),
    }), /injected rename failure/);
  } finally {
    process.stderr.write = originalWrite;
  }
  assert.equal(await readFile(destination, 'utf8'), 'original license bytes');
  assert.deepEqual((await readdir(dir)).filter((name) => name.endsWith('.tmp')), []);
  assert.doesNotMatch(capturedStderr, /Output Co|output@example\.com|Generated license|Signed license written/);
});

test('--output accepts a long valid filename without lengthening its staging component', async (t) => {
  // Keep the fixture user-writable; the Windows namespace avoids MAX_PATH
  // without shortening the destination component under test.
  const dir = toNamespacedPath(await mkdtemp(join(tmpdir(), 'lic-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const key = await makeTestKey(dir);
  const outPath = join(dir, `${'a'.repeat(236)}.lic`);
  const result = runCli([
    '--edition', 'professional', '--issued-to', 'Long Name Co',
    '--email', 'long@example.com', '--private-key', key,
    NON_PRODUCTION, '--output', outPath,
  ]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '');
  assert.equal((await readFile(outPath, 'utf8')).trim().split('.').length, 2);
});

test('--output rejects symlink destinations without changing their target', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'tuari-license-cli-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const key = await makeTestKey(dir);
  const target = join(dir, 'existing.lic');
  const link = join(dir, 'customer-link.lic');
  await writeFile(target, 'original license bytes');
  if (process.platform === 'win32') {
    await symlink(dir, link, 'junction');
  } else {
    await symlink(target, link);
  }

  const result = runCli([
    '--edition', 'professional', '--issued-to', 'Output Co',
    '--email', 'output@example.com', '--private-key', key,
    NON_PRODUCTION, '--output', link,
  ]);

  assert.notEqual(result.status, 0, 'symlink output must fail closed');
  assert.match(result.stderr, /symlink|symbolic link/i);
  assert.equal(await readFile(target, 'utf8'), 'original license bytes');
  assert.equal((await lstat(link)).isSymbolicLink(), true);
  assert.equal(result.stdout, '');
});

test('--output preserves an existing destination when publication fails', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'tuari-license-cli-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const key = await makeTestKey(dir);
  const destination = join(dir, 'existing.lic');
  const sentinel = join(destination, 'do-not-change.txt');
  await mkdir(destination);
  await writeFile(sentinel, 'original bytes');

  const result = runCli([
    '--edition', 'professional', '--issued-to', 'Output Co',
    '--email', 'output@example.com', '--private-key', key,
    NON_PRODUCTION, '--output', destination,
  ]);

  assert.notEqual(result.status, 0);
  assert.equal(await readFile(sentinel, 'utf8'), 'original bytes');
  assert.equal(result.stdout, '');
  assert.doesNotMatch(result.stderr, /Output Co|output@example\.com|Generated license/);
});
