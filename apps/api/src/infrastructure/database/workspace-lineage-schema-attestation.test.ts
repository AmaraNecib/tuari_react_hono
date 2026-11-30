import { expect, it } from "vitest";

import { createDatabaseConnection } from "./factory";
import { ensureFreshExactApplicationSchema } from "./fresh-exact-schema";
import { ensureFreshExperimentalInvoiceSettlementSchema } from "./fresh-experimental-invoice-settlement-schema";
import { ensureFreshManualSettlementApplicationSchema } from "./fresh-manual-settlement-schema";
import { ensureFreshSupportedInvoiceSettlementSchema } from "./fresh-supported-invoice-settlement-schema";
import { createWorkspaceLineage } from "./workspace-lineage";

type SchemaAttestor = (database: ReturnType<typeof createDatabaseConnection>) => Promise<void>;

const profiles: [string, SchemaAttestor][] = [
  ["exact", ensureFreshExactApplicationSchema],
  ["supported", ensureFreshSupportedInvoiceSettlementSchema],
  ["experimental", ensureFreshExperimentalInvoiceSettlementSchema],
  ["manual settlement", ensureFreshManualSettlementApplicationSchema],
];

function captureSchema(database: ReturnType<typeof createDatabaseConnection>) {
  return database.prepare(
    "SELECT type,name,tbl_name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name",
  ).all();
}

it.each(profiles)("reattests the %s financial schema with the separate workspace lineage metadata", async (_name, attest) => {
  const database = createDatabaseConnection(":memory:", "", { journalMode: "preserve" });
  try {
    await attest(database);
    const lineage = createWorkspaceLineage(database, true);
    expect(lineage.getState()).toMatchObject({ status: "ready", lineageId: expect.any(String) });

    const before = captureSchema(database);
    await attest(database);
    expect(captureSchema(database)).toEqual(before);
  } finally {
    database.close();
  }
});

it.each(profiles)("still refuses an unknown table in the %s financial schema without changing it", async (_name, attest) => {
  const database = createDatabaseConnection(":memory:", "", { journalMode: "preserve" });
  try {
    await attest(database);
    createWorkspaceLineage(database, true);
    database.exec("CREATE TABLE unknown_extension_table (value TEXT NOT NULL)");
    const before = captureSchema(database);

    await expect(attest(database)).rejects.toThrow(/schema/i);
    expect(captureSchema(database)).toEqual(before);
  } finally {
    database.close();
  }
});
