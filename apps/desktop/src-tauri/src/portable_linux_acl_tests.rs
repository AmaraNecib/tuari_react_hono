//! Actual Linux kernel ACL fixtures. No setfacl/libacl, shared path mutation,
//! ACL repair or simulated successful syscall is used here.
use super::*;
use std::os::fd::AsRawFd;
use std::os::unix::fs::MetadataExt;

const DEFAULT_ACL: &[u8] = b"system.posix_acl_default\0";
const ACCESS_ACL: &[u8] = b"system.posix_acl_access\0";

fn acl(entries: &[(u16, u16, u32)]) -> Vec<u8> {
    // Linux UAPI posix_acl_xattr_header(version=2), then little-endian
    // tag/permission/id entries. A non-named entry uses ACL_UNDEFINED_ID.
    let mut bytes = 2_u32.to_le_bytes().to_vec();
    for (tag, permission, id) in entries {
        bytes.extend_from_slice(&tag.to_le_bytes());
        bytes.extend_from_slice(&permission.to_le_bytes());
        bytes.extend_from_slice(&id.to_le_bytes());
    }
    bytes
}

fn xattr(file: &File, name: &[u8]) -> Vec<u8> {
    let mut bytes = vec![0u8; 4096];
    let size = unsafe {
        libc::fgetxattr(
            file.as_raw_fd(),
            name.as_ptr().cast(),
            bytes.as_mut_ptr().cast(),
            bytes.len(),
        )
    };
    assert!(
        size >= 0,
        "real ACL fixture readback failed: {}",
        std::io::Error::last_os_error()
    );
    assert!((size as usize) <= bytes.len());
    bytes.truncate(size as usize);
    bytes
}

fn set_acl(file: &File, name: &[u8], bytes: &[u8]) {
    assert_eq!(
        unsafe {
            libc::fsetxattr(
                file.as_raw_fd(),
                name.as_ptr().cast(),
                bytes.as_ptr().cast(),
                bytes.len(),
                libc::XATTR_CREATE,
            )
        },
        0,
        "required real kernel ACL fixture unavailable: {}",
        std::io::Error::last_os_error()
    );
    assert_eq!(
        xattr(file, name),
        bytes,
        "kernel must store the real supplied ACL"
    );
}

fn fixture() -> (PathBuf, TrustedPortableRoot) {
    // /tmp is normally1777 and is correctly rejected by ancestor admission.
    // Use only a fresh owned HOME child and prove real production admission
    // before installing any ACL. Never change HOME or its ancestors.
    let hosted = std::env::var("GITHUB_ACTIONS").as_deref() == Ok("true");
    let home = if hosted {
        assert_eq!(std::env::var("RUNNER_OS").as_deref(), Ok("Linux"));
        assert_eq!(
            std::env::var("RUNNER_ENVIRONMENT").as_deref(),
            Ok("github-hosted")
        );
        PathBuf::from(
            std::env::var_os("TUARI_LINUX_ACL_FIXTURE_BASE")
                .expect("required provisioned private Linux ACL fixture"),
        )
    } else {
        PathBuf::from(std::env::var_os("HOME").expect("owned Linux HOME fixture prerequisite"))
    };
    assert!(home.is_absolute());
    let info = std::fs::symlink_metadata(&home).unwrap();
    assert!(info.is_dir() && !info.file_type().is_symlink());
    assert_eq!(info.uid(), unsafe { libc::getuid() });
    if hosted {
        assert_eq!(info.mode() & 0o7777, 0o700);
        assert_eq!(home.parent(), Some(Path::new("/")));
        let name = home.file_name().unwrap().to_str().unwrap();
        assert!(
            name.starts_with("tuari-acl-")
                && name.len() == 42
                && name[10..].bytes().all(|b| b.is_ascii_hexdigit())
        );
    }
    let base = home.join(format!("tuari-posix-acl-{}", crate::generate_secret(12)));
    let user = platform::current_user().unwrap();
    platform::create_dir(&base, &user).unwrap();
    let baseline = base.join("baseline");
    prerequisite_diagnostics::begin();
    let prepared = TrustedPortableRoot::prepare(&baseline);
    let diagnostic = prerequisite_diagnostics::finish(&baseline);
    let root = match prepared {
        Ok(root) => root,
        Err(_) => {
            let mut file = platform::create_file(&base.join("baseline-metadata.json"), &user)
                .expect("create only owned private baseline metadata log");
            file.write_all(diagnostic.as_bytes()).unwrap();
            file.sync_all().unwrap();
            panic!("no-ACL production prepare baseline failed; metadata={diagnostic}");
        }
    };
    root.prepare_state().unwrap();
    let mut outside = platform::create_file(&base.join("outside-sentinel"), &user).unwrap();
    outside.write_all(b"outside-original").unwrap();
    (base, root)
}

fn entries(path: &Path) -> Vec<std::ffi::OsString> {
    let mut names: Vec<_> = std::fs::read_dir(path)
        .unwrap()
        .map(|entry| entry.unwrap().file_name())
        .collect();
    names.sort();
    names
}

#[test]
fn default_acl_on_0700_root_is_rejected_before_control_or_child_creation_unchanged() {
    let (base, _baseline) = fixture();
    let user = platform::current_user().unwrap();
    let target = base.join("default-acl-root");
    platform::create_dir(&target, &user).unwrap();
    let mut sentinel = platform::create_file(&target.join("sentinel"), &user).unwrap();
    sentinel.write_all(b"root-original").unwrap();
    drop(sentinel);
    let file = platform::open(&target, false, false, false).unwrap();
    let identity = platform::identity(&file).unwrap();
    let bytes = acl(&[(1, 7, u32::MAX), (4, 7, u32::MAX), (0x20, 7, u32::MAX)]);
    set_acl(&file, DEFAULT_ACL, &bytes);
    assert_eq!(
        file.metadata().unwrap().mode() & 0o777,
        0o700,
        "default ACL does not change parent access mode"
    );
    let before = entries(&target);
    let error = TrustedPortableRoot::prepare(&target)
        .err()
        .expect("default ACL must block admission");
    assert!(
        error.contains("default POSIX ACL"),
        "wrong refusal: {error}"
    );
    // The same component as an ancestor must fail before creating a child.
    let error = TrustedPortableRoot::prepare(&target.join("new-root"))
        .err()
        .expect("default ACL ancestor must block creation");
    assert!(
        error.contains("default POSIX ACL"),
        "wrong ancestor refusal: {error}"
    );
    assert!(!target.join("runtime").exists());
    assert!(!target.join("new-root").exists());
    assert_eq!(entries(&target), before);
    assert_eq!(platform::identity(&file).unwrap(), identity);
    assert_eq!(xattr(&file, DEFAULT_ACL), bytes);
    assert_eq!(
        std::fs::read(target.join("sentinel")).unwrap(),
        b"root-original"
    );
    assert_eq!(
        std::fs::read(base.join("outside-sentinel")).unwrap(),
        b"outside-original"
    );
    assert_eq!(file.metadata().unwrap().mode() & 0o777, 0o700);
}

#[test]
fn masked_access_acl_on_0700_ancestor_is_rejected_without_repair_or_new_children() {
    let (base, _baseline) = fixture();
    let user = platform::current_user().unwrap();
    let target = base.join("access-acl-parent");
    platform::create_dir(&target, &user).unwrap();
    let file = platform::open(&target, false, false, false).unwrap();
    let other_uid = if unsafe { libc::getuid() } == 65534 {
        65533
    } else {
        65534
    };
    // Named user grants are dormant behind MASK0. Mode0700 alone looks safe,
    // but the narrow policy still rejects this stored extended access ACL.
    let bytes = acl(&[
        (1, 7, u32::MAX),
        (2, 7, other_uid),
        (4, 0, u32::MAX),
        (0x10, 0, u32::MAX),
        (0x20, 0, u32::MAX),
    ]);
    set_acl(&file, ACCESS_ACL, &bytes);
    assert_eq!(file.metadata().unwrap().mode() & 0o777, 0o700);
    let before = entries(&target);
    let error = TrustedPortableRoot::prepare(&target.join("new-root"))
        .err()
        .expect("stored access ACL must block ancestor admission");
    assert!(error.contains("access POSIX ACL"), "wrong refusal: {error}");
    assert_eq!(entries(&target), before);
    assert!(!target.join("new-root").exists());
    assert_eq!(xattr(&file, ACCESS_ACL), bytes);
    assert_eq!(file.metadata().unwrap().mode() & 0o777, 0o700);
    assert_eq!(
        std::fs::read(base.join("outside-sentinel")).unwrap(),
        b"outside-original"
    );
}

#[test]
fn masked_access_acl_on_private_file_blocks_same_handle_secret_read_and_update() {
    let (base, root) = fixture();
    root.write_secret("acl-fixture", "original-private-bytes")
        .unwrap();
    let path = root.path().join("runtime/secrets/acl-fixture");
    let file = platform::open(&path, false, false, false).unwrap();
    let identity = platform::identity(&file).unwrap();
    let other_uid = if unsafe { libc::getuid() } == 65534 {
        65533
    } else {
        65534
    };
    let bytes = acl(&[
        (1, 6, u32::MAX),
        (2, 6, other_uid),
        (4, 0, u32::MAX),
        (0x10, 0, u32::MAX),
        (0x20, 0, u32::MAX),
    ]);
    set_acl(&file, ACCESS_ACL, &bytes);
    assert_eq!(file.metadata().unwrap().mode() & 0o777, 0o600);
    assert!(root
        .read_secret("acl-fixture")
        .unwrap_err()
        .contains("access POSIX ACL"));
    assert!(root
        .write_secret("acl-fixture", "must-not-replace")
        .unwrap_err()
        .contains("access POSIX ACL"));
    assert!(root
        .audit_existing()
        .unwrap_err()
        .contains("access POSIX ACL"));
    assert_eq!(platform::identity(&file).unwrap(), identity);
    assert_eq!(xattr(&file, ACCESS_ACL), bytes);
    assert_eq!(std::fs::read(&path).unwrap(), b"original-private-bytes\n");
    assert_eq!(file.metadata().unwrap().mode() & 0o777, 0o600);
    assert_eq!(
        std::fs::read(base.join("outside-sentinel")).unwrap(),
        b"outside-original"
    );
}
