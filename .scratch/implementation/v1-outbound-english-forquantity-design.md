# English label for agreed-total quantity

## Scope and risk

- Worktree: `D:/worktrees/tuari_react_hono/t3-1c19fda2-b57ab16a069e9c0e`
- Base: `f69ce9e0f890b8fb4f44f3240e9891892d91e6fc`
- Tier: high-assurance inherited inventory display. The English locale fell back to Arabic for a label in an exact financial source display.
- Mode: `focused-local / CI-final-enforced`, local-only. No hosted acceptance or publication claim.

## Decision

Add the English `exactCommerce.forQuantity` resource with the value `for quantity`. Keep the Arabic resource unchanged. Test the real i18next instance using English with Arabic fallback so a missing English entry fails with the Arabic text rather than passing through a mocked translator.

## Changed files

- `apps/web/src/i18n/resources/en.ts`
- `apps/web/src/i18n/diagnostics-resources.test.ts`
- `.scratch/implementation/v1-outbound-english-forquantity-design.md`

## Review context

This is a bounded locale correction to the previously reviewed outbound source display. The prior three initial reviews at `b2a8a9b924539c35da62a76c5c78db0e5b8741a6` found no actionable findings. Parent-owned review identified and confirmed the missing English key on the current published PR head. The parent owns a fresh combined-delta review and will carry the prior conclusions forward explicitly. No pricing operands, source modes, payment gates, or Arabic strings change.

## Wisdom

Applied `.agents/wisdom/testing/test-mocks-that-return-the-fallback-mask-missing-keys.md`: the regression resolves through real i18next resources, not a mocked `t()` function. The i18n scanner lesson was reviewed; this change adds one explicit locale resource and does not alter scanner classification.
