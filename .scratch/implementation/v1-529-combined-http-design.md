# #529 combined project cost through selected HTTP

Base: `6e61c263d427cfddc4d74b160d0be388753c1a23` on `test/v1-529-combined-cost-local`.
Mode: focused-local / CI-final-enforced, parent supplied. Tier: high assurance because this crosses authenticated Hono transport, exact project money and payroll settlement.

`apps/api/src/app/selected-http.integration.test.ts` already proves salary-only project cost over authenticated JSON HTTP. The combined case approves a 35,000.00 DZD earning through HTTP, writes a 0.10 DZD expense, 0.20 DZD project material invoice and project asset invoice through actual selected-root services, then reads `projectCostGet` through the HTTP helper's `{ json: input }` envelope. The report pins the created project ID, DZD, exact string amounts, each contribution row and independently expected total of 35,020.30 DZD.

The asset invoice places an asset with a 20.00 DZD purchase price directly on the project. Its placement charge contributes 20.00 DZD to project cost. Parked inventory reports the 20.00 purchase value separately; the report total does not add that value a second time. Employee, project, earning, catalog and payroll cash use authenticated HTTP; expense, material invoice and asset invoice use actual selected-root services. This test does not claim every write crosses HTTP. After a 25,000.00 DZD wage cash event through HTTP, a second HTTP cost read parses with the exported `projectCostSchema` and equals the original parsed report.

This adds selected-root transport proof for approved salary, fractional expense, fractional material and asset placement-charge contributions. It does not establish all #529 acceptance, default production-root activation, or release readiness.
