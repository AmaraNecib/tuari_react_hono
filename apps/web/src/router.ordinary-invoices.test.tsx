// @vitest-environment jsdom
import type { ReactNode } from "react"
import { cleanup, render, screen } from "@testing-library/react"
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router"
import { afterEach, expect, it, vi } from "vitest"
import { router } from "@/router"
import { i18n } from "@/i18n"
import type { HomeViewCopy } from "@/features/app-shell/home-view-copy"
import { buildHomeViewBreadcrumbItems } from "@/features/app-shell/home-view-breadcrumbs"
import { workspaceRoutes } from "@/router/navigation"

vi.mock("@/providers/app-providers", () => ({ AppProviders: ({ children }: { children: ReactNode }) => <>{children}</> }))
vi.mock("@/features/app-shell/home-view", () => ({
  HomeView: (props: Record<string, unknown>) => <output data-testid="home-view-props">{JSON.stringify(props)}</output>,
}))
afterEach(async () => {
  cleanup()
  await i18n.changeLanguage("ar")
})

it.each([
  ["/ordinary-invoices/invoice-ordinary-615", "invoice-ordinary-615"],
  ["/experimental/invoices/invoice-legacy-615", "invoice-legacy-615"],
])("passes the matched invoice ID to the shared view for %s", async (path, invoiceId) => {
  const instance = createRouter({
    routeTree: router.routeTree,
    history: createMemoryHistory({ initialEntries: [path] }),
    defaultNotFoundComponent: router.options.defaultNotFoundComponent,
  })
  render(<RouterProvider router={instance} />)
  const props = JSON.parse((await screen.findByTestId("home-view-props")).textContent!) as Record<string, unknown>
  expect(props).toEqual({ experimentalInvoiceIntent: true, invoiceId, page: "invoice-details" })
})

it.each([
  ["ar", "الفواتير العادية"],
  ["en", "Ordinary invoices"],
])("renders the ordinary invoice breadcrumb in %s", async (language, label) => {
  await i18n.changeLanguage(language)
  const breadcrumbs = buildHomeViewBreadcrumbItems({
    copy: { sections: { dashboard: { label: "Home" } } } as HomeViewCopy,
    page: "invoice-details",
    experimentalInvoiceIntent: true,
    selectedCounterparty: null,
    selectedEmployee: null,
    selectedProject: null,
    selectedWarehouse: null,
    t: i18n.t,
  })
  expect(breadcrumbs[1]).toEqual({ label, to: workspaceRoutes.ordinaryInvoices() })
})
