import { resolve } from "node:path";
import { verifyStandaloneSnapshot } from "./verify-standalone-snapshot";

const args = process.argv.slice(2);
if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) {
  console.log("Usage: tsx src/modules/backup/verify-standalone-snapshot.cli.ts <snapshot-directory>");
  console.log("Checks a snapshot without restoring it or changing its source. Encrypted content requires APP_DB_KEY.");
} else if (args.length !== 1 || args[0]?.startsWith("-")) {
  console.error("Usage: tsx src/modules/backup/verify-standalone-snapshot.cli.ts <snapshot-directory>");
  process.exitCode = 2;
} else {
  try {
    const result = await verifyStandaloneSnapshot(resolve(args[0]), process.env.APP_DB_KEY ?? "");
    if (result.status === "content-unverified-key-required") {
      console.error("Snapshot content was not verified. APP_DB_KEY is required for this encrypted snapshot.");
      process.exitCode = 2;
    } else {
      console.log(`Snapshot checks passed: database integrity ok; schema marker ${result.schemaVersion}; ${result.attachmentsVerified} attachments checked. Application schema compatibility was not checked.`);
    }
  } catch (error) {
    console.error("Snapshot verification failed. The source snapshot was not modified.");
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
