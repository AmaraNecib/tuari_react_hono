import { useId } from "react"
import { useTranslation } from "react-i18next"

import { AppDate } from "@/components/app-date"
import { SearchableValueSelect, type SearchableValueOption } from "@/components/ui/searchable-value-select"
import { DATE_FORMATS } from "@/lib/date-format"
import { setDateFormat, useDateFormat } from "./date-format-preference"

/** Local display preference. Native date controls still use the browser's own presentation. */
export function DateFormatSetting() {
  const { t } = useTranslation()
  const id = useId()
  const order = useDateFormat()
  const options: SearchableValueOption[] = DATE_FORMATS.map((format) => ({
    value: format,
    label: t("settings.dateFormat." + format),
    searchText: format,
  }))
  const selectedOption = options.find((option) => option.value === order) ?? null
  return (
    <div className="mt-5 border-t border-line pt-5">
      <label htmlFor={id} className="text-sm font-medium text-foreground">{t("settings.dateFormat.label")}</label>
      <p id={id + "-hint"} className="mt-2 text-sm text-muted-foreground">{t("settings.dateFormat.description")}</p>
      <SearchableValueSelect
        inputId={id}
        ariaDescribedBy={id + "-hint"}
        label={t("settings.dateFormat.label")}
        options={options}
        value={order}
        selectedOption={selectedOption}
        onValueChange={(nextValue) => {
          if (options.some((option) => option.value === nextValue)) setDateFormat(nextValue)
        }}
        placeholder={t("search.placeholder")}
        noResultsLabel={t("search.noResults")}
        className="mt-3 w-full"
      />
      <p className="mt-3 text-sm text-foreground" aria-live="polite">
        <bdi dir="ltr">{order}</bdi>{" · "}{t("settings.dateFormat.example")} <AppDate value="2026-04-23" />
      </p>
      <p className="mt-2 text-xs text-muted-foreground">{t("settings.dateFormat.nativeInputs")}</p>
    </div>
  )
}
