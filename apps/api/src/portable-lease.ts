import { createServer, type Server } from "node:net";
import type { Readable, Writable } from "node:stream";
import { fstatSync } from "node:fs";

/** Supplied by the desktop's retained, validated filesystem capability. */
export type PortableIdentity = {
  userSidHex: string;
  /** Volume serial and full FILE_ID_INFO, never a path or a PID. */
  rootId: string;
  token: string;
};

export type PortableBootstrapOptions = {
  identity: PortableIdentity;
  input: Readable;
  output: Writable;
  timeoutMs?: number;
};

export type PortableSession = {
  /** Announces the retained HTTP socket only after application initialization. */
  announceBound: (port: number) => void;
  onParentLoss: (shutdown: () => Promise<void>) => void;
};

const MAX_FRAME_BYTES = 32 * 1024;
const CONFIG_KEYS = new Set([
  "API_HOST", "API_PORT", "ALLOWED_ORIGINS", "BETTER_AUTH_URL", "BETTER_AUTH_SECRET",
  "AUTH_DB_PATH", "APP_DB_PATH", "APP_DB_KEY", "APP_ATTACHMENTS_ROOT", "APP_BACKUPS_ROOT",
  "DATABASE_URL", "TUARI_LOGS_DIR", "TUARI_CONFIG_FILE", "TMP", "TEMP", "TMPDIR", "SQLITE_TMPDIR",
  "TUARI_LICENSE_EDITION", "TUARI_LICENSE_FEATURES", "TUARI_LICENSE_MAX_USERS",
  "TUARI_LICENSE_CUSTOMER", "TUARI_LICENSE_EXPIRES_AT", "TUARI_LICENSE_STATUS",
]);

// No caller can close a lease before its DB workers stop. The process owns it
// through exit, including fatal startup and shutdown. Never unref this server.
const retainedLeases = new Set<Server>();

function validateIdentity(identity: PortableIdentity): void {
  // Binary SID revision/subauthority count followed by the exact bounded bytes.
  const { userSidHex, rootId, token } = identity;
  if (process.platform !== "win32") {
    if (!/^unix-[0-9]+$/.test(userSidHex) || userSidHex !== `unix-${process.getuid?.()}` || !/^[0-9a-f]{16}-[0-9a-f]{32}$/.test(rootId) || !/^[0-9a-f]{32}$/.test(token)) throw new Error("Portable Unix identity is invalid");
    return;
  }
  if (!/^01[0-9a-f]{2}[0-9a-f]{12}(?:[0-9a-f]{8}){1,15}$/.test(userSidHex)) {
    throw new Error("Portable identity has an invalid actual-user SID encoding");
  }
  const subAuthorities = Number.parseInt(userSidHex.slice(2, 4), 16);
  if (subAuthorities < 1 || subAuthorities > 15 || userSidHex.length !== 16 + subAuthorities * 8 ||
      !/^[0-9a-f]{16}-[0-9a-f]{32}$/.test(rootId) || !/^[0-9a-f]{32}$/.test(token)) {
    throw new Error("Portable identity is not a canonical SID/root/token");
  }
}

async function acquireWindowsLease(identity: PortableIdentity): Promise<void> {
  if (process.platform !== "win32") {
    const text = process.env.TUARI_PORTABLE_LOCK_FD ?? "";
    const fd = Number(text);
    if (!/^[0-9]+$/.test(text) || !Number.isSafeInteger(fd) || fd < 3) throw new Error("Portable inherited flock descriptor is missing");
    const metadata = fstatSync(fd);
    if (!metadata.isFile() || metadata.nlink !== 1 || metadata.uid !== process.getuid?.() || (metadata.mode & 0o077) !== 0) throw new Error("Portable inherited flock descriptor is unsafe");
    // Retain this descriptor until exit. Node subprocess spawning closes
    // unrelated descriptors unless explicitly passed in stdio.
    return;
  }
  const name = `\\\\.\\pipe\\tuari.pi.v1.${identity.userSidHex}.${identity.rootId}`;
  // This pipe carries no protocol or application data. Node/libuv supplies
  // first-instance exclusion, not an owner-only DACL. Foreign access can DoS.
  const server = createServer((socket) => {
    socket.on("error", () => {});
    socket.destroy();
  });
  retainedLeases.add(server);
  await new Promise<void>((resolve, reject) => {
    server.once("error", (error) => reject(new Error(`Portable API lease unavailable: ${error.message}`)));
    server.listen({ path: name, exclusive: true }, () => {
      // A later listener failure must never let this process continue state work.
      server.removeAllListeners("error");
      server.on("error", () => process.exit(1));
      resolve();
    });
  });
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readConfig(value: unknown): Record<string, string> {
  if (!record(value)) throw new Error("Portable CONFIG env must be an object");
  const config: Record<string, string> = Object.create(null);
  for (const [key, setting] of Object.entries(value)) {
    if (!CONFIG_KEYS.has(key) || typeof setting !== "string" || setting.includes("\0")) {
      throw new Error("Portable CONFIG contains an unsupported setting");
    }
    config[key] = setting;
  }
  return config;
}

/**
 * One bounded parser owns stdin for GATE, CONFIG, START and parent lifetime.
 * The caller must exit on rejection. This module must precede all app imports.
 * Identity validation checks encoding, not filesystem trust. Only a desktop
 * TrustedPortableRoot may supply it; this milestone does not implement that.
 */
export async function startPortableBootstrap(options: PortableBootstrapOptions): Promise<PortableSession> {
  // Parent death also closes its stderr reader. EPIPE must not bypass the
  // owned worker/DB drain by becoming an unhandled stream error.
  process.stderr.on("error", () => {});
  validateIdentity(options.identity);
  const { identity, input, output, timeoutMs = 5000 } = options;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 15000) {
    throw new Error("Portable startup deadline is invalid");
  }
  let phase: "gate" | "leasing" | "config" | "start" | "running" | "bound" | "failed" = "gate";
  let pending = Buffer.alloc(0);
  let frames = 0;
  let chain = Promise.resolve();
  let resolveReady: (session: PortableSession) => void;
  let rejectReady: (reason: Error) => void;
  const ready = new Promise<PortableSession>((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
  let readyDelivered = false;
  let shutdown: (() => Promise<void>) | undefined;
  const fail = (error: Error) => {
    if (phase === "failed") return;
    phase = "failed";
    clearTimeout(deadline);
    input.pause();
    // Diagnostics never include frames, env values or secret bytes.
    if (readyDelivered) {
      try { process.stderr.write(`${error.message}\n`); } catch { /* Exit remains mandatory. */ }
      if (shutdown) {
        const force = setTimeout(() => process.exit(1), 5000);
        void shutdown().then(() => { clearTimeout(force); process.exit(0); }, () => process.exit(1));
        return;
      }
      process.exit(1);
    }
    rejectReady(error);
  };
  const announce = (type: "LEASED" | "BOUND", extra: Record<string, number> = {}) => {
    output.write(`TUARI_PORTABLE/1 ${JSON.stringify({ version: 1, type, token: identity.token, rootId: identity.rootId, ...extra })}\n`);
  };
  const deadline = setTimeout(() => fail(new Error("Portable startup timed out")), timeoutMs);
  const processFrame = async (frame: Record<string, unknown>) => {
    if (phase === "failed") return;
    if (frame.version !== 1 || frame.token !== identity.token || frame.rootId !== identity.rootId) {
      throw new Error("Portable control frame version/token/root mismatch");
    }
    const expectedKeys = frame.type === "CONFIG" ? ["version", "type", "token", "rootId", "env"] : ["version", "type", "token", "rootId"];
    if (Object.keys(frame).length !== expectedKeys.length || Object.keys(frame).some((key) => !expectedKeys.includes(key))) {
      throw new Error("Portable control frame has unknown or missing fields");
    }
    if (phase === "gate" && frame.type === "GATE") {
      phase = "leasing";
      await acquireWindowsLease(identity);
      // EOF or timeout may have occurred while the kernel bind was pending.
      if ((phase as string) === "failed") return;
      phase = "config";
      announce("LEASED");
    } else if (phase === "config" && frame.type === "CONFIG") {
      const config = readConfig(frame.env);
      for (const [key, value] of Object.entries(config)) process.env[key] = value;
      phase = "start";
    } else if (phase === "start" && frame.type === "START") {
      if (pending.length !== 0) throw new Error("Portable control channel has trailing data");
      phase = "running";
      readyDelivered = true;
      resolveReady({
        onParentLoss(handler) { shutdown = handler; },
        announceBound(port) {
          if (phase !== "running" || !Number.isInteger(port) || port < 1 || port > 65535) {
            fail(new Error("Portable BOUND announcement is invalid or out of phase"));
            return;
          }
          phase = "bound";
          clearTimeout(deadline);
          announce("BOUND", { port });
        },
      });
    } else {
      throw new Error("Portable control frame is out of phase");
    }
  };
  input.on("data", (chunk: Buffer | string) => {
    if (phase === "failed") return;
    if (phase === "running" || phase === "bound") {
      fail(new Error("Portable control data arrived after START"));
      return;
    }
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    // Bound a whole input batch too. There are at most three startup frames.
    if (pending.length + bytes.length > MAX_FRAME_BYTES) {
      fail(new Error("Portable control frame exceeds byte budget"));
      return;
    }
    pending = Buffer.concat([pending, bytes]);
    let end: number;
    while ((end = pending.indexOf(10)) !== -1) {
      const line = pending.subarray(0, end).toString("utf8");
      pending = pending.subarray(end + 1);
      try {
        if (++frames > 3) throw new Error("Portable control frame count exceeds budget");
        const frame: unknown = JSON.parse(line);
        if (!record(frame)) throw new Error("Portable control frame must be an object");
        chain = chain.then(() => processFrame(frame)).catch((error: unknown) => fail(error instanceof Error ? error : new Error("Portable control failure")));
      } catch {
        fail(new Error("Portable control frame is malformed or exceeds count budget"));
        return;
      }
    }
  });
  input.once("end", () => fail(new Error("Portable parent control channel closed")));
  input.once("close", () => fail(new Error("Portable parent control channel closed")));
  input.once("error", () => fail(new Error("Portable parent control channel failed")));
  output.once("error", () => fail(new Error("Portable child announcement channel failed")));
  if (input.destroyed || input.readableEnded) fail(new Error("Portable parent control channel closed"));
  return ready;
}
