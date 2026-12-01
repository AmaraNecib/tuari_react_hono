# Portable preview startup repair

## Authority and source

Owner authorized unattended crash diagnosis, repair and corrected GitHub Windows preview delivery. Base is reviewed main6709c744e920d76c270f4111c2d2dc71cccd8f6c. No schema migration, data reset/reseed, key/license/signature bypass, original-data writes or private-data publication is authorized. Corrected release must use an additive identity such as1.0.0-preview.2, never replace preview.1.

## Observed failure

Owner-downloaded Tuari.exe, bundled node.exe and API index.cjs hashes match the published preview.1 ZIP entries exactly. ZIP has no bundled data/template database. First owner launch timed out during API initialization. Second exited1 with unsupported supported invoice-settlement schema, causing Tauri setup panic. The first timeout remains a separate timing uncertainty.

Read-only SQLite online backup preserved the original hash. Owner portable database and the public legacy path database match byte-for-byte. Schema inventory has legacy auth/employee/project tables, no exact_money_schema, and only two legacy app_schema_state keys. No business rows or private credentials were read. The shell's ensure_runtime_files copies legacy files into a missing portable workspace before launching the current supported-profile API. Isolated bundled-Node replay on a consistent snapshot reproduces exit1/refusal in4.5s; a truly fresh isolated database reaches health in2.7s. Snapshot hash is unchanged after refusal.

## Required behavior and seams

Review tier elevated startup/recovery. Verification mode focused-local / CI-final-pending. Agreed regression seams are native runtime workspace preparation, startup failure reporting and the actual packaged local API readiness path.

An existing populated destination must remain selected and intact. Incompatible databases remain rejected; do not stamp attestations, reinterpret schema, delete, replace, rename or silently route around them. Exiting startup must not produce an unhandled setup panic. Show an actionable native explanation that preserves data and names the diagnostic location and need for an approved migration when applicable. No recovery claim for an empty workspace.

For an absent portable destination with existing legacy files, do not silently import incompatible data or silently create empty workspace. Require an explicit choice before starting fresh. A fresh choice must clearly say it creates an empty workspace and leaves legacy data untouched. Cancel must not create a replacement database. Existing compatible workspaces must retain their normal reopen path without prompts or data replacement. Reuse installed Tauri dialog support, no dependencies.

Fresh-workspace startup is separate from recovering the legacy database. If semantic migration is necessary to open that database, keep it blocked and report that boundary.

## Proof and scope

Write failing-first focused Rust tests for the real preparation/startup-reporting policy and direct callers, covering populated destination preservation, missing destination with legacy/cancel/fresh choice, existing supported destination, no schema bypass, and no unhandled setup failure. Use synthetic fixtures, never owner rows. Preserve existing tests unless their contract explicitly changed and the new detection is documented. Run relevant focused tests, formatting and scoped clippy. Full production build only through GitHub for corrected release, not local.

Parent will verify native startup with disposable data using the actual downloaded release binaries. Parent keeps owner snapshots local/ignored and does not hand them to implementation workers. Any native/browser heavy verification uses the slot queue and bounded watchdog with owned-process cleanup only. Original owner data hashes are checked before/after.

## Architecture

Keep the workspace decision and filesystem effects behind one tested preparation interface used by the shell. A separate startup-failure presenter may adapt existing native dialog support. No financial/domain schema interface changes. Avoid broad UI or app-shell changes.

## Parent startup-thread correction

The initial worker implementation called blocking native dialogs in Tauri's setup hook. Installed tauri-plugin-dialog2.7.1 documentation explicitly forbids that on the main thread. Initialization now runs on a worker thread while the main event loop serves native dialog callbacks. An asynchronous get_runtime_config waits on a startup gate before frontend bootstrap can proceed, preventing API requests racing workspace choice/readiness. Gate tests cover successful readiness and failure propagation. No backend schema or secret-store behavior changes.

## Initial review corrections and reopen proof

Resolve missing platform legacy roots from the existing Documents/Tuari/projects/default resolver, never an empty relative path. Test the real selection helper plus cancelled choice. Existing portable destinations are selected before consulting legacy directories, including when OS Documents resolution is unavailable.

A disposable supported schema with one synthetic role reached health through the published bundled API in9.647s; role contents and full database hash were preserved. The startup gate regression also asserts its caller stays pending before readiness, not only its eventual result. Native shell/IPC and dialog proof remains a separate corrected-artifact acceptance gate; API-only proof is not represented as native proof.

## Exclusions

No source version bump unless runner versioning requires it, no stable-channel change, no semantic migration, no dataset upload, no license/crypto changes, no global runtime changes. Release/upload recovery reliability is a distinct concern unless it blocks corrected delivery.

## Implemented behavior

Portable startup now selects the existing `data` directory without importing legacy files. If that directory is absent and an allowlisted legacy database exists, a native OK/Cancel dialog offers only creation of a new empty portable workspace or exit. Cancel creates no portable files. Confirm creates only the new empty `projects/default/tuari.sqlite`; it does not read or copy legacy contents. A missing database inside an already existing portable directory fails without creating the database or importing neighboring legacy files.

The setup callback handles preparation and API-start errors, shows a native error dialog with the diagnostic path and approved-migration boundary, then exits with status 1. Cancel exits with status 0. The API's unsupported-schema rejection remains unchanged. Automated tests cover workspace choice effects and startup failure copy.
