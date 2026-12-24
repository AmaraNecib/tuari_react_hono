# #527 selected-root HTTP acceptance: reference, earning and cash

Base: `7eb27749e478c9a80dde3002daf4f9d86af5a416` (`develop`).
Worktree: `D:/worktrees/tuari_react_hono/t3-ecdddc67-d8a7a5942357b57d`.
Scope: test-only selected-root HTTP/RPC acceptance. High assurance because it protects exact payroll obligations and project labor attribution. Verification mode supplied by parent: `focused-local / CI-final-enforced` (effective ruleset 26837184; CI acceptance app 15368). Local evidence does not claim hosted acceptance.

## Contract and seam

The real Hono app and selected fresh-exact dependency root accept an authenticated owner session. The new case creates an employee with a `30000.00` monthly reference, explicitly approves `35000.00` for one project, and records `25000.00` cash against that earning with no offset. Selected-root HTTP/RPC responses must preserve the reference at `30000.00`, report `10000.00` wages owed, and attribute exactly `35000.00` labor cost to the named project and employee. The independent literal values come from the supplied worked example; the test does not recalculate production arithmetic or query repositories.

The seam remains `createApp(root).request()` via the existing `{ json: input }` RPC helper. No service or repository is mocked. Existing selected-root offset coverage and its `8000.00` result remain unchanged. Legacy `employee_salary_payment` is retired; this case does not seed or convert that table.

## Design and proof limits

The reference salary is metadata, the approved earning is the labor-cost source and payable obligation, and cash is settlement only. No schema, public contract, production behavior, or interface changed; architecture: no seam moved. Applied matching wisdom: use real HTTP/RPC wire envelopes and pin money as exact strings with independent literals. No matching selected-root/payroll wisdom topic was found in the testing index.

The first focused test attempt hit missing `@tuari/contracts` dist. A JavaScript-only `tsup` execution prerequisite was then built without declarations. Under both Node 26 and Node 22, all three selected HTTP cases reached setup and stopped before assertions because the installed plain `better-sqlite3` native binding is absent. The Node 26 lifecycle install also failed because the Windows SDK is missing; no native compilation or driver substitution was attempted. A first attempt used unsupported Vitest `--minWorkers`; it is preserved separately. The test therefore passed no behavioral assertions. Changed-file ESLint passed. API typecheck was attempted and failed because the allowed JavaScript-only contracts prerequisite has no `.d.ts`; diagnostics are downstream `TS7016` and resulting implicit-any/type errors across the API, not a usable check of this test. A contracts declaration build was not run, per scope. This environment blocker must remain explicit for parent review.

Raw logs: `.scratch/reviews/v1-527-selected-http-acceptance/` (`focused-test-precommit.log`, `focused-test-committed.log`, `typecheck.log`, `expected-red.log`). The latest focused test ran on Node 22.14.0 and exited 1 with three setup failures before assertions. Changed-file ESLint exited 0. API typecheck exited 2. `git diff --check` exited 0 before commit. No database was opened successfully. No hosted checks, review lenses, CI acceptance, or issue closure are claimed. Parent owns the three required review lenses and remaining gates.
