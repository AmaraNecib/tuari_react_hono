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
  const trustedNode = validateTrustedSetupNode(runtime.setupNode);
  assert.equal(runtime.nodeVersion, trustedNode.version);
  assert.deepEqual(runtime.node, { sha256: trustedNode.sha256, size: trustedNode.size });
  assert.match(workflowDigest, digestPattern);
  assert.ok(buildTransforms, 'validated build-transform receipt is mandatory');
  {
    assert.equal(buildTransforms.policy, 'exact-source-with-validated-format-transforms-v1');
    assert.equal(buildTransforms.sourceSha, sourceSha);
    assert.match(buildTransforms.inputSha256, digestPattern);
    assert.ok(Number.isInteger(buildTransforms.trackedFileCount) && buildTransforms.trackedFileCount > 0 && buildTransforms.trackedFileCount <= 10000);
    assert.ok(Array.isArray(buildTransforms.transforms) && buildTransforms.transforms.length <= 5);
    for (const item of buildTransforms.transforms) {
      assert.ok(GENERATED.includes(item.path) || item.path === TRACKED_NODE);
      assert.ok(['tomllib-complete-semantic-equality-version-and-features', 'exact-build-sidecar-package-serialization', 'complete-canonical-json-equality', 'trackedbinary-copied-from-trusted-setup-node'].includes(item.validation));
      if (item.path === TRACKED_NODE) {
        assert.equal(item.validation, 'trackedbinary-copied-from-trusted-setup-node');
        assert.deepEqual(item.after, { sha256: trustedNode.sha256, size: trustedNode.size });
      } else assert.notEqual(item.validation, 'trackedbinary-copied-from-trusted-setup-node');
      for (const digest of [item.before, item.after]) { assert.match(digest.sha256, digestPattern); assert.ok(Number.isSafeInteger(digest.size) && digest.size >= 0); }
    }
    assert.deepEqual(validateTrustedSetupNode(buildTransforms.setupNode), trustedNode);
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
const TRACKED_NODE = 'apps/desktop/src-tauri/bin/node.exe';
const GENERATED = [CARGO, RUNTIME_CONFIG, 'apps/desktop/src-tauri/gen/schemas/desktop-schema.json', 'apps/desktop/src-tauri/gen/schemas/windows-schema.json'];
function readText(file, limit = 4 * 1024 * 1024) {
  const chunks = [];
  readValidatedFile(file, limit, (chunk) => chunks.push(Buffer.from(chunk)), undefined, true);
  const bytes = Buffer.concat(chunks);
  const text = bytes.toString('utf8');
  assert.ok(!bytes.includes(0) && Buffer.from(text, 'utf8').equals(bytes), 'require strict UTF8 text without NUL');
  return text;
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
function committedInputs(sourceSha, root) {
  assert.match(sourceSha, shaPattern);
  const git = (args, options = {}) => execFileSync('git', ['--no-replace-objects', '-C', root, ...args], { timeout: 20_000, maxBuffer: 512 * 1024 * 1024, ...options });
  const entries = git(['ls-tree', '-r', '-z', '--full-tree', sourceSha], { encoding: 'utf8' }).split('\0').filter(Boolean).map((entry) => {
    const match = /^(100644|100755) blob ([0-9a-f]{40})\t(.+)$/.exec(entry);
    assert.ok(match && !path.isAbsolute(match[3]) && !match[3].split('/').includes('..'), 'unsupported committed input');
    return { mode: match[1], blob: match[2], path: match[3] };
  }).sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  assert.ok(entries.length > 0 && entries.length <= 10000);
  const batch = git(['cat-file', '--batch'], { input: entries.map((entry) => entry.blob).join('\n') + '\n' });
  let offset = 0;
  const generatedBefore = {};
  const files = entries.map((entry) => {
    const end = batch.indexOf(10, offset);
    assert.ok(end >= offset);
    const header = batch.subarray(offset, end).toString('ascii').split(' ');
    assert.equal(header[0], entry.blob);
    assert.equal(header[1], 'blob');
    const size = Number(header[2]);
    assert.ok(Number.isSafeInteger(size) && size >= 0 && size <= 256 * 1024 * 1024);
    const bytes = batch.subarray(end + 1, end + 1 + size);
    assert.equal(bytes.length, size);
    assert.equal(createHash('sha1').update(`blob ${size}\0`).update(bytes).digest('hex'), entry.blob, 'committed blob identity mismatch');
    assert.equal(batch[end + 1 + size], 10);
    offset = end + size + 2;
    const text = bytes.toString('utf8');
    const isText = !bytes.includes(0) && Buffer.from(text, 'utf8').equals(bytes);
    if (GENERATED.includes(entry.path)) { assert.ok(isText && size <= 4 * 1024 * 1024); generatedBefore[entry.path] = text; }
    return { ...entry, sha256: createHash('sha256').update(bytes).digest('hex'), size,
      lfSha256: isText ? createHash('sha256').update(text.replace(/\r\n/g, '\n')).digest('hex') : null };
  });
  assert.equal(offset, batch.length);
  return { sourceSha, files, generatedBefore };
}
export function captureBuildInputs(files, sourceSha, root = process.cwd()) {
  const baseline = committedInputs(sourceSha, root);
  assert.deepEqual([...files].sort(), baseline.files.map((entry) => entry.path).sort());
  return baseline;
}
export function validateTrustedSetupNode(value) {
  assert.ok(value && typeof value === 'object');
  assert.match(value.sha256, digestPattern);
  assert.match(value.version, /^v22\.[0-9]+\.[0-9]+$/);
  assert.equal(value.platform, 'win32');
  assert.equal(value.arch, 'x64');
  assert.match(String(value.size), /^[1-9][0-9]*$/);
  const size = Number(value.size);
  assert.ok(Number.isSafeInteger(size) && size <= 256 * 1024 * 1024);
  return { sha256: value.sha256, size, version: value.version, platform: value.platform, arch: value.arch };
}
export function validateBuildInputs(_untrustedReceipt, files, sourceSha, root = process.cwd(), setupNode = null) {
  // Re-read committed objects at staging. A build-written receipt is never authority.
  const snapshot = committedInputs(sourceSha, root);
  assert.deepEqual([...files].sort(), snapshot.files.map((item) => item.path).sort(), 'tracked input names changed');
  files = snapshot.files.map((item) => item.path);
  const current = files.map((file) => ({ path: file, ...fingerprint(path.join(root, file)) }));
  const transforms = [];
  for (let index = 0; index < current.length; index++) {
    const after = current[index];
    const before = snapshot.files[index];
    if (after.sha256 === before.sha256 && after.size === before.size) continue;
    if (after.path === TRACKED_NODE) {
      const expected = validateTrustedSetupNode(setupNode);
      assert.equal(after.sha256, expected.sha256, 'tracked Node does not match trusted setup-node output');
      assert.equal(after.size, expected.size, 'tracked Node size mismatch');
      transforms.push({ path: after.path, before: { sha256: before.sha256, size: before.size }, after: { sha256: after.sha256, size: after.size }, validation: 'trackedbinary-copied-from-trusted-setup-node' });
      continue;
    }
    if (before.lfSha256 !== null) {
      const text = readText(path.join(root, after.path), 256 * 1024 * 1024);
      if (createHash('sha256').update(text.replace(/\r\n/g, '\n')).digest('hex') === before.lfSha256) continue;
    }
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
  if (files.includes(TRACKED_NODE)) {
    const expected = validateTrustedSetupNode(setupNode);
    assert.deepEqual(fingerprint(path.join(root, TRACKED_NODE)), { sha256: expected.sha256, size: expected.size }, 'tracked Node must match trusted runtime even when unchanged');
  }
  return { policy: 'exact-source-with-validated-format-transforms-v1', sourceSha, inputSha256, setupNode: setupNode === null ? null : validateTrustedSetupNode(setupNode),
    trackedFileCount: files.length, transforms, actualCargo: fingerprint(path.join(root, CARGO)), actualRuntimeConfig: fingerprint(path.join(root, RUNTIME_CONFIG)) };
}

export function bindWorkflowAuthority(expected, env) {
  assert.equal(expected.pullRequest, 693);
  for (const field of ['sourceSha', 'workflowSha', 'eventMergeSha']) assert.match(expected[field], shaPattern);
  assert.match(expected.repository, /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/);
  assert.equal(expected.headRepository, expected.repository);
  validateTrustedSetupNode(expected.setupNode);
  for (const field of ['runId', 'runAttempt']) assert.match(expected[field], /^[1-9][0-9]*$/);
  assert.ok(path.isAbsolute(expected.runnerTemp) && path.isAbsolute(expected.eventPath));
  const output = path.join(expected.runnerTemp, `tuari-pr-trial-${expected.runId}-${expected.runAttempt}`);
  const values = { TRIAL_SOURCE_SHA: expected.sourceSha, TRIAL_WORKFLOW_SHA: expected.workflowSha,
    TRIAL_EVENT_MERGE_SHA: expected.eventMergeSha, GITHUB_REPOSITORY: expected.repository,
    GITHUB_RUN_ID: expected.runId, GITHUB_RUN_ATTEMPT: expected.runAttempt, RUNNER_TEMP: expected.runnerTemp,
    TRIAL_OUTPUT_DIR: output };
  for (const [key, value] of Object.entries(values)) if (env[key] !== undefined) {
    const pathValue = key === 'RUNNER_TEMP' || key === 'TRIAL_OUTPUT_DIR';
    assert.equal(pathValue ? path.resolve(env[key]) : env[key], pathValue ? path.resolve(value) : value, `workflow authority mismatch: ${key}`);
  }
  return { ...env, ...values, GITHUB_EVENT_PATH: expected.eventPath, GITHUB_EVENT_NAME: 'pull_request',
    TRIAL_INPUT_RECEIPT: path.join(expected.runnerTemp, `tuari-pr-inputs-${expected.runId}-${expected.runAttempt}.json`) };
}

function currentIdentity(env, requireClean = true) {
  assert.equal(env.GITHUB_EVENT_NAME, 'pull_request');
  assert.equal(env.GITHUB_ACTIONS, 'true');
  assert.equal(env.RUNNER_OS, 'Windows');
  const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8'));
  const actualSha = execFileSync('git', ['--no-replace-objects', 'rev-parse', 'HEAD'], { encoding: 'utf8', timeout: 10_000 }).trim();
  const sourceSha = validateIdentity({ event, repository: env.GITHUB_REPOSITORY, sourceSha: env.TRIAL_SOURCE_SHA, actualSha });
  execFileSync('git', ['--no-replace-objects', 'diff', '--cached', '--quiet', 'HEAD', '--'], { timeout: 10_000 });
  if (requireClean) execFileSync('git', ['--no-replace-objects', 'diff', '--quiet', 'HEAD', '--'], { timeout: 10_000 });
  return sourceSha;
}

function stage(env, setupNode) {
  setupNode = validateTrustedSetupNode(setupNode);
  const sourceSha = currentIdentity(env, false);
  const buildTransforms = validateBuildInputs(null, trackedFiles(), sourceSha, process.cwd(), setupNode);
  assert.ok(buildTransforms, 'validated build transform receipt required');
  const bundle = path.resolve('apps/desktop/src-tauri/target/release/bundle/portable');
  const zips = readdirSync(bundle).filter((name) => /^Tuari-portable(?:-new)?\.zip$/.test(name));
  assert.equal(zips.length, 1, 'require exactly one produced ZIP, never select newest');
  const zipSource = path.join(bundle, zips[0]);
  const portable = zipSource.slice(0, -4);
  const node = path.join(portable, 'bin/node.exe');
  const entry = path.join(portable, 'bin/api-runtime/dist/index.cjs');
  const nodeDigest = digestFile(node);
  assert.deepEqual(nodeDigest, { sha256: setupNode.sha256, size: setupNode.size }, 'packaged Node must match trusted setup-node BEFORE execution');
  const entryDigest = digestFile(entry);
  const nodeVersion = execFileSync(node, ['--version'], { encoding: 'utf8', timeout: 5_000, windowsHide: true }).trim();
  assert.equal(nodeVersion, setupNode.version, 'trusted packaged Node version mismatch');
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
    zip: { name, ...zipDigest }, runtime: { nodeVersion, node: nodeDigest, apiEntry: entryDigest, setupNode }, buildTransforms });
  writeFileSync(path.join(output, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, { flag: 'wx' });
  verifyBundle(output, sourceSha);
  console.log(`UNVERIFIED portable build-only artifact verified for source ${sourceSha}; runtime smoke skipped: ${SMOKE_REASON}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const expected = JSON.parse(process.argv[3]);
  const env = bindWorkflowAuthority(expected, process.env);
  if (process.argv[2] === 'identity') {
    const sourceSha = currentIdentity(env);
    parseCargo(readText(CARGO)); // Prove existing stdlib parser availability before any build.
    const snapshot = captureBuildInputs(trackedFiles(), sourceSha);
    writeFileSync(env.TRIAL_INPUT_RECEIPT, JSON.stringify(snapshot), { flag: 'wx' });
    console.log(`Exact clean PR source captured: ${sourceSha}; tracked inputs=${snapshot.files.length}`);
  }
  else if (process.argv[2] === 'stage') stage(env, expected.setupNode);
  else throw new Error('Expected identity or stage');
}
