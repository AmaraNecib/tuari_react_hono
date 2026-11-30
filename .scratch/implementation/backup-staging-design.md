# Backup staging ownership

Base: `5511a208234943ebf657d7e0d1b20f0193cf7bf1`
Worktree: `D:/worktrees/tuari_react_hono/t3-25bf2c1c-5749a609a4ff649f`
Verification mode: focused-local / CI-final-pending
Review tier: deeper three-lens route, because separate API processes can delete an active database snapshot.

## Failure

`createBackupService` keeps its in-flight promise inside one service instance. A second process has a different promise and treats `.staging-*` folders containing familiar snapshot files as abandoned. The second process can therefore recursively delete the first process's output while its snapshotter is still writing. The artifact-name check proves format, not ownership or liveness.

## Choice

Remove automatic staging sweeps. Each run still creates a unique staging directory, renames its complete snapshot into the dated folder, and removes its own staging directory on error. Retention and identity checks stay unchanged.

A crashed process can leave a `.staging-*` directory and consume disk until an operator removes it. Manual cleanup is safe only after confirming no backup run is active and that the operator owns the directory. That is preferable to deleting another process's active backup. Safe automatic recovery needs a cross-process ownership protocol with reliable acquisition and release; PID, age, path, or familiar filenames alone cannot establish that a writer is dead.

## Proof

The regression starts two independent services against the same backup root. The first snapshot writes an in-progress file and waits. The second run publishes a different day's snapshot. The test checks that the first staging file survives, the first run then publishes, and both dates remain usable. Existing snapshot-error and rename-error cases still cover cleanup of each run's own staging directory.

Red proof: with `backup.service.ts` temporarily restored to the base revision, the focused regression failed because the first staging file was gone. Green proof: `backup.service.test.ts` and `backup.lineage.test.ts` passed, 55 tests passed and one was skipped. Focused ESLint and API typecheck passed. Contract declarations were generated first because API typecheck resolves `@tuari/contracts` through its ignored `dist/` output. Node 22.14 reported ABI 127, and the installed plain SQLite binding opened an in-memory database. Full suites, browser tests, and publication are outside this lane. No UI evidence applies.

## Applied lessons

- `an-atomic-write-is-only-atomic-if-the-rename-lands-budget-a-bounded-retry`: keep staging data until this run completes or its own failure cleanup executes.
- `a-synchronous-startup-side-effect-must-be-gated-on-readiness-not-merely-moved-after-listen`: backup work must not create startup availability failures.

No glossary or architecture decision changes. The backup module's existing snapshot and lineage interfaces remain the test seams.