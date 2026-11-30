# Exact history denominator growth

## Pin

- Worktree: `D:/worktrees/tuari_react_hono/t3-13725eaf-40dd242e7b939546`
- Base: `5511a208234943ebf657d7e0d1b20f0193cf7bf1`
- Finding: valid material history can exceed the 256-digit intermediate denominator limit although its rounded money total is small.
- Tier: elevated money-contract risk. The exact source and one-final-rounding contract remain unchanged.
- Verification: affected local proof; CI remains the final acceptance gate. The worktree has no installed dependencies, so executable Vitest proof is currently blocked pending a frozen install arranged by the parent.

## Diagnosis and design

`sumExactLineHistory` combines each source fraction into one reduced rational. Distinct prime source quantities keep adding independent factors to the common denominator. A Python `Fraction` reproduction of the 100 agreed-total purchases at quantities 101 through 691 gives 100 entries and a final rounded value of `3440.86`; the exact denominator has 257 decimal digits. The current `limited` guard therefore rejects a history whose sources each pass the line checks and whose money result is ordinary-sized.

The function now accumulates conservative lower and upper bounds at 128 decimal places of a minor unit. If both bounds round to the same minor-unit integer, that value is proven to match the exact total's nearest, ties-away-from-zero result. If the bounds straddle a rounding boundary, it falls back to the prior exact rational calculation, retaining exact tie semantics and the existing 256-digit resource guard. Per-line input checks, persisted int64 bounds, document item limits, and writer limits are unchanged.

Vocabulary: an agreed total is authoritative; a transfer values only its selected quantity against that source. `sumExactLineHistory` remains the read-only aggregation interface. Its implementation changes; no module interface or seam moved. Deleting this module would push exact arithmetic and rounding rules into both inventory contribution and project-cost callers, so the shared contract remains useful.

## Scope and proof

Changed files:

- `packages/contracts/src/exact-money.ts`
- `packages/contracts/src/exact-money-history.test.ts`
- `apps/api/src/modules/project-cost/adapters/sqlite-exact-project-cost.repository.test.ts`
- `.scratch/implementation/exact-history-design.md`

The direct contract regression uses all 100 primes from 101 through 691 and asserts `3440.86`. The selected-schema integration regression creates each agreed-total purchase, transfers one unit, and checks both `getProjectContribution` and `ProjectCostService` return `3447.53`, including the existing `6.67` material balance. Existing tests retain negative ties, wide totals, malformed report inputs, int64 bounds, document caps, and large-history behavior.

Attempted red-first command: `node_modules/.bin/vitest run packages/contracts/src/exact-money-history.test.ts --reporter=verbose`. It could not start because `node_modules/.bin/vitest` is absent (exit 127). No dependency installation was run. `pnpm` is available, but the worktree has no `node_modules`; the available runtime is Node `v26.13.1`, not the required Node `22.14` / ABI `127`. The repository pins Vitest `5.1.0`, and the workspace manifests pin the contracts and API test/typecheck tools. The parent must arrange `pnpm install --frozen-lockfile` under Node 22.14 before executable red/green and integration proof.

A standalone Node BigInt check of the fixed-scale interval arithmetic returned 100 primes, last prime 691, and identical rounded bounds of 344086 minor units (`3440.86`). This validates the proposed arithmetic only; it does not replace execution of the TypeScript tests. After the frozen install, run the contracts history test, the exact project-cost adapter integration test, and the affected contracts/API typechecks.

Wisdom search: `sumExactLineHistory`, denominator growth, resource limits, and project contribution returned no matching lessons. The sole search hit was a process lesson about resolving concurrent wisdom edits and does not apply. Architecture: no seam moved.
