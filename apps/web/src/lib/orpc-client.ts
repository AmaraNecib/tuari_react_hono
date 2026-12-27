import { createORPCClient, onError } from "@orpc/client"
import { RPCLink } from "@orpc/client/fetch"
import { createTanstackQueryUtils } from "@orpc/tanstack-query"
import type { AppClient, FinancialClient } from "@tuari/contracts"

import { desktopApiFetch } from "@/lib/desktop-api-bridge"
import { isDesktopRuntime } from "@/lib/desktop-auth-session"
import { resolveApiUrl } from "@/lib/runtime-config"

export function createRpcHeaders() {
  return {}
}

export function resolveRpcCredentials(): RequestCredentials {
  return isDesktopRuntime() ? "omit" : "include"
}

export const rpcLink = new RPCLink({
  url: () => resolveApiUrl("rpc"),
  headers: () => createRpcHeaders(),
  fetch: (request, init) =>
    isDesktopRuntime()
      ? desktopApiFetch(request, {
        ...init,
        authenticated: true,
      })
      : globalThis.fetch(request, {
        ...init,
        credentials: resolveRpcCredentials(),
    }),
  interceptors: [
    onError((error) => {
      if (import.meta.env.MODE === "test") return
      console.error("[web oRPC]", error)
    }),
  ],
})

export const rpcClient: AppClient = createORPCClient(rpcLink)

function forwardNamespace<Namespace extends object, Key extends keyof Namespace>(
  source: Namespace,
  keys: readonly Key[],
): Namespace {
  const target = {} as Namespace
  for (const key of keys) {
    const method = source[key] as (...args: never[]) => unknown
    Object.defineProperty(target, key, {
      configurable: true,
      enumerable: true,
      writable: true,
      value: (...args: never[]) => Reflect.apply(method, source, args),
    })
  }
  return target
}

// Financial routes are mounted by the parent integration lane; bind their exact
// contract to the existing authenticated transport without widening AppClient.
const financialProxy = createORPCClient<{ financial: FinancialClient }>(rpcLink).financial
// ORPC namespaces are callable proxies. Keep them behind plain stable records so
// React profiling can inspect props without invoking proxy path lookups.
export function createReactSafeFinancialClient(financialProxy: FinancialClient): FinancialClient {
  return {
    manualSettlement: forwardNamespace(financialProxy.manualSettlement, [
      "candidates", "accountHistory", "preview", "confirm", "history", "reverse",
    ]),
    experimentalSettlement: forwardNamespace(financialProxy.experimentalSettlement, [
      "candidates", "accountHistory", "preview", "confirm", "history", "reverse",
    ]),
    experimentalInvoices: forwardNamespace(financialProxy.experimentalInvoices, [
      "getInvoice", "listInvoices", "createInvoice", "updateInvoice", "receiveInvoice", "voidInvoice", "deleteDraft",
      "getPayment", "listPayments", "createPayment", "allocatePayment", "voidPayment", "deleteUnallocatedPayment",
      "splitPayment",
    ]),
    metadata: (...args) => financialProxy.metadata(...args),
    debts: forwardNamespace(financialProxy.debts, [
      "summary", "detail", "create", "post", "pay", "correct", "void", "settle",
    ]),
    invoices: forwardNamespace(financialProxy.invoices, [
      "getInvoice", "listInvoices", "createInvoice", "updateInvoice", "receiveInvoice", "voidInvoice", "deleteDraft",
      "getPayment", "listPayments", "createPayment", "allocatePayment", "voidPayment", "deleteUnallocatedPayment",
      "splitPayment",
    ]),
    inventory: forwardNamespace(financialProxy.inventory, [
      "definitions", "transferHistory", "assetHistory", "listInvoices", "getInvoice", "createInvoice", "recordPayment",
      "locationContents", "transferAsset", "transferConsumable", "listOutbounds", "getOutbound", "recordOutboundPayment",
      "createOutbound", "chargeDefault", "projectCharges", "projectContribution", "updateCharge", "voidCharge",
    ]),
    expenses: forwardNamespace(financialProxy.expenses, [
      "expensesList", "expensesGet", "expensesCreate", "expensesUpdate", "expensesVoid",
    ]),
    reports: forwardNamespace(financialProxy.reports, ["generate"]),
  }
}

export const financialClient: FinancialClient = createReactSafeFinancialClient(financialProxy)
/** Configured oRPC client for API calls. */
export const orpc = createTanstackQueryUtils(rpcClient)
