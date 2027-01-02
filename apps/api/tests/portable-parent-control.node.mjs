import process from "node:process";
import { setTimeout, clearTimeout } from "node:timers";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { fileURLToPath, URL } from "node:url";
import { test } from "node:test";
import { provisionPortableEntry } from "../src/testing/portable-entry-control.ts";

const fixture = fileURLToPath(new URL("./fixtures/portable-bootstrap-child.mjs", import.meta.url));
const identity = () => ({ userSidHex: "010100000000000515000000", rootId: `0000000000000001-${randomBytes(16).toString("hex")}`, token: randomBytes(16).toString("hex") });
function owned(t, id, args = []) {
  const root = mkdtempSync(join(tmpdir(), "tuari-parent-protocol-"));
  const sentinel = join(root, "state.txt");
  const child = spawn(process.execPath, ["--experimental-strip-types", fixture, id.userSidHex, id.rootId, id.token, sentinel, ...args], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  child.stdin.on("error", () => {});
  child.stderr.resume();
  const exit = once(child, "exit");
  const timer = setTimeout(() => child.kill(), 4500);
  t.after(async () => { clearTimeout(timer); if (child.exitCode === null && child.signalCode === null) child.kill(); await exit; });
  return { child, exit, sentinel };
}
test("production-entry launcher helper provisions only after owned LEASED and retains stdin through BOUND", { skip: process.platform !== "win32", timeout: 5000 }, async t => {
  const id = identity();
  const run = owned(t, id);
  let provisioned = false;
  const bound = await provisionPortableEntry(run.child, id, async () => {
    assert.equal(existsSync(run.sentinel), false);
    provisioned = true;
    return { BETTER_AUTH_SECRET: "post-leased-fixture" };
  }, 2000);
  assert.equal(provisioned, true);
  assert.equal(bound, 49321);
  assert.equal(run.child.stdin.destroyed, false);
  assert.equal(readFileSync(run.sentinel, "utf8"), "post-leased-fixture");
  run.child.stdin.end();
  assert.equal((await run.exit)[0], 1);
});
for (const field of ["token", "rootId"]) {
  test(`launcher rejects wrong owned-child ${field} before provisioning`, { skip: process.platform !== "win32", timeout: 5000 }, async t => {
    const id = identity();
    const run = owned(t, id);
    const wrong = { ...id, [field]: field === "token" ? "f".repeat(32) : "0000000000000002-" + "f".repeat(32) };
    let touched = false;
    await assert.rejects(provisionPortableEntry(run.child, wrong, async () => { touched = true; return {}; }, 2000));
    assert.equal(touched, false);
    assert.equal(existsSync(run.sentinel), false);
  });
}
test("production shutdown fixture drains real HTTP and worker before DB close callback and exit", { timeout: 5000 }, async t => {
  const marker = join(mkdtempSync(join(tmpdir(), "tuari-normal-stop-")), "phases.json");
  const fixturePath = fileURLToPath(new URL("./fixtures/portable-normal-shutdown-child.mjs", import.meta.url));
  const child = spawn(process.execPath, ["--experimental-strip-types", fixturePath, marker], { stdio: ["pipe", "pipe", "pipe"] });
  const exit = once(child, "exit");
  child.stderr.resume();
  const force = setTimeout(() => child.kill(), 4500);
  t.after(async () => { clearTimeout(force); if (child.exitCode === null && child.signalCode === null) child.kill(); await exit; });
  let output = "";
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("fixture did not start real HTTP/worker")), 2000);
    child.stdout.on("data", chunk => { output += String(chunk); if (output.includes("TUARI_NORMAL_SHUTDOWN_READY\n")) { clearTimeout(timeout); resolve(); } });
  });
  child.stdin.end();
  assert.equal((await exit)[0], 0);
  assert.deepEqual(JSON.parse(readFileSync(marker, "utf8")), ["HTTP_CLOSED", "WORKER_DRAIN_STARTED", "WORKER_EXIT_OBSERVED", "DB_CLOSE_CALLBACK", "EXIT"]);
});

for (const [field, value] of [["version", 2], ["token", "wrong"], ["rootId", "wrong"]]) {
  test(`launcher rejects forged stdout ${field} without provisioning`, { timeout: 5000 }, async t => {
    const id = identity();
    const announcement = { version: 1, type: "LEASED", token: id.token, rootId: id.rootId, [field]: value };
    const script = `process.stdin.once('data', () => { process.stdout.write(${JSON.stringify("TUARI_PORTABLE/1 " + JSON.stringify(announcement) + "\n")}); setTimeout(() => process.exit(0), 500); });`;
    const child = spawn(process.execPath, ["-e", script], { stdio: ["pipe", "pipe", "pipe"] });
    child.stdin.on("error", () => {});
    child.stderr.resume();
    const exit = once(child, "exit");
    const timer = setTimeout(() => child.kill(), 4500);
    t.after(async () => { clearTimeout(timer); if (child.exitCode === null && child.signalCode === null) child.kill(); await exit; });
    let touched = false;
    await assert.rejects(provisionPortableEntry(child, id, async () => { touched = true; return {}; }, 1000), /version\/token\/root mismatch/);
    assert.equal(touched, false);
  });
}

test("Unix Portable default-022 writers remain private across a real logging restart; installed mask stays unchanged", { skip: process.platform === "win32", timeout: 5000 }, async t => {
  const fixture = fileURLToPath(new URL("./fixtures/portable-permissions-child.mjs", import.meta.url));
  const root = mkdtempSync(join(tmpdir(), "tuari-permission-restart-"));
  const run = async (directory, mode) => {
    const child = spawn(process.execPath, ["--experimental-transform-types", fixture, directory, mode], { stdio: ["ignore", "pipe", "pipe"] });
    const exit = once(child, "exit");
    let output = "";
    child.stdout.on("data", chunk => { output += String(chunk); });
    child.stderr.on("data", chunk => { output += String(chunk); });
    const timer = setTimeout(() => child.kill(), 2000);
    t.after(async () => { clearTimeout(timer); if (child.exitCode === null && child.signalCode === null) child.kill(); await exit; });
    const [code] = await exit;
    clearTimeout(timer);
    assert.equal(code, 0, output);
    assert.match(output, /PERMISSIONS_CHECKED/);
  };
  await run(root, "portable");
  await run(root, "portable-restart");
  await run(mkdtempSync(join(tmpdir(), "tuari-installed-mask-")), "installed");
});

test("launcher fails on EOF before any provisioning", { timeout: 5000 }, async t => {
  const id = identity();
  const child = spawn(process.execPath, ["-e", "process.stdin.resume();process.exit(0)"], { stdio: ["pipe", "pipe", "pipe"] });
  child.stdin.on("error", () => {});
  const exit = once(child, "exit");
  t.after(async () => { if (child.exitCode === null && child.signalCode === null) child.kill(); await exit; });
  let touched = false;
  await assert.rejects(provisionPortableEntry(child, id, async () => { touched = true; return {}; }, 1000));
  assert.equal(touched, false);
});
