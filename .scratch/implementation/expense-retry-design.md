# Expense create retry and pending-save design

- Worktree: `D:/worktrees/tuari_react_hono/t3-3f66621e-0088c02724c67648`
- Base: `5511a208234943ebf657d7e0d1b20f0193cf7bf1`
- Verification mode: `focused-local / CI-final-pending`
- Review tier: elevated money and integration risk. Parent owns the three initial lenses and hosted gates.

## Failure and contract

The form currently omits `id`, so `expensesCreate` assigns a fresh UUID on every call. If SQLite commits and the response is lost, retry creates another expense and project charge. Separately, the dialog remains editable and closable while `mutateAsync` is unresolved; a success then clears the newer input.

The form will allocate one UUID per create draft and reuse it for every attempt. The service will return a prior expense only when the same ID, authenticated owner, and normalized creation fields match. A different owner or payload receives a conflict without another write. The repository's existing unique expense ID is the persistence guard; this adds no schema or money rules. The RPC audit context remains authoritative.

While a save is pending, disable all form controls and cancellation, hide the dialog close control, and reject dialog close requests including Escape and the backdrop path. A synchronous ref prevents a second submit before React rerenders. The DatePicker passes its disabled state into the open DayPicker and guards selection in its handler, since the calendar is portaled outside the disabled fieldset. On failure, retain the draft ID and entered values for retry.

## Scope and design

- Web: the expense form and tests, plus `apps/web/src/components/ui/date-picker.tsx` and its focused tests.
- API: expense lifecycle, in-memory repository duplicate behavior, RPC conflict mapping, and focused module/SQLite/handler tests.
- Existing module/repository interface remains the test seam. No module or adapter seam moved. No schema, migration, attachment, or project-cost calculation changes.
- Canonical retry comparison uses amount normalization, UTC instant normalization, null defaults, and the authenticated `actorUserId`. It intentionally ignores changing transaction IDs and actor labels on a later request.

## Proof plan

Use Node `22.14.0` (ABI `127`) and direct installed Vitest/TypeScript/lint binaries. Focused regressions cover a SQLite create committed before its response is lost, overlapping same-ID SQLite requests after both initial lookups miss, one-row/project-total results, changed-payload and cross-owner conflicts, stable UI draft ID, open-calendar selection during a pending save, and dialog cancel/Escape/backdrop behavior. Run affected API and web tests plus relevant lint/typecheck. Full suites and browser runs are not justified by this diff.

Dependency incident: an initial `pnpm --filter ... exec ...` probe unexpectedly started pnpm's workspace verification/install path under Node `26.13.1` and failed rebuilding `better-sqlite3` because the environment lacks a Windows SDK. No package was added and no tracked dependency files changed. I did not repeat that command. I built the pinned workspace contracts with the already-installed `tsup` under Node `22.14.0`; its `dist` output is ignored. The parent later restored the frozen existing lock and the locked Node 22 SQLite prebuild. The final exact-HEAD report records the resulting API, web, and typecheck proof plus the full-web typecheck timeout. The web tests use `apps/web/vitest.config.ts` so the `@/` alias resolves correctly.
