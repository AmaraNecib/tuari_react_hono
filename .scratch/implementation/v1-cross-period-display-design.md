# V1 cross-period payroll display

## Scope

Worktree: `D:/worktrees/tuari_react_hono/t3-75ec71df-cd2062e213997dc9`

Base: `662c6b25e026639a10e54e41ccae70396ab258b1`

Verification mode: `focused-local / CI-final-enforced`; CI acceptance is parent-owned.

The UI must make an approved earning from 20 November through 15 December legible as one earning. Its approved amount is 50,000.00 DZD. A 30,000.00 DZD wage allocation paid on 20 December must remain linked to that earning, and the remaining amount must show as 20,000.00 DZD. No month attribution or salary-period behavior is in scope. The UI regression adds a separate 5,000.00 DZD advance portion to the same 35,000.00 DZD cash record so it can distinguish the cash total from the 30,000.00 DZD wage allocation.

## Finding and interface

The owner's real-browser check on base `662c6b25e026639a10e54e41ccae70396ab258b1` found the selector showing `2026-11-19` for the 20 November local start. The stored instant is `2026-11-19T23:00:00.000Z`, so slicing its UTC date shifts the business day back one day. The selector also hid the end date and approved total. Cash history showed the payment date and total but omitted `wageAllocations`, so a payment outside the earning interval had no visible link to its earning. The payroll output already carries the earning period, total, remaining amount, employee ID and each allocation's source ID and exact amount.

Keep the existing `EmployeePayrollPanel` interface and query data. Format both earning endpoints with the existing Algeria-time formatter and user's date order. Format approved and remaining amounts with the shared exact-money formatter and money-grouping preference. In cash history, render each allocation's exact amount and, for a matched earning source, its full formatted interval. If the earning is absent from the current response, retain the cash record without inventing a date or label. No data model, API or persistence changes.

## Proof

The mounted RTL regression uses UI-mocked API output for the Algeria-boundary instants `2026-11-19T23:00:00.000Z` through `2026-12-15T22:59:59.999Z`. It checks both grouped and plain money preferences and two date orders. Its complete-summary fixture has two known earnings and cash records whose allocation, advance and summary totals reconcile with exact `Money` arithmetic. A separate partial-response test covers an allocation whose earning ID is absent: the aggregate reports 2,000.00 DZD approved, 1,500.00 DZD paid and 500.00 DZD owed, while the earning list intentionally omits that earning. Assertions target each allocation row, matched period and missing-period behavior. This proves presentation only, not persistence. The display test failed against the old raw wire-amount label, then passed after using the shared formatter. Existing request identity and pending-intent code was not changed.

## Design assessment

Vocabulary: an earning is an approved dated amount; a cash record is a dated payment; a wage allocation links part of that payment to an earning by source ID. They remain separate records.

The component already owns the necessary source data and presentation, so no seam moves. The mounted test checks user-visible option text and allocation rows. Review findings: the selector now uses the existing exact-money grouping preference; the allocation amount is checked in its own row against a distinct cash total; valid source IDs map to their own earning periods, and an unmatched source has no invented period. Applied lesson: `.agents/wisdom/architecture/a-shared-calendar-day-must-be-attributed-once-half-open-windows-plus-per-key-de-dup.md` is not applicable; this change displays existing dates and does not derive date coverage or attribution.
