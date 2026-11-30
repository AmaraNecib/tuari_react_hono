# Inventory cross-cache invalidation

## Pin

- Worktree: `D:/worktrees/tuari_react_hono/t3-2426b839-a0e8ee10edf3c848`
- Branch: `t3/2426b839`
- Base: `2e73cc79e820fcb9c78d06a698124b6459b5f9a0`
- Verification: `focused-local / CI-final-pending`
- Tier: elevated, because inventory actions can change financial balances and settlement reads.

## Finding

> **Saved balances stay stale**
>
> Inventory writes refresh only the inventory client's `exact-commerce` cache. Debt balances, settlement candidates and transfer history use separate keys. For example, open a debt showing 100, pay 40 from the purchase screen, then return within the 30-second `staleTime`: the debt can still show 100 without fetching again.
>
> Refresh the affected debt, settlement and history keys after successful inventory writes. This is nonblocking, but it leaves users looking at old amounts immediately after a save.

Confirmed at the pinned base. The shared `useExactCommerceMutation` knows a generic command and the inventory client's exact-commerce cache scope. Exact debt keys carry their own client scope, manual settlement keys put owner at index 3, exact debt keys put it at index 4, and transfer-history keys put it at index 2.

## Design

Keep the generic commerce hook independent of inventory and debt modules. Add an optional success callback to its interface; the inventory hook supplies its domain invalidator and action kind. The existing owner-scoped exact-commerce invalidation remains unchanged.

The inventory invalidator matches the saved owner at each namespace's actual index. It refreshes exact-debt summaries/details and settlement candidates/history for `recordPayment`, `recordOutboundPayment`, invoice creation with `createDebt: true`, and outbound creation with a positive `debtAmountDzd`. It refreshes filtered and location transfer history for invoice creation, outbound creation, both payment actions, and asset or consumable transfers. It skips cross-cache debt, settlement and history invalidation for charge updates/voids. The existing exact-commerce cache still invalidates on every successful inventory command. Failed commands never reach either success invalidation.

`invalidateExactInventoryDebtQueries` keeps its prior broad inventory-view/history behavior for settlement callers; inventory actions pass refresh flags so stock/transfer-only commands do not invalidate unrelated invoice and outbound views. For commerce views the callback excludes the triggering client's numeric scope at query-key index 3, because the generic mutation already awaited that owner's refresh. Other client scopes still refresh. Settlement callers omit the scope and retain their prior full refresh. The transfer-history key factory is exported for tests and consumers that need its canonical keys.

This is cache lifecycle work, not a domain-model or financial-rule change. The invalidation module remains beside inventory actions, where action kinds are known. It does not make the generic hook import inventory or debt code.

## Proof seam

Use a real `QueryClient`, `useExactInventoryAction`, and the application's session query key. Mount the actual exact-debt read hooks and query entries using the settlement and transfer-history key factories. Keep 30-second freshness in the fixture. Verify a successful payment refreshes active reads to 60 after cached 100, marks inactive owner entries stale before remount, and leaves other-owner and unrelated entries untouched. Also prove failure does not invalidate, charge actions do not refetch debt/settlement reads, and transfer-producing actions refresh filtered and location history.

## Applied lessons

- `testing/a-too-broad-invalidation-fallback-masks-a-broken-key`: use explicit owner-position checks; do not add a broad fallback.
- `architecture/orpc-session-key-never-matches-the-mounted-session-query-use-queryoptions-querykey`: seed the session using `sessionQueryKey`, the key the hook actually mounts.
- `testing/e2e-page-goto-is-a-full-reload-it-wipes-the-react-query-cache-and-cannot-pin-an-invalidation-seam`: assert mutation-driven refetches with a real `QueryClient`, not a full page reload.
- `architecture/aggregate-rpc-read-paths-keep-the-individual-hooks-route-invalidation-through-one-seam`: keep invalidation at one domain seam and retain granular read hooks.

No architecture seam moved; the callback extends an existing mutation interface. No wisdom candidate yet.
