# Preserve string failure reasons in request logs

## Pin and scope

- Worktree: `D:/worktrees/tuari_react_hono/t3-5306643f-c70480d9e33b71e5`
- Branch: `fix/preserve-string-failure-reasons`
- Base: `7886e2755ed571f33ca3777e33b3852918e1d50a`
- Finding: API-RECOVERY-1 in the parent promotion recovery report
- Tier: elevated observability/security risk. Failure logs may expose sensitive request data if the resolver expands beyond the existing typed message field.
- Verification: focused-local / CI-final-enforced, per the parent. Local proof is limited to the resolver and createApp tests, changed lint and API typecheck. CI and hosted current-head acceptance remain separate.

## Contract and seam

`setBackupsRoot` returns the established `{ success: false, error: string }` contract when a selected path is invalid or persistence fails. `resolveFailureMessage` currently reads nested `error.message` and top-level `message`, so the request interceptor falls back to a generic message for this valid envelope.

The change stays at the resolver's existing failure-envelope interface. Add non-empty string `body.error` after the existing object-message and top-level-message candidates, preserving their precedence. Verify through the existing resolver test and `createApp` HTTP/interceptor seam with one actual failed backup-folder request and one emitted trace.

No request body, query, headers, credentials, key material, license artifact, or arbitrary new field will be logged. Only the already-advertised string error message is added. Source validation errors may include the chosen filesystem path, as the client-visible contract already does; this fix does not broaden the logged fields or create a separate redaction policy.

## Design

The resolver remains a small adapter from supported failure envelopes to a readable message. Existing callers and the test seam stay unchanged. The error candidate order protects current ORPC and entity-envelope behavior. Deleting the string candidate would recreate API-RECOVERY-1 for backup-folder failures; adding whole-body logging would violate the established credential boundary.

Vocabulary: a failure envelope is a returned `{ success: false }` result; its `error` field is either the existing object form or the backup contract's string form. No domain term or module seam changes.

Architecture: no seam moved. Locality remains in the shared resolver, which feeds the existing HTTP and RPC failure traces.

## Proof plan

1. Add an independent literal resolver case for `{ success: false, error: "the path is a file, not a folder" }`, and confirm it fails before implementation.
2. Add an existing-seam `createApp` request for a string-error backup result. Assert the HTTP response retains the client reason and exactly one captured failure line includes that reason.
3. Run the two focused Vitest files, changed-file lint, API typecheck, and `git diff --check` under Node 22.14.0 / ABI 127. Preserve logs and native exit codes in ignored records. No full suite, build, browser run, delegation, publication, or unrelated cleanup.

Applied wisdom: `architecture/orpc-swallows-procedure-errors-before-the-request-interceptor-the-real-message-only-exists-at-the-client-inter.md`. Its source-backed lesson supports keeping failure capture at the client `onFinish` seam for returned failure envelopes and retaining per-request dedupe.