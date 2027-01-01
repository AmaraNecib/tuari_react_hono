import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, renameSync, symlinkSync, openSync, readSync, constants, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { summarizeRename } from '../scripts/ci/portable-rename-summary.mjs';
import { ACCEPTANCE, SMOKE_REASON, createManifest, digestFile, validateIdentity, verifyBundle, captureBuildInputs, validateBuildInputs, bindWorkflowAuthority, validateTrustedSetupNode } from '../scripts/ci/portable-pr-trial.mjs';

const trustedSetup = { sha256: 'd'.repeat(64), size: 123, version: 'v22.24.0', platform: 'win32', arch: 'x64' };
const sha = 'a'.repeat(40);
const other = 'b'.repeat(40);
const event = { pull_request: { number: 693, head: { sha, repo: { full_name: 'owner/repo' } } } };
const identity = { event, repository: 'owner/repo', sourceSha: sha, actualSha: sha };
const workflow = readFileSync(new URL('../.github/workflows/portable-pr-trial.yml', import.meta.url), 'utf8');

function manifest(zip) {
  return createManifest({ sourceSha: sha, workflowSha: other, eventMergeSha: 'c'.repeat(40),
    runId: '123', runAttempt: '2', repository: 'owner/repo', workflowDigest: 'f'.repeat(64), zip,
    buildTransforms: { policy: 'exact-source-with-validated-format-transforms-v1', sourceSha: sha, inputSha256: 'f'.repeat(64), trackedFileCount: 1, transforms: [], setupNode: trustedSetup, actualCargo: { sha256: 'a'.repeat(64), size: 1 }, actualRuntimeConfig: { sha256: 'b'.repeat(64), size: 1 } },
    runtime: { nodeVersion: 'v22.24.0', node: { sha256: 'd'.repeat(64), size: 123 }, apiEntry: { sha256: 'e'.repeat(64), size: 456 }, setupNode: trustedSetup } });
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
    ({ directory, metadata }) => writeFileSync(path.join(directory, 'manifest.json'), JSON.stringify({ ...metadata, buildTransforms: null })),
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

function buildFixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'tuari-build-inputs-'));
  const cargo = 'apps/desktop/src-tauri/Cargo.toml';
  const runtime = 'apps/desktop/src-tauri/bin/api-runtime/package.json';
  const desktop = 'apps/desktop/src-tauri/gen/schemas/desktop-schema.json';
  const windows = 'apps/desktop/src-tauri/gen/schemas/windows-schema.json';
  const contents = {
    [cargo]: '[package]\nname="app"\nversion="0.1.0"\n[dependencies]\ntauri={version="2.10.3",features=[]}\n[build-dependencies]\ntauri-build={version="2.5.6",features=[]}\n',
    [runtime]: '{"name":"tuari-api-runtime","private":true}\n',
    [desktop]: '{"title":"CapabilityFile","definitions":{"safe":true}}\n',
    [windows]: '{"title":"CapabilityFile","definitions":{"safe":true}}\n',
    'apps/desktop/src-tauri/tauri.conf.json': '{"version":"0.1.0"}',
    'src/immutable.ts': 'export const value = 1;',
    'empty-input': '',
  };
  for (const [name, text] of Object.entries(contents)) { const file = path.join(root, name); mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, text); }
  const files = Object.keys(contents).sort();
  const git = (args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', timeout: 10000 });
  git(['init', '-q']);
  git(['config', 'core.autocrlf', 'false']);
  git(['add', '--', ...files]);
  git(['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'owned fixture inputs']);
  const sourceSha = git(['rev-parse', 'HEAD']).trim();
  return { root, cargo, runtime, desktop, windows, files, contents, sourceSha, snapshot: captureBuildInputs(files, sourceSha, root) };
}

test('tracked input fingerprint permits only exact source-backed format transforms', () => {
  const f = buildFixture();
  writeFileSync(path.join(f.root, f.cargo), f.contents[f.cargo].replaceAll('=', ' = '));
  writeFileSync(path.join(f.root, f.runtime), JSON.stringify({ name: 'tuari-api-runtime', private: true }, null, 2));
  writeFileSync(path.join(f.root, f.desktop), JSON.stringify(JSON.parse(f.contents[f.desktop]), null, 2));
  const receipt = validateBuildInputs(f.snapshot, f.files, f.sourceSha, f.root);
  assert.equal(receipt.transforms.length, 3);
  assert.equal(receipt.trackedFileCount, f.files.length);
  assert.match(receipt.inputSha256, /^[0-9a-f]{64}$/);
});

test('source, Cargo features/version, unknown paths and generated semantic edits fail closed', () => {
  for (const change of [
    (f) => writeFileSync(path.join(f.root, 'src/immutable.ts'), 'unauthorized source'),
    (f) => writeFileSync(path.join(f.root, f.cargo), f.contents[f.cargo].replace('0.1.0', '9.9.9')),
    (f) => writeFileSync(path.join(f.root, f.cargo), f.contents[f.cargo].replace('features=[]', 'features=["devtools"]')),
    (f) => writeFileSync(path.join(f.root, f.runtime), '{"name":"untrusted-runtime","private":true}'),
    (f) => writeFileSync(path.join(f.root, f.desktop), '{"title":"CapabilityFile","definitions":{"safe":false}}'),
    (f) => f.files.push('unknown-generated.json'),
  ]) { const f = buildFixture(); change(f); assert.throws(() => validateBuildInputs(f.snapshot, f.files, f.sourceSha, f.root)); }
});

test('forged receipt cannot authorize rewritten source or generator originals', () => {
  for (const change of [
    (f) => ['src/immutable.ts', 'unauthorized source'],
    (f) => [f.cargo, f.contents[f.cargo].replace('0.1.0', '9.9.9')],
    (f) => [f.desktop, '{"title":"forged schema"}'],
  ]) {
    const f = buildFixture();
    const [file, content] = change(f);
    writeFileSync(path.join(f.root, file), content);
    const forged = structuredClone(f.snapshot);
    forged.files = forged.files.map((entry) => entry.path === file ? { ...entry, ...digestFile(path.join(f.root, file)) } : entry);
    forged.generatedBefore[file] = content;
    const receipt = path.join(f.root, 'forged-receipt.json');
    writeFileSync(receipt, JSON.stringify(forged));
    assert.throws(() => validateBuildInputs(JSON.parse(readFileSync(receipt, 'utf8')), f.files, f.sourceSha, f.root));
  }
});

test('committed baseline permits only strict text LF/CRLF equivalence', () => {
  const f = buildFixture();
  writeFileSync(path.join(f.root, f.cargo), f.contents[f.cargo].replaceAll('\n', '\r\n'));
  const result = validateBuildInputs(null, f.files, f.sourceSha, f.root);
  assert.equal(result.transforms.length, 0);
  writeFileSync(path.join(f.root, 'src/immutable.ts'), Buffer.from([0xff, 0x00, 0x61]));
  assert.throws(() => validateBuildInputs(f.snapshot, f.files, f.sourceSha, f.root));
});

test('immutable authority rejects forged environment and replaces mutable event input', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'tuari-authority-'));
  const fresh = path.join(directory, 'fresh-event.json');
  const forged = path.join(directory, 'build-mutated-event.json');
  writeFileSync(fresh, JSON.stringify(event), { flag: 'wx', mode: 0o400 });
  writeFileSync(forged, JSON.stringify({ pull_request: { number: 693, head: { sha: other, repo: { full_name: 'owner/repo' } } } }));
  const expected = { sourceSha: sha, workflowSha: other, eventMergeSha: 'c'.repeat(40), repository: 'owner/repo', headRepository: 'owner/repo', pullRequest: 693,
    runId: '123', runAttempt: '2', runnerTemp: directory, eventPath: fresh, setupNode: trustedSetup }
  for (const env of [{ TRIAL_SOURCE_SHA: other }, { GITHUB_RUN_ID: '999' }, { TRIAL_WORKFLOW_SHA: sha }, { TRIAL_OUTPUT_DIR: path.join(directory, 'forged') }]) {
    assert.throws(() => bindWorkflowAuthority(expected, env));
  }
  const bound = bindWorkflowAuthority(expected, { GITHUB_EVENT_PATH: forged });
  assert.equal(bound.GITHUB_EVENT_PATH, fresh);
  assert.equal(bound.GITHUB_RUN_ID, '123');
  assert.equal(validateIdentity({ event: JSON.parse(readFileSync(bound.GITHUB_EVENT_PATH)), repository: bound.GITHUB_REPOSITORY,
    sourceSha: bound.TRIAL_SOURCE_SHA, actualSha: sha }), sha);
});

test('trusted bootstrap embeds immutable contexts and creates fresh event before Git execution', () => {
  assert.equal([...workflow.matchAll(/sourceSha: '\$\{\{ github.event.pull_request.head.sha \}\}'/g)].length, 2);
  assert.equal([...workflow.matchAll(/repository: '\$\{\{ github.repository \}\}'/g)].length, 2);
  assert.doesNotMatch(workflow, /const sha = process.env.TRIAL_SOURCE_SHA|readFileSync\(process.env.GITHUB_EVENT_PATH/);
  assert.match(workflow, /Step environment disagrees with immutable context/);
  assert.match(workflow, /flag: 'wx', mode: 0o400/);
  assert.ok(workflow.indexOf('writeFileSync(expected.eventPath') < workflow.indexOf("'fsck'"));
  assert.match(workflow, /JSON.stringify\(expected\)/);
  assert.match(workflow, /env: \{ \.\.\.process.env, \.\.\.values, GITHUB_EVENT_PATH: expected.eventPath \}/);
});

test('only the exact trusted setup-node copy can transform the tracked binary', () => {
  const f = buildFixture();
  const file = 'apps/desktop/src-tauri/bin/node.exe';
  writeFileSync(path.join(f.root, file), Buffer.from([77, 90, 0, 1]));
  execFileSync('git', ['-C', f.root, 'add', '--', file]);
  execFileSync('git', ['-C', f.root, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'tracked runtime fixture']);
  f.sourceSha = execFileSync('git', ['-C', f.root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  f.files.push(file); f.files.sort();
  writeFileSync(path.join(f.root, file), Buffer.from([77, 90, 0, 2, 3]));
  const expected = { ...trustedSetup, ...digestFile(path.join(f.root, file)) };
  const result = validateBuildInputs(null, f.files, f.sourceSha, f.root, expected);
  assert.equal(result.transforms[0].validation, 'trackedbinary-copied-from-trusted-setup-node');
  assert.notEqual(result.transforms[0].before.sha256, result.transforms[0].after.sha256);
  assert.throws(() => validateBuildInputs(null, f.files, f.sourceSha, f.root, { ...expected, sha256: '0'.repeat(64) }));
  assert.throws(() => validateBuildInputs(null, f.files, f.sourceSha, f.root, { ...expected, size: expected.size + 1 }));
  writeFileSync(path.join(f.root, file), Buffer.from([77, 90, 0, 9]));
  assert.throws(() => validateBuildInputs(null, f.files, f.sourceSha, f.root, expected));
  assert.throws(() => validateTrustedSetupNode({ ...expected, version: 'v20.0.0' }));
});

test('trusted runtime outputs precede project code and constrain execution', () => {
  const capture = workflow.indexOf('id: trusted_node');
  assert.ok(capture > workflow.indexOf('uses: actions/setup-node@'));
  assert.ok(capture < workflow.indexOf('Verify exact source and artifact-only authority'));
  assert.ok(capture < workflow.indexOf('pnpm install --frozen-lockfile'));
  assert.equal([...workflow.matchAll(/sha256: '\$\{\{ steps.trusted_node.outputs.sha256 \}\}'/g)].length, 2);
  const helper = readFileSync(new URL('../scripts/ci/portable-pr-trial.mjs', import.meta.url), 'utf8');
  assert.ok(helper.indexOf('packaged Node must match trusted setup-node BEFORE execution') < helper.indexOf("execFileSync(node, ['--version']"));
});

test('rename failure upload is JSON-only and preserves failure and successful-package gates', () => {
  assert.match(workflow, /TUARI_PORTABLE_DIAGNOSTICS_DIR:.*tuari-rename-raw-/);
  assert.match(workflow, /if: failure\(\) && steps.portable_package.outcome == 'failure' && steps.rename_summary.outputs.available == 'true'/);
  assert.match(workflow, /Test-Path -LiteralPath \$env:RENAME_RAW_JSON -PathType Leaf/);
  const upload = workflow.slice(workflow.indexOf('- name: Upload sanitized rename JSON'), workflow.indexOf('- name: Check exact Portable ZIP'));
  assert.match(upload, /path:.*tuari-rename-summary-.*\.json/);
  assert.doesNotMatch(upload, /\.zip|\.etl|\*\*|include-hidden/);
  assert.doesNotMatch(workflow, /portable-packaging-capture|wpr\.exe|Start-Process.*wpr|continue-on-error/);
});

test('rename summary excludes raw paths, names, commands and error payloads', () => {
  const root = path.resolve(tmpdir(), 'owned-portable-build');
  const candidate = path.join(root, '.tmp-Tuari-portable');
  const destination = path.join(root, 'Tuari-portable');
  const resource = path.join(candidate, 'bin/node.exe');
  const value = summarizeRename({ event: 'portable-candidate-rename-failed', source: candidate, destination,
    nativeError: { code: 'EPERM', errno: -4048, message: 'secret-command-password' },
    beforeProof: { paths: [{ path: candidate, exists: true, kind: 'directory', attributes: 'Directory' }] },
    afterProofBeforeRename: { paths: [{ path: destination, exists: false }] },
    immediateFailureSnapshot: { paths: [{ path: candidate, exists: true }], restartManager: { status: 'queried', owners: [
      { pid: 123, resource, appName: 'private-app', processName: 'private-command', commandLine: 'secret-command-password' },
      { pid: 456, resource: path.join(tmpdir(), 'outside-owner-data') },
    ] } },
  }, root);
  const text = JSON.stringify(value);
  assert.doesNotMatch(text, /secret-command-password|private-app|private-command|outside-owner-data/);
  assert.ok(!text.includes(root));
  assert.deepEqual(value.fileOwners, [{ pid: 123, role: 'candidate-resource' }]);
  assert.equal(value.beforeRename.paths[0].exists, false);
  assert.match(value.directoryHandleCoverage, /not-covered/);
  assert.throws(() => summarizeRename({ event: 'portable-candidate-rename-failed', source: '/foreign', destination }, root));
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
  assert.equal(actions.length, 6);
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
  assert.ok(workflow.indexOf('execFileSync(process.execPath') < workflow.lastIndexOf('uses: actions/upload-artifact'));
  assert.match(workflow, /--no-replace-objects/);
  assert.match(workflow, /tuari-committed-stager-/);
  assert.match(workflow, /name: UNVERIFIED-Portable-PR693-/);
  assert.match(workflow, /if-no-files-found: error/);
  assert.match(workflow, /retention-days: 7/);
  const ci = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
  assert.match(ci, /name: CI acceptance/);
  assert.doesNotMatch(ci, /needs:.*build-only|portable-pr-trial/);
});
