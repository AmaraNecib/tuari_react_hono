// @vitest-environment jsdom

import { useRef, useState } from "react"
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"

import "@/i18n"

import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { SearchableCreateableSelect, type SearchableCreateField } from "./searchable-createable-select"

const fields: SearchableCreateField[] = [{ key: "name", label: "Name", required: true }]
const initialOptions = [{ id: "manager-1", label: "Current manager" }]

function renderControl({
  value = "",
  options = initialOptions,
  onCreate = vi.fn(async (data: Record<string, string>) => ({ id: "manager-new", name: data.name ?? "New manager" })),
  onValueChange = vi.fn(),
  onParentSubmit = vi.fn(),
}: {
  value?: string
  options?: { id: string; label: string }[]
  onCreate?: (data: Record<string, string>) => Promise<{ id: string; name: string }>
  onValueChange?: (value: string) => void
  onParentSubmit?: () => void
} = {}) {
  return render(
    <form onSubmit={event => { event.preventDefault(); onParentSubmit() }}>
      <SearchableCreateableSelect
        label="Manager"
        inputId="manager-input"
        describedBy="manager-help"
        options={options}
        value={value}
        onValueChange={onValueChange}
        placeholder="Search managers"
        emptyOptionLabel="No manager"
        noResultsLabel="No matching managers"
        createLabel="Create manager"
        createFields={fields}
        onCreate={onCreate}
        cancelLabel="Cancel"
        submitLabel="Create"
        pendingLabel="Creating"
        requiredFieldMessage={field => `${field} is required`}
        creationErrorLabel="Could not create manager"
      />
    </form>,
  )
}

afterEach(cleanup)

describe("SearchableCreateableSelect", () => {
  it("wires the accessible name, supplied input id, and described-by id to the combobox input", () => {
    renderControl()
    const input = screen.getByRole("combobox", { name: "Manager" })
    expect(input.getAttribute("id")).toBe("manager-input")
    expect(input.getAttribute("aria-describedby")).toBe("manager-help")
  })

  it("keeps the create action outside the option list and selects the exact returned ID", async () => {
    const onValueChange = vi.fn()
    renderControl({ onValueChange })
    const input = screen.getByRole("combobox", { name: "Manager" })
    fireEvent.mouseDown(input)

    const listbox = await screen.findByRole("listbox")
    expect(within(listbox).queryByRole("option", { name: "Create manager" })).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "+ Create manager" }))

    const dialog = await screen.findByRole("dialog", { name: "Create manager" })
    fireEvent.change(within(dialog).getByLabelText(/Name/), { target: { value: "New manager" } })
    fireEvent.click(within(dialog).getByRole("button", { name: "Create" }))

    await waitFor(() => expect(onValueChange).toHaveBeenCalledWith("manager-new"))
    expect(onValueChange).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole("dialog", { name: "Create manager" })).toBeNull()
  })

  it("uses the explicit no-selection option to emit an empty value", async () => {
    const onValueChange = vi.fn()
    renderControl({ value: "manager-1", onValueChange })
    const input = screen.getByRole("combobox", { name: "Manager" })
    fireEvent.mouseDown(input)
    const listbox = await screen.findByRole("listbox")
    const noneOption = within(listbox).getByRole("option", { name: "No manager" })
    fireEvent.mouseEnter(noneOption)
    fireEvent.click(noneOption)
    await waitFor(() => expect(onValueChange).toHaveBeenCalledWith(""))
  })

  it("preserves the controlled selection when the option page refreshes", () => {
    const onValueChange = vi.fn()
    const { rerender } = renderControl({ value: "manager-1" })
    expect((screen.getByRole("combobox", { name: "Manager" }) as HTMLInputElement).value).toBe("Current manager")

    rerender(
      <SearchableCreateableSelect
        label="Manager"
        inputId="manager-input"
        describedBy="manager-help"
        options={[]}
        value="manager-1"
        selectedOption={{ id: "manager-1", label: "Previously selected manager" }}
        onValueChange={onValueChange}
        placeholder="Search managers"
        emptyOptionLabel="No manager"
        noResultsLabel="No matching managers"
        createLabel="Create manager"
        createFields={fields}
        cancelLabel="Cancel"
        submitLabel="Create"
        pendingLabel="Creating"
        requiredFieldMessage={field => `${field} is required`}
        creationErrorLabel="Could not create manager"
      />,
    )

    expect((screen.getByRole("combobox", { name: "Manager" }) as HTMLInputElement).value).toBe("Previously selected manager")
    expect(onValueChange).not.toHaveBeenCalled()
  })

  it("does not change selection on cancel or create failure", async () => {
    const onValueChange = vi.fn()
    const onParentSubmit = vi.fn()
    const onCreate = vi.fn().mockRejectedValue(new Error("Name already exists"))
    renderControl({ value: "manager-1", onCreate, onValueChange, onParentSubmit })
    const input = screen.getByRole("combobox", { name: "Manager" })
    fireEvent.mouseDown(input)
    fireEvent.change(input, { target: { value: "Existing" } })

    fireEvent.click(screen.getByRole("button", { name: "+ Create manager" }))
    let dialog = await screen.findByRole("dialog", { name: "Create manager" })
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }))
    expect(onValueChange).not.toHaveBeenCalled()

    fireEvent.mouseDown(input)
    fireEvent.click(screen.getByRole("button", { name: "+ Create manager" }))
    dialog = await screen.findByRole("dialog", { name: "Create manager" })
    fireEvent.change(within(dialog).getByLabelText(/Name/), { target: { value: "Existing manager" } })
    fireEvent.click(within(dialog).getByRole("button", { name: "Create" }))

    expect((await within(dialog).findByRole("alert")).textContent).toContain("Name already exists")
    expect(onValueChange).not.toHaveBeenCalled()
    expect(onParentSubmit).not.toHaveBeenCalled()
    expect((input as HTMLInputElement).value).toBe("Current manager")
  })

  it("blocks duplicate submits and dismissal while creation is pending", async () => {
    let resolveCreate: (result: { id: string; name: string }) => void = () => {}
    const onCreate = vi.fn(() => new Promise<{ id: string; name: string }>(resolve => { resolveCreate = resolve }))
    const onValueChange = vi.fn()
    renderControl({ onCreate, onValueChange })
    const input = screen.getByRole("combobox", { name: "Manager" })
    fireEvent.mouseDown(input)
    fireEvent.click(screen.getByRole("button", { name: "+ Create manager" }))

    const dialog = await screen.findByRole("dialog", { name: "Create manager" })
    fireEvent.change(within(dialog).getByLabelText(/Name/), { target: { value: "New manager" } })
    const submit = within(dialog).getByRole("button", { name: "Create" })
    fireEvent.click(submit)
    fireEvent.click(submit)
    expect(onCreate).toHaveBeenCalledTimes(1)
    expect((within(dialog).getByRole("button", { name: "Cancel" }) as HTMLButtonElement).disabled).toBe(true)

    fireEvent.keyDown(dialog, { key: "Escape" })
    expect(screen.getByRole("dialog", { name: "Create manager" })).toBeTruthy()
    resolveCreate({ id: "manager-new", name: "New manager" })
    await waitFor(() => expect(onValueChange).toHaveBeenCalledWith("manager-new"))
  })

  it("keeps the popup in its parent dialog and lets Escape close the child create dialog first", async () => {
    const onCreate = vi.fn(async () => ({ id: "manager-new", name: "New manager" }))

    function ModalHarness() {
      const portalRef = useRef<HTMLDivElement>(null)
      const [value, setValue] = useState("manager-1")
      return (
        <Dialog open>
          <DialogContent>
            <DialogTitle>Project form</DialogTitle>
            <div ref={portalRef} data-testid="combobox-portal">
              <SearchableCreateableSelect
                label="Manager"
                inputId="manager-input"
                describedBy="manager-help"
                options={initialOptions}
                value={value}
                onValueChange={setValue}
                placeholder="Search managers"
                emptyOptionLabel="No manager"
                noResultsLabel="No matching managers"
                createLabel="Create manager"
                createFields={fields}
                onCreate={onCreate}
                cancelLabel="Cancel"
                submitLabel="Create"
                pendingLabel="Creating"
                requiredFieldMessage={field => `${field} is required`}
                creationErrorLabel="Could not create manager"
                portalContainer={portalRef}
              />
            </div>
          </DialogContent>
        </Dialog>
      )
    }

    render(<ModalHarness />)
    const input = screen.getByRole("combobox", { name: "Manager" })
    fireEvent.mouseDown(input)
    const listbox = await screen.findByRole("listbox")
    expect(screen.getByTestId("combobox-portal").contains(listbox)).toBe(true)
    fireEvent.change(input, { target: { value: "missing manager" } })
    fireEvent.keyDown(input, { key: "Escape" })
    await waitFor(() => expect((input as HTMLInputElement).value).toBe("Current manager"))
    expect(screen.getByRole("dialog", { name: "Project form" })).toBeTruthy()
    expect(screen.queryByRole("dialog", { name: "Create manager" })).toBeNull()

    fireEvent.mouseDown(input)
    fireEvent.change(input, { target: { value: "unmatched query" } })
    fireEvent.click(screen.getByRole("button", { name: "+ Create manager" }))
    const createDialog = await screen.findByRole("dialog", { name: "Create manager" })
    fireEvent.keyDown(createDialog, { key: "Escape" })
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Create manager" })).toBeNull())
    expect(screen.getByRole("dialog", { name: "Project form" })).toBeTruthy()
    await waitFor(() => expect(document.activeElement).toBe(input))
    expect(input.getAttribute("id")).toBe("manager-input")
    expect(input.getAttribute("aria-describedby")).toBe("manager-help")
    expect(input.getAttribute("aria-expanded")).toBe("false")
    expect((input as HTMLInputElement).value).toBe("Current manager")
    expect(onCreate).not.toHaveBeenCalled()
  })
})
