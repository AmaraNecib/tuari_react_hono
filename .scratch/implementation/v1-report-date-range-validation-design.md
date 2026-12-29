# Report date-range validation

## Goal

On `/reports`, reject a selected start day later than the selected end day before any report request reaches the API. Show a localized message that tells the user to move the start date earlier or the end date later. Keep one-sided ranges and equal-day ranges valid.

## Scope and authority

- Worktree: `D:/worktrees/tuari_react_hono/t3-747da692-fc67b0b5d53606eb`
- Base: `8239c8b53d451c069ee362e6b6ad7da9a585b936`
- Verification mode: focused-local / CI-final-enforced
- Review tier: focused UI behavior change; parent owns integration and review.
- No backend, contract, schema, query-hook, date-boundary, dependency, or navigation changes.

## Design

`ReportBuilder` owns both canonical picker days, so it can compare the non-empty `yyyy-MM-dd` strings before enabling any of its three existing report queries. A reversed range disables the Generate button and all three queries, regardless of whether a report was already generated. The view replaces report output and API-error presentation with the local range error while invalid, so cached data cannot be downloaded and a cached API error cannot mask the correction guidance. Correcting the range re-enables the existing query path; `resolveDayRangeBounds` continues to produce inclusive Africa/Algiers day bounds.

No domain model or query interface changes. The only new state is derived validity from the existing two picker values. The same-day case and either open bound remain valid.

## Proof

Add mounted `ReportBuilder` tests first. Cover reversed initial dates for INVENTORY, DEBT, and MOVEMENT with a disabled Generate button; cover editing a successful report into a reversed range with no second request, no stale report or CSV, and actionable feedback; then correct the range and assert a request with inclusive Algeria bounds, restored report output, and an enabled Generate button. Seed a real `useReportQuery` cache entry with retained data plus an API error, then assert invalid-range feedback hides that stale result, CSV action, generic error, and failure code. Keep proof focused on `apps/web/src/features/reports/report-builder.test.tsx`, affected lint/typecheck, and the i18n key check. Do not run a full suite, build, browser workflow, or backend tests.
