// @vitest-environment jsdom

import "@/i18n"

import { cleanup, configure, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { WarehouseCreatePage } from "./warehouse-create-page"

const { AppMutationError, mocks } = vi.hoisted(() => {
  class AppMutationError extends Error {
    code = "BUSINESS_RULE"
    fieldErrors: Array<{ field: string; message: string }> = []

    constructor(error: { message: string }) {
      super(error.message)
      this.name = "AppMutationError"
    }
  }

  return {
    AppMutationError,
    mocks: {
      createWarehouseMutate: vi.fn(),
      createEmployeesMutate: vi.fn(),
    },
  }
})

const mockNavigate = vi.fn()

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => mockNavigate,
}))

vi.mock("@/router/navigation", () => ({
  navigateToWorkspaceRoute: vi.fn(),
  workspaceRoutes: {
    warehouseDetails: (id: string) => `/warehouses/${id}`,
    warehouses: () => "/warehouses",
  },
}))

vi.mock("@/features/app-shell/mock-dashboard", () => ({
  AppMutationError,
  useCreateWarehouseMutation: () => ({ isPending: false, mutateAsync: mocks.createWarehouseMutate }),
  useCreateEmployeesBatchMutation: () => ({ isPending: false, mutateAsync: mocks.createEmployeesMutate }),
}))

// Load-sensitive: Base UI popup/dialog interactions exceed the jsdom defaults
// under full-suite parallel load (see `.agents/wisdom/testing.md`).
configure({ asyncUtilTimeout: 10_000 })
vi.setConfig({ testTimeout: 30_000 })

function renderCreatePage(warehouseManagerRoleId = "role-warehouse-manager") {
  return render(
    <WarehouseCreatePage
      managerOptions={[{ id: "whm-1", label: "مسؤول حالي - 0550000000" }]}
      warehouseManagerRoleId={warehouseManagerRoleId}
    />,
  )
}

function getManagerSelect() {
  return screen.getByRole("combobox", { name: /المدير المسؤول/ })
}

function getStatusSelect() {
  return screen.getByRole("combobox", { name: "الحالة" })
}

async function openCreateManagerDialog() {
  fireEvent.mouseDown(getManagerSelect())
  const listbox = await screen.findByRole("listbox")
  expect(within(listbox).queryByRole("option", { name: /إضافة موظف/ })).toBeNull()
  fireEvent.click(within(listbox.parentElement as HTMLElement).getByRole("button", { name: /إضافة موظف/ }))
  return screen.findByRole("dialog")
}

function fillManagerFields(dialog: HTMLElement, { firstName = "نبيل", lastName = "مرابط", phone = "0661112233" } = {}) {
  fireEvent.change(within(dialog).getByPlaceholderText("اسم الموظف..."), { target: { value: firstName } })
  fireEvent.change(within(dialog).getByPlaceholderText("لقب الموظف..."), { target: { value: lastName } })
  fireEvent.change(within(dialog).getByPlaceholderText("0612345678"), { target: { value: phone } })
}

beforeEach(() => {
  mocks.createWarehouseMutate.mockReset()
  mocks.createEmployeesMutate.mockReset()
  mockNavigate.mockReset()
})

afterEach(() => {
  cleanup()
})

describe("WarehouseCreatePage — inline manager creation", () => {
  it("keeps the default status while searching without submitting", async () => {
    mocks.createWarehouseMutate.mockResolvedValue({ item: { id: "warehouse-status-query" } })
    renderCreatePage()
    fireEvent.change(screen.getByLabelText("اسم المستودع"), { target: { value: "مستودع البحث" } })

    const statusSelect = getStatusSelect()
    fireEvent.mouseDown(statusSelect)
    statusSelect.focus()
    fireEvent.input(statusSelect, { target: { value: "حالة غير موجودة" }, inputType: "insertText" })
    const statusList = await screen.findByRole("listbox")
    expect(within(statusList).queryByRole("option")).toBeNull()
    expect(mocks.createWarehouseMutate).not.toHaveBeenCalled()

    fireEvent.keyDown(statusSelect, { key: "Escape" })
    fireEvent.click(screen.getByRole("button", { name: "حفظ المستودع" }))
    await waitFor(() => expect(mocks.createWarehouseMutate).toHaveBeenCalledTimes(1))
    expect(mocks.createWarehouseMutate).toHaveBeenCalledWith({
      name: "مستودع البحث",
      address: null,
      managerId: null,
      status: "ACTIVE",
      notes: null,
    })
  })

  it("selects a searched warehouse status with Enter without submitting the form", async () => {
    renderCreatePage()
    fireEvent.change(screen.getByLabelText("اسم المستودع"), { target: { value: "مستودع الإدخال" } })

    const statusSelect = getStatusSelect()
    fireEvent.mouseDown(statusSelect)
    statusSelect.focus()
    fireEvent.input(statusSelect, { target: { value: "غير نشط" }, inputType: "insertText" })
    const statusList = await screen.findByRole("listbox")
    expect(within(statusList).getByRole("option", { name: "غير نشط" })).toBeTruthy()

    fireEvent.keyDown(statusSelect, { key: "Enter" })
    expect((statusSelect as HTMLInputElement).value).toBe("غير نشط")
    expect(mocks.createWarehouseMutate).not.toHaveBeenCalled()
  })

  it("submits an explicit warehouse status with the manager and full draft", async () => {
    mocks.createWarehouseMutate.mockResolvedValue({ item: { id: "warehouse-status-search" } })
    renderCreatePage()
    fireEvent.change(screen.getByLabelText("اسم المستودع"), { target: { value: "مستودع الحالة" } })
    fireEvent.change(screen.getByLabelText("العنوان"), { target: { value: "الأغواط" } })
    fireEvent.change(screen.getByLabelText("ملاحظات"), { target: { value: "ملاحظة الحالة" } })

    fireEvent.mouseDown(getManagerSelect())
    const managerList = await screen.findByRole("listbox")
    const managerOption = within(managerList).getByRole("option", { name: "مسؤول حالي - 0550000000" })
    fireEvent.mouseEnter(managerOption)
    fireEvent.click(managerOption)
    expect((getManagerSelect() as HTMLInputElement).value).toBe("مسؤول حالي - 0550000000")

    const statusSelect = getStatusSelect()
    fireEvent.mouseDown(statusSelect)
    statusSelect.focus()
    fireEvent.input(statusSelect, { target: { value: "غير نشط" }, inputType: "insertText" })
    const statusList = await screen.findByRole("listbox")
    const inactiveOption = within(statusList).getByRole("option", { name: "غير نشط" })
    fireEvent.mouseEnter(inactiveOption)
    fireEvent.click(inactiveOption)

    expect(mocks.createWarehouseMutate).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole("button", { name: "حفظ المستودع" }))
    await waitFor(() => expect(mocks.createWarehouseMutate).toHaveBeenCalledTimes(1))
    expect(mocks.createWarehouseMutate).toHaveBeenCalledWith({
      name: "مستودع الحالة",
      address: "الأغواط",
      managerId: "whm-1",
      status: "INACTIVE",
      notes: "ملاحظة الحالة",
    })
  })

  it("selects the real created employee with the warehouse_manager role and keeps the form", async () => {
    mocks.createEmployeesMutate.mockResolvedValue({
      createdCount: 1,
      employees: [{ id: "emp-whm-9", firstName: "نبيل", lastName: "مرابط" }],
    })
    mocks.createWarehouseMutate.mockResolvedValue({ item: { id: "wh-9" } })

    renderCreatePage()

    fireEvent.change(screen.getByLabelText("اسم المستودع"), { target: { value: "مستودع الجنوب" } })
    fireEvent.change(screen.getByLabelText("العنوان"), { target: { value: "الأغواط" } })
    fireEvent.change(screen.getByLabelText("ملاحظات"), { target: { value: "قيد التجهيز" } })

    const dialog = await openCreateManagerDialog()
    fillManagerFields(dialog)
    fireEvent.click(within(dialog).getByRole("button", { name: "إنشاء" }))

    await waitFor(() => expect(mocks.createEmployeesMutate).toHaveBeenCalledTimes(1))
    expect(mocks.createEmployeesMutate).toHaveBeenCalledWith({
      employees: [
        expect.objectContaining({
          firstName: "نبيل",
          lastName: "مرابط",
          phone: "0661112233",
          roleId: "role-warehouse-manager",
          status: "ACTIVE",
        }),
      ],
    })

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect((getManagerSelect() as HTMLInputElement).value).toBe("نبيل مرابط")
    expect((screen.getByLabelText("اسم المستودع") as HTMLInputElement).value).toBe("مستودع الجنوب")
    expect((screen.getByLabelText("العنوان") as HTMLInputElement).value).toBe("الأغواط")
    expect((screen.getByLabelText("ملاحظات") as HTMLTextAreaElement).value).toBe("قيد التجهيز")

    // The submitted managerId is the REAL id the mutation returned, not a
    // placeholder like "new".
    fireEvent.click(screen.getByRole("button", { name: "حفظ المستودع" }))
    await waitFor(() => expect(mocks.createWarehouseMutate).toHaveBeenCalledTimes(1))
    expect(mocks.createWarehouseMutate).toHaveBeenCalledWith(
      expect.objectContaining({ managerId: "emp-whm-9", name: "مستودع الجنوب" }),
    )
  })

  it("keeps the warehouse draft when manager creation is cancelled", async () => {
    renderCreatePage()
    fireEvent.change(screen.getByLabelText("اسم المستودع"), { target: { value: "مخزن الشرق" } })
    fireEvent.change(screen.getByLabelText("العنوان"), { target: { value: "بسكرة" } })

    const dialog = await openCreateManagerDialog()
    fireEvent.click(within(dialog).getByRole("button", { name: "إلغاء" }))

    expect(screen.queryByRole("dialog")).toBeNull()
    await waitFor(() => expect(document.activeElement).toBe(getManagerSelect()))
    expect(mocks.createWarehouseMutate).not.toHaveBeenCalled()
    expect((screen.getByLabelText("اسم المستودع") as HTMLInputElement).value).toBe("مخزن الشرق")
    expect((screen.getByLabelText("العنوان") as HTMLInputElement).value).toBe("بسكرة")
  })

  it("shows a localized error and keeps the dialog open when the create is rejected", async () => {
    mocks.createEmployeesMutate.mockRejectedValue(new Error("Input validation failed"))

    renderCreatePage()
    fireEvent.change(screen.getByLabelText("اسم المستودع"), { target: { value: "مخزن الشرق" } })
    fireEvent.change(screen.getByLabelText("العنوان"), { target: { value: "بسكرة" } })

    const dialog = await openCreateManagerDialog()
    fillManagerFields(dialog, { phone: "0669998877" })
    fireEvent.click(within(dialog).getByRole("button", { name: "إنشاء" }))

    await waitFor(() => {
      expect(
        within(screen.getByRole("dialog")).getByText("تعذر إنشاء المدير الآن. تحقق من البيانات وحاول مرة أخرى."),
      ).toBeTruthy()
    })
    expect((screen.getByLabelText("اسم المستودع") as HTMLInputElement).value).toBe("مخزن الشرق")
    expect((screen.getByLabelText("العنوان") as HTMLInputElement).value).toBe("بسكرة")
  })

  it("fails localized when the create resolves without a row", async () => {
    mocks.createEmployeesMutate.mockResolvedValue({ createdCount: 0, employees: [] })

    renderCreatePage()

    const dialog = await openCreateManagerDialog()
    fillManagerFields(dialog, { phone: "0669998877" })
    fireEvent.click(within(dialog).getByRole("button", { name: "إنشاء" }))

    await waitFor(() => {
      expect(
        within(screen.getByRole("dialog")).getByText("تعذر إنشاء المدير الآن. تحقق من البيانات وحاول مرة أخرى."),
      ).toBeTruthy()
    })
  })

  it("passes a server AppMutationError message straight through", async () => {
    mocks.createEmployeesMutate.mockRejectedValue(new AppMutationError({ message: "رقم الهاتف مستخدم بالفعل." }))

    renderCreatePage()

    const dialog = await openCreateManagerDialog()
    fillManagerFields(dialog, { phone: "0669998877" })
    fireEvent.click(within(dialog).getByRole("button", { name: "إنشاء" }))

    await waitFor(() => {
      expect(within(screen.getByRole("dialog")).getByText("رقم الهاتف مستخدم بالفعل.")).toBeTruthy()
    })
  })

  it("submits no manager as null when the explicit empty option is selected", async () => {
    mocks.createWarehouseMutate.mockResolvedValue({ item: { id: "wh-none" } })
    renderCreatePage()

    const input = getManagerSelect()
    fireEvent.mouseDown(input)
    const listbox = await screen.findByRole("listbox")
    const noneOption = within(listbox).getByRole("option", { name: "غير محدد" })
    fireEvent.mouseEnter(noneOption)
    fireEvent.click(noneOption)

    await waitFor(() => expect((input as HTMLInputElement).value).toBe("غير محدد"))
    fireEvent.change(screen.getByLabelText("اسم المستودع"), { target: { value: "مخزن بلا مدير" } })
    fireEvent.click(screen.getByRole("button", { name: "حفظ المستودع" }))

    await waitFor(() => expect(mocks.createWarehouseMutate).toHaveBeenCalledWith(
      expect.objectContaining({ managerId: null, name: "مخزن بلا مدير" }),
    ))
  })

  it("associates a warehouse manager error with the rendered combobox", async () => {
    const mutationError = new AppMutationError({ message: "Manager is invalid." })
    mutationError.fieldErrors = [{ field: "managerId", message: "اختر مديراً صالحاً." }]
    mocks.createWarehouseMutate.mockRejectedValue(mutationError)
    renderCreatePage()

    fireEvent.change(screen.getByLabelText("اسم المستودع"), { target: { value: "مستودع الاختبار" } })
    fireEvent.click(screen.getByRole("button", { name: "حفظ المستودع" }))

    const managerInput = getManagerSelect()
    await waitFor(() => expect(managerInput.getAttribute("aria-describedby")).toBe("warehouse-manager-error"))
    const errorElement = document.getElementById("warehouse-manager-error")
    expect(errorElement).not.toBeNull()
    expect(errorElement?.textContent).toBe("اختر مديراً صالحاً.")
  })

  it("hides the create footer action when the warehouse_manager role is unavailable", async () => {
    renderCreatePage("")

    fireEvent.mouseDown(getManagerSelect())
    const listbox = await screen.findByRole("listbox")

    expect(within(listbox).queryByRole("button", { name: /إضافة موظف/ })).toBeNull()
  })
})
