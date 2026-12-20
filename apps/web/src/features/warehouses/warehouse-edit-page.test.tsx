// @vitest-environment jsdom

import "@/i18n"

import { cleanup, configure, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { WarehouseEditPage } from "./warehouse-edit-page"

const { AppMutationError, mocks } = vi.hoisted(() => {
  class AppMutationError extends Error {
    code = "BUSINESS_RULE"
    fieldErrors: Array<{ field: string; message: string }> = []
  }

  return {
    AppMutationError,
    mocks: {
      updateWarehouseMutate: vi.fn(),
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
  useUpdateWarehouseMutation: () => ({ isPending: false, mutateAsync: mocks.updateWarehouseMutate }),
  useCreateEmployeesBatchMutation: () => ({ isPending: false, mutateAsync: mocks.createEmployeesMutate }),
}))

configure({ asyncUtilTimeout: 10_000 })
vi.setConfig({ testTimeout: 30_000 })

const warehouse = {
  id: "wh-edit-2",
  name: "مستودع الشمال",
  address: "شارع السوق",
  managerId: "whm-existing",
  managerName: "مدير حالي",
  status: "ACTIVE",
  notes: "ملاحظة سابقة",
}

function renderEditPage() {
  return render(
    <WarehouseEditPage
      managerOptions={[{ id: "whm-existing", label: "مدير حالي" }]}
      warehouse={warehouse}
      warehouseManagerRoleId="role-warehouse-manager"
    />,
  )
}

function getManagerSelect() {
  return screen.getByRole("combobox", { name: /المدير المسؤول/ })
}

async function openCreateManagerDialog() {
  fireEvent.mouseDown(getManagerSelect())
  const listbox = await screen.findByRole("listbox")
  expect(within(listbox).queryByRole("option", { name: /إضافة موظف/ })).toBeNull()
  fireEvent.click(within(listbox.parentElement as HTMLElement).getByRole("button", { name: /إضافة موظف/ }))
  return screen.findByRole("dialog")
}

beforeEach(() => {
  mocks.updateWarehouseMutate.mockReset()
  mocks.createEmployeesMutate.mockReset()
  mockNavigate.mockReset()
})

afterEach(cleanup)

describe("WarehouseEditPage — inline manager creation", () => {
  it("submits the exact newly created manager ID while the options are stale", async () => {
    mocks.createEmployeesMutate.mockResolvedValue({
      createdCount: 1,
      employees: [{ id: "emp-whm-edit-2", firstName: "ليلى", lastName: "قاسم" }],
    })
    mocks.updateWarehouseMutate.mockResolvedValue(undefined)

    renderEditPage()
    fireEvent.change(screen.getByLabelText("اسم المستودع"), { target: { value: "مستودع الشمال المعدل" } })
    fireEvent.change(screen.getByLabelText("العنوان"), { target: { value: "حي النخيل" } })

    const dialog = await openCreateManagerDialog()
    fireEvent.change(within(dialog).getByPlaceholderText("اسم الموظف..."), { target: { value: "ليلى" } })
    fireEvent.change(within(dialog).getByPlaceholderText("لقب الموظف..."), { target: { value: "قاسم" } })
    fireEvent.change(within(dialog).getByPlaceholderText("0612345678"), { target: { value: "0661112233" } })
    fireEvent.click(within(dialog).getByRole("button", { name: "إنشاء" }))

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect((getManagerSelect() as HTMLInputElement).value).toBe("ليلى قاسم")
    expect((screen.getByLabelText("اسم المستودع") as HTMLInputElement).value).toBe("مستودع الشمال المعدل")
    expect((screen.getByLabelText("العنوان") as HTMLInputElement).value).toBe("حي النخيل")

    fireEvent.click(screen.getByRole("button", { name: "حفظ التغييرات" }))
    await waitFor(() => expect(mocks.updateWarehouseMutate).toHaveBeenCalledWith({
      id: "wh-edit-2",
      name: "مستودع الشمال المعدل",
      address: "حي النخيل",
      managerId: "emp-whm-edit-2",
      status: "ACTIVE",
      notes: "ملاحظة سابقة",
    }))
    expect(mocks.createEmployeesMutate).toHaveBeenCalledWith({
      employees: [expect.objectContaining({ roleId: "role-warehouse-manager", status: "ACTIVE" })],
    })
  })
})
