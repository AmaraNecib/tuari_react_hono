import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { summarizeFailure, validateDiagnosticsDirectory } from '../scripts/ci/capability-failure-summary.mjs';
const source = readFileSync(new URL('../apps/desktop/src-tauri/src/portable_capability_kernel.rs', import.meta.url), 'utf8');
const lifecycle = readFileSync(new URL('../apps/desktop/src-tauri/src/portable_capability_coordinator.rs', import.meta.url), 'utf8');
const launcher = readFileSync(new URL('../scripts/ci/windows-capability-kernel-proof.ps1', import.meta.url), 'utf8');
const privileges = readFileSync(new URL('../apps/desktop/src-tauri/src/portable_capability_privileges.rs', import.meta.url), 'utf8');
const aap = readFileSync(new URL('../apps/desktop/src-tauri/src/portable_aap_control.rs', import.meta.url), 'utf8');

test('approved privilege mutation is isolated to the dedicated coordinator pair', () => {
  assert.match(privileges, /OpenProcessToken\(\s*GetCurrentProcess\(\),\s*TOKEN_QUERY \| TOKEN_ADJUST_PRIVILEGES/);
  assert.match(privileges, /!hosted_opt_in\(\) \|\| std::env::var_os\("TUARI_CAPABILITY_PROBE"\).is_some\(\)/);
  assert.match(privileges, /\[SE_BACKUP_NAME, SE_RESTORE_NAME\]/);
  assert.match(privileges, /matches.len\(\) != 1/);
  assert.match(privileges, /AdjustTokenPrivileges/);
  assert.match(privileges, /ERROR_NOT_ALL_ASSIGNED/);
  assert.match(privileges, /let status = unsafe \{ GetLastError\(\) \}/);
  assert.doesNotMatch(privileges, /LsaAddAccountRights|SetTokenInformation|SE_DEBUG_NAME|SE_CREATE_TOKEN_NAME|SE_ASSIGNPRIMARYTOKEN_NAME/);
  assert.match(lifecycle, /privileges::with_profile_privileges\(\|\|\s*\{?\s*self.execute/);
  assert.match(source, /super::privileges::require_probe_privileges_disabled\(token\)\?/);
  const probe = source.slice(source.indexOf('fn run_probe('), source.indexOf('fn report_windows_version'));
  assert.ok(probe.indexOf('require_probe_privileges_disabled(source_token)?') >= 0);
  assert.ok(probe.indexOf('require_probe_privileges_disabled(source_token)?') < probe.indexOf('CreateProcessWithTokenW('));
  assert.match(probe, /CreateProcessWithTokenW\(\s*source_token.as_raw_handle\(\)/);
});

test('privilege snapshot restoration precedes return and preserves failure', () => {
  assert.match(privileges, /self.restore\(\)\?;[\s\S]*match result/);
  assert.match(privileges, /actual == self.prior && failure.is_none\(\)/);
  assert.match(privileges, /proof privilege restoration unproved/);
  assert.match(privileges, /CAPABILITY_PRIVILEGE_RESTORE_UNPROVED/);
  assert.match(privileges, /fn panic_restores_before_resuming_and_success_restores_before_return/);
  assert.match(privileges, /fn absent_pair_fails_before_set_and_partial_enable_rolls_back/);
  assert.match(privileges, /PairGuard::enable\(api\).is_err\(\)/);
  assert.match(privileges, /fn restoration_failure_overrides_success_and_keeps_guard_armed/);
});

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

test('token query diagnostics preserve exact API errors without fallback or private values', () => {
  const query = source.slice(source.indexOf('fn validate_token_size('), source.indexOf('fn token_number('));
  assert.match(query, /!returned && native != ERROR_INSUFFICIENT_BUFFER/);
  assert.match(query, /required == 0 \|\| required > 65536/);
  assert.match(query, /required < minimum \|\| required > capacity/);
  assert.equal((query.match(/let native = unsafe \{ GetLastError\(\) \}/g) ?? []).length, 2);
  assert.equal((query.match(/SetLastError\(0\)/g) ?? []).length, 2);
  assert.match(query, /CAPABILITY_TOKEN_QUERY stage=\{\} class=\{\} returned=\{\} required=\{\} native=\{\}/);
  assert.match(query, /required.min\(65537\)/);
  assert.match(query, /probe token group extent/);
  assert.match(source, /fn token_query_status_preserves_api_failure_and_rejects_stale_structural_errors/);
  assert.doesNotMatch(query, /sid_text|TOKEN_QUERY.*password|std::env|return Ok\(Vec::new\(\)\)/);
});

test('owner-approved AAP observation uses exact READ controls without a false LPAC classifier', () => {
  assert.match(source, /mod aap_control/);
  assert.match(source, /aap_control::Controls::create/);
  assert.match(source, /aap.verify\(coordinator.identities\[0\].sid_ptr\(\)\)\?/);
  assert.match(source, /aap.cleanup\(\)\?/);
  assert.match(source, /aap_control::observe/);
  assert.match(aap, /FILE_SHARE_READ,/);
  assert.match(aap, /DACL_SECURITY_INFORMATION\s*\| PROTECTED_DACL_SECURITY_INFORMATION\s*\| LABEL_SECURITY_INFORMATION/);
  assert.match(aap, /GetSecurityDescriptorOwner/);
  assert.match(aap, /GetSecurityDescriptorSacl/);
  assert.match(aap, /FILE_ATTRIBUTE_REPARSE_POINT/);
  assert.match(aap, /nNumberOfLinks != 1/);
  assert.match(aap, /validate_grants\(&grants, directory, aap\)\?/);
  assert.match(aap, /validate_label\(/);
  assert.match(aap, /read_open\(&base.join\("aap-read\/user.txt"\), !sandbox\)\?/);
  assert.match(aap, /read_open\(&base.join\("aap-read\/aap.txt"\), true\)\?/);
  assert.match(aap, /fn descriptor_rejects_broad_duplicate_capability_and_mutated_grants/);
  assert.match(aap, /fn mic_and_actual_read_outcomes_fail_closed_without_lpactype_guessing/);
  assert.match(aap, /validate_read_outcome\(false, error.native, allow\)\?/);
  assert.doesNotMatch(aap, /TokenIsLessPrivilegedAppContainer|lpac=false|SetTokenInformation|AdjustTokenPrivileges|GENERIC_WRITE/);
  assert.match(launcher, /CAPABILITY_AAP_CASE appcontainer=false aap_control_allowed=true user_only_allowed=true/);
  assert.match(launcher, /CAPABILITY_AAP_CASE appcontainer=true aap_control_allowed=true user_only_allowed=false/);
  assert.match(launcher, /aap-read-observed lpac_flag=not_queried installed_lpac=not_tested/);
});

test('AAP stderr producers match exact stderr consumers while completion stays stdout', () => {
  const producer = source.match(/eprintln!\("(CAPABILITY_AAP_CASE[^"\n]+)"/);
  assert.ok(producer, 'AAP cases must be produced on stderr');
  for (const [sandbox, userAllowed] of [['false', 'true'], ['true', 'false']]) {
    const marker = producer[1].replace('{}', sandbox).replace('{}', userAllowed);
    assert.ok(launcher.includes(`$err -notmatch '${marker}'`), 'consume exact AAP marker from stderr');
    assert.ok(!launcher.includes(`$out -notmatch '${marker}'`), 'stdout cannot stand in for stderr');
  }
  const completion = source.match(/println!\("(CAPABILITY_KERNEL_APPCONTAINER_COMPLETE[^"\n]+)"/);
  assert.ok(completion);
  assert.ok(launcher.includes(`$out -notmatch '${completion[1]}'`));
  assert.match(launcher, /\$out -notmatch 'test result: ok/);
  assert.ok(launcher.indexOf('if ($code -ne 0) { exit $code }') < launcher.indexOf("$err -notmatch 'CAPABILITY_AAP_CASE"));
});

test('parent wait diagnostics distinguish zero budget and actual wait errors without deadline extension', () => {
  const probe = source.slice(source.indexOf('fn run_probe('), source.indexOf('fn report_windows_version'));
  assert.match(probe, /deadline.min\(probe_started \+ Duration::from_secs\(8\)\)/);
  assert.ok(probe.indexOf('require_wait_budget(remaining)?') < probe.indexOf('let waited ='));
  assert.match(probe, /classify_probe_wait\(waited, wait_native\)\?/);
  for (const marker of ['CAPABILITY_PROBE_PHASE', 'CAPABILITY_PROBE_LAUNCH', 'CAPABILITY_PROBE_WAIT_BEGIN', 'CAPABILITY_PROBE_WAIT_END']) assert.ok(source.includes(marker));
  assert.match(probe, /waited == u32::MAX/);
  assert.match(probe, /GetExitCodeProcess/);
  assert.match(lifecycle, /let previous = unsafe \{ ResumeThread/);
  assert.match(lifecycle, /CAPABILITY_PROBE_RESUME case=\{\} previous=\{\} native=\{\}/);
  assert.match(lifecycle, /previous != 1/);
  assert.match(source, /fn wait_classification_distinguishes_budget_timeout_api_failure_and_completion/);
  assert.doesNotMatch(probe, /remaining == 0 \|\| waited != WAIT_OBJECT_0/);
});

test('diagnostic stages are first ordinary matrix only and snapshot precedes failed return cleanup', () => {
  const status = readFileSync(new URL('../apps/desktop/src-tauri/src/portable_probe_status.rs', import.meta.url), 'utf8');
  assert.match(source, /identity_index == 0 && capability.is_none\(\) && behavior == "matrix"/);
  assert.match(source, /as_identity\(identity, \|\|/);
  const failedWait = source.slice(source.indexOf('if outcome == ProbeWait::TimedOut {'));
  assert.ok(failedWait.indexOf('status.snapshot(info.dwProcessId)') < failedWait.indexOf('return Err'));
  assert.match(status, /const SLOT: usize = 64/);
  assert.match(status, /const LIMIT: usize = 7 \* SLOT/);
  assert.match(status, /Readiness::create\(base, owner\)/);
  assert.match(status, /file.take\(\(LIMIT \+ 1\) as u64\)/);
  assert.match(status, /CAPABILITY_CHILD_STAGE status=UNKNOWN/);
  assert.match(status, /fn actual_record_writer_and_parser_reject_partial_stale_wrong_and_excess_data/);
  assert.doesNotMatch(status, /std::thread::sleep|println!\("CAPABILITY_KERNEL|process::exit|AdjustTokenPrivileges/);
  for (const stage of [1, 2, 3, 4, 5, 6]) assert.ok(source.includes(`probe_status::mark(&mut diagnostic_status, ${stage})`));
});

test('private USER launch retains exact owned handles and release never claims namespace absence', () => {
  const objects = readFileSync(new URL('../apps/desktop/src-tauri/src/portable_private_user_objects.rs', import.meta.url), 'utf8');
  const query = readFileSync(new URL('../apps/desktop/src-tauri/src/portable_desktop_prerequisite.rs', import.meta.url), 'utf8');
  for (const api of ['CreateWindowStationW', 'CREATE_ONLY', 'CreateDesktopW', 'GetProcessWindowStation', 'GetThreadDesktop', 'SetProcessWindowStation', 'SetThreadDesktop', 'CloseDesktop', 'CloseWindowStation']) assert.ok(objects.includes(api));
  assert.doesNotMatch(objects, /EnumWindowStations|EnumDesktops|OpenWindowStation|OpenDesktop|SetUserObjectSecurity|SwitchDesktop|ALL_APPLICATION_PACKAGES|;;;AC|Everyone/);
  assert.match(objects, /validate_grants/);
  assert.match(objects, /validate_visibility/);
  assert.match(objects, /owned_user_handles_released=true namespace_absence=not_proven/);
  assert.match(source, /\.launch\(\)\?\s*\.to_vec\(\)/);
  assert.match(source, /TokenAppContainerSid/);
  assert.match(source, /actual child package identity mismatch/);
  assert.match(query, /inspect_retained/);
  assert.doesNotMatch(query, /OpenDesktopW|OpenWindowStationW|GetProcessWindowStation/);
  assert.match(lifecycle, /private_user = Some/);
  const cleanup = lifecycle.slice(lifecycle.indexOf('pub(super) fn cleanup'));
  assert.ok(cleanup.indexOf('objects.release(true)') < cleanup.indexOf('for (slot, identity)'));
  assert.ok(cleanup.indexOf('self.probes.clear()') < cleanup.indexOf('objects.release(true)'));
  assert.match(objects, /fn release_requires_reap_restoration_and_exact_order_with_retry_progress/);
  assert.match(objects, /fn partial_collision_panic_and_restore_failure_keep_owned_state/);
  assert.match(objects, /fn exact_descriptor_and_visibility_reject_broad_or_changed_grants/);
  assert.match(objects, /use windows_sys::Win32::Storage::FileSystem::WRITE_DAC;/);
  const cargo = readFileSync(new URL('../apps/desktop/src-tauri/Cargo.toml', import.meta.url), 'utf8');
  assert.match(cargo, /"Win32_Graphics_Gdi"/);
});

test('kernel probe uses the original test image while retaining the synthetic working directory', () => {
  assert.match(source, /let exe = std::env::current_exe\(\).map_err/);
  assert.doesNotMatch(source, /kernel-probe\.exe|copy synthetic probe image|std::fs::copy\(/);
  const launch = source.slice(source.indexOf('fn run_probe('), source.indexOf('fn report_windows_version'));
  assert.match(launch, /CreateProcessWithTokenW\(\s*source_token.as_raw_handle\(\),\s*0,\s*wide\(exe\).as_ptr\(\)/);
  assert.match(launch, /environment.as_ptr\(\).cast\(\),\s*wide\(base\).as_ptr\(\)/);
  assert.match(launch, /--exact \{CHILD\} --ignored --nocapture/);
  assert.match(source, /run_probe\(coordinator, identity, capability, &exe, &base/);
  assert.match(source, /image_context=original_test_binary/);
});

test('single entry-exit control precedes matrix and makes no post-open claim', () => {
  const child = source.slice(source.indexOf('fn capability_open_probe('));
  const branch = child.indexOf('Ok("entry-exit")');
  assert.ok(branch > child.indexOf('panic!("probe opt-in missing")'));
  assert.ok(branch < child.indexOf('probe_status::Writer::optional()'));
  assert.ok(branch < child.indexOf('OpenProcessToken('));
  assert.match(child.slice(branch, child.indexOf('probe_status::Writer::optional()')), /std::process::exit\(88\)/);
  assert.equal((source.match(/deadline, "entry-exit"\)/g) ?? []).length, 1);
  assert.ok(source.indexOf('deadline, "entry-exit")') < source.indexOf('for (identity, capability, allow)'));
  assert.doesNotMatch(source, /Ok\("exit"\)|deadline, "exit"\)/);
  const probe = source.slice(source.indexOf('fn run_probe('), source.indexOf('fn report_windows_version'));
  assert.match(probe, /opted_in_entry=true owned_exit=88 post_open=not_proven/);
  assert.ok(probe.indexOf('post_open=not_proven') < probe.indexOf('CAPABILITY_CASE'));
});

test('parent and child inspect actual primary token and standard AppContainer identity', () => {
  for (const symbol of ['TokenUser', 'TokenType', 'TokenGroups', 'TokenCapabilities', 'TokenIsAppContainer', 'TokenAppContainerSid']) assert.ok(source.includes(symbol));
  assert.match(source, /probe capability identity or flags/);
  assert.match(source, /probe has administrator group/);
  assert.match(source, /SECURITY_CAPABILITIES/);
  assert.match(source, /PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES/);
  assert.match(source, /CreateProcessWithTokenW/);
  assert.match(source, /lpac_flag=not_queried installed_lpac=not_tested/);
  assert.doesNotMatch(source, /TokenIsLessPrivilegedAppContainer|lpac=false|unexpected LPAC mode/);
  assert.doesNotMatch(launcher, /lpac=false|lpac-not-tested/);
  assert.match(source, /std::process::exit\(77\)/);
  assert.match(source, /exit != if behavior == "entry-exit" \{ 88 \} else \{ 77 \}/);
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

test('timeout waits for post-open committed readiness bound to owned PID and nonce', () => {
  const probe = source.slice(source.indexOf('fn run_probe('), source.indexOf('fn report_windows_version'));
  assert.match(probe, /deadline.min\(probe_started \+ Duration::from_secs\(8\)\)/);
  assert.ok(probe.indexOf('ready.wait(') < probe.indexOf('let remaining ='));
  assert.match(probe, /info.dwProcessId/);
  assert.match(source, /FILE_SHARE_READ \| FILE_SHARE_WRITE\)/);
  assert.match(source, /readiness_committed\(&bytes\[\.\.length\], &expected\)/);
  assert.match(source, /probe exited before post-open readiness/);
  assert.match(source, /readiness left insufficient timeout budget/);
  const child = source.slice(source.indexOf('fn capability_open_probe('));
  assert.ok(child.indexOf('open_matrix(&control, true)') < child.indexOf('signal_post_open_readiness()'));
  assert.ok(child.lastIndexOf('open_matrix(', child.indexOf('signal_post_open_readiness()')) >= 0);
  assert.match(source, /readiness_requires_committed_owned_pid_and_attempt_nonce_without_native_operations/);
});

test('diagnostic directory matches producer N-format GUID and safely rejects other paths', () => {
  const root = path.resolve('synthetic-runner-temp');
  const name = 'tuari-capability-result-' + 'a1'.repeat(16);
  assert.equal(validateDiagnosticsDirectory(path.join(root, name), root), path.join(root, name));
  for (const invalid of [
    path.join(root, 'tuari-capability-result-12345678-1234-1234-1234-123456789abc'),
    path.join(root, 'tuari-capability-result-' + 'a'.repeat(36)),
    path.join(root, 'tuari-capability-result-' + 'g'.repeat(32)),
    root + path.sep + '..' + path.sep + path.basename(root) + path.sep + name,
    path.join(root, 'child', name),
    'relative/' + name,
  ]) {
    let error;
    try { validateDiagnosticsDirectory(invalid, root); } catch (caught) { error = caught; }
    assert.ok(error);
    assert.equal(error.message, 'Invalid capability diagnostics directory');
    assert.ok(!String(error).includes(invalid));
  }
  assert.throws(() => validateDiagnosticsDirectory(undefined, root), /Invalid capability diagnostics directory/);
  assert.match(launcher, /Guid\]::NewGuid\(\).ToString\('N'\)/);
});

test('failure summary outputs only approved bounded scalar diagnostics', () => {
  const summary = summarizeFailure({ launcherTimedOut: true, nativeReaped: false, nativeExit: 'password-secret', arbitrary: 'C:/owner/private', ownedKillExit: 1 },
    'CAPABILITY_KERNEL_PROOF_FAILED operation=profile folder query native=2147942402\nC:/owner/private account=raw-SID password-secret',
    'CAPABILITY_CLEANUP_REPORT cleaned=false errors=1 unresolved=0\nCAPABILITY_PROOF_UNRESOLVED_CLEANUP_IDENTITY');
  assert.equal(summary.cleanup, 'UNKNOWN'); assert.equal(summary.status, 'COORDINATOR_TIMEOUT');
  assert.deepEqual(summary.nativeFailureCodes, [2147942402]); assert.equal(summary.nativeExit, null);
  assert.equal(summary.reportedCleanupErrors, 1);
  assert.doesNotMatch(JSON.stringify(summary), /password-secret|C:\/owner\/private|raw-SID/);
  assert.equal(summarizeFailure(null).cleanup, 'UNKNOWN');
});

test('only exact sanitized failure JSON survives hosted disposal', () => {
  const workflow = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
  assert.match(launcher, /diagnostics-directory=\$attempt/);
  assert.ok(launcher.indexOf('diagnostics-directory=$attempt') < launcher.indexOf('$process.Start()'));
  const upload = workflow.slice(workflow.indexOf('- name: Preserve approved capability failure JSON only'), workflow.indexOf('- name: Clean private Linux ACL fixture'));
  assert.match(upload, /failure\(\).*steps.capability_proof.outcome == 'failure'/);
  assert.match(upload, /path: \$\{\{ steps.capability_diagnostics.outputs.summary-path \}\}/);
  assert.match(upload, /actions\/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02/);
  assert.match(upload, /retention-days: 3/);
  assert.doesNotMatch(upload, /stdout|stderr|launcher-result|\*\*|include-hidden|\.zip/);
  const reducer = readFileSync(new URL('../scripts/ci/capability-failure-summary.mjs', import.meta.url), 'utf8');
  assert.match(reducer, /64 \* 1024/); assert.match(reducer, /16 \* 1024/);
  assert.match(reducer, /approved-diagnostics.json/); assert.match(reducer, /flag: 'wx'/);
});

test('precreation missing path is not accepted as postcreation existence', () => {
  assert.match(lifecycle, /precreation_profile_folder\(profile_folder\(sid\)\)/);
  assert.match(lifecycle, /created profile folder unavailable/);
  assert.match(lifecycle, /precreation_only_accepts_exact_missing_profile_query_not_postcreation/);
  assert.match(lifecycle, /CAPABILITY_CLEANUP_REPORT cleaned=/);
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
