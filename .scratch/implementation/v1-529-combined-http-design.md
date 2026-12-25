# #529 combined project cost through selected HTTP

Base: `6e61c263d427cfddc4d74b160d0be388753c1a23` on `test/v1-529-combined-cost-local`.
Mode: focused-local / CI-final-enforced, parent supplied. Tier: high assurance because this crosses authenticated Hono transport, exact project money and payroll settlement.

`apps/api/src/app/selected-http.integration.test.ts` already proves salary-only project cost over authenticated JSON HTTP. The new case adds one combined report through that same selected root. It approves a 35,000.00 DZD earning through HTTP, writes a 0.10 DZD expense and 0.20 DZD project material invoice through the root's real financial services, then reads `projectCostGet` through the HTTP helper's `{ json: input }` envelope. The response pins the created project ID, DZD, exact string amounts, contribution rows and independently expected 35,000.30 total.

The source writes are intentionally mixed. Employee, project, earning, material catalog and payroll cash use authenticated HTTP; expense and material invoice use actual selected-root services. This test does not claim every write crosses HTTP. After a 25,000.00 DZD wage cash event through HTTP, a second HTTP cost read equals the original report exactly.

This adds selected-root transport proof for approved salary, fractional expense and fractional material contribution. It does not add an asset-charge contribution to this HTTP case and does not establish all #529 acceptance, default production-root activation, or release readiness.
