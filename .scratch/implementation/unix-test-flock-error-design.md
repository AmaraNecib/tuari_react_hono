# Unix test-lock error disambiguation only

Base273a0421eff1be11f49718d3f31cd3e0ab74ff40. Parent authorizes diagnostic-only test helper correction, no lock policy. High-assurance lifetime context; source/parser locally, native CI-final. NO MERGE.

The cfg(test) acquire_portable_instance_lock helper now captures raw_os_error immediately after failed Unix flock, before logging. A pure classifier distinguishes EWOULDBLOCK/EAGAIN contention from other syscall errors and unknown errno. Best-effort fixed category/presence/errno output contains no root path or owner identifier. Existing returned already-open wording and failure remain unchanged. This is not a production lock implementation change.

The failing context test saves only dev/ino values from its already-held File metadata before dropping the guard, without cloning or retaining a new lock reference. Only if immediate reacquire fails, it reads bounded fixed-path metadata and emits identity-known/same-identity booleans, never raw dev/ino/path. This is before/after path identity evidence, not atomic proof of the exact failed opened inode. Missing/reparse metadata remains unknown. Original failure and immediate assertion remain; no retry, polling, sleep, unlock, fd/CLOEXEC/pre_exec or Drop change.

The proposed transient fork-held OFD remains a hypothesis. Actual errno/holder and Windows child-entry cause remain unknown. The parent subsequently reported original-image Windows launch still hangs; this commit does not address that or claim DLL cause resolved. Pure actual classifier tests are authored, not locally executed. Source guards and Rust parser only, no package manager/native child/flock/security/build operation. Parent reviews exact delta and coordinates one changed-head CI only; source then freezes.
