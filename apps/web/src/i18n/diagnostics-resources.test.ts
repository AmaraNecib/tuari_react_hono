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
    expect([
      "settings.diagnostics.exportPreview.eventFields",
      "settings.diagnostics.exportPreview.categories",
      "settings.diagnostics.exportPreview.runtimeMetadata",
      "settings.diagnostics.exportPreview.configFlags",
      "settings.diagnostics.exportPreview.secrets",
      "settings.diagnostics.exportPreview.businessData",
      "settings.diagnostics.exportPreview.rawPaths",
      "settings.diagnostics.exportPreview.rawMessages",
    ].map((key) => instance.t(key))).toEqual([
      "Event metadata: schema version, time, severity, source, category, count, and an optional numeric error code.",
      "Event categories: user interface, crash, error, and application lifecycle.",
      "Manifest: schema version, product and app version, operating system, build, creation and event times, event and log-chunk counts, projection type, and completeness.",
      "Config flags: local logging enabled and telemetry disabled.",
      "Passwords and encryption or access keys.",
      "Database contents and financial records.",
      "Raw filesystem paths.",
      "Raw log messages and error text.",
    ])
    expect(instance.dir()).toBe("ltr")
    await instance.changeLanguage("ar")
    expect(instance.t("settings.diagnostics.saveBundle")).toBe("حفظ حزمة الدعم")
    expect(instance.t("settings.diagnostics.exportPreview.scope")).toContain("لا يعرض محتوى الملف الفعلي")
    expect([
      "settings.diagnostics.exportPreview.eventFields",
      "settings.diagnostics.exportPreview.categories",
      "settings.diagnostics.exportPreview.runtimeMetadata",
      "settings.diagnostics.exportPreview.configFlags",
      "settings.diagnostics.exportPreview.secrets",
      "settings.diagnostics.exportPreview.businessData",
      "settings.diagnostics.exportPreview.rawPaths",
      "settings.diagnostics.exportPreview.rawMessages",
    ].map((key) => instance.t(key))).toEqual([
      "بيانات الحدث: إصدار المخطط والوقت والخطورة والمصدر والفئة والعدد ورمز خطأ رقمي اختياري.",
      "فئات الأحداث: واجهة المستخدم والتعطل والخطأ ودورة تشغيل التطبيق.",
      "البيان: إصدار المخطط والمنتج وإصدار التطبيق ونظام التشغيل والبناء وأوقات الإنشاء والأحداث وعدد الأحداث ومقاطع السجل ونوع الإسقاط واكتماله.",
      "إعدادات: التسجيل المحلي مفعّل والقياس عن بُعد معطّل.",
      "كلمات المرور ومفاتيح التشفير أو الوصول.",
      "محتوى قاعدة البيانات والسجلات المالية.",
      "مسارات الملفات الخام.",
      "رسائل السجل ونصوص الأخطاء الخام.",
    ])
    expect(instance.dir()).toBe("rtl")
  })
})
