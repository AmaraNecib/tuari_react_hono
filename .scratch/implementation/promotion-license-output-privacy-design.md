# License output privacy and viewer metadata correction

## Pin and scope

- Worktree: `D:/worktrees/tuari_react_hono/t3-9043b6c6-039d87a4436a2508`
- Branch: `fix/license-output-privacy`
- Base: `7886e2755ed571f33ca3777e33b3852918e1d50a`
- Mode: `focused-local / CI-final-enforced`; hosted promotion remains pending.
- Tier: elevated security risk. `--output` can expose customer identity and a transferable signed license to other local users if permissions are not private before writing.
- Writable paths: `scripts/generate-license.mjs`, `tests/generate-license.test.mjs`, `docs/license-issuance.md`, `scripts/viewer/README.md`, this note.

## Contract and design

The existing contract is owner-only `--output`, a signed license on stdout only when `--output` is absent, and status text on stderr. The license format, key-anchor check, signing, and stdout/stderr split do not change. An existing output path is replaced today; preserve that behavior while making replacement atomic, and leave the previous destination intact if staging, ACL setup, writing, or publication fails. Reject a destination symlink rather than following it.

At the CLI seam, stage the complete output beside the destination. On POSIX, create the staging file exclusively with mode `0600`; on Windows, create the staging file with a protected ACL granting full control only to the current user's SID through the installed Windows PowerShell/.NET `FileStream` security-descriptor constructor, then verify the owner and access rules before writing any license bytes. This avoids an inherited-ACL interval between file creation and a later ACL update. If ACL setup or verification fails, remove only the staging file and fail closed. Write and sync the private staging file, then rename it over the destination. The rename keeps existing destination contents intact on pre-publication failures. Use only literal process arguments for paths; do not interpolate caller paths into shell source. No parent-directory ACL changes or grants to unrelated principals.

A small private helper is justified only if needed to make staging, platform privacy setup, and final publication independently testable at this CLI seam. Keep overwrite semantics and error behavior bounded to this security fix; if atomic replacement proves incompatible with the existing platform behavior, stop for the owner's exact decision rather than silently switching to no-overwrite.

The viewer documentation will name the manifest allowlist (`version`, `build`, `product`, `os`, `createdAt`, `firstEventAt`, `lastEventAt`) and explain event signature normalization and operation removal from `redactReport`.

## Proof

- Red-first tests invoke the CLI with disposable generated Ed25519 keys and synthetic identity values only.
- Assert output is valid license wire format, absent from stdout with `--output`, and private before the command reports success: POSIX mode `0600`; Windows ACL readback proving owner-only access or a fail-closed error before sensitive bytes reach the destination.
- Assert replacement preserves previous destination bytes on staging/ACL/publication failure, symlink destinations are rejected, path values containing spaces/metacharacters are handled literally, and existing signing/key validity checks still pass.
- Run only `node --test tests/generate-license.test.mjs`; no full suite/build/browser. Record native exit code, test counts, duration, and unique log path. Commit this design note before implementation and commit the complete source/test/doc scope before final exact-head proof.

## Domain and module boundary

`license output` means the file destination selected by the issuance CLI; `private` means no other local account receives access through the created file's discretionary permissions. The CLI owns a single module interface: `--output` either publishes a complete private license file or fails without replacing the old destination. The implementation stages securely and publishes by same-directory rename. Tests exercise the CLI interface rather than a parallel permission helper. This deepens the existing CLI output implementation without moving the seam. No broader license-format or trust-policy decision is in scope.
