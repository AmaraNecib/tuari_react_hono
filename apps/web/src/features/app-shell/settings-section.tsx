import { extractAuthErrorMessage } from "@/lib/auth-api"
import { useCallback, useEffect, useState, type FormEvent } from "react"
import { useTranslation } from "react-i18next"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { PasswordInput } from "@/components/ui/password-input"
import { Field } from "@/components/ui/field"
import { MoneyFormatSetting } from "@/features/preferences/money-format-setting"
import { DateFormatSetting } from "@/features/preferences/date-format-setting"
import { SurfaceHeader } from "@/features/shared/page-primitives"
import { useUrlTab } from "@/hooks/use-url-state"
import { AppDate } from "@/components/app-date"

import { RecordPageFrame } from "@/features/shared/record-page-frame"
import { BackupSettings } from "./backup-settings"
import { DiagnosticsSettings } from "./diagnostics-settings"
import { RecoveryKeySettings } from "./recovery-key-settings"
import { UpdateSection } from "@/features/update/update-section"
import { useQueryClient } from "@tanstack/react-query"
import { LicenseSettings } from "@/features/license/license-settings"
import { licenseQueryKey } from "@/features/license/license-hooks"
import { ActivationPage } from "@/features/license/activation-page"
import { useLicenseActivation } from "@/features/license/use-license-activation"
import { useLicenseStatus } from "@/features/license/use-license-status"
import {
  getCurrentVersion,
  pickUpdateFile,
  applyUpdate,
  type UpdateApplyResult,
} from "./update-commands"
import { isDesktopRuntime } from "@/lib/desktop-auth-session"
import { useUpdateCheck } from "./use-update-check"

type SettingsSectionProps = {
  accountCurrentPasswordLabel: string
  accountCurrentPasswordPlaceholder: string
  accountDescription: string
  accountNameLabel: string
  accountNamePlaceholder: string
  accountNewPasswordLabel: string
  accountNewPasswordPlaceholder: string
  accountPhoneLabel: string
  accountPhoneHint: string
  accountPhonePlaceholder: string
  accountSaveLabel: string
  accountSavingLabel: string
  accountTitle: string
  currentName: string
  currentPhone: string
  isResetPending: boolean
  isSavingAccount: boolean
  resetDescription: string
  resetLabel: string
  themeDescription: string
  themeLabel: string
  themeValueLabel: string
  title: string
  passwordHideLabel: string
  passwordShowLabel: string
  settingsCheckForUpdates: string
  settingsChecking: string
  settingsUpToDate: string
  settingsUpdateAvailable: string
  settingsUpdateError: string
  settingsApplyError: string
  settingsLastChecked: string
  settingsUpdateCached: string
  settingsAboutTitle: string
  settingsAboutVersion: string
  settingsAboutInstallFromFile: string
  settingsAboutInstallFromFileDescription: string
  settingsUpdateVerifying: string
  settingsUpdateSuccess: string
  settingsAboutTab: string
  onSaveAccount: (input: {
    currentPassword?: string
    name?: string
    newPassword?: string
    phone?: string
  }) => Promise<void>
  onReset: () => void
  onToggleTheme: () => void
  onUpdateApplied?: () => void
}

/** Settings section with account, theme, and security. */
/**
 * @description Component
 */
export function SettingsSection({
  accountCurrentPasswordLabel,
  accountCurrentPasswordPlaceholder,
  accountDescription,
  accountNameLabel,
  accountNamePlaceholder,
  accountNewPasswordLabel,
  accountNewPasswordPlaceholder,
  accountPhoneLabel,
  accountPhoneHint,
  accountPhonePlaceholder,
  accountSaveLabel,
  accountSavingLabel,
  accountTitle,
  currentName,
  currentPhone,
  isResetPending,
  isSavingAccount,
  resetDescription,
  resetLabel,
  themeDescription,
  themeLabel,
  themeValueLabel,
  title,
  passwordHideLabel,
  passwordShowLabel,
  settingsCheckForUpdates,
  settingsChecking,
  settingsUpToDate,
  settingsUpdateAvailable,
  settingsUpdateError,
  settingsApplyError,
  settingsLastChecked,
  settingsUpdateCached,
  settingsAboutTitle,
  settingsAboutVersion,
  settingsAboutInstallFromFile,
  settingsAboutInstallFromFileDescription,
  settingsUpdateVerifying,
  settingsUpdateSuccess,
  settingsAboutTab,
  onSaveAccount,
  onReset,
  onToggleTheme,
  onUpdateApplied,
}: SettingsSectionProps) {
  const { t } = useTranslation()
  const { state: checkUpdateState, checkUpdate } = useUpdateCheck()

  function formatCheckedAt(checkedAt: string) {
    try {
      const date = new Date(checkedAt)
      if (isNaN(date.getTime())) return "-"
      return <AppDate value={date} includeTime />
    } catch {
      return "-"
    }
  }
  const [name, setName] = useState(currentName)
  const [phone, setPhone] = useState(currentPhone)
  const [currentPassword, setCurrentPassword] = useState("")
  const [newPassword, setNewPassword] = useState("")
  const [fieldErrors, setFieldErrors] = useState<{
    currentPassword?: string
    name?: string
    newPassword?: string
    phone?: string
  }>({})

  const [appVersion, setAppVersion] = useState<string | null>(null)
  const [updateState, setUpdateState] = useState<{
    status: "idle" | "verifying" | "success" | "error"
    message: string
  }>({ status: "idle", message: "" })

  useEffect(() => {
    setName(currentName)
    setPhone(currentPhone)
  }, [currentName, currentPhone])

  useEffect(() => {
    void getCurrentVersion().then(setAppVersion)
  }, [])

  const handleInstallFromFile = useCallback(async () => {
    setUpdateState({ status: "idle", message: "" })

    const filePath = await pickUpdateFile()
    if (!filePath) {
      return
    }

    setUpdateState({ status: "verifying", message: "" })

    try {
      const result: UpdateApplyResult = await applyUpdate(filePath)
      setUpdateState({
        status: result.success ? "success" : "error",
        message: result.message,
      })
    } catch {
      setUpdateState({
        status: "error",
        message: settingsApplyError,
      })
    }
  }, [settingsApplyError])

  async function handleSave(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault()

    const nextErrors: typeof fieldErrors = {}
    const trimmedName = name.trim()
    const trimmedPhone = phone.trim()
    const trimmedNewPassword = newPassword.trim()
    const hasNameChanged = trimmedName !== currentName.trim()
    const hasPhoneChanged = trimmedPhone !== currentPhone.trim()
    // The current password is verified against the stored hash EXACTLY as
    // typed — it must NOT be trimmed (a pre-#230 legacy hash can be
    // all-invisible; #321). Only the new password is normalized below.
    const hasPasswordChange = currentPassword.length > 0 || trimmedNewPassword.length > 0

    if (!hasNameChanged && !hasPhoneChanged && !hasPasswordChange) {
      nextErrors.name = t("toasts.accountNoChanges")
    }

    if (trimmedPhone.length > 0 && !/^0(5|6|7)\d{8}$/.test(trimmedPhone)) {
      nextErrors.phone = t("toasts.accountPhoneInvalid")
    }

    if (hasPasswordChange || hasPhoneChanged) {
      if (currentPassword.length === 0) {
        nextErrors.currentPassword = t("toasts.accountPasswordCurrentRequiredForSensitiveChanges")
      }
    }

    if (hasPasswordChange) {
      if (trimmedNewPassword.length === 0) {
        nextErrors.newPassword = t("toasts.accountPasswordNewRequired")
      } else if (trimmedNewPassword.length < 8 || trimmedNewPassword.length > 128) {
        nextErrors.newPassword = t("toasts.accountPasswordTooShort")
      }
    }

    setFieldErrors(nextErrors)
    if (Object.keys(nextErrors).length > 0) {
      return
    }

    try {
      await onSaveAccount({
        currentPassword: currentPassword.length > 0 ? currentPassword : undefined,
        name: hasNameChanged ? trimmedName : undefined,
        newPassword: trimmedNewPassword || undefined,
        phone: hasPhoneChanged ? trimmedPhone : undefined,
      })
      setCurrentPassword("")
      setNewPassword("")
      setFieldErrors({})
    } catch (error) {
      const message = extractAuthErrorMessage(error, t("toasts.actionError"))
      if (message.includes(t("auth.errors.invalidPassword")) || message.toLowerCase().includes("invalid password")) {
        setFieldErrors({ currentPassword: t("toasts.accountPasswordCurrentInvalid") })
        return
      }

      if (message.includes("رقم الهاتف")) {
        setFieldErrors({ phone: message })
        return
      }

      if (message.includes("كلمة المرور الجديدة")) {
        setFieldErrors({ newPassword: message })
        return
      }

      setFieldErrors({ name: message })
    }
  }

  const queryClient = useQueryClient()
  const licenseActivation = useLicenseActivation()
  const licenseStatus = useLicenseStatus()

  const [activeTab, setActiveTab] = useUrlTab(
    ['account', 'appearance', 'licensing', 'system', 'diagnostics', 'security', 'about'] as const,
    'account'
  )

  return (
    <RecordPageFrame title={title}>
      {/* Tabs */}
      <div className="flex gap-1 border-b border-line mb-6">
        <button
          type="button"
          className={`px-4 py-2 text-sm font-medium border-b-2 transition-colors ${activeTab === 'account' ? 'border-primary text-primary' : 'border-transparent text-muted-foreground hover:text-foreground'}`}
          onClick={() => setActiveTab('account')}
        >
          {t('settings.tabs.account')}
        </button>
        <button
          type="button"
          className={`px-4 py-2 text-sm font-medium border-b-2 transition-colors ${activeTab === 'appearance' ? 'border-primary text-primary' : 'border-transparent text-muted-foreground hover:text-foreground'}`}
          onClick={() => setActiveTab('appearance')}
        >
          {t('settings.tabs.appearance')}
        </button>
        <button
          type="button"
          className={`px-4 py-2 text-sm font-medium border-b-2 transition-colors ${activeTab === 'licensing' ? 'border-primary text-primary' : 'border-transparent text-muted-foreground hover:text-foreground'}`}
          onClick={() => {
            setActiveTab('licensing')
            licenseActivation.reset()
          }}
        >
          {t('settings.tabs.licensing')}
        </button>
        <button
          type="button"
          className={`px-4 py-2 text-sm font-medium border-b-2 transition-colors ${activeTab === 'system' ? 'border-primary text-primary' : 'border-transparent text-muted-foreground hover:text-foreground'}`}
          onClick={() => setActiveTab('system')}
        >
          {t('settings.tabs.system')}
        </button>
        <button
          type="button"
          className={`px-4 py-2 text-sm font-medium border-b-2 transition-colors ${activeTab === 'diagnostics' ? 'border-primary text-primary' : 'border-transparent text-muted-foreground hover:text-foreground'}`}
          onClick={() => setActiveTab('diagnostics')}
        >
          {t('settings.tabs.diagnostics')}
        </button>
        <button
          type="button"
          className={`px-4 py-2 text-sm font-medium border-b-2 transition-colors ${activeTab === 'security' ? 'border-primary text-primary' : 'border-transparent text-muted-foreground hover:text-foreground'}`}
          onClick={() => setActiveTab('security')}
        >
          {t('settings.tabs.security')}
        </button>
        <button
          type="button"
          className={`px-4 py-2 text-sm font-medium border-b-2 transition-colors ${activeTab === 'about' ? 'border-primary text-primary' : 'border-transparent text-muted-foreground hover:text-foreground'}`}
          onClick={() => setActiveTab('about')}
        >
          {settingsAboutTab}
        </button>
      </div>

      {/* Account Tab */}
      {activeTab === 'account' && (
        <div className="p-5 border border-line rounded-xl">
          <form className="space-y-5" onSubmit={(event) => void handleSave(event)}>
            <SurfaceHeader description={accountDescription} title={accountTitle} />
            <div className="grid gap-4 md:grid-cols-2">
              <Field label={accountNameLabel} error={fieldErrors.name}>
                <Input placeholder={accountNamePlaceholder} value={name} onChange={(event) => setName(event.target.value)} />
              </Field>
              <Field label={accountPhoneLabel} error={fieldErrors.phone} hint={accountPhoneHint}>
                <Input
                  dir="ltr"
                  inputMode="tel"
                  placeholder={accountPhonePlaceholder}
                  value={phone}
                  onChange={(event) => setPhone(event.target.value)}
                />
              </Field>
              <Field label={accountCurrentPasswordLabel} error={fieldErrors.currentPassword}>
                <PasswordInput
                  hideLabel={passwordHideLabel}
                  placeholder={accountCurrentPasswordPlaceholder}
                  showLabel={passwordShowLabel}
                  value={currentPassword}
                  onChange={(event) => setCurrentPassword(event.target.value)}
                />
              </Field>
              <Field label={accountNewPasswordLabel} error={fieldErrors.newPassword}>
                <PasswordInput
                  hideLabel={passwordHideLabel}
                  placeholder={accountNewPasswordPlaceholder}
                  showLabel={passwordShowLabel}
                  value={newPassword}
                  onChange={(event) => setNewPassword(event.target.value)}
                />
              </Field>
            </div>
            <div className="flex justify-start" dir="rtl">
              <Button disabled={isSavingAccount} type="submit">
                {isSavingAccount ? accountSavingLabel : accountSaveLabel}
              </Button>
            </div>
          </form>
        </div>
      )}

      {/* Appearance Tab */}
      {activeTab === 'appearance' && (
        <div className="p-5 border border-line rounded-xl">
          <div className="flex items-start justify-between gap-4" dir="rtl">
            <div className="text-start">
              <h3 className="text-lg font-semibold text-foreground">{themeLabel}</h3>
              <p className="mt-2 text-sm leading-6 text-muted-foreground">{themeDescription}</p>
            </div>
            <Button type="button" variant="outline" onClick={onToggleTheme}>
              {themeValueLabel}
            </Button>
          </div>
          <MoneyFormatSetting />
          <DateFormatSetting />
        </div>
      )}

      {/* Licensing Tab — status display (M5.2) + activation form (M5.1) */}
      {activeTab === 'licensing' && (
        <div className="space-y-6">
          <LicenseSettings />
          {/* Activation Form — show when no active license, expired, or just activated */}
          {!licenseStatus.loading && (!licenseStatus.status?.hasLicense || licenseStatus.status?.isExpired || licenseActivation.result != null) && (
            <ActivationPage
              activateLabel={t('license.activate')}
              activatingLabel={t('license.activating')}
              description={t('license.description')}
              errorMessage={licenseActivation.error}
              keyLabel={t('license.keyLabel')}
              keyPlaceholder={t('license.keyPlaceholder')}
              successMessage={licenseActivation.result?.message ?? null}
              title={t('license.title')}
              onActivate={async (key) => {
                await licenseActivation.activateLicense(key)
                await licenseStatus.refresh()
                await queryClient.invalidateQueries({ queryKey: licenseQueryKey })
              }}
            />
          )}
        </div>
      )}

      {/* System Tab */}
      {activeTab === 'system' && (
        <div className="space-y-4">
          <BackupSettings />
          {/* Check for Updates — only in desktop runtime */}
          {isDesktopRuntime() ? (
            <div className="p-5 border border-line rounded-xl">
              <div className="flex items-start justify-between gap-4" dir="rtl">
                <div className="text-start">
                  <h3 className="text-lg font-semibold text-foreground">{settingsCheckForUpdates}</h3>
                  <p className="mt-2 text-sm leading-6 text-muted-foreground">
                    {checkUpdateState.status === 'checking' && settingsChecking}
                    {(checkUpdateState.status === 'up-to-date' || checkUpdateState.status === 'update-available') && (
                      <>
                        {checkUpdateState.status === 'up-to-date' && settingsUpToDate}
                        {checkUpdateState.status === 'update-available' && (
                          <>{settingsUpdateAvailable} {checkUpdateState.latestVersion}</>
                        )}
                        {checkUpdateState.offline && (
                          <span className="text-xs text-muted-foreground block mt-1">
                            {settingsUpdateCached}
                          </span>
                        )}
                        <br />
                        <span className="text-xs text-muted-foreground">
                          {settingsLastChecked}: {formatCheckedAt(checkUpdateState.checkedAt)}
                        </span>
                      </>
                    )}
                    {checkUpdateState.status === 'error' && (checkUpdateState.message || settingsUpdateError)}
                    {checkUpdateState.status === 'idle' && null}
                  </p>
                </div>
                <Button
                  disabled={checkUpdateState.status === 'checking'}
                  type="button"
                  variant="outline"
                  onClick={() => void checkUpdate()}
                >
                  {checkUpdateState.status === 'checking' ? (
                    <span className="flex items-center gap-2">
                      <svg
                        className="animate-spin h-4 w-4"
                        xmlns="http://www.w3.org/2000/svg"
                        fill="none"
                        viewBox="0 0 24 24"
                      >
                        <circle
                          className="opacity-25"
                          cx="12"
                          cy="12"
                          r="10"
                          stroke="currentColor"
                          strokeWidth="4"
                        />
                        <path
                          className="opacity-75"
                          fill="currentColor"
                          d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"
                        />
                      </svg>
                      {settingsChecking}
                    </span>
                  ) : (
                    settingsCheckForUpdates
                  )}
                </Button>
              </div>
            </div>
          ) : (
            <div className="p-5 border border-line rounded-xl">
              <div className="text-start" dir="rtl">
                <p className="text-sm text-muted-foreground">
                  {t('settings.about.onlyAvailableInDesktop')}
                </p>
              </div>
            </div>
          )}
          <div className="p-5 border border-line rounded-xl">
            <div className="flex items-start justify-between gap-4" dir="rtl">
              <div className="text-start">
                <h3 className="text-lg font-semibold text-foreground">{resetLabel}</h3>
                <p className="mt-2 text-sm leading-6 text-muted-foreground">{resetDescription}</p>
              </div>
              <Button disabled={isResetPending} type="button" variant="outline" onClick={onReset}>
                {resetLabel}
              </Button>
            </div>
          </div>
          <p id="database-portability-unavailable" className="text-sm leading-6 text-muted-foreground">
            <span className="block">{t('settings.database.portabilityUnavailable')}</span>
            <span className="block">{t('settings.database.backupGuidance')}</span>
          </p>
          <div className="p-5 border border-line rounded-xl">
            <div className="text-start">
              <h3 className="text-lg font-semibold text-foreground">{t('settings.database.export')}</h3>
              <Button
                type="button"
                variant="outline"
                className="mt-4"
                disabled
                aria-describedby="database-portability-unavailable"
              >
                {t('settings.database.exportButton')}
              </Button>
            </div>
          </div>
          <div className="p-5 border border-line rounded-xl">
            <div className="text-start">
              <h3 className="text-lg font-semibold text-foreground">{t('settings.database.import')}</h3>
              <Button
                type="button"
                variant="outline"
                className="mt-4"
                disabled
                aria-describedby="database-portability-unavailable"
              >
                {t('settings.database.importButton')}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Security Tab — recovery keys + DB encryption key */}
      {activeTab === 'diagnostics' && (
        isDesktopRuntime() ? <DiagnosticsSettings /> : (
          <div className="p-5 border border-line rounded-xl">
            <p className="text-sm text-muted-foreground">
              {t('settings.about.onlyAvailableInDesktop')}
            </p>
          </div>
        )
      )}

      {activeTab === 'security' && <RecoveryKeySettings />}

      {/* About Tab */}
      {activeTab === 'about' && (
        <div className="space-y-4">
          <div className="p-5 border border-line rounded-xl">
            <div className="text-start">
              <SurfaceHeader
                description={settingsAboutVersion}
                title={settingsAboutTitle}
              />
              <p className="text-sm font-mono text-foreground mt-2">
                {appVersion ?? "-"}
              </p>
            </div>
          </div>

          {/* Online update check and download */}
          <div className="p-5 border border-line rounded-xl">
            <div className="text-start">
              <UpdateSection onUpdateApplied={onUpdateApplied} />
            </div>
          </div>

          {isDesktopRuntime() ? (
            <div className="p-5 border border-line rounded-xl">
              <div className="text-start" dir="rtl">
                <h3 className="text-lg font-semibold text-foreground">
                  {settingsAboutInstallFromFile}
                </h3>
                <p className="mt-2 text-sm leading-6 text-muted-foreground">
                  {settingsAboutInstallFromFileDescription}
                </p>

                {updateState.status === "verifying" && (
                  <div className="mt-4 flex items-center gap-2 text-muted-foreground">
                    <svg
                      className="h-4 w-4 animate-spin"
                      xmlns="http://www.w3.org/2000/svg"
                      fill="none"
                      viewBox="0 0 24 24"
                    >
                      <circle
                        className="opacity-25"
                        cx="12"
                        cy="12"
                        r="10"
                        stroke="currentColor"
                        strokeWidth="4"
                      />
                      <path
                        className="opacity-75"
                        fill="currentColor"
                        d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
                      />
                    </svg>
                    <span className="text-sm">{settingsUpdateVerifying}</span>
                  </div>
                )}

                {updateState.status === "success" && (
                  <div className="mt-4 rounded-md bg-good-soft p-3 text-sm text-good">
                    {updateState.message || settingsUpdateSuccess}
                  </div>
                )}

                {updateState.status === "error" && (
                  <div className="mt-4 rounded-md bg-bad-soft p-3 text-sm text-bad">
                    {updateState.message || settingsUpdateError}
                  </div>
                )}

                <Button
                  type="button"
                  variant="outline"
                  className="mt-4"
                  disabled={updateState.status === "verifying"}
                  onClick={() => void handleInstallFromFile()}
                >
                  {settingsAboutInstallFromFile}
                </Button>
              </div>
            </div>
          ) : (
            <div className="p-5 border border-line rounded-xl">
              <div className="text-start" dir="rtl">
                <p className="text-sm text-muted-foreground">
                  {t('settings.about.onlyAvailableInDesktop')}
                </p>
              </div>
            </div>
          )}
        </div>
      )}
    </RecordPageFrame>
  )
}
