import { useRef, useState, type RefObject } from "react"

import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { SearchableValueSelect, type SearchableValueOption } from "@/components/ui/searchable-value-select"

export type SearchableCreateField = {
  key: string
  label: string
  placeholder?: string
  type?: "text" | "textarea"
  required?: boolean
}

type SearchableCreateableSelectProps = {
  label: string
  inputId: string
  describedBy?: string
  options: readonly { id: string; label: string; searchText?: string }[]
  value: string
  selectedOption?: { id: string; label: string; searchText?: string } | null
  onValueChange: (value: string) => void
  placeholder: string
  emptyOptionLabel: string
  noResultsLabel: string
  createLabel: string
  createFields: readonly SearchableCreateField[]
  onCreate?: (data: Record<string, string>) => Promise<{ id: string; name: string }>
  cancelLabel: string
  submitLabel: string
  pendingLabel: string
  requiredFieldMessage: (field: string) => string
  creationErrorLabel: string
  disabled?: boolean
  portalContainer?: HTMLElement | ShadowRoot | RefObject<HTMLElement | ShadowRoot | null> | null
  className?: string
}

/** A controlled searchable entity selector with a separate action and caller-owned creation policy. */
export function SearchableCreateableSelect({
  label,
  inputId,
  describedBy,
  options,
  value,
  selectedOption,
  onValueChange,
  placeholder,
  emptyOptionLabel,
  noResultsLabel,
  createLabel,
  createFields,
  onCreate,
  cancelLabel,
  submitLabel,
  pendingLabel,
  requiredFieldMessage,
  creationErrorLabel,
  disabled = false,
  portalContainer,
  className,
}: SearchableCreateableSelectProps) {
  const [dialogOpen, setDialogOpen] = useState(false)
  const [createData, setCreateData] = useState<Record<string, string>>({})
  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState<string | null>(null)
  const [createdOption, setCreatedOption] = useState<SearchableValueOption | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const creatingRef = useRef(false)
  const items = options.map(option => ({
    value: option.id,
    label: option.label,
    searchText: option.searchText,
  }))
  const selected = selectedOption?.id === value
    ? { value: selectedOption.id, label: selectedOption.label, searchText: selectedOption.searchText }
    : createdOption?.value === value
      ? createdOption
      : null

  function openCreateDialog() {
    if (!onCreate || disabled || creatingRef.current) return
    setCreateData({})
    setCreateError(null)
    setDialogOpen(true)
  }

  function closeCreateDialog() {
    if (creatingRef.current) return
    setDialogOpen(false)
    setCreateData({})
    setCreateError(null)
  }

  async function submitCreate() {
    if (!onCreate || creatingRef.current) return
    const missingField = createFields.find(field => field.required && !createData[field.key]?.trim())
    if (missingField) {
      setCreateError(requiredFieldMessage(missingField.label))
      return
    }

    creatingRef.current = true
    setCreating(true)
    setCreateError(null)
    try {
      const result = await onCreate(createData)
      setCreatedOption({ value: result.id, label: result.name })
      onValueChange(result.id)
      setDialogOpen(false)
      setCreateData({})
    } catch (error) {
      setCreateError(error instanceof Error ? error.message : creationErrorLabel)
    } finally {
      creatingRef.current = false
      setCreating(false)
    }
  }

  const popupFooter = onCreate ? (
    <div className="border-t border-border p-1">
      <Button
        type="button"
        variant="ghost"
        className="min-h-11 w-full justify-start px-3 text-start"
        disabled={disabled || creating}
        onClick={openCreateDialog}
      >
        + {createLabel}
      </Button>
    </div>
  ) : null

  return (
    <>
      <SearchableValueSelect
        label={label}
        inputId={inputId}
        ariaDescribedBy={describedBy}
        inputRef={inputRef}
        options={items}
        value={value}
        selectedOption={selected}
        onValueChange={onValueChange}
        placeholder={placeholder}
        emptyOptionLabel={emptyOptionLabel}
        noResultsLabel={noResultsLabel}
        disabled={disabled || creating}
        portalContainer={portalContainer}
        className={className}
        popupFooter={popupFooter}
        closeOnPopupFooterAction
      />
      {onCreate ? (
        <Dialog
          open={dialogOpen}
          onOpenChange={open => {
            if (open) setDialogOpen(true)
            else closeCreateDialog()
          }}
        >
          <DialogContent finalFocus={inputRef} className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>{createLabel}</DialogTitle>
            </DialogHeader>
            <div className="space-y-4">
              {createFields.map(field => (
                <label key={field.key} className="space-y-1.5 text-sm">
                  <span className="font-medium text-foreground">
                    {field.label}
                    {field.required ? <span className="ms-1 text-destructive">*</span> : null}
                  </span>
                  {field.type === "textarea" ? (
                    <textarea
                      className="min-h-20 w-full rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground outline-none focus:border-primary focus:ring-2 focus:ring-primary/20"
                      placeholder={field.placeholder}
                      value={createData[field.key] ?? ""}
                      disabled={creating}
                      onChange={event => setCreateData(previous => ({ ...previous, [field.key]: event.target.value }))}
                    />
                  ) : (
                    <Input
                      placeholder={field.placeholder}
                      value={createData[field.key] ?? ""}
                      disabled={creating}
                      onChange={event => setCreateData(previous => ({ ...previous, [field.key]: event.target.value }))}
                    />
                  )}
                </label>
              ))}
              {createError ? <p role="alert" className="text-sm text-destructive">{createError}</p> : null}
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" disabled={creating} onClick={closeCreateDialog}>
                {cancelLabel}
              </Button>
              <Button type="button" disabled={creating} onClick={submitCreate}>
                {creating ? pendingLabel : submitLabel}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
    </>
  )
}
