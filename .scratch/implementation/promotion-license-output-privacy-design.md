# License output privacy and viewer metadata correction

## Pin and scope

- Worktree: `D:/worktrees/tuari_react_hono/t3-c20fdd12-2de90c549f9b13c7`
- Branch: `fix/windows-license-output`
- Base: `137be195178bcd636f4de256f970ff4d33be469a`
- Mode: `focused-local / CI-final-pending`; hosted promotion remains pending.
- Tier: elevated security/platform risk. `--output` can expose customer identity and a transferable license if permissions are not private before writing.
- Follow-up writable paths: `scripts/generate-license.mjs`, `tests/generate-license.test.mjs`, `.github/workflows/ci.yml`, this note.

## Contract and design

The existing contract is owner-only `--output`, a signed license on stdout only when `--output` is absent, and status text on stderr. The license format, key-anchor check, signing, and stdout/stderr split do not change. An existing output path is replaced today; preserve that behavior while making replacement atomic, and leave the previous destination intact if staging, ACL setup, writing, or publication fails. Reject a destination symlink rather than following it.

At the CLI seam, stage the complete output beside the destination. On POSIX, create the staging file exclusively with mode `0600`; on Windows, create the staging file with a protected ACL granting full control only to the current user's SID through the installed Windows PowerShell/.NET `FileStream` security-descriptor constructor, then verify the owner and access rules before writing any license bytes. The PR #663 Windows 2022 log confirms that `Get-Acl` auto-loading failed because `Microsoft.PowerShell.Security` could not load. The child now uses the explicit inbox Windows PowerShell 5.1 path and reads back ACLs through .NET `File.GetAccessControl`. This removes the module dependency while keeping verification fail-closed. The protected ACL is still applied during exclusive file creation, before any license bytes are written. If ACL setup or verification fails, remove only the staging file and fail closed. Write and sync the private staging file, then rename it over the destination. The rename keeps existing destination contents intact on pre-publication failures. Use only literal process arguments for paths; do not interpolate caller paths into shell source. No parent-directory ACL changes or grants to unrelated principals.

Staging names use a fixed short prefix and random bytes in the destination directory, so a 240-byte valid target component does not force an overlong stage component. The test-only `main` writer parameter drives the actual private-output helper with a rename failure after bytes were staged; it adds no environment backdoor. Keep overwrite semantics and error behavior bounded to this security fix; if atomic replacement proves incompatible with the existing platform behavior, stop for the owner's exact decision rather than silently switching to no-overwrite.

The viewer documentation will name the manifest allowlist (`version`, `build`, `product`, `os`, `createdAt`, `firstEventAt`, `lastEventAt`) and explain event signature normalization and operation removal from `redactReport`.

## Proof

- Tests invoke the CLI with disposable generated Ed25519 keys and synthetic identity values only.
- Assert output is valid license wire format, absent from stdout with `--output`, and private before the command reports success: POSIX mode `0600`; Windows ACL readback proving owner-only access or a fail-closed error before sensitive bytes reach the destination.
- Assert replacement preserves previous destination bytes on staging/ACL/publication failure, symlink destinations are rejected, path values containing spaces/metacharacters are handled literally, and existing signing/key validity checks still pass.
- Run only `node --test tests/generate-license.test.mjs`; no full suite/build/browser. Record native exit code, test counts, duration, and unique log path. The Windows success test also launches the child with an intentionally invalid `PSModulePath`, while ACL readback uses the explicit Windows PowerShell path and .NET API.
- Publication failure must preserve old bytes, remove the owned stage, and emit no customer/success summary. The owner approved adding exactly `node --test tests/generate-license.test.mjs` after Node setup in the existing Windows Rust job when its current Rust selector runs. The workflow adds that Windows-only step; Linux execution, selectors, protection and acceptance gates remain unchanged. PR661 merged to develop at `ed2ddad3996c2476baf3b96d8063badfea6a061b` during this task. The parent will integrate against that updated base; this worktree remains pinned to `137be195178bcd636f4de256f970ff4d33be469a`.

## Parent portability correction

The current-base integration at `2e0f8d7e` includes the separately accepted PR #661 delta. Independent review found the long-component test's drive-root fixture required elevated directory creation. The parent replaces that fixture with `mkdtemp` under the user's temporary directory and uses Node's `toNamespacedPath` for Windows extended-length paths. The destination component remains 240 bytes, so the test still detects the original staging-name regression without drive-root grants or machine MAX_PATH configuration. Production code and the approved CI step are unchanged by this correction.

## Domain and module boundary

`license output` means the file destination selected by the issuance CLI; `private` means no other local account receives access through the created file's discretionary permissions. The CLI owns a single module interface: `--output` either publishes a complete private license file or fails without replacing the old destination. The implementation stages securely and publishes by same-directory rename. Tests exercise the CLI interface rather than a parallel permission helper. This deepens the existing CLI output implementation without moving the seam. No broader license-format or trust-policy decision is in scope.
