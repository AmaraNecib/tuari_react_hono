# Portable storage isolation

## CI dependency correction

PR 693's first audit failed on three high-severity advisories in existing lock branches: ws GHSA-rx28-c24h-x234 and GHSA-w7p6-25gg-jppr, and js-yaml GHSA-2xrw-5p2q-h55j. Preserve the audit gate. Update only the affected compatible major lines to ws 8.23.2 and js-yaml 4.3.3, with matching lock and regression expectations. Other low/moderate advisory branches are not silently represented as fixed.

The parent vetted both exact versions against official registry identity, integrity, release history, maintainers, weekly downloads, OSV, deps.dev and GitHub advisory queries. Both have long upstream release histories, one listed maintainer and no registry provenance attestation. ws 8.23.2 was published December 9, 2026; js-yaml 4.3.3 on December 6. Weekly downloads were 416,264,943 and 374,487,446 respectively. All three advisory sources returned no advisories for the selected exact versions. Neither manifest has install/postinstall hooks. These signals do not prove safety. No new tool/package family is introduced. The parent regenerated the lock offline with scripts disabled; only these two package identities and their references changed.

The security regression first failed on the old js-yaml version, then passed 6/6 after the lock correction. A fresh independent combined-delta review and current-head CI remain required before publication/merge.

## Redesign milestone, not shipping acceptance

Base: `24d184f8276a86d62aee588e1b43cae974e4001b`. Worktree:
`D:/worktrees/tuari_react_hono/t3-ab85cfe9-c3c95140392b48ab`.
Branch: `portable-real-isolation-sol`. Tier: High-assurance.
The reachable risks are secret disclosure through replaced filesystem objects
and overlapping API state access after desktop death.

The parent supplied `focused-local / CI-final-enforced`, citing historically
observed ruleset 26837184 with strict CI acceptance from app 15368 and no bypass.
The checked-in activation document remains pending. Neither that historical
observation nor this local work proves current protection or current-head CI.

The parent approved a bounded first milestone after the Windows reassessment.
This milestone is deliberately not publishable. Production Portable startup
fails explicitly before application state access. It does not fall through to
the previous unsafe startup. The Windows handle capability, parent provisioning,
worker shutdown and platform proof remain unfinished.

## Accepted policy

Support only local persistent-ACL storage, initially NTFS, under a trusted
pinned ancestor chain. App-private objects must belong to the actual token
user. Reject public/shared paths, unsafe ACLs, network storage, unsupported
volumes, reparse points, hardlinks and failed identity/security queries.
Reject existing unsafe state unchanged. Do not repair its ACLs recursively.

Administrators, hostile same-user code and offline readers are outside the
confidentiality guarantee. Node's default named-pipe ACL is not owner-only.
The lease carries no bytes or commands and immediately destroys connections.
Foreign access or retained references can cause denial of service. Never
connect to, adopt, rename around, or kill a purported owner of an occupied
lease. No auto-relocation, profile reset, key migration/export/deletion/rotation,
license bypass or encryption-format change is authorized.

## Vocabulary and module interface

- `PortableRootId` identifies an open filesystem object by volume serial and
  full FILE_ID_INFO. A pathname, PID, launch token or session is not an identity.
- `TrustedPortableRoot` will retain validated ancestor/root handles and own
  bounded auditing and same-handle private-secret operations. It is not
  implemented in this milestone. No boolean string-safe substitute is added.
- The desktop lock covers desktop lifetime. The API lease covers API state
  access lifetime. The Job Object provides cleanup, not crash exclusion.
- The startup token binds announcements from one owned child's stdout. It
  does not authenticate a pipe peer or establish filesystem trust.

`portable-lease.ts` owns the Windows no-data lease and a single bounded stdin
parser. Its interface accepts a trusted identity and private streams, then
returns only `announceBound(port)` after GATE, CONFIG and START. It exports no
lease-close operation. Encoding validation is not SID ownership validation:
only the future desktop capability may supply this identity.

The deletion test places name derivation, first-instance binding, retention,
input limits, state transitions and control-channel failure handling in this
module rather than duplicating those constraints across application callers.

## Implemented behavior

The protocol uses newline-delimited JSON with version 1, token and rootId in
every input frame. GATE acquires the Windows pipe before LEASED. CONFIG permits
only the explicit startup setting allowlist and string values without NUL.
START returns the session only after installing those values. BOUND includes
the same token/root and a nonzero port.

One parser remains attached for the parent's lifetime. It does not use an
early-returning async iterator or destroy stdin at the first gate. Limits are
32 KiB per buffered input batch, three input frames and a startup deadline
through BOUND. Unknown fields/settings, malformed frames, identity mismatch,
wrong ordering, EOF, channel errors and occupied leases fail closed. The caller
must exit on rejection. After START, channel loss or deadline failure currently
forces process exit. Integrating graceful request/backup/DB drain is still
required before production use.

The retained referenced net.Server uses a deterministic flat pipe name with
binary-SID hex, volume serial and file ID. Node/libuv supplies first-instance
creation. No random name, stale PID discovery, filesystem socket unlink or
lease handoff exists. Accepted sockets receive no data. The lease is never
closed or unreferenced by application code; OS process exit ends its lifetime.

`index.ts` is now a small entry that rejects Portable mode before importing
the application graph. Installed startup dynamically loads
`installed-entry.ts`, whose bytes match the previous `index.ts` exactly.
This preserves installed startup code, including existing unresolved defects;
it does not establish installed runtime acceptance. Packaged bundler evaluation
order remains a separate gate.

The desktop entry rejects detected Portable layout before generating context,
taking a root lock, preparing WebView data, or entering the old sidecar path.
Layout detection checks only the executable/runtime files. Existing unsafe
Portable functions remain unreachable through normal startup, not silently
certified as secure. Remove them as their handle-based replacements land.

## Required next implementation

1. Replace pathname ACL repair with RAII-pinned `TrustedPortableRoot`.
   Walk local-volume ancestors with OPEN_REPARSE_POINT and no share-delete.
   Query owner/DACL, reparse tags, persistent ACL support, canonical operational
   path and full identity from handles. Reject untrusted replacement rights,
   including parent DELETE_CHILD. Use a narrow documented allow-ACE grammar.
   New private objects use explicit actual-user DACLs under trusted parents.
2. Split desktop startup into metadata-only preparation/desktop lock, sterile
   spawn and job assignment, GATE, exact owned-child LEASED validation,
   post-lease validation/provisioning, START, exact BOUND validation and health.
   Retain the private stdin handle. Do not restore secret env construction
   before leasing. Re-enable Portable only after this sequence is complete.
3. Route Portable secrets and remembered bearer tokens through retained
   capabilities. CREATE_NEW or validated OPEN_EXISTING only; validate owner,
   ACL, regular-file type and link count before reading/truncating through that
   same handle. Do not change installed keyring-first/file-fallback policy.
4. Audit all existing state read-only before consumers start, with a documented
   10,000-object / 5-second budget or an independently justified finite limit.
   Include data/runtime, secrets, logs, temp, config, updates, WebView, projects,
   attachments, backups and SQLite DB/WAL/SHM/journal siblings. Reject unsafe
   existing state and budget exhaustion without mutation.
5. Integrate dynamic Portable application loading only after provisioning,
   retained loopback reservation and exact readiness. Join backup workers and
   close DBs before exit without releasing the lease early. On Unix retain
   flock using child-only pre_exec duplication of a CLOEXEC descriptor; never
   globally clear CLOEXEC or unlink stale sockets. Keep macOS unverified until
   actual execution.

## Six reviewed findings remain open

1. Windows production/test unresolved names, including GENERIC_WRITE's module
   and helper fixture/lock names, are unchanged. Actual application/test
   compilation remains blocked locally by the explicit no-compile boundary.
2. The pathname ACL architecture is not repaired or accepted. It is behind the
   explicit Portable startup refusal pending complete capability replacement.
3. Windows parent-crash exclusion is not closed. The new independently tested
   API lease is one required mechanism, not integrated desktop crash proof.
4. Installed fallback directory preparation and existing-write regressions are
   unchanged. Preserve legacy installed semantics in a separately verified fix.
5. Rust helper selectors still need api_runtime::tests and explicit matched-test
   startup handshakes. These Node helpers are real spawned fixture processes;
   they do not certify those Rust tests.
6. CSP exact whitespace regression is unchanged. Preserve the directive's
   whitespace or deliberately normalize it without changing other policy.

Phone login's HTTP 401 and INVALID_PHONE_NUMBER_OR_PASSWORD expectations and
the reviewed ws/js-yaml fixes remain untouched. No earlier clean-review claim
supersedes these findings.

## Proof and remaining gates

The dependency-free Node process tests cross the production lease/parser
interface using disposable temporary roots, independent sentinels and real
Windows pipe collisions. Each owned helper has a 4.5-second kill deadline and
each test a 5-second maximum. The outer Node test group has a 60-second budget.
No real profile, keyring, credential, GUI, SQLite binding or new package is used.

Executed runtime is Windows Node v26.13.1, libuv 1.52.1, x64. This is not Node22
or packaged-runtime proof. Test names and logs distinguish parent stdin EOF,
API abrupt exit and collision from the still-missing abrupt-desktop/worker
nonoverlap oracle. The production Portable entry has a real child-process
test asserting the explicit unsupported error and an empty disposable state
directory.

Exact commands, native exits, counts, durations and failure logs live in the
ignored local handoff. Typecheck/lint dependencies are absent in this fresh
tree and were not installed. Rust compilation and clippy are not attempted
under the parent's disk/scope restriction. Source inspection is not execution.

Before any readiness claim: complete the next implementation, fix all six
findings, obtain independent current-head reviews and Windows compile/runtime
proof, run the exact shipped Node22 binary, test effective other-account NTFS
denial and unsupported volumes, verify ancestor replacement/hardlink/outside
byte preservation, and test abrupt desktop loss through real backup activity.
Also retain installed fallback, encrypted-existing-DB/no-local-key,
plaintext-trial, no-Portable-keyring and exact CSP regressions. Unix and macOS
need their own execution. WebView2 rapid relaunch/profile lifetime and packaged
dynamic-import order remain later authorized gates. CI acceptance, hosted
verdict and effective protection are separate parent-owned gates.
