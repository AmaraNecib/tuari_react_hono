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

const ordinaryInvoiceViewKeys = [
  "exactCommerce.experimentalPageLabel", "exactCommerce.experimentalCheckingCapability", "exactCommerce.experimentalUnavailable",
  "exactCommerce.experimentalLoadingInvoices", "exactCommerce.experimentalTitle", "exactCommerce.experimentalReadOnlyNotice",
  "exactCommerce.experimentalInvoices", "exactCommerce.experimentalInvoiceTable", "exactCommerce.invoiceAndParty",
  "exactCommerce.total", "exactCommerce.experimentalActualPayment", "exactCommerce.experimentalSettledAmount",
  "exactCommerce.remaining", "exactCommerce.status", "exactCommerce.actions", "exactCommerce.purchasePayable",
  "exactCommerce.saleReceivable", "exactCommerce.draft", "exactCommerce.received", "exactCommerce.experimentalSettled",
  "exactCommerce.experimentalPaid", "exactCommerce.voidedInvoice", "exactCommerce.experimentalOpenInvoice",
  "exactCommerce.experimentalNoInvoices", "exactCommerce.experimentalInvoiceDetails", "exactCommerce.experimentalBackToInvoices",
  "exactCommerce.loadingInvoiceDetails", "exactCommerce.experimentalLines", "exactCommerce.lineNumber",
  "exactCommerce.quantity", "exactCommerce.unitPrice", "exactCommerce.agreedTotal", "exactCommerce.experimentalPaymentAllocations",
  "exactCommerce.experimentalUnallocatedNote", "exactCommerce.loadingPayments", "exactCommerce.experimentalNoAllocations",
  "exactCommerce.cash", "exactCommerce.bankTransfer", "exactCommerce.check", "exactCommerce.amount",
  "exactCommerce.experimentalAllocationToInvoice", "exactCommerce.voidedAllocation", "exactCommerce.unallocated",
  "exactCommerce.voidedPayment", "common.invoiceDate", "common.none", "common.currency", "common.showMore", "common.retry",
] as const

it("has English translations for every ordinary invoice list and detail label", () => {
  const untranslated = ordinaryInvoiceViewKeys.filter(key => {
    const value = i18n.t(key, { lng: "en" })
    return value === key || /[ء-ۿ]/u.test(value)
  })
  expect(untranslated).toEqual([])
})
