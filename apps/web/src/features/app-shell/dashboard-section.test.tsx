// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest"
import { render, screen, within } from "@testing-library/react"

import { DashboardSection } from "./dashboard-section"
import "@/i18n"

// Mock the exact financial reads used by the production dashboard.
const mocks = vi.hoisted(() => ({
  debtsSummary: vi.fn(),
  invoiceGroups: vi.fn(),
  itemDefinitions: vi.fn(),
  financial: { debts: { summary: vi.fn() }, inventory: { listInvoices: vi.fn(), definitions: vi.fn() } },
}))

vi.mock("@/lib/orpc-client", () => ({ financialClient: mocks.financial }))
vi.mock("@/features/debts/debts-exact-queries", () => ({
  useExactDebtSummary: (client: unknown) => { expect(client).toBe(mocks.financial.debts); return mocks.debtsSummary() },
}))
vi.mock("@/features/inventory/inventory-exact-queries", () => ({
  useExactInventoryInvoices: (client: unknown) => { expect(client).toBe(mocks.financial.inventory); return mocks.invoiceGroups() },
  useExactInventoryDefinitions: (client: unknown) => { expect(client).toBe(mocks.financial.inventory); return mocks.itemDefinitions() },
}))

const LABELS = {
  title: "لوحة التحكم",
  description: "نظرة عامة",
  workers: "العمال النشطون",
  projects: "المشاريع النشطة",
  warehouses: "المستودعات الحالية",
  roles: "الأدوار المتاحة",
  invoices: "الفواتير",
  outstandingDebts: "الديون المتبقية",
  items: "دليل العناصر",
  counterparties: "الجهات الخارجية",
}

function renderDashboard(metrics: DashboardSectionMetrics) {
  return render(<DashboardSection labels={LABELS} metrics={metrics} />)
}

type DashboardSectionMetrics = {
  workers: number
  projects: number
  warehouses: number
  roles: number
  counterparties: number
}

describe("DashboardSection (issue #23)", () => {
  it("renders the inherited stat cards unchanged", () => {
    mocks.debtsSummary.mockReturnValue({ data: undefined, isPending: false, isError: false })
    mocks.invoiceGroups.mockReturnValue({ data: undefined, isPending: false, isError: false })
    mocks.itemDefinitions.mockReturnValue({ data: undefined, isPending: false, isError: false })

    renderDashboard({ workers: 2, projects: 3, warehouses: 1, roles: 4, counterparties: 5 })

    expect(screen.getByText("العمال النشطون")).toBeDefined()
    expect(screen.getByText("المشاريع النشطة")).toBeDefined()
    expect(screen.getByText("المستودعات الحالية")).toBeDefined()
    expect(screen.getByText("الأدوار المتاحة")).toBeDefined()
    expect(screen.getByText("2")).toBeDefined()
    expect(screen.getByText("3")).toBeDefined()
  })

  it("renders separate payable, receivable, and open purchase invoice totals", () => {
    mocks.debtsSummary.mockReturnValue({
      data: { accounts: [
        { id: "payable", status: "OPEN", direction: "PAYABLE", currentBalance: "1250.50" },
        { id: "payable-negative", status: "OPEN", direction: "PAYABLE", currentBalance: "-900.00" },
        { id: "receivable", status: "OPEN", direction: "RECEIVABLE", currentBalance: "500.00" },
        { id: "receivable-credit", status: "OPEN", direction: "RECEIVABLE", currentBalance: "-250.25" },
        { id: "settled", status: "SETTLED", direction: "PAYABLE", currentBalance: "9999.00" },
      ] },
      isPending: false,
      isError: false,
    })
    mocks.invoiceGroups.mockReturnValue({
      data: [
        { id: "open", remainingDebtDzd: "0.01" },
        { id: "paid", remainingDebtDzd: "0.00" },
        { id: "negative", remainingDebtDzd: "-1.00" },
      ],
      isPending: false,
      isError: false,
    })
    mocks.itemDefinitions.mockReturnValue({ data: [], isPending: false, isError: false })

    renderDashboard({ workers: 0, projects: 0, warehouses: 0, roles: 0, counterparties: 0 })

    const invoices = screen.getByText("فواتير الشراء غير المسددة").parentElement!
    const payable = screen.getByText("مبالغ مستحقة علينا").parentElement!
    const receivable = screen.getByText("مبالغ مستحقة لنا").parentElement!
    expect(within(invoices).getByText("1")).toBeTruthy()
    expect(within(payable).getByText("1.500,75", { selector: 'bdi[dir="ltr"]' })).toBeTruthy()
    expect(within(receivable).getByText("1.400", { selector: 'bdi[dir="ltr"]' })).toBeTruthy()
  })

  it("renders open invoices, outstanding debts, items and counterparties from the feature queries", () => {
    mocks.debtsSummary.mockReturnValue({
      data: { accounts: [
        { id: "debt-1", partyType: "EXTERNAL_COUNTERPARTY", workerId: null, externalCounterpartyId: "external-1", status: "OPEN", direction: "PAYABLE", currentBalance: "1500.00" },
        { id: "debt-2", partyType: "EXTERNAL_COUNTERPARTY", workerId: null, externalCounterpartyId: "external-2", status: "SETTLED", direction: "PAYABLE", currentBalance: "5000.00" },
      ] },
      isPending: false,
      isError: false,
    })
    // Distinct values so a wiring swap (invoices ⇄ items) is caught: open
    // invoices = 1, items = 3, open-debt balance = 1,500 (settled 5,000
    // excluded).
    mocks.invoiceGroups.mockReturnValue({
      data: [
        { id: "inv-1", remainingDebtDzd: "0.00" },
        { id: "inv-2", remainingDebtDzd: "800.00" },
      ],
      isPending: false,
      isError: false,
    })
    mocks.itemDefinitions.mockReturnValue({
      data: [{ id: "item-1" }, { id: "item-2" }, { id: "item-3" }],
      isPending: false,
      isError: false,
    })

    renderDashboard({ workers: 0, projects: 0, warehouses: 0, roles: 0, counterparties: 5 })

    // Only the positive remaining purchase invoice counts.
    expect(screen.getByText("فواتير الشراء غير المسددة")).toBeDefined()
    expect(screen.getByText("مبالغ مستحقة علينا")).toBeDefined()
    const amount = screen.getByText("1.500", { selector: 'bdi[dir="ltr"]' })
    expect(amount.parentElement?.getAttribute("dir")).toBe("ltr")
    expect(amount.previousElementSibling?.textContent).toBe("د.ج")
    expect(amount.previousElementSibling?.getAttribute("dir")).toBe("rtl")
    // items = 3 (distinct from openInvoices = 1 → no value collision)
    expect(screen.getByText("3")).toBeDefined()
    // counterparties = 5 (prop, from home-view-derived metrics)
    expect(screen.getByText("5")).toBeDefined()
    expect(screen.getByText("الجهات الخارجية")).toBeDefined()
  })

  it.each(["00", "01"])("keeps wide debt totals exact with cents %s when aggregating dashboard balances", cents => {
    mocks.debtsSummary.mockReturnValue({
      data: { accounts: [
        { id: "large", status: "OPEN", direction: "PAYABLE", currentBalance: "60000000000000000.00" },
        { id: "cents", status: "OPEN", direction: "PAYABLE", currentBalance: `60000000000000000.${cents}` },
      ] },
      isPending: false,
      isError: false,
    })
    mocks.invoiceGroups.mockReturnValue({ data: [], isPending: false, isError: false })
    mocks.itemDefinitions.mockReturnValue({ data: [], isPending: false, isError: false })

    renderDashboard({ workers: 0, projects: 0, warehouses: 0, roles: 0, counterparties: 0 })

    expect(screen.getByText(`120.000.000.000.000.000${cents === "00" ? "" : ",01"}`, { selector: 'bdi[dir="ltr"]' })).toBeTruthy()
  })

  it("shows a placeholder instead of zero while the feature queries are pending", () => {
    mocks.debtsSummary.mockReturnValue({ data: undefined, isPending: true, isError: false })
    mocks.invoiceGroups.mockReturnValue({ data: undefined, isPending: true, isError: false })
    mocks.itemDefinitions.mockReturnValue({ data: undefined, isPending: true, isError: false })

    renderDashboard({ workers: 0, projects: 0, warehouses: 0, roles: 0, counterparties: 0 })

    // Density-first: a busy account must never flash "0 د.ج" while loading.
    expect(screen.getAllByText("…")).toHaveLength(4)
    expect(screen.queryByText("0 د.ج")).toBeNull()
  })

  it("shows an error placeholder when a feature query fails (no fake zero)", () => {
    mocks.debtsSummary.mockReturnValue({ data: undefined, isPending: false, isError: true })
    mocks.invoiceGroups.mockReturnValue({ data: undefined, isPending: false, isError: false })
    mocks.itemDefinitions.mockReturnValue({ data: undefined, isPending: false, isError: false })

    renderDashboard({ workers: 0, projects: 0, warehouses: 0, roles: 0, counterparties: 0 })

    expect(screen.getAllByText("—")).toHaveLength(2)
    expect(screen.queryByText("0 د.ج")).toBeNull()
  })

  it.each(["invoices", "items"] as const)("shows an error placeholder when %s fail without cached data", failedQuery => {
    mocks.debtsSummary.mockReturnValue({ data: { accounts: [] }, isPending: false, isError: false })
    mocks.invoiceGroups.mockReturnValue(failedQuery === "invoices"
      ? { data: undefined, isPending: false, isError: true }
      : { data: [{ id: "inv-1", remainingDebtDzd: "800.00" }], isPending: false, isError: false })
    mocks.itemDefinitions.mockReturnValue(failedQuery === "items"
      ? { data: undefined, isPending: false, isError: true }
      : { data: [{ id: "item-1" }, { id: "item-2" }, { id: "item-3" }], isPending: false, isError: false })

    renderDashboard({ workers: 0, projects: 0, warehouses: 0, roles: 0, counterparties: 0 })

    expect(screen.getByText("—")).toBeTruthy()
    expect(screen.getAllByText("0", { selector: 'bdi[dir="ltr"]' })).toHaveLength(2)
    expect(screen.getByText(failedQuery === "invoices" ? "3" : "1")).toBeTruthy()
  })

  it("keeps retained counters visible when a BACKGROUND refetch fails (isError with data)", () => {
    // A background refetch that fails AFTER data has loaded keeps the cached
    // data; isError alone must NOT replace the valid totals with "—".
    mocks.debtsSummary.mockReturnValue({
      data: { accounts: [] },
      isPending: false,
      isError: true,
    })
    mocks.invoiceGroups.mockReturnValue({
      data: [{ id: "inv-1", remainingDebtDzd: "0.00" }, { id: "inv-2", remainingDebtDzd: "800.00" }],
      isPending: false,
      isError: true,
    })
    mocks.itemDefinitions.mockReturnValue({
      data: [{ id: "item-1" }, { id: "item-2" }, { id: "item-3" }],
      isPending: false,
      isError: true,
    })

    // Base metrics at 0 so the counter values (invoices=1, items=3) are
    // unambiguous single matches.
    renderDashboard({ workers: 0, projects: 0, warehouses: 0, roles: 0, counterparties: 0 })
    expect(screen.getByText("1")).toBeDefined()
    expect(screen.getByText("3")).toBeDefined()
    expect(screen.getAllByText("0", { selector: 'bdi[dir="ltr"]' })).toHaveLength(2)
    expect(screen.queryByText("—")).toBeNull()
  })
})