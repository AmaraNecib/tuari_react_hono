import { resolve } from "node:path";
import { PrivateSnapshotTempUnsupportedError, verifyStandaloneSnapshot } from "./verify-standalone-snapshot";

const args = process.argv.slice(2);
const snapshotArgument = args[0];
if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) {
  console.log("Usage: tsx src/modules/backup/verify-standalone-snapshot.cli.ts <snapshot-directory>");
  console.log("Checks a snapshot without restoring it or changing its source. Encrypted content requires APP_DB_KEY.");
  console.log("Application schema compatibility is not checked. Only Linux with verified private temp permissions is supported; Windows and other platforms fail closed.");
} else if (args.length !== 1 || typeof snapshotArgument !== "string" || snapshotArgument.startsWith("-")) {
  console.error("Usage: tsx src/modules/backup/verify-standalone-snapshot.cli.ts <snapshot-directory>");
  process.exitCode = 2;
} else {
  try {
    const result = await verifyStandaloneSnapshot(resolve(snapshotArgument), process.env.APP_DB_KEY ?? "");
    if (result.status === "content-unverified-key-required") {
      console.error("Snapshot content was not verified. APP_DB_KEY is required for this encrypted snapshot.");
      process.exitCode = 2;
    } else {
      console.log(`Snapshot checks passed: database integrity ok; schema marker ${result.schemaVersion}; ${result.attachmentsVerified} attachments checked. Application schema compatibility was not checked.`);
    }
  } catch (error) {
    if (error instanceof PrivateSnapshotTempUnsupportedError) {
      console.error("Snapshot verification is unsupported on this platform. No restore was created.");
    } else {
      console.error("Snapshot verification failed. No restore was created. Check the snapshot and retry.");
    }
    process.exitCode = 1;
  }
}
