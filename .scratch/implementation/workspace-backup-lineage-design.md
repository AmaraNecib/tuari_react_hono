# Workspace backup lineage

## Scope and authority

Base: `2e73cc79e820fcb9c78d06a698124b6459b5f9a0` in `D:/worktrees/tuari_react_hono/t3-ab7e8cc0-683df4107b747823`.

Risk tier: elevated recovery and persisted-contract risk. This implements PR #664's P1 finding only. The supported roots are `createAppDependencies` and `createFreshExactAppDependencies`. No customer database migration, live restore, release, publication or merge is authorized.

## Domain terms

A **workspace lineage ID** names a database and its descendants that preserve its history. It is neither an install path nor the public application marker. Moving a workspace or restoring over its original preserves the ID. An independent workspace that will coexist needs a new ID before it can claim, write or prune backups.

A **backup-root claim** binds one selected root to one lineage. Snapshot marker identity and root claim must agree before a snapshot is counted, considered for due status, replaced or pruned. Missing, malformed or conflicting ownership is an error, not an empty root. Foreign and untagged directories remain untouched.

## Source trace and stop condition

The P1 is valid. `backup.service.ts` accepts markers using only `app` and `format`; status seeding, due detection and pruning all trust those markers. The two supported roots call the same service, and neither passes database identity. The scoped source search found no existing persisted workspace ID or workspace fork/clone intent.

`restore-standalone-snapshot.ts` always copies `tuari.sqlite` into a new disposable destination, checks SQLite integrity and verifies attachments. Its interface has no replace-versus-fork parameter. The supported composition roots accept the database path and create/open the database, but neither receives evidence that an existing database was intentionally forked. The current UI/config surface only selects a backup root; it has no fork confirmation or identity re-attestation action.

A UUID stored inside SQLite would correctly travel with a moved workspace and replacement restore. It would also be copied unchanged by a fork. The program cannot distinguish those cases from file contents, path or public marker, which the owner explicitly forbids using as intent evidence. Automatically trusting a copied ID would violate the required fail-closed behavior. Automatically generating a new ID on open would break move/restore history. A backup-root binding alone cannot disambiguate two copies with the same ID.

This implementation therefore stops before source changes. The missing product contract is an explicit supported operation that confirms a copied workspace is independent, persists a fresh ID before backup ownership claims, and preserves the ID on replacement restore. Adding a CLI-only flag would leave ordinary desktop/API startup unable to establish intent. Parent must route this concrete gap for owner UI/config authority or define a supported first-run confirmation. Until then, no change can honestly satisfy clone ownership without violating the owner's decision.

## Handoff state

No source or tests changed. No tests, lint, typecheck or review lenses ran because the explicit fork-intent contract is missing. Verification mode is `focused-local / CI-final-pending`; once the owner-authorized interface exists, cover both roots, two independent IDs sharing one synthetic root, foreign and untagged retention safety, same-date refusal, restart, replacement restore, fork re-identification, invalid metadata and concurrent claim creation. Run affected Node 22.14 / ABI 127 tests, relevant lint and typecheck. Do not run a full suite or build without a named gap and heavy slot. Synthetic data only.

Applied lessons while tracing: construction-time reads must fail soft (`architecture/composition-root-reads-must-fail-soft-a-misconfigured-path-must-not-throw-at-startup`); startup backup work must not block readiness (`architecture/a-synchronous-startup-side-effect-must-be-gated-on-readiness-not-merely-moved-after-listen`); do not remove SQLCipher proof or rebuild the addon (`testing/sqlcipher-native-binding-may-be-unbuilt-in-a-worktree-pin-the-databasekey-wiring-not-real-encryption`). Architecture review was not run because no seam changed.
