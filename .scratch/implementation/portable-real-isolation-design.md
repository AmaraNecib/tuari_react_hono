# Portable storage isolation

## CI dependency correction

PR 693's first audit failed on three high-severity advisories in existing lock branches: ws GHSA-rx28-c24h-x234 and GHSA-w7p6-25gg-jppr, and js-yaml GHSA-2xrw-5p2q-h55j. Preserve the audit gate. Update only the affected compatible major lines to ws 8.23.2 and js-yaml 4.3.3, with matching lock and regression expectations. Other low/moderate advisory branches are not silently represented as fixed.

The parent vetted both exact versions against official registry identity, integrity, release history, maintainers, weekly downloads, OSV, deps.dev and GitHub advisory queries. Both have long upstream release histories, one listed maintainer and no registry provenance attestation. ws 8.23.2 was published December 9, 2026; js-yaml 4.3.3 on December 6. Weekly downloads were 416,264,943 and 374,487,446 respectively. All three advisory sources returned no advisories for the selected exact versions. Neither manifest has install/postinstall hooks. These signals do not prove safety. No new tool/package family is introduced. The parent regenerated the lock offline with scripts disabled; only these two package identities and their references changed.

The security regression first failed on the old js-yaml version, then passed 6/6 after the lock correction. A fresh independent combined-delta review and current-head CI remain required before publication/merge.

## Scope

Base: `0a3b85eb67f1ecdc5627239503c928e7e91fffb9` (cached approved source; remote freshness was not confirmed). Verification mode: `focused-local / CI-final-pending`. Tier: High-assurance because the change selects authentication and database keys and affects recovery of existing encrypted data.

Finding: "Release source 0a3b85eb67f1ecdc5627239503c928e7e91fffb9 probes the OS keyring and, if usable, loads or creates better-auth.secret and app-db.key. No supported override or disposable profile/sandbox was available."

## Design

Portable mode is identified from the executable's supported runtime layout before selecting a secret store. It uses the portable data root for runtime files and secret files. Installed mode continues using its existing OS-keyring-first selection and app-data fallback. Portable file secrets remain plaintext, but Windows uses already-resolved `windows-sys` 0.61.2 APIs to create secret directories/files with protected owner-rights DACLs, verify the effective single-entry DACL, and fail closed if the volume cannot retain it. Existing WebView profile descendants are secured before window creation; reparse points and ACL errors stop startup. Unix retains 0700/0600 permissions. A public parent directory can expose metadata or allow denial of service; protected ACLs protect secret/profile contents from other OS accounts. The database and its local key travel together; this does not protect them from a person who can read the complete Portable folder as its owner.

The installed Tauri 2.10.3 source exposes `Context::config_mut` before `Builder::build`, `WindowConfig.create`, `WebviewWindowBuilder::from_config`, `WebviewWindowBuilder::data_directory`, and `WebviewWindowBuilder::data_store_identifier`. Portable startup reserves `127.0.0.1:0` in the API child and retains that socket. The listener helper attaches Hono's `getRequestListener` to the same server. The child announces its port plus a random startup token over stdout; Rust accepts only the exact record carrying the token it supplied to that child, then checks health on the announced port. The parent applies the selected port to the generated context CSP before any WebView is created. CSP rewriting changes only the exact expected loopback sources and preserves other policy directives. Portable windows use `create: false`; setup creates them from their existing `WindowConfig` with `WebviewWindowBuilder::data_directory` pointing inside the portable data root. Installed Wry 0.54.3 source documents `WebContext::data_directory` as a custom user-data path on Windows and initializes WebKitGTK data/cache paths from it. Tauri documents the data-store identifier as the replacement for WKWebView where `data_directory` is unavailable, supported on macOS 14 and later. Runtime isolation on macOS was not verified locally. No free-port probe is closed before a separate bind.

A per-root OS file lock rejects a second process before it starts the sidecar. A `PortableStartupGuard` owns child and lock through startup; failure cleanup terminates and waits for the child before releasing the lock. On Windows, the API is held in a kill-on-job-close Job Object created before spawn, assigned before the API startup gate opens, and retained with runtime state. Forced parent death closes the job handle and terminates its API child; assignment failure closes the job and kills the spawned child. The API waits for an explicit parent gate before opening the database. Runtime-owned child state keeps graceful cleanup behavior if Tauri window setup fails. On Unix, the exact root-lock descriptor has close-on-exec cleared before spawn, so the API child inherits that open-file description and keeps the OS lock held if the desktop dies. The child startup gate prevents API work before ownership is installed. Unix CI must exercise parent death, retained lock, child termination and relaunch exclusion. The desktop API bridge and frontend runtime config use the announced port. Portable sidecar CORS origins remain the existing fixed Tauri origins. Remembered desktop bearer tokens use the Portable secret directory rather than the installed desktop-auth keyring service.

For a Portable root licensed for encrypted DB storage, an existing database without a valid local `app-db.key` must fail closed with migration-required guidance. Plaintext trial databases do not require an encryption key. The implementation must not inspect, export, delete, or rotate shared keyring entries, replace a missing key for an existing encrypted database, or create a new database after this guard. No schema or encryption-format migration is in scope. Installed mode keeps keyring-first selection and the fixed API port.

## Storage inventory

- Database and attachments: `<portable>/data/projects/default`.
- Logs and user runtime config: under the portable Tuari data root.
- Runtime secrets and temp/runtime state: under `<portable>/data/runtime`.
- Backups: the Portable sidecar sets `APP_BACKUPS_ROOT` to `<portable>/data/backups`.
- Update downloads: `<portable>/data/runtime/updates`.
- WebView local storage, cache and session state: `<portable>/data/webview` on platforms with a data-directory API; a persisted root-specific WebKit data-store identifier on macOS.
- API listener: OS-selected loopback port communicated by an exact child-stdout startup record with a per-launch random token; root-scoped OS lock prevents same-root concurrent instances. The CSP is rewritten to that exact listener port before WebView creation.

## Proof required

Regression proof must exercise storage selection before keyring access, independent portable roots, restart persistence, installed-mode selection, unwritable portable paths, plaintext trial DB compatibility, and encrypted existing database/no-local-key refusal. The focused Node listener test imports the production reserve-and-attach seam without database or contracts imports. Added API integration cases bootstrap distinct users through each root's HTTP API, check cross-root absence, verify persistence after restart, and assert HTTP 401 plus `INVALID_PHONE_NUMBER_OR_PASSWORD` for the phone-number auth handler. Portable API startup waits on a one-byte parent gate. Rust regressions cover exact CSP replacement with a semicolon-terminated `connect-src`, test imports and context type, saved-token normalization, Windows effective DACL acceptance and unsupported-path failure, plus abrupt Windows helper-parent death, API-child termination and root-lock reacquisition. Full tests, builds, packaging, launching and hosted acceptance are excluded. Current local Rust proof is blocked by disk exhaustion during offline test check; Windows ACL/job cases still need Windows CI. Unix abrupt-parent lifetime behavior is not proven.

## Review and handoff

Three distinct initial review lenses remain required because this is a High-assurance secrets and recovery change. This worker does not publish, package, launch, or claim CI acceptance. The parent owns architecture review and review gates.
