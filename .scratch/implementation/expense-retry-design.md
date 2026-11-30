# Expense create retry and pending-save design

- Worktree: `D:/worktrees/tuari_react_hono/t3-3f66621e-0088c02724c67648`
- Initial base: `5511a208234943ebf657d7e0d1b20f0193cf7bf1`
- Hosted-finding follow-up base: `a3bc8455a28a6bc3c47aa0bc2c84f32fc04735bd`
- Verification mode: `focused-local / CI-final-pending`
- Review tier: elevated money and integration risk. Parent owns the three initial lenses and hosted gates.

## Failure and contract

The form currently omits `id`, so `expensesCreate` assigns a fresh UUID on every call. If SQLite commits and the response is lost, retry creates another expense and project charge. Separately, the dialog remains editable and closable while `mutateAsync` is unresolved; a success then clears the newer input.

The form allocates one UUID per create draft and reuses it for every attempt. A successful save closes the dialog; reopening it starts a new draft ID even when the entered values match the last draft. A failed save keeps the current ID and entered values for retry.

The expense row stores the last actor, not an immutable creator. The expense system log has no create event, but each changed update writes an expense revision in the same transaction. Replay is allowed only for a live row with no revisions, matching actor ID, and matching normalized create fields. A revision or void makes the original create intent unverifiable, so replay fails with a conflict. Update and void continue recording the latest actor. This uses the existing revision history and status without schema or money-rule changes.

While a save is pending, disable all form controls and cancellation, hide the dialog close control, and reject dialog close requests including Escape and the backdrop path. A synchronous ref prevents a second submit before React rerenders. The DatePicker passes its disabled state into the open DayPicker and guards selection in its handler, since the calendar is portaled outside the disabled fieldset. On failure, retain the draft ID and entered values for retry.

## Scope and design

- Web: the expense form and tests, plus `apps/web/src/components/ui/date-picker.tsx` and its focused tests.
- API: expense lifecycle, in-memory repository duplicate behavior, RPC conflict mapping, and focused module/SQLite/handler tests.
- Existing module/repository interface remains the test seam. No module or adapter seam moved. No schema, migration, attachment, or project-cost calculation changes.
- Canonical retry comparison uses amount normalization, UTC instant normalization, null defaults, and the authenticated `actorUserId`. It intentionally ignores changing transaction IDs and actor labels on a later request.

## Proof plan

Use Node `22.14.0` (ABI `127`) and direct installed Vitest/TypeScript/lint binaries. Focused regressions cover response-loss retry, overlapping identical SQLite creates, Alice creating and Bob editing/replaying in both repositories, changed-payload and voided-row conflicts, one-row/project-total results, a fresh UI draft after success and reopen, open-calendar selection during a pending save, and dialog cancel/Escape/backdrop behavior. Run affected API and web tests plus relevant lint/typecheck. Full suites and browser runs are not justified by this diff.

Dependency incident: an initial `pnpm --filter ... exec ...` probe unexpectedly started pnpm's workspace verification/install path under Node `26.13.1` and failed rebuilding `better-sqlite3` because the environment lacks a Windows SDK. No package was added and no tracked dependency files changed. I did not repeat that command. I built the pinned workspace contracts with the already-installed `tsup` under Node `22.14.0`; its `dist` output is ignored. The parent later restored the frozen existing lock and the locked Node 22 SQLite prebuild. The final exact-HEAD report records the resulting API, web, and typecheck proof plus the full-web typecheck timeout. The web tests use `apps/web/vitest.config.ts` so the `@/` alias resolves correctly.
