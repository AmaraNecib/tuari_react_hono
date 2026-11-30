import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isPreviewTag } from '../scripts/is-preview-tag.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));

test('shared classifier covers preview spellings and never executes tag text', () => {
  for (const tag of ['v1.0.0-preview.1', 'v1.0.0-preview', 'v1.0.0-preview-rc.1', 'v1.0.0-Preview.1']) {
    assert.equal(isPreviewTag(tag), true);
  }
  for (const tag of ['v1.0.0', 'v1.0.0-beta.1', 'v1.0.0-$(throw)']) {
    assert.equal(isPreviewTag(tag), false);
  }
  const missing = spawnSync(process.execPath, ['scripts/is-preview-tag.mjs'], {
    cwd: root, encoding: 'utf8', env: { ...process.env, RELEASE_TAG: '', INPUT_TAG_REF: '' },
  });
  assert.notEqual(missing.status, 0);
});

function powerShellAvailability(probe, ci) {
  if (probe.error?.code === 'ENOENT' && !ci) return 'skip';
  assert.equal(probe.status, 0, `PowerShell is required in CI and must work when installed: ${probe.error?.message ?? probe.stderr}`);
  return 'run';
}

test('PowerShell absence skips only local checks and fails closed in CI', () => {
  const missing = { status: null, error: { code: 'ENOENT', message: 'pwsh not found' } };
  assert.equal(powerShellAvailability(missing, ''), 'skip');
  assert.throws(() => powerShellAvailability(missing, 'true'), /PowerShell is required in CI/);
  assert.throws(() => powerShellAvailability({ status: 1, stderr: 'broken pwsh' }, ''), /PowerShell is required/);
  assert.equal(powerShellAvailability({ status: 0 }, 'true'), 'run');
  assert.equal(powerShellAvailability({ status: 0 }, ''), 'run');
});

test('actual release classifier emits safe outputs for preview variants and PowerShell tag payload', async (t) => {
  const probe = spawnSync('pwsh', ['--version'], { encoding: 'utf8' });
  if (powerShellAvailability(probe, process.env.CI) === 'skip') {
    t.skip('pwsh is not installed locally; CI requires this runtime check');
    return;
  }
  const source = await readFile(path.join(root, '.github/workflows/release.yml'), 'utf8');
  const step = source.split('      - name: Determine release channel\n')[1]?.split(/\n      (?:- name:|#)/)[0];
  assert.ok(step);
  const body = step.split('        run: |\n')[1].replace(/^          /gm, '');
  const dir = await mkdtemp(path.join(tmpdir(), 'preview-security-'));
  const script = path.join(dir, 'classify.ps1');
  await writeFile(script, body);
  for (const [tag, channel, prerelease] of [
    ['v1.0.0-preview.1', 'preview', 'true'],
    ['v1.0.0-preview', 'preview', 'true'],
    ['v1.0.0-preview-rc.1', 'preview', 'true'],
    ['v1.0.0-Preview.1', 'preview', 'true'],
    ['v1.0.0', 'stable', 'false'],
    ['v1.0.0-$(throw)', 'stable', 'false'],
  ]) {
    const output = path.join(dir, `output-${channel}-${tag.includes('$') ? 'payload' : tag}.txt`);
    const result = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-File', script], {
      cwd: root, encoding: 'utf8', env: { ...process.env, RELEASE_TAG: tag, GITHUB_OUTPUT: output },
    });
    assert.equal(result.status, 0, result.stderr);
    const fields = Object.fromEntries((await readFile(output, 'utf8')).replace(/^\uFEFF/, '').trim().split(/\r?\n/).map((line) => line.split('=')));
    assert.equal(fields.version, tag.slice(1));
    assert.equal(fields.channel, channel);
    assert.equal(fields.prerelease, prerelease);
  }
});
