import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { createDatabaseConnection } from "./factory";
import {
  createWorkspaceLineage,
  claimNewWorkspaceDatabase,
} from "./workspace-lineage";

const roots: string[] = [];
const open = (name: string) => {
  const root = mkdtempSync(join(tmpdir(), "tuari-lineage-"));
  roots.push(root);
  return { path: join(root, name), root };
};

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("workspace lineage", () => {
  it("assigns a distinct durable ID only when the database is demonstrably new", () => {
    const a = open("a.sqlite");
    const b = open("b.sqlite");
    expect(claimNewWorkspaceDatabase(a.path)).toBe(true);
    expect(claimNewWorkspaceDatabase(a.path)).toBe(false);
    const dbA = createDatabaseConnection(a.path, "");
    const dbB = createDatabaseConnection(b.path, "");
    try {
      const lineageA = createWorkspaceLineage(dbA, true);
      const lineageB = createWorkspaceLineage(dbB, true);
      expect(lineageA.getState().status).toBe("ready");
      expect(lineageA.getState().lineageId).toMatch(/^[0-9a-f-]{36}$/i);
      expect(lineageB.getState().lineageId).not.toBe(lineageA.getState().lineageId);
      expect(claimNewWorkspaceDatabase(a.path)).toBe(false);
    } finally {
      dbA.close();
      dbB.close();
    }
  });

  it("atomically claims a new database beneath a missing parent directory", () => {
    const workspace = open("nested/data/workspace.sqlite");
    const isNew = claimNewWorkspaceDatabase(workspace.path);
    expect(isNew).toBe(true);
    expect(claimNewWorkspaceDatabase(workspace.path)).toBe(false);
    const db = createDatabaseConnection(workspace.path, "");
    try {
      expect(createWorkspaceLineage(db, isNew).getState()).toMatchObject({ status: "ready" });
    } finally {
      db.close();
    }
  });

  it("does not expose a new identity when its initial persistence fails", () => {
    const workspace = open("workspace.sqlite");
    const db = createDatabaseConnection(workspace.path, "");
    try {
      db.exec(`CREATE TABLE workspace_lineage (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1), lineage_id TEXT NOT NULL
      );
      CREATE TRIGGER reject_lineage BEFORE INSERT ON workspace_lineage
      BEGIN SELECT RAISE(ABORT, 'lineage write blocked'); END;`);
      const lineage = createWorkspaceLineage(db, true);
      expect(lineage.getState()).toMatchObject({
        status: "confirmation_required", lineageId: null, reason: "lineage write blocked",
      });
      expect(db.prepare("SELECT * FROM workspace_lineage").all()).toEqual([]);
    } finally {
      db.close();
    }
  });

  it("does not trust copied durable metadata until the owner confirms intent", () => {
    const first = open("workspace.sqlite");
    const db = createDatabaseConnection(first.path, "");
    let id = "";
    try {
      id = createWorkspaceLineage(db, true).getState().lineageId!;
    } finally {
      db.close();
    }

    const reopened = createDatabaseConnection(first.path, "");
    try {
      const lineage = createWorkspaceLineage(reopened, false);
      expect(lineage.getState()).toMatchObject({ status: "confirmation_required", lineageId: id });
      expect(lineage.confirm("continue")).toMatchObject({ success: true, state: { status: "ready", lineageId: id } });
    } finally {
      reopened.close();
    }
  });

  it("starts a new lineage only after explicit independent-copy intent", () => {
    const workspace = open("workspace.sqlite");
    const db = createDatabaseConnection(workspace.path, "");
    try {
      const original = createWorkspaceLineage(db, true).getState().lineageId;
      const lineage = createWorkspaceLineage(db, false);
      const result = lineage.confirm("independent-copy");
      expect(result.success).toBe(true);
      expect(lineage.getState().lineageId).not.toBe(original);
      expect(lineage.getState().status).toBe("ready");
    } finally {
      db.close();
    }
  });

  it("replaces an invalid UUID only after owner intent without changing the metadata schema", () => {
    const workspace = open("workspace.sqlite");
    const db = createDatabaseConnection(workspace.path, "");
    try {
      createWorkspaceLineage(db, true);
      db.prepare("UPDATE workspace_lineage SET lineage_id = ?").run("invalid");
      const lineage = createWorkspaceLineage(db, false);
      expect(lineage.confirm("continue").success).toBe(false);
      expect(lineage.confirm("independent-copy").success).toBe(true);
      expect(createWorkspaceLineage(db, false).getState().lineageId).toBe(lineage.getState().lineageId);
      expect(lineage.getState().lineageId).toMatch(/^[0-9a-f-]{36}$/i);
    } finally {
      db.close();
    }
  });

  it("preserves an incompatible metadata table and reports why backup stays blocked", () => {
    const workspace = open("workspace.sqlite");
    const db = createDatabaseConnection(workspace.path, "");
    try {
      db.exec("CREATE TABLE workspace_lineage (broken TEXT); INSERT INTO workspace_lineage VALUES (\'preserve me\')");
      const lineage = createWorkspaceLineage(db, false);
      expect(lineage.getState()).toMatchObject({ status: "confirmation_required", lineageId: null, reason: expect.stringContaining("incompatible table layout") });
      expect(lineage.confirm("continue")).toMatchObject({ success: false, reason: expect.stringContaining("existing table was preserved") });
      expect(lineage.confirm("independent-copy")).toMatchObject({ success: false, reason: expect.stringContaining("existing table was preserved") });
      expect(lineage.getState()).toMatchObject({ status: "confirmation_required", lineageId: null });
      expect(db.prepare("SELECT broken FROM workspace_lineage").all()).toEqual([{ broken: "preserve me" }]);
    } finally {
      db.close();
    }
  });
});
