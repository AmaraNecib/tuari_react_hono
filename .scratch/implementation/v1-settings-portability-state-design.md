# Settings database portability state

- Worktree: `D:/worktrees/tuari_react_hono/t3-edfc4b1c-9dd243d2bc745cab`
- Base: `662c6b25e026639a10e54e41ccae70396ab258b1`
- Verification mode: `focused-local / CI-final-enforced`, parent-provided; this lane does not independently verify hosted protection.
- Tier: lightweight UI correctness. The named risk is users treating inert database export/import controls as working backup or restore features.
- Domain terms: database export/import are unavailable settings actions. Daily backup is the supported existing backup path and remains unchanged. These are distinct capabilities.
- Interface and seam: `SettingsSection` renders the system settings page. No interface or seam moves. The controls become disabled and share visible, localized explanation tied by `aria-describedby`.
- Scope: settings section, its mounted regression test, and English/Arabic labels. No backend, contract, schema, backup behavior, or recovery policy changes.
- Proof: mounted settings regression checks both controls are disabled, the unavailable-state explanation is visible, and the existing backup panel remains mounted. Existing backup tests remain unchanged.
- Architecture: no seam moved. No new abstraction is justified for two static unavailable controls.
- Integration correction: the composed i18n gate reported the old export/import descriptions as unused after the controls switched to shared unavailable guidance. Remove both orphan keys from Arabic and English; retain the disabled controls and backup guidance.
- Publication: local-only worker handoff. No push, PR, merge, or hosted acceptance claim.
