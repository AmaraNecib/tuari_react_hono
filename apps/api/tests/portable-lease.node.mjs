import process from "node:process";
import console from "node:console";
import { setTimeout, clearTimeout } from "node:timers";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { fileURLToPath, URL } from "node:url";
import { test } from "node:test";

const fixture = fileURLToPath(new URL("./fixtures/portable-bootstrap-child.mjs", import.meta.url));
const sid = "010100000000000515000000";
const token = "0123456789abcdef0123456789abcdef";
const prefix = "TUARI_PORTABLE/1 ";
const windowsOnly = { skip: process.platform !== "win32", timeout: 5000 };
const identity = () => `0000000000000001-${randomBytes(16).toString("hex")}`;
const frame = (type, rootId, extra = {}) => `${JSON.stringify({ version: 1, type, token, rootId, ...extra })}\n`;
const leaseName = (rootId) => `\\\\.\\pipe\\tuari.pi.v1.${sid}.${rootId}`;

function child(t, rootId = identity(), mode = "normal", sidValue = sid) {
  const root = mkdtempSync(join(tmpdir(), "tuari-lease-test-"));
  const sentinel = join(root, "state-access.txt");
  const proc = spawn(process.execPath, ["--experimental-strip-types", fixture, sidValue, rootId, token, sentinel, mode], {
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  proc.stdin.on("error", () => {});
  let stdout = "";
  let stderr = "";
  proc.stdout.setEncoding("utf8").on("data", (value) => { stdout += value; });
  proc.stderr.setEncoding("utf8").on("data", (value) => { stderr += value; });
  const exited = once(proc, "exit");
  const deadline = setTimeout(() => proc.kill(), 4500);
  t.after(async () => {
    clearTimeout(deadline);
    if (proc.exitCode === null && proc.signalCode === null) proc.kill();
    await exited;
  });
  const line = async (type) => {
    const match = () => stdout.split("\n").find((value) => value.startsWith(prefix) && JSON.parse(value.slice(prefix.length)).type === type);
    if (match()) return JSON.parse(match().slice(prefix.length));
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => done(new Error(`Missing ${type}; stdout=${stdout}; stderr=${stderr}`)), 2000);
      const data = () => { if (match()) done(null, JSON.parse(match().slice(prefix.length))); };
      const exit = () => done(new Error(`Exited before ${type}; stdout=${stdout}; stderr=${stderr}`));
      const done = (error, value) => {
        clearTimeout(timer);
        proc.stdout.off("data", data);
        proc.off("exit", exit);
        if (error) reject(error); else resolve(value);
      };
      proc.stdout.on("data", data);
      proc.on("exit", exit);
      if (proc.exitCode !== null || proc.signalCode !== null) exit(); else data();
    });
  };
  return {
    proc, rootId, sentinel, exited, line,
    stdout: () => stdout, stderr: () => stderr,
    send: (type, extra) => proc.stdin.write(frame(type, rootId, extra)),
    async leased() {
      this.send("GATE");
      assert.deepEqual(await line("LEASED"), { version: 1, type: "LEASED", token, rootId });
      assert.equal(existsSync(sentinel), false);
    },
    async start() {
      this.send("CONFIG", { env: { BETTER_AUTH_SECRET: "fixture-only-not-a-real-secret" } });
      this.send("START");
      const bound = await line("BOUND");
      assert.deepEqual(bound, { version: 1, type: "BOUND", token, rootId, port: 49321 });
      assert.equal(readFileSync(sentinel, "utf8"), "fixture-only-not-a-real-secret");
    },
  };
}

console.log(`Portable lease fixture runtime: ${process.version}; libuv ${process.versions.uv}; ${process.platform}/${process.arch}`);

test("a retained API lease collides before state access, while independent roots work", windowsOnly, async (t) => {
  const first = child(t);
  await first.leased();
  await first.start();
  const second = child(t, first.rootId);
  second.send("GATE");
  assert.equal((await second.exited)[0], 1);
  assert.equal(existsSync(second.sentinel), false);
  assert.match(second.stderr(), /lease unavailable/i);
  const independent = child(t);
  await independent.leased();
  await independent.start();
});

test("an occupied endpoint is never connected to, adopted or bypassed", windowsOnly, async (t) => {
  const rootId = identity();
  let connections = 0;
  const blocker = createServer((socket) => { connections++; socket.destroy(); });
  await new Promise((resolve, reject) => { blocker.once("error", reject); blocker.listen(leaseName(rootId), resolve); });
  t.after(() => blocker.close());
  const attempt = child(t, rootId);
  attempt.send("GATE");
  assert.equal((await attempt.exited)[0], 1);
  assert.equal(connections, 0);
  assert.equal(existsSync(attempt.sentinel), false);
});

test("lease connection churn sends no data and never permits another owner", windowsOnly, async (t) => {
  const owner = child(t);
  await owner.leased();
  await owner.start();
  for (let n = 0; n < 4; n++) {
    const socket = connect(leaseName(owner.rootId));
    let bytes = 0;
    socket.on("data", (data) => { bytes += data.length; });
    socket.on("error", () => {});
    await once(socket, "close");
    assert.equal(bytes, 0);
  }
  const replacement = child(t, owner.rootId);
  replacement.send("GATE");
  assert.equal((await replacement.exited)[0], 1);
  assert.equal(existsSync(replacement.sentinel), false);
});

for (const [name, patch] of [
  ["token", { token: "ffffffffffffffffffffffffffffffff" }],
  ["root", { rootId: "0000000000000002-00000000000000000000000000000000" }],
  ["version", { version: 2 }],
]) {
  test(`wrong ${name} fails before leasing or state access`, windowsOnly, async (t) => {
    const attempt = child(t);
    attempt.proc.stdin.write(frame("GATE", attempt.rootId, patch));
    assert.equal((await attempt.exited)[0], 1);
    assert.equal(existsSync(attempt.sentinel), false);
    assert.equal(attempt.stdout().includes('"LEASED"'), false);
  });
}

for (const phase of ["gate", "leased", "configured", "bound"]) {
  test(`parent EOF at ${phase} exits the owned child`, windowsOnly, async (t) => {
    const attempt = child(t);
    if (phase !== "gate") await attempt.leased();
    if (phase === "configured") attempt.send("CONFIG", { env: {} });
    if (phase === "bound") await attempt.start();
    attempt.proc.stdin.end();
    assert.equal((await attempt.exited)[0], 1);
    if (phase !== "bound") assert.equal(existsSync(attempt.sentinel), false);
    assert.match(attempt.stderr(), /parent control channel closed/i);
  });
}

test("fragmented gate and coalesced CONFIG/START use one live parser", windowsOnly, async (t) => {
  const attempt = child(t);
  const gate = frame("GATE", attempt.rootId);
  attempt.proc.stdin.write(gate.slice(0, 9));
  attempt.proc.stdin.write(gate.slice(9));
  await attempt.line("LEASED");
  attempt.proc.stdin.write(frame("CONFIG", attempt.rootId, { env: { BETTER_AUTH_SECRET: "fixture-only-not-a-real-secret" } }) + frame("START", attempt.rootId));
  await attempt.line("BOUND");
  assert.equal(readFileSync(attempt.sentinel, "utf8"), "fixture-only-not-a-real-secret");
});

for (const [name, send] of [
  ["oversized frame", (c) => c.proc.stdin.write("x".repeat(32769))],
  ["invalid JSON", (c) => c.proc.stdin.write("not-json\n")],
  ["out of phase START", (c) => c.send("START")],
  ["unknown config setting", (c) => c.send("CONFIG", { env: { NODE_OPTIONS: "--inspect" } })],
]) {
  test(`${name} fails without state access`, windowsOnly, async (t) => {
    const attempt = child(t);
    if (name === "unknown config setting") await attempt.leased();
    send(attempt);
    assert.equal((await attempt.exited)[0], 1);
    assert.equal(existsSync(attempt.sentinel), false);
  });
}

test("startup deadline expires without opening state", windowsOnly, async (t) => {
  const attempt = child(t);
  await attempt.leased();
  assert.equal((await attempt.exited)[0], 1);
  assert.equal(existsSync(attempt.sentinel), false);
  assert.match(attempt.stderr(), /startup timed out/i);
});

test("abrupt API exit releases its lease for a fresh owned child", windowsOnly, async (t) => {
  const owner = child(t);
  await owner.leased();
  await owner.start();
  owner.proc.kill();
  await owner.exited;
  const replacement = child(t, owner.rootId);
  await replacement.leased();
  await replacement.start();
});

test("BOUND remains deadline-protected after state initialization", windowsOnly, async (t) => {
  const attempt = child(t, identity(), "hold-before-bound");
  await attempt.leased();
  attempt.send("CONFIG", { env: {} });
  attempt.send("START");
  assert.equal((await attempt.exited)[0], 1);
  assert.match(attempt.stdout(), /FIXTURE_STATE_OPEN/);
  assert.match(attempt.stderr(), /startup timed out/i);
});

test("production Portable entry rejects missing metadata without loading state, bundled-runtime gate", { ...windowsOnly, skip: "Requires bundled Node22 artifact; direct Node TS cannot resolve the production extensionless graph" }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), "tuari-disabled-entry-"));
  const entry = fileURLToPath(new URL("../src/index.ts", import.meta.url));
  const proc = spawn(process.execPath, ["--experimental-strip-types", entry], {
    env: { ...process.env, TUARI_PORTABLE_RUNTIME: "1", TUARI_LOGS_DIR: root, TUARI_CONFIG_FILE: join(root, "config.json"), APP_DB_PATH: join(root, "db.sqlite") },
    stdio: ["pipe", "pipe", "pipe"], windowsHide: true,
  });
  const exited = once(proc, "exit");
  let stderr = "";
  proc.stderr.setEncoding("utf8").on("data", (value) => { stderr += value; });
  const timer = setTimeout(() => proc.kill(), 4500);
  t.after(async () => { clearTimeout(timer); if (proc.exitCode === null && proc.signalCode === null) proc.kill(); await exited; });
  assert.equal((await exited)[0], 1);
  assert.match(stderr, /identity/i);
  assert.deepEqual(readdirSync(root), []);
});

test("EOF retains exclusion through real worker exit and rejects replacement state access", windowsOnly, async (t) => {
  const owner = child(t, identity(), "drain-on-eof");
  await owner.leased();
  await owner.start();
  owner.proc.stdin.end();
  const deadline = Date.now() + 1000;
  while (!existsSync(owner.sentinel + ".draining") && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(existsSync(owner.sentinel + ".draining"), true);
  const blocked = child(t, owner.rootId);
  blocked.send("GATE");
  assert.equal((await blocked.exited)[0], 1);
  assert.equal(existsSync(blocked.sentinel), false);
  assert.equal(existsSync(owner.sentinel + ".finished"), false);
  writeFileSync(owner.sentinel + ".release", "release only this fixture worker");
  assert.equal((await owner.exited)[0], 0);
  assert.equal(readFileSync(owner.sentinel + ".finished", "utf8"), "worker exit observed before process exit");
  const replacement = child(t, owner.rootId);
  await replacement.leased();
  await replacement.start();
});

test("noncanonical identity is rejected before lease creation", windowsOnly, async (t) => {
  const attempt = child(t, "C:/untrusted/path");
  assert.equal((await attempt.exited)[0], 1);
  assert.equal(existsSync(attempt.sentinel), false);
  assert.match(attempt.stderr(), /identity/i);
});
