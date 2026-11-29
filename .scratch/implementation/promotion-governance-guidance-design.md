# Promotion governance guidance correction

Base: `7886e2755ed571f33ca3777e33b3852918e1d50a`
Worktree: `/d/worktrees/tuari_react_hono/t3-dd9843c6-8792580092a73167`
Branch: `docs/correct-promotion-governance-guidance`
Authority: correct three identified documentation conflicts to match existing approved release, manual-update and governance rules. No new signing, release or publication policy.
Verification mode: `focused-local / CI-final-enforced`, as supplied by the parent. Current-head hosted CI acceptance is separate and remains pending.

## Risk and scope

Elevated security and authority risk. At the supplied base, the install guide told customers to bypass an unsigned-installer warning and asked them to transfer a signed license file to support. The release runbook instructed an operator to push `develop` directly to protected `main`. Those guidance defects had security, entitlement and branch-protection consequences. This patch is limited to `docs/customer-install-guide.md`, `docs/release.md`, and this design note.

The promotion change will require an owner-authorized PR from `develop` to `main`, current-head CI/reviews and effective protection. It will not grant this lane or release captain permission to publish or merge. License support wording will use only issuance metadata and the existing owner-approved route; it will not request the `.lic` artifact or invent a portal. Installer guidance will stop on an OS warning and refer to the existing exact-artifact approval gates.

## Design and proof

The docs change no runtime interface, domain term, module or seam. Existing concepts remain: exact-artifact approval, signed license, issued-to identity, protected promotion PR and CI acceptance. There is no code behavior to test and no meaningful way to make a prose-fragment test establish governance correctness. Proof is direct source inspection against `docs/release.md`, `docs/manual-update-runbook.md`, `docs/release-verification.md`, and `docs/licensing-architecture.md`, plus focused prohibited-string/link review, `pnpm check:unslop` if installed, and `git diff --check`.

No full suite, build, browser run or test additions. Preserve concise before/after quotes in ignored local evidence. The parent owns the required three independent review lenses because this guidance changes security and release authority.

Applied wisdom: `.agents/wisdom/security/a-resettable-recovery-file-must-not-hold-the-trial-anchor.md` is unrelated to changed behavior; license-file handling here does not alter recovery state. No architecture seam moved.

The requested ignored governance report at `.scratch/reviews/promotion-main/governance-report.md` is absent from this isolated worktree. I did not read the parent worktree, which is outside this lane's allowed scope. The verbatim findings and authoritative documents in the task brief remain the source for this bounded correction.
