# #449 free same-month payroll payments

Base: `5541469e7a4909976d2283b0b3cf8fe306bbd724` on `test/v1-449-free-payments-local`.

Mode: focused-local / CI-final-enforced, parent supplied. Tier: high assurance because each successful cash request changes worker balances.

## Acceptance and boundary

The current acceptance is that one worker can receive two separate payments in one month. Payment date, worker and amount remain recorded so a future monthly balance can be derived. Do not impose one payment per worker/month or a matching uniqueness constraint. Keep reference salary separate from approved earnings and recorded cash; no test or UI path may infer earned wages from the reference value.

No valid same-month proof existed in the mounted panel tests. Existing panel cases sent one cash request, or retried the same frozen request ID after a lost response. Those retries do not prove two intentional payments.

## Test seam

`apps/web/src/features/employees/employee-payroll-panel.test.tsx` mounts the real `EmployeePayrollPanel` and mocks `useRecordEmployeePayrollCashMutation`. The new case sends `2,000.00` on November 18 and `3,000.00` on November 19 for `employee-1` against the same approved earning. It checks both successful mutation responses, distinct request IDs, same employee, exact amount, wage allocation and persisted request date. The fixture has `referenceSalary: null`; it cannot stand in for a monthly liability.

This is mounted UI proof at a mocked API boundary. It proves the current panel submits two intentional same-month payments and clears each successful pending intent. It does not prove backend persistence or a monthly report. No production, schema, contract, API or monthly-view code changes.

## Product-direction note

This change implements only the repeat-payment acceptance shared by #427 and #449. It adds no monthly view or preference. The live #449 issue also has an owner comment dated 2026-11-09 approving one shared monthly view, which conflicts with the parent-provided description that the future view remains undecided. This test does not settle that product-direction discrepancy; the parent/owner should reconcile it before using future-view status in release accounting.

Architecture: no seam moved. Applied wisdom: a retry with the same request ID is not proof of two distinct intentional writes. Excluded: all future monthly presentation and reference-salary liability behavior.
