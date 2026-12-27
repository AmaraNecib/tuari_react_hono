// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { ExactDebtAccount, ExactDebtDetail, ExactDebtsClient } from "@tuari/contracts"
import { ExactDebtsPage } from "./debts-exact-page"
import { i18n } from "@/i18n"

const fixtures = vi.hoisted(() => ({
  summary: undefined as { accounts: ExactDebtAccount[]; grossPayableDzd: string; grossReceivableDzd: string } | undefined,
  detail: undefined as ExactDebtDetail | undefined,
  command: vi.fn().mockResolvedValue({}),
}))
vi.mock("./debts-exact-queries", () => ({
  useExactDebtSummary: () => ({ data: fixtures.summary, isPending: false, isError: false, refetch: vi.fn() }),
  useExactDebtDetail: (_client: ExactDebtsClient, id: string | null) => ({ data: id ? fixtures.detail : undefined, isPending: false, isError: false, refetch: vi.fn() }),
  useExactDebtCommand: () => ({ mutateAsync: fixtures.command, reset: vi.fn(), isPending: false, isError: false, error: null }),
}))

const party = { id: "party-1", label: "المورد أحمد", partyType: "EXTERNAL_COUNTERPARTY" as const }
const date = "2026-11-10T10:00:00.000Z"
const account: ExactDebtAccount = { id: "account-1", partyType: party.partyType, externalCounterpartyId: party.id, workerId: null, direction: "PAYABLE", currency: "DZD", status: "OPEN", currentBalance: "150.18", settledAt: null, note: null, actorUserId: "operator", actorLabel: "Operator", transactionId: "txn", createdAt: date, updatedAt: date }
const manual: ExactDebtDetail["entries"][number] = { id: "manual-entry", debtAccountId: account.id, currency: "DZD", postingSequence: 1, entryType: "OPENING", signedAmountDzd: "0.03", balanceAfterDzd: "0.03", entryDate: date, note: "رصيد يدوي", reasonCategory: "OTHER", reasonDetail: null, paymentMethod: null, status: "LIVE", voidedAt: null, voidedBy: null, voidReason: null, invoiceId: null, producerType: null, producerId: null, targetEntryId: null, correctionOfEntryId: null, actorUserId: "operator", actorLabel: "Operator", transactionId: "txn", createdAt: date, updatedAt: date, remainingDzd: "0.03" }
const inventoryOwned: ExactDebtDetail["entries"][number] = { ...manual, id: "inventory-entry", postingSequence: 2, entryType: "ADJUSTMENT", signedAmountDzd: "150.15", balanceAfterDzd: "150.18", remainingDzd: "150.15", producerType: "INVENTORY_PURCHASE", producerId: "purchase-1", note: "قيد المخزون" }
const client = {} as ExactDebtsClient

function renderPage() {
  const query = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  render(<QueryClientProvider client={query}><ExactDebtsPage client={client} parties={[party]} /></QueryClientProvider>)
}

beforeEach(() => {
  fixtures.summary = { accounts: [account], grossPayableDzd: "150.18", grossReceivableDzd: "0.00" }
  fixtures.detail = { account, entries: [manual, inventoryOwned] }
  window.history.replaceState({}, "", `/?debtAccount=${account.id}&debtTab=ledger`)
  renderPage()
})

afterEach(() => {
  cleanup()
  window.history.replaceState({}, "", "/")
  window.dispatchEvent(new Event("popstate"))
  vi.clearAllMocks()
})

describe("generic manual debt settlement copy", () => {
  it("limits the promise to eligible manual entries in a mixed account", async () => {
    expect(screen.getByRole("button", { name: /المورد أحمد · مستحقات علينا دج 150\.18/ })).toBeTruthy()
    expect(fixtures.detail!.entries.map(entry => entry.id)).toEqual(["manual-entry", "inventory-entry"])
    const ledger = screen.getByRole("region", { name: "جدول حركات الدين" })
    const producerRow = ledger.querySelector('[data-entry-id="inventory-entry"]')
    expect(producerRow?.textContent).toContain("150.15")
    expect(producerRow?.textContent).toContain("تعديل")

    fireEvent.click(screen.getByRole("tab", { name: "التسوية وسجلها" }))
    fireEvent.click(screen.getByRole("button", { name: "تسوية الحركات اليدوية" }))
    const dialog = screen.getByRole("dialog")
    expect(within(dialog).getByText("تُسجَّل تسوية للحركات اليدوية المؤهلة فقط. تبقى الحركات المرتبطة بالمخزون أو الفواتير أو الأجور دون تغيير، وقد لا يصل رصيد الحساب إلى صفر.")).toBeTruthy()
    expect(within(dialog).queryByText("ستُسجل تسوية لكل حركة متبقية في هذا الحساب فقط.")).toBeNull()

    await act(async () => { fireEvent.click(within(dialog).getByRole("button", { name: "تأكيد الحفظ" })); await Promise.resolve() })
    expect(fixtures.command).toHaveBeenCalledWith(expect.objectContaining({
      kind: "settle",
      input: expect.objectContaining({ debtAccountId: account.id, requestId: expect.any(String) }),
    }))
  }, 15_000)

  it("keeps the English labels scoped to eligible manual entries", () => {
    expect(i18n.t("exactDebts.settle", { lng: "en" })).toBe("Settle eligible manual entries")
    expect(i18n.t("exactDebts.settleHelp", { lng: "en" })).toBe("Only eligible manual debt entries are settled. Entries owned by inventory, invoices, and payroll remain unchanged, so the account balance may not reach zero.")
  })
})
