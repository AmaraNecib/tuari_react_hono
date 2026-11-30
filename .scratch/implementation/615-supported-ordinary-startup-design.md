# #615 supported profile on ordinary startup

## Pin and authority

- Worktree: `D:/worktrees/tuari_react_hono/t3-4a26fa1f-2588241d9ad89f47`
- Branch: `feat/615-supported-startup`
- Starting HEAD: `9fde24aa9718a9964e1aae1db8d9576224469e84`
- Base: `542a91fc9a1b5feac18106beaa47584e3a336f28` (`origin/develop`), reached by fast-forward.
- Prepared source head before this note: `80849e2b` after the six authorized commits listed below.
- Scope: ordinary startup uses the supported invoice-settlement profile for new workspaces. Existing normal startup refusals remain fail-closed and byte-preserving. No old production records exist; no migration, backfill or hypothetical-user compatibility code is in scope.
- Tier: high assurance. The reachable risks include invoice amounts, payment allocation, reversal, startup schema selection and authenticated financial routes.
- Verification: `focused-local / CI-final-enforced`. Hosted current-head CI acceptance is separate and pending. Effective protection was independently checked by the parent.
- Publication and review remain parent-owned. This lane does not push, open a PR, merge, deploy, add grants or modify unrelated owner work.

## Included and excluded history

Cherry-picked in order: `25d20dcb1b524268f0ffb3da55c1cbbbb412e67e`, `883135c706157ed86b118c7a412d02491812fcea`, `d74cc8afea0a8825f645a906beec4d738fcdcf46`, `6fe1798ff458a26f88150a5f8bf29cf8b1ff2fb2`, `e61c313416f1b149ec3e05c55cfb1a3c2b26f1ac`, and `c533ec096804748353357730346be2de27cd25b0`. They add ordinary invoice routing and labels, the supported profile, and refusal-preservation proof.

Do not import `3fd32597`, `dde8e4b6`, `e6bbc4d6`, `23d170b6`, or `8e3799ef`. Those contain local-only recovery work. The frozen source at `D:/worktrees/tuari_react_hono/t3-b993df79-4180205bff9ed0cb` is read-only.

## Interfaces and implementation

The composition root in `apps/api/src/index.ts` selects `createSupportedInvoiceSettlementAppDependencies` directly. `createApp` accepts the supported dependency type; its router already binds the supported authenticated financial services. No client or environment profile selector is added. The supported factory owns schema attestation and shares the existing connection/FIFO transaction seam. The subprocess HTTP test in `apps/api/src/normal-startup.integration.test.ts` proves the ordinary entry reaches authenticated financial capabilities, including cash allocation, noncash settlement, replay/reopen and reversal. Startup event mocks and normal-startup schema expectations identify the supported profile. The non-SQLite refusal message now names the selected financial root rather than exact-v1.

The normal-startup subprocess assertion is the first red test. Extend its authenticated HTTP case with the independent 100.00 example: 20.00 actual payment, 80.00 noncash settlement, and 0.00 remaining. Preserve its existing auth and refusal coverage. Retain the real supported factory and its public HTTP/auth seams. Do not duplicate production settlement logic or weaken existing refusal assertions.

## Design notes

The profile identity changes from exact-v1 to supported settlement v1. Startup still refuses legacy, partial, tampered and unsupported-adapter databases without writing. The mixed-source service tests and actual-route/browser proof from the prior #615 work are evidence to inspect, not permission to replay a full matrix. Existing exact-v1 constructors remain where live tests or explicit seams use them.

The module interface remains the explicit server-side factory; ordinary startup chooses one fixed adapter. This is a small composition-root change with a high-impact behavior difference. No module seam or public contract rename is needed. Applied wisdom: the two matching startup lessons about readiness-gated side effects and fail-soft composition reads do not change this selection path; preserve their existing behavior. Excluded: migration/recovery lessons and all local-only recovery experiments because this task introduces neither migration nor recovery.

## Built-artifact proof correction

Hosted encryption proof reached keyed write/read and normal sidecar startup, then rejected the application rows because its independent oracle still expected the old cash-only invoice marker. Update only the proof's literal expected marker set to the supported ordinary profile, including manual settlement. Preserve exact row/version matching and rejection of empty, incomplete, old-profile and experimental-profile graphs. This does not change encryption, schemas or acceptance policy. The observable seam is `assertApplicationRows`, used for both live sidecar and daily backup proof. Its focused regression must accept the supported marker set and reject other profiles. The full built-artifact proof remains a hosted gate.

## Completion

Commit the reviewable source and focused proof, then stop for parent reviews. Record exact committed SHA, selected verification, native test codes/counts/durations, ignored logs, source fingerprint, selector result and any remaining actual-route acceptance gap. Do not claim hosted acceptance or a review verdict.
