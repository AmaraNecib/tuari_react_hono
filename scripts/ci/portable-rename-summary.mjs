import assert from 'node:assert/strict';
import { lstatSync, readFileSync, writeFileSync, openSync, fstatSync, closeSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export function summarizeRename(report, buildRoot) {
  const root = path.resolve(buildRoot);
  const candidate = path.join(root, '.tmp-Tuari-portable');
  const finals = [path.join(root, 'Tuari-portable'), path.join(root, 'Tuari-portable-new')];
  assert.equal(path.resolve(report.source), candidate);
  assert.ok(finals.includes(path.resolve(report.destination)));
  assert.equal(report.event, 'portable-candidate-rename-failed');
  const label = (value) => {
    if (typeof value !== 'string') return null;
    const resolved = path.resolve(value);
    if (resolved === candidate) return 'candidate';
    if (finals.includes(resolved)) return 'destination';
    if (resolved.startsWith(candidate + path.sep)) return 'candidate-resource';
    return null;
  };
  const snapshot = (value) => ({
    paths: (value?.paths ?? []).slice(0, 2).map((entry) => ({
      role: label(entry.path), exists: typeof entry.exists === 'boolean' ? entry.exists : null,
      directory: entry.kind === 'directory', readOnly: typeof entry.attributes === 'string' && entry.attributes.split(',').map((v) => v.trim()).includes('ReadOnly'),
      reparsePoint: typeof entry.attributes === 'string' && entry.attributes.includes('ReparsePoint'),
    })).filter((entry) => entry.role),
  });
  const status = report.immediateFailureSnapshot?.restartManager?.status;
  const owners = report.immediateFailureSnapshot?.restartManager?.owners ?? [];
  return {
    schemaVersion: 1, event: 'portable-candidate-rename-failed',
    code: ['EPERM', 'EBUSY', 'EACCES', 'EEXIST', 'ENOTEMPTY'].includes(report.nativeError?.code) ? report.nativeError.code : 'OTHER',
    errno: Number.isSafeInteger(report.nativeError?.errno) ? report.nativeError.errno : null,
    beforeProof: snapshot(report.beforeProof), beforeRename: snapshot(report.afterProofBeforeRename),
    afterFailure: snapshot(report.immediateFailureSnapshot),
    fileOwnerQuery: ['queried', 'partial', 'probe-error', 'no-owners-reported', 'unavailable'].includes(status) ? status : 'unknown',
    fileOwners: owners.slice(0, 32).filter((entry) => label(entry.resource)).map((entry) => ({
      pid: Number.isSafeInteger(entry.pid) && entry.pid > 0 ? entry.pid : null,
      role: label(entry.resource),
    })),
    directoryHandleCoverage: 'not-covered-no-file-owner-is-not-no-directory-handle',
    omitted: 'raw-paths-command-lines-process-names-app-names-error-messages-and-payloads',
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  assert.equal(process.env.GITHUB_ACTIONS, 'true');
  const input = process.env.RENAME_RAW_JSON;
  const info = lstatSync(input);
  assert.ok(info.isFile() && !info.isSymbolicLink() && info.size > 0 && info.size <= 256 * 1024);
  const fd = openSync(input, 'r');
  let raw;
  try {
    const opened = fstatSync(fd);
    assert.ok(opened.isFile() && opened.nlink === 1 && opened.size <= 256 * 1024);
    assert.equal(opened.ino, info.ino); assert.equal(opened.dev, info.dev);
    assert.ok(!lstatSync(input).isSymbolicLink());
    raw = readFileSync(fd, 'utf8');
    assert.ok(Buffer.byteLength(raw) <= 256 * 1024);
    assert.equal(fstatSync(fd).size, opened.size);
  } finally { closeSync(fd); }
  const summary = summarizeRename(JSON.parse(raw), path.resolve('apps/desktop/src-tauri/target/release/bundle/portable'));
  const output = JSON.stringify(summary, null, 2) + '\n';
  assert.ok(Buffer.byteLength(output) <= 16 * 1024);
  writeFileSync(process.env.RENAME_SUMMARY_JSON, output, { flag: 'wx' });
}
