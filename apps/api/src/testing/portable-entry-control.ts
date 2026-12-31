import type { ChildProcess } from "node:child_process";

/** Test data binds one owned fixture child. It does not certify root trust. */
export type PortableFixtureIdentity = { userSidHex: string; rootId: string; token: string };

/** Actual production-entry integration launcher protocol, shared with process tests. */
export async function provisionPortableEntry(
  child: ChildProcess,
  identity: PortableFixtureIdentity,
  provision: () => Promise<Record<string, string>>,
  timeoutMs = 5000,
): Promise<number> {
  const { stdin, stdout } = child;
  if (!stdin || !stdout) throw new Error("Portable fixture requires private piped channels");
  return new Promise<number>((resolve, reject) => {
    let phase: "leased" | "provisioning" | "bound" | "done" = "leased";
    let pending = Buffer.alloc(0);
    let total = 0;
    const cleanup = () => {
      clearTimeout(timer);
      stdout.off("data", data);
      stdout.off("end", eof);
      stdout.off("error", channelError);
      stdin.off("error", channelError);
      child.off("exit", eof);
    };
    const fail = (error: Error) => { if (phase === "done") return; phase = "done"; cleanup(); reject(error); };
    const eof = () => fail(new Error("Owned Portable child exited/closed stdout before BOUND"));
    const channelError = () => fail(new Error("Owned Portable child control channel failed"));
    const send = (type: string, env?: Record<string, string>) => {
      const bytes = Buffer.from(JSON.stringify({ version: 1, type, token: identity.token, rootId: identity.rootId, ...(env ? { env } : {}) }) + "\n");
      if (bytes.length > 30 * 1024) throw new Error("Portable fixture provisioning exceeds frame budget");
      stdin.write(bytes);
    };
    const processLine = (line: string) => {
      if (!line.startsWith("TUARI_PORTABLE/1 ")) return;
      const frame: unknown = JSON.parse(line.slice("TUARI_PORTABLE/1 ".length));
      if (typeof frame !== "object" || frame === null || Array.isArray(frame)) throw new Error("Malformed Portable announcement");
      const f = frame as Record<string, unknown>;
      const keys = f.type === "LEASED" ? ["version", "type", "token", "rootId"] : ["version", "type", "token", "rootId", "port"];
      if (f.version !== 1 || f.token !== identity.token || f.rootId !== identity.rootId || Object.keys(f).length !== keys.length || Object.keys(f).some(key => !keys.includes(key))) {
        throw new Error("Owned Portable announcement version/token/root mismatch");
      }
      if (phase === "leased" && f.type === "LEASED") {
        phase = "provisioning";
        void (async () => {
          const env = await provision();
          if ((phase as string) === "done") return;
          if (child.exitCode !== null || child.signalCode !== null) throw new Error("Owned Portable child exited during provisioning");
          send("CONFIG", env);
          phase = "bound";
          send("START");
        })().catch(error => fail(error instanceof Error ? error : new Error("Portable fixture provisioning failed")));
      } else if (phase === "bound" && f.type === "BOUND" && typeof f.port === "number" && Number.isInteger(f.port) && f.port > 0 && f.port <= 65535) {
        phase = "done";
        cleanup();
        // Keep draining logs without retaining an unbounded startup buffer.
        stdout.resume();
        resolve(f.port);
      } else throw new Error("Owned Portable announcement is out of phase or has invalid port");
    };
    const data = (chunk: Buffer | string) => {
      try {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        total += bytes.length;
        if (total > 64 * 1024 || pending.length + bytes.length > 16 * 1024) throw new Error("Portable announcement byte budget exceeded");
        pending = Buffer.concat([pending, bytes]);
        let end: number;
        while ((end = pending.indexOf(10)) !== -1 && phase !== "done") {
          const line = pending.subarray(0, end).toString("utf8").replace(/\r$/, "");
          pending = pending.subarray(end + 1);
          if (line.length > 8192) throw new Error("Portable announcement frame too long");
          processLine(line);
        }
      } catch (error) { fail(error instanceof Error ? error : new Error("Malformed Portable announcement")); }
    };
    const timer = setTimeout(() => fail(new Error("Portable fixture startup deadline exceeded")), timeoutMs);
    stdout.on("data", data);
    stdout.once("end", eof);
    stdout.once("error", channelError);
    stdin.once("error", channelError);
    child.once("exit", eof);
    if (child.exitCode !== null || child.signalCode !== null) { eof(); return; }
    try { send("GATE"); } catch (error) { fail(error instanceof Error ? error : new Error("Portable GATE failed")); }
  });
}
