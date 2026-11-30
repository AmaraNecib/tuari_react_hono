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

The fallback now derives its digit budget from the exact input terms. Let `D` be the sum of the decimal digit counts of all reduced input denominators, `N` the largest numerator digit count, and `C` the digit count of the term count. A common denominator is no larger than the product of the input denominators, so it has at most `D` digits. The absolute summed numerator is no larger than that product times the sum of input numerator magnitudes, which has at most `D + N + C + 1` digits. The implementation uses `D + N + C + 2` as a conservative bound for intermediates and final rounding. This bound grows only with accepted input size; it adds no fixed history-count or aggregate-denominator rejection threshold.

The existing 256-digit `limited` default still applies when parsing source fractions and to the conservative history-magnitude checks. Only the ambiguous exact fallback receives the derived budget. Source modes, input bounds, persisted int64 limits, document limits, writer limits and one-final-rounding behavior are unchanged. The fallback can use more CPU and memory when a valid history has many distinct denominators. That cost is proportional to the actual exact operands; the code does not claim a constant-time bound for an unbounded iterable.

Vocabulary: an agreed total remains authoritative; a transfer values only its selected quantity against that source. `sumExactLineHistory` remains the read-only aggregation interface. Its implementation changes; no module interface or seam moved. Keeping this shared module avoids duplicating exact arithmetic and rounding rules in inventory contribution and project-cost callers.

## Changed files

- `packages/contracts/src/exact-money.ts`
- `packages/contracts/src/exact-money-history.test.ts`
- `apps/api/src/modules/inventory/inventory-exact.service.test.ts`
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

## Follow-up proof at the combined head

Runtime remained explicit Node `22.14.0` (ABI `127`). No dependency or package files changed. The final source edit keeps the fast interval path and removes the fixed 256-digit cap only from ambiguous-history fallback arithmetic. The digit budget is an upper bound derived from accepted source denominators and numerators, not an accepted-history limit.

- Red: the 301-term exact tie failed with `Exact calculation resource limit exceeded`. Log: `C:/Users/sensei57/AppData/Local/Temp/exact-history-audit301-red-7a640c4a.log`.
- Red: the distinct-large-denominator cancellation failed with the same error. Log: `C:/Users/sensei57/AppData/Local/Temp/exact-history-review-cross-cancel-red-7a640c4a.log`.
- Contract proof: 39 tests passed across `exact-money.test.ts` and `exact-money-history.test.ts`. This includes both reported constructions, the 100-prime history, sign symmetry at half-unit ties, existing input rejection and one-final-rounding cases. Log: `C:/Users/sensei57/AppData/Local/Temp/exact-history-contract-final-7a640c4a.log`.
- Inventory proof: 2 focused tests passed, 68 skipped by name filter. The 301 source lines were accepted through batched invoice writes; the memory repository fixture supplied the corresponding transfer rows. A separate wide-denominator case exercises the public transfer writer. Log: `C:/Users/sensei57/AppData/Local/Temp/exact-history-inventory-final-7a640c4a.log`.
- SQLite contribution and project-cost proof: 2 schema variants passed. Accepted source entries feed `getProjectContribution` and `ProjectCostService`; the test inserts transfer rows transactionally to isolate aggregation from hundreds of service calls. Both report `6.85`, which includes the pre-existing exact `20/3` DZD material history, the 18 source totals, and the half-cent source before one final rounding. Log: `C:/Users/sensei57/AppData/Local/Temp/exact-history-sqlite-final-7a640c4a.log`.
- Contracts typecheck, focused API test-file typecheck, and ESLint on the four changed TypeScript files each exited 0. Logs: `exact-history-typecheck-contract-final-7a640c4a.log`, `exact-history-typecheck-api-final-7a640c4a.log` and `exact-history-eslint-final-7a640c4a.log` in the same Temp directory. The contract package build also exited 0; log: `exact-history-adaptive-contracts-build-7a640c4a.log`.

Fixture development had two discarded approaches. One 301-entry invoice request exceeded the existing 262,144-character aggregate JSON limit, so the test now batches accepted source writes. Running 301 separate in-memory transfer transactions exceeded a 60-second test timeout because the repository snapshots aggregate state; that is why the focused case seeds movement rows through the repository fixture. The failed logs remain in Temp. These are test-harness constraints, not changes to production limits.

This proof does not claim every finite iterable will fit available machine resources. It proves that fallback arithmetic no longer rejects a history solely because its reduced intermediate denominator exceeds 256 digits. Operand size still bounds each exact calculation; overall runtime and memory grow with the history.
