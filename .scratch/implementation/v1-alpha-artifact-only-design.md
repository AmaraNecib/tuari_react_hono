# V1 Alpha trial release workflow

## Pinned task state

- Base: `a1f20c89f3bfb54a383285e9a1ca943443a145e5` (`main` default-branch commit supplied by the owner).
- Worktree: `D:\worktrees\tuari_react_hono\t3-ba4e4755-40879bd2cc5d0326`.
- Tier: High-assurance. Reachable risk: CI packaging and release-policy side effects.
- Local mode: focused-local. Parent confirmed effective main ruleset `28346946` is active, strict, checks app 15368, and has no bypass. Current-head hosted acceptance remains a separate parent gate.

## Contract

Add a dispatch-only workflow that must run from `main` and accepts a full `source_sha` plus Alpha SemVer version. Validate the inputs before checking out the requested source. Build from that exact source only after confirming it is reachable from `develop` and has a successful newest current-SHA `CI acceptance` check run from GitHub Actions app 15368.

Keep workflow-control identity (`github.sha`) separate from application source identity. Patch `tauri.conf.json` only in the ephemeral runner checkout. Reuse the locked pnpm install, Node 22, Rust, desktop build, portable packaging, SQLCipher proof, and installer smoke check.

Stage only the NSIS installer and portable ZIP. The manifest records their sizes and SHA-256 values, workflow SHA, source SHA, repository, and run URL. A separate publisher downloads this exact run-scoped bundle, validates its names, identity, sizes, and hashes, and refuses any existing `v<version>` tag or release. It records the current latest release, creates the new tag with one GitHub API POST at the exact source SHA, creates a draft prerelease bound to that tag, uploads and rechecks the allowed assets, then publishes with `prerelease=true` and `make_latest=false`. It validates only documented release response fields and confirms `/releases/latest` is unchanged. It never deletes or updates a tag or release. CI check pagination re-reads the first page, retries once if the newest matching check ID or state changed, and fails closed if the list remains unstable. This detects common insertion races; GitHub does not provide an atomic paginated snapshot. Every API fetch has a five-second abort timeout. Build permissions remain read-only; only the dependent publish job gets `contents: write`.

## Design choice

A dedicated workflow keeps existing release workflows unchanged. `scripts/ci/alpha-artifacts.mjs` is the small testable seam for dispatch validation, CI check matching, artifact staging, collision refusal, transfer identity, and hash verification. It does not sign an update package. The installer remains unsigned. Release notes name the trial scope, missing WebView2 and NSIS install checks, and the unproven licensed encrypted-database path.

## Proof and review boundary

`tests/alpha-artifacts.test.mjs` covers alpha-version and full-SHA validation, newest CI acceptance selection across pages, insertion-race retry/fail-closed behavior, explicit control-ref guards, source identity and ancestry decisions, collision refusal, the mocked create-tag/draft/publish API sequence, response fixtures without `make_latest`, artifact whitelist and hashes, transfer identity, timeouts, and workflow order. Local proof does not run a desktop build or dispatch the workflow. The parent owns three initial review lenses, hosted review, protection verification, publication, merge, and any dispatch.
