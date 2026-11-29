import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const root = fileURLToPath(new URL('../', import.meta.url));
const read = (file) => readFileSync(path.join(root, file), 'utf8');
function parseBuildDecisions(workspace) {
  const section = workspace.match(/^allowBuilds:\r?\n([\s\S]*?)(?=^[^\s#]|$(?![\s\S]))/m)?.[1];
  assert.ok(section, 'allowBuilds policy must exist');
  const decisions = [];
  for (const line of section.split(/\r?\n/)) {
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    const match = line.match(/^  (?:'([^']+)'|"([^"]+)"|([^:\s]+)): (true|false)$/);
    assert.ok(match, `unrecognized or annotated allowBuilds entry: ${line}`);
    decisions.push([match[1] ?? match[2] ?? match[3], match[4]]);
  }
  assert.equal(new Set(decisions.map(([name]) => name)).size, decisions.length, 'duplicate allowBuilds keys are forbidden');
  return decisions;
}

test('pnpm 12 pin inherits through setup actions without widening build approvals', () => {
  const manifest = JSON.parse(read('package.json'));
  const workspace = read('pnpm-workspace.yaml');
  assert.equal(manifest.packageManager, 'pnpm@12.23.0');
  const decisions = parseBuildDecisions(workspace);
  assert.deepEqual(decisions.filter(([, value]) => value === 'true').map(([name]) => name).sort(), ['better-sqlite3', 'prisma']);
  assert.deepEqual(decisions.filter(([, value]) => value === 'false').map(([name]) => name).sort(), [
    '@swc/core', 'agent-browser', 'esbuild@0.18.20', 'esbuild@0.25.12', 'esbuild@0.27.3', 'msw', 'puppeteer',
  ]);
  assert.throws(() => parseBuildDecisions(workspace.replace(
    /^  better-sqlite3: true$/m,
    '  better-sqlite3: true\n  esbuild: true # additional approval',
  )), /unrecognized or annotated allowBuilds entry/);
  assert.throws(() => parseBuildDecisions(workspace.replace(
    /^  prisma: true$/m,
    '  prisma: true\n  prisma: false',
  )), /duplicate allowBuilds keys/);
  assert.doesNotMatch(workspace, /^onlyBuiltDependencies:/m);
  assert.doesNotMatch(workspace, /better-sqlite3-multiple-ciphers/);

  const workflows = ['ci.yml', 'beta.yml', 'nightly.yml', 'release.yml'];
  for (const file of workflows) {
    const content = read(`.github/workflows/${file}`);
    assert.match(content, /uses: pnpm\/action-setup@v4/);
    assert.doesNotMatch(content, /uses: pnpm\/action-setup@v4\s*\n\s+with:/);
    assert.match(content, /install --frozen-lockfile/);
  }
  assert.match(read('.github/workflows/ci.yml'), /node-version: ['\"]?22/);
});

test('review reports are ignored and not tracked without deleting local history', () => {
  const tracked = execFileSync('git', ['ls-files', '.scratch/reviews'], { cwd: root, encoding: 'utf8' });
  assert.equal(tracked.trim(), '');
  const ignored = execFileSync('git', ['check-ignore', '.scratch/reviews/policy/example.md'], { cwd: root, encoding: 'utf8' });
  assert.equal(ignored.trim(), '.scratch/reviews/policy/example.md');
  assert.doesNotMatch(read('AGENTS.md'), /keep committed while the PR is open/);
});

test('active lifecycle instructions require affected proof, not automatic full-suite hooks', () => {
  const workflow = read('docs/engineering-workflow.md');
  assert.match(workflow, /Activation is pending/);
  assert.match(workflow, /Background verification and records/);
  assert.match(workflow, /elapsed duration/);
  assert.match(workflow, /one\s+fresh combined-delta review/);
  assert.match(workflow, /three distinct initial sessions/);
  for (const file of ['.husky/pre-push', '.agents/skills/implement/SKILL.md']) {
    assert.doesNotMatch(read(file), /pnpm test:api|pnpm test:web|full test suite once/);
  }
  for (const skill of ['feature-implement', 'guard']) {
    const content = read(`.agents/skills/${skill}/SKILL.md`);
    assert.match(content, /committed/);
    assert.match(content, /bounded|correction/i);
    assert.match(content, /ignored/);
    assert.doesNotMatch(content, /Greptile is not part of the gate|Greptile replaced/);
  }
  assert.match(read('docs/ci-final-activation.md'), /15368/);
  assert.match(read('docs/ci-final-activation.md'), /strict\/up-to-date/);
});

test('routine review routing stays narrow and requires reviewed instruction alignment', () => {
  const workflow = read('docs/engineering-workflow.md');
  assert.match(workflow, /### Narrow routine review/);
  assert.match(workflow, /source-backed factual corrections/);
  assert.match(workflow, /reversible visual-only changes/);
  assert.match(workflow, /Activation requires a separate explicit owner adoption decision after governance\s+review/);
  assert.match(workflow, /Approval to prepare and review the proposal does not satisfy that gate/);
  assert.match(workflow, /merge the reviewed repository instructions, then\s+apply the matching reviewed higher-priority instruction alignment/);
  assert.match(workflow, /policy change\s+itself uses that deeper route/);
  assert.match(workflow, /direct current-source proof/);
  assert.match(workflow, /actual rendering evidence and\s+relevant interaction tests establish unchanged behavior and domain contracts/);
  for (const risk of ['money', 'stock', 'debt-direction', 'auth/session/secrets', 'security', 'crypto',
    'recovery', 'schema', 'dependency', 'CI/release/merge-policy', 'unresolved integration risks']) {
    assert.ok(workflow.includes(risk), `Excluded risk must remain discoverable: ${risk}`);
  }
  assert.match(workflow, /higher-priority instruction alignment/);
  assert.match(workflow, /all other reviewable work/);
  assert.match(workflow, /proof\s+adequacy/);
  assert.match(workflow, /consequential miss,\s+misclassification or evidence failure/);
  assert.match(workflow, /not evidence of equal defect-detection sensitivity/);
  for (const file of ['AGENTS.md', '.agents/skills/feature-implement/SKILL.md', '.agents/skills/guard/SKILL.md']) {
    const content = read(file);
    assert.match(content, /routine.review/i);
    assert.match(content, /docs\/engineering-workflow\.md|engineering workflow/);
    assert.doesNotMatch(content, /only for eligible trial tasks|trial is reviewed and higher-priority/);
  }
});

test('always-running lint gates include the copied encrypted runtime after installation', () => {
  const lint = read('.github/workflows/ci.yml').split('\n  lint:')[1].split('\n  typecheck:')[0];
  assert.match(lint, /pnpm install --frozen-lockfile[\s\S]*run: node --test apps\/desktop\/scripts\/runtime-staging\.test\.mjs tests\/sidecar-encryption\.test\.mjs/);
  assert.doesNotMatch(lint, /continue-on-error: true|\n    if:/);
  assert.match(read('tests/sidecar-encryption.test.mjs'), /assert\.ok\(!process\.env\.CI/);
});

test('Greptile is the scored gate without an extra local confidence step', () => {
  assert.match(read('docs/engineering-workflow.md'), /Greptile is the scored review gate/);
  assert.match(read('docs/engineering-workflow.md'), /No local score or separate confidence/);
});

test('wisdom is indexed by topics and every category link resolves', () => {
  const base = path.join(root, '.agents/wisdom');
  const flat = readdirSync(base, { withFileTypes: true }).filter((entry) => entry.isFile() && entry.name.endsWith('.md')).map((entry) => entry.name);
  assert.deepEqual(flat, ['README.md']);
  let lessons = 0;
  for (const category of readdirSync(base, { withFileTypes: true }).filter((entry) => entry.isDirectory())) {
    const dir = path.join(base, category.name);
    const index = readFileSync(path.join(dir, 'README.md'), 'utf8');
    const links = [...index.matchAll(/\]\(([^)]+\.md)\)/g)].map((match) => match[1]);
    assert.ok(links.length, `${category.name} needs indexed topics`);
    for (const link of links) {
      assert.ok(existsSync(path.join(dir, link)), `${category.name}/${link}`);
      lessons++;
    }
  }
  assert.ok(lessons > 0);
  assert.match(read('.agents/skills/capture-wisdom/SKILL.md'), /Only the parent writes/);
});

test('updated skill references and delegation template exist', () => {
  const skills = ['feature-implement', 'guard', 'implement', 'code-review', 'debate', 'test-audit',
    'capture-wisdom', 'crew-dispatch', 'writing-for-agents', 'improve-codebase-architecture'];
  for (const skill of skills) {
    const content = read(`.agents/skills/${skill}/SKILL.md`);
    assert.match(content, /^---\r?\nname:/);
    assert.match(content, /description:/);
  }
  const template = read('.agents/skills/writing-for-agents/delegation-template.md');
  for (const heading of ['Goal', 'Worktree and revision', 'Required reading', 'Scope and authority', 'Verification', 'Completion']) {
    assert.ok(template.includes(`## ${heading}`));
  }
});
