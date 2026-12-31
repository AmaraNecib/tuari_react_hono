import { writeFileSync } from "node:fs";
import { startPortableBootstrap } from "../../src/portable-lease.ts";

const [userSidHex, rootId, token, sentinel, mode] = process.argv.slice(2);
const session = await startPortableBootstrap({
  identity: { userSidHex, rootId, token },
  input: process.stdin,
  output: process.stdout,
  timeoutMs: 1500,
});
// This disposable sentinel stands in for the first application state access.
writeFileSync(sentinel, process.env.BETTER_AUTH_SECRET ?? "missing", { flag: "wx" });
if (mode === "hold-before-bound") {
  process.stdout.write("FIXTURE_STATE_OPEN\n");
} else {
  session.announceBound(49321);
}
