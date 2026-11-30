import { cp, mkdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { createDatabaseConnection } from "../../infrastructure/database/factory";
import { assignIndependentWorkspaceLineage } from "../../infrastructure/database/workspace-lineage";
import { InventoryAttachmentStorage } from "../inventory/inventory.storage";
import { verifyRestoredAttachments } from "./verify-restored-attachments";

/** Restore an explicitly independent copy into a new disposable directory. */
export async function restoreStandaloneSnapshot(
  snapshotPath: string,
  destination: string,
  intent: "independent-copy",
  databaseKey = "",
) {
  if (intent !== "independent-copy") throw new Error("Standalone restore requires explicit independent-copy intent");
  await mkdir(destination);
  const databasePath = join(destination, "tuari.sqlite");
  const attachmentsRootPath = join(destination, "attachments");
  await cp(join(snapshotPath, "tuari.sqlite"), databasePath, {errorOnExist:true,force:false});
  if ((await stat(databasePath)).size === 0) throw new Error("Restored snapshot database is empty");
  // Old snapshots may omit the directory only when no attachment is referenced.
  try { await cp(join(snapshotPath,"attachments"), attachmentsRootPath,{recursive:true,errorOnExist:true,force:false}); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  const db = createDatabaseConnection(databasePath,databaseKey);
  try {
    const integrity = db.pragma("integrity_check") as {integrity_check:string}[];
    if (integrity[0]?.integrity_check !== "ok") throw new Error("Restored database integrity check failed");
    const result = await verifyRestoredAttachments(db,new InventoryAttachmentStorage(attachmentsRootPath));
    const lineageId = assignIndependentWorkspaceLineage(db);
    return {databasePath,attachmentsRootPath,lineageId,...result};
  } finally { db.close(); }
}
