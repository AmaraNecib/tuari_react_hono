/**
 * Project form component for creating and editing projects.
 */
import type { ReactNode } from "react"
import { useTranslation } from "react-i18next"

import { SearchableCreateableSelect } from "@/components/ui/searchable-createable-select"
import { FieldSection, Textarea } from "@/components/ui/form-controls"
import { SearchableValueSelect } from "@/components/ui/searchable-value-select"
import { Input } from "@/components/ui/input"
import type { EmployeeInlineCreateConfig } from "@/features/employees/use-employee-inline-create"

import type { ProjectPageRecord } from "./project-details-page"

export type ProjectFormState = {
  name: string
  location: string
  managerId: string
  status: ProjectPageRecord["status"]
  notes: string
}

export type ProjectFormErrors = Partial<Record<keyof ProjectFormState, string>>

/**
 * createProjectFormState(project? component.
 */
export function createProjectFormState(project?: ProjectPageRecord | null): ProjectFormState {
  return {
    name: project?.name ?? "",
    location: project?.location ?? "",
    managerId: project?.managerId ?? "",
    status: project?.status ?? "ACTIVE",
    notes: project?.notes ?? "",
  }
}

/**
 * ProjectFormFields({ component.
 */
/**
 * @description Component
 */
export function ProjectFormFields({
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
  errors: ProjectFormErrors
  labels: {
    name: string
    location: string
    manager: string
    status: string
    notes: string
    noManager: string
  }
  managerCreate?: EmployeeInlineCreateConfig
  managerDisplayValue?: string
  managerOptions: Array<{ id: string; label: string }>
  state: ProjectFormState
  statusOptions: Array<{ value: ProjectFormState["status"]; label: string }>
  title: string
  description: string
  onChange: (nextState: ProjectFormState) => void
}) {
  const { t } = useTranslation()

  return (
    <FieldSection description={description} title={title}>
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        <Field error={errors.name} label={labels.name}>
          <Input required value={state.name} onChange={(event) => onChange({ ...state, name: event.target.value })} />
        </Field>
        <Field error={errors.location} label={labels.location}>
          <Input value={state.location} onChange={(event) => onChange({ ...state, location: event.target.value })} />
        </Field>
        <Field error={errors.managerId} errorId="project-manager-error" label={labels.manager}>
          <SearchableCreateableSelect
            label={labels.manager}
            inputId="project-manager"
            describedBy={errors.managerId ? "project-manager-error" : undefined}
            options={managerOptions}
            value={state.managerId}
            selectedOption={managerDisplayValue ? { id: state.managerId, label: managerDisplayValue } : null}
            onValueChange={(value) => onChange({ ...state, managerId: value })}
            placeholder={t("search.placeholder")}
            emptyOptionLabel={labels.noManager}
            noResultsLabel={t("search.noResults")}
            createLabel={managerCreate?.createLabel ?? t("detailPages.project.createManager")}
            createFields={managerCreate?.fields ?? []}
            onCreate={managerCreate?.onCreate}
            cancelLabel={t("common.cancel")}
            submitLabel={t("common.create")}
            pendingLabel={t("common.loading")}
            requiredFieldMessage={() => t("detailPages.project.validation.managerCreateError")}
            creationErrorLabel={t("detailPages.project.validation.managerCreateError")}
          />
        </Field>
        <Field error={errors.status} label={labels.status}>
          <SearchableValueSelect
            label={labels.status}
            inputId="project-status"
            options={statusOptions}
            value={state.status}
            onValueChange={(value) => onChange({ ...state, status: value as ProjectFormState["status"] })}
            placeholder={t("search.placeholder")}
            noResultsLabel={t("search.noResults")}
          />
        </Field>
        <label className="flex flex-col gap-2 md:col-span-2 xl:col-span-3">
          <span className="text-sm font-medium text-foreground">{labels.notes}</span>
          <Textarea value={state.notes} onChange={(event) => onChange({ ...state, notes: event.target.value })} />
          {errors.notes ? <p className="text-sm text-destructive">{errors.notes}</p> : null}
        </label>
      </div>
    </FieldSection>
  )
}

function Field({ label, error, errorId, children }: { label: string; error?: string; errorId?: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-2">
      <span className="text-sm font-medium text-foreground">{label}</span>
      {children}
      {error ? <p id={errorId} className="text-sm text-destructive">{error}</p> : null}
    </label>
  )
}
