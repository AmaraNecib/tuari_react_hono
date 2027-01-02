import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it } from "vitest";
import { createDatabaseConnection } from "../../infrastructure/database/factory";
import { BACKUP_DB_FILE_NAME, BACKUP_MARKER_FILE_NAME } from "./backup.service";
import { PrivateSnapshotTempUnsupportedError, verifyStandaloneSnapshot } from "./verify-standalone-snapshot";

const roots: string[] = [];
const createSnapshot = () => {
  const root = mkdtempSync(join(tmpdir(), "tuari-verify-default-integration-"));
  roots.push(root);
  const snapshot = join(root, "snapshot");
  mkdirSync(snapshot);
  const databasePath = join(snapshot, BACKUP_DB_FILE_NAME);
  const db = createDatabaseConnection(databasePath, "");
  db.pragma("user_version = 0");
  db.close();
  writeFileSync(join(snapshot, BACKUP_MARKER_FILE_NAME), JSON.stringify({
    app: "tuari", format: 1, schemaVersion: 0, databaseFile: BACKUP_DB_FILE_NAME,
    encrypted: false, takenAt: "2026-01-20T12:00:00.000Z",
  }));
  return { root, snapshot };
};
const fingerprint = (snapshot: string) => readdirSync(snapshot).sort().map(name => {
  const path = join(snapshot, name);
  const bytes = readFileSync(path);
  return { name, bytes: createHash("sha256").update(bytes).digest("hex"), size: bytes.length };
});

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

it("uses the production database factory on supported platforms", async () => {
  const { snapshot } = createSnapshot();
  const before = fingerprint(snapshot);
  if (process.platform !== "linux") {
    const privateRootsBefore = readdirSync(tmpdir()).filter(name => name.startsWith("tuari-verify-snapshot-")).sort();
    await expect(verifyStandaloneSnapshot(snapshot)).rejects.toBeInstanceOf(PrivateSnapshotTempUnsupportedError);
    expect(readdirSync(tmpdir()).filter(name => name.startsWith("tuari-verify-snapshot-")).sort()).toEqual(privateRootsBefore);
  } else {
    await expect(verifyStandaloneSnapshot(snapshot)).resolves.toMatchObject({ status: "checks-passed", databaseIntegrity: "ok" });
  }
  expect(fingerprint(snapshot)).toEqual(before);
});

it("runs the CLI help and hides sentinel paths at the process boundary", () => {
  const requireFromTest = createRequire(import.meta.url);
  const tsxCli = requireFromTest.resolve("tsx/cli");
  const cliPath = fileURLToPath(new URL("./verify-standalone-snapshot.cli.ts", import.meta.url));
  const apiRoot = resolve(dirname(cliPath), "../../..");
  const env = { ...process.env, APP_DB_KEY: "" };
  const help = spawnSync(process.execPath, [tsxCli, cliPath, "--help"], { cwd: apiRoot, encoding: "utf8", env, timeout: 30_000 });
  expect(help.status).toBe(0);
  expect(help.stdout).toContain("Windows and other platforms fail closed.");
  expect(help.stdout).toContain("Application schema compatibility is not checked");

  const { root, snapshot } = createSnapshot();
  const before = fingerprint(snapshot);
  const rootEntriesBefore = readdirSync(root).sort();
  const verified = spawnSync(process.execPath, [tsxCli, cliPath, snapshot], { cwd: apiRoot, encoding: "utf8", env, timeout: 30_000 });
  if (process.platform === "linux") {
    expect(verified.status).toBe(0);
    expect(verified.stdout.trim()).toBe("Snapshot checks passed: database integrity ok; schema marker 0; 0 attachments checked. Application schema compatibility was not checked.");
    expect(verified.stderr).toBe("");
  } else {
    expect(verified.status).toBe(1);
    expect(verified.stdout).toBe("");
    expect(verified.stderr.trim()).toBe("Snapshot verification is unsupported on this platform. No restore was created.");
  }
  expect(fingerprint(snapshot)).toEqual(before);
  expect(readdirSync(root).sort()).toEqual(rootEntriesBefore);

  const sentinel = "CUSTOMER_PATH_SENTINEL_82bf3c7a";
  const db = createDatabaseConnection(join(snapshot, BACKUP_DB_FILE_NAME), "");
  db.exec("CREATE TABLE expense_attachment (relative_path TEXT, byte_size INTEGER, sha256 TEXT)");
  db.prepare("INSERT INTO expense_attachment VALUES (?, 1, NULL)").run(`receipt/${sentinel}.bin`);
  db.close();
  const failed = spawnSync(process.execPath, [tsxCli, cliPath, snapshot], { cwd: apiRoot, encoding: "utf8", env, timeout: 30_000 });
  expect(failed.status).toBe(1);
  const expectedFailure = process.platform === "linux"
    ? "Snapshot verification failed. No restore was created. Check the snapshot and retry."
    : "Snapshot verification is unsupported on this platform. No restore was created.";
  expect(failed.stderr.trim()).toBe(expectedFailure);
  expect(`${failed.stdout}\n${failed.stderr}`).not.toContain(sentinel);
  expect(`${failed.stdout}\n${failed.stderr}`).not.toContain("ENOENT");
});
