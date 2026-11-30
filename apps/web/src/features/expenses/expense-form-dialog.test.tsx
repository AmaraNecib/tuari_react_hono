// @vitest-environment jsdom

import "@/i18n"

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { useState } from "react"
import { afterEach, describe, expect, it, vi } from "vitest"

import type { Expense } from "@tuari/contracts"

import { ExpenseFormDialog } from "./expense-form-dialog"

vi.mock("./expense-attachments", () => ({ ExpenseAttachments: () => <div data-testid="expense-files" /> }))

const { createMutateAsync, updateMutateAsync, optionsResult, definitionResult, optionsUsages } = vi.hoisted(() => ({
  createMutateAsync: vi.fn(async (input: { id?: string; amount?: number | string; [key: string]: unknown }) => {
    void input
    return {}
  }),
  updateMutateAsync: vi.fn(async (input: { id: string; [key: string]: unknown }) => {
    void input
    return {}
  }),
  optionsResult: vi.fn(() => [] as Array<Record<string, unknown>>),
  definitionResult: vi.fn(() => ({ data: undefined }) as { data: unknown }),
  optionsUsages: [] as unknown[],
}))

vi.mock("./expenses-queries", () => ({
  useCreateExpenseMutation: () => ({ isPending: false, mutateAsync: createMutateAsync }),
  useUpdateExpenseMutation: () => ({ isPending: false, mutateAsync: updateMutateAsync }),
}))

vi.mock("@/features/inventory/inventory-hooks", () => ({
  useItemDefinitionOptionsQuery: (input: { usage: unknown }) => {
    optionsUsages.push(input.usage)
    return { options: optionsResult(), fetchNextPage: vi.fn(), hasNextPage: false, isFetchingNextPage: false }
  },
  useInventoryItemDefinitionQuery: () => definitionResult(),
}))

const EXPENSE: Expense = {
  id: "e-1",
  amount: 12500,
  // October 1 in Algeria; the raw UTC day is September 30.
  expenseDate: "2026-09-30T23:00:00.000Z",
  whatFor: "هاتف للورشة",
  responsibleWorkerId: null,
  sellerId: null,
  projectId: null,
  stockItemId: "item-1",
  note: null,
  status: "LIVE",
  voidedAt: null,
  voidedBy: null,
  voidReason: null,
  actorUserId: "user-1",
  actorLabel: "أمين",
  transactionId: null,
  createdAt: "2026-09-30T23:00:00.000Z",
  updatedAt: "2026-09-30T23:00:00.000Z",
}

function renderDialog(expense: Expense | null = null) {
  return render(
    <ExpenseFormDialog
      open
      onOpenChange={vi.fn()}
      expense={expense}
      projects={[]}
      employees={[]}
      sellers={[]}
    />,
  )
}

/** Item definitions the mocked STOCK_REFERENCE read can return. */
const ACTIVE_CONSUMABLE = { id: "def-consumable", name: "إسمنت", itemType: "CONSUMABLE", unit: "قطعة", description: null, isActive: true, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" }
const ACTIVE_ASSET = { id: "def-asset", name: "مثقاب", itemType: "ASSET", unit: null, description: null, isActive: true, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" }
const ARCHIVED_ASSET = { id: "def-archived", name: "خلاطة قديمة", itemType: "ASSET", unit: null, description: null, isActive: false, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" }

describe("ExpenseFormDialog", () => {
  afterEach(() => {
    cleanup()
    createMutateAsync.mockClear()
    updateMutateAsync.mockClear()
    optionsResult.mockReset()
    optionsResult.mockReturnValue([])
    definitionResult.mockReset()
    definitionResult.mockReturnValue({ data: undefined })
    optionsUsages.length = 0
  })

  it("prefills an existing expense's date in the picker's dd/MM/yyyy format", () => {
    renderDialog(EXPENSE)

    // The picker displays the stored instant's Algeria day (2026-10-01) as
    // dd/MM/yyyy; the DatePicker value contract is canonical yyyy-MM-dd.
    expect(screen.getByText("01/10/2026")).toBeTruthy()
  })

  it("submits the optional stock item the user selected", async () => {
    optionsResult.mockReturnValue([{ id: "item-1", name: "خلاطة إسمنت", itemType: "ASSET", unit: null, description: null, isActive: true, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" }])
    renderDialog()

    fireEvent.change(screen.getByPlaceholderText("0"), { target: { value: "100" } })
    fireEvent.change(screen.getByLabelText("قطعة المخزون المرتبطة (اختياري)"), {
      target: { value: "item-1" },
    })
    fireEvent.click(screen.getByRole("button", { name: "مصروف جديد" }))

    await waitFor(() => expect(createMutateAsync).toHaveBeenCalledTimes(1))
    expect(createMutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: 100,
        stockItemId: "item-1",
      }),
    )
  })

  it("feeds the stock-item picker from the active-only STOCK_REFERENCE seam", () => {
    // The STOCK_REFERENCE usage is kind-agnostic but active-only: both kinds are
    // offerable, an archived definition is not. The server-side exclusion is
    // pinned by the API equivalence test; this pins the web wiring to that seam
    // instead of the old unpaged mapping that leaked archived definitions.
    optionsResult.mockReturnValue([ACTIVE_CONSUMABLE, ACTIVE_ASSET])
    renderDialog()

    const select = screen.getByLabelText("قطعة المخزون المرتبطة (اختياري)") as HTMLSelectElement
    const optionTexts = Array.from(select.options).map((option) => option.textContent)
    expect(optionTexts).toContain("إسمنت")
    expect(optionTexts).toContain("مثقاب")
    expect(optionTexts).not.toContain(ARCHIVED_ASSET.name)
    expect(optionsUsages).toContainEqual({ surface: "STOCK_REFERENCE" })
  })

  it("still displays an archived stock item the edited expense already references", async () => {
    definitionResult.mockReturnValue({ data: ARCHIVED_ASSET })
    renderDialog({ ...EXPENSE, stockItemId: ARCHIVED_ASSET.id })

    // The archived definition must not be OFFERED, but an existing reference
    // must not silently render blank either.
    await waitFor(() =>
      expect(screen.getByLabelText("قطعة المخزون المرتبطة (اختياري)").textContent).toContain(
        ARCHIVED_ASSET.name,
      ),
    )
  })

  it("keeps edit mode and its attachments when saving an existing expense", async () => {
    renderDialog(EXPENSE)

    expect(screen.getByTestId("expense-files")).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "حفظ" }))

    await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(1))
    expect(createMutateAsync).not.toHaveBeenCalled()
    expect(updateMutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "e-1",
        expenseDate: "2026-09-30T23:00:00.000Z",
      }),
    )
  })

  it("reuses the draft id when retrying after a create rejection", async () => {
    let rejectCreate!: (error: Error) => void
    createMutateAsync.mockReturnValueOnce(new Promise((_, reject) => { rejectCreate = reject }))
    renderDialog()
    const amount = screen.getByPlaceholderText("0") as HTMLInputElement
    fireEvent.change(amount, { target: { value: "100" } })

    fireEvent.click(screen.getByRole("button", { name: "مصروف جديد" }))
    await waitFor(() => expect(createMutateAsync).toHaveBeenCalledTimes(1))
    const firstId = createMutateAsync.mock.calls[0]![0].id
    expect(firstId).toMatch(/^[0-9a-f-]{36}$/i)
    await waitFor(() => expect(amount.matches(":disabled")).toBe(true))

    rejectCreate(new Error("response lost after commit"))
    await waitFor(() => expect(amount.matches(":disabled")).toBe(false))
    fireEvent.click(screen.getByRole("button", { name: "مصروف جديد" }))
    await waitFor(() => expect(createMutateAsync).toHaveBeenCalledTimes(2))
    expect(createMutateAsync.mock.calls[1]![0].id).toBe(firstId)
  })

  it("uses a new draft ID after success and reopening with the same values", async () => {
    function StatefulExpenseDialog() {
      const [open, setOpen] = useState(true)
      return (
        <>
          <button type="button" aria-label="reopen-expense" onClick={() => setOpen(true)} />
          <ExpenseFormDialog
            open={open}
            onOpenChange={setOpen}
            expense={null}
            projects={[]}
            employees={[]}
            sellers={[]}
          />
        </>
      )
    }

    render(<StatefulExpenseDialog />)
    const fillAndSubmit = async (expectedCalls: number) => {
      fireEvent.change(screen.getByPlaceholderText("0"), { target: { value: "100" } })
      fireEvent.click(screen.getByRole("button", { name: "مصروف جديد" }))
      await waitFor(() => expect(createMutateAsync).toHaveBeenCalledTimes(expectedCalls))
    }

    await fillAndSubmit(1)
    const firstRequest = createMutateAsync.mock.calls[0]![0]
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())

    fireEvent.click(screen.getByRole("button", { name: "reopen-expense" }))
    await screen.findByRole("dialog")
    await fillAndSubmit(2)
    const secondRequest = createMutateAsync.mock.calls[1]![0]

    expect(secondRequest.id).not.toBe(firstRequest.id)
    expect(secondRequest).toEqual({ ...firstRequest, id: secondRequest.id })
  })

  it("keeps an already-open date calendar from changing the request during a pending save", async () => {
    let rejectCreate!: (error: Error) => void
    createMutateAsync.mockReturnValueOnce(new Promise((_, reject) => { rejectCreate = reject }))
    renderDialog()
    const amount = screen.getByPlaceholderText("0") as HTMLInputElement
    fireEvent.change(amount, { target: { value: "100" } })

    const dateTrigger = screen.getByText("التاريخ").closest("label")?.querySelector("button")
    expect(dateTrigger).toBeTruthy()
    fireEvent.click(dateTrigger!)
    const selectedDate = document.querySelector<HTMLElement>('[data-selected="true"]')?.dataset.day
    expect(selectedDate).toBeTruthy()
    const candidate = Array.from(document.querySelectorAll<HTMLElement>("[data-day]"))
      .find((cell) => cell.dataset.day !== selectedDate && !cell.dataset.outside)
    const dateButton = candidate?.querySelector("button") as HTMLButtonElement | null
    expect(dateButton).toBeTruthy()

    fireEvent.click(screen.getByRole("button", { name: "مصروف جديد" }))
    await waitFor(() => expect(createMutateAsync).toHaveBeenCalledTimes(1))
    const firstRequest = createMutateAsync.mock.calls[0]![0]
    await waitFor(() => expect(amount.matches(":disabled")).toBe(true))
    expect(dateButton!.disabled).toBe(true)
    expect(document.querySelector("[data-day]")).toBeNull()

    rejectCreate(new Error("response lost after commit"))
    await waitFor(() => expect(amount.matches(":disabled")).toBe(false))
    fireEvent.click(screen.getByRole("button", { name: "مصروف جديد" }))
    await waitFor(() => expect(createMutateAsync).toHaveBeenCalledTimes(2))
    expect(createMutateAsync.mock.calls[1]![0]).toMatchObject({
      id: firstRequest.id,
      expenseDate: firstRequest.expenseDate,
    })
  })

  it("blocks form changes and every close path while a save is pending", async () => {
    let resolveCreate!: () => void
    createMutateAsync.mockReturnValueOnce(new Promise((resolve) => { resolveCreate = () => resolve({}) }))
    const onOpenChange = vi.fn()
    render(
      <ExpenseFormDialog open onOpenChange={onOpenChange} expense={null} projects={[]} employees={[]} sellers={[]} />,
    )
    const amount = screen.getByPlaceholderText("0") as HTMLInputElement
    fireEvent.change(amount, { target: { value: "100" } })
    fireEvent.click(screen.getByRole("button", { name: "مصروف جديد" }))

    await waitFor(() => expect(createMutateAsync).toHaveBeenCalledTimes(1))
    expect(amount.matches(":disabled")).toBe(true)
    expect(screen.getByRole("button", { name: "إلغاء" }).hasAttribute("disabled")).toBe(true)
    fireEvent.keyDown(document, { key: "Escape" })
    const backdrop = document.querySelector('[data-slot="dialog-overlay"]') as HTMLElement
    fireEvent.mouseDown(backdrop)
    fireEvent.mouseUp(backdrop)
    fireEvent.click(backdrop)
    expect(onOpenChange).not.toHaveBeenCalled()

    resolveCreate()
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
  })

  it("keeps the dialog open and swallows a rejected submit", async () => {
    createMutateAsync.mockRejectedValueOnce(new Error("network down"))
    const onOpenChange = vi.fn()
    render(
      <ExpenseFormDialog
        open
        onOpenChange={onOpenChange}
        expense={null}
        projects={[]}
        employees={[]}
        sellers={[]}
      />,
    )

    fireEvent.change(screen.getByPlaceholderText("0"), { target: { value: "100" } })
    fireEvent.click(screen.getByRole("button", { name: "مصروف جديد" }))

    await waitFor(() => expect(createMutateAsync).toHaveBeenCalledTimes(1))
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(screen.getByRole("heading", { name: "مصروف جديد" })).toBeTruthy()
  })
})
