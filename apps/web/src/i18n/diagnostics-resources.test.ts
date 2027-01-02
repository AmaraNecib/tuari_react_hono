import { describe, expect, it } from "vitest"
import { createInstance } from "i18next"
import { resources } from "./index"

describe("diagnostics translations", () => {
  it("resolves the agreed-total quantity label from English rather than Arabic fallback", async () => {
    const instance = createInstance()
    await instance.init({ resources, lng: "en", fallbackLng: "ar", supportedLngs: ["en", "ar"] })
    expect(instance.t("exactCommerce.forQuantity")).toBe("for quantity")
  })

  it("resolves English and Arabic diagnostics without raw keys", async () => {
    const instance = createInstance()
    await instance.init({ resources, lng: "en", fallbackLng: "ar", supportedLngs: ["en", "ar"] })
    expect(instance.t("settings.diagnostics.saveBundle")).toBe("Save support bundle")
    expect(instance.t("settings.diagnostics.exportPreview.scope")).toContain("does not show live file contents")
    expect(instance.dir()).toBe("ltr")
    await instance.changeLanguage("ar")
    expect(instance.t("settings.diagnostics.saveBundle")).toBe("حفظ حزمة الدعم")
    expect(instance.t("settings.diagnostics.exportPreview.scope")).toContain("لا يعرض محتوى الملف الفعلي")
    expect(instance.dir()).toBe("rtl")
  })
})
