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

A marked but unusable target is no longer deleted automatically. Deleting it by path can race with another process publishing a usable folder at that same path. This weakens automatic recovery from a corrupt owned target: the backup reports failure until an operator stops all writers, confirms ownership and removes or repairs it. `docs/backups.md` records the same safe cleanup conditions for unusable targets and abandoned `.staging-*` folders. Age, PID, path or familiar filenames do not prove a writer is gone.

## Proof

The stale-list regression captures the backup-root listing before service A publishes, replays that view to service B, and verifies B preserves the usable target without invoking its failing snapshotter. A second same-date test pauses B after staging, lets A publish, then confirms B returns `not-due`, removes only its own stage, and leaves A's database bytes unchanged. The corrupt-target test confirms an unusable marked folder is preserved and the run reports failure. The earlier staging-lifetime regression and per-run error-cleanup tests remain in the service suite.

On the base implementation, the three targeted tests failed: the stale-list case deleted the winner and called B's failing snapshotter; the later same-date publisher reported a rename failure; the corrupt-target test exposed the old automatic-repair behavior. After the fix, the targeted tests passed, then `backup.service.test.ts` and `backup.lineage.test.ts` passed with 57 passed and one skipped. Focused ESLint, API typecheck, and the prose gate passed. Typecheck used the existing ignored contract declarations generated for the earlier verification. Node 22.14 ABI 127 and the installed SQLite binding were verified in the earlier report. The review reports remain pinned to the initial head; the parent owns the fresh combined-delta review. Full suites, browser tests, hosted review, and CI acceptance are outside this lane.

## Applied lessons

- `an-atomic-write-is-only-atomic-if-the-rename-lands-budget-a-bounded-retry`: keep staging data until this run completes or its own failure cleanup executes.
- `a-synchronous-startup-side-effect-must-be-gated-on-readiness-not-merely-moved-after-listen`: backup work must not create startup availability failures.

No glossary or architecture decision changes. The backup module's existing snapshot and lineage interfaces remain the test seams.