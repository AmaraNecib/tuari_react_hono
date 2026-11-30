# Backup staging ownership

Base: `5511a208234943ebf657d7e0d1b20f0193cf7bf1`
Worktree: `D:/worktrees/tuari_react_hono/t3-25bf2c1c-5749a609a4ff649f`
Verification mode: focused-local / CI-final-pending
Review tier: deeper three-lens route, because separate API processes can delete an active database snapshot.

## Failure

`createBackupService` keeps its in-flight promise inside one service instance. A second process has a different promise and treats `.staging-*` folders containing familiar snapshot files as abandoned. The second process can therefore recursively delete the first process's output while its snapshotter is still writing. The artifact-name check proves format, not ownership or liveness.

A separate same-date race remained: one process can publish after another process lists existing backups but before it checks the dated target. The stale due-check list then led it to delete the newly published usable target.

## Choice

Keep automatic staging sweeps disabled. Before touching an existing dated target, validate it against the expected lineage. A usable target wins and the competing run returns `not-due`. After an awaited snapshot, recheck the target; if another process won, remove only this run's stage and preserve the target. If the final directory rename loses a race, recheck the target and handle a valid winner as `not-due`.

A marked but unusable target is no longer deleted automatically. Deleting it by path can race with another process publishing a usable folder at that same path. A retry for the same dated target reports failure, but the following day's target can be created while the corrupt folder remains. The missed date is not backfilled. An operator can remove or repair the unusable target only after stopping all writers and confirming ownership. `docs/backups.md` records this limit and the same cleanup conditions for abandoned `.staging-*` folders. Age, PID, path or familiar filenames do not prove a writer is gone.

## Proof

The same-date publication tests use a ready `WorkspaceLineage` fixture and a real `.tuari-lineage.json` namespace claim. The existing stale-list, post-snapshot, and final-rename winner tests now use matching lineage. Parameterized negative cases publish a different-lineage or untagged valid snapshot during snapshot work and at the final rename boundary. Each case checks a failure result, unchanged database and marker bytes, valid SQLite contents, and cleanup of the losing run's stage. Matching-lineage cases return `not-due` and preserve the winner.

Mutation proof removed `runLineageId` from the post-snapshot adoption check alone. The different-lineage and missing-lineage cases failed as intended, each receiving `not-due` instead of `failed`. I restored the production file and confirmed its Git blob hash was unchanged. A separate mutation removed `runLineageId` from the final-rename catch check. Its two negative cases failed the same way. The production file was restored to the exact original hash again.

The corrupt-target diagnosis used a ready lineage fixture and a valid namespace claim. The first run failed on the unusable `2026-01-14` target. Advancing the clock one day let the same service publish `2026-01-15` with the same lineage while the corrupt folder's database and marker remained byte-for-byte unchanged. The claim that this permanently blocks backups is false. The missed period is not backfilled.

The final affected run passed: `backup.service.test.ts` and `backup.lineage.test.ts`, 65 passed and one skipped. Focused ESLint, API typecheck, and the prose gate passed on Node 22.14, ABI 127. Production code remains unchanged. Full suites, browser tests, hosted review, and CI acceptance are outside this lane.

## Applied lessons

- `an-atomic-write-is-only-atomic-if-the-rename-lands-budget-a-bounded-retry`: keep staging data until this run completes or its own failure cleanup executes.
- `a-synchronous-startup-side-effect-must-be-gated-on-readiness-not-merely-moved-after-listen`: backup work must not create startup availability failures.

No glossary or architecture decision changes. The backup module's existing snapshot and lineage interfaces remain the test seams.