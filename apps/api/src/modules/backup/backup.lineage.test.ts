import Database from "better-sqlite3";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BACKUP_DB_FILE_NAME, BACKUP_MARKER_FILE_NAME, createBackupService } from "./backup.service";
import type { BackupSnapshotter } from "./backup.types";

const roots: string[] = [];
const makeRoot = () => {
  const root = mkdtempSync(join(tmpdir(), "tuari-backup-lineage-"));
  roots.push(root);
  return root;
};
const now = () => new Date("2026-01-15T08:00:00.000Z");
const idA = "11111111-1111-4111-8111-111111111111";
const idB = "22222222-2222-4222-8222-222222222222";

function lineage(initialId: string | null, ready: boolean) {
  let currentId = initialId;
  let confirmed = ready;
  return {
    getState: () => ({ status: confirmed ? "ready" as const : "confirmation_required" as const, lineageId: currentId, reason: null }),
    confirm: (intent: "continue" | "independent-copy") => {
      if (intent === "continue" && currentId === null) return { success: false as const, reason: "lineage missing" };
      if (intent === "independent-copy") currentId = idB;
      confirmed = true;
      return { success: true as const, state: { status: "ready" as const, lineageId: currentId, reason: null } };
    },
  };
}

const snapshot: BackupSnapshotter = async outputPath => {
  writeFileSync(outputPath, "SQLite format 3\u0000");
  return { schemaVersion: 0, encrypted: false };
};

function writeOwnedSnapshot(root: string, lineageId: string, date: string) {
  const directory = join(root, lineageId, date);
  mkdirSync(directory, { recursive: true });
  const db = new Database(join(directory, BACKUP_DB_FILE_NAME));
  db.exec("CREATE TABLE proof (id INTEGER)");
  db.close();
  writeFileSync(join(directory, BACKUP_MARKER_FILE_NAME), JSON.stringify({
    app: "tuari", format: 1, schemaVersion: 0, databaseFile: BACKUP_DB_FILE_NAME,
    encrypted: false, takenAt: "2026-01-01T08:00:00.000Z", lineageId,
  }));
  writeFileSync(join(root, lineageId, ".tuari-lineage.json"), JSON.stringify({ version: 1, lineageId }));
  return directory;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("backup lineage ownership", () => {
  it("isolates two workspaces sharing one root and prunes only the active lineage", async () => {
    const root = makeRoot();
    const aOld = writeOwnedSnapshot(root, idA, "2026-01-01");
    const bOld = writeOwnedSnapshot(root, idB, "2026-01-01");
    const foreign = join(root, idA, "2026-01-02");
    mkdirSync(foreign, { recursive: true });
    copyFileSync(join(bOld, BACKUP_DB_FILE_NAME), join(foreign, BACKUP_DB_FILE_NAME));
    copyFileSync(join(bOld, BACKUP_MARKER_FILE_NAME), join(foreign, BACKUP_MARKER_FILE_NAME));
    const untagged = join(root, idA, "2026-01-03");
    mkdirSync(untagged, { recursive: true });
    writeFileSync(join(untagged, "keep.txt"), "unowned");

    const serviceA = createBackupService({ snapshot, backupsRootPath: root, workspaceLineage: lineage(idA, true), now, policy: { daily: 0, weekly: 0, monthly: 0 } });
    const serviceB = createBackupService({ snapshot, backupsRootPath: root, workspaceLineage: lineage(idB, true), now, policy: { daily: 0, weekly: 0, monthly: 0 } });
    expect(serviceB.getStatus().lastBackupPath).toBe(bOld);

    expect(await serviceB.runDueBackup()).toMatchObject({ status: "created", path: join(root, idB, "2026-01-14") });
    expect(existsSync(join(aOld, BACKUP_DB_FILE_NAME))).toBe(true);
    expect(existsSync(join(bOld, BACKUP_DB_FILE_NAME))).toBe(false);
    expect(readFileSync(join(untagged, "keep.txt"), "utf8")).toBe("unowned");
    const marker = JSON.parse(readFileSync(join(root, idB, "2026-01-14", BACKUP_MARKER_FILE_NAME), "utf8"));
    expect(marker.lineageId).toBe(idB);
    expect(serviceA.getStatus().lastBackupPath).toBe(aOld);
    expect(await serviceA.runDueBackup()).toMatchObject({ status: "created", path: join(root, idA, "2026-01-14") });
    expect(existsSync(join(root, idB, "2026-01-14", BACKUP_DB_FILE_NAME))).toBe(true);
    expect(existsSync(join(aOld, BACKUP_DB_FILE_NAME))).toBe(false);
    expect(readFileSync(join(untagged, "keep.txt"), "utf8")).toBe("unowned");
    expect(existsSync(join(foreign, BACKUP_DB_FILE_NAME))).toBe(true);
  });

  it("blocks backup as a visible failure until an owner confirms existing-workspace intent", async () => {
    const root = makeRoot();
    const untagged = join(root, "2026-01-14");
    mkdirSync(untagged);
    writeFileSync(join(untagged, "keep.txt"), "foreign");
    const takeSnapshot = vi.fn(snapshot);
    const service = createBackupService({ snapshot: takeSnapshot, backupsRootPath: root, workspaceLineage: lineage(null, false), now });

    expect(service.getStatus().lineageStatus).toBe("confirmation_required");
    expect(service.getStatus().lastFailure?.reason).toContain("confirmation required");
    expect(await service.runDueBackup()).toMatchObject({ status: "failed", reason: /confirmation required/ });
    expect(takeSnapshot).not.toHaveBeenCalled();
    expect(readFileSync(join(untagged, "keep.txt"), "utf8")).toBe("foreign");

    expect(service.confirmLineage("independent-copy")).toEqual({ success: true });
    expect(service.getStatus().lineageStatus).toBe("ready");
    expect(await service.runDueBackup()).toMatchObject({ status: "created", path: join(root, idB, "2026-01-14") });
  });

  it.each(["success", "failure"] as const)("blocks lineage changes until a pending snapshot settles with %s", async outcome => {
    const root = makeRoot();
    const identity = lineage(idA, true);
    let finish!: () => void;
    const gate = new Promise<void>(resolve => { finish = resolve; });
    const takeSnapshot = vi.fn(async (output: string) => {
      await gate;
      if (outcome === "failure") throw new Error("snapshot failed");
      return snapshot(output);
    });
    const service = createBackupService({ snapshot: takeSnapshot, backupsRootPath: root, workspaceLineage: identity, now });
    const run = service.runDueBackup();
    expect(takeSnapshot).toHaveBeenCalledTimes(1);
    const confirmation = service.confirmLineage("independent-copy");
    const during = identity.getState().lineageId;
    finish();
    const result = await run;
    expect(confirmation).toMatchObject({ success: false, reason: /backup.*running/i });
    expect(during).toBe(idA);
    expect(result.status).toBe(outcome === "success" ? "created" : "failed");
    expect(service.confirmLineage("independent-copy")).toEqual({ success: true });
    expect(identity.getState().lineageId).toBe(idB);
    expect(service.getStatus().lastBackupPath).toBeNull();
    if (outcome === "success") {
      const marker = JSON.parse(readFileSync(join(root, idA, "2026-01-14", BACKUP_MARKER_FILE_NAME), "utf8"));
      expect(marker.lineageId).toBe(idA);
    }
  });

  it("automatically retries a blocked startup backup after owner confirmation", async () => {
    const root = makeRoot();
    const takeSnapshot = vi.fn(snapshot);
    const service = createBackupService({ snapshot: takeSnapshot, backupsRootPath: root, workspaceLineage: lineage(idA, false), now });
    expect(await service.runDueBackup()).toMatchObject({ status: "failed", reason: /confirmation required/ });
    expect(service.confirmLineage("continue")).toEqual({ success: true });
    await vi.waitFor(() => expect(service.getStatus().lastBackupPath).toBe(join(root, idA, "2026-01-14")));
    expect(takeSnapshot).toHaveBeenCalledTimes(1);
    expect(service.getStatus().lastFailure).toBeNull();
  });

  it("shares an in-flight automatic backup with an explicit due-backup request", async () => {
    const root = makeRoot();
    let finish!: () => void;
    const gate = new Promise<void>(resolve => { finish = resolve; });
    const takeSnapshot = vi.fn(async (output: string) => { await gate; return snapshot(output); });
    const service = createBackupService({ snapshot: takeSnapshot, backupsRootPath: root, workspaceLineage: lineage(idA, false), now });
    expect(service.confirmLineage("continue")).toEqual({ success: true });
    const first = service.runDueBackup();
    const second = service.runDueBackup();
    const calls = takeSnapshot.mock.calls.length;
    finish();
    const results = await Promise.all([first, second]);
    expect(calls).toBe(1);
    expect(results).toEqual([expect.objectContaining({ status: "created" }), expect.objectContaining({ status: "created" })]);
  });

  it("refuses a malformed namespace claim and leaves its contents unchanged", async () => {
    const root = makeRoot();
    const namespace = join(root, idA);
    mkdirSync(namespace, { recursive: true });
    writeFileSync(join(namespace, ".tuari-lineage.json"), JSON.stringify({ version: 1, lineageId: idB }));
    const service = createBackupService({ snapshot, backupsRootPath: root, workspaceLineage: lineage(idA, true), now });

    expect(service.getStatus().lastFailure?.reason).toContain("ownership mismatch");
    expect(await service.runDueBackup()).toMatchObject({ status: "failed", reason: /ownership mismatch/ });
    expect(readFileSync(join(namespace, ".tuari-lineage.json"), "utf8")).toBe(JSON.stringify({ version: 1, lineageId: idB }));
    expect(existsSync(join(namespace, "2026-01-14"))).toBe(false);
  });
});
