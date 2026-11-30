import { oc } from "@orpc/contract";

import {
  backupStatusSchema,
  setBackupsRootInputSchema,
  setBackupsRootResultSchema,
  confirmWorkspaceLineageInputSchema,
  confirmWorkspaceLineageResultSchema,
} from "./backup";

export const backupContract = {
  /** Read the daily backup status (last success, path, root, retention, failure). */
  backupStatus: oc.output(backupStatusSchema),
  /** Choose the folder daily snapshots are written to (#436). */
  setBackupsRoot: oc
    .input(setBackupsRootInputSchema)
    .output(setBackupsRootResultSchema),
  /** Confirm whether this existing workspace keeps its history or starts a new lineage. */
  confirmWorkspaceLineage: oc
    .input(confirmWorkspaceLineageInputSchema)
    .output(confirmWorkspaceLineageResultSchema),
} as const;

export type BackupContract = typeof backupContract;
