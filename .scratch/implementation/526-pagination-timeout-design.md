# Inventory pagination timeout

Base: `7eb27749e478c9a80dde3002daf4f9d86af5a416`.
Target head: the commit adding this note and changing the inventory pagination test; its exact SHA is recorded in the ignored verification report.
Worktree: `D:/worktrees/tuari_react_hono/t3-04a5ffd1-ed895bc12502eccc`.
Mode: focused-local / CI-final-enforced, local-only.

## Finding

The plain pagination case times out during fixture construction, before its read path can account for the 30-second limit. The source test creates 120 purchases through `createInvoiceGroup` and 12 sales through `createOutboundTransfer`. An instrumented Node22 probe measured 30,322.88 ms for the 120 purchase writes, 3,825.27 ms for the 12 sales, and 171.05 ms for schema/service setup. Fixture setup alone takes about 34.3 seconds.

The same probe measured all 35 pagination and filter reads at 2,286.43 ms: 1,014.77 ms loading candidates, 487.61 ms validating outbound debt originals, 655.29 ms hydrating display rows, and 128.79 ms of remaining service work. The first page took 107.55 ms. These timings do not show a pagination or hydration regression.

## Change

Keep the 120 purchase rows, 12 live outbound sales, all existing summary/filter/error assertions, and the test's 30-second timeout. Build the purchase read fixture with `SqliteExactInventoryRepository.saveGroup`, `saveEntry`, and `saveBalance` inside one outer fixture transaction. Keep outbound sales on `createOutboundTransfer`, since the history assertions depend on their real linked debt records. This test covers the persisted history read path, not purchase creation or aggregate commit behavior.

An ignored probe using repository-seeded purchase rows measured all 120 group/entry/balance writes at 444.50 ms in six batches of 20. The 12 original outbound service writes took 4,843.35 ms. The 35 read calls took 2,601.66 ms: 1,142.69 ms candidate loading, 519.63 ms debt validation, 802.83 ms display hydration, and 136.50 ms remaining service work. The probe preserved the 132-row total and exact wide summary.

## Proof boundary

Before the edit, the plain pagination test timed out at its explicit 30-second limit. After the edit, the same exact `plain:` test passed with its unchanged 30-second timeout: 1 passed, 70 skipped, exit 0, 21.25 seconds Vitest time. The targeted API test-file TypeScript check passed with the same source alias used by the focused test. ESLint passed for the changed test file. The unaliased API-wide `tsc --noEmit` remains blocked by missing `@tuari/contracts` dist and unrelated existing diagnostics; it did not report an error at the changed test lines.

No production interface or financial behavior changed. Memory, keyed and unrelated plain service passes were not rerun. The current verification commit and any independent-review boundary are recorded in the handoff report.
