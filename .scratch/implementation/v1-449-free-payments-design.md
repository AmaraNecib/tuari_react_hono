# #449 free same-month payroll payments

Base: `5541469e7a4909976d2283b0b3cf8fe306bbd724` on `test/v1-449-free-payments-local`.

Mode: focused-local / CI-final-enforced, parent supplied. Tier: high assurance because each successful cash request changes worker balances.

## Acceptance and boundary

This test's acceptance is that one worker can receive two separate payments in one month. Payment date, worker, approved earning allocation and amount remain recorded for the owner-approved shared monthly view. Do not impose one payment per worker/month or a matching uniqueness constraint. Keep reference salary separate from approved earnings and recorded cash; no test or UI path may infer earned wages from the reference value.

No valid same-month proof existed in the mounted panel tests. Existing panel cases sent one cash request, or retried the same frozen request ID after a lost response. Those retries do not prove two intentional payments.

## Test seam

`apps/web/src/features/employees/employee-payroll-panel.test.tsx` mounts the real `EmployeePayrollPanel` and mocks `useRecordEmployeePayrollCashMutation`. The new case sends `2,000.00` on November 18 and `3,000.00` on November 19 for `employee-1` against the same approved earning. It checks both successful mutation responses, distinct request IDs, same employee, exact amount, wage allocation and submitted payment date. The fixture has `referenceSalary: null`; it cannot stand in for a monthly liability.

This is mounted UI proof at a mocked API boundary. It proves the current panel submits two intentional same-month payments and clears each successful pending intent. It does not prove backend persistence or a monthly report. No production, schema, contract, API or monthly-view code changes.

## Product-direction note

The owner's [2026-11-09 decision](https://github.com/AmaraNecib/tuari_react_hono/issues/449#issuecomment-6749438662) states: "build option 2 now, one monthly salary view for everyone" and "This supersedes the older undecided/C-only presentation wording above." This is product-direction approval, not final UI merge approval. #449 requires one shared monthly salary view for everyone, with no display-preference setting now. The view must use explicitly approved earnings, payments and remaining wages under #427, preserve advances and opening balances separately, and allow multiple payments. Cross-month attribution and late-payment assignment still require specification before implementing that view. This change proves only repeat-payment dispatch; it does not implement or complete the approved monthly feature.

Architecture: no seam moved. Applied wisdom: a retry with the same request ID is not proof of two distinct intentional writes. Excluded from this test-only scope: the approved monthly presentation, its unresolved attribution rules, and any inference of liability from reference salary.
