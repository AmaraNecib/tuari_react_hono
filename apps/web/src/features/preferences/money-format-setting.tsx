import { useId } from "react"
import { useTranslation } from "react-i18next"

import { SearchableValueSelect, type SearchableValueOption } from "@/components/ui/searchable-value-select"
import { setMoneyGrouping, useMoneyGrouping } from "./money-format-preference"

/** Applies immediately on this device, without changing decimal entry or storage. */
export function MoneyFormatSetting() {
  const { t } = useTranslation()
  const id = useId()
  const hintId = id + "-hint"
  const grouped = useMoneyGrouping()
  const value = grouped ? "grouped" : "plain"
  const options: SearchableValueOption[] = [
    { value: "grouped", label: t("settings.moneyFormat.grouped") },
    { value: "plain", label: t("settings.moneyFormat.plain") },
  ]
  const selectedOption = options.find((option) => option.value === value) ?? null
  return (
    <div className="mt-5 border-t border-line pt-5">
      <div className="flex flex-col gap-2">
        <label htmlFor={id} className="text-sm font-medium text-foreground">{t("settings.moneyFormat.label")}</label>
        <SearchableValueSelect
          inputId={id}
          ariaDescribedBy={hintId}
          label={t("settings.moneyFormat.label")}
          options={options}
          value={value}
          selectedOption={selectedOption}
          onValueChange={(nextValue) => {
            if (nextValue === "grouped") setMoneyGrouping(true)
            else if (nextValue === "plain") setMoneyGrouping(false)
          }}
          placeholder={t("search.placeholder")}
          noResultsLabel={t("search.noResults")}
        />
        <p id={hintId} className="text-xs text-muted-foreground">{t("settings.moneyFormat.description")}</p>
      </div>
      <p className="mt-2 font-mono tabular-nums text-foreground" dir="ltr" aria-live="polite">
        {grouped ? "1,234.56 / 1,234" : "1234.56 / 1234"}
      </p>
    </div>
  )
}
