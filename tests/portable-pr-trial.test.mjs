import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, renameSync, symlinkSync, openSync, readSync, constants } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ACCEPTANCE, SMOKE_REASON, createManifest, digestFile, validateIdentity, verifyBundle } from '../scripts/ci/portable-pr-trial.mjs';

const sha = 'a'.repeat(40);
const other = 'b'.repeat(40);
const event = { pull_request: { number: 693, head: { sha, repo: { full_name: 'owner/repo' } } } };
const identity = { event, repository: 'owner/repo', sourceSha: sha, actualSha: sha };
const workflow = readFileSync(new URL('../.github/workflows/portable-pr-trial.yml', import.meta.url), 'utf8');

function manifest(zip) {
  return createManifest({ sourceSha: sha, workflowSha: other, eventMergeSha: 'c'.repeat(40),
    runId: '123', runAttempt: '2', repository: 'owner/repo', workflowDigest: 'f'.repeat(64), zip,
    runtime: { nodeVersion: 'v22.24.0', node: { sha256: 'd'.repeat(64), size: 123 }, apiEntry: { sha256: 'e'.repeat(64), size: 456 } } });
}

function fixture() {
  const directory = mkdtempSync(path.join(tmpdir(), 'tuari-trial-manifest-'));
  const name = `Tuari-PR693-${sha}-UNVERIFIED.zip`;
  writeFileSync(path.join(directory, name), 'test-only archive bytes; not an application');
  const metadata = manifest({ name, ...digestFile(path.join(directory, name)) });
  writeFileSync(path.join(directory, 'manifest.json'), JSON.stringify(metadata));
  return { directory, name, metadata };
}

test('identity requires the exact authorized same-repository PR head, never merge SHA', () => {
  assert.equal(validateIdentity(identity), sha);
  assert.throws(() => validateIdentity({ ...identity, actualSha: other }), /PR HEAD/);
  assert.throws(() => validateIdentity({ ...identity, repository: 'fork/repo' }), /fork/);
  assert.throws(() => validateIdentity({ ...identity, sourceSha: 'branch-name' }));
  assert.throws(() => validateIdentity({ ...identity, event: { pull_request: { ...event.pull_request, number: 694 } } }), /PR693/);
});

test('manifest distinguishes workflow/merge/build identity and never claims runtime acceptance', () => {
  const { directory, metadata } = fixture();
  assert.equal(verifyBundle(directory, sha).sourceSha, sha);
  assert.equal(metadata.workflowSha, other);
  assert.notEqual(metadata.eventMergeSha, metadata.buildSourceSha);
  assert.equal(metadata.acceptance, ACCEPTANCE);
  assert.equal(metadata.smokeOutcome, 'skipped');
  assert.equal(metadata.smokeReason, SMOKE_REASON);
  assert.equal(metadata.checks.unsupportedVolume, 'UNSUPPORTED_VOLUME_UNPROVEN');
  assert.equal(metadata.checks.mergeAcceptance, 'not-granted');
  assert.equal(metadata.signed, false);
});

test('staged bytes, names, sizes, source identity and upload surface fail closed', () => {
  for (const change of [
    ({ directory, name }) => writeFileSync(path.join(directory, name), 'tampered'),
    ({ directory }) => writeFileSync(path.join(directory, 'extra.exe'), 'must not upload'),
    ({ directory, metadata }) => writeFileSync(path.join(directory, 'manifest.json'), JSON.stringify({ ...metadata, sourceSha: other })),
    ({ directory, metadata }) => writeFileSync(path.join(directory, 'manifest.json'), JSON.stringify({ ...metadata, smokeOutcome: 'success' })),
    ({ directory, metadata }) => writeFileSync(path.join(directory, 'manifest.json'), JSON.stringify({ ...metadata, zip: { ...metadata.zip, name: '../outside.zip' } })),
    ({ directory, metadata }) => writeFileSync(path.join(directory, 'manifest.json'), JSON.stringify({ ...metadata, zip: { ...metadata.zip, size: metadata.zip.size + 1 } })),
    ({ directory, metadata }) => writeFileSync(path.join(directory, 'manifest.json'), JSON.stringify({ ...metadata, workflowSha: 'branch-name' })),
    ({ directory, metadata }) => writeFileSync(path.join(directory, 'manifest.json'), JSON.stringify({ ...metadata, runtime: { ...metadata.runtime, nodeVersion: 'v20.0.0' } })),
    ({ directory, metadata }) => writeFileSync(path.join(directory, 'manifest.json'), JSON.stringify({ ...metadata, checks: { ...metadata.checks, nativeIsolation: 'passed' } })),
    ({ directory, metadata }) => writeFileSync(path.join(directory, 'manifest.json'), JSON.stringify({ ...metadata, signed: true })),
    ({ directory, metadata }) => writeFileSync(path.join(directory, 'manifest.json'), JSON.stringify({ ...metadata, runId: '0' })),
    ({ directory, metadata }) => writeFileSync(path.join(directory, 'manifest.json'), JSON.stringify({ ...metadata, zip: { ...metadata.zip, sha256: 'not-a-digest' } })),

  ]) {
    const input = fixture();
    change(input);
    assert.throws(() => verifyBundle(input.directory, sha));
  }
});

function replacementRace(input, victim) {
  const outside = path.join(input.directory, 'outside-race-control');
  writeFileSync(outside, 'outside bytes must never be read');
  let reads = 0;
  let raced = false;
  const operations = {
    openFile(file, flags) {
      if (file !== victim) return openSync(file, flags);
      raced = true;
      renameSync(victim, `${victim}.original`);
      try {
        symlinkSync(outside, victim, 'file');
        return openSync(victim, flags);
      } catch (error) {
        if (error.code === 'ELOOP') throw error; // Real no-follow rejection.
        if (!['EPERM', 'EACCES', 'ENOTSUP'].includes(error.code)) throw error;
        // On Windows without symlink privilege, inject only open's resolved
        // descriptor. All fstat/identity/read checks still use real OS files.
        return openSync(outside, constants.O_RDONLY);
      }
    },
    readFile(...args) { reads++; return readSync(...args); },
  };
  return { operations, raced: () => raced, reads: () => reads };
}

test('regular-to-symlink replacement between lstat and open is rejected before outside reads', () => {
  const input = fixture();
  const race = replacementRace(input, path.join(input.directory, input.name));
  assert.throws(() => digestFile(path.join(input.directory, input.name), race.operations));
  assert.equal(race.raced(), true);
  assert.equal(race.reads(), 0);
});

test('bounded manifest read binds validation and bytes to the same descriptor', () => {
  const input = fixture();
  const race = replacementRace(input, path.join(input.directory, 'manifest.json'));
  assert.throws(() => verifyBundle(input.directory, sha, race.operations));
  assert.equal(race.raced(), true);
  assert.equal(race.reads(), 0);
});

test('same-handle hashing rejects size changes and path replacement during reads', () => {
  for (const replacement of [false, true]) {
    const input = fixture();
    const target = path.join(input.directory, input.name);
    let changed = false;
    assert.throws(() => digestFile(target, {
      readFile(...args) {
        const count = readSync(...args);
        if (count > 0 && !changed) {
          if (replacement) renameSync(target, `${target}.original`);
          writeFileSync(target, 'changed');
          changed = true;
        }
        return count;
      },
    }));
    assert.equal(changed, true);
  }
  const input = fixture();
  writeFileSync(path.join(input.directory, 'manifest.json'), 'x'.repeat(32 * 1024 + 1));
  let reads = 0;
  assert.throws(() => verifyBundle(input.directory, sha, { readFile(...args) { reads++; return readSync(...args); } }));
  assert.equal(reads, 0, 'over-budget manifest must fail before reading');
});

test('artifact workflow is same-repo pull_request only, read-only, pinned and exact-head', () => {
  assert.match(workflow, /on:\n  pull_request:/);
  assert.doesNotMatch(workflow, /pull_request_target|workflow_dispatch|workflow_run|secrets\.|contents: write|actions: write|id-token: write|environment:/);
  assert.match(workflow, /permissions:\n  contents: read/);
  assert.match(workflow, /pull_request.number == 693 && github.event.pull_request.head.repo.full_name == github.repository/);
  assert.match(workflow, /ref: \$\{\{ github.event.pull_request.head.sha \}\}/);
  assert.match(workflow, /persist-credentials: false/);
  assert.match(workflow, /cancel-in-progress: true/);
  assert.match(workflow, /timeout-minutes: 45/);
  const actions = [...workflow.matchAll(/uses: ([^\s#]+)/g)].map((match) => match[1]);
  assert.equal(actions.length, 5);
  for (const action of actions) assert.match(action, /@[0-9a-f]{40}$/);
  assert.doesNotMatch(workflow, /gh release|git tag|git push|tauri-action|continue-on-error|\|\| true|version =|config.version|allow-plaintext|--no-verify/);
});

test('build-only route preserves existing scripts/proofs and uploads only after identity/hash validation', () => {
  assert.match(workflow, /pnpm install --frozen-lockfile/);
  assert.match(workflow, /pnpm --filter @tuari\/contracts build/);
  assert.match(workflow, /pnpm check:sqlcipher-proof/);
  assert.match(workflow, /pnpm --filter @tuari\/desktop build/);
  assert.match(workflow, /pnpm --filter @tuari\/desktop portable:only/);
  assert.match(workflow, /check-portable-zip-shell.ps1/);
  assert.match(workflow, /LEGACY_SMOKE_NOT_APPLICABLE_NEW_PORTABLE_PROTOCOL/);
  assert.doesNotMatch(workflow, /node scripts\/smoke\/installer-smoke|Start-Process|--installer/);
  assert.ok(workflow.indexOf('portable-pr-trial.mjs stage') < workflow.indexOf('uses: actions/upload-artifact'));
  assert.match(workflow, /name: UNVERIFIED-Portable-PR693-/);
  assert.match(workflow, /if-no-files-found: error/);
  assert.match(workflow, /retention-days: 7/);
  const ci = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
  assert.match(ci, /name: CI acceptance/);
  assert.doesNotMatch(ci, /needs:.*build-only|portable-pr-trial/);
});
