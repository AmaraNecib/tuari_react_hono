import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import {
  validateDispatchInputs,
  validateSourceIdentity,
  hasCurrentCiAcceptance,
  assertNoReleaseCollision,
  validateReleaseBundle,
  stageArtifacts,
} from '../scripts/ci/alpha-artifacts.mjs';

const sha = 'a'.repeat(40);

test('dispatch inputs require an alpha SemVer and a full hexadecimal source SHA', () => {
  assert.deepEqual(validateDispatchInputs('1.0.0-alpha.1', sha), {
    version: '1.0.0-alpha.1', sourceSha: sha,
  });
  for (const [version, sourceSha] of [
    ['1.0.0', sha], ['1.0.0-alpha.1', 'a'.repeat(39)], ['1.0.0-alpha.1', 'g'.repeat(40)],
    ['1.0.0-alpha.1+unsafe', sha], ['v1.0.0-alpha.1', sha], ['1.0.0-alpha.', sha],
  ]) assert.throws(() => validateDispatchInputs(version, sourceSha));
});

test('source must equal the requested full SHA and be reachable from develop', () => {
  assert.doesNotThrow(() => validateSourceIdentity(sha, sha, true));
  assert.throws(() => validateSourceIdentity(sha, 'b'.repeat(40), true), /does not match/);
  assert.throws(() => validateSourceIdentity(sha, sha, false), /not reachable from develop/);
});

test('CI acceptance requires a completed success from GitHub Actions app 15368', () => {
  const check = { id: 20, name: 'CI acceptance', app: { id: 15368 }, status: 'completed', conclusion: 'success' };
  assert.equal(hasCurrentCiAcceptance([check]), true);
  assert.equal(hasCurrentCiAcceptance([{ ...check, app: { id: 1 } }]), false);
  assert.equal(hasCurrentCiAcceptance([{ ...check, conclusion: 'failure' }]), false);
  assert.equal(hasCurrentCiAcceptance([{ ...check, status: 'in_progress', conclusion: null }]), false);
  assert.equal(hasCurrentCiAcceptance([{ ...check, name: 'CI acceptance (develop)' }]), false);
  assert.equal(hasCurrentCiAcceptance([check, { ...check, id: 21, conclusion: 'failure' }]), false);
  assert.equal(hasCurrentCiAcceptance([check, { ...check, id: 22, status: 'in_progress', conclusion: null }]), false);
});

test('pre-existing tag or release is a hard collision, never a replacement', () => {
  assert.doesNotThrow(() => assertNoReleaseCollision({ tagExists: false, releaseExists: false }));
  assert.throws(() => assertNoReleaseCollision({ tagExists: true, releaseExists: false }), /refusing to replace/);
  assert.throws(() => assertNoReleaseCollision({ tagExists: false, releaseExists: true }), /refusing to replace/);
  assert.throws(() => assertNoReleaseCollision({ tagExists: true, releaseExists: true }), /refusing to replace/);
});

test('staging copies only the exact installer and portable ZIP and hashes manifest entries', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'tuari-alpha-test-'));
  const source = path.join(root, 'source');
  const output = path.join(root, 'stage');
  mkdirSync(path.join(source, 'nsis'), { recursive: true });
  mkdirSync(path.join(source, 'portable'), { recursive: true });
  writeFileSync(path.join(source, 'nsis', 'Tuari_1.0.0-alpha.1_x64-setup.exe'), 'installer-bytes');
  writeFileSync(path.join(source, 'portable', 'Tuari-portable.zip'), 'portable-bytes');
  writeFileSync(path.join(source, 'portable', 'unrelated.db'), 'must-not-stage');

  const manifest = stageArtifacts({ sourceRoot: source, outputDir: output, version: '1.0.0-alpha.1', sourceSha: sha, workflowSha: 'b'.repeat(40), runId: '77', runAttempt: '1', serverUrl: 'https://github.com', repository: 'AmaraNecib/tuari_react_hono' });
  assert.deepEqual(manifest.files.map(({ name }) => name), [
    'tuari-1.0.0-alpha.1-setup.exe', 'tuari-1.0.0-alpha.1-portable.zip',
  ]);
  for (const item of manifest.files) {
    const bytes = readFileSync(path.join(output, item.name));
    assert.equal(item.size, statSync(path.join(output, item.name)).size);
    assert.equal(item.sha256, createHash('sha256').update(bytes).digest('hex'));
  }
  assert.equal(manifest.sourceSha, sha);
  assert.equal(manifest.workflowSha, 'b'.repeat(40));
  assert.equal(manifest.runUrl, 'https://github.com/AmaraNecib/tuari_react_hono/actions/runs/77/attempts/1');
  const previousServerUrl = process.env.GITHUB_SERVER_URL;
  process.env.GITHUB_SERVER_URL = 'https://github.com';
  const artifacts = new Map(manifest.files.map(({ name }) => [name, readFileSync(path.join(output, name))]));
  assert.doesNotThrow(() => validateReleaseBundle({ manifest, artifacts, version: '1.0.0-alpha.1', sourceSha: sha,
    workflowSha: 'b'.repeat(40), runId: '77', runAttempt: '1', serverUrl: 'https://github.com', repository: 'AmaraNecib/tuari_react_hono' }));
  assert.throws(() => validateReleaseBundle({ manifest, artifacts, version: '1.0.0-alpha.1', sourceSha: 'c'.repeat(40),
    workflowSha: 'b'.repeat(40), runId: '77', runAttempt: '1', serverUrl: 'https://github.com', repository: 'AmaraNecib/tuari_react_hono' }), /identity/);
  artifacts.set('unexpected.db', Buffer.from('private data'));
  assert.throws(() => validateReleaseBundle({ manifest, artifacts, version: '1.0.0-alpha.1', sourceSha: sha,
    workflowSha: 'b'.repeat(40), runId: '77', runAttempt: '1', serverUrl: 'https://github.com', repository: 'AmaraNecib/tuari_react_hono' }), /whitelist/);
  if (previousServerUrl === undefined) delete process.env.GITHUB_SERVER_URL;
  else process.env.GITHUB_SERVER_URL = previousServerUrl;
  assert.equal(readFileSync(path.join(output, 'manifest.json'), 'utf8').includes('must-not-stage'), false);
});

test('Alpha release is dispatch-only, builds read-only, and publishes only verified artifacts', () => {
  const workflow = readFileSync(new URL('../.github/workflows/alpha.yml', import.meta.url), 'utf8');
  assert.match(workflow, /workflow_dispatch:/);
  assert.doesNotMatch(workflow, /^\s{2}(push|pull_request|schedule):/m);
  assert.match(workflow, /build:[\s\S]*?permissions:\s*contents:\s*read/);
  assert.match(workflow, /publish:[\s\S]*?needs: build[\s\S]*?permissions:\s*contents:\s*write/);
  assert.match(workflow, /actions:\s*read/);
  assert.match(workflow, /checks:\s*read/);
  assert.match(workflow, /path: workflow[\s\S]*path: source/);
  assert.match(workflow, /node workflow\/scripts\/ci\/alpha-artifacts\.mjs validate/);
  assert.match(workflow, /node \.\.\/workflow\/scripts\/ci\/alpha-artifacts\.mjs check-ci/);
  assert.match(workflow, /git merge-base --is-ancestor \$env:ALPHA_SOURCE_SHA origin\/develop/);
  assert.doesNotMatch(workflow, /gh release delete|git push|git tag -d|contents:\s*write[\s\S]*?build:/i);
  assert.match(workflow, /gh release create[\s\S]*?--draft --prerelease --latest=false/);
  assert.match(workflow, /--target \$env:ALPHA_SOURCE_SHA/);
  assert.match(workflow, /check-collision/);
  assert.match(workflow, /verify-tag/);
  assert.match(workflow, /make_latest=false/);
  assert.match(workflow, /actions\/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02/);
  assert.match(workflow, /retention-days:\s*7/);
  assert.ok(workflow.indexOf('Run installer smoke test') < workflow.indexOf('Upload verified release bundle'));
  assert.ok(workflow.indexOf('Upload verified release bundle') < workflow.indexOf('publish:'));
  assert.ok(workflow.indexOf('Check current CI acceptance') < workflow.indexOf('Build desktop app'));
  assert.ok(workflow.indexOf('Validate run identity and artifact hashes') < workflow.indexOf('Create draft Alpha prerelease'));
  const runBlocks = [...workflow.matchAll(/^        run: \|\r?\n((?:          .*\r?\n)*)/gm)].map((match) => match[1]);
  assert.ok(runBlocks.length > 0);
  assert.ok(runBlocks.every((block) => !block.includes('${{ inputs.')), 'dispatch inputs must reach shell steps through environment variables');
});
