import { useTranslation } from "react-i18next"

import { FieldSection, Textarea } from "@/components/ui/form-controls"
import { SearchableValueSelect } from "@/components/ui/searchable-value-select"
import { Field } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { SearchableCreateableSelect } from "@/components/ui/searchable-createable-select"
import type { EmployeeInlineCreateConfig } from "@/features/employees/use-employee-inline-create"

import type { WarehousePageRecord } from "./warehouse-details-page"

export type WarehouseFormState = {
  name: string
  address: string
  managerId: string
  status: WarehousePageRecord["status"]
  notes: string
}

export type WarehouseFormErrors = Partial<Record<keyof WarehouseFormState, string>>

/**
 * createWarehouseFormState(warehouse? component.
 */
export function createWarehouseFormState(warehouse?: WarehousePageRecord | null): WarehouseFormState {
  return {
    name: warehouse?.name ?? "",
    address: warehouse?.address ?? "",
    managerId: warehouse?.managerId ?? "",
    status: warehouse?.status ?? "ACTIVE",
    notes: warehouse?.notes ?? "",
  }
}

/** Reusable form fields for warehouse create/edit. */
/**
 * @description Component
 */
export function WarehouseFormFields({
  errors,
  labels,
  managerCreate,
  managerDisplayValue,
  managerOptions,
  state,
  statusOptions,
  title,
  description,
  onChange,
}: {
  errors: WarehouseFormErrors
  labels: {
    name: string
    address: string
    manager: string
    status: string
    notes: string
    noManager: string
  }
  managerCreate?: EmployeeInlineCreateConfig
  managerDisplayValue?: string
  managerOptions: Array<{ id: string; label: string }>
  state: WarehouseFormState
  statusOptions: Array<{ value: WarehouseFormState["status"]; label: string }>
  title: string
  description: string
  onChange: (nextState: WarehouseFormState) => void
}) {
  const { t } = useTranslation()
  const managerErrorId = "warehouse-manager-error"
  const selectedManager = managerOptions.find((manager) => manager.id === state.managerId)

  return (
    <FieldSection description={description} title={title}>
      <div className="grid gap-4 md:grid-cols-2">
        <Field label={labels.name} error={errors.name}>
          <Input required value={state.name} onChange={(event) => onChange({ ...state, name: event.target.value })} />
        </Field>
        <Field label={labels.address} error={errors.address}>
          <Input value={state.address} onChange={(event) => onChange({ ...state, address: event.target.value })} />
        </Field>
        <div>
          <Field label={labels.manager}>
            <SearchableCreateableSelect
              label={labels.manager}
              inputId="warehouse-manager-select"
              describedBy={errors.managerId ? managerErrorId : undefined}
              options={managerOptions}
              value={state.managerId}
              selectedOption={selectedManager
                ? { id: selectedManager.id, label: selectedManager.label }
                : managerDisplayValue && state.managerId
                  ? { id: state.managerId, label: managerDisplayValue }
                  : null}
              onValueChange={(value) => onChange({ ...state, managerId: value })}
              placeholder={t("search.placeholder")}
              emptyOptionLabel={labels.noManager}
              noResultsLabel={t("search.noResults")}
              createLabel={managerCreate?.createLabel ?? ""}
              createFields={managerCreate?.fields ?? []}
              onCreate={managerCreate?.onCreate}
              cancelLabel={t("common.cancel")}
              submitLabel={t("common.create")}
              pendingLabel={t("common.creating")}
              requiredFieldMessage={(field) => t("common.fieldRequired", { field })}
              creationErrorLabel={t("common.creationError")}
            />
          </Field>
          {errors.managerId ? (
            <p id={managerErrorId} className="text-xs text-destructive">{errors.managerId}</p>
          ) : null}
        </div>
        <Field label={labels.status} error={errors.status}>
          <SearchableValueSelect
            label={labels.status}
            inputId="warehouse-status"
            options={statusOptions}
            value={state.status}
            onValueChange={(value) => onChange({ ...state, status: value as WarehouseFormState["status"] })}
            placeholder={t("search.placeholder")}
            noResultsLabel={t("search.noResults")}
          />
        </Field>
        <Field label={labels.notes} error={errors.notes} className="md:col-span-2">
          <Textarea value={state.notes} onChange={(event) => onChange({ ...state, notes: event.target.value })} />
        </Field>
      </div>
    </FieldSection>
  )
}
