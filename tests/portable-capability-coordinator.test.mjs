import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const root = fileURLToPath(new URL('../', import.meta.url));
const read = (p) => readFileSync(path.join(root, p), 'utf8');
const native = read('apps/desktop/src-tauri/src/portable_capability_coordinator.rs');

test('native proof is test-only and has one separate hosted opt-in launcher', () => {
  assert.doesNotMatch(native, /WINDOWS_.*COMPLETE|CAPABILITY_.*PASS/);
  assert.match(native, /#\[path = "portable_capability_kernel.rs"\]/);
  const matches = readdirSync(path.join(root, '.github/workflows')).filter((file) => file.endsWith('.yml') && /TUARI_DISPOSABLE_CAPABILITY_PROOF/.test(read(`.github/workflows/${file}`)));
  assert.deepEqual(matches, ['ci.yml']);
  const registration = read('apps/desktop/src-tauri/src/trusted_portable_root.rs');
  assert.match(registration, /#\[cfg\(all\(test, windows\)\)\][\s\S]*?#\[path = "portable_capability_coordinator.rs"\]/);
  assert.match(read('.github/workflows/ci.yml'), /Required disposable AppContainer capability kernel proof[\s\S]*?timeout-minutes: 3[\s\S]*?windows-capability-kernel-proof.ps1/);
});

test('native account and profile entry is disposable-only, not a normal test side effect', () => {
  assert.match(native, /RUNNER_ENVIRONMENT[\s\S]*github-hosted/);
  assert.match(native, /TUARI_DISPOSABLE_CAPABILITY_PROOF/);
  const prepare = native.slice(native.indexOf('fn prepare('), native.indexOf('pub(super) fn cleanup'));
  assert.ok(prepare.indexOf('hosted_opt_in()') < prepare.indexOf('identity.create_account()'));
  assert.match(native, /fn account_absent[\s\S]*NetUserGetInfo/);
  assert.match(native, /refuse existing account/);
  assert.match(native, /account ownership changed/);
  assert.match(native, /ordinary token identity mismatch/);
  assert.match(native, /account unexpectedly administrator/);
});

test('coordinator retains credentials-derived tokens and stores no disk/env password', () => {
  assert.match(native, /token: Option<OwnedHandle>/);
  assert.match(native, /std::ptr::write_volatile\(unit, 0\)/);
  assert.match(native, /LogonUserW/);
  assert.match(native, /drop\(password\)/);
  assert.doesNotMatch(native, /set_var|write_all|write_file|write\(|Command::|AdjustTokenPrivileges|NtCreateLowBoxToken|extern "system"/);
  const account = native.slice(native.indexOf('fn create_account'), native.indexOf('fn verify_ordinary_token'));
  assert.ok(account.indexOf('self.created = true') < account.indexOf('LogonUserW'));
});

test('owned probe jobs are contained before resume and cleanup gates profile deletion', () => {
  assert.match(native, /JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE/);
  assert.match(native, /AssignProcessToJobObject/);
  assert.match(native, /WaitForSingleObject[\s\S]*5_000|WaitForSingleObject[\s\S]*5000/);
  const cleanup = native.slice(native.indexOf('pub(super) fn cleanup'), native.indexOf('// Always explicit'));
  assert.ok(cleanup.indexOf('probe.stop()') < cleanup.indexOf('DeleteAppContainerProfile'));
  assert.ok(cleanup.indexOf('!probe.reaped') < cleanup.indexOf('DeleteAppContainerProfile'));
  assert.ok(cleanup.indexOf('DeleteAppContainerProfile') < cleanup.indexOf('NetUserDel'));
  assert.ok(cleanup.indexOf('sandbox folder absence unconfirmed') < cleanup.indexOf('NetUserDel'));
  assert.match(cleanup, /identity.verify_account\(\)/);
  assert.match(cleanup, /identity.account_absent\(\)/);
});

test('explicit run cleans caught failures; Drop is a secondary fallback', () => {
  const run = native.slice(native.indexOf('fn execute<T>'), native.indexOf('impl Drop for Coordinator'));
  assert.ok(run.indexOf('catch_unwind') < run.indexOf('self.cleanup()'));
  assert.match(run, /settle_cleanup\(outcome, report\)/);
  assert.match(native, /report.errors.into_iter\(\).next\(\)/);
  assert.match(native, /ProfileCleanupState::ObserveAbsence/);
  assert.match(native, /CAPABILITY_PROOF_UNRESOLVED_CLEANUP_IDENTITY/);
  assert.match(native, /account identity capture cannot be retried/);
  assert.match(native, /empty_supervisor_cleans_after_probe_failure_without_native_operations/);
  assert.match(native, /empty_supervisor_cleans_after_caught_probe_panic_without_native_operations/);
  assert.match(native, /if self.identities.is_empty\(\) && self.probes.is_empty\(\)/);
  assert.match(native, /refuse existing or unqueryable profile storage/);
  assert.match(native, /0x800700b7/);
});

test('ordinary profile hive is explicitly loaded and retained before AppContainer creation', () => {
  assert.match(native, /HiveState<windows_sys::Win32::Foundation::HANDLE>/);
  assert.match(native, /LoadUserProfileW\(token, &mut info\)/);
  assert.match(native, /UnloadUserProfile\(token, \*handle\)/);
  assert.match(native, /PROFILEINFOW/);
  assert.match(native, /PrivilegeCheck/);
  assert.match(native, /SE_BACKUP_NAME/); assert.match(native, /SE_RESTORE_NAME/);
  assert.doesNotMatch(native, /AdjustTokenPrivileges|CloseHandle\([^)]*hProfile|OwnedHandle::from_raw_handle\(info.hProfile/);
  const prepare = native.slice(native.indexOf('fn prepare('), native.indexOf('pub(super) fn cleanup'));
  assert.ok(prepare.indexOf('require_profile_load_privileges()') < prepare.indexOf('identity.create_account()'));
  assert.ok(prepare.indexOf('identity.load_ordinary_hive()') < prepare.indexOf('CreateAppContainerProfile'));
  const cleanup = native.slice(native.indexOf('pub(super) fn cleanup'), native.indexOf('// Always explicit'));
  assert.ok(cleanup.indexOf('DeleteAppContainerProfile') < cleanup.indexOf('identity.unload_ordinary_hive()'));
  assert.ok(cleanup.indexOf('identity.unload_ordinary_hive()') < cleanup.indexOf('cleanup_ordinary_profile(identity)'));
  assert.ok(cleanup.indexOf('cleanup_ordinary_profile(identity)') < cleanup.indexOf('NetUserDel'));
  assert.match(native, /require_unloaded_hive\(&identity.hive\)/);
  assert.match(native, /OrdinaryHiveHandleUnbound/);
  for (const name of ['failed_unload_retains_exact_hprofile_for_retry', 'failed_load_retains_returned_handle_or_explicit_uncertainty', 'successful_load_without_handle_and_load_panic_never_claim_cleanup', 'hive_uncertainty_overrides_successful_kernel_result']) assert.ok(native.includes(name));
});

test('only necessary existing locked package features change; no browser policy hook', () => {
  const cargo = read('apps/desktop/src-tauri/Cargo.toml');
  assert.match(cargo, /windows-sys = \{ version = "=0.61.2"/);
  assert.match(cargo, /"Win32_Security_Isolation"/);
  assert.match(cargo, /"Win32_System_Com"/);
  assert.doesNotMatch(native, /TrustedPortableRoot|audit_existing|lpacEdgeStableNetworkSandbox|CreateFileW/);
});
