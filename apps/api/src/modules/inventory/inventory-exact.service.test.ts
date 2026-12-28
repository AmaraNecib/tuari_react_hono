import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createDatabaseConnection } from "../../infrastructure/database/factory";
import { createFifoLock } from "../../infrastructure/database/fifo-lock";
import { exactInvoiceSchemaStatements } from "../invoice/adapters/exact-invoice-schema";
import { exactDebtSchemaStatements } from "../company/adapters/exact-finance-schema";
import { SqliteExactFinanceRepository } from "../company/adapters/sqlite-exact-finance.repository";
import { exactInventorySchemaStatements } from "./adapters/exact-inventory-schema";
import { SqliteExactInventoryRepository } from "./adapters/sqlite-exact-inventory.repository";
import type { ExactFinanceRepository } from "../company/exact-finance.repository";
import type { ExactInventoryRepository } from "./inventory-exact.repository";
import { ExactFinanceService } from "../company/exact-finance.service";
import { InMemoryExactFinanceRepository } from "../company/adapters/inmemory-exact-finance.repository";
import { InMemoryExactInventoryRepository } from "./adapters/inmemory-exact-inventory.repository";
import { ExactDebtError } from "../company/exact-finance.service";
import { ExactInventoryService } from "./inventory-exact.service";
it.each(["memory", "plain", "keyed"] as const)("%s: initial methods retain exact payment identity independently of input mode", kind => {
  const { inventory, openPeer } = setup(kind);
  const peer = openPeer?.();
  for (const method of ["CASH", "BANK_TRANSFER", "CHECK", undefined] as const) {
    for (const mode of ["AMOUNT", "PERCENT"] as const) {
      const input = { requestId: `method-${method}-${mode}`, warehouseId: "warehouse", createDebt: true, externalCounterpartyId: partyId,
        paymentInputType: mode, paidAmountDzd: mode === "AMOUNT" ? "2.50" : undefined, paidPercent: mode === "PERCENT" ? 25 : undefined,
        initialPaymentMethod: method, entries: [{ kind: "CONSUMABLE" as const, itemDefinitionId: "material", quantity: 2, unitPriceDzd: "5.0000" }] };
      const detail = inventory.createInvoiceGroup(input);
      expect(detail.payments).toHaveLength(1);
      expect(detail.payments[0]).toMatchObject({ paymentMethod: method ?? null, signedAmountDzd: "-2.50", targetEntryId: detail.group.debtEntryId, producerId: detail.group.id, producerType: "INVENTORY_PURCHASE" });
      expect(inventory.createInvoiceGroup(input)).toEqual(detail);
      expect((peer ?? inventory).getInvoiceGroup(detail.group.id).payments).toEqual(detail.payments);
      expect(() => inventory.createInvoiceGroup({ ...input, initialPaymentMethod: method === "CHECK" ? "CASH" : "CHECK" })).toThrow(/conflict/i);
    }
  }
});
it("rejects invalid or zero-payment method metadata without writing inventory", () => {
  const { inventory } = setup("memory");
  const input = { requestId: "invalid-method", warehouseId: "warehouse", createDebt: true, externalCounterpartyId: partyId, paymentInputType: "AMOUNT" as const, paidAmountDzd: "0.00", entries: [{ kind: "CONSUMABLE" as const, itemDefinitionId: "material", quantity: 1, unitPriceDzd: "5.0000" }] };
  expect(() => inventory.createInvoiceGroup({ ...input, initialPaymentMethod: "CARD" } as never)).toThrow();
  expect(() => inventory.createInvoiceGroup({ ...input, initialPaymentMethod: "CASH" })).toThrow();
  expect(inventory.listInvoiceGroups()).toHaveLength(0);
  const detail = inventory.createInvoiceGroup(input);
  expect(detail.payments).toEqual([]);
});
const date = "2026-11-10T00:00:00.000Z";
const partyId = "party";
const dependencies = { id: randomUUID, now: () => date };
const closes: (() => void)[] = [];
afterEach(() => { for (const close of closes.splice(0)) close(); });
function setup(kind: "memory" | "plain" | "keyed") {
  const references = { warehouses: [{ id: "warehouse", name: "Synthetic warehouse" }], projects: [{ id: "warehouse", name: "Collision project" }, { id: "project", name: "Synthetic project" }, { id: "project-two", name: "Second project" }], definitions: [
    { id: "material", name: "Synthetic material", itemType: "CONSUMABLE" as const, unit: "m", description: null, isActive: true, createdAt: date, updatedAt: date },
    { id: "asset", name: "Synthetic equipment", itemType: "ASSET" as const, unit: null, description: null, isActive: true, createdAt: date, updatedAt: date },
  ] };
  let nativeDb: ReturnType<typeof createDatabaseConnection> | undefined;
  let ledger: ExactFinanceRepository;
  let repo: ExactInventoryRepository;
  let openPeer: (() => ExactInventoryService) | undefined;
  if (kind === "memory") {
    ledger = new InMemoryExactFinanceRepository({ externalCounterpartyIds: [partyId] });
    repo = new InMemoryExactInventoryRepository(ledger.transactionIdentity, references);
  } else {
    const path = join(mkdtempSync(join(tmpdir(), "tuari-526-inventory-")), "fixture.sqlite");
    const key = kind === "keyed" ? "526-public-inventory-key" : "";
    const db = createDatabaseConnection(path, key);
    nativeDb = db;
    closes.push(() => db.close());
    db.pragma("foreign_keys=ON");
    db.exec(`CREATE TABLE employee(id TEXT PRIMARY KEY); CREATE TABLE external_counterparty(id TEXT PRIMARY KEY); CREATE TABLE warehouse(id TEXT PRIMARY KEY,name TEXT NOT NULL); CREATE TABLE project(id TEXT PRIMARY KEY,name TEXT NOT NULL); INSERT INTO external_counterparty VALUES ('${partyId}'); INSERT INTO warehouse VALUES ('warehouse','Synthetic warehouse'); INSERT INTO project VALUES ('warehouse','Collision project'),('project','Synthetic project'),('project-two','Second project')`);
    for (const sql of exactInvoiceSchemaStatements) db.exec(sql);
    for (const sql of exactDebtSchemaStatements) db.exec(sql);
    for (const sql of exactInventorySchemaStatements) db.exec(sql);
    for (const definition of references.definitions) db.prepare("INSERT INTO inventory_item_definition(id,name,item_type,unit,description,is_active,created_at,updated_at) VALUES (?,?,?,?,?,1,?,?)").run(definition.id, definition.name, definition.itemType, definition.unit, definition.description, date, date);
    const lock = createFifoLock();
    ledger = new SqliteExactFinanceRepository(db, lock);
    repo = new SqliteExactInventoryRepository(db, lock);
    openPeer = () => {
      const peerDb = createDatabaseConnection(path, key);
      peerDb.pragma("foreign_keys=ON");
      peerDb.pragma("busy_timeout=1");
      closes.push(() => peerDb.close());
      const peerLock = createFifoLock();
      return new ExactInventoryService(new SqliteExactInventoryRepository(peerDb, peerLock), new ExactFinanceService(new SqliteExactFinanceRepository(peerDb, peerLock), dependencies), dependencies);
    };
  }
  const finance = new ExactFinanceService(ledger, dependencies);
  return { nativeDb, ledger, repo, finance, openPeer, inventory: new ExactInventoryService(repo, finance, dependencies) };
}
it.each(["memory", "plain", "keyed"] as const)("%s: loads each shared outbound debt account once per list and refreshes after payment", kind => {
  const { inventory, ledger } = setup(kind);
  inventory.createInvoiceGroup({ requestId: "list-stock", warehouseId: "warehouse", entries: [{ kind: "CONSUMABLE", itemDefinitionId: "material", quantity: 4, unitPriceDzd: "1.0000" }] });
  const create = (requestId: string, transferType: "SALE" | "RETURN" | "GIFT") => inventory.createOutboundTransfer({ requestId, fromType: "WAREHOUSE", fromId: "warehouse", counterpartyId: partyId, transferType, debtAmountDzd: transferType === "GIFT" ? undefined : "100.00", firstPaymentAmountDzd: transferType === "GIFT" ? undefined : "20.00", items: [{ itemId: "material", quantity: 1 }] });
  const first = create("list-sale-first", "SALE");
  const second = create("list-sale-second", "SALE");
  const returned = create("list-return", "RETURN");
  const gift = create("list-gift", "GIFT");
  expect(first.associatedDebtAccountId).toBe(second.associatedDebtAccountId);
  expect(returned.associatedDebtAccountId).not.toBe(first.associatedDebtAccountId);
  const reads = vi.spyOn(ledger, "listEntries");
  const remaining = () => Object.fromEntries(inventory.listOutboundTransfers().map(row => [row.id, row.remainingDebtDzd]));
  expect(remaining()).toEqual({ [first.id]: "80.00", [second.id]: "80.00", [returned.id]: "80.00", [gift.id]: "0.00" });
  expect(reads.mock.calls.map(([id]) => id).sort()).toEqual([first.associatedDebtAccountId, returned.associatedDebtAccountId].sort());
  inventory.recordOutboundPayment({ requestId: "list-later-payment", transferId: first.id, amountDzd: "30.00" });
  reads.mockClear();
  expect(remaining()).toEqual({ [first.id]: "50.00", [second.id]: "80.00", [returned.id]: "80.00", [gift.id]: "0.00" });
  expect(reads).toHaveBeenCalledTimes(2);
});
it.each(["memory", "plain", "keyed"] as const)("%s: purchase destinations follow saved entries with whole invoice money", kind => {
  const { inventory, repo, ledger } = setup(kind);
  const allB = inventory.createInvoiceGroup({ requestId: "all-b", warehouseId: "warehouse", entries: [{ kind: "CONSUMABLE", projectId: "project", itemDefinitionId: "material", quantity: 3, unitPriceDzd: "2.0000" }] });
  expect(inventory.transferHistory({ warehouseId: "warehouse" }).total).toBe(0);
  expect(inventory.transferHistory({}).items[0]).toMatchObject({ to: { type: "PROJECT", id: "project" }, items: [{ quantity: 3, to: { type: "PROJECT", id: "project" } }] });
  const mixed = inventory.createInvoiceGroup({ requestId: "mixed", warehouseId: "warehouse", createDebt: true, externalCounterpartyId: partyId, paymentInputType: "AMOUNT", paidAmountDzd: "1.00", entries: [
    { kind: "CONSUMABLE", itemDefinitionId: "material", quantity: 2, unitPriceDzd: "5.0000" },
    { kind: "CONSUMABLE", projectId: "project", itemDefinitionId: "material", quantity: 4, unitPriceDzd: "5.0000" },
  ] });
  const reads = vi.spyOn(ledger, "listEntries");
  const global = inventory.transferHistory({});
  expect(global.items.find(row => row.id === mixed.group.id)).toMatchObject({ to: null, totalAmountDzd: "30.00", paidAmountDzd: "1.00", remainingDebtDzd: "29.00" });
  expect(global.total).toBe(2);
  expect(global.summary.totalAmountDzd).toBe("36.00");
  const local = inventory.transferHistory({ warehouseId: "warehouse" });
  expect(local.items).toHaveLength(1);
  expect(local.items[0]).toMatchObject({ to: { type: "WAREHOUSE", id: "warehouse" }, totalAmountDzd: "30.00", paidAmountDzd: "1.00", remainingDebtDzd: "29.00", items: [{ quantity: 2, to: { type: "WAREHOUSE", id: "warehouse" } }] });
  expect(local.items[0]!.items).toHaveLength(1);
  expect(inventory.transferHistory({ warehouseId: "warehouse", locationType: "PROJECT" }).total).toBe(0);
  expect(inventory.transferHistory({ locationType: "PROJECT" }).items.find(row => row.id === mixed.group.id)!.items.map(item => item.quantity)).toEqual([4]);
  expect(inventory.transferHistory({ search: "Synthetic project", limit: 1 }).summary.totalAmountDzd).toBe("36.00");
  expect(inventory.transferHistory({ projectId: "project", offset: 1, limit: 1 }).summary.totalAmountDzd).toBe("36.00");
  expect(reads).not.toHaveBeenCalled();
  // A typed ID collision in persisted inputs must not turn a project into a warehouse.
  const entry = repo.listEntries(allB.group.id)[0]!;
  repo.saveEntry({ ...entry, projectId: "warehouse" });
  expect(inventory.transferHistory({ warehouseId: "warehouse" }).total).toBe(1);
  expect(inventory.transferHistory({ projectId: "warehouse" }).items[0]!.id).toBe(allB.group.id);
  const mixedProject = repo.listEntries(mixed.group.id).find(row => row.projectId)!;
  repo.saveEntry({ ...mixedProject, projectId: "warehouse" });
  expect(inventory.transferHistory({}).items.find(row => row.id === mixed.group.id)!.to).toBeNull();
  expect(inventory.transferHistory({ projectId: "warehouse" }).items.find(row => row.id === mixed.group.id)!.items.map(row => row.quantity)).toEqual([4]);
});

it("reports cash from live source payments, not settlement or historical corrections", () => {
  const { inventory, finance } = setup("memory");
  inventory.createInvoiceGroup({ requestId: "cash-history-stock", warehouseId: "warehouse", entries: [{ kind: "CONSUMABLE", itemDefinitionId: "material", quantity: 2, unitPriceDzd: "1.0000" }] });
  const sale = inventory.createOutboundTransfer({ requestId: "cash-history-sale", fromType: "WAREHOUSE", fromId: "warehouse", counterpartyId: partyId, transferType: "SALE", debtAmountDzd: "30.00", firstPaymentAmountDzd: "5.00", items: [{ itemId: "material", quantity: 1 }] });
  const original = finance.listEntries(sale.associatedDebtAccountId!).find(row => row.id === sale.debtEntryId)!;
  const record = () => inventory.transferHistory({ transferType: "SALE" }).items.find(row => row.id === sale.id)!;
  expect(record()).toMatchObject({ paidAmountDzd: "5.00", remainingDebtDzd: "25.00" });
  const paid = inventory.recordOutboundPayment({ requestId: "cash-history-payment", transferId: sale.id, amountDzd: "2.00" });
  expect(record()).toMatchObject({ paidAmountDzd: "7.00", remainingDebtDzd: "23.00" });
});

it("returns exact purchase, internal, and outbound history with bounded filters and pagination", () => {
  const { inventory } = setup("memory");
  inventory.createInvoiceGroup({ requestId: "history-purchase", warehouseId: "warehouse", createDebt: true, externalCounterpartyId: partyId,
    paymentInputType: "AMOUNT", paidAmountDzd: "1.00", entries: [{ kind: "CONSUMABLE", itemDefinitionId: "material", quantity: 2, priceSource: { mode: "agreed-total", total: "9007199254740993.07", quantity: "2" } }] });
  inventory.transferConsumable({ requestId: "history-move", inventoryEntryId: inventory.getLocationContents({ warehouseId: "warehouse" }).consumables[0]!.inventoryEntryId,
    fromWarehouseId: "warehouse", toProjectId: "project", quantity: 1 });
  const outbound = inventory.createOutboundTransfer({ requestId: "history-outbound", fromType: "PROJECT", fromId: "project", counterpartyId: partyId,
    transferType: "RETURN", debtAmountDzd: "9007199254740993.07", firstPaymentAmountDzd: "0.07", items: [{ itemId: "material", quantity: 1 }] });
  const history = inventory.transferHistory({});
  expect(new Set(history.items.map(row => row.type))).toEqual(new Set(["RETURN", "INTERNAL", "PURCHASE"]));
  expect(history.items.find(row => row.id === outbound.id)).toMatchObject({ type: "RETURN", totalAmountDzd: "9007199254740993.07", paidAmountDzd: "0.07", remainingDebtDzd: "9007199254740993.00", currency: "DZD", counterparty: { id: partyId } });
  expect(history.items.find(row => row.type === "PURCHASE")!.items[0]!.priceSource).toMatchObject({ mode: "agreed-total", total: "9007199254740993.07" });
  expect(inventory.transferHistory({ transferType: "INTERNAL", projectId: "project" }).total).toBe(1);
  expect(inventory.transferHistory({ search: "Synthetic material" }).total).toBe(3);
  expect(inventory.transferHistory({ offset: 1, limit: 1 }).items[0]).toEqual(history.items[1]);
});

it("uses inclusive Algeria local date bounds and distinguishes overlapping location IDs", () => {
  const { inventory, repo } = setup("memory");
  const base = { id: "date-event", movementType: "TRANSFER" as const, itemType: "CONSUMABLE" as const, inventoryEntryId: null, assetUnitId: null, quantity: 1,
    fromWarehouseId: "same", fromProjectId: null, toWarehouseId: null, toProjectId: null, note: null, createdAt: date };
  repo.saveMovement({ ...base, id: "local-start", fromWarehouseId: null, fromProjectId: "same", occurredAt: "2026-10-14T23:00:00.000Z" });
  repo.saveMovement({ ...base, id: "local-end", occurredAt: "2026-10-15T22:59:59.999Z" });
  repo.saveMovement({ ...base, id: "next-day", occurredAt: "2026-10-15T23:00:00.000Z" });
  expect(inventory.transferHistory({ dateFrom: "2026-10-15", dateTo: "2026-10-15" }).items.map(row => row.id)).toEqual(["local-end", "local-start"]);
  expect(inventory.transferHistory({ warehouseId: "same" }).items.map(row => row.id)).toContain("local-end");
  expect(inventory.transferHistory({ projectId: "same" }).items.map(row => row.id)).toEqual(["local-start"]);
});

it("rejects incomplete outbound ledger links rather than showing a false zero balance", () => {
  const { inventory, repo, finance } = setup("memory");
  inventory.createInvoiceGroup({ requestId: "broken-link-stock", warehouseId: "warehouse", entries: [{ kind: "CONSUMABLE", itemDefinitionId: "material", quantity: 1, unitPriceDzd: "1.0000" }] });
  inventory.createInvoiceGroup({ requestId: "broken-link-extra-stock", warehouseId: "warehouse", entries: [{ kind: "CONSUMABLE", itemDefinitionId: "material", quantity: 2, unitPriceDzd: "1.0000" }] });
  const transfer = inventory.createOutboundTransfer({ requestId: "broken-link-sale", fromType: "WAREHOUSE", fromId: "warehouse", counterpartyId: partyId, transferType: "SALE", debtAmountDzd: "1.00", items: [{ itemId: "material", quantity: 1 }] });
  // Historical domain records are an independent persisted input to this read.
  repo.saveOutbound({ ...transfer, associatedDebtAccountId: null });
  expect(() => inventory.transferHistory({})).toThrow(/linked debt account/);
  expect(() => inventory.listOutboundTransfers()).toThrow(/linked debt account/);
  repo.saveOutbound({ ...transfer, debtEntryId: null });
  expect(() => inventory.transferHistory({})).toThrow(/linked original obligation/);
  expect(() => inventory.listOutboundTransfers()).toThrow(/linked original obligation/);
  repo.saveOutbound({ ...transfer, debtEntryId: "missing-original" });
  expect(() => inventory.listOutboundTransfers()).toThrow(/obligation not found/);
  repo.saveOutbound(transfer);
  const gift = inventory.createOutboundTransfer({ requestId: "history-debt-free-gift", fromType: "WAREHOUSE", fromId: "warehouse", counterpartyId: partyId, transferType: "GIFT", items: [{ itemId: "material", quantity: 1 }] });
  expect(inventory.transferHistory({}).items.find(row => row.id === gift.id)).toMatchObject({ paymentStatus: "N/A", totalAmountDzd: null, paidAmountDzd: null, remainingDebtDzd: null });
  finance.forProducer({ type: "INVENTORY_OUTBOUND", id: transfer.id }).voidEntry({ requestId: "void-linked-original", entryId: transfer.debtEntryId!, voidReason: "Cancelled obligation" });
  expect(() => inventory.listOutboundTransfers()).toThrow(/obligation not found/);
});
it.each(["plain", "keyed"] as const)("%s: rejects oversized inventory history, entries and assets before returning a prefix", kind => {
  const { inventory, repo, nativeDb: db } = setup(kind);
  const purchase = inventory.createInvoiceGroup({ requestId: "capped-stock", projectId: "project", entries: [{ kind: "ASSET", itemDefinitionId: "asset", assets: [{ assetName: "Synthetic asset", purchasePriceDzd: "1.00" }] }] });
  function extend(table: string, id: string, sequence?: string) {
    const columns = (db!.pragma(`table_info(${table})`) as { name: string }[]).map(row => row.name);
    db!.exec(`WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<100001) INSERT INTO ${table} (${columns.join(",")}) SELECT ${columns.map(column => column === "id" ? "'prefix-' || printf('%06d',seq.n)" : column === sequence ? "seq.n" : `p.${column}`).join(",")} FROM seq CROSS JOIN ${table} p WHERE p.id='${id}'`);
  }
  extend("inventory_movement", purchase.movements[0]!.id);
  expect(() => inventory.getProjectContribution("project")).toThrow(/read resource limit/);
  extend("inventory_asset_unit", purchase.entries[0]!.assets[0]!.id, "asset_order");
  repo.getAsset = () => { throw new Error("Partial asset prefix was hydrated"); };
  expect(() => repo.listAssets()).toThrow(/read resource limit/);
  extend("inventory_entry", purchase.entries[0]!.id, "entry_order");
  repo.getEntry = () => { throw new Error("Partial entry prefix was hydrated"); };
  expect(() => repo.listEntries(purchase.group.id)).toThrow(/read resource limit/);
}, 30000);
it.each(["memory", "plain", "keyed"] as const)("%s: reports material history wider than a single persisted amount", kind => {
  const { inventory } = setup(kind);
  for (const requestId of ["wide-report-first", "wide-report-second"]) inventory.createInvoiceGroup({ requestId, projectId: "project", entries: [{ kind: "CONSUMABLE", itemDefinitionId: "material", quantity: 1, priceSource: { mode: "agreed-total", total: "92233720368547758.07", quantity: "1" } }] });
  expect(inventory.getProjectContribution("project")).toMatchObject({ chargedMaterialsDzd: "184467440737095516.14", totalDzd: "184467440737095516.14" });
});
it("reports more than ten thousand material movements with one final rounding", () => {
  const { inventory, repo } = setup("memory");
  inventory.createInvoiceGroup({ requestId: "long-history-stock", warehouseId: "warehouse", entries: [{ kind: "CONSUMABLE", itemDefinitionId: "material", quantity: 10001, unitPriceDzd: "0.0050" }] });
  const purchase = repo.listMovements()[0]!;
  for (let index = 0; index < 10001; index++) repo.saveMovement({ ...purchase, id: `report-transfer-${index}`, movementType: "TRANSFER", quantity: 1, fromWarehouseId: "warehouse", toWarehouseId: null, toProjectId: "project" });
  expect(inventory.getProjectContribution("project")).toMatchObject({ chargedMaterialsDzd: "50.01", totalDzd: "50.01" });
});
it("rounds 301 accepted recursively split purchase sources once", () => {
  const { inventory, repo } = setup("memory");
  let state = 1;
  const denominators = [2n];
  let splits = 0;
  while (splits < 300) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    const index = state % denominators.length;
    const denominator = denominators[index]!;
    const product = denominator * (denominator + 1n);
    if (product > 9_000_000_000_000_000n) continue;
    denominators.splice(index, 1, denominator + 1n, product);
    splits++;
  }
  for (let start = 0; start < denominators.length; start += 32) {
    const batch = denominators.slice(start, start + 32);
    const purchase = inventory.createInvoiceGroup({
      requestId: `egyptian-purchase-${start}`, warehouseId: "warehouse",
      entries: batch.map(denominator => ({ kind: "CONSUMABLE" as const, itemDefinitionId: "material", quantity: Number(denominator), priceSource: { mode: "agreed-total" as const, total: "0.01", quantity: denominator.toString() } })),
    });
    for (const [index, entry] of purchase.entries.entries()) {
      const movement = purchase.movements.find(row => row.inventoryEntryId === entry.id)!;
      repo.saveMovement({ ...movement, id: `egyptian-transfer-${start + index}`, movementType: "TRANSFER", quantity: 1, fromWarehouseId: "warehouse", toWarehouseId: null, toProjectId: "project" });
    }
  }
  expect(denominators).toHaveLength(301);
  expect(inventory.getProjectContribution("project").chargedMaterialsDzd).toBe("0.01");
}, 60000);
it("fails closed on project contribution above the exact fallback work budget", () => {
  const { inventory, repo } = setup("memory");
  let index = 0;
  for (let start = 0; start < 400; start += 32) {
    const denominators = Array.from({ length: Math.min(32, 400 - start) }, (_, offset) => 1_000_000_000_000 + start + offset);
    const purchase = inventory.createInvoiceGroup({
      requestId: `over-budget-purchase-${start}`, warehouseId: "warehouse",
      entries: denominators.map(denominator => ({ kind: "CONSUMABLE" as const, itemDefinitionId: "material", quantity: denominator, priceSource: { mode: "agreed-total" as const, total: "0.01", quantity: String(denominator) } })),
    });
    for (const entry of purchase.entries) {
      const movement = purchase.movements.find(row => row.inventoryEntryId === entry.id)!;
      repo.saveMovement({ ...movement, id: `over-budget-in-${index}`, movementType: "TRANSFER", quantity: 1, fromWarehouseId: "warehouse", toWarehouseId: null, toProjectId: "project" });
      repo.saveMovement({ ...movement, id: `over-budget-out-${index}`, movementType: "TRANSFER", quantity: 1, fromWarehouseId: null, fromProjectId: "project", toWarehouseId: "warehouse", toProjectId: null });
      index++;
    }
  }
  inventory.createInvoiceGroup({ requestId: "over-budget-half-cent", projectId: "project", entries: [{ kind: "CONSUMABLE", itemDefinitionId: "material", quantity: 1, unitPriceDzd: "0.0050" }] });

  let thrown: unknown;
  try { inventory.getProjectContribution("project"); } catch (error) { thrown = error; }
  expect(thrown).toBeInstanceOf(ExactDebtError);
  expect(thrown).toMatchObject({ code: "BAD_REQUEST" });
  expect((thrown as Error).message).toBe("Exact inventory read resource limit exceeded");
});
it("rounds accepted wide-denominator purchases and transfers once", () => {
  const { inventory } = setup("memory");
  // Verified 16-digit primes; 6M remains below JavaScript's safe-integer limit.
  const multipliers = [
    1000000000100011, 1000000000100077, 1000000000100083, 1000000000100149,
    1000000000100209, 1000000000100219, 1000000000100221, 1000000000100273,
    1000000000100279, 1000000000100363, 1000000000100371, 1000000000100411,
    1000000000100473, 1000000000100527, 1000000000100557, 1000000000100579,
    1000000000100617, 1000000000100627,
  ];
  const warehousePurchase = inventory.createInvoiceGroup({
    requestId: "wide-lcm-warehouse", warehouseId: "warehouse",
    entries: multipliers.flatMap(multiplier => [
      { kind: "CONSUMABLE" as const, itemDefinitionId: "material", quantity: 2 * multiplier, priceSource: { mode: "agreed-total" as const, total: "0.01", quantity: String(2 * multiplier) } },
      { kind: "CONSUMABLE" as const, itemDefinitionId: "material", quantity: 3 * multiplier, priceSource: { mode: "agreed-total" as const, total: "0.01", quantity: String(3 * multiplier) } },
    ]),
  });
  for (const [index, entry] of warehousePurchase.entries.entries()) {
    inventory.transferConsumable({ requestId: `wide-lcm-in-${index}`, inventoryEntryId: entry.id, quantity: 1, fromWarehouseId: "warehouse", toProjectId: "project" });
  }
  const projectPurchase = inventory.createInvoiceGroup({
    requestId: "wide-lcm-project", projectId: "project",
    entries: [
      ...multipliers.map(multiplier => ({ kind: "CONSUMABLE" as const, itemDefinitionId: "material", quantity: 6 * multiplier, priceSource: { mode: "agreed-total" as const, total: "0.01", quantity: String(6 * multiplier) } })),
      { kind: "CONSUMABLE" as const, itemDefinitionId: "material", quantity: 1, unitPriceDzd: "0.0050" },
    ],
  });
  for (const [index, entry] of projectPurchase.entries.slice(0, multipliers.length).entries()) {
    inventory.transferConsumable({ requestId: `wide-lcm-out-${index}`, inventoryEntryId: entry.id, quantity: 5, fromProjectId: "project", toWarehouseId: "warehouse" });
  }
  expect(inventory.getProjectContribution("project").chargedMaterialsDzd).toBe("0.19");
});
it.each(["memory", "plain", "keyed"] as const)("%s: settles outbound-owned sale and return debt without generic bypass or duplicate payments", kind => {
  const { inventory, finance, ledger } = setup(kind);
  inventory.createInvoiceGroup({ requestId: "outbound-payment-stock", warehouseId: "warehouse", entries: [{ kind: "CONSUMABLE", itemDefinitionId: "material", quantity: 3, unitPriceDzd: "1.0000" }] });
  for (const transferType of ["SALE", "RETURN"] as const) {
    const transfer = inventory.createOutboundTransfer({ requestId: `outbound-${transferType}`, fromType: "WAREHOUSE", fromId: "warehouse", counterpartyId: partyId, transferType, debtAmountDzd: "100.00", firstPaymentAmountDzd: "20.00", items: [{ itemId: "material", quantity: 1 }] });
    expect(() => finance.recordPayment({ requestId: `generic-${transferType}`, debtEntryId: transfer.debtEntryId!, amountDzd: "80.00" })).toThrow(/producer/);
    const command = { requestId: `settle-${transferType}`, transferId: transfer.id, amountDzd: "80.00", actorUserId: "owner" };
    const save = ledger.saveAggregateCommand.bind(ledger);
    ledger.saveAggregateCommand = () => { throw new Error("Injected outbound payment receipt failure"); };
    expect(() => inventory.recordOutboundPayment(command)).toThrow(/receipt failure/);
    expect(finance.remaining(transfer.debtEntryId!)).toBe("80.00");
    ledger.saveAggregateCommand = save;
    const settled = inventory.recordOutboundPayment(command);
    expect(settled.remainingDebtDzd).toBe("0.00");
    expect(settled.initialPaymentEntryId).toBe(transfer.initialPaymentEntryId);
    expect(inventory.recordOutboundPayment(command)).toEqual(settled);
    expect(() => inventory.recordOutboundPayment({ ...command, actorUserId: "other" })).toThrow(/replay conflict/);
    expect(() => inventory.recordOutboundPayment({ ...command, requestId: `overpay-${transferType}`, amountDzd: "0.01" })).toThrow(/exceeds/);
    const payments = finance.listEntries(transfer.associatedDebtAccountId!).filter(row => row.targetEntryId === transfer.debtEntryId);
    expect(payments.map(row => row.signedAmountDzd).sort()).toEqual(["-20.00", "-80.00"]);
  }
  const gift = inventory.createOutboundTransfer({ requestId: "outbound-gift", fromType: "WAREHOUSE", fromId: "warehouse", counterpartyId: partyId, transferType: "GIFT", items: [{ itemId: "material", quantity: 1 }] });
  expect(() => inventory.recordOutboundPayment({ requestId: "pay-gift", transferId: gift.id, amountDzd: "1.00" })).toThrow(/obligation/);
  expect(() => inventory.recordOutboundPayment({ requestId: "pay-missing", transferId: "missing", amountDzd: "1.00" })).toThrow(/not found/);
});
it.each(["plain", "keyed"] as const)("%s: reserves stock before receipt reads and rejects stale competing picks after commit", kind => {
  const { inventory, openPeer, repo } = setup(kind);
  const purchase = inventory.createInvoiceGroup({ requestId: "competing-stock", warehouseId: "warehouse", entries: [{ kind: "CONSUMABLE", itemDefinitionId: "material", quantity: 1, unitPriceDzd: "1.0000" }] });
  const peer = openPeer!();
  const pick = { requestId: "first-pick", fromType: "WAREHOUSE" as const, fromId: "warehouse", counterpartyId: partyId, transferType: "SALE" as const, debtAmountDzd: "1.00", items: [{ itemId: "material", optionId: purchase.consumableBalances[0]!.id, quantity: 1 }] };
  const save = repo.saveOutbound.bind(repo);
  let contended = false;
  repo.saveOutbound = transfer => {
    if (!contended) {
      contended = true;
      expect(() => peer.createOutboundTransfer({ ...pick, requestId: "second-pick" })).toThrow(/locked|busy/i);
    }
    save(transfer);
  };
  inventory.createOutboundTransfer(pick);
  expect(contended).toBe(true);
  expect(() => peer.createOutboundTransfer({ ...pick, requestId: "second-pick" })).toThrow(/stock|available/i);
  expect(repo.listOutbounds()).toHaveLength(1);
  expect(repo.listBalances()).toEqual([]);
});
it.each(["memory", "plain", "keyed"] as const)("%s: receives source-price stock and a targeted partial purchase obligation in one aggregate", kind => {
  const { inventory, finance, repo } = setup(kind);
  const input = { requestId: "purchase", warehouseId: "warehouse", createDebt: true, externalCounterpartyId: partyId, paymentInputType: "AMOUNT" as const, paidAmountDzd: "0.25", entries: [
    { kind: "CONSUMABLE" as const, itemDefinitionId: "material", quantity: 0.25, unitPriceDzd: "1.5000" },
    { kind: "CONSUMABLE" as const, itemDefinitionId: "material", quantity: 0.25, unitPriceDzd: "1.5000" },
  ] };
  const result = inventory.createInvoiceGroup(input);
  expect(result.group).toMatchObject({ grossTotalDzd: "0.75", paidAmountDzd: "0.25", remainingDebtDzd: "0.50", currency: "DZD" });
  expect(result.entries.map(row => row.priceSource)).toEqual([{ mode: "unit-price", price: "1.5000", quantity: "0.25" }, { mode: "unit-price", price: "1.5000", quantity: "0.25" }]);
  expect(result.consumableBalances.map(row => row.quantity)).toEqual([0.25, 0.25]);
  expect(finance.remaining(result.group.debtEntryId!)).toBe("0.50");
  expect(inventory.createInvoiceGroup(input)).toEqual(result);
  expect(repo.listGroups()).toHaveLength(1);
});
it.each(["memory", "plain", "keyed"] as const)("%s: transfers independent six-place quantities without changing their purchase source or creating money", kind => {
  const { inventory, repo, finance } = setup(kind);
  const purchase = inventory.createInvoiceGroup({ requestId: "stock", warehouseId: "warehouse", entries: [{ kind: "CONSUMABLE", itemDefinitionId: "material", quantity: 0.000003, unitPriceDzd: "123.4567" }] });
  const entry = purchase.entries[0]!;
  const input = { requestId: "move", inventoryEntryId: entry.id, quantity: 0.000001, fromWarehouseId: "warehouse", toProjectId: "project" };
  inventory.transferConsumable(input);
  expect(inventory.getLocationContents({ warehouseId: "warehouse" }).consumables[0]?.quantity).toBe(0.000002);
  expect(inventory.getLocationContents({ projectId: "project" }).consumables[0]?.quantity).toBe(0.000001);
  expect(repo.getEntry(entry.id)?.priceSource).toEqual({ mode: "unit-price", price: "123.4567", quantity: "0.000003" });
  expect(finance.listAccounts()).toEqual([]);
  inventory.transferConsumable(input);
  expect(repo.listMovements()).toHaveLength(2);
  expect(() => inventory.transferConsumable({ ...input, requestId: "below-quantum", quantity: 0.0000004 })).toThrow(/quantity|six decimal/i);
});
it.each(["memory", "plain", "keyed"] as const)("%s: consumes selected stock once with an owned receivable and rolls back repeated-pick shortages", kind => {
  const { inventory, finance, repo } = setup(kind);
  const purchase = inventory.createInvoiceGroup({ requestId: "stock", warehouseId: "warehouse", entries: [
    { kind: "CONSUMABLE", itemDefinitionId: "material", quantity: 0.3, unitPriceDzd: "1.0000" },
    { kind: "CONSUMABLE", itemDefinitionId: "material", quantity: 0.2, unitPriceDzd: "1.0000" },
  ] });
  const optionId = purchase.consumableBalances.find(row => row.quantity === 0.3)!.id;
  const input = { requestId: "outbound", fromType: "WAREHOUSE" as const, fromId: "warehouse", counterpartyId: partyId, transferType: "SALE" as const,
    debtAmountDzd: "0.30", firstPaymentAmountDzd: "0.10", items: [{ itemId: "material", optionId, quantity: 0.1, unitPriceDzd: "3.0000" }] };
  const transfer = inventory.createOutboundTransfer(input);
  expect(transfer).toMatchObject({ currency: "DZD", transferType: "SALE" });
  expect(finance.getAccount(transfer.associatedDebtAccountId!).direction).toBe("RECEIVABLE");
  expect(finance.remaining(transfer.debtEntryId!)).toBe("0.20");
  expect(finance.listEntries(transfer.associatedDebtAccountId!).map(row => [row.producerType, row.producerId, row.targetEntryId])).toEqual([
    ["INVENTORY_OUTBOUND", transfer.id, null], ["INVENTORY_OUTBOUND", transfer.id, transfer.debtEntryId],
  ]);
  expect(repo.listBalances().find(row => row.id === optionId)?.quantity).toBe(0.2);
  expect(inventory.createOutboundTransfer(input)).toEqual(transfer);
  expect(repo.listOutbounds()).toHaveLength(1);
  const before = { balances: repo.listBalances(), movements: repo.listMovements(), accounts: finance.listAccounts() };
  expect(() => inventory.createOutboundTransfer({ ...input, requestId: "overpick", debtAmountDzd: "0.50", items: [
    { itemId: "material", optionId, quantity: 0.15 }, { itemId: "material", optionId, quantity: 0.1 },
  ] })).toThrow(/stock|available|quantity/i);
  expect(repo.listBalances()).toEqual(before.balances);
  expect(repo.listMovements()).toEqual(before.movements);
  expect(finance.listAccounts()).toEqual(before.accounts);
  expect(repo.listOutbounds()).toHaveLength(1);
  expect(() => inventory.createOutboundTransfer({ ...input, firstPaymentAmountDzd: "0.11" })).toThrow(/conflict/i);
});
it.each(["memory", "plain", "keyed"] as const)("%s: keeps returns payable and gifts free of debt without consuming rejected stock", kind => {
  const { inventory, finance, repo } = setup(kind);
  const purchase = inventory.createInvoiceGroup({ requestId: "return-stock", warehouseId: "warehouse", entries: [{ kind: "CONSUMABLE", itemDefinitionId: "material", quantity: 3, unitPriceDzd: "10.0000" }] });
  const optionId = purchase.consumableBalances[0]!.id;
  const input = { requestId: "return", fromType: "WAREHOUSE" as const, fromId: "warehouse", counterpartyId: partyId, transferType: "RETURN" as const, debtAmountDzd: "10.00", firstPaymentAmountDzd: "2.00", items: [{ itemId: "material", optionId, quantity: 1 }] };
  const returned = inventory.createOutboundTransfer(input);
  expect(finance.getAccount(returned.associatedDebtAccountId!).direction).toBe("PAYABLE");
  expect(finance.remaining(returned.debtEntryId!)).toBe("8.00");
  expect(returned.items[0]).toMatchObject({ unitPriceDzd: null, priceSource: null });
  const balances = repo.listBalances();
  const accounts = finance.listAccounts();
  expect(() => inventory.createOutboundTransfer({ ...input, requestId: "gift-with-debt", transferType: "GIFT" })).toThrow(/gift|debt/i);
  expect(repo.listBalances()).toEqual(balances);
  expect(finance.listAccounts()).toEqual(accounts);
  const gift = inventory.createOutboundTransfer({ ...input, requestId: "gift", transferType: "GIFT", debtAmountDzd: undefined, firstPaymentAmountDzd: undefined });
  expect(gift).toMatchObject({ associatedDebtAccountId: null, debtEntryId: null, initialPaymentEntryId: null });
});
it.each(["memory", "plain", "keyed"] as const)("%s: rolls back outbound stock and money when its aggregate receipt cannot be saved", kind => {
  const { inventory, finance, repo, ledger } = setup(kind);
  const purchase = inventory.createInvoiceGroup({ requestId: "outbound-stock", warehouseId: "warehouse", entries: [{ kind: "CONSUMABLE", itemDefinitionId: "material", quantity: 1, unitPriceDzd: "1.0000" }] });
  const input = { requestId: "outbound-journal", fromType: "WAREHOUSE" as const, fromId: "warehouse", counterpartyId: partyId, transferType: "SALE" as const, debtAmountDzd: "0.30", firstPaymentAmountDzd: "0.10", items: [{ itemId: "material", optionId: purchase.consumableBalances[0]!.id, quantity: 1 }] };
  const before = { balances: repo.listBalances(), movements: repo.listMovements() };
  const save = ledger.saveAggregateCommand.bind(ledger);
  ledger.saveAggregateCommand = () => { throw new Error("Injected outbound receipt failure"); };
  expect(() => inventory.createOutboundTransfer(input)).toThrow(/receipt failure/);
  expect(repo.listBalances()).toEqual(before.balances);
  expect(repo.listMovements()).toEqual(before.movements);
  expect(repo.listOutbounds()).toEqual([]);
  expect(finance.listAccounts()).toEqual([]);
  ledger.saveAggregateCommand = save;
  const result = inventory.createOutboundTransfer(input);
  expect(inventory.createOutboundTransfer(input)).toEqual(result);
  expect(finance.remaining(result.debtEntryId!)).toBe("0.20");
  expect(repo.listOutbounds()).toHaveLength(1);
});
it.each(["memory", "plain", "keyed"] as const)("%s: rolls back purchase stock, placement charges and debt on whole-command receipt failure", kind => {
  const { inventory, repo, ledger, finance } = setup(kind);
  const input = { requestId: "purchase-failure", projectId: "project", createDebt: true, externalCounterpartyId: partyId, paymentInputType: "AMOUNT" as const, paidAmountDzd: "0.10", entries: [
    { kind: "ASSET" as const, itemDefinitionId: "asset", assets: [{ assetName: "Synthetic unit", purchasePriceDzd: "0.30" }] },
  ] };
  const save = ledger.saveAggregateCommand.bind(ledger);
  ledger.saveAggregateCommand = () => { throw new Error("Injected final journal failure"); };
  expect(() => inventory.createInvoiceGroup(input)).toThrow(/journal failure/);
  expect([repo.listGroups(), repo.listEntries(), repo.listAssets(), repo.listCharges(), repo.listMovements(), finance.listAccounts()]).toEqual([[], [], [], [], [], []]);
  ledger.saveAggregateCommand = save;
  const result = inventory.createInvoiceGroup(input);
  expect(finance.remaining(result.group.debtEntryId!)).toBe("0.20");
  expect(inventory.getProjectCharges("project").totalDzd).toBe("0.30");
  expect(inventory.createInvoiceGroup(input)).toEqual(result);
  expect(repo.listCharges()).toHaveLength(1);
  expect(() => inventory.createInvoiceGroup({ ...input, actorUserId: "different-actor" })).toThrow(/conflict/i);
});
it.each(["memory", "plain", "keyed"] as const)("%s: keeps equipment purchase out of project cost and counts only its placement charge plus net material", kind => {
  const { inventory } = setup(kind);
  const purchase = inventory.createInvoiceGroup({ requestId: "mixed-cost", projectId: "project", entries: [
    { kind: "CONSUMABLE", itemDefinitionId: "material", quantity: 300, priceSource: { mode: "agreed-total", total: "10000.00", quantity: "300" } },
    { kind: "ASSET", itemDefinitionId: "asset", assets: [{ assetName: "Synthetic unit", purchasePriceDzd: "10.00" }] },
  ] });
  const contribution = inventory.getProjectContribution("project");
  expect(contribution).toMatchObject({ chargedMaterialsDzd: "10000.00", equipmentChargesDzd: "10.00", totalDzd: "10010.00", parkedAssetValueDzd: "10.00" });
  inventory.transferConsumable({ requestId: "return-material", inventoryEntryId: purchase.entries.find(row => row.itemType === "CONSUMABLE")!.id, quantity: 100, fromProjectId: "project", toWarehouseId: "warehouse" });
  expect(inventory.getProjectContribution("project")).toMatchObject({ chargedMaterialsDzd: "6666.67", totalDzd: "6676.67" });
});
it.each(["memory", "plain", "keyed"] as const)("%s: charges each asset placement once and retains exact correction/void history", kind => {
  const { inventory, repo } = setup(kind);
  const purchase = inventory.createInvoiceGroup({ requestId: "assets", projectId: "project", entries: [{ kind: "ASSET", itemDefinitionId: "asset", assets: [
    { assetName: "First unit", purchasePriceDzd: "0.10" }, { assetName: "Second unit", purchasePriceDzd: "0.20" },
  ] }] });
  expect(purchase.group.grossTotalDzd).toBe("0.30");
  expect(inventory.getProjectCharges("project").totalDzd).toBe("0.30");
  const asset = purchase.entries[0]!.assets[0]!;
  const firstCharge = repo.listCharges().find(row => row.assetUnitId === asset.id)!;
  inventory.updateAssetCharge({ requestId: "correct", chargeId: firstCharge.id, amountDzd: "0.15", reason: "Approved correction", actorUserId: "operator" });
  inventory.transferAsset({ requestId: "warehouse", assetUnitId: asset.id, toWarehouseId: "warehouse" });
  inventory.transferAsset({ requestId: "project-again", assetUnitId: asset.id, toProjectId: "project" });
  expect(inventory.getAssetChargeDefault(asset.id)).toMatchObject({ amountDzd: "0.15", source: "LAST_CHARGE", purchasePriceDzd: "0.10" });
  expect(inventory.getProjectCharges("project").totalDzd).toBe("0.50");
  inventory.voidAssetCharge({ requestId: "void", chargeId: firstCharge.id, reason: "Wrong placement" });
  expect(inventory.getProjectCharges("project").totalDzd).toBe("0.35");
  expect(repo.getCharge(firstCharge.id)?.revisions.map(row => [row.previousAmountDzd, row.newAmountDzd])).toEqual([["0.10", "0.15"], ["0.15", null]]);
  expect(repo.listMovements()).toHaveLength(4);
});
it.each(["memory", "plain", "keyed"] as const)("%s: preserves numeric percentage semantics independently of quantity scale", kind => {
  const { inventory } = setup(kind);
  const result = inventory.createInvoiceGroup({ requestId: "tiny-percent", warehouseId: "warehouse", createDebt: true, externalCounterpartyId: partyId, paymentInputType: "PERCENT", paidPercent: 1e-19,
    entries: [{ kind: "CONSUMABLE", itemDefinitionId: "material", quantity: 1, unitPriceDzd: "1.0000" }] });
  expect(result.group).toMatchObject({ grossTotalDzd: "1.00", paidAmountDzd: "0.00", remainingDebtDzd: "1.00" });
});
it.each(["memory", "plain", "keyed"] as const)("%s: keeps unsafe-number money2, price4 and charge revisions exact through persisted readback", kind => {
  const { inventory, repo, finance } = setup(kind);
  const purchase = inventory.createInvoiceGroup({ requestId: "large-purchase", projectId: "project", createDebt: true, externalCounterpartyId: partyId, paymentInputType: "AMOUNT", paidAmountDzd: "0.30", entries: [
    { kind: "CONSUMABLE", itemDefinitionId: "material", quantity: 1, unitPriceDzd: "900719925474.0993" },
    { kind: "ASSET", itemDefinitionId: "asset", assets: [{ assetName: "Exact large equipment", purchasePriceDzd: "90071992547409.93" }] },
  ] });
  const read = inventory.getInvoiceGroup(purchase.group.id);
  expect(read.group).toMatchObject({ grossTotalDzd: "90972712472884.03", paidAmountDzd: "0.30", remainingDebtDzd: "90972712472883.73" });
  expect(read.entries[0]).toMatchObject({ unitPriceDzd: "900719925474.0993" });
  expect(read.entries[1]!.assets[0]!.purchasePriceDzd).toBe("90071992547409.93");
  expect(finance.remaining(read.group.debtEntryId!)).toBe("90972712472883.73");
  const charge = repo.listCharges()[0]!;
  inventory.updateAssetCharge({ requestId: "large-correction", chargeId: charge.id, amountDzd: "90071992547409.92" });
  expect(repo.getCharge(charge.id)?.revisions[0]).toMatchObject({ previousAmountDzd: "90071992547409.93", newAmountDzd: "90071992547409.92" });
  expect(() => JSON.stringify(inventory.getProjectContribution("project"))).not.toThrow();
});
it.each(["memory", "plain", "keyed"] as const)("%s: cannot reintroduce an externally transferred asset through an internal placement", kind => {
  const { inventory, repo } = setup(kind);
  const purchase = inventory.createInvoiceGroup({ requestId: "asset-outbound-stock", warehouseId: "warehouse", entries: [{ kind: "ASSET", itemDefinitionId: "asset", assets: [{ assetName: "Transferred equipment", purchasePriceDzd: "10.00" }] }] });
  const asset = purchase.entries[0]!.assets[0]!;
  inventory.createOutboundTransfer({ requestId: "asset-outbound", fromType: "WAREHOUSE", fromId: "warehouse", counterpartyId: partyId, transferType: "GIFT", items: [{ itemId: "asset", optionId: asset.id, quantity: 1 }] });
  const movements = repo.listMovements();
  expect(() => inventory.transferAsset({ requestId: "resurrect-asset", assetUnitId: asset.id, toProjectId: "project" })).toThrow(/source|available|external/i);
  expect(repo.getAsset(asset.id)).toMatchObject({ currentWarehouseId: null, currentProjectId: null });
  expect(repo.listMovements()).toEqual(movements);
  expect(repo.listCharges()).toEqual([]);
});
it.each(["memory", "plain", "keyed"] as const)("%s: retains an agreed 10000 total over 300 units without replacing it with a rounded rate", kind => {
  const { inventory } = setup(kind);
  const result = inventory.createInvoiceGroup({ requestId: "agreed", warehouseId: "warehouse", entries: [
    { kind: "CONSUMABLE", itemDefinitionId: "material", quantity: 300, priceSource: { mode: "agreed-total", total: "10000.00", quantity: "300" } },
  ] });
  expect(result.group.grossTotalDzd).toBe("10000.00");
  expect(result.entries[0]).toMatchObject({ unitPriceDzd: null, priceSource: { mode: "agreed-total", total: "10000.00", quantity: "300" } });
});

it.each(["memory", "plain", "keyed"] as const)("%s: reads only the requested asset charge chain including voids and ordered audit revisions", kind => {
  const { inventory, repo } = setup(kind);
  const purchase = inventory.createInvoiceGroup({ requestId: "history-assets", projectId: "project", entries: [{ kind: "ASSET", itemDefinitionId: "asset", assets: [
    { assetName: "History unit", purchasePriceDzd: "90071992547409.93" }, { assetName: "Other unit", purchasePriceDzd: "0.01" },
  ] }] });
  const asset = purchase.entries[0]!.assets[0]!;
  const first = repo.listCharges().find(row => row.assetUnitId === asset.id)!;
  inventory.updateAssetCharge({ requestId: "history-correct", chargeId: first.id, amountDzd: "90071992547409.92", reason: "Correction", actorUserId: "actor", actorLabel: "Operator", transactionId: "history-transaction" });
  inventory.transferAsset({ requestId: "history-away", assetUnitId: asset.id, toWarehouseId: "warehouse" });
  inventory.transferAsset({ requestId: "history-back", assetUnitId: asset.id, toProjectId: "project-two" });
  inventory.voidAssetCharge({ requestId: "history-void", chargeId: first.id, reason: "Duplicate placement", actorUserId: "actor" });
  const before = JSON.stringify(repo.listCharges());
  const broad = vi.spyOn(repo, "listCharges").mockImplementation(() => { throw new Error("Broad charge read forbidden"); });
  const result = inventory.getAssetChargeHistory(asset.id);
  expect(result.assetUnitId).toBe(asset.id);
  expect(result.items.map(row => row.projectId)).toEqual(["project-two", "project"]);
  expect(result.items.map(row => [row.assetUnitId, row.placementSequence, row.status, row.amountDzd])).toEqual([
    [asset.id, 2, "LIVE", "90071992547409.92"], [asset.id, 1, "VOID", "90071992547409.92"],
  ]);
  expect(result.items[1]!.revisions.map(row => [row.revisionSequence, row.previousAmountDzd, row.newAmountDzd, row.reason, row.actorUserId])).toEqual([
    [1, "90071992547409.93", "90071992547409.92", "Correction", "actor"], [2, "90071992547409.92", null, "Duplicate placement", "actor"],
  ]);
  expect(result.items[1]!.revisions[0]).toMatchObject({ actorLabel: "Operator", createdAt: date, transactionId: "history-transaction" });
  expect(() => inventory.getAssetChargeHistory("missing")).toThrow("Asset not found");
  broad.mockRestore();
  expect(JSON.stringify(repo.listCharges())).toBe(before);
});

it.each(["plain", "keyed"] as const)("%s: pages native candidates before display hydration with full wide summary and stable tied ordering", kind => {
  const { inventory, repo, finance, ledger, nativeDb } = setup(kind);
  // Seed the rows this read-path test needs without spending its 30-second budget on 120 purchase-service commits.
  nativeDb!.transaction(() => {
    for (let index = 0; index < 120; index++) {
      const groupId = randomUUID();
      const entryId = randomUUID();
      const total = "92233720368547758.07";
      repo.saveGroup({ id: groupId, invoiceNumber: `IN-${index}`, supplierName: null, invoiceDate: date, warehouseId: "warehouse", projectId: null,
        externalCounterpartyId: null, debtAccountId: null, debtEntryId: null, currency: "DZD", grossTotalDzd: total, paidAmountDzd: total,
        remainingDebtDzd: "0.00", note: "Paging purchase", createdAt: date, updatedAt: date });
      repo.saveEntry({ id: entryId, invoiceGroupId: groupId, itemDefinitionId: "material", warehouseId: "warehouse", projectId: null,
        itemType: "CONSUMABLE", itemName: "Synthetic material", unit: "m", quantity: 2, unitPriceDzd: null,
        priceSource: { mode: "agreed-total", total, quantity: "2" }, note: null, createdAt: date, updatedAt: date });
      repo.saveBalance({ id: randomUUID(), inventoryEntryId: entryId, itemDefinitionId: "material", itemName: "Synthetic material",
        warehouseId: "warehouse", projectId: null, quantity: 2, locationLabel: "Synthetic warehouse", createdAt: date, updatedAt: date });
    }
  })();
  for (let index = 0; index < 12; index++) inventory.createOutboundTransfer({ requestId: `paged-sale-${index}`, fromType: "WAREHOUSE", fromId: "warehouse", counterpartyId: partyId, transferType: "SALE", debtAmountDzd: "1.01", firstPaymentAmountDzd: "0.01", notes: "Paging sale", items: [{ itemId: "material", quantity: 1 }] });
  const group = vi.spyOn(repo, "getGroup");
  const outbound = vi.spyOn(repo, "getOutbound");
  const detail = vi.spyOn(finance, "detail");
  const original = vi.spyOn(ledger, "getEntry");
  vi.spyOn(repo, "listGroups").mockImplementation(() => { throw new Error("Broad display read"); });
  vi.spyOn(repo, "listOutbounds").mockImplementation(() => { throw new Error("Broad display read"); });
  vi.spyOn(repo, "listMovements").mockImplementation(() => { throw new Error("Broad display read"); });
  const mutations = nativeDb!.prepare("SELECT total_changes() AS count").get();
  const queries = vi.spyOn(nativeDb!, "prepare");
  const page = inventory.transferHistory({ limit: 5 });
  expect(nativeDb!.prepare("SELECT total_changes() AS count").get()).toEqual(mutations);
  const sql = queries.mock.calls.map(call => call[0]);
  expect(sql.some(query => query.includes("json_group_array"))).toBe(true);
  expect(sql.filter(query => query.startsWith('SELECT "id" AS "id",') && (query.includes('FROM "inventory_invoice_group" WHERE id=?') || query.includes('FROM "inventory_outbound_transfer" WHERE id=?')))).toHaveLength(5);
  expect(page.summary).toEqual({ total: 132, sales: 12, internal: 0, totalAmountDzd: "11068046444225730980.52" });
  expect(group.mock.calls.length + outbound.mock.calls.length).toBe(5);
  expect(detail.mock.calls.length).toBeLessThanOrEqual(1);
  expect(original.mock.calls.length).toBeGreaterThanOrEqual(12);
  const ids: string[] = [];
  for (let offset = 0; offset < page.total; offset += 5) {
    const next = inventory.transferHistory({ offset, limit: 5 });
    expect(next.summary).toEqual(page.summary);
    ids.push(...next.items.map(row => row.id));
  }
  expect(new Set(ids).size).toBe(132);
  expect(ids).toEqual([...ids].sort((a, b) => b.localeCompare(a)));
  const purchase = inventory.transferHistory({ search: "Paging purchase", limit: 1 });
  expect(purchase.items[0]).toMatchObject({ paymentStatus: "PAID", totalAmountDzd: "92233720368547758.07", paidAmountDzd: "92233720368547758.07", remainingDebtDzd: "0.00" });
  const filtered = inventory.transferHistory({ search: "Paging sale", limit: 1 });
  expect(filtered).toMatchObject({ total: 12, summary: { total: 12, sales: 12, totalAmountDzd: "12.12" } });
  expect(filtered.items[0]).toMatchObject({ paidAmountDzd: "0.01", remainingDebtDzd: "1.00" });
  expect(inventory.transferHistory({ search: "Synthetic material", limit: 1 }).total).toBe(132);
  expect(inventory.transferHistory({ search: ids[0], limit: 1 }).total).toBe(1);
  expect(inventory.transferHistory({ search: "Synthetic warehouse", limit: 1 }).total).toBe(132);
  expect(inventory.transferHistory({ search: "party", limit: 1 }).total).toBe(12);
  expect(inventory.transferHistory({ transferType: "SALE", limit: 1 }).total).toBe(12);
  expect(inventory.transferHistory({ warehouseId: "warehouse", dateFrom: "2026-11-10", dateTo: "2026-11-10", limit: 1 }).total).toBe(132);
  expect(inventory.transferHistory({ projectId: "warehouse", limit: 1 }).total).toBe(0);
  const broken = repo.getOutbound(filtered.items[0]!.id)!;
  repo.saveOutbound({ ...broken, associatedDebtAccountId: null });
  expect(() => inventory.transferHistory({ search: "Paging purchase", limit: 1 })).toThrow("linked debt account");
  repo.saveOutbound(broken);
  finance.forProducer({ type: "INVENTORY_OUTBOUND", id: broken.id }).voidEntry({ requestId: "paged-void", entryId: broken.debtEntryId!, voidReason: "Invalid source" });
  expect(() => inventory.transferHistory({ search: "Paging purchase", limit: 1 })).toThrow("Live outbound obligation not found");
  // Corrupt only this disposable fixture to model a missing historical original.
  nativeDb!.pragma("foreign_keys=OFF");
  try { nativeDb!.prepare("DELETE FROM debt_entry WHERE id=?").run(broken.debtEntryId); }
  finally { nativeDb!.pragma("foreign_keys=ON"); }
  expect(() => inventory.transferHistory({ search: "Paging purchase", limit: 1 })).toThrow("Live outbound obligation not found");
}, 30000);

it.each(["plain", "keyed"] as const)("%s: native candidate filters keep inclusive Algeria days and typed overlapping location IDs", kind => {
  const { inventory, repo, nativeDb } = setup(kind);
  nativeDb!.exec("INSERT INTO warehouse VALUES ('overlap','Warehouse overlap'); INSERT INTO project VALUES ('overlap','Project overlap')");
  const base = { movementType: "TRANSFER" as const, itemType: "CONSUMABLE" as const, inventoryEntryId: null, assetUnitId: null, quantity: 1, fromWarehouseId: "overlap", fromProjectId: null, toWarehouseId: null, toProjectId: null, note: "Boundary", createdAt: date };
  repo.saveMovement({ ...base, id: "start", occurredAt: "2026-10-14T23:00:00.000Z", fromWarehouseId: null, fromProjectId: "overlap" });
  repo.saveMovement({ ...base, id: "end", occurredAt: "2026-10-15T22:59:59.999Z" });
  repo.saveMovement({ ...base, id: "next", occurredAt: "2026-10-15T23:00:00.000Z" });
  const filters = { dateFrom: "2026-10-15", dateTo: "2026-10-15", limit: 1 };
  expect(inventory.transferHistory(filters)).toMatchObject({ total: 2, items: [{ id: "end" }], summary: { internal: 2, totalAmountDzd: "0.00" } });
  expect(inventory.transferHistory({ ...filters, offset: 1 }).items.map(row => row.id)).toEqual(["start"]);
  expect(inventory.transferHistory({ ...filters, warehouseId: "overlap" }).items.map(row => row.id)).toEqual(["end"]);
  expect(inventory.transferHistory({ ...filters, projectId: "overlap" }).items.map(row => row.id)).toEqual(["start"]);
});
