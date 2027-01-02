# Anonymous inherited helper readiness

Base8c98c6e547cf515c51dc13a2f1b081bc79c6c168. Exclusive tree D:/worktrees/tuari_react_hono/t3-ab85cfe9-c3c95140392b48ab. Fixture-only replacement authorized after the marker publication/cleanup review spiral. Local source/parser checks only; actual channels/children/Rust builds run CI-final after parent review. Production startup, security and timeouts are unchanged.

## Why replace files

Original CI53147162413 read an empty marker because existence preceded std::fs::write completion. Subsequent atomic publication fixed that protocol but grew pathname ownership/cleanup machinery with a check-unlink replacement race. Remove all marker paths, rename APIs, identity/reservation/cleanup code and filesystem tests. Do not claim random temp names are private or build another ACL subsystem for a fixture.

## Small interface and ownership

Parent constructs one anonymous channel: Unix std UnixStream::pair with reader nonblocking; Windows documented CreatePipe with NULL security attributes creates noninheritable endpoints. Existing Rust Command Stdio transport gives only the writer to the exact spawned child. Parent keeps the reader in its local scope, drops Command and its retained writer copy promptly after spawn, and never consumes or replaces child stdout. Locked windows-sys gains only System_Pipes for CreatePipe/PeekNamedPipe, no package/version/SDK or ACL helper.

In the explicit sleeping_child subprocess path only, take ownership of inherited stderr, write/flush one original-test-name plus random32hex nonce plus actual PID newline frame, then close the writer before original stdout signal and five-second sleep. It is safe only because this exact subprocess owns that endpoint and does not otherwise write stderr afterward; production stderr is untouched. Parent accepts exact frame plus EOF, so partial/multiple/trailing diagnostics or wrong name/nonce/PID do not pass. Provenance comes from the inherited writer, not trusting an arbitrary connectable peer's PID string. Hostile same-user process handle theft is outside the fixture contract.

Reads have a128-byte accumulator limit. Unix returns WouldBlock/Interrupted as pending. Windows PeekNamedPipe reads no more than available bytes with one reader, errors on excess and treats broken pipe as EOF. No unbounded read, reader thread/join or new deadline. Parent checks child liveness and uses the unchanged two-second initialization deadline after spawn; only exact frame+EOF commits readiness. Every failure/assertion panic crosses initialize_helper_with, which stops/waits only the passed Child and preserves original diagnostic/panic. Reader closes after success or after child cleanup on unwind; no filesystem cleanup exists. Success returns child ownership unchanged. Original zero-duration readiness operation/stdout observers/Unix inherited-lock configuration stay unchanged.

## Tests and honesty

Five Rust tests replace seven marker-specific tests: every possible frame split is pending until complete; wrong name/nonce/PID, coalesced/trailing data, oversize, pending/EOF/read-error and cleanup dispatch; wrong/excess-frame cleanup; panic/success ownership; actual anonymous nonblocking channel frame/EOF integration. No sleeps/stdout snapshots decide them. All are authored but uncompiled/unexecuted locally under the no-native/build rule. Existing live-child readiness and lock tests remain target integration oracles. Node source guards are supplementary.

No local native channel/process/security/account/profile/token/ACL operation, builds/install/downloads/GUI/children/publication. Production prefix is compared against base after LF/CRLF normalization; dedicated kernel/coordinator/workflow/locks remain unchanged. Material CI after fresh review must establish Windows handle inheritance, EOF/close and real-child behavior. No current-head acceptance/merge claim. Actual WebView remains FAIL-CLOSED; LPAC, pipe P2, unsupported-volume and kernel/platform gates remain separate.
