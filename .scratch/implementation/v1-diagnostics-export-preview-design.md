# V1 diagnostics export preview

## Scope and proof

Base: `3509905179b58522e506c41da85103213e0ad34c`. Worktree: `D:/worktrees/tuari_react_hono/t3-8c799df3-25d69ec878428684`. Verification mode: `focused-local / CI-final-pending`.

Add a localized, accessible, static explanation beside the existing support-bundle button. It describes the fields the current Rust writer projects, not a live preview or a check of the archive that will be saved. It does not call export, add a bundle field, or change native behavior.

The writer emits event records with `schemaVersion`, `timestamp`, `severity`, `source`, `message` (one of `ui`, `crash`, `error`, `lifecycle`), `count`, and nullable `attributes.errorId`. `manifest.json` contains schema version, product/version, OS/build, creation and event-time metadata, event count, retained log-chunk count, projection and completeness markers. `config.json` contains only `localLogging` and `telemetry` flags. The writer reconstructs records from an allowlist and uses date plus allowlisted chunk names for entries. It does not copy raw event messages, raw filesystem paths, keys, passwords, database contents, or financial records into the archive.

Review tier: lightweight UI copy and disclosure, no runtime or export contract changes. Reachable risk: users could misunderstand what a shareable archive contains. Direct proof: preview visibility before export, no export call before click, no rendering of sentinel diagnostic content, unchanged cancel/failure behavior, semantic heading/list roles, and exact English/Arabic included and excluded claims. Files: diagnostics settings component and tests, English/Arabic resources and translation test, this design note.

## Boundaries

Keep the existing export button, cancellation, destination selection, non-overwrite and error paths unchanged. Do not render a fabricated archive or actual event values in the preview. Do not add bundle metadata, backup status, IPC/RPC fields, telemetry, network calls, packages, or native changes.

## Applied wisdom

No matching diagnostic/export lesson was found in `.agents/wisdom`. The relevant privacy boundary was checked directly against `support_bundle.rs` and `support_zip.rs` at the pinned base.
