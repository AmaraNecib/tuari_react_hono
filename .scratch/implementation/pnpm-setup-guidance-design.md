# pnpm setup guidance correction

## Scope and decision

The README named pnpm 10.8.1, while the root `package.json` pins pnpm 12.23.0 in `packageManager`. The README now directs contributors to that field instead of copying a version that can go stale. Node.js 22 or later remains the app/runtime requirement. Pi's Node 26 runtime is harness-only and does not change setup guidance.

Only `README.md` and this design note are in scope. No code, dependency files, workflows, or unrelated contributor docs change. No module interface or seam moved; architecture review is not applicable.

## Base and review

Worktree: `D:/worktrees/tuari_react_hono/t3-3a9015f4-715b69a8a532291d`

Branch: `docs/fix-pnpm-setup-guidance`

Task base: `27e05ec9f76dc4df94ec870909d9e12bc1b2cbc6` (`HEAD^`, the merge that introduced this branch's current work). The branch also contains the inventory fix at `d2b9b35f600bd03da2708e1fcbd69a71ccf54622`; the documentation commit must be cherry-picked onto the actual develop-based publishing branch, not published with that ancestry.

Review tier: docs-only, narrow factual correction. Parent owns review routing and publication. The parent must assess the final cherry-picked diff at its actual target base.

## Proof

- Initial scoped scan, `rg -n -i 'pnpm.{0,40}(10\\.8\\.1|12\\.23\\.0)|10\\.8\\.1.{0,40}pnpm|packageManager' README.md docs`, exit 0. It found the stale `pnpm 10.8.1` only in `README.md:24`; the workflow match names `packageManager` as CI's source.
- Root `package.json` inspection: `packageManager` is `pnpm@12.23.0`.
- Runtime inspection: `node --version` returned `v26.13.1`; `pnpm --version` returned `12.23.0`. Node 26 is the Pi harness runtime, not the app requirement. No Node 22 check was run.
- Post-edit scoped scan, `rg -n -i 'pnpm.{0,40}(10\\.8\\.1|12\\.23\\.0)|10\\.8\\.1.{0,40}pnpm|packageManager' README.md docs`, exit 0 in 0 seconds. It returned two matches: the corrected README instruction and the existing CI source-of-truth reference in `docs/development-workflow.md:385`.
- `git diff --check`, exit 0 in 1 second. Output was inspected directly and not saved to a log file. No test was applicable to this one-sentence docs correction. No full suite, build, browser run, install, or dependency change was in scope.

Applied wisdom: no matching setup-guidance lesson found. Lesson: none.
