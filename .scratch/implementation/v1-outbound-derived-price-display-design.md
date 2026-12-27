# Outbound derived-price source display

## Scope

- Worktree: `D:/worktrees/tuari_react_hono/t3-1c19fda2-b57ab16a069e9c0e`
- Base: `03e7c0f21169681ed85e27e3e6889f8f72c3284c`
- Verification: `focused-local / CI-final-enforced`, local-only. No publication or hosted acceptance claim.
- Review tier: high-assurance financial representation. A derived-price snapshot showed only its original total beside the transferred quantity, which could make a source total appear to price the outbound line.

## Decision

Keep the outbound quantity distinct and label it as transferred quantity. For derived-price snapshots, show the exact source total and original quantity with explicit source labels; do not calculate a rounded unit price or line amount. For agreed-total snapshots, show the agreed total with its own source quantity, never treating it as an original quantity. Discriminate the source mode explicitly. Label explicit unit-price snapshots as unit prices. Distinguish a missing price from a recorded zero. Keep debt/payment actions gated by the existing debt fields; the display does not create a payment action for gifts.

## Changed files

- `apps/web/src/features/inventory/inventory-exact-page.tsx`
- `apps/web/src/features/inventory/inventory-exact-equipment.test.tsx`
- `apps/web/src/i18n/resources/ar.ts`
- `apps/web/src/i18n/resources/en.ts`
- `.scratch/implementation/v1-outbound-derived-price-display-design.md`

The actual `ExactInventoryPage` renderer is the test seam. The fixture covers derived total `1.00` / original quantity `3` / outbound quantity `0.25`, agreed total `12.34` for quantity `2`, explicit zero unit price, no recorded price, a wide exact total, and a sale debt action while gifts remain without payment actions.

## Local proof

Focused test: `node.exe ../../node_modules/.pnpm/vitest@5.1.0_@opentelemetry_238ce4edc83c8feca9e8e1069b51755d/node_modules/vitest/vitest.mjs run src/features/inventory/inventory-exact-equipment.test.tsx -t 'shows outbound price source meaning'` from `apps/web`; exit 0, 1 passed / 5 skipped, 36.56s. Raw output: `.scratch/reviews/v1-outbound-derived-price-display/green-focused-final-3.log`.

Initial affected ESLint: exit 0, no diagnostics. Raw output: `.scratch/reviews/v1-outbound-derived-price-display/eslint-final.log`. I18n key check: `node.exe tests/i18n-keys.test.mjs`; exit 0, 8 passed, 21.72s. Raw output: `.scratch/reviews/v1-outbound-derived-price-display/i18n-keys-final.log`. `git diff --check` passed. The bounded correction's exact-SHA verification and earlier typecheck failures are recorded in the ignored receipt `.scratch/reviews/v1-outbound-derived-price-display/b2a8a9b9-verification.md`.

## Bounded correction

A strict affected typecheck exposed that the source union also permits `agreed-total`, which has no `originalQuantity`. The renderer now has explicit mode branches; the agreed-total branch shows `total` for its declared `quantity`. A mounted fixture covers this reachable contract shape. It changes no producer or financial calculation.

## Constraints

No contract/API, pricing, stock, debt, purchase-cost, or report changes. No package changes, dependency downloads, builds, full suites, browser runs, publication, or hosted claims. Parent owns the three review lenses and actual UI retest.

## Wisdom

Applied the exact-money glossary: a derived price remains its source total and original quantity, not an independently agreed approximation. No matching derived-price display wisdom existed in the scoped wisdom search. No wisdom file was changed.
