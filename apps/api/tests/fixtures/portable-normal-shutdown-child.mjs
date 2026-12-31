import process from "node:process";
import { setTimeout } from "node:timers";
import { createServer } from "node:http";
import { writeFileSync } from "node:fs";
import { Worker } from "node:worker_threads";
import { once } from "node:events";
import { createShutdownHandler } from "../../src/app/shutdown.ts";
import { assertPortableWorkerAdmission, retainPortableWorker, drainPortableWorkers } from "../../src/app/portable-workers.ts";

// Disposable native-parent fixture. The DB marker observes the production
// shutdown close callback, not a real SQLite connection or WAL checkpoint.
const [marker] = process.argv.slice(2);
process.stderr.write(`TUARI_SHUTDOWN_FIXTURE_BOOT node=${process.version} uv=${process.versions.uv}\n`);
const phases = [];
const record = phase => { phases.push(phase); writeFileSync(marker, JSON.stringify(phases)); };
const server = createServer((_request, response) => response.end("fixture"));
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
process.stderr.write("TUARI_SHUTDOWN_FIXTURE_HTTP_LISTENED\n");
assertPortableWorkerAdmission();
const worker = new Worker(`
  const { parentPort } = require("node:worker_threads");
  const timer = setInterval(() => {}, 50);
  parentPort.once("message", () => clearInterval(timer));
  parentPort.postMessage("LIVE");
`, { eval: true });
retainPortableWorker(worker);
await once(worker, "message");
process.stderr.write("TUARI_SHUTDOWN_FIXTURE_WORKER_LIVE\n");
const shutdown = createShutdownHandler({
  stopServer: async () => {
    await new Promise(resolve => server.close(resolve));
    record("HTTP_CLOSED");
  },
  close: async () => {
    record("WORKER_DRAIN_STARTED");
    worker.postMessage("finish");
    await drainPortableWorkers();
    record("WORKER_EXIT_OBSERVED");
    record("DB_CLOSE_CALLBACK");
  },
}, { log: () => {}, forceExitTimeoutMs: 3000, exit: code => { record("EXIT"); process.exit(code); } });
process.stdin.resume();
process.stdin.once("end", shutdown);
process.stdout.write("TUARI_NORMAL_SHUTDOWN_READY\n");
setTimeout(() => process.exit(2), 4500).unref();
