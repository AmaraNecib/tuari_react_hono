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

function readValidatedFile(file, maxBytes, onChunk, { openFile = openSync, readFile = readSync } = {}, allowEmpty = false) {
  const checked = lstatSync(file, { bigint: true });
  const regular = (info) => assert.ok(info.isFile() && !info.isSymbolicLink() && info.nlink === 1n
    && info.ino > 0n && (info.size > 0n || (allowEmpty && info.size === 0n)) && info.size <= BigInt(maxBytes), 'require bounded nonempty regular single-link file with stable identity');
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

export function createManifest({ sourceSha, workflowSha, eventMergeSha, runId, runAttempt, repository, zip, runtime, workflowDigest, buildTransforms = null }) {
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
  assert.ok(buildTransforms, 'validated build-transform receipt is mandatory');
  {
    assert.equal(buildTransforms.policy, 'exact-source-with-validated-format-transforms-v1');
    assert.equal(buildTransforms.sourceSha, sourceSha);
    assert.match(buildTransforms.inputSha256, digestPattern);
    assert.ok(Number.isInteger(buildTransforms.trackedFileCount) && buildTransforms.trackedFileCount > 0 && buildTransforms.trackedFileCount <= 10000);
    assert.ok(Array.isArray(buildTransforms.transforms) && buildTransforms.transforms.length <= 4);
    for (const item of buildTransforms.transforms) {
      assert.ok(GENERATED.includes(item.path));
      assert.ok(['tomllib-complete-semantic-equality-version-and-features', 'exact-build-sidecar-package-serialization', 'complete-canonical-json-equality'].includes(item.validation));
      for (const digest of [item.before, item.after]) { assert.match(digest.sha256, digestPattern); assert.ok(Number.isSafeInteger(digest.size) && digest.size >= 0); }
    }
    for (const digest of [buildTransforms.actualCargo, buildTransforms.actualRuntimeConfig]) { assert.match(digest.sha256, digestPattern); assert.ok(digest.size > 0); }
  }
  return {
    schemaVersion: 1, acceptance: ACCEPTANCE, signed: false, artifactKind: 'portable-zip-only',
    repository, pullRequest: 693, sourceSha, buildSourceSha: sourceSha,
    packagingProofSourceSha: sourceSha, workflowSha, eventMergeSha, workflowDigest,
    runId, runAttempt, runUrl: `https://github.com/${repository}/actions/runs/${runId}/attempts/${runAttempt}`,
    smokeOutcome: 'skipped', smokeReason: SMOKE_REASON,
    checks: { sqlcipherProof: 'exact-copied-runtime-package-proof-passed', zipShell: 'passed',
      nativeIsolation: 'not-evaluated-by-this-workflow', webView: 'not-evaluated', unsupportedVolume: 'UNSUPPORTED_VOLUME_UNPROVEN',
      mergeAcceptance: 'not-granted' },
    zip, runtime, buildTransforms,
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

const CARGO = 'apps/desktop/src-tauri/Cargo.toml';
const RUNTIME_CONFIG = 'apps/desktop/src-tauri/bin/api-runtime/package.json';
const GENERATED = [CARGO, RUNTIME_CONFIG, 'apps/desktop/src-tauri/gen/schemas/desktop-schema.json', 'apps/desktop/src-tauri/gen/schemas/windows-schema.json'];
function readText(file, limit = 4 * 1024 * 1024) {
  const chunks = [];
  readValidatedFile(file, limit, (chunk) => chunks.push(Buffer.from(chunk)), undefined, true);
  return Buffer.concat(chunks).toString('utf8');
}
function readBoundedJson(file, limit) { return JSON.parse(readText(file, limit)); }
function canonical(value, depth = 0) {
  assert.ok(depth <= 64, 'generated JSON nesting exceeds limit');
  if (Array.isArray(value)) return value.map((entry) => canonical(entry, depth + 1));
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key], depth + 1)]));
  return value;
}
function parseCargo(text) {
  // Existing Python >=3.11 stdlib only. No parser package install or hand-written
  // TOML token stripping. Missing tomllib is an explicit runner prerequisite.
  return JSON.parse(execFileSync('python', ['-c', 'import sys,json,tomllib; print(json.dumps(tomllib.loads(sys.stdin.read()),sort_keys=True))'],
    { input: text, encoding: 'utf8', timeout: 10_000, maxBuffer: 4 * 1024 * 1024 }));
}
function fingerprint(file) {
  const hash = createHash('sha256');
  const size = readValidatedFile(file, Number.MAX_SAFE_INTEGER, (chunk) => hash.update(chunk), undefined, true);
  return { sha256: hash.digest('hex'), size };
}
function trackedFiles() {
  return execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8', timeout: 10_000, maxBuffer: 4 * 1024 * 1024 }).split('\0').filter(Boolean).sort();
}
export function captureBuildInputs(files, sourceSha, root = process.cwd()) {
  assert.match(sourceSha, shaPattern);
  assert.ok(files.length <= 10000);
  return { sourceSha, files: files.map((file) => ({ path: file, ...fingerprint(path.join(root, file)) })),
    generatedBefore: Object.fromEntries(GENERATED.map((file) => [file, readText(path.join(root, file))])) };
}
export function validateBuildInputs(snapshot, files, sourceSha, root = process.cwd()) {
  assert.equal(snapshot.sourceSha, sourceSha);
  assert.deepEqual(files, snapshot.files.map((item) => item.path), 'tracked input names changed');
  const current = files.map((file) => ({ path: file, ...fingerprint(path.join(root, file)) }));
  const transforms = [];
  for (let index = 0; index < current.length; index++) {
    const after = current[index];
    const before = snapshot.files[index];
    if (after.sha256 === before.sha256 && after.size === before.size) continue;
    assert.ok(GENERATED.includes(after.path), `unauthorized tracked input changed: ${after.path.slice(0, 256)}`);
    const text = readText(path.join(root, after.path));
    const prior = snapshot.generatedBefore[after.path];
    let validation;
    if (after.path === CARGO) {
      const actual = parseCargo(text);
      assert.ok(JSON.stringify(canonical(actual)) === JSON.stringify(canonical(parseCargo(prior))), 'unexpected Cargo semantic change, including version/features');
      assert.equal(actual.package.version, readBoundedJson(path.join(root, 'apps/desktop/src-tauri/tauri.conf.json'), 128 * 1024).version);
      assert.deepEqual(actual.dependencies.tauri.features, []);
      assert.deepEqual(actual['build-dependencies']['tauri-build'].features, []);
      validation = 'tomllib-complete-semantic-equality-version-and-features';
    } else if (after.path === RUNTIME_CONFIG) {
      assert.equal(text, JSON.stringify({ name: 'tuari-api-runtime', private: true }, null, 2), 'unexpected generated runtime package content');
      validation = 'exact-build-sidecar-package-serialization';
    } else {
      assert.ok(JSON.stringify(canonical(JSON.parse(text))) === JSON.stringify(canonical(JSON.parse(prior))), 'unexpected generated schema semantic change');
      validation = 'complete-canonical-json-equality';
    }
    transforms.push({ path: after.path, before: { sha256: before.sha256, size: before.size }, after: { sha256: after.sha256, size: after.size }, validation });
  }
  const inputSha256 = createHash('sha256').update(JSON.stringify(snapshot.files)).digest('hex');
  return { policy: 'exact-source-with-validated-format-transforms-v1', sourceSha, inputSha256,
    trackedFileCount: files.length, transforms, actualCargo: fingerprint(path.join(root, CARGO)), actualRuntimeConfig: fingerprint(path.join(root, RUNTIME_CONFIG)) };
}

function currentIdentity(env, requireClean = true) {
  assert.equal(env.GITHUB_EVENT_NAME, 'pull_request');
  assert.equal(env.GITHUB_ACTIONS, 'true');
  assert.equal(env.RUNNER_OS, 'Windows');
  const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8'));
  const actualSha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', timeout: 10_000 }).trim();
  const sourceSha = validateIdentity({ event, repository: env.GITHUB_REPOSITORY, sourceSha: env.TRIAL_SOURCE_SHA, actualSha });
  execFileSync('git', ['diff', '--cached', '--quiet', 'HEAD', '--'], { timeout: 10_000 });
  if (requireClean) execFileSync('git', ['diff', '--quiet', 'HEAD', '--'], { timeout: 10_000 });
  return sourceSha;
}

function stage(env) {
  const sourceSha = currentIdentity(env, false);
  const snapshot = readBoundedJson(env.TRIAL_INPUT_RECEIPT, 4 * 1024 * 1024);
  assert.equal(snapshot.sourceSha, sourceSha);
  const buildTransforms = validateBuildInputs(snapshot, trackedFiles(), sourceSha);
  assert.ok(buildTransforms, 'validated build transform receipt required');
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
    zip: { name, ...zipDigest }, runtime: { nodeVersion, node: nodeDigest, apiEntry: entryDigest }, buildTransforms });
  writeFileSync(path.join(output, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, { flag: 'wx' });
  verifyBundle(output, sourceSha);
  console.log(`UNVERIFIED portable build-only artifact verified for source ${sourceSha}; runtime smoke skipped: ${SMOKE_REASON}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === 'identity') {
    const sourceSha = currentIdentity(process.env);
    parseCargo(readText(CARGO)); // Prove existing stdlib parser availability before any build.
    const snapshot = captureBuildInputs(trackedFiles(), sourceSha);
    writeFileSync(process.env.TRIAL_INPUT_RECEIPT, JSON.stringify(snapshot), { flag: 'wx' });
    console.log(`Exact clean PR source captured: ${sourceSha}; tracked inputs=${snapshot.files.length}`);
  }
  else if (process.argv[2] === 'stage') stage(process.env);
  else throw new Error('Expected identity or stage');
}
