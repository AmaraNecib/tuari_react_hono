# V1 standalone snapshot verification design

## Pinned work

- Worktree: `D:/worktrees/tuari_react_hono/t3-8518f6b5-0cf2bde5509210ec`
- Base: `3509905179b58522e506c41da85103213e0ad34c`
- Starting HEAD: `581cefacd2645fd8cd4059992d0489e9a6e6ff7b`
- Verification mode: `focused-local / CI-final-pending`
- Review tier: high assurance. The verifier reads backup databases and attachments, and its central contract is that verification never changes the source or creates a restore destination.
- Reachable failure: opening a supplied snapshot with the normal database factory can change journal mode and create SQLite sidecars. The existing restore helper also writes a destination database and assigns new workspace lineage.

## Domain terms and existing behavior

A **snapshot** is a directory containing `snapshot.json`, `tuari.sqlite`, and optionally `attachments/`. The marker is format 1 and already defines `app`, `format`, `schemaVersion`, `databaseFile`, `encrypted`, `takenAt`, optional `lineageId`, and optional attachment-copy metadata. Backup discovery treats this marker plus a non-empty database as a usable snapshot. For plain databases it also checks the SQLite header. It does not run SQLite integrity or validate attachment content.

A **verify-only operation** reports what it actually checked. It does not restore a workspace, assign lineage, change any source path, or claim that marker metadata alone verifies encrypted content. `restoreStandaloneSnapshot` remains the existing write-and-assign operation and is outside this change's behavior.

## Intended module and interface

Add `verifyStandaloneSnapshot(snapshotPath, databaseKey?)` in `apps/api/src/modules/backup/verify-standalone-snapshot.ts`. Return a bounded result that distinguishes `verified` from `content-unverified-key-required`; include only checks performed and attachment count. Fail closed for malformed marker, invalid database, integrity failure, attachment mismatch, unsupported schema version, unsafe path/file layout, or exceeded input bounds.

Add a separate CLI entry point with `--help`, explicit verify-only wording, and exit code 0 only for fully verified content. Preserve the established `APP_DB_KEY` input path; do not add a key argument, environment variable, or output that reveals key material. Missing key on an encrypted snapshot must exit nonzero with a key-required/content-unverified message.

Reuse `verifyRestoredAttachments` after passing a read-only storage adapter over the verifier's private copy. Reuse the marker parser and constants from `backup.service.ts` through a narrow export rather than copying format rules. Compare the marker's schema version with `PRAGMA user_version`; do not open an unknown version as verified. This is an exact version comparison, not a claim that the entire application schema is compatible.

## Read-only plan

The normal `createDatabaseConnection` factory is not suitable for the source snapshot. It creates the parent directory, opens a default writable database handle, applies key pragmas, and sets `journal_mode = WAL` unless configured to preserve it. There is no read-only or `fileMustExist` option in its interface. The existing restore path also copies to a user-selected destination and calls `assignIndependentWorkspaceLineage`.

Use a private, exclusively created temporary root and copy only an allowlisted snapshot tree into it. Before copying, enumerate with `lstat`; reject symlinks/reparse points, non-regular files, hardlinked files where link count is available, unexpected paths, and path escapes. Enforce a documented maximum file count and total byte count before copying. Create every destination with exclusive creation. Open only the private database copy through the existing key-aware factory, run SQLite `integrity_check`, compare `user_version`, and verify all referenced attachments against the copied attachment tree. Remove only the temporary root created by this invocation. Never recurse-delete a path derived from snapshot contents.

The source snapshot can change between enumeration and copy. Compare its file names, size, identity and metadata before and after the operation; reject any difference. A content digest over each copied source file can strengthen this check, but cannot provide race-free directory traversal on platforms without descriptor-relative APIs. The implementation must state this limit and must not claim protection against a hostile concurrent writer unless the platform adapter provides it.

The snapshot producer uses `VACUUM INTO`, which creates a consistent standalone database even when the live database uses WAL. Verification must still reject unexpected `-wal`, `-shm`, or journal files rather than assuming that every input came from the producer. The known wisdom lesson says a read-only open of a live WAL database can hide uncheckpointed data. The private-copy approach avoids reading a live database, but sidecar handling still needs explicit tests.

## Test seams and cases

The public seam is the verifier function and separate CLI. Tests should use synthetic snapshots and the real installed SQLite binding, not mock the database checks. Capture source file names, bytes, size, mtime and inode/file identity before and after each run.

Required cases: valid plain snapshot; corrupt and truncated database; missing, malformed and wrong-format marker; missing database; valid encrypted snapshot with correct, wrong and missing key when the installed SQLCipher binding supports it; missing attachment; size and SHA-256 mismatch; symlink/hardlink/path escape; unexpected sidecar; unsupported schema version; input count/byte limit; cancellation if the chosen implementation supports cancellation. Assert no destination or lineage write exists and no temporary artifact owned by the verifier remains.

## Current blocker

The checkout has no `node_modules/.bin/tsx`, no Vitest binary, no API-local Vitest binary, and no `better-sqlite3` or `better-sqlite3-multiple-ciphers` package directory. The repository explicitly prohibits package-manager commands that might hydrate dependencies. The required synthetic SQLite red-first tests therefore cannot execute here, and the runtime behavior of the proposed private-copy path cannot be checked against either installed native binding.

I did not add unexecutable implementation or tests. With this recovery/filesystem/crypto contract, an unchecked copy/open/delete implementation would be an unsafe claim of source non-mutation. Resume when the parent supplies an already-installed compatible binding and test runner in this worktree, or approves a narrowly specified platform-safe copy primitive that can be verified without dependency hydration. No public contract, backup format, restore semantics, or production data needs to change.

## Architecture notes

The verifier should own marker admission, bounded private-copy lifecycle, SQLite integrity and attachment checks behind one small function interface. The CLI is an adapter. No interface or restore behavior moved in this blocked attempt. Deleting the verifier should remove the verify-only behavior; it must not force changes into the existing restore module.

## Wisdom

- Applied: `testing/read-only-better-sqlite3-hides-wal-mode-data.md`. Its live-WAL warning rules out treating a read-only file handle as proof of a complete database.
- Excluded: no other task-scoped backup or filesystem lesson matched the source inspected in this attempt.
