import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";

import { MAX_MONEY_DZD, Money, UnitPrice } from "@tuari/contracts";

import { ensureDatabaseSchema } from "../../infrastructure/database/schema";
import { BetterSqlite3Executor } from "../../infrastructure/database/sqlite-executor";
import { createInventoryRepository } from "./adapters/sqlite-inventory.repository";
import { InventoryService } from "./inventory.service";
import { InventoryError } from "./inventory.errors";
import { InventoryAttachmentStorage } from "./inventory.storage";
import { SqliteCompanyRepository } from "../company/company.repository";
import { CompanyService } from "../company/company.service";
import type { MutationAuditContext } from "../company/company.types";

const AUDIT: MutationAuditContext = { actorUserId: "user-1", actorLabel: "test", transactionId: "tx-1" };

async function createEnv() {
  const db = new Database(":memory:");
  db.pragma("journal_mode = MEMORY");
  db.pragma("foreign_keys = ON");
  await ensureDatabaseSchema(new BetterSqlite3Executor(db));
  const companyRepo = new SqliteCompanyRepository(db);
  const company = new CompanyService(companyRepo);
  const inventoryRepo = createInventoryRepository(db);
  const attachDir = mkdtempSync(join(tmpdir(), "debt-sign-"));
  const service = new InventoryService(inventoryRepo, new InventoryAttachmentStorage(attachDir), company);
  return {
    db,
    company,
    companyRepo,
    inventoryRepo,
    service,
    teardown: () => {
      db.close();
      rmSync(attachDir, { recursive: true, force: true });
    },
  };
}

/**
 * Debt signs on the two inventory writers (D4 purchase, D8 outbound sale).
 *
 * Both run over the production schema + migrations so the OUTBOUND_SALE
 * movement constraint and the `(worker_id, direction)` index are the real
 * ones.
 */
describe("Inventory debt signs (D4/D8)", () => {
  let env: Awaited<ReturnType<typeof createEnv>>;

  beforeEach(async () => {
    env = await createEnv();
  });
  afterEach(() => env.teardown());

  function setupPurchaseBase() {
    const supplier = env.company.createExternalCounterparty({ fullName: "مورد", phoneNumber: "0218000001" }, AUDIT).item;
    const warehouse = env.company.createWarehouse({ name: "المستودع", status: "ACTIVE" }, AUDIT).item;
    const item = env.service.createItemDefinition({ name: "إسمنت", itemType: "CONSUMABLE", unit: "kg" }, AUDIT).item;
    return { supplier, warehouse, item };
  }

  describe("D4 — a purchase debt keeps currentBalance === remainingDebtDzd", () => {
    it.each([
      { gross: 1000, percent: 40, paid: 400, remaining: 600 },
      { gross: 0.05, percent: 50, paid: 0.03, remaining: 0.02 },
      { gross: 100.01, percent: 33.33, paid: 33.33, remaining: 66.68 },
      { gross: 10, percent: 0, paid: 0, remaining: 10 },
      { gross: 10, percent: 100, paid: 10, remaining: 0 },
    ])("keeps percentage purchase money and payable debt exact for $gross at $percent percent", ({ gross, percent, paid, remaining }) => {
      const { supplier, warehouse, item } = setupPurchaseBase();
      const created = env.service.createInvoiceGroup({
        supplierName: "مورد",
        warehouseId: warehouse.id,
        externalCounterpartyId: supplier.id,
        createDebt: true,
        paymentInputType: "PERCENT",
        paidPercent: percent,
        entries: [{ kind: "CONSUMABLE", itemDefinitionId: item.id, warehouseId: warehouse.id, quantity: 1, unitPriceDzd: gross, totalPriceDzd: gross }],
      }, AUDIT).item.group;

      expect(created).toMatchObject({ grossTotalDzd: gross, paidAmountDzd: paid, remainingDebtDzd: remaining });
      expect(env.inventoryRepo.getInvoiceGroupById(created.id)).toMatchObject({ paidAmountDzd: paid, remainingDebtDzd: remaining });
      expect(env.company.getDebtAccount(created.debtAccountId!).item).toMatchObject({ direction: "PAYABLE", currentBalance: remaining, status: remaining === 0 ? "SETTLED" : "OPEN" });
      const fresh = new CompanyService(new SqliteCompanyRepository(env.db));
      expect(fresh.getDebtAccount(created.debtAccountId!).item).toMatchObject({ currentBalance: remaining, status: remaining === 0 ? "SETTLED" : "OPEN" });
      const entries = fresh.listDebtEntries({ debtAccountId: created.debtAccountId! }).items;
      const rawAudit = env.db.prepare('SELECT actor_user_id, actor_label, transaction_id FROM debt_entry WHERE debt_account_id = ?').all(created.debtAccountId);
      expect(rawAudit).toHaveLength(paid > 0 ? 2 : 1);
      for (const row of rawAudit) expect(row).toEqual({ actor_user_id: AUDIT.actorUserId, actor_label: AUDIT.actorLabel, transaction_id: AUDIT.transactionId });
      expect(entries).toHaveLength(paid > 0 ? 2 : 1);
      expect(entries).toEqual(expect.arrayContaining([
        expect.objectContaining({ entryType: "OPENING", signedAmountDzd: gross, balanceAfterDzd: gross, reasonCategory: "INVOICE_DRIVEN", actorLabel: AUDIT.actorLabel }),
        ...(paid > 0 ? [expect.objectContaining({ entryType: "PAYMENT", signedAmountDzd: -paid, balanceAfterDzd: remaining, reasonCategory: "INVOICE_DRIVEN", actorLabel: AUDIT.actorLabel })] : []),
      ]));
    });

    it.each([
      { prior: 0.01, afterGross: 0.06, expected: 0.03 },
      { prior: 0, afterGross: 0.05, expected: 0.02 },
      { prior: -0.02, afterGross: 0.03, expected: 0 },
    ])("adds the canonical invoice remainder to reused payable balance $prior", ({ prior, afterGross, expected }) => {
      const { supplier, warehouse, item } = setupPurchaseBase();
      const account = env.company.createDebtAccount({ partyType: "EXTERNAL_COUNTERPARTY", externalCounterpartyId: supplier.id, direction: "PAYABLE", openingBalanceDzd: Math.abs(prior) }, AUDIT).item;
      if (prior < 0) {
        env.company.createDebtEntry({ debtAccountId: account.id, entryType: "PAYMENT", signedAmountDzd: 2 * prior }, AUDIT);
      }
      expect(env.company.getDebtAccount(account.id).item.currentBalance).toBe(prior);
      const before = env.company.listDebtEntries({ debtAccountId: account.id }).items.map(entry => entry.id);
      const created = env.service.createInvoiceGroup({
        warehouseId: warehouse.id, externalCounterpartyId: supplier.id, createDebt: true,
        paymentInputType: "PERCENT", paidPercent: 50,
        entries: [{ kind: "CONSUMABLE", itemDefinitionId: item.id, warehouseId: warehouse.id, quantity: 1, unitPriceDzd: 0.05, totalPriceDzd: 0.05 }],
      }, AUDIT).item.group;
      expect(created).toMatchObject({ debtAccountId: account.id, paidAmountDzd: 0.03, remainingDebtDzd: 0.02 });
      expect(env.inventoryRepo.getInvoiceGroupById(created.id)).toMatchObject({ paidAmountDzd: 0.03, remainingDebtDzd: 0.02 });
      expect(env.company.getDebtAccount(account.id).item.currentBalance).toBe(expected);
      const fresh = new CompanyService(new SqliteCompanyRepository(env.db));
      expect(fresh.getDebtAccount(account.id).item).toMatchObject({ currentBalance: expected, status: expected === 0 ? "SETTLED" : "OPEN" });
      const added = fresh.listDebtEntries({ debtAccountId: account.id }).items.filter(entry => !before.includes(entry.id));
      expect(added).toHaveLength(2);
      expect(added).toEqual(expect.arrayContaining([
        expect.objectContaining({ entryType: "ADJUSTMENT", signedAmountDzd: 0.05, balanceAfterDzd: afterGross }),
        expect.objectContaining({ entryType: "PAYMENT", signedAmountDzd: -0.03, balanceAfterDzd: expected }),
      ]));
    });

    it.each([0.020000000000000004, 1000000000000000])("refuses a lossy prior or resulting balance without rewriting historical %s", (prior) => {
      const { supplier, warehouse, item } = setupPurchaseBase();
      const account = env.company.createDebtAccount({ partyType: "EXTERNAL_COUNTERPARTY", externalCounterpartyId: supplier.id, direction: "PAYABLE", openingBalanceDzd: 0 }, AUDIT).item;
      env.db.prepare('UPDATE debt_account SET current_balance = ? WHERE id = ?').run(prior, account.id);
      const beforeAccount = env.db.prepare('SELECT * FROM debt_account WHERE id = ?').get(account.id);
      const beforeEntries = env.db.prepare('SELECT * FROM debt_entry').all();
      expect(() => env.service.createInvoiceGroup({
        warehouseId: warehouse.id, externalCounterpartyId: supplier.id, createDebt: true,
        paymentInputType: "PERCENT", paidPercent: 50,
        entries: [{ kind: "CONSUMABLE", itemDefinitionId: item.id, warehouseId: warehouse.id, quantity: 1, unitPriceDzd: 0.05, totalPriceDzd: 0.05 }],
      }, AUDIT)).toThrow(expect.objectContaining({ appError: expect.objectContaining({ code: "BUSINESS_RULE" }) }));
      expect(env.db.prepare('SELECT * FROM debt_account WHERE id = ?').get(account.id)).toEqual(beforeAccount);
      expect(env.db.prepare('SELECT * FROM debt_entry').all()).toEqual(beforeEntries);
      expect(env.db.prepare('SELECT count(*) AS count FROM inventory_invoice_group').get()).toEqual({ count: 0 });
    });

    it.each([
      { gross: "0", paid: "0" },
      { gross: "-0.05", paid: "0" },
      { gross: "0.05", paid: "-0.01" },
      { gross: "0.05", paid: "0.06" },
    ])("rejects invalid internal payable amounts $gross / $paid before writing", ({ gross, paid }) => {
      const { supplier } = setupPurchaseBase();
      expect(() => env.company.createInventoryPayable({
        externalCounterpartyId: supplier.id, grossAmount: Money.parse(gross), paidAmount: Money.parse(paid),
        entryDate: new Date().toISOString(), openingEntryNote: "gross", paymentEntryNote: "payment",
      }, AUDIT)).toThrow(expect.objectContaining({ appError: expect.objectContaining({ code: "VALIDATION" }) }));
      expect(env.db.prepare('SELECT count(*) AS count FROM debt_account').get()).toEqual({ count: 0 });
      expect(env.db.prepare('SELECT count(*) AS count FROM debt_entry').get()).toEqual({ count: 0 });
    });

    it.each([
      { reused: false, failure: "OPENING" },
      { reused: false, failure: "PAYMENT" },
      { reused: true, failure: "ADJUSTMENT" },
      { reused: true, failure: "PAYMENT" },
      { reused: true, failure: "UPDATE" },
    ])("rolls back internal payable creation after $failure insert/update, reused=$reused", ({ reused, failure }) => {
      const { supplier } = setupPurchaseBase();
      if (reused) {
        env.company.createDebtAccount({ partyType: "EXTERNAL_COUNTERPARTY", externalCounterpartyId: supplier.id, direction: "PAYABLE", openingBalanceDzd: 0.01 }, AUDIT);
      }
      const snapshot = () => ({
        accounts: env.db.prepare('SELECT * FROM debt_account ORDER BY id').all(),
        entries: env.db.prepare('SELECT * FROM debt_entry ORDER BY id').all(),
      });
      const before = snapshot();
      const insert = env.companyRepo.createDebtEntry.bind(env.companyRepo);
      const update = env.companyRepo.updateDebtAccount.bind(env.companyRepo);
      let failedAfterWrite = false;
      const insertion = vi.spyOn(env.companyRepo, "createDebtEntry").mockImplementation((data, audit) => {
        const result = insert(data, audit);
        if (data.entryType === failure) {
          failedAfterWrite = true;
          expect(env.companyRepo.getDebtEntryById(result.id)).not.toBeNull();
          throw new Error("injected failure after payable write");
        }
        return result;
      });
      const updating = vi.spyOn(env.companyRepo, "updateDebtAccount").mockImplementation((data, audit) => {
        const result = update(data, audit);
        if (failure === "UPDATE") {
          failedAfterWrite = true;
          expect(result?.currentBalance).toBe(0.03);
          throw new Error("injected failure after payable write");
        }
        return result;
      });
      try {
        expect(() => env.company.createInventoryPayable({
          externalCounterpartyId: supplier.id, grossAmount: Money.parse("0.05"), paidAmount: Money.parse("0.03"),
          entryDate: new Date().toISOString(), openingEntryNote: "gross", paymentEntryNote: "payment",
        }, AUDIT)).toThrow("injected failure after payable write");
        expect(failedAfterWrite).toBe(true);
        expect(snapshot()).toEqual(before);
      } finally {
        insertion.mockRestore();
        updating.mockRestore();
      }
    });

    it.each([false, true])("rolls payable audit and balances back when the enclosing invoice fails, reused=%s", (reused) => {
      const { supplier, warehouse, item } = setupPurchaseBase();
      if (reused) {
        env.company.createDebtAccount({ partyType: "EXTERNAL_COUNTERPARTY", externalCounterpartyId: supplier.id, direction: "PAYABLE", openingBalanceDzd: 0.01 }, AUDIT);
      }
      const beforeAccounts = env.db.prepare('SELECT * FROM debt_account ORDER BY id').all();
      const beforeEntries = env.db.prepare('SELECT * FROM debt_entry ORDER BY id').all();
      const insert = env.inventoryRepo.createInvoiceGroup.bind(env.inventoryRepo);
      let failedAfterInsert = false;
      const insertion = vi.spyOn(env.inventoryRepo, "createInvoiceGroup").mockImplementation((data) => {
        const invoice = insert(data);
        expect(env.companyRepo.getDebtAccountById(data.debtAccountId!)?.currentBalance).toBe(reused ? 0.03 : 0.02);
        expect(env.inventoryRepo.getInvoiceGroupById(invoice.id)).not.toBeNull();
        failedAfterInsert = true;
        throw new Error("injected failure after invoice insert");
      });
      try {
        expect(() => env.service.createInvoiceGroup({
          warehouseId: warehouse.id, externalCounterpartyId: supplier.id, createDebt: true,
          paymentInputType: "PERCENT", paidPercent: 50,
          entries: [{ kind: "CONSUMABLE", itemDefinitionId: item.id, warehouseId: warehouse.id, quantity: 1, unitPriceDzd: 0.05, totalPriceDzd: 0.05 }],
        }, AUDIT)).toThrow("injected failure after invoice insert");
        expect(failedAfterInsert).toBe(true);
        expect(env.db.prepare('SELECT * FROM debt_account ORDER BY id').all()).toEqual(beforeAccounts);
        expect(env.db.prepare('SELECT * FROM debt_entry ORDER BY id').all()).toEqual(beforeEntries);
        expect(env.db.prepare('SELECT count(*) AS count FROM inventory_invoice_group').get()).toEqual({ count: 0 });
      } finally {
        insertion.mockRestore();
      }
    });

    it("preserves audit attribution and rejects backdated reuse without changing prior rows", () => {
      const { supplier, warehouse, item } = setupPurchaseBase();
      const account = env.company.createDebtAccount({ partyType: "EXTERNAL_COUNTERPARTY", externalCounterpartyId: supplier.id, direction: "PAYABLE", openingBalanceDzd: 0.01, openingEntryDate: "2026-01-02T12:00:00Z" }, AUDIT).item;
      const before = env.db.prepare('SELECT * FROM debt_entry ORDER BY id').all();
      const request = {
        warehouseId: warehouse.id, externalCounterpartyId: supplier.id, createDebt: true as const,
        paymentInputType: "PERCENT" as const, paidPercent: 50,
        entries: [{ kind: "CONSUMABLE" as const, itemDefinitionId: item.id, warehouseId: warehouse.id, quantity: 1, unitPriceDzd: 0.05, totalPriceDzd: 0.05 }],
      };
      expect(() => env.service.createInvoiceGroup({ ...request, invoiceDate: "2026-01-01T12:00:00Z" }, AUDIT)).toThrow();
      expect(env.db.prepare('SELECT * FROM debt_entry ORDER BY id').all()).toEqual(before);
      expect(env.company.getDebtAccount(account.id).item.currentBalance).toBe(0.01);
      const audit = { actorUserId: "purchase-author", actorLabel: "purchase", transactionId: "purchase-transaction" };
      env.service.createInvoiceGroup({ ...request, invoiceNumber: "AUDIT-PURCHASE", invoiceDate: "2026-01-03T12:00:00Z" }, audit);
      const added = env.db.prepare('SELECT entry_type, signed_amount, balance_after, actor_user_id, actor_label, transaction_id, note, entry_date FROM debt_entry WHERE transaction_id = ? ORDER BY entry_type').all(audit.transactionId);
      expect(added).toEqual([
        expect.objectContaining({ entry_type: "ADJUSTMENT", entry_date: "2026-01-03T12:00:00Z", signed_amount: 0.05, balance_after: 0.06, actor_user_id: audit.actorUserId, actor_label: audit.actorLabel, transaction_id: audit.transactionId, note: "إجمالي فاتورة شراء AUDIT-PURCHASE" }),
        expect.objectContaining({ entry_type: "PAYMENT", entry_date: "2026-01-03T12:00:00Z", signed_amount: -0.03, balance_after: 0.03, actor_user_id: audit.actorUserId, actor_label: audit.actorLabel, transaction_id: audit.transactionId, note: "دفعة عند تسجيل الفاتورة AUDIT-PURCHASE" }),
      ]);
      expect(env.db.prepare('SELECT * FROM debt_entry WHERE transaction_id = ? ORDER BY id').all(AUDIT.transactionId)).toEqual(before);
    });

    it("signs OPENING +gross and PAYMENT -paid, so 1000 gross / 400 paid / 600 later reaches zero", () => {
      const { supplier, warehouse, item } = setupPurchaseBase();

      const created = env.service.createInvoiceGroup(
        {
          supplierName: "مورد",
          warehouseId: warehouse.id,
          externalCounterpartyId: supplier.id,
          createDebt: true,
          paymentInputType: "AMOUNT",
          paidAmountDzd: 400,
          entries: [{ kind: "CONSUMABLE", itemDefinitionId: item.id, warehouseId: warehouse.id, quantity: 2, unitPriceDzd: 500, totalPriceDzd: 1000 }],
        },
        AUDIT,
      ).item.group;

      const accountId = created.debtAccountId!;
      let account = env.company.getDebtAccount(accountId).item;
      expect(account.direction).toBe("PAYABLE");
      expect(account.currentBalance).toBe(600);
      expect(created.remainingDebtDzd).toBe(600);

      env.service.recordInvoicePayment({ invoiceGroupId: created.id, amountDzd: 600 }, AUDIT);

      account = env.company.getDebtAccount(accountId).item;
      const paidInvoice = env.inventoryRepo.getInvoiceGroupById(created.id)!;
      expect(paidInvoice.remainingDebtDzd).toBe(0);
      expect(account.currentBalance).toBe(paidInvoice.remainingDebtDzd);
      expect(account.currentBalance).toBe(0);
      // The pre-fix bug left the ledger at -1200 here.
      expect(account.currentBalance).not.toBe(-1200);
    });

    it("keeps the invariant across a partial payment sequence", () => {
      const { supplier, warehouse, item } = setupPurchaseBase();

      const created = env.service.createInvoiceGroup(
        {
          invoiceNumber: "INV-1",
          warehouseId: warehouse.id,
          externalCounterpartyId: supplier.id,
          createDebt: true,
          paymentInputType: "AMOUNT",
          paidAmountDzd: 0,
          entries: [{ kind: "CONSUMABLE", itemDefinitionId: item.id, warehouseId: warehouse.id, quantity: 4, unitPriceDzd: 250, totalPriceDzd: 1000 }],
        },
        AUDIT,
      ).item.group;
      const accountId = created.debtAccountId!;

      expect(env.company.getDebtAccount(accountId).item.currentBalance).toBe(1000);

      let expectedRemaining = 1000;
      for (const amount of [200, 300, 500]) {
        env.service.recordInvoicePayment({ invoiceGroupId: created.id, amountDzd: amount }, AUDIT);
        expectedRemaining -= amount;
        const invoice = env.inventoryRepo.getInvoiceGroupById(created.id)!;
        // Absolute expectation, so a bug that dropped the payment from both the
        // ledger and the invoice counter in lockstep cannot pass this test.
        expect(invoice.remainingDebtDzd).toBe(expectedRemaining);
        expect(env.company.getDebtAccount(accountId).item.currentBalance).toBe(invoice.remainingDebtDzd);
      }
      expect(env.company.getDebtAccount(accountId).item.currentBalance).toBe(0);
    });

    it("refuses an over-bound payment at the module seam, even against a legacy above-bound invoice (#475)", () => {
      const { supplier, warehouse, item } = setupPurchaseBase();

      const created = env.service.createInvoiceGroup(
        {
          warehouseId: warehouse.id,
          externalCounterpartyId: supplier.id,
          createDebt: true,
          paymentInputType: "AMOUNT",
          paidAmountDzd: 0,
          entries: [
            {
              kind: "CONSUMABLE",
              itemDefinitionId: item.id,
              warehouseId: warehouse.id,
              quantity: 1,
              unitPriceDzd: 600,
              totalPriceDzd: 600,
            },
          ],
        },
        AUDIT,
      ).item.group;

      // A legacy row above the write bound (#429 never wrote one, but the DB
      // CHECK only enforces >= 0, so an older build can leave one).
      env.db
        .prepare('UPDATE "inventory_invoice_group" SET "remaining_debt_dzd" = ? WHERE "id" = ?')
        .run(MAX_MONEY_DZD + 1, created.id);

      let thrown: unknown;
      try {
        env.service.recordInvoicePayment(
          { invoiceGroupId: created.id, amountDzd: MAX_MONEY_DZD + 1 },
          AUDIT,
        );
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(InventoryError);
      expect((thrown as InventoryError).appError.code).toBe("VALIDATION");

      // A normal payment against the same legacy row still passes.
      const paid = env.service.recordInvoicePayment({ invoiceGroupId: created.id, amountDzd: 600 }, AUDIT);
      expect(paid.remainingDebtDzd).toBe(MAX_MONEY_DZD + 1 - 600);
    });

    it("refuses an above-bound consumable unit price at the module seam (#429)", () => {
      const { supplier, warehouse, item } = setupPurchaseBase();

      expect(() =>
        env.service.createInvoiceGroup(
          {
            warehouseId: warehouse.id,
            externalCounterpartyId: supplier.id,
            createDebt: true,
            paymentInputType: "AMOUNT",
            paidAmountDzd: 0,
            entries: [
              {
                kind: "CONSUMABLE",
                itemDefinitionId: item.id,
                warehouseId: warehouse.id,
                quantity: 1,
                unitPriceDzd: MAX_MONEY_DZD + 1,
                totalPriceDzd: 1,
              },
            ],
          },
          AUDIT,
        ),
      ).toThrowError(/خارج النطاق/);
    });

    it("refuses an above-bound initial paid amount at the module seam (#429)", () => {
      const { supplier, warehouse, item } = setupPurchaseBase();

      expect(() =>
        env.service.createInvoiceGroup(
          {
            warehouseId: warehouse.id,
            externalCounterpartyId: supplier.id,
            createDebt: true,
            paymentInputType: "AMOUNT",
            paidAmountDzd: MAX_MONEY_DZD + 1,
            entries: [
              {
                kind: "CONSUMABLE",
                itemDefinitionId: item.id,
                warehouseId: warehouse.id,
                quantity: 1,
                unitPriceDzd: 10,
                totalPriceDzd: 10,
              },
            ],
          },
          AUDIT,
        ),
      ).toThrowError(/خارج النطاق/);
    });

    it("refuses an invoice whose line total overflows MAX_MONEY_DZD, storing nothing (#429)", () => {
      // Both entered operands fit their own bounds, but their exact line
      // product exceeds MAX_MONEY_DZD. The gross guard must reject it before writes.
      const { supplier, warehouse, item } = setupPurchaseBase();
      expect(UnitPrice.parse("900000000000000").toScaledUnits()).toBe("9000000000000000000");

      let thrown: unknown;
      try {
        env.service.createInvoiceGroup(
          {
            warehouseId: warehouse.id,
            externalCounterpartyId: supplier.id,
            createDebt: true,
            paymentInputType: "AMOUNT",
            paidAmountDzd: 0,
            entries: [
              {
                kind: "CONSUMABLE",
                itemDefinitionId: item.id,
                warehouseId: warehouse.id,
                quantity: 20,
                unitPriceDzd: 900_000_000_000_000,
                totalPriceDzd: 10,
              },
            ],
          },
          AUDIT,
        );
      } catch (error) {
        thrown = error;
      }

      expect(thrown).toBeInstanceOf(InventoryError);
      expect((thrown as InventoryError).appError.code).toBe("BUSINESS_RULE");
      expect((thrown as InventoryError).appError.message).toMatch(/إجمالي الفاتورة يتجاوز الحد الأقصى/);

      expect(env.inventoryRepo.listInvoiceGroups()).toHaveLength(0);
    });
  });

  describe("D8 — the outbound first payment is implemented", () => {
    function setupOutboundBase() {
      const warehouse = env.company.createWarehouse({ name: "المستودع", status: "ACTIVE" }, AUDIT).item;
      const buyer = env.company.createExternalCounterparty({ fullName: "مشتري", phoneNumber: "0218000002" }, AUDIT).item;
      const item = env.service.createItemDefinition({ name: "مثقاب", itemType: "ASSET", unit: "pc" }, AUDIT).item;
      env.service.createInvoiceGroup(
        {
          invoiceNumber: "INV-ASSET",
          warehouseId: warehouse.id,
          entries: [{ kind: "ASSET", itemDefinitionId: item.id, warehouseId: warehouse.id, assets: [{ assetName: "مثقاب-1", purchasePriceDzd: 1000 }] }],
        },
        AUDIT,
      );
      return { warehouse, buyer, item };
    }

    it("creates a RECEIVABLE and posts the first payment as a real PAYMENT entry", () => {
      const { warehouse, buyer, item } = setupOutboundBase();

      env.service.createOutboundTransfer(
        {
          fromType: "WAREHOUSE",
          fromId: warehouse.id,
          counterpartyId: buyer.id,
          transferType: "SALE",
          items: [{ itemId: item.id, quantity: 1, unitPriceDzd: 500 }],
          debtAmountDzd: 500,
          firstPaymentAmountDzd: 200,
        },
        AUDIT,
      );

      const accounts = env.company.listDebtAccounts({ externalCounterpartyId: buyer.id }).items;
      expect(accounts).toHaveLength(1);
      expect(accounts[0]!.direction).toBe("RECEIVABLE");
      // OPENING +500 (the full sale) then PAYMENT -200 leaves +300 on credit.
      expect(accounts[0]!.currentBalance).toBe(300);

      const entries = env.company.listDebtEntries({ debtAccountId: accounts[0]!.id }).items;
      const opening = entries.find((entry) => entry.entryType === "OPENING")!;
      const firstPayment = entries.find((entry) => entry.entryType === "PAYMENT")!;
      expect(opening.signedAmountDzd).toBe(500);
      expect(firstPayment.signedAmountDzd).toBe(-200);
    });

    it("allows a first payment larger than the remaining balance but not above the transfer value", () => {
      const { warehouse, buyer, item } = setupOutboundBase();

      env.service.createOutboundTransfer(
        {
          fromType: "WAREHOUSE",
          fromId: warehouse.id,
          counterpartyId: buyer.id,
          transferType: "SALE",
          items: [{ itemId: item.id, quantity: 1, unitPriceDzd: 500 }],
          debtAmountDzd: 500,
          firstPaymentAmountDzd: 300,
        },
        AUDIT,
      );

      const account = env.company.listDebtAccounts({ externalCounterpartyId: buyer.id }).items[0]!;
      expect(account.direction).toBe("RECEIVABLE");
      // 300 of 500 paid up front still leaves 200 on credit.
      expect(account.currentBalance).toBe(200);
    });

    it("records the debt with no first payment when none was collected", () => {
      const { warehouse, buyer, item } = setupOutboundBase();

      env.service.createOutboundTransfer(
        {
          fromType: "WAREHOUSE",
          fromId: warehouse.id,
          counterpartyId: buyer.id,
          transferType: "SALE",
          items: [{ itemId: item.id, quantity: 1, unitPriceDzd: 500 }],
          debtAmountDzd: 300,
        },
        AUDIT,
      );

      const account = env.company.listDebtAccounts({ externalCounterpartyId: buyer.id }).items[0]!;
      expect(account.direction).toBe("RECEIVABLE");
      expect(account.currentBalance).toBe(300);
      expect(
        env.company.listDebtEntries({ debtAccountId: account.id }).items.filter((entry) => entry.entryType === "PAYMENT"),
      ).toHaveLength(0);
    });

    it("rejects a first payment larger than the debt amount", () => {
      const { warehouse, buyer, item } = setupOutboundBase();

      expect(() =>
        env.service.createOutboundTransfer(
          {
            fromType: "WAREHOUSE",
            fromId: warehouse.id,
            counterpartyId: buyer.id,
            transferType: "SALE",
            items: [{ itemId: item.id, quantity: 1, unitPriceDzd: 500 }],
            debtAmountDzd: 300,
            firstPaymentAmountDzd: 400,
          },
          AUDIT,
        ),
      ).toThrowError(/الدفعة الأولى/);
    });
  });

  describe("D3 — the worker uniqueness is (worker_id, direction)", () => {
    it("creates the composite index, drops the legacy single-column one, and is idempotent", async () => {
      const indexNames = env.db
        .prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'debt_account'`)
        .all()
        .map((row) => (row as { name: string }).name);

      expect(indexNames).toContain("debt_account_worker_direction_unique");
      expect(indexNames).not.toContain("debt_account_worker_unique");

      // Re-running the bootstrap (every startup) must be a no-op.
      await expect(ensureDatabaseSchema(new BetterSqlite3Executor(env.db))).resolves.toBeUndefined();
    });

    it("rejects a second account for the same worker and direction at the database level", () => {
      const roleId = env.company.listRoles().items.find((role) => role.key === "worker")!.id;
      const worker = env.company.createEmployee(
        { firstName: "عامل", lastName: "فهرس", phone: "0551080001", roleId, status: "ACTIVE" },
        AUDIT,
      ).item;

      env.company.createDebtAccount(
        {
        direction: "RECEIVABLE", partyType: "INTERNAL_WORKER", workerId: worker.id, openingBalanceDzd: 100, reasonCategory: "SALARY_ADVANCE" },
        AUDIT,
      );

      // Bypass the service's find-or-reuse lookup and insert the duplicate
      // directly: the unique index must be the last line of defence.
      expect(() =>
        env.db
          .prepare(
            `INSERT INTO "debt_account" (id, party_type, worker_id, external_counterparty_id, status, direction, current_balance, created_at, updated_at) VALUES (?, 'INTERNAL_WORKER', ?, NULL, 'OPEN', 'RECEIVABLE', 100, ?, ?)`,
          )
          .run(crypto.randomUUID(), worker.id, new Date().toISOString(), new Date().toISOString()),
      ).toThrow(/UNIQUE/);
    });
  });
});
