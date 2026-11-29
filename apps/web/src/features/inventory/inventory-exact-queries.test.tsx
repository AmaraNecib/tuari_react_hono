// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query"
import type { ExactDebtsClient, ExactInventoryClient } from "@tuari/contracts"
import { afterEach, expect, it, vi } from "vitest"
import { sessionQueryKey } from "@/features/app-shell/workspace-keys"
import { useExactDebtDetail, useExactDebtSummary } from "@/features/debts/debts-exact-queries"
import { settlementClientPrefix } from "@/features/debts/settlement-client"
import { transferHistoryKeys } from "./transfer-history-hooks"
import { useExactInventoryAction } from "./inventory-exact-queries"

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
