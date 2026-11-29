import { appendFileSync, globSync, readFileSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const metricNames = ['statements', 'branches', 'functions', 'lines'];

function parseArgs(args) {
  const values = {};
  for (let index = 0; index < args.length; index += 2) {
    const key = args[index];
    if (!['--api-root', '--coverage-dir'].includes(key) || !args[index + 1] || values[key]) {
      throw new Error(`invalid argument: ${key ?? ''}`);
    }
    values[key] = args[index + 1];
  }
  if (!values['--api-root'] || !values['--coverage-dir']) {
    throw new Error('usage: api-coverage-report.mjs --api-root <path> --coverage-dir <path>');
  }
  return { apiRoot: resolve(values['--api-root']), coverageDir: resolve(values['--coverage-dir']) };
}

export function eligibleSourceFiles(apiRoot) {
  return globSync('src/**/*.ts', { cwd: apiRoot })
    .map(file => file.split(sep).join('/'))
    .filter(file => !/(?:^|\/)[^/]*\.test\.ts$/.test(file))
    .filter(file => !/(?:^|\/)[^/]*\.types\.ts$/.test(file))
    .filter(file => !/(?:^|\/)[^/]*\.d\.ts$/.test(file))
    .filter(file => !/(?:^|\/)adapters\//.test(file))
    .sort();
}

function readCounts(values, label, file) {
  if (!values || typeof values !== 'object' || Array.isArray(values)) {
    throw new Error(`invalid ${label} coverage map in ${file}`);
  }
  const entries = Object.values(values);
  if (label === 'branch' && entries.some(value => !Array.isArray(value))) {
    throw new Error(`invalid ${label} coverage map in ${file}`);
  }
  const counts = label === 'branch' ? entries.flat() : entries;
  if (counts.some(value => !Number.isSafeInteger(value) || value < 0)) {
    throw new Error(`invalid ${label} count in ${file}`);
  }
  return counts;
}

function sourceMetrics(coverage) {
  const file = coverage.path ?? 'coverage entry';
  const statements = readCounts(coverage.s, 'statement', file);
  const functions = readCounts(coverage.f, 'function', file);
  const branches = readCounts(coverage.b, 'branch', file);
  const linesByNumber = new Map();
  for (const [key, statement] of Object.entries(coverage.statementMap ?? {})) {
    const line = statement?.start?.line;
    if (!Number.isInteger(line) || line < 1 || !Object.hasOwn(coverage.s, key)) {
      throw new Error(`invalid statement map in ${file}`);
    }
    linesByNumber.set(line, (linesByNumber.get(line) ?? 0) + coverage.s[key]);
  }
  const lines = [...linesByNumber.values()];
  return { statements, functions, branches, lines };
}

function count(values) {
  return { total: values.length, covered: values.filter(value => value > 0).length };
}

function normalizeSummaryMetric(value, name) {
  if (!value || !Number.isInteger(value.total) || value.total < 0 ||
      !Number.isInteger(value.covered) || value.covered < 0 ||
      !Number.isInteger(value.skipped) || value.skipped < 0 ||
      typeof value.pct !== 'number' || !Number.isFinite(value.pct) ||
      value.covered + value.skipped > value.total || value.total === 0) {
    throw new Error(`invalid ${name} summary counters`);
  }
  const expectedPct = 100 * value.covered / value.total;
  if (Math.abs(value.pct - expectedPct) > 0.051) throw new Error(`inconsistent ${name} percentage`);
  return { total: value.total, covered: value.covered };
}

export function validateCoverageReports({ apiRoot, coverageDir }) {
  const finalPath = resolve(coverageDir, 'coverage-final.json');
  const summaryPath = resolve(coverageDir, 'coverage-summary.json');
  const expectedFiles = eligibleSourceFiles(apiRoot);
  if (!expectedFiles.length) throw new Error('no eligible API TypeScript source files found');
  const coverage = JSON.parse(readFileSync(finalPath, 'utf8'));
  const summaryDocument = JSON.parse(readFileSync(summaryPath, 'utf8'));
  if (!coverage || Array.isArray(coverage) || typeof coverage !== 'object' || !Object.keys(coverage).length) {
    throw new Error('coverage-final.json is empty or invalid');
  }
  if (!summaryDocument || !summaryDocument.total || typeof summaryDocument.total !== 'object') {
    throw new Error('coverage-summary.json has no total summary');
  }

  const actual = new Map();
  const aggregate = Object.fromEntries(metricNames.map(name => [name, []]));
  for (const [key, entry] of Object.entries(coverage)) {
    if (!entry || typeof entry !== 'object') throw new Error(`invalid coverage entry: ${key}`);
    const filePath = resolve(entry.path ?? key);
    const file = relative(apiRoot, filePath).split(sep).join('/');
    if (!file || file.startsWith('../') || isAbsolute(file)) throw new Error(`coverage path outside API source: ${key}`);
    if (actual.has(file)) throw new Error(`duplicate coverage entry: ${file}`);
    actual.set(file, entry);
    const metrics = sourceMetrics(entry);
    for (const name of metricNames) aggregate[name].push(...metrics[name]);
  }

  const expectedSet = new Set(expectedFiles);
  const actualSet = new Set(actual.keys());
  const missing = expectedFiles.filter(file => !actualSet.has(file));
  const unexpected = [...actualSet].filter(file => !expectedSet.has(file)).sort();
  if (missing.length || unexpected.length) {
    throw new Error(`eligible source denominator mismatch; missing: ${missing.join(', ') || 'none'}; unexpected: ${unexpected.join(', ') || 'none'}`);
  }

  const report = {};
  for (const name of metricNames) {
    const expected = count(aggregate[name]);
    const reported = normalizeSummaryMetric(summaryDocument.total[name], name);
    if (expected.total !== reported.total || expected.covered !== reported.covered) {
      throw new Error(`coverage-summary ${name} counters do not match coverage-final.json`);
    }
    report[name] = { ...reported, pct: 100 * reported.covered / reported.total };
  }
  return { files: expectedFiles.length, metrics: report };
}

export function formatCoverageSummary(report) {
  const rows = metricNames.map(name => {
    const metric = report.metrics[name];
    return `| ${name} | ${metric.covered}/${metric.total} | ${metric.pct.toFixed(1)}% |`;
  });
  return [
    '### API coverage report',
    '',
    `Eligible source files: ${report.files}`,
    '',
    '| Metric | Covered | Percent |',
    '| --- | ---: | ---: |',
    ...rows,
    '',
    'Coverage is a reported indicator. It does not set a minimum or block on a percentage.',
  ].join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const report = validateCoverageReports(parseArgs(process.argv.slice(2)));
    const summary = formatCoverageSummary(report);
    console.log(summary);
    if (process.env.GITHUB_STEP_SUMMARY) {
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`);
    }
  } catch (error) {
    console.error(`API coverage report invalid: ${error.message}`);
    process.exitCode = 1;
  }
}
