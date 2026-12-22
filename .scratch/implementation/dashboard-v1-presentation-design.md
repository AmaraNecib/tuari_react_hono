# Dashboard V1 presentation slice

## Scope and risk

Base: `c882ce535e28d798bd73632fd2bda3d5c3c377e0`. Worktree: `D:/worktrees/tuari_react_hono/t3-a619c95b-e4d0cf5c10c2cf86`, branch `ui/v1-dashboard-develop-local`. Verification mode: `focused-local / CI-final-enforced`. Review tier: high-assurance because a direction or amount displayed incorrectly changes the financial meaning. Three distinct initial review lenses remain required. This branch has no hosted CI acceptance; the parent owns reviews and hosted gates.

The dashboard shows positive open payable and receivable balances separately. A positive balance contributes to its declared direction; a negative balance contributes by absolute value to the opposite direction. Closed accounts and zero balances do not contribute. Purchase invoice groups count only when their exact remaining balance is positive. Existing `Money` and `sumMoneyHistory` retain exact arithmetic. Locale decimals use the separator returned by `Intl.NumberFormat("ar-DZ")`.

The existing debt-summary, invoice-list and item-definition query adapters remain unchanged. Pending values show `…`; failed queries without cached data show `—`; cached values remain visible after a failed background refetch. No backend contract, financial policy, command, or query seam changes.

## Proof and design

The mounted dashboard test covers both debt directions, opposite-sign credits, settled-account exclusion, positive/zero/negative invoice balances, locale grouping and decimal punctuation, exact totals beyond JavaScript's safe integer range, and loading/error/retained-data states. The fixtures must include `direction`; older fixtures that omitted it do not prove direction handling. The test's independent literals make direction swaps and locale separator regressions visible.

The direct debt summary adapter returns exact account balances with a required direction. `debts-exact-page.tsx` uses the same matching-direction/sign rule for gross payable and receivable totals. The inventory invoice adapter returns the exact `remainingDebtDzd` values used here. No adapter changed. Architecture: no seam moved. Applied wisdom: dashboard totals preserve query states and deterministic locale formatting; use distinct amounts and values for non-vacuous assertions. Excluded: general dashboard metrics are outside this mounted query path.

## Verification boundary and historical receipts

The source and test blobs match the approved history base at `4a925b32`; locale files differ, so only the three scoped dashboard keys were added to each locale. The source change is limited to the dashboard component, its mounted test, these locale entries, and this design note.

Historical commit `72c0991d` recorded 5/8 passing tests, including a decimal-separator failure and two fixtures missing `direction`. A later dirty-tree 3/3 diagnostic did not establish committed `020d2092`. Neither historical result is current proof, and those hashes must not be rerun as evidence.

Focused runtime proof is blocked in this checkout: root and web `node_modules` are absent, and the available Node is `v26.13.1`, not the pinned `22.14.0`. No setup, install, or build is authorized. Before commit, run `git diff --check` and inspect the exact five-path diff. Do not claim the focused dashboard, money, query, lint, or typecheck checks passed. Record the committed SHA and these blocked checks in the handoff. CI acceptance and all three initial reviews remain open gates.
