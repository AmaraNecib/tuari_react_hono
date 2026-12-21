# Preference selector adaptation

## Scope

Replace the native date and money preference selects with the existing `SearchableValueSelect`. Preserve canonical date-format IDs, the two money-grouping values, live previews, labels and hints. Typing, clearing and an unmatched Enter must not write a preference. Only choosing a supported option may call the existing setter.

The money preference remains a display-only choice. Decimal entry, parsing and persisted amounts must not change.

## Pin

- Worktree: `D:/worktrees/tuari_react_hono/t3-e83b6d63-78267478adeb3782`
- Staging base: `ccead084331c7303485ba59637f240368deb9e8f` (catalog PR #681 head; local staging only)
- Initial provisioning commit: `581cefacd2645fd8cd4059992d0489e9a6e6ff7b`
- Verification mode: focused-local / CI-final-enforced. This local head has no hosted `CI acceptance` result.
- Review tier: three distinct initial lenses. This adaptation changes reachable settings interactions and money display behavior.

## Design

The setting modules adapt preference values into the reusable searchable selector's options. They keep identity and persistence in the existing preference setters. The date formats remain the four canonical IDs from `DATE_FORMATS`; grouping remains `grouped` or `plain`. Search text is not a preference value, so editing the query cannot write state.

The selector's `inputId` and `ariaDescribedBy` connect the visible label and existing hint. Tests exercise the mounted controls through opening the popup and explicitly choosing an option. Date and money callers verify that mounted displays update. Money tests also keep exact decimal-entry text unchanged.

## Proof and boundaries

On the catalog staging base, run only `apps/web/src/features/preferences/format-setting-selectors.test.tsx` with the existing toolchain and default test timeout. Verify its exact discovered case names and count before execution. Do not replay the independent `app-date.test.tsx` or `money-value.test.tsx` checks; their earlier passing results are historical, not proof on this head. Do not run a full suite, build, browser process, or generator. Keep raw logs and a verification report under a fresh ignored `.scratch/reviews/` directory.

Writable source is limited to the two preference setting modules and the three named test files. This design note is the only other writable file. Shared selector code, consumers outside these tests, storage contracts, and preference policy remain frozen. Parent owns the three initial review lenses and publication gates.
