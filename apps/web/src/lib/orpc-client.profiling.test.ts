// @vitest-environment jsdom
import * as nativeNodeConsole from "node:console"
import { createRequire } from "node:module"
import { performance as nodePerformance } from "node:perf_hooks"
import { afterEach, describe, expect, it } from "vitest"
import { createORPCClient } from "@orpc/client"
import type { FinancialClient } from "@tuari/contracts"

import { createReactSafeFinancialClient } from "./orpc-client"

const require = createRequire(import.meta.url)
const hookKey = "__REACT_DEVTOOLS_GLOBAL_HOOK__"
const previousHook = globalThis[hookKey as keyof typeof globalThis]
const previousConsoleDescriptor = Object.getOwnPropertyDescriptor(globalThis, "console")
const previousPerformanceDescriptor = Object.getOwnPropertyDescriptor(globalThis, "performance")

function installProfilingHook() {
  const hook = {
    supportsFiber: true,
    isDisabled: false,
    renderers: new Map(),
    inject(renderer: unknown) { this.renderers.set(1, renderer); return 1 },
    onCommitFiberRoot() {},
    onCommitFiberUnmount() {},
    checkDCE() {},
  }
  Object.defineProperty(globalThis, hookKey, { configurable: true, value: hook })
  return hook
}

describe("React-safe financial client", () => {
  afterEach(() => {
    if (previousHook === undefined) delete (globalThis as Record<string, unknown>)[hookKey]
    else Object.defineProperty(globalThis, hookKey, { configurable: true, value: previousHook })
    if (previousConsoleDescriptor) Object.defineProperty(globalThis, "console", previousConsoleDescriptor)
    else delete (globalThis as Record<string, unknown>).console
    if (previousPerformanceDescriptor) Object.defineProperty(globalThis, "performance", previousPerformanceDescriptor)
    else delete (globalThis as Record<string, unknown>).performance
    document.body.innerHTML = ""
  })

  it("renders unresolved-to-ready stable namespace props through React profiling", () => {
    const hook = installProfilingHook()
    Object.defineProperty(globalThis, "performance", { configurable: true, writable: true, value: nodePerformance })
    const calls: unknown[][] = []
    const proxy = createORPCClient<{ financial: FinancialClient }>({
      call(...args: unknown[]) { calls.push(args); return Promise.resolve({}) },
    }).financial
    const stableNamespace = proxy.experimentalSettlement
    const safe = createReactSafeFinancialClient(proxy)
    const stableSafeSettlement = safe.experimentalSettlement
    let inspectedFunctionNames = 0
    Object.defineProperty(stableSafeSettlement.candidates, "name", {
      configurable: true,
      get() {
        inspectedFunctionNames += 1
        return "candidates"
      },
    })
    Object.defineProperty(globalThis, "console", { configurable: true, writable: true, value: nativeNodeConsole })
    expect(typeof console.timeStamp).toBe("function")
    expect(typeof performance.measure).toBe("function")
    const React = require("react") as typeof import("react")
    const { createRoot } = require("react-dom/client") as typeof import("react-dom/client")
    const { flushSync } = require("react-dom") as typeof import("react-dom")
    const host = document.createElement("div")
    document.body.append(host)
    const root = createRoot(host)
    function Child({ count }: { service: unknown; count: number }) {
      return React.createElement("div", null, `count:${count}`)
    }
    const profiled = (service: unknown, count: number) => React.createElement(
      React.Profiler,
      { id: "financial-client-props", onRender() {} },
      React.createElement(Child, { service, count }),
    )

    flushSync(() => root.render(profiled(undefined, 1)))
    const readyService = () => ({
      kind: "experimental",
      client: safe.experimentalSettlement,
      invoices: safe.experimentalInvoices,
    })
    flushSync(() => root.render(profiled(readyService(), 2)))
    flushSync(() => root.render(profiled(readyService(), 3)))

    expect(hook.renderers.size).toBeGreaterThan(0)
    expect(performance.getEntriesByType("measure").length).toBeGreaterThan(0)
    expect(inspectedFunctionNames).toBeGreaterThan(0)
    expect(host.textContent).toBe("count:3")
    expect(Object.getPrototypeOf(stableSafeSettlement)).toBe(Object.prototype)
    expect(safe.experimentalSettlement).toBe(stableSafeSettlement)
    expect(stableSafeSettlement).not.toBe(stableNamespace)
    expect(calls).toEqual([])
    root.unmount()
  })

  it("preserves wrapper-boundary argument, options, context, receiver, and promise identity", () => {
    const expectedPromise = Promise.resolve({ marker: "original result" })
    const calls: Array<{ receiver: unknown; args: unknown[] }> = []
    const ordinaryMethod = function (this: unknown, ...args: unknown[]) {
      calls.push({ receiver: this, args })
      return expectedPromise
    }
    const methodNames = [
      "candidates", "accountHistory", "preview", "confirm", "history", "reverse", "summary", "detail",
      "create", "post", "pay", "correct", "void", "settle", "getInvoice", "listInvoices", "createInvoice",
      "updateInvoice", "receiveInvoice", "voidInvoice", "deleteDraft", "getPayment", "listPayments", "createPayment",
      "allocatePayment", "voidPayment", "deleteUnallocatedPayment", "splitPayment", "definitions",
      "transferHistory", "assetHistory", "recordPayment", "locationContents", "transferAsset",
      "transferConsumable", "listOutbounds", "getOutbound", "recordOutboundPayment", "createOutbound",
      "chargeDefault", "projectCharges", "projectContribution", "updateCharge", "voidCharge", "expensesList", "expensesGet",
      "expensesCreate", "expensesUpdate", "expensesVoid", "generate",
    ]
    const ordinaryNamespace = Object.fromEntries(methodNames.map((name) => [name, ordinaryMethod]))
    const ordinaryClient = {
      manualSettlement: ordinaryNamespace,
      experimentalSettlement: ordinaryNamespace,
      experimentalInvoices: ordinaryNamespace,
      metadata: ordinaryMethod,
      debts: ordinaryNamespace,
      invoices: ordinaryNamespace,
      inventory: ordinaryNamespace,
      expenses: ordinaryNamespace,
      reports: ordinaryNamespace,
    } as unknown as FinancialClient
    const safe = createReactSafeFinancialClient(ordinaryClient)
    const input = { id: "debt-17" }
    const context = { requestId: "request-9" }
    const controller = new AbortController()
    const options = { context, signal: controller.signal }

    const result = safe.debts.detail(input, options)

    expect(result).toBe(expectedPromise)
    expect(calls).toHaveLength(1)
    expect(calls[0]?.receiver).toBe(ordinaryNamespace)
    expect(calls[0]?.args[0]).toBe(input)
    expect(calls[0]?.args[1]).toBe(options)
    expect((calls[0]?.args[1] as typeof options).context).toBe(context)
    expect((calls[0]?.args[1] as typeof options).signal).toBe(controller.signal)
  })

  it("preserves ORPC-normalized context and rejected promises", async () => {
    const expectedError = new Error("transport failed")
    const calls: unknown[][] = []
    const proxy = createORPCClient<{ financial: FinancialClient }>({
      call(...args: unknown[]) {
        calls.push(args)
        return Promise.reject(expectedError)
      },
    }).financial
    const safe = createReactSafeFinancialClient(proxy)
    const input = { id: "debt-17" }
    const controller = new AbortController()
    const options = { context: { requestId: "request-9" }, signal: controller.signal }
    const promise = safe.debts.detail(input, options)

    expect(Object.keys(safe)).toEqual([
      "manualSettlement", "experimentalSettlement", "experimentalInvoices", "metadata",
      "debts", "invoices", "inventory", "expenses", "reports",
    ])
    expect(Object.getPrototypeOf(safe.debts)).toBe(Object.prototype)
    expect(Object.keys(safe.debts)).toEqual([
      "summary", "detail", "create", "post", "pay", "correct", "void", "settle",
    ])
    expect(Object.keys(safe.manualSettlement)).toEqual([
      "candidates", "accountHistory", "preview", "confirm", "history", "reverse",
    ])
    expect(Object.keys(safe.experimentalSettlement)).toEqual([
      "candidates", "accountHistory", "preview", "confirm", "history", "reverse",
    ])
    expect(Object.keys(safe.experimentalInvoices)).toEqual([
      "getInvoice", "listInvoices", "createInvoice", "updateInvoice", "receiveInvoice", "voidInvoice", "deleteDraft",
      "getPayment", "listPayments", "createPayment", "allocatePayment", "voidPayment", "deleteUnallocatedPayment",
      "splitPayment",
    ])
    expect(Object.keys(safe.invoices)).toEqual([
      "getInvoice", "listInvoices", "createInvoice", "updateInvoice", "receiveInvoice", "voidInvoice", "deleteDraft",
      "getPayment", "listPayments", "createPayment", "allocatePayment", "voidPayment", "deleteUnallocatedPayment",
      "splitPayment",
    ])
    expect(Object.keys(safe.inventory)).toEqual([
      "definitions", "transferHistory", "assetHistory", "listInvoices", "getInvoice", "createInvoice", "recordPayment",
      "locationContents", "transferAsset", "transferConsumable", "listOutbounds", "getOutbound", "recordOutboundPayment",
      "createOutbound", "chargeDefault", "projectCharges", "projectContribution", "updateCharge", "voidCharge",
    ])
    expect(Object.keys(safe.expenses)).toEqual(["expensesList", "expensesGet", "expensesCreate", "expensesUpdate", "expensesVoid"])
    expect(Object.keys(safe.reports)).toEqual(["generate"])
    expect(safe.debts.detail).toBe(safe.debts.detail)
    await expect(promise).rejects.toBe(expectedError)
    expect(calls).toHaveLength(1)
    expect(calls[0]?.[0]).toEqual(["financial", "debts", "detail"])
    expect(calls[0]?.[1]).toBe(input)
    expect(calls[0]?.[2]).toMatchObject(options)
    expect((calls[0]?.[2] as { context?: unknown }).context).toBe(options.context)
    expect((calls[0]?.[2] as { signal?: AbortSignal }).signal).toBe(controller.signal)
  })
})
