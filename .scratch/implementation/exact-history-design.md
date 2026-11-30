# Exact history denominator growth

## Pin

- Worktree: `D:/worktrees/tuari_react_hono/t3-13725eaf-40dd242e7b939546`
- Base: `5511a208234943ebf657d7e0d1b20f0193cf7bf1`
- Starting head for the combined follow-up: `7a640c4a33c7f314dcea1183868a9ac59b77de3b`
- Finding: valid material history can exceed the 256-digit intermediate denominator limit although its rounded money total is small.
- Tier: elevated money-contract risk. Source operands and one-final-rounding policy are unchanged.
- Verification: affected local proof; CI remains the final acceptance gate.

## Diagnosis and design

`sumExactLineHistory` first accumulates conservative lower and upper bounds at 128 decimal places of a minor unit. If both bounds round to the same amount, that amount is exact. Ambiguous histories use rational arithmetic, with equal denominators grouped before combining terms.

Two reviews found valid histories that can stay ambiguous while their common denominator grows past 256 digits. The first has 301 agreed-total source terms created by repeated splits `1/d = 1/(d+1) + 1/(d*(d+1))`; the exact sum is one half of a minor unit. The second combines 18 distinct large prime multipliers. For each multiplier, accepted movements contribute `1/(2M) + 1/(3M) - 5/(6M) = 0`, then a half-minor-unit source makes tie rounding observable. Sorting and equal-denominator grouping do not solve either case.

The exact fallback derives a conservative digit requirement from each history. Let `D` be the sum of decimal digit counts of reduced denominators, `N` the largest numerator digit count, and `C` the digit count of the term count. The common denominator is at most the product of input denominators and has at most `D` digits. The numerator magnitude is at most that product times the sum of input numerator magnitudes. The derived budget is `D + N + C + 2` digits. PR #672's security review showed that this mathematical bound is not a work bound when line count can grow without limit.

The security correction sets two deterministic ceilings. `sumExactLineHistory` reads at most 100,000 lines, matching the existing inventory movement row cap. The ambiguous exact fallback also rejects a derived budget above 4,096 digits before sorting or combining rationals. The 301-source accepted tie needs 2,636 digits by the formula, so the ceiling leaves 55% headroom; the large-prime cancellation needs under 1,000 digits. Since every denominator has at least one digit, a fallback within this ceiling has at most 4,090 lines to sort and combine. The input-derived formula bounds each intermediate, and the fixed ceiling bounds total fallback work independently of history count.

The 256-digit `limited` default still applies to each source fraction and to conservative history-magnitude checks. Ordinary histories whose interval bounds settle can use up to the 100,000-line cap without the exact fallback ceiling. Source modes, persisted int64 bounds, document and writer limits, and one-final-rounding behavior remain unchanged. Histories above either read ceiling fail closed with a typed resource-limit error; the API returns an error, never a partial total.

Vocabulary: an agreed total remains authoritative; a transfer values only its selected quantity against that source. `sumExactLineHistory` remains the read-only aggregation interface. Its implementation changes; no module interface or seam moved. Keeping this shared module avoids duplicating exact arithmetic and rounding rules in inventory contribution and project-cost callers.

## Changed files

- `packages/contracts/src/exact-money.ts`
- `packages/contracts/src/exact-money-history.test.ts`
- `apps/api/src/modules/inventory/inventory-exact.service.ts`
- `apps/api/src/modules/inventory/inventory-exact.service.test.ts`
- `apps/api/src/modules/project-cost/project-cost.service.ts`
- `apps/api/src/modules/project-cost/project-cost.service.test.ts`
- `apps/api/src/modules/project-cost/adapters/sqlite-exact-project-cost.repository.ts`
- `apps/api/src/modules/project-cost/adapters/sqlite-exact-project-cost.repository.test.ts`
- `.scratch/implementation/exact-history-design.md`

## Verification

Runtime: explicit `C:/Users/sensei57/AppData/Local/nvm/v22.14.0/node.exe`, Node `22.14.0`, ABI `127`. The installed `better-sqlite3` binding loaded under that runtime. No install, package-manager `exec`, global `nvm use`, package change or native compilation was run. The parent-provided frozen-install logs are `C:/Users/sensei57/AppData/Local/Temp/exact-history-frozen-install.log` and `exact-history-prebuild.log`.

- Red on the base production file: `vitest run src/exact-money-history.test.ts`; 1 failed, 1 passed. The new 100-prime case failed with `Exact calculation resource limit exceeded`. Log: `C:/Users/sensei57/AppData/Local/Temp/exact-history-red-contract-7ded0af5.log`.
- Red on the first fixed-scale implementation: `vitest run src/exact-money-history.test.ts`; the constructed 102-denominator tie failed with the same resource-limit error. Log: `C:/Users/sensei57/AppData/Local/Temp/exact-history-near-tie-red-102-7ded0af5.log`.
- Contracts regression after denominator grouping: 4 passed, 0 failed, 2.62 seconds. Log: `C:/Users/sensei57/AppData/Local/Temp/exact-history-green-contract-verified-7ded0af5.log`.
- SQLite project-cost integration: 2 passed, 0 failed, 5.46 seconds. It exercises `getProjectContribution` and `ProjectCostService` on the selected schema. The fixture creates 100 agreed-total entries in one group and inserts the 100 transfer rows in a single transaction. Log: `C:/Users/sensei57/AppData/Local/Temp/exact-history-green-project-cost-fixture-fixed-7ded0af5.log`.
- Inventory contribution cases: 7 passed, 61 skipped by the focused name pattern, 9.07 seconds. Log: `C:/Users/sensei57/AppData/Local/Temp/exact-history-green-inventory-selected-7ded0af5.log`.
- Contracts typecheck: `tsc --noEmit -p packages/contracts/tsconfig.json`, exit 0. Log: `C:/Users/sensei57/AppData/Local/Temp/exact-history-typecheck-contracts-verified-7ded0af5.log`.
- API changed-file typecheck: direct `tsc --noEmit` of the SQLite project-cost integration test with strict, ES2022 and Bundler options, exit 0. Log: `C:/Users/sensei57/AppData/Local/Temp/exact-history-typecheck-api-focused-final2-7ded0af5.log`.
- ESLint on all three changed source/test files with `apps/api/eslint.config.mjs`, exit 0. Log: `C:/Users/sensei57/AppData/Local/Temp/exact-history-eslint-verified-7ded0af5.log`.

An API-wide `tsc --noEmit -p apps/api/tsconfig.json` attempt exceeded the 180-second tool timeout and produced no diagnostics. Its empty log is preserved at `C:/Users/sensei57/AppData/Local/Temp/exact-history-typecheck-api-7ded0af5.log`; the focused changed-file typecheck passed. An earlier integration attempt timed out while the fixture performed 200 service writes; the fixture was replaced with one group insert plus one movement transaction, then the integration passed. Failed logs remain in Temp and were not overwritten.

Wisdom search for `sumExactLineHistory`, denominator growth, resource limits and project contribution returned no matching lesson. The only hit concerned concurrent wisdom edits and does not apply. Architecture: no seam moved.

## Proof at prior head `3f4c8199`

Runtime remained explicit Node `22.14.0` (ABI `127`). No dependency or package files changed. That head kept the fast interval path and replaced the fixed 256-digit fallback cap with an input-derived allowance. The Security review below found that this allowance still had no bound on total work; its resource policy is superseded by the correction in the next section.

- Red: the 301-term exact tie failed with `Exact calculation resource limit exceeded`. Log: `C:/Users/sensei57/AppData/Local/Temp/exact-history-audit301-red-7a640c4a.log`.
- Red: the distinct-large-denominator cancellation failed with the same error. Log: `C:/Users/sensei57/AppData/Local/Temp/exact-history-review-cross-cancel-red-7a640c4a.log`.
- Contract proof: 39 tests passed across `exact-money.test.ts` and `exact-money-history.test.ts`. This includes both reported constructions, the 100-prime history, sign symmetry at half-unit ties, existing input rejection and one-final-rounding cases. Log: `C:/Users/sensei57/AppData/Local/Temp/exact-history-contract-final-7a640c4a.log`.
- Inventory proof: 2 focused tests passed, 68 skipped by name filter. The 301 source lines were accepted through batched invoice writes; the memory repository fixture supplied the corresponding transfer rows. A separate wide-denominator case exercises the public transfer writer. Log: `C:/Users/sensei57/AppData/Local/Temp/exact-history-inventory-final-7a640c4a.log`.
- SQLite contribution and project-cost proof: 2 schema variants passed. Accepted source entries feed `getProjectContribution` and `ProjectCostService`; the test inserts transfer rows transactionally to isolate aggregation from hundreds of service calls. Both report `6.85`, which includes the pre-existing exact `20/3` DZD material history, the 18 source totals, and the half-cent source before one final rounding. Log: `C:/Users/sensei57/AppData/Local/Temp/exact-history-sqlite-final-7a640c4a.log`.
- Contracts typecheck, focused API test-file typecheck, and ESLint on the four changed TypeScript files each exited 0. Logs: `exact-history-typecheck-contract-final-7a640c4a.log`, `exact-history-typecheck-api-final-7a640c4a.log` and `exact-history-eslint-final-7a640c4a.log` in the same Temp directory. The contract package build also exited 0; log: `exact-history-adaptive-contracts-build-7a640c4a.log`.

Fixture development had two discarded approaches. One 301-entry invoice request exceeded the existing 262,144-character aggregate JSON limit, so the test now batches accepted source writes. Running 301 separate in-memory transfer transactions exceeded a 60-second test timeout because the repository snapshots aggregate state; that is why the focused case seeds movement rows through the repository fixture. The failed logs remain in Temp. These are test-harness constraints, not changes to production limits.

The prior proof established the two valid-history results, not a bound on total fallback work. The fixed ceilings and their new proof follow below.

## PR #672 security correction

The unresolved Security finding `PRRT_kwDORksw9M69m_yb` named an event-loop denial of service: exact fallback cost grew with every input line, and the project-cost repository fetched all matching movement rows. The fix retains the 301-source tie and wide-prime cancellation, but adds deterministic work and row limits.

- Exact history contract: `MAX_EXACT_HISTORY_LINES` is 100,000. A finite 100,002-item iterator fixture proves the function stops after pulling item 100,001. An 801-line cancellation history derives a budget of 10,406 digits and fails with `ExactHistoryLimitError("Exact history fallback resource limit exceeded")`; the check runs before sorting or rational growth. Both counterexamples below 4,096 digits still return their exact once-rounded results.
- Inventory contribution: the existing SQLite inventory movement reader already uses `LIMIT 100001` and fails above 100,000. `getProjectContribution` maps that and `ExactHistoryLimitError` to `ExactDebtError` code `BAD_REQUEST`, message `Exact inventory read resource limit exceeded`. The existing plain and keyed oversize-history tests pass; a new 801-line accepted-source fixture verifies the fallback-limit mapping.
- Project cost: `listProjectMaterialMovements` now queries with `LIMIT 100001`, then throws `ExactHistoryLimitError` if it sees the sentinel row. It never returns a truncated movement prefix. `ProjectCostService` maps this and fallback-budget failures to `ProjectCostError` code `BUSINESS_RULE`, message `Project material history exceeds the supported resource limit.`
- Bounded benchmark: `heavy_run` ran the 301-source exact-tie test in a PowerShell subprocess with a 20-second tree-kill deadline. The process exited 0 in 3.89 seconds wall time; Vitest reported 207 ms for the test body. No full 100,000-line fallback benchmark ran. The 100,001-line contract test completes in 872 ms and throws at the cap.
- Tests: 41 contracts tests pass across the exact-money suites. Three focused inventory cases pass (301 tie, budget rejection, public wide-prime transfers). The plain and keyed inventory row-cap tests pass separately. The project-cost service resource error test passes; the SQLite integration passes two schema variants plus the 100,001-row fail-closed case. Contracts/API focused typechecks, ESLint and contracts build exit 0. Logs use prefix `exact-history-security-` in `C:/Users/sensei57/AppData/Local/Temp/`; benchmark log is `exact-history-301-budget-benchmark-3f4c8199-utf8.log`.

A first parallel API test attempt is preserved at `exact-history-security-inventory-3f4c8199.log`: the keyed 100,001-row fixture timed out at 30 seconds while the SQLite 100,001-row cost test ran concurrently, and an assertion incorrectly expected non-enumerable `Error` fields in `toMatchObject`. The assertion now checks the error instance, code and message directly. The inventory cap test passed when rerun alone in plain and keyed modes. A first benchmark log with damaged console encoding is also preserved; the UTF-8 rerun is the evidence above.

This policy intentionally rejects histories that exceed its fixed limits, even when their exact rounded amount is small. The accepted input formats and per-source 256-digit checks do not change. No approximate or partial amount is returned, and no claim is made that histories beyond the documented read limits are accepted.

## Owner-approved project movement scan fix

The P2 review found a separate bound: `LIMIT 100001` rejects oversized results but does not stop SQLite from scanning every movement row when no index matches the project-direction predicate. The owner approved the two-direction indexing path. No global movement cap or live customer migration was added.

The exact and legacy inventory schemas now define two partial indexes over consumable movements:

- `inventory_movement_to_project_material_idx` begins with `to_project_id`.
- `inventory_movement_from_project_material_idx` begins with `from_project_id`.

Each index stores the opposite project id and inventory-entry id after the direction key. `EXPLAIN QUERY PLAN` on a temporary database built from the current exact schema reports `SEARCH m USING INDEX ... (to_project_id=?)` for inbound and `SEARCH m USING INDEX ... (from_project_id=?)` for outbound. The combined query uses both searches under `UNION ALL`; it no longer scans the movement table. The branches exclude same-project moves on both sides. A regression verifies such a movement is not counted twice. The 100,001-row sentinel and fail-closed behavior remain in place.

The initial OR query still scanned a movement index rather than seeking each project direction. I changed the query to exclusive `UNION ALL` branches after measuring the plan. Plan evidence: `C:/Users/sensei57/AppData/Local/Temp/exact-history-direction-index-plans-f15.log`. The test that exposed the rejected OR plan is `exact-history-direction-index-plan-green-debug-f15.log`.

Schema upgrades accept only exact attested prior snapshots. The fresh exact path recognizes the previous plan and adds the indexes in its existing transaction. Manual, supported-invoice and experimental-invoice disposable roots each add only the same indexes after their prior physical schema and markers match. The legacy startup path creates the indexes after its outbound-transfer migration because that migration can rebuild `inventory_movement` and drop indexes created earlier. Plain and keyed tests cover fresh startup, reopen and index-only upgrades. A malformed same-named index is rejected without repair or other writes. No customer database was opened.

Legacy startup and reopen passed for plain and keyed databases. The first run exposed that the outbound-transfer migration removed indexes created earlier in startup. The index setup now runs after that migration too. A malformed same-named index also fails closed without repair in both modes. The failed first log is preserved as `exact-history-direction-index-legacy-reopen.log`; final log is `exact-history-direction-index-legacy-final3.log`; the earlier passing run is `exact-history-direction-index-legacy-reopen-final.log`.

The exact-history contract suite passed 8 tests, including the accepted 301-source tie, wide-prime cancellation, 4,096-digit fallback rejection, and the 100,000-line stop. Focused inventory history and resource-limit cases passed 5 tests across memory, plain and keyed repositories. Logs: `exact-history-direction-index-contracts-final.log` and `exact-history-direction-index-inventory-final.log`.

Strict TypeScript checking of all 16 changed API source and test files and ESLint on those files exited 0. Logs: `exact-history-direction-index-focused-typecheck-final.log` and `exact-history-direction-index-eslint-final.log`.

Focused proof on Node 22.14.0 (ABI 127):

- Fresh exact schema and plan tests: 13 passed. This includes plain/keyed exact initialization, attested index-only upgrade with preserved movement rows and markers, reattestation, and malformed-index refusal. Log: `C:/Users/sensei57/AppData/Local/Temp/exact-history-direction-index-fresh-schema-tests.log`.
- Manual, supported-invoice and experimental-invoice schema tests: 26 passed. Logs: `C:/Users/sensei57/AppData/Local/Temp/exact-history-direction-index-profile-tests.log`.
- Project-cost SQLite integration: 5 passed. It covers plain and keyed exact totals, both direction plans, same-project exclusion, and cap-plus-one rejection. Log: `C:/Users/sensei57/AppData/Local/Temp/exact-history-direction-index-project-cost-final.log`.
- Legacy schema reopen: plain and keyed cases passed. The first run exposed that the outbound-transfer migration removed indexes created earlier in startup. The index setup now runs after that migration too. The failed first log is preserved as `exact-history-direction-index-legacy-reopen.log`; the passing log is `exact-history-direction-index-legacy-reopen-final.log`.

The temp plan fixture and schema tests do not attest a deployed customer database. No full API suite, API-wide typecheck, or customer-data migration was run.

## Hosted query-plan assertion correction

Hosted review found that the scan assertion used a literal backslash instead of a regex word boundary. Corrected the assertion and added positive indexed-scan and negative indexed-search controls inside the plan regression. A Node22 check against the actual source regex failed before the correction, then passed four scan/search/boundary cases afterward. This is test-only; production indexes and queries are unchanged. The manager lacks installed test dependencies, so the SQLite integration file was not rerun for this correction; current-head CI must execute it.
