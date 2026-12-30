import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FULL_SHA = /^[0-9a-f]{40}$/;
const ALPHA_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)-alpha\.(0|[1-9]\d*)(?:\.(0|[1-9]\d*|[0-9]*[A-Za-z-][0-9A-Za-z-]*))*$/;
const ACTIONS_APP_ID = 15368;
const CI_SNAPSHOT_ATTEMPTS = 2;
const CI_CHECKS_PAGE_LIMIT = 10;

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

export function validateAlphaReleaseResponse(release, { tag, draft, sourceSha }) {
  if (release?.tag_name !== tag || release?.draft !== draft || release?.prerelease !== true ||
      release?.target_commitish !== sourceSha) {
    throw new Error(`GitHub release response did not confirm tag ${tag}, draft=${draft}, prerelease=true, and target ${sourceSha}`);
  }
  return release;
}

export function assertLatestReleaseUnchanged(beforeTag, afterTag) {
  if (beforeTag !== afterTag) throw new Error(`latest release changed during Alpha publish (${beforeTag ?? 'none'} -> ${afterTag ?? 'none'})`);
}

async function githubApi(pathname, { repository, token, fetchImpl = fetch, method = 'GET', body } = {}) {
  if (!repository || !token) throw new Error('GitHub repository and token are required');
  return fetchImpl(`https://api.github.com/repos/${repository}/${pathname}`, {
    method,
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      'x-github-api-version': '2022-11-28',
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(5_000),
  });
}

function newestAcceptanceState(checkRuns) {
  const runs = checkRuns.filter((check) =>
    check?.name === 'CI acceptance' && check?.app?.id === ACTIONS_APP_ID && Number.isSafeInteger(check?.id));
  if (runs.length === 0) return null;
  const newest = runs.reduce((current, check) => check.id > current.id ? check : current);
  return { id: newest.id, status: newest.status, conclusion: newest.conclusion };
}

function sameAcceptanceState(left, right) {
  return left?.id === right?.id && left?.status === right?.status && left?.conclusion === right?.conclusion;
}

async function readCheckRunsPage({ sourceSha, page, repository, token, fetchImpl }) {
  const response = await githubApi(`commits/${sourceSha}/check-runs?per_page=100&page=${page}`, { repository, token, fetchImpl });
  if (!response.ok) throw new Error(`GitHub check-runs request failed with HTTP ${response.status}`);
  const payload = await response.json();
  if (!Array.isArray(payload?.check_runs)) throw new Error('GitHub check-runs response is malformed');
  return payload.check_runs;
}

export async function hasSuccessfulCurrentCiAcceptance({ sourceSha, repository, token, fetchImpl = fetch }) {
  for (let attempt = 1; attempt <= CI_SNAPSHOT_ATTEMPTS; attempt += 1) {
    const checkRuns = [];
    let initialFirstPageState;
    let complete = false;
    for (let page = 1; page <= CI_CHECKS_PAGE_LIMIT; page += 1) {
      const runs = await readCheckRunsPage({ sourceSha, page, repository, token, fetchImpl });
      if (page === 1) initialFirstPageState = newestAcceptanceState(runs);
      checkRuns.push(...runs);
      if (runs.length < 100) {
        complete = true;
        break;
      }
    }
    if (!complete) throw new Error('GitHub check-runs pagination exceeded the bounded page limit');

    const confirmedFirstPage = await readCheckRunsPage({ sourceSha, page: 1, repository, token, fetchImpl });
    const confirmedState = newestAcceptanceState(confirmedFirstPage);
    if (!sameAcceptanceState(initialFirstPageState, confirmedState)) {
      if (attempt < CI_SNAPSHOT_ATTEMPTS) continue;
      throw new Error('CI acceptance check-run list changed during pagination; refusing an unstable snapshot');
    }
    if (!hasCurrentCiAcceptance(checkRuns)) {
      throw new Error(`source SHA ${sourceSha} has no successful newest CI acceptance check from GitHub Actions app ${ACTIONS_APP_ID}`);
    }
    return true;
  }
  throw new Error('CI acceptance check-run snapshot could not be stabilized');
}

export async function createAlphaTagAtSource({ version, sourceSha, repository, token, fetchImpl = fetch }) {
  validateDispatchInputs(version, sourceSha);
  const tag = `v${version}`;
  const response = await githubApi('git/refs', { repository, token, fetchImpl, method: 'POST',
    body: { ref: `refs/tags/${tag}`, sha: sourceSha } });
  if (response.status !== 201) throw new Error(`Creating new Alpha tag returned HTTP ${response.status}; existing refs are never updated`);
  const ref = await response.json();
  if (ref?.ref !== `refs/tags/${tag}` || ref?.object?.type !== 'commit' || ref.object.sha !== sourceSha) {
    throw new Error(`GitHub did not confirm new tag ${tag} at source ${sourceSha}`);
  }
  return ref;
}

export async function createDraftAlphaRelease({ version, sourceSha, title, body, repository, token, fetchImpl = fetch }) {
  validateDispatchInputs(version, sourceSha);
  const tag = `v${version}`;
  const response = await githubApi('releases', { repository, token, fetchImpl, method: 'POST', body: {
    tag_name: tag,
    target_commitish: sourceSha,
    name: title,
    body,
    draft: true,
    prerelease: true,
    make_latest: 'false',
  } });
  if (response.status !== 201) throw new Error(`Creating Alpha draft release returned HTTP ${response.status}`);
  return validateAlphaReleaseResponse(await response.json(), { tag, draft: true, sourceSha });
}

export async function currentLatestReleaseTag({ repository, token, fetchImpl = fetch }) {
  const response = await githubApi('releases/latest', { repository, token, fetchImpl });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Reading latest release returned HTTP ${response.status}`);
  const release = await response.json();
  if (typeof release?.tag_name !== 'string' || !release.tag_name) throw new Error('latest release response has no tag_name');
  return release.tag_name;
}

export async function publishDraftAlphaRelease({ version, sourceSha, previousLatestTag, repository, token, fetchImpl = fetch }) {
  validateDispatchInputs(version, sourceSha);
  const tag = `v${version}`;
  const existingResponse = await githubApi(`releases/tags/${encodeURIComponent(tag)}`, { repository, token, fetchImpl });
  if (!existingResponse.ok) throw new Error(`Reading Alpha draft returned HTTP ${existingResponse.status}`);
  const existing = validateAlphaReleaseResponse(await existingResponse.json(), { tag, draft: true, sourceSha });
  if (!Number.isSafeInteger(existing.id)) throw new Error('Alpha draft response has no valid release id');
  const response = await githubApi(`releases/${existing.id}`, { repository, token, fetchImpl, method: 'PATCH',
    body: { draft: false, prerelease: true, make_latest: 'false' } });
  if (!response.ok) throw new Error(`Publishing Alpha draft returned HTTP ${response.status}`);
  const published = validateAlphaReleaseResponse(await response.json(), { tag, draft: false, sourceSha });
  const latestTag = await currentLatestReleaseTag({ repository, token, fetchImpl });
  assertLatestReleaseUnchanged(previousLatestTag || null, latestTag);
  return published;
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
  return githubApi(pathname, { token: process.env.GITHUB_TOKEN, repository: process.env.GITHUB_REPOSITORY });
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
  return hasSuccessfulCurrentCiAcceptance({ sourceSha, repository: process.env.GITHUB_REPOSITORY, token: process.env.GITHUB_TOKEN });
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
    process.stdout.write(`No tag or release exists for v${version}\n`);
  } else if (command === 'capture-latest') {
    const tag = await currentLatestReleaseTag({ repository: process.env.GITHUB_REPOSITORY, token: process.env.GITHUB_TOKEN });
    writeFileSync(process.env.GITHUB_OUTPUT, `tag=${tag ?? ''}\n`, { flag: 'a' });
    process.stdout.write(`Captured latest release tag: ${tag ?? 'none'}\n`);
  } else if (command === 'create-tag') {
    const { version, sourceSha } = validateDispatchInputs(process.env.ALPHA_VERSION, process.env.ALPHA_SOURCE_SHA);
    await createAlphaTagAtSource({ version, sourceSha, repository: process.env.GITHUB_REPOSITORY, token: process.env.GITHUB_TOKEN });
    process.stdout.write(`Created new tag v${version} at ${sourceSha}\n`);
  } else if (command === 'create-draft') {
    const { version, sourceSha } = validateDispatchInputs(process.env.ALPHA_VERSION, process.env.ALPHA_SOURCE_SHA);
    await createDraftAlphaRelease({ version, sourceSha, title: `Tuari ${version} (Alpha owner testing)`,
      body: process.env.ALPHA_RELEASE_NOTES, repository: process.env.GITHUB_REPOSITORY, token: process.env.GITHUB_TOKEN });
    process.stdout.write(`Created draft prerelease v${version} at ${sourceSha}\n`);
  } else if (command === 'publish-draft') {
    const { version, sourceSha } = validateDispatchInputs(process.env.ALPHA_VERSION, process.env.ALPHA_SOURCE_SHA);
    await publishDraftAlphaRelease({ version, sourceSha, previousLatestTag: process.env.ALPHA_PREVIOUS_LATEST_TAG,
      repository: process.env.GITHUB_REPOSITORY, token: process.env.GITHUB_TOKEN });
    process.stdout.write(`Published non-latest prerelease v${version}\n`);
  } else if (command === 'verify-tag') {
    const { version, sourceSha } = validateDispatchInputs(process.env.ALPHA_VERSION, process.env.ALPHA_SOURCE_SHA);
    await checkTagAtSource(version, sourceSha);
    process.stdout.write(`Tag v${version} points to ${sourceSha}\n`);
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
    process.stdout.write(`Verified release bundle for ${sourceSha}\n`);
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
    throw new Error('usage: alpha-artifacts.mjs <validate|check-ci|check-collision|capture-latest|create-tag|create-draft|publish-draft|verify-tag|verify-bundle|stage>');
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
