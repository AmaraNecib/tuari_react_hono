import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createRouterClient } from "@orpc/server";
import { expect, afterEach, it } from "vitest";
import type { AppClient } from "@tuari/contracts";
import { createAppConfig } from "../config";
import { createRouter } from "../rpc/router";
import { createRpcContext } from "../rpc/context";
import { createSupportedInvoiceSettlementAppDependencies } from "./fresh-exact-dependencies";
import { BACKUP_MARKER_FILE_NAME } from "../modules/backup/backup.service";
import { restoreStandaloneSnapshot } from "../modules/backup/restore-standalone-snapshot";

const roots: { close(): void }[] = [];
const tempRoots: string[] = [];
const pendingRecoveryOperations = new Set<Promise<unknown>>();
const trackRecoveryOperation = <T>(run: () => Promise<T>): Promise<T> => {
  const operation = run();
  pendingRecoveryOperations.add(operation);
  return operation;
};
const cleanupAfterRecoveryOperations = async (pending: Set<Promise<unknown>>, cleanup: () => void) => {
  await Promise.allSettled([...pending]);
  cleanup();
};
afterEach(async () => {
  await cleanupAfterRecoveryOperations(pendingRecoveryOperations, () => {
    for (const root of roots.splice(0)) root.close();
    for (const path of tempRoots.splice(0)) rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  pendingRecoveryOperations.clear();
});
const appConfig = (attachmentsRootPath?: string) => createAppConfig({
  BETTER_AUTH_SECRET: "kV8xQ2mR9fT3zLpW6nY4aB7cD0eF1gH2jK5sA8dN3uM",
  DB_ADAPTER: "sqlite",
  ...(attachmentsRootPath ? { APP_ATTACHMENTS_ROOT: attachmentsRootPath } : {}),
});
const databasePath = () => join(mkdtempSync(join(tmpdir(), "tuari-615-supported-")), "app.sqlite");
const clientFor = (root: Awaited<ReturnType<typeof createSupportedInvoiceSettlementAppDependencies>>, token: string) => createRouterClient(
  createRouter(root),
  { context: createRpcContext(new Headers({ authorization: `Bearer ${token}` }), root.sessionService) },
) as AppClient;

type AuthContext = { internalAdapter: { createSession(id: string): Promise<{ token: string }> } };

it("serves typed invoice payments and noncash settlement from the supported root, then reopens them", async () => {
  const path = databasePath();
  const config = appConfig();
  let root = await createSupportedInvoiceSettlementAppDependencies({ databasePath: path, databaseKey: "" }, config);
  roots.push(root);
  const owner = await root.authBootstrapService.bootstrapFirstUser({ name: "Supported owner", phone: "0612345671", password: "password123" });
  if (!owner.success) throw new Error("Owner bootstrap failed");
  const auth = await root.auth.$context as AuthContext;
  const session = await auth.internalAdapter.createSession(owner.item.id);
  let client = clientFor(root, session.token);

  expect(root.mode).toBe("fresh-supported-invoice-settlement");
  expect(await client.financial.metadata()).toMatchObject({ capabilities: { manualSettlement: true, experimentalInvoiceSettlement: true, experimentalSettlement: true } });
  await expect(client.financial.invoices.listInvoices({})).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
  expect(await client.financial.experimentalInvoices.listInvoices({})).toMatchObject({ items: [], totalCount: 0 });

  const party = await client.externalCounterpartiesCreate({ fullName: "Supported settlement party", phoneNumber: "0555123671" });
  if (!party.success) throw new Error("Counterparty creation failed");
  const draft = await client.financial.experimentalInvoices.createInvoice({
    requestId: "supported-invoice-draft",
    counterpartyType: "EXTERNAL_COUNTERPARTY",
    counterpartyId: party.item.id,
    supplierName: "Supported supplier",
    invoiceNumber: "SUP-615-001",
    direction: "PURCHASE",
    lineItems: [{ description: "Materials", source: { mode: "agreed-total", total: "100.00", quantity: "1" } }],
  });
  const invoice = await client.financial.experimentalInvoices.receiveInvoice({ requestId: "supported-invoice-receive", id: draft.id });
  const payment = await client.financial.experimentalInvoices.createPayment({
    requestId: "supported-invoice-payment",
    counterpartyType: "EXTERNAL_COUNTERPARTY",
    counterpartyId: party.item.id,
    direction: "PURCHASE",
    paymentDate: "2026-11-25T00:00:00.000Z",
    paymentMethod: "BANK_TRANSFER",
    totalAmount: "20.00",
    allocations: [{ invoiceId: invoice.id, amount: "20.00" }],
  });
  const receivable = await client.financial.debts.create({
    requestId: "supported-manual-receivable",
    partyType: "EXTERNAL_COUNTERPARTY",
    externalCounterpartyId: party.item.id,
    direction: "RECEIVABLE",
    openingBalanceDzd: "80.00",
    reasonCategory: "OTHER",
    reasonDetail: "Supported invoice settlement proof",
  });
  const receivableEntry = (await client.financial.debts.detail({ id: receivable.id })).entries[0]!;
  const payableEntry = invoice.debtEntryId!;
  const pair = {
    externalCounterpartyId: party.item.id,
    payableOriginalEntryId: payableEntry,
    receivableOriginalEntryId: receivableEntry.id,
    currency: "DZD" as const,
    amountDzd: "80.00",
  };
  const preview = await client.financial.experimentalSettlement.preview(pair);
  expect(preview).toMatchObject({ payableRemainingDzd: "80.00", receivableRemainingDzd: "80.00" });
  const settled = await client.financial.experimentalSettlement.confirm({
    ...pair,
    requestId: "supported-invoice-settlement",
    expectedPayableRemainingDzd: "80.00",
    expectedReceivableRemainingDzd: "80.00",
  });
  expect(settled.preview).toEqual(preview);
  expect(await client.financial.experimentalInvoices.getInvoice({ id: invoice.id })).toMatchObject({
    status: "SETTLED", totalAmount: "100.00", paidAmount: "20.00", settledAmount: "80.00", remainingAmount: "0.00",
  });
  expect(await client.financial.experimentalInvoices.getPayment({ id: payment.id })).toMatchObject({ totalAmount: "20.00", allocations: [{ invoiceId: invoice.id, amount: "20.00" }] });
  expect((await client.financial.debts.detail({ id: invoice.debtAccountId! })).entries.find(entry => entry.id === payableEntry)?.remainingDzd).toBe("0.00");
  expect((await client.financial.debts.detail({ id: receivable.id })).entries.find(entry => entry.id === receivableEntry.id)?.remainingDzd).toBe("0.00");

  root.close();
  root = await createSupportedInvoiceSettlementAppDependencies({ databasePath: path, databaseKey: "" }, config);
  roots.push(root);
  client = clientFor(root, session.token);
  expect(await client.financial.experimentalInvoices.getInvoice({ id: invoice.id })).toMatchObject({ status: "SETTLED", paidAmount: "20.00", settledAmount: "80.00", remainingAmount: "0.00" });
  expect(await client.financial.experimentalInvoices.getPayment({ id: payment.id })).toEqual(payment);
  expect(await client.financial.experimentalSettlement.confirm({
    ...pair,
    requestId: "supported-invoice-settlement",
    expectedPayableRemainingDzd: "80.00",
    expectedReceivableRemainingDzd: "80.00",
  })).toEqual(settled);
});

it("waits for a tracked recovery operation before cleaning its resources", async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), "tuari-530-cleanup-regression-"));
  let releaseOperation!: () => void;
  const operation = new Promise<void>(resolve => { releaseOperation = resolve; });
  const pending = new Set<Promise<unknown>>([operation]);
  let cleaned = false;
  const cleanup = cleanupAfterRecoveryOperations(pending, () => {
    cleaned = true;
    rmSync(tempRoot, { recursive: true, force: true });
  });

  await Promise.resolve();
  expect(cleaned).toBe(false);
  expect(existsSync(tempRoot)).toBe(true);
  releaseOperation();
  await cleanup;
  expect(cleaned).toBe(true);
  expect(existsSync(tempRoot)).toBe(false);
});

it("cleans after a rejected recovery operation settles without hiding its error", async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), "tuari-530-cleanup-rejection-"));
  let rejectOperation!: (error: Error) => void;
  const operation = new Promise<void>((_resolve, reject) => { rejectOperation = reject; });
  const pending = new Set<Promise<unknown>>([operation]);
  const failure = new Error("controlled recovery failure");
  let cleaned = false;
  const cleanup = cleanupAfterRecoveryOperations(pending, () => {
    cleaned = true;
    rmSync(tempRoot, { recursive: true, force: true });
  });

  await Promise.resolve();
  expect(cleaned).toBe(false);
  expect(existsSync(tempRoot)).toBe(true);
  rejectOperation(failure);
  await expect(operation).rejects.toBe(failure);
  await cleanup;
  expect(cleaned).toBe(true);
  expect(existsSync(tempRoot)).toBe(false);
});

it("preserves exact DZD invoice and payment links through keyed backup and standalone restore", () => trackRecoveryOperation(async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), "tuari-530-recovery-"));
  tempRoots.push(tempRoot);
  const databaseKey = "tuari-530-disposable-key-only";
  const databasePath = join(tempRoot, "source.sqlite");
  const attachmentsRootPath = join(tempRoot, "source-attachments");
  const backupsRootPath = join(tempRoot, "source-backups");
  const now = () => new Date("2026-11-26T12:00:00.000Z");
  const config = appConfig(attachmentsRootPath);
  let root = await createSupportedInvoiceSettlementAppDependencies({ databasePath, databaseKey, backupsRootPath, now }, config);
  roots.push(root);
  const owner = await root.authBootstrapService.bootstrapFirstUser({ name: "Recovery owner", phone: "0612345680", password: "password123" });
  if (!owner.success) throw new Error("Owner bootstrap failed");
  const auth = await root.auth.$context as AuthContext;
  const session = await auth.internalAdapter.createSession(owner.item.id);
  let client = clientFor(root, session.token);
  const party = await client.externalCounterpartiesCreate({ fullName: "Recovery supplier", phoneNumber: "0555123680" });
  if (!party.success) throw new Error("Counterparty creation failed");

  const totalAmount = "9007199254740993.27";
  const remainingAmount = "9007199254740993.02";
  const draft = await client.financial.experimentalInvoices.createInvoice({
    requestId: "recovery-invoice-draft",
    counterpartyType: "EXTERNAL_COUNTERPARTY",
    counterpartyId: party.item.id,
    supplierName: "Recovery supplier",
    invoiceNumber: "RECOVERY-530-001",
    direction: "PURCHASE",
    lineItems: [{ description: "Recovery materials", source: { mode: "agreed-total", total: totalAmount, quantity: "1" } }],
  });
  const invoice = await client.financial.experimentalInvoices.receiveInvoice({ requestId: "recovery-invoice-receive", id: draft.id });
  const payment = await client.financial.experimentalInvoices.createPayment({
    requestId: "recovery-payment-create",
    counterpartyType: "EXTERNAL_COUNTERPARTY",
    counterpartyId: party.item.id,
    direction: "PURCHASE",
    paymentDate: "2026-11-25T00:00:00.000Z",
    paymentMethod: "BANK_TRANSFER",
    totalAmount: "0.25",
    allocations: [{ invoiceId: invoice.id, amount: "0.25" }],
  });
  const paymentAllocation = payment.allocations[0];
  if (!invoice.debtAccountId || !invoice.debtEntryId || !paymentAllocation) throw new Error("Invoice and payment links were not created");

  const assertPersistedState = async (currentClient: AppClient) => {
    expect(await currentClient.financial.experimentalInvoices.getInvoice({ id: invoice.id })).toMatchObject({
      id: invoice.id,
      counterpartyType: "EXTERNAL_COUNTERPARTY",
      counterpartyId: party.item.id,
      currency: "DZD",
      direction: "PURCHASE",
      status: "RECEIVED",
      totalAmount,
      paidAmount: "0.25",
      remainingAmount,
      debtAccountId: invoice.debtAccountId,
      debtEntryId: invoice.debtEntryId,
      lineItems: [{ invoiceId: invoice.id, source: { mode: "agreed-total", total: totalAmount, quantity: "1" } }],
    });
    expect(await currentClient.financial.experimentalInvoices.getPayment({ id: payment.id })).toMatchObject({
      id: payment.id,
      currency: "DZD",
      totalAmount: "0.25",
      allocations: [{ invoiceId: invoice.id, amount: "0.25", debtEntryId: paymentAllocation.debtEntryId }],
    });
    const debt = await currentClient.financial.debts.detail({ id: invoice.debtAccountId! });
    expect(debt.account).toMatchObject({
      id: invoice.debtAccountId,
      externalCounterpartyId: party.item.id,
      direction: "PAYABLE",
      currency: "DZD",
      currentBalance: remainingAmount,
    });
    expect(debt.entries).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: invoice.debtEntryId,
        producerType: "INVOICE",
        producerId: invoice.id,
        invoiceId: invoice.id,
        currency: "DZD",
        signedAmountDzd: totalAmount,
      }),
      expect.objectContaining({
        id: paymentAllocation.debtEntryId,
        producerType: "INVOICE",
        producerId: invoice.id,
        targetEntryId: invoice.debtEntryId,
        currency: "DZD",
        signedAmountDzd: "-0.25",
      }),
    ]));
  };
  await assertPersistedState(client);

  const backup = await root.backupService.runDueBackup();
  if (backup.status !== "created") throw new Error(`Expected an encrypted snapshot; received ${backup.status}`);
  const marker = JSON.parse(readFileSync(join(backup.path, BACKUP_MARKER_FILE_NAME), "utf8")) as { encrypted: boolean; lineageId?: string };
  expect(marker.encrypted).toBe(true);
  expect(marker.lineageId).toBeTruthy();

  root.close();
  root = await createSupportedInvoiceSettlementAppDependencies({ databasePath, databaseKey, backupsRootPath, now }, config);
  roots.push(root);
  client = clientFor(root, session.token);
  await assertPersistedState(client);

  const restored = await restoreStandaloneSnapshot(backup.path, join(tempRoot, "independent-copy"), "independent-copy", databaseKey);
  expect(restored.lineageId).not.toBe(marker.lineageId);
  const restoredRoot = await createSupportedInvoiceSettlementAppDependencies({
    databasePath: restored.databasePath,
    databaseKey,
    backupsRootPath: join(tempRoot, "restored-backups"),
    now,
  }, appConfig(restored.attachmentsRootPath));
  roots.push(restoredRoot);
  await assertPersistedState(clientFor(restoredRoot, session.token));
}), 30_000);
