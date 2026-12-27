// @vitest-environment jsdom
import "@/i18n"
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { ExactInventoryAsset, ExactInventoryCharge, ExactInventoryClient, InventoryItemDefinition } from "@tuari/contracts"
import { sessionQueryKey } from "@/features/app-shell/workspace-keys"
import { ExactInventoryPage } from "./inventory-exact-page"
import { ExactInventoryMovementForm } from "./inventory-exact-movement-form"

vi.mock("@/features/session/use-session-query", () => ({ useSessionQuery: () => ({ data: { user: { id: "operator" } } }) }))
const date = "2026-11-10T00:00:00.000Z"
const locations = [{ id: "warehouse", type: "WAREHOUSE" as const, label: "مخزن" }, { id: "project", type: "PROJECT" as const, label: "مشروع" }]
const parties = [{ id: "party", label: "طرف خارجي" }]
const definitions: InventoryItemDefinition[] = [{ id: "pump", name: "مضخة", itemType: "ASSET", unit: null, isActive: true, description: null, createdAt: date, updatedAt: date }]
const asset: ExactInventoryAsset = { id: "asset-unit", inventoryEntryId: "entry", itemDefinitionId: "pump", assetName: "مضخة", assetTag: null, serialNumber: null, condition: null, purchaseDate: null, currentWarehouseId: "warehouse", currentProjectId: null, currentLocationLabel: "مخزن", note: null, purchasePriceDzd: "90071992547409.93", createdAt: date, updatedAt: date }
const contents = { assets: [asset], consumables: [] }
const charge: ExactInventoryCharge = { id: "charge-selected", assetUnitId: asset.id, projectId: "project", projectName: "مشروع", movementId: "movement", amountDzd: "71.29", status: "LIVE", voidedAt: null, voidReason: null, revisions: [{ id: "revision-old", chargeId: "charge-selected", previousAmountDzd: "71.28", newAmountDzd: "71.29", reason: "تصحيح سابق", actorUserId: "operator", actorLabel: "Operator", revisionSequence: 1, transactionId: null, createdAt: date }], placementSequence: 1, voidedBy: null, createdAt: date, updatedAt: date }
const queries: QueryClient[] = []
afterEach(() => { cleanup(); queries.splice(0).forEach(query => query.clear()) })
function wrapper(children: React.ReactNode) {
  const query = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  queries.push(query)
  query.setQueryData(sessionQueryKey, { user: { id: "operator", name: "Operator", phone: "0612345678", version: "0.0.0" } })
  return render(<QueryClientProvider client={query}>{children}</QueryClientProvider>)
}
function inventoryClient() {
  return {
    listInvoices: vi.fn().mockResolvedValue([]), definitions: vi.fn().mockResolvedValue(definitions), listOutbounds: vi.fn().mockResolvedValue([]),
    locationContents: vi.fn().mockResolvedValue(contents), chargeDefault: vi.fn().mockResolvedValue({ assetUnitId: asset.id, amountDzd: "71.29", purchasePriceDzd: asset.purchasePriceDzd, source: "LAST_CHARGE" }),
    projectCharges: vi.fn().mockResolvedValue({ projectId: "project", totalDzd: "71.29", charges: [charge] }),
    projectContribution: vi.fn().mockResolvedValue({ projectId: "project", chargedMaterialsDzd: "0.00", equipmentChargesDzd: "71.29", totalDzd: "71.29", parkedAssetValueDzd: "0.00", parkedAssets: [], materialMovements: [] }),
    transferAsset: vi.fn().mockResolvedValue({}), recordOutboundPayment: vi.fn().mockResolvedValue({}), updateCharge: vi.fn().mockResolvedValue({}), voidCharge: vi.fn().mockResolvedValue({}),
  }
}
const page = (client: ReturnType<typeof inventoryClient>) => <ExactInventoryPage client={client as unknown as ExactInventoryClient} locations={locations} parties={parties} />
describe("exact equipment and outbound interactions", () => {
  it("settles the selected outbound from the localized form and refreshes its remaining amount", async () => {
    const client = inventoryClient()
    const outbound = { id: "sale-selected", counterpartyId: "party", transferType: "SALE", debtEntryId: "sale-debt", remainingDebtDzd: "80.00", items: [] }
    client.listOutbounds.mockResolvedValue([outbound, { ...outbound, id: "gift", transferType: "GIFT", debtEntryId: null, remainingDebtDzd: "0.00" }])
    client.recordOutboundPayment.mockImplementation(async () => {
      client.listOutbounds.mockResolvedValue([{ ...outbound, remainingDebtDzd: "0.00" }])
      return {}
    })
    wrapper(page(client))
    fireEvent.click(await screen.findByRole("button", { name: "تسجيل دفعة التحويل" }))
    const dialog = await screen.findByRole("dialog")
    const amount = within(dialog).getByRole("textbox", { name: "مبلغ الدفعة" })
    fireEvent.change(amount, { target: { value: "80.01" } })
    expect((within(dialog).getByRole("button", { name: "حفظ الدفعة" }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(amount, { target: { value: "٨٠٫٠٠" } })
    fireEvent.click(within(dialog).getByRole("button", { name: "حفظ الدفعة" }))
    await waitFor(() => expect(client.recordOutboundPayment).toHaveBeenCalledTimes(1))
    expect(client.recordOutboundPayment.mock.calls[0]?.[0]).toMatchObject({ requestId: expect.any(String), transferId: "sale-selected", amountDzd: "80.00" })
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    await waitFor(() => expect(screen.queryByRole("button", { name: "تسجيل دفعة التحويل" })).toBeNull())
  })
  it.each([false, true])("preserves server-default versus explicit free placement: override=%s", async free => {
    const client = inventoryClient()
    const submit = vi.fn().mockResolvedValue(undefined)
    wrapper(<ExactInventoryMovementForm client={client as unknown as ExactInventoryClient} contents={contents} definitions={definitions} locations={locations} parties={parties} source="WAREHOUSE:warehouse" pending={false} error={null} close={() => {}} submit={submit} />)
    fireEvent.change(screen.getByRole("combobox", { name: "الوجهة" }), { target: { value: "PROJECT:project" } })
    await screen.findByText("71.29")
    expect(client.chargeDefault).toHaveBeenCalledWith({ assetUnitId: asset.id })
    if (free) {
      fireEvent.click(screen.getByRole("checkbox", { name: "تحديد احتساب مختلف على المشروع" }))
      fireEvent.change(screen.getByRole("textbox", { name: "احتساب المشروع، صفر يعني مجانًا" }), { target: { value: "٠" } })
    }
    fireEvent.click(screen.getByRole("button", { name: "تأكيد التحويل" }))
    await waitFor(() => expect(submit).toHaveBeenCalledTimes(1))
    expect(submit.mock.calls[0]?.[0]).toMatchObject({ kind: "transferAsset", input: { requestId: "pending", assetUnitId: asset.id, toProjectId: "project", chargeAmountDzd: free ? "0.00" : undefined } })
  })
  it("keeps purchase value separate and preserves previous/new correction values after an exact large update", async () => {
    const client = inventoryClient()
    const updated: ExactInventoryCharge = { ...charge, amountDzd: "90071992547409.97", revisions: [...charge.revisions, { ...charge.revisions[0]!, id: "revision-new", previousAmountDzd: "71.29", newAmountDzd: "90071992547409.97", revisionSequence: 2, reason: "تصحيح موثق" }] }
    client.updateCharge.mockImplementation(async () => {
      client.projectCharges.mockResolvedValue({ projectId: "project", totalDzd: updated.amountDzd, charges: [updated] })
      return {}
    })
    wrapper(page(client))
    await screen.findByText("90,071,992,547,409.93")
    expect(screen.getByText("90,071,992,547,409.93")).toBeTruthy()
    expect(screen.getByText("71.28")).toBeTruthy()
    fireEvent.click(await screen.findByRole("button", { name: "تصحيح الاحتساب" }))
    const dialog = await screen.findByRole("dialog")
    fireEvent.change(within(dialog).getByRole("textbox", { name: "المبلغ المصحح" }), { target: { value: "٩٠٬٠٧١٬٩٩٢٬٥٤٧٬٤٠٩٫٩٧" } })
    fireEvent.change(within(dialog).getByRole("textbox", { name: "السبب" }), { target: { value: "تصحيح موثق" } })
    fireEvent.click(within(dialog).getByRole("button", { name: "تأكيد الحفظ" }))
    await waitFor(() => expect(client.updateCharge).toHaveBeenCalledTimes(1))
    expect(client.updateCharge.mock.calls[0]?.[0]).toMatchObject({ requestId: expect.any(String), chargeId: charge.id, amountDzd: "90071992547409.97", reason: "تصحيح موثق" })
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect(screen.getByText("تصحيح موثق", { exact: false })).toBeTruthy()
    expect(screen.getAllByText("90,071,992,547,409.97").length).toBe(2)
    expect(screen.getByText("90,071,992,547,409.93")).toBeTruthy()
    expect(screen.getByText("71.28")).toBeTruthy()
    expect(charge.revisions).toHaveLength(1)
    expect(charge.amountDzd).toBe("71.29")
  })
  it("shows outbound price source meaning separately from transferred quantity without adding gift payment actions", async () => {
    const client = inventoryClient()
    const base = { currency: "DZD" as const, transferDate: date, fromType: "PROJECT" as const, fromId: "project", counterpartyId: "party", status: "COMPLETED" as const, associatedDebtAccountId: null, notes: null, createdAt: date, updatedAt: date, remainingDebtDzd: "0.00" }
    client.listOutbounds.mockResolvedValue([
      { ...base, id: "gift-derived", transferType: "GIFT", debtEntryId: null, initialPaymentEntryId: null, actorUserId: null, actorLabel: null, transactionId: null, items: [{ id: "derived", itemId: "material", optionId: null, quantity: 0.25, unitPriceDzd: null, priceSource: { mode: "derived-price", total: "1.00", originalQuantity: "3", quantity: "0.25" }, createdAt: date }] },
      { ...base, id: "gift-agreed-total", transferType: "GIFT", debtEntryId: null, initialPaymentEntryId: null, actorUserId: null, actorLabel: null, transactionId: null, items: [{ id: "agreed", itemId: "material", optionId: null, quantity: 0.5, unitPriceDzd: null, priceSource: { mode: "agreed-total", total: "12.34", quantity: "2" }, createdAt: date }] },
      { ...base, id: "gift-unit-zero", transferType: "GIFT", debtEntryId: null, initialPaymentEntryId: null, actorUserId: null, actorLabel: null, transactionId: null, items: [{ id: "zero", itemId: "material", optionId: null, quantity: 1, unitPriceDzd: "0.0000", priceSource: { mode: "unit-price", price: "0.0000", quantity: "1" }, createdAt: date }] },
      { ...base, id: "gift-unpriced", transferType: "GIFT", debtEntryId: null, initialPaymentEntryId: null, actorUserId: null, actorLabel: null, transactionId: null, items: [{ id: "none", itemId: "material", optionId: null, quantity: 1, unitPriceDzd: null, priceSource: null, createdAt: date }] },
      { ...base, id: "sale-wide", transferType: "SALE", debtEntryId: "debt", initialPaymentEntryId: null, actorUserId: null, actorLabel: null, transactionId: null, remainingDebtDzd: "10.00", items: [{ id: "wide", itemId: "material", optionId: null, quantity: 2, unitPriceDzd: null, priceSource: { mode: "derived-price", total: "90071992547409.93", originalQuantity: "300", quantity: "2" }, createdAt: date }] },
    ])
    client.definitions.mockResolvedValue([{ id: "material", name: "Cement", itemType: "CONSUMABLE", unit: "kg", isActive: true, description: null, createdAt: date, updatedAt: date }])
    wrapper(page(client))
    const list = await screen.findByText("التحويلات الخارجية")
    expect(list).toBeTruthy()
    await waitFor(() => expect(client.listOutbounds).toHaveBeenCalled())
    const derivedRows = await screen.findAllByText((_content, element) => element?.tagName === "P" && element.textContent?.includes("إجمالي مصدر التسعير:") === true)
    const derivedRow = derivedRows[0]!
    expect(derivedRow.textContent).toContain("الكمية الأصلية")
    expect(derivedRow.textContent).toContain("3")
    expect(derivedRow.textContent).toContain("دج 1")
    expect(derivedRow.textContent).toContain("الكمية المنقولة")
    expect(derivedRow.textContent).toContain("0.25")
    const agreedRow = await screen.findByText((_content, element) => element?.tagName === "P" && element.textContent?.includes("الإجمالي المتفق عليه") === true)
    expect(agreedRow.textContent).toContain("دج 12.34")
    expect(agreedRow.textContent).toContain("لكمية")
    expect(agreedRow.textContent).toContain("2")
    expect(agreedRow.textContent).toContain("الكمية المنقولة")
    expect(agreedRow.textContent).toContain("0.5")
    expect(agreedRow.textContent).not.toContain("الكمية الأصلية")
    expect(screen.getByText((_content, element) => element?.tagName === "P" && element.textContent?.includes("سعر الوحدة") === true).textContent).toContain("دج 0")
    expect(screen.getByText("لا يوجد سعر مسجل", { exact: false })).toBeTruthy()
    expect(screen.getAllByText("90,071,992,547,409.93", { exact: false }).length).toBeGreaterThan(0)
    expect(screen.getByRole("button", { name: "تسجيل دفعة التحويل" })).toBeTruthy()
    expect(screen.getAllByRole("button", { name: "تسجيل دفعة التحويل" })).toHaveLength(1)
  })
  it("voids only the selected charge and exposes disabled pending and localized retry states", async () => {
    const client = inventoryClient()
    let rejectVoid: (error: Error) => void = () => { throw new Error("Void has not started") }
    client.voidCharge.mockImplementation(() => new Promise((_, reject) => { rejectVoid = reject }))
    wrapper(page(client))
    fireEvent.click(await screen.findByRole("button", { name: "إلغاء الاحتساب" }))
    const dialog = await screen.findByRole("dialog")
    fireEvent.click(within(dialog).getByRole("button", { name: "تأكيد الحفظ" }))
    await waitFor(() => expect(client.voidCharge).toHaveBeenCalledTimes(1))
    expect(client.voidCharge.mock.calls[0]?.[0]).toMatchObject({ requestId: expect.any(String), chargeId: charge.id, reason: null })
    expect((within(dialog).getByRole("button", { name: "تأكيد الحفظ" }) as HTMLButtonElement).disabled).toBe(true)
    expect((within(dialog).getByRole("button", { name: "رجوع" }) as HTMLButtonElement).disabled).toBe(true)
    await act(async () => { rejectVoid(new Error("Synthetic server failure")) })
    expect((await screen.findByRole("alert")).textContent).toMatch(/^تعذر حفظ العملية أو تأكيد نتيجتها\. تحقق من البيانات وأعد المحاولة\.TUARI-[0-9A-F]{8}$/)
    expect((within(dialog).getByRole("button", { name: "تأكيد الحفظ" }) as HTMLButtonElement).disabled).toBe(false)
  })
})
