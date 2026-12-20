// @vitest-environment jsdom

import { useRef, useState } from "react"
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"

import "@/i18n"

import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { SearchableValueSelect, type SearchableValueOption } from "./searchable-value-select"

const OPTIONS: SearchableValueOption[] = [
  { value: "item-1", label: "مَسْتَوْدَع" },
  { value: "item-2", label: "مخزن المعدات" },
]

function SelectHarness({
  options = OPTIONS,
  initialValue = "",
  onChange = vi.fn(),
  onSearchChange,
  ...props
}: {
  options?: SearchableValueOption[]
  initialValue?: string
  onChange?: (value: string) => void
  onSearchChange?: (query: string) => void
  loading?: boolean
  loadingLabel?: string
  errorMessage?: string
  onRetry?: () => void
  retryLabel?: string
  hasMore?: boolean
  loadingMore?: boolean
  onLoadMore?: () => void
  loadMoreLabel?: string
  disabled?: boolean
  filterOptions?: boolean
}) {
  const [value, setValue] = useState(initialValue)
  const selectedOption = options.find(option => option.value === value) ?? (value ? { value, label: "Selected item" } : null)
  return (
    <SearchableValueSelect
      label="Inventory item"
      options={options}
      value={value}
      selectedOption={selectedOption}
      onValueChange={next => { setValue(next); onChange(next) }}
      placeholder="Search items"
      emptyOptionLabel="Choose an item"
      noResultsLabel="No matching items"
      onSearchChange={onSearchChange}
      {...props}
    />
  )
}

function openSelect() {
  const input = screen.getByRole("combobox", { name: "Inventory item" })
  fireEvent.mouseDown(input)
  input.focus()
  return input
}

afterEach(cleanup)

describe("SearchableValueSelect", () => {
  it("filters Arabic text without changing option labels or IDs", async () => {
    render(<SelectHarness />)
    openSelect()
    const input = screen.getByRole("combobox", { name: "Inventory item" })
    fireEvent.change(input, { target: { value: "مستودع" } })

    const listbox = await screen.findByRole("listbox")
    expect(within(listbox).getByRole("option", { name: "مَسْتَوْدَع" })).toBeTruthy()
    expect(within(listbox).queryByRole("option", { name: "مخزن المعدات" })).toBeNull()
  }, 10_000)

  it("orders exact matches before prefixes and selects the exact value with the keyboard", async () => {
    const options = [
      { value: "long", label: "Alpha tools" },
      { value: "exact", label: "Alpha" },
    ]
    const onChange = vi.fn()
    render(<SelectHarness options={options} onChange={onChange} />)
    const input = openSelect()
    fireEvent.input(input, { target: { value: "Alpha" }, inputType: "insertText" })
    const listbox = await screen.findByRole("listbox")
    const matchedOptions = within(listbox).getAllByRole("option")
    expect(matchedOptions[0]?.textContent).toContain("Alpha")
    expect(matchedOptions[0]?.textContent).not.toContain("tools")

    fireEvent.keyDown(input, { key: "Enter" })
    await waitFor(() => expect(onChange).toHaveBeenCalledWith("exact"))
  })

  it("selects the first remote result with Enter instead of the clear option", async () => {
    const onChange = vi.fn()
    render(
      <SelectHarness
        options={[{ value: "remote-item", label: "Remote item" }]}
        initialValue="previous-item"
        filterOptions={false}
        onChange={onChange}
      />,
    )
    const input = openSelect()
    fireEvent.input(input, { target: { value: "remote" }, inputType: "insertText" })

    const listbox = await screen.findByRole("listbox")
    expect(within(listbox).getByRole("option", { name: "Remote item" })).toBeTruthy()
    fireEvent.keyDown(input, { key: "Enter" })

    await waitFor(() => expect(onChange).toHaveBeenCalledWith("remote-item"))
  }, 10_000)

  it("does not clear a selected value on Enter when a remote query has no results", async () => {
    const onChange = vi.fn()
    render(
      <SelectHarness
        options={[]}
        initialValue="previous-item"
        filterOptions={false}
        onChange={onChange}
      />,
    )
    const input = openSelect()
    fireEvent.input(input, { target: { value: "missing" }, inputType: "insertText" })
    await screen.findByText("No matching items", { exact: true })

    fireEvent.keyDown(input, { key: "Enter" })
    expect(onChange).not.toHaveBeenCalled()
  }, 10_000)

  it("retains the selected entity when a remote search query is deleted", async () => {
    const onChange = vi.fn()
    render(<SelectHarness initialValue="item-1" filterOptions={false} onChange={onChange} />)
    const input = openSelect()
    fireEvent.input(input, { target: { value: "missing" }, inputType: "insertText" })
    fireEvent.input(input, { target: { value: "" }, inputType: "deleteContentBackward" })
    expect(onChange).not.toHaveBeenCalled()
    fireEvent.keyDown(input, { key: "Escape" })

    expect(onChange).not.toHaveBeenCalled()
    await waitFor(() => expect((input as HTMLInputElement).value).toBe("مَسْتَوْدَع"))
  }, 10_000)

  it("exposes explicit no-selection and retains a selected item outside remote results", () => {
    render(
      <SearchableValueSelect
        label="Inventory item"
        options={[]}
        value="removed-item"
        selectedOption={{ value: "removed-item", label: "Previously selected item" }}
        onValueChange={vi.fn()}
        placeholder="Search items"
        emptyOptionLabel="Choose an item"
        noResultsLabel="No matching items"
      />,
    )
    const input = screen.getByRole("combobox", { name: "Inventory item" }) as HTMLInputElement
    expect(input.value).toBe("Previously selected item")

    fireEvent.mouseDown(input)
    const listbox = screen.getByRole("listbox")
    expect(within(listbox).getByRole("option", { name: "Choose an item" })).toBeTruthy()
  })

  it("clears a selected value when choosing the explicit no-selection option", async () => {
    const onChange = vi.fn()
    render(<SelectHarness initialValue="item-1" onChange={onChange} />)
    openSelect()

    const listbox = await screen.findByRole("listbox")
    const clearOption = within(listbox).getByRole("option", { name: "Choose an item" })
    fireEvent.mouseEnter(clearOption)
    fireEvent.click(clearOption)

    await waitFor(() => expect(onChange).toHaveBeenCalledWith(""))
  }, 10_000)

  it("keeps the no-selection option separate from an empty-result message", async () => {
    render(
      <SearchableValueSelect
        label="Inventory item"
        options={[]}
        value=""
        onValueChange={vi.fn()}
        placeholder="Search items"
        emptyOptionLabel="Choose an item"
        noResultsLabel="No matching items"
      />,
    )
    openSelect()

    const listbox = await screen.findByRole("listbox")
    expect(within(listbox).getByRole("option", { name: "Choose an item" })).toBeTruthy()
    const emptyMessage = screen.getByText("No matching items", { exact: true })
    expect(emptyMessage.getAttribute("role")).toBe("status")
  })

  it("reports remote query changes and offers page loading and retry actions", async () => {
    const onSearchChange = vi.fn()
    const onLoadMore = vi.fn()
    const onRetry = vi.fn()
    render(
      <SelectHarness
        options={[]}
        onSearchChange={onSearchChange}
        errorMessage="Could not load items."
        onRetry={onRetry}
        retryLabel="Retry"
        hasMore
        onLoadMore={onLoadMore}
        loadMoreLabel="Load more"
      />,
    )
    const input = openSelect()
    fireEvent.change(input, { target: { value: "pump" } })
    await waitFor(() => expect(onSearchChange).toHaveBeenLastCalledWith("pump"))
    expect(screen.getByRole("alert").textContent).toContain("Could not load items.")

    fireEvent.click(screen.getByRole("button", { name: "Retry" }))
    fireEvent.click(screen.getByRole("button", { name: "Load more" }))
    expect(onRetry).toHaveBeenCalledTimes(1)
    expect(onLoadMore).toHaveBeenCalledTimes(1)
  }, 10_000)

  it("keeps the popup inside a modal portal container", async () => {
    function ModalHarness() {
      const portalRef = useRef<HTMLDivElement>(null)
      return (
        <Dialog open>
          <DialogContent>
            <DialogTitle>Choose inventory item</DialogTitle>
            <div ref={portalRef} data-testid="combobox-portal-container">
              <SearchableValueSelect
                label="Inventory item"
                options={OPTIONS}
                value=""
                onValueChange={vi.fn()}
                placeholder="Search items"
                emptyOptionLabel="Choose an item"
                noResultsLabel="No matching items"
                portalContainer={portalRef}
              />
            </div>
          </DialogContent>
        </Dialog>
      )
    }
    render(<ModalHarness />)
    openSelect()
    const listbox = await screen.findByRole("listbox")
    expect(screen.getByTestId("combobox-portal-container").contains(listbox)).toBe(true)
  })
})
