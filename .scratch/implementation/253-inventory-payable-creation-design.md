# Exact inventory payable creation

## Authority and scope

Controller authorization settles the previously missing internal operation and reuse invariant. Canonical tree is `D:/worktrees/tuari_react_hono/t3-2e888cce-5596fda057860e14`, branch `test/inventory-percentage-coverage`, base `34b78ec8d67a480afbee18d51e98311a1fa4735d`. This manager is the sole writer. Scope is one internal inventory purchase payable operation, its CompanyService forwarding method, inventory caller and focused regression tests. No publication is authorized.

Reachable money behavior requires High-assurance review with separate debate, test-audit and code-review sessions at a frozen committed head. Same-family separate-session review has standing owner approval when optional OpenCode is unavailable. No generic writer, published contract, schema, grant, historical rebalance, tolerance, rounding or coverage-policy change is allowed.

## Domain and seam

An invoice remainder belongs to one purchase. A payable account aggregates purchases and may already contain a debit, zero balance or credit. Reuse must add this invoice's exact remainder to the exact prior account balance, never replace the account with the remainder.

`createInventoryPayable` accepts the already validated gross and paid Money values plus supplier, date and audit notes. Finance owns account lookup, date validation, gross OPENING or ADJUSTMENT, initial PAYMENT, final balance/status and their transaction. Inventory remains responsible for canonical percentage payment and the enclosing invoice transaction. Existing generic debt methods remain byte-for-byte unchanged.

The operation reads prior state inside the existing synchronous repository transaction. The current adapter uses `runSyncTransaction`, including nested savepoints on the shared connection. No async callback, independent database connection, or hand-rolled transaction is introduced. It returns a freshly read account. Gross and payment entries retain their separate signed amounts, running balances, INVOICE_DRIVEN reason and audit attribution.

Existing Money parses prior numeric storage as its decimal string without rounding. A prior balance that Money cannot represent must fail before writes; this operation must not repair historical data. This is an implementation refusal, not authority to invent a historical conversion policy.

## Expected results

For gross 0.05 at 50 percent, existing rounding yields paid 0.03 and invoice remainder 0.02. A new payable stores exactly 0.02. Reuse examples are prior 0.01 -> 0.03, prior 0 -> 0.02 and prior -0.02 -> 0. OPENING/ADJUSTMENT stores gross +0.05; PAYMENT stores -0.03. The old gross/payment binary writer is not used on this creation path.

## Verification

Use focused-local / CI-final-enforced based on the refreshed active ruleset 26837184: strict CI acceptance from app 15368, no bypass actors, current user cannot bypass. This is separate from future current-head CI acceptance; no merge is authorized. Workflow and activation documents were read. Their historical pending wording does not negate independently observed effective rules.

Saved original red evidence remains in `.scratch/reviews/253-percentage-debt-01`; do not replay it just to change reporters. New reused-account red proof fails all three cases under unchanged production. Focused green, raw results, source hashes and commands live in ignored `.scratch/reviews/253-payable-operation-01`.

Prove stored and fresh-adapter reread balances, new and reused audit, 0/100 percent and adjacent worked examples, standalone finance rollback after each gross/payment/final-account write, enclosing-invoice rollback and backdated refusal. Run affected generic debt, finance coverage, inventory and selected HTTP integration cases plus scoped lint and typecheck. Full suites/builds remain CI-final. Post-commit proof names the exact head; no evidence-only commits.

Applied lessons: nested runSyncTransaction savepoints compose across inventory/company, and transactions remain synchronous. Existing adapter transaction/lock discipline is reused rather than expanding its scope. Native SQLite dependencies remain lane-local under the existing Node 22 setup. No wisdom is written in this lane.

## Owner-approved consumer registration for #651

Owner message `18178a5d-6ac0-4fce-b98e-30c716d9bdf4` at `2026-11-28T15:37:11.624Z` approves only registering `apps/api/src/modules/company/finance.service.ts` in the existing exact-money consumer inventory. The CEO recorded this as #651-only authority, not #615 or #175 approval. Preserve strict list equality and all prior entries; prove that one unauthorized extra consumer still fails. This registration changes no runtime, schema, Money semantics, tolerance or coverage policy and grants no merge authority.

Before that bounded registration, the publication branch integrated current `develop` at `fe5ea945057345c7dc140a71f36b3ebdf6b5b174` through an ordinary merge. Its incoming delta is the already accepted six-source coverage include configuration and design only. This branch authors no coverage change; upstream inclusion is not claimed as new financial proof. Existing payable runtime, tests and contracts inputs remain unchanged. Original contracts import-guard failure is retained; affected guard proof and a fresh combined-delta review gate the corrected publication head. Current-head CI remains a separate mandatory gate.
