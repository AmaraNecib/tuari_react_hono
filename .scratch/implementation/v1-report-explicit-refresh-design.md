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

`useReportQuery` keeps its existing query-key and RPC interface, but report results are stale immediately. Enabling the query on the first Generate fetches once, including when the query cache already has a result from an earlier mount. A later Generate calls the mounted query's `refetch()` directly.

The builder treats `isFetching` as loading and withholds report data and CSV export while a request is pending. It also withholds retained query data after a failed refresh, leaving the existing localized error and `FailureCode` visible. Invalid ranges still disable every report query. Inclusive Algeria bounds, selected report type, exact-money formatting and CSV serialization are unchanged.

The hook remains the report-query interface; the builder remains its UI caller. No new seam or cross-domain invalidation was introduced. The fix is local to explicit report generation rather than every financial mutation.

## Proof plan

Use the real mounted `QueryClient` and the report builder. Tests must count actual RPC mock calls, seed a same-key cache before first Generate on remount, and use independent report values (`18155.14` and a distinct timestamp) to show stale amounts and CSV are absent during pending or failed refresh. Existing reversed-range tests cover all three report types; inclusive-bound and corrected-range tests cover the date contract.

Run the focused report-builder Vitest file, focused ESLint on the changed modules, and strict TypeScript over the changed files and their import graph if the existing contracts output supports it. Keep all raw output under `.scratch/reviews/v1-report-explicit-refresh/`. Parent owns browser retest and the three required review lenses.

## Exclusions

No broad financial mutation invalidation, API or contract changes, financial-data changes, dependency changes, browser run, full suite, build, publication, push or merge. Existing date bounds, locale copy, exact money, CSV output and report selection are outside the behavior change.
