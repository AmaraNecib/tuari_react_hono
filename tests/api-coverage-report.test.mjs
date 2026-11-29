import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const script = fileURLToPath(new URL('../scripts/ci/api-coverage-report.mjs', import.meta.url));
const runner = fileURLToPath(new URL('../scripts/ci/api-coverage-run.mjs', import.meta.url));

function fixture({ files = ['src/runtime.ts'], counts = {}, malformed = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'api-coverage-report-'));
  const apiRoot = join(root, 'api');
  const coverageDir = join(root, 'coverage');
  mkdirSync(join(apiRoot, 'src'), { recursive: true });
  mkdirSync(coverageDir, { recursive: true });
  for (const file of files) {
    const target = join(apiRoot, file);
    mkdirSync(join(target, '..'), { recursive: true });
    writeFileSync(target, 'export const value = 1;\n');
  }
  const coverage = Object.fromEntries(files.map(file => {
    const statements = counts[file] ?? [1, 1];
    return [join(apiRoot, file), {
      path: join(apiRoot, file),
      statementMap: Object.fromEntries(
        statements.map((_, index) => [String(index), { start: { line: index + 1 } }]),
      ),
      s: Object.fromEntries(statements.map((count, index) => [String(index), count])),
      fnMap: { '0': {} }, f: { '0': 1 },
      branchMap: { '0': { locations: [{}, {}] } }, b: { '0': [1, 1] },
    }];
  }));
  writeFileSync(join(coverageDir, 'coverage-final.json'), malformed ? '{' : JSON.stringify(coverage));
  const totals = files.reduce((result, file) => {
    const statements = counts[file] ?? [1, 1];
    for (const [key, values] of Object.entries({ statements, functions: [1], branches: [1, 1], lines: statements })) {
      result[key].total += values.length;
      result[key].covered += values.filter(count => count > 0).length;
    }
    return result;
  }, Object.fromEntries(['statements', 'functions', 'branches', 'lines'].map(key => [key, { total: 0, covered: 0 }])));
  const summary = Object.fromEntries(Object.entries(totals).map(([key, value]) => [key, {
    ...value, skipped: 0, pct: value.total ? 100 * value.covered / value.total : 100,
  }]));
  writeFileSync(join(coverageDir, 'coverage-summary.json'), JSON.stringify({ total: summary }));
  return { root, apiRoot, coverageDir };
}

function run(data, extra = []) {
  return spawnSync(process.execPath, [script, '--api-root', data.apiRoot, '--coverage-dir', data.coverageDir, ...extra], { encoding: 'utf8' });
}

function runOrchestrator(data, command, args, env = process.env) {
  return spawnSync(process.execPath, [runner, '--api-root', data.apiRoot, '--coverage-dir', data.coverageDir, '--', command, ...args], {
    encoding: 'utf8', env,
  });
}

test('low coverage is reported successfully and complete coverage is accepted', () => {
  const low = fixture({ counts: { 'src/runtime.ts': [1, 0] } });
  try {
    const result = run(low);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /\| statements \| 1\/2 \| 50\.0% \|/);
  } finally { rmSync(low.root, { recursive: true, force: true }); }

  const full = fixture();
  try { assert.equal(run(full).status, 0); }
  finally { rmSync(full.root, { recursive: true, force: true }); }
});

test('missing, malformed, empty, inconsistent, and wrong-denominator reports fail closed', () => {
  const missing = fixture();
  try {
    rmSync(join(missing.coverageDir, 'coverage-final.json'));
    assert.notEqual(run(missing).status, 0);
  } finally { rmSync(missing.root, { recursive: true, force: true }); }

  const malformed = fixture({ malformed: true });
  try { assert.notEqual(run(malformed).status, 0); }
  finally { rmSync(malformed.root, { recursive: true, force: true }); }

  const missingSummary = fixture();
  try {
    rmSync(join(missingSummary.coverageDir, 'coverage-summary.json'));
    assert.notEqual(run(missingSummary).status, 0);
  } finally { rmSync(missingSummary.root, { recursive: true, force: true }); }

  for (const edit of [
    data => writeFileSync(join(data.coverageDir, 'coverage-final.json'), '{}'),
    data => {
      const finalPath = join(data.coverageDir, 'coverage-final.json');
      const coverage = JSON.parse(readFileSync(finalPath, 'utf8'));
      coverage[join(data.apiRoot, 'src/runtime.ts')].s['0'] = -1;
      writeFileSync(finalPath, JSON.stringify(coverage));
    },
    data => writeFileSync(join(data.coverageDir, 'coverage-summary.json'), '{'),
    data => writeFileSync(join(data.coverageDir, 'coverage-summary.json'), '{}'),
    data => writeFileSync(join(data.coverageDir, 'coverage-summary.json'), JSON.stringify({ total: {
      statements: { total: 99, covered: 99, skipped: 0, pct: 100 },
      functions: { total: 1, covered: 1, skipped: 0, pct: 100 },
      branches: { total: 2, covered: 2, skipped: 0, pct: 100 },
      lines: { total: 2, covered: 2, skipped: 0, pct: 100 },
    } })),
  ]) {
    const data = fixture();
    try { edit(data); assert.notEqual(run(data).status, 0); }
    finally { rmSync(data.root, { recursive: true, force: true }); }
  }

  const wrongDenominator = fixture({ files: ['src/runtime.ts', 'src/untested.ts'] });
  try {
    const coverage = JSON.parse(readFileSync(join(wrongDenominator.coverageDir, 'coverage-final.json'), 'utf8'));
    delete coverage[join(wrongDenominator.apiRoot, 'src/untested.ts')];
    writeFileSync(join(wrongDenominator.coverageDir, 'coverage-final.json'), JSON.stringify(coverage));
    assert.notEqual(run(wrongDenominator).status, 0);
  } finally { rmSync(wrongDenominator.root, { recursive: true, force: true }); }
});

test('malformed hit types and branch shapes fail closed without coercion', () => {
  const invalid = [
    ['s', '0', true], ['s', '0', '1'], ['s', '0', null],
    ['s', '0', [1]], ['s', '0', 0.5], ['s', '0', -1],
    ['f', '0', true], ['f', '0', '1'], ['f', '0', null],
    ['f', '0', [1]], ['f', '0', 0.5], ['f', '0', -1],
    ['b', '0', 1], ['b', '0', true], ['b', '0', '1'],
    ['b', '0', [true, 1]], ['b', '0', ['1', 1]],
    ['b', '0', [null, 1]], ['b', '0', [0.5, 1]],
    ['b', '0', [-1, 1]], ['b', '0', [[1], 1]],
  ];
  for (const [map, key, value] of invalid) {
    const data = fixture();
    try {
      const reportPath = join(data.coverageDir, 'coverage-final.json');
      const coverage = JSON.parse(readFileSync(reportPath, 'utf8'));
      coverage[join(data.apiRoot, 'src/runtime.ts')][map][key] = value;
      writeFileSync(reportPath, JSON.stringify(coverage));
      const result = run(data);
      assert.equal(result.status, 1, `${map}.${key} must reject ${JSON.stringify(value)}`);
      assert.match(result.stderr, /invalid (statement|function|branch) (count|coverage map)/);
    } finally { rmSync(data.root, { recursive: true, force: true }); }
  }
});

test('the CI runner preserves a real assertion failure and never lets a good report mask it', () => {
  const data = fixture({ counts: { 'src/runtime.ts': [1, 0] } });
  const summaryPath = join(data.root, 'step-summary.md');
  const failingTestPath = join(data.root, 'failing.test.mjs');
  writeFileSync(summaryPath, 'existing summary\n');
  writeFileSync(failingTestPath, [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "test('real assertion failure', () => assert.equal(1, 2));",
  ].join('\n'));
  try {
    const env = { ...process.env, GITHUB_STEP_SUMMARY: summaryPath };
    delete env.NODE_TEST_CONTEXT;
    const result = runOrchestrator(data, process.execPath, ['--test', failingTestPath], env);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stdout, /real assertion failure/);
    assert.equal(readFileSync(summaryPath, 'utf8'), 'existing summary\n', 'the report validator must not run after failed tests');
  } finally { rmSync(data.root, { recursive: true, force: true }); }
});

test('the CI runner validates after a successful low-coverage test command', () => {
  const data = fixture({ counts: { 'src/runtime.ts': [1, 0] } });
  const summaryPath = join(data.root, 'step-summary.md');
  writeFileSync(summaryPath, 'existing summary\n');
  try {
    const result = runOrchestrator(data, process.execPath, ['-e', 'process.exit(0)'], {
      ...process.env, GITHUB_STEP_SUMMARY: summaryPath,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(readFileSync(summaryPath, 'utf8'), /\| statements \| 1\/2 \| 50\.0% \|/);
  } finally { rmSync(data.root, { recursive: true, force: true }); }
});

test('the CI runner fails after successful tests when the coverage report is missing', () => {
  const data = fixture();
  try {
    rmSync(join(data.coverageDir, 'coverage-final.json'));
    const result = runOrchestrator(data, process.execPath, ['-e', 'process.exit(0)']);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /API coverage run failed/);
  } finally { rmSync(data.root, { recursive: true, force: true }); }
});

test('CI invokes the fail-closed runner after prerequisites in a fresh directory', () => {
  const workflow = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const step = workflow.split('      - name: Test API\n')[1]?.split('\n      - name:')[0];
  assert.ok(step);
  assert.match(step, /set -euo pipefail/);
  assert.match(step, /mkdir "\$API_COVERAGE_DIR"/);
  assert.match(step, /node scripts\/ci\/api-coverage-run\.mjs --api-root apps\/api --coverage-dir "\$API_COVERAGE_DIR" -- pnpm --filter @tuari\/api test:coverage/);
  assert.ok(step.indexOf('pnpm --filter @tuari/contracts test') < step.indexOf('api-coverage-run.mjs'));
  assert.doesNotMatch(step, /continue-on-error/);
  assert.match(step, /github\.run_id.*github\.run_attempt/);
});
