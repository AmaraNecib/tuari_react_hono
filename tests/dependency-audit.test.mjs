import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { auditOnce, evaluateAudit } from '../scripts/ci/dependency-audit.mjs';

const expiresAt = '2026-11-25T13:10:25Z';
function report(advisories = [], overrides = {}) {
  const entries = Object.fromEntries(advisories.map((item, index) => [String(index + 1), {
    github_advisory_id: item.id ?? 'GHSA-fc5q-39xc-vjpf', module_name: item.module ?? 'picomatch',
    severity: item.severity ?? 'high', findings: (item.versions ?? ['2.3.2']).map((version) => ({ version, paths: ['root>picomatch'] })),
  }]));
  const counts = { info: 0, low: 0, moderate: 0, high: 0, critical: 0 };
  for (const item of Object.values(entries)) counts[item.severity] += item.findings.length;
  return { actions: [], advisories: entries, muted: [], metadata: { vulnerabilities: { ...counts, ...(overrides.counts ?? {}) }, totalDependencies: 10, dependencies: 10, devDependencies: 0, optionalDependencies: 0 }, ...overrides.report };
}
const allowed = (versions) => ({ versions });
const pnpm12Report = (vulnerabilities = { info: 0, low: 4, moderate: 13, high: 0, critical: 0 }) => ({
  advisories: {},
  metadata: {
    vulnerabilities,
    dependencies: 262,
    devDependencies: 429,
    optionalDependencies: 247,
    totalDependencies: 876,
  },
});

test('rejects filtered pnpm 12 output that conceals advisory identities', () => {
  const result = evaluateAudit(pnpm12Report(), { now: '2026-11-30T00:00:00Z', expiresAt, exitCode: 0 });
  assert.equal(result.pass, false);
  assert.match(result.reason, /counts do not match/);
});

test('pnpm 12 full details preserve low findings and reject a downgraded exception', () => {
  const low = report([{ id: 'GHSA-other', severity: 'low' }]);
  delete low.actions;
  delete low.muted;
  assert.equal(evaluateAudit(low, { exitCode: 1 }).pass, true);
  for (const severity of ['low', 'moderate']) {
    const downgraded = report([{ severity }]);
    delete downgraded.actions;
    delete downgraded.muted;
    for (const now of ['2026-11-20T00:00:00Z', '2026-11-30T00:00:00Z']) {
      assert.equal(evaluateAudit(downgraded, { now, expiresAt, exitCode: 1 }).pass, false);
    }
    const hidden = pnpm12Report({ info: 0, low: 0, moderate: 1, high: 0, critical: 0 });
    assert.equal(evaluateAudit(hidden, { exitCode: 0 }).pass, false);
  }
});

test('fails closed when pnpm 12 summary reports high or critical findings without details', () => {
  for (const vulnerabilities of [
    { info: 0, low: 0, moderate: 0, high: 1, critical: 0 },
    { info: 0, low: 0, moderate: 0, high: 0, critical: 1 },
  ]) {
    assert.equal(evaluateAudit(pnpm12Report(vulnerabilities), { now: '2026-11-30T00:00:00Z', expiresAt, exitCode: 0 }).pass, false);
  }
});

test('requires nonnegative safe-integer package totals and vulnerability counts', () => {
  for (const changes of [
    { metadata: { dependencies: -1 } },
    { metadata: { totalDependencies: 1.5 } },
    { vulnerabilities: { low: -1 } },
    { vulnerabilities: { critical: Number.MAX_SAFE_INTEGER + 1 } },
  ]) {
    const input = structuredClone(pnpm12Report());
    if (changes.metadata) Object.assign(input.metadata, changes.metadata);
    if (changes.vulnerabilities) Object.assign(input.metadata.vulnerabilities, changes.vulnerabilities);
    assert.equal(evaluateAudit(input, { now: '2026-11-30T00:00:00Z', expiresAt, exitCode: 0 }).pass, false);
  }
});

test('allows only the exact advisory and known installed picomatch versions before expiry', () => {
  for (const version of ['2.3.2', '4.0.4', '4.0.7']) {
    assert.equal(evaluateAudit(report([allowed([version])]), { now: '2026-11-25T13:10:24Z', expiresAt, exitCode: 1 }).pass, true);
  }
});

test('the exception expires at its exact UTC deadline, even for only the allowed advisory', () => {
  for (const now of [expiresAt, '2026-11-25T13:10:26Z']) {
    const result = evaluateAudit(report([allowed(['4.0.7'])]), { now, expiresAt, exitCode: 1 });
    assert.equal(result.pass, false);
    assert.match(result.reason, /expired/);
  }
});

test('clean audit passes after expiry and reports the obsolete exception', () => {
  const result = evaluateAudit(report(), { now: '2026-11-25T13:10:25Z', expiresAt });
  assert.equal(result.pass, true);
  assert.match(result.message, /remove obsolete picomatch exception/i);
});

test('rejects every muted advisory even when the listed finding is allowed', () => {
  const base = report([allowed(['4.0.7'])]);
  const input = { ...base, muted: [{ github_advisory_id: 'GHSA-hidden', module_name: 'other-package', severity: 'high' }] };
  assert.equal(evaluateAudit(input, { now: '2026-11-20T00:00:00Z', expiresAt, exitCode: 1 }).pass, false);
});

test('rejects a severity downgrade for the exact exception advisory', () => {
  for (const severity of ['moderate', 'low']) {
    const input = report([{ id: 'GHSA-fc5q-39xc-vjpf', module: 'picomatch', severity, versions: ['4.0.7'] }]);
    assert.equal(evaluateAudit(input, { now: '2026-11-20T00:00:00Z', expiresAt }).pass, false, `${severity} severity must not weaken the exact exception`);
  }
});

test('rejects the exception advisory with a mismatched package or version at low severity', () => {
  for (const item of [
    { id: 'GHSA-fc5q-39xc-vjpf', module: 'other-package', severity: 'low', versions: ['4.0.7'] },
    { id: 'GHSA-fc5q-39xc-vjpf', module: 'picomatch', severity: 'moderate', versions: ['4.0.8'] },
  ]) assert.equal(evaluateAudit(report([item]), { now: '2026-11-20T00:00:00Z', expiresAt }).pass, false);
});

test('fails for a different GHSA, package, version, or severity', () => {
  for (const item of [
    { id: 'GHSA-other', versions: ['4.0.7'] },
    { module: 'other-package', versions: ['4.0.7'] },
    { versions: ['4.0.8'] },
    { severity: 'critical', versions: ['4.0.7'] },
  ]) assert.equal(evaluateAudit(report([item]), { now: '2026-11-20T00:00:00Z', expiresAt }).pass, false);
});

test('every other high or critical finding fails while low and moderate remain reportable', () => {
  for (const severity of ['high', 'critical']) {
    assert.equal(evaluateAudit(report([allowed(['4.0.7']), { id: 'GHSA-other', severity, versions: ['1.0.0'] }]), { now: '2026-11-20T00:00:00Z', expiresAt }).pass, false);
  }
  for (const severity of ['low', 'moderate']) assert.equal(evaluateAudit(report([{ id: 'GHSA-other', severity }]), { now: '2026-11-20T00:00:00Z', expiresAt }).pass, true);
});

test('fails closed on malformed structures and absent advisory identity', () => {
  for (const input of [null, {}, { advisories: null }, report([allowed(['4.0.7'])], { report: { advisories: { 1: { module_name: 'picomatch', severity: 'high', findings: [] } } } })]) {
    assert.equal(evaluateAudit(input, { now: '2026-11-20T00:00:00Z', expiresAt }).pass, false);
  }
});

test('summary counts must match findings and cannot conceal an unknown high finding', () => {
  const inconsistent = report([allowed(['4.0.7'])], { counts: { high: 0 } });
  assert.equal(evaluateAudit(inconsistent, { now: '2026-11-20T00:00:00Z', expiresAt }).pass, false);
  const hidden = report([allowed(['4.0.7']), { id: 'GHSA-other', versions: ['1.0.0'] }], { counts: { high: 1 } });
  assert.equal(evaluateAudit(hidden, { now: '2026-11-20T00:00:00Z', expiresAt }).pass, false);
});

test('CLI integration preserves JSON, stderr, and native exit status from a fake pnpm process', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dependency-audit-'));
  try {
    const fake = path.join(dir, 'fake-pnpm.mjs');
    const audit = report([allowed(['4.0.7'])]);
    writeFileSync(fake, `if (process.argv.slice(2).join(' ') !== 'audit --json --audit-level info') process.exit(4); process.stdout.write(${JSON.stringify(JSON.stringify(audit))}); process.stderr.write(${JSON.stringify('audit reported vulnerabilities\\n')}); process.exit(1);`);
    const result = auditOnce({ command: process.execPath, args: [fake, 'audit', '--json', '--audit-level', 'info'], platform: process.platform, now: '2026-11-20T00:00:00Z' });
    assert.equal(result.pass, true);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, JSON.stringify(audit));
    assert.equal(result.stderr, 'audit reported vulnerabilities\\n');
    writeFileSync(fake, `process.stdout.write(${JSON.stringify('{truncated')}); process.exit(1);`);
    const malformed = auditOnce({ command: process.execPath, args: [fake], platform: 'linux' });
    assert.equal(malformed.pass, false);
    assert.match(malformed.reason, /valid JSON/);
    const lowAndModerate = report([
      { id: 'GHSA-low', module: 'low-package', severity: 'low', versions: ['1.0.0'] },
      { id: 'GHSA-moderate', module: 'moderate-package', severity: 'moderate', versions: ['2.0.0'] },
    ]);
    writeFileSync(fake, `process.stdout.write(${JSON.stringify(JSON.stringify(lowAndModerate))}); process.exit(1);`);
    const findingsExit = auditOnce({ command: process.execPath, args: [fake], platform: 'linux', now: '2026-11-20T00:00:00Z' });
    assert.equal(findingsExit.pass, true);
    assert.equal(findingsExit.status, 1);
    assert.equal(findingsExit.stdout, JSON.stringify(lowAndModerate));

    writeFileSync(fake, `process.stdout.write(${JSON.stringify(JSON.stringify(report()))}); process.stderr.write('ERR_PNPM_META_FETCH_FAIL'); process.exit(1);`);
    const networkError = auditOnce({ command: process.execPath, args: [fake], platform: 'linux', now: '2026-11-20T00:00:00Z' });
    assert.equal(networkError.pass, false);
    assert.match(networkError.reason, /without any advisory finding/);
    assert.equal(networkError.stderr, 'ERR_PNPM_META_FETCH_FAIL');

    const terminated = auditOnce({ spawn: () => ({ error: null, signal: 'SIGTERM', status: null, stdout: '', stderr: '' }) });
    assert.equal(terminated.pass, false);
    assert.match(terminated.reason, /terminated without an exit code/);

    const unavailable = auditOnce({ command: path.join(dir, 'missing-pnpm'), platform: 'linux' });
    assert.equal(unavailable.pass, false);
    assert.match(unavailable.reason, /could not run/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('pnpm exit 1 accepts valid low or moderate findings but not an empty report', () => {
  for (const severity of ['low', 'moderate']) {
    assert.equal(evaluateAudit(report([{ id: 'GHSA-other', severity }]), { now: '2026-11-20T00:00:00Z', expiresAt, exitCode: 1 }).pass, true);
  }
  const empty = evaluateAudit(report(), { now: '2026-11-20T00:00:00Z', expiresAt, exitCode: 1 });
  assert.equal(empty.pass, false);
  assert.match(empty.reason, /without any advisory finding/);
  assert.equal(evaluateAudit(null, { now: '2026-11-20T00:00:00Z', expiresAt, exitCode: 1 }).pass, false);
  assert.equal(evaluateAudit(report([allowed(['4.0.7'])]), { now: '2026-11-20T00:00:00Z', expiresAt, exitCode: 2 }).pass, false);
  assert.equal(evaluateAudit(report([{ id: 'GHSA-other', severity: 'high' }]), { now: '2026-11-20T00:00:00Z', expiresAt, exitCode: 0 }).pass, false);
});
