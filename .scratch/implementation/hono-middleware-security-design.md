# Hono middleware security update

## Work and risk

- Worktree: `D:/worktrees/tuari_react_hono/t3-19d2c551-4550d93907e5d10c`
- Branch: `fix/hono-middleware-security`
- Source base: `c1240460f301ab583427b7b2060bec5acec1c4b4`. Its tree matches the initial worker HEAD `df3b3e875bd50ecb0a25a13580b5d7ae1dbcc318`.
- Verification mode: `focused-local / CI-final-pending`.
- Review tier: elevated. The named risk is Hono's RegExpRouter failing to run wildcard middleware on a matching encoded-line-terminator path, which could skip session and expense permission checks.
- Dependency target: Hono `4.13.16`, the parent-vetted first fixed release for the five reported advisories. The parent owns package vetting and lock generation.

## Scope and interface

`createApp` is the application seam. Its public `app.request()` interface exercises the real Hono router, origin guard, session guard, permission check and endpoint handlers with synthetic service dependencies. The tests cover expense upload, list and download. Each encoded path first proves that the authorized request reaches its endpoint, then checks that the anonymous request returns 401 before the service runs. This prevents a 404 from counting as safe behavior.

The existing application uses Hono's default `SmartRouter`, has `/api/expenses/*` origin and session/permission middleware, and registers concrete upload/list/download routes under that prefix. No application authorization policy change or new seam is in scope. Architecture: no seam moved.

## Reproduction boundary

The installed `hono@4.13.11` package was exercised through a standalone Hono fixture mirroring the expense wildcard, upload/list/download route shapes and `:expenseId` parameter. For `%0A`, `%0D`, `%E2%80%A8` and `%E2%80%A9`, authorized requests returned 200, anonymous requests returned 401, and the handlers ran only for the authorized requests. This did not reproduce the advisory and is not proof that `createApp` on 4.13.11 was safe. The patched application integration test exercises the real `createApp` seam and proves current authorization behavior only. The source reachability assessment and official advisory remain the reason to take the upstream fix.

## Changed files

- `apps/api/package.json`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`: parent-owned Hono pin, override and resolution.
- `apps/api/src/app/create-app.test.ts`: encoded path authorization regressions at the real app seam.
- `tests/dependency-security.test.mjs`: expect the vetted Hono release.
- `.scratch/implementation/hono-middleware-security-design.md`: this design record.

## Proof and review

Run the focused `create-app.test.ts`, `tests/dependency-security.test.mjs`, relevant API lint and API typecheck. Contract compilation is a prerequisite because the generated `packages/contracts/dist` entry is absent in this checkout. Do not run the full suite, build, browser suite or native targets. The elevated security scope retains three initial review lenses: `debate`, `test-audit`, then `code-review`.
