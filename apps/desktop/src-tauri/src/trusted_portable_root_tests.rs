//! File-adapter fixtures isolate same-handle preservation. They do not prove
//! the ancestor policy or effective denial to another account.
use super::*;

fn private_file_adapter_fixture() -> TrustedPortableRoot {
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
