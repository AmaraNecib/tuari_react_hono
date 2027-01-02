//! Explicit disposable-CI lifecycle. The nested kernel matrix is opt-in only.
//! The caller must keep this coordinator outside every crashable probe process.
use std::os::windows::ffi::OsStrExt;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::path::PathBuf;
use windows_sys::Win32::Foundation::{LocalFree, WAIT_OBJECT_0};
use windows_sys::Win32::NetworkManagement::NetManagement::*;
use windows_sys::Win32::Security::Authorization::ConvertSidToStringSidW;
use windows_sys::Win32::Security::Isolation::*;
use windows_sys::Win32::Security::*;
use windows_sys::Win32::System::Com::CoTaskMemFree;
use windows_sys::Win32::System::JobObjects::*;
use windows_sys::Win32::System::SystemServices::PRIVILEGE_SET_ALL_NECESSARY;
use windows_sys::Win32::System::Threading::*;
use windows_sys::Win32::UI::Shell::{
    DeleteProfileW, GetUserProfileDirectoryW, LoadUserProfileW, UnloadUserProfile, PROFILEINFOW,
};

#[derive(Debug, PartialEq, Eq)]
pub(super) struct Failure {
    operation: &'static str,
    native: u32,
}
type Result<T> = std::result::Result<T, Failure>;
fn failure(operation: &'static str) -> Failure {
    Failure {
        operation,
        native: unsafe { windows_sys::Win32::Foundation::GetLastError() },
    }
}
fn wide(value: impl AsRef<std::ffi::OsStr>) -> Vec<u16> {
    value.as_ref().encode_wide().chain(Some(0)).collect()
}
fn hosted_opt_in() -> bool {
    std::env::var("GITHUB_ACTIONS").as_deref() == Ok("true")
        && std::env::var("RUNNER_OS").as_deref() == Ok("Windows")
        && std::env::var("RUNNER_ENVIRONMENT").as_deref() == Ok("github-hosted")
        && std::env::var("TUARI_DISPOSABLE_CAPABILITY_PROOF").as_deref() == Ok("1")
}
struct Password(Vec<u16>);
impl Drop for Password {
    fn drop(&mut self) {
        for unit in &mut self.0 {
            unsafe { std::ptr::write_volatile(unit, 0) };
        }
    }
}
struct NetBuffer(*mut u8);
impl Drop for NetBuffer {
    fn drop(&mut self) {
        unsafe { NetApiBufferFree(self.0.cast()) };
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ProfileCleanupState {
    Unowned,
    DeleteNeeded,
    ObserveAbsence,
    Complete,
}
impl ProfileCleanupState {
    fn pending(self) -> bool {
        matches!(self, Self::DeleteNeeded | Self::ObserveAbsence)
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum FolderObservation {
    Absent,
    Present,
}
fn advance_profile_cleanup(
    state: &mut ProfileCleanupState,
    mut delete: impl FnMut() -> Result<()>,
    mut observe: impl FnMut() -> Result<FolderObservation>,
) -> Result<()> {
    if *state == ProfileCleanupState::DeleteNeeded {
        delete()?;
        // Save success before observation. A failed observation must never re-delete.
        *state = ProfileCleanupState::ObserveAbsence;
    }
    if *state == ProfileCleanupState::ObserveAbsence {
        match observe()? {
            FolderObservation::Absent => *state = ProfileCleanupState::Complete,
            FolderObservation::Present => {
                return Err(Failure {
                    operation: "sandbox folder still present",
                    native: 0,
                })
            }
        }
    }
    Ok(())
}
#[derive(Debug, PartialEq, Eq)]
pub(super) enum UnresolvedCleanup {
    AccountIdentityUnbound { slot: usize },
    OrdinaryHiveHandleUnbound { slot: usize },
}
#[derive(Default)]
pub(super) struct CleanupReport {
    errors: Vec<Failure>,
    unresolved: Vec<UnresolvedCleanup>,
}
fn settle_cleanup<T>(outcome: Result<T>, report: CleanupReport) -> Result<T> {
    if let Err(error) = &outcome {
        eprintln!(
            "CAPABILITY_KERNEL_ORIGINAL_FAILURE operation={} native={}",
            error.operation, error.native
        );
    }
    if !report.unresolved.is_empty() {
        for issue in &report.unresolved {
            eprintln!("CAPABILITY_PROOF_UNRESOLVED_CLEANUP_IDENTITY {issue:?}");
        }
        return Err(Failure {
            operation: "unresolved account identity requires hosted-job disposal",
            native: 1,
        });
    }
    if let Some(error) = report.errors.into_iter().next() {
        return Err(error);
    }
    outcome
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum IdentityBinding {
    Unattempted,
    Uncertain,
    Bound,
}
fn acquire_identity_baseline<T>(
    binding: &mut IdentityBinding,
    acquire: impl FnOnce() -> Result<T>,
) -> Result<T> {
    if *binding != IdentityBinding::Unattempted {
        return Err(Failure {
            operation: "account identity capture cannot be retried",
            native: 0,
        });
    }
    *binding = IdentityBinding::Uncertain;
    let value = acquire()?;
    *binding = IdentityBinding::Bound;
    Ok(value)
}
fn account_cleanup_authority(
    created: bool,
    identity_binding: IdentityBinding,
    slot: usize,
) -> std::result::Result<(), UnresolvedCleanup> {
    if created && identity_binding != IdentityBinding::Bound {
        Err(UnresolvedCleanup::AccountIdentityUnbound { slot })
    } else {
        Ok(())
    }
}
struct Profile {
    name: Vec<u16>,
    state: ProfileCleanupState,
    folder: Option<PathBuf>,
}
#[derive(Debug, PartialEq, Eq)]
enum HiveState<H> {
    NotLoaded,
    LoadUncertain,
    Loaded(H),
    Unloaded,
}
fn acquire_hive<H>(
    state: &mut HiveState<H>,
    load: impl FnOnce() -> (Option<H>, Result<()>),
) -> Result<()> {
    if !matches!(state, HiveState::NotLoaded) {
        return Err(Failure {
            operation: "ordinary hive load cannot be retried",
            native: 0,
        });
    }
    *state = HiveState::LoadUncertain;
    let (handle, outcome) = load();
    if let Some(handle) = handle {
        *state = HiveState::Loaded(handle);
    }
    outcome?;
    if !matches!(state, HiveState::Loaded(_)) {
        return Err(Failure {
            operation: "successful hive load omitted handle",
            native: 0,
        });
    }
    Ok(())
}
fn release_hive<H>(state: &mut HiveState<H>, unload: impl FnOnce(&H) -> Result<()>) -> Result<()> {
    match state {
        HiveState::Loaded(handle) => {
            unload(handle)?;
            *state = HiveState::Unloaded;
            Ok(())
        }
        HiveState::NotLoaded | HiveState::Unloaded => Ok(()),
        HiveState::LoadUncertain => Err(Failure {
            operation: "ordinary hive state unknown requires disposal",
            native: 1,
        }),
    }
}
struct Identity {
    name: Vec<u16>,
    created: bool,
    sid: Vec<u64>,
    identity_binding: IdentityBinding,
    token: Option<OwnedHandle>,
    profile: Profile,
    ordinary_profile_state: ProfileCleanupState,
    ordinary_profile_folder: Option<PathBuf>,
    // userenv owns this handle; ONLY UnloadUserProfile closes it, never OwnedHandle.
    hive: HiveState<windows_sys::Win32::Foundation::HANDLE>,
}
impl Identity {
    fn sid_ptr(&self) -> PSID {
        self.sid.as_ptr().cast_mut().cast()
    }
    fn token(&self) -> Result<&OwnedHandle> {
        self.token.as_ref().ok_or(Failure {
            operation: "missing coordinator token",
            native: 0,
        })
    }
    fn account_absent(&self) -> Result<bool> {
        let mut raw = std::ptr::null_mut();
        let code = unsafe { NetUserGetInfo(std::ptr::null(), self.name.as_ptr(), 4, &mut raw) };
        let _buffer = NetBuffer(raw);
        if code == NERR_UserNotFound {
            return Ok(true);
        }
        if code != 0 {
            return Err(Failure {
                operation: "account presence",
                native: code,
            });
        }
        Ok(false)
    }
    fn verify_account(&self) -> Result<()> {
        let mut raw = std::ptr::null_mut();
        let code = unsafe { NetUserGetInfo(std::ptr::null(), self.name.as_ptr(), 4, &mut raw) };
        let _buffer = NetBuffer(raw);
        if code != 0 {
            return Err(Failure {
                operation: "account identity",
                native: code,
            });
        }
        if self.identity_binding != IdentityBinding::Bound
            || self.sid.is_empty()
            || unsafe {
                EqualSid(
                    (*(raw.cast::<USER_INFO_4>())).usri4_user_sid,
                    self.sid_ptr(),
                )
            } == 0
        {
            return Err(Failure {
                operation: "account ownership changed",
                native: 0,
            });
        }
        Ok(())
    }
    fn load_ordinary_hive(&mut self) -> Result<()> {
        self.verify_account()?;
        let token = self.token()?.as_raw_handle();
        let name = self.name.as_ptr();
        acquire_hive(&mut self.hive, || {
            let mut info = PROFILEINFOW {
                dwSize: std::mem::size_of::<PROFILEINFOW>() as u32,
                lpUserName: name.cast_mut(),
                ..Default::default()
            };
            let loaded = unsafe { LoadUserProfileW(token, &mut info) };
            // Retain any API-returned handle even on an abnormal failed call.
            let handle = (!info.hProfile.is_null()).then_some(info.hProfile);
            let outcome = if loaded == 0 {
                Err(failure("load exact ordinary user hive"))
            } else {
                Ok(())
            };
            (handle, outcome)
        })?;
        eprintln!("CAPABILITY_ORDINARY_HIVE loaded=true retained_token=true");
        Ok(())
    }
    fn unload_ordinary_hive(&mut self) -> Result<()> {
        let token = if let Some(token) = &self.token {
            token.as_raw_handle()
        } else {
            if matches!(self.hive, HiveState::NotLoaded | HiveState::Unloaded) {
                return Ok(());
            }
            return Err(Failure {
                operation: "hive owning token unavailable",
                native: 0,
            });
        };
        let was_loaded = matches!(self.hive, HiveState::Loaded(_));
        release_hive(&mut self.hive, |handle| {
            if unsafe { UnloadUserProfile(token, *handle) } == 0 {
                return Err(failure("unload exact ordinary user hive"));
            }
            Ok(())
        })?;
        if was_loaded {
            eprintln!("CAPABILITY_ORDINARY_HIVE unloaded=true");
        }
        Ok(())
    }
    fn create_account(&mut self) -> Result<()> {
        if !self.account_absent()? {
            return Err(Failure {
                operation: "refuse existing account",
                native: 0,
            });
        }
        let mut password = Password(wide(format!("Aa!9{}", crate::generate_secret(32))));
        let info = USER_INFO_1 {
            usri1_name: self.name.as_mut_ptr(),
            usri1_password: password.0.as_mut_ptr(),
            usri1_priv: USER_PRIV_USER,
            usri1_flags: UF_SCRIPT | UF_NORMAL_ACCOUNT,
            ..Default::default()
        };
        let mut parameter = 0;
        let code = unsafe {
            NetUserAdd(
                std::ptr::null(),
                1,
                (&info as *const USER_INFO_1).cast(),
                &mut parameter,
            )
        };
        if code != 0 {
            return Err(Failure {
                operation: "create ordinary account",
                native: code,
            });
        }
        self.created = true;
        let name = &self.name;
        self.sid = acquire_identity_baseline(&mut self.identity_binding, || {
            let mut raw = std::ptr::null_mut();
            let code = unsafe { NetUserGetInfo(std::ptr::null(), name.as_ptr(), 4, &mut raw) };
            let _buffer = NetBuffer(raw);
            if code != 0 {
                return Err(Failure {
                    operation: "capture created account identity",
                    native: code,
                });
            }
            let sid = unsafe { (*(raw.cast::<USER_INFO_4>())).usri4_user_sid };
            if unsafe { IsValidSid(sid) } == 0 {
                return Err(Failure {
                    operation: "invalid created account identity",
                    native: 0,
                });
            }
            let length = unsafe { GetLengthSid(sid) };
            if length == 0 || length > 256 {
                return Err(Failure {
                    operation: "created account SID length",
                    native: 0,
                });
            }
            let mut captured_sid = vec![0u64; (length as usize + 7) / 8];
            if unsafe { CopySid(length, captured_sid.as_mut_ptr().cast(), sid) } == 0 {
                return Err(failure("copy created identity"));
            }
            Ok(captured_sid)
        })?;
        let mut token = std::ptr::null_mut();
        if unsafe {
            LogonUserW(
                self.name.as_ptr(),
                wide(".").as_ptr(),
                password.0.as_ptr(),
                LOGON32_LOGON_INTERACTIVE,
                LOGON32_PROVIDER_DEFAULT,
                &mut token,
            )
        } == 0
        {
            return Err(failure("ordinary account logon"));
        }
        self.token = Some(unsafe { OwnedHandle::from_raw_handle(token) });
        // The parent retains the token, not a disk/env/command-line password.
        drop(password);
        verify_ordinary_token(self.token()?, self.sid_ptr())
    }
}
fn require_profile_load_privileges() -> Result<()> {
    let mut raw = std::ptr::null_mut();
    if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY | TOKEN_DUPLICATE, &mut raw) }
        == 0
    {
        return Err(failure("profile-load caller token prerequisite"));
    }
    let token = unsafe { OwnedHandle::from_raw_handle(raw) };
    let mut admin_sid = [0u64; 9];
    let mut length = std::mem::size_of_val(&admin_sid) as u32;
    if unsafe {
        CreateWellKnownSid(
            WinBuiltinAdministratorsSid,
            std::ptr::null_mut(),
            admin_sid.as_mut_ptr().cast(),
            &mut length,
        )
    } == 0
    {
        return Err(failure("profile-load administrator SID"));
    }
    let mut duplicate = std::ptr::null_mut();
    if unsafe {
        DuplicateTokenEx(
            token.as_raw_handle(),
            TOKEN_QUERY | TOKEN_IMPERSONATE,
            std::ptr::null(),
            SecurityImpersonation,
            TokenImpersonation,
            &mut duplicate,
        )
    } == 0
    {
        return Err(failure("profile-load membership prerequisite"));
    }
    let duplicate = unsafe { OwnedHandle::from_raw_handle(duplicate) };
    let mut member = 0;
    if unsafe {
        CheckTokenMembership(
            duplicate.as_raw_handle(),
            admin_sid.as_mut_ptr().cast(),
            &mut member,
        )
    } == 0
    {
        return Err(failure("profile-load administrator membership"));
    }
    if member == 0 {
        return Err(Failure {
            operation: "profile-load requires existing administrative caller",
            native: 1314,
        });
    }
    for (name, operation) in [
        (SE_BACKUP_NAME, "profile-load backup privilege not enabled"),
        (
            SE_RESTORE_NAME,
            "profile-load restore privilege not enabled",
        ),
    ] {
        let mut luid = windows_sys::Win32::Foundation::LUID::default();
        if unsafe { LookupPrivilegeValueW(std::ptr::null(), name, &mut luid) } == 0 {
            return Err(failure("profile-load privilege lookup"));
        }
        let mut privileges = PRIVILEGE_SET {
            PrivilegeCount: 1,
            Control: PRIVILEGE_SET_ALL_NECESSARY,
            Privilege: [LUID_AND_ATTRIBUTES {
                Luid: luid,
                Attributes: SE_PRIVILEGE_ENABLED,
            }],
        };
        let mut present = 0;
        if unsafe { PrivilegeCheck(duplicate.as_raw_handle(), &mut privileges, &mut present) } == 0
        {
            return Err(failure("profile-load existing privilege check"));
        }
        if present == 0 {
            return Err(Failure {
                operation,
                native: 1314,
            });
        }
    }
    eprintln!("CAPABILITY_PROFILE_LOAD_PREREQUISITES administrative=true backup_enabled=true restore_enabled=true");
    Ok(())
}
fn verify_ordinary_token(token: &OwnedHandle, expected: PSID) -> Result<()> {
    let mut needed = 0;
    unsafe {
        GetTokenInformation(
            token.as_raw_handle(),
            TokenUser,
            std::ptr::null_mut(),
            0,
            &mut needed,
        )
    };
    if needed == 0 || needed > 65536 {
        return Err(failure("token user length"));
    }
    let mut bytes = vec![0u64; (needed as usize + 7) / 8];
    if unsafe {
        GetTokenInformation(
            token.as_raw_handle(),
            TokenUser,
            bytes.as_mut_ptr().cast(),
            needed,
            &mut needed,
        )
    } == 0
    {
        return Err(failure("token user"));
    }
    if unsafe { EqualSid((*(bytes.as_ptr().cast::<TOKEN_USER>())).User.Sid, expected) } == 0 {
        return Err(Failure {
            operation: "ordinary token identity mismatch",
            native: 0,
        });
    }
    let mut admin = [0u64; 9];
    let mut length = std::mem::size_of_val(&admin) as u32;
    if unsafe {
        CreateWellKnownSid(
            WinBuiltinAdministratorsSid,
            std::ptr::null_mut(),
            admin.as_mut_ptr().cast(),
            &mut length,
        )
    } == 0
    {
        return Err(failure("administrator SID"));
    }
    let mut duplicate = std::ptr::null_mut();
    if unsafe {
        DuplicateTokenEx(
            token.as_raw_handle(),
            TOKEN_QUERY | TOKEN_IMPERSONATE,
            std::ptr::null(),
            SecurityImpersonation,
            TokenImpersonation,
            &mut duplicate,
        )
    } == 0
    {
        return Err(failure("membership token"));
    }
    let duplicate = unsafe { OwnedHandle::from_raw_handle(duplicate) };
    let mut member = 0;
    if unsafe {
        CheckTokenMembership(
            duplicate.as_raw_handle(),
            admin.as_mut_ptr().cast(),
            &mut member,
        )
    } == 0
    {
        return Err(failure("ordinary nonadmin check"));
    }
    if member != 0 {
        return Err(Failure {
            operation: "account unexpectedly administrator",
            native: 0,
        });
    }
    for (class, expected) in [(TokenType, TokenPrimary as u32), (TokenIsAppContainer, 0)] {
        let mut actual = 0u32;
        let mut returned = 0;
        if unsafe {
            GetTokenInformation(
                token.as_raw_handle(),
                class,
                (&mut actual as *mut u32).cast(),
                4,
                &mut returned,
            )
        } == 0
        {
            return Err(failure("ordinary token kind"));
        }
        if returned != 4 || actual != expected {
            return Err(Failure {
                operation: "unexpected ordinary token flags",
                native: 0,
            });
        }
    }
    Ok(())
}
fn as_identity<T>(identity: &Identity, operation: impl FnOnce() -> Result<T>) -> Result<T> {
    if unsafe { ImpersonateLoggedOnUser(identity.token()?.as_raw_handle()) } == 0 {
        return Err(failure("profile identity impersonation"));
    }
    // Native profile operations below return errors, never panic across identity switch.
    let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(operation));
    if unsafe { RevertToSelf() } == 0 {
        return Err(failure("profile identity revert"));
    }
    match outcome {
        Ok(value) => value,
        Err(_) => Err(Failure {
            operation: "profile operation panicked",
            native: 0,
        }),
    }
}
fn precreation_profile_folder(result: Result<PathBuf>) -> Result<Option<PathBuf>> {
    match result {
        Ok(folder) => Ok(Some(folder)),
        Err(error) if error.operation == "profile folder query" && error.native == 0x80070002 => {
            Ok(None)
        }
        Err(error) => Err(error),
    }
}
fn profile_folder(sid: PSID) -> Result<PathBuf> {
    let mut sid_text = std::ptr::null_mut();
    if unsafe { ConvertSidToStringSidW(sid, &mut sid_text) } == 0 {
        return Err(failure("profile SID encoding"));
    }
    let mut folder = std::ptr::null_mut();
    let code = unsafe { GetAppContainerFolderPath(sid_text, &mut folder) };
    unsafe { LocalFree(sid_text.cast()) };
    if code < 0 {
        return Err(Failure {
            operation: "profile folder query",
            native: code as u32,
        });
    }
    if folder.is_null() {
        return Err(Failure {
            operation: "missing profile folder",
            native: 0,
        });
    }
    let mut length = 0;
    while length < 32768 && unsafe { *folder.add(length) } != 0 {
        length += 1;
    }
    let result = if length == 32768 {
        Err(Failure {
            operation: "profile folder length",
            native: 0,
        })
    } else {
        String::from_utf16(unsafe { std::slice::from_raw_parts(folder, length) })
            .map(PathBuf::from)
            .map_err(|_| Failure {
                operation: "invalid profile folder encoding",
                native: 0,
            })
    };
    unsafe { CoTaskMemFree(folder.cast()) };
    result
}
fn require_unloaded_hive<H>(state: &HiveState<H>) -> Result<()> {
    if matches!(state, HiveState::NotLoaded | HiveState::Unloaded) {
        Ok(())
    } else {
        Err(Failure {
            operation: "ordinary profile deletion requires unloaded hive",
            native: 0,
        })
    }
}
fn cleanup_ordinary_profile(identity: &mut Identity) -> Result<()> {
    require_unloaded_hive(&identity.hive)?;
    if identity.ordinary_profile_state == ProfileCleanupState::Complete {
        return Ok(());
    }
    if identity.ordinary_profile_folder.is_none() {
        if let Some(token) = &identity.token {
            let mut length = 0;
            unsafe {
                GetUserProfileDirectoryW(token.as_raw_handle(), std::ptr::null_mut(), &mut length)
            };
            if length > 0 && length <= 32768 {
                let mut text = vec![0u16; length as usize];
                if unsafe {
                    GetUserProfileDirectoryW(token.as_raw_handle(), text.as_mut_ptr(), &mut length)
                } != 0
                {
                    if let Some(end) = text.iter().position(|unit| *unit == 0) {
                        identity.ordinary_profile_folder = Some(PathBuf::from(
                            String::from_utf16(&text[..end]).map_err(|_| Failure {
                                operation: "ordinary profile path encoding",
                                native: 0,
                            })?,
                        ));
                    }
                }
            }
        }
    }
    let mut raw_sid = std::ptr::null_mut();
    if unsafe { ConvertSidToStringSidW(identity.sid_ptr(), &mut raw_sid) } == 0 {
        return Err(failure("ordinary profile identity"));
    }
    let confirmed_missing = std::cell::Cell::new(false);
    let result = advance_profile_cleanup(
        &mut identity.ordinary_profile_state,
        || {
            if unsafe { DeleteProfileW(raw_sid, std::ptr::null(), std::ptr::null()) } == 0 {
                let code = unsafe { windows_sys::Win32::Foundation::GetLastError() };
                if code == windows_sys::Win32::Foundation::ERROR_FILE_NOT_FOUND
                    || code == windows_sys::Win32::Foundation::ERROR_PATH_NOT_FOUND
                {
                    confirmed_missing.set(true);
                } else {
                    return Err(Failure {
                        operation: "delete exact ordinary user profile",
                        native: code,
                    });
                }
            }
            Ok(())
        },
        || {
            if confirmed_missing.get() {
                return Ok(FolderObservation::Absent);
            }
            let folder = identity.ordinary_profile_folder.as_ref().ok_or(Failure {
                operation: "ordinary profile absence identity unavailable",
                native: 0,
            })?;
            match std::fs::symlink_metadata(folder) {
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                    Ok(FolderObservation::Absent)
                }
                Ok(_) => Ok(FolderObservation::Present),
                Err(error) => Err(Failure {
                    operation: "ordinary profile absence unconfirmed",
                    native: error.raw_os_error().unwrap_or(0) as u32,
                }),
            }
        },
    );
    unsafe { LocalFree(raw_sid.cast()) };
    result
}
struct Probe {
    process: OwnedHandle,
    thread: OwnedHandle,
    job: Option<OwnedHandle>,
    contained: bool,
    reaped: bool,
}
impl Probe {
    // Only newly created suspended probes from the future matrix may be adopted.
    fn contain(&mut self) -> Result<()> {
        let raw = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
        if raw.is_null() {
            return Err(failure("probe job"));
        }
        self.job = Some(unsafe { OwnedHandle::from_raw_handle(raw) });
        let job = self.job.as_ref().expect("job was installed");
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if unsafe {
            SetInformationJobObject(
                job.as_raw_handle(),
                JobObjectExtendedLimitInformation,
                (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                std::mem::size_of_val(&limits) as u32,
            )
        } == 0
            || unsafe {
                AssignProcessToJobObject(job.as_raw_handle(), self.process.as_raw_handle())
            } == 0
        {
            return Err(failure("probe containment"));
        }
        self.contained = true;
        Ok(())
    }
    fn stop(&mut self) -> Result<()> {
        if self.reaped {
            return Ok(());
        }
        if self.contained {
            if unsafe {
                TerminateJobObject(self.job.as_ref().expect("contained job").as_raw_handle(), 1)
            } == 0
            {
                return Err(failure("stop owned probe job"));
            }
        } else if unsafe { TerminateProcess(self.process.as_raw_handle(), 1) } == 0 {
            return Err(failure("stop unresumed probe"));
        }
        if unsafe { WaitForSingleObject(self.process.as_raw_handle(), 5000) } != WAIT_OBJECT_0 {
            return Err(failure("reap owned probe"));
        }
        if !self.contained {
            self.reaped = true;
            return Ok(());
        }
        // The matrix must not use an active descendant after parent exit.
        let mut basic = JOBOBJECT_BASIC_ACCOUNTING_INFORMATION::default();
        if unsafe {
            QueryInformationJobObject(
                self.job.as_ref().expect("contained job").as_raw_handle(),
                JobObjectBasicAccountingInformation,
                (&mut basic as *mut JOBOBJECT_BASIC_ACCOUNTING_INFORMATION).cast(),
                std::mem::size_of_val(&basic) as u32,
                std::ptr::null_mut(),
            )
        } == 0
        {
            return Err(failure("probe job accounting"));
        }
        if basic.ActiveProcesses != 0 {
            return Err(Failure {
                operation: "owned descendants remain",
                native: basic.ActiveProcesses,
            });
        }
        self.reaped = true;
        Ok(())
    }
}
impl Drop for Probe {
    fn drop(&mut self) {
        let _ = self.stop();
    }
}

pub(super) struct Coordinator {
    identities: Vec<Identity>,
    private_user: Option<private_user_objects::PrivateUserObjects>,
    probes: Vec<Probe>,
    cleaned: bool,
}
impl Coordinator {
    pub(super) fn new() -> Result<Self> {
        if !hosted_opt_in() {
            return Err(Failure {
                operation: "disposable capability opt-in required",
                native: 0,
            });
        }
        let mut existing_thread_token = std::ptr::null_mut();
        if unsafe {
            OpenThreadToken(
                GetCurrentThread(),
                TOKEN_QUERY,
                1,
                &mut existing_thread_token,
            )
        } != 0
        {
            drop(unsafe { OwnedHandle::from_raw_handle(existing_thread_token) });
            return Err(Failure {
                operation: "coordinator must start outside impersonation",
                native: 0,
            });
        }
        if unsafe { windows_sys::Win32::Foundation::GetLastError() }
            != windows_sys::Win32::Foundation::ERROR_NO_TOKEN
        {
            return Err(failure("coordinator thread token prerequisite"));
        }
        let nonce = rand::random::<u64>();
        let mut coordinator = Self {
            private_user: None,
            identities: Vec::new(),
            probes: Vec::new(),
            cleaned: false,
        };
        // Install both ownership records before any account/profile side effect.
        for role in ['a', 'b'] {
            coordinator.identities.push(Identity {
                name: wide(format!("tc{nonce:016x}{role}")),
                created: false,
                sid: Vec::new(),
                identity_binding: IdentityBinding::Unattempted,
                token: None,
                ordinary_profile_state: ProfileCleanupState::DeleteNeeded,
                ordinary_profile_folder: None,
                hive: HiveState::NotLoaded,
                profile: Profile {
                    name: wide(format!("tuari.capability.{nonce:016x}.{role}")),
                    state: ProfileCleanupState::Unowned,
                    folder: None,
                },
            });
        }
        Ok(coordinator)
    }
    // The future matrix transfers only its own newly created suspended children.
    fn hold_suspended_probe(&mut self, process: OwnedHandle, thread: OwnedHandle) -> Result<usize> {
        self.probes.push(Probe {
            process,
            thread,
            job: None,
            contained: false,
            reaped: false,
        });
        let index = self.probes.len() - 1;
        // Ownership remains here even if containment setup or the budget fails.
        if self.probes.len() > 8 {
            return Err(Failure {
                operation: "probe count exceeds lifecycle budget",
                native: 0,
            });
        }
        self.probes[index].contain()?;
        Ok(index)
    }
    fn resume_probe(&self, index: usize) -> Result<()> {
        let probe = self.probes.get(index).ok_or(Failure {
            operation: "unknown owned probe",
            native: 0,
        })?;
        if !probe.contained || probe.reaped {
            return Err(Failure {
                operation: "probe is not safely contained",
                native: 0,
            });
        }
        let previous = unsafe { ResumeThread(probe.thread.as_raw_handle()) };
        let native = if previous == u32::MAX {
            unsafe { windows_sys::Win32::Foundation::GetLastError() }
        } else {
            0
        };
        eprintln!(
            "CAPABILITY_PROBE_RESUME case={} previous={} native={}",
            index, previous, native
        );
        if previous == u32::MAX {
            return Err(Failure {
                operation: "resume contained probe",
                native,
            });
        }
        if previous != 1 {
            return Err(Failure {
                operation: "unexpected probe suspend count",
                native: 0,
            });
        }
        Ok(())
    }
    fn prepare(&mut self) -> Result<()> {
        if self.cleaned || self.identities.iter().any(|identity| identity.created) {
            return Err(Failure {
                operation: "coordinator cannot be reused",
                native: 0,
            });
        }
        if !hosted_opt_in() {
            return Err(Failure {
                operation: "disposable capability opt-in required",
                native: 0,
            });
        }
        require_profile_load_privileges()?;
        for identity in &mut self.identities {
            identity.create_account()?;
            identity.load_ordinary_hive()?;
        }
        if unsafe { EqualSid(self.identities[0].sid_ptr(), self.identities[1].sid_ptr()) } != 0 {
            return Err(Failure {
                operation: "ordinary account identities coincide",
                native: 0,
            });
        }
        for identity in &mut self.identities {
            let folder = as_identity(identity, || {
                let mut sid = std::ptr::null_mut();
                let code = unsafe {
                    DeriveAppContainerSidFromAppContainerName(
                        identity.profile.name.as_ptr(),
                        &mut sid,
                    )
                };
                if code < 0 {
                    return Err(Failure {
                        operation: "derive attempt profile identity",
                        native: code as u32,
                    });
                }
                let folder = precreation_profile_folder(profile_folder(sid));
                unsafe { FreeSid(sid) };
                let folder = folder?;
                if let Some(path) = &folder {
                    match std::fs::symlink_metadata(path) {
                        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                        _ => {
                            return Err(Failure {
                                operation: "refuse existing or unqueryable profile storage",
                                native: 0,
                            })
                        }
                    }
                }
                Ok(folder)
            })?;
            identity.profile.folder = folder;
            identity.profile.state = ProfileCleanupState::DeleteNeeded;
            let result = as_identity(identity, || {
                let mut sid = std::ptr::null_mut();
                let code = unsafe {
                    CreateAppContainerProfile(
                        identity.profile.name.as_ptr(),
                        wide("Tuari disposable kernel proof").as_ptr(),
                        wide("Attempt-owned disposable proof only").as_ptr(),
                        std::ptr::null(),
                        0,
                        &mut sid,
                    )
                };
                if code < 0 {
                    return Err(Failure {
                        operation: "create unique sandbox profile",
                        native: code as u32,
                    });
                }
                // A missing folder is allowed ONLY before creation. Once the
                // native create succeeds, this query and actual directory must exist.
                let folder = profile_folder(sid);
                unsafe { FreeSid(sid) };
                let folder = folder?;
                let metadata = std::fs::symlink_metadata(&folder).map_err(|_| Failure {
                    operation: "created profile folder unavailable",
                    native: 0,
                })?;
                if !metadata.is_dir() || metadata.file_type().is_symlink() {
                    return Err(Failure {
                        operation: "created profile folder shape",
                        native: 0,
                    });
                }
                Ok(folder)
            });
            match result {
                Ok(folder) => identity.profile.folder = Some(folder),
                Err(error) => {
                    // An existing profile is never ours to adopt or delete.
                    if error.native == 0x800700b7 {
                        identity.profile.state = ProfileCleanupState::Unowned;
                    }
                    return Err(error);
                }
            }
        }
        // Publish ownership before any fallible setup/association mutation.
        self.private_user = Some(private_user_objects::PrivateUserObjects::new(
            &self.identities,
        )?);
        self.private_user.as_mut().unwrap().prepare()?;
        Ok(())
    }
    pub(super) fn cleanup(&mut self) -> CleanupReport {
        let mut report = CleanupReport::default();
        if self.identities.is_empty() && self.probes.is_empty() && self.private_user.is_none() {
            self.cleaned = true;
            return report;
        }
        if unsafe { RevertToSelf() } == 0 {
            report.errors.push(failure("cleanup identity revert"));
            return report;
        }
        for probe in &mut self.probes {
            if let Err(error) = probe.stop() {
                report.errors.push(error);
            }
        }
        if self.probes.iter().any(|probe| !probe.reaped) {
            return report;
        }
        self.probes.clear();
        if let Some(objects) = &mut self.private_user {
            if let Err(error) = objects.release(true) {
                report.errors.push(error);
                return report;
            }
        }
        self.private_user = None;
        for (slot, identity) in self.identities.iter_mut().enumerate().rev() {
            if let Err(unresolved) =
                account_cleanup_authority(identity.created, identity.identity_binding, slot)
            {
                // No later SID query may adopt a possibly replaced account.
                report.unresolved.push(unresolved);
                continue;
            }
            if identity.profile.state.pending() {
                let mut progress = identity.profile.state;
                let result = as_identity(identity, || {
                    advance_profile_cleanup(
                        &mut progress,
                        || {
                            let code = unsafe {
                                DeleteAppContainerProfile(identity.profile.name.as_ptr())
                            };
                            if code < 0 {
                                return Err(Failure {
                                    operation: "delete owned sandbox profile",
                                    native: code as u32,
                                });
                            }
                            Ok(())
                        },
                        || {
                            let folder = identity.profile.folder.as_ref().ok_or(Failure {
                                operation:
                                    "sandbox folder identity unavailable after partial setup",
                                native: 0,
                            })?;
                            match std::fs::symlink_metadata(folder) {
                                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                                    Ok(FolderObservation::Absent)
                                }
                                Ok(_) => Ok(FolderObservation::Present),
                                Err(error) => Err(Failure {
                                    operation: "sandbox folder absence unconfirmed",
                                    native: error.raw_os_error().unwrap_or(0) as u32,
                                }),
                            }
                        },
                    )
                });
                // Retain successful deletion even if observation, panic or revert failed.
                identity.profile.state = progress;
                if let Err(error) = result {
                    let revert_failed = error.operation == "profile identity revert";
                    report.errors.push(error);
                    if revert_failed {
                        return report;
                    }
                    continue;
                }
            }
            if identity.created {
                if let Err(error) = identity.verify_account() {
                    report.errors.push(error);
                    continue;
                }
                if matches!(identity.hive, HiveState::LoadUncertain) {
                    report
                        .unresolved
                        .push(UnresolvedCleanup::OrdinaryHiveHandleUnbound { slot });
                    continue;
                }
                if let Err(error) = identity.unload_ordinary_hive() {
                    report.errors.push(error);
                    continue;
                }
                if let Err(error) = cleanup_ordinary_profile(identity) {
                    report.errors.push(error);
                    continue;
                }
                if let Err(error) = identity.verify_account() {
                    report.errors.push(error);
                    continue;
                }
                let code = unsafe { NetUserDel(std::ptr::null(), identity.name.as_ptr()) };
                if code != 0 {
                    report.errors.push(Failure {
                        operation: "delete owned ordinary account",
                        native: code,
                    });
                    continue;
                }
                match identity.account_absent() {
                    Ok(true) => {
                        identity.created = false;
                        identity.token = None;
                    }
                    _ => report.errors.push(Failure {
                        operation: "ordinary account absence unconfirmed",
                        native: 0,
                    }),
                }
            }
        }
        self.cleaned = report.errors.is_empty()
            && report.unresolved.is_empty()
            && self
                .identities
                .iter()
                .all(|identity| !identity.created && !identity.profile.state.pending());
        report
    }
    // Always explicit, including a panic/timeout reported by a probe. Drop is fallback only.
    pub(super) fn run<T>(&mut self, body: impl FnOnce(&mut Self) -> Result<T>) -> Result<T> {
        privileges::with_profile_privileges(|| {
            self.execute(|coordinator| {
                coordinator.prepare()?;
                body(coordinator)
            })
        })
    }
    fn execute<T>(&mut self, body: impl FnOnce(&mut Self) -> Result<T>) -> Result<T> {
        let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| body(self)));
        let report = self.cleanup();
        eprintln!(
            "CAPABILITY_CLEANUP_REPORT cleaned={} errors={} unresolved={}",
            self.cleaned,
            report.errors.len(),
            report.unresolved.len()
        );
        let outcome = match outcome {
            Ok(value) => value,
            Err(_) => Err(Failure {
                operation: "coordinated probe panicked",
                native: 0,
            }),
        };
        settle_cleanup(outcome, report)
    }
}
impl Drop for Coordinator {
    fn drop(&mut self) {
        if !self.cleaned {
            let report = self.cleanup();
            for issue in report.unresolved {
                eprintln!("CAPABILITY_PROOF_UNRESOLVED_CLEANUP_IDENTITY {issue:?}");
            }
            for error in report.errors {
                eprintln!(
                    "capability lifecycle cleanup operation={} native={}",
                    error.operation, error.native
                );
            }
        }
    }
}

#[path = "portable_capability_kernel.rs"]
mod kernel_matrix;
#[path = "portable_private_user_objects.rs"]
mod private_user_objects;
#[path = "portable_capability_privileges.rs"]
mod privileges;

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    #[test]
    fn loaded_hive_is_retained_until_explicit_unload_and_not_generic_handle_drop() {
        let mut state = HiveState::NotLoaded;
        acquire_hive(&mut state, || (Some(17u32), Ok(()))).unwrap();
        assert_eq!(state, HiveState::Loaded(17));
        assert!(require_unloaded_hive(&state).is_err());
        release_hive(&mut state, |handle| {
            assert_eq!(*handle, 17);
            Ok(())
        })
        .unwrap();
        assert_eq!(state, HiveState::Unloaded);
        require_unloaded_hive(&state).unwrap();
        release_hive(&mut state, |_| {
            panic!("successful unload cannot be retried")
        })
        .unwrap();
    }
    #[test]
    fn failed_unload_retains_exact_hprofile_for_retry() {
        let mut state = HiveState::Loaded(23u32);
        let first = release_hive(&mut state, |handle| {
            assert_eq!(*handle, 23);
            Err(Failure {
                operation: "injected unload failure",
                native: 5,
            })
        });
        assert_eq!(first.unwrap_err().native, 5);
        assert_eq!(state, HiveState::Loaded(23));
        assert!(require_unloaded_hive(&state).is_err());
        release_hive(&mut state, |handle| {
            assert_eq!(*handle, 23);
            Ok(())
        })
        .unwrap();
        assert_eq!(state, HiveState::Unloaded);
    }
    #[test]
    fn failed_load_retains_returned_handle_or_explicit_uncertainty() {
        for returned in [None, Some(31u32)] {
            let mut state = HiveState::NotLoaded;
            let result = acquire_hive(&mut state, || {
                (
                    returned,
                    Err(Failure {
                        operation: "injected profile load",
                        native: 2,
                    }),
                )
            });
            assert_eq!(result.unwrap_err().native, 2);
            if returned.is_some() {
                assert_eq!(state, HiveState::Loaded(31));
                release_hive(&mut state, |handle| {
                    assert_eq!(*handle, 31);
                    Ok(())
                })
                .unwrap();
            } else {
                assert_eq!(state, HiveState::LoadUncertain);
                assert!(release_hive(&mut state, |_| panic!("no known handle")).is_err());
            }
            assert!(acquire_hive(&mut state, || panic!("never adopt a later hive")).is_err());
        }
    }
    #[test]
    fn successful_load_without_handle_and_load_panic_never_claim_cleanup() {
        let mut state: HiveState<u32> = HiveState::NotLoaded;
        assert!(acquire_hive(&mut state, || (None, Ok(()))).is_err());
        assert_eq!(state, HiveState::LoadUncertain);
        let mut state: HiveState<u32> = HiveState::NotLoaded;
        let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            acquire_hive(&mut state, || panic!("injected load boundary"))
        }));
        assert!(outcome.is_err());
        assert_eq!(state, HiveState::LoadUncertain);
    }
    #[test]
    fn hive_uncertainty_overrides_successful_kernel_result() {
        let report = CleanupReport {
            errors: Vec::new(),
            unresolved: vec![UnresolvedCleanup::OrdinaryHiveHandleUnbound { slot: 1 }],
        };
        assert_eq!(settle_cleanup(Ok(()), report).unwrap_err().native, 1);
    }
    #[test]
    fn precreation_only_accepts_exact_missing_profile_query_not_postcreation() {
        let absent = Failure {
            operation: "profile folder query",
            native: 0x80070002,
        };
        assert_eq!(precreation_profile_folder(Err(absent)).unwrap(), None);
        assert!(precreation_profile_folder(Err(Failure {
            operation: "profile folder query",
            native: 0x80070005
        }))
        .is_err());
        assert!(precreation_profile_folder(Err(Failure {
            operation: "created profile folder unavailable",
            native: 0x80070002
        }))
        .is_err());
        assert_eq!(
            precreation_profile_folder(Ok(PathBuf::from("owned-fixture"))).unwrap(),
            Some(PathBuf::from("owned-fixture"))
        );
    }
    #[test]
    fn delete_success_observation_error_retries_only_observation() {
        let deletes = Cell::new(0);
        let observations = Cell::new(0);
        let mut state = ProfileCleanupState::DeleteNeeded;
        let first = advance_profile_cleanup(
            &mut state,
            || {
                deletes.set(deletes.get() + 1);
                Ok(())
            },
            || {
                observations.set(observations.get() + 1);
                Err(Failure {
                    operation: "injected observation error",
                    native: 5,
                })
            },
        );
        assert_eq!(first.unwrap_err().native, 5);
        assert_eq!(state, ProfileCleanupState::ObserveAbsence);
        advance_profile_cleanup(
            &mut state,
            || panic!("successful profile delete must not be repeated"),
            || {
                observations.set(observations.get() + 1);
                Ok(FolderObservation::Absent)
            },
        )
        .unwrap();
        assert_eq!((deletes.get(), observations.get()), (1, 2));
        assert_eq!(state, ProfileCleanupState::Complete);
    }
    #[test]
    fn present_and_inaccessible_folder_never_complete_cleanup() {
        let mut state = ProfileCleanupState::ObserveAbsence;
        let present = advance_profile_cleanup(
            &mut state,
            || panic!("no re-delete"),
            || Ok(FolderObservation::Present),
        );
        assert_eq!(
            present.unwrap_err().operation,
            "sandbox folder still present"
        );
        let denied = advance_profile_cleanup(
            &mut state,
            || panic!("no re-delete"),
            || {
                Err(Failure {
                    operation: "injected denied",
                    native: 5,
                })
            },
        );
        assert_eq!(denied.unwrap_err().native, 5);
        assert_eq!(state, ProfileCleanupState::ObserveAbsence);
        advance_profile_cleanup(
            &mut state,
            || panic!("no re-delete"),
            || Ok(FolderObservation::Absent),
        )
        .unwrap();
        assert_eq!(state, ProfileCleanupState::Complete);
    }
    #[test]
    fn failed_delete_retries_delete_without_observing_early() {
        let mut state = ProfileCleanupState::DeleteNeeded;
        let error = advance_profile_cleanup(
            &mut state,
            || {
                Err(Failure {
                    operation: "injected delete failure",
                    native: 32,
                })
            },
            || panic!("observation cannot follow a failed delete"),
        );
        assert_eq!(error.unwrap_err().native, 32);
        assert_eq!(state, ProfileCleanupState::DeleteNeeded);
        advance_profile_cleanup(&mut state, || Ok(()), || Ok(FolderObservation::Absent)).unwrap();
        assert_eq!(state, ProfileCleanupState::Complete);
    }
    #[test]
    fn post_delete_observer_panic_preserves_delete_success() {
        let mut state = ProfileCleanupState::DeleteNeeded;
        let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            advance_profile_cleanup(
                &mut state,
                || Ok(()),
                || panic!("injected observation panic"),
            )
        }));
        assert!(outcome.is_err());
        assert_eq!(state, ProfileCleanupState::ObserveAbsence);
        advance_profile_cleanup(
            &mut state,
            || panic!("no re-delete"),
            || Ok(FolderObservation::Absent),
        )
        .unwrap();
        assert_eq!(state, ProfileCleanupState::Complete);
    }
    #[test]
    fn unowned_or_complete_profile_never_calls_native_boundaries() {
        for mut state in [ProfileCleanupState::Unowned, ProfileCleanupState::Complete] {
            advance_profile_cleanup(
                &mut state,
                || panic!("unowned delete"),
                || panic!("unneeded observation"),
            )
            .unwrap();
        }
    }
    #[test]
    fn sid_capture_uncertainty_is_typed_and_forbids_rebinding_or_name_only_delete() {
        for failure_stage in 0..3 {
            let mut binding = IdentityBinding::Unattempted;
            let visited = Cell::new(0);
            let captured: Result<Vec<u64>> = acquire_identity_baseline(&mut binding, || {
                for stage in 0..3 {
                    visited.set(visited.get() + 1);
                    if stage == failure_stage {
                        return Err(Failure {
                            operation: "injected SID API boundary",
                            native: stage,
                        });
                    }
                }
                Ok(vec![1])
            });
            assert_eq!(captured.unwrap_err().native, failure_stage);
            assert_eq!(visited.get(), failure_stage + 1);
            assert_eq!(binding, IdentityBinding::Uncertain);
            assert_eq!(
                account_cleanup_authority(true, binding, 1),
                Err(UnresolvedCleanup::AccountIdentityUnbound { slot: 1 })
            );
            let retry: Result<Vec<u64>> = acquire_identity_baseline(&mut binding, || {
                panic!("later identity must not be adopted")
            });
            assert_eq!(
                retry.unwrap_err().operation,
                "account identity capture cannot be retried"
            );
        }
        let mut binding = IdentityBinding::Unattempted;
        assert_eq!(
            acquire_identity_baseline(&mut binding, || Ok(vec![7])).unwrap(),
            vec![7]
        );
        assert_eq!(binding, IdentityBinding::Bound);
        assert!(account_cleanup_authority(true, binding, 0).is_ok());
        assert!(account_cleanup_authority(false, IdentityBinding::Unattempted, 0).is_ok());
    }
    #[test]
    fn unresolved_identity_overrides_successful_probe_outcome() {
        let report = CleanupReport {
            errors: Vec::new(),
            unresolved: vec![UnresolvedCleanup::AccountIdentityUnbound { slot: 0 }],
        };
        let result = settle_cleanup(Ok(()), report);
        assert_eq!(
            result.unwrap_err(),
            Failure {
                operation: "unresolved account identity requires hosted-job disposal",
                native: 1
            }
        );
    }

    #[test]
    fn empty_supervisor_cleans_after_probe_failure_without_native_operations() {
        let mut coordinator = Coordinator {
            private_user: None,
            identities: Vec::new(),
            probes: Vec::new(),
            cleaned: false,
        };
        let result: Result<()> = coordinator.execute(|_| {
            Err(Failure {
                operation: "synthetic probe exit",
                native: 101,
            })
        });
        assert_eq!(result.unwrap_err().native, 101);
        assert!(coordinator.cleaned);
    }
    #[test]
    fn empty_supervisor_cleans_after_caught_probe_panic_without_native_operations() {
        let mut coordinator = Coordinator {
            private_user: None,
            identities: Vec::new(),
            probes: Vec::new(),
            cleaned: false,
        };
        let result: Result<()> = coordinator.execute(|_| panic!("synthetic probe abort boundary"));
        assert_eq!(result.unwrap_err().operation, "coordinated probe panicked");
        assert!(coordinator.cleaned);
    }
}
