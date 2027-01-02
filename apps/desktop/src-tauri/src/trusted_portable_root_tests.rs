//! File-adapter fixtures isolate same-handle preservation. They do not prove
//! the ancestor policy or effective denial to another account.
use super::*;

#[cfg(unix)]
#[test]
fn portable_log_permission_child() {
    if std::env::var_os("TUARI_PERMISSION_CHILD").is_none() {
        return;
    }
    unsafe {
        libc::umask(0o022);
    }
    crate::install_portable_creation_mask(false);
    assert_eq!(
        unsafe { libc::umask(0o022) },
        0o022,
        "installed mask is unchanged"
    );
    crate::install_portable_creation_mask(true);
    assert_eq!(unsafe { libc::umask(0o077) }, 0o077);
    let root = private_file_adapter_fixture();
    let logs = root.path.join("logs");
    let mut sink = crate::event_sink::EventSink::new(logs.clone());
    sink.emit(
        "info",
        "permission fixture",
        None,
        chrono::Local::now().fixed_offset(),
    )
    .unwrap();
    root.audit_existing()
        .expect("app-created log descendants are private on restart audit");
    drop(sink);
    let mut reopened = crate::event_sink::EventSink::new(logs);
    reopened
        .emit(
            "info",
            "permission restart",
            None,
            chrono::Local::now().fixed_offset(),
        )
        .unwrap();
    root.audit_existing()
        .expect("reopened desktop logger preserves private output");
    let marker = std::env::var_os("TUARI_PERMISSION_MARKER").expect("owned parent supplied marker");
    std::fs::write(marker, "PRIVATE_LOG_RESTART_CHECKED").unwrap();
}

#[cfg(unix)]
#[test]
fn portable_default_022_logging_restart_uses_private_creation_mask() {
    use std::process::{Command, Stdio};
    let marker =
        std::env::temp_dir().join(format!("tuari-permission-marker-{}", rand::random::<u64>()));
    let mut child = Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "trusted_portable_root::tests::portable_log_permission_child",
            "--nocapture",
        ])
        .env("TUARI_PERMISSION_CHILD", "1")
        .env("TUARI_PERMISSION_MARKER", &marker)
        .stdout(Stdio::null())
        .stderr(Stdio::inherit())
        .spawn()
        .expect("spawn isolated process-wide mask fixture");
    let deadline = Instant::now() + Duration::from_millis(4500);
    loop {
        match child.try_wait().unwrap() {
            Some(status) => {
                assert!(status.success());
                break;
            }
            None if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(10)),
            None => {
                let _ = child.kill();
                panic!("isolated permission fixture exceeded deadline");
            }
        }
    }
    assert_eq!(
        std::fs::read_to_string(marker).expect("exact child ran its fixture"),
        "PRIVATE_LOG_RESTART_CHECKED"
    );
}

// This fixture tests same-handle file operations, not production root/token
// admission. Explicit owner+DACL creation is valid for the actual TokenUser
// even when this CI process's default object owner is Administrators.
#[cfg(windows)]
fn fixture_user_and_default_owner() -> (String, String) {
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Authorization::ConvertSidToStringSidW;
    use windows_sys::Win32::Security::{GetTokenInformation, TokenOwner, TokenUser, TOKEN_OWNER, TOKEN_QUERY, TOKEN_USER};
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};
    struct LocalSid(*mut u16);
    impl Drop for LocalSid {
        fn drop(&mut self) { unsafe { LocalFree(self.0.cast()); } }
    }
    let mut raw = std::ptr::null_mut();
    assert_ne!(unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut raw) }, 0);
    let token = unsafe { OwnedHandle::from_raw_handle(raw) };
    let query = |class| {
        let mut size = 0;
        unsafe { GetTokenInformation(token.as_raw_handle(), class, std::ptr::null_mut(), 0, &mut size); }
        assert!(size > 0 && size <= 65536, "bounded token fixture query");
        let mut buffer = vec![0_u64; (size as usize + 7) / 8];
        assert_ne!(unsafe { GetTokenInformation(token.as_raw_handle(), class, buffer.as_mut_ptr().cast(), size, &mut size) }, 0);
        let sid = if class == TokenUser {
            unsafe { (*buffer.as_ptr().cast::<TOKEN_USER>()).User.Sid }
        } else {
            assert_eq!(class, TokenOwner);
            unsafe { (*buffer.as_ptr().cast::<TOKEN_OWNER>()).Owner }
        };
        let mut text = std::ptr::null_mut();
        assert_ne!(unsafe { ConvertSidToStringSidW(sid, &mut text) }, 0);
        assert!(!text.is_null());
        let text = LocalSid(text);
        let mut length = 0;
        while unsafe { *text.0.add(length) } != 0 { length += 1; }
        String::from_utf16(unsafe { std::slice::from_raw_parts(text.0, length) }).unwrap()
    };
    (query(TokenUser), query(TokenOwner))
}

#[cfg(windows)]
#[test]
fn production_token_admission_keeps_rejecting_a_group_default_owner() {
    let (user, owner) = fixture_user_and_default_owner();
    if owner != user {
        assert!(platform::current_user().unwrap_err().contains("actual-user default owner"));
    } else {
        assert_eq!(platform::current_user().unwrap(), user);
    }
}

fn private_file_adapter_fixture() -> TrustedPortableRoot {
    #[cfg(windows)]
    let user = fixture_user_and_default_owner().0;
    #[cfg(not(windows))]
    let user = platform::current_user().expect("actual fixture user");
    let path =
        std::env::temp_dir().join(format!("tuari-private-adapter-{}", rand::random::<u64>()));
    platform::create_dir(&path, &user).expect("create explicitly private fixture");
    let file = platform::open(&path, false, false, false).unwrap();
    platform::validate(&file, &path, &user, true, true).unwrap();
    let root = TrustedPortableRoot {
        id: platform::identity(&file).unwrap(),
        path,
        user,
        pins: Mutex::new(vec![file]),
        state_prepared: std::sync::atomic::AtomicBool::new(false),
    };
    root.directory(Path::new("runtime/secrets"), true).unwrap();
    root.state_prepared
        .store(true, std::sync::atomic::Ordering::Release);
    root
}

#[test]
fn private_file_adapter_preserves_existing_secret_and_updates_same_object() {
    let root = private_file_adapter_fixture();
    root.write_secret("desktop-bearer-token", "first").unwrap();
    let path = root.path.join("runtime/secrets/desktop-bearer-token");
    let original = platform::open(&path, false, false, false).unwrap();
    let identity = platform::identity(&original).unwrap();
    root.write_secret("desktop-bearer-token", "second").unwrap();
    assert_eq!(
        root.read_secret("desktop-bearer-token").unwrap().as_deref(),
        Some("second\n")
    );
    assert_eq!(platform::identity(&original).unwrap(), identity);
    assert_eq!(
        platform::identity(&platform::open(&path, false, false, false).unwrap()).unwrap(),
        identity
    );
}

#[test]
fn hardlinked_existing_secret_is_rejected_before_outside_bytes_change() {
    let root = private_file_adapter_fixture();
    root.write_secret("app-db.key", "outside-original").unwrap();
    let secret = root.path.join("runtime/secrets/app-db.key");
    let outside = root.path.join("outside-fixture-copy");
    std::fs::hard_link(&secret, &outside).unwrap();
    assert!(root.read_secret("app-db.key").is_err());
    assert!(root
        .write_secret("app-db.key", "must-never-appear")
        .is_err());
    assert_eq!(std::fs::read(&outside).unwrap(), b"outside-original\n");
    assert_eq!(std::fs::read(&secret).unwrap(), b"outside-original\n");
}

#[test]
fn audit_rejects_hardlinked_descendant_without_mutation() {
    let root = private_file_adapter_fixture();
    root.write_secret("app-db.key", "original").unwrap();
    let path = root.path.join("runtime/secrets/app-db.key");
    std::fs::hard_link(&path, root.path.join("copied-name")).unwrap();
    assert!(root.audit_existing().unwrap_err().contains("link"));
    assert_eq!(std::fs::read(&path).unwrap(), b"original\n");
}

#[test]
fn capability_rejects_path_escape_before_file_access() {
    let root = private_file_adapter_fixture();
    assert!(root.read_secret("../outside").is_err());
    assert!(root.write_secret("app-db.key/alternate", "never").is_err());
    #[cfg(windows)]
    assert!(root.write_secret("app-db.key:stream", "never").is_err());
    assert!(!root.path.join("outside").exists());
}
