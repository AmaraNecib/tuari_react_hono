# V1 searchable manager and status fields

- Base: `6eb1c25e3462e3866724528c55ca3165522740fd` (`develop`).
- Source reference: `903e5b2044a39f0c25d0183c22cf47d60be03d70`. Import only the selected web paths, not the commit history.
- Verification: focused-local / CI-final-enforced. Active `develop` ruleset 26837184 requires strict GitHub Actions `CI acceptance` and has no bypass actors. No hosted verdict is claimed for this branch yet.
- Review tier: elevated. A nested employee dialog must not submit the parent form, change role selection, or replace a returned employee ID with a display label.

## Scope

`SearchableValueSelect`, `SearchableCreateableSelect`, and `search-text` are the only new shared source files. Include their direct tests. Reuse the installed Base UI and Fuse dependencies, existing translations and existing employee create adapters. Include the previously approved project and warehouse manager/status fields, their mounted regressions, and the HomeView project role assertion. No dependency, API, schema, desktop, release workflow, or other V1 wave changes.

## Contract and design

Project and warehouse forms still store the returned employee ID; explicit no-manager still submits `null`. Keep role resolution and request payloads in the existing pages and hooks. The searchable selector owns query and option matching; the inline-create wrapper handles the nested dialog and temporary created option. Without these modules, both callers would have to implement the same matching, focus and draft rules. Status labels may be searched, but submitted enum values do not change.

## Verification

Check Arabic matching, result ranking, empty and disabled options, keyboard/focus and nested Escape behavior in the shared tests. Check role-gated inline creation, exact returned ID, no-manager, draft retention, blocked parent submit, and status enums in the mounted consumers. Use a small worker pool. Browser proof must distinguish an isolated API/database run from any component-only fixture. Keep desktop, unrelated catalog work, and release preparation out of this PR.
