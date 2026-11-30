// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query"
import type { ExactDebtsClient, ExactInventoryClient } from "@tuari/contracts"
import { afterEach, expect, it, vi } from "vitest"
import { sessionQueryKey } from "@/features/app-shell/workspace-keys"
import { useExactDebtDetail, useExactDebtSummary } from "@/features/debts/debts-exact-queries"
import { settlementClientPrefix } from "@/features/debts/settlement-client"
import { transferHistoryKeys } from "./transfer-history-hooks"
import { useExactInventoryAction, useExactInventoryInvoices, useExactInventoryOutbounds, type ExactInventoryAction } from "./inventory-exact-queries"
import { exactCommercePrefix } from "@/features/shared/exact-commerce-queries"

const clients: QueryClient[] = []
afterEach(() => { cleanup(); clients.splice(0).forEach(query => query.clear()) })

function fixture() {
  const query = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 }, mutations: { retry: false } } })
  clients.push(query)
  query.setQueryData(sessionQueryKey, { user: { id: "owner", name: "Owner", phone: "0612345678", version: "0.0.0" } })
  const debtClient = {
    summary: vi.fn(async () => ({ balance: balance.value })),
    detail: vi.fn(async () => ({ balance: balance.value })),
  } as unknown as ExactDebtsClient
  const recordPayment = vi.fn(async () => "saved")
  const inventoryClient = {
    recordPayment,
    recordOutboundPayment: vi.fn(async () => "saved"),
    createInvoice: vi.fn(async () => "created"),
    createOutbound: vi.fn(async () => "created"),
    transferAsset: vi.fn(async () => "transferred"),
    updateCharge: vi.fn(async () => "updated"),
  } as unknown as ExactInventoryClient
  const wrapper = ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={query}>{children}</QueryClientProvider>
  const debt = renderHook(() => useExactDebtSummary(debtClient), { wrapper })
  const debtKey = query.getQueryCache().getAll().find(item => item.queryKey[2] === "debts-exact")!.queryKey
  return { query, wrapper, inventoryClient, recordPayment, debtClient, debt, debtKey }
}

const balance = { value: 100 }
const payment = { kind: "recordPayment" as const, input: { requestId: "pending", invoiceGroupId: "invoice-1", amountDzd: "40.00" } }
const settlementClient = { kind: "manual" as const, client: {} as never }
const filters = { transferType: "ALL" as const }

it("refreshes owner debt and settlement reads after a payment and refetches inactive debt inside staleTime", async () => {
  balance.value = 100
  const { query, wrapper, inventoryClient, debt, debtClient, debtKey } = fixture()
  const ownDebtPrefix = debtKey.slice(0, 5)
  const otherDebtPrefix = [...debtKey.slice(0, 4), "other"]
  const otherClientDebtPrefix = [...debtKey.slice(0, 3), Number(debtKey[3]) + 100, "owner"]
  const detailKey = [...ownDebtPrefix, "detail", "debt-1"]
  const otherDetailKey = [...otherDebtPrefix, "detail", "debt-1"]
  const otherClientDetailKey = [...otherClientDebtPrefix, "detail", "debt-1"]
  const ownSettlementPrefix = settlementClientPrefix(settlementClient as never, "owner")
  const otherSettlementPrefix = settlementClientPrefix(settlementClient as never, "other")
  const otherSettlementClientPrefix = settlementClientPrefix({ kind: "manual", client: {} } as never, "owner")
  const otherSettlementClientOtherOwnerPrefix = settlementClientPrefix({ kind: "manual", client: {} } as never, "other")
  const candidatesKey = [...ownSettlementPrefix, "party-1", "originals"]
  const settlementHistoryKey = [...ownSettlementPrefix, "party-1", "history", 0]
  const otherCandidatesKey = [...otherSettlementPrefix, "party-1", "originals"]
  const otherSettlementClientKey = [...otherSettlementClientPrefix, "party-1", "originals"]
  const otherSettlementClientOtherOwnerKey = [...otherSettlementClientOtherOwnerPrefix, "party-1", "originals"]
  const filteredHistoryKey = transferHistoryKeys.filtered("owner", filters)
  const locationHistoryKey = transferHistoryKeys.location("owner", "warehouse-1", "WAREHOUSE")
  const otherHistoryKey = transferHistoryKeys.filtered("other", filters)
  const unrelatedKey = ["unrelated", "owner"]

  query.setQueryData(detailKey, { balance: 100 })
  query.setQueryData(otherDetailKey, { balance: 100 })
  query.setQueryData(otherClientDetailKey, { balance: 100 })
  query.setQueryData(candidatesKey, [{ remainingDzd: "100.00" }])
  query.setQueryData(settlementHistoryKey, [{ amountDzd: "100.00" }])
  query.setQueryData(otherCandidatesKey, [{ remainingDzd: "100.00" }])
  query.setQueryData(otherSettlementClientKey, [{ remainingDzd: "100.00" }])
  query.setQueryData(otherSettlementClientOtherOwnerKey, [{ remainingDzd: "100.00" }])
  query.setQueryData(filteredHistoryKey, { pages: [], pageParams: [] })
  query.setQueryData(locationHistoryKey, { pages: [], pageParams: [] })
  query.setQueryData(otherHistoryKey, { pages: [], pageParams: [] })
  query.setQueryData(unrelatedKey, "untouched")

  const candidates = renderHook(() => useQuery({
    queryKey: candidatesKey,
    queryFn: async () => [{ remainingDzd: `${balance.value}.00` }],
  }), { wrapper })
  const mutation = renderHook(() => useExactInventoryAction(inventoryClient), { wrapper })
  await waitFor(() => expect(debt.result.current.data).toEqual({ balance: 100 }))
  await waitFor(() => expect(candidates.result.current.data).toEqual([{ remainingDzd: "100.00" }]))

  balance.value = 60
  await act(async () => { await mutation.result.current.mutateAsync(payment) })
  await waitFor(() => expect(debt.result.current.data).toEqual({ balance: 60 }))
  await waitFor(() => expect(candidates.result.current.data).toEqual([{ remainingDzd: "60.00" }]))
  expect(debtClient.summary).toHaveBeenCalledTimes(2)
  expect(query.getQueryState(detailKey)?.isInvalidated).toBe(true)
  expect(query.getQueryState(settlementHistoryKey)?.isInvalidated).toBe(true)
  expect(query.getQueryState(filteredHistoryKey)?.isInvalidated).toBe(true)
  expect(query.getQueryState(locationHistoryKey)?.isInvalidated).toBe(true)
  expect(query.getQueryState(otherDetailKey)?.isInvalidated).toBe(false)
  expect(query.getQueryState(otherClientDetailKey)?.isInvalidated).toBe(true)
  expect(query.getQueryState(otherCandidatesKey)?.isInvalidated).toBe(false)
  expect(query.getQueryState(otherSettlementClientKey)?.isInvalidated).toBe(true)
  expect(query.getQueryState(otherSettlementClientOtherOwnerKey)?.isInvalidated).toBe(false)
  expect(query.getQueryState(otherHistoryKey)?.isInvalidated).toBe(false)
  expect(query.getQueryState(unrelatedKey)?.isInvalidated).toBe(false)

  const inactiveDetail = renderHook(() => useExactDebtDetail(debtClient, "debt-1"), { wrapper })
  await waitFor(() => expect(inactiveDetail.result.current.data).toEqual({ balance: 60 }))
  expect(debtClient.detail).toHaveBeenCalledTimes(1)
})

it("does not invalidate domain reads after a failed payment or a charge-only action", async () => {
  balance.value = 100
  const { query, wrapper, inventoryClient, recordPayment, debtKey } = fixture()
  const detailKey = [...debtKey.slice(0, 5), "detail", "debt-1"]
  const settlementKey = [...settlementClientPrefix(settlementClient as never, "owner"), "party-1", "originals"]
  query.setQueryData(detailKey, { balance: 100 })
  query.setQueryData(settlementKey, [{ remainingDzd: "100.00" }])
  const mutation = renderHook(() => useExactInventoryAction(inventoryClient), { wrapper })

  recordPayment.mockRejectedValueOnce(new Error("payment rejected"))
  await act(async () => { await expect(mutation.result.current.mutateAsync(payment)).rejects.toThrow("payment rejected") })
  expect(query.getQueryState(detailKey)?.isInvalidated).toBe(false)
  expect(query.getQueryState(settlementKey)?.isInvalidated).toBe(false)

  await act(async () => {
    await mutation.result.current.mutateAsync({ kind: "updateCharge", input: { requestId: "pending", chargeId: "charge-1", amountDzd: "1.00" } })
  })
  expect(query.getQueryState(detailKey)?.isInvalidated).toBe(false)
  expect(query.getQueryState(settlementKey)?.isInvalidated).toBe(false)
})

it("refreshes filtered and location transfer history without refetching debt reads after an asset transfer", async () => {
  balance.value = 100
  const { query, wrapper, inventoryClient, debt, debtKey } = fixture()
  const detailKey = [...debtKey.slice(0, 5), "detail", "debt-1"]
  const filteredHistoryKey = transferHistoryKeys.filtered("owner", filters)
  const locationHistoryKey = transferHistoryKeys.location("owner", "warehouse-1", "WAREHOUSE")
  const otherHistoryKey = transferHistoryKeys.filtered("other", filters)
  query.setQueryData(detailKey, { balance: 100 })
  query.setQueryData(filteredHistoryKey, { pages: [], pageParams: [] })
  query.setQueryData(locationHistoryKey, { pages: [], pageParams: [] })
  query.setQueryData(otherHistoryKey, { pages: [], pageParams: [] })
  const mutation = renderHook(() => useExactInventoryAction(inventoryClient), { wrapper })
  await waitFor(() => expect(debt.result.current.data).toEqual({ balance: 100 }))

  await act(async () => {
    await mutation.result.current.mutateAsync({ kind: "transferAsset", input: { requestId: "pending", assetUnitId: "asset-1", toWarehouseId: "warehouse-1" } })
  })
  expect(query.getQueryState(filteredHistoryKey)?.isInvalidated).toBe(true)
  expect(query.getQueryState(locationHistoryKey)?.isInvalidated).toBe(true)
  expect(query.getQueryState(otherHistoryKey)?.isInvalidated).toBe(false)
  expect(query.getQueryState(detailKey)?.isInvalidated).toBe(false)
  expect(debt.result.current.data).toEqual({ balance: 100 })
})

it("fetches the saved commerce client once and still refreshes other clients for that owner", async () => {
  const { query, wrapper, inventoryClient } = fixture()
  const otherClient = {
    listInvoices: vi.fn(async () => []),
    listOutbounds: vi.fn(async () => []),
  } as unknown as ExactInventoryClient
  const currentClient = {
    ...inventoryClient,
    listInvoices: vi.fn(async () => []),
    listOutbounds: vi.fn(async () => []),
  } as unknown as ExactInventoryClient
  const currentInvoices = renderHook(() => useExactInventoryInvoices(currentClient), { wrapper })
  const currentOutbounds = renderHook(() => useExactInventoryOutbounds(currentClient), { wrapper })
  const otherInvoices = renderHook(() => useExactInventoryInvoices(otherClient), { wrapper })
  const otherOutbounds = renderHook(() => useExactInventoryOutbounds(otherClient), { wrapper })
  const otherOwnerKey = [...exactCommercePrefix(currentClient), "other", "invoices"]
  query.setQueryData(otherOwnerKey, [])
  const mutation = renderHook(() => useExactInventoryAction(currentClient), { wrapper })
  await waitFor(() => expect(currentInvoices.result.current.data).toEqual([]))
  await waitFor(() => expect(currentOutbounds.result.current.data).toEqual([]))
  await waitFor(() => expect(otherInvoices.result.current.data).toEqual([]))
  await waitFor(() => expect(otherOutbounds.result.current.data).toEqual([]))

  await act(async () => { await mutation.result.current.mutateAsync(payment) })
  await waitFor(() => expect(currentInvoices.result.current.data).toEqual([]))
  await waitFor(() => expect(otherOutbounds.result.current.data).toEqual([]))
  expect(currentClient.listInvoices).toHaveBeenCalledTimes(2)
  expect(currentClient.listOutbounds).toHaveBeenCalledTimes(2)
  expect(otherClient.listInvoices).toHaveBeenCalledTimes(2)
  expect(otherClient.listOutbounds).toHaveBeenCalledTimes(2)
  expect(query.getQueryState(otherOwnerKey)?.isInvalidated).toBe(false)
})

const invoiceInput = {
  requestId: "pending", warehouseId: "warehouse-1",
  entries: [{ kind: "CONSUMABLE" as const, itemDefinitionId: "item-1", quantity: 1, unitPriceDzd: "100.00" }],
}
const outboundInput = {
  requestId: "pending", fromType: "WAREHOUSE" as const, fromId: "warehouse-1",
  counterpartyId: "party-1", transferType: "SALE" as const,
  items: [{ itemId: "item-1", optionId: "balance-1", quantity: 1, unitPriceDzd: "100.00" }],
}
const creationCases: { name: string; command: ExactInventoryAction; changesDebt: boolean }[] = [
  { name: "outbound payment", command: { kind: "recordOutboundPayment", input: { requestId: "pending", transferId: "transfer-1", amountDzd: "40.00" } }, changesDebt: true },
  { name: "debt invoice", command: { kind: "createInvoice", input: { ...invoiceInput, createDebt: true, externalCounterpartyId: "party-1", paymentInputType: "AMOUNT", paidAmountDzd: "0.00" } }, changesDebt: true },
  { name: "paid invoice", command: { kind: "createInvoice", input: { ...invoiceInput, createDebt: false } }, changesDebt: false },
  { name: "outbound debt", command: { kind: "createOutbound", input: { ...outboundInput, debtAmountDzd: "100.00" } }, changesDebt: true },
  { name: "zero outbound debt", command: { kind: "createOutbound", input: { ...outboundInput, debtAmountDzd: "0.00" } }, changesDebt: false },
  { name: "absent outbound debt", command: { kind: "createOutbound", input: outboundInput }, changesDebt: false },
]

it.each(creationCases)("refreshes the affected owner caches after $name", async ({ command, changesDebt }) => {
  balance.value = 100
  const { query, wrapper, inventoryClient, debt, debtKey } = fixture()
  await waitFor(() => expect(debt.result.current.data).toEqual({ balance: 100 }))
  const detailKey = [...debtKey.slice(0, 5), "detail", "debt-1"]
  const settlementPrefix = settlementClientPrefix(settlementClient as never, "owner")
  const candidateKey = [...settlementPrefix, "party-1", "originals"]
  const settlementHistoryKey = [...settlementPrefix, "party-1", "history", 0]
  const transferKeys = [transferHistoryKeys.filtered("owner", filters), transferHistoryKeys.location("owner", "warehouse-1", "WAREHOUSE")]
  const commerce = [...exactCommercePrefix(inventoryClient), "owner"]
  const outboundKeys = [[...commerce, "outbounds"], [...commerce, "outbound", "transfer-1"]]
  const otherOwnerKey = [...debtKey.slice(0, 4), "other", "detail", "debt-1"]
  for (const key of [detailKey, candidateKey, settlementHistoryKey, ...transferKeys, ...outboundKeys, otherOwnerKey]) query.setQueryData(key, { marker: "cached" })
  const mutation = renderHook(() => useExactInventoryAction(inventoryClient), { wrapper })
  await act(async () => { await mutation.result.current.mutateAsync(command) })
  for (const key of [detailKey, candidateKey, settlementHistoryKey]) expect(query.getQueryState(key)?.isInvalidated).toBe(changesDebt)
  for (const key of [...transferKeys, ...outboundKeys]) expect(query.getQueryState(key)?.isInvalidated).toBe(true)
  expect(query.getQueryState(otherOwnerKey)?.isInvalidated).toBe(false)
})
