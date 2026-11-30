# Backups

Tuari takes a local backup of its database once a day, on startup. This is the
cheap safety net for the failure that cannot be recovered from: a mistake or an
app bug that loses a week of entered data.

## What is backed up

**The database and its referenced inventory purchase and expense attachments.** Each snapshot stores a full database copy and the attachment paths referenced by that database copy. Attachment bytes live in immutable SHA-256-addressed objects under `attachments-store/`; snapshot files link to those objects when the filesystem supports hard links, with verified copies as a fallback. A fallback is recorded in snapshot metadata and the backup log.

## Where

```
<backups root>/<workspace-lineage-id>/<YYYY-MM-DD>/tuari.sqlite
<backups root>/<workspace-lineage-id>/<YYYY-MM-DD>/attachments/<database-relative path>
```

The folder is named for the period the backup covers (the day that just ended),
so the backup taken on the morning of 2026-01-15 covers 2026-01-14.

The backups root defaults to a sibling of the database's directory, **not**
inside it, so deleting the project data directory does not delete the backups:

| Deployment | Database | Backups root |
| --- | --- | --- |
| Desktop (Windows) | `<Tuari>/projects/default/tuari.sqlite` | `<Tuari>/projects/backups/` |
| Dev (`pnpm dev:api`) | `<repo>/data/tuari.sqlite` | `<repo>/backups/` |

The root defaults to the sibling shown above. It is configurable from the
desktop app's **Settings → System → backup folder** setting, and from an
absolute `APP_BACKUPS_ROOT` environment variable for development and manual
(sidecar) installs. The setting writes `backups_root` into the user-editable
`config.json`; the desktop shell points the sidecar at that file, so the chosen
folder reaches the next sidecar start. Environment `APP_BACKUPS_ROOT` still wins
over the config file when both are set. A deployment with no `config.json`
(bare `pnpm dev:api`) has no durable place to store the choice, so the app says
the setting applies to the current session only.

## Workspace ownership

Each database has a UUID lineage stored in its SQLite metadata. A new database
gets one automatically. An existing database, including one that already has
a lineage UUID, requires the authenticated bootstrap owner to confirm whether
this process continues that lineage or is an independent copy. The confirmation
is required on every process start because a file copy preserves the UUID; the
app cannot distinguish a move or restore from a fork by inspecting the file or
its path. Backups stay blocked until the owner confirms.

If the lineage table has an incompatible layout, neither confirmation action
rewrites it. Settings reports that the table was preserved and backups remain
blocked; the rest of the app stays usable. Ask the workspace administrator to
review the metadata. Automatic schema repair is not supported. A missing or
invalid UUID in the expected table layout can be replaced through the explicit
independent-copy action.

Backups live in a per-lineage subdirectory beneath the configured root. This
keeps same-date backups from separate databases apart, and retention only
prunes snapshots in the active lineage. Existing untagged or foreign-lineage
folders are left untouched.

A standalone restore is always treated as an independent copy. Its command
requires `--independent-copy` and writes a new lineage UUID before the restored
database can be used. Replacing a live database with a snapshot is a different
operation: the snapshot keeps its lineage, and the next process start still
requires owner confirmation.

## When

On every API startup the backup service looks at the newest dated folder in the active lineage:

- no backup yet, or the newest is older than yesterday → take a backup for the
  period that just ended;
- the newest is yesterday or today → do nothing;
- a folder dated in the future (a clock that was set ahead) is not credible. It
  is ignored when deciding whether a backup is due and when pruning, so it can
  neither suppress the backup nor hold a retention slot. It is still a real
  snapshot on disk and `backupStatus` reports it as the newest until a credible
  one exists.

So a normal day produces at most one backup, and the app can be restarted
freely without taking extra copies.

## How

The database is copied with `VACUUM INTO`, not with a file copy. `VACUUM INTO`
is a single statement that produces a consistent snapshot of a live database
(even while the app is writing); copying the `.sqlite` file directly while WAL
is active can produce a corrupt backup, which is worse than no backup. The copy
runs on a dedicated connection in a worker thread, so it never blocks the API's
event loop, and it is written to a staging folder first and renamed into place,
so a crashed or failed run never leaves a half-written dated folder behind.

Concurrent API processes can both decide that the same day's backup is due.
The service preserves a valid dated snapshot if another process publishes it
first. It does not automatically remove a marked but unusable target, because a
pathname can refer to a different process's new snapshot by the time deletion
runs. That target blocks a retry for its date. On the next day, the service can
write a new dated backup without touching the unusable folder. The missed date
is not backfilled automatically, and the folder remains for operator recovery.

A crash can leave a `.staging-*` directory. Tuari does not remove staging
directories automatically because another API process may still be writing one.
Before manual cleanup, stop every API process that can use the backups root and
confirm none is running. Verify that the root and workspace-lineage directory
are yours. Do not treat age, PID, path prefix, or familiar filenames alone as
proof that a staging directory is abandoned. Remove it only after those checks.
Use the same stop-and-verify steps before removing a marked but unusable dated
target.

Every snapshot folder also holds a small `snapshot.json` marker naming the app,
snapshot format and workspace lineage. Each lineage directory has its own
exclusive ownership claim. Listing and retention only touch dated folders with
a valid marker for the active lineage, so a shared `APP_BACKUPS_ROOT` cannot
make another workspace's same-date snapshot look like yours or remove it. Before a folder is accepted as a
snapshot, its copy must pass `PRAGMA integrity_check`, and a plaintext copy must
start with the SQLite file magic; a non-empty file is not automatically a
usable database.

If the database is encrypted (SQLCipher), the backup is encrypted with the same
key: the key in force at the moment the copy is taken.

## How to restore

Restore the database and the matching attachment tree from one dated folder.
Copying the folder materializes normal files; the object store is not needed.

First verify a standalone restore into a new disposable directory, from the repository:

```sh
pnpm --filter @tuari/api exec tsx src/modules/backup/restore-standalone-snapshot.cli.ts <dated-backup-directory> <new-disposable-directory> --independent-copy
```

For encrypted snapshots, supply their original key through `APP_DB_KEY`, not a command argument.
The command refuses an existing destination. It copies the database and attachments,
checks database integrity and verifies every supported referenced file, including hashes
when recorded. A missing file or mismatched hash fails the restore. Do not use a failed
output directory. Old snapshots without expense files remain supported; an absent attachment
directory is valid only when no supported files are referenced. Unreferenced files are not
included in new backups. Sales and transfer forms do not currently persist their own file
attachments.

Use the original dated snapshot database and its attachment tree for the following replacement steps. Do not use the disposable independent-copy restore output: that output has a fresh lineage UUID and would start a different backup history. Verification of the disposable copy checks recoverability; it does not turn that independent copy into a replacement snapshot.

1. **Close the app.** The API sidecar holds the database open; replacing it
   while the app runs can corrupt it.
2. Find the backup you want: `<backups root>/<workspace-lineage-id>/<YYYY-MM-DD>/tuari.sqlite`.
3. Replace the live database with the backup:
   - copy `<backups root>/<workspace-lineage-id>/<date>/tuari.sqlite` over
     `<project>/tuari.sqlite` (desktop) or `<repo>/data/tuari.sqlite` (dev);
   - delete any leftover `tuari.sqlite-wal` and `tuari.sqlite-shm` files next
     to it. A stale write-ahead log belongs to the old database and must not be
     replayed against the restored one.
4. Copy the dated folder's `attachments/` contents into the configured live
   attachment root, normally `<project>/attachments/invoices/`, preserving paths.
5. Start the app and confirm that the owner is continuing the restored lineage.

If the database is encrypted, the backup carries the encryption key that was
**in force when the snapshot was taken**. A restore onto a **fresh install with
a different key** will not open. In particular, a snapshot taken **before a key
rotation** can only be opened with the **pre-rotation key**: the snapshot's
usability depends on the key at the time it was written, not the current one.
Keep the key that was in use when the backup was taken.

Encryption and key rotation are **parked** in this version: the encrypted
SQLCipher build is not proven yet (#410) and encryption at rest is not available
(#435). Rotation itself exists elsewhere in the app (the database-key change
flow), but it only re-encrypts the live database. It does **not** re-encrypt
existing backups. A snapshot stays encrypted with the key that was in force when
it was taken, so a snapshot taken **before** a rotation opens only with the
pre-rotation key. Keep that key for as long as you may need to restore that
snapshot, and note the rotation point when restoring an older one. Handling
rotated keys for backups is deliberately out of scope here.

## Retention

Keep a bounded history, oldest-first, never touching the newest backup:

- **14 daily** backups (the newest 14 folders in this lineage);
- then one per **week** for the newest **8** ISO weeks;
- then one per **month** for the newest **6** calendar months.

That is roughly a six-month horizon in about 28 folders. The policy lives in one
constant (`BACKUP_RETENTION` in `apps/api/src/modules/backup/backup.policy.ts`),
so it is not scattered across the code. Pruning happens after a successful
backup.

## When a backup fails

A backup failure never blocks startup. The app stays usable, the reason is
logged, and the status is available to the UI through the authenticated
`backupStatus` read:

```
{
  lastSuccessAt: string | null,   // when the last backup succeeded
  lastBackupPath: string | null,  // the newest backup folder on disk
  lastFailure: { at, reason } | null,
  backupsRootPath: string,        // configured root (present before any backup)
  retention: { daily, weekly, monthly }, // active policy
  lineageStatus: string           // ready or owner confirmation required
}
```

The most common failure is a full or read-only backups root. The previous
backups are left untouched.

## Limitations

- Attachment objects are retained conservatively. Deleting a live attachment or pruning a snapshot never removes a store object, so disk usage can grow until an operator verifies no retained snapshot needs an object before removing it.
- **A corrected clock can orphan snapshots.** If the machine clock is set
  forward, backups taken then are dated in the future. After the clock is
  corrected they are left on disk (deleting them would be guessing) but are not
  pruned until real dates pass them, so a few can accumulate; delete them by
  hand if that matters. Nothing is lost, and normal daily backups continue.
- **Same disk means the backups do not protect against hardware failure or
  theft.** A dead disk or a stolen laptop takes the live database and its
  backups together unless the backups root is on another drive. This feature
  protects against mistakes and app bugs, which is exactly what it claims to
  do. Point the root at a second drive or a USB disk (desktop: Settings →
  System → backup folder; manual/API install: `APP_BACKUPS_ROOT`) to also
  survive a disk failure. Changing the root does not move existing snapshots:
  the old snapshots stay where they were, are no longer pruned automatically
  (retention applies to the folder currently in use), and the new folder starts
  empty. Delete the old folder by hand when you no longer need it.
- A backup is only as good as it has been tested. Restore one into a scratch
  copy occasionally.
