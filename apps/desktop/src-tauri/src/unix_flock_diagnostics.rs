//! Test-lock diagnostics only; no unlock, retry or acquisition policy.
pub(super) fn category(errno: Option<i32>) -> &'static str {
    match errno {
        Some(value) if value == libc::EWOULDBLOCK || value == libc::EAGAIN => "contention",
        Some(_) => "syscall_error",
        None => "unknown",
    }
}
#[test]
fn actual_errno_classifier_distinguishes_contention_from_other_errors() {
    assert_eq!(category(Some(libc::EWOULDBLOCK)), "contention");
    assert_eq!(category(Some(libc::EAGAIN)), "contention");
    assert_eq!(category(Some(libc::EBADF)), "syscall_error");
    assert_eq!(category(Some(libc::EINTR)), "syscall_error");
    assert_eq!(category(None), "unknown");
}
