//! Opt-in disposable GitHub Windows runner only. Never invokes account APIs
//! without both CI provenance and the explicit acceptance-test switch.
use super::*;
use std::os::windows::ffi::OsStrExt;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use windows_sys::Win32::Foundation::{LocalFree, ERROR_ACCESS_DENIED, WAIT_OBJECT_0};
use windows_sys::Win32::NetworkManagement::NetManagement::*;
use windows_sys::Win32::Security::Authorization::*;
use windows_sys::Win32::Security::*;
use windows_sys::Win32::Storage::FileSystem::*;
use windows_sys::Win32::System::Threading::*;

const CHILD_NAME: &str =
    "trusted_portable_root::windows_acceptance::required_windows_acceptance_child";
const OPT_IN: &str = "TUARI_DISPOSABLE_WINDOWS_ACCEPTANCE";

// Only the isolated opted-in helper installs the hook. Numeric codes are
// immutable call-site categories, never application or panic-message data.
static FAILURE_STAGE: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
static FAILURE_OPERATION: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
static FAILURE_STATUS: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
static FAILURE_STATUS_KIND: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
// 0=not observed, 1=fixture grant absent, 2=fixture grant retained.
static FIXTURE_GRANT_RETENTION: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
fn stage(code: u32) {
    use std::sync::atomic::Ordering::Relaxed;
    FAILURE_STAGE.store(code, Relaxed);
    FAILURE_OPERATION.store(0, Relaxed);
    FAILURE_STATUS_KIND.store(0, Relaxed);
    FAILURE_STATUS.store(0, Relaxed);
    FIXTURE_GRANT_RETENTION.store(0, Relaxed);
}
fn native_bool(operation: u32, result: i32) -> i32 {
    let code = if result == 0 {
        std::io::Error::last_os_error().raw_os_error().unwrap_or(0) as u32
    } else {
        0
    };
    native_status(operation, code);
    FAILURE_STATUS_KIND.store(1, std::sync::atomic::Ordering::Relaxed);
    result
}
fn native_status(operation: u32, result: u32) -> u32 {
    use std::sync::atomic::Ordering::Relaxed;
    FAILURE_OPERATION.store(operation, Relaxed);
    FAILURE_STATUS.store(result, Relaxed);
    FAILURE_STATUS_KIND.store(2, Relaxed);
    result
}
fn native_handle(
    operation: u32,
    result: windows_sys::Win32::Foundation::HANDLE,
) -> windows_sys::Win32::Foundation::HANDLE {
    let _ = native_bool(
        operation,
        if result == windows_sys::Win32::Foundation::INVALID_HANDLE_VALUE {
            0
        } else {
            1
        },
    );
    result
}
fn source_category(file: &str) -> u32 {
    if file.ends_with("portable_windows_acceptance.rs") {
        1
    } else if file.ends_with("trusted_portable_root.rs") {
        2
    } else {
        0
    }
}
fn write_failure(
    output: &mut impl Write,
    category: u32,
    line: u32,
    column: u32,
    hint: u32,
) -> std::io::Result<()> {
    use std::sync::atomic::Ordering::Relaxed;
    // At most ten u32 decimal fields: fixed <512-byte output; formatting writes
    // directly to the preopened file, without JSON values or payload allocation.
    write!(output, "{{\"category\":1,\"sourceCategory\":{category},\"line\":{line},\"column\":{column},\"stage\":{},\"operation\":{},\"statusKind\":{},\"status\":{},\"lastNativeErrorHintNotCause\":{hint},\"fixtureGrantRetention\":{}}}", FAILURE_STAGE.load(Relaxed), FAILURE_OPERATION.load(Relaxed), FAILURE_STATUS_KIND.load(Relaxed), FAILURE_STATUS.load(Relaxed), FIXTURE_GRANT_RETENTION.load(Relaxed))
}
fn install_child_failure_capture(file: File) {
    let file = std::sync::Arc::new(std::sync::Mutex::new(file));
    let claimed = std::sync::atomic::AtomicBool::new(false);
    std::panic::set_hook(Box::new(move |information| {
        if claimed.swap(true, std::sync::atomic::Ordering::Relaxed) {
            return;
        }
        let hint = std::io::Error::last_os_error().raw_os_error().unwrap_or(0) as u32;
        let (category, line, column) = information
            .location()
            .map(|location| {
                (
                    source_category(location.file()),
                    location.line(),
                    location.column(),
                )
            })
            .unwrap_or((0, 0, 0));
        // Never inspect the panic payload or chain an arbitrary production hook.
        // try_lock and fallible IO avoid recursive panic during cleanup unwinding.
        if let Ok(mut output) = file.try_lock() {
            let _ = write_failure(&mut *output, category, line, column, hint);
            let _ = output.flush();
            let _ = output.sync_all();
        }
    }));
}

#[test]
fn failure_capture_formats_only_bounded_numeric_metadata() {
    let mut output = Vec::new();
    write_failure(&mut output, 1, u32::MAX, u32::MAX, u32::MAX).unwrap();
    assert!(output.len() < 512);
    let value: serde_json::Value = serde_json::from_slice(&output).unwrap();
    assert!(value
        .as_object()
        .unwrap()
        .values()
        .all(serde_json::Value::is_u64));
    assert_eq!(
        source_category(r"arbitrary/private/path/portable_windows_acceptance.rs"),
        1
    );
    assert_eq!(source_category("unknown/private/path"), 0);
}
fn enabled() -> bool {
    std::env::var("GITHUB_ACTIONS").as_deref() == Ok("true")
        && std::env::var("RUNNER_OS").as_deref() == Ok("Windows")
        && std::env::var("RUNNER_ENVIRONMENT").as_deref() == Ok("github-hosted")
        && std::env::var(OPT_IN).as_deref() == Ok("1")
}
fn wide(value: impl AsRef<std::ffi::OsStr>) -> Vec<u16> {
    value.as_ref().encode_wide().chain(Some(0)).collect()
}
struct Local(*mut std::ffi::c_void);
impl Drop for Local {
    fn drop(&mut self) {
        unsafe {
            LocalFree(self.0);
        }
    }
}
fn last_error(operation: &str) -> String {
    format!(
        "{operation}: native error {}",
        std::io::Error::last_os_error()
    )
}
fn token_user(token: &OwnedHandle) -> (Vec<u64>, String) {
    let mut size = 0;
    unsafe {
        native_bool(
            104,
            GetTokenInformation(
                token.as_raw_handle(),
                TokenUser,
                std::ptr::null_mut(),
                0,
                &mut size,
            ),
        );
    }
    assert!(size > 0 && size <= 65536);
    let mut bytes = vec![0_u64; (size as usize + 7) / 8];
    assert_ne!(
        unsafe {
            native_bool(
                104,
                GetTokenInformation(
                    token.as_raw_handle(),
                    TokenUser,
                    bytes.as_mut_ptr().cast(),
                    size,
                    &mut size,
                ),
            )
        },
        0
    );
    let sid = unsafe { (*bytes.as_ptr().cast::<TOKEN_USER>()).User.Sid };
    let mut text = std::ptr::null_mut();
    assert_ne!(
        unsafe { native_bool(103, ConvertSidToStringSidW(sid, &mut text)) },
        0
    );
    let memory = Local(text.cast());
    let mut length = 0;
    while unsafe { *text.add(length) } != 0 {
        length += 1;
    }
    let name = String::from_utf16(unsafe { std::slice::from_raw_parts(text, length) }).unwrap();
    drop(memory);
    (bytes, name)
}
fn process_token(rights: u32) -> OwnedHandle {
    let mut raw = std::ptr::null_mut();
    assert_ne!(
        unsafe { native_bool(105, OpenProcessToken(GetCurrentProcess(), rights, &mut raw)) },
        0,
        "{}",
        last_error("OpenProcessToken")
    );
    unsafe { OwnedHandle::from_raw_handle(raw) }
}
fn security(path: &Path, user: &str, extra: &str) {
    // Only newly created attempt-owned fixture objects may call this helper.
    let text = wide(format!("O:{user}D:P(A;OICI;FA;;;{user}){extra}"));
    let mut raw = std::ptr::null_mut();
    assert_ne!(
        unsafe {
            native_bool(
                106,
                ConvertStringSecurityDescriptorToSecurityDescriptorW(
                    text.as_ptr(),
                    1,
                    &mut raw,
                    std::ptr::null_mut(),
                ),
            )
        },
        0
    );
    let memory = Local(raw);
    let mut acl = std::ptr::null_mut();
    let mut present = 0;
    let mut defaulted = 0;
    assert_ne!(
        unsafe {
            native_bool(
                107,
                GetSecurityDescriptorDacl(raw, &mut present, &mut acl, &mut defaulted),
            )
        },
        0
    );
    assert_ne!(present, 0);
    assert!(!acl.is_null());
    let mut owner = std::ptr::null_mut();
    assert_ne!(
        unsafe {
            native_bool(
                108,
                GetSecurityDescriptorOwner(raw, &mut owner, &mut defaulted),
            )
        },
        0
    );
    assert!(!owner.is_null());
    // Open specifically for the test-owned security update, never production repair.
    let handle = unsafe {
        native_handle(
            120,
            CreateFileW(
                wide(path).as_ptr(),
                WRITE_DAC | WRITE_OWNER | READ_CONTROL,
                FILE_SHARE_READ | FILE_SHARE_WRITE,
                std::ptr::null(),
                OPEN_EXISTING,
                FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT,
                std::ptr::null_mut(),
            ),
        )
    };
    assert_ne!(handle, windows_sys::Win32::Foundation::INVALID_HANDLE_VALUE);
    let handle = unsafe { OwnedHandle::from_raw_handle(handle) };
    assert_eq!(
        unsafe {
            native_status(
                101,
                SetSecurityInfo(
                    handle.as_raw_handle(),
                    SE_FILE_OBJECT,
                    OWNER_SECURITY_INFORMATION
                        | DACL_SECURITY_INFORMATION
                        | PROTECTED_DACL_SECURITY_INFORMATION,
                    owner,
                    std::ptr::null_mut(),
                    acl,
                    std::ptr::null(),
                ),
            )
        },
        0
    );
    drop(memory);
}
fn descriptor_bytes(path: &Path) -> Vec<u8> {
    let file = platform::open(path, false, false, false).unwrap();
    let mut raw = std::ptr::null_mut();
    assert_eq!(
        unsafe {
            native_status(
                100,
                GetSecurityInfo(
                    file.as_raw_handle(),
                    SE_FILE_OBJECT,
                    OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    &mut raw,
                ),
            )
        },
        0
    );
    assert!(!raw.is_null());
    let memory = Local(raw);
    let bytes = unsafe {
        std::slice::from_raw_parts(raw.cast::<u8>(), GetSecurityDescriptorLength(raw) as usize)
    }
    .to_vec();
    drop(memory);
    bytes
}
// Declared after the account cleanup guard, so unwinding terminates/reaps
// the only possible account creator before final account deletion runs.
struct OwnedChild(OwnedHandle);
impl Drop for OwnedChild {
    fn drop(&mut self) {
        let mut code = 0;
        if unsafe { GetExitCodeProcess(self.0.as_raw_handle(), &mut code) } != 0 && code == 259 {
            unsafe {
                TerminateProcess(self.0.as_raw_handle(), 1);
            }
            if unsafe { WaitForSingleObject(self.0.as_raw_handle(), 5_000) } != WAIT_OBJECT_0 {
                eprintln!(
                    "owned acceptance child did not confirm termination; cleanup/acceptance failed"
                );
            }
        }
    }
}
struct AttemptAccount {
    name: Vec<u16>,
    created: bool,
}
impl AttemptAccount {
    fn delete(&mut self) {
        if self.created {
            let status =
                unsafe { native_status(121, NetUserDel(std::ptr::null(), self.name.as_ptr())) };
            assert!(
                status == 0 || status == NERR_UserNotFound,
                "attempt-owned account cleanup failed: {status}"
            );
            self.created = false;
        }
    }
}
impl Drop for AttemptAccount {
    fn drop(&mut self) {
        if self.created {
            let status =
                unsafe { native_status(121, NetUserDel(std::ptr::null(), self.name.as_ptr())) };
            if status != 0 && status != NERR_UserNotFound {
                eprintln!("attempt-owned account cleanup native status={status}");
            }
        }
    }
}
struct Password(Vec<u16>);
impl Drop for Password {
    fn drop(&mut self) {
        for unit in &mut self.0 {
            unsafe {
                std::ptr::write_volatile(unit, 0);
            }
        }
    }
}
struct Impersonation;
impl Impersonation {
    fn enter(token: &OwnedHandle) -> Self {
        assert_ne!(
            unsafe { native_bool(110, ImpersonateLoggedOnUser(token.as_raw_handle())) },
            0
        );
        Self
    }
}
impl Drop for Impersonation {
    fn drop(&mut self) {
        if unsafe { RevertToSelf() } == 0 {
            std::process::abort();
        }
    }
}

#[test]
#[ignore = "Requires explicit disposable GitHub Windows runner account authorization"]
fn required_windows_native_acceptance() {
    assert!(
        enabled(),
        "required Windows acceptance needs explicit disposable github-hosted opt-in"
    );
    let started = Instant::now();
    let attempt = format!("tuari{}", crate::generate_secret(6));
    let mut cleanup = AttemptAccount {
        name: wide(&attempt),
        created: false,
    };
    let mut existing = std::ptr::null_mut();
    let exists =
        unsafe { NetUserGetInfo(std::ptr::null(), cleanup.name.as_ptr(), 0, &mut existing) };
    if !existing.is_null() {
        unsafe {
            NetApiBufferFree(existing.cast());
        }
    }
    assert_eq!(
        exists, NERR_UserNotFound,
        "refuse an existing or unverifiable account name before claiming cleanup ownership"
    );
    // Duplicate is scoped to this one child. Never alter the runner process
    // token, registry, group membership or the production default-owner rule.
    let original = process_token(TOKEN_QUERY | TOKEN_DUPLICATE);
    let mut raw = std::ptr::null_mut();
    assert_ne!(
        unsafe {
            DuplicateTokenEx(
                original.as_raw_handle(),
                TOKEN_ALL_ACCESS,
                std::ptr::null(),
                SecurityImpersonation,
                TokenPrimary,
                &mut raw,
            )
        },
        0
    );
    let token = unsafe { OwnedHandle::from_raw_handle(raw) };
    let (user_buffer, _) = token_user(&token);
    let owner = TOKEN_OWNER {
        Owner: unsafe { (*user_buffer.as_ptr().cast::<TOKEN_USER>()).User.Sid },
    };
    assert_ne!(
        unsafe {
            SetTokenInformation(
                token.as_raw_handle(),
                TokenOwner,
                (&owner as *const TOKEN_OWNER).cast(),
                std::mem::size_of_val(&owner) as u32,
            )
        },
        0,
        "{}",
        last_error("scoped duplicate TokenOwner")
    );
    // Explicit Unicode environment avoids implicit profile-environment rules
    // in CreateProcessWithTokenW. It contains no generated password or runner
    // credentials, and does not mutate the parent's global environment.
    let mut variables = std::collections::BTreeMap::from([
        ("GITHUB_ACTIONS", "true".to_string()),
        ("RUNNER_OS", "Windows".to_string()),
        ("RUNNER_ENVIRONMENT", "github-hosted".to_string()),
        (OPT_IN, "1".to_string()),
        ("TUARI_NATIVE_ACCOUNT_ATTEMPT", attempt.clone()),
        (
            "SystemRoot",
            std::env::var("SystemRoot").expect("Windows system directory"),
        ),
    ]);
    if let Ok(path) = std::env::var("TUARI_EXISTING_NON_NTFS_FIXTURE") {
        variables.insert("TUARI_EXISTING_NON_NTFS_FIXTURE", path);
    }
    let mut environment = Vec::<u16>::new();
    for (key, value) in variables {
        assert!(!value.contains('\0'));
        environment.extend(wide(format!("{key}={value}")));
    }
    environment.push(0);
    let exe = std::env::current_exe().unwrap();
    let mut command = wide(format!(
        "\"{}\" --exact {CHILD_NAME} --ignored --nocapture",
        exe.display()
    ));
    let mut startup = STARTUPINFOW {
        cb: std::mem::size_of::<STARTUPINFOW>() as u32,
        ..Default::default()
    };
    let mut info = PROCESS_INFORMATION::default();
    let launched = unsafe {
        CreateProcessWithTokenW(
            token.as_raw_handle(),
            0,
            wide(&exe).as_ptr(),
            command.as_mut_ptr(),
            CREATE_NO_WINDOW | CREATE_UNICODE_ENVIRONMENT,
            environment.as_ptr().cast(),
            std::ptr::null(),
            &mut startup,
            &mut info,
        )
    };
    assert_ne!(
        launched,
        0,
        "{}",
        last_error("CreateProcessWithTokenW prerequisite")
    );
    let process = OwnedChild(unsafe { OwnedHandle::from_raw_handle(info.hProcess) });
    let _thread = unsafe { OwnedHandle::from_raw_handle(info.hThread) };
    // Parent cleanup also covers child abort/timeout. It owns this unpredictable
    // account namespace exclusively; the child is the only possible creator.
    cleanup.created = true;
    let wait = unsafe { WaitForSingleObject(process.0.as_raw_handle(), 45_000) };
    if wait != WAIT_OBJECT_0 {
        assert_ne!(
            unsafe { TerminateProcess(process.0.as_raw_handle(), 1) },
            0,
            "owned child termination failed"
        );
        assert_eq!(
            unsafe { WaitForSingleObject(process.0.as_raw_handle(), 5_000) },
            WAIT_OBJECT_0,
            "owned child must stop before final account deletion"
        );
    }
    let mut code = 1;
    let queried = unsafe { GetExitCodeProcess(process.0.as_raw_handle(), &mut code) };
    cleanup.delete();
    let mut remaining = std::ptr::null_mut();
    let removed =
        unsafe { NetUserGetInfo(std::ptr::null(), cleanup.name.as_ptr(), 0, &mut remaining) };
    if !remaining.is_null() {
        unsafe {
            NetApiBufferFree(remaining.cast());
        }
    }
    assert_eq!(
        removed, NERR_UserNotFound,
        "the attempt-owned account must be gone before acceptance"
    );
    assert_eq!(
        wait, WAIT_OBJECT_0,
        "owned acceptance child exceeded 45-second deadline"
    );
    assert_ne!(queried, 0);
    let base = PathBuf::from(std::env::var_os("SystemRoot").unwrap())
        .join(format!("{attempt}-portable-proof"));
    let phase = bounded_diagnostic(&base.join("phase.txt"));
    let child_failure = bounded_diagnostic(&base.join("child-failure.json"));
    let prepare_error = bounded_diagnostic(&base.join("prepare-error.json"));
    assert_eq!(
        code, 0,
        "required Windows native acceptance child failed at {phase}; prepare diagnostic={prepare_error}; child failure={child_failure}"
    );
    let completed = PathBuf::from(std::env::var_os("SystemRoot").unwrap())
        .join(format!("{attempt}-portable-proof/complete.txt"));
    assert_eq!(
        std::fs::read(completed).expect("exact child must publish its completion oracle"),
        b"ADMITTED_CROSS_ACCOUNT_DENIAL_AND_PATH_ORACLES"
    );
    assert!(started.elapsed() < Duration::from_secs(60));
    println!("WINDOWS_NATIVE_ACCEPTANCE_COMPLETE admitted-root cross-account-denial control-read owner-preservation path-oracles");
    if std::env::var_os("TUARI_EXISTING_NON_NTFS_FIXTURE").is_none() {
        println!("UNSUPPORTED_VOLUME_UNPROVEN no preprovisioned non-NTFS fixture; this green case cannot close that gate");
    }
}

#[test]
#[ignore = "Only the scoped required acceptance parent may launch this helper"]
fn required_windows_acceptance_child() {
    assert!(enabled());
    let started = Instant::now();
    let attempt = std::env::var("TUARI_NATIVE_ACCOUNT_ATTEMPT").expect("owned parent attempt");
    assert!(
        attempt.starts_with("tuari")
            && attempt.len() == 17
            && attempt[5..].bytes().all(|b| b.is_ascii_hexdigit())
    );
    let user = platform::current_user().expect("real production token/default-owner admission");
    let system = PathBuf::from(std::env::var_os("SystemRoot").expect("Windows system directory"));
    let base = system.join(format!("{attempt}-portable-proof"));
    platform::create_dir(&base, &user).expect("create only attempt-owned trusted parent");
    let failure_file = platform::create_file(&base.join("child-failure.json"), &user)
        .expect("create only owned private panic diagnostic");
    install_child_failure_capture(failure_file);
    stage(1);
    std::fs::write(
        base.join("phase.txt"),
        b"actual-user-token-admitted; before-production-ancestor-admission",
    )
    .unwrap();
    let data = base.join("data");
    // This exact helper already checked disposable-runner opt-in. Only this
    // thread captures the validator's same-open-object rejected ACE metadata.
    prerequisite_diagnostics::begin();
    let prepared = TrustedPortableRoot::prepare(&data);
    let observations = prerequisite_diagnostics::finish(&data);
    let root = match prepared {
        Ok(root) => root,
        Err(error) => {
            let mut diagnostic: serde_json::Value =
                serde_json::from_str(&prepare_diagnostic(&data, &error)).unwrap();
            diagnostic["metadata"] = serde_json::from_str(&observations).unwrap();
            let diagnostic = diagnostic.to_string();
            assert!(diagnostic.len() <= 16 * 1024);
            let mut file = platform::create_file(&base.join("prepare-error.json"), &user)
                .expect("create owned private prerequisite diagnostic");
            file.write_all(diagnostic.as_bytes())
                .expect("write prerequisite diagnostic");
            file.sync_all().expect("flush prerequisite diagnostic");
            panic!(
                "production ancestor/root admission failed; bounded private diagnostic recorded"
            );
        }
    };
    stage(2);
    root.prepare_state()
        .expect("production full-state audit/preparation");
    std::fs::write(
        base.join("phase.txt"),
        b"production-root-and-state-admitted; before-account-creation",
    )
    .unwrap();
    stage(3);
    root.write_secret("app-db.key", "fixture-private-secret")
        .unwrap();
    stage(4);
    let profile = root.path().join("webview/session.txt");
    let mut file = platform::create_file(&profile, &user).unwrap();
    file.write_all(b"fixture-private-profile").unwrap();
    drop(file);
    stage(5);
    let control = base.join("public-control.txt");
    let mut file = platform::create_file(&control, &user).unwrap();
    file.write_all(b"ordinary-account-control").unwrap();
    drop(file);
    stage(6);
    security(&base, &user, "(A;;GRGX;;;WD)");
    security(&control, &user, "(A;;GR;;;WD)");
    let secret = root.path().join("runtime/secrets/app-db.key");
    let secret_sd = descriptor_bytes(&secret);
    let profile_sd = descriptor_bytes(&profile);

    // Privilege-dependent native setup must fail before account mutation.
    stage(8);
    let reparse = prepare_reparse_fixture(&base, &user);
    stage(9);
    let create_only_parent = ancestor_create_only_regressions(&base, &user);
    let attacker_component = create_only_parent.join("attacker-precreated");
    stage(10);
    let mut password = Password(wide(format!("Aa!9{}", crate::generate_secret(24))));
    let name = wide(&attempt);
    let mut account = AttemptAccount {
        name: name.clone(),
        created: false,
    };
    let info = USER_INFO_1 {
        usri1_name: name.as_ptr().cast_mut(),
        usri1_password: password.0.as_mut_ptr(),
        usri1_priv: USER_PRIV_USER,
        usri1_flags: UF_SCRIPT | UF_NORMAL_ACCOUNT,
        ..Default::default()
    };
    let mut parameter = 0;
    stage(11);
    let status = unsafe {
        native_status(
            102,
            NetUserAdd(
                std::ptr::null(),
                1,
                (&info as *const USER_INFO_1).cast(),
                &mut parameter,
            ),
        )
    };
    native_status(11, status);
    assert_eq!(
        status, 0,
        "ordinary attempt account creation failed native={status} parameter={parameter}"
    );
    account.created = true;
    std::fs::write(
        base.join("phase.txt"),
        b"ordinary-account-created; before-logon-and-identity-check",
    )
    .unwrap();
    let mut raw = std::ptr::null_mut();
    stage(12);
    let logged_on = unsafe {
        native_bool(
            114,
            LogonUserW(
                name.as_ptr(),
                wide(".").as_ptr(),
                password.0.as_ptr(),
                LOGON32_LOGON_INTERACTIVE,
                LOGON32_PROVIDER_DEFAULT,
                &mut raw,
            ),
        )
    };
    native_bool(12, logged_on);
    drop(password);
    assert_ne!(
        logged_on,
        0,
        "{}",
        last_error("disposable ordinary account logon")
    );
    let attacker = unsafe { OwnedHandle::from_raw_handle(raw) };
    let (_, attacker_sid) = token_user(&attacker);
    assert_ne!(attacker_sid, user);
    let mut admin_sid = [0_u64; 9];
    let mut sid_size = std::mem::size_of_val(&admin_sid) as u32;
    assert_ne!(
        unsafe {
            native_bool(
                113,
                CreateWellKnownSid(
                    WinBuiltinAdministratorsSid,
                    std::ptr::null_mut(),
                    admin_sid.as_mut_ptr().cast(),
                    &mut sid_size,
                ),
            )
        },
        0
    );
    {
        stage(13);
        let _impersonation = Impersonation::enter(&attacker);
        let mut raw = std::ptr::null_mut();
        assert_ne!(
            unsafe {
                native_bool(
                    111,
                    OpenThreadToken(GetCurrentThread(), TOKEN_QUERY, 1, &mut raw),
                )
            },
            0
        );
        let effective = unsafe { OwnedHandle::from_raw_handle(raw) };
        assert_eq!(
            token_user(&effective).1,
            attacker_sid,
            "kernel thread identity must actually change"
        );
        // CheckTokenMembership requires an impersonation token with TOKEN_QUERY.
        // OpenThreadToken(OpenAsSelf=TRUE) already granted exactly that handle;
        // do not make a second implicit token-open under attacker access checks.
        let mut token_type = 0_i32;
        let mut returned = 0;
        assert_ne!(
            unsafe {
                native_bool(
                    134,
                    GetTokenInformation(
                        effective.as_raw_handle(),
                        TokenType,
                        (&mut token_type as *mut i32).cast(),
                        std::mem::size_of_val(&token_type) as u32,
                        &mut returned,
                    ),
                )
            },
            0
        );
        assert_eq!(returned as usize, std::mem::size_of_val(&token_type));
        assert_eq!(token_type, TokenImpersonation);
        let mut admin = 1;
        assert_ne!(
            unsafe {
                native_bool(
                    112,
                    CheckTokenMembership(
                        effective.as_raw_handle(),
                        admin_sid.as_mut_ptr().cast(),
                        &mut admin,
                    ),
                )
            },
            0
        );
        assert_eq!(
            admin, 0,
            "attacker fixture must be an ordinary nonadministrator"
        );
        assert_eq!(
            std::fs::read(&control).unwrap(),
            b"ordinary-account-control"
        );
        // Real ordinary-account precreation is permitted only in this owned
        // nonprivate ancestor. It must never make the resulting object trusted.
        platform::create_dir(&attacker_component, &attacker_sid)
            .expect("ordinary account can create a distinct directory child with its own private descriptor");
        security(
            &attacker_component,
            &attacker_sid,
            &format!("(A;OICI;FA;;;{user})"),
        );
        std::fs::write(
            attacker_component.join("sentinel"),
            b"attacker-owned-original",
        )
        .unwrap();
        for target in [&secret, &profile] {
            let read = std::fs::File::open(target)
                .err()
                .expect("other account must not read private bytes");
            assert_eq!(read.raw_os_error(), Some(ERROR_ACCESS_DENIED as i32));
            let write = std::fs::OpenOptions::new()
                .write(true)
                .open(target)
                .err()
                .expect("other account must not write private bytes");
            assert_eq!(write.raw_os_error(), Some(ERROR_ACCESS_DENIED as i32));
        }
    }
    assert!(
        root.read_secret("app-db.key").unwrap().as_deref() == Some("fixture-private-secret\n"),
        "owner secret bytes changed"
    );
    assert!(
        std::fs::read(&profile).unwrap() == b"fixture-private-profile",
        "owner profile bytes changed"
    );
    assert_eq!(descriptor_bytes(&secret), secret_sd);
    assert_eq!(descriptor_bytes(&profile), profile_sd);
    stage(14);
    let attacker_sd = descriptor_bytes(&attacker_component);
    let attacker_handle = platform::open(&attacker_component, false, false, false).unwrap();
    let attacker_id = platform::identity(&attacker_handle).unwrap();
    assert!(
        platform::create_dir(&attacker_component, &user).is_err(),
        "atomic directory creation must not adopt a competitor's existing object"
    );
    assert!(TrustedPortableRoot::prepare(&attacker_component).is_err());
    assert!(TrustedPortableRoot::prepare(&attacker_component.join("data")).is_err());
    assert!(!attacker_component.join("runtime").exists());
    assert!(!attacker_component.join("data").exists());
    assert_eq!(descriptor_bytes(&attacker_component), attacker_sd);
    assert_eq!(platform::identity(&attacker_handle).unwrap(), attacker_id);
    assert_eq!(
        std::fs::read(attacker_component.join("sentinel")).unwrap(),
        b"attacker-owned-original"
    );
    stage(15);
    account.delete();
    std::fs::write(base.join("phase.txt"), b"cross-account-open-denial-control-and-preservation-passed; account-deleted; before-path-oracles").unwrap();
    stage(16);
    path_oracles(&base, &user, &root, &reparse);
    assert!(started.elapsed() < Duration::from_secs(40));
    std::fs::write(
        base.join("complete.txt"),
        b"ADMITTED_CROSS_ACCOUNT_DENIAL_AND_PATH_ORACLES",
    )
    .unwrap();
    println!("WINDOWS_NATIVE_ACCEPTANCE_COMPLETE cross-account-control=passed private-read-write=denied owner-bytes-security=unchanged");
}

fn bounded_diagnostic(path: &Path) -> String {
    let Ok(file) = File::open(path) else {
        return "unavailable".into();
    };
    let mut bytes = Vec::new();
    if file.take(16 * 1024 + 1).read_to_end(&mut bytes).is_err() || bytes.len() > 16 * 1024 {
        return "unreadable-or-over-budget".into();
    }
    String::from_utf8(bytes).unwrap_or_else(|_| "invalid-utf8".into())
}

fn prepare_diagnostic(target: &Path, error: &str) -> String {
    // Never persist raw error/path/security payload. Report only relative
    // ancestor depth and recognized policy reasons or a numeric native error.
    let (component, reason) = if let Some((path, reason)) = error
        .strip_prefix("Portable storage rejected '")
        .and_then(|value| value.rsplit_once("': "))
    {
        let path = Path::new(path);
        let component = if target.starts_with(path) {
            format!(
                "root-ancestor-depth-{}",
                target.components().count() - path.components().count()
            )
        } else {
            "unclassified-component".into()
        };
        (component, reason)
    } else {
        ("root-admission".into(), error)
    };
    let known = [
        "cannot query file type/identity",
        "reparse point, hardlink or unsupported object type",
        "only local persistent-ACL NTFS Portable storage is supported",
        "invalid owner/ACE SID",
        "cannot encode owner SID",
        "missing/query-failed DACL",
        "untrusted actual object owner",
        "cannot read DACL ACE",
        "unsupported DACL ACE shape",
        "malformed DACL SID",
        "untrusted ACL read or replacement rights",
        "cannot query persistent ACL support",
        "cannot query stable PortableRootId",
        "cannot obtain handle-derived Portable operational path",
    ];
    let safe_reason = if known.contains(&reason) {
        reason.to_string()
    } else if let Some(code) = reason
        .rsplit_once("(os error ")
        .and_then(|(_, tail)| tail.strip_suffix(')'))
        .and_then(|code| code.parse::<u32>().ok())
    {
        format!("native-os-error-{code}")
    } else {
        "unrecognized-prepare-reason-withheld".into()
    };
    serde_json::json!({"stage":"production-prepare", "component":component, "reason":safe_reason})
        .to_string()
}

#[test]
fn prepare_error_diagnostic_keeps_reason_without_paths_or_security_payload() {
    let target = Path::new(r"C:\Windows\attempt\data");
    let diagnostic = prepare_diagnostic(
        target,
        r"Portable storage rejected 'C:\Windows': unsupported DACL ACE shape",
    );
    assert!(diagnostic.contains("root-ancestor-depth-2"));
    assert!(diagnostic.contains("unsupported DACL ACE shape"));
    assert!(!diagnostic.contains("Windows"));
    let diagnostic = prepare_diagnostic(target, "unexpected secret-token-security-payload");
    assert!(!diagnostic.contains("secret-token-security-payload"));
    assert!(diagnostic.contains("withheld"));
}

fn installed_world_allow_mask(file: &File) -> u32 {
    // Independent fixture oracle: inspect the actual installed DACL, not the
    // SDDL input or SetSecurityInfo's successful status. Never log raw masks.
    let mut descriptor = std::ptr::null_mut();
    let mut acl = std::ptr::null_mut();
    let status = unsafe {
        GetSecurityInfo(
            file.as_raw_handle(),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            &mut acl,
            std::ptr::null_mut(),
            &mut descriptor,
        )
    };
    native_status(130, status);
    assert_eq!(status, 0);
    let _memory = Local(descriptor);
    assert!(!acl.is_null());
    assert!(unsafe { (*acl).AceCount } <= 64);
    let mut world = [0_u64; 9];
    let mut size = std::mem::size_of_val(&world) as u32;
    assert_ne!(
        unsafe {
            native_bool(
                131,
                CreateWellKnownSid(
                    WinWorldSid,
                    std::ptr::null_mut(),
                    world.as_mut_ptr().cast(),
                    &mut size,
                ),
            )
        },
        0
    );
    let mut installed = 0;
    for index in 0..unsafe { (*acl).AceCount } {
        let mut raw = std::ptr::null_mut();
        assert_ne!(
            unsafe { native_bool(132, GetAce(acl, index as u32, &mut raw)) },
            0
        );
        assert!(!raw.is_null());
        let header = unsafe { &*raw.cast::<ACE_HEADER>() };
        assert!(header.AceSize >= 16 && header.AceType == 0 && header.AceFlags & !0x1f == 0);
        if u32::from(header.AceFlags) & INHERIT_ONLY_ACE != 0 {
            continue;
        }
        let ace = unsafe { &*raw.cast::<ACCESS_ALLOWED_ACE>() };
        let sid = (&ace.SidStart as *const u32).cast_mut().cast();
        assert_ne!(unsafe { IsValidSid(sid) }, 0);
        assert!(unsafe { GetLengthSid(sid) } <= u32::from(header.AceSize) - 8);
        if unsafe { EqualSid(sid, world.as_mut_ptr().cast()) } != 0 {
            installed |= ace.Mask;
        }
    }
    installed
}

fn expected_file_grant_retained(installed: u32, requested: u32) -> bool {
    // Generic flags may become concrete file rights during installation.
    let mapped = match requested {
        0x40000000 => FILE_GENERIC_WRITE,
        0x10000000 => FILE_ALL_ACCESS,
        other => other,
    };
    installed & requested == requested || installed & mapped == mapped
}

#[test]
fn fixture_grant_oracle_requires_real_rights_not_directory_create_only() {
    for right in [
        2u32, 0x40, 0x10000, 0x10, 0x100, 0x40000, 0x80000, 0x40000000, 0x10000000, 0x02000000,
    ] {
        assert!(!expected_file_grant_retained(4, right));
        assert!(expected_file_grant_retained(right | 4, right));
    }
    assert!(expected_file_grant_retained(
        FILE_GENERIC_WRITE | 4,
        0x40000000
    ));
    assert!(expected_file_grant_retained(FILE_ALL_ACCESS, 0x10000000));
}

fn stripped_request_leaves_only_safe_ancestor_rights(installed: u32) -> bool {
    // Independent test policy oracle: no request, reserved, file-create,
    // replacement, security, metadata-write or generic-write/all permissions.
    const READ_AND_DIRECTORY_CREATE: u32 =
        0x0012_00a9 | 0x8000_0000 | 0x2000_0000 | FILE_ADD_SUBDIRECTORY;
    installed & !READ_AND_DIRECTORY_CREATE == 0 && installed & FILE_ADD_SUBDIRECTORY != 0
}

#[test]
fn stripped_request_boundary_never_accepts_an_unknown_or_dangerous_grant() {
    assert!(stripped_request_leaves_only_safe_ancestor_rights(
        FILE_GENERIC_READ | FILE_GENERIC_EXECUTE | FILE_ADD_SUBDIRECTORY
    ));
    for forbidden in [
        FILE_ADD_FILE,
        FILE_DELETE_CHILD,
        DELETE,
        FILE_WRITE_EA,
        FILE_WRITE_ATTRIBUTES,
        WRITE_DAC,
        WRITE_OWNER,
        0x40000000,
        0x10000000,
        0x02000000,
        0x04000000,
    ] {
        assert!(!stripped_request_leaves_only_safe_ancestor_rights(
            FILE_ADD_SUBDIRECTORY | forbidden
        ));
    }
    assert!(!stripped_request_leaves_only_safe_ancestor_rights(0));
}

fn maximum_allowed_request_boundary(base: &Path, user: &str) {
    stage(909);
    let parent = base.join("maximum-allowed-request-boundary");
    platform::create_dir(&parent, user).unwrap();
    security(&parent, user, "(A;;GRGX;;;WD)(A;;0x02000004;;;WD)");
    let handle = platform::open(&parent, false, false, false).unwrap();
    let identity = platform::identity(&handle).unwrap();
    let before = descriptor_bytes(&parent);
    let sentinel = parent.join("outside-sentinel");
    let mut file = platform::create_file(&sentinel, user).unwrap();
    file.write_all(b"request-boundary-original").unwrap();
    drop(file);
    let sentinel_sd = descriptor_bytes(&sentinel);
    let installed = installed_world_allow_mask(&handle);
    let retained = installed & 0x02000000 != 0;
    FIXTURE_GRANT_RETENTION.store(
        if retained { 2 } else { 1 },
        std::sync::atomic::Ordering::Relaxed,
    );
    let child = parent.join("data");
    if retained {
        assert!(
            TrustedPortableRoot::prepare(&child).is_err(),
            "production retains request flag must reject"
        );
        assert!(!child.exists());
    } else {
        // CI53064673021 observed removal of this request flag. Do not infer
        // universal stripping: read the actual installed World grant every run.
        assert!(
            stripped_request_leaves_only_safe_ancestor_rights(installed),
            "stripped request must leave only independently checked safe ancestor rights"
        );
        let root = TrustedPortableRoot::prepare(&child)
            .expect("safe stripped-request ancestor must admit");
        assert_new_private_descriptor(root.path(), user);
        root.prepare_state().unwrap();
        root.audit_existing().unwrap();
        assert_eq!(
            TrustedPortableRoot::prepare(&child).unwrap().id(),
            root.id()
        );
    }
    assert_eq!(descriptor_bytes(&parent), before);
    assert_eq!(platform::identity(&handle).unwrap(), identity);
    assert_eq!(
        std::fs::read(&sentinel).unwrap(),
        b"request-boundary-original"
    );
    assert_eq!(descriptor_bytes(&sentinel), sentinel_sd);
}

fn assert_new_private_descriptor(path: &Path, user: &str) {
    let file = platform::open(path, false, false, false).unwrap();
    platform::validate(&file, path, user, true, file.metadata().unwrap().is_dir()).unwrap();
    let mut raw = std::ptr::null_mut();
    assert_eq!(
        unsafe {
            native_status(
                100,
                GetSecurityInfo(
                    file.as_raw_handle(),
                    SE_FILE_OBJECT,
                    DACL_SECURITY_INFORMATION,
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    &mut raw,
                ),
            )
        },
        0
    );
    let _memory = Local(raw);
    let mut control = 0;
    let mut revision = 0;
    assert_ne!(
        unsafe {
            native_bool(
                109,
                GetSecurityDescriptorControl(raw, &mut control, &mut revision),
            )
        },
        0
    );
    assert_ne!(
        control & SE_DACL_PROTECTED as u16,
        0,
        "new private objects must suppress inherited ancestor grants"
    );
}

fn ancestor_create_only_regressions(base: &Path, user: &str) -> PathBuf {
    let parent = base.join("create-only-ancestor");
    platform::create_dir(&parent, user).unwrap();
    security(&parent, user, "(A;;GRGX;;;WD)(A;;0x4;;;WD)");
    let existing = parent.join("existing-private");
    platform::create_dir(&existing, user).unwrap();
    let root = TrustedPortableRoot::prepare(&existing)
        .expect("directory-create-only ancestor permits existing safe child");
    let identity = root.id().to_string();
    assert_eq!(
        TrustedPortableRoot::prepare(&existing).unwrap().id(),
        identity
    );
    assert!(
        std::fs::rename(&existing, parent.join("renamed-existing")).is_err(),
        "accepted root stays pinned"
    );
    root.prepare_state().unwrap();
    root.audit_existing().unwrap();
    assert_new_private_descriptor(root.path(), user);
    assert_new_private_descriptor(&root.path().join("runtime"), user);
    let created = TrustedPortableRoot::prepare(&parent.join("new-private"))
        .expect("atomic production creation below directory-create-only ancestor");
    assert_new_private_descriptor(created.path(), user);
    created.prepare_state().unwrap();
    created.audit_existing().unwrap();
    let sentinel = parent.join("outside-sentinel");
    let mut file = platform::create_file(&sentinel, user).unwrap();
    file.write_all(b"ancestor-original").unwrap();
    drop(file);
    let original_sd = descriptor_bytes(&sentinel);
    // Existing-component adoption must fail unchanged, including an actual-user
    // leaf whose DACL is unsafe. FILE_ADD_FILE is deliberately not accepted.
    // These nine cases are real file/security grants, not request flags.
    for (index, mask) in [
        2u32, 0x40, 0x10000, 0x10, 0x100, 0x40000, 0x80000, 0x40000000, 0x10000000,
    ]
    .into_iter()
    .enumerate()
    {
        stage(900 + index as u32);
        let unsafe_parent = base.join(format!("forbidden-ancestor-{index}"));
        platform::create_dir(&unsafe_parent, user).unwrap();
        security(
            &unsafe_parent,
            user,
            &format!("(A;;GRGX;;;WD)(A;;0x{:x};;;WD)", mask | 4),
        );
        let handle = platform::open(&unsafe_parent, false, false, false).unwrap();
        let identity = platform::identity(&handle).unwrap();
        let installed = installed_world_allow_mask(&handle);
        let retained = expected_file_grant_retained(installed, mask);
        FIXTURE_GRANT_RETENTION.store(
            if retained { 2 } else { 1 },
            std::sync::atomic::Ordering::Relaxed,
        );
        assert!(retained, "fixture did not retain the requested forbidden grant; no production-rejection claim is valid");
        let before = descriptor_bytes(&unsafe_parent);
        assert!(
            TrustedPortableRoot::prepare(&unsafe_parent.join("data")).is_err(),
            "forbidden ancestor grant must not admit a root"
        );
        assert!(!unsafe_parent.join("data").exists());
        assert_eq!(descriptor_bytes(&unsafe_parent), before);
        assert_eq!(platform::identity(&handle).unwrap(), identity);
    }
    maximum_allowed_request_boundary(base, user);
    stage(910);
    let file_only = base.join("file-create-only-ancestor");
    platform::create_dir(&file_only, user).unwrap();
    security(&file_only, user, "(A;;GRGX;;;WD)(A;;0x2;;;WD)");
    assert!(TrustedPortableRoot::prepare(&file_only.join("data")).is_err());
    assert!(!file_only.join("data").exists());
    let deny_parent = base.join("unsupported-deny-ancestor");
    platform::create_dir(&deny_parent, user).unwrap();
    security(&deny_parent, user, "(D;;0x4;;;WD)");
    assert!(TrustedPortableRoot::prepare(&deny_parent.join("data")).is_err());
    let private = parent.join("unsafe-private-root");
    platform::create_dir(&private, user).unwrap();
    security(&private, user, "(A;;0x4;;;WD)");
    let private_sd = descriptor_bytes(&private);
    assert!(TrustedPortableRoot::prepare(&private).is_err());
    assert!(!private.join("runtime").exists());
    assert_eq!(descriptor_bytes(&private), private_sd);
    let state = root.path().join("webview");
    security(&state, user, "(A;;0x4;;;WD)");
    let state_sd = descriptor_bytes(&state);
    assert!(root.audit_existing().is_err());
    assert_eq!(descriptor_bytes(&state), state_sd);
    root.write_secret("append-alias", "private-original")
        .unwrap();
    let secret = root.path().join("runtime/secrets/append-alias");
    security(&secret, user, "(A;;0x4;;;WD)");
    let secret_sd = descriptor_bytes(&secret);
    assert!(root.read_secret("append-alias").is_err());
    assert!(root.write_secret("append-alias", "never").is_err());
    assert_eq!(std::fs::read(&secret).unwrap(), b"private-original\n");
    assert_eq!(descriptor_bytes(&secret), secret_sd);
    assert_eq!(std::fs::read(&sentinel).unwrap(), b"ancestor-original");
    assert_eq!(descriptor_bytes(&sentinel), original_sd);
    parent
}

struct ReparseFixture {
    sentinel: PathBuf,
    redirect: PathBuf,
    original_sd: Vec<u8>,
}

fn prepare_reparse_fixture(base: &Path, user: &str) -> ReparseFixture {
    let outside = base.join("outside");
    platform::create_dir(&outside, user).unwrap();
    let sentinel = outside.join("sentinel");
    let mut file = platform::create_file(&sentinel, user).unwrap();
    file.write_all(b"outside-original").unwrap();
    drop(file);
    let original_sd = descriptor_bytes(&sentinel);
    let redirect = base.join("redirect");
    assert!(
        unsafe {
            native_bool(
                115,
                if CreateSymbolicLinkW(
                    wide(&redirect).as_ptr(),
                    wide(&outside).as_ptr(),
                    SYMBOLIC_LINK_FLAG_DIRECTORY,
                ) {
                    1
                } else {
                    0
                },
            ) != 0
        },
        "native reparse fixture prerequisite must pass before account creation"
    );
    assert!(std::fs::symlink_metadata(&redirect)
        .unwrap()
        .file_type()
        .is_symlink());
    assert_eq!(
        std::fs::read(redirect.join("sentinel")).unwrap(),
        b"outside-original"
    );
    assert_eq!(descriptor_bytes(&sentinel), original_sd);
    ReparseFixture {
        sentinel,
        redirect,
        original_sd,
    }
}

#[test]
fn verbatim_prefix_is_absolute_but_not_a_volume_component() {
    assert!(Path::new(r"\\?\C:").is_absolute());
    assert!(!Path::new("C:").is_absolute());
    for (input, volume) in [
        (r"C:\Owned\Data", r"C:\"),
        (r"\\?\C:\Owned\Data", r"\\?\C:\"),
        (r"\\?\C:\OWNED\DATA", r"\\?\C:\"),
    ] {
        let mut walking = PathBuf::new();
        let mut opened = Vec::new();
        for component in Path::new(input).components() {
            if advance_ancestor(&mut walking, component) {
                opened.push(walking.clone());
            }
        }
        assert_eq!(opened.len(), 3);
        assert_eq!(opened[0], Path::new(volume));
        assert_eq!(opened.last().unwrap(), Path::new(input));
    }
}

fn path_oracles(base: &Path, user: &str, root: &TrustedPortableRoot, reparse: &ReparseFixture) {
    // Accepted case spelling aliases must identify the same pinned object.
    stage(161);
    let root_sd = descriptor_bytes(root.path());
    let alias_path = PathBuf::from(root.path().to_string_lossy().to_uppercase());
    let alias = match TrustedPortableRoot::prepare(&alias_path) {
        Ok(alias) => alias,
        Err(error) => {
            let diagnostic = prepare_diagnostic(&alias_path, &error);
            let mut file = platform::create_file(&base.join("prepare-error.json"), user)
                .expect("create owned sanitized alias error");
            file.write_all(diagnostic.as_bytes()).unwrap();
            file.sync_all().unwrap();
            panic!("accepted case alias failed; sanitized prepare reason recorded");
        }
    };
    assert_eq!(alias.id(), root.id());
    assert_eq!(descriptor_bytes(root.path()), root_sd);
    assert!(
        root.read_secret("app-db.key").unwrap().as_deref() == Some("fixture-private-secret\n"),
        "original secret unchanged after alias admission"
    );
    assert_eq!(
        std::fs::read(&reparse.sentinel).unwrap(),
        b"outside-original"
    );
    assert_eq!(descriptor_bytes(&reparse.sentinel), reparse.original_sd);
    drop(alias);
    let sentinel = &reparse.sentinel;
    let redirect = &reparse.redirect;
    let original_sd = reparse.original_sd.clone();
    let link = root.path().join("linked-file");
    std::fs::hard_link(sentinel, &link).unwrap();
    assert!(root.audit_existing().is_err());
    assert_eq!(std::fs::read(sentinel).unwrap(), b"outside-original");
    assert_eq!(descriptor_bytes(sentinel), original_sd);
    std::fs::remove_file(&link).unwrap();
    assert!(TrustedPortableRoot::prepare(&redirect.join("data")).is_err());
    assert_eq!(std::fs::read(&sentinel).unwrap(), b"outside-original");
    assert_eq!(descriptor_bytes(&sentinel), original_sd);
    // A deterministic opened-handle barrier, not a timing loop. The worker
    // attempts replacing a pinned admitted root while its capability is live.
    // This is a same-owner mechanical pin probe, not a guarantee against hostile
    // same-user code. Different-account denial is established separately above.
    let from = root.path().to_path_buf();
    let to = base.join("renamed-data");
    let (go, ready) = std::sync::mpsc::channel();
    let replacement = std::thread::spawn(move || {
        ready
            .recv_timeout(Duration::from_secs(5))
            .expect("owner capability barrier");
        std::fs::rename(from, to)
    });
    go.send(()).unwrap();
    let error = replacement
        .join()
        .unwrap()
        .expect_err("pinned root must refuse rename/replacement");
    assert!(
        matches!(error.raw_os_error(), Some(5 | 32)),
        "unexpected rename denial: {error}"
    );
    assert_eq!(std::fs::read(&sentinel).unwrap(), b"outside-original");
    assert_eq!(descriptor_bytes(&sentinel), original_sd);
    let unsafe_parent = base.join("unsafe-parent");
    platform::create_dir(&unsafe_parent, user).unwrap();
    security(&unsafe_parent, user, "(A;;DC;;;WD)");
    let before = descriptor_bytes(&unsafe_parent);
    assert!(TrustedPortableRoot::prepare(&unsafe_parent.join("data")).is_err());
    assert_eq!(descriptor_bytes(&unsafe_parent), before);
    assert!(!unsafe_parent.join("data").exists());
    let permissive = root.path().join("unsafe-existing-secret");
    let mut file = platform::create_file(&permissive, user).unwrap();
    file.write_all(b"unchanged-permissive-fixture").unwrap();
    drop(file);
    security(&permissive, user, "(A;;GR;;;WD)");
    let permissive_before = descriptor_bytes(&permissive);
    assert!(root.audit_existing().is_err());
    assert_eq!(
        std::fs::read(&permissive).unwrap(),
        b"unchanged-permissive-fixture"
    );
    assert_eq!(descriptor_bytes(&permissive), permissive_before);
    // No fabricated filesystem response is reported as exFAT proof.
    if let Some(path) = std::env::var_os("TUARI_EXISTING_NON_NTFS_FIXTURE") {
        let path = PathBuf::from(path);
        assert!(
            path.is_dir(),
            "preprovisioned non-NTFS fixture directory is required"
        );
        let handle = platform::open(&path, false, false, false).unwrap();
        let mut filesystem = [0u16; 32];
        assert_ne!(
            unsafe {
                GetVolumeInformationByHandleW(
                    handle.as_raw_handle(),
                    std::ptr::null_mut(),
                    0,
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    filesystem.as_mut_ptr(),
                    filesystem.len() as u32,
                )
            },
            0
        );
        let end = filesystem
            .iter()
            .position(|v| *v == 0)
            .unwrap_or(filesystem.len());
        assert_ne!(
            String::from_utf16_lossy(&filesystem[..end]),
            "NTFS",
            "a pathname blocker is not unsupported-volume proof"
        );
        let before: Vec<_> = std::fs::read_dir(&path)
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect();
        assert!(TrustedPortableRoot::prepare(&path).is_err());
        let after: Vec<_> = std::fs::read_dir(&path)
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect();
        assert_eq!(
            before, after,
            "unsupported existing root must not gain runtime/state children"
        );
    } else {
        println!("UNSUPPORTED_VOLUME_UNPROVEN no preprovisioned non-NTFS fixture; no device was mounted or formatted");
    }
}
