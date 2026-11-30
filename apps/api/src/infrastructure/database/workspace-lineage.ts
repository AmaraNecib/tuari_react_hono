import { randomUUID } from "node:crypto";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";

import type { BetterSqliteDatabase } from "../../types/sqlite";

const lineageIdSchema = z.string().uuid();
const LINEAGE_TABLE = `
  CREATE TABLE IF NOT EXISTS workspace_lineage (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    lineage_id TEXT NOT NULL
  )
`;

type LineageIntent = "continue" | "independent-copy";
type LineageState = {
  status: "ready" | "confirmation_required";
  lineageId: string | null;
  reason: string | null;
};

export type WorkspaceLineage = {
  getState: () => LineageState;
  confirm: (intent: LineageIntent) => { success: true; state: LineageState } | { success: false; reason: string };
};

/** Atomically reserve a missing database file so concurrent starts cannot both claim it is new. */
export function claimNewWorkspaceDatabase(databasePath: string): boolean {
  if (databasePath === ":memory:") return true;
  let descriptor: number;
  try {
    mkdirSync(dirname(databasePath), { recursive: true });
    descriptor = openSync(databasePath, "wx", 0o600);
  } catch {
    return false;
  }
  closeSync(descriptor);
  return true;
}

function assertLineageLayout(database: BetterSqliteDatabase): void {
  const columns = database.prepare("PRAGMA table_info(workspace_lineage)").all() as Array<{
    name: string; type: string; pk: number; notnull: number;
  }>;
  const singleton = columns.find(column => column.name === "singleton");
  const identity = columns.find(column => column.name === "lineage_id");
  if (singleton?.type.toUpperCase() !== "INTEGER" || singleton.pk !== 1
    || identity?.type.toUpperCase() !== "TEXT" || identity.notnull !== 1) {
    throw new Error("Workspace lineage metadata has an incompatible table layout. Backups are blocked and the existing table was preserved. Ask the workspace administrator to review the metadata; no automatic repair was attempted.");
  }
}

function readLineageId(database: BetterSqliteDatabase): string | null {
  assertLineageLayout(database);
  const row = database.prepare(
    "SELECT lineage_id FROM workspace_lineage WHERE singleton = 1",
  ).get() as { lineage_id?: unknown } | undefined;
  const parsed = lineageIdSchema.safeParse(row?.lineage_id);
  return parsed.success ? parsed.data : null;
}

function writeLineageId(database: BetterSqliteDatabase, lineageId: string): void {
  const parsed = lineageIdSchema.parse(lineageId);
  database.exec(LINEAGE_TABLE);
  assertLineageLayout(database);
  database.prepare(`
    INSERT INTO workspace_lineage(singleton, lineage_id) VALUES (1, ?)
    ON CONFLICT(singleton) DO UPDATE SET lineage_id = excluded.lineage_id
  `).run(parsed);
}

/**
 * Load durable workspace identity without adopting metadata from an existing file.
 * Existing workspaces require an authenticated owner decision for each process run.
 */
export function createWorkspaceLineage(
  database: BetterSqliteDatabase,
  isNewWorkspace: boolean,
): WorkspaceLineage {
  let identityReadFailure: string | null = null;
  let lineageId: string | null = null;
  let confirmed = false;

  try {
    database.exec(LINEAGE_TABLE);
    lineageId = readLineageId(database);
    if (isNewWorkspace) {
      if (lineageId === null) {
        const nextId = randomUUID();
        writeLineageId(database, nextId);
        lineageId = nextId;
      }
      confirmed = true;
    }
  } catch (error) {
    identityReadFailure = error instanceof Error ? error.message : String(error);
  }

  const getState = (): LineageState => ({
    status: confirmed && lineageId !== null ? "ready" : "confirmation_required",
    lineageId,
    reason: identityReadFailure,
  });

  return {
    getState,
    confirm(intent) {
      try {
        if (intent === "continue") {
          const current = readLineageId(database);
          if (current === null) {
            return { success: false, reason: "Workspace lineage metadata is missing or invalid. Start a new independent lineage." };
          }
          lineageId = current;
        } else {
          const nextId = randomUUID();
          writeLineageId(database, nextId);
          lineageId = nextId;
        }
        identityReadFailure = null;
        confirmed = true;
        return { success: true, state: getState() };
      } catch (error) {
        identityReadFailure = error instanceof Error ? error.message : String(error);
        confirmed = false;
        return { success: false, reason: `Workspace lineage could not be saved: ${identityReadFailure}` };
      }
    },
  };
}

/** Assign a fresh identity to an explicitly independent restored copy. */
export function assignIndependentWorkspaceLineage(database: BetterSqliteDatabase): string {
  const lineageId = randomUUID();
  writeLineageId(database, lineageId);
  return lineageId;
}
