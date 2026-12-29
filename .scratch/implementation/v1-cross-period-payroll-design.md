# Cross-period wage payment proof

Base: `4ef99e8ebc14bf9c78ac39ac92db27e41f5541b4`. Worktree: `D:/worktrees/tuari_react_hono/t3-99d4e7f4-22d6d59a331282ec`, branch `test/v1-cross-period-payroll-local`. Verification mode: `focused-local / CI-final-pending`.

Review tier: reviewable payroll integration scope; use the three-session default because routine adoption is not active. Named risk: the test could encode the wrong inclusive date boundary or fail to prove that an authenticated cross-period payment preserves earning linkage and project labor cost.

The test proves an authenticated wage payment against an approved earning whose inclusive work period ended before payment. It uses a supported ordinary root and real Hono HTTP. Algeria inclusive dates 20 November–15 December 2026 map to `2026-11-19T23:00:00.000Z` through `2026-12-15T22:59:59.999Z`; 20 December maps to `2026-12-19T23:00:00.000Z` for the payment date.

One DZD 50,000 earning is allocated to one project. The test pays DZD 30,000, reads back the unchanged period and payment date, verifies the payment links to the same employee and earning, and checks DZD 20,000 remains. Project labor cost stays DZD 50,000 before and after payment.

Only test and design-note files change. No production behavior, schema, contract or UI changes. This does not add monthly attribution or prorating, and it does not claim permanent deferral or closure of #449. Architecture: no seam moved.
