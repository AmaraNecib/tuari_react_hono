import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createDatabaseConnection } from "./factory";
import { ensureFreshExactApplicationSchema } from "./fresh-exact-schema";
import { ensureFreshExperimentalInvoiceSettlementSchema } from "./fresh-experimental-invoice-settlement-schema";
import { ensureFreshSupportedInvoiceSettlementSchema } from "./fresh-supported-invoice-settlement-schema";

const snapshot = (db: ReturnType<typeof createDatabaseConnection>) => ({
  schema: db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name").all(),
  markers: db.prepare("SELECT * FROM exact_money_schema ORDER BY slice").all(),
  app: db.prepare("SELECT key FROM app_schema_state ORDER BY key").all(),
  foreignKeyViolations: db.pragma("foreign_key_check"),
  totalChanges: db.prepare("SELECT total_changes() AS count").get(),
});

it("creates and reattests only the supported profile identity on the settled physical layout", async () => {
  const db = createDatabaseConnection(":memory:", "", { journalMode: "preserve" });
  try {
    await ensureFreshSupportedInvoiceSettlementSchema(db);
    expect(db.prepare("SELECT slice,version FROM exact_money_schema ORDER BY slice").all()).toContainEqual({ slice: "invoice_supported_settlement", version: 1 });
    expect(db.prepare("SELECT key FROM app_schema_state WHERE key='fresh_supported_invoice_settlement_v1'").get()).toBeTruthy();
    expect(db.prepare("SELECT key FROM app_schema_state WHERE key='fresh_experimental_invoice_settlement_v2'").get()).toBeUndefined();
    expect(db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='invoice'").get()).toMatchObject({ sql: expect.stringContaining("settled_amount_minor") });
    const experimental = createDatabaseConnection(":memory:", "", { journalMode: "preserve" });
    try {
      await ensureFreshExperimentalInvoiceSettlementSchema(experimental);
      expect(snapshot(db).schema).toEqual(snapshot(experimental).schema);
    } finally {
      experimental.close();
    }

    const beforeReattestation = snapshot(db);
    await ensureFreshSupportedInvoiceSettlementSchema(db);
    expect(snapshot(db)).toEqual(beforeReattestation);
  } finally {
    db.close();
  }
});

it.each(["supported", "experimental"] as const)("upgrades the attested prior %s profile with indexes only", async kind => {
  const db = createDatabaseConnection(":memory:", "", { journalMode: "preserve" });
  const initialize = kind === "supported" ? ensureFreshSupportedInvoiceSettlementSchema : ensureFreshExperimentalInvoiceSettlementSchema;
  try {
    await initialize(db);
    db.prepare(`INSERT INTO inventory_movement(id,movement_type,item_type,quantity,occurred_at,created_at)
      VALUES ('preserved-movement','PURCHASE','CONSUMABLE',1,'2026-11-25T12:00:00.000Z','2026-11-25T12:00:00.000Z')`).run();
    db.exec("DROP INDEX inventory_movement_to_project_material_idx; DROP INDEX inventory_movement_from_project_material_idx");
    const rows = db.prepare("SELECT * FROM inventory_movement ORDER BY id").all();
    const beforeMarkers = db.prepare("SELECT * FROM exact_money_schema ORDER BY slice").all();
    const beforeApp = db.prepare("SELECT key FROM app_schema_state ORDER BY key").all();
    await initialize(db);
    expect(db.prepare("SELECT * FROM inventory_movement ORDER BY id").all()).toEqual(rows);
    expect(db.prepare("SELECT * FROM exact_money_schema ORDER BY slice").all()).toEqual(beforeMarkers);
    expect(db.prepare("SELECT key FROM app_schema_state ORDER BY key").all()).toEqual(beforeApp);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name LIKE 'inventory_movement_%_project_material_idx' ORDER BY name").all()).toEqual([
      { name: "inventory_movement_from_project_material_idx" },
      { name: "inventory_movement_to_project_material_idx" },
    ]);
  } finally { db.close(); }
});

it.each(["exact", "experimental"] as const)("refuses the existing %s profile without writes", async kind => {
  const path = join(mkdtempSync(join(tmpdir(), `tuari-615-supported-refuse-${kind}-`)), "app.sqlite");
  let db = createDatabaseConnection(path, "", { journalMode: "preserve" });
  try {
    if (kind === "exact") await ensureFreshExactApplicationSchema(db);
    else await ensureFreshExperimentalInvoiceSettlementSchema(db);
    db.close();
    const beforeHash = createHash("sha256").update(readFileSync(path)).digest("hex");
    db = createDatabaseConnection(path, "", { journalMode: "preserve" });
    const before = snapshot(db);
    await expect(ensureFreshSupportedInvoiceSettlementSchema(db)).rejects.toThrow(/supported invoice settlement schema/i);
    expect(snapshot(db)).toEqual(before);
    db.close();
    expect(createHash("sha256").update(readFileSync(path)).digest("hex")).toBe(beforeHash);
  } finally {
    db.close();
  }
});

it.each(["physical-schema", "invoice-marker", "app-marker", "foreign-key", "project-movement-index"] as const)("refuses a tampered supported graph without writes (%s)", async tamper => {
  const db = createDatabaseConnection(":memory:", "", { journalMode: "preserve" });
  try {
    await ensureFreshSupportedInvoiceSettlementSchema(db);
    if (tamper === "physical-schema") db.exec("DROP TRIGGER exact_invoice_owner_immutable");
    if (tamper === "invoice-marker") db.prepare("UPDATE exact_money_schema SET version=99 WHERE slice='invoice_supported_settlement'").run();
    if (tamper === "app-marker") db.prepare("DELETE FROM app_schema_state WHERE key='fresh_supported_invoice_settlement_v1'").run();
    if (tamper === "project-movement-index") db.exec("DROP INDEX inventory_movement_to_project_material_idx; CREATE INDEX inventory_movement_to_project_material_idx ON inventory_movement(id) WHERE item_type='CONSUMABLE'");
    if (tamper === "foreign-key") {
      db.pragma("foreign_keys=OFF");
      db.prepare("INSERT INTO invoice_line_item(id,invoice_id,description,line_order,price_source) VALUES ('orphan','missing','x',0,'{}')").run();
      db.pragma("foreign_keys=ON");
    }
    const before = snapshot(db);
    await expect(ensureFreshSupportedInvoiceSettlementSchema(db)).rejects.toThrow(/supported invoice settlement schema/i);
    expect(snapshot(db)).toEqual(before);
  } finally {
    db.close();
  }
});
