import { installManagedApiLifecycle } from "./helpers/test"
import { expect, test, type Locator, type Page } from "./helpers/test"

import { resetE2eDatabase } from "./helpers/db-isolation"
import {
  seedEmployeeByRole,
  seedExternalCounterparties,
} from "./helpers/db-seed"
import { bootstrapOrSignIn, uniqueSuffix } from "./helpers/session"

import { databaseFixturesAvailable } from "./helpers/db-isolation"

installManagedApiLifecycle()


test.skip(!databaseFixturesAvailable, "external API: direct-SQLite fixtures are unavailable")
test.describe.configure({ mode: "serial" })

type Fixtures = {
  counterparties: string[]
  counterpartyIds: string[]
  managers: string[]
  managerIds: string[]
}

let fixtures: Fixtures

test.beforeEach(async ({ page }) => {
  // Per-TEST isolation: every test seeds its own fresh fixture batch, so
  // option lists stay deterministic (exactly 4 counterparties) even when a
  // retried attempt reruns against the same shared database.
  await resetE2eDatabase()
  await bootstrapOrSignIn(page)

  const suffix = uniqueSuffix()
  const phoneSeed = Array.from(suffix).reduce(
    (hash, character) => (hash * 31 + character.charCodeAt(0)) % 100_000_000,
    0,
  )
  const counterparties = ["Alpha", "Bravo", "Charlie", "Delta"].map(
    (label) => `E2E ${label} ${suffix}`,
  )
  const counterpartyIds = seedExternalCounterparties(
    counterparties.map((fullName, index) => ({
      fullName,
      phoneNumber: `07${String((phoneSeed + index * 7919) % 100_000_000).padStart(8, "0")}`,
    })),
  )
  const managerLabels = ["Alpha", "Bravo", "Charlie", "Delta"].map(
    (label) => `E2E ${label} ${suffix}`,
  )
  const managers = managerLabels.map((label) => `مدير ${label}`)
  const managerIds = managerLabels.map((lastName, index) => {
    return seedEmployeeByRole({
      firstName: "مدير",
      lastName,
      phone: `06${String((phoneSeed + index * 3571 + 1) % 100_000_000).padStart(8, "0")}`,
      roleKey: "warehouse_manager",
    })
  })

  fixtures = { counterparties, counterpartyIds, managers, managerIds }
})

function managerTrigger(page: Page) {
  return page.getByRole("combobox", { name: "المدير المسؤول", exact: true })
}

async function gotoWorkspacePage(page: Page, path: string) {
  const snapshotResponse = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/rpc/financial/metadata" &&
      response.request().method() === "POST" &&
      response.status() === 200,
  )
  await page.goto(path)
  await snapshotResponse
}

async function openManager(page: Page) {
  await gotoWorkspacePage(page, "/warehouses/create")
  await expect(
    page.getByRole("heading", { name: "إضافة مستودع" }),
  ).toBeVisible()

  const trigger = managerTrigger(page)
  await expect(trigger).toBeVisible()
  return trigger
}

async function visiblePopup(page: Page) {
  const listbox = page.getByRole("listbox").last()
  await expect(listbox).toBeVisible()
  // The popup wraps the listbox and its separate create button.
  const popup = listbox.locator("..")
  await expect(popup).toBeVisible()
  return { listbox, popup }
}

async function boxOrThrow(locator: Locator) {
  const box = await locator.boundingBox()
  if (!box) throw new Error("Expected a visible element to have a bounding box")
  return box
}

async function expectFullyInViewport(page: Page, locator: Locator) {
  const box = await boxOrThrow(locator)
  const viewport = page.viewportSize()
  if (!viewport) throw new Error("Expected a browser viewport")

  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.y).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(viewport.width)
  expect(box.y + box.height).toBeLessThanOrEqual(viewport.height)
}

test("warehouse manager opens below its trigger with the selected option fully in-viewport", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 1000 })
  const trigger = await openManager(page)
  await trigger.click()
  const { listbox } = await visiblePopup(page)
  const firstOption = listbox.getByRole("option", {
    name: new RegExp(`^${fixtures.managers[0]} - `),
  })
  await firstOption.click()
  await expect(listbox).toBeHidden()
  await expect(trigger).toHaveValue(new RegExp(`^${fixtures.managers[0]} - `))

  // Reopen with a selected value. Standard bottom-side placement keeps the
  // popup below the trigger; unlike the old trigger-aligned mode, the selected
  // option is not moved onto the trigger's vertical position.
  await trigger.click()
  const reopened = await visiblePopup(page)
  await expectFullyInViewport(page, reopened.popup)
  await expectFullyInViewport(page, reopened.listbox.getByRole("option", {
    name: new RegExp(`^${fixtures.managers[0]} - `),
    exact: true,
  }))

  const triggerBox = await boxOrThrow(trigger)
  const popupBox = await boxOrThrow(reopened.popup)
  const selectedOptionBox = await boxOrThrow(
    reopened.listbox.getByRole("option", {
      name: new RegExp(`^${fixtures.managers[0]} - `),
      exact: true,
    }),
  )

  expect(popupBox.y).toBeGreaterThanOrEqual(triggerBox.y + triggerBox.height - 1)
  expect(selectedOptionBox.y).toBeGreaterThanOrEqual(
    triggerBox.y + triggerBox.height - 1,
  )
})

test("a 900x700 viewport flips the warehouse manager popup without clipping its target", async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 700 })
  const trigger = await openManager(page)
  // Add room above the live manager field to exercise viewport collision.
  // Add scrollable room above the combobox (without changing the trigger or
  // popup geometry) so the browser exercises collision placement at the real
  // viewport edge.
  const scrolled = await trigger.evaluate((element) => {
    const spacer = document.createElement("div")
    spacer.dataset.e2eScrollSpacer = "true"
    spacer.style.height = "1000px"
    // The field sits in a two-column grid; span all columns so the spacer
    // forms its own full-width row ABOVE the combobox instead of sharing
    // the same row.
    spacer.style.gridColumn = "1 / -1"
    const field = element.closest("label")
    field?.parentElement?.insertBefore(spacer, field)
    if (!field) return { applied: false, bottom: 0, scrollTop: 0 }
    // The shell's main area is the scroll container (overflow-auto); pin the
    // scrollTop explicitly instead of relying on scrollIntoView, which can
    // target a different ancestor in the nested shell layout. Scroll so the
    // trigger's bottom edge sits at the container's visible bottom — the
    // popup then has no room below and must flip up.
    const scroller = element.closest("main") as HTMLElement | null
    if (!scroller) return { applied: false, bottom: 0, scrollTop: 0 }
    const rect = element.getBoundingClientRect()
    const absoluteTop = rect.top + scroller.scrollTop
    scroller.scrollTop = absoluteTop + rect.height - scroller.clientHeight
    return {
      applied: true,
      bottom: element.getBoundingClientRect().bottom,
      scrollTop: scroller.scrollTop,
    }
  })
  expect(scrolled.applied).toBe(true)
  expect(scrolled.scrollTop).toBeGreaterThan(0)
  expect(scrolled.bottom).toBeGreaterThan(600)
  const triggerBox = await boxOrThrow(trigger)
  expect(triggerBox.y + triggerBox.height).toBeGreaterThan(600)

  await trigger.click()
  const { listbox, popup } = await visiblePopup(page)
  const target = listbox.getByRole("option", {
    name: new RegExp(`^${fixtures.managers[0]} - `),
    exact: true,
  })
  await expect(target).toBeVisible()
  await expectFullyInViewport(page, popup)
  await expectFullyInViewport(page, target)

  const popupBox = await boxOrThrow(popup)
  expect(popupBox.y + popupBox.height).toBeLessThanOrEqual(700)
  expect(popupBox.y).toBeLessThan(triggerBox.y)
})

test("warehouse manager and native invoice supplier preserve human-readable selections", async ({
  page,
}) => {
  await gotoWorkspacePage(page, "/warehouses/create")
  await expect(page.getByRole("heading", { name: "إضافة مستودع" })).toBeVisible()

  const managerInput = managerTrigger(page)
  await managerInput.click()
  const { listbox } = await visiblePopup(page)
  const target = listbox.getByRole("option", {
    name: new RegExp(`^${fixtures.managers[0]} - `),
  })
  await target.click()
  await expect(listbox).toBeHidden()
  await expect(managerInput).toHaveValue(new RegExp(`^${fixtures.managers[0]} - `))

  // The migrated invoice uses a native select, not a Base UI popup.
  await gotoWorkspacePage(page, "/invoices/create")
  const invoice = page.getByRole("dialog")
  await expect(invoice).toBeVisible()
  await invoice.getByRole("button", { name: "الطرف الخارجي", exact: true }).click()
  const party = invoice.getByRole("combobox", { name: "الطرف الخارجي", exact: true })
  await expect(party).toHaveJSProperty("tagName", "SELECT")
  await party.selectOption(fixtures.counterpartyIds[0])
  await expect(party).toHaveValue(fixtures.counterpartyIds[0])
  await expect(party.locator("option:checked")).toHaveText(fixtures.counterparties[0])
  const supplier = invoice.getByRole("textbox", { name: "اسم المورد", exact: true })
  await expect(supplier).toHaveValue(fixtures.counterparties[0])
  await expect(supplier).toHaveJSProperty("readOnly", true)
  await invoice.getByRole("button", { name: "تسجيل الشراء كدين على الشركة", exact: true }).click()
  await invoice.getByRole("checkbox", { name: "تسجيل الشراء كدين على الشركة" }).check()
  await expect(invoice.getByRole("combobox", { name: "إدخال الدفعة الأولى", exact: true })).toBeVisible()
  await expect(party).toHaveValue(fixtures.counterpartyIds[0])
  await expect(supplier).toHaveValue(fixtures.counterparties[0])
})

test("keyboard search and Enter select the intended manager label", async ({ page }) => {
  const trigger = await openManager(page)
  await trigger.press("ArrowDown")
  const { listbox, popup } = await visiblePopup(page)
  await expect(listbox.getByRole("option")).toHaveCount(fixtures.managers.length + 1)
  await expect(popup.getByRole("button", { name: "+ إضافة موظف", exact: true })).toBeVisible()

  // This control keeps keyboard focus on its input and highlights the result.
  await page.keyboard.insertText("Charlie")
  const managerLabel = new RegExp(`^${fixtures.managers[2]} - `)
  await expect(listbox.getByRole("option")).toHaveCount(1)
  await expect(listbox.getByRole("option", { name: managerLabel })).toBeVisible()
  await expect(trigger).toHaveAttribute("aria-activedescendant", /.+/)
  await trigger.press("Enter")

  await expect(listbox).toBeHidden()
  await expect(trigger).toHaveValue(managerLabel)
  await expect(trigger).not.toHaveValue(fixtures.managerIds[2])
})

test("repeated click selection closes the popup and preserves the option label", async ({
  page,
}) => {
  const trigger = await openManager(page)

  for (let index = 0; index < 12; index += 1) {
    const expectedName = fixtures.managers[index % 2]
    await trigger.click()
    const { listbox } = await visiblePopup(page)
    const managerLabel = new RegExp(`^${expectedName} - `)
    await listbox.getByRole("option", { name: managerLabel }).click()

    await expect(listbox).toBeHidden()
    await expect(trigger).toHaveValue(managerLabel)
    await expect(trigger).not.toHaveValue(fixtures.managerIds[index % 2])
  }
})
