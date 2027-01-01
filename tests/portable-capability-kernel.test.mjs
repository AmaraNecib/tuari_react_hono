import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const source = readFileSync(new URL('../apps/desktop/src-tauri/src/portable_capability_kernel.rs', import.meta.url), 'utf8');
const lifecycle = readFileSync(new URL('../apps/desktop/src-tauri/src/portable_capability_coordinator.rs', import.meta.url), 'utf8');
const launcher = readFileSync(new URL('../scripts/ci/windows-capability-kernel-proof.ps1', import.meta.url), 'utf8');

test('actual opens use independent positive controls, three access requests and exact denied status', () => {
  assert.match(source, /for rights in \[GENERIC_READ, GENERIC_WRITE, DELETE\]/);
  assert.match(source, /CreateFileW/);
  assert.match(source, /error.native != ERROR_ACCESS_DENIED/);
  assert.match(source, /private open unexpectedly allowed/);
  assert.match(source, /open_matrix\(&control, true\)/);
  assert.match(source, /\(0, None, true\)/);
  assert.match(source, /\(1, None, false\)/);
  assert.match(source, /\(0, Some\(exact.as_slice\(\)\), true\)/);
  assert.match(source, /\(1, Some\(exact.as_slice\(\)\), false\)/);
  assert.match(source, /\(0, Some\(wrong.as_slice\(\)\), false\)/);
  assert.doesNotMatch(source, /AccessCheck\(|SetTokenInformation|AdjustTokenPrivileges|NtCreate|disable-features|no-sandbox/);
});

test('exact captured descriptor and inherited child are independently read back', () => {
  assert.match(source, /EFFECTIVE: u32 = 0x0013_01bf/);
  assert.match(source, /INHERITED: u32 = 0xe001_0000/);
  assert.match(source, /require_target_descriptor/);
  assert.match(source, /require_inherited_child/);
  assert.match(source, /GetSecurityDescriptorOwner/);
  assert.match(source, /GetAce/);
  assert.match(source, /target ACE count/);
  assert.match(source, /unexpected inherited grant/);
  assert.match(source, /fixture byte or security preservation/);
  assert.doesNotMatch(source, /FILE_FLAG_DELETE_ON_CLOSE/);
});

test('parent and child inspect actual primary token and standard AppContainer identity', () => {
  for (const symbol of ['TokenUser', 'TokenType', 'TokenGroups', 'TokenCapabilities', 'TokenIsAppContainer', 'TokenIsLessPrivilegedAppContainer']) assert.ok(source.includes(symbol));
  assert.match(source, /probe capability identity or flags/);
  assert.match(source, /probe has administrator group/);
  assert.match(source, /SECURITY_CAPABILITIES/);
  assert.match(source, /PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES/);
  assert.match(source, /CreateProcessWithTokenW/);
  assert.match(source, /lpac-not-tested/);
  assert.match(source, /unexpected LPAC mode/);
  assert.match(source, /std::process::exit\(77\)/);
  assert.match(source, /exit != if behavior == "exit" \{ 88 \} else \{ 77 \}/);
  assert.match(source, /CAPABILITY_WINDOWS_KERNEL_FILE_VERSION/);
});

test('owned timeout and unexpected-exit probes cannot evade explicit cleanup', () => {
  assert.match(source, /CREATE_SUSPENDED/);
  assert.match(source, /hold_suspended_probe/);
  const probe = source.slice(source.indexOf('fn run_probe('));
  assert.ok(probe.indexOf('inspect_probe_token(') >= 0);
  assert.ok(probe.indexOf('inspect_probe_token(') < probe.indexOf('coordinator.resume_probe(index)'));
  assert.match(source, /CAPABILITY_LIFECYCLE timeout-owned-job-reaped=true/);
  assert.match(source, /coordinator.probes\[index\].stop\(\)/);
  assert.match(lifecycle, /DeleteProfileW/);
  assert.match(lifecycle, /cleanup_ordinary_profile\(identity\)/);
  assert.match(lifecycle, /CAPABILITY_PROOF_UNRESOLVED_CLEANUP_IDENTITY/);
  assert.match(source, /assert!\(coordinator.cleaned/);
});

test('timeout receipt distinguishes timed waits from synchronous startup', () => {
  assert.match(launcher, /budgetScope = 'timed-waits-only'; synchronousStartupBounded = \$false/);
  assert.match(launcher, /outerContainment = 'hosted-CI-step-three-minutes-not-cleanup-proof'/);
});

test('timeout persists streaming logs and a drain/reap receipt before exit124', () => {
  assert.match(launcher, /\[IO.FileMode\]::CreateNew/);
  assert.match(launcher, /\[IO.FileOptions\]::WriteThrough/);
  assert.match(launcher, /StandardOutput.BaseStream.CopyToAsync\(\$stdoutFile\)/);
  assert.match(launcher, /StandardError.BaseStream.CopyToAsync\(\$stderrFile\)/);
  assert.ok(launcher.indexOf('CopyToAsync($stdoutFile)') < launcher.indexOf('WaitForExit(150000)'));
  assert.ok(launcher.indexOf("New-ExclusiveLog 'launcher-result.json'") < launcher.indexOf('exit 124'));
  assert.match(launcher, /streamsDrained = \$drained; streamCloseComplete = \$closeComplete/);
  assert.match(launcher, /ownedKillStarted = \$killStarted; ownedKillReaped = \$killReaped; ownedKillExit = \$killExit/);
  assert.match(launcher, /5000 - \$settle.ElapsedMilliseconds/);
  assert.match(launcher, /\.Wait\(\(Remaining-ReapMilliseconds\)\)/);
  assert.doesNotMatch(launcher, /\.GetAwaiter\(|ReadToEndAsync\(|\.Wait\(\)|WaitForExit\(5000\)/);
  assert.match(launcher, /DisposeAsync\(\)/);
});

test('dedicated wrapper preserves nonzero exits and refuses missing/false completion', () => {
  assert.match(launcher, /RUNNER_ENVIRONMENT -ne 'github-hosted'/);
  assert.match(launcher, /TUARI_DISPOSABLE_CAPABILITY_PROOF -ne '1'/);
  assert.match(launcher, /--exact --ignored --nocapture/);
  assert.match(launcher, /WaitForExit\(150000\)/);
  assert.match(launcher, /\/PID \$\(\$process.Id\) \/T \/F/);
  assert.match(launcher, /exit 124/);
  assert.match(launcher, /exit 125/);
  assert.match(launcher, /if \(\$code -ne 0\) \{ exit \$code \}/);
  assert.match(launcher, /1 passed; 0 failed; 0 ignored/);
  assert.match(launcher, /CAPABILITY_KERNEL_APPCONTAINER_COMPLETE/);
  assert.doesNotMatch(launcher, /continue-on-error|Get-Process -Name|Stop-Process -Name/);
});
