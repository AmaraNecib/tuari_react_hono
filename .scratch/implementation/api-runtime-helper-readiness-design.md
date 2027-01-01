# Test-helper completed readiness publication

Base6024d884c21119b34b5c7956590dfe2e2f61e6b7. Exclusive source tree D:/worktrees/tuari_react_hono/t3-ab85cfe9-c3c95140392b48ab. Narrow fixture-only correction under the existing high-assurance lane; local source/parser checks, actual Rust/child execution CI-final after parent review. No production startup/security/deadline changes or local native/process execution.

## Actual failure and interface

Saved CI53147162413/job164577987722 compiled and reached204passed/1failed/4ignored. The failing readiness_deadline_stops_a_live_child failed inside child_with_lock before the readiness operation: left empty marker, right api_runtime::tests::sleeping_child. The helper waited for final-path existence while the child used std::fs::write(finalpath), which creates before writing. No machine-load or production timeout cause is established. The later232 broken pipe is separate secondary evidence without exact child attribution.

Keep the child's original marker content and stdout signal. Publish through an exclusive sibling pending file, write_all/flush/close, then a kernel no-replace atomic rename. Windows uses existing MoveFileExW flags0, Linux existing locked libc renameat2 RENAME_NOREPLACE, macOS renamex_np RENAME_EXCL. No new dependency/feature/version. Unsupported platforms fail the fixture rather than silently overwrite. Parent preflight refuses existing/unqueryable pending/final paths. Kernel no-replace prevents overwrite even after preflight. There is one publisher per unique test marker.

Parent reads the final record, not mere existence, within the unchanged two-second fixture initialization budget after spawn. It checks child liveness and retains the exact-content assertion. Error, deadline, early exit, read failure, malformed assertion or panic triggers exact passed-child stop/reap before the original diagnostic propagates. initialize_helper_with catches unwind only to clean that child, then resumes the same panic. Success returns child ownership to its caller. Unix inherited-lock configuration/slot ownership is unchanged.

## Regression seam and limits

The actual publication helper accepts a before_publish barrier after staging closes but before rename. A deterministic Rust filesystem test proves pending exists with complete content while final observation is None; after publication final is exactly the original marker. Another test proves preexisting pending/final contents survive refusal. Injected read-error and malformed-empty-assertion tests exercise the same initialization/cleanup helper with a counted nonprocess resource and preserve error/panic. A success test proves no premature cleanup. No sleeps or stdout snapshots decide these tests.

Five Rust tests are authored but not executed locally. Node source guards are supplementary and imported by the existing CI source-guard entry. Local rustfmt emit-to-ignored-preview parses without formatting unrelated production code. The original live-child zero-timeout integration case remains unchanged and must run in target CI. No production API_STARTUP_TIMEOUT/poll/stop path or security policy changes. No native/Rust/Desktop build, local child launch, account/profile/token/ACL operation, package/download, GUI, children or publication.

Next is parent fresh bounded delta review and one material CI attempt. No prior test success or source guard proves the native regression resolved; current-head CI/external verdict and kernel/WebView/P2/volume/merge gates remain separate.
