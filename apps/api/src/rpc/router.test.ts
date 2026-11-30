/* This file is a black-box test of the implemented router through the
   untyped client proxy and intentionally does not type-check (the client
   type is not derived from the router), hence @ts-nocheck below. */
/* eslint-disable @typescript-eslint/ban-ts-comment */
// @ts-nocheck
import { createRouterClient, implement, ORPCError } from "@orpc/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import Database from "better-sqlite3";

import { createInMemoryCompanyHarness } from "../modules/company/company.test-helpers";
import { CompanyError } from "../modules/company/company.errors";
import { schemaStatements } from "../infrastructure/database/schema-definitions";
import { createInventoryRepository } from "../modules/inventory/adapters/sqlite-inventory.repository";
import { InventoryService } from "../modules/inventory/inventory.service";
import { InventoryError } from "../modules/inventory/inventory.errors";
import { InventoryAttachmentStorage } from "../modules/inventory/inventory.storage";
import { AssetChargeService } from "../modules/inventory/asset-charge.service";
import { createInMemoryAssetChargeRepository } from "../modules/inventory/adapters/in-memory-asset-charge.repository";
import { WorkforceService } from "../modules/company/workforce.service";
import { OperationsService } from "../modules/company/operations.service";
import { FinanceService } from "../modules/company/finance.service";
import { WorkspaceMutationContext } from "../modules/company/workspace-mutation-context";
import { RecoveryKeyService } from "../modules/auth/recovery-key.service";
import { createRouter } from "./router";
import { createRpcMiddleware } from "./rpc-middleware";
import type { RpcContext } from "./context";
import {
  ExpenseAlreadyVoidedError,
  ExpenseInvalidAmountError,
  ExpenseNotFoundError,
} from "../modules/expenses/expenses.types";
import { ProjectCostService } from "../modules/project-cost/project-cost.service";
import { EmployeeModule } from "../modules/workforce/employee.module";
import { SqliteEmployeeRepository } from "../modules/workforce/adapters/employee.repository";
import { SqliteRoleRepository } from "../modules/workforce/adapters/role.repository";
import { RoleModule } from "../modules/rbac/role.module";
import { InMemoryRoleRepository } from "../modules/rbac/adapters/in-memory-role.repository";
import { DEFAULT_ROLE_PERMISSIONS } from "../modules/rbac/role-seeds";
import { createPaymentModule } from "../modules/payment/payment.module";
import { createInMemoryPaymentRepository } from "../modules/payment/adapters/in-memory-payment.repository";
import { PaymentNotFoundError } from "../modules/payment/payment.types";
import { InvoiceModule } from "../modules/invoice/invoice.module";
import { createInMemoryInvoiceRepository } from "../modules/invoice/adapters/in-memory-invoice.repository";
import { paymentContract, projectCostSchema } from "@tuari/contracts";

function expectSuccess<T extends { success: boolean }>(result: T): Extract<T, { success: true }> {
  expect(result.success).toBe(true);
  return result as Extract<T, { success: true }>;
}

type RpcClient = ReturnType<typeof createRouterClient<never, never>>

describe("RPC router", () => {
  const harnesses: Array<ReturnType<typeof createInMemoryCompanyHarness>> = [];
  const inventoryDbs: Database.Database[] = [];

  afterEach(() => {
    while (harnesses.length > 0) {
      harnesses.pop()?.close();
    }
    while (inventoryDbs.length > 0) {
      inventoryDbs.pop()?.close();
    }
  });

  const createHarness = () => {
    const harness = createInMemoryCompanyHarness();
    harnesses.push(harness);
    return harness;
  };

  /** Real InventoryService over a fresh legacy-schema in-memory DB (empty data). */
  const createEmptyInventoryService = () => {
    const inventoryDb = new Database(":memory:");
    for (const statement of schemaStatements) {
      inventoryDb.exec(statement);
    }
    inventoryDbs.push(inventoryDb);
    return new InventoryService(
      createInventoryRepository(inventoryDb),
      // Attachments are never written in these wiring tests; a bare path suffices.
      new InventoryAttachmentStorage(join(tmpdir(), "router-reports-attachments")),
    );
  };

  const authBootstrapService = {
    getSetupStatus: async () => ({ hasUsers: false, requiresSetupKey: false }),
    isBootstrapOwner: async () => true,
    bootstrapFirstUser: async () => ({
      success: true as const,
      message: "created",
      item: { id: "user-1", name: "Taylor", phone: "0612345678" },
    }),
  }

  const createTestRouter = (
    harness: ReturnType<typeof createHarness>,
    authOverrides?: Partial<typeof authBootstrapService>,
    recoveryKeyService: unknown = {},
    databaseKeyManager: unknown = {
      changeKey: () => ({ success: false, error: "Current encryption key is invalid" }),
    },
    databaseKeyPersister: unknown = {
      persistKey: () => ({ success: true } as const),
    },
    expensesOverrides: Record<string, unknown> = {},
    modules: { paymentModule?: unknown; invoiceModule?: unknown; financeService?: unknown; backupService?: unknown; backupFolderPersister?: unknown; inventoryService?: unknown; projectCostService?: unknown } = {},
  ) => {
    const { service, repository } = harness;
    const employeeRepository = new SqliteEmployeeRepository(repository);
    const roleRepository = new SqliteRoleRepository(repository);
    const employeeModule = new EmployeeModule({ employeeRepository, roleRepository });
    const invoiceRepository = {} as never;
    const invoiceDebtPort = {} as never;
    const paymentModule = (modules.paymentModule ?? {
      create: async () => ({ id: "", counterpartyType: "EXTERNAL_COUNTERPARTY", counterpartyId: "", paymentDate: "", paymentMethod: "CASH", totalAmount: 0, notes: null, actorUserId: null, actorLabel: null, transactionId: null, createdAt: "", updatedAt: "", allocations: [] }),
      findById: async () => null,
      listPaged: async () => ({ items: [], nextCursor: null, totalCount: 0 }),
      delete: async () => undefined,
    }) as never;
    const expensesModule = {
      create: async () => null,
      get: async () => null,
      list: async () => ({
        items: [],
        totals: { total: 0, count: 0, taggedToProject: 0, notTaggedToProject: 0, heldByWorkers: 0, workerCount: 0 },
        groupsByProject: [],
      }),
      update: async () => null,
      void: async () => null,
      ...expensesOverrides,
    } as never;
    const mutation = new WorkspaceMutationContext(repository);
    const rbacRoleRepository = new InMemoryRoleRepository();
    for (const seed of DEFAULT_ROLE_PERMISSIONS) {
      rbacRoleRepository.seed({
        id: `id-${seed.role.key}`,
        key: seed.role.key,
        name: seed.role.name,
        description: seed.role.description,
        isSystem: seed.role.isSystem,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        permissions: [...seed.permissions],
      });
    }
    const roleModule = new RoleModule({ repository: rbacRoleRepository });
    return createRouter({
      authBootstrapService: { ...authBootstrapService, ...authOverrides },
      companyService: service,
      workforceService: new WorkforceService(repository, repository, mutation),
      operationsService: new OperationsService(repository, repository, mutation),
      financeService: (modules.financeService ?? new FinanceService(repository, repository, mutation)) as never,
      inventoryService: (modules.inventoryService ?? createEmptyInventoryService()) as never,
      employeeModule,
      invoiceModule: (modules.invoiceModule ?? {}) as never,
      paymentModule,
      expensesModule,
      projectCostService: (modules.projectCostService ?? {
        getProjectCost: () => ({
          success: true,
          message: "ok",
          item: {
            projectId: "p-1",
            totalDzd: 0,
            parts: { expensesDzd: 0, salariesDzd: 0, stockDzd: 0, chargedMaterialsDzd: 0 },
            expenses: [],
            salaries: [],
            stock: [],
            materialMovements: [],
            parkedInventory: { totalDzd: 0, assets: [] },
          },
        }),
      }) as never,
      roleModule,
      recoveryKeyService: recoveryKeyService as never,
      updateService: {} as never,
      updateHistoryService: {} as never,
      databaseKeyManager: databaseKeyManager as never,
      databaseKeyPersister: databaseKeyPersister as never,
      backupService: (modules.backupService ?? {
        getStatus: () => ({
          lastSuccessAt: "2026-01-14T08:00:00.000Z",
          lastBackupPath: "/backups/2026-01-14",
          lastFailure: null,
          backupsRootPath: join(tmpdir(), "tuari-backups"),
          retention: { daily: 14, weekly: 8, monthly: 6 },
          lineageStatus: "ready",
        }),
        runDueBackup: async () => ({ status: "not-due" }),
        setBackupsRoot: () => {},
        confirmLineage: () => ({ success: true }),
      }) as never,
      backupFolderPersister: (modules.backupFolderPersister ?? {
        persistBackupsRoot: () => ({ success: true, persisted: true }),
      }) as never,
    } as never);
  }

  const currentUser = {
    id: "user-1",
    name: "Taylor",
    phone: "0612345678",
    permissions: [
      "employees:create",
      "employees:read",
      "employees:update",
      "employees:delete",
      "projects:create",
      "projects:read",
      "projects:update",
      "projects:delete",
      "warehouses:create",
      "warehouses:read",
      "warehouses:update",
      "warehouses:delete",
      "inventory:create",
      "inventory:read",
      "inventory:update",
      "inventory:delete",
      "inventory:transfer",
      "debts:create",
      "debts:read",
      "debts:update",
      "debts:settle",
      "invoices:create",
      "invoices:read",
      "invoices:update",
      "invoices:delete",
      "payments:create",
      "payments:read",
      "payments:update",
      "payments:delete",
      "expenses:create",
      "expenses:read",
      "expenses:update",
      "expenses:delete",
    ],
    version: "0.0.0",
  };

  // The session contract schema strips internal fields like permissions
  const sessionUser = {
    id: currentUser.id,
    name: currentUser.name,
    phone: currentUser.phone,
    version: currentUser.version,
  };

  const createContext = (user: typeof currentUser | null = currentUser): RpcContext => ({
    headers: new Headers({ cookie: "session=token" }),
    resolveCurrentUser: vi.fn().mockResolvedValue(user),
  });

  const createClient = (router: unknown, context: RpcContext): unknown =>
    createRouterClient(router, { context: context as never }) as unknown;

  it("returns the resolved current user for the session procedure", async () => {
    const harness = createHarness();
    const { service } = harness;
    const router = createTestRouter(harness)
    const context = createContext();
    const client = createClient(router, context);

    await expect(client.session()).resolves.toEqual({
      user: sessionUser,
    });
    expect(context.resolveCurrentUser).toHaveBeenCalledTimes(1);
  });

  it("reports whether the first auth user has already been created", async () => {
    const harness = createHarness();
    const { service } = harness;
    const router = createTestRouter(harness)
    const client = createRouterClient(router, { context: createContext(null) as never });

    await expect(client.authSetupStatus()).resolves.toEqual({ hasUsers: false, requiresSetupKey: false });
  });

  it("keeps public health checks unauthenticated", async () => {
    const harness = createHarness();
    const { service } = harness;
    const router = createTestRouter(harness)
    const context = createContext();
    const client = createClient(router, context);

    await expect(client.health()).resolves.toMatchObject({ status: "ok" });
    expect(context.resolveCurrentUser).not.toHaveBeenCalled();
  });

  it("rejects protected procedures when no session exists", async () => {
    const harness = createHarness();
    const { service } = harness;
    const router = createTestRouter(harness)
    const client = createRouterClient(router, { context: createContext(null) as never });

    await expect(client.rolesList()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("returns the backup status to an authenticated admin", async () => {
    const harness = createHarness();
    const router = createTestRouter(harness);
    const client = createRouterClient(router, { context: createContext() as never });

    await expect(client.backupStatus()).resolves.toEqual({
      lastSuccessAt: "2026-01-14T08:00:00.000Z",
      lastBackupPath: "/backups/2026-01-14",
      lastFailure: null,
      backupsRootPath: join(tmpdir(), "tuari-backups"),
      retention: { daily: 14, weekly: 8, monthly: 6 },
      lineageStatus: "ready",
    });
  });

  it("accepts lineage intent only from an authenticated bootstrap owner", async () => {
    const harness = createHarness();
    const confirmLineage = vi.fn(() => ({ success: true as const }));
    const backupService = {
      getStatus: () => ({ lastSuccessAt: null, lastBackupPath: null, lastFailure: null, backupsRootPath: "/backups", retention: { daily: 14, weekly: 8, monthly: 6 }, lineageStatus: "confirmation_required" }),
      runDueBackup: async () => ({ status: "not-due" as const }),
      setBackupsRoot: () => {},
      confirmLineage,
    };
    const router = createTestRouter(harness, undefined, {}, undefined, undefined, {}, { backupService });
    const owner = createRouterClient(router, { context: createContext() as never }) as AppClient;
    await expect(owner.confirmWorkspaceLineage({ intent: "independent-copy" })).resolves.toEqual({ success: true, lineageStatus: "ready" });
    expect(confirmLineage).toHaveBeenCalledWith("independent-copy");

    const nonOwnerRouter = createTestRouter(harness, { isBootstrapOwner: async () => false }, {}, undefined, undefined, {}, { backupService });
    const nonOwner = createRouterClient(nonOwnerRouter, { context: createContext() as never }) as AppClient;
    await expect(nonOwner.confirmWorkspaceLineage({ intent: "continue" })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    const anonymous = createRouterClient(router, { context: createContext(null) as never }) as AppClient;
    await expect(anonymous.confirmWorkspaceLineage({ intent: "continue" })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("rejects the backup status without a session", async () => {
    const harness = createHarness();
    const router = createTestRouter(harness);
    const client = createRouterClient(router, { context: createContext(null) as never });

    await expect(client.backupStatus()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("saves a valid backup folder and reports it", async () => {
    const harness = createHarness();
    const router = createTestRouter(harness);
    const client = createRouterClient(router, { context: createContext() as never });

    const result = await client.setBackupsRoot({ path: tmpdir() });

    expect(result).toEqual({ success: true, path: tmpdir(), persisted: true });
  });

  it("rejects a backup folder that is a file, naming the problem", async () => {
    const harness = createHarness();
    const router = createTestRouter(harness);
    const client = createRouterClient(router, { context: createContext() as never });

    const result = await client.setBackupsRoot({ path: join(process.cwd(), "package.json") });

    expect(result.success).toBe(false);
    expect(result.error).toContain("not a folder");
    expect(result).toHaveProperty("reason", "not_directory");
  });

  it("rejects the backup folder without a session", async () => {
    const harness = createHarness();
    const router = createTestRouter(harness);
    const client = createRouterClient(router, { context: createContext(null) as never });

    await expect(client.setBackupsRoot({ path: tmpdir() })).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
  });

  it("allows non-admin users with RBAC permission to create employees", async () => {
    const harness = createHarness();
    const { service, roleIds } = harness;
    const router = createTestRouter(harness, { isBootstrapOwner: async () => false })
    const client = createRouterClient(router, { context: createContext() as never });

    const result = await client.employeesCreate({
      firstName: "Nora",
      lastName: "Kaci",
      phone: "0612345690",
      roleId: roleIds.worker,
      status: "ACTIVE",
    });
    expect(result.success).toBe(true);
  });

  it("requires employee permissions for approved earning reads and writes", async () => {
    const harness = createHarness();
    const router = createTestRouter(harness, { isBootstrapOwner: async () => false });
    const noPermissionClient = createRouterClient(router, {
      context: createContext({ ...currentUser, permissions: [] }) as never,
    });
    const anonymousClient = createRouterClient(router, { context: createContext(null) as never });

    await expect(anonymousClient.employeeEarningsList()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(noPermissionClient.employeeEarningsApprove({
      employeeId: "employee-1",
      requestId: "d0f2fd98-5ca5-49ae-9074-b139df26614d",
      periodStart: "2026-04-01T00:00:00.000Z",
      periodEnd: "2026-04-02T00:00:00.000Z",
      currencyCode: "DZD",
      totalAmount: "1.00",
      unallocatedAmount: "1.00",
      segments: [],
    })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("rejects employee creation when user lacks employees:create permission", async () => {
    const harness = createHarness();
    const { service, roleIds } = harness;
    const router = createTestRouter(harness, { isBootstrapOwner: async () => false })
    const noPermsUser = { ...currentUser, permissions: [] as string[] };
    const client = createRouterClient(router, { context: createContext(noPermsUser) as never });

    await expect(
      client.employeesCreate({
        firstName: "Nora",
        lastName: "Kaci",
        phone: "0612345690",
        roleId: roleIds.worker,
        status: "ACTIVE",
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("covers CRUD and assignment flows with typed business-rule failures", async () => {
    const harness = createHarness();
    const { service, roleIds } = harness;
    const router = createTestRouter(harness)
    const client = createRouterClient(router, { context: createContext() as never });

    const manager = expectSuccess(await client.employeesCreate({
      firstName: "Mourad",
      lastName: "Saadi",
      phone: "0612345601",
      roleId: roleIds.projectManager,
      status: "ACTIVE",
    }));
    const worker = expectSuccess(await client.employeesCreate({
      firstName: "Nora",
      lastName: "Kaci",
      phone: "0612345602",
      roleId: roleIds.worker,
      status: "ACTIVE",
    }));
    const warehouseManager = expectSuccess(await client.employeesCreate({
      firstName: "Rania",
      lastName: "Bouzid",
      phone: "0612345603",
      roleId: roleIds.warehouseManager,
      status: "ACTIVE",
    }));

    const project = expectSuccess(await client.projectsCreate({
      name: "North Site",
      managerId: manager.item.id,
      status: "ACTIVE",
    }));
    const warehouse = expectSuccess(await client.warehousesCreate({
      name: "Main Warehouse",
      managerId: warehouseManager.item.id,
      status: "ACTIVE",
    }));

    const managerAssignment = expectSuccess(await client.managerAssignmentsCreate({
      workerId: worker.item.id,
      managerId: manager.item.id,
      status: "ACTIVE",
    }));
    expect(managerAssignment.item.actorUserId).toBe(currentUser.id)
    expect(managerAssignment.item.transactionId).toMatch(/[0-9a-f-]{36}/)

    const duplicateManagerAssignment = await client.managerAssignmentsCreate({
      workerId: worker.item.id,
      managerId: manager.item.id,
      status: "ACTIVE",
    });
    expect(duplicateManagerAssignment).toEqual({
      success: false,
      error: {
        code: "CONFLICT",
        message: "هذا العامل مرتبط حاليًا بمدير نشط بالفعل.",
        fieldErrors: [
          {
            field: "workerId",
            message: "هذا العامل مرتبط حاليًا بمدير نشط بالفعل.",
          },
        ],
      },
    });

    const wrongProject = expectSuccess(await client.projectsCreate({
      name: "Wrong Manager Project",
      managerId: null,
      status: "ACTIVE",
    }));

    const invalidProjectAssignment = await client.projectAssignmentsCreate({
      employeeId: worker.item.id,
      projectId: wrongProject.item.id,
      status: "ACTIVE",
    });
    expect(invalidProjectAssignment).toEqual({
      success: false,
      error: {
        code: "BUSINESS_RULE",
        message: "يجب أن يكون المشروع النشط ضمن مشاريع المدير النشط للعامل.",
        fieldErrors: [
          {
            field: "projectId",
            message: "يجب أن يكون المشروع النشط ضمن مشاريع المدير النشط للعامل.",
          },
        ],
      },
    });

    const projectAssignment = expectSuccess(await client.projectAssignmentsCreate({
      employeeId: worker.item.id,
      projectId: project.item.id,
      status: "ACTIVE",
    }));

    await expect(client.rolesList()).resolves.toMatchObject({
      items: expect.arrayContaining([
        expect.objectContaining({ id: roleIds.worker, key: "worker" }),
      ]),
    });
    await expect(client.employeesList()).resolves.toMatchObject({
      items: expect.arrayContaining([
        expect.objectContaining({ id: worker.item.id, phone: "0612345602" }),
      ]),
    });
    await expect(client.employeesListPaged({ limit: 10 })).resolves.toMatchObject({
      items: expect.arrayContaining([
        expect.objectContaining({ id: worker.item.id, phone: "0612345602" }),
      ]),
      hasMore: false,
    });
    // Server-side search (issue #183): matches by name or phone across all
    // records, and `total` reflects the whole filtered set.
    await expect(
      client.employeesListPaged({ limit: 10, search: "kaci" }),
    ).resolves.toMatchObject({
      items: [expect.objectContaining({ id: worker.item.id, phone: "0612345602" })],
      total: 1,
      hasMore: false,
    });
    await expect(
      client.employeesListPaged({ limit: 10, search: "0612345603" }),
    ).resolves.toMatchObject({
      items: [expect.objectContaining({ id: warehouseManager.item.id })],
      total: 1,
      hasMore: false,
    });
    await expect(
      client.employeesListPaged({ limit: 10, search: "no-such-person" }),
    ).resolves.toMatchObject({ items: [], total: 0, hasMore: false });
    // The search term is bounded by the contract (max 120 chars): a 120-char
    // term is accepted (and matches nothing), a 121-char term is rejected.
    await expect(
      client.employeesListPaged({ limit: 10, search: "x".repeat(120) }),
    ).resolves.toMatchObject({ items: [], total: 0, hasMore: false });
    await expect(
      client.employeesListPaged({ limit: 10, search: "x".repeat(121) }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(client.projectsList()).resolves.toMatchObject({
      items: expect.arrayContaining([
        expect.objectContaining({ id: project.item.id, managerId: manager.item.id }),
      ]),
    });
    await expect(client.warehousesList()).resolves.toMatchObject({
      items: expect.arrayContaining([
        expect.objectContaining({
          id: warehouse.item.id,
          managerId: warehouseManager.item.id,
        }),
      ]),
    });

    const endProjectAssignment = expectSuccess(await client.projectAssignmentsEnd({
      id: projectAssignment.item.id,
    }));

    const endManagerAssignment = expectSuccess(await client.managerAssignmentsEnd({
      id: managerAssignment.item.id,
    }));
    expect(endProjectAssignment.item.status).toBe("ENDED");
    expect(endManagerAssignment.item.status).toBe("ENDED");
  });

  it("creates employee batches atomically through the RPC contract", async () => {
    const harness = createHarness();
    const { service, roleIds } = harness;
    const router = createTestRouter(harness)
    const client = createRouterClient(router, { context: createContext() as never });

    const manager = expectSuccess(await client.employeesCreate({
      firstName: "Mourad",
      lastName: "Saadi",
      phone: "0612345620",
      roleId: roleIds.projectManager,
      status: "ACTIVE",
    }));
    const project = expectSuccess(await client.projectsCreate({
      name: "Batch Project",
      managerId: manager.item.id,
      status: "ACTIVE",
    }));

    const batch = expectSuccess(await client.employeesBatchCreate({
      employees: [
        {
          firstName: "Nora",
          lastName: "Kaci",
          phone: "0612345621",
          roleId: roleIds.worker,
          status: "ACTIVE",
          managerId: manager.item.id,
          projectId: project.item.id,
        },
        {
          firstName: "Rania",
          lastName: "Bouzid",
          phone: "0612345622",
          roleId: roleIds.warehouseManager,
          status: "ACTIVE",
        },
      ],
    }));

    expect(batch.item.employees).toHaveLength(2);
    expect(batch.item.managerAssignments).toHaveLength(1);
    expect(batch.item.managerAssignments[0]?.managerId).toBe(manager.item.id);

    await expect(client.managerAssignmentsList()).resolves.toMatchObject({
      items: expect.arrayContaining([
        expect.objectContaining({ managerId: manager.item.id, status: "ACTIVE" }),
      ]),
    });
  });

  it("deletes an employee through the RPC contract", async () => {
    const harness = createHarness();
    const { service, roleIds } = harness;
    const router = createTestRouter(harness)
    const client = createRouterClient(router, { context: createContext() as never });

    const worker = expectSuccess(await client.employeesCreate({
      firstName: "Nora",
      lastName: "Kaci",
      phone: "0612345626",
      roleId: roleIds.worker,
      status: "ACTIVE",
    }));

    await expect(client.employeesDelete({ id: worker.item.id })).resolves.toEqual({
      success: true,
      message: "تم حذف العامل نهائيًا بنجاح.",
    });

    await expect(client.employeesList()).resolves.toMatchObject({
      items: expect.not.arrayContaining([expect.objectContaining({ id: worker.item.id })]),
    });
  });

  it("rejects deleting an employee with existing work links", async () => {
    const harness = createHarness();
    const { service, roleIds } = harness;
    const router = createTestRouter(harness)
    const client = createRouterClient(router, { context: createContext() as never });

    const manager = expectSuccess(await client.employeesCreate({
      firstName: "Mourad",
      lastName: "Saadi",
      phone: "0612345625",
      roleId: roleIds.projectManager,
      status: "ACTIVE",
    }));
    const worker = expectSuccess(await client.employeesCreate({
      firstName: "Nora",
      lastName: "Kaci",
      phone: "0612345628",
      roleId: roleIds.worker,
      status: "ACTIVE",
    }));
    const project = expectSuccess(await client.projectsCreate({
      name: "Delete Flow",
      managerId: manager.item.id,
      status: "ACTIVE",
    }));

    await client.managerAssignmentsCreate({
      workerId: worker.item.id,
      managerId: manager.item.id,
      status: "ACTIVE",
    });
    await client.projectAssignmentsCreate({
      employeeId: worker.item.id,
      projectId: project.item.id,
      status: "ACTIVE",
    });

    await expect(client.employeesDelete({ id: worker.item.id })).resolves.toEqual({
      success: false,
      error: {
        code: "BUSINESS_RULE",
        message: "لا يمكن حذف العامل نهائيًا لأنه مرتبط بسجل عمل أو بإدارة قائمة. استخدم إنهاء بدلًا من ذلك.",
        fieldErrors: [],
      },
    });
  });

  it("creates warehouse assignments through the RPC contract", async () => {
    const harness = createHarness();
    const { service, roleIds } = harness;
    const router = createTestRouter(harness)
    const client = createRouterClient(router, { context: createContext() as never });

    const employee = expectSuccess(await client.employeesCreate({
      firstName: "Rania",
      lastName: "Bouzid",
      phone: "0612345631",
      roleId: roleIds.warehouseManager,
      status: "ACTIVE",
    }));
    const warehouse = expectSuccess(await client.warehousesCreate({
      name: "Ops Warehouse",
      status: "ACTIVE",
      managerId: null,
    }));

    const assignment = expectSuccess(await client.warehouseAssignmentsCreate({
      employeeId: employee.item.id,
      warehouseId: warehouse.item.id,
      status: "ACTIVE",
    }));

    expect(assignment.item.warehouseId).toBe(warehouse.item.id);
  });

  it("assigns employee workplace atomically through the RPC contract", async () => {
    const harness = createHarness();
    const { service, roleIds } = harness;
    const router = createTestRouter(harness)
    const client = createRouterClient(router, { context: createContext() as never });

    const manager = expectSuccess(await client.employeesCreate({
      firstName: "Mourad",
      lastName: "Saadi",
      phone: "0612345634",
      roleId: roleIds.projectManager,
      status: "ACTIVE",
    }));
    const employee = expectSuccess(await client.employeesCreate({
      firstName: "Rania",
      lastName: "Bouzid",
      phone: "0612345635",
      roleId: roleIds.worker,
      status: "ACTIVE",
    }));
    const project = expectSuccess(await client.projectsCreate({
      name: "Ops Project 2",
      managerId: manager.item.id,
      status: "ACTIVE",
    }));

    await expect(
      client.employeesAssignWorkplace({
        employeeId: employee.item.id,
        managerId: manager.item.id,
        nextType: "PROJECT",
        projectId: project.item.id,
      }),
    ).resolves.toEqual({ success: true, message: "تم تحديث مكان العمل بنجاح." });
  });

  it("syncs managed projects through the RPC contract", async () => {
    const harness = createHarness();
    const { service, roleIds } = harness;
    const router = createTestRouter(harness)
    const client = createRouterClient(router, { context: createContext() as never });

    const manager = expectSuccess(await client.employeesCreate({
      firstName: "Mourad",
      lastName: "Saadi",
      phone: "0612345638",
      roleId: roleIds.projectManager,
      status: "ACTIVE",
    }));
    const project = expectSuccess(await client.projectsCreate({
      name: "Managed Project",
      status: "ACTIVE",
      managerId: null,
    }));

    await expect(
      client.employeesSyncManagedProjects({
        employeeId: manager.item.id,
        projectIds: [project.item.id],
      }),
    ).resolves.toEqual({ success: true, message: "تم تحديث المشاريع المُدارة بنجاح." });
  });

  it("lists grouped system log rows through the RPC contract", async () => {
    const harness = createHarness();
    const { service, roleIds } = harness;
    const router = createTestRouter(harness)
    const client = createRouterClient(router, { context: createContext() as never });

    const manager = expectSuccess(await client.employeesCreate({
      firstName: "Mourad",
      lastName: "Saadi",
      phone: "0612345662",
      roleId: roleIds.projectManager,
      status: "ACTIVE",
    }));
    const employee = expectSuccess(await client.employeesCreate({
      firstName: "Rania",
      lastName: "Bouzid",
      phone: "0612345663",
      roleId: roleIds.worker,
      status: "ACTIVE",
    }));
    const project = expectSuccess(await client.projectsCreate({
      name: "System Log Project",
      managerId: manager.item.id,
      status: "ACTIVE",
    }));

    await client.employeesAssignWorkplace({
      employeeId: employee.item.id,
      managerId: manager.item.id,
      nextType: "PROJECT",
      projectId: project.item.id,
    })

    await expect(client.systemLogList()).resolves.toMatchObject({
      items: expect.arrayContaining([
        expect.objectContaining({
          actorUserId: currentUser.id,
          summary: expect.any(String),
        }),
      ]),
    })
  })

  it("covers external counterparty and debt flows through the RPC contract", async () => {
    const harness = createHarness();
    const { service, roleIds } = harness;
    const router = createTestRouter(harness)
    const client = createRouterClient(router, { context: createContext() as never })

    const worker = expectSuccess(
      await client.employeesCreate({
        firstName: "Debt",
        lastName: "Worker",
        phone: "0612345674",
        roleId: roleIds.worker,
        status: "ACTIVE",
      }),
    )

    const internalAccount = expectSuccess(
      await client.debtAccountsCreate({
        partyType: "INTERNAL_WORKER",
        workerId: worker.item.id,
        direction: "PAYABLE",
        openingBalanceDzd: 1000,
      }),
    )

    expect(internalAccount.item.actorUserId).toBe(currentUser.id)

    const externalCounterparty = expectSuccess(
      await client.externalCounterpartiesCreate({
        fullName: "مقاول خارجي",
        phoneNumber: "0612345675",
        note: "تعامل أول",
      }),
    )

    const externalAccount = expectSuccess(
      await client.debtAccountsCreate({
        partyType: "EXTERNAL_COUNTERPARTY",
        externalCounterpartyId: externalCounterparty.item.id,
        direction: "PAYABLE",
      }),
    )

    const secondWorkerMutation = expectSuccess(
      await client.debtAccountsCreate({
        partyType: "INTERNAL_WORKER",
        workerId: worker.item.id,
        direction: "PAYABLE",
        openingBalanceDzd: 300,
      }),
    )

    const thirdWorkerMutation = expectSuccess(
      await client.debtAccountsCreate({
        partyType: "INTERNAL_WORKER",
        workerId: worker.item.id,
        direction: "PAYABLE",
        openingBalanceDzd: 500,
      }),
    )

    expect(secondWorkerMutation.item.id).toBe(internalAccount.item.id)
    expect(thirdWorkerMutation.item.id).toBe(internalAccount.item.id)

    expect((await client.debtAccountsList({ workerId: worker.item.id })).items).toHaveLength(1)

    const payment = expectSuccess(
      await client.debtEntriesCreate({
        debtAccountId: internalAccount.item.id,
        entryType: "PAYMENT",
        signedAmountDzd: -250,
        note: "دفعة جزئية",
      }),
    )
    expect(payment.item.balanceAfterDzd).toBe(1550)

    const settlement = expectSuccess(await client.debtAccountsSettle({ id: internalAccount.item.id }))
    expect(settlement.item.entryType).toBe("SETTLEMENT")
    expect(settlement.item.balanceAfterDzd).toBe(0)

    await expect(client.debtEntriesList({ debtAccountId: internalAccount.item.id })).resolves.toMatchObject({
      items: expect.arrayContaining([
        expect.objectContaining({ entryType: "SETTLEMENT" }),
        expect.objectContaining({ entryType: "PAYMENT" }),
        expect.objectContaining({ entryType: "OPENING" }),
        expect.objectContaining({ entryType: "ADJUSTMENT", signedAmountDzd: 300 }),
        expect.objectContaining({ entryType: "ADJUSTMENT", signedAmountDzd: 500 }),
      ]),
    })

    const partyDetail = expectSuccess(
      await client.debtPartyDetail({
        partyType: "INTERNAL_WORKER",
        workerId: worker.item.id,
      }),
    )
    expect(partyDetail.item.debtAccounts).toHaveLength(1)

    await expect(client.debtsSummary()).resolves.toMatchObject({
      parties: expect.arrayContaining([
        expect.objectContaining({ workerId: worker.item.id, openDebtCasesCount: 0, settledDebtCasesCount: 1 }),
      ]),
      debtAccounts: expect.arrayContaining([
        expect.objectContaining({ accountId: internalAccount.item.id, balanceLabel: "مسوّى" }),
        expect.objectContaining({ accountId: externalAccount.item.id, displayName: "مقاول خارجي" }),
      ]),
    })

    await expect(client.systemLogList()).resolves.toMatchObject({
      items: expect.arrayContaining([
        expect.objectContaining({ actionType: "DEBT_SETTLED" }),
      ]),
    })
  })

  it("consumes and revokes recovery keys through the RPC contract (derived inputs)", async () => {
    const harness = createHarness();
    const consumeKey = vi.fn().mockReturnValue(true);
    const revokeKey = vi.fn().mockReturnValue(true);
    const router = createTestRouter(harness, undefined, { consumeKey, revokeKey });
    const client = createRouterClient(router, { context: createContext() as never });

    await expect(
      client.consumeRecoveryKey({ key: "a1b2-c3d4-e5f6" }),
    ).resolves.toEqual({ success: true });
    expect(consumeKey).toHaveBeenCalledWith("a1b2-c3d4-e5f6");

    await expect(
      client.revokeRecoveryKey({ keyId: "key-1" }),
    ).resolves.toEqual({ success: true });
    expect(revokeKey).toHaveBeenCalledWith("key-1");

    // #221: the wire contract trims copied keys before the handler sees them,
    // so a key pasted with accidental surrounding whitespace still matches.
    await expect(
      client.consumeRecoveryKey({ key: "  a1b2-c3d4-e5f6  " }),
    ).resolves.toEqual({ success: true });
    expect(consumeKey).toHaveBeenLastCalledWith("a1b2-c3d4-e5f6");

    await expect(
      client.revokeRecoveryKey({ keyId: "  key-1  " }),
    ).resolves.toEqual({ success: true });
    expect(revokeKey).toHaveBeenLastCalledWith("key-1");
  });

  it("returns the recovery key pool status through the wire contract (getRecoveryKeyPool passthrough)", async () => {
    const harness = createHarness();
    // Real service on a stubbed RecoveryKeyPort: the pool-status shape that
    // flows out is produced by service logic (counts derived from the records),
    // so the assertion pins both the passthrough and the ORPC output schema.
    const records = [
      { id: "key-1", prefix: "a1b2", keyHash: "h1", status: "AVAILABLE", consumedAt: null, revokedAt: null, createdAt: "2026-01-01T00:00:00.000Z" },
      { id: "key-2", prefix: "c3d4", keyHash: "h2", status: "CONSUMED", consumedAt: "2026-01-02T00:00:00.000Z", revokedAt: null, createdAt: "2026-01-01T00:00:00.000Z" },
      { id: "key-3", prefix: "e5f6", keyHash: "h3", status: "REVOKED", consumedAt: null, revokedAt: "2026-01-03T00:00:00.000Z", createdAt: "2026-01-01T00:00:00.000Z" },
    ];
    const listAllKeys = vi.fn()
      .mockResolvedValueOnce(records)
      // Zero-available boundary: all keys consumed/revoked.
      .mockResolvedValueOnce([
        { id: "key-1", prefix: "a1b2", keyHash: "h1", status: "CONSUMED", consumedAt: "2026-01-02T00:00:00.000Z", revokedAt: null, createdAt: "2026-01-01T00:00:00.000Z" },
        { id: "key-2", prefix: "c3d4", keyHash: "h2", status: "REVOKED", consumedAt: null, revokedAt: "2026-01-03T00:00:00.000Z", createdAt: "2026-01-01T00:00:00.000Z" },
      ]);
    const recoveryKeyService = new RecoveryKeyService({
      insertKey: vi.fn(),
      findKeyById: vi.fn(),
      findKeyByHash: vi.fn(),
      updateKeyStatus: vi.fn(),
      countAvailableKeys: vi.fn(),
      listAllKeys,
      withTransaction: vi.fn(),
    });
    const router = createTestRouter(harness, undefined, recoveryKeyService);
    const client = createRouterClient(router, { context: createContext() as never });

    await expect(client.getRecoveryKeyPool()).resolves.toEqual({
      availableCount: 1,
      totalCount: 3,
      maxPoolSize: 5,
      maskedKeys: [
        { id: "key-1", prefix: "a1b2", status: "AVAILABLE" },
        { id: "key-2", prefix: "c3d4", status: "CONSUMED" },
        { id: "key-3", prefix: "e5f6", status: "REVOKED" },
      ],
    });

    // Zero-available boundary resolves through recoveryKeyPoolStatusSchema
    // (nonnegative counts, empty-ish maskedKeys).
    await expect(client.getRecoveryKeyPool()).resolves.toEqual({
      availableCount: 0,
      totalCount: 2,
      maxPoolSize: 5,
      maskedKeys: [
        { id: "key-1", prefix: "a1b2", status: "CONSUMED" },
        { id: "key-2", prefix: "c3d4", status: "REVOKED" },
      ],
    });
    expect(listAllKeys).toHaveBeenCalledTimes(2);
  });

  it("returns generated recovery keys through the wire contract (generateRecoveryKeys passthrough)", async () => {
    const harness = createHarness();
    // Stubbed port reports an empty pool; the real service generates
    // INITIAL_KEY_COUNT (3) keys inside withTransaction and the handler wraps
    // them as { keys }, which must satisfy generatedRecoveryKeysSchema.
    const insertKey = vi.fn();
    const stubPort = {
      insertKey,
      findKeyById: vi.fn(),
      findKeyByHash: vi.fn(),
      updateKeyStatus: vi.fn(),
      // First call: empty pool → 3 generated. Second: full pool → none.
      countAvailableKeys: vi.fn().mockResolvedValueOnce(0).mockResolvedValueOnce(5),
      listAllKeys: vi.fn().mockResolvedValue([]),
      withTransaction: vi.fn(async (run) => run(stubPort)),
    };
    const recoveryKeyService = new RecoveryKeyService(stubPort);
    const router = createTestRouter(harness, undefined, recoveryKeyService);
    const client = createRouterClient(router, { context: createContext() as never });

    const result = await client.generateRecoveryKeys();
    expect(result.keys).toHaveLength(3);
    for (const k of result.keys) {
      expect(k.key).toMatch(/^[0-9a-f]{6}-[0-9a-f]{6}-[0-9a-f]{6}$/);
      expect(k.prefix).toMatch(/^[0-9a-f]{4}$/);
      expect(k.createdAt).toBeTruthy();
    }
    expect(insertKey).toHaveBeenCalledTimes(3);

    // Full-pool boundary: { keys: [] } resolves through generatedRecoveryKeysSchema.
    await expect(client.generateRecoveryKeys()).resolves.toEqual({ keys: [] });
    expect(insertKey).toHaveBeenCalledTimes(3);
  });

  it("rejects invalid auth bootstrap input at the wire contract", async () => {
    const harness = createHarness();
    const bootstrapFirstUser = vi.fn();
    const router = createTestRouter(harness, { bootstrapFirstUser: bootstrapFirstUser as never });
    const client = createRouterClient(router, { context: createContext(null) as never });

    // BAD_REQUEST proves the authBootstrapInputSchema gate fired before the
    // handler — the service-level validation is defense-in-depth only.
    await expect(
      client.authBootstrap({ name: "", phone: "   ", password: "" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(bootstrapFirstUser).not.toHaveBeenCalled();
  });

  it("rate-limits the unauthenticated authBootstrap setup-secret endpoint (#175)", async () => {
    const harness = createHarness();
    const bootstrapFirstUser = vi.fn(async () => ({
      success: true as const,
      message: "created",
      item: { id: "user-1", name: "Taylor", phone: "0612345678", version: "0.0.0" },
    }));
    const router = createTestRouter(harness, { bootstrapFirstUser: bootstrapFirstUser as never });
    const client = createRouterClient(router, { context: createContext(null) as never });
    const validInput = {
      name: "Taylor",
      phone: "0612345678",
      password: "StrongPass123!",
      setupSecret: "setup-secret",
    };

    // 100 valid attempts fit the per-IP budget and reach the service.
    for (let i = 0; i < 100; i++) {
      await expect(client.authBootstrap(validInput)).resolves.toMatchObject({ success: true });
    }
    expect(bootstrapFirstUser).toHaveBeenCalledTimes(100);

    // The 101st is rejected by the per-IP limiter before touching the service,
    // defending the setup secret against online guessing.
    await expect(client.authBootstrap(validInput)).rejects.toMatchObject({
      code: "TOO_MANY_REQUESTS",
    });
    expect(bootstrapFirstUser).toHaveBeenCalledTimes(100);
  });

  it("attaches zod field issues to the wire-gate validation error", async () => {
    const harness = createHarness();
    const bootstrapFirstUser = vi.fn();
    const router = createTestRouter(harness, { bootstrapFirstUser: bootstrapFirstUser as never });
    const client = createRouterClient(router, { context: createContext(null) as never });

    // #278: the wire gate must keep the zod field paths + messages so the web
    // can surface the real field error instead of a generic fallback toast.
    // Pins code, message, and data.issues shape end-to-end (arrayContaining so
    // additional issues and zod-internal fields don't break the match).
    await expect(
      client.authBootstrap({ name: "", phone: "   ", password: "" }),
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "Input validation failed",
      data: {
        issues: expect.arrayContaining([
          expect.objectContaining({
            path: ["name"],
            message: expect.any(String),
          }),
        ]),
      },
    });
    expect(bootstrapFirstUser).not.toHaveBeenCalled();
  });

  it("rate-limits the recovery-key / DB-key rotation mutations (#175)", async () => {
    const harness = createHarness();
    const consumeKey = vi.fn(async () => true);
    const revokeKey = vi.fn(async () => true);
    const generateKeys = vi.fn(async () => []);
    const getPoolStatus = vi.fn(async () => ({
      availableCount: 0,
      totalCount: 0,
      maxPoolSize: 5,
      maskedKeys: [],
    }));
    const recoveryKeyService = { consumeKey, revokeKey, generateKeys, getPoolStatus };
    const router = createTestRouter(harness, {}, recoveryKeyService);
    const client = createRouterClient(router, { context: createContext() as never });

    // 100 authenticated consume calls fit the shared per-IP budget.
    for (let i = 0; i < 100; i++) {
      await expect(
        client.consumeRecoveryKey({ key: "a1b2-c3d4-e5f6" }),
      ).resolves.toMatchObject({ success: true });
    }
    expect(consumeKey).toHaveBeenCalledTimes(100);

    // The 101st is throttled client-side (the service is never reached), so a
    // compromised-but-active admin session cannot thrash the recovery/DB-key
    // rotation surface.
    await expect(
      client.consumeRecoveryKey({ key: "a1b2-c3d4-e5f6" }),
    ).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });
    expect(consumeKey).toHaveBeenCalledTimes(100);
  });

  it("rejects invalid recovery/DB key input at the wire contract", async () => {
    const harness = createHarness();
    const router = createTestRouter(harness);
    const client = createRouterClient(router, { context: createContext() as never });

    // ORPC input validation maps to an ORPCError with code BAD_REQUEST —
    // distinct from any handler-side throw (which would surface differently).
    await expect(client.consumeRecoveryKey({ key: "" })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    await expect(client.revokeRecoveryKey({ keyId: "" })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });

    // #221: whitespace-only keys are rejected at the wire gate after trimming.
    await expect(client.consumeRecoveryKey({ key: "   " })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    await expect(client.revokeRecoveryKey({ keyId: "   " })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });

    // #221: the DB-key half of the same gate — whitespace-only currentKey and
    // a newKey that is all spaces are rejected before any PRAGMA is built.
    await expect(
      client.changeDbEncryptionKey({ currentKey: "   ", newKey: "new-key-123" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      client.changeDbEncryptionKey({ currentKey: "old-key", newKey: "        " }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });

    // #234: invisible format chars (ZWSP) survive trim() — they are not
    // WhiteSpace — so a ZWSP-only key must be rejected at the wire gate, not
    // passed to the hash comparison / PRAGMA rekey.
    await expect(client.consumeRecoveryKey({ key: "\u200B" })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    await expect(client.revokeRecoveryKey({ keyId: "\u200B\u200B" })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    await expect(
      client.changeDbEncryptionKey({ currentKey: "old-key", newKey: "\u200B".repeat(8) }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    // currentKey is deliberately exempt from the blank/invisible rule: a key
    // that predates the rule (or any other key the user mistypes) must reach
    // the service, which PROVES it by re-opening the database. A rejected
    // wire request here would strand legacy keys with no rotation path.
    await expect(
      client.changeDbEncryptionKey({ currentKey: "\u200B", newKey: "new-key-123" }),
    ).resolves.toMatchObject({ success: false });
    await expect(
      client.changeDbEncryptionKey({ currentKey: "old key 2020", newKey: "new-key-123" }),
    ).resolves.toMatchObject({ success: false });
    await expect(
      client.changeDbEncryptionKey({ currentKey: "old\u00A0key", newKey: "new-key-123" }),
    ).resolves.toMatchObject({ success: false });

    // #334: invisible codepoints OUTSIDE Cf are rejected at the wire gate
    // too — combining marks (Mn), braille blank (U+2800, So) and invisible
    // control chars (Cc) render as nothing but pass min()/hash-compare.
    await expect(client.consumeRecoveryKey({ key: "\u0301\u0301" })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    await expect(client.consumeRecoveryKey({ key: "\u2800\u2800" })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    await expect(
      client.changeDbEncryptionKey({ currentKey: "old-key", newKey: "\u0001".repeat(8) }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    // Issue case 4: a mid-string NBSP survives trim() (edge-only) — the Zs
    // class is rejected anywhere, so it never becomes a rekey value.
    await expect(
      client.changeDbEncryptionKey({ currentKey: "old-key", newKey: "a1b2\u00A0c3d4e5f6" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    // Blank Hangul filler (U+3164) rides the same shared regex — rejected at
    // the wire too, so it can never become a rekey value.
    await expect(
      client.changeDbEncryptionKey({ currentKey: "old-key", newKey: "\u3164".repeat(8) }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("rejects financially invalid payment input at the wire contract", async () => {
    const harness = createHarness();
    const router = createTestRouter(harness);
    const client = createClient(router, createContext());

    // #289: the wire gate is the user-facing surface for the payment module
    // (no web/desktop UI calls these procedures yet). These pin the FULL path
    // (auth + permission + contract gate) so a future schema regression that
    // would let a phantom/negative payment through is caught end-to-end.
    const base = {
      counterpartyType: "EXTERNAL_COUNTERPARTY",
      counterpartyId: "11111111-1111-1111-1111-111111111111",
      paymentDate: "2026-06-25T10:00:00.000Z",
      paymentMethod: "CASH",
    };
    const invoiceId = "22222222-2222-2222-2222-222222222222";

    // Empty allocations — the #289 phantom-payment shape.
    await expect(
      client.paymentsCreate({ ...base, totalAmount: 5000, allocations: [] }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    // Zero total amount.
    await expect(
      client.paymentsCreate({ ...base, totalAmount: 0, allocations: [{ invoiceId, amount: 0 }] }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    // Negative allocation amount.
    await expect(
      client.paymentsCreate({ ...base, totalAmount: 5000, allocations: [{ invoiceId, amount: -5000 }] }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    // Non-positive page limits (the slice(0, -1) silent-drop shape) and
    // fractional limits (sqlite LIMIT datatype-mismatch 500).
    await expect(client.paymentsList({ limit: 0 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(client.paymentsList({ limit: -1 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(client.paymentsList({ limit: 2.5 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("rejects financially invalid expense input at the wire contract (issue #411)", async () => {
    const harness = createHarness();
    const router = createTestRouter(harness);
    const client = createClient(router, createContext());

    const base = {
      amount: 5000,
      expenseDate: "2026-10-03T10:00:00.000Z",
    };

    // Non-positive and unbounded amounts reuse the payment money rule.
    await expect(
      client.expensesCreate({ ...base, amount: 0 }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      client.expensesCreate({ ...base, amount: -1 }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      client.expensesCreate({ ...base, amount: Number.MAX_SAFE_INTEGER + 1 }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    // Blank free text is rejected, not stored as an empty string.
    await expect(
      client.expensesCreate({ ...base, whatFor: "   " }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    // A missing id / non-uuid id on read is a wire rejection.
    await expect(
      client.expensesGet({ id: "not-a-uuid" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });

    // The read path is reachable through auth + permission and returns the
    // list envelope; an unknown id maps to NOT_FOUND, not a crash.
    await expect(client.expensesList({})).resolves.toMatchObject({
      items: [],
      totals: { total: 0, count: 0 },
      groupsByProject: [],
    });
    await expect(
      client.expensesGet({ id: "11111111-1111-4111-8111-111111111111" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("maps a domain error thrown by an async expense handler to its ORPC code", async () => {
    const harness = createHarness();
    // withAudit must await the async rejection and throw the mapped wire error.
    const router = createTestRouter(harness, undefined, {}, undefined, undefined, {
      update: async () => {
        throw new ExpenseNotFoundError("11111111-1111-4111-8111-111111111111");
      },
    });
    const client = createClient(router, createContext());

    await expect(
      client.expensesUpdate({ id: "11111111-1111-4111-8111-111111111111", amount: 10 }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it.each([
    ["create", "expensesCreate", { amount: 10, expenseDate: "2026-10-03T10:00:00.000Z" }, new ExpenseInvalidAmountError(0), "BAD_REQUEST"],
    ["void", "expensesVoid", { id: "11111111-1111-4111-8111-111111111111" }, new ExpenseAlreadyVoidedError("11111111-1111-4111-8111-111111111111"), "CONFLICT"],
  ])("maps an async expense %s rejection through the audit resolver", async (method, procedure, input, error, code) => {
    const harness = createHarness();
    const operation = vi.fn(async () => { throw error; });
    const router = createTestRouter(harness, undefined, {}, undefined, undefined, {
      [method]: operation,
    });
    const client = createClient(router, createContext());

    await expect(client[procedure](input)).rejects.toMatchObject({ code, message: error.message });
    expect(operation).toHaveBeenCalledOnce();
  });

  it("serves the project cost through the wire contract and maps a missing project (issue #414)", async () => {
    const harness = createHarness();
    const projectCostService = new ProjectCostService({
      getProject: (id: string) => ({ id }),
      listProjectExpenses: () => [
        {
          id: "e-1",
          expenseDate: "2026-05-10T00:00:00.000Z",
          whatFor: "وقود",
          amount: "12500.00",
          responsibleWorkerId: null,
          responsibleWorkerName: null,
          sellerId: null,
          sellerName: null,
        },
      ],
      listProjectSalarySplits: () => [
        {
          earningId: "earning-1",
          segmentId: "segment-1",
          employeeId: "emp-1",
          employeeName: "كريم ب.",
          ordinal: 0,
          days: 25,
          amount: "36000.00",
          periodStart: "2026-05-01T00:00:00.000Z",
          periodEnd: "2026-05-31T00:00:00.000Z",
          approvedAt: "2026-05-31T00:00:00.000Z",
        },
      ],
      listProjectStockCharges: () => [
        { id: "c-1", assetUnitId: "a-1", assetName: "خلاطة", amount: "180000.00", placedAt: "2026-05-20T00:00:00.000Z" },
      ],
      listProjectMaterialMovements: () => [
        { id: "m-in", itemDefinitionId: "def-1", itemName: "إسمنت", unit: "كيس", quantity: "40", unitPrice: "850.0000", direction: "IN", occurredAt: "2026-05-20T00:00:00.000Z" },
        { id: "m-out", itemDefinitionId: "def-1", itemName: "إسمنت", unit: "كيس", quantity: "5", unitPrice: "850.0000", direction: "OUT", occurredAt: "2026-05-21T00:00:00.000Z" },
      ],
      getProjectParkedAssets: () => [
        { assetUnitId: "a-9", assetName: "رافعة", purchaseAmount: "500000.00" },
      ],
    });
    const router = createTestRouter(harness, undefined, {}, undefined, undefined, {}, { projectCostService });
    const client = createClient(router, createContext());

    // The whole populated response must satisfy the declared output schema —
    // not just the fields a toMatchObject spot-check happens to name.
    const response = expectSuccess(
      await client.projectCostGet({ projectId: "11111111-1111-4111-8111-111111111111" }),
    );
    // 12,500 + 36,000 + 180,000 + (40 − 5) × 850 = 258,250.
    expect(response.item.totalAmount).toBe("258250.00");
    expect(projectCostSchema.safeParse(response.item).success).toBe(true);
    expect(response.item.expenses).toHaveLength(1);
    expect(response.item.salaries).toHaveLength(1);
    expect(response.item.stock).toHaveLength(1);
    expect(response.item.materialMovements).toHaveLength(2);
    expect(response.item.parkedInventory.assets[0].assetUnitId).toBe("a-9");
    expect("consumables" in response.item.parkedInventory).toBe(false);

    const missingRouter = createTestRouter(harness, undefined, {}, undefined, undefined, {}, {
      projectCostService: new ProjectCostService({
        getProject: () => null,
        listProjectExpenses: () => [],
        listProjectSalarySplits: () => [],
        listProjectStockCharges: () => [],
        listProjectMaterialMovements: () => [],
        getProjectParkedAssets: () => [],
      }),
    });
    const missingClient = createClient(missingRouter, createContext());
    await expect(
      missingClient.projectCostGet({ projectId: "11111111-1111-4111-8111-111111111111" }),
    ).resolves.toMatchObject({ success: false, error: { code: "NOT_FOUND" } });
  });

  it("rejects out-of-bounds invoice paid values at the wire contract (issue #42)", async () => {
    const harness = createHarness();
    const router = createTestRouter(harness);
    const client = createClient(router, createContext());

    // #42: the web UI now mirrors these bounds (amount >= 0, percent 0-100);
    // pin the server side of the same rule so a contract-schema regression
    // cannot silently let a negative amount or >100 percent through. The wire
    // gate fires before any handler/middleware, so BAD_REQUEST with the exact
    // field issue path proves the bounds hold server-side.
    await expect(
      client.inventoryInvoiceGroupsCreate({ paidAmountDzd: -5 }),
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      data: {
        issues: expect.arrayContaining([
          expect.objectContaining({ path: ["paidAmountDzd"] }),
        ]),
      },
    });
    await expect(
      client.inventoryInvoiceGroupsCreate({ paidPercent: 150 }),
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      data: {
        issues: expect.arrayContaining([
          expect.objectContaining({ path: ["paidPercent"] }),
        ]),
      },
    });
    await expect(
      client.inventoryInvoiceGroupsCreate({ paidPercent: -1 }),
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      data: {
        issues: expect.arrayContaining([
          expect.objectContaining({ path: ["paidPercent"] }),
        ]),
      },
    });
  });

  it("forwards a failed recovery key consumption through the wire contract", async () => {
    const harness = createHarness();
    const router = createTestRouter(harness, undefined, {
      consumeKey: vi.fn().mockReturnValue(false),
      revokeKey: vi.fn().mockReturnValue(true),
    });
    const client = createRouterClient(router, { context: createContext() as never });

    await expect(
      client.consumeRecoveryKey({ key: "already-consumed" }),
    ).resolves.toEqual({ success: false });
  });

  it("returns a graceful failure when the db key change cannot be verified (derived input)", async () => {
    const harness = createHarness();
    const router = createTestRouter(harness);
    const client = createRouterClient(router, { context: createContext() as never });

    // databaseKeyManager defaults to a rejecting stub (changeKey → the wire
    // failure shape), so the handler returns the failure output from
    // changeDbKeyOutputSchema. The success leg is covered in the next test.
    await expect(
      client.changeDbEncryptionKey({ currentKey: "old-key", newKey: "new-key-123" }),
    ).resolves.toEqual({
      success: false,
      error: "Current encryption key is invalid",
      rekeyed: false,
    });
  });

  it("rekeys the database, persists the new key, and returns success through the wire contract", async () => {
    const harness = createHarness();
    const changeKey = vi.fn((_currentKey: string, _newKey: string) => ({ success: true } as const));
    const persistKey = vi.fn(() => ({ success: true } as const));
    const router = createTestRouter(harness, undefined, {}, { changeKey }, { persistKey });
    const client = createRouterClient(router, { context: createContext() as never });

    // The success leg of changeDbKeyOutputSchema ({ success: true }) is
    // validated through the wire: the port verifies the current key, runs the
    // rekey, and the discriminated-union output accepts the success member.
    // (The exact PRAGMA statements are pinned in the port's own unit tests.)
    await expect(
      client.changeDbEncryptionKey({ currentKey: "old-key", newKey: "new-key-123" }),
    ).resolves.toEqual({ success: true });
    expect(changeKey).toHaveBeenNthCalledWith(1, "old-key", "new-key-123");
    // After a successful rekey the new key must be persisted so a restart can
    // still open the database (issue #265).
    expect(persistKey).toHaveBeenNthCalledWith(1, "new-key-123");

    // A key containing a single quote is passed through untouched — the port
    // escapes it ('' doubling), not the handler.
    await expect(
      client.changeDbEncryptionKey({ currentKey: "old-key", newKey: "new-key-'quoted'" }),
    ).resolves.toEqual({ success: true });
    expect(changeKey).toHaveBeenLastCalledWith("old-key", "new-key-'quoted'");
    expect(persistKey).toHaveBeenLastCalledWith("new-key-'quoted'");
  });

  it("surfaces a persistence failure honestly after a successful rekey", async () => {
    const harness = createHarness();
    const changeKey = vi.fn(() => ({ success: true } as const));
    const persistKey = vi.fn(() => ({
      success: false as const,
      error: "Failed to persist database encryption key",
    }));
    const router = createTestRouter(harness, undefined, {}, { changeKey }, { persistKey });
    const client = createRouterClient(router, { context: createContext() as never });

    // The DB was rekeyed but the key is not durable — the wire must say so
    // rather than silently claiming success (a restart would lose the DB).
    await expect(
      client.changeDbEncryptionKey({ currentKey: "old-key", newKey: "new-key-123" }),
    ).resolves.toEqual({
      success: false,
      error: "Failed to persist database encryption key",
      rekeyed: true,
    });
    expect(changeKey).toHaveBeenCalledTimes(1);
    expect(persistKey).toHaveBeenCalledTimes(1);
  });

  it("does not persist the key when the rekey itself fails", async () => {
    const harness = createHarness();
    const persistKey = vi.fn();
    const router = createTestRouter(harness, undefined, {}, undefined, { persistKey });
    const client = createRouterClient(router, { context: createContext() as never });

    // databaseKeyManager defaults to a rejecting stub — a failed rekey must
    // short-circuit before persistence (there is nothing to persist).
    await expect(
      client.changeDbEncryptionKey({ currentKey: "wrong-key", newKey: "new-key-123" }),
    ).resolves.toEqual({
      success: false,
      error: "Current encryption key is invalid",
      rekeyed: false,
    });
    expect(persistKey).not.toHaveBeenCalled();
  });

  it("forwards the port's rekeyed:true discrimination when the rekey is known to have applied", async () => {
    const harness = createHarness();
    // The port reports rekeyed: true only when it has evidence the database
    // IS on the new key (a verified rekey whose persistence failed). The
    // wire MUST forward it unchanged so the caller keeps the new key instead
    // of restoring the old one (which would orphan a DB on the new key).
    const changeKey = vi.fn(() => ({
      success: false as const,
      error: "Database re-encryption failed",
      rekeyed: true,
    }));
    const persistKey = vi.fn();
    const router = createTestRouter(harness, undefined, {}, { changeKey }, { persistKey });
    const client = createRouterClient(router, { context: createContext() as never });

    await expect(
      client.changeDbEncryptionKey({ currentKey: "old-key", newKey: "new-key-123" }),
    ).resolves.toEqual({
      success: false,
      error: "Database re-encryption failed",
      rekeyed: true,
    });
    // Nothing is persisted on a failed rekey, and the caller keeps the new
    // key — the wire contract must not rewrite the port's discrimination.
    expect(changeKey).toHaveBeenCalledTimes(1);
    expect(persistKey).not.toHaveBeenCalled();
  });

  it("forwards the port's ambiguous post-rekey probe failure so the caller never restores the old key", async () => {
    const harness = createHarness();
    // The port reports rekeyed: false + ambiguous: true when the rekey ran
    // but the post-rekey verification could not complete (Greptile P1). The
    // wire MUST forward the ambiguity unchanged: a plain rekeyed: false
    // would make the desktop caller restore the old key and orphan a
    // database that is likely on the new key.
    const changeKey = vi.fn(() => ({
      success: false as const,
      error: "Database re-encryption could not be verified",
      rekeyed: false,
      ambiguous: true,
    }));
    const persistKey = vi.fn();
    const router = createTestRouter(harness, undefined, {}, { changeKey }, { persistKey });
    const client = createRouterClient(router, { context: createContext() as never });

    await expect(
      client.changeDbEncryptionKey({ currentKey: "old-key", newKey: "new-key-123" }),
    ).resolves.toEqual({
      success: false,
      error: "Database re-encryption could not be verified",
      rekeyed: false,
      ambiguous: true,
    });
    // Nothing is persisted on a failed rekey; the ambiguous flag survives
    // the wire unchanged so the caller keeps the rollback slot.
    expect(changeKey).toHaveBeenCalledTimes(1);
    expect(persistKey).not.toHaveBeenCalled();
  });

  it("generates an inventory report through the RPC contract (derived filter input)", async () => {
    const harness = createHarness();
    const router = createTestRouter(harness);
    const client = createRouterClient(router, { context: createContext() as never });

    await expect(
      client.reportsGenerate({ type: "INVENTORY" }),
    ).resolves.toMatchObject({
      type: "INVENTORY",
      summary: { totalValueDzd: 0 },
    });
  });

  it("rejects an unknown report type at the wire contract", async () => {
    const harness = createHarness();
    const router = createTestRouter(harness);
    const client = createRouterClient(router, { context: createContext() as never });

    // BAD_REQUEST proves the reportFilterInputSchema enum rejected it at the
    // wire — the handler's own `default:` throw would surface differently.
    await expect(client.reportsGenerate({ type: "BOGUS" })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
  });

  it("generates debt and movement reports through the RPC contract (derived filter input)", async () => {
    const harness = createHarness();
    const router = createTestRouter(harness);
    const client = createRouterClient(router, { context: createContext() as never });

    await expect(client.reportsGenerate({ type: "DEBT" })).resolves.toMatchObject({
      type: "DEBT",
      summary: { totalOutstandingDzd: 0 },
    });

    await expect(client.reportsGenerate({ type: "MOVEMENT" })).resolves.toMatchObject({
      type: "MOVEMENT",
      summary: { totalMovements: 0 },
    });
  });

  // ── #421: audit wrappers must map ASYNC rejections ────────────────────
  //
  // `mutationAudit`, `mutationAuditRateLimited` and `withAudit` all ran the
  // handler inside a try/catch and `return`ed its promise without awaiting, so
  // an async handler's rejection escaped the catch and the `errorResolver`
  // never ran. These tests drive the wrappers through a real ORPC router
  // (input gate → wrapper → output validation) so they pin the mapped code
  // reaching the wire, not the helper in isolation.
  it("maps a missing payment delete to NOT_FOUND through withAudit (#421)", async () => {
    const harness = createHarness();
    const router = createTestRouter(harness, undefined, {}, undefined, undefined, {}, {
      paymentModule: createPaymentModule(
        createInMemoryPaymentRepository(),
        {} as never,
        {} as never,
      ),
    });
    const client = createRouterClient(router, { context: createContext() as never });

    const missingId = randomUUID();
    await expect(client.paymentsDelete({ id: missingId })).rejects.toMatchObject({
      code: "NOT_FOUND",
      message: `Payment ${missingId} not found`,
    });
  });

  it("maps a missing invoice delete to NOT_FOUND through withAudit (#421)", async () => {
    const harness = createHarness();
    const router = createTestRouter(harness, undefined, {}, undefined, undefined, {}, {
      invoiceModule: new InvoiceModule(createInMemoryInvoiceRepository(), {} as never),
    });
    const client = createRouterClient(router, { context: createContext() as never });

    const missingId = randomUUID();
    await expect(client.invoicesDelete({ id: missingId })).rejects.toMatchObject({
      code: "NOT_FOUND",
      message: `Invoice ${missingId} not found`,
    });
  });

  it("returns the failure output for an async rejection through mutationAudit (#421)", async () => {
    const harness = createHarness();
    const router = createTestRouter(harness, undefined, {}, undefined, undefined, {}, {
      financeService: {
        createDebtAccount: async () => {
          throw new CompanyError("BUSINESS_RULE", "async probe");
        },
      },
    });
    const client = createRouterClient(router, { context: createContext() as never });

    // `toFailureResult` RETURNS a `{ success: false, error }` output that the
    // procedure's discriminated-union schema accepts, so the wrapper must
    // return it (not throw) and the production failure path keeps its envelope.
    await expect(
      client.debtAccountsCreate({
        partyType: "INTERNAL_WORKER",
        workerId: randomUUID(),
        direction: "PAYABLE",
        openingBalanceDzd: 1000,
      }),
    ).resolves.toEqual({
      success: false,
      error: { code: "BUSINESS_RULE", message: "async probe", fieldErrors: [] },
    });
  });

  // `mutationAudit` / `mutationAuditRateLimited` have no production procedure
  // paired with an ORPCError resolver (their app procedures use
  // `toFailureResult`, which returns a failure output — covered above). A
  // minimal real ORPC router over `paymentContract` still proves each wrapper
  // settles an async rejection inside its catch and throws the resolver's
  // ORPCError.
  describe("audit wrappers settle async rejections inside the catch (#421)", () => {
    const makeMiddleware = () =>
      createRpcMiddleware({ authBootstrapService: { isBootstrapOwner: async () => true } });

    const probeClient = (wrap) => {
      const os = implement({ paymentsDelete: paymentContract.paymentsDelete });
      const router = os.router({
        paymentsDelete: os.paymentsDelete.handler(
          wrap(
            async () => {
              throw new PaymentNotFoundError("probe");
            },
            (error) => {
              if (error instanceof PaymentNotFoundError) {
                return new ORPCError("NOT_FOUND", { message: error.message });
              }
              throw error;
            },
          ),
        ),
      });
      return createRouterClient(router, {
        context: {
          headers: new Headers({ cookie: "session=token" }),
          resolveCurrentUser: vi.fn().mockResolvedValue(currentUser),
        } as never,
      });
    };

    it("mutationAudit maps an async rejection to the resolver's code", async () => {
      const m = makeMiddleware();
      const client = probeClient((handler, resolver) => m.mutationAudit(handler, resolver));
      await expect(client.paymentsDelete({ id: randomUUID() })).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
    });

    it("mutationAuditRateLimited maps an async rejection to the resolver's code", async () => {
      const m = makeMiddleware();
      const client = probeClient((handler, resolver) =>
        m.mutationAuditRateLimited(handler, resolver),
      );
      await expect(client.paymentsDelete({ id: randomUUID() })).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
    });
  });

  describe("entity query failure envelopes (#437)", () => {
    afterEach(() => vi.restoreAllMocks());

    const id = randomUUID();
    const cases = [
      ["inventoryInvoiceGroupsGet", InventoryService, "getInvoiceGroup", { id }, InventoryError],
      ["inventoryLocationContentsGet", InventoryService, "getLocationContents", { warehouseId: id }, InventoryError],
      ["inventoryAssetsGet", InventoryService, "getAsset", { id }, InventoryError],
      ["inventoryItemDefinitionsGet", InventoryService, "getItemDefinition", { id }, InventoryError],
      ["projectsGet", OperationsService, "getProject", { id }, CompanyError],
      ["warehousesGet", OperationsService, "getWarehouse", { id }, CompanyError],
      ["projectAssignmentsGet", OperationsService, "getProjectAssignment", { id }, CompanyError],
      ["warehouseAssignmentsGet", OperationsService, "getWarehouseAssignment", { id }, CompanyError],
      ["debtAccountsGet", FinanceService, "getDebtAccount", { id }, CompanyError],
      ["debtPartyDetail", FinanceService, "getDebtPartyDetail", { partyType: "INTERNAL_WORKER", workerId: id }, CompanyError],
      ["externalCounterpartiesGet", FinanceService, "getExternalCounterparty", { id }, CompanyError],
      ["rolesGet", WorkforceService, "getRole", { id }, CompanyError],
      ["managerAssignmentsGet", WorkforceService, "getManagerAssignment", { id }, CompanyError],
      ["employeesGet", WorkforceService, "getEmployee", { id }, CompanyError],
    ];

    it.each(cases)("%s maps async domain errors through the router", async (procedure, Service, method, input, DomainError) => {
      const router = createTestRouter(createHarness());
      const spy = vi.spyOn(Service.prototype, method).mockRejectedValueOnce(new DomainError("NOT_FOUND", "missing entity"));
      const client = createRouterClient(router, { context: createContext() as never });
      await expect(client[procedure](input)).resolves.toEqual({
        success: false,
        error: { code: "NOT_FOUND", message: "missing entity", fieldErrors: [] },
      });
      expect(spy).toHaveBeenCalledOnce();
    });

    it.each(cases)("%s preserves unexpected rejections", async (procedure, Service, method, input) => {
      const router = createTestRouter(createHarness());
      const error = new Error("unexpected failure");
      vi.spyOn(Service.prototype, method).mockRejectedValueOnce(error);
      const client = createRouterClient(router, { context: createContext() as never });
      await expect(client[procedure](input)).rejects.toBe(error);
    });
  });

  // ── #422 round 5: charge QUERY errors must reach the documented envelope ──
  //
  // The charge query handlers can throw `InventoryError` (missing asset,
  // missing project, unusable stored price). `queryAuth` had no resolver, so
  // the raw error escaped instead of the entity-result failure envelope the
  // web client's `requireEntitySuccess` reads. These drive the full router so
  // the mapped envelope is pinned at the wire, not in the helper.
  const createChargeInventoryService = (lookup: {
    getAssetUnitById: (id: string) => { id: string; purchasePriceDzd: number } | null;
    projectExists: (id: string) => boolean;
  }) =>
    new InventoryService(
      {} as never,
      {} as never,
      undefined,
      undefined,
      new AssetChargeService(createInMemoryAssetChargeRepository(), lookup),
    );

  it("maps a missing asset in the charge default query to the failure envelope (#422)", async () => {
    const harness = createHarness();
    const router = createTestRouter(harness, undefined, {}, undefined, undefined, {}, {
      inventoryService: createChargeInventoryService({ getAssetUnitById: () => null, projectExists: () => false }),
    });
    const client = createRouterClient(router, { context: createContext() as never });

    await expect(client.inventoryAssetChargeDefault({ assetUnitId: randomUUID() })).resolves.toMatchObject({
      success: false,
      error: { code: "NOT_FOUND" },
    });
  });

  it("maps an unusable stored price in the charge default query to the failure envelope (#422)", async () => {
    const harness = createHarness();
    const router = createTestRouter(harness, undefined, {}, undefined, undefined, {}, {
      inventoryService: createChargeInventoryService({
        getAssetUnitById: (id) => ({ id, purchasePriceDzd: Number.MAX_SAFE_INTEGER + 1 }),
        projectExists: () => false,
      }),
    });
    const client = createRouterClient(router, { context: createContext() as never });

    await expect(client.inventoryAssetChargeDefault({ assetUnitId: randomUUID() })).resolves.toMatchObject({
      success: false,
      error: { code: "VALIDATION" },
    });
  });

  it("maps a missing project in the project charges query to the failure envelope (#422)", async () => {
    const harness = createHarness();
    const router = createTestRouter(harness, undefined, {}, undefined, undefined, {}, {
      inventoryService: createChargeInventoryService({
        getAssetUnitById: (id) => ({ id, purchasePriceDzd: 100_000 }),
        projectExists: () => false,
      }),
    });
    const client = createRouterClient(router, { context: createContext() as never });

    await expect(
      client.inventoryAssetChargesListByProject({ projectId: randomUUID() }),
    ).resolves.toMatchObject({
      success: false,
      error: { code: "NOT_FOUND" },
    });
  });
});
