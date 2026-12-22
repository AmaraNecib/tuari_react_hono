# Restore the December dependency audit

Base: `develop` at `7d7b92c711f36e97d9e620eb1109c0942b2b6886`. Worktree: `D:/worktrees/tuari_react_hono/refresh-audited-dependencies`. Branch: `chore/refresh-december-audit`. High-assurance: the Better Auth upgrade reaches sign-in and session handling. Verification: focused local under current `develop` CI-final enforcement; hosted acceptance remains separate.

Keep the change out of Settings #682 and Dashboard #683. Upgrade the API and web Better Auth packages together and keep the Drizzle adapter aligned at `1.7.16`. Scope the `parse5` and `domutils` overrides to affected resolutions. Update the existing MySQL peer override to `3.25.0`; pnpm no longer materializes that optional driver in this SQLite workspace. Verify that no product code imports it and that no vulnerable installed resolution remains. The lockfile is generated with pinned pnpm, without running install scripts.

Do not change authentication policy, database contracts, clients, UI, audit rules, or package-script approvals. Test the existing auth and session interfaces with the new installed resolution and run the existing fail-closed audit. Check the lockfile and peer changes; do not count a successful advisory scan as runtime compatibility. Preserve the earlier failed audit logs and report any residual setup or verification limit.
