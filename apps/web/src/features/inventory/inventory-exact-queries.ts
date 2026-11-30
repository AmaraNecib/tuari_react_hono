import type { ExactInventoryClient, ExactInventoryInvoiceInput, ExactInventoryPayment, ExactInventoryOutboundPayment, ExactInventoryAssetTransfer, ExactInventoryConsumableTransfer, ExactInventoryOutboundInput, ExactInventoryChargeUpdate, ExactInventoryChargeVoid } from "@tuari/contracts"
import { useWorkspaceScopedQuery } from "@/features/app-shell/workspace-queries"
import { exactCommercePrefix, useExactCommerceMutation } from "@/features/shared/exact-commerce-queries"
import type { QueryClient } from "@tanstack/react-query"
export type ExactInventoryAction =
  | { kind: "createInvoice"; input: ExactInventoryInvoiceInput }
  | { kind: "recordPayment"; input: ExactInventoryPayment }
  | { kind: "recordOutboundPayment"; input: ExactInventoryOutboundPayment }
  | { kind: "transferAsset"; input: ExactInventoryAssetTransfer }
  | { kind: "transferConsumable"; input: ExactInventoryConsumableTransfer }
  | { kind: "createOutbound"; input: ExactInventoryOutboundInput }
  | { kind: "updateCharge"; input: ExactInventoryChargeUpdate }
  | { kind: "voidCharge"; input: ExactInventoryChargeVoid }
export async function invalidateExactInventoryDebtQueries(
  queries: QueryClient,
  owner: string,
  refresh: {
    debts: boolean
    settlements: boolean
    transferHistory: boolean
    commerceDebtViews?: boolean
    excludeCommerceScope?: number
  } = { debts: true, settlements: true, transferHistory: true, commerceDebtViews: true },
) {
  await queries.invalidateQueries({
    predicate: query => {
      const key = query.queryKey
      const commerceDebtView = refresh.commerceDebtViews && key[0] === "phase1" && key[1] === "workspace" && key[2] === "exact-commerce"
        && key[3] !== refresh.excludeCommerceScope && key[4] === owner
        && ["invoices", "invoice", "outbounds", "outbound"].includes(String(key[5]))
      const exactDebt = refresh.debts && key[0] === "phase1" && key[1] === "workspace" && key[2] === "debts-exact" && key[4] === owner
      const settlement = refresh.settlements && key[0] === "manual-settlement" && key[3] === owner
      const transferHistory = refresh.transferHistory && key[0] === "inventory" && key[1] === "transfer-history" && key[2] === owner
      return commerceDebtView || exactDebt || settlement || transferHistory
    },
  })
}
export function useExactInventoryInvoices(client: ExactInventoryClient, { enabled = true }: { enabled?: boolean } = {}) {
  return useWorkspaceScopedQuery({ key: owner => [...exactCommercePrefix(client), owner, "invoices"], enabled, queryFn: () => client.listInvoices() })
}
export function useExactInventoryDefinitions(client: ExactInventoryClient) {
  return useWorkspaceScopedQuery({ key: owner => [...exactCommercePrefix(client), owner, "definitions"], queryFn: () => client.definitions() })
}
export function useExactInventoryDetail(client: ExactInventoryClient, id: string | null) {
  return useWorkspaceScopedQuery({ key: owner => [...exactCommercePrefix(client), owner, "invoice", id], enabled: id !== null,
    queryFn: () => { if (!id) throw new Error("Select an inventory invoice"); return client.getInvoice({ id }) } })
}
export function useExactInventoryLocation(client: ExactInventoryClient, location: { warehouseId?: string; projectId?: string } | null) {
  return useWorkspaceScopedQuery({ key: owner => [...exactCommercePrefix(client), owner, "location", location], enabled: location !== null,
    queryFn: () => { if (!location) throw new Error("Select an inventory location"); return client.locationContents(location) } })
}
export function useExactInventoryOutbound(client: ExactInventoryClient, id: string | null) {
  return useWorkspaceScopedQuery({ key: owner => [...exactCommercePrefix(client), owner, "outbound", id], enabled: id !== null,
    queryFn: () => { if (!id) throw new Error("Select an outbound transfer"); return client.getOutbound({ id }) } })
}
export function useExactInventoryOutbounds(client: ExactInventoryClient) {
  return useWorkspaceScopedQuery({ key: owner => [...exactCommercePrefix(client), owner, "outbounds"], queryFn: () => client.listOutbounds() })
}
export function useExactProjectContribution(client: ExactInventoryClient, projectId: string | null) {
  return useWorkspaceScopedQuery({ key: owner => [...exactCommercePrefix(client), owner, "contribution", projectId], enabled: projectId !== null,
    queryFn: () => { if (!projectId) throw new Error("Select a project"); return client.projectContribution({ projectId }) } })
}
export function useExactAssetHistory(client: ExactInventoryClient, assetUnitId: string | null) {
  return useWorkspaceScopedQuery({ key: owner => [...exactCommercePrefix(client), owner, "asset-history", assetUnitId], enabled: assetUnitId !== null,
    queryFn: () => { if (!assetUnitId) throw new Error("Select an inventory asset"); return client.assetHistory({ assetUnitId }) } })
}
export function useExactProjectCharges(client: ExactInventoryClient, projectId: string | null) {
  return useWorkspaceScopedQuery({ key: owner => [...exactCommercePrefix(client), owner, "charges", projectId], enabled: projectId !== null,
    queryFn: () => { if (!projectId) throw new Error("Select a project"); return client.projectCharges({ projectId }) } })
}
export function useExactInventoryAction(client: ExactInventoryClient) {
  return useExactCommerceMutation<ExactInventoryAction, unknown>(client, command => {
    switch (command.kind) {
      case "createInvoice": return client.createInvoice(command.input)
      case "recordPayment": return client.recordPayment(command.input)
      case "recordOutboundPayment": return client.recordOutboundPayment(command.input)
      case "transferAsset": return client.transferAsset(command.input)
      case "transferConsumable": return client.transferConsumable(command.input)
      case "createOutbound": return client.createOutbound(command.input)
      case "updateCharge": return client.updateCharge(command.input)
      case "voidCharge": return client.voidCharge(command.input)
    }
  }, async (queries, owner, command) => {
    if (command.kind === "updateCharge" || command.kind === "voidCharge") return
    const debtChanged = command.kind === "recordPayment"
      || command.kind === "recordOutboundPayment"
      || (command.kind === "createInvoice" && command.input.createDebt === true)
      || (command.kind === "createOutbound" && Number(command.input.debtAmountDzd ?? 0) > 0)
    await invalidateExactInventoryDebtQueries(queries, owner, {
      debts: debtChanged,
      settlements: debtChanged,
      transferHistory: true,
      commerceDebtViews: command.kind === "createInvoice" || command.kind === "recordPayment"
        || command.kind === "recordOutboundPayment" || command.kind === "createOutbound",
      excludeCommerceScope: exactCommercePrefix(client)[3],
    })
  })
}
