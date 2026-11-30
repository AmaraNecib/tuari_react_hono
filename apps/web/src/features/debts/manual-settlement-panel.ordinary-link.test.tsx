// @vitest-environment jsdom
import type { ReactNode } from "react"
import "@/i18n"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, expect, it, vi } from "vitest"
import type { ExactDebtsClient } from "@tuari/contracts"
import type { WorkspaceRouteTarget } from "@/router/navigation"
import { ManualSettlementPanel, type ManualSettlementClient } from "./manual-settlement-panel"

vi.mock("@/router/navigation", async importOriginal => {
  const actual = await importOriginal<typeof import("@/router/navigation")>()
  return {
    ...actual,
    WorkspaceLink: ({ target, children, className }: { target: WorkspaceRouteTarget; children: ReactNode; className?: string }) => {
      const invoiceId = target.to === "/ordinary-invoices/$invoiceId" ? target.params.invoiceId : "unexpected-target"
      return <a className={className} href={`/ordinary-invoices/${invoiceId}`}>{children}</a>
    },
  }
})

const identity = vi.hoisted(() => ({ owner: "ordinary-link-owner" }))
vi.mock("@/features/session/use-session-query", () => ({ useSessionQuery: () => ({ data: { user: { id: identity.owner } } }) }))
const clients: QueryClient[] = []
afterEach(() => {
  cleanup()
  clients.splice(0).forEach(client => client.clear())
  vi.restoreAllMocks()
})

it("links a selected invoice source to its ordinary detail route", async () => {
  const client = {
    candidates: vi.fn().mockResolvedValue([
      { id: "invoice-entry", direction: "PAYABLE", postingSequence: 1, remainingDzd: "100.00", sourceKind: "INVOICE_PURCHASE", sourceId: "ordinary-invoice-615", sourceLabel: "IN-615" },
      { id: "receivable-entry", direction: "RECEIVABLE", postingSequence: 1, remainingDzd: "60.00", sourceKind: "SALE", sourceId: "sale-615", sourceLabel: "SALE · sale-615" },
    ]),
    history: vi.fn().mockResolvedValue({ items: [], nextOffset: null }),
    accountHistory: vi.fn(),
    preview: vi.fn(),
    confirm: vi.fn(),
    reverse: vi.fn(),
  }
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  clients.push(query)
  render(<QueryClientProvider client={query}>
    <ManualSettlementPanel client={client as unknown as ManualSettlementClient} debtClient={{} as ExactDebtsClient} partyId="party-615" />
  </QueryClientProvider>)

  await screen.findByText("لا توجد تسويات متبادلة لهذه الجهة.")
  fireEvent.click(screen.getByRole("button", { name: "تسوية متبادلة جديدة" }))
  const payable = await screen.findByRole("combobox", { name: "الدين المستحق علينا" })
  await waitFor(() => expect(payable.querySelector('option[value="invoice-entry"]')).not.toBeNull())
  fireEvent.change(payable, { target: { value: "invoice-entry" } })

  expect(screen.getByRole("link", { name: "فتح المصدر: IN-615" }).getAttribute("href"))
    .toBe("/ordinary-invoices/ordinary-invoice-615")
})
