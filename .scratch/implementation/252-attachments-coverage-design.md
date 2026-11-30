# Attachment coverage slice

## Authority and ownership

CEO's relayed assignment authorizes the existing prerequisite manager to own this local-only attachment slice in the explicitly released `D:/worktrees/tuari_react_hono/t3-f32d5d0b-3ea123ade3760c5b` tree. Parent verified the clean retained a4d2e468 head and exact merged develop fe5ea945 parents, then created local branch `test/252-attachment-coverage` from base `fe5ea945057345c7dc140a71f36b3ebdf6b5b174`. Retained refs are preserved. This manager is the only writer; no implementation child or replacement manager is launched.

Only attachment tests, a justified narrow attachment coverage include and this design are writable scope. No production behavior, schema, permission/auth policy, threshold/exclusion, financial tree, reports/inventory slice or real user data change is authorized. No publication or owner notification is permitted.

## Scope and seams

AttachmentService validates metadata before lazy byte reads, persists metadata through AttachmentRepository, cleans up saved paths on failure and retrieves stored bytes for downloads. SqliteAttachmentRepository is runtime code at the module root. Its location does not qualify for the existing adapters-directory exclusion; it must be measured rather than moved or exempted. The repository interface has no executable behavior. Existing InventoryService attachment forwarding is a direct caller, not a new inventory slice.

Public service and repository methods are the test seams. Existing inventory.service.test.ts already pins count/size/MIME limits, all-files-before-bytes ordering, happy-path bytes and persisted metadata mapping. Existing attachment.service.test.ts covers lifecycle failures. Existing selected-http.integration.test.ts exercises real SQLite/fresh-root attachment upload/download, owner/origin/license gates, persisted metadata/bytes and rollback/cleanup after a real metadata insert failure. Preserve and include these cases in diagnosis instead of writing duplicates.

## Measurement and focused work

First run a bounded diagnostic over those three existing test files with runtime-only include `src/modules/attachments/**/*.ts`, retaining configured floors 99/98/99/99 and all existing exclusions. Reports include the root repository. Coverage failure is recorded separately from test failure; no whole API run or threshold override is allowed. Read branch and function maps, then add meaningful tests only for demonstrated gaps or reachable undetected invariants.

New tests use independent expected metadata/bytes and temporary in-memory or test-owned SQLite data. Negative proof must discriminate the gap, restore exact production bytes and preserve raw native failures. If evidence reveals a production/security-policy defect, stop that fix rather than silently changing behavior or weakening assertions. Author owns bounded triage and can select the next focused in-scope step without routine CEO commands.

The completed valid baseline has 19 passing existing tests, 100 percent statements/functions/lines and 18 of 20 branches. Both missing arms are the root repository's absent-checksum write/read paths. A new real-SQLite test pins SQL NULL and a fresh-repository reread instead of inventing a checksum. A distinct deterministic FIFO test pins refused foreign-flow writes/callbacks with no metadata and successful same-flow composition. Existing HTTP tests already cover positive bytes, permissions and multi-file rollback, so no duplicate service or integration cases are added.

With those two focused tests, the four-file diagnostic passes 21 tests and measures both runtime files at 100 percent: 56 statements, 20 branches, 15 functions and 51 lines. The interface contributes no executable denominator. This data justifies adding only the attachment directory to committed coverage include. Keep previous includes/exclusions/floors unchanged. Diagnostic scope and final global coverage acceptance are separate; full aggregate checks remain CI-final. Scope proof, native codes, counts, durations, UTC and pre/post hashes remain ignored in `.scratch/reviews/252-attachments-01/`.

## Verification and review

Mode is focused-local / CI-final-enforced, after fresh observation of active strict/no-bypass ruleset 26837184 requiring CI acceptance app 15368. This is distinct from future current-head CI. Resolve mode from current workflow plus fresh effective protection, not the historical pending snapshot alone. Use affected local test/integration proof and scoped lint/typecheck. Full suites/builds/browsers/audits remain CI-final. Any justified heavy command requires measured queue admission, unique attempt, admission-inclusive budget, independent observation and owned-process timeout; the queue does not authorize widening scope.

Storage, cleanup and authorization consequences require the unchanged three distinct initial lenses in order: debate, test-audit, code-review. Commit complete scope, freeze it while readers inspect, and resolve bounded findings with refreshed affected proof and one fresh combined-delta review. Guard applies before handoff. Same-family non-author sessions require the standing approved exception; reviewers may not invent executions.

Applied lessons: limits precede all byte allocation; root adapters count unless actually excluded by unchanged layout policy; nested synchronous transaction/savepoint and FIFO behavior must be tested at real repository seams. Domain terms and production interfaces do not change, so no new glossary or architecture abstraction is needed.

Completion is exact committed local readiness plus remaining coverage/acceptance, not a push, PR, merge, whole #252 closure or #255/#257 start. Reports, generated coverage, logs and databases stay local. Only named test/config/design paths are staged.
