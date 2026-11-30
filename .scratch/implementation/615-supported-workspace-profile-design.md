# #615 supported workspace profile

Status: local-only implementation plan, authorized for a new-workspace composition seam. This note does not authorize changing the normal startup entry point, public contracts, permissions, deployment, publication, or existing database files.

## Pin and boundary

- Worktree: `D:/worktrees/tuari_react_hono/t3-b993df79-4180205bff9ed0cb`
- Branch: `local/615-validator-e6bbc4d6-r1`
- Base: `d74cc8afea0a8825f645a906beec4d738fcdcf46`
- Review tier: elevated schema, money, and authorization risk. The parent owns the three sequential review lenses. No review children are authorized here.
- Verification mode: focused local proof; CI-final acceptance is a separate gate. Do not claim current protection or hosted acceptance from this work.
- Working tree was clean at the pinned base. Node `v22.14.0`, ABI `127`, is installed and selected for database tests.

## Goal

Add an explicit server-side factory for creating or opening a supported new workspace on the already reviewed settled invoice physical layout. Keep its profile identity distinct from the disposable experimental profile. Preserve the normal exact-v1 root and the existing experimental root. Do not wire the new root into `apps/api/src/index.ts` or add a client-selectable profile switch.

The supported schema uses the same invoice table DDL and settled amount semantics as the reviewed experimental layout, but receives its own exact-money slice marker, `invoice_supported_settlement` version `1`, and app identity, `fresh_supported_invoice_settlement_v1`. The complete expected schema, complete marker set, app identity, and foreign-key check must match before a nonempty database can open. An empty SQLite database may be initialized as this profile. Existing v1, experimental, unknown, or tampered databases must fail without writes.

The factory selects its schema and reader/writer graph directly in trusted server composition code. It does not inspect headers to choose a profile and does not accept a profile from RPC input. It reuses the existing typed settlement-aware invoice and financial services on the shared connection and FIFO lock. Existing contracts remain unchanged; their settlement-aware capability remains under the existing experimental namespace until a separate contract task is approved.

## Source seams

- `apps/api/src/app/fresh-exact-dependencies.ts` owns selected-root construction, schema choice and capability wiring. Add an independently named supported factory and mode; leave `createFreshExactAppDependencies` defaults and the normal entry point unchanged.
- `apps/api/src/infrastructure/database/fresh-experimental-invoice-settlement-schema.ts` owns the experimental full-graph plan and attestation. Add a separate supported schema initializer with the same reviewed settled physical DDL and supported-only profile markers. Existing profile attestation must remain unchanged.
- `apps/api/src/modules/invoice/adapters/experimental-invoice-settlement-schema.ts` owns the settled invoice table DDL. Derive the supported DDL from that exact physical layout while replacing only the profile-specific marker. Assert that the invoice table SQL matches the reviewed layout.
- `apps/api/src/rpc/router.ts` selects invoice/settlement handlers by the explicit root mode. Bind the supported root to the already typed settlement-aware handlers without exposing the cash-only invoice service. Keep `/invoices` inventory routes untouched.
- Add schema refusal/reopen proof and an authenticated supported-root integration case that exercises invoice receipt, actual payment allocation, noncash settlement, remaining balances, metadata capability reporting and reopen persistence.

## Invariants and refusals

1. Normal exact-v1 composition continues to create cash-only readers and its existing schema attestation.
2. Experimental composition remains disposable, keeps its current marker/app identity and existing behavior.
3. Supported composition gets a distinct marker/app identity and accepts only a fresh empty database or an exact supported graph. It must not promote experimental or v1 files.
4. On a rejected existing database, compare schema rows, markers, app keys, foreign-key state and file hash before/after. No initializer fallback or schema repair runs.
5. The supported graph shares the connection and FIFO lock across invoices, ledger and settlement participant. Invoice totals remain `actual paid + settled + remaining`; existing typed participant and authorization logic remain the authority.
6. No startup activation, schema migration of existing files, contract change, new permission, recovery/cutover work, dependency change, publication or issue closure.

## Verification

Run only affected schema, composition, router and financial integration tests under Node `v22.14.0` / ABI `127`. Add changed-file ESLint and API typecheck, then `git diff --check`. Use focused local proof; CI-final remains required elsewhere. Record exact commands, exit codes, test counts, durations, and log paths in an ignored verification record for the committed SHA. Do not run reviews; the parent owns them. Do not claim readiness, hosted CI, effective protection or activation.

## Completion handoff

Commit this note before source edits. After implementation, commit the complete source and focused tests. Report the exact base, head, changed files, environment, commands and results, source fingerprint, profile limitations and the activation gap. Stop for the parent's sequential reviews. No push or PR.
