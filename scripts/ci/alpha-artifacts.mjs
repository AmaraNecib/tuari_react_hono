import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FULL_SHA = /^[0-9a-f]{40}$/;
const ALPHA_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)-alpha\.(0|[1-9]\d*)(?:\.(0|[1-9]\d*|[0-9]*[A-Za-z-][0-9A-Za-z-]*))*$/;
const ACTIONS_APP_ID = 15368;

export function validateDispatchInputs(version, sourceSha) {
  if (typeof version !== 'string' || !ALPHA_VERSION.test(version)) {
    throw new Error('version must be a valid alpha SemVer, such as 1.0.0-alpha.1');
  }
  if (typeof sourceSha !== 'string' || !FULL_SHA.test(sourceSha)) {
    throw new Error('source_sha must be a full 40-character hexadecimal commit SHA');
  }
  return { version, sourceSha: sourceSha.toLowerCase() };
}

export function validateSourceIdentity(requestedSha, checkedOutSha, reachableFromDevelop) {
  if (!FULL_SHA.test(requestedSha) || !FULL_SHA.test(checkedOutSha) || requestedSha.toLowerCase() !== checkedOutSha.toLowerCase()) {
    throw new Error(`checked-out source SHA does not match requested source SHA (${requestedSha} != ${checkedOutSha})`);
  }
  if (!reachableFromDevelop) throw new Error(`source SHA ${requestedSha} is not reachable from develop`);
}

export function hasCurrentCiAcceptance(checkRuns) {
  if (!Array.isArray(checkRuns)) return false;
  const acceptanceRuns = checkRuns.filter((check) =>
    check?.name === 'CI acceptance' && check?.app?.id === ACTIONS_APP_ID && Number.isSafeInteger(check?.id));
  if (acceptanceRuns.length === 0) return false;
  const latest = acceptanceRuns.reduce((newest, check) => check.id > newest.id ? check : newest);
  return latest.status === 'completed' && latest.conclusion === 'success';
}

export function createArtifactManifest({ files, version, sourceSha, workflowSha, runId, runAttempt, serverUrl, repository }) {
  validateDispatchInputs(version, sourceSha);
  if (!FULL_SHA.test(workflowSha)) throw new Error('manifest requires a full workflow SHA');
  const expectedNames = [`tuari-${version}-setup.exe`, `tuari-${version}-portable.zip`];
  if (!Array.isArray(files) || files.length !== expectedNames.length || files.some((file, index) =>
    file?.name !== expectedNames[index] || !Number.isSafeInteger(file.size) || file.size <= 0 || !/^[0-9a-f]{64}$/.test(file.sha256))) {
    throw new Error('manifest requires the exact installer and portable ZIP with valid sizes and SHA-256 hashes');
  }
  return {
    format: 1,
    version,
    purpose: 'owner testing only; unsigned installer; trial encryption and licensed UI limits apply; not production acceptance or confidential',
    sourceSha: sourceSha.toLowerCase(),
    workflowSha: workflowSha.toLowerCase(),
    repository,
    runId: String(runId),
    runAttempt: String(runAttempt),
    runUrl: `${serverUrl}/${repository}/actions/runs/${runId}/attempts/${runAttempt}`,
    files: files.map(({ name, size, sha256 }) => ({ name, size, sha256 })),
  };
}

export function assertNoReleaseCollision({ tagExists, releaseExists }) {
  if (tagExists || releaseExists) throw new Error('Alpha version collision: the tag or release already exists; refusing to replace it');
}

export function validateReleaseBundle({ manifest, artifacts, version, sourceSha, workflowSha, runId, runAttempt, serverUrl, repository }) {
  validateDispatchInputs(version, sourceSha);
  if (manifest?.format !== 1 || manifest.version !== version || manifest.sourceSha !== sourceSha ||
      manifest.workflowSha !== workflowSha || manifest.repository !== repository ||
      manifest.runId !== String(runId) || manifest.runAttempt !== String(runAttempt) ||
      manifest.runUrl !== `${serverUrl}/${repository}/actions/runs/${runId}/attempts/${runAttempt}`) {
    throw new Error('artifact manifest identity does not match this workflow run and requested source');
  }
  const expected = [`tuari-${version}-setup.exe`, `tuari-${version}-portable.zip`];
  if (!Array.isArray(manifest.files) || manifest.files.length !== expected.length || expected.some((name, index) => {
    const entry = manifest.files[index];
    const bytes = artifacts.get(name);
    return entry?.name !== name || !bytes || entry.size !== bytes.byteLength ||
      entry.sha256 !== createHash('sha256').update(bytes).digest('hex');
  }) || artifacts.size !== expected.length) {
    throw new Error('artifact whitelist, size, or SHA-256 validation failed');
  }
}

export function stageArtifacts({ sourceRoot, outputDir, version, sourceSha, workflowSha, runId, runAttempt, serverUrl, repository }) {
  const nsisDir = path.join(sourceRoot, 'nsis');
  const portableDir = path.join(sourceRoot, 'portable');
  const installerPattern = new RegExp(`^Tuari_${version.replaceAll('.', '\\.').replaceAll('-', '\\-')}_x64-setup\\.exe$`);
  const installer = readdirSync(nsisDir).find((name) => installerPattern.test(name));
  const portable = 'Tuari-portable.zip';
  for (const [name, dir] of [[installer, nsisDir], [portable, portableDir]]) {
    if (!name || !statSync(path.join(dir, name), { throwIfNoEntry: false })?.isFile()) {
      throw new Error(`required build artifact is missing: ${name ?? 'versioned NSIS installer'}`);
    }
  }
  validateDispatchInputs(version, sourceSha);
  mkdirSync(outputDir);
  const stagedNames = [`tuari-${version}-setup.exe`, `tuari-${version}-portable.zip`];
  const sourcePaths = [path.join(nsisDir, installer), path.join(portableDir, portable)];
  const files = sourcePaths.map((source, index) => {
    const target = path.join(outputDir, stagedNames[index]);
    copyFileSync(source, target);
    const bytes = readFileSync(target);
    return { name: stagedNames[index], size: bytes.byteLength, sha256: createHash('sha256').update(bytes).digest('hex') };
  });
  const manifest = createArtifactManifest({ files, version, sourceSha, workflowSha, runId, runAttempt, serverUrl, repository });
  writeFileSync(path.join(outputDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, { flag: 'wx' });
  return manifest;
}

async function githubGet(pathname) {
  const token = process.env.GITHUB_TOKEN;
  const repository = process.env.GITHUB_REPOSITORY;
  if (!token || !repository) throw new Error('read-only GitHub token and repository identity are required');
  return fetch(`https://api.github.com/repos/${repository}/${pathname}`, { headers: {
    accept: 'application/vnd.github+json',
    authorization: `Bearer ${token}`,
    'x-github-api-version': '2022-11-28',
  } });
}

async function checkReleaseCollision(version) {
  const tag = `v${version}`;
  const [tagResponse, releaseResponse] = await Promise.all([
    githubGet(`git/ref/tags/${encodeURIComponent(tag)}`),
    githubGet(`releases/tags/${encodeURIComponent(tag)}`),
  ]);
  for (const response of [tagResponse, releaseResponse]) {
    if (response.status !== 404 && !response.ok) throw new Error(`Alpha collision preflight failed with HTTP ${response.status}`);
  }
  assertNoReleaseCollision({ tagExists: tagResponse.ok, releaseExists: releaseResponse.ok });
}

async function checkTagAtSource(version, sourceSha) {
  const response = await githubGet(`git/ref/tags/${encodeURIComponent(`v${version}`)}`);
  if (!response.ok) throw new Error(`new Alpha tag is missing (HTTP ${response.status})`);
  const ref = await response.json();
  let target = ref.object;
  if (target?.type === 'tag') {
    const tagResponse = await githubGet(`git/tags/${target.sha}`);
    if (!tagResponse.ok) throw new Error(`annotated Alpha tag target could not be read (HTTP ${tagResponse.status})`);
    target = (await tagResponse.json()).object;
  }
  if (target?.type !== 'commit' || target.sha !== sourceSha) {
    throw new Error(`created Alpha tag does not point to requested source ${sourceSha}`);
  }
}

async function checkCiAcceptance(sourceSha) {
  const token = process.env.GITHUB_TOKEN;
  const repository = process.env.GITHUB_REPOSITORY;
  if (!token || !repository) throw new Error('read-only GitHub token and repository identity are required');
  let page = 1;
  while (true) {
    const url = `https://api.github.com/repos/${repository}/commits/${sourceSha}/check-runs?per_page=100&page=${page}`;
    const response = await fetch(url, { headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${token}`,
      'x-github-api-version': '2022-11-28',
    } });
    if (!response.ok) throw new Error(`GitHub check-runs request failed with HTTP ${response.status}`);
    const payload = await response.json();
    if (hasCurrentCiAcceptance(payload.check_runs)) return;
    if (!Array.isArray(payload.check_runs) || payload.check_runs.length < 100) break;
    page += 1;
  }
  throw new Error(`source SHA ${sourceSha} has no successful completed CI acceptance check from GitHub Actions app ${ACTIONS_APP_ID}`);
}

async function main() {
  const command = process.argv[2];
  if (command === 'validate') {
    const result = validateDispatchInputs(process.env.ALPHA_VERSION, process.env.ALPHA_SOURCE_SHA);
    process.stdout.write(`version=${result.version}\nsource_sha=${result.sourceSha}\n`);
  } else if (command === 'check-ci') {
    const { sourceSha } = validateDispatchInputs(process.env.ALPHA_VERSION, process.env.ALPHA_SOURCE_SHA);
    await checkCiAcceptance(sourceSha);
    process.stdout.write(`CI acceptance succeeded for ${sourceSha}\n`);
  } else if (command === 'check-collision') {
    const { version } = validateDispatchInputs(process.env.ALPHA_VERSION, process.env.ALPHA_SOURCE_SHA);
    await checkReleaseCollision(version);
    process.stdout.write(`No tag or release exists for v${version}\\n`);
  } else if (command === 'verify-tag') {
    const { version, sourceSha } = validateDispatchInputs(process.env.ALPHA_VERSION, process.env.ALPHA_SOURCE_SHA);
    await checkTagAtSource(version, sourceSha);
    process.stdout.write(`Tag v${version} points to ${sourceSha}\\n`);
  } else if (command === 'verify-bundle') {
    const { version, sourceSha } = validateDispatchInputs(process.env.ALPHA_VERSION, process.env.ALPHA_SOURCE_SHA);
    const outputDir = process.env.ALPHA_OUTPUT_DIR;
    const entries = readdirSync(outputDir);
    const expectedEntries = ['manifest.json', `tuari-${version}-portable.zip`, `tuari-${version}-setup.exe`].sort();
    if (entries.sort().join(',') !== expectedEntries.join(',')) throw new Error('downloaded release bundle contains missing or unexpected files');
    const artifacts = new Map(entries.filter((name) => name !== 'manifest.json').map((name) => [name, readFileSync(path.join(outputDir, name))]));
    const manifest = JSON.parse(readFileSync(path.join(outputDir, 'manifest.json'), 'utf8'));
    validateReleaseBundle({ manifest, artifacts, version, sourceSha, workflowSha: process.env.ALPHA_WORKFLOW_SHA,
      runId: process.env.ALPHA_RUN_ID, runAttempt: process.env.ALPHA_RUN_ATTEMPT,
      serverUrl: process.env.GITHUB_SERVER_URL, repository: process.env.GITHUB_REPOSITORY });
    process.stdout.write(`Verified release bundle for ${sourceSha}\\n`);
  } else if (command === 'stage') {
    const result = stageArtifacts({
      sourceRoot: process.env.ALPHA_BUNDLE_ROOT,
      outputDir: process.env.ALPHA_OUTPUT_DIR,
      version: process.env.ALPHA_VERSION,
      sourceSha: process.env.ALPHA_SOURCE_SHA,
      workflowSha: process.env.ALPHA_WORKFLOW_SHA,
      runId: process.env.GITHUB_RUN_ID,
      runAttempt: process.env.GITHUB_RUN_ATTEMPT,
      serverUrl: process.env.GITHUB_SERVER_URL,
      repository: process.env.GITHUB_REPOSITORY,
    });
    process.stdout.write(`Staged ${result.files.length} owner-test artifacts for ${result.sourceSha}\n`);
  } else {
    throw new Error('usage: alpha-artifacts.mjs <validate|check-ci|check-collision|verify-tag|verify-bundle|stage>');
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
