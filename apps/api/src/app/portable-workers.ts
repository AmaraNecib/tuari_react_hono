import type { Worker } from "node:worker_threads";

// Admission and exit observation are separate from a worker's result message.
// A successful snapshot message alone does not prove its connection is gone.
const exits = new Set<Promise<void>>();
let draining = false;

export function assertPortableWorkerAdmission(): void {
  if (draining) throw new Error("Portable database workers are shutting down");
}

export function retainPortableWorker(worker: Worker): void {
  let exited: Promise<void>;
  exited = new Promise<void>((resolve) => {
    worker.once("exit", () => { exits.delete(exited); resolve(); });
  });
  exits.add(exited);
}

export async function drainPortableWorkers(): Promise<void> {
  draining = true;
  await Promise.all(exits);
}
