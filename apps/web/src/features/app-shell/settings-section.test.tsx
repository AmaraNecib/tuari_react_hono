// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { dayIn, pinUtcTimeZone } from "@/test-utils/algeria-day"
import { ar } from "@/i18n/resources/ar"

// The update-check stamp renders only on the desktop "system" tab, so the
// runtime and the update hook are mocked; the settings tabs live behind `?tab=`.
// `t` resolves against the real Arabic resource (wisdom: testing.md), so keys
// the component resolves itself cannot render as raw keys; the last-checked
// label asserted below is also read from that resource.
vi.mock("react-i18next", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-i18next")>()
  return {
    ...actual,
    useTranslation: () => ({
    t: (key: string, fallbackOrOptions?: unknown, maybeOptions?: Record<string, unknown>) => {
      const options =
        typeof fallbackOrOptions === "object"
          ? (fallbackOrOptions as Record<string, unknown>)
          : maybeOptions
      const fallback = typeof fallbackOrOptions === "string" ? fallbackOrOptions : undefined
      let node: unknown = ar.translation
      for (const part of key.split(".")) {
        if (node === null || typeof node !== "object" || !(part in node)) {
          node = undefined
          break
        }
        node = (node as Record<string, unknown>)[part]
      }
      let result = typeof node === "string" ? node : (fallback ?? key)
      if (options) {
        for (const [k, v] of Object.entries(options)) {
          result = result.replace(new RegExp(`\\{\\{${k}\\}\\}`, "g"), String(v))
        }
      }
      return result
    },
    }),
  }
})

vi.mock("./use-update-check", () => ({
  useUpdateCheck: () => ({
    state: runtime.updateState,
    checkUpdate: vi.fn(),
  }),
}))

const runtime = vi.hoisted(() => ({ desktop: true, diagnosticsMounted: vi.fn(), updateState: { status: "up-to-date", checkedAt: "2026-09-30T23:00:00.000Z", message: "" } }))
vi.mock("@/lib/desktop-auth-session", () => ({ isDesktopRuntime: () => runtime.desktop }))
vi.mock("./diagnostics-settings", () => ({ DiagnosticsSettings: () => {
  runtime.diagnosticsMounted()
  return <div>Native diagnostics panel</div>
} }))
vi.mock("./backup-settings", () => ({ BackupSettings: () => <div>Backup settings panel</div> }))
vi.mock("./recovery-key-settings", () => ({ RecoveryKeySettings: () => <div /> }))
vi.mock("./update-commands", () => ({
  getCurrentVersion: vi.fn(async () => "0.0.0"),
  pickUpdateFile: vi.fn(async () => null),
  applyUpdate: vi.fn(async () => ({ ok: true })),
}))
vi.mock("@/features/update/update-section", () => ({ UpdateSection: () => <div /> }))
vi.mock("@/features/license/license-settings", () => ({ LicenseSettings: () => <div /> }))
vi.mock("@/features/license/activation-page", () => ({ ActivationPage: () => <div /> }))
vi.mock("@/features/license/license-hooks", () => ({ licenseQueryKey: ["license"] }))
vi.mock("@/features/license/use-license-activation", () => ({
  useLicenseActivation: () => ({ reset: vi.fn(), activateLicense: vi.fn(), result: null }),
}))
vi.mock("@/features/license/use-license-status", () => ({
  useLicenseStatus: () => ({ refresh: vi.fn() }),
}))

import { SettingsSection } from "./settings-section"

const LAST_CHECKED_LABEL = ar.translation.shell.settingsLastChecked

const PROPS = {
  accountCurrentPasswordLabel: "كلمة المرور الحالية",
  accountCurrentPasswordPlaceholder: "كلمة المرور الحالية",
  accountDescription: "وصف الحساب",
  accountNameLabel: "الاسم",
  accountNamePlaceholder: "الاسم",
  accountNewPasswordLabel: "كلمة المرور الجديدة",
  accountNewPasswordPlaceholder: "كلمة المرور الجديدة",
  accountPhoneLabel: "الهاتف",
  accountPhoneHint: "تلميح",
  accountPhonePlaceholder: "الهاتف",
  accountSaveLabel: "حفظ",
  accountSavingLabel: "جارٍ الحفظ",
  accountTitle: "الحساب",
  currentName: "مدير",
  currentPhone: "0555000000",
  isResetPending: false,
  isSavingAccount: false,
  resetDescription: "وصف",
  resetLabel: "تصفير",
  themeDescription: "وصف",
  themeLabel: "المظهر",
  themeValueLabel: "فاتح",
  title: "الإعدادات",
  passwordHideLabel: "إخفاء",
  passwordShowLabel: "إظهار",
  settingsCheckForUpdates: "التحقق من التحديثات",
  settingsChecking: "جارٍ التحقق",
  settingsUpToDate: "أحدث إصدار",
  settingsUpdateAvailable: "يتوفر تحديث",
  settingsUpdateError: "خطأ",
  settingsApplyError: "خطأ",
  settingsLastChecked: LAST_CHECKED_LABEL,
  settingsUpdateCached: "نسخة مخزنة",
  settingsAboutTitle: "حول",
  settingsAboutVersion: "الإصدار",
  settingsAboutInstallFromFile: "تثبيت من ملف",
  settingsAboutInstallFromFileDescription: "وصف",
  settingsUpdateVerifying: "جارٍ التحقق",
  settingsUpdateSuccess: "تم",
  settingsAboutTab: "حول",
  onSaveAccount: vi.fn(),
  onReset: vi.fn(),
  onToggleTheme: vi.fn(),
}

function renderSettings() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <SettingsSection {...PROPS} />
    </QueryClientProvider>,
  )
}

describe("SettingsSection stored instant timezone (#473)", () => {
  let restoreTimeZone: () => void

  beforeEach(() => {
    runtime.updateState = { status: "up-to-date", checkedAt: "2026-09-30T23:00:00.000Z", message: "" }
    runtime.desktop = true
    runtime.diagnosticsMounted.mockClear()
    window.history.replaceState({}, "", "/?tab=system")
    restoreTimeZone = pinUtcTimeZone()
  })

  afterEach(() => {
    cleanup()
    restoreTimeZone()
  })

  it("marks database portability as unavailable and keeps supported backup settings visible", () => {
    renderSettings()

    const exportButton = screen.getByText(ar.translation.settings.database.exportButton).closest("button")
    const importButton = screen.getByText(ar.translation.settings.database.importButton).closest("button")

    expect(exportButton).not.toBeNull()
    expect(importButton).not.toBeNull()

    expect(exportButton?.hasAttribute("disabled")).toBe(true)
    expect(importButton?.hasAttribute("disabled")).toBe(true)
    expect(exportButton?.getAttribute("aria-describedby")).toBe("database-portability-unavailable")
    expect(importButton?.getAttribute("aria-describedby")).toBe("database-portability-unavailable")
    expect(screen.getByText(ar.translation.settings.database.portabilityUnavailable)).toBeTruthy()
    expect(screen.getByText(ar.translation.settings.database.backupGuidance)).toBeTruthy()
    expect(screen.getByText("Backup settings panel")).toBeTruthy()
  })

  it("displays the update-check owner message including its support code", () => {
    runtime.updateState = { status: "error", checkedAt: "", message: "تعذر التحقق. TUARI-1234ABCD" }
    renderSettings()
    expect(screen.getByText("تعذر التحقق. TUARI-1234ABCD")).toBeTruthy()
  })

  it("routes the known profile conflict to the phone field", async () => {
    window.history.replaceState({}, "", "/?tab=account")
    PROPS.onSaveAccount.mockRejectedValueOnce(new Error("رقم الهاتف مستخدم بالفعل."))
    renderSettings()
    fireEvent.change(screen.getByPlaceholderText("الهاتف"), { target: { value: "0666666666" } })
    fireEvent.change(screen.getByPlaceholderText("كلمة المرور الحالية"), { target: { value: "password123" } })
    fireEvent.change(screen.getByPlaceholderText("كلمة المرور الجديدة"), { target: { value: "newpassword123" } })
    fireEvent.click(screen.getByRole("button", { name: "حفظ" }))
    await waitFor(() => expect(screen.getByText("رقم الهاتف مستخدم بالفعل.")).toBeTruthy())
    expect(screen.getByPlaceholderText("الهاتف").closest("label")?.textContent).toContain("رقم الهاتف مستخدم بالفعل.")
    expect(screen.getByPlaceholderText("الاسم").closest("label")?.textContent).not.toContain("رقم الهاتف مستخدم بالفعل.")
  })

  it("does not mount native diagnostics in the browser", () => {
    runtime.desktop = false
    window.history.replaceState({}, "", "/?tab=diagnostics")
    renderSettings()
    expect(screen.getByText(ar.translation.settings.about.onlyAvailableInDesktop)).toBeTruthy()
    expect(runtime.diagnosticsMounted).not.toHaveBeenCalled()
    expect(screen.queryByText("Native diagnostics panel")).toBeNull()
  })

  it("mounts native diagnostics on desktop", () => {
    window.history.replaceState({}, "", "/?tab=diagnostics")
    renderSettings()
    expect(screen.getByText("Native diagnostics panel")).toBeTruthy()
    expect(runtime.diagnosticsMounted).toHaveBeenCalled()
  })

  it("runs under UTC so the assertions are not vacuous", () => {
    expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe("UTC")
  })

  it("renders the update-check timestamp in Africa/Algiers, not the ambient UTC zone", () => {
    const algeriaStamp = dayIn("Africa/Algiers", { dateStyle: "medium", timeStyle: "short" })
    const utcStamp = dayIn("UTC", { dateStyle: "medium", timeStyle: "short" })

    renderSettings()

    expect(screen.getByText((_, element) => element?.textContent === `${LAST_CHECKED_LABEL}: ${algeriaStamp}`)).toBeTruthy()
    expect(screen.queryByText((_, element) => element?.textContent === `${LAST_CHECKED_LABEL}: ${utcStamp}`)).toBeNull()
  })
})
