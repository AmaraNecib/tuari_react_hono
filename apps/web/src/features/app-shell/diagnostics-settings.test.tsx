// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
const bridge = vi.hoisted(() => ({ load: vi.fn(), save: vi.fn(), error: vi.fn() }))
vi.mock("@/lib/toast", () => ({ showErrorToast: bridge.error }))
vi.mock("@/lib/runtime-bridge", () => ({ getRecentDiagnosticEvents: bridge.load, exportSupportBundle: bridge.save }))
vi.mock("react-i18next", async () => {
  const { ar } = await import("@/i18n/resources/ar")
  const t = (key: string) => key.startsWith("settings.diagnostics.values.") || key.startsWith("settings.diagnostics.exportPreview.") ? key.split(".").reduce<unknown>((node, part) => node && typeof node === "object" ? Reflect.get(node, part) : undefined, ar.translation) ?? key : key
  return { useTranslation: () => ({ t, i18n: { language: "ar" } }) }
})
import { DiagnosticsSettings } from "./diagnostics-settings"
afterEach(() => { cleanup(); vi.resetAllMocks() })
describe("Diagnostics settings", () => {
  it("routes load failures through correlated notifications without showing native exception text", async () => {
    bridge.load.mockRejectedValue(new Error("secret payload"))
    render(<DiagnosticsSettings />)
    await screen.findByText("settings.diagnostics.loadError")
    expect(bridge.error).toHaveBeenCalledWith("settings.diagnostics.loadError")
    expect(screen.queryByText("secret payload")).toBeNull()
  })
  it("renders numeric event IDs as shared hex codes isolated for RTL", async () => {
    bridge.load.mockResolvedValue({ events: [{ occurredAt: "2026-01-01T12:00:00Z", level: "error", category: "ui", errorId: 9387041 }], status: { enabled: true, initialized: true, bufferedEventCount: 0, droppedEventCount: 2 } })
    render(<DiagnosticsSettings />)
    const code = await screen.findByText("TUARI-008F3C21")
    expect(code.tagName).toBe("BDI")
    expect(code.getAttribute("dir")).toBe("ltr")
    expect(screen.getByRole("region").getAttribute("dir")).toBe("rtl")
    expect(screen.getByRole("table")).toBeTruthy()
    expect(screen.getAllByRole("columnheader")).toHaveLength(4)
    expect(screen.getByRole("columnheader", { name: "settings.diagnostics.columns.time" })).toBeTruthy()
    expect(screen.getByRole("cell", { name: "خطأ" })).toBeTruthy()
  })
  it("shows the static export scope before the user starts export", async () => {
    bridge.load.mockResolvedValue({ events: [{ occurredAt: "2026-01-01T12:00:00Z", level: "error", category: "ui", errorId: 12, message: "PRIVATE_SENTINEL" }], status: { enabled: true, initialized: true, bufferedEventCount: 1, droppedEventCount: 0 } })
    render(<DiagnosticsSettings />)
    await screen.findByText("TUARI-0000000C")
    expect(screen.getByRole("heading", { name: "محتويات حزمة الدعم" })).toBeTruthy()
    expect(screen.getByRole("group", { name: "محتويات حزمة الدعم" })).toBeTruthy()
    expect(screen.getByRole("list", { name: "الحقول المضمّنة" })).toBeTruthy()
    expect(screen.getByRole("list", { name: "غير مضمّن" })).toBeTruthy()
    expect(screen.getByText("بيانات الحدث: إصدار المخطط والوقت والخطورة والمصدر والفئة والعدد ورمز خطأ رقمي اختياري.")).toBeTruthy()
    expect(screen.getByText("البيان: إصدار المخطط والمنتج وإصدار التطبيق ونظام التشغيل والبناء وأوقات الإنشاء والأحداث وعدد الأحداث ومقاطع السجل ونوع الإسقاط واكتماله.")).toBeTruthy()
    expect(screen.getByText("كلمات المرور ومفاتيح التشفير أو الوصول.")).toBeTruthy()
    expect(screen.getByText("محتوى قاعدة البيانات والسجلات المالية.")).toBeTruthy()
    expect(screen.queryByText("PRIVATE_SENTINEL")).toBeNull()
    expect(bridge.save).not.toHaveBeenCalled()
  })
  it("shows an empty state and handles save cancellation without a success claim", async () => {
    bridge.load.mockResolvedValue({ events: [], status: { enabled: false, initialized: false, bufferedEventCount: 0, droppedEventCount: 0 } })
    bridge.save.mockResolvedValue({ status: "cancelled" })
    render(<DiagnosticsSettings />)
    await screen.findByText("settings.diagnostics.empty")
    fireEvent.click(screen.getByRole("button"))
    await waitFor(() => expect(bridge.save).toHaveBeenCalledOnce())
    expect(screen.queryByText("settings.diagnostics.saved")).toBeNull()
  })
  it("keeps the existing safe failure behavior", async () => {
    bridge.load.mockResolvedValue({ events: [], status: { enabled: false, initialized: false, bufferedEventCount: 0, droppedEventCount: 0 } })
    bridge.save.mockRejectedValue(new Error("PRIVATE_SENTINEL"))
    render(<DiagnosticsSettings />)
    await screen.findByText("settings.diagnostics.empty")
    fireEvent.click(screen.getByRole("button", { name: "settings.diagnostics.saveBundle" }))
    await screen.findByText("settings.diagnostics.saveError")
    expect(bridge.error).toHaveBeenCalledWith("settings.diagnostics.saveError")
    expect(screen.queryByText("PRIVATE_SENTINEL")).toBeNull()
  })
})
