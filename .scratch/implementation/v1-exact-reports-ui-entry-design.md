# Reports UI entry

## Scope and authority

- Worktree: `D:/worktrees/tuari_react_hono/t3-747da692-fc67b0b5d53606eb`
- Base: `662c6b25e026639a10e54e41ccae70396ab258b1`
- Verification mode: `focused-local / CI-final-enforced` as supplied by the parent. CI and effective protection remain parent-owned gates.
- Tier: high assurance, because this mounts a financial read-only surface and must not change report inputs or financial meaning.
- Scope: expose the existing `ReportBuilder` at `/reports` through the workspace sidebar. Keep the existing `financialClient.reports.generate`, schemas, date bounds, CSV, and read-only controls unchanged.
- Exclusions: no backend, contract, schema, or financial changes; no new dependencies; no dashboard redesign; no browser agent, full E2E, build, live database, push, PR, or merge.

## Design

The reports module already owns report selection, query activation, output rendering, and CSV formatting. Its public caller is the workspace section switch. The route and shared navigation target both resolve to the existing `HomeView` with `page="reports"`; the sidebar uses the existing Reports title translation and a standard finance-group item. The reports section is lazy-loaded alongside other workspace sections.

The route/sidebar seam is the only new interface. The report module's interface and implementation stay intact. No architecture seam moved.

## Proof plan

- Route regression: `/reports` resolves to the reports workspace page.
- Mounted workspace regression: signed-in workspace displays the Reports sidebar entry and existing report builder.
- Existing report-builder tests cover the client request contract, date-bound conversion, and CSV behavior. The new route does not add or alter report data.
- Focused web lint and tests only. Full CI, hosted review, and real-browser validation remain parent-owned.

## Shared-file overlap

The debt-account-selection worker may also change `apps/web/src/router.tsx`, `apps/web/src/router/navigation.tsx`, and app-shell routing/composition. This branch adds one `/reports` route and one route target in those files. Parent integration should keep both additions and resolve any adjacent router-tree conflicts. This branch also changes `apps/web/src/features/app-shell/workspace-sidebar.tsx` and `home-view-page-content-sections.tsx`; the parent should check those files when integrating the debt fix. Payroll display files are untouched.
