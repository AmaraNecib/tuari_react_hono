# V1 cross-period payroll display

## Scope

Worktree: `D:/worktrees/tuari_react_hono/t3-75ec71df-cd2062e213997dc9`

Base: `662c6b25e026639a10e54e41ccae70396ab258b1`

Verification mode: `focused-local / CI-final-enforced`; CI acceptance is parent-owned.

The UI must make an approved earning from 20 November through 15 December legible as one earning. Its approved amount is 50,000.00 DZD. A distinct cash payment of 30,000.00 DZD on 20 December must remain linked to that earning, and the remaining amount must show as 20,000.00 DZD. No month attribution or salary-period behavior is in scope.

## Finding and interface

The owner's real-browser check on base `662c6b25e026639a10e54e41ccae70396ab258b1` found the selector showing `2026-11-19` for the 20 November local start. The stored instant is `2026-11-19T23:00:00.000Z`, so slicing its UTC date shifts the business day back one day. The selector also hid the end date and approved total. Cash history showed the payment date and total but omitted `wageAllocations`, so a payment outside the earning interval had no visible link to its earning. The payroll output already carries the earning period, total, remaining amount, employee ID and each allocation's source ID and exact amount.

Keep the existing `EmployeePayrollPanel` interface and query data. Format both earning endpoints with the existing Algeria-time formatter and user's date order, then show the approved total and remaining amount in the selector. In cash history, render each allocation's amount and, for a matched earning source, its full formatted interval. If the earning is absent from the current response, retain the cash record without inventing a date or label. No data model, API or persistence changes.

## Proof

Add a mounted RTL regression with UI-mocked API output for the Algeria-boundary instants `2026-11-19T23:00:00.000Z` through `2026-12-15T22:59:59.999Z` and a December 20 cash record allocated to that earning. Assert the localized full interval, approved amount, separate payment date and amount, remaining amount, and the matched allocation-to-earning period. The test proves rendering only, not persistence. The exact regression failed against the old start-only selector, then passed after the localized full-period display was restored. Preserve existing request identity, pending/retry and action tests.

## Design assessment

Vocabulary: an earning is an approved dated amount; a cash record is a dated payment; a wage allocation links part of that payment to an earning by source ID. They remain separate records.

The component already owns the necessary source data and presentation, so no seam moves. The focused test crosses the public mounted component interface and checks user-visible text, not private helpers. Applied lesson: `.agents/wisdom/architecture/a-shared-calendar-day-must-be-attributed-once-half-open-windows-plus-per-key-de-dup.md` is not applicable; this change displays existing dates and does not derive date coverage or attribution.
