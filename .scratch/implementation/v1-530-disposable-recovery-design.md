# #530 disposable keyed recovery proof

## Goal

Prove that a DZD invoice, its exact payment allocation, and the linked debt entries retain their exact values through a keyed database write, close/reopen, the existing backup service, and standalone restore. Use only a fresh temporary workspace and a disposable key.

## Scope and risk

This is a focused integration proof for money persistence and recovery. It changes no production code, schema, UI, default database, settings, or backup format. It does not duplicate #529's payroll/project-cost HTTP case.

The task supplied `focused-local / CI-final-enforced` and referenced ruleset `26837184` / app `15368`. This lane does not query hosted protection or claim hosted CI acceptance. The checked-in `docs/ci-final-activation.md` still records activation as pending, so the parent must reconcile that record before making a hosted-gate claim.

## Chosen seam

Extend `apps/api/src/app/supported-invoice-settlement.integration.test.ts`. The test already constructs the supported exact root in-process and uses its authenticated router client. For the added case it will:

1. Create the supported root with an explicit temporary database path, backup root, attachments root, and nonempty test key. The root's real factory selects the keyed adapter.
2. Write one DZD purchase invoice for `9007199254740993.27`, then a `0.25` bank-transfer allocation. Check the invoice, payment allocation, and debt-entry links through the router client.
3. Call the root's existing `backupService.runDueBackup()`. Require a created snapshot with `encrypted: true` in its marker.
4. Close and reopen the source root, then restore the snapshot with `restoreStandaloneSnapshot(..., "independent-copy", key)` into a new temporary directory.
5. Open the restored database through the same supported root and assert the exact DZD values and links again.

This joins the already-tested keyed snapshot writer with the existing restore function and the production supported root. It does not launch the API process or use a plain SQLite adapter for the keyed case.

## Teardown boundary

The keyed recovery test registers its whole async operation, including source reopen and restore. `afterEach` waits for all registered operations to settle before it closes roots or removes temporary directories. A deterministic controlled-promise test checks both resolve and reject settlement; the rejected operation remains visible to its caller, while cleanup still runs after settlement. No sleep or larger timeout is used.

## Proof boundaries

- Only fresh temporary paths and a disposable key are allowed.
- No network, browser, live extension, app-process launch, database mutation outside the fixture, default settings, publication, or issue-closure claim.
- No source changes outside the supported-root test and this design note.
- Run the one new focused test, then affected lint and targeted typecheck. Preserve exact commands, SHA, exits, counts, durations, and logs in ignored review evidence.
- Any production defect found is reported with the smallest required fix; production changes are outside this lane's authority.

## Applied lessons

- Use the real keyed adapter end-to-end; do not treat a raw file copy or a key-wiring assertion as encryption/recovery proof.
- Snapshot through the existing `VACUUM INTO` service and restore through the existing integrity-checked restore function.
- Keep independent-copy lineage separate from source lineage, and assert business data rather than only schema presence.
- Keep exact money as decimal strings and verify both DZD currency and foreign-key relationships after reopen and restore.
