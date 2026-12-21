// @vitest-environment jsdom

import "@/i18n"
import { useState } from "react"
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { AppDate } from "@/components/app-date"
import { CurrencyAmountInput } from "@/components/ui/currency-amount-input"
import { MoneyValue } from "@/features/shared/money-value"
import { DateFormatSetting } from "./date-format-setting"
import { readDateFormat, setDateFormat } from "./date-format-preference"
import { MoneyFormatSetting } from "./money-format-setting"
import { setMoneyGrouping } from "./money-format-preference"

function DecimalEntry() {
  const [value, setValue] = useState("1234.56")
  return <CurrencyAmountInput exact label="مبلغ القيد" value={value} onChange={setValue} />
}

async function openSelector(label: string) {
  const input = screen.getByRole("combobox", { name: label })
  fireEvent.mouseDown(input)
  input.focus()
  return { input, listbox: await screen.findByRole("listbox") }
}

async function chooseOption(label: string, optionName: string) {
  const { listbox } = await openSelector(label)
  const option = within(listbox).getByRole("option", { name: optionName })
  fireEvent.mouseEnter(option)
  fireEvent.click(option)
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  window.localStorage.clear()
})

describe("date format setting selector", () => {
  beforeEach(() => {
    window.localStorage.clear()
    setDateFormat("DD/MM/YYYY")
  })

  it("keeps the canonical value and preview through search, clearing and unmatched Enter", async () => {
    const { container } = render(<DateFormatSetting />)
    const writes = vi.spyOn(Storage.prototype, "setItem")
    const input = screen.getByRole("combobox", { name: "تنسيق التاريخ" })
    const hintId = input.getAttribute("aria-describedby")
    const preview = container.querySelector<HTMLElement>("[aria-live=polite]")!.textContent

    expect(document.querySelector(`label[for="${input.id}"]`)?.textContent).toBe("تنسيق التاريخ")
    expect(document.getElementById(hintId!)?.textContent).toContain("ترتيب عرض التواريخ")

    fireEvent.mouseDown(input)
    expect(await screen.findByRole("listbox")).toBeTruthy()
    fireEvent.input(input, { target: { value: "no matching date format" }, inputType: "insertText" })
    expect(await screen.findByText("لا توجد نتائج")).toBeTruthy()
    fireEvent.keyDown(input, { key: "Enter" })
    expect(readDateFormat()).toBe("DD/MM/YYYY")
    expect(writes).not.toHaveBeenCalled()

    fireEvent.input(input, { target: { value: "" }, inputType: "deleteContentBackward" })
    expect(readDateFormat()).toBe("DD/MM/YYYY")
    expect(container.querySelector("[aria-live=polite]")?.textContent).toBe(preview)
    expect(writes).not.toHaveBeenCalled()
  })

  it("writes only a chosen canonical format and updates mounted dates", async () => {
    render(<><DateFormatSetting /><AppDate value="2026-04-23" /></>)
    const writes = vi.spyOn(Storage.prototype, "setItem")

    await chooseOption("تنسيق التاريخ", "شهر / يوم / سنة")

    expect(readDateFormat()).toBe("MM/DD/YYYY")
    expect(writes.mock.calls).toEqual([["tuari.dateFormat", "MM/DD/YYYY"]])
    expect(screen.getAllByText("04/23/2026")).toHaveLength(2)
    expect(screen.getByText((_, element) => element?.getAttribute("aria-live") === "polite" && element.textContent?.includes("04/23/2026") === true)).toBeTruthy()
    await waitFor(() => expect((screen.getByRole("combobox", { name: "تنسيق التاريخ" }) as HTMLInputElement).value).toContain("شهر / يوم / سنة"))
  })
})

describe("money grouping setting selector", () => {
  beforeEach(() => {
    window.localStorage.clear()
    setMoneyGrouping(true)
  })

  it("keeps grouping and its preview through search, clearing and unmatched Enter", async () => {
    const { container } = render(<><MoneyFormatSetting /><MoneyValue value={1234.56} currencyLabel="DZD" /><DecimalEntry /></>)
    const writes = vi.spyOn(Storage.prototype, "setItem")
    const input = screen.getByRole("combobox", { name: "فواصل الآلاف في المبالغ" })
    const hintId = input.getAttribute("aria-describedby")
    const previews = [...container.querySelectorAll<HTMLElement>("[aria-live=polite]")].map(node => node.textContent)

    expect(document.querySelector(`label[for="${input.id}"]`)?.textContent).toBe("فواصل الآلاف في المبالغ")
    expect(document.getElementById(hintId!)?.textContent).toContain("للرواتب وتفاصيل الموظفين")
    fireEvent.mouseDown(input)
    expect(await screen.findByRole("listbox")).toBeTruthy()
    fireEvent.input(input, { target: { value: "no matching grouping" }, inputType: "insertText" })
    expect(await screen.findByText("لا توجد نتائج")).toBeTruthy()
    fireEvent.keyDown(input, { key: "Enter" })
    expect(window.localStorage.getItem("tuari.moneyGrouping")).toBe("grouped")
    expect(writes).not.toHaveBeenCalled()

    fireEvent.input(input, { target: { value: "" }, inputType: "deleteContentBackward" })
    expect(window.localStorage.getItem("tuari.moneyGrouping")).toBe("grouped")
    expect([...container.querySelectorAll<HTMLElement>("[aria-live=polite]")].map(node => node.textContent)).toEqual(previews)
    expect(writes).not.toHaveBeenCalled()
  })

  it("writes only the selected grouping value and leaves decimal entry unchanged", async () => {
    const { container } = render(<><MoneyFormatSetting /><MoneyValue value={1234.56} currencyLabel="DZD" /><DecimalEntry /></>)
    const writes = vi.spyOn(Storage.prototype, "setItem")

    await chooseOption("فواصل الآلاف في المبالغ", "بدون فواصل الآلاف")

    expect(window.localStorage.getItem("tuari.moneyGrouping")).toBe("plain")
    expect(writes.mock.calls).toEqual([["tuari.moneyGrouping", "plain"]])
    expect([...container.querySelectorAll<HTMLElement>("[aria-live=polite]")].map(node => node.textContent)).toEqual(["1234.56 / 1234"])
    expect((screen.getByLabelText("مبلغ القيد") as HTMLInputElement).value).toBe("1234.56")
    expect(container.querySelector('span[dir="ltr"]')?.textContent).toBe("DZD 1234.56")
  })
})
