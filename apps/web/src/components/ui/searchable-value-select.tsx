import { useMemo, useState, type ReactNode, type RefObject } from "react"
import { Combobox } from "@base-ui/react/combobox"
import { Check, ChevronDown } from "lucide-react"

import { Button } from "@/components/ui/button"
import { formInputClassName } from "@/components/ui/form-controls"
import { searchOptions } from "@/features/shared/search-text"
import { cn } from "@/lib/utils"

export type SearchableValueOption = {
  value: string
  label: string
  searchText?: string
  disabled?: boolean
}

/**
 * Searchable single-value selector for local and server-filtered option sets.
 * The caller owns option identity and remote query/paging state.
 */
export function SearchableValueSelect({
  label,
  inputId,
  ariaDescribedBy,
  inputRef,
  popupFooter,
  closeOnPopupFooterAction = false,
  options,
  value,
  selectedOption,
  onValueChange,
  placeholder,
  emptyOptionLabel,
  noResultsLabel,
  loading = false,
  loadingLabel,
  errorMessage,
  onRetry,
  retryLabel,
  hasMore = false,
  loadingMore = false,
  onLoadMore,
  loadMoreLabel,
  onSearchChange,
  filterOptions = true,
  disabled = false,
  portalContainer,
  className,
}: {
  label: string
  inputId?: string
  ariaDescribedBy?: string
  inputRef?: RefObject<HTMLInputElement | null>
  popupFooter?: ReactNode
  closeOnPopupFooterAction?: boolean
  options: readonly SearchableValueOption[]
  value: string
  selectedOption?: SearchableValueOption | null
  onValueChange: (value: string) => void
  placeholder: string
  emptyOptionLabel?: string
  noResultsLabel: string
  loading?: boolean
  loadingLabel?: string
  errorMessage?: string
  onRetry?: () => void
  retryLabel?: string
  hasMore?: boolean
  loadingMore?: boolean
  onLoadMore?: () => void
  loadMoreLabel?: string
  onSearchChange?: (query: string) => void
  /** Disable client filtering when the caller already filters remotely. */
  filterOptions?: boolean
  disabled?: boolean
  portalContainer?: HTMLElement | ShadowRoot | RefObject<HTMLElement | ShadowRoot | null> | null
  className?: string
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState("")
  const emptyOption = useMemo<SearchableValueOption | null>(
    () => emptyOptionLabel === undefined ? null : { value: "", label: emptyOptionLabel },
    [emptyOptionLabel],
  )
  const items = useMemo(() => {
    const availableOptions = options.filter(option => option.value !== "")
    if (query.trim() !== "") return availableOptions
    return [...(emptyOption ? [emptyOption] : []), ...availableOptions]
  }, [emptyOption, options, query])
  const selected = value === ""
    ? emptyOption
    : options.find(option => option.value === value)
      ?? (selectedOption?.value === value ? selectedOption : null)
  const visibleItems = useMemo(
    () => filterOptions
      ? searchOptions([...items], query, option => `${option.label} ${option.searchText ?? ""} ${option.value}`)
      : items,
    [filterOptions, items, query],
  )

  function clearQuery() {
    setQuery("")
    onSearchChange?.("")
  }

  function handleOpenChange(nextOpen: boolean) {
    setOpen(nextOpen)
    clearQuery()
  }

  return (
    <Combobox.Root
      open={open}
      value={selected}
      inputValue={open ? query : selected?.label ?? ""}
      items={visibleItems}
      filter={null}
      disabled={disabled}
      autoComplete="none"
      autoHighlight
      isItemEqualToValue={(item, current) => item.value === current.value}
      itemToStringLabel={item => item.label}
      itemToStringValue={item => item.value}
      onOpenChange={handleOpenChange}
      onInputValueChange={nextQuery => {
        if (!open) return
        setQuery(nextQuery)
        onSearchChange?.(nextQuery)
      }}
      onValueChange={(nextValue, details) => {
        if (nextValue === null && details.reason === "input-clear") return
        onValueChange(nextValue?.value ?? "")
        clearQuery()
      }}
    >
      <div className={cn("relative min-w-0", className)}>
        <Combobox.Input
          ref={inputRef}
          id={inputId}
          aria-label={label}
          aria-describedby={ariaDescribedBy}
          placeholder={placeholder}
          className={cn(formInputClassName, "min-h-11 pe-10 ps-3 text-start")}
        />
        <ChevronDown
          aria-hidden="true"
          className="pointer-events-none absolute end-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
        />
      </div>
      <Combobox.Portal container={portalContainer}>
        <Combobox.Positioner side="bottom" align="start" sideOffset={4} className="z-[60]">
          <Combobox.Popup className="w-[var(--anchor-width)] overflow-hidden rounded-xl border border-border bg-card text-card-foreground shadow-lg outline-none">
            <Combobox.List className="max-h-60 overflow-y-auto p-1">
              {(option: SearchableValueOption, index: number) => (
                <Combobox.Item
                  key={option.value || "__empty__"}
                  value={option}
                  index={index}
                  disabled={option.disabled}
                  className="group flex min-h-11 cursor-pointer items-center justify-between gap-3 rounded-lg px-3 py-2 text-start text-sm outline-none data-[highlighted]:bg-muted data-[selected]:font-medium data-[disabled]:pointer-events-none data-[disabled]:opacity-50"
                >
                  <span className="min-w-0 break-words">{option.label}</span>
                  <Check aria-hidden="true" className="size-4 shrink-0 opacity-0 group-data-[selected]:opacity-100" />
                </Combobox.Item>
              )}
            </Combobox.List>
            <Combobox.Empty>
              {!loading && !errorMessage ? <span>{noResultsLabel}</span> : null}
            </Combobox.Empty>
            {popupFooter ? (
              <div onClickCapture={closeOnPopupFooterAction ? () => handleOpenChange(false) : undefined}>
                {popupFooter}
              </div>
            ) : null}
            {loading && loadingLabel ? (
              <p role="status" className="px-3 py-2 text-sm text-muted-foreground">{loadingLabel}</p>
            ) : null}
            {!loading && visibleItems.length > 0 && visibleItems.every(option => option.value === "") && !errorMessage ? (
              <p role="status" className="px-3 py-2 text-sm text-muted-foreground">{noResultsLabel}</p>
            ) : null}
            {errorMessage ? (
              <div role="alert" className="flex items-center justify-between gap-3 border-t border-border px-3 py-2 text-sm">
                <span>{errorMessage}</span>
                {onRetry && retryLabel ? (
                  <Button type="button" variant="outline" size="sm" onClick={onRetry} onPointerDown={event => event.preventDefault()}>
                    {retryLabel}
                  </Button>
                ) : null}
              </div>
            ) : null}
            {hasMore && onLoadMore && loadMoreLabel ? (
              <div className="border-t border-border p-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="min-h-10 w-full"
                  disabled={loadingMore}
                  onPointerDown={event => event.preventDefault()}
                  onClick={onLoadMore}
                >
                  {loadingMore && loadingLabel ? loadingLabel : loadMoreLabel}
                </Button>
              </div>
            ) : null}
          </Combobox.Popup>
        </Combobox.Positioner>
      </Combobox.Portal>
    </Combobox.Root>
  )
}
