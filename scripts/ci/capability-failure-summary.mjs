import assert from 'node:assert/strict';
import { openSync, closeSync, readSync, fstatSync, lstatSync, writeFileSync, appendFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function prefix(file, limit) {
  let before;
  try { before = lstatSync(file, { bigint: true }); } catch { return null; }
  assert.ok(before.isFile() && !before.isSymbolicLink() && before.nlink === 1n);
  const fd = openSync(file, 'r');
  try {
    const opened = fstatSync(fd, { bigint: true });
    assert.ok(opened.isFile() && opened.nlink === 1n);
    assert.equal(opened.dev, before.dev); assert.equal(opened.ino, before.ino);
    const current = lstatSync(file, { bigint: true });
    assert.ok(!current.isSymbolicLink()); assert.equal(current.ino, opened.ino); assert.equal(current.dev, opened.dev);
    const bytes = Buffer.alloc(limit);
    const count = readSync(fd, bytes, 0, limit, 0);
    return { text: bytes.subarray(0, count).toString('utf8'), truncated: opened.size > BigInt(limit) };
  } finally { closeSync(fd); }
}
export function validateDiagnosticsDirectory(directoryInput, runnerTemp) {
  const invalid = () => { throw new Error('Invalid capability diagnostics directory'); };
  if (typeof directoryInput !== 'string' || typeof runnerTemp !== 'string' || !path.isAbsolute(directoryInput) || !path.isAbsolute(runnerTemp)) invalid();
  // Producer uses Guid.ToString('N'): exactly 32 hex digits, no hyphens.
  if (directoryInput.split(/[\\/]/).some((part) => part === '.' || part === '..')) invalid();
  const directory = path.resolve(directoryInput);
  if (path.dirname(directory) !== path.resolve(runnerTemp) || !/^tuari-capability-result-[0-9a-f]{32}$/i.test(path.basename(directory))) invalid();
  return directory;
}
const flag = (value) => typeof value === 'boolean' ? value : null;
const code = (value) => Number.isSafeInteger(value) && value >= -2147483648 && value <= 4294967295 ? value : null;
export function summarizeFailure(receipt, stdout = '', stderr = '', truncated = false) {
  const text = `${stdout}\n${stderr}`;
  const unresolved = text.includes('CAPABILITY_PROOF_UNRESOLVED_CLEANUP_IDENTITY');
  const nativeCodes = [...text.matchAll(/(?:CAPABILITY_KERNEL_PROOF_FAILED|CAPABILITY_KERNEL_ORIGINAL_FAILURE|kernel probe|capability lifecycle cleanup) operation=[a-z -]{1,96} native=([0-9]{1,10})\b/g)]
    .map((match) => code(Number(match[1]))).filter((value) => value !== null).slice(0, 16);
  const cleanupReport = text.match(/CAPABILITY_CLEANUP_REPORT cleaned=(true|false) errors=([0-9]{1,4}) unresolved=([0-9]{1,4})\b/);
  return {
    schemaVersion: 1, purpose: 'failure-diagnostics-only', cleanup: 'UNKNOWN',
    launcherTimedOut: flag(receipt?.launcherTimedOut), nativeReaped: flag(receipt?.nativeReaped), nativeExit: code(receipt?.nativeExit),
    ownedKillStarted: flag(receipt?.ownedKillStarted), ownedKillReaped: flag(receipt?.ownedKillReaped), ownedKillExit: code(receipt?.ownedKillExit),
    streamsDrained: flag(receipt?.streamsDrained), streamCloseComplete: flag(receipt?.streamCloseComplete),
    receiptAvailable: receipt !== null, logPrefixTruncated: Boolean(truncated),
    unresolvedCleanupMarker: unresolved, nativeFailureCodes: nativeCodes,
    cleanupReportObserved: Boolean(cleanupReport),
    reportedCleanupErrors: cleanupReport ? Number(cleanupReport[2]) : null,
    reportedUnresolved: cleanupReport ? Number(cleanupReport[3]) : null,
    status: receipt?.launcherTimedOut === true ? 'COORDINATOR_TIMEOUT' : unresolved ? 'UNRESOLVED_CLEANUP' : 'NATIVE_OR_LAUNCHER_FAILURE',
    omitted: 'paths-identities-sids-passwords-environment-command-lines-and-raw-messages',
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  assert.equal(process.env.GITHUB_ACTIONS, 'true');
  const directory = validateDiagnosticsDirectory(process.env.CAPABILITY_DIAGNOSTICS_DIRECTORY, process.env.RUNNER_TEMP);
  const dir = lstatSync(directory); assert.ok(dir.isDirectory() && !dir.isSymbolicLink());
  const receiptInput = prefix(path.join(directory, 'launcher-result.json'), 16 * 1024);
  let receipt = null;
  if (receiptInput && !receiptInput.truncated) { try { receipt = JSON.parse(receiptInput.text); if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) receipt = null; } catch {} }
  const out = prefix(path.join(directory, 'stdout.log'), 64 * 1024);
  const err = prefix(path.join(directory, 'stderr.log'), 64 * 1024);
  const result = summarizeFailure(receipt, out?.text, err?.text, Boolean(out?.truncated || err?.truncated));
  const summary = path.join(directory, 'approved-diagnostics.json');
  const bytes = JSON.stringify(result, null, 2) + '\n';
  assert.ok(Buffer.byteLength(bytes) <= 16 * 1024);
  writeFileSync(summary, bytes, { flag: 'wx' });
  appendFileSync(process.env.GITHUB_OUTPUT, `summary-path=${summary}\n`);
}
