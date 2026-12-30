# Repair inherited dependency audit findings on main

Base: `ffaeaac18cb01511ed7759bc865e569eb3533b51` in the assigned isolated worktree. Mode: focused-local / CI-final-enforced. Review tier: high-assurance because Better Auth's version and peer graph affect sign-in and sessions. This keeps the main app baseline and does not import Alpha runtime changes from develop.

## Approved scope

Apply only the reviewed versions from `ecd8f23c` and `44e2b022`: cross-spawn 7.1.1, ws 8.23.0, MongoDB 7.9.1 as an unused optional-peer fallback, mysql2 3.25.0, parse5 8.1.1, domutils 4.1.0, and Better Auth plus its API/web consumers and Drizzle adapter at 1.7.16. Regenerate the main-specific lock with the existing pnpm 12.23.0 in offline mode and with lifecycle scripts disabled. Do not change audit rules, product code, auth policy, or package scripts.

Keep the reviewed resolver guards in `tests/dependency-security.test.mjs`. Preserve the reviewed phone-client test and update only the two non-owner integration fixtures to explicitly represent verified test accounts. The existing startup integration covers the real server phone-sign-in route. Run those targeted tests under the installed Node 22.14.0 executable, if its cached dependencies support them. The required `better-sqlite3@12.6.2` native binary is absent, and the web Vitest worker timed out under both configured pool types. Do not build the native module or retry worker startup in a loop. No full suite, desktop build, browser run, or audit rerun.

## Dependency and peer-graph constraints

The reviewed develop lock is not reusable on this main-based branch. The regenerated lock adds 15 package/version identities; all 15 also appear in the reviewed `44e2b022` lock. That includes Better Auth's reviewed transitive updates and `entities@9.0.0` from patched parse5. It adds no package/version absent from that reviewed lock. The MongoDB override does not materialize the unused optional peer, and the patched SQLite workspace has no installed mysql2 resolution. Offline lock-only generation and frozen installation reused the local store with zero downloads. Parent owns the fresh bounded review and all hosted gates.

## Evidence

Record the exact committed SHA, focused command results, native environment limits, and raw logs in an ignored verification receipt. Preserve the prior `ffaeaac1` review conclusions and test evidence without rerunning them.
