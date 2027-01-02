import { createHash, randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { appendFileSync, linkSync, lstatSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import PlainDatabase from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { escapeSqliteString, SQLCIPHER_CONFIG_PRAGMAS } from "../../infrastructure/database/factory";
import { BACKUP_DB_FILE_NAME, BACKUP_MARKER_FILE_NAME } from "./backup.service";
import { readBoundedSnapshotFile, snapshotFileIdentity, verifyStandaloneSnapshot, type SnapshotFile } from "./verify-standalone-snapshot";

const roots: string[] = [];
const itPrivateTemp = process.platform === "linux" ? it : it.skip;
const cipherRequire = createRequire(import.meta.url);
const cipherAvailable = (() => {
  try { cipherRequire.resolve("better-sqlite3-multiple-ciphers"); return true; }
  catch { return false; }
})();
const itCipherPrivateTemp = process.platform === "linux" && cipherAvailable ? it : it.skip;
const loadCipherDatabase = () => cipherRequire("better-sqlite3-multiple-ciphers") as typeof PlainDatabase;
const makeRoot = () => {
  const root = mkdtempSync(join(tmpdir(), "tuari-verify-test-"));
  roots.push(root);
  return root;
};
const open = (path: string, key = "") => {
  const Driver = key ? loadCipherDatabase() : PlainDatabase;
  const db = new Driver(path);
  if (key) {
    for (const pragma of SQLCIPHER_CONFIG_PRAGMAS) db.pragma(pragma);
    db.pragma(`key = '${escapeSqliteString(key)}'`);
  }
  return db;
};
const marker = (overrides: Record<string, unknown> = {}) => JSON.stringify({
  app: "tuari", format: 1, schemaVersion: 3, databaseFile: BACKUP_DB_FILE_NAME,
  encrypted: false, takenAt: "2026-01-20T12:00:00.000Z", ...overrides,
});
const makeSnapshot = (options: { encrypted?: boolean; key?: string; attachment?: Uint8Array } = {}) => {
  const root = makeRoot();
  const snapshot = join(root, "snapshot");
  mkdirSync(snapshot);
  const databasePath = join(snapshot, BACKUP_DB_FILE_NAME);
  const db = open(databasePath, options.key ?? "");
  db.pragma("user_version = 3");
  if (options.attachment) {
    const bytes = Buffer.from(options.attachment);
    const relativePath = "receipt/item.bin";
    const attachmentPath = join(snapshot, "attachments", relativePath);
    mkdirSync(join(snapshot, "attachments", "receipt"), { recursive: true });
    writeFileSync(attachmentPath, bytes);
    db.exec("CREATE TABLE expense_attachment (relative_path TEXT, byte_size INTEGER, sha256 TEXT)");
    db.prepare("INSERT INTO expense_attachment VALUES (?, ?, ?)").run(relativePath, bytes.length, createHash("sha256").update(bytes).digest("hex"));
  }
  db.close();
  writeFileSync(join(snapshot, BACKUP_MARKER_FILE_NAME), marker({ encrypted: Boolean(options.encrypted) }));
  return { root, snapshot, databasePath };
};
const sourceFingerprint = (root: string) => {
  const files: Array<{ path: string; bytes: string; size: number; mtime: number }> = [];
  const walk = (directory: string, prefix = "") => {
    for (const name of readdirSync(directory).sort()) {
      const path = join(directory, name);
      const rel = prefix ? `${prefix}/${name}` : name;
      const info = statSync(path);
      if (info.isDirectory()) walk(path, rel);
      else files.push({ path: rel, bytes: readFileSync(path).toString("hex"), size: info.size, mtime: info.mtimeMs });
    }
  };
  walk(root);
  return files;
};
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const recordFile = (sourcePath: string): SnapshotFile => {
  const info = lstatSync(sourcePath);
  return { relativePath: "tuari.sqlite", sourcePath, size: info.size, identity: snapshotFileIdentity(info) };
};

describe("verifyStandaloneSnapshot", () => {
  itPrivateTemp("checks a plain snapshot and leaves its files and metadata unchanged", async () => {
    const { snapshot } = makeSnapshot({ attachment: Buffer.from("synthetic attachment") });
    const before = sourceFingerprint(snapshot);
    const result = await verifyStandaloneSnapshot(snapshot, "", open);
    expect(result).toEqual({ status: "checks-passed", schemaVersion: 3, attachmentsVerified: 1, databaseIntegrity: "ok", applicationSchemaCompatibility: "not-checked" });
    expect(sourceFingerprint(snapshot)).toEqual(before);
  });

  it.skipIf(process.platform === "linux")("rejects unsupported platforms before creating a private temp directory", async () => {
    const { snapshot } = makeSnapshot();
    const ownedBefore = readdirSync(tmpdir()).filter(name => name.startsWith("tuari-verify-snapshot-")).sort();
    await expect(verifyStandaloneSnapshot(snapshot, "", open)).rejects.toThrow(/unsupported on this platform/);
    expect(readdirSync(tmpdir()).filter(name => name.startsWith("tuari-verify-snapshot-")).sort()).toEqual(ownedBefore);
  });

  itPrivateTemp("reports encrypted content unverified when no key is supplied", async () => {
    const { snapshot } = makeSnapshot();
    writeFileSync(join(snapshot, BACKUP_MARKER_FILE_NAME), marker({ encrypted: true }));
    const before = sourceFingerprint(snapshot);
    const openDatabase = () => { throw new Error("must not open encrypted content without a key"); };
    await expect(verifyStandaloneSnapshot(snapshot, "", openDatabase)).resolves.toMatchObject({ status: "content-unverified-key-required" });
    expect(sourceFingerprint(snapshot)).toEqual(before);
  });

  itCipherPrivateTemp("opens encrypted content with the supplied key and rejects a wrong key", async () => {
    const key = randomBytes(32).toString("hex");
    const { snapshot } = makeSnapshot({ encrypted: true, key });
    const before = sourceFingerprint(snapshot);
    await expect(verifyStandaloneSnapshot(snapshot, key, open)).resolves.toMatchObject({ status: "checks-passed", databaseIntegrity: "ok" });
    await expect(verifyStandaloneSnapshot(snapshot, randomBytes(32).toString("hex"), open)).rejects.toThrow();
    expect(sourceFingerprint(snapshot)).toEqual(before);
  });

  itPrivateTemp("rejects a missing or invalid marker and a missing database", async () => {
    const { snapshot, databasePath } = makeSnapshot();
    rmSync(join(snapshot, BACKUP_MARKER_FILE_NAME));
    await expect(verifyStandaloneSnapshot(snapshot, "", open)).rejects.toThrow(/marker/);
    writeFileSync(join(snapshot, BACKUP_MARKER_FILE_NAME), "not-json");
    await expect(verifyStandaloneSnapshot(snapshot, "", open)).rejects.toThrow(/marker/);
    rmSync(databasePath);
    await expect(verifyStandaloneSnapshot(snapshot, "", open)).rejects.toThrow(/database/);
  });

  itPrivateTemp("rejects corrupt databases and schema-version mismatches", async () => {
    const corrupt = makeSnapshot();
    writeFileSync(corrupt.databasePath, "SQLite format 3\0broken");
    await expect(verifyStandaloneSnapshot(corrupt.snapshot, "", open)).rejects.toThrow();
    const mismatch = makeSnapshot();
    const db = open(mismatch.databasePath);
    db.pragma("user_version = 4");
    db.close();
    await expect(verifyStandaloneSnapshot(mismatch.snapshot, "", open)).rejects.toThrow(/schema version/);
  });

  itPrivateTemp("rejects missing, mismatched, and escaping attachment references", async () => {
    const missing = makeSnapshot({ attachment: Buffer.from("expected") });
    rmSync(join(missing.snapshot, "attachments", "receipt", "item.bin"));
    await expect(verifyStandaloneSnapshot(missing.snapshot, "", open)).rejects.toThrow();
    const mismatch = makeSnapshot({ attachment: Buffer.from("expected") });
    writeFileSync(join(mismatch.snapshot, "attachments", "receipt", "item.bin"), "other");
    await expect(verifyStandaloneSnapshot(mismatch.snapshot, "", open)).rejects.toThrow();
    const escape = makeSnapshot();
    const db = open(escape.databasePath);
    db.exec("CREATE TABLE expense_attachment (relative_path TEXT, byte_size INTEGER, sha256 TEXT)");
    db.prepare("INSERT INTO expense_attachment VALUES ('../outside', 0, NULL)").run();
    db.close();
    await expect(verifyStandaloneSnapshot(escape.snapshot, "", open)).rejects.toThrow(/escaped/);
  });

  itPrivateTemp("rejects unexpected source files before opening SQLite", async () => {
    const { snapshot } = makeSnapshot();
    writeFileSync(join(snapshot, "tuari.sqlite-wal"), "unexpected");
    const openDatabase = () => { throw new Error("database must not open"); };
    await expect(verifyStandaloneSnapshot(snapshot, "", openDatabase)).rejects.toThrow(/Unexpected snapshot entry/);
  });

  it("rejects a file that grows after enumeration before reading its grown bytes", async () => {
    const root = makeRoot();
    const path = join(root, "tuari.sqlite");
    writeFileSync(path, "bounded");
    const record = recordFile(path);
    appendFileSync(path, "-grew-after-enumeration");
    await expect(readBoundedSnapshotFile(record)).rejects.toThrow(/changed before it was read/);
  });

  it("rejects replacement of a file after enumeration before reading replacement bytes", async () => {
    const root = makeRoot();
    const path = join(root, "tuari.sqlite");
    const replacement = join(root, "replacement.sqlite");
    writeFileSync(path, "original-size");
    const record = recordFile(path);
    writeFileSync(replacement, "replacement-size");
    renameSync(path, join(root, "original.sqlite"));
    renameSync(replacement, path);
    await expect(readBoundedSnapshotFile(record)).rejects.toThrow(/changed before it was read/);
  });

  itPrivateTemp("rejects an oversized attachment tree before opening SQLite", async () => {
    const { snapshot } = makeSnapshot();
    mkdirSync(join(snapshot, "attachments"));
    const oversizedPath = join(snapshot, "attachments", "oversized.bin");
    writeFileSync(oversizedPath, "");
    truncateSync(oversizedPath, 256 * 1024 * 1024 + 1);
    const openDatabase = () => { throw new Error("database must not open"); };
    await expect(verifyStandaloneSnapshot(snapshot, "", openDatabase)).rejects.toThrow(/byte limit/);
  });

  itPrivateTemp("rejects hardlinked snapshot files", async () => {
    const { snapshot, databasePath } = makeSnapshot();
    linkSync(databasePath, join(makeRoot(), "outside-link.sqlite"));
    await expect(verifyStandaloneSnapshot(snapshot, "", open)).rejects.toThrow(/hardlinked/);
  });

  itPrivateTemp("rejects symbolic links when the platform permits creating the fixture", async () => {
    const { snapshot, root } = makeSnapshot();
    const attachmentRoot = join(snapshot, "attachments");
    mkdirSync(attachmentRoot);
    const outside = join(root, "outside.bin");
    writeFileSync(outside, "outside");
    try {
      symlinkSync(outside, join(attachmentRoot, "linked.bin"), "file");
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (["EPERM", "EACCES", "ENOSYS"].includes(code ?? "")) return;
      throw error;
    }
    await expect(verifyStandaloneSnapshot(snapshot, "", open)).rejects.toThrow(/symbolic link/);
  });

  it("honors cancellation before creating a private copy", async () => {
    const { snapshot } = makeSnapshot();
    const controller = new AbortController();
    controller.abort(new Error("cancelled synthetic verification"));
    const ownedBefore = readdirSync(tmpdir()).filter(name => name.startsWith("tuari-verify-snapshot-")).sort();
    await expect(verifyStandaloneSnapshot(snapshot, "", open, controller.signal)).rejects.toThrow(/cancelled/);
    const ownedAfter = readdirSync(tmpdir()).filter(name => name.startsWith("tuari-verify-snapshot-")).sort();
    expect(ownedAfter).toEqual(ownedBefore);
  });

  itPrivateTemp("does not leave a verifier-owned temporary directory after a completed check", async () => {
    const { snapshot } = makeSnapshot();
    const ownedBefore = readdirSync(tmpdir()).filter(name => name.startsWith("tuari-verify-snapshot-")).sort();
    await verifyStandaloneSnapshot(snapshot, "", open);
    const ownedAfter = readdirSync(tmpdir()).filter(name => name.startsWith("tuari-verify-snapshot-")).sort();
    expect(ownedAfter).toEqual(ownedBefore);
  });
});
