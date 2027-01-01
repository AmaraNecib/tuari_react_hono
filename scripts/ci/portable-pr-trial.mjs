import assert from 'node:assert/strict';
import { constants, copyFileSync, lstatSync, mkdirSync, openSync, closeSync, readSync, fstatSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ACCEPTANCE = 'unverified-owner-test-only';
export const SMOKE_REASON = 'LEGACY_SMOKE_NOT_APPLICABLE_NEW_PORTABLE_PROTOCOL';
const shaPattern = /^[0-9a-f]{40}$/;
const digestPattern = /^[0-9a-f]{64}$/;

export function validateIdentity({ event, repository, sourceSha, actualSha }) {
  assert.equal(event.pull_request?.number, 693, 'only the authorized PR693 artifact route');
  assert.equal(event.pull_request.head.repo.full_name, repository, 'fork sources are not authorized');
  assert.match(sourceSha, shaPattern);
  assert.equal(event.pull_request.head.sha, sourceSha, 'event source identity mismatch');
  assert.equal(actualSha, sourceSha, 'checkout must be PR HEAD, not its merge commit');
  return sourceSha;
}

function readValidatedFile(file, maxBytes, onChunk, { openFile = openSync, readFile = readSync } = {}) {
  const checked = lstatSync(file, { bigint: true });
  const regular = (info) => assert.ok(info.isFile() && !info.isSymbolicLink() && info.nlink === 1n
    && info.ino > 0n && info.size > 0n && info.size <= BigInt(maxBytes), 'require bounded nonempty regular single-link file with stable identity');
  const unchanged = (actual, expected) => {
    regular(actual);
    for (const field of ['dev', 'ino', 'mode', 'nlink', 'size', 'mtimeNs', 'ctimeNs']) {
      assert.equal(actual[field], expected[field], `file changed: ${field}`);
    }
  };
  regular(checked);
  // Windows does not supply portable O_NOFOLLOW semantics. On that platform
  // validate the opened descriptor and pathname identity before reading bytes.
  const flags = constants.O_RDONLY | (process.platform === 'win32' ? 0 : constants.O_NOFOLLOW | constants.O_NONBLOCK);
  const fd = openFile(file, flags);
  try {
    const opened = fstatSync(fd, { bigint: true });
    unchanged(opened, checked);
    unchanged(lstatSync(file, { bigint: true }), opened);
    const buffer = Buffer.alloc(Math.min(1024 * 1024, maxBytes + 1));
    let total = 0;
    let count;
    while ((count = readFile(fd, buffer, 0, Math.min(buffer.length, maxBytes - total + 1), null)) > 0) {
      total += count;
      assert.ok(total <= Number(opened.size), 'file grew beyond validated size');
      onChunk(buffer.subarray(0, count));
    }
    assert.equal(total, Number(opened.size), 'file byte count changed');
    unchanged(fstatSync(fd, { bigint: true }), opened);
    unchanged(lstatSync(file, { bigint: true }), opened);
    return total;
  } finally { closeSync(fd); }
}

export function digestFile(file, operations) {
  const hash = createHash('sha256');
  const size = readValidatedFile(file, Number.MAX_SAFE_INTEGER, (chunk) => hash.update(chunk), operations);
  return { sha256: hash.digest('hex'), size };
}

export function createManifest({ sourceSha, workflowSha, eventMergeSha, runId, runAttempt, repository, zip, runtime, workflowDigest }) {
  for (const value of [sourceSha, workflowSha, eventMergeSha]) assert.match(value, shaPattern);
  for (const value of [runId, runAttempt]) assert.match(value, /^[1-9][0-9]*$/);
  assert.match(repository, /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/);
  assert.equal(zip.name, `Tuari-PR693-${sourceSha}-UNVERIFIED.zip`);
  for (const item of [zip, runtime.node, runtime.apiEntry]) {
    assert.match(item.sha256, digestPattern);
    assert.ok(Number.isSafeInteger(item.size) && item.size > 0);
  }
  assert.match(runtime.nodeVersion, /^v22\.[0-9]+\.[0-9]+$/);
  assert.match(workflowDigest, digestPattern);
  return {
    schemaVersion: 1, acceptance: ACCEPTANCE, signed: false, artifactKind: 'portable-zip-only',
    repository, pullRequest: 693, sourceSha, buildSourceSha: sourceSha,
    packagingProofSourceSha: sourceSha, workflowSha, eventMergeSha, workflowDigest,
    runId, runAttempt, runUrl: `https://github.com/${repository}/actions/runs/${runId}/attempts/${runAttempt}`,
    smokeOutcome: 'skipped', smokeReason: SMOKE_REASON,
    checks: { sqlcipherProof: 'exact-copied-runtime-package-proof-passed', zipShell: 'passed',
      nativeIsolation: 'not-evaluated-by-this-workflow', webView: 'not-evaluated', unsupportedVolume: 'UNSUPPORTED_VOLUME_UNPROVEN',
      mergeAcceptance: 'not-granted' },
    zip, runtime,
  };
}

export function verifyBundle(directory, expectedSourceSha, operations) {
  assert.match(expectedSourceSha, shaPattern);
  const manifestPath = path.join(directory, 'manifest.json');
  const chunks = [];
  readValidatedFile(manifestPath, 32 * 1024, (chunk) => chunks.push(Buffer.from(chunk)), operations);
  const manifest = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  assert.deepEqual(manifest, createManifest(manifest), 'manifest policy or identity schema mismatch');
  assert.equal(manifest.acceptance, ACCEPTANCE);
  assert.equal(manifest.signed, false);
  assert.equal(manifest.sourceSha, expectedSourceSha);
  assert.equal(manifest.buildSourceSha, expectedSourceSha);
  assert.equal(manifest.packagingProofSourceSha, expectedSourceSha);
  assert.equal(manifest.smokeOutcome, 'skipped');
  assert.equal(manifest.smokeReason, SMOKE_REASON);
  const name = `Tuari-PR693-${expectedSourceSha}-UNVERIFIED.zip`;
  assert.equal(manifest.zip.name, name);
  assert.deepEqual(readdirSync(directory).sort(), [name, 'manifest.json'].sort(), 'upload only ZIP and manifest');
  const actual = digestFile(path.join(directory, name));
  assert.deepEqual(actual, { sha256: manifest.zip.sha256, size: manifest.zip.size }, 'staged ZIP identity mismatch');
  return manifest;
}

function currentIdentity(env) {
  assert.equal(env.GITHUB_EVENT_NAME, 'pull_request');
  assert.equal(env.GITHUB_ACTIONS, 'true');
  assert.equal(env.RUNNER_OS, 'Windows');
  const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8'));
  const actualSha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', timeout: 10_000 }).trim();
  const sourceSha = validateIdentity({ event, repository: env.GITHUB_REPOSITORY, sourceSha: env.TRIAL_SOURCE_SHA, actualSha });
  execFileSync('git', ['diff', '--quiet', 'HEAD', '--'], { timeout: 10_000 });
  return sourceSha;
}

function stage(env) {
  const sourceSha = currentIdentity(env);
  const bundle = path.resolve('apps/desktop/src-tauri/target/release/bundle/portable');
  const zips = readdirSync(bundle).filter((name) => /^Tuari-portable(?:-new)?\.zip$/.test(name));
  assert.equal(zips.length, 1, 'require exactly one produced ZIP, never select newest');
  const zipSource = path.join(bundle, zips[0]);
  const portable = zipSource.slice(0, -4);
  const node = path.join(portable, 'bin/node.exe');
  const entry = path.join(portable, 'bin/api-runtime/dist/index.cjs');
  const nodeDigest = digestFile(node);
  const entryDigest = digestFile(entry);
  const nodeVersion = execFileSync(node, ['--version'], { encoding: 'utf8', timeout: 5_000, windowsHide: true }).trim();
  const output = path.resolve(env.TRIAL_OUTPUT_DIR);
  const temp = path.resolve(env.RUNNER_TEMP);
  assert.equal(path.dirname(output), temp, 'artifact directory must be a direct runner-temp child');
  assert.equal(path.basename(output), `tuari-pr-trial-${env.GITHUB_RUN_ID}-${env.GITHUB_RUN_ATTEMPT}`);
  mkdirSync(output); // Refuse overwrite/reuse; no recursive deletion.
  const name = `Tuari-PR693-${sourceSha}-UNVERIFIED.zip`;
  const zipDigest = digestFile(zipSource);
  copyFileSync(zipSource, path.join(output, name), constants.COPYFILE_EXCL);
  const manifest = createManifest({ sourceSha, workflowSha: env.TRIAL_WORKFLOW_SHA, eventMergeSha: env.TRIAL_EVENT_MERGE_SHA,
    runId: env.GITHUB_RUN_ID, runAttempt: env.GITHUB_RUN_ATTEMPT, repository: env.GITHUB_REPOSITORY,
    workflowDigest: digestFile('.github/workflows/portable-pr-trial.yml').sha256,
    zip: { name, ...zipDigest }, runtime: { nodeVersion, node: nodeDigest, apiEntry: entryDigest } });
  writeFileSync(path.join(output, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, { flag: 'wx' });
  verifyBundle(output, sourceSha);
  console.log(`UNVERIFIED portable build-only artifact verified for source ${sourceSha}; runtime smoke skipped: ${SMOKE_REASON}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === 'identity') console.log(`Exact PR source: ${currentIdentity(process.env)}`);
  else if (process.argv[2] === 'stage') stage(process.env);
  else throw new Error('Expected identity or stage');
}
