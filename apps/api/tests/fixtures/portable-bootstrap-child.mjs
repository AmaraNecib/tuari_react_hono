import process from "node:process";
import { writeFileSync } from "node:fs";
import { once } from "node:events";
import { Worker } from "node:worker_threads";
import { startPortableBootstrap } from "../../src/portable-lease.ts";
import { assertPortableWorkerAdmission, retainPortableWorker, drainPortableWorkers } from "../../src/app/portable-workers.ts";

const [userSidHex, rootId, token, sentinel, mode] = process.argv.slice(2);
const session = await startPortableBootstrap({
  identity: { userSidHex, rootId, token },
  input: process.stdin,
  output: process.stdout,
  timeoutMs: 1500,
});
// This disposable sentinel stands in for the first application state access.
writeFileSync(sentinel, process.env.BETTER_AUTH_SECRET ?? "missing", { flag: "wx" });
if (mode === "drain-on-eof") {
  assertPortableWorkerAdmission();
  const worker = new Worker(`
    const { workerData, parentPort } = require("node:worker_threads");
    const { existsSync } = require("node:fs");
    const timer = setInterval(() => { if (existsSync(workerData)) clearInterval(timer); }, 5);
    parentPort.postMessage("LIVE");
  `, { eval: true, workerData: sentinel + ".release" });
  retainPortableWorker(worker);
  await once(worker, "message");
  session.onParentLoss(async () => {
    writeFileSync(sentinel + ".draining", "worker remains live");
    const drained = drainPortableWorkers();
    try { assertPortableWorkerAdmission(); throw new Error("worker admitted during drain"); }
    catch (error) { if (!/shutting down/.test(error.message)) throw error; }
    await drained;
    writeFileSync(sentinel + ".finished", "worker exit observed before process exit");
  });
}
if (mode === "hold-before-bound") {
  process.stdout.write("FIXTURE_STATE_OPEN\n");
} else {
  session.announceBound(49321);
}
