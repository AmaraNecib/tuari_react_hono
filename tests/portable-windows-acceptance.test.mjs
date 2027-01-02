import "./api-runtime-helper.test.mjs";
import "./portable-capability-coordinator.test.mjs";
import "./portable-capability-kernel.test.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { URL } from "node:url";

const workflow = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
const runner = readFileSync(new URL("../scripts/ci/windows-portable-acceptance.ps1", import.meta.url), "utf8");
const source = readFileSync(new URL("../apps/desktop/src-tauri/src/portable_windows_acceptance.rs", import.meta.url), "utf8");

test("required Windows acceptance keeps normal Rust execution and a separate explicit hosted-only invocation", () => {
  assert.match(workflow, /name: Test Rust Core[\s\S]*?run: cargo test --manifest-path apps\/desktop\/src-tauri\/Cargo\.toml\n/);
  const step = workflow.slice(workflow.indexOf("      - name: Required disposable Windows Portable acceptance"), workflow.indexOf("      - name: Lint Rust Core"));
  assert.match(step, /if: runner.os == 'Windows'/);
  assert.match(step, /timeout-minutes: 1/);
  assert.match(step, /TUARI_DISPOSABLE_WINDOWS_ACCEPTANCE: "1"/);
  assert.match(step, /run: \.\/scripts\/ci\/windows-portable-acceptance\.ps1/);
  assert.match(runner, /required_windows_native_acceptance -- --exact --ignored --nocapture/);
  assert.match(runner, /\$nativeExit = \$LASTEXITCODE/);
  assert.match(runner, /if \(\$nativeExit -ne 0\) \{ exit \$nativeExit \}/);
  assert.match(runner, /1 passed; 0 failed; 0 ignored/);
  assert.doesNotMatch(step, /continue-on-error|\|\| true/);
});

test("native symlink prerequisite is prepared and verified before password generation or account mutation", () => {
  const child = source.slice(source.indexOf("fn required_windows_acceptance_child()"), source.indexOf("fn path_oracles("));
  const prepared = child.indexOf("let reparse = prepare_reparse_fixture(&base, &user);");
  assert.ok(prepared >= 0, "child must prepare the actual native prerequisite");
  assert.ok(prepared < child.indexOf("let mut password ="));
  assert.ok(prepared < child.indexOf("NetUserAdd("));
  assert.match(source, /fn prepare_reparse_fixture[\s\S]*?CreateSymbolicLinkW/);
  assert.match(source, /path_oracles\(&base, &user, &root, &reparse\)/);
});

test("prepare failure reaches parent through a bounded sanitized private diagnostic", () => {
  assert.match(source, /let prepare_error = bounded_diagnostic\(&base.join\("prepare-error.json"\)\)/);
  assert.match(source, /prepare_diagnostic\(&data, &error\)/);
  assert.match(source, /prerequisite_diagnostics::begin\(\)/);
  assert.match(source, /prerequisite_diagnostics::finish\(&data\)/);
  assert.match(source, /diagnostic\["metadata"\]/);
  assert.match(source, /file.take\(16 \* 1024 \+ 1\)/);
  assert.match(source, /bytes.len\(\) > 16 \* 1024/);
  assert.match(source, /unrecognized-prepare-reason-withheld/);
  assert.match(source, /root-ancestor-depth-/);
});

test("prerequisite observations stay test-only, bounded and payload-free", () => {
  const diagnostic = readFileSync(new URL("../apps/desktop/src-tauri/src/portable_prerequisite_diagnostics.rs", import.meta.url), "utf8");
  const root = readFileSync(new URL("../apps/desktop/src-tauri/src/trusted_portable_root.rs", import.meta.url), "utf8");
  assert.match(root, /#\[cfg\(test\)\]\s*#\[path = "portable_prerequisite_diagnostics.rs"\]/);
  assert.match(diagnostic, /rows.len\(\) < 32/);
  assert.match(diagnostic, /text.len\(\) > 16 \* 1024/);
  assert.match(diagnostic, /"createFile"/);
  assert.match(diagnostic, /"deleteChild"/);
  assert.doesNotMatch(diagnostic, /"(?:sid|mask|path|descriptor|payload)"\s*:/i);
});

test("only nonprivate directory ancestors permit the named directory-creation right", () => {
  const root = readFileSync(new URL("../apps/desktop/src-tauri/src/trusted_portable_root.rs", import.meta.url), "utf8");
  assert.match(root, /if !private && directory\s*\{\s*FILE_ADD_SUBDIRECTORY/);
  assert.doesNotMatch(root, /SAFE_READ[^;]*FILE_ADD_FILE/);
  assert.match(source, /ancestor_create_only_regressions\(&base, &user\)/);
  assert.match(source, /attacker-precreated/);
  assert.match(source, /SE_DACL_PROTECTED/);
});

test("Linux ACL baseline requires isolated CI provisioning without changing HOME or shared ACLs", () => {
  const helper = readFileSync(new URL("../scripts/ci/linux-acl-fixture.py", import.meta.url), "utf8");
  const linux = readFileSync(new URL("../apps/desktop/src-tauri/src/portable_linux_acl_tests.rs", import.meta.url), "utf8");
  assert.match(workflow, /python3 scripts\/ci\/linux-acl-fixture.py setup/);
  assert.match(workflow, /always\(\).*TUARI_LINUX_ACL_FIXTURE_STATE/);
  assert.match(workflow, /python3 scripts\/ci\/linux-acl-fixture.py cleanup/);
  assert.match(helper, /"sudo", "-n"/);
  assert.match(helper, /sudo\("\/usr\/bin\/rmdir", "--", path\)/);
  assert.doesNotMatch(helper, /sudo\([^\n]*(?:rm"|chmod|setfacl)/);
  assert.match(helper, /os.O_NOFOLLOW/);
  assert.match(helper, /saved\["inode"\]/);
  assert.match(linux, /TUARI_LINUX_ACL_FIXTURE_BASE/);
  assert.match(linux, /TrustedPortableRoot::prepare\(&baseline\)/);
});

test("only the acceptance child installs a numeric-only first-failure hook", () => {
  const hook = source.slice(source.indexOf("fn install_child_failure_capture"), source.indexOf("fn failure_capture_formats_only_bounded_numeric_metadata"));
  assert.match(hook, /information\s*\.location\(\)/);
  assert.doesNotMatch(hook, /\.payload\(|take_hook|format!|to_string/);
  assert.match(hook, /claimed.swap\(true/);
  assert.match(hook, /try_lock\(\)/);
  assert.match(source, /lastNativeErrorHintNotCause/);
  assert.match(source, /native_status\(\s*101,/);
  assert.match(source, /child-failure.json/);
  assert.match(source, /let child_failure = bounded_diagnostic/);
});

test("forbidden ancestor oracle verifies installed World grants before claiming production rejection", () => {
  const loop = source.slice(source.indexOf("for (index, mask)"), source.indexOf('let file_only ='));
  assert.match(loop, /stage\(900 \+ index as u32\)/);
  assert.ok(loop.indexOf("installed_world_allow_mask(&handle)") < loop.indexOf("TrustedPortableRoot::prepare"));
  assert.match(loop, /assert!\(\s*retained,/);
  assert.match(loop, /platform::identity\(&handle\)/);
  assert.match(source, /EqualSid\(sid, world.as_mut_ptr\(\).cast\(\)\)/);
  assert.match(source, /installed \|= ace.Mask/);
  assert.match(source, /FILE_GENERIC_WRITE/);
  assert.match(source, /fixtureGrantRetention/);
});

test("MAXIMUM_ALLOWED request boundary independently tests retained and safe-stripped outcomes", () => {
  const boundary = source.slice(source.indexOf("fn maximum_allowed_request_boundary("), source.indexOf("fn assert_new_private_descriptor("));
  assert.match(boundary, /installed_world_allow_mask\(&handle\)/);
  assert.match(boundary, /if retained/);
  assert.match(boundary, /stripped_request_leaves_only_safe_ancestor_rights\(installed\)/);
  assert.match(boundary, /production retains request flag must reject/);
  assert.match(boundary, /safe stripped-request ancestor must admit/);
  assert.match(source, /maximum_allowed_request_boundary\(base, user\)/);
});

test("administrator check uses the validated effective impersonation token without leaving impersonation", () => {
  const scope = source.slice(source.indexOf("let _impersonation = Impersonation::enter(&attacker)"), source.indexOf("let attacker_sd ="));
  assert.match(scope, /CheckTokenMembership\(\s*effective.as_raw_handle\(\)/);
  assert.match(scope, /TokenType/);
  assert.match(scope, /TokenImpersonation/);
  assert.doesNotMatch(scope, /RevertToSelf\(|drop\(_impersonation\)/);
  assert.match(scope, /ERROR_ACCESS_DENIED/);
});

test("ancestor walk skips a Windows prefix before opening even when Rust calls it absolute", () => {
  const root = readFileSync(new URL("../apps/desktop/src-tauri/src/trusted_portable_root.rs", import.meta.url), "utf8");
  const walk = root.slice(root.indexOf("for component in path.components()"), root.indexOf("let root = pins.last()"));
  assert.match(root, /matches!\(component, Component::Prefix\(_\)\)/);
  assert.ok(walk.indexOf("advance_ancestor(&mut walking, component)") < walk.indexOf("platform::open"));
  assert.match(source, /verbatim_prefix_is_absolute_but_not_a_volume_component/);
});

test("account APIs remain in a dual-gated test helper with native identity and cleanup assertions", () => {
  assert.match(source, /GITHUB_ACTIONS/);
  assert.match(source, /RUNNER_ENVIRONMENT/);
  assert.match(source, /github-hosted/);
  assert.match(source, /assert!\(enabled\(\)/);
  assert.match(source, /NetUserAdd/);
  assert.match(source, /NetUserDel/);
  assert.match(source, /struct OwnedChild/);
  assert.match(source, /struct Password/);
  assert.match(source, /write_volatile/);
  assert.doesNotMatch(source, /std::env::set_var|std::env::remove_var/);
  assert.match(source, /OpenThreadToken/);
  assert.match(source, /ERROR_ACCESS_DENIED/);
  assert.match(source, /ordinary-account-control/);
  assert.match(source, /ADMITTED_CROSS_ACCOUNT_DENIAL_AND_PATH_ORACLES/);
  assert.match(source, /UNSUPPORTED_VOLUME_UNPROVEN/);
});
