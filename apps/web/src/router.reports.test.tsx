// @vitest-environment jsdom
import type { ReactNode } from "react"
import { cleanup, render, screen } from "@testing-library/react"
import { createMemoryHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider, useLocation } from "@tanstack/react-router"
import { afterEach, expect, it, vi } from "vitest"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent } from "@testing-library/react"
import { i18n } from "@/i18n"
import { router } from "@/router"
import { WorkspaceSidebar } from "@/features/app-shell/workspace-sidebar"
import { ReportBuilder } from "@/features/reports/report-builder"

const { reportsGenerate } = vi.hoisted(() => ({ reportsGenerate: vi.fn() }))
vi.mock("@/lib/orpc-client", () => ({ financialClient: { reports: { generate: reportsGenerate } } }))

const reportBuilderTranslationKeys = [
  "featureCopy.reportBuilder.title", "featureCopy.reportBuilder.description", "featureCopy.reportBuilder.reportType",
  "featureCopy.reportBuilder.inventoryReport", "featureCopy.reportBuilder.debtReport", "featureCopy.reportBuilder.movementReport",
  "featureCopy.reportBuilder.dateFrom", "featureCopy.reportBuilder.dateTo", "featureCopy.reportBuilder.generateError",
  "featureCopy.reportBuilder.downloadCsv", "featureCopy.reportBuilder.assets", "featureCopy.reportBuilder.currency",
  "featureCopy.reportBuilder.consumables", "featureCopy.reportBuilder.totalValue", "featureCopy.reportBuilder.outstanding",
  "featureCopy.reportBuilder.settled", "featureCopy.reportBuilder.overdue", "featureCopy.reportBuilder.partyCount",
  "featureCopy.reportBuilder.totalMovements", "featureCopy.reportBuilder.outboundCount", "featureCopy.reportBuilder.outboundDocuments",
  "reports.generate", "reports.generatedAt", "reports.assetTransfers", "reports.consumableTransfers",
] as const

vi.mock("@/providers/app-providers", () => ({ AppProviders: ({ children }: { children: ReactNode }) => <>{children}</> }))
vi.mock("@/features/app-shell/home-view", () => ({
  HomeView: (props: Record<string, unknown>) => <output data-testid="home-view-props">{JSON.stringify(props)}</output>,
}))

afterEach(async () => {
  cleanup()
  await i18n.changeLanguage("ar")
  reportsGenerate.mockReset()
})

it("mounts the reports workspace from a direct URL", async () => {
  const instance = createRouter({
    routeTree: router.routeTree,
    history: createMemoryHistory({ initialEntries: ["/reports"] }),
    defaultNotFoundComponent: router.options.defaultNotFoundComponent,
  })

  render(<RouterProvider router={instance} />)

  const props = JSON.parse((await screen.findByTestId("home-view-props")).textContent!) as Record<string, unknown>
  expect(props).toEqual({ page: "reports" })
})

function ConnectedWorkspaceShell() {
  const pathname = useLocation({ select: location => location.pathname })
  return (
    <>
      <WorkspaceSidebar
        collapsed={false}
        collapseLabel="Collapse"
        currentPage={pathname === "/reports" ? "reports" : "dashboard"}
        dashboardLabel="Dashboard"
        debtsLabel="Debts"
        employeesLabel="Employees"
        expensesLabel="Expenses"
        externalsLabel="External parties"
        expandLabel="Expand"
        projectsLabel="Projects"
        inventoryLabel="Inventory"
        invoicesLabel="Invoices"
        transferHistoryLabel="Transfer history"
        salariesLabel="Salaries"
        rolesLabel="Roles"
        transactionsLabel="Transactions"
        session={{ name: "Test user", phone: "0612345678" }}
        warehousesLabel="Warehouses"
        width="14.5rem"
        onSetCollapsed={() => undefined}
      />
      <Outlet />
    </>
  )
}

// This real-router + sidebar + builder mount took 8.2s on Node 22, so its timeout is scoped above Vitest's 5s default.
it("follows the real Reports sidebar link into the builder with English labels", async () => {
  await i18n.changeLanguage("en")
  for (const key of reportBuilderTranslationKeys) {
    const value = i18n.t(key, { lng: "en" })
    expect(value, `English translation for ${key}`).not.toBe(key)
    expect(value, `English translation for ${key}`).not.toMatch(/[ء-ۿ]/u)
  }
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const rootRoute = createRootRoute({
    component: () => <QueryClientProvider client={queryClient}><ConnectedWorkspaceShell /></QueryClientProvider>,
  })
  const dashboardRoute = createRoute({ getParentRoute: () => rootRoute, path: "/", component: () => <h1>Dashboard page</h1> })
  const reportsRoute = createRoute({ getParentRoute: () => rootRoute, path: "/reports", component: () => <ReportBuilder /> })
  const instance = createRouter({
    routeTree: rootRoute.addChildren([dashboardRoute, reportsRoute]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  })

  render(<RouterProvider router={instance} />)
  expect(await screen.findByRole("heading", { name: "Dashboard page" })).toBeTruthy()
  const reportsLink = screen.getByRole("link", { name: "Reports" })
  expect(reportsLink.getAttribute("href")).toBe("/reports")
  fireEvent.click(reportsLink)

  expect(await screen.findByRole("heading", { name: "Reports" })).toBeTruthy()
  expect(screen.getByText("Reports for purchase entries, debts, and movements. They do not represent current stock.")).toBeTruthy()
  expect(screen.getByText("Report type")).toBeTruthy()
  expect(screen.getByText("From date")).toBeTruthy()
  expect(screen.getByText("To date")).toBeTruthy()
  expect(screen.getByRole("button", { name: "Generate report" })).toBeTruthy()
  expect(reportsGenerate).not.toHaveBeenCalled()
}, 15_000)
