# Portable storage isolation

## Latest ws audit correction

CI run 52973250602 reported GHSA-8862-65x6-997w and GHSA-25qv-j4h4-x525 against ws 8.23.2. The compatible override now selects 8.23.4; no audit policy changes. Parent checked official websockets/ws identity, registry integrity, release history and exact-version advisories through OSV, deps.dev and GitHub. Version 8.23.4 was published December 18, 2026, with no registry attestation and one listed maintainer. Weekly downloads were 404,357,848. No install lifecycle hooks were listed; all three advisory queries returned no findings for this exact version. These signals are not proof of safety. Offline lock-only regeneration with scripts disabled changed only the ws identity and references. Security regression tests passed 6/6. Current-head CI remains required; the separate Node22 process timeout is not resolved by this dependency correction.


## CI dependency correction

PR 693's first audit failed on three high-severity advisories in existing lock branches: ws GHSA-rx28-c24h-x234 and GHSA-w7p6-25gg-jppr, and js-yaml GHSA-2xrw-5p2q-h55j. Preserve the audit gate. Update only the affected compatible major lines to ws 8.23.2 and js-yaml 4.3.3, with matching lock and regression expectations. Other low/moderate advisory branches are not silently represented as fixed.

The parent vetted both exact versions against official registry identity, integrity, release history, maintainers, weekly downloads, OSV, deps.dev and GitHub advisory queries. Both have long upstream release histories, one listed maintainer and no registry provenance attestation. ws 8.23.2 was published December 9, 2026; js-yaml 4.3.3 on December 6. Weekly downloads were 416,264,943 and 374,487,446 respectively. All three advisory sources returned no advisories for the selected exact versions. Neither manifest has install/postinstall hooks. These signals do not prove safety. No new tool/package family is introduced. The parent regenerated the lock offline with scripts disabled; only these two package identities and their references changed.

The security regression first failed on the old js-yaml version, then passed 6/6 after the lock correction. A fresh independent combined-delta review and current-head CI remain required before publication/merge.

## Reviewed redesign implementation

Original base: `24d184f8276a86d62aee588e1b43cae974e4001b`.
The parent preserved the first milestone at `e8eb6b417622b9b58ef49bb2055b21e41150b17b`.
Resumed tree: `D:/worktrees/tuari_react_hono/t3-ab85cfe9-c3c95140392b48ab`,
branch `portable-real-isolation-sol`. Source implementation is not runtime
acceptance. No publication, package, GUI or local Rust build is authorized.

Tier is High-assurance. The risks are pathname replacement disclosing secrets
and overlapping state access after desktop death. Parent supplied
`focused-local / CI-final-enforced` with historical ruleset 26837184, strict
CI acceptance, app 15368 and no bypass. Checked-in activation remains pending.
No current protection or current-head CI was established by this lane.

## Storage capability

`TrustedPortableRoot` retains directory handles and owns actual-user security
validation, stable identity, bounded auditing, control locking and secret IO.
`PortableRootId` is the open root's volume serial plus full 128-bit file ID.
The canonical operational path comes from that handle, not a spelling-based
identity. The desktop retains the capability throughout its lifetime.

Windows accepts only local NTFS with persistent ACLs and a pinned trusted
ancestor chain. Every component is opened with OPEN_REPARSE_POINT, security
and attribute rights, no share-delete, then validated before the next open.
UNC/device namespace paths and every reparse tag fail. Existing files require
disk/regular-file type, one link and the actual token user as owner.

The conservative DACL grammar accepts ordinary allow ACEs only. Trusted
principals are the actual user, SYSTEM, administrators and the fixed
TrustedInstaller service SID. Ancestors may grant other principals only safe
read/traverse rights; replacement, DELETE_CHILD, write, owner and DACL rights
fail. Inherit-only ancestor ACEs do not authorize active replacement and are
not inherited into newly protected private directories. Private descendants
reject untrusted grants. Unknown ACE types fail rather than invoking an
unproved effective-rights solver. This policy can reject ordinary locations
with more permissive ancestor ACLs; it does not repair them.

Actual user comes from TokenUser, not environment. A token whose default owner
is a group rather than its user is unsupported, so subsequent Node-created
objects do not acquire an administrator-group owner. New private directories
and files receive explicit actual-user owner and protected inheritable DACLs
at creation. Existing owners/security are never changed.

New secrets use CREATE_NEW. On name-exists they use OPEN_EXISTING without
truncation. Owner/DACL/type/link validation and reading or intended update
occur through that same handle. Malformed existing runtime keys fail rather
than regenerate. Token updates validate before truncation. Deletion uses the
validated Windows handle. There is no CREATE_ALWAYS or pathname ACL repair.

The read-only audit covers the whole data root before consumers, including
runtime/secrets, configuration, logs, temp, updates, WebView, projects,
attachments, backups and DB WAL/SHM/journal siblings. Its limit is 10,000
objects and elapsed-time checks against 5 seconds. Kernel metadata calls are
not preemptible; an over-budget return fails instead of trusting a partial
scan. Audit handles for descendants are temporary; retained private directory
permissions exclude other-account mutation thereafter. Secrets always retain
same-object validation. Hostile same-user code, administrators and offline
readers are outside the confidentiality guarantee.

Linux source uses no-follow/CLOEXEC handles, actual uid, private modes, no
untrusted writable ancestors, link validation and local ext/XFS/Btrfs checks.
The parent's lock descriptor stays CLOEXEC. A reserved CLOEXEC duplicate is
made inheritable only in the owned API child's pre_exec, using dup2/fcntl.
Unrelated spawns do not receive it. Linux execution remains unverified.
Other Unix platforms, including macOS, fail this narrow storage-policy check
rather than pretending Unix mode bits prove their ACL semantics. macOS needs
a separately verified ACL adapter and actual execution before support.

## Two-phase startup

1. Desktop performs metadata-only capability preparation and creates only the
   private data/runtime control directories and desktop lock before leasing.
   It spawns a sterile API with identity and launch token, contains it in its
   cleanup Job Object, then writes GATE to the retained private stdin.
2. The API-owned referenced no-data Windows net.Server takes the deterministic
   SID/root lease and announces LEASED on owned stdout. All listen errors fail.
   There is no connect/adopt, PID kill, randomized fallback, unlink or handoff.
   Unix instead retains the child-only inherited flock descriptor.
3. Parent's bounded stdout parser validates version, token, root, type and
   phase from that exact child. Only then does it audit existing state,
   prepare private state directories, initialize the license and load local
   secrets. It checks child liveness between phases. Existing encrypted DBs
   without a valid local key fail before placeholders. Legacy DB names require
   explicit migration; they are not automatically moved.
4. Parent sends an allowlisted bounded CONFIG frame and START. One bounded
   stdin parser owns all phases and parent lifetime. It is not an early-returning
   iterator. It limits input to 32 KiB per buffered batch, three input frames
   and a deadline through BOUND. Parent provisioning is capped at 30 KiB.
   Wrong identity/version, malformed/out-of-phase input, EOF and timeout fail.
5. The child installs configuration, reserves and retains its loopback socket,
   sets the final listener environment, then dynamically imports the application
   and observability graph. It attaches the handler to that socket and announces
   exact token/root-bound BOUND. Parent checks the owned child and health before
   CSP and WebView creation. Stdin stays retained with the runtime-owned Child.

The desktop lock is a separate desktop-lifetime condition. The Job Object is
cleanup only. The API lease is never closed/unreferenced before process exit,
including forced failure. Its default Windows ACL is not owner-only and does
not reject remote clients. It transmits no application data and destroys
accepted connections. A foreign endpoint or retained reference can cause
denial of service, never permission to bypass the lease. Claim state-access
nonoverlap, not stronger ordering with a Windows process handle's signaled state.

## Shutdown and scope closure

Portable shutdown stops HTTP admission/drains requests, stops the scheduled
backup, blocks new DB-worker admission, observes every tracked worker's actual
exit, closes the shared DB, then exits with the lease retained. A worker result
message is not its exit. Parent EOF follows the same bounded shutdown once its
handler is installed; earlier startup loss forces exit. Broken parent stderr
cannot trigger an unhandled EPIPE ahead of this drain.

Portable attachment publication and backup snapshots copy rather than retain
hardlinks, so the next trust audit does not reject app-generated two-link
objects. Installed hardlink behavior is unchanged. Portable backup settings
cannot relocate outside the validated fixed backups root. Parent provisioning
pins DB/attachments/backups/config/log/temp paths and sets APP_DB_KEY explicitly
so a config-file key cannot silently replace the selected local-key policy.

Installed entry source remains untouched at this resumed base and retains
keyring-first selection. File-fallback parent preparation and legacy overwrite
semantics are restored separately from Portable capability writes, including
mid-flight keyring failure. No real keyring was queried. No automatic key
migration, export, deletion, rotation, reset, license bypass or format change
was added.

## Six finding dispositions

1. The old wrong GENERIC_WRITE import disappeared with the deleted ACL module.
   New native imports use Foundation and inspected locked windows-sys APIs.
   Test fixture names and root lock qualification are fixed. Windows production
   and test compilation remain an external gate, not a source-inspection pass.
2. Pathname ACL repair is replaced by the retained-handle capability. The old
   module and its repair-as-security tests are deleted. New file-adapter tests
   assert same-object update and hardlink/outside-byte preservation. They do
   not certify ancestor races or effective other-account denial.
3. API-owned exclusion and two-phase wiring replace job-close ordering as the
   authority. Real Windows Node fixtures cover collision while a worker drains.
   Actual abrupt desktop/job loss and real SQLite-worker nonoverlap still need
   native integration fixtures.
4. Installed fallback directory/write source regressions are corrected.
   Fresh-profile and mid-flight keyring-failure Rust execution is still pending.
5. Helpers select api_runtime::tests, with an exact started-file handshake.
   Unix lock inheritance uses the same child-only configuration as production.
   The Windows eventual-job-cleanup test is explicitly not an exclusion oracle.
   Rust matched-test execution remains pending.
6. CSP reconstruction retains connect-src leading whitespace while changing
   only exact expected sources. Existing exact-policy tests remain; Rust
   execution is pending. Phone 401/INVALID_PHONE_NUMBER_OR_PASSWORD assertions
   and the reviewed ws/js-yaml lock fixes remain untouched.

## Evidence and gates

The final dependency-free Windows process group ran on Node v26.13.1, libuv
1.52.1, x64: 21 cases, 20 passed, one explicit packaged-entry skip, zero failed,
native exit 0, 22.30 seconds. This includes occupied-endpoint no-adoption,
independent roots, no-data churn, wrong identity/version, EOF phases, bounded
malformed/config frames, deadline through BOUND, abrupt API exit and real
worker-exit retention before replacement can access its sentinel. The worker
fixture is not a SQLite or abrupt-desktop oracle.

Strict noEmit TypeScript checks passed for the lease, worker-lifetime and
shutdown modules, using an already installed tool in the previous read-only
tree. Rustfmt parsed lib/runtime and formatted the new capability/test modules,
exit 0. This is not Rust compilation. A focused ESLint wrapper timed out at
120 seconds before recording a native lint exit; no owned process survived
the timeout. Its empty lint log is not a pass. Failures and exact commands/
counts/durations are retained in the ignored handoff.

No dependency install, local application/Rust full build, Cargo dependency
compilation, native rebuild, package, GUI, credential, release or publication
occurred. Relevant full API graph checks are blocked by absent fresh-tree
dependencies/contracts output. New Rust tests were not run. Do not label
source implementation complete isolation or runtime-ready.

Parent owns independent architecture/security review, required local lenses,
current-head hosted verdict/CI/protection, actual Windows app/test compile,
effective other-account NTFS denial, unsupported-volume and ancestor/link/race
fixtures, shipped Node22 execution, real backup-worker crash nonoverlap, and
bounded packaged/WebView2 rapid-relaunch proof. Packaging must also establish
that dynamic-import bundling preserves sterile evaluation. No acceptance gate
is waived by this source handoff.

## Bounded correction after the 93bd8d83 security review

Correction base is `93bd8d839171c7c6f5c7362f01409677b968ccb2`. The parent
accepted two P2 findings from the independent review. The handle capability,
lease identity, storage policy and provisioning architecture remain unchanged.

The existing normal-startup integration launcher now supplies platform fixture
identity and keeps the private stdin channel alive. Its shared test helper
validates exact version/token/root and phase on owned stdout, bounds frames,
total output and startup duration, and provisions config/secrets only after
LEASED. It sends CONFIG and START, then requires BOUND before HTTP readiness.
Portable test cleanup deliberately closes stdin instead of immediately killing.
Durable users, independent roots, restart and both phone-specific HTTP 401
assertions are unchanged. Synthetic SID/root metadata and Unix control-file
inheritance are bootstrap fixtures, not filesystem trust or flock proof.

Normal Portable ApiRuntime stop and Drop now take/drop ChildStdin first, poll
for process exit for 3.5 seconds, and force the exact owned process handle only
after failure/deadline. The final reap poll is capped at 500 ms, never an
unbounded wait. The runtime retains desktop lock/job/root capability throughout
that operation. Failed OS termination is not certified as reaped: API-owned
exclusion still fails closed. Startup abort and installed shutdown keep their
separate immediate cleanup behavior. No global PID discovery/kill was added.

A native Rust test drives the real ApiRuntime::stop caller against a disposable
Node fixture using the production shutdown and worker-lifetime modules. It
asserts ordered HTTP close, actual worker-exit observation, DB-close callback
and exit. Another native case exercises the force fallback with zero injected
grace, without a scheduling race against the helper's five-second safety exit.
These Rust cases are added but not executed under the no-build boundary. The
DB-close callback marker is not SQLite/WAL or real database proof.

Dependency-free process proof exercises the same integration-launcher helper
and shutdown fixture, including forged stdout version/token/root and EOF.
Final group: Windows Node v26.13.1/libuv 1.52.1, eight passed, native exit 0,
11.69 seconds. Strict noEmit checks for the shared launcher helper passed,
7.10 seconds; focused ESLint for the helper and existing integration file
passed, native 0, 61.40 seconds. Rustfmt parsed the changed native caller,
native 0; this is not Rust compilation. The affected real-DB integration
attempt failed before collection because this isolated tree has no Vitest
configuration dependencies. Its earlier wrong-tool-path attempt is preserved
separately. No dependency installation or retry past the diagnosed missing
prerequisite occurred. The original 20-pass/one-skip lease group was not rerun
or relabeled as native/database proof.

Both findings have source corrections and focused feasible proof, not target
acceptance. Parent owns a fresh combined-delta review/test audit, native Rust
matched-test execution, actual production-entry durable HTTP integration,
shipped Node22/bundle ordering, platform fixtures and packaged/WebView gates.

## Corrections from CI run 52973250602 and current hosted findings

Correction base is `c6e63670894c8e9288dc70d9102b231d663f0f15`. CI exposed
47 API lint errors, native type inference errors and two Node test files
incorrectly collected by Vitest. These are concrete failures, not blocked
checks or successful target proof. The saved raw diagnostics remain local.

Explicit node: builtin imports replace undeclared Node globals in all new
MJS fixtures/tests. The worker exit promise is const. No lint rule or global
no-undef suppression changed. The final affected lint includes all 17 relevant
API source/fixture/test files and passes with native exit 0, 20.04 seconds.

Native corrections annotate the generated test context as Context<Wry>, the
ACE SID pointer as windows-sys PSID, and widen the u8 ACE flags before masking
the u32 INHERIT_ONLY_ACE constant. These match the inspected locked declarations.
Rustfmt parses all four changed native files. Compilation remains CI-owned.

The Node suites now use `.node.mjs` names outside Vitest's test/spec discovery.
Both existing API test and test:coverage scripts explicitly run test:node with
`&&` before their unchanged Vitest commands. Node failure therefore blocks API
acceptance and coverage consumption. The coverage validator, coverage scope,
workflow and dependency identities are unchanged. A Linux pass with Windows
cases skipped is not native Windows lease proof.

The existing bundled Node v22.14.0, libuv 1.49.2, accepts the exact strip-types,
test-concurrency and test-timeout flags. Its first group executed 29 cases with
27 passes, one failure and one skip, native exit 1. Churn had left the owner
waiting for START while another child was spawned, exceeding the fixture's
1.5-second provisioning deadline. Starting the owner before churn/collision
preserves the same no-data/exclusion oracle without widening that deadline.
The next group hit the 60-second outer timeout while worker/drain fixtures
also exceeded their startup/test deadlines. That attempt has no observed
native exit and wrapper status 124. Both failure logs are preserved. There
was no blind timeout retry or claim that Node22 proof passed.

Hosted findings PRRT_kwDORksw9M7KrVm3 and PRRT_kwDORksw9M7K3B7r were read
verbatim. The remaining raw saved-key restart assertion now trims its read
value, preserving independent root keys and persistence comparisons. Both
Portable desktop and API set Unix umask 077 before application writers/imports
or threads. Installed entry/mask behavior is unchanged. No existing unsafe
object is chmod-repaired or accepted by a relaxed trust checker.

New Unix fixtures start from default 022, invoke the production creation-mask
helper, write through the real API/desktop logging adapters and repeat the
restart audit. API also checks default config/profile fixture output and an
installed control retaining 022 behavior. Desktop checks its actual retained
root audit and uses an explicit child completion marker to prevent zero-test
success. Unix execution is unavailable on this Windows host, so these are
pending CI cases, not effective-permission proof. New API files/log directories
use creation modes filtered by the process mask; Portable attachment/backup
copies have already-audited private sources. The active update downloader
streams into a newly created file rather than copying public source modes.
WebView vendor explicit-mode/profile behavior still needs its runtime gate.

The parent owns the separate ws advisory correction. This lane changes no
workspace override, lockfile, dependency expectation or dependency design note.
All native/platform, real DB, bundled-entry and packaged acceptance gates
remain separate from these source corrections.

## Native fixture correction after CI run 52977397138

Base is `44563dd6c68abd1ee9970b04f3fcc54d402ff9b6`. Both native platforms
now compile in the supplied CI evidence. Ubuntu's unit/integration execution
passed, but Clippy failed seven warning diagnostics. Windows executed 186
unit tests with 181 passes and five failures. These are historical results
at that base, not current-head acceptance.

The obsolete pathname lock helper and its FFI are test-only, with explicit
truncate(false). BufRead is imported only for native tests. The WebKit store
identifier is macOS-only. Startup moves a locally owned lock directly into its
guard instead of overwriting an unused None. Window construction uses immutable
builder shadowing for macOS configuration. No warning suppression or storage
policy change is involved.

The four Windows file-adapter fixtures must not call production root admission
under an elevated CI token whose default owner is Administrators. They now
query actual TokenUser and create new fixture objects with the existing explicit
actual-user owner/DACL adapter. Each object still passes the normal handle
security validator before file or link assertions. This controlled adapter
fixture does not claim the process could admit a production Portable root.
No process/thread token, registry or account is changed. A separate Windows
test queries TokenOwner and asserts production current_user rejects a different
group default owner, while accepting a matching owner. Production admission
and its fail-closed elevated-token rule remain unchanged.

The normal shutdown test's discarded stderr made its Windows CI handshake
failure undiagnosable. Keep the same two-second READY deadline and real
ApiRuntime::stop cleanup oracle. Verify the fixture exists and retain up to
16 KiB of stderr, the chosen Node/path and native exit status before/after
bounded owned-child cleanup in the assertion. No timeout is widened and no
HTTP/worker/DB-close ordering assertion is removed.

One newly instrumented diagnostic ran the same raw fixture path and strip-types
arguments with the local bundled Windows Node v22.14.0. It reached READY and
recorded HTTP close, worker exit, DB-close callback and exit, native 0, 1.729
seconds. This establishes local import/path correctness only. It does not
identify why the CI child missed READY, reproduce the CI runtime, or execute
the Rust parent caller. The fifth Windows failure remains an explicit evidence
gap pending its instrumented native execution, not a guessed load explanation.
The four file-adapter corrections and Clippy cleanup also need current-head
native CI. No local Rust/dependency compilation or full Node group was run.

## Worker-readiness diagnosis after CI run 52979870137

Base is `9f6fd7395439d1041789bc3390e0cddc4e170e57`. Windows CI compiled
and ran 187 unit tests with 186 passes and only the normal-stop fixture failing.
The four file-adapter failures are no longer present at that base. Its stderr
shows Node v22.24.0/libuv 1.51.0 boot and HTTP-listened markers, but not worker
LIVE. Native status before owned cleanup is still running. The unresolved
stage is worker bootstrap/readiness, not the fixture path, import graph or
HTTP binding. This does not establish a production lifetime failure.

The old constructor, retainPortableWorker and events.once(message) calls had
no intervening await. Worker events are delivered on the parent's event loop,
so source inspection does not support a missed-message race between those
synchronous calls. events.once also rejects an error event, but not a clean
worker exit before the requested message. The fixture now installs explicit
online/error/exit/message handlers, requires the literal LIVE message, and
rejects early exit or unexpected messages. Monotonic phase times and inherited
execArgv distinguish delayed bootstrap, eval failure and successful readiness.
Production worker tracking, HTTP/worker/DB-close ordering and all timeouts are
unchanged. A real worker is still required, never a fabricated readiness flag.

One allowed diagnostic under the exact local bundled Node v22.14.0, libuv
1.49.2, inherited --experimental-strip-types. It observed worker CREATED at
19.2 ms, ONLINE at 277.8 ms, literal LIVE at 283.4 ms and exit code 0 at
322.2 ms. The process reached READY and all original cleanup markers, native
exit 0, 1.689 seconds, under an eight-second outer cap. This does not reproduce
CI v22.24.0 or prove whether its worker was delayed, errored or exited. No full
Node group, native compilation or CI rerun followed this diagnostic.

The remaining question is whether that CI worker reaches ONLINE and literal
LIVE, and at what time, before the unchanged two-second fixture-init deadline.
A future instrumented native run must answer it before attributing the failure
to load or changing a timeout.

The parent reviewed and approved a stage-specific test design in this task.
The native fixture now has a four-second hard initialization budget measured
from before spawning Node. Real HTTP binding plus literal worker LIVE remain
required before READY and before calling the real ApiRuntime::stop. Measure
stop separately and assert it stays below the unchanged 3.5-second grace plus
500 ms force/reap bound. Assert the complete case stays below nine seconds,
allowing four seconds initialization, four seconds stop and one second overhead.
Owned-process cleanup remains bounded on initialization failure.

The ordered HTTP close, actual worker exit, DB-close callback and final exit
markers remain the independent oracle. The old two seconds mixed cold
Node/module/HTTP/worker setup with prerequisites of the operation under test;
they were neither the production fifteen-second startup contract nor its
3.5-second stop contract. No production timeout changed. This reviewed test
budget does not establish why CI v22.24.0 missed READY or prove a load cause.
Only parser/lint checks follow the approved change; the one authorized targeted
case is not rerun to obtain a green result. Current-head native CI must pass
before the Windows failure can be called fixed.

## Owner-authorized disposable Windows acceptance fixtures

Base is `2e9be4a270be7034e82eed5c86352174af324957`. The owner explicitly
authorized one temporary ordinary account on a disposable GitHub Windows
runner and finishing the existing PR693 when all gates pass. This supersedes
the older acceptance-path note's separate-PR/account-consent proposal. It does
not authorize local account creation, credentials, publication by this worker,
policy relaxation or missing native proof. Mode remains High-assurance,
focused-local / CI-final-enforced from historical strict-rule evidence; new
head CI and protection are parent-owned gates.

The new native module is compiled only for Windows tests. Its two helpers are
ignored during ordinary crate tests, then one exact required CI invocation
runs the parent explicitly. Both parent and child require the explicit opt-in,
GITHUB_ACTIONS=true, RUNNER_OS=Windows and RUNNER_ENVIRONMENT=github-hosted.
No local invocation or token/account API execution was performed by this lane.
The existing full Rust test command stays intact. A separate one-minute
Windows step invokes a saved PowerShell runner, preserves cargo's native exit,
and requires exactly one passing test plus its completion oracle. Zero matched
tests or a missing prerequisite fails rather than silently passing.

The runner process may have an elevated group default owner, intentionally
rejected by production. The fixture duplicates its primary token and changes
TokenOwner only on that new token to its actual TokenUser. It launches one
isolated native test process with CreateProcessWithTokenW. The runner's token,
users, groups, registry and privileges are not changed. An explicit minimal
Unicode environment carries opt-in/attempt metadata and SystemRoot, never
credentials. The child must pass unchanged production current_user and full
TrustedPortableRoot::prepare plus state audit. A new fixture directory under
SystemRoot is the only path whose ACLs it creates or adjusts. If any shared
ancestor is rejected, the required test fails before account creation. No
shared ancestor is rewritten and no fabricated root admission is substituted.

One unique account name is reserved after confirming it does not exist. The
child creates an ordinary USER_PRIV_USER/UF_NORMAL_ACCOUNT identity with a
cryptographically random password held only in memory. It logs on that account,
erases the UTF-16 password buffer and scopes impersonation to a RAII guard.
Actual OpenThreadToken TokenUser must match the new account SID and differ from
the owner; CheckTokenMembership must show it is not an administrator. A control
file outside the private data root deliberately grants read/traverse rights and
must be readable under that identity. Kernel read and write opens of admitted
secret/profile files must each fail with ERROR_ACCESS_DENIED. After reverting,
the owner checks original secret/profile bytes and security descriptors.
No password or secret bytes are included in diagnostics or environment.

Account cleanup is attempted by the child's guard on unwind and explicitly
checked on success. The parent also owns final deletion of only this verified
unique attempt namespace after its child exits or is terminated. Child work
has a 45-second deadline and a five-second forced-reap cap, inside the
60-second CI step. Account APIs are synchronous native calls; the outer step
is the independent wall-clock boundary, not a claim that a kernel call is
preemptible. Cleanup failure is a test failure, never successful acceptance.
No existing account, shared group, machine policy or profile is modified or
deleted. Profile loading is not requested.

Owned path oracles require accepted case aliases to retain RootId, reject a
hardlinked file without changing outside bytes/security, reject a native
directory symlink/reparse ancestor, reject unsafe DELETE_CHILD ancestors and
reject permissive existing descendants unchanged. A deterministic barrier
attempts renaming the already-pinned admitted root and requires native denial.
That same-owner mechanical pin test is not confidentiality against hostile
same-user code. The cross-account oracle is separate. Only the supported
symbolic-link tag is exercised here, not every Windows reparse tag or all
possible replacement interleavings.

Real unsupported-volume proof remains a prerequisite boundary. If CI already
supplies TUARI_EXISTING_NON_NTFS_FIXTURE, the module independently queries its
filesystem name, requires it is not NTFS, then asserts production refusal and
no added state children. It never mounts, formats or creates a volume. When
no such path exists, the parent prints UNSUPPORTED_VOLUME_UNPROVEN explicitly.
A green account/path case does not close the real exFAT/FAT gate or authorize
merge by itself. WebView/process-profile, packaged startup and real DB/crash
lifetime gates also remain separate.

Permitted local proof is static only. Workflow/runner guards have source-backed
Node tests; parser and offline no-dependency Cargo metadata checks do not
execute Windows APIs, create accounts, prove denial or compile the native
fixture. This commit requires independent review and actual required hosted
Windows execution before any cross-account or filesystem acceptance claim.

### Pre-account native prerequisite correction

The independent b040f1ec safety review found one P2: native symlink creation
was first attempted after the account lifecycle. The fixture now creates and
verifies its real owned directory symlink, target sentinel bytes and target
security after production admission but before password generation/NetUserAdd.
It passes that retained fixture into the later path oracles rather than
creating it after account mutation. Missing symlink capability therefore fails
before account creation. No privilege, production policy, cleanup path or
existing denial/preservation assertion changed. A red-first source-order guard
protects the call-before-account contract; it is not native execution proof.
UNSUPPORTED_VOLUME_UNPROVEN and all target acceptance gates remain unchanged.

## Linux stored POSIX ACL rejection

Base is `faea3abfabbef1dba95548000a64815128e7576f`. The parent approved
only the Linux P1 correction after reading the hosted finding and the
source-backed ACL/lease diagnosis. The Windows predictable-pipe availability
P2 remains open; no nonce, pipe DACL, naming or lease-lifetime workaround is
included in this change.

Linux platform::validate now queries system.posix_acl_access on every opened
object and system.posix_acl_default on opened directories using libc fgetxattr
on that same File descriptor. A size-only query avoids reading or allocating
ACL contents in production. Every nonnegative return, including zero, rejects
unsupported stored ACLs. Only return -1 with ENODATA establishes accepted
absence. EINTR, EOPNOTSUPP/ENOTSUP, access errors, unexpected returns and all
other errors fail closed without retries, pathname fallbacks or ACL repair.
The already narrow ext/XFS/Btrfs filesystem selection is unchanged.

Because the hook is in the existing same-handle validator, prepare checks each
ancestor before opening/creating the next component, the data root before
runtime/control creation, directory() before later state creation, audit before
consumers, and private file operations before reading or truncating. Existing
ACLs are never removed, normalized or changed by rejection. All stored access
ACLs are unsupported, even named-user rights currently masked to zero; private
mode bits alone are not substituted for that policy. Ordinary inode-mode-only
objects with no ACL xattrs remain supported. Unix umask077 stays additional
creation policy rather than evidence that no inherited ACL exists.

Locked libc0.2.183 provides the exact Linux fd syscalls. Linux UAPI version2
ACL xattrs have a little-endian version header and tag/permission/id entries.
The general getxattr documentation allows ENODATA for inaccessible attributes;
the trusted local Linux POSIX-ACL VFS path has no ordinary DAC read restriction
and returns ENODATA for absence after its LSM hook. Other permission/LSM errors
are not swallowed. No protection against a kernel deliberately hiding metadata
is claimed.

Three Linux-only real-kernel tests were written before the implementation.
They establish an actual no-ACL production prepare/state baseline under a
fresh owned HOME child, then use fsetxattr on disposable owned handles. No
shared ancestor, /tmp ACL, account, setfacl tool or global umask is modified.
One valid default ACL leaves the parent0700 but must block prepare before
runtime or child-root creation. A named-user access ACL with MASK0 leaves a
0700 ancestor but must still be rejected. A similar0600 file ACL must block
production secret read/update and audit before mutation. Each syscall must
actually succeed and read back the kernel-stored ACL; unsupported setup fails
the fixture instead of skipping or mocking a successful result. Independent
assertions preserve bytes, modes, entry lists, identity and xattr snapshots.

This Windows host cannot execute those Linux cases, and no local native
compile/build is authorized. Their runtime red/green and target syscall/error
proof remain required in Linux CI; parser checks do not replace them. No new
dependency identity, Windows account-fixture change, CI change or production
Windows behavior is included. Parent independently reviews the narrow delta
before publication. P2 and all other native/volume/packaged gates remain open
unless their own evidence establishes acceptance.

### Windows prerequisite failure diagnostics

CI53014979847 compiled the account helpers and passed187 normal Windows tests,
but the required child exited101 after the pre-prepare phase marker. Its exact
prepare Result was missing: the child already requests libtest --nocapture,
but CreateProcessWithTokenW uses CREATE_NO_WINDOW with default STARTUPINFOW,
without configured stdout/stderr handles. Disabling libtest capture does not
create a reliable output channel to the parent's CI log.

The test-only child now handles the actual production prepare Err explicitly
and writes a private owned diagnostic before failing. It contains only stage,
relative ancestor depth and an allowlisted policy reason or numeric OS error;
raw paths, tokens, passwords and ACL/security payloads are withheld. Unknown
reasons remain withheld rather than dumping arbitrary errors. The parent reads
phase/error files with a16KiB cap and includes the sanitized prepare diagnostic
in its existing failure assertion after normal account cleanup. No production
admission, ACL grammar, root location, lease, CI retry or test prerequisite is
changed. The real offending component/reason is still unproven until this
changed diagnostic executes; no safe alternate runner volume is established.

### One combined runner-prerequisite metadata observation

CI53016756582 answered the first diagnostic: Windows root-ancestor-depth3
fails the existing untrusted-rights rule before any account/password. With the
standard fixture layout that is the volume root, not the newly owned leaf.
The same CI's three Linux ACL tests fail their production baseline on a stored
default-ACL query at a HOME ancestor, before their real fsetxattr negatives.
The query size is absent. Neither platform established the required denial or
ACL-negative proof. No safe alternative volume/path is established.

The parent authorized one combined test-only metadata correction before an
architectural/fixture-policy decision, not another policy relaxation. A small
thread-local test collector is enabled only around the actual fixture prepare
call. Windows instruments the existing rejected ordinary-allow ACE branch
using the already queried same-open-object DACL. It records only the rejected
ACE's principal category UNTRUSTED, supported kind, inheritOnly and fixed
rights booleans: create-file/directory, delete-child/object, content/metadata
write, write-DAC/owner, generic-write/all and unknown bits. No SID, raw mask,
ACL payload or path is retained. It distinguishes a create-files-only grant
from DELETE_CHILD; it is not an effective-rights solver or whole-DACL report.
The actual production rejection is unchanged. Capture is begun only in the
already opted-in Windows fixture, before account creation.

Linux's existing same-fd production size queries have a cfg(test) observation
hook recording access/default kind, numeric size and errno only for return-1.
No extra native query, payload read or path is added. The fixture enables
capture only around baseline prepare, writes the failure metadata to a new
owned private log, then still fails. This answers whether the already checked
ancestor query was positive, zero or an error. Kernel/VFS documentation says
normal ACL absence is ENODATA; no unsupported-zero-as-absence rule is added.

The test collector stores component counts only, converts them to relative
ancestor depths and caps output at32 rows/16KiB. CREATE_NEW private fixture
files refuse overwrite; the existing Windows parent16KiB read cap remains.
Pure tests check output bounds and create-file versus delete-child categories;
they are native-test source only until target execution. Local Node source
guards and parser checks do not prove their runtime behavior. No consumer
state, fixture assertion, skip, account cleanup, dependency/CI identity, Linux
acceptance predicate or Windows lease/P2 protocol is changed.

After this changed-head observation, an unacceptable stock-runner ancestor
requires an explicit policy or legitimate fixture-provision decision, not more
diagnostic loops, shared ACL repair, guessed fixture relocation or synthetic
admission. The Windows availability P2 and owner compatibility decision remain
open. Actual detailed native rights/query-size causes remain pending CI.

## Approved ancestor-policy and isolated Linux fixture decision

Base is bb82210d. The parent approved the full ancestor-policy-decision.md
reassessment after CI53018935849 proved the rejected Windows ancestor ACE
contained directory-create only, while Linux /home had default ACL size44
and / had absent access/default ACLs. This is the explicit policy/fixture
decision after bounded observation, not another metadata-only CI retry.

Windows's existing validator now adds only the named FILE_ADD_SUBDIRECTORY
right when the actual object is a nonprivate directory ancestor. SAFE_READ
itself is unchanged. FILE_ADD_FILE remains rejected; the0x4 append-data alias
on regular files and every untrusted nonzero private-object grant still fail.
DELETE_CHILD/DELETE, security/owner/metadata writes, generic-write/all and
unknown bits remain excluded. The ordinary allow-ACE grammar, actual owner,
SID bounds, inherit-only handling, reparse/type/link/volume and no-share-delete
pins remain unchanged. Missing private roots still use atomic CreateDirectoryW
with explicit actual-user protected DACL and are opened/validated before
runtime or consumers. Existing objects are never repaired or adopted on a
creation collision. This admits creation of a different child, not replacement
of an existing pinned component; deliberate precreation can still deny startup.

The existing opted-in Windows native fixture now runs owned ancestor native
regressions before account creation: safe existing and missing production
roots beneath read/traverse+directory-create-only grants, stable identity,
retained-root rename refusal, prepare_state/audit and new-object protected
actual-user descriptor validation. Forbidden mutation bits and FILE_ADD_FILE
remain negatives; unsupported deny ACE shape also rejects. Private root/state
and regular-file append aliases reject unchanged; secret/outside bytes and
security remain preserved. Within the existing ordinary-account impersonation,
the attacker really creates a private owned child under that creation-only
ancestor. After reverting, production root admission and traversal through it
must fail owner checks; atomic creation of the already-occupied name must fail
without adoption, runtime creation or descriptor/byte/identity changes. This
is not an executed race proof or availability guarantee. No local ACL/account
operation ran on this Windows machine.

Linux production ACL policy is unchanged. A saved CI-only Python standard-
library helper requires disposable hosted Linux/nonroot identity and existing
sudo -n. It chooses a never-existing /tuari-acl-<uuid> single-component root,
uses nonrecursive mkdir0700 then exact chown only on that new directory, and
passes a dedicated test environment variable rather than changing HOME.
Tests require this variable on hosted Linux, validate absolute/direct-root
shape, owner/type/private mode, then still use actual production prepare/state
and the same ACL absence/volume baseline before any fsetxattr fixture setup.
Missing setup, unsafe root or inherited ACL is failure, not skip or repair.
The ordinary full Rust command remains unchanged and required.

The parent separately authorized final sudo -n rmdir of only the recorded
exact empty attempt root. The helper records device/inode/uid/gid in a new
private state file. An always-run cleanup verifies path shape, state file,
root identity/owner/mode/non-symlink/non-mount/emptiness. It removes only owned
contents unprivileged through no-follow directory descriptors with depth64,
10000-entry and5-second bounds; foreign owners/devices/mounts or identity
changes fail. Only then may sudo rmdir -- exact-empty-root run, never recursive
privileged deletion or permission broadening. Cleanup errors retain the record
and remaining fixture for disposable-runner disposal and fail the step. Partial
setup failure also leaves its unique owned directory for runner disposal.
No shared ancestor ACL, volume mount/format, dependency, account policy, Linux
permission rule or lease/P2 protocol changes. These native/sudo/ACL fixtures
remain unexecuted locally. Target CI must prove them; source guards and parsers
are not substitutes. Independent security/test review and all other gates,
including open Windows availability P2, still precede acceptance.

### Complete isolated-child assertion capture

CI53022480816 proved Windows production root and state admission now pass,
but the child failed within later pre-account setup. No source-established
cause distinguishes secret/control setup, ACL helpers, symlink prerequisite,
new ancestor regression or failed NetUserAdd. The parent approved one complete
localization channel instead of more generic phase markers.

Only the explicitly opted-in isolated acceptance child installs a panic hook,
after preopening a new actual-user private CREATE_NEW child-failure.json.
The hook never inspects or formats panic payloads or invokes another hook.
It records fixed numeric source category/line/column, stage, operation, status
kind/status and lastNativeErrorHintNotCause. Fixed u32 formatting writes
straight to the held file with no panic-message/JSON payload allocation and
less than512 bytes. A first-failure atomic guard and try_lock prevent recursive
hook writes/deadlock; all hook IO is fallible best effort. It does not modify
the production process hook or ordinary test-suite hooks.

Every assertion/unwrap after installation has a static location, including
nested pre-account prerequisites and later account/denial/cleanup code. Stage
codes identify admission/state, secret/profile/control/ACL setup, reparse,
ancestor regressions, password generation, account creation/logon, impersonated
denial, owner preservation, account deletion and final path oracles. Exact
Win32 boolean and status-return APIs in test helpers record numeric results
immediately; Set/GetSecurityInfo and account APIs do not mislabel stale
GetLastError as their returned status. Success0 is not an error cause. For
unwrapped Rust assertions or IO, the location remains authoritative and the
separate last-native-error field is explicitly only a possibly stale hint.
No arbitrary raw error, path, SID, token, password, descriptor or data appears.

The parent reads the new file using the existing16KiB cap after its original
child stop/account cleanup, then includes it in the already failing exit
assertion. Pure formatter and source guards check numeric schema, bounds,
first-failure/no-payload hook and channel wiring; native hook execution remains
pending CI. RevertToSelf abort/OS process termination are not converted into
panic success; absent diagnostic is still failure. Deadlines, symlink/account
prerequisites, production security policy, lease/P2 protocol and all old
oracles remain unchanged. If the next actual result identifies an unsupported
prerequisite, stop diagnostic looping for the explicit fixture/policy choice.

### Verify installed negative-fixture rights before rejection claims

CI53024613794 localized the child failure to the forbidden-ancestor loop's
production-refusal assertion, stage9. Operation100/status0 means descriptor
query succeeded, not an admission cause. It does not identify which loop case.
A source-established fixture defect is the missing independent assertion that
SetSecurityInfo actually retained the intended World grant before expecting
production refusal. No production bypass or specific MAXIMUM_ALLOWED cause is
established by that log.

The parent approved a minimal actual-DACL readback oracle and per-case codes,
not removal of a negative or a new security policy. Each case now has stage
900+index, opens its owned ancestor once, queries that exact handle's installed
DACL, validates ordinary supported active allow ACEs, identifies World through
EqualSid and aggregates all active World masks. Inherit-only ACEs are excluded
from an active-ancestor grant; malformed/unsupported fixture shapes fail.
Generic-write/all input may be represented by documented FILE_GENERIC_WRITE
or FILE_ALL_ACCESS concrete rights, not necessarily unchanged generic bits.
Every genuine forbidden case and the separate MAXIMUM_ALLOWED request-flag
boundary remain. There is no guessed replacement unknown bit or skipped case.

Before production prepare, the oracle asserts the relevant installed grant
was retained. Numeric fixtureGrantRetention reports0=not-observed,1=absent,
2=retained within the existing bounded capture. A failed retention assertion
is explicitly a fixture precondition failure, not a production-rejection or
bypass claim. After the unchanged expected refusal, the held object identity
and descriptor must remain unchanged. Raw masks/SIDs/security descriptors are
never logged. Pure oracle/source guards are added; actual readback/negative
execution remains pending CI, with installed windows-sys declarations checked
but no local native compiler/security operation. Root cause stays unknown
until a concrete case and installed-rights observation are available. P2 and
all production predicates/prerequisites/account cleanup remain unchanged.

### Correct the observed MAXIMUM_ALLOWED request-flag boundary

CI53064673021 at5c0ce663 established case909/index9 failed before production
prepare because installed World grants lacked the requested0x02000000 bit.
The preceding nine real forbidden-grant cases passed both readback retention
and production rejection. This is an observed fixture precondition defect,
not a production bypass or universal claim that every Windows kernel strips
this request flag. Primary ACCESS_MASK documentation identifies MAXIMUM_ALLOWED
separately from ordinary specific/standard file permissions.

The parent approved a test-only correction: retain all nine genuine file,
delete, metadata/security and generic-write/all negatives unchanged. Move the
request flag to its own same-owned-handle readback boundary. If retained, the
existing production validator must reject and create no child. If absent,
independently require the entire active installed World grant is a subset of
known read/traverse plus directory-create, with directory-create actually
present; any other bit fails. Only then require actual production admission,
new-private descriptor protection, prepare_state/audit and stable root identity.
Both branches preserve ancestor descriptor/identity and outside sentinel bytes
and descriptor. No arbitrary unknown permission or blanket skip is introduced.

A pure test rejects dangerous/reserved bits in the independent stripped-rights
oracle; it does not fabricate a kernel-stored unknown right or substitute for
production native proof. A red-first source guard requires both request-flag
outcomes and actual readback. Production policy, deadlines, accounts/cleanup,
Linux/CI fixtures, dependencies and lease/P2 protocol are unchanged. Existing
CreateWellKnownSid calls retain the reviewed null_mut arguments. New target
execution remains pending independent review and CI; no local native operation
or compiler was run. P2 availability remains open.

### Query membership through the already validated thread token

At e381f347, CI53066586125 passed the ancestor/request-flag setup and created
the ordinary account, then failed CheckTokenMembership(NULL, Administrators)
with ACCESS_DENIED while impersonating. OpenThreadToken(GetCurrentThread(),
TOKEN_QUERY, OpenAsSelf=TRUE) had already succeeded and its actual TokenUser
matched the attacker. This is a fixture token-query failure before private
file denial, not evidence that denial or the full account test passed.

Primary Microsoft CheckTokenMembership documentation requires an impersonation
token handle with TOKEN_QUERY. NULL selects the current thread token implicitly;
OpenThreadToken's OpenAsSelf controls which security context opens that token.
The test now passes the existing validated effective handle instead of asking
for another implicit open. It additionally queries TokenType through that same
handle and requires TokenImpersonation. The administrator result must still
be false. No reversion, privilege grant or account elevation occurs: the same
RAII impersonation scope encloses control read, attacker-owned precreation and
all actual secret/profile ACCESS_DENIED attempts. Production policy, cleanup,
permissions, deadlines and lease/P2 are unchanged. A red-first source guard
protects handle/type/scope wiring; parser/static checks are not target native
execution. Current-head CI still must establish membership and real denial.

### Skip verbatim drive prefixes before ancestor opens

CI53068851035 at8dc27e44 reached the explicit cross-account-denial/control/
preservation/account-deleted milestone, then failed the uppercase canonical
case-alias prepare assertion. This proves that earlier native account scope
separately, not overall fixture or packaged acceptance. The actual alias
prepare Result was not captured in that run.

A source-established path-walk bug explains a supported failure path: Rust's
Windows Prefix::is_drive matches ordinary Disk only; VerbatimDisk therefore
has an implicit root, and Windows is_absolute uses has_root plus prefix.
Consequently bare verbatim drive prefixes are considered absolute before a
RootDir is pushed. The old loop used only is_absolute to skip prefixes and
could open a prefix-only handle instead of the volume root. Primary Rust1.92
path.rs and sys/path/windows.rs were read; target execution remains distinct.

The production walk now uses a small private advance_ancestor seam which
pushes each component but explicitly skips Component::Prefix before opening.
Ordinary and verbatim drive RootDir and all full components still undergo
unchanged owner/DACL/reparse/volume validation and retained-handle pins. The
initial Disk/VerbatimDisk-only grammar is unchanged; no string stripping,
case normalization, symlink following or namespace broadening is introduced.
A pure Windows path regression calls that actual production seam for DOS,
verbatim and uppercase-verbatim inputs and requires the first openable path
is the full volume root, never a bare prefix.

The real uppercase alias still must prepare and share RootId. New assertions
preserve root descriptor, original secret bytes and outside sentinel/security.
If a later alias prepare Err remains, reuse the existing bounded sanitized
prepare formatter/private CREATE_NEW error channel instead of losing its
reason or logging a raw path/payload. This fixes the demonstrated source bug,
not a claim that the uncaptured CI error was independently observed. Native
alias/full-fixture proof remains pending current-head CI. Account cleanup,
production security policy, lease/P2 and all other acceptance gates remain.

## PR693 build-only owner-test artifact route

Base is fb597f9d. Parent reports all16 checks, hosted5/5 and required native
Windows acceptance passed on that head, with UNSUPPORTED_VOLUME_UNPROVEN still
explicit. Those results do not authorize merge or packaged runtime acceptance.
The owner authorized an exact-PR-source Portable artifact for a later planned
trial, not a release/tag/main promotion. This new CI-only route is separate
from unchanged normal required CI and its acceptance job.

Inspection found no reusable packaged Windows app in normal CI. The Build job
runs Linux web/API only; the Windows encryption job builds sidecar/proof, not
a release Tauri executable. A remote Windows production build is necessary for
the actual Portable/WebView trial gap. The route reuses the existing Alpha
build sequence read from origin/main as control-reference evidence: frozen
install, shared contracts, existing SQLCipher proof tests, desktop build and
portable:only. It does not modify or dispatch that main-only release workflow.
No local build or dependency installation is authorized or performed.

The new pull_request workflow runs only same-repository PR693 when relevant
Desktop/API/web/contracts/build/workflow paths change. It checks out the full
immutable PR head SHA, never the merge SHA, with persisted credentials off.
Contents-read is its only declared permission. There is no release/tag,
write-token scope, secret input, deployment environment, main dispatch or
privileged pull_request_target. A45-minute Windows job and per-step bounds
limit execution; newer PR runs cancel superseded runs. All five actions use
full commit hashes resolved from their existing official identities/tags.
No new package identity or build-approval change is introduced.

The artifact is always UNVERIFIED and unsigned. SQLCipher proof tests, exact
copied-runtime encryption proof inside build-portable.mjs, real production
build, Windows Shell ZIP check, clean exact checkout and staged byte/hash
validation must all succeed before upload. No error suppression or diagnostic
upload of a failed package is used. The default Tauri build may create an NSIS
file, but this route never launches/registers/uploads it. Only the Portable ZIP
and identity manifest enter the new isolated runner-temp upload directory.

The parent approved omitting the incompatible legacy installer-smoke from
this build-only route. That script expects the old fixed API_PORT/env handoff
and launches the app directly under the runner's default owner context. It is
not a valid new Portable protocol/production-admission smoke without a separate
design. Running it knowingly invalid would not establish runtime evidence.
The workflow and manifest explicitly record smokeOutcome=skipped and
LEGACY_SMOKE_NOT_APPLICABLE_NEW_PORTABLE_PROTOCOL, with
acceptance=unverified-owner-test-only. No existing required smoke or acceptance
job is changed, skipped or made nonblocking. Build success is not smoke success.

The manifest distinguishes source/build/packaging-proof SHA from workflow SHA
and event merge SHA. It records repository, PR, run/attempt URL, workflow content
hash, ZIP name/SHA256/size, actual bundled Node22 version/hash/size and API entry
hash/size. The stager requires exact event/head identity and no tracked-source
mutation before packaging evidence. It refuses reused output directories,
multiple ZIP candidates, symlink/hardlinked/empty files, changed ZIP bytes,
wrong source names and any uploaded file beyond ZIP+manifest. It checks the
staged manifest against its strict unverified policy schema and rereads the
ZIP digest after copying. A whole-ZIP hash covers all bundled runtime bytes;
component hashes aid owner inspection, not signed provenance or acceptance.

Focused tests use tiny non-application fixture bytes and validate identity,
merge-SHA/fork rejection, tamper/name/size/hash/schema/runtime/status rejection
and read-only pinned workflow boundaries. They do not execute a native build,
installer, application, token/account operation or security test. Actual CI
artifact generation, image/toolchain availability and owner download/hash
verification remain pending. The parent must verify exact asset identity and
plan a legitimate native admission context before any runtime owner trial.

Windows predictable-pipe availability P2 remains OPEN and unchanged pending
the owner's fresh-root/protocol compatibility decision. No FAT/exFAT volume
was created, formatted or mounted. A future real unsupported-volume fixture
requires separate safe provisioning authority and remains a gate. WebView,
packaged startup/rapid relaunch, DB/crash lifetime, current-head hosted/CI and
effective protection also remain independent gates. This workflow grants no
runtime verification, publication, release or merge waiver.

### Bind artifact validation and reads to one opened descriptor

The independent60fcfe08 artifact review found one P2: pathname lstat followed
by a separate open could hash a replacement symlink target. The manifest had
the same check/read pattern. Both now share a small private bounded file-read
routine, not a new configurable filesystem framework.

Before reading any bytes, compare bigint lstat identity/metadata with fstat
of the opened descriptor and a second pathname lstat. Require regular,
non-symlink, single-link, nonempty objects with a stable nonzero inode and a
bounded safe size. Unix opens add O_NOFOLLOW/O_NONBLOCK; Windows does not claim
those flags prevent following. On Windows a replaced target may be opened,
but its descriptor/path identity must match before any byte is read. Changes
fail closed. Hash and manifest reads use that exact descriptor, count bytes
against the validated size, then require matching descriptor/path identity,
mode/link/size and nanosecond modification/change timestamps after reading.
Manifest remains bounded32KiB; hashing keeps1MiB chunks and safe-integer size.

Focused tests inject only the open/read operations at the real OS seam. They
swap an owned regular path for a real symlink where supported. Without Windows
symlink privilege, the injected open returns the real outside descriptor that
following would produce. Actual fstat/lstat checks and reads are not mocked.
Both digest and manifest cases must reject with zero reads of outside bytes.
Other tests mutate file size or replace the path during reads and require
failure, and oversized manifests fail before reading. Small ordinary temporary
file fixtures do not execute applications, builds or native security operations.

Malicious same-user code remains outside the broader trust guarantee; these
checks do not claim an atomic Windows pathname lock or prevent later changes
after validation/upload. They close the reviewed read/hash binding error and
keep changed input from successful staging. Workflow permissions/source
identity/UNVERIFIED policy and every normal acceptance gate remain unchanged.

### Account for verified build formatting without abandoning source identity

ArtifactCI53074920788 built the application and passed Portable/Shell proofs,
but staging's post-build git-clean assertion rejected four tracked generator
outputs. Parent confirmed exactly Cargo.toml, runtime package.json, and desktop/
windows schema JSON. No other generated path is exempt.

Before any install/build, require exact clean event HEAD and an unchanged git
index, then snapshot fingerprints of ALL tracked files, including empty files,
using the descriptor-bound reader. Save an exclusive runner-temp receipt with
the original four generator texts. After build require the same HEAD/index and
tracked path list. Every non-generator input must keep its exact bytes. Changed
Cargo must retain complete TOML semantics, config version0.1.0 and empty managed
features. Parse it through the existing Python >=3.11 stdlib tomllib, never a
new parser package or unsafe comment/whitespace tokenizer. Missing tomllib fails
the runner prerequisite. Sidecar package output must equal the exact existing
build-sidecar JSON.stringify serialization. Both schemas must retain complete
canonical JSON semantics; unknown semantic changes fail, not an arbitrary
allowlist or OUT_DIR file claiming itself as independent truth.

The source-backed writers are locked tauri-cli2.10.1 manifest rewriting and
serialization, tauri-build2.5.6/tauri-utils2.8.3 schema generation, and the tracked
sidecar script. This scope permits no version/debug-feature semantic change,
no new generated paths, dependency mutation or source restore. The reviewed
main Alpha route has no reusable robust transform validator; it is unchanged.

Manifest now requires a validated transform receipt: source SHA, all-input
fingerprint/count, bounded four-path before/after digests and validator kind,
plus actual Cargo/runtime-config digests. Staging rechecks that receipt through
the strict manifest schema. Unknown changes prevent upload and emit bounded
static semantic-rejection reasons without dumping generated payloads. Snapshot
reads remain bounded and descriptor-bound; no malicious same-user immutability
claim or post-validation atomicity promise is added.

Tests prove formatting-only Cargo/JSON and exact runtime serialization succeed,
while source edits, versions/features, unknown paths, generated semantics and
missing manifest receipts reject. No local build/install/native operation ran.
The strict schema equivalence can still reject a newly observed genuine
semantic regeneration; that requires an explicit reviewed decision, not a
second blind exemption. UNVERIFIED runtime status and all other gates remain.

### Anchor staging to committed Git objects, not a writable receipt

The independent9a6b14a9 review found a P1: a build subprocess could rewrite the
runner-temp snapshot and changed files together, redefining its own baseline.
The receipt is now output evidence only. At staging derive the complete path
set, modes, blob IDs and original contents directly from the exact immutable
PR head supplied by the workflow expression. Use git --no-replace-objects
ls-tree/cat-file, reject symlinks/submodules/nonregular inputs, verify each blob
ID against its ordinary Git blob digest, and derive source-input hashes/count
from these committed bytes. Mutable index or receipt data cannot authorize a
new path, source change or generator original.

Working binary bytes must match exactly. The only checkout normalization is
LF/CRLF equivalence on strict round-trippable UTF8 text without NUL, never Git
working-tree filters, arbitrary whitespace or invalid-text replacement. The
same four bounded generator validators now compare against HEAD originals.
Version/features, unknown paths and schema semantics remain fail closed.

An immutable inline workflow step checks the expected full SHA, runs Git fsck
without replacements, reads that commit's stager blob and writes it exclusively
to a fresh runner-temp directory before execution. It does not execute a
build-mutated working-tree stager; this helper has only Node builtin imports.
The cwd remains the source checkout, and the expected source/workflow/run
values come from per-step workflow context, not the old receipt. No absolute
malicious concurrent same-user/system-executable protection is claimed.

Regression tests use tiny owned Git repositories. They rewrite tracked source
or Cargo/schema originals and forge matching on-disk receipt digests/text;
staging must still reject against committed objects. Correct format transforms
and strict LF/CRLF checkout equivalents still pass. A focused red run against
the preserved9a6b14a9 helper demonstrates the receipt attack; no local build or
native security operation runs. UNVERIFIED and every runtime/merge gate remain.

### Make workflow-context authority literal and reconstruct the event

The d6f77858 review held publication over SHA/event authority. Its claim that
GITHUB_ENV overrides an explicit step.env value was overstated: step-level
values have higher precedence. This change does not present that hypothetical
override as an observed GitHub exploit. The old mutable event-file dependency
and implicit metadata sourcing still warranted an explicit authority boundary.

Both prebuild and staging inline steps now embed the PR head, repository/head
repository, workflow/merge SHA, run/attempt and runner-temp context directly
from safe workflow expressions. They validate SHA/numeric/repository syntax,
assert corresponding environment values agree, then exclusively create a fresh
outside-checkout minimal event JSON with read-only mode before Git fsck/show
or execution. No title/body/arbitrary PR text enters executable source. The
committed stager receives expected context as a JSON argument and a rebuilt
child environment. Its binder rejects source/workflow/run/output disagreements
and replaces any old event path with the new trusted event. Staged manifest
metadata and output location use that reconstructed context, not build claims.

Committed Git baseline and four transform validators are unchanged. Tests
forge SHA/run/output environment and a mutable event file; mismatches reject
or the old file is ignored in favor of the fresh expected event. Source guards
require both literal inline contexts, environment agreement and fresh event
creation before Git. These tests verify code wiring, not GitHub precedence by
simulation. No absolute protection against concurrent same-user/system binary
replacement is claimed. Workflow permissions, UNVERIFIED status and all
runtime/unsupported-volume/P2/merge gates remain unchanged.

### Validate the exact trusted setup-node binary copy

ArtifactCI53080208786 identified the next source-backed transform: the tracked
Node22.14 executable differs from setup-node22's current22.24 executable.
Existing build-sidecar.mjs copies process.execPath into bin/node.exe. This is
an intentional toolchain input, not authority to replace arbitrary binaries.
The parent approved only this fifth named transform.

A new inline step immediately after pinned setup-node captures version,
platform/architecture, full executable SHA256 and byte size before any project
helper/install/build code. It hashes the same opened descriptor with before/
after metadata and byte-count checks, and publishes validated scalar GitHub
step outputs. Both trusted bootstrap bodies embed these outputs as literal
expected context, validate them before Git/show/exec and pass them through the
explicit authority argument. A writable receipt/environment or post-build
process.execPath cannot redefine the trusted runtime identity.

Only the exact tracked bin/node.exe may now transform when its actual SHA256
and size match the captured trusted setup-node output. All other binaries and
source inputs stay strict. The committed original binary digest and transformed
digest are recorded with validation trackedbinary-copied-from-trusted-setup-node.
The manifest includes expected setup-node version/platform/arch/hash/size in
runtime and transform evidence. The duplicate packaged Node must match that
hash/size BEFORE execution; only then may --version run and must agree with
the captured version. No arbitrary executable is run to discover its version.

Focused tests accept an exact tiny fixture copy and reject forged binary,
expected digest/size/version. Source guards require capture before project
code, literal step-output contexts and digest validation before execution.
These unit/source tests do not independently prove GitHub step-output provenance;
actual capture/transform compatibility still needs target CI. The original
four semantic validators are unchanged; no schema allowance is preemptively
added. Workflow permissions, UNVERIFIED/runtime-skipped policy and all other
gates remain unchanged. No local build/binary download/native operation ran.

### One bounded rename-metadata observation

ArtifactCI53082400631 passed the copied-runtime SQLCipher proof and observed
its owned process close0, then candidate-directory rename failed EPERM through
the existing four attempts. Staging was not reached; this is not evidence
against the trusted Node identity gate. Source inspection found no duplicate
real Portable build in desktop build followed by portable:only. Actual handle,
attribute or concurrent destination cause remains unproven; no retry expansion
or guessed publication workaround is included.

The parent approved one existing JSON-only diagnostic observation. Set the
builder's existing TUARI_PORTABLE_DIAGNOSTICS_DIR to a unique runner-temp
run/attempt directory. Do not invoke the WPR packaging wrapper. If that package
step fails and its exact existing failure JSON exists, reduce it to bounded
allowlisted metadata before upload. Raw report stays runner-local. The summary
contains candidate/destination roles and existence/directory/read-only/reparse
booleans before proof/before rename/after failure, allowlisted error code and
numeric errno, fixed file-owner query status and at most32 numeric PIDs with
candidate-resource roles. No absolute path, command line, app/process name,
raw error message, data, credentials or full descriptor is uploaded.

Only the sanitized <=16KiB JSON is uploaded on actual package failure plus
successful summary creation. Missing/invalid diagnostics do not turn the
package failure into success. The default success-only ZIP/proof/staging steps
remain blocked after failure; no ZIP/ETL/WPR trace or broad wildcard is added.
No permissions or retry/deadline changes. Restart Manager covers explicit
files, not directory handles; an empty owner list does not prove no handle.
A passing subsequent rename is not a retrospective root-cause finding.
Focused sanitizer/source guards check redaction/selection/failure boundaries.
No local native packaging/handle query ran. Parent fresh review precedes one
changed-head evidence run; P2/volume/runtime/merge gates remain unchanged.
