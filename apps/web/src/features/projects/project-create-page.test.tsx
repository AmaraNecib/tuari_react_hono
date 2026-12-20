// @vitest-environment jsdom

import "@/i18n"

import { cleanup, configure, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { ProjectCreatePage } from "./project-create-page"

// Load-sensitive suite: Base UI's popup/dialog interactions plus the i18n
// transform exceed the 1s async default and the 5s test default under
// full-suite parallel load (see `.agents/wisdom/testing.md`).
configure({ asyncUtilTimeout: 10_000 })
vi.setConfig({ testTimeout: 30_000 })

const { AppMutationError, mocks } = vi.hoisted(() => {
  // The mocked AppMutationError must be the exact class the page and the
  // manager-inline hook see, so their `instanceof` checks stay meaningful.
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
      createProjectMutate: vi.fn(),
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
    projectDetails: (id: string) => `/projects/${id}`,
    projects: () => "/projects",
  },
}))

// The page and the manager-inline hook both import from this barrel, so the
// mocked AppMutationError is the exact class the hook's `instanceof` check
// sees. Tests build rejections with `new AppMutationError(...)` below.
vi.mock("@/features/app-shell/mock-dashboard", () => ({
  AppMutationError,
  useCreateProjectMutation: () => ({ isPending: false, mutateAsync: mocks.createProjectMutate }),
  useCreateEmployeesBatchMutation: () => ({ isPending: false, mutateAsync: mocks.createEmployeesMutate }),
}))

const managerOptions = [{ id: "mgr-1", label: "مدير حالي - 0550000000" }]

function renderCreatePage(projectManagerRoleId = "role-project-manager") {
  return render(
    <ProjectCreatePage managerOptions={managerOptions} projectManagerRoleId={projectManagerRoleId} />,
  )
}

function getManagerSelect() {
  // Both status and manager controls use the combobox role.
  return screen.getByRole("combobox", { name: /المدير المسؤول/ })
}

function getStatusSelect() {
  return screen.getByRole("combobox", { name: "الحالة" })
}

/** Opens the select popup and picks the "create manager" item. */
async function openCreateManagerDialog() {
  fireEvent.mouseDown(getManagerSelect())
  await screen.findByRole("listbox")
  const createButton = await screen.findByRole("button", { name: /إضافة مدير مشروع/ })
  fireEvent.click(createButton)
  return screen.findByRole("dialog")
}

function fillManagerFields(dialog: HTMLElement, { firstName = "سعيد", lastName = "بلقاسم", phone = "0661112233" } = {}) {
  fireEvent.change(within(dialog).getByPlaceholderText("اسم الموظف..."), { target: { value: firstName } })
  fireEvent.change(within(dialog).getByPlaceholderText("لقب الموظف..."), { target: { value: lastName } })
  fireEvent.change(within(dialog).getByPlaceholderText("0612345678"), { target: { value: phone } })
}

function submitManagerCreate(dialog: HTMLElement) {
  fireEvent.click(within(dialog).getByRole("button", { name: "إنشاء" }))
}

function setProjectField(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
}

beforeEach(() => {
  mocks.createProjectMutate.mockReset()
  mocks.createEmployeesMutate.mockReset()
  mockNavigate.mockReset()
})

afterEach(() => {
  cleanup()
})

describe("ProjectCreatePage — inline manager creation", () => {
  it("keeps the default status and does not submit a search query", async () => {
    mocks.createProjectMutate.mockResolvedValue({ item: { id: "project-status-query" } })
    renderCreatePage()
    setProjectField("اسم المشروع", "مشروع البحث")

    const statusSelect = getStatusSelect()
    fireEvent.mouseDown(statusSelect)
    statusSelect.focus()
    fireEvent.input(statusSelect, { target: { value: "حالة غير موجودة" }, inputType: "insertText" })
    const statusList = await screen.findByRole("listbox")
    expect(within(statusList).queryByRole("option")).toBeNull()
    expect(mocks.createProjectMutate).not.toHaveBeenCalled()

    fireEvent.keyDown(statusSelect, { key: "Escape" })
    fireEvent.click(screen.getByRole("button", { name: "حفظ المشروع" }))
    await waitFor(() => expect(mocks.createProjectMutate).toHaveBeenCalledTimes(1))
    expect(mocks.createProjectMutate).toHaveBeenCalledWith({
      name: "مشروع البحث",
      location: null,
      managerId: null,
      status: "ACTIVE",
      notes: null,
    })
  })

  it("selects a searched project status with Enter without submitting the form", async () => {
    renderCreatePage()
    setProjectField("اسم المشروع", "مشروع الإدخال")

    const statusSelect = getStatusSelect()
    fireEvent.mouseDown(statusSelect)
    statusSelect.focus()
    fireEvent.input(statusSelect, { target: { value: "متوقف" }, inputType: "insertText" })
    const statusList = await screen.findByRole("listbox")
    expect(within(statusList).getByRole("option", { name: "متوقف" })).toBeTruthy()

    fireEvent.keyDown(statusSelect, { key: "Enter" })
    expect((statusSelect as HTMLInputElement).value).toBe("متوقف")
    expect(mocks.createProjectMutate).not.toHaveBeenCalled()
  })

  it("submits an explicit project status with the manager and full draft", async () => {
    mocks.createProjectMutate.mockResolvedValue({ item: { id: "project-status-search" } })
    renderCreatePage()

    setProjectField("اسم المشروع", "مشروع الحالة")
    setProjectField("الموقع", "وهران")
    setProjectField("ملاحظات", "ملاحظة الحالة")

    fireEvent.mouseDown(getManagerSelect())
    const managerList = await screen.findByRole("listbox")
    const managerOption = within(managerList).getByRole("option", { name: managerOptions[0]!.label })
    fireEvent.mouseEnter(managerOption)
    fireEvent.click(managerOption)
    expect((getManagerSelect() as HTMLInputElement).value).toBe(managerOptions[0]!.label)

    const statusSelect = getStatusSelect()
    fireEvent.mouseDown(statusSelect)
    statusSelect.focus()
    fireEvent.input(statusSelect, { target: { value: "متوقف" }, inputType: "insertText" })
    const statusList = await screen.findByRole("listbox")
    const stoppedOption = within(statusList).getByRole("option", { name: "متوقف" })
    fireEvent.mouseEnter(stoppedOption)
    fireEvent.click(stoppedOption)

    expect(mocks.createProjectMutate).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole("button", { name: "حفظ المشروع" }))
    await waitFor(() => expect(mocks.createProjectMutate).toHaveBeenCalledTimes(1))
    expect(mocks.createProjectMutate).toHaveBeenCalledWith({
      name: "مشروع الحالة",
      location: "وهران",
      managerId: "mgr-1",
      status: "STOPPED",
      notes: "ملاحظة الحالة",
    })
  })

  it("ends with the new manager selected and keeps the rest of the form state", async () => {
    mocks.createEmployeesMutate.mockResolvedValue({
      createdCount: 1,
      employees: [{ id: "emp-new-1", firstName: "سعيد", lastName: "بلقاسم" }],
    })
    mocks.createProjectMutate.mockResolvedValue({ item: { id: "project-9" } })

    renderCreatePage()

    // Fill the rest of the form first — the create flow must not discard it.
    setProjectField("اسم المشروع", "مشروع تجريبي")
    setProjectField("الموقع", "الجزائر العاصمة")
    setProjectField("ملاحظات", "ملاحظة تبقى بعد الإنشاء")

    const dialog = await openCreateManagerDialog()
    fillManagerFields(dialog)
    submitManagerCreate(dialog)

    await waitFor(() => {
      expect(mocks.createEmployeesMutate).toHaveBeenCalledTimes(1)
    })

    // The inline create must send the real role id; the API rejects an empty
    // or non-system role, and a fabricated id cannot be selected.
    expect(mocks.createEmployeesMutate).toHaveBeenCalledWith({
      employees: [
        expect.objectContaining({
          firstName: "سعيد",
          lastName: "بلقاسم",
          phone: "0661112233",
          roleId: "role-project-manager",
          status: "ACTIVE",
        }),
      ],
    })

    // The dialog closed and the new manager is the selected value.
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull()
    })
    expect((getManagerSelect() as HTMLInputElement).value).toContain("سعيد بلقاسم")

    // The rest of the form survived the inline create (no reload, same page).
    expect((screen.getByLabelText("اسم المشروع") as HTMLInputElement).value).toBe("مشروع تجريبي")
    expect((screen.getByLabelText("الموقع") as HTMLInputElement).value).toBe("الجزائر العاصمة")
    expect((screen.getByLabelText("ملاحظات") as HTMLTextAreaElement).value).toBe("ملاحظة تبقى بعد الإنشاء")

    // The submitted managerId is the REAL id the mutation returned, not a
    // placeholder like "new".
    fireEvent.click(screen.getByRole("button", { name: "حفظ المشروع" }))
    await waitFor(() => expect(mocks.createProjectMutate).toHaveBeenCalledTimes(1))
    expect(mocks.createProjectMutate).toHaveBeenCalledWith(
      expect.objectContaining({ managerId: "emp-new-1", name: "مشروع تجريبي" }),
    )
  })

  it("names the missing required manager field before saving", async () => {
    renderCreatePage()
    const dialog = await openCreateManagerDialog()
    submitManagerCreate(dialog)

    expect(await within(dialog).findByText("اسم الموظف مطلوب.", { exact: true })).toBeTruthy()
    expect(mocks.createEmployeesMutate).not.toHaveBeenCalled()
    expect(mocks.createProjectMutate).not.toHaveBeenCalled()
  })

  it("preserves project draft when manager creation is cancelled", async () => {
    renderCreatePage()
    setProjectField("اسم المشروع", "مسودة محفوظة")
    setProjectField("الموقع", "وهران")

    const dialog = await openCreateManagerDialog()
    fillManagerFields(dialog)
    fireEvent.click(within(dialog).getByRole("button", { name: "إلغاء" }))

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect((screen.getByLabelText("اسم المشروع") as HTMLInputElement).value).toBe("مسودة محفوظة")
    expect((screen.getByLabelText("الموقع") as HTMLInputElement).value).toBe("وهران")
    expect(mocks.createEmployeesMutate).not.toHaveBeenCalled()
    expect(mocks.createProjectMutate).not.toHaveBeenCalled()
  })

  it("keeps the project draft after manager creation is rejected", async () => {
    mocks.createEmployeesMutate.mockRejectedValue(new Error("Input validation failed"))
    renderCreatePage()
    setProjectField("اسم المشروع", "مسودة مع خطأ")
    setProjectField("الموقع", "قسنطينة")
    setProjectField("ملاحظات", "تبقى بعد الرفض")

    const dialog = await openCreateManagerDialog()
    fillManagerFields(dialog, { phone: "0669998877" })
    submitManagerCreate(dialog)

    await waitFor(() => expect(within(screen.getByRole("dialog")).getByText("تعذر إنشاء المدير الآن. تحقق من البيانات وحاول مرة أخرى.")).toBeTruthy())
    expect((screen.getByLabelText("اسم المشروع") as HTMLInputElement).value).toBe("مسودة مع خطأ")
    expect((screen.getByLabelText("الموقع") as HTMLInputElement).value).toBe("قسنطينة")
    expect((screen.getByLabelText("ملاحظات") as HTMLTextAreaElement).value).toBe("تبقى بعد الرفض")
    expect(mocks.createProjectMutate).not.toHaveBeenCalled()
  })

  it("shows a localized error and keeps the dialog open when the create is rejected", async () => {
    // A wire-level rejection (English ORPC message) must not leak through.
    mocks.createEmployeesMutate.mockRejectedValue(new Error("Input validation failed"))

    renderCreatePage()

    const dialog = await openCreateManagerDialog()
    fillManagerFields(dialog, { phone: "0669998877" })
    submitManagerCreate(dialog)

    await waitFor(() => {
      expect(
        within(screen.getByRole("dialog")).getByText("تعذر إنشاء المدير الآن. تحقق من البيانات وحاول مرة أخرى."),
      ).toBeTruthy()
    })
    expect(mocks.createProjectMutate).not.toHaveBeenCalled()
  })

  it("passes a server AppMutationError message straight through", async () => {
    mocks.createEmployeesMutate.mockRejectedValue(new AppMutationError({ message: "رقم الهاتف مستخدم بالفعل." }))

    renderCreatePage()

    const dialog = await openCreateManagerDialog()
    fillManagerFields(dialog, { phone: "0669998877" })
    submitManagerCreate(dialog)

    await waitFor(() => {
      expect(within(screen.getByRole("dialog")).getByText("رقم الهاتف مستخدم بالفعل.")).toBeTruthy()
    })
  })

  it("prefers the server field error over the generic batch message", async () => {
    // The batch handler's top-level message is generic; the actionable reason
    // (a taken phone) rides the field errors. Showing the generic message would
    // tell the user to "review the marked fields" while marking none.
    const rejection = new AppMutationError({
      message: "تعذر حفظ دفعة العاملين. راجع الحقول المعلّمة ثم حاول مرة أخرى.",
    })
    rejection.fieldErrors = [{ field: "employees.0.phone", message: "رقم هاتف العامل مستخدم بالفعل." }]
    mocks.createEmployeesMutate.mockRejectedValue(rejection)

    renderCreatePage()

    const dialog = await openCreateManagerDialog()
    fillManagerFields(dialog, { phone: "0669998877" })
    submitManagerCreate(dialog)

    await waitFor(() => {
      expect(within(screen.getByRole("dialog")).getByText("رقم هاتف العامل مستخدم بالفعل.")).toBeTruthy()
    })
    expect(
      within(screen.getByRole("dialog")).queryByText("تعذر حفظ دفعة العاملين. راجع الحقول المعلّمة ثم حاول مرة أخرى."),
    ).toBeNull()
  })

  it("fails localized when the create resolves without a row", async () => {
    mocks.createEmployeesMutate.mockResolvedValue({ createdCount: 0, employees: [] })

    renderCreatePage()

    const dialog = await openCreateManagerDialog()
    fillManagerFields(dialog, { phone: "0669998877" })
    submitManagerCreate(dialog)

    await waitFor(() => {
      expect(
        within(screen.getByRole("dialog")).getByText("تعذر إنشاء المدير الآن. تحقق من البيانات وحاول مرة أخرى."),
      ).toBeTruthy()
    })
  })

  it("submits null when no project manager is selected", async () => {
    mocks.createProjectMutate.mockResolvedValue({ item: { id: "project-no-manager" } })
    renderCreatePage()
    setProjectField("اسم المشروع", "مشروع بلا مدير")
    setProjectField("الموقع", "وهران")
    setProjectField("ملاحظات", "مسودة المدير الاختيارية")

    fireEvent.mouseDown(getManagerSelect())
    const initialListbox = await screen.findByRole("listbox")
    const existingManager = await within(initialListbox).findByRole("option", { name: managerOptions[0]!.label })
    fireEvent.pointerDown(existingManager, { button: 0, pointerId: 1, pointerType: "mouse" })
    fireEvent.click(existingManager)
    expect((getManagerSelect() as HTMLInputElement).value).toBe(managerOptions[0]!.label)

    fireEvent.mouseDown(getManagerSelect())
    const reopenedListbox = await screen.findByRole("listbox")
    const noManager = await within(reopenedListbox).findByRole("option", { name: "غير محدد" })
    fireEvent.pointerDown(noManager, { button: 0, pointerId: 1, pointerType: "mouse" })
    fireEvent.click(noManager)
    expect((getManagerSelect() as HTMLInputElement).value).toBe("غير محدد")
    expect(mocks.createProjectMutate).not.toHaveBeenCalled()
    expect((screen.getByLabelText("اسم المشروع") as HTMLInputElement).value).toBe("مشروع بلا مدير")
    expect((screen.getByLabelText("الموقع") as HTMLInputElement).value).toBe("وهران")
    expect((screen.getByLabelText("ملاحظات") as HTMLTextAreaElement).value).toBe("مسودة المدير الاختيارية")

    fireEvent.click(screen.getByRole("button", { name: "حفظ المشروع" }))
    await waitFor(() => expect(mocks.createProjectMutate).toHaveBeenCalledTimes(1))
    expect(mocks.createProjectMutate).toHaveBeenCalledWith({
      name: "مشروع بلا مدير",
      location: "وهران",
      managerId: null,
      status: "ACTIVE",
      notes: "مسودة المدير الاختيارية",
    })
  })

  it("associates a manager server error with the manager input", async () => {
    const rejection = new AppMutationError({ message: "تعذر حفظ المشروع." })
    rejection.fieldErrors = [{ field: "managerId", message: "المدير المحدد غير متاح." }]
    mocks.createProjectMutate.mockRejectedValue(rejection)
    renderCreatePage()
    setProjectField("اسم المشروع", "مشروع تحقق الخطأ")
    fireEvent.click(screen.getByRole("button", { name: "حفظ المشروع" }))

    await waitFor(() => expect(mocks.createProjectMutate).toHaveBeenCalledTimes(1))
    const managerInput = getManagerSelect()
    const describedBy = managerInput.getAttribute("aria-describedby")
    expect(describedBy).toBe("project-manager-error")
    const managerError = document.getElementById(describedBy!)
    expect(managerError?.textContent).toBe("المدير المحدد غير متاح.")
  })

  it("hides the create action when the project_manager role is unavailable", async () => {
    renderCreatePage("")
    fireEvent.mouseDown(getManagerSelect())
    await screen.findByRole("listbox")
    expect(screen.queryByRole("button", { name: /إضافة مدير مشروع/ })).toBeNull()
  })
})
