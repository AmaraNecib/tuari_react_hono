import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createDatabaseConnection } from "../../../infrastructure/database/factory";
import { ensureFreshExactApplicationSchema } from "../../../infrastructure/database/fresh-exact-schema";
import { createFifoLock } from "../../../infrastructure/database/fifo-lock";
import { createFinancialDependencies } from "../../../app/financial-dependencies";
import { SqliteEmployeeEarningRepository } from "../../workforce/adapters/sqlite-employee-earning.repository";
import { ProjectCostService } from "../project-cost.service";
import { ProjectCostError } from "../project-cost.errors";
import { createExactProjectCostRepository } from "./sqlite-exact-project-cost.repository";
import type { BetterSqliteDatabase } from "../../../types/sqlite";

const connections: BetterSqliteDatabase[] = [];
afterEach(() => { for (const db of connections.splice(0)) db.close(); });
const now = "2026-11-19T10:00:00.000Z";

describe("exact project cost on the selected application schema", () => {
  it.each(["", "558-project-cost-key"]) ("reconciles source operands and keeps cash separate from labor cost (%s)", async key => {
    const db = createDatabaseConnection(join(mkdtempSync(join(tmpdir(), "tuari-558-cost-")), "application.sqlite"), key);
    connections.push(db);
    await ensureFreshExactApplicationSchema(db);
    const lock = createFifoLock();
    const graph = createFinancialDependencies(db, lock, { id: randomUUID, now: () => now });
    db.prepare("INSERT INTO project(id,name,status,created_at,updated_at) VALUES ('project','Project','ACTIVE',?,?)").run(now, now);
    db.prepare("INSERT INTO warehouse(id,name,status,created_at,updated_at) VALUES ('warehouse','Warehouse','ACTIVE',?,?)").run(now, now);
    const role = db.prepare("SELECT id FROM role WHERE key='worker'").get() as { id: string };
    db.prepare("INSERT INTO employee(id,first_name,last_name,phone,role_id,status,created_at,updated_at) VALUES ('employee','Cost','Worker','0555123987',?,'ACTIVE',?,?)").run(role.id, now, now);
    for (const [id, kind, unit] of [["material", "CONSUMABLE", "m"], ["asset", "ASSET", null]]) {
      db.prepare("INSERT INTO inventory_item_definition(id,name,item_type,unit,is_active,created_at,updated_at) VALUES (?,?,?,?,1,?,?)").run(id, id, kind, unit, now, now);
    }
    const audit = { actorUserId: randomUUID(), actorLabel: "Owner", transactionId: randomUUID() };
    const earning = new SqliteEmployeeEarningRepository(db, lock).create({
      requestId: randomUUID(), employeeId: "employee", currencyCode: "DZD",
      periodStart: "2026-11-01T00:00:00.000Z", periodEnd: "2026-12-01T00:00:00.000Z",
      totalAmount: "35000.00", unallocatedAmount: "0.00", referenceSalary: { period: "MONTHLY", amount: "30000.00" },
      segments: [{ id: randomUUID(), projectId: "project", days: 30, amount: "35000.00" }],
    }, "cost-proof", now, audit);
    await graph.expenses.create({ id: randomUUID(), amount: "100.10", expenseDate: now, projectId: "project" }, audit);
    const purchase = graph.inventory.createInvoiceGroup({ requestId: "material-purchase", warehouseId: "warehouse", entries: [{ kind: "CONSUMABLE", itemDefinitionId: "material", quantity: 3, priceSource: { mode: "agreed-total", total: "10.00", quantity: "3" } }], ...audit });
    const entryId = purchase.entries[0]!.id;
    graph.inventory.transferConsumable({ requestId: "in-one", inventoryEntryId: entryId, quantity: 1, fromWarehouseId: "warehouse", toProjectId: "project", ...audit });
    graph.inventory.transferConsumable({ requestId: "in-two", inventoryEntryId: entryId, quantity: 2, fromWarehouseId: "warehouse", toProjectId: "project", ...audit });
    const cost = new ProjectCostService(createExactProjectCostRepository(db, lock));
    expect(cost.getProjectCost({ projectId: "project" }).item.parts.chargedMaterialsAmount).toBe("10.00");
    graph.inventory.transferConsumable({ requestId: "return-one", inventoryEntryId: entryId, quantity: 1, fromProjectId: "project", toWarehouseId: "warehouse", ...audit });
    graph.inventory.createInvoiceGroup({ requestId: "equipment-purchase", projectId: "project", entries: [{ kind: "ASSET", itemDefinitionId: "asset", assets: [{ assetName: "Equipment", purchasePriceDzd: "20.00" }] }], ...audit });
    const before = cost.getProjectCost({ projectId: "project" }).item;
    const inventory = graph.inventory.getProjectContribution("project");
    expect(before.projectId).toBe("project");
    expect(before.parts).toEqual({ expensesAmount: "100.10", salariesAmount: "35000.00", stockAmount: "20.00", chargedMaterialsAmount: "6.67" });
    expect(before.totalAmount).toBe("35126.77");
    expect(before.parts.chargedMaterialsAmount).toBe(inventory.chargedMaterialsDzd);
    expect(before.parts.stockAmount).toBe(inventory.equipmentChargesDzd);
    expect(before.parkedInventory.totalAmount).toBe("20.00");
    expect(before.materialMovements.every(row => row.unitPrice === null)).toBe(true);
    const cash = graph.payroll.recordCash({ requestId: "cost-cash", employeeId: "employee", amount: "25000.00", paymentDate: now, wages: [{ earningId: earning.id, amount: "25000.00" }], ...audit });
    expect(cash.amount).toBe("25000.00");
    const advance = graph.payroll.recordCash({ requestId: "cost-advance", employeeId: "employee", amount: "5000.00", paymentDate: now, wages: [], advanceAmount: "5000.00", ...audit });
    graph.payroll.offsetAdvance({ requestId: "cost-offset", employeeId: "employee", amount: "2000.00", settlementDate: now, wageSource: { kind: "EARNING", id: earning.id }, advanceSource: { kind: "ADVANCE", id: advance.advance!.id }, ...audit });
    graph.payroll.repayAdvance({ requestId: "cost-repayment", employeeId: "employee", advanceId: advance.advance!.id, amount: "1000.00", paymentDate: now, ...audit });
    expect(cost.getProjectCost({ projectId: "project" }).item).toEqual(before);
    await graph.expenses.create({ id: randomUUID(), amount: "90071992547409.93", expenseDate: now, projectId: "project" }, audit);
    expect(cost.getProjectCost({ projectId: "project" }).item.totalAmount).toBe("90071992582536.70");

    const multipliers = [
      1000000000100011, 1000000000100077, 1000000000100083, 1000000000100149,
      1000000000100209, 1000000000100219, 1000000000100221, 1000000000100273,
      1000000000100279, 1000000000100363, 1000000000100371, 1000000000100411,
      1000000000100473, 1000000000100527, 1000000000100557, 1000000000100579,
      1000000000100617, 1000000000100627,
    ];
    expect(multipliers.every(multiplier => Number.isSafeInteger(6 * multiplier))).toBe(true);
    const warehouseSources = multipliers.flatMap(multiplier => [
      { kind: "CONSUMABLE" as const, itemDefinitionId: "material", quantity: 2 * multiplier, priceSource: { mode: "agreed-total" as const, total: "0.01", quantity: String(2 * multiplier) } },
      { kind: "CONSUMABLE" as const, itemDefinitionId: "material", quantity: 3 * multiplier, priceSource: { mode: "agreed-total" as const, total: "0.01", quantity: String(3 * multiplier) } },
    ]);
    const warehousePurchase = graph.inventory.createInvoiceGroup({ requestId: "cross-denominator-warehouse", warehouseId: "warehouse", entries: warehouseSources, ...audit });
    const projectPurchase = graph.inventory.createInvoiceGroup({
      requestId: "cross-denominator-project", projectId: "project",
      entries: [
        ...multipliers.map(multiplier => ({ kind: "CONSUMABLE" as const, itemDefinitionId: "material", quantity: 6 * multiplier, priceSource: { mode: "agreed-total" as const, total: "0.01", quantity: String(6 * multiplier) } })),
        { kind: "CONSUMABLE" as const, itemDefinitionId: "material", quantity: 1, unitPriceDzd: "0.0050" },
      ],
      ...audit,
    });
    const insertIncoming = db.prepare(`INSERT INTO inventory_movement
      (id,movement_type,item_type,inventory_entry_id,quantity,from_warehouse_id,to_project_id,occurred_at,created_at)
      VALUES (?,'TRANSFER','CONSUMABLE',?,1,'warehouse','project',?,?)`);
    const insertOutgoing = db.prepare(`INSERT INTO inventory_movement
      (id,movement_type,item_type,inventory_entry_id,quantity,from_project_id,to_warehouse_id,occurred_at,created_at)
      VALUES (?,'TRANSFER','CONSUMABLE',?,5,'project','warehouse',?,?)`);
    db.transaction(() => {
      for (const [index, entry] of warehousePurchase.entries.entries()) insertIncoming.run(`cross-in-${index}`, entry.id, now, now);
      for (const [index, entry] of projectPurchase.entries.slice(0, multipliers.length).entries()) insertOutgoing.run(`cross-out-${index}`, entry.id, now, now);
    })();
    expect(graph.inventory.getProjectContribution("project").chargedMaterialsDzd).toBe("6.85");
    expect(cost.getProjectCost({ projectId: "project" }).item.parts.chargedMaterialsAmount).toBe("6.85");
  }, 30000);

  it.each(["", "529-two-project-key"]) ("isolates exact project contributions and keeps shared-employee cash out of cost (%s)", async key => {
    const db = createDatabaseConnection(join(mkdtempSync(join(tmpdir(), "tuari-529-project-isolation-")), "application.sqlite"), key);
    connections.push(db);
    await ensureFreshExactApplicationSchema(db);
    const lock = createFifoLock();
    const graph = createFinancialDependencies(db, lock, { id: randomUUID, now: () => now });
    db.prepare("INSERT INTO project(id,name,status,created_at,updated_at) VALUES ('project-a','Project A','ACTIVE',?,?),('project-b','Project B','ACTIVE',?,?)").run(now, now, now, now);
    const role = db.prepare("SELECT id FROM role WHERE key='worker'").get() as { id: string };
    db.prepare("INSERT INTO employee(id,first_name,last_name,phone,role_id,status,created_at,updated_at) VALUES ('shared-employee','Shared','Worker','0555123987',?,'ACTIVE',?,?)").run(role.id, now, now);
    db.prepare("INSERT INTO inventory_item_definition(id,name,item_type,unit,is_active,created_at,updated_at) VALUES ('project-b-material','Project B material','CONSUMABLE','m',1,?,?)").run(now, now);
    const audit = { actorUserId: randomUUID(), actorLabel: "Owner", transactionId: randomUUID() };
    const earning = new SqliteEmployeeEarningRepository(db, lock).create({
      requestId: randomUUID(), employeeId: "shared-employee", currencyCode: "DZD",
      periodStart: "2026-11-01T00:00:00.000Z", periodEnd: "2026-12-01T00:00:00.000Z",
      totalAmount: "35000.00", unallocatedAmount: "0.00",
      segments: [
        { id: "segment-project-a", projectId: "project-a", days: 18, amount: "21000.00" },
        { id: "segment-project-b", projectId: "project-b", days: 12, amount: "14000.00" },
      ],
    }, "two-project-cost-proof", now, audit);
    await graph.expenses.create({ id: "expense-project-a", amount: "0.10", expenseDate: now, projectId: "project-a" }, audit);
    await graph.expenses.create({ id: "expense-project-b", amount: "0.20", expenseDate: now, projectId: "project-b" }, audit);
    graph.inventory.createInvoiceGroup({
      requestId: "project-b-material-purchase", projectId: "project-b",
      entries: [{ kind: "CONSUMABLE", itemDefinitionId: "project-b-material", quantity: 1, priceSource: { mode: "agreed-total", total: "0.30", quantity: "1" } }],
      ...audit,
    });
    const cost = new ProjectCostService(createExactProjectCostRepository(db, lock));
    const projectA = cost.getProjectCost({ projectId: "project-a" }).item;
    const projectB = cost.getProjectCost({ projectId: "project-b" }).item;
    expect(projectA.projectId).toBe("project-a");
    expect(projectA.parts).toEqual({ expensesAmount: "0.10", salariesAmount: "21000.00", stockAmount: "0.00", chargedMaterialsAmount: "0.00" });
    expect(projectA.totalAmount).toBe("21000.10");
    expect(projectA.expenses).toEqual([expect.objectContaining({ id: "expense-project-a", amount: "0.10" })]);
    expect(projectA.salaries).toEqual([expect.objectContaining({ earningId: earning.id, segmentId: "segment-project-a", employeeId: "shared-employee", amount: "21000.00" })]);
    expect(projectA.materialMovements).toEqual([]);
    expect(projectB.projectId).toBe("project-b");
    expect(projectB.parts).toEqual({ expensesAmount: "0.20", salariesAmount: "14000.00", stockAmount: "0.00", chargedMaterialsAmount: "0.30" });
    expect(projectB.totalAmount).toBe("14000.50");
    expect(projectB.expenses).toEqual([expect.objectContaining({ id: "expense-project-b", amount: "0.20" })]);
    expect(projectB.salaries).toEqual([expect.objectContaining({ earningId: earning.id, segmentId: "segment-project-b", employeeId: "shared-employee", amount: "14000.00" })]);
    expect(projectB.materialMovements).toEqual([expect.objectContaining({ direction: "IN", valueAmount: "0.30" })]);

    const cash = graph.payroll.recordCash({ requestId: "two-project-cost-cash", employeeId: "shared-employee", amount: "5000.00", paymentDate: now, wages: [{ earningId: earning.id, amount: "5000.00" }], ...audit });
    expect(cash.amount).toBe("5000.00");
    expect(cost.getProjectCost({ projectId: "project-a" }).item).toEqual(projectA);
    expect(cost.getProjectCost({ projectId: "project-b" }).item).toEqual(projectB);
  }, 30000);

  it("uses project-direction indexes for both movement branches and the combined read", async () => {
    const db = createDatabaseConnection(join(mkdtempSync(join(tmpdir(), "tuari-project-movement-plan-")), "application.sqlite"));
    connections.push(db);
    await ensureFreshExactApplicationSchema(db);

    const base = `SELECT m.id,m.quantity,m.occurred_at,m.to_project_id,e.item_definition_id,e.item_name,e.unit,e.price_source
      FROM inventory_movement m LEFT JOIN inventory_entry e ON e.id=m.inventory_entry_id`;
    const inbound = db.prepare(`EXPLAIN QUERY PLAN ${base}
      WHERE m.item_type='CONSUMABLE' AND m.to_project_id=?
        AND (m.from_project_id IS NULL OR m.from_project_id<>?) LIMIT 100001`).all("project", "project") as { detail: string }[];
    const outbound = db.prepare(`EXPLAIN QUERY PLAN ${base}
      WHERE m.item_type='CONSUMABLE' AND m.from_project_id=?
        AND (m.to_project_id IS NULL OR m.to_project_id<>?) LIMIT 100001`).all("project", "project") as { detail: string }[];
    const combined = db.prepare(`EXPLAIN QUERY PLAN ${base}
      WHERE m.item_type='CONSUMABLE' AND m.to_project_id=?
        AND (m.from_project_id IS NULL OR m.from_project_id<>?)
      UNION ALL
      ${base}
      WHERE m.item_type='CONSUMABLE' AND m.from_project_id=?
        AND (m.to_project_id IS NULL OR m.to_project_id<>?)
      LIMIT 100001`).all("project", "project", "project", "project") as { detail: string }[];
    const inboundDetails = inbound.map(row => row.detail);
    const outboundDetails = outbound.map(row => row.detail);
    const combinedDetails = combined.map(row => row.detail);

    expect(inboundDetails.some(detail => detail.includes("inventory_movement_to_project_material_idx"))).toBe(true);
    expect(outboundDetails.some(detail => detail.includes("inventory_movement_from_project_material_idx"))).toBe(true);
    expect(combinedDetails.some(detail => detail.includes("inventory_movement_to_project_material_idx"))).toBe(true);
    expect(combinedDetails.some(detail => detail.includes("inventory_movement_from_project_material_idx"))).toBe(true);
    const scansMovement = (detail: string) => /SCAN m\b/.test(detail);
    expect(scansMovement("SCAN m USING INDEX inventory_movement_to_project_material_idx")).toBe(true);
    expect(scansMovement("SEARCH m USING INDEX inventory_movement_to_project_material_idx (to_project_id=?)")).toBe(false);
    expect([...inboundDetails, ...outboundDetails, ...combinedDetails].some(scansMovement)).toBe(false);
  });

  it("does not double-count a same-project movement across direction branches", async () => {
    const db = createDatabaseConnection(join(mkdtempSync(join(tmpdir(), "tuari-project-movement-same-project-")), "application.sqlite"));
    connections.push(db);
    await ensureFreshExactApplicationSchema(db);
    const lock = createFifoLock();
    const graph = createFinancialDependencies(db, lock, { id: randomUUID, now: () => now });
    db.prepare("INSERT INTO project(id,name,status,created_at,updated_at) VALUES ('project','Project','ACTIVE',?,?)").run(now, now);
    db.prepare("INSERT INTO inventory_item_definition(id,name,item_type,unit,is_active,created_at,updated_at) VALUES ('material','Material','CONSUMABLE','m',1,?,?)").run(now, now);
    const purchase = graph.inventory.createInvoiceGroup({ requestId: "same-project-source", projectId: "project", entries: [{ kind: "CONSUMABLE", itemDefinitionId: "material", quantity: 1, unitPriceDzd: "1.00" }] });
    db.prepare(`INSERT INTO inventory_movement
      (id,movement_type,item_type,inventory_entry_id,quantity,from_project_id,to_project_id,occurred_at,created_at)
      VALUES ('same-project-move','TRANSFER','CONSUMABLE',?,99,'project','project',?,?)`).run(purchase.entries[0]!.id, now, now);

    const result = new ProjectCostService(createExactProjectCostRepository(db, lock)).getProjectCost({ projectId: "project" }).item;
    expect(result.materialMovements.map(row => row.id)).toEqual([purchase.movements[0]!.id]);
    expect(result.parts.chargedMaterialsAmount).toBe("1.00");
  });

  it("fails closed when project material history exceeds the inventory row cap", async () => {
    const db = createDatabaseConnection(join(mkdtempSync(join(tmpdir(), "tuari-project-cost-cap-")), "application.sqlite"));
    connections.push(db);
    await ensureFreshExactApplicationSchema(db);
    const lock = createFifoLock();
    const graph = createFinancialDependencies(db, lock, { id: randomUUID, now: () => now });
    db.prepare("INSERT INTO project(id,name,status,created_at,updated_at) VALUES ('project','Project','ACTIVE',?,?)").run(now, now);
    db.prepare("INSERT INTO inventory_item_definition(id,name,item_type,unit,is_active,created_at,updated_at) VALUES ('material','Material','CONSUMABLE','m',1,?,?)").run(now, now);
    const purchase = graph.inventory.createInvoiceGroup({ requestId: "material-row-cap", projectId: "project", entries: [{ kind: "CONSUMABLE", itemDefinitionId: "material", quantity: 1, unitPriceDzd: "0.0001" }] });
    const movementId = purchase.movements[0]!.id;
    const columns = (db.pragma("table_info(inventory_movement)") as { name: string }[]).map(row => row.name);
    db.exec(`WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<100001) INSERT INTO inventory_movement (${columns.join(",")}) SELECT ${columns.map(column => column === "id" ? "'cap-' || printf('%06d',seq.n)" : `p.${column}`).join(",")} FROM seq CROSS JOIN inventory_movement p WHERE p.id='${movementId}'`);

    const cost = new ProjectCostService(createExactProjectCostRepository(db, lock));
    let thrown: unknown;
    try { cost.getProjectCost({ projectId: "project" }); } catch (error) { thrown = error; }
    expect(thrown).toBeInstanceOf(ProjectCostError);
    expect(thrown).toMatchObject({ appError: { code: "BUSINESS_RULE", message: "Project material history exceeds the supported resource limit." } });
  }, 30000);
});
