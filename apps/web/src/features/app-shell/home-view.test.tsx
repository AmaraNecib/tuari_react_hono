// @vitest-environment jsdom

import { act, cleanup, configure, fireEvent, screen, waitFor, within } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  demoUser,
  exactDebtCommandMock,
  getInvoiceGroupQueryState,
  getSearchQueryState,
  makeWorkspaceData,
  mockAllMutations,
  renderWorkspace,
  resetAllMutations,
} from "./__test-utils__/workspace-fixtures"
import type { WorkspaceMocks } from "./__test-utils__/workspace-fixtures"
import { HomeView } from "./home-view"
import * as workspaceQueries from "./workspace-queries"
import { AppPreferencesProvider } from "@/features/preferences/preferences"
import { i18n } from "@/i18n"

// Spy on the splashscreen-readiness hook so the wiring seam between the
// shell and the Tauri reveal can be asserted without invoking IPC.
vi.mock("@/hooks/use-notify-app-ready", () => ({
  useNotifyAppReady: vi.fn(),
}))

vi.mock("@/features/inventory/transfer-history-page", () => ({
  TransferHistoryPage: () => <h1>transfer-history-page</h1>,
}))

const { approveEmployeeEarningMutate } = vi.hoisted(() => ({ approveEmployeeEarningMutate: vi.fn() }))
vi.mock("@/features/employees/employee-earnings-queries", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/features/employees/employee-earnings-queries")>()
  return {
    ...actual,
    // Shell tests control ledger status independently of the payroll read.
    // Payroll data and authenticated route wiring have their own connected proof.
    useEmployeePayrollQuery: () => ({ data: undefined, isPending: false, isError: false, refetch: vi.fn() }),
    useApproveEmployeeEarningMutation: () => ({ isPending: false, mutateAsync: approveEmployeeEarningMutate }),
  }
})

import { useNotifyAppReady } from "@/hooks/use-notify-app-ready"

const useNotifyAppReadyMock = vi.mocked(useNotifyAppReady)

// Load-sensitive suite: page renders can exceed the default 1s async wait
// under full-suite parallel load (see issue #219). Raise the default for all
// findBy*/waitFor calls in this file. Sections are lazy-loaded (issue #286):
// the heavy employees chunk needs extra headroom under parallel load.
configure({ asyncUtilTimeout: 20000 })
// Sections are lazy-loaded (issue #286): the employees chunk in particular is
// heavy under full-suite parallel load, so give the suite a longer test
// timeout than the 5s vitest default.
vi.setConfig({ testTimeout: 30000 })

let mocks: WorkspaceMocks

beforeEach(() => {
  mocks = mockAllMutations()
  resetAllMutations(mocks)
  approveEmployeeEarningMutate.mockReset()
  useNotifyAppReadyMock.mockClear()
  window.localStorage.clear()
  document.documentElement.className = ""
  document.documentElement.lang = "ar"
  document.documentElement.dir = "rtl"
})

afterEach(() => {
  cleanup()
  // Restore the viewport width overridden by mobile-drawer tests so it cannot
  // leak into later tests in this file (issue #284 test hygiene).
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    value: 1024,
    writable: true,
  })
})

describe("HomeView workspace shell", () => {
  it.each(["debts", "debt-create"] as const)("offers every employee role and submits manager IDs on %s", async page => {
    exactDebtCommandMock.mockClear()
    const data = makeWorkspaceData()
    const manager = data.employees[0]!
    const warehouseManager = { ...manager, id: "warehouse-manager-debt", firstName: "مدير", lastName: "المستودع", roleId: "role-warehouse-manager" }
    renderWorkspace(page, { sessionUser: demoUser, workspaceData: { ...data, employees: [...data.employees, warehouseManager] } })
    fireEvent.click(await screen.findByRole("tab", { name: i18n.t("exactDebts.accountsTab") }))
    const select = await screen.findByRole("combobox", { name: "الطرف" })
    expect(within(select).getAllByRole("option").map(option => (option as HTMLOptionElement).value)).toEqual(expect.arrayContaining(["employee-worker-1", manager.id, warehouseManager.id]))
    for (const id of [manager.id, warehouseManager.id]) {
      fireEvent.change(select, { target: { value: id } })
      fireEvent.change(screen.getByRole("textbox", { name: "سبب الدين" }), { target: { value: "Manager debt" } })
      fireEvent.click(screen.getByRole("button", { name: "حفظ الحساب" }))
      await waitFor(() => expect(exactDebtCommandMock).toHaveBeenLastCalledWith(expect.objectContaining({
        kind: "create", input: expect.objectContaining({ partyType: "INTERNAL_WORKER", workerId: id, direction: "PAYABLE" }),
      })))
    }
  })

  it("mounts the report builder from the reports workspace page", async () => {
    renderWorkspace("reports", { sessionUser: demoUser })

    expect(await screen.findByRole("heading", { name: "تقارير مالية" })).toBeTruthy()
    const sidebar = screen.getByRole("navigation", { name: i18n.t("shell.mainNavigation") })
    expect(within(sidebar).getByText("تقارير مالية")).toBeTruthy()
    expect(screen.getByRole("button", { name: "إنشاء التقرير" })).toBeTruthy()
  })

  it.each([
    ["transfer-history", "transfer-history-page", "exact-purchases"],
    ["inventory", "exact-purchases", "transfer-history-page"],
  ] as const)("keeps transfer history separate from inventory for %s", async (page, expectedPage, otherPage) => {
    renderWorkspace(page, { sessionUser: demoUser })

    expect(await screen.findByRole("heading", { name: expectedPage })).toBeTruthy()
    expect(screen.queryByRole("heading", { name: otherPage })).toBeNull()
    const inventoryNavigation = screen.queryByRole("navigation", { name: i18n.t("exactCommerce.navigation") })
    if (page === "inventory") {
      expect(inventoryNavigation).toBeTruthy()
      const catalogLabel = i18n.t("inventoryPage.itemDefinitions.title")
      fireEvent.click(within(inventoryNavigation!).getByRole("button", { name: catalogLabel }))
      expect(await screen.findByRole("heading", { name: catalogLabel })).toBeTruthy()
      expect(screen.queryByRole("heading", { name: expectedPage })).toBeNull()
      fireEvent.click(within(inventoryNavigation!).getByRole("button", { name: i18n.t("exactCommerce.inventoryTitle") }))
      expect(await screen.findByRole("heading", { name: expectedPage })).toBeTruthy()
    } else {
      expect(inventoryNavigation).toBeNull()
    }
  })

  it("boots on the Arabic RTL sign-in screen", () => {
    renderWorkspace()

    expect(document.documentElement.lang).toBe("ar")
    expect(document.documentElement.dir).toBe("rtl")
    expect(screen.getByLabelText("رقم الهاتف")).toBeTruthy()
    expect(screen.getByRole("button", { name: "دخول إلى مساحة العمل" })).toBeTruthy()
  })

  it("opens the signed-in workspace without a first-run tour, including after remount", async () => {
    const first = renderWorkspace("dashboard", { sessionUser: demoUser })
    expect(await screen.findByRole("navigation")).toBeTruthy()
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 600)) })
    expect(screen.queryByRole("dialog")).toBeNull()
    expect(window.localStorage.getItem("journey-home-tour-status")).toBeNull()
    first.unmount()

    renderWorkspace("dashboard", { sessionUser: demoUser })
    expect(await screen.findByRole("navigation")).toBeTruthy()
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 600)) })
    expect(screen.queryByRole("dialog")).toBeNull()
    expect(window.localStorage.getItem("journey-home-tour-status")).toBeNull()
  })

  it("signals app readiness once the initial auth state has settled", () => {
    // Fixture mocks resolve synchronously, so the auth state is ready on
    // the first render and the splashscreen reveal fires immediately.
    renderWorkspace()

    expect(useNotifyAppReadyMock).toHaveBeenCalledWith(true)
  })

  it("stays unready while the initial auth state is still loading", () => {
    renderWorkspace("dashboard", { setupStatus: undefined, setupPending: true })

    expect(useNotifyAppReadyMock).toHaveBeenCalledWith(false)
  })

  it("shows first-user bootstrap when there are no auth users yet", async () => {
    mocks.bootstrapMutate.mockResolvedValue({ success: true })
    mocks.signInMutate.mockResolvedValue(undefined)

    renderWorkspace("dashboard", { setupStatus: { hasUsers: false } })

    fireEvent.change(screen.getByLabelText("الاسم الكامل"), {
      target: { value: "أحمد بن صالح" },
    })
    fireEvent.change(screen.getByLabelText("رقم الهاتف"), {
      target: { value: "0612345678" },
    })
    fireEvent.change(screen.getByLabelText("كلمة المرور"), {
      target: { value: "password123" },
    })
    fireEvent.click(screen.getByRole("button", { name: "إنشاء الحساب الأول" }))

    await waitFor(() => {
      expect(mocks.bootstrapMutate).toHaveBeenCalledWith({
        name: "أحمد بن صالح",
        phone: "0612345678",
        password: "password123",
      })
    })
  })

  it("keeps the auth shell loading until setup status is known", () => {
    renderWorkspace("dashboard", { setupStatus: undefined, setupPending: true })

    expect(screen.getByRole("status", { name: "loading auth" })).toBeTruthy()
    expect(screen.queryByRole("button", { name: "دخول إلى مساحة العمل" })).toBeNull()
  })

  it("shows a retry state when auth startup fails", () => {
    renderWorkspace("dashboard", {
      setupStatus: undefined,
      setupError: new Error("Timed out while starting the local API."),
    })

    expect(screen.getByRole("heading", { name: "تعذر تحميل شاشة الدخول" })).toBeTruthy()
    expect(
      screen.getByText(
        "تعذر الوصول إلى الخدمة المحلية. تحقق من اكتمال ملفات التطبيق ثم أعد المحاولة.",
      ),
    ).toBeTruthy()
    expect(screen.getByRole("button", { name: "إعادة المحاولة" })).toBeTruthy()
  })

  it("shows the sign-in error message inside the form", async () => {
    mocks.signInMutate.mockRejectedValue(new Error("رقم الهاتف أو كلمة المرور غير صحيحة."))

    renderWorkspace()

    fireEvent.change(screen.getByLabelText("رقم الهاتف"), {
      target: { value: "0612345678" },
    })
    fireEvent.change(screen.getByLabelText("كلمة المرور"), {
      target: { value: "password123" },
    })
    fireEvent.click(screen.getByRole("button", { name: "دخول إلى مساحة العمل" }))

    await waitFor(() => {
      expect(screen.getByText("رقم الهاتف أو كلمة المرور غير صحيحة.")).toBeTruthy()
    })
  })

  it("shows the bootstrap-specific fallback when first-user setup fails without a server message", async () => {
    mocks.bootstrapMutate.mockRejectedValue({})

    renderWorkspace("dashboard", { setupStatus: { hasUsers: false } })

    fireEvent.change(screen.getByLabelText("الاسم الكامل"), {
      target: { value: "أحمد بن صالح" },
    })
    fireEvent.change(screen.getByLabelText("رقم الهاتف"), {
      target: { value: "0612345678" },
    })
    fireEvent.change(screen.getByLabelText("كلمة المرور"), {
      target: { value: "password123" },
    })
    fireEvent.click(screen.getByRole("button", { name: "إنشاء الحساب الأول" }))

    await waitFor(() => {
      expect(
        screen.getByText(
          "تعذر إكمال إعداد المستخدم الأول الآن. أعد المحاولة بعد التحقق من بيانات التهيئة.",
        ),
      ).toBeTruthy()
    })
  })

  it("shows a retry state when workspace data settles without payload", () => {
    renderWorkspace("dashboard", { sessionUser: demoUser, workspaceData: undefined })

    expect(screen.getByText("تعذر تحميل بيانات مساحة العمل الآن.")).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "إعادة المحاولة" }))

    expect(mocks.workspaceRefetch).toHaveBeenCalledTimes(1)
  })

  it("shows dashboard as a separate page", async () => {
    renderWorkspace("dashboard", { sessionUser: demoUser })

    expect(await screen.findByRole("heading", { name: "لوحة التحكم" })).toBeTruthy()
    expect(screen.getByText("العمال النشطون")).toBeTruthy()
    expect(screen.queryByText("أنت هنا الآن")).toBeNull()
  })

  it("shows employees on their own page with clear action buttons", async () => {
    renderWorkspace("employees", { sessionUser: demoUser })

    expect(await screen.findByRole("heading", { name: "العاملون" })).toBeTruthy()
    expect(screen.getByText("علي بن حميد")).toBeTruthy()
    expect(screen.queryByText(/^المدير:/)).toBeNull()
    expect(screen.getAllByRole("button", { name: "عرض" }).length).toBeGreaterThan(0)
    expect(screen.getAllByRole("button", { name: "تعديل" }).length).toBeGreaterThan(0)
    expect(screen.getAllByRole("button", { name: "إنهاء" }).length).toBeGreaterThan(0)
    expect(screen.getAllByRole("button", { name: "حذف" }).length).toBeGreaterThan(0)
  })

  it("searches employees server-side across all records (issue #183)", async () => {
    renderWorkspace("employees", { sessionUser: demoUser })

    expect(await screen.findByRole("heading", { name: "العاملون" })).toBeTruthy()
    // أحمد بلخير appears in both the name cell and the manager column.
    expect(screen.getAllByText("أحمد بلخير").length).toBeGreaterThan(0)
    expect(screen.getByText("علي بن حميد")).toBeTruthy()

    // The old local-page hint must be gone: search is no longer page-local.
    expect(
      screen.queryByText("يبحث في الصفحة الحالية فقط. اعمل مسح لرؤية جميع النتائج."),
    ).toBeNull()

    const searchInput = screen.getByPlaceholderText("بحث...")
    // Each employee row renders one "عرض" action button, so the count is the
    // number of rows the server-side search returned. queryAllBy* so the
    // zero-row case is assertable.
    const rowCount = () => screen.queryAllByRole("button", { name: "عرض" }).length

    // Search by last name — only أحمد بلخير matches.
    fireEvent.change(searchInput, { target: { value: "بلخير" } })
    await waitFor(() => expect(rowCount()).toBe(1))
    expect(screen.queryByText("علي بن حميد")).toBeNull()

    // Search that matches nobody — empty state, no stale rows.
    fireEvent.change(searchInput, { target: { value: "0555000000" } })
    await waitFor(() => expect(rowCount()).toBe(0))
    expect(screen.getByText("لا توجد بيانات في هذا القسم حاليًا.")).toBeTruthy()

    // Search by phone digits — only علي بن حميد matches; أحمد remains only
    // as علي's manager-cell label, not as a row.
    fireEvent.change(searchInput, { target: { value: "0555200120" } })
    await waitFor(() => expect(rowCount()).toBe(1))
    expect(screen.getByText("علي بن حميد")).toBeTruthy()
    expect(screen.getAllByText("أحمد بلخير")).toHaveLength(1)

    // Search by role label — only أحمد بلخير (مدير مشروع) matches; علي (عامل)
    // does not. This pins the server-side role-label regression fix (PR #329).
    // (Sync point is content, not count: the previous step also left 1 row.)
    fireEvent.change(searchInput, { target: { value: "مدير" } })
    await waitFor(() => expect(screen.queryByText("علي بن حميد")).toBeNull())
    expect(screen.getByText("أحمد بلخير")).toBeTruthy()
    expect(rowCount()).toBe(1)

    // Clearing the search restores every record.
    fireEvent.change(searchInput, { target: { value: "" } })
    await waitFor(() => expect(rowCount()).toBe(2))
    expect(screen.getByText("علي بن حميد")).toBeTruthy()
  })

  it("opens a dedicated employee create page with batch submission", async () => {
    mocks.createEmployeesBatchMutate.mockResolvedValue({ createdCount: 2 })

    renderWorkspace("employees-create", { sessionUser: demoUser })

    expect(await screen.findByRole("heading", { name: "صفحة إضافة العاملين" })).toBeTruthy()

    fireEvent.click(screen.getByRole("button", { name: "إضافة عامل آخر" }))
    fireEvent.change(screen.getAllByLabelText("الاسم الأول")[0]!, {
      target: { value: "سمير" },
    })
    fireEvent.change(screen.getAllByLabelText("اللقب")[0]!, {
      target: { value: "بوقرة" },
    })
    fireEvent.change(screen.getAllByLabelText("رقم الهاتف")[0]!, {
      target: { value: "0555123456" },
    })
    fireEvent.change(screen.getAllByLabelText("صلاحية التطبيق")[0]!, {
      target: { value: "role-project-manager" },
    })
    fireEvent.change(screen.getAllByPlaceholderText("10000")[0]!, {
      target: { value: "95000" },
    })
    fireEvent.change(screen.getAllByLabelText("دورية الأجر")[0]!, {
      target: { value: "MONTHLY" },
    })

    fireEvent.change(screen.getAllByLabelText("الاسم الأول")[1]!, {
      target: { value: "نجيب" },
    })
    fireEvent.change(screen.getAllByLabelText("اللقب")[1]!, {
      target: { value: "قاسمي" },
    })
    fireEvent.change(screen.getAllByLabelText("رقم الهاتف")[1]!, {
      target: { value: "0666123456" },
    })
    fireEvent.change(screen.getAllByLabelText("صلاحية التطبيق")[1]!, {
      target: { value: "role-worker" },
    })
    fireEvent.change(screen.getAllByLabelText("المدير المباشر")[1]!, {
      target: { value: "employee-manager-1" },
    })
    fireEvent.change(screen.getAllByPlaceholderText("10000")[1]!, {
      target: { value: "4500" },
    })
    fireEvent.change(screen.getAllByLabelText("دورية الأجر")[1]!, {
      target: { value: "DAILY" },
    })
    fireEvent.change(screen.getAllByLabelText("المشروع الحالي")[0]!, {
      target: { value: "project-1" },
    })

    fireEvent.click(screen.getByRole("button", { name: "حفظ جميع العمال" }))

    await waitFor(() => {
      expect(mocks.createEmployeesBatchMutate).toHaveBeenCalledWith({
        employees: [
          expect.objectContaining({
            firstName: "سمير",
            lastName: "بوقرة",
            phone: "0555123456",
            roleId: "role-project-manager",
            salaryReference: { amount: "95000", period: "MONTHLY" },
            status: "ACTIVE",
          }),
          expect.objectContaining({
            firstName: "نجيب",
            lastName: "قاسمي",
            phone: "0666123456",
            roleId: "role-worker",
            salaryReference: { amount: "4500", period: "DAILY" },
            status: "ACTIVE",
            managerId: "employee-manager-1",
            projectId: "project-1",
          }),
        ],
      })
    })
  })

  it("blocks employee batch submission when salary period is selected without an amount", async () => {
    renderWorkspace("employees-create", { sessionUser: demoUser })

    fireEvent.change(await screen.findByLabelText("الاسم الأول"), {
      target: { value: "سمير" },
    })
    fireEvent.change(screen.getByLabelText("اللقب"), {
      target: { value: "بوقرة" },
    })
    fireEvent.change(screen.getByLabelText("رقم الهاتف"), {
      target: { value: "0555123456" },
    })
    fireEvent.change(screen.getByLabelText("دورية الأجر"), {
      target: { value: "MONTHLY" },
    })

    fireEvent.click(screen.getByRole("button", { name: "حفظ العامل" }))

    await waitFor(() => {
      expect(screen.getByText("مرجع الأجر غير صالح.")).toBeTruthy()
    })
    expect(mocks.createEmployeesBatchMutate).not.toHaveBeenCalled()
  })

  it("renders employee details as a dedicated page with tabs", async () => {
    renderWorkspace("employee-details", { sessionUser: demoUser, employeeId: "employee-worker-1" })

    expect(await screen.findByText("المعلومات الشخصية")).toBeTruthy()
    expect(screen.getByText("سجل العمل")).toBeTruthy()
    expect(screen.getByRole("tab", { name: "المالية" })).toBeTruthy()
    expect(screen.getByText("المهنة / الدور الوظيفي")).toBeTruthy()
    expect(screen.getByText("عامل بناء")).toBeTruthy()
  })

  it("shows the no-occupation fallback on an employee without an occupation", async () => {
    renderWorkspace("employee-details", { sessionUser: demoUser, employeeId: "employee-manager-1" })

    expect(await screen.findByText("المهنة / الدور الوظيفي")).toBeTruthy()
    expect(screen.getByText("غير محدد")).toBeTruthy()
  })

  it("routes back to employees when a requested employee record is missing", () => {
    renderWorkspace("employee-details", { sessionUser: demoUser, employeeId: "employee-missing" })

    fireEvent.click(screen.getByRole("button", { name: "العودة" }))

    expect(mocks.navigateMock).toHaveBeenCalledWith({
      to: "/employees",
    })
  })

  it("shows missing project and warehouse record fallbacks with return actions", () => {
    const { unmount } = renderWorkspace("project-details", { sessionUser: demoUser, projectId: "project-missing" })

    expect(
      screen.getByText("تعذر العثور على هذا السجل أو لم يعد متاحًا ضمن البيانات الحالية."),
    ).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "العودة" }))

    expect(mocks.navigateMock).toHaveBeenCalledWith({ to: "/projects" })

    mocks.navigateMock.mockReset()
    unmount()

    renderWorkspace("warehouse-details", { sessionUser: demoUser, warehouseId: "warehouse-missing" })

    expect(
      screen.getByText("تعذر العثور على هذا السجل أو لم يعد متاحًا ضمن البيانات الحالية."),
    ).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "العودة" }))

    expect(mocks.navigateMock).toHaveBeenCalledWith({ to: "/warehouses" })
  })

  it("loads employee finance from metadata without the retired salary-payment table", async () => {
    renderWorkspace("employee-details", {
      sessionUser: demoUser, detailTab: "finance", employeeId: "employee-worker-1",
      workspaceData: makeWorkspaceData(),
    })
    expect(await screen.findByRole("heading", { name: "سجل الأجور المعتمدة" })).toBeTruthy()
    expect(screen.queryByRole("table", { name: "سجل الرواتب" })).toBeNull()
  })

  it("routes earnings approval to its dedicated page instead of the removed cash-payment form", async () => {
    renderWorkspace("employee-details", { sessionUser: demoUser, detailTab: "finance", employeeId: "employee-worker-1" })

    fireEvent.click((await screen.findAllByRole("button", { name: "اعتماد الأجر" }))[0]!)

    expect(mocks.navigateMock).toHaveBeenCalledWith(expect.objectContaining({
      to: "/employees/$employeeId/earnings/new",
      params: { employeeId: "employee-worker-1" },
      search: { returnTo: "employee-finance" },
    }))
    expect(screen.queryByRole("dialog")).toBeNull()
    expect(approveEmployeeEarningMutate).not.toHaveBeenCalled()
    expect(mocks.createSalaryPaymentMutate).not.toHaveBeenCalled()
  })

  it("does not write when opening a blank earnings approval", async () => {
    renderWorkspace("employee-details", { sessionUser: demoUser, detailTab: "finance", employeeId: "employee-worker-1" })

    fireEvent.click((await screen.findAllByRole("button", { name: "اعتماد الأجر" }))[0]!)

    expect(mocks.navigateMock).toHaveBeenCalledWith(expect.objectContaining({
      to: "/employees/$employeeId/earnings/new",
      params: { employeeId: "employee-worker-1" },
      search: { returnTo: "employee-finance" },
    }))
    expect(approveEmployeeEarningMutate).not.toHaveBeenCalled()
    expect(mocks.createSalaryPaymentMutate).not.toHaveBeenCalled()
  })

  it("renders project details as a dedicated page", async () => {
    renderWorkspace("project-details", { sessionUser: demoUser, projectId: "project-1" })

    expect(await screen.findByRole("heading", { name: "مبنى الإدارة الجديد" })).toBeTruthy()
    expect(screen.getByText("العمال المرتبطون")).toBeTruthy()
  })

  it("forwards purchase detail IDs through HomeView into the exact inventory page", async () => {
    renderWorkspace("invoice-details", { sessionUser: demoUser, invoiceId: "invoice-1" })
    expect(await screen.findByRole("heading", { name: "invoice-1" })).toBeTruthy()
    expect(getInvoiceGroupQueryState()).toEqual({ invoiceId: "invoice-1", enabled: true })
  })

  it("shows a missing record for an id-less purchase details route", async () => {
    renderWorkspace("invoice-details", { sessionUser: demoUser })
    expect(await screen.findByRole("heading", { name: "الفواتير" })).toBeTruthy()
    expect(await screen.findByText("تعذر العثور على هذا السجل أو لم يعد متاحًا ضمن البيانات الحالية.")).toBeTruthy()
    expect(getInvoiceGroupQueryState().enabled).toBe(false)
  })

  it("opens a dedicated project create page and navigates to the new record", async () => {
    mocks.createProjectMutate.mockResolvedValue({ item: { id: "project-2" } })

    renderWorkspace("project-create", { sessionUser: demoUser })

    expect(await screen.findByRole("heading", { name: "إضافة مشروع" })).toBeTruthy()

    fireEvent.change(screen.getByLabelText("اسم المشروع"), {
      target: { value: "مشروع التوسعة" },
    })
    fireEvent.change(screen.getByLabelText("الموقع"), {
      target: { value: "وهران" },
    })
    const managerInput = screen.getByRole("combobox", { name: "المدير المسؤول" })
    fireEvent.mouseDown(managerInput)
    const managerListbox = await screen.findByRole("listbox")
    const managerOption = await within(managerListbox).findByRole("option", { name: /أحمد بلخير/ })
    fireEvent.pointerDown(managerOption, { button: 0, pointerId: 1, pointerType: "mouse" })
    fireEvent.click(managerOption)
    fireEvent.change(screen.getByLabelText("ملاحظات"), {
      target: { value: "مرحلة أولى" },
    })

    fireEvent.click(screen.getByRole("button", { name: "حفظ المشروع" }))

    await waitFor(() => {
      expect(mocks.createProjectMutate).toHaveBeenCalledWith({
        name: "مشروع التوسعة",
        location: "وهران",
        managerId: "employee-manager-1",
        status: "ACTIVE",
        notes: "مرحلة أولى",
      })
    })
    expect(mocks.navigateMock).toHaveBeenCalledWith({
      to: "/projects/$projectId",
      params: { projectId: "project-2" },
    })
  })

  it("inline-creates a project manager with the seeded project_manager role id", async () => {
    // The role id is derived from `derived.roles` by key in the detail-pages
    // shell. A regression to an index-based or wrong-key lookup would create a
    // person under the wrong role and still pass the page-level tests, which
    // inject the role id as a prop.
    mocks.createEmployeesBatchMutate.mockResolvedValue({
      createdCount: 1,
      employees: [{ id: "employee-new-1", firstName: "سعيد", lastName: "بلقاسم" }],
    })

    renderWorkspace("project-create", { sessionUser: demoUser })

    expect(await screen.findByRole("heading", { name: "إضافة مشروع" })).toBeTruthy()

    fireEvent.mouseDown(screen.getByRole("combobox", { name: /المدير المسؤول/ }))
    await screen.findByRole("listbox")
    const createButton = await screen.findByRole("button", { name: /إضافة مدير مشروع/ })
    fireEvent.click(createButton)

    const dialog = await screen.findByRole("dialog")
    fireEvent.change(within(dialog).getByPlaceholderText("اسم الموظف..."), { target: { value: "سعيد" } })
    fireEvent.change(within(dialog).getByPlaceholderText("لقب الموظف..."), { target: { value: "بلقاسم" } })
    fireEvent.change(within(dialog).getByPlaceholderText("0612345678"), { target: { value: "0661112233" } })
    fireEvent.click(within(dialog).getByRole("button", { name: "إنشاء" }))

    await waitFor(() => {
      expect(mocks.createEmployeesBatchMutate).toHaveBeenCalledWith({
        employees: [
          expect.objectContaining({ roleId: "role-project-manager", phone: "0661112233", status: "ACTIVE" }),
        ],
      })
    })
  })

  it("navigates project add actions to the dedicated create route", async () => {
    renderWorkspace("projects", { sessionUser: demoUser })

    fireEvent.click(await screen.findByRole("button", { name: "إضافة مشروع" }))

    expect(mocks.navigateMock).toHaveBeenCalledWith({ to: "/projects/create" })
  })

  it("opens a dedicated warehouse create page and navigates to the new record", async () => {
    mocks.createWarehouseMutate.mockResolvedValue({ item: { id: "warehouse-2" } })

    renderWorkspace("warehouse-create", { sessionUser: demoUser })

    expect(await screen.findByRole("heading", { name: "إضافة مستودع" }, { timeout: 5000 })).toBeTruthy()

    fireEvent.change(screen.getByLabelText("اسم المستودع"), {
      target: { value: "مستودع الجنوب" },
    })
    fireEvent.change(screen.getByLabelText("العنوان"), {
      target: { value: "الأغواط" },
    })
    fireEvent.change(screen.getByLabelText("ملاحظات"), {
      target: { value: "قيد التجهيز" },
    })

    fireEvent.click(screen.getByRole("button", { name: "حفظ المستودع" }))

    await waitFor(() => {
      expect(mocks.createWarehouseMutate).toHaveBeenCalledWith({
        name: "مستودع الجنوب",
        address: "الأغواط",
        managerId: null,
        status: "ACTIVE",
        notes: "قيد التجهيز",
      })
    })
    expect(mocks.navigateMock).toHaveBeenCalledWith({
      to: "/warehouses/$warehouseId",
      params: { warehouseId: "warehouse-2" },
    })
  })

  it("navigates warehouse add actions to the dedicated create route", async () => {
    renderWorkspace("warehouses", { sessionUser: demoUser })

    fireEvent.click(await screen.findByRole("button", { name: "إضافة مستودع" }))

    expect(mocks.navigateMock).toHaveBeenCalledWith({ to: "/warehouses/create" })
  })

  it("renders the transactions page with grouped log rows", async () => {
    renderWorkspace("transactions", { sessionUser: demoUser })

    expect(await screen.findByRole("heading", { name: "سجل المعاملات" })).toBeTruthy()
    expect(
      screen.getByText("تم إسناد علي بن حميد إلى المشروع مبنى الإدارة الجديد"),
    ).toBeTruthy()
  })

  it("keeps system-log filters focused and editable through pending and failed reads", async () => {
    const refetch = vi.fn().mockResolvedValue(undefined)
    let query = {
      data: { items: [] } as { items: never[] } | undefined,
      isPending: false,
      isError: false,
      isFetching: false,
      error: null as Error | null,
      refetch,
    }
    const spy = vi.spyOn(workspaceQueries, "useSystemLogQuery").mockImplementation(
      () => query as unknown as ReturnType<typeof workspaceQueries.useSystemLogQuery>,
    )
    try {
      renderWorkspace("transactions", { sessionUser: demoUser })
      const input = await screen.findByPlaceholderText("اكتب اسم الحساب أو معرّفه")
      input.focus()
      query = { ...query, data: undefined, isPending: true, isFetching: true }
      fireEvent.change(input, { target: { value: "أ" } })
      expect(input.isConnected).toBe(true)
      expect(document.activeElement).toBe(input)
      expect(screen.getByRole("status").textContent).toContain("جارٍ تحميل")
      expect(screen.queryByText("لا توجد عمليات مسجلة بعد.")).toBeNull()

      query = { ...query, isPending: false, isFetching: false, isError: true, error: new Error("تعذر الاتصال التجريبي") }
      fireEvent.change(input, { target: { value: "أح" } })
      expect(document.activeElement).toBe(input)
      expect(screen.getByRole("alert").textContent).not.toContain("تعذر الاتصال التجريبي")
      expect(screen.getByRole("alert").textContent).toMatch(/TUARI-[0-9A-F]{8}/)
      fireEvent.click(screen.getByRole("button", { name: "إعادة المحاولة" }))
      expect(refetch).toHaveBeenCalledTimes(1)

      query = { ...query, data: { items: [] }, isError: false, error: null }
      fireEvent.change(input, { target: { value: "" } })
      expect(input.isConnected).toBe(true)
      expect(screen.getByText("لا توجد عمليات مسجلة بعد.")).toBeTruthy()
    } finally {
      spy.mockRestore()
    }
  })

  it("renders the salaries page with actual earnings and metadata worker shortcuts", async () => {
    renderWorkspace("salaries", { sessionUser: demoUser })

    expect(await screen.findByRole("heading", { name: "الرواتب" })).toBeTruthy()
    expect(screen.getByRole("tab", { name: "سجل الأجور المعتمدة" })).toBeTruthy()
    fireEvent.click(screen.getByRole("tab", { name: "مراجع أجور العاملين" }))
    expect(screen.getAllByText("علي بن حميد").length).toBeGreaterThan(0)
    expect(screen.getAllByRole("button", { name: "اعتماد الأجر" }).length).toBeGreaterThan(0)
    expect(screen.getAllByRole("button", { name: "تعديل الأجر" }).length).toBeGreaterThan(0)
  })

  it("navigates from salaries page to the worker edit page", async () => {
    renderWorkspace("salaries", { sessionUser: demoUser })

    fireEvent.click(await screen.findByRole("tab", { name: "مراجع أجور العاملين" }))
    const workerRow = screen.getByText("علي بن حميد").closest("tr")!
    fireEvent.click(within(workerRow).getByRole("button", { name: "تعديل الأجر" }))

    expect(mocks.navigateMock).toHaveBeenCalledWith({
      to: "/employees/$employeeId/edit",
      params: { employeeId: "employee-worker-1" },
    })
  })

  it("renders account controls on the settings page", async () => {
    renderWorkspace("settings", { sessionUser: demoUser })

    expect((await screen.findAllByText("معلومات الحساب")).length).toBeGreaterThanOrEqual(1)
    expect(
      screen.getByText(
        "يلزم إدخال كلمة المرور الحالية عند تغيير رقم الهاتف لأنه يستخدم لتسجيل الدخول.",
      ),
    ).toBeTruthy()
    expect(screen.getByRole("button", { name: "حفظ بيانات الحساب" })).toBeTruthy()
  })

  it("submits account settings through the semantic form flow", async () => {
    mocks.updateAccountMutateAsync.mockResolvedValue({ success: true })

    renderWorkspace("settings", { sessionUser: demoUser })

    fireEvent.change(await screen.findByDisplayValue("مدير التشغيل"), {
      target: { value: "مدير التشغيل الأول" },
    })

    fireEvent.submit(screen.getByRole("button", { name: "حفظ بيانات الحساب" }).closest("form")!)

    await waitFor(() => {
      expect(mocks.updateAccountMutateAsync).toHaveBeenCalledWith({
        currentPassword: undefined,
        name: "مدير التشغيل الأول",
        newPassword: undefined,
        phone: undefined,
      })
    })
  })

  it("shows the externals destination in the workspace sidebar", () => {
    renderWorkspace("dashboard", { sessionUser: demoUser })
    fireEvent.click(screen.getAllByRole("button", { name: "توسيع الشريط الجانبي" })[0]!)

    // The label also appears on the dashboard counterparties stat card, so
    // scope the assertion to the sidebar navigation only (issue #23).
    const sidebar = document.querySelector('[data-tour="sidebar"]')
    expect(within(sidebar as HTMLElement).getByText("الجهات الخارجية")).toBeTruthy()
    expect(within(sidebar as HTMLElement).getByText("الرواتب")).toBeTruthy()
  })

  it("shows worker manager and project controls on the employee edit page", async () => {
    renderWorkspace("employee-edit", { sessionUser: demoUser, employeeId: "employee-worker-1" })

    expect(await screen.findByText("المدير المباشر")).toBeTruthy()
    expect(screen.getByText("المشروع الحالي")).toBeTruthy()
  })

  it("persists the sidebar collapsed state across route remounts", () => {
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 1400,
    })

    const firstRender = renderWorkspace("dashboard", { sessionUser: demoUser })

    fireEvent.click(screen.getByRole("button", { name: "تصغير الشريط الجانبي" }))

    expect(window.localStorage.getItem("tuari.workspace.sidebar.collapsed")).toBe("true")

    firstRender.unmount()
    renderWorkspace("employees", { sessionUser: demoUser })

    expect(screen.getAllByRole("button", { name: "توسيع الشريط الجانبي" })[0]).toBeTruthy()
  })

  it("restores an expanded sidebar from storage instead of collapsing on desktop widths", () => {
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 1400,
    })
    window.localStorage.setItem("tuari.workspace.sidebar.collapsed", "false")

    renderWorkspace("dashboard", { sessionUser: demoUser })

    expect(screen.getByRole("button", { name: "تصغير الشريط الجانبي" })).toBeTruthy()
  })

  it("auto-collapses below 1200px without persisting to localStorage", () => {
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 1400,
      writable: true,
    })

    renderWorkspace("dashboard", { sessionUser: demoUser })

    expect(screen.getByRole("button", { name: "تصغير الشريط الجانبي" })).toBeTruthy()

    window.innerWidth = 1100
    fireEvent(window, new Event("resize"))

    expect(screen.getAllByRole("button", { name: "توسيع الشريط الجانبي" })[0]).toBeTruthy()
    expect(window.localStorage.getItem("tuari.workspace.sidebar.collapsed")).not.toBe("true")

    window.innerWidth = 1400
    fireEvent(window, new Event("resize"))

    expect(screen.getAllByRole("button", { name: "توسيع الشريط الجانبي" })[0]).toBeTruthy()
  })

  it("submits unchanged workplace links as part of the atomic batch", async () => {
    mocks.saveEmployeeMutate.mockResolvedValue({ success: true })

    renderWorkspace("employee-edit", { sessionUser: demoUser, employeeId: "employee-worker-1" })

    fireEvent.click(await screen.findByRole("button", { name: "حفظ كل التغييرات" }))

    await waitFor(() => {
      expect(mocks.saveEmployeeMutate).toHaveBeenCalled()
    })

    expect(mocks.updateEmployeeMutate).not.toHaveBeenCalled()
    expect(mocks.updateEmployeeWorkplaceMutate).not.toHaveBeenCalled()
  })

  it("mounts the skip-to-content link and a focusable main-content target", () => {
    renderWorkspace("dashboard", { sessionUser: demoUser })

    const skipLink = screen.getByRole("link", { name: "تخطي إلى المحتوى" }) as HTMLAnchorElement
    expect(skipLink.getAttribute("href")).toBe("#main-content")
    // Skip link must precede the shell grid so it is the first focusable node
    // and never becomes a grid item (issue #284).
    expect(document.body.innerHTML.indexOf("تخطي إلى المحتوى")).toBeLessThan(
      document.body.innerHTML.indexOf('class="tauri-shell"'),
    )

    const mainContent = document.getElementById("main-content")
    expect(mainContent).toBeTruthy()
    expect(mainContent?.tagName).toBe("MAIN")
    expect(mainContent?.getAttribute("tabindex")).toBe("-1")
    expect(document.body.innerHTML.indexOf('id="main-content"')).toBeGreaterThan(
      document.body.innerHTML.indexOf('class="tauri-shell"'),
    )

    // The tour's declared [data-tour="sidebar"] target must survive on the
    // aside after the wrapper div was removed (issue #284).
    expect(document.querySelector('aside[data-tour="sidebar"]')).toBeTruthy()
  })

  it("opens the mobile drawer from the header toggle and closes it on backdrop tap", () => {
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 375,
      writable: true,
    })

    renderWorkspace("dashboard", { sessionUser: demoUser })

    const shell = document.querySelector(".tauri-shell") as HTMLElement
    expect(shell.getAttribute("data-sidebar-open")).toBe("false")

    // Mobile header toggle (menu button) opens the drawer. Scope to the
    // header so the sidebar footer's expand button is not matched.
    const header = document.querySelector(".tauri-shell header") as HTMLElement
    const toggle = within(header).getByRole("button", { name: "توسيع الشريط الجانبي" })
    fireEvent.click(toggle)

    expect(shell.getAttribute("data-sidebar-open")).toBe("true")

    const backdrop = document.querySelector(".sb-mobile-backdrop") as HTMLElement
    expect(backdrop).toBeTruthy()
    expect(backdrop.getAttribute("data-open")).toBe("true")

    // Tapping the backdrop closes the drawer (issue #284).
    fireEvent.click(backdrop)

    expect(shell.getAttribute("data-sidebar-open")).toBe("false")
    expect(backdrop.getAttribute("data-open")).toBe("false")
  })

  it("keeps the drawer closed across a mobile→tablet→mobile resize round trip", () => {
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 375,
      writable: true,
    })

    renderWorkspace("dashboard", { sessionUser: demoUser })

    const shell = document.querySelector(".tauri-shell") as HTMLElement
    const header = document.querySelector(".tauri-shell header") as HTMLElement
    const toggle = within(header).getByRole("button", { name: "توسيع الشريط الجانبي" })
    fireEvent.click(toggle)
    expect(shell.getAttribute("data-sidebar-open")).toBe("true")

    // Grow into the tablet band (768–1023px): the drawer backdrop unmounts,
    // and leaving the mobile band must close the drawer so it never pops back
    // open on a later shrink to mobile (issue #284).
    act(() => {
      window.innerWidth = 800
      fireEvent(window, new Event("resize"))
    })
    expect(shell.getAttribute("data-sidebar-open")).toBe("false")

    act(() => {
      window.innerWidth = 375
      fireEvent(window, new Event("resize"))
    })
    expect(shell.getAttribute("data-sidebar-open")).toBe("false")
  })

  it("closes the mobile drawer when navigating to another page", () => {
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 375,
      writable: true,
    })

    // Render in place and re-render with a different page prop — a remount
    // would reset useMobileLayout's local sidebarOpen state and pass even if
    // the close-on-navigation effect were deleted.
    const view = renderWorkspace("dashboard", { sessionUser: demoUser })

    const shell = document.querySelector(".tauri-shell") as HTMLElement
    const header = document.querySelector(".tauri-shell header") as HTMLElement
    const toggle = within(header).getByRole("button", { name: "توسيع الشريط الجانبي" })
    fireEvent.click(toggle)
    expect(shell.getAttribute("data-sidebar-open")).toBe("true")

    act(() => {
      view.rerender(
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <AppPreferencesProvider>
            <HomeView page="employees" />
          </AppPreferencesProvider>
        </QueryClientProvider>,
      )
    })

    expect(shell.getAttribute("data-sidebar-open")).toBe("false")
  })
})

describe("debts pages surface feature-query errors", () => {
  it("shows the debts load error instead of an empty hub when the summary query fails", async () => {
    renderWorkspace("debts", { sessionUser: demoUser, debtsSummaryError: true })

    expect(
      await screen.findByText("تعذر تحميل الحسابات."),
    ).toBeTruthy()
    expect(screen.getByRole("button", { name: "إعادة المحاولة" })).toBeTruthy()
  })

  it("shows the debts load error instead of the externals list when the summary query fails", async () => {
    renderWorkspace("externals", { sessionUser: demoUser, debtsSummaryError: true })

    expect(
      await screen.findByText("تعذر تحميل بيانات الديون. حاول مرة أخرى."),
    ).toBeTruthy()
    expect(screen.getByRole("button", { name: "إعادة المحاولة" })).toBeTruthy()
  })
})

describe("debts pages show a loading state while the summary query is pending", () => {
  it("shows the detail-page skeleton instead of a zero-balance hub", async () => {
    renderWorkspace("debts", { sessionUser: demoUser, debtsSummaryPending: true })

    // The skeleton fallback (animate-pulse shimmer) replaces the hub until
    // the feature-scoped summary query resolves — no zero-balance flash.
    expect(await screen.findByRole("status")).toHaveProperty("textContent", "جار تحميل الحسابات…")
    expect(screen.queryByText("مركز الديون")).toBeNull()
  })
})

describe("global search (Ctrl+K) — debounced and lazy (issue #280)", () => {
  it("opens the dialog showing page categories while the query is empty", () => {
    renderWorkspace("dashboard", { sessionUser: demoUser })

    fireEvent.click(screen.getByRole("button", { name: "بحث" }))

    expect(screen.getByPlaceholderText("بحث...")).toBeTruthy()
    // Every page category carries the "الصفحات" label; the sidebar never
    // renders it, so its presence proves the category corpus is shown.
    expect(screen.getAllByText("الصفحات").length).toBeGreaterThan(0)
    expect(screen.getAllByText("المستودعات").length).toBeGreaterThan(0)
  })

  it("searches directional debt states with exact unsigned magnitudes and stable account ids", async () => {
    const debtSearchAccounts = [
      { id: "payable-positive", direction: "PAYABLE", currentBalance: "50.00", externalCounterpartyId: "p1" },
      { id: "payable-negative", direction: "PAYABLE", currentBalance: "-50.00", externalCounterpartyId: "p1" },
      { id: "payable-zero", direction: "PAYABLE", currentBalance: "0.00", externalCounterpartyId: "p1" },
      { id: "receivable-positive", direction: "RECEIVABLE", currentBalance: "50.00", externalCounterpartyId: "p1" },
      { id: "receivable-negative", direction: "RECEIVABLE", currentBalance: "-50.00", externalCounterpartyId: "p1" },
      { id: "receivable-zero", direction: "RECEIVABLE", currentBalance: "-0.00", externalCounterpartyId: "p1" },
      { id: "wide", direction: "PAYABLE", currentBalance: "184467440737095516.14", externalCounterpartyId: "p1" },
    ]
    renderWorkspace("projects", {
      sessionUser: demoUser,
      debtSearchAccounts,
      workspaceData: makeWorkspaceData({ externalCounterparties: [{ id: "p1", fullName: "شركة الاختبار", phoneNumber: "", note: null, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" }] }),
    })
    fireEvent.click(screen.getByRole("button", { name: "بحث" }))
    fireEvent.change(screen.getByPlaceholderText("بحث..."), { target: { value: "شركة الاختبار" } })
    await waitFor(() => expect(screen.getAllByText("شركة الاختبار")).toHaveLength(8))
    const expectedRows = [
      ["payable-positive", "مستحق علينا", "50"],
      ["payable-negative", "رصيد مستحق لنا", "50"],
      ["payable-zero", "مسوّى", "0"],
      ["receivable-positive", "مستحق لنا", "50"],
      ["receivable-negative", "رصيد مستحق لهم", "50"],
      ["receivable-zero", "مسوّى", "0"],
      ["wide", "مستحق علينا", "184,467,440,737,095,516.14"],
    ] as const
    for (const [id, phrase, magnitude] of expectedRows) {
      const row = document.getElementById(`search-option-debt-${id}`)
      expect(row, `missing result identity for ${id}`).toBeTruthy()
      const text = (row?.textContent ?? "").replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "").replace(/\s+/g, " ").trim()
      expect(text).toContain(`${phrase} دج ${magnitude}`)
      expect(text).not.toContain(`${phrase} دج -${magnitude}`)
      expect(text).not.toContain(`${phrase} دج −${magnitude}`)
    }
  })

  it("fetches the seven search-corpus queries only while the dialog is open", () => {
    // Render a non-dashboard page: the dashboard section (issue #23)
    // legitimately mounts the inventory/invoices queries for its stat cards,
    // so the search gating is only observable where the shell is the sole
    // consumer of the corpus query hooks.
    renderWorkspace("projects", { sessionUser: demoUser })

    // Shell mounts with the dialog closed → every corpus query disabled.
    expect(getSearchQueryState()).toEqual({
      employees: false,
      projects: false,
      warehouses: false,
      debts: false,
      externals: false,
      inventory: false,
      invoices: false,
    })

    fireEvent.click(screen.getByRole("button", { name: "بحث" }))

    expect(getSearchQueryState()).toEqual({
      employees: true,
      projects: true,
      warehouses: true,
      debts: true,
      externals: true,
      inventory: true,
      invoices: true,
    })

    // The dialog's own input handles Escape → close.
    fireEvent.keyDown(screen.getByPlaceholderText("بحث..."), { key: "Escape" })

    expect(getSearchQueryState()).toEqual({
      employees: false,
      projects: false,
      warehouses: false,
      debts: false,
      externals: false,
      inventory: false,
      invoices: false,
    })
  })

  it("defers fuzzy results until the 175ms debounce window elapses", () => {
    renderWorkspace("dashboard", { sessionUser: demoUser })
    fireEvent.click(screen.getByRole("button", { name: "بحث" }))

    vi.useFakeTimers()
    try {
      fireEvent.change(screen.getByPlaceholderText("بحث..."), {
        target: { value: "مبنى" },
      })

      // Inside the window: the project is not searched yet — categories stay.
      expect(screen.queryByText("مبنى الإدارة الجديد")).toBeNull()
      expect(screen.getAllByText("الصفحات").length).toBeGreaterThan(0)

      act(() => {
        vi.advanceTimersByTime(174)
      })
      expect(screen.queryByText("مبنى الإدارة الجديد")).toBeNull()

      act(() => {
        vi.advanceTimersByTime(1)
      })
      expect(screen.getByText("مبنى الإدارة الجديد")).toBeTruthy()
    } finally {
      vi.useRealTimers()
    }
  })

  it("searches employees, warehouses, and projects from the corpus", () => {
    renderWorkspace("dashboard", { sessionUser: demoUser })
    fireEvent.click(screen.getByRole("button", { name: "بحث" }))

    vi.useFakeTimers()
    try {
      // Warehouse hit.
      fireEvent.change(screen.getByPlaceholderText("بحث..."), {
        target: { value: "المستودع الرئيسي" },
      })
      act(() => {
        vi.advanceTimersByTime(175)
      })
      expect(screen.getByText("المستودع الرئيسي")).toBeTruthy()

      // Employee hit (first + last name).
      fireEvent.change(screen.getByPlaceholderText("بحث..."), {
        target: { value: "أحمد بلخير" },
      })
      act(() => {
        vi.advanceTimersByTime(175)
      })
      expect(screen.getByText("أحمد بلخير")).toBeTruthy()
    } finally {
      vi.useRealTimers()
    }
  })

  it("restores the categories immediately when the query is cleared", () => {
    renderWorkspace("dashboard", { sessionUser: demoUser })
    fireEvent.click(screen.getByRole("button", { name: "بحث" }))

    vi.useFakeTimers()
    try {
      const input = screen.getByPlaceholderText("بحث...")
      fireEvent.change(input, { target: { value: "مبنى" } })
      act(() => {
        vi.advanceTimersByTime(175)
      })
      expect(screen.getByText("مبنى الإدارة الجديد")).toBeTruthy()

      // Clearing the input shows the categories right away — no stale results
      // linger while the debounced value catches up to "".
      fireEvent.change(input, { target: { value: "" } })
      expect(screen.getAllByText("الصفحات").length).toBeGreaterThan(0)
      expect(screen.queryByText("مبنى الإدارة الجديد")).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it("closing the dialog clears the query for the next open", () => {
    renderWorkspace("dashboard", { sessionUser: demoUser })
    fireEvent.click(screen.getByRole("button", { name: "بحث" }))

    vi.useFakeTimers()
    try {
      fireEvent.change(screen.getByPlaceholderText("بحث..."), {
        target: { value: "مبنى" },
      })
      act(() => {
        vi.advanceTimersByTime(175)
      })
      expect(screen.getByText("مبنى الإدارة الجديد")).toBeTruthy()

      fireEvent.keyDown(screen.getByPlaceholderText("بحث..."), { key: "Escape" })
      fireEvent.click(screen.getByRole("button", { name: "بحث" }))

      // Reopened fresh: input empty, categories shown, no stale result.
      const input = screen.getByPlaceholderText("بحث...") as HTMLInputElement
      expect(input.value).toBe("")
      expect(screen.getAllByText("الصفحات").length).toBeGreaterThan(0)
      expect(screen.queryByText("مبنى الإدارة الجديد")).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it("rapid close/reopen never leaks the previous query's results", () => {
    renderWorkspace("dashboard", { sessionUser: demoUser })
    fireEvent.click(screen.getByRole("button", { name: "بحث" }))

    vi.useFakeTimers()
    try {
      // Settle a search for the project.
      const input = screen.getByPlaceholderText("بحث...")
      fireEvent.change(input, { target: { value: "مبنى" } })
      act(() => {
        vi.advanceTimersByTime(175)
      })
      expect(screen.getByText("مبنى الإدارة الجديد")).toBeTruthy()

      // Close and reopen WITHOUT letting the debounce timer run out — the
      // reset key must drop the stale debounced value synchronously.
      fireEvent.keyDown(input, { key: "Escape" })
      fireEvent.click(screen.getByRole("button", { name: "بحث" }))

      // Typing a NEW query immediately must not show the old query's results
      // beneath the new input.
      fireEvent.change(screen.getByPlaceholderText("بحث..."), {
        target: { value: "مستودع" },
      })
      expect(screen.queryByText("مبنى الإدارة الجديد")).toBeNull()

      act(() => {
        vi.advanceTimersByTime(175)
      })
      expect(screen.getByText("المستودع الرئيسي")).toBeTruthy()
    } finally {
      vi.useRealTimers()
    }
  })
})
