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
  assertLatestReleaseUnchanged,
  validateAlphaReleaseResponse,
  hasSuccessfulCurrentCiAcceptance,
  createAlphaTagAtSource,
  createDraftAlphaRelease,
  publishDraftAlphaRelease,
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

test('check acceptance gathers every API page before selecting the newest app check', async () => {
  const olderSuccess = { id: 4, name: 'CI acceptance', app: { id: 15368 }, status: 'completed', conclusion: 'success' };
  const firstPage = Array.from({ length: 100 }, (_, id) => ({ id: id + 1, name: 'other check', app: { id: 15368 } }));
  firstPage[0] = olderSuccess;
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    assert.ok(options.signal instanceof AbortSignal, 'GitHub fetch needs an abort signal');
    assert.equal(options.signal.aborted, false);
    const page = new URL(url).searchParams.get('page');
    return page === '1'
      ? { ok: true, status: 200, json: async () => ({ check_runs: firstPage }) }
      : { ok: true, status: 200, json: async () => ({ check_runs: [{ ...olderSuccess, id: 101, conclusion: 'failure' }] }) };
  };
  await assert.rejects(hasSuccessfulCurrentCiAcceptance({ sourceSha: sha, repository: 'owner/repo', token: 'test-token', fetchImpl }), /no successful newest/);
  assert.equal(calls.length, 3);
  assert.deepEqual(calls.map(({ url }) => new URL(url).searchParams.get('page')), ['1', '2', '1']);
});

test('a CI acceptance inserted between pages cannot leave an older success accepted', async () => {
  const olderSuccess = { id: 100, name: 'CI acceptance', app: { id: 15368 }, status: 'completed', conclusion: 'success' };
  const newerFailure = { id: 101, name: 'CI acceptance', app: { id: 15368 }, status: 'completed', conclusion: 'failure' };
  const initialPage = Array.from({ length: 100 }, (_, id) => ({ id: id + 1, name: 'other check', app: { id: 15368 } }));
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    assert.ok(options.signal instanceof AbortSignal);
    const page = Number(new URL(url).searchParams.get('page'));
    if (calls.length === 1) return { ok: true, status: 200, json: async () => ({ check_runs: initialPage }) };
    if (page === 1) return { ok: true, status: 200, json: async () => ({ check_runs: [newerFailure, ...initialPage.slice(0, 99)] }) };
    return { ok: true, status: 200, json: async () => ({ check_runs: [olderSuccess] }) };
  };
  await assert.rejects(hasSuccessfulCurrentCiAcceptance({ sourceSha: sha, repository: 'owner/repo', token: 'test-token', fetchImpl }), /no successful newest/);
  assert.deepEqual(calls.map(({ url }) => new URL(url).searchParams.get('page')), ['1', '2', '1', '1', '2', '1']);
});

test('repeated pagination drift fails closed after one bounded retry', async () => {
  let pageOneReads = 0;
  const fetchImpl = async (url, options) => {
    assert.ok(options.signal instanceof AbortSignal);
    const page = new URL(url).searchParams.get('page');
    if (page !== '1') return { ok: true, status: 200, json: async () => ({ check_runs: [] }) };
    pageOneReads += 1;
    return { ok: true, status: 200, json: async () => ({ check_runs: [
      { id: pageOneReads, name: 'CI acceptance', app: { id: 15368 }, status: 'completed', conclusion: 'success' },
      ...Array.from({ length: 99 }, (_, id) => ({ id: id + 10, name: 'other check', app: { id: 15368 } })),
    ] }) };
  };
  await assert.rejects(hasSuccessfulCurrentCiAcceptance({ sourceSha: sha, repository: 'owner/repo', token: 'test-token', fetchImpl }), /list changed during pagination/);
  assert.equal(pageOneReads, 4);
});

test('tag creation is one POST to a new ref and never updates a collision', async () => {
  const requests = [];
  const fetchImpl = async (url, options) => {
    requests.push({ url, options });
    assert.ok(options.signal instanceof AbortSignal);
    return { ok: true, status: 201, json: async () => ({ ref: 'refs/tags/v1.0.0-alpha.1', object: { type: 'commit', sha } }) };
  };
  await createAlphaTagAtSource({ version: '1.0.0-alpha.1', sourceSha: sha, repository: 'owner/repo', token: 'test-token', fetchImpl });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].options.method, 'POST');
  assert.deepEqual(JSON.parse(requests[0].options.body), { ref: 'refs/tags/v1.0.0-alpha.1', sha });
  await assert.rejects(createAlphaTagAtSource({ version: '1.0.0-alpha.1', sourceSha: sha, repository: 'owner/repo', token: 'test-token',
    fetchImpl: async () => ({ ok: false, status: 422 }) }), /never updated/);
});

test('draft release API response validates documented fields without make_latest', async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    assert.ok(options.signal instanceof AbortSignal);
    return { ok: true, status: 201, json: async () => ({ id: 80, tag_name: 'v1.0.0-alpha.1', draft: true,
      prerelease: true, target_commitish: sha }) };
  };
  await createDraftAlphaRelease({ version: '1.0.0-alpha.1', sourceSha: sha, title: 'Alpha', body: 'Trial',
    repository: 'owner/repo', token: 'test-token', fetchImpl });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].options.method, 'POST');
  assert.deepEqual(JSON.parse(calls[0].options.body), { tag_name: 'v1.0.0-alpha.1', target_commitish: sha,
    name: 'Alpha', body: 'Trial', draft: true, prerelease: true, make_latest: 'false' });
  assert.doesNotThrow(() => validateAlphaReleaseResponse({ tag_name: 'v1.0.0-alpha.1', draft: false,
    prerelease: true, target_commitish: sha }, { tag: 'v1.0.0-alpha.1', draft: false, sourceSha: sha }));
});

test('publish uses response fields and preserves the pre-publish latest release', async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    assert.ok(options.signal instanceof AbortSignal);
    if (options.method === 'PATCH') return { ok: true, status: 200, json: async () => ({ id: 80,
      tag_name: 'v1.0.0-alpha.1', draft: false, prerelease: true, target_commitish: sha }) };
    if (url.endsWith('/releases/latest')) return { ok: true, status: 200, json: async () => ({ tag_name: 'v0.9.0' }) };
    return { ok: true, status: 200, json: async () => ({ id: 80,
      tag_name: 'v1.0.0-alpha.1', draft: true, prerelease: true, target_commitish: sha }) };
  };
  await publishDraftAlphaRelease({ version: '1.0.0-alpha.1', sourceSha: sha, previousLatestTag: 'v0.9.0',
    repository: 'owner/repo', token: 'test-token', fetchImpl });
  assert.equal(calls.length, 3);
  assert.deepEqual(JSON.parse(calls[1].options.body), { draft: false, prerelease: true, make_latest: 'false' });
  assert.equal(calls[2].url.endsWith('/releases/latest'), true);
  assert.throws(() => assertLatestReleaseUnchanged('v0.9.0', 'v1.0.0'), /latest release changed/);
});

test('mocked publication sequence creates a new tag, draft, assets gate, then publishes', async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    assert.ok(options.signal instanceof AbortSignal);
    if (options.method === 'POST' && url.endsWith('/git/refs')) return { ok: true, status: 201,
      json: async () => ({ ref: 'refs/tags/v1.0.0-alpha.1', object: { type: 'commit', sha } }) };
    if (options.method === 'POST' && url.endsWith('/releases')) return { ok: true, status: 201,
      json: async () => ({ id: 80, tag_name: 'v1.0.0-alpha.1', draft: true, prerelease: true, target_commitish: sha }) };
    if (options.method === 'PATCH') return { ok: true, status: 200,
      json: async () => ({ id: 80, tag_name: 'v1.0.0-alpha.1', draft: false, prerelease: true, target_commitish: sha }) };
    if (url.endsWith('/releases/latest')) return { ok: true, status: 200, json: async () => ({ tag_name: 'v0.9.0' }) };
    return { ok: true, status: 200, json: async () => ({ id: 80, tag_name: 'v1.0.0-alpha.1', draft: true,
      prerelease: true, target_commitish: sha }) };
  };
  await createAlphaTagAtSource({ version: '1.0.0-alpha.1', sourceSha: sha, repository: 'owner/repo', token: 'test-token', fetchImpl });
  await createDraftAlphaRelease({ version: '1.0.0-alpha.1', sourceSha: sha, title: 'Alpha', body: 'Trial',
    repository: 'owner/repo', token: 'test-token', fetchImpl });
  await publishDraftAlphaRelease({ version: '1.0.0-alpha.1', sourceSha: sha, previousLatestTag: 'v0.9.0',
    repository: 'owner/repo', token: 'test-token', fetchImpl });
  assert.deepEqual(calls.map(({ options }) => options.method), ['POST', 'POST', 'GET', 'PATCH', 'GET']);
  assert.match(calls[0].url, /\/git\/refs$/);
  assert.match(calls[1].url, /\/releases$/);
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

test('release bundle validation rejects each artifact and run identity mismatch independently', () => {
  const version = '1.0.0-alpha.1';
  const sourceSha = sha;
  const workflowSha = 'b'.repeat(40);
  const runId = '77';
  const runAttempt = '1';
  const serverUrl = 'https://github.com';
  const repository = 'AmaraNecib/tuari_react_hono';
  const files = [
    { name: `tuari-${version}-setup.exe`, size: 12, sha256: createHash('sha256').update('installer-01').digest('hex') },
    { name: `tuari-${version}-portable.zip`, size: 10, sha256: createHash('sha256').update('portable-1').digest('hex') },
  ];
  const manifest = {
    format: 1, version, sourceSha, workflowSha, repository, runId, runAttempt,
    runUrl: `${serverUrl}/${repository}/actions/runs/${runId}/attempts/${runAttempt}`,
    files,
  };
  const artifacts = new Map([
    [files[0].name, Buffer.from('installer-01')],
    [files[1].name, Buffer.from('portable-1')],
  ]);
  const validate = (overrides = {}) => validateReleaseBundle({
    manifest: structuredClone(manifest), artifacts: new Map(artifacts), version, sourceSha, workflowSha,
    runId, runAttempt, serverUrl, repository, ...overrides,
  });

  assert.doesNotThrow(() => validate());

  const changedBytes = new Map(artifacts);
  changedBytes.set(files[0].name, Buffer.from('installer-02'));
  assert.throws(() => validate({ artifacts: changedBytes }), /SHA-256/);

  const wrongSize = structuredClone(manifest);
  wrongSize.files[0].size += 1;
  assert.throws(() => validate({ manifest: wrongSize }), /size/);

  const wrongHash = structuredClone(manifest);
  wrongHash.files[0].sha256 = '0'.repeat(64);
  assert.throws(() => validate({ manifest: wrongHash }), /SHA-256/);

  for (const [field, value] of [
    ['workflowSha', 'c'.repeat(40)], ['runId', '78'], ['runAttempt', '2'],
    ['repository', 'AmaraNecib/other-repo'],
    ['runUrl', `${serverUrl}/${repository}/actions/runs/78/attempts/1`],
  ]) {
    const wrongIdentity = structuredClone(manifest);
    wrongIdentity[field] = value;
    assert.throws(() => validate({ manifest: wrongIdentity }), /identity/, field);
  }
});

function assertAlphaControlRevisionGuards(workflow) {
  assert.match(workflow, /if \(\$env:ALPHA_REF -ne 'refs\/heads\/main'\)/);
  assert.match(workflow, /git -C workflow rev-parse HEAD/);
  assert.match(workflow, /\$controlSha -ne \$env:ALPHA_WORKFLOW_SHA/);
}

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
  assertAlphaControlRevisionGuards(workflow);
  assert.throws(() => assertAlphaControlRevisionGuards(workflow.replace(
    /if \(\$env:ALPHA_REF -ne 'refs\/heads\/main'\) \{ throw 'Dispatch this reviewed workflow from main only\.' \}/, '')));
  assert.throws(() => assertAlphaControlRevisionGuards(workflow.replace(/\$controlSha -ne \$env:ALPHA_WORKFLOW_SHA/, '')));
  assert.doesNotMatch(workflow, /gh release delete|git push|git tag -d|contents:\s*write[\s\S]*?build:/i);
  assert.match(workflow, /create-draft/);
  assert.match(workflow, /gh release upload \$tag \$installer \$portable \$manifest/);
  assert.match(workflow, /check-collision/);
  assert.ok(workflow.indexOf('check-collision') < workflow.indexOf('capture-latest'));
  assert.ok(workflow.indexOf('capture-latest') < workflow.indexOf('create-tag'));
  assert.ok(workflow.indexOf('create-tag') < workflow.indexOf('create-draft'));
  assert.ok(workflow.indexOf('create-draft') < workflow.indexOf('Upload exact assets to the draft'));
  assert.ok(workflow.indexOf('verify-tag') < workflow.indexOf('Publish validated draft'));
  assert.match(workflow, /publish-draft/);
  assert.match(workflow, /ALPHA_PREVIOUS_LATEST_TAG: \$\{\{ steps\.latest\.outputs\.tag \}\}/);
  assert.doesNotMatch(workflow, /published\.make_latest/);
  assert.match(workflow, /actions\/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02/);
  const publishStart = workflow.search(/^  publish:/m);
  assert.notEqual(publishStart, -1, 'publisher job must exist');
  const publishJob = workflow.slice(publishStart);
  const publishActionRefs = [...publishJob.matchAll(/^ {8}uses:\s+([^\s#]+)/gm)].map(([, ref]) => ref);
  assert.ok(publishActionRefs.length > 0, 'publisher must declare its actions');
  assert.ok(publishActionRefs.every((ref) => /@[0-9a-f]{40}$/.test(ref)),
    `every publisher action must use an immutable full commit SHA: ${publishActionRefs.join(', ')}`);
  assert.match(workflow, /retention-days:\s*7/);
  assert.ok(workflow.indexOf('Run installer smoke test') < workflow.indexOf('Upload verified release bundle'));
  assert.ok(workflow.indexOf('Upload verified release bundle') < workflow.indexOf('publish:'));
  assert.ok(workflow.indexOf('Check current CI acceptance') < workflow.indexOf('Build desktop app'));
  assert.ok(workflow.indexOf('Validate run identity and artifact hashes') < workflow.indexOf('Create draft Alpha prerelease'));
  const runBlocks = [...workflow.matchAll(/^        run: \|\r?\n((?:          .*\r?\n)*)/gm)].map((match) => match[1]);
  assert.ok(runBlocks.length > 0);
  assert.ok(runBlocks.every((block) => !block.includes('${{ inputs.')), 'dispatch inputs must reach shell steps through environment variables');
});
