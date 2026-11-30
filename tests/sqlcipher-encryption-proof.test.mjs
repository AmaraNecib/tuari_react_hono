import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  NEGATIVE_READ_PROBE_SOURCE,
  PLAIN_READ_PROBE_SOURCE,
  READ_ROWS_PROBE_SOURCE,
  SQLITE_HEADER_MAGIC,
  WRITE_ROW_PROBE_SOURCE,
  assertNotPlaintextDatabase,
  assertFreshApplicationDatabase,
  assertApplicationRows,
  cleanupAfterProof,
  cleanupProofWorkspace,
  findSnapshotDatabase,
  terminateTree,
  trackProofChild,
  isPlaintextSqliteFile,
  parseArgs,
  proofDatabasePaths,
  readFileHeader,
  requiredRuntimeFiles,
  waitForHealth,
} from "../apps/desktop/scripts/sqlcipher-encryption-proof.mjs";

const withTempDir = (run) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "tuari-proof-test-"));
  try {
    return run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

test("binding round-trip and fresh application startup use separate database files", () => {
  const { roundTripDb, liveDb } = proofDatabasePaths("/proof/workspace");
  assert.equal(roundTripDb, path.join("/proof/workspace", "roundtrip.sqlite"));
  assert.equal(liveDb, path.join("/proof/workspace", "data", "tuari.sqlite"));
  assert.notEqual(roundTripDb, liveDb);
});

test("reusing the written binding database for app startup is rejected", () => {
  withTempDir((dir) => {
    const { roundTripDb, liveDb } = proofDatabasePaths(dir);
    writeFileSync(roundTripDb, "foreign binding proof data");
    assert.doesNotThrow(() => assertFreshApplicationDatabase(liveDb));
    assert.throws(() => assertFreshApplicationDatabase(roundTripDb), /requires a fresh database path/);
  });
});

test("application and backup data proof requires the supported ordinary startup rows", () => {
  const rows = ["debt", "expenses", "inventory", "invoice_supported_settlement", "manual_settlement", "workforce"]
    .map((slice) => ({ slice, version: 1 }));
  assert.doesNotThrow(() => assertApplicationRows(rows, "live"));
  assert.doesNotThrow(() => assertApplicationRows(rows, "backup"));
  for (const bad of [
    [], rows.slice(1), rows.map((row) => ({ ...row, version: 2 })),
    rows.filter((row) => row.slice !== "manual_settlement"),
    rows.map((row) => row.slice === "invoice_supported_settlement" ? { slice: "invoice", version: 1 } : row),
    rows.map((row) => row.slice === "invoice_supported_settlement" ? { slice: "invoice_experimental_settlement", version: 2 } : row),
  ]) {
    assert.throws(() => assertApplicationRows(bad, "backup"), /expected persisted application rows/);
  }
});

test("waitForHealth cancels a stalled response at its deadline", { timeout: 2_000 }, async () => {
  const sockets = new Set();
  const server = await new Promise((resolve) => {
    const listener = net.createServer((socket) => {
      listener.emit("request-accepted");
      sockets.add(socket);
      socket.on("close", () => {
        sockets.delete(socket);
        listener.emit("request-closed");
      });
    });
    listener.listen(0, "127.0.0.1", () => resolve(listener));
  });
  const { port } = server.address();
  const child = { exitCode: null, signalCode: null };
  const accepted = new Promise((resolve) => server.once("request-accepted", resolve));
  const started = Date.now();
  try {
    const health = waitForHealth(port, { timeoutMs: 250, child, transcript: () => "stalled" });
    const rejection = assert.rejects(health, /did not answer \/health within 250ms/);
    await accepted;
    await rejection;
    assert.ok(Date.now() - started < 1000, "accepted but unanswered health requests must be cancelled at the deadline");
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => server.close(resolve));
  }
});

test("cleanup waits for the child and retries transient locks", async () => {
  const events = [];
  let attempts = 0;
  const child = new EventEmitter();
  child.exitCode = null;
  child.signalCode = null;
  const originalOnce = child.once.bind(child);
  child.once = (event, listener) => {
    assert.equal(event, "close");
    events.push("waiting");
    return originalOnce(event, listener);
  };
  const cleanup = cleanupProofWorkspace("/workspace", {
    child,
    terminate: () => {
      events.push("terminate");
      child.exitCode = 0;
      child.emit("close", 0, null);
    },
    remove: () => {
      attempts += 1;
      if (attempts < 3) {
        const error = new Error("locked");
        error.code = "EPERM";
        throw error;
      }
      events.push("removed");
    },
    pause: async () => { events.push("retry"); },
  });
  await cleanup;
  assert.deepEqual(events, ["waiting", "terminate", "retry", "retry", "removed"]);
  assert.equal(attempts, 3);
});

test("cleanup remembers close before cleanup subscribes", async () => {
  const child = trackProofChild(new EventEmitter());
  child.exitCode = 0;
  child.signalCode = null;
  child.emit("close", 0, null);
  let removed = false;
  await cleanupProofWorkspace("/workspace", {
    child,
    terminate: () => {},
    closeTimeoutMs: 20,
    remove: () => { removed = true; },
  });
  assert.equal(removed, true);
  assert.equal(child.listenerCount("close"), 0);
});

test("cleanup bounds a child that never closes and leaves its workspace intact", { timeout: 1_000 }, async () => {
  const child = new EventEmitter();
  child.exitCode = 0;
  child.signalCode = null;
  let removed = false;
  await assert.rejects(cleanupProofWorkspace("/workspace", {
    child,
    terminate: () => {},
    closeTimeoutMs: 20,
    remove: () => { removed = true; },
  }), /did not close within 20ms/);
  assert.equal(removed, false);
  assert.equal(child.listenerCount("close"), 0);
});

test("Windows taskkill is bounded and nonzero termination is surfaced", () => {
  let options;
  assert.throws(() => terminateTree({ pid: 42, exitCode: null, signalCode: null }, {
    platform: "win32",
    timeoutMs: 1234,
    runSync: (_command, _args, received) => {
      options = received;
      return { status: 1, stderr: "denied" };
    },
  }), /taskkill exited 1/);
  assert.equal(options.timeout, 1234);
  assert.throws(() => terminateTree({ pid: 42, exitCode: null, signalCode: null }, {
    platform: "win32",
    runSync: () => ({ status: null, error: Object.assign(new Error("timed out"), { code: "ETIMEDOUT" }) }),
  }), /timed out/);
});

test("failed termination is reported separately without deleting a live child's workspace", async () => {
  const child = new EventEmitter();
  child.exitCode = null;
  child.signalCode = null;
  const logs = [];
  let removed = false;
  const proofError = new Error("proof failed first");
  await cleanupAfterProof("/workspace", {
    child,
    proofError,
    closeTimeoutMs: 20,
    terminate: () => { throw new Error("could not terminate sidecar process tree: taskkill exited 5"); },
    remove: () => { removed = true; },
    log: (message) => logs.push(message),
  });
  assert.equal(removed, false);
  assert.deepEqual(logs, ["[cleanup] cleanup failed: could not terminate sidecar process tree: taskkill exited 5"]);
  assert.equal(proofError.message, "proof failed first");
  assert.equal(child.listenerCount("close"), 0);
});

test("cleanup-only failure is reported without replacing the proof failure", async () => {
  const logs = [];
  const proofError = new Error("runtime failed");
  const remove = () => {
    const error = new Error("still locked");
    error.code = "EPERM";
    throw error;
  };

  await assert.rejects(
    cleanupAfterProof("/workspace", {
      proofError: null,
      remove,
      pause: async () => {},
      maxRetries: 0,
    }),
    (error) => error.message === "proof checks passed, but cleanup failed: still locked"
      && error.cause.message === "still locked",
  );
  await cleanupAfterProof("/workspace", {
    proofError,
    remove,
    pause: async () => {},
    maxRetries: 0,
    log: (message) => logs.push(message),
  });
  assert.deepEqual(logs, ["[cleanup] cleanup failed: still locked"]);
  assert.equal(proofError.message, "runtime failed");
});

test("isPlaintextSqliteFile recognises the SQLite magic", () => {
  withTempDir((dir) => {
    const plaintext = path.join(dir, "plain.sqlite");
    writeFileSync(plaintext, Buffer.concat([SQLITE_HEADER_MAGIC, Buffer.from("payload")]));
    assert.equal(isPlaintextSqliteFile(plaintext), true);
  });
});

test("isPlaintextSqliteFile rejects SQLCipher's encrypted header", () => {
  withTempDir((dir) => {
    // SQLCipher replaces the magic on page 1, so the file starts with ciphertext.
    const encrypted = path.join(dir, "encrypted.sqlite");
    writeFileSync(encrypted, Buffer.from("a1b2c3d4e5f60718293a4b5c6d7e8f90", "hex"));
    assert.equal(isPlaintextSqliteFile(encrypted), false);
  });
});

test("a truncated or empty file is not proof of encryption", () => {
  withTempDir((dir) => {
    // The magic is 16 bytes; a shorter file cannot be a SQLite database AND
    // cannot be SQLCipher page 1, so it must not be read as "encrypted".
    const truncated = path.join(dir, "truncated.sqlite");
    writeFileSync(truncated, SQLITE_HEADER_MAGIC.subarray(0, 8));
    assert.equal(isPlaintextSqliteFile(truncated), false);
    assert.equal(readFileHeader(truncated).length, 8);

    const empty = path.join(dir, "empty.sqlite");
    writeFileSync(empty, Buffer.alloc(0));
    assert.equal(isPlaintextSqliteFile(empty), false);
  });
});

const lineageId = "11111111-1111-4111-8111-111111111111";
const foreignLineageId = "22222222-2222-4222-8222-222222222222";
function writeLineageSnapshot(root, date, { owner = lineageId, markerOwner = owner, database = true, marker = true } = {}) {
  const namespace = path.join(root, owner);
  const folder = path.join(namespace, date);
  mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(namespace, ".tuari-lineage.json"), JSON.stringify({ version: 1, lineageId: owner }));
  if (database) writeFileSync(path.join(folder, "tuari.sqlite"), Buffer.from("x"));
  if (marker) writeFileSync(path.join(folder, "snapshot.json"), JSON.stringify({
    app: "tuari", format: 1, databaseFile: "tuari.sqlite", lineageId: markerOwner,
  }));
  return path.join(folder, "tuari.sqlite");
}

test("findSnapshotDatabase returns the newest backup for the live database lineage", () => {
  withTempDir((dir) => {
    writeLineageSnapshot(dir, "2026-01-01");
    const newest = writeLineageSnapshot(dir, "2026-03-02");
    writeLineageSnapshot(dir, "2026-03-03", { owner: foreignLineageId });
    assert.equal(findSnapshotDatabase(dir, { lineageId }), newest);
  });
});

test("findSnapshotDatabase refuses missing identity, foreign markers and unclaimed namespaces", () => {
  withTempDir((dir) => {
    writeLineageSnapshot(dir, "2026-03-01", { markerOwner: foreignLineageId });
    assert.equal(findSnapshotDatabase(dir, { lineageId }), null);
    writeLineageSnapshot(dir, "2026-03-02");
    assert.equal(findSnapshotDatabase(dir), null);
    assert.equal(findSnapshotDatabase(dir, { lineageId: "../escape" }), null);
    assert.equal(findSnapshotDatabase(path.join(dir, "missing"), { lineageId }), null);
    writeFileSync(path.join(dir, lineageId, ".tuari-lineage.json"), JSON.stringify({ version: 1, lineageId: foreignLineageId }));
    assert.equal(findSnapshotDatabase(dir, { lineageId }), null);
    rmSync(path.join(dir, lineageId, ".tuari-lineage.json"));
    assert.equal(findSnapshotDatabase(dir, { lineageId }), null);
  });
});

test("findSnapshotDatabase ignores flat legacy output and incomplete or malformed owned snapshots", () => {
  withTempDir((dir) => {
    writeLineageSnapshot(dir, "2026-03-01", { marker: false });
    writeLineageSnapshot(dir, "2026-03-02", { database: false });
    writeLineageSnapshot(dir, "not-a-date");
    const malformed = writeLineageSnapshot(dir, "2026-03-03");
    writeFileSync(path.join(path.dirname(malformed), "snapshot.json"), "{");
    mkdirSync(path.join(dir, "2026-03-04"));
    writeFileSync(path.join(dir, "2026-03-04", "tuari.sqlite"), Buffer.from("x"));
    writeFileSync(path.join(dir, "2026-03-04", "snapshot.json"), '{"app":"tuari"}');
    assert.equal(findSnapshotDatabase(dir, { lineageId }), null);
  });
});

test("findSnapshotDatabase falls back to the newest complete owned backup", () => {
  withTempDir((dir) => {
    const complete = writeLineageSnapshot(dir, "2026-03-01");
    writeLineageSnapshot(dir, "2026-03-02", { marker: false });
    assert.equal(findSnapshotDatabase(dir, { lineageId }), complete);
  });
});

test("assertNotPlaintextDatabase rejects a database that is missing, a directory, too small, or plaintext", () => {
  withTempDir((dir) => {
    const missing = path.join(dir, "missing.sqlite");
    assert.throws(() => assertNotPlaintextDatabase(missing, "probe"), /probe: expected a database .* found none/);

    // A mis-resolved runtime path is usually a directory; the label must
    // survive, not read as a raw EISDIR from somewhere deeper.
    assert.throws(
      () => assertNotPlaintextDatabase(dir, "probe"),
      /probe: expected a database .* found a directory/,
    );

    const empty = path.join(dir, "empty.sqlite");
    writeFileSync(empty, Buffer.alloc(0));
    assert.throws(() => assertNotPlaintextDatabase(empty, "probe"), /probe: .* is 0 bytes/);

    const short = path.join(dir, "short.sqlite");
    writeFileSync(short, SQLITE_HEADER_MAGIC.subarray(0, 8));
    assert.throws(() => assertNotPlaintextDatabase(short, "probe"), /probe: .* is 8 bytes/);

    const plaintext = path.join(dir, "plain.sqlite");
    writeFileSync(plaintext, Buffer.concat([SQLITE_HEADER_MAGIC, Buffer.from("rows")]));
    assert.throws(() => assertNotPlaintextDatabase(plaintext, "probe"), /probe: .* is a PLAINTEXT database/);
  });
});

test("assertNotPlaintextDatabase accepts a non-plaintext file at and above the header size", () => {
  withTempDir((dir) => {
    // Exactly the header length is the boundary: anything shorter is rejected
    // as too small, so 16 non-magic bytes is the smallest accepted file.
    const boundary = path.join(dir, "boundary.sqlite");
    writeFileSync(boundary, Buffer.alloc(SQLITE_HEADER_MAGIC.length, 0xab));
    assert.equal(assertNotPlaintextDatabase(boundary, "probe"), SQLITE_HEADER_MAGIC.length);

    const encrypted = path.join(dir, "encrypted.sqlite");
    writeFileSync(encrypted, Buffer.alloc(2048, 0xab));
    assert.equal(assertNotPlaintextDatabase(encrypted, "probe"), 2048);
  });
});

test("the probes apply the key before they touch the database", () => {
  // Structural, not behavioural: the keyed write is the guarantee, and no test
  // that runs without the native binding can observe it. Deleting the key
  // pragma has to fail something.
  for (const source of [WRITE_ROW_PROBE_SOURCE, READ_ROWS_PROBE_SOURCE]) {
    assert.match(source, /db\.pragma\("cipher = \'sqlcipher\'"\)/);
    assert.match(source, /db\.pragma\("legacy = 4"\)/);
    assert.match(source, /db\.pragma\("key = /);
    assert.ok(
      source.indexOf('db.pragma("cipher = \'sqlcipher\'")') < source.indexOf('db.pragma("legacy = 4")')
        && source.indexOf('db.pragma("legacy = 4")') < source.indexOf('db.pragma("key = '),
      "the cipher selection and legacy mode must precede the key",
    );
  }
  assert.match(WRITE_ROW_PROBE_SOURCE, /INSERT INTO proof/);
  assert.match(READ_ROWS_PROBE_SOURCE, /process\.env\.TUARI_PROOF_SQL/);
  assert.match(NEGATIVE_READ_PROBE_SOURCE, /db\.prepare\(process\.env\.TUARI_PROOF_SQL\)\.all\(\)/);
  assert.match(NEGATIVE_READ_PROBE_SOURCE, /not a database\|file is encrypted/);
  assert.match(PLAIN_READ_PROBE_SOURCE, /require\("better-sqlite3"\)/);
  assert.match(PLAIN_READ_PROBE_SOURCE, /db\.prepare\(process\.env\.TUARI_PROOF_SQL\)\.all\(\)/);
  assert.doesNotMatch(NEGATIVE_READ_PROBE_SOURCE, /cipher_version/);
  // Presence is not enough: moving the key pragma after the write would still
  // match the checks above, so pin the order too.
  assert.ok(
    WRITE_ROW_PROBE_SOURCE.indexOf('db.pragma("key = ') < WRITE_ROW_PROBE_SOURCE.indexOf("INSERT INTO proof"),
    "the write probe must apply the key before it writes",
  );
  assert.ok(
    READ_ROWS_PROBE_SOURCE.indexOf('db.pragma("key = ') < READ_ROWS_PROBE_SOURCE.indexOf("process.env.TUARI_PROOF_SQL"),
    "the read probe must apply the key before it prepares the query",
  );
});

test("negative probes query the proof data and fail closed outside the expected database-read errors", () => {
  assert.match(NEGATIVE_READ_PROBE_SOURCE, /TUARI_PROOF_MODE === "wrong-key"/);
  assert.match(NEGATIVE_READ_PROBE_SOURCE, /db\.prepare\(process\.env\.TUARI_PROOF_SQL\)\.all\(\)/);
  assert.match(NEGATIVE_READ_PROBE_SOURCE, /not a database\|file is encrypted/);
  assert.match(NEGATIVE_READ_PROBE_SOURCE, /negative reader unexpectedly returned SQL data/);
  assert.match(PLAIN_READ_PROBE_SOURCE, /require\("better-sqlite3"\)/);
  assert.match(PLAIN_READ_PROBE_SOURCE, /db\.prepare\(process\.env\.TUARI_PROOF_SQL\)\.all\(\)/);
  assert.match(PLAIN_READ_PROBE_SOURCE, /plain SQLite unexpectedly returned encrypted SQL data/);
  assert.doesNotMatch(NEGATIVE_READ_PROBE_SOURCE, /cipher_version/);
});

test("requiredRuntimeFiles names the shipped binding, entry point and interpreter", () => {
  const files = requiredRuntimeFiles("/runtime", "/runtime/node.exe");
  assert.deepEqual(
    files.map((file) => file.path),
    [
      "/runtime/node.exe",
      path.join("/runtime", "dist", "index.cjs"),
      path.join("/runtime", "node_modules", "better-sqlite3-multiple-ciphers", "package.json"),
    ],
  );
  assert.equal(files[0].what, "the bundled Node runtime");
  assert.ok(files[2].what.includes("better-sqlite3-multiple-ciphers"));
});

test("parseArgs defaults to the sidecar build output", () => {
  const options = parseArgs([]);
  assert.match(options.runtimeDir, /src-tauri[\\/]bin[\\/]api-runtime$/);
  assert.match(options.nodeExe, /src-tauri[\\/]bin[\\/]node\.exe$/);
  assert.equal(options.keep, false);
});

test("parseArgs honours overrides and rejects unknown flags", () => {
  const options = parseArgs(["--runtime", "./tmp/rt", "--node", "./tmp/node.exe", "--keep"]);
  assert.equal(options.runtimeDir, path.resolve("./tmp/rt"));
  assert.equal(options.nodeExe, path.resolve("./tmp/node.exe"));
  assert.equal(options.keep, true);

  assert.throws(() => parseArgs(["--nope"]), /Unknown option: --nope/);
});

test("parseArgs rejects a single-dash typo or a bare positional instead of ignoring it", () => {
  // Silently ignoring these means the gate proves the default runtime while the
  // caller believes they named one.
  assert.throws(() => parseArgs(["-runtime", "./tmp/rt"]), /Unknown option: -runtime/);
  assert.throws(() => parseArgs(["./tmp/rt"]), /Unknown option: \.\/tmp\/rt/);
});

test("parseArgs rejects a flag with no value and a non-numeric timeout", () => {
  // `path.resolve(undefined)` would throw a bare TypeError, and a NaN timeout
  // makes the wait fail instantly with a message about `NaNms`.
  assert.throws(() => parseArgs(["--runtime"]), /--runtime needs a value/);
  assert.throws(() => parseArgs(["--runtime", "--keep"]), /--runtime needs a value/);
  assert.throws(() => parseArgs(["--health-timeout-ms", "soon"]), /--health-timeout-ms needs a positive number/);
  assert.throws(() => parseArgs(["--backup-timeout-ms", "0"]), /--backup-timeout-ms needs a positive number/);
  assert.equal(parseArgs(["--health-timeout-ms", "5000"]).healthTimeoutMs, 5000);
});
