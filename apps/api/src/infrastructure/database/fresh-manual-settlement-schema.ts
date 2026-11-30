import { createDatabaseConnection } from "./factory";
import { expenseAttachmentSchema, expenseAttachmentOwnerIndex } from "../../modules/expenses/expense-attachments";
import { freshExactSchemaPlan, freshExactSchemaPlanBeforeReceipts } from "./fresh-exact-schema-plan";
import { exactProjectMovementIndexStatements } from "./schema-definitions";
import { manualSettlementSchemaStatements } from "../../modules/company/adapters/manual-settlement-schema";
import { ensureFreshApplicationIdentity } from "./schema";
import { BetterSqlite3Executor } from "./sqlite-executor";
import type { BetterSqliteDatabase } from "../../types/sqlite";

const keys = ["fresh_exact_financial_v1", "payroll_opening_v1", "manual_debt_settlement_v1"];
// Shared identity metadata is attested and preserved separately by the lineage service.
const physical = (db: BetterSqliteDatabase) => db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name <> 'workspace_lineage' ORDER BY type,name").all();
const markers = (db: BetterSqliteDatabase) => db.prepare("SELECT slice,version FROM exact_money_schema ORDER BY slice").all();
const unsupported = () => new Error("Unsupported manual settlement schema: a fresh disposable or fully attested settlement application database is required");
async function construct(db: BetterSqliteDatabase, receipts = true) {
  const basePlan = receipts ? freshExactSchemaPlan : freshExactSchemaPlanBeforeReceipts;
  for (const statement of [...basePlan, ...manualSettlementSchemaStatements]) db.exec(statement);
  db.exec("INSERT INTO exact_money_schema(slice,version) VALUES ('manual_settlement',1)");
  await ensureFreshApplicationIdentity(new BetterSqlite3Executor(db));
  for (const key of keys) db.prepare("INSERT INTO app_schema_state(key,executed_at) VALUES (?,?)").run(key, new Date().toISOString());
}

/** Explicit disposable-data opt-in. Only known receipt and index additions upgrade an attested older graph. */
export async function ensureFreshManualSettlementApplicationSchema(db: BetterSqliteDatabase): Promise<void> {
  if (db.inTransaction) throw new Error("Manual settlement startup requires its own transaction");
  const oracle = createDatabaseConnection(":memory:", "");
  let expectedSchema: string;
  let expectedMarkers: string;
  let previousSchema: string;
  let previousSchemaWithProjectMovementIndexes: string;
  let beforeIndex: string;
  let beforeIndexWithProjectMovementIndexes: string;
  let beforeProjectMovementIndexes: string;
  try {
    await construct(oracle, false);
    previousSchema = JSON.stringify(physical(oracle));
    for (const statement of exactProjectMovementIndexStatements) oracle.exec(statement);
    previousSchemaWithProjectMovementIndexes = JSON.stringify(physical(oracle));
    oracle.exec(expenseAttachmentSchema);
    beforeIndexWithProjectMovementIndexes = JSON.stringify(physical(oracle));
    oracle.exec("DROP INDEX inventory_movement_to_project_material_idx; DROP INDEX inventory_movement_from_project_material_idx");
    beforeIndex = JSON.stringify(physical(oracle));
    oracle.exec(expenseAttachmentOwnerIndex);
    beforeProjectMovementIndexes = JSON.stringify(physical(oracle));
    for (const statement of exactProjectMovementIndexStatements) oracle.exec(statement);
    expectedSchema = JSON.stringify(physical(oracle));
    expectedMarkers = JSON.stringify(markers(oracle));
  } finally { oracle.close(); }
  db.pragma("foreign_keys=ON");
  db.exec("BEGIN IMMEDIATE");
  try {
    if (physical(db).length === 0) await construct(db);
    if ([previousSchema, previousSchemaWithProjectMovementIndexes].includes(JSON.stringify(physical(db))) && JSON.stringify(markers(db)) === expectedMarkers) {
      for (const key of keys) if (!db.prepare("SELECT key FROM app_schema_state WHERE key=?").get(key)) throw unsupported();
      db.exec(expenseAttachmentSchema);
    }
    if ([beforeIndex, beforeIndexWithProjectMovementIndexes].includes(JSON.stringify(physical(db))) && JSON.stringify(markers(db)) === expectedMarkers) {
      for (const key of keys) if (!db.prepare("SELECT key FROM app_schema_state WHERE key=?").get(key)) throw unsupported();
      db.exec(expenseAttachmentOwnerIndex);
    }
    if (JSON.stringify(physical(db)) === beforeProjectMovementIndexes) {
      if (JSON.stringify(markers(db)) !== expectedMarkers) throw unsupported();
      for (const key of keys) if (!db.prepare("SELECT key FROM app_schema_state WHERE key=?").get(key)) throw unsupported();
      for (const statement of exactProjectMovementIndexStatements) db.exec(statement);
    }
    if (JSON.stringify(physical(db)) !== expectedSchema) throw unsupported();
    if (JSON.stringify(markers(db)) !== expectedMarkers) throw unsupported();
    for (const key of keys) if (!db.prepare("SELECT key FROM app_schema_state WHERE key=?").get(key)) throw unsupported();
    if ((db.pragma("foreign_key_check") as unknown[]).length) throw unsupported();
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
