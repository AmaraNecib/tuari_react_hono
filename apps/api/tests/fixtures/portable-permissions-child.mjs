import process from "node:process";
import assert from "node:assert/strict";
import { lstatSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { installPortableCreationMask } from "../../src/portable-permissions.ts";

const [root, mode] = process.argv.slice(2);
process.umask(0o022);
process.env.TUARI_PORTABLE_RUNTIME = mode === "installed" ? "0" : "1";
installPortableCreationMask();
assert.equal(process.umask(), mode === "installed" ? 0o022 : 0o077);
// The real logging adapter is loaded only after the sterile creation mask.
const { LocalEventSink } = await import("../../src/infrastructure/observability/event-sink.ts");
const logs = join(root, "logs");
const sink = new LocalEventSink(logs, { prefix: "api" });
sink.emit({ severity: "info", source: "api", message: "permission restart fixture", lifecycle: true });
sink.flush();
assert.equal(sink.degraded, false);
mkdirSync(join(root, "webview"), { recursive: true });
writeFileSync(join(root, "config.json"), "{}");
writeFileSync(join(root, "webview", "session-fixture"), "fixture");
const walk = path => {
  const stat = lstatSync(path);
  assert.equal(stat.mode & 0o777, stat.isDirectory() ? 0o700 : 0o600);
  if (stat.isDirectory()) for (const entry of readdirSync(path)) walk(join(path, entry));
};
if (mode !== "installed") walk(root);
else {
  assert.equal(lstatSync(logs).mode & 0o777, 0o755);
  assert.equal(lstatSync(join(root, "config.json")).mode & 0o777, 0o644);
}
process.stdout.write("PERMISSIONS_CHECKED\n");
