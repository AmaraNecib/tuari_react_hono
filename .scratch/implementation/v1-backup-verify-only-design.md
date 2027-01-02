# V1 standalone snapshot verification

## Pinned work

- Worktree: `D:/worktrees/tuari_react_hono/t3-8518f6b5-0cf2bde5509210ec`
- Base: `3509905179b58522e506c41da85103213e0ad34c`
- Starting HEAD: `da7ba1951c76a55bc40b4b37091df80454d6cd3f`
- Verification mode: `focused-local / CI-final-pending`
- Review tier: high assurance. The verifier reads backup databases and attachments. Its primary contract is that verification never changes the source or creates a restore destination.
- Reachable failure: opening a supplied snapshot with the normal factory changes journal mode and may create SQLite sidecars. The existing restore helper writes a destination database and assigns new workspace lineage.

## Design and implementation

A snapshot is a directory containing `snapshot.json`, `tuari.sqlite`, and optionally `attachments/`. Marker format 1 and its parser remain the source of truth. The verifier reuses the existing parser and attachment verifier. It does not touch restore code, assign lineage, add an RPC, or alter the backup format.

`verifyStandaloneSnapshot(snapshotPath, databaseKey?, openDatabase?, signal?)` is the internal seam. The optional database opener lets synthetic tests use the actual installed plain or cipher binding without changing the production factory. Production defaults to `createDatabaseConnection` and gives it only a private database copy. The CLI is a separate adapter and reads encryption material only through the existing `APP_DB_KEY` mechanism.

Before opening SQLite, the verifier checks Linux private-temp support, then enumerates an allowlisted snapshot tree and rejects symlinks, unexpected entries, non-regular or hardlinked files, directory trees above 4,096 entries or depth 64, and inputs above 2,048 files or 256 MiB total. Every snapshot-content read uses one no-follow descriptor on Linux. The verifier checks descriptor metadata and identity against enumeration, allocates no more than the enumerated file size within the 256 MiB whole-snapshot cap, reads using fixed 64 KiB requests while handling short reads, rejects truncation/growth/replacement, checks metadata again, and closes the descriptor in `finally`. Final immutability checks use the same reader. These checks do not promise atomic consistency against a writer that changes bytes while preserving observable identity/metadata. It supports only Linux, where it creates an invocation-owned `mkdtemp` root and validates uid ownership, no group/other permission bits, and the expected directory link count before copying. Windows, macOS and other platforms fail closed before temp creation or snapshot copying. It copies with exclusive file creation, compares source file identity and metadata before/after, and hashes source bytes against the copied bytes. The database and attachment checks run against the copy. The verifier removes only the temporary root it created. It has no restore destination argument.

For encrypted snapshots without a key, the result is `content-unverified-key-required`; it does not open the database or report a pass. For opened snapshots, it checks SQLite `integrity_check`, exact agreement between marker `schemaVersion` and `PRAGMA user_version`, and all referenced attachment sizes/hashes through `verifyRestoredAttachments`. The result says application schema compatibility was not checked. It does not claim complete application-schema verification.

The source producer uses `VACUUM INTO`, so ordinary output is a standalone database. The verifier nevertheless rejects unexpected WAL/SHM/journal entries. The existing read-only-WAL lesson applies to live databases; the verifier instead reads a copied snapshot. File identity and byte checks detect ordinary changes during verification. They do not provide race-free descriptor-relative traversal against a hostile concurrent writer on Windows. No such claim is made. Cancellation is checked between filesystem operations and before synchronous SQLite checks; it cannot interrupt a synchronous SQLite pragma already running.

## Tests and evidence

The focused unit test file uses real SQLite bindings through an ignored Vitest config with explicit aliases into the existing tool library. The cipher tests use the shared `SQLCIPHER_CONFIG_PRAGMAS` and `escapeSqliteString` exports. A separate CI-discovered integration test uses the production factory default and an actual `tsx` CLI subprocess without an injected opener. It asserts the exact Linux generic failure or non-Linux unsupported-platform message. The isolated worktree cannot resolve those dependencies normally, so the integration test is authored but locally unrun. The test-only cipher `createRequire` follows the factory's typed-loader pattern and skips only when the declared package cannot resolve in this isolated tree. The direct CLI `--help` attempt still fails here because the source tree lacks `zod`.

Covered by focused tests: source-file growth and replacement after enumeration are rejected before reading expanded/replaced bytes; plaintext integrity and source byte/metadata preservation; encrypted correct, wrong, and missing key where installed cipher resolution is available; invalid/missing marker or database; corrupt database; schema-version mismatch; missing, mismatched, and escaping attachment references; unexpected sidecar; oversized snapshot; hardlinked file; symlink rejection where fixture creation is permitted; pre-aborted cancellation; and temporary-root cleanup after completed verification. Linux CI coverage also includes the production default opener and CLI help/sentinel-output subprocess tests. Non-Linux CI asserts fail-closed behavior before verifier temp creation and records no source change. A focused CLI unit test confirms the fixed generic error output without depending on an actual subprocess. Local integration subprocess tests remain unrun because this worktree has no normal dependency graph.

Installed bindings were hashed before loading. `better-sqlite3@12.6.2` plain binary hash was `f83faac0db0c2737b259073402d83e05eafdde7ff046582ecee280a66056586e`. `better-sqlite3-multiple-ciphers@13.0.3` cipher binary hash was `d4f29082cde7efd5c1e85e794ba532efeef4f2f968c58cc54fe97c2095270262`. Their lock integrity values identify the pinned packages, but no claim is made that an installed file was checked against a tarball receipt. Node was `v22.14.0`, module ABI `127`, N-API `10`.

## Architecture and wisdom

The verifier owns marker admission, bounded no-follow descriptor reads, bounded private-copy lifecycle, Linux temp-parent and temp-root ownership/mode/link checks, integrity checking, attachment checks and cleanup behind one function. The test opener is a narrow internal dependency, not a production factory override. Deleting the verifier removes verify-only behavior without changing restore semantics. No public interface or persistence seam moved.

- Applied: `testing/read-only-better-sqlite3-hides-wal-mode-data.md`. A read-only handle on a live WAL database can hide uncheckpointed records; this implementation checks a private copy of a standalone snapshot instead.
- Excluded: no other task-scoped backup or filesystem lesson matched the source inspected.
