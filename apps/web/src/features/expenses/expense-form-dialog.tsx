import { ExpenseAttachments } from "./expense-attachments"
import { i18n as featureI18n } from "@/i18n"
import { useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"

import type { CreateExpenseInput, Expense, ExactExpense, ExactExpensesClient, InventoryItemDefinition, UpdateExpenseInput } from "@tuari/contracts"

import { Button } from "@/components/ui/button"
import { CurrencyAmountInput } from "@/components/ui/currency-amount-input"
import { parseLocalizedMoneyInput } from "@/features/shared/exact-money-input"
import { DatePicker } from "@/components/ui/date-picker"
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { CurrencyInput, NativeSelect, Textarea } from "@/components/ui/form-controls"
import { Input } from "@/components/ui/input"
import { getAlgeriaDateInputValue, toAlgeriaDayBoundaryIso } from "@/lib/algeria-time"
import { useDateField, useFormAmount } from "@/features/shared/use-form-amount"
import { ItemOptionPicker } from "@/features/inventory/item-option-picker"
import { useInventoryItemDefinitionQuery } from "@/features/inventory/inventory-hooks"

import { useCreateExpenseMutation, useUpdateExpenseMutation } from "./expenses-queries"
import { useCreateExactExpenseMutation, useUpdateExactExpenseMutation } from "./expenses-exact-queries"

/** Sentinel for the "no selection" option in the optional selects. */
const NO_SELECTION = "__none__"

export type ExpenseLookupOption = { id: string; label: string }

type ExpenseForAmount<Amount> = Omit<Expense, "amount"> & { amount: Amount }
type FormProps<Amount> = {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Present in edit mode; absent when recording a new expense. */
  expense?: ExpenseForAmount<Amount> | null
  projects: ExpenseLookupOption[]
  employees: ExpenseLookupOption[]
  sellers: ExpenseLookupOption[]
}

export type ExpenseFormDialogProps = FormProps<number>
export type ExactExpenseFormDialogProps = Omit<FormProps<string>, "expense"> & {
  expense?: ExactExpense | null
  client: ExactExpensesClient
}
type AmountField<Amount> = {
  amount: string
  setAmount: (value: string) => void
  value: Amount | null
  isValid: boolean
  reset: () => void
}
type Mutation<Input> = { isPending: boolean; mutateAsync: (input: Input) => Promise<unknown> }

export function ExpenseFormDialog(props: ExpenseFormDialogProps) {
  const amountField = useFormAmount()
  const createMutation = useCreateExpenseMutation()
  const updateMutation = useUpdateExpenseMutation()
  return <ExpenseFormView {...props} amountField={amountField} createMutation={createMutation} updateMutation={updateMutation} />
}

/** No numeric client or amount hook is used by this opt-in branch. */
export function ExactExpenseFormDialog({ client, ...props }: ExactExpenseFormDialogProps) {
  const [amount, setAmount] = useState("")
  let value: string | null = null
  try {
    const parsed = parseLocalizedMoneyInput(amount)
    if (BigInt(parsed.toMinorUnits()) > 0n) value = parsed.toWire()
  } catch { /* Invalid drafts stay editable and cannot be submitted. */ }
  const createMutation = useCreateExactExpenseMutation(client)
  const updateMutation = useUpdateExactExpenseMutation(client)
  const amountField = { amount, setAmount, value, isValid: value !== null, reset: () => setAmount("") }
  return <ExpenseFormView {...props} exact amountField={amountField} createMutation={createMutation} updateMutation={updateMutation} />
}

function ExpenseFormView<Amount extends string | number>({
  open,
  onOpenChange,
  expense,
  projects,
  employees,
  sellers,
  exact = false,
  amountField,
  createMutation,
  updateMutation,
}: FormProps<Amount> & {
  exact?: boolean
  amountField: AmountField<Amount>
  createMutation: Mutation<Omit<CreateExpenseInput, "amount"> & { amount: Amount }>
  updateMutation: Mutation<Omit<UpdateExpenseInput, "amount"> & { amount?: Amount }>
}) {
  const { t } = useTranslation()
  const { amount, setAmount, value: amountValue, isValid: hasValidAmount, reset: resetAmount } = amountField
  const { date, setDate, reset: resetDate } = useDateField()
  const [whatFor, setWhatFor] = useState("")
  const [responsibleWorkerId, setResponsibleWorkerId] = useState<string | null>(null)
  const [sellerId, setSellerId] = useState<string | null>(null)
  const [projectId, setProjectId] = useState<string | null>(null)
  const [stockItem, setStockItem] = useState<InventoryItemDefinition | null>(null)
  const [note, setNote] = useState("")
  const [reason, setReason] = useState("")
  const [draftId, setDraftId] = useState(() => globalThis.crypto.randomUUID())
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false)
  const wasOpen = useRef(open)

  const isEdit = Boolean(expense)
  const pending = createMutation.isPending || updateMutation.isPending || saving

  useEffect(() => {
    if (open && !wasOpen.current) setDraftId(globalThis.crypto.randomUUID())
    wasOpen.current = open
  }, [open])

  // An edit stores only the stock item id; resolve it so the current selection
  // (including an archived one) still renders instead of a blank select.
  const editingStockItemId = open && expense?.stockItemId ? expense.stockItemId : undefined
  const resolvedStockItem = useInventoryItemDefinitionQuery(editingStockItemId)

  useEffect(() => {
    if (!open) return
    setAmount(expense ? String(expense.amount) : "")
    setDate(expense ? getAlgeriaDateInputValue(new Date(expense.expenseDate)) : getAlgeriaDateInputValue())
    setWhatFor(expense?.whatFor ?? "")
    setResponsibleWorkerId(expense?.responsibleWorkerId ?? null)
    setSellerId(expense?.sellerId ?? null)
    setProjectId(expense?.projectId ?? null)
    setStockItem(null)
    setNote(expense?.note ?? "")
    setReason("")
    // `setAmount`/`setDate` are stable state setters from the shared hooks.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, expense])

  useEffect(() => {
    if (!open) return
    setStockItem(resolvedStockItem.data ?? null)
  }, [open, resolvedStockItem.data])

  const resetForm = () => {
    resetAmount()
    resetDate()
    setWhatFor("")
    setResponsibleWorkerId(null)
    setSellerId(null)
    setProjectId(null)
    setStockItem(null)
    setNote("")
    setReason("")
  }

  const close = (next: boolean) => {
    if (!next && (pending || savingRef.current)) return
    if (!next) resetForm()
    onOpenChange(next)
  }

  const handleSubmit = async () => {
    if (!hasValidAmount || pending || savingRef.current) return
    const expenseDate = date ? toAlgeriaDayBoundaryIso(date, "start") : undefined
    if (!expenseDate) return

    const base = {
      amount: amountValue!,
      expenseDate,
      whatFor: whatFor.trim() || null,
      responsibleWorkerId,
      sellerId,
      projectId,
      stockItemId: stockItem?.id ?? null,
      note: note.trim() || null,
    }

    savingRef.current = true
    setSaving(true)
    try {
      if (expense) {
        await updateMutation.mutateAsync({
          id: expense.id,
          ...base,
          reason: reason.trim() || null,
        })
      } else {
        await createMutation.mutateAsync({ id: draftId, ...base })
      }
    } catch {
      // The mutation's onError already surfaced the failure toast. Swallow the
      // rejection here so the submit path never leaks an unhandled rejection;
      // the dialog stays open with the user's input intact.
      return
    } finally {
      savingRef.current = false
      setSaving(false)
    }

    resetForm()
    onOpenChange(false)
  }

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent showCloseButton={!pending} className="max-h-[calc(100dvh-2rem)] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{isEdit ? t("expenses.form.editTitle") : t("expenses.form.createTitle")}</DialogTitle>
        </DialogHeader>

        <fieldset disabled={pending} className="min-w-0 space-y-4 border-0 p-0">
          {exact ? (
            <CurrencyAmountInput exact label={t("expenses.form.amount")} placeholder="0" value={amount} onChange={setAmount}
              error={amount.trim() && !hasValidAmount ? featureI18n.t("featureCopy.expenseFormDialog.invalidAmount") : undefined} />
          ) : (
            <label className="flex flex-col gap-2">
              <span className="text-sm font-medium">{t("expenses.form.amount")}</span>
              <CurrencyInput placeholder="0" value={amount} onChange={(event) => setAmount(event.target.value)} />
            </label>
          )}

          <label className="flex flex-col gap-2">
            <span className="text-sm font-medium">{t("expenses.form.date")}</span>
            <DatePicker
              value={date}
              onChange={setDate}
              disabled={pending}
            />
          </label>

          <label className="flex flex-col gap-2">
            <span className="text-sm font-medium">{t("expenses.form.whatFor")}</span>
            <Input
              value={whatFor}
              onChange={(event) => setWhatFor(event.target.value)}
              placeholder={t("expenses.form.whatForPlaceholder")}
            />
          </label>

          <div className="grid gap-4 sm:grid-cols-2">
            <label className="flex flex-col gap-2">
              <span className="text-sm font-medium">{t("expenses.form.responsibleWorker")}</span>
              <NativeSelect
                value={responsibleWorkerId ?? NO_SELECTION}
                onChange={(event) =>
                  setResponsibleWorkerId(event.target.value === NO_SELECTION ? null : event.target.value)
                }
              >
                <option value={NO_SELECTION}>{t("expenses.form.none")}</option>
                {employees.map((employee) => (
                  <option key={employee.id} value={employee.id}>
                    {employee.label}
                  </option>
                ))}
              </NativeSelect>
            </label>

            <label className="flex flex-col gap-2">
              <span className="text-sm font-medium">{t("expenses.form.seller")}</span>
              <NativeSelect
                value={sellerId ?? NO_SELECTION}
                onChange={(event) =>
                  setSellerId(event.target.value === NO_SELECTION ? null : event.target.value)
                }
              >
                <option value={NO_SELECTION}>{t("expenses.form.none")}</option>
                {sellers.map((seller) => (
                  <option key={seller.id} value={seller.id}>
                    {seller.label}
                  </option>
                ))}
              </NativeSelect>
            </label>
          </div>

          <label className="flex flex-col gap-2">
            <span className="text-sm font-medium">{t("expenses.form.project")}</span>
            <NativeSelect
              value={projectId ?? NO_SELECTION}
              onChange={(event) =>
                setProjectId(event.target.value === NO_SELECTION ? null : event.target.value)
              }
            >
              <option value={NO_SELECTION}>{t("expenses.form.none")}</option>
              {projects.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.label}
                </option>
              ))}
            </NativeSelect>
          </label>

          <div className="flex flex-col gap-2">
            <span className="text-sm font-medium">{t("expenses.form.stockItem")}</span>
            <ItemOptionPicker
              label={t("expenses.form.stockItem")}
              usage={{ surface: "STOCK_REFERENCE" }}
              value={stockItem}
              onChange={setStockItem}
              disabled={pending}
              emptyLabel={t("expenses.form.none")}
            />
          </div>

          {projectId ? (
            <p className="rounded-xl border border-primary/25 bg-primary/5 p-3 text-xs text-ink-2">
              {t("expenses.form.projectChargeCallout")}
            </p>
          ) : null}

          <label className="flex flex-col gap-2">
            <span className="text-sm font-medium">{t("expenses.form.note")}</span>
            <Textarea
              value={note}
              onChange={(event) => setNote(event.target.value)}
              placeholder={t("common.noNotes")}
            />
          </label>

          {open && expense && <ExpenseAttachments key={expense.id} expenseId={expense.id} />}

          {isEdit ? (
            <label className="flex flex-col gap-2">
              <span className="text-sm font-medium">{t("expenses.form.reason")}</span>
              <Input
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                placeholder={t("expenses.form.reasonPlaceholder")}
              />
            </label>
          ) : null}
        </fieldset>

        <DialogFooter>
          <Button variant="outline" disabled={pending} onClick={() => close(false)}>
            {t("common.cancel")}
          </Button>
          <Button disabled={!hasValidAmount || pending} onClick={() => void handleSubmit()}>
            {isEdit ? t("common.save") : t("expenses.form.createTitle")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
