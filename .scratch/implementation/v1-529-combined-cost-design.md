# #529 exact combined project-cost regression

Base: `92cd339b1a18ca07fb35a6a1d1f3fa6e13a15905` on `test/v1-529-combined-cost-local`.
Mode: focused-local / CI-final-enforced, as supplied by the parent. Tier: high assurance because the regression crosses exact money, inventory attribution and payroll settlement.

`apps/api/src/modules/project-cost/adapters/sqlite-exact-project-cost.repository.test.ts` already had one native SQLite scenario that combines an approved 35,000.00 DZD earning, 100.10 DZD expense, net 6.67 DZD material charge and 20.00 DZD asset charge. The independent expected total is 35,126.77 DZD. It creates actual financial dependencies, writes the earning, expense, material movements, asset purchase and payroll events, then reads through `ProjectCostService` and the exact SQLite project-cost adapter. It compares the inventory service's material and equipment contributions with the cost report. After recording 25,000.00 DZD wage cash, a 5,000.00 DZD advance, a 2,000.00 DZD offset and a 1,000.00 DZD repayment, the test asserts the complete cost report equals its earlier value.

The small missing assertion was the report's project identity. The test now pins `before.projectId` to `project`; it does not duplicate the combined case or change production code. The selected HTTP salary case remains separate transport proof and is not represented as combined-cost HTTP coverage.

The exact-money meaning follows `docs/adr/0001-exact-money-contract.md`: exact source amounts remain separate from cash settlement; no currency conversion is involved. The scenario keeps material contribution at 6.67 DZD after the 1 DZD outbound movement from the 10 DZD material purchase, and keeps the 20 DZD asset charge as its own contribution.

Remaining #529 acceptance is not claimed. This proves the combined service-level regression at the exact SQLite seam only. It does not prove selected-root HTTP transport for all four contributions, production-root activation, or full issue acceptance.
