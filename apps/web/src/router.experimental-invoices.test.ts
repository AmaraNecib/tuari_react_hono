import { expect, it } from "vitest"
import { workspaceRoutes } from "./router/navigation"

it("keeps inventory invoices separate from ordinary invoice routes and retains experimental aliases", () => {
  expect(workspaceRoutes.invoices()).toEqual({ to: "/invoices" })
  expect(workspaceRoutes.invoiceDetails("stock-group")).toEqual({ to: "/invoices/$invoiceId", params: { invoiceId: "stock-group" } })
  expect(workspaceRoutes.ordinaryInvoices()).toEqual({ to: "/ordinary-invoices" })
  expect(workspaceRoutes.ordinaryInvoiceDetails("ordinary-invoice")).toEqual({ to: "/ordinary-invoices/$invoiceId", params: { invoiceId: "ordinary-invoice" } })
  expect(workspaceRoutes.experimentalInvoices()).toEqual({ to: "/experimental/invoices" })
  expect(workspaceRoutes.experimentalInvoiceDetails("ordinary-invoice")).toEqual({ to: "/experimental/invoices/$invoiceId", params: { invoiceId: "ordinary-invoice" } })
})
