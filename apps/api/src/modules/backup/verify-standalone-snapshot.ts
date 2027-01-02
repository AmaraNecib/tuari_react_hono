import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, mkdtemp, open, opendir, rm, writeFile, type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { BetterSqliteDatabase } from "../../types/sqlite";
import { InventoryAttachmentStorage } from "../inventory/inventory.storage";
import { verifyRestoredAttachments } from "./verify-restored-attachments";
import { BACKUP_DB_FILE_NAME, BACKUP_MARKER_FILE_NAME, parseSnapshotMarker } from "./backup.service";

export const VERIFY_SNAPSHOT_LIMITS = Object.freeze({ maxFiles: 2048, maxEntries: 4096, maxDepth: 64, maxBytes: 256 * 1024 * 1024 });

export type SnapshotVerifierDatabaseOpener = (databasePath: string, databaseKey: string) => BetterSqliteDatabase | Promise<BetterSqliteDatabase>;
export type StandaloneSnapshotVerification =
  | { status: "checks-passed"; schemaVersion: number; attachmentsVerified: number; databaseIntegrity: "ok"; applicationSchemaCompatibility: "not-checked" }
  | { status: "content-unverified-key-required"; schemaVersion: number; reason: "encrypted snapshot requires APP_DB_KEY"; applicationSchemaCompatibility: "not-checked" };

export class PrivateSnapshotTempUnsupportedError extends Error {
  constructor() {
    super("Verify-only snapshot checks are unsupported on this platform because private temporary-directory access cannot be established.");
    this.name = "PrivateSnapshotTempUnsupportedError";
  }
}

export type SnapshotFile = { relativePath: string; sourcePath: string; size: number; identity: string };

async function assertPrivateTempSupported(): Promise<string> {
  if (process.platform !== "linux") throw new PrivateSnapshotTempUnsupportedError();
  if (typeof process.getuid !== "function") throw new PrivateSnapshotTempUnsupportedError();
  const parentPath = resolve(tmpdir());
  const parentInfo = await lstat(parentPath).catch(() => { throw new PrivateSnapshotTempUnsupportedError(); });
  const uid = process.getuid();
  const parentIsOwnedPrivate = parentInfo.uid === uid && (parentInfo.mode & 0o022) === 0;
  const parentIsRootSticky = parentInfo.uid === 0 && (parentInfo.mode & 0o1000) !== 0;
  if (!parentInfo.isDirectory() || parentInfo.isSymbolicLink() || (!parentIsOwnedPrivate && !parentIsRootSticky)) {
    throw new PrivateSnapshotTempUnsupportedError();
  }
  return parentPath;
}

async function createPrivateTempRoot(parentPath: string): Promise<string> {
  const uid = process.getuid?.();
  if (uid === undefined) throw new PrivateSnapshotTempUnsupportedError();
  const privateRoot = await mkdtemp(join(parentPath, "tuari-verify-snapshot-"));
  try {
    const info = await lstat(privateRoot);
    if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== uid || (info.mode & 0o077) !== 0 || info.nlink !== 2) {
      throw new PrivateSnapshotTempUnsupportedError();
    }
    return privateRoot;
  } catch (error) {
    await rm(privateRoot, { recursive: true, force: false }).catch(() => undefined);
    if (error instanceof PrivateSnapshotTempUnsupportedError) throw error;
    throw new PrivateSnapshotTempUnsupportedError();
  }
}

const within = (root: string, candidate: string): boolean => {
  const pathFromRoot = relative(root, candidate);
  return pathFromRoot.length > 0 && !pathFromRoot.startsWith(`..${sep}`) && pathFromRoot !== ".." && !isAbsolute(pathFromRoot);
};

export const snapshotFileIdentity = (info: Awaited<ReturnType<typeof lstat>>): string =>
  [info.dev, info.ino, info.mode, info.nlink, info.size, info.mtimeMs, info.ctimeMs].join(":");

const SNAPSHOT_READ_CHUNK_BYTES = 64 * 1024;

async function readDescriptorExactly(handle: FileHandle, output: Buffer, position: number): Promise<void> {
  let offset = 0;
  while (offset < output.length) {
    const length = Math.min(SNAPSHOT_READ_CHUNK_BYTES, output.length - offset);
    const result = await handle.read(output, offset, length, position + offset);
    if (result.bytesRead === 0) throw new Error("Snapshot file was truncated during verification");
    offset += result.bytesRead;
  }
}

export async function readBoundedSnapshotFile(file: SnapshotFile): Promise<Buffer> {
  if (!Number.isSafeInteger(file.size) || file.size < 0 || file.size > VERIFY_SNAPSHOT_LIMITS.maxBytes) {
    throw new Error("Snapshot file exceeds the byte limit");
  }
  const noFollow = constants.O_NOFOLLOW;
  if (process.platform === "linux" && typeof noFollow !== "number") throw new PrivateSnapshotTempUnsupportedError();
  const flags = constants.O_RDONLY | (process.platform === "linux" ? noFollow : 0);
  const handle = await open(file.sourcePath, flags);
  try {
    const before = await handle.stat();
    if (!before.isFile() || before.nlink !== 1 || snapshotFileIdentity(before) !== file.identity || before.size !== file.size) {
      throw new Error("Snapshot file changed before it was read");
    }
    const bytes = Buffer.alloc(file.size);
    await readDescriptorExactly(handle, bytes, 0);
    const extra = Buffer.alloc(1);
    const growth = await handle.read(extra, 0, 1, file.size);
    const after = await handle.stat();
    if (growth.bytesRead !== 0 || snapshotFileIdentity(after) !== file.identity || after.size !== file.size) {
      throw new Error("Snapshot file changed while it was read");
    }
    return bytes;
  } finally {
    await handle.close();
  }
}

async function enumerateSnapshot(snapshotPath: string, signal?: AbortSignal): Promise<{ files: SnapshotFile[]; bytes: number }> {
  signal?.throwIfAborted();
  const root = resolve(snapshotPath);
  const rootInfo = await lstat(root);
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) throw new Error("Snapshot path must be a real directory");

  const files: SnapshotFile[] = [];
  let bytes = 0;
  let entriesSeen = 0;
  const readEntries = async (directory: string) => {
    const entries: import("node:fs").Dirent[] = [];
    const handle = await opendir(directory);
    try {
      for await (const entry of handle) {
        signal?.throwIfAborted();
        entriesSeen++;
        if (entriesSeen > VERIFY_SNAPSHOT_LIMITS.maxEntries) throw new Error("Snapshot exceeds the directory-entry limit");
        entries.push(entry);
      }
    } finally {
      await handle.close().catch(() => undefined);
    }
    return entries;
  };
  const addFile = async (absolutePath: string, relativePath: string) => {
    signal?.throwIfAborted();
    const info = await lstat(absolutePath);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error(`Snapshot entry is not a regular file: ${relativePath}`);
    if (info.nlink > 1) throw new Error(`Snapshot file is hardlinked: ${relativePath}`);
    if (files.length + 1 > VERIFY_SNAPSHOT_LIMITS.maxFiles) throw new Error("Snapshot exceeds the file-count limit");
    if (info.size < 0 || info.size > VERIFY_SNAPSHOT_LIMITS.maxBytes - bytes) throw new Error("Snapshot exceeds the byte limit");
    bytes += info.size;
    files.push({ relativePath, sourcePath: absolutePath, size: info.size, identity: snapshotFileIdentity(info) });
  };

  const entries = await readEntries(root);
  for (const entry of entries) {
    const path = join(root, entry.name);
    if (entry.name === BACKUP_DB_FILE_NAME || entry.name === BACKUP_MARKER_FILE_NAME) {
      await addFile(path, entry.name);
      continue;
    }
    if (entry.name !== "attachments" || !entry.isDirectory()) throw new Error(`Unexpected snapshot entry: ${entry.name}`);
    const attachmentsRoot = path;
    const walk = async (directory: string, prefix: string, depth: number): Promise<void> => {
      signal?.throwIfAborted();
      if (depth > VERIFY_SNAPSHOT_LIMITS.maxDepth) throw new Error("Snapshot attachment directory depth exceeds the limit");
      const children = await readEntries(directory);
      for (const child of children) {
        signal?.throwIfAborted();
        const childPath = join(directory, child.name);
        const childRelative = prefix ? `${prefix}/${child.name}` : child.name;
        const info = await lstat(childPath);
        if (info.isSymbolicLink()) throw new Error(`Snapshot contains a symbolic link: attachments/${childRelative}`);
        if (info.isDirectory()) await walk(childPath, childRelative, depth + 1);
        else await addFile(childPath, `attachments/${childRelative}`);
      }
    };
    await walk(attachmentsRoot, "", 0);
  }

  if (!files.some(file => file.relativePath === BACKUP_DB_FILE_NAME)) throw new Error("Snapshot database is missing");
  if (!files.some(file => file.relativePath === BACKUP_MARKER_FILE_NAME)) throw new Error("Snapshot marker is missing");
  return { files, bytes };
}

async function assertSameSnapshot(
  snapshotPath: string,
  before: SnapshotFile[],
  signal?: AbortSignal,
  copiedHashes?: Map<string, string>,
): Promise<void> {
  const after = await enumerateSnapshot(snapshotPath, signal);
  if (after.files.length !== before.length || after.bytes !== before.reduce((sum, file) => sum + file.size, 0)) {
    throw new Error("Snapshot changed during verification");
  }
  const expected = new Map(before.map(file => [file.relativePath, file.identity]));
  for (const file of after.files) {
    if (expected.get(file.relativePath) !== file.identity) throw new Error("Snapshot changed during verification");
    const copiedHash = copiedHashes?.get(file.relativePath);
    if (copiedHash) {
      const currentBytes = await readBoundedSnapshotFile(file);
      if (createHash("sha256").update(currentBytes).digest("hex") !== copiedHash) {
        throw new Error("Snapshot bytes changed during verification");
      }
    }
  }
}

async function copySnapshot(files: SnapshotFile[], privateRoot: string, signal?: AbortSignal): Promise<Map<string, string>> {
  const copiedHashes = new Map<string, string>();
  for (const file of files) {
    signal?.throwIfAborted();
    const destination = join(privateRoot, ...file.relativePath.split("/"));
    if (!within(privateRoot, destination)) throw new Error("Snapshot path escaped the private copy");
    await mkdir(dirname(destination), { recursive: true });
    const bytes = await readBoundedSnapshotFile(file);
    await writeFile(destination, bytes, { flag: "wx", mode: 0o600 });
    copiedHashes.set(file.relativePath, createHash("sha256").update(bytes).digest("hex"));
  }
  return copiedHashes;
}

async function defaultOpenDatabase(databasePath: string, databaseKey: string): Promise<BetterSqliteDatabase> {
  const { createDatabaseConnection } = await import("../../infrastructure/database/factory");
  return createDatabaseConnection(databasePath, databaseKey);
}

/** Verify a snapshot without touching its source or creating a restore destination. */
export async function verifyStandaloneSnapshot(
  snapshotPath: string,
  databaseKey = "",
  openDatabase?: SnapshotVerifierDatabaseOpener,
  signal?: AbortSignal,
): Promise<StandaloneSnapshotVerification> {
  signal?.throwIfAborted();
  const privateTempParent = await assertPrivateTempSupported();
  const absoluteSnapshotPath = resolve(snapshotPath);
  const before = await enumerateSnapshot(absoluteSnapshotPath, signal);
  const markerFile = before.files.find(file => file.relativePath === BACKUP_MARKER_FILE_NAME);
  if (!markerFile || markerFile.size > 64 * 1024) throw new Error("Snapshot marker is missing or exceeds 64 KiB");
  const markerBytes = await readBoundedSnapshotFile(markerFile);
  const marker = parseSnapshotMarker(markerBytes.toString("utf8"));
  if (!marker) throw new Error("Snapshot marker is missing or invalid");
  if (marker.databaseFile !== BACKUP_DB_FILE_NAME) throw new Error("Snapshot database name is unsupported");

  if (marker.encrypted && !databaseKey) {
    await assertSameSnapshot(absoluteSnapshotPath, before.files, signal);
    return { status: "content-unverified-key-required", schemaVersion: marker.schemaVersion, reason: "encrypted snapshot requires APP_DB_KEY", applicationSchemaCompatibility: "not-checked" };
  }

  const privateRoot = await createPrivateTempRoot(privateTempParent);
  let database: BetterSqliteDatabase | undefined;
  try {
    const copiedHashes = await copySnapshot(before.files, privateRoot, signal);
    await assertSameSnapshot(absoluteSnapshotPath, before.files, signal, copiedHashes);
    signal?.throwIfAborted();
    database = await (openDatabase ?? defaultOpenDatabase)(
      join(privateRoot, BACKUP_DB_FILE_NAME),
      marker.encrypted ? databaseKey : "",
    );
    signal?.throwIfAborted();
    const integrity = database.pragma("integrity_check") as { integrity_check: string }[];
    if (integrity.length !== 1 || integrity[0]?.integrity_check !== "ok") throw new Error("Snapshot database integrity check failed");
    const schemaVersion = Number(database.pragma("user_version", { simple: true })) || 0;
    if (schemaVersion !== marker.schemaVersion) throw new Error("Snapshot schema version does not match its marker");
    const attachmentResult = await verifyRestoredAttachments(
      database,
      new InventoryAttachmentStorage(join(privateRoot, "attachments")),
    );
    signal?.throwIfAborted();
    await assertSameSnapshot(absoluteSnapshotPath, before.files, signal, copiedHashes);
    return { status: "checks-passed", schemaVersion, attachmentsVerified: attachmentResult.verified, databaseIntegrity: "ok", applicationSchemaCompatibility: "not-checked" };
  } finally {
    try { database?.close(); } finally { await rm(privateRoot, { recursive: true, force: false }); }
  }
}
