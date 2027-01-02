import { afterEach, expect, it, vi } from "vitest";

const originalArgv = process.argv;
const originalKey = process.env.APP_DB_KEY;
const originalExitCode = process.exitCode;

afterEach(() => {
  process.argv = originalArgv;
  if (originalKey === undefined) delete process.env.APP_DB_KEY;
  else process.env.APP_DB_KEY = originalKey;
  process.exitCode = originalExitCode;
  vi.restoreAllMocks();
  vi.doUnmock("./verify-standalone-snapshot");
  vi.resetModules();
});

it("prints verify-only scope and Linux-only private temp support for help", async () => {
  process.argv = ["node", "cli", "--help"];
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const verify = vi.fn();
  vi.doMock("./verify-standalone-snapshot", () => ({ verifyStandaloneSnapshot: verify }));
  await import("./verify-standalone-snapshot.cli");
  expect(log).toHaveBeenCalledWith(expect.stringContaining("without restoring it"));
  expect(log).toHaveBeenCalledWith(expect.stringContaining("Linux with verified private temp permissions"));
  expect(verify).not.toHaveBeenCalled();
});

it("prints only a safe generic failure for snapshot-controlled error details", async () => {
  const sentinel = "CUSTOMER_PATH_SENTINEL_82bf3c7a";
  process.argv = ["node", "cli", "synthetic-snapshot"];
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  vi.doMock("./verify-standalone-snapshot", () => ({
    PrivateSnapshotTempUnsupportedError: class PrivateSnapshotTempUnsupportedError extends Error {},
    verifyStandaloneSnapshot: async () => { throw new Error(`Attachment hash mismatch: receipt/${sentinel}.bin`); },
  }));
  await import("./verify-standalone-snapshot.cli");
  const output = error.mock.calls.flat().join(" ");
  expect(process.exitCode).toBe(1);
  expect(output).toContain("Snapshot verification failed.");
  expect(output).not.toContain(sentinel);
  expect(output).not.toContain("Attachment hash mismatch");
});
