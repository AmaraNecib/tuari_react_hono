# Explicit report refresh while offline

## Scope and risk

High-assurance correction for the hosted #689 finding. At base `27cc6945723601f7283c26585a073d628f9f3556`, a successful report remains cached after an explicit refresh starts offline. TanStack Query sets `isPaused` while `isFetching` is false, so the builder leaves old amounts and CSV visible and lets the user press Generate again.

- Worktree: `D:/worktrees/tuari_react_hono/t3-d3c14792-2a6ba173fbdfe1f5`
- Branch: `fix/v1-hosted-report-offline`
- Verification mode: `focused-local / CI-final-enforced`, as supplied by the parent. This worker does not claim current hosted CI or merge readiness.
- Tier: high assurance, because the visible report and CSV can misstate current financial data.
- Writable scope: `apps/web/src/features/reports/report-builder.tsx`, `apps/web/src/features/reports/report-builder.test.tsx`, `apps/web/src/i18n/resources/en.ts`, `apps/web/src/i18n/resources/ar.ts`, and this note.
- Exact finding: "Offline refresh leaves old results: after success, offline Generate pauses request; isFetching false and cached report/CSV remain visible. Include isPaused in pending/export gating and show localized waiting-for-connection status. Real QueryClient offline regression must hide stale result/CSV, prevent duplicate Generate while paused, restore manager globals and prove resume fetches current values. Retain intentional no unsolicited focus/reconnect refresh; queued explicit request may resume."

## Design

The report builder treats either `isFetching` or `isPaused` as pending. While pending, it hides retained query data and CSV actions, disables Generate, and reports a localized waiting status for paused requests. Errors remain visible after a request fails. Query keys, explicit refresh behavior, and the existing opt-out from focus and reconnect refetches stay unchanged.

The regression mounts the builder under a real `QueryClient`, gets an initial report, sets the real `onlineManager` offline, and triggers Generate. It checks the cached result and CSV disappear, the query state is actually `paused`, the status appears, Generate is disabled, and the RPC mock has not run a second time. Returning online must resume that queued explicit request and render a distinct amount. Existing `afterEach` restores the global query managers.

The report-builder module remains the UI caller; no query-hook interface or seam moves. Domain vocabulary and report contracts stay unchanged. No matching offline-report wisdom lesson was found. Applied `.agents/wisdom/testing/e2e-page-goto-is-a-full-reload-it-wipes-the-react-query-cache-and-cannot-pin-an-invalidation-seam.md`: this regression uses the real mounted QueryClient rather than relying on a reload or mocked query state.

## Proof and boundaries

Use Node `v22.14.0`, installed local Vitest, one worker, and the default 5-second test timeout. The focused offline test failed against the old builder because the stale amount remained visible. After the fix, that test passed, then the complete affected report-builder file passed 30/30. Focused ESLint passed for the four changed source/test/locale files. Strict web `tsc --noEmit --pretty false` passed through the existing `@tuari/contracts` package export at `dist/index.d.ts`. The installed symlink points to the parent integration tree `cf344dd46d56a78ddd900fbb523ffec2e6114b10`; `git diff 27cc6945723601f7283c26585a073d628f9f3556 cf344dd46d56a78ddd900fbb523ffec2e6114b10 -- packages/contracts` is empty, so the generated declarations match this branch's contract source. No contract output or package files changed. The i18n key check passed with zero missing keys.

Raw attempts remain under `.scratch/reviews/v1-hosted-report-offline/`. The focused red log is `focused-expected-red-2.log`. Preserved failed attempts include a 5-second timeout before the test stopped changing language, an early assertion-helper miss when the pending button displayed the common loading label, and an initial attempt to execute the ESLint shell shim as JavaScript. Each was followed by a bounded correction; the final test, lint and typecheck commands pass. The test log records 30 passed in 100.35 seconds; the final focused pass records one passed in 46.52 seconds. Vitest startup/import time is included in those command durations. Lint and typecheck durations were not captured by the tool.

No full suite or build ran. No package install, pnpm invocation, browser, child, publication or merge occurred. The parent owns source review, browser retest, hosted review and publication. This note and local test evidence do not claim a hosted verdict or permit merge.

The parent owns source review, browser retest, hosted review and publication. This note and local test evidence do not claim a hosted verdict or permit merge.
