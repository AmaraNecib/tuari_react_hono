import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.dirname(fileURLToPath(new URL('../package.json', import.meta.url)));

async function readRepoFile(relativePath) {
  return readFile(path.join(rootDir, relativePath), 'utf8');
}

test('delivery plan documents phase workflow expectations', async () => {
  const plan = await readRepoFile('plans/tuari-multi-agent-delivery-plan.md');

  assert.match(plan, /## Branch Naming Rules/);
  assert.match(plan, /agent\/phaseN-short-description/);
  assert.match(plan, /integration\/phaseN-short-description/);
  assert.match(plan, /Phase 0/);
  assert.match(plan, /Phase 1/);
  assert.match(plan, /automated validation/i);
});

test('branch verification checklist captures required review prompts', async () => {
  const checklist = await readRepoFile('plans/templates/branch-verification-checklist.md');

  assert.match(checklist, /## Branch Context/);
  assert.match(checklist, /## Verification Checklist/);
  assert.match(checklist, /Branch naming matches the documented phase convention/);
  assert.match(checklist, /At least one automated validation command exists/);
  assert.match(checklist, /## Validation Log/);
});

test('branch workflow doc and PR templates stay aligned', async () => {
  const packageJson = JSON.parse(await readRepoFile('package.json'));
  const readme = await readRepoFile('README.md');
  const workflowDoc = await readRepoFile('docs/branch-workflow.md');
  const agentTemplate = await readRepoFile('.github/PULL_REQUEST_TEMPLATE/agent-branch.md');
  const integrationTemplate = await readRepoFile('.github/PULL_REQUEST_TEMPLATE/integration-branch.md');

  assert.equal(packageJson.scripts['check:workflow-assets'], 'node --test ./tests/workflow-assets.test.mjs ./tests/nightly-tag-build-identity.test.mjs ./tests/preview-tag-security.test.mjs');
  assert.match(packageJson.scripts.lint, /check:workflow-assets/);
  assert.match(readme, /docs\/branch-workflow\.md/);
  assert.match(readme, /plans\/tuari-multi-agent-delivery-plan\.md/);
  assert.match(workflowDoc, /Phase 1 establishes reusable workflow assets/);
  assert.match(workflowDoc, /pull request should state the gap explicitly/i);

  for (const template of [agentTemplate, integrationTemplate]) {
    assert.match(template, /## Summary/);
    assert.match(template, /## Validation/);
    assert.match(template, /## Review Notes/);
    assert.match(template, /pnpm check:workflow-assets/);
  }
});

test('CI/CD workflow files exist and have correct triggers', async () => {
  const release = await readRepoFile('.github/workflows/release.yml');
  const nightly = await readRepoFile('.github/workflows/nightly.yml');
  const beta = await readRepoFile('.github/workflows/beta.yml');
  const metadata = await readRepoFile('.github/workflows/release-metadata.yml');
  const ci = await readRepoFile('.github/workflows/ci.yml');
  const e2eJob = ci.split(/^  test-e2e:\s*$/m)[1]?.split(/^  [\w-]+:\s*$/m)[0];

  assert.ok(e2eJob, 'CI must define the test-e2e job');
  assert.match(
    e2eJob,
    /^    runs-on: ubuntu-24\.04\s*$/m,
    'Playwright 1.58.2 requires the supported Ubuntu 24.04 runner',
  );

  // Release: tag push trigger
  assert.match(release, /on:/);
  assert.match(release, /tags:[\s\S]*?'v\*\.\*\.\*'/);
  assert.match(release, /windows-latest/);
  assert.match(release, /environment:.*preview.*stable/);
  assert.match(release, /prerelease:.*steps\.channel\.outputs\.prerelease/);
  assert.match(release, /make_latest: \$\{\{ steps\.channel\.outputs\.prerelease == 'true' && 'false' \|\| 'true' \}\}/);
  assert.match(release, /channel = \$channel/);
  assert.match(release, /Set Tauri app version/);
  assert.match(release, /RELEASE_VERSION: \$\{\{ steps\.channel\.outputs\.version \}\}/);
  assert.match(release, /softprops\/action-gh-release/);
  assert.match(release, /sign-update\.mjs/);
  assert.match(release, /verify-release-assets\.mjs/);
  assert.match(release, /Swatinem\/rust-cache/);
  assert.match(release, /cache: pnpm/);
  assert.match(release, /Rust Core boundaries/);
  assert.match(metadata, /v\*-preview\*/);
  assert.match(metadata, /channel=preview/);

  // Nightly: schedule + workflow_dispatch
  assert.match(nightly, /schedule:/);
  assert.match(nightly, /cron:.*0 0/);
  assert.match(nightly, /workflow_dispatch/);
  assert.match(nightly, /environment: nightly/);
  assert.match(nightly, /sign-update\.mjs/);
  assert.match(nightly, /verify-release-assets\.mjs/);
  assert.match(nightly, /Rust Core boundaries/);

  // Beta: manual dispatch with version input
  assert.match(beta, /workflow_dispatch/);
  assert.match(beta, /version/);
  assert.match(beta, /environment: beta/);
  assert.match(beta, /sign-update\.mjs/);
  assert.match(beta, /verify-release-assets\.mjs/);
  assert.match(beta, /Rust Core boundaries/);
});

test('metadata workflow routes preview, stable and beta tags to the expected channel and URL', async () => {
  const source = await readRepoFile('.github/workflows/release-metadata.yml');
  // Execute the actual workflow shell blocks rather than duplicating their classifier.
  const blocks = [...source.matchAll(/^        run: \|\n((?:          .*\n|\n)+)/gm)]
    .map((match) => match[1].replace(/^          /gm, '').replaceAll('${{ github.event_name }}', 'push'));
  assert.ok(blocks.length >= 2, 'workflow must contain channel and parameter blocks');
  for (const [tag, channel, asset] of [
    ['v1.0.0-preview.1', 'preview', 'tuari-1.0.0-preview.1-preview.update'],
    ['v1.0.0-preview', 'preview', 'tuari-1.0.0-preview-preview.update'],
    ['v1.0.0-preview-rc.1', 'preview', 'tuari-1.0.0-preview-rc.1-preview.update'],
    ['v1.0.0-Preview.1', 'preview', 'tuari-1.0.0-Preview.1-preview.update'],
    ['v1.0.0', 'stable', 'update-1.0.0.update'],
    ['v1.0.0-beta.1', 'beta', 'update-1.0.0-beta.1.update'],
  ]) {
    const dir = await mkdtemp(path.join(tmpdir(), 'tag-routing-'));
    const output = path.join(dir, 'channel.txt').replaceAll('\\', '/');
    const env = { ...process.env, GITHUB_OUTPUT: output, INPUT_TAG_REF: `refs/tags/${tag}` };
    const classify = spawnSync('bash', ['-e', '-c', blocks[0]], { env, encoding: 'utf8', cwd: rootDir });
    assert.equal(classify.status, 0, classify.stderr);
    const classified = Object.fromEntries((await readFile(output, 'utf8')).trim().split('\n').map((line) => line.split('=')));
    assert.equal(classified.channel, channel);
    const paramsOutput = path.join(dir, 'params.txt').replaceAll('\\', '/');
    const params = spawnSync('bash', ['-e', '-c', blocks[1]], {
      cwd: rootDir,
      env: { ...env, GITHUB_OUTPUT: paramsOutput, NEEDS_CHANNEL: classified.channel,
        NEEDS_MIN_VERSION: classified.min_version, TAG_REF: `refs/tags/${tag}`, TAG_NAME: tag,
        REPO: 'AmaraNecib/tuari_react_hono' },
      encoding: 'utf8',
    });
    assert.equal(params.status, 0, params.stderr);
    const values = Object.fromEntries((await readFile(paramsOutput, 'utf8')).trim().split('\n').map((line) => line.split('=')));
    assert.equal(values.channel, channel);
    assert.equal(values.version, tag.slice(1));
    assert.equal(values.update_url, `https://github.com/AmaraNecib/tuari_react_hono/releases/download/${tag}/${asset}`);
  }
});

test('release shell blocks never interpolate tag-derived strings as source code', async () => {
  const source = await readRepoFile('.github/workflows/release.yml');
  const blocks = [...source.matchAll(/^        run: (?:\|\n((?:          .*\n|\n)+)|([^\n]+))/gm)];
  assert.ok(blocks.length > 0);
  const unsafeRefExpression = /\$\{\{[^}\n]*(?:github\.(?:event\.)?ref(?:_name)?\b|outputs\.version|outputs\.channel)[^}\n]*\}\}/;
  for (const context of ['github.ref', 'github.ref_name', 'github.event.ref', 'steps.channel.outputs.version', 'steps.channel.outputs.channel']) {
    assert.match('$version = "${{ ' + context + ' }}"', unsafeRefExpression);
  }
  for (const block of blocks) {
    assert.doesNotMatch(block[1] ?? block[2], unsafeRefExpression);
  }
  assert.match(source, /contains\(github\.ref_name, '-preview'\)/);
  assert.match(source, /node scripts\/is-preview-tag\.mjs/);
  assert.match(await readRepoFile('.github/workflows/release-metadata.yml'), /node scripts\/is-preview-tag\.mjs/);
});

test('publish workflows run the installer smoke test after packaging and before the upload', async () => {
  const channels = [
    { name: 'beta.yml', channel: 'beta', uploadMarker: 'gh release create' },
    { name: 'release.yml', channel: 'stable', uploadMarker: 'softprops/action-gh-release' },
    { name: 'nightly.yml', channel: 'nightly', uploadMarker: 'gh release create' },
  ];

  for (const { name, channel, uploadMarker } of channels) {
    const source = await readRepoFile(path.join('.github/workflows', name));
    const lines = source.split('\n');

    // Find a real step by name. A commented-out step does not match, because the
    // regex requires the line to START with `- name:` (a `# - name:` line is a
    // comment, not a step) — plain text search would happily match the smoke
    // command inside a comment.
    const stepStart = (needle) =>
      lines.findIndex((line) => /^\s*- name:/.test(line) && line.includes(needle));
    const stepAt = (index) => {
      const indent = lines[index].match(/^\s*/)[0];
      let end = lines.length;
      for (let i = index + 1; i < lines.length; i += 1) {
        if (lines[i].startsWith(`${indent}- name:`)) {
          end = i;
          break;
        }
      }
      return lines.slice(index, end).join('\n');
    };
    const stepContaining = (needle) =>
      lines.findIndex((line, index) =>
        /^\s*- name:/.test(line) && stepAt(index).includes(needle),
      );

    const smokeStep = stepStart('Run installer smoke test');
    assert.ok(smokeStep !== -1, `${name} must have a 'Run installer smoke test' step`);
    const smokeBlock = stepAt(smokeStep);

    // The gate must run the built artifact. An index of -1 means the workflow
    // does not run it at all.
    assert.ok(
      smokeBlock.includes('scripts/smoke/installer-smoke.mjs'),
      `${name} must run scripts/smoke/installer-smoke.mjs`,
    );

    // A disabled step is not a gate: `if: false` (or a false expression) would
    // keep the command in the file while skipping it at run time.
    assert.doesNotMatch(
      smokeBlock,
      /^\s*if:\s*(false|\$\{\{\s*false\s*\}\})\s*$/m,
      `${name} must not disable the installer smoke test step`,
    );

    // It must run after packaging (no rebuild) and before the release upload,
    // or a non-starting installer can still be published.
    const packageStep = channel === 'nightly'
      ? stepStart('Create portable package')
      : stepContaining('portable:only');
    assert.ok(packageStep !== -1, `${name} should build the portable package`);
    const packageCommand = channel === 'nightly'
      ? await readRepoFile('scripts/packaging/portable-packaging-capture.ps1')
      : stepAt(packageStep);
    assert.match(packageCommand, /portable:only/, `${name} must invoke the real portable package command`);
    assert.ok(
      packageStep < smokeStep,
      `${name} must run the installer smoke test after packaging`,
    );

    const uploadStep = stepContaining(uploadMarker);
    assert.ok(uploadStep !== -1, `${name} should upload a release`);
    assert.ok(
      smokeStep < uploadStep,
      `${name} must run the installer smoke test before the release upload`,
    );

    // It must point at the staged artifact the release uploads, not at a
    // rebuild in the bundle directory. These arguments are asserted INSIDE the
    // smoke step: searching the whole file would pass if the smoke command lost
    // its arguments while the same filenames appeared elsewhere in the workflow.
    const stagedChannel = channel === 'stable' ? '\\$channel' : channel;
    assert.match(
      smokeBlock,
      new RegExp(`tuari-\\$version-${stagedChannel}-portable\\.zip`),
      `${name} must point the installer smoke test at the staged portable zip`,
    );
    assert.match(
      smokeBlock,
      /--installer/,
      `${name} must pass the staged NSIS installer to the smoke test`,
    );
  }
});

test('Nightly checks the produced portable ZIP through Windows Shell before signing or publication', async () => {
  const nightly = await readRepoFile('.github/workflows/nightly.yml');
  const lines = nightly.split('\n');
  const stepIndex = lines.findIndex((line) => /^\s*- name:/.test(line) && line.includes('Check portable ZIP in Windows Shell'));
  assert.ok(stepIndex >= 0, 'nightly must run the Windows Shell archive check');
  const indent = lines[stepIndex].match(/^\s*/)[0];
  const next = lines.findIndex((line, index) => index > stepIndex && line.startsWith(`${indent}- name:`));
  const step = lines.slice(stepIndex, next === -1 ? lines.length : next).join('\n');
  const packageIndex = lines.findIndex((line) => /^\s*- name:/.test(line) && line.includes('Create portable package'));
  const signingIndex = lines.findIndex((line) => /^\s*- name:/.test(line) && line.includes('Generate or resolve signing keys'));
  assert.ok(packageIndex < stepIndex && stepIndex < signingIndex, 'Shell check must inspect the produced ZIP before signing');
  assert.match(step, /scripts\/smoke\/check-portable-zip-shell\.ps1/);
  assert.match(step, /Tuari-portable\*\.zip/);
  assert.match(step, /Sort-Object LastWriteTimeUtc -Descending/);
  assert.doesNotMatch(step, /\$LASTEXITCODE/);
  assert.match(step, /\$ErrorActionPreference = 'Stop'/);
  assert.match(step, /id: portable/);
  assert.match(step, /path=\$\(\$portableZip\.FullName\).*GITHUB_OUTPUT/);
  const manifest = nightly.split('      - name: Compute checksum and create update manifest')[1].split('      # ── Smoke test')[0];
  assert.match(manifest, /\$portableZipPath = "\$\{\{ steps\.portable\.outputs\.path \}\}"/);
  assert.match(manifest, /Get-FileHash -Path \$portableZipPath/);
  assert.match(manifest, /Copy-Item -LiteralPath \$portableZipPath/);
  assert.doesNotMatch(manifest, /\$portableZip\s*=\s*Get-ChildItem/);
});

test('Nightly captures only scoped portable rename diagnostics after package failure', async () => {
  const nightly = await readRepoFile('.github/workflows/nightly.yml');
  const lines = nightly.split('\n');
  const stepStart = (needle) => lines.findIndex((line) => /^\s*- name:/.test(line) && line.includes(needle));
  const stepAt = (index) => {
    const indent = lines[index].match(/^\s*/)[0];
    const next = lines.findIndex((line, lineIndex) => lineIndex > index && line.startsWith(`${indent}- name:`));
    return lines.slice(index, next === -1 ? lines.length : next).join('\n');
  };
  const packageIndex = stepStart('Create portable package');
  const uploadIndex = stepStart('Upload portable rename diagnostics');
  const shellCheckIndex = stepStart('Check portable ZIP in Windows Shell');
  assert.ok(packageIndex >= 0 && uploadIndex > packageIndex && shellCheckIndex > uploadIndex);

  const packageStep = stepAt(packageIndex);
  assert.match(packageStep, /portable-packaging-capture\.ps1/);
  assert.match(packageStep, /exit \$LASTEXITCODE/);
  const upload = stepAt(uploadIndex);
  assert.match(upload, /failure\(\) && steps\.portable_package\.outcome == 'failure'/);
  assert.match(upload, /actions\/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02/);
  assert.match(upload, /retention-days: 3/);
  assert.match(upload, /portable-rename-failure\.json/);
  assert.match(upload, /portable-rename\.etl/);
  assert.doesNotMatch(upload, /Tuari-portable\.zip|api-runtime|signing-key|APP_DB_PATH/);
  assert.match(nightly, /- name: Check portable ZIP in Windows Shell/);
  assert.match(nightly, /- name: Run installer smoke test/);
});

test('Nightly preserves only failed portable verifier evidence without weakening release gates', async () => {
  const nightly = await readRepoFile('.github/workflows/nightly.yml');
  const lines = nightly.split('\n');
  const stepStart = (needle) => lines.findIndex((line) => /^\s*- name:/.test(line) && line.includes(needle));
  const stepAt = (index) => {
    const indent = lines[index].match(/^\s*/)[0];
    const next = lines.findIndex((line, lineIndex) => lineIndex > index && line.startsWith(`${indent}- name:`));
    return lines.slice(index, next === -1 ? lines.length : next).join('\n');
  };
  const verifierIndex = stepStart('Smoke test nightly artifacts');
  const captureIndex = stepStart('Capture failed portable verifier evidence');
  const uploadIndex = stepStart('Upload failed portable verifier evidence');
  const installerIndex = stepStart('Run installer smoke test');
  const releaseUploadIndex = stepStart('Upload to nightly release');
  assert.ok(verifierIndex >= 0 && captureIndex > verifierIndex);
  assert.ok(uploadIndex > captureIndex && installerIndex > uploadIndex);
  assert.ok(releaseUploadIndex > installerIndex);

  const verifier = stepAt(verifierIndex);
  assert.match(verifier, /id: verify/);
  assert.match(verifier, /--diagnostics-dir/);
  const capture = stepAt(captureIndex);
  assert.match(capture, /if: failure\(\) && steps\.verify\.outcome == 'failure'/);
  assert.match(capture, /bundle\/portable/);
  assert.match(capture, /\*-portable\.zip/);
  assert.match(capture, /nightly-verifier-diagnostics/);
  assert.match(capture, /GITHUB_SHA/);
  assert.match(capture, /Get-FileHash/);
  assert.doesNotMatch(capture, /signing-key\.pem|verification-key\.pem|Get-ChildItem\s+-Path\s+\$env:RUNNER_TEMP/);

  const upload = stepAt(uploadIndex);
  assert.match(upload, /if: failure\(\) && steps\.verify\.outcome == 'failure'/);
  assert.match(upload, /actions\/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02/);
  assert.match(upload, /retention-days: 3/);
  assert.match(upload, /if-no-files-found: error/);
});

test('the gated release workflow owns publication', async () => {
  // A tag push runs release.yml (with the smoke gate) and release-metadata.yml
  // at the same time. If metadata publishes the release, a tag can go public
  // while the gate is still running — or after it failed, because the gate only
  // stops the binary upload. Publication therefore belongs to the gated
  // workflow, and metadata must never un-draft a release.
  const release = await readRepoFile('.github/workflows/release.yml');
  const metadata = await readRepoFile('.github/workflows/release-metadata.yml');

  const lines = release.split("\n");
  const smoke = lines.findIndex((l) => /^\s*- name:/.test(l) && l.includes('Run installer smoke test'));
  const publish = lines.findIndex((l) => /^\s*- name:/.test(l) && l.includes('Publish release'));
  assert.ok(smoke !== -1, 'release.yml must run the installer smoke test');
  assert.ok(publish !== -1, 'release.yml must publish the release');
  assert.ok(smoke < publish, 'release.yml must publish only after the smoke gate');
  assert.match(
    lines.slice(publish, publish + 24).join("\n"),
    /--draft=false/,
    'release.yml must un-draft the release after the gate passes',
  );

  assert.doesNotMatch(
    metadata,
    /--draft=false/,
    'release-metadata.yml must not publish the release: release.yml owns publication after the smoke gate',
  );
});

test('workflow files do not embed a column-0 PowerShell here-string terminator', async () => {
  const workflowDir = path.join(rootDir, '.github/workflows');
  const entries = await readdir(workflowDir);
  const workflows = entries.filter((name) => name.endsWith('.yml'));

  assert.ok(workflows.length > 0, 'expected workflow files to exist');

  for (const name of workflows) {
    const source = await readRepoFile(path.join('.github/workflows', name));
    // A `'@` at column 0 ends a YAML block scalar early and makes the whole
    // workflow unparseable. This is the regression that broke beta, release,
    // and nightly before they could parse at all.
    assert.doesNotMatch(source, /^'@/m, `${name} has a column-0 here-string terminator`);
  }
});

test('release workflows join the generated key output before splitting', async () => {
  for (const name of ['beta.yml', 'release.yml', 'nightly.yml']) {
    const source = await readRepoFile(path.join('.github/workflows', name));

    // Node prints each PEM on its own line and PowerShell captures that as a
    // string array, so the output must be joined before `-split`. Without the
    // join, $parts[0] holds only the first PEM line and signing uses a
    // truncated private key.
    assert.match(
      source,
      /\$result = \(node -e \$nodeScript\) -join "`n"/,
      `${name} must join the key output before splitting it`,
    );
    assert.doesNotMatch(
      source,
      /\$result = node -e \$nodeScript\n\s*\$parts =/,
      `${name} must not split the unjoined key output`,
    );
    assert.match(source, /\$parts\[0\] \| Out-File -FilePath \(Join-Path \$env:RUNNER_TEMP "signing-key\.pem"\)/);
    assert.match(source, /\$parts\[1\] \| Out-File -FilePath \(Join-Path \$env:RUNNER_TEMP "verification-key\.pem"\)/);
  }
});

test('release guard aborts when the main fetch fails', async () => {
  const release = await readRepoFile('.github/workflows/release.yml');

  // A failed fetch must abort before merge-base reads FETCH_HEAD. Otherwise a
  // stale FETCH_HEAD left by checkout can satisfy the ancestry check and let
  // an off-main tag through.
  const fetchIndex = release.indexOf('git fetch --no-tags');
  const mergeBaseIndex = release.indexOf('git merge-base --is-ancestor HEAD FETCH_HEAD');

  assert.ok(fetchIndex !== -1, 'release.yml should fetch main');
  assert.ok(mergeBaseIndex !== -1, 'release.yml should check ancestry against FETCH_HEAD');
  assert.ok(fetchIndex < mergeBaseIndex, 'the fetch must run before merge-base');

  const between = release.slice(fetchIndex, mergeBaseIndex);
  assert.match(between, /if \(\$LASTEXITCODE -ne 0\)/, 'the fetch must be followed by an exit-code check');
  assert.match(between, /exit 1/, 'a failed fetch must abort the job');
});
