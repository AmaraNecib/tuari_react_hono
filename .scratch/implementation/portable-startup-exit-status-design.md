# Preserve native startup failure exit status

## Scope and authority

Bounded correction within the owner-authorized unattended startup repair. Parent source b69cb17f6bc7b0cbf4b196b1a8a3fac80564381e was merged to main as ae5ccc6058a409d7235dcdb333b5bb6d0d5e50a3. Its corrected preview.2 artifact passed source/CI reviews and cloud smoke but actual native proof found an outer-loop status mismatch. No original data, schema, license, signature or dependency change is included. Existing tags/assets remain unchanged; corrected delivery uses an additive preview identity.

## Observed red

Actual GitHub-built preview.2 on the owner's machine passed fresh native/API/real IPC/frontend startup, legacy-choice cancellation with no portable data and exit0, explicit fresh choice with untouched legacy fixture, and supported existing workspace/role/full-DB-hash preservation. An existing incompatible synthetic DB correctly triggered API refusal, failed IPC, persisted diagnostics and an actionable native error dialog without panic. After dismissing that dialog the native process exited0 instead of required1. This is an executed native assertion failure, not a source-only assumption. Raw a3 result/state and logs remain ignored; unsupported-DB tail hash assertions did not run after the exit assertion failed and are not claimed as passing.

Installed tauri-runtime-wry2.10.1 handles RequestExit(code) by sending code in ExitRequested but setting ControlFlow::Exit, losing the requested status. Tauri App::run_return supports returning from the event loop after its normal cleanup. Keep the explicit requested code in single-main-thread Rc<Cell<Option<i32>>> state, use run_return, then exit the outer process using the explicit code or the runtime fallback when no code was requested.

## Design reassessment

This correction follows several earlier source/CI corrections. Reassessed the startup lifecycle rather than broadening the fix: workspace consent, data preservation, error persistence, frontend gating and API readiness already passed composed native checks. The defect is confined to adapting the framework event-loop exit status to the OS process. No financial/data-model correction, migration or timeout speculation is justified. Preserve normal close/cancel0, startup failure1, native cleanup and restart handling. No direct process exit inside event callbacks before Tauri cleanup.

## Proof and review

Tier elevated native lifecycle/recovery. Focused-local / CI-final-pending with current effective protection checked before publication/merge. Actual native mismatch is the red reproduction. Add focused exit-code selection regression and run affected startup tests plus scoped clippy. Do not replay unchanged workspace/source suites merely for another report. Obtain one fresh combined-delta review carrying prior source conclusions; current-head hosted CI,5of5,Security,effective protection and findings still gate merge.

After a new GitHub artifact exists, rerun the five native cases against that exact new artifact because its lifecycle changed. Never claim preview.2 results as exact-byte proof for the new binary. Keep all previous failed harness and native logs, original hashes and privacy boundaries. No legacy data recovery or first-cold-timeout cause is claimed.
