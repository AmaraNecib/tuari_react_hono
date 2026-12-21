# Search catalog item types

Base: `develop` at `c882ce535e28d798bd73632fd2bda3d5c3c377e0`. Worktree: `D:/worktrees/tuari_react_hono/v1-searchable-managers-pr`. Verification: focused local, CI-final enforced by the effective `develop` ruleset. Hosted acceptance is a separate check.

The item type describes the item definition. It is still either `CONSUMABLE` or `ASSET`; a search query is neither. Reuse the shared searchable selector rather than adding catalog-specific search. Keep the selected type unchanged until a valid option is picked. A consumable still requires a unit. An asset still submits a null unit. A successful create returns the form to `CONSUMABLE`. Disable type selection while create is pending. English unmatched searches display `No results`; Arabic copy is unchanged.

Standard review tier: a selector could submit a different type from the one the operator expects. The existing enum, mutation contract and server validation are unchanged. Cover filtering, submitted payload, reset, pending state and English empty results through the rendered page. The selector owns popup, keyboard, and search mechanics; its interface is unchanged. Runtime route, inventory mutation and locale wiring are the direct callers and dependencies. No new shared module or domain term is needed.

Port the catalog changes from `b4f5471c` and `e2029f47`, and the single English key from `1c656479`. Add observed English empty-state coverage. Earlier reviews and the 30-second diagnostic pass on `11f62912` describe the old branch only. Verify the new head with the default test timeout. Leave Preferences, desktop and release changes out.
