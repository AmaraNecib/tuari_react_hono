import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { provisionPortableEntry, type PortableFixtureIdentity } from "./testing/portable-entry-control";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import { createDatabaseConnection } from "./infrastructure/database/factory";
import { ensureFreshExactApplicationSchema } from "./infrastructure/database/fresh-exact-schema";

const require = createRequire(import.meta.url);
const children: ChildProcess[] = [];
const portableChildren = new Set<ChildProcess>();
const origin = "http://localhost:3000";
afterEach(async () => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) {
      const exit = once(child, "exit");
      if (portableChildren.has(child)) child.stdin?.end();
      else child.kill();
      const force = setTimeout(() => child.kill(), 4500);
      try { await exit; } finally { clearTimeout(force); }
    }
    portableChildren.delete(child);
  }
});
async function freePort() {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = (server.address() as { port: number }).port;
  await new Promise<void>(done => server.close(() => done()));
  return port;
}
function workspace() { return mkdtempSync(join(tmpdir(), "tuari-normal-startup-")); }
// Stable per disposable root across restart. These synthetic IDs are protocol
// fixtures, not TrustedPortableRoot or actual-account/ACL security evidence.
const portableFixtureRoots = new Map<string, PortableFixtureIdentity>();
async function launch(directory: string, key = "", adapter = "sqlite", keySource: "env" | "file" = "env", portable = false) {
  let port = portable ? 0 : await freePort();
  const databasePath = join(directory, "application.sqlite");
  const configFile = join(directory, "config.json");
  const config = () => writeFileSync(configFile, JSON.stringify(key ? { db_key: keySource === "file" ? key : "different-file-key-558" } : {}));
  const environment: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: "development", TUARI_CONFIG_FILE: configFile,
    APP_DB_PATH: databasePath, AUTH_DB_PATH: databasePath, DATABASE_URL: `file:${databasePath.replaceAll("\\", "/")}`,
    APP_DB_KEY: key, APP_BACKUPS_ROOT: join(directory, "backups"), DB_ADAPTER: adapter,
    BETTER_AUTH_SECRET: "kV8xQ2mR9fT3zLpW6nY4aB7cD0eF1gH2jK5sA8dN3uM", BOOTSTRAP_SETUP_KEY: "",
    API_PORT: String(port), API_HOST: "127.0.0.1", WEB_PORT: "3000", TUARI_LICENSE_STATUS: "trial" };
  if (keySource === "file") delete environment.APP_DB_KEY;
  let identity: PortableFixtureIdentity | undefined;
  let lockFd: number | undefined;
  let childEnvironment = environment;
  if (portable) {
    identity = portableFixtureRoots.get(directory) ?? {
      userSidHex: process.platform === "win32" ? "010100000000000515000000" : `unix-${process.getuid?.()}`,
      rootId: `0000000000000001-${randomBytes(16).toString("hex")}`,
      token: randomBytes(16).toString("hex"),
    };
    portableFixtureRoots.set(directory, identity);
    identity = { ...identity, token: randomBytes(16).toString("hex") };
    // No state-bearing env enters the child before LEASED.
    childEnvironment = {
      SystemRoot: process.env.SystemRoot, PATH: process.env.PATH, NODE_ENV: "development",
      TUARI_PORTABLE_RUNTIME: "1", TUARI_PORTABLE_USER: identity.userSidHex,
      TUARI_PORTABLE_ROOT_ID: identity.rootId, TUARI_PORTABLE_STARTUP_TOKEN: identity.token,
    };
    if (process.platform !== "win32") {
      // A pre-lease control file is an allowed fixture exception. This inherited
      // descriptor exercises bootstrap wiring only; Node does not acquire flock.
      lockFd = openSync(join(directory, "fixture-control.lock"), "a+", 0o600);
      childEnvironment.TUARI_PORTABLE_LOCK_FD = "3";
    }
  } else config();
  const child = spawn(process.env.TUARI_STARTUP_NODE ?? process.execPath, process.env.TUARI_STARTUP_BUNDLE
    ? [process.env.TUARI_STARTUP_BUNDLE]
    : ["--import", pathToFileURL(require.resolve("tsx")).href, resolve("src/index.ts")], {
    cwd: resolve("."), env: childEnvironment,
    stdio: lockFd === undefined ? ["pipe", "pipe", "pipe"] : ["pipe", "pipe", "pipe", lockFd],
  });
  if (lockFd !== undefined) closeSync(lockFd);
  children.push(child);
  if (portable) portableChildren.add(child);
  child.stdin?.on("error", () => {});
  let output = "";
  const append = (data: Buffer) => { output = (output + String(data)).slice(-64 * 1024); };
  child.stdout!.on("data", append);
  child.stderr!.on("data", append);
  const exit = once(child, "exit");
  if (identity) {
    port = await provisionPortableEntry(child, identity, async () => {
      config();
      return {
        API_HOST: "127.0.0.1", API_PORT: "0", ALLOWED_ORIGINS: origin + ",https://tauri.localhost",
        BETTER_AUTH_URL: "http://127.0.0.1", BETTER_AUTH_SECRET: environment.BETTER_AUTH_SECRET!,
        AUTH_DB_PATH: databasePath, APP_DB_PATH: databasePath, DATABASE_URL: environment.DATABASE_URL!,
        ...(keySource === "env" ? { APP_DB_KEY: key } : {}),
        APP_BACKUPS_ROOT: join(directory, "backups"),
        APP_ATTACHMENTS_ROOT: join(directory, "attachments"), TUARI_CONFIG_FILE: configFile,
        TUARI_LOGS_DIR: join(directory, "logs"), TUARI_LICENSE_STATUS: "trial",
      };
    }, 5000);
  }
  return { child, exit, portable, databasePath, get base() { return `http://127.0.0.1:${port}`; }, get port() { return port; }, output: () => output };
}
type Running = Awaited<ReturnType<typeof launch>>;
async function ready(run: Running) {
  const deadline = Date.now() + 25_000;
  while (Date.now() < deadline && run.child.exitCode === null) {
    if (run.port === 0) {
      await new Promise(done => setTimeout(done, 50));
      continue;
    }
    try { const response = await fetch(run.base + "/health"); if (response.ok) { expect(await response.json()).toEqual({ status: "ok" }); return; } } catch { /* Server has not bound yet. */ }
    await new Promise(done => setTimeout(done, 50));
  }
  throw new Error(`Normal entry did not become ready: ${run.output()}`);
}
async function stop(run: Running) {
  if (run.portable) run.child.stdin?.end();
  else run.child.kill("SIGTERM");
  const force = setTimeout(() => run.child.kill(), 4500);
  try { await run.exit; } finally { clearTimeout(force); }
}
async function rpc(run: Running, path: string, input: unknown = null, token = "") {
  const response = await fetch(run.base + "/rpc/" + path, { method: "POST", headers: { origin, "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ json: input }) });
  return { status: response.status, body: await response.json() as { json: Record<string, unknown> } };
}
async function createSupportedSettlementOverHttp(run: Running, token: string) {
  const partyResponse = await rpc(run, "externalCounterpartiesCreate", { fullName: "Startup settlement party", phoneNumber: "0555123671" }, token);
  expect(partyResponse.status).toBe(200);
  const party = partyResponse.body.json as { success: boolean; item: { id: string } };
  expect(party.success).toBe(true);
  const draftResponse = await rpc(run, "financial/experimentalInvoices/createInvoice", {
    requestId: "startup-invoice-draft", counterpartyType: "EXTERNAL_COUNTERPARTY", counterpartyId: party.item.id,
    supplierName: "Startup supplier", invoiceNumber: "STARTUP-615-001", direction: "PURCHASE",
    lineItems: [{ description: "Materials", source: { mode: "agreed-total", total: "100.00", quantity: "1" } }],
  }, token);
  expect(draftResponse.status).toBe(200);
  const draft = draftResponse.body.json as { id: string };
  const receiveResponse = await rpc(run, "financial/experimentalInvoices/receiveInvoice", { requestId: "startup-invoice-receive", id: draft.id }, token);
  expect(receiveResponse.status).toBe(200);
  const invoice = receiveResponse.body.json as { id: string; debtEntryId: string };
  const paymentResponse = await rpc(run, "financial/experimentalInvoices/createPayment", {
    requestId: "startup-invoice-payment", counterpartyType: "EXTERNAL_COUNTERPARTY", counterpartyId: party.item.id,
    direction: "PURCHASE", paymentDate: "2026-11-25T00:00:00.000Z", paymentMethod: "BANK_TRANSFER",
    totalAmount: "20.00", allocations: [{ invoiceId: invoice.id, amount: "20.00" }],
  }, token);
  expect(paymentResponse.status).toBe(200);
  const payment = paymentResponse.body.json as { id: string };
  const debtResponse = await rpc(run, "financial/debts/create", {
    requestId: "startup-manual-receivable", partyType: "EXTERNAL_COUNTERPARTY", externalCounterpartyId: party.item.id,
    direction: "RECEIVABLE", openingBalanceDzd: "80.00", reasonCategory: "OTHER", reasonDetail: "Startup settlement proof",
  }, token);
  expect(debtResponse.status).toBe(200);
  const debt = debtResponse.body.json as { id: string };
  const detailResponse = await rpc(run, "financial/debts/detail", { id: debt.id }, token);
  expect(detailResponse.status).toBe(200);
  const detail = detailResponse.body.json as { entries: { id: string }[] };
  const pair = {
    externalCounterpartyId: party.item.id, payableOriginalEntryId: invoice.debtEntryId,
    receivableOriginalEntryId: detail.entries[0]!.id, currency: "DZD", amountDzd: "80.00",
  };
  const confirmInput = {
    ...pair, requestId: "startup-invoice-settlement", expectedPayableRemainingDzd: "80.00", expectedReceivableRemainingDzd: "80.00",
  };
  const confirmResponse = await rpc(run, "financial/experimentalSettlement/confirm", confirmInput, token);
  expect(confirmResponse.status).toBe(200);
  expect(await rpc(run, "financial/experimentalInvoices/getInvoice", { id: invoice.id }, token)).toMatchObject({
    status: 200, body: { json: { status: "SETTLED", totalAmount: "100.00", paidAmount: "20.00", settledAmount: "80.00", remainingAmount: "0.00" } },
  });
  return { invoiceId: invoice.id, paymentId: payment.id, confirmInput, confirmed: confirmResponse.body.json };
}

async function signIn(run: Running, phoneNumber: string, password: string) {
  const response = await fetch(`${run.base}/api/auth/sign-in/phone-number`, {
    method: "POST",
    headers: { origin: "https://tauri.localhost", "content-type": "application/json" },
    body: JSON.stringify({ phoneNumber, password, rememberMe: false }),
  });
  return {
    status: response.status,
    body: await response.json() as {
      code?: string;
      token?: string;
      user?: { id: string; name: string; phoneNumber: string };
    },
  };
}

async function bootstrapUser(run: Running, name: string, phone: string) {
  const response = await rpc(run, "authBootstrap", { name, phone, password: "password123" });
  expect(response.status).toBe(200);
  expect(response.body.json).toMatchObject({ success: true });
  return (response.body.json as { item: { id: string } }).item;
}

describe("normal API entry", { timeout: 60_000 }, () => {
  it("installed entry reaches normal health with closed stdin and emits no retired Portable announcement", async () => {
    const run = await launch(workspace());
    run.child.stdin?.end();
    await ready(run);
    expect(run.output()).toContain("API listening on http://");
    expect(run.output()).not.toContain("TUARI_PORTABLE_BOUND_PORT=");
    await stop(run);
  });
  it("keeps durable bootstrap users isolated between Portable roots and across restart", async () => {
    const firstDirectory = workspace();
    const secondDirectory = workspace();
    let first = await launch(firstDirectory, "", "sqlite", "env", true);
    const second = await launch(secondDirectory, "", "sqlite", "env", true);
    await Promise.all([ready(first), ready(second)]);
    expect(first.port).toBeGreaterThan(0);
    expect(second.port).toBeGreaterThan(0);
    expect(first.port).not.toBe(second.port);

    const firstUser = await bootstrapUser(first, "Portable root one", "0612345601");
    const secondUser = await bootstrapUser(second, "Portable root two", "0612345602");
    const firstLogin = await signIn(first, "0612345601", "password123");
    const secondLogin = await signIn(second, "0612345602", "password123");
    expect(firstLogin.status).toBe(200);
    expect(firstLogin.body.user).toMatchObject({ id: firstUser.id, name: "Portable root one" });
    expect(secondLogin.status).toBe(200);
    expect(secondLogin.body.user).toMatchObject({ id: secondUser.id, name: "Portable root two" });

    const crossRootLogin = await signIn(first, "0612345602", "password123");
    expect(crossRootLogin.status).toBe(401);
    expect(crossRootLogin.body.code).toBe("INVALID_PHONE_NUMBER_OR_PASSWORD");

    await stop(first);
    first = await launch(firstDirectory, "", "sqlite", "env", true);
    await ready(first);
    const reopenedLogin = await signIn(first, "0612345601", "password123");
    expect(reopenedLogin.status).toBe(200);
    expect(reopenedLogin.body.user).toMatchObject({ id: firstUser.id, name: "Portable root one" });
    const stillMissingOtherRootUser = await signIn(first, "0612345602", "password123");
    expect(stillMissingOtherRootUser.status).toBe(401);
    expect(stillMissingOtherRootUser.body.code).toBe("INVALID_PHONE_NUMBER_OR_PASSWORD");
  });

  it("binds an OS-selected Portable loopback port and reaches the wrong-password handler", async () => {
    const run = await launch(workspace(), "", "sqlite", "env", true);
    await ready(run);
    expect(run.port).toBeGreaterThan(0);
    await bootstrapUser(run, "Portable auth owner", "0612345603");
    const response = await signIn(run, "0612345603", "wrong-password");
    expect(response.status).toBe(401);
    expect(response.body.code).toBe("INVALID_PHONE_NUMBER_OR_PASSWORD");
  });
  it.each([["", "env"], ["normal-key-558", "env"], ["config-only-key-558", "file"]] as const)("boots empty file, authenticates HTTP and reopens exact state (%s, %s)", async (key, keySource) => {
    const directory = workspace();
    writeFileSync(join(directory, "application.sqlite"), "");
    let run = await launch(directory, key, "sqlite", keySource);
    let settlementFlow: Awaited<ReturnType<typeof createSupportedSettlementOverHttp>> | undefined;
    await ready(run);
    expect((await rpc(run, "authSetupStatus")).body.json).toMatchObject({ hasUsers: false });
    const bootstrap = await rpc(run, "authBootstrap", { name: "Normal owner", phone: "0612345678", password: "password123" });
    expect(bootstrap.status).toBe(200);
    expect(bootstrap.body.json).toMatchObject({ success: true });
    const login = await fetch(run.base + "/api/auth/sign-in/phone-number", { method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify({ phoneNumber: "0612345678", password: "password123" }) });
    expect(login.status).toBe(200);
    const { token } = await login.json() as { token: string };
    expect(token).toBeTruthy();
    expect((await rpc(run, "backupStatus", null, token)).body.json).toMatchObject({ lineageStatus: "confirmation_required", lastBackupPath: null });
    expect(await rpc(run, "confirmWorkspaceLineage", { intent: "independent-copy" }, token)).toMatchObject({ status: 200, body: { json: { success: true, lineageStatus: "ready" } } });
    expect((await rpc(run, "financial/metadata")).status).toBe(401);
    const metadata = await rpc(run, "financial/metadata", null, token);
    expect(metadata.status).toBe(200);
    expect(metadata.body.json).toMatchObject({ capabilities: { experimentalInvoiceSettlement: true, experimentalSettlement: true } });
    if (!key) settlementFlow = await createSupportedSettlementOverHttp(run, token);
    // This exact-only response cannot be served by the legacy root.
    const report = await rpc(run, "financial/reports/generate", { type: "DEBT" }, token);
    expect(report.status).toBe(200);
    expect(report.body.json).toMatchObject({ summary: { totalOutstandingDzd: "0.00" } });
    expect((await rpc(run, "reportsGenerate", { type: "DEBT" }, token)).status).toBe(503);
    await expect.poll(async () => (await rpc(run, "backupStatus", null, token)).body.json.lastBackupPath, { timeout: 15_000 }).toEqual(expect.any(String));
    const backup = await rpc(run, "backupStatus", null, token);
    expect(backup.status).toBe(200);
    expect(backup.body.json).toMatchObject({ backupsRootPath: join(directory, "backups"), lastFailure: null });
    expect(backup.body.json.lastBackupPath).toEqual(expect.any(String));
    expect(existsSync(backup.body.json.lastBackupPath as string)).toBe(true);
    const snapshot = createDatabaseConnection(join(backup.body.json.lastBackupPath as string, "tuari.sqlite"), key);
    expect(snapshot.prepare("SELECT count(*) AS n FROM exact_money_schema").get()).toEqual({ n: 6 });
    snapshot.close();
    await stop(run);
    if (key) {
      expect(readFileSync(run.databasePath).subarray(0, 16).toString()).not.toBe("SQLite format 3\u0000");
      expect(() => createDatabaseConnection(run.databasePath, "independent-wrong-key")).toThrow();
    }
    const db = createDatabaseConnection(run.databasePath, key);
    expect(db.pragma("journal_mode", { simple: true })).toBe("wal");
    expect(db.prepare("SELECT slice FROM exact_money_schema ORDER BY slice").all()).toEqual([
      { slice: "debt" }, { slice: "expenses" }, { slice: "inventory" }, { slice: "invoice_supported_settlement" }, { slice: "manual_settlement" }, { slice: "workforce" },
    ]);
    expect(db.prepare("SELECT key FROM app_schema_state WHERE key='fresh_supported_invoice_settlement_v1'").get()).toBeTruthy();
    db.close();
    run = await launch(directory, key, "sqlite", keySource);
    await ready(run);
    expect((await rpc(run, "authSetupStatus")).body.json).toMatchObject({ hasUsers: true });
    expect((await rpc(run, "backupStatus", null, token)).body.json).toMatchObject({ lineageStatus: "confirmation_required", lastBackupPath: null });
    expect(await rpc(run, "confirmWorkspaceLineage", { intent: "continue" }, token)).toMatchObject({ status: 200, body: { json: { success: true, lineageStatus: "ready" } } });
    await expect.poll(async () => (await rpc(run, "backupStatus", null, token)).body.json.lastBackupPath).toBe(backup.body.json.lastBackupPath);
    expect((await rpc(run, "financial/metadata", null, token)).status).toBe(200);
    if (settlementFlow) {
      const invoice = await rpc(run, "financial/experimentalInvoices/getInvoice", { id: settlementFlow.invoiceId }, token);
      expect(invoice.body.json).toMatchObject({ status: "SETTLED", paidAmount: "20.00", settledAmount: "80.00", remainingAmount: "0.00" });
      expect((await rpc(run, "financial/experimentalInvoices/getPayment", { id: settlementFlow.paymentId }, token)).status).toBe(200);
      expect((await rpc(run, "financial/experimentalSettlement/confirm", settlementFlow.confirmInput, token)).body.json).toEqual(settlementFlow.confirmed);
      const confirmed = settlementFlow.confirmed as { settlement: { id: string } };
      const reverse = await rpc(run, "financial/experimentalSettlement/reverse", {
        requestId: "startup-invoice-reversal", settlementId: confirmed.settlement.id, reason: "Startup reversal proof",
      }, token);
      expect(reverse.status).toBe(200);
      expect((await rpc(run, "financial/experimentalInvoices/getInvoice", { id: settlementFlow.invoiceId }, token)).body.json).toMatchObject({
        status: "RECEIVED", paidAmount: "20.00", settledAmount: "0.00", remainingAmount: "80.00",
      });
    }
    await stop(run);
  });

  it.each(["legacy", "partial", "tampered"])("refuses %s without changing database bytes", async kind => {
    const directory = workspace();
    const path = join(directory, "application.sqlite");
    const db = createDatabaseConnection(path, "");
    if (kind === "tampered") { await ensureFreshExactApplicationSchema(db); db.exec("DROP TRIGGER debt_entry_currency_insert"); }
    else db.exec(kind === "legacy" ? "CREATE TABLE debt_account(id TEXT PRIMARY KEY,current_balance REAL); INSERT INTO debt_account VALUES ('preserved',1.25)" : "CREATE TABLE exact_money_schema(slice TEXT,version INTEGER)");
    db.close();
    const before = readFileSync(path);
    const run = await launch(directory);
    expect((await run.exit)[0]).toBe(1);
    expect(run.output()).toContain("Failed to start API");
    expect(run.output()).toContain("Unsupported supported invoice settlement schema");
    expect(readFileSync(path)).toEqual(before);
  });

  it.each(["legacy", "partial"])("refuses DELETE-mode %s without changing closed bytes or journal mode", async kind => {
    const directory = workspace();
    const path = join(directory, "application.sqlite");
    const raw = new Database(path);
    raw.pragma("journal_mode = DELETE");
    raw.exec(kind === "legacy" ? "CREATE TABLE debt_account(id TEXT PRIMARY KEY,current_balance REAL); INSERT INTO debt_account VALUES ('preserved',1.25)" : "CREATE TABLE exact_money_schema(slice TEXT,version INTEGER)");
    expect(raw.pragma("journal_mode", { simple: true })).toBe("delete");
    raw.close();
    const before = readFileSync(path);
    const run = await launch(directory);
    expect((await run.exit)[0]).toBe(1);
    expect(run.output()).toContain("Failed to start API");
    expect(run.output()).toContain("Unsupported supported invoice settlement schema");
    expect(readFileSync(path)).toEqual(before);
    const after = new Database(path, { readonly: true });
    try { expect(after.pragma("journal_mode", { simple: true })).toBe("delete"); } finally { after.close(); }
  });

  it("refuses config-valid inmemory at the exact root before creating a database", { timeout: 15_000 }, async () => {
    const run = await launch(workspace(), "", "inmemory");
    await expect.poll(() => run.child.exitCode !== null || run.output().includes("API listening"), { timeout: 10_000 }).toBe(true);
    expect(run.child.exitCode).toBe(1);
    expect(run.output()).toContain("Selected financial root requires sqlite metadata on the shared connection");
    expect(existsSync(run.databasePath)).toBe(false);
  });

  it("refuses unsupported DB_ADAPTER explicitly before creating a database", async () => {
    const run = await launch(workspace(), "", "postgres");
    expect((await run.exit)[0]).toBe(1);
    expect(run.output()).toContain("DB_ADAPTER must be one of");
    expect(existsSync(run.databasePath)).toBe(false);
  });
});
