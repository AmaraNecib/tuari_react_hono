# Explicit report refresh

## Scope and risk

High-assurance UI acceptance fix. An explicit Generate report must show results from a new financial query, not same-key cached amounts. The observed defect reused a fresh five-minute React Query result after the ledger changed. The parent reproduced the stale UI and separately verified a full reload returned the current amount, so this change stays in the report builder and its query hook.

- Worktree: `D:/worktrees/tuari_react_hono/t3-aec90142-f2ced049df973447`
- Branch: `fix/v1-report-explicit-refresh-local`
- Base: `03e7c0f21169681ed85e27e3e6889f8f72c3284c`
- Verification mode: `focused-local / CI-final-enforced`, local-only. No hosted verdict or CI result is claimed.
- Writable scope: `apps/web/src/features/reports/report-builder.tsx`, `apps/web/src/hooks/use-report-queries.ts`, `apps/web/src/features/reports/report-builder.test.tsx`, and this design note.
- Finding: "Generate report reused obsolete same-key data after actual financial changes."

## Design

`useReportQuery` keeps its existing query-key and RPC interface, but report results are stale immediately. It opts out of focus and reconnect refetches so background events do not refresh a report without an explicit Generate. Enabling the query on the first Generate fetches once, including when the query cache already has a result from an earlier mount. A later Generate calls the mounted query's `refetch()` directly.

The builder treats `isFetching` as loading and withholds report data and CSV export while a request is pending. It also withholds retained query data after a failed refresh, leaving the existing localized error and `FailureCode` visible. Invalid ranges still disable every report query. Inclusive Algeria bounds, selected report type, exact-money formatting and CSV serialization are unchanged.

The hook remains the report-query interface; the builder remains its UI caller. No new seam or cross-domain invalidation was introduced. The fix is local to explicit report generation rather than every financial mutation.

## Bounded correction after initial review

Test-audit finding, verbatim: "P2 — Immediate staleness adds untested automatic financial refetches." Accepted scope concern: immediate staleness could refetch an enabled report on focus or reconnect and hide a previously successful amount or CSV. The hook now sets `refetchOnWindowFocus: false` and `refetchOnReconnect: false`. A mounted QueryClient test dispatches both manager events, checks that the original report and CSV remain visible with no extra RPC calls, then proves Generate still makes one fresh request. The original cached-remount, repeat-generation, pending/error hiding and date-range tests remain in place.

The initial debate and code-review lenses had zero findings. Their conclusions remain unchanged: first Generate uses one request, repeat Generate refetches, cached report data stays hidden during pending or failed explicit refresh, invalid ranges do not fetch, and report amounts/date bounds/CSV contracts remain unchanged. The test-audit P2 is resolved by disabling only focus/reconnect refetch for report queries. No app-wide QueryClient defaults changed.

## Proof plan

Use the real mounted `QueryClient` and the report builder. Tests must count actual RPC mock calls, seed a same-key cache before first Generate on remount, and use independent report values (`18155.14` and a distinct timestamp) to show stale amounts and CSV are absent during pending or failed refresh. Existing reversed-range tests cover all three report types; inclusive-bound and corrected-range tests cover the date contract.

Run the focused report-builder Vitest file, focused ESLint on the changed modules, and strict TypeScript over the changed files and their import graph if the existing contracts output supports it. Keep all raw output under `.scratch/reviews/v1-report-explicit-refresh/`. Parent owns browser retest and the three required review lenses.

## Exclusions

No broad financial mutation invalidation, API or contract changes, financial-data changes, dependency changes, browser run, full suite, build, publication, push or merge. Existing date bounds, locale copy, exact money, CSV output and report selection are outside the behavior change.
