# Manual debt settlement copy

Base: `662c6b25e026639a10e54e41ccae70396ab258b1`. Scope is limited to exact-debt settlement labels and a mounted UI regression. This is a copy correction, not a financial behavior change.

## Decision

Name the action as settlement of eligible manual entries. State that inventory-, invoice-, and payroll-owned entries remain unchanged, and that the account balance may not reach zero. Use the same scope in Arabic and English.

Keep the existing producer ownership and eligibility checks, routes, request shape, and mutation path intact. An account may contain both manual and producer-owned entries; the UI must not imply that its generic settlement clears the entire account.

## Vocabulary

- **Manual entry:** an eligible debt entry without a producer owner, target entry, or correction link.
- **Producer-owned entry:** a debt entry owned by inventory, an invoice, or payroll. Generic manual settlement leaves it unchanged.
- **Account balance:** the aggregate can remain nonzero after eligible manual entries are settled.

These terms describe current behavior. This task does not redefine eligibility or ownership.

## Proof

The mounted mixed-account test supplies a `0.03` manual entry and a `150.15` inventory-owned entry in a `150.18` account. It checks the manual-only copy, confirms the producer-owned ledger row still renders with its `150.15` remaining amount, and verifies the settle command targets the selected account with a generated request ID. The command hook is mocked; the test does not claim a persisted settlement. This test uses a 15-second local timeout because the full page mount exceeded Vitest's 5-second default in repeated runs (5.3 to 8.3 seconds); no global timeout changed.

Validation is limited to the focused test, changed-file lint, and the repository's locale-key check. A full web typecheck was attempted but cannot serve as proof here: workspace contract declarations and dependencies are unavailable, and it reports failures across unrelated API and web files. No browser, live financial database, full test suite, build, backend/schema change, or publication is in scope.
