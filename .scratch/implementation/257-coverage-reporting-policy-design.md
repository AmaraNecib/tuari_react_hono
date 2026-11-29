# API coverage reporting policy transition

## Scope and authority

- Worktree: `D:/worktrees/tuari_react_hono/t3-125f9886-62bd51419f9918fe`
- Branch: `ci/api-coverage-reporting-policy`
- Base: `0ab8d4282306ec6747aba527e26ede131e188a7d`
- Verification mode: focused-local / CI-final-enforced, as supplied by the parent
- Review tier: High-assurance policy and CI change; three distinct parent-owned initial lenses
- Owner decision: coverage percentage is a reported indicator. Roughly 80–90% is an aspiration, not a threshold or merge gate.

## Decision

Include all eligible `apps/api/src/**/*.ts` files, including eligible source with no executed statements. Keep only the existing test, type and adapter exclusions, making declaration files explicit. Test helpers and fixture-named modules stay in the denominator unless they match those exclusions. The supplied static map counted 186 eligible tracked TypeScript paths, with 101 outside the old include patterns. The report validator computes the current expected set from the checked-out source rather than trusting that historical count.

Remove every Vitest percentage threshold. Keep text and HTML reports, add per-file JSON and JSON-summary output, then validate summary counters against per-file coverage and the eligible source set. The validator requires exact file membership. The focused V8 run confirmed all 186 eligible source paths appear in `coverage-final.json`, including paths with no hits; there were no missing or unexpected paths. No entries were fabricated and no new exclusions were needed.

A unique runner-temp directory created with non-recursive `mkdir` prevents stale reports from satisfying validation. The CI summary reports percentages without comparing them to the aspiration. Raw reports are uploaded for inspection. The API coverage runner invokes the unchanged `test:coverage` command, returns its exact nonzero status immediately, and calls the report validator only after a zero test status.

## Design and seams

The report validator exports `eligibleSourceFiles`, `validateCoverageReports` and `formatCoverageSummary`. The runner exports `runCoverage` and owns the test-command/report-consumer sequence. The CLI reads the API source tree plus the two Vitest JSON artifacts, checks file membership and counter consistency, then prints and appends one stable Markdown summary. It does not decide whether a percentage is good. No production module or business interface changed.

Deletion test: removing denominator equality lets an uncovered runtime file disappear from coverage JSON and pass. Removing counter comparisons lets stale or contradictory JSON-summary data pass. Removing the runner's early return lets a successful report mask a failing test command. Node subprocess tests exercise these failures, a genuine assertion error, and successful low coverage.

## Verification boundary

The parent-observed frozen offline install and contracts build completed before this draft update. Install attempt `install-policy-0ab8d428-01` returned native/wrapper/tool exit 0, adding 708 packages with 700 reused and no downloads in 57.6 seconds. Contracts attempt `contracts-policy-0ab8d428-01` returned native/wrapper/tool exit 0; declaration generation took 29.152 seconds. The parent retained separate attempt receipts under `.scratch/reviews/257-coverage-policy-01/execution/`.

One parent-observed focused V8 integration ran only `apps/api/src/modules/version.test.ts`. Vitest reported one file and two passing tests in 5.88 seconds. The expected and reported eligible source sets both contained 186 files, with no missing or unexpected paths. The report validator exited 0. Summary counters were statements 9/7,864 (0.11%), branches 4/5,790 (0.06%), functions 2/2,059 (0.09%) and lines 9/6,820 (0.13%). Low coverage passed as a report, not a gate. Raw reports and logs are under `.scratch/reviews/257-coverage-policy-01/integration/version-focused-0ab8d428-01/`; the observed controller receipt is under `.scratch/reviews/257-coverage-policy-01/execution/integration-policy-0ab8d428-01/`. Native test, validator, controller wrapper and `heavy_run` tool exits were all 0; all pinned inputs remained unchanged. This is focused proof only. Full API execution remains CI-final.

Focused evidence on the draft source:

- Historical boundary: before the orchestration correction, `tests/api-coverage-report.test.mjs` had SHA-256 `8ce682097f1cae412a2b8d23fa1c0602e88152b002d8d27865f3cda28adda6a9`; its 4/4 Node test run covered the validator but used an independent `process.exit(7)` probe. A related 36/36 Node run also predates the correction. Neither run proves failure propagation.
- Lane Node 22 ran `node --test tests/api-coverage-report.test.mjs`: exit 0, 6 tests passed, 0 failed, 3.90 seconds on final test SHA-256 `4c5fe192d883dd74ff761bcfa160e3ff42d30a01007badd47ceb6377ef84f3a0`. It runs a genuine failing `node:test` assertion through the same `api-coverage-run.mjs` used by CI, proves the report consumer did not append a summary, then separately proves low coverage succeeds and missing reports fail. This final focused run followed a whitespace-only fixture formatting correction after the broader run.
- Lane Node 22 ran `node --test tests/api-coverage-report.test.mjs tests/ci-final.test.mjs tests/workflow-policy.test.mjs tests/workflow-assets.test.mjs`: exit 0, 38 tests passed, 0 failed, 4.07 seconds. Integration receipt input hashes: workflow `9467a68a…`, Vitest config `76315df1…`, workflow docs `623c7ab5…`, root manifest `1831f0c1…`, validator `5ea4b3af…`, runner `40997d2c…`, tests `f19c4d83…`. The only later code-file change was whitespace formatting in the test fixture; the focused run above covers the final test file.
- Targeted ESLint passed after the final test edit with `./apps/api/node_modules/.bin/eslint --config apps/api/eslint.config.mjs --global process --global console --global URL apps/api/vitest.config.ts scripts/ci/api-coverage-report.mjs scripts/ci/api-coverage-run.mjs tests/api-coverage-report.test.mjs`. `git diff --check` also passed.
- An earlier ESLint attempt used `src/vitest.config.ts` from the API package directory and exited 1 because that path does not exist; the corrected root-relative command above passed.
- The first run of that corrected test failed because Node inherited `NODE_TEST_CONTEXT` into a nested `node --test` subprocess, causing Node to skip the child test. The test now removes that harness-only variable. The successful rerun is distinct evidence; the failed attempt remains recorded here.
- `node --check` for the runner, validator and prepared integration script, plus `git diff --check`, passed. These checks do not validate actual Vitest report membership.
- `node scripts/prose/check-unslop.ts` with Node 26 passed: 352 Markdown files, zero error-tier findings. The Node 22.14 attempt exited 1 because that runtime does not load `.ts` entry points without a loader. The warning tier reported 1,573 advisory findings.
- The Node 22.14 unslop command failure is preserved separately from the Node 26 pass. The earlier ESLint path error and the nested-test `NODE_TEST_CONTEXT` failure above are also preserved with their successful corrections.

This design is committed and under review. The three parent-owned initial review lenses are complete. Their only finding was stale draft-status wording, corrected here. The bounded correction review, full API execution and current-head hosted CI acceptance remain pending. Full API execution remains CI-final; local readiness does not establish merge readiness.

## Hosted hit-count correction

Hosted review of `85c1ad94` found that numeric coercion accepted malformed hit counts such as `true` and `"1"`. This conflicts with the fail-closed report contract even when a normal Vitest report uses numbers. The parent accepted the finding and fixed it directly in the bound publication tree.

Statement and function hits must now be nonnegative safe integers. Branch entries must be arrays whose hits meet the same rule. Values are checked before flattening or summing; booleans, strings, nulls, scalar branch entries, fractions, negative values and nested arrays are rejected rather than coerced. No policy aspiration, denominator, production code, dependency or CI acceptance rule changed.

A new subprocess regression first failed against the published source because a boolean statement hit returned success. Its cases then exercise each malformed shape through the real report CLI. Existing successful-low-coverage, failed-assertion and missing-report tests remain intact. The earlier full-denominator V8 artifacts are retained; the correction needs affected consumer proof, not another coverage run. Parent-owned bounded review and current-head hosted CI/verdict remain required before merge.

## Pre-commit manifest

Stage exactly these eight paths:

- `.github/workflows/ci.yml`
- `apps/api/vitest.config.ts`
- `docs/engineering-workflow.md`
- `package.json`
- `scripts/ci/api-coverage-report.mjs`
- `scripts/ci/api-coverage-run.mjs`
- `tests/api-coverage-report.test.mjs`
- `.scratch/implementation/257-coverage-reporting-policy-design.md`

Keep `.scratch/reviews/257-coverage-policy-01/`, generated coverage reports and build outputs local. No lockfile change is in scope.

Architecture: no production seam moved. The report validator introduces a narrow testable interface at the CI artifact-consumption point.
