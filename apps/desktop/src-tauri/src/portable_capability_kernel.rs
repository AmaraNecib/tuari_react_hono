//! Explicit disposable-CI kernel opens. No production profile admission changes.
use super::*;
#[path = "portable_aap_control.rs"]
mod aap_control;
#[path = "portable_desktop_prerequisite.rs"]
pub(super) mod desktop_prerequisite;
#[path = "portable_probe_status.rs"]
mod probe_status;
use std::io::{Read, Seek, SeekFrom, Write};
use std::os::windows::fs::OpenOptionsExt;
use std::path::Path;
use std::time::{Duration, Instant};
use windows_sys::Win32::Foundation::{
    GetLastError, SetLastError, ERROR_ACCESS_DENIED, ERROR_INSUFFICIENT_BUFFER, GENERIC_READ,
    GENERIC_WRITE, INVALID_HANDLE_VALUE,
};
use windows_sys::Win32::Security::Authorization::*;
use windows_sys::Win32::Storage::FileSystem::*;
use windows_sys::Win32::System::SystemServices::SE_GROUP_ENABLED;

const CHILD: &str =
    "trusted_portable_root::capability_coordinator::kernel_matrix::capability_open_probe";
const EXACT: &str = "lpacEdgeStableNetworkSandbox";
const WRONG: &str = "tuariDisposableWrongNetworkCapability";
const EFFECTIVE: u32 = 0x0013_01bf;
const INHERITED: u32 = 0xe001_0000;

struct Local(*mut std::ffi::c_void);
impl Drop for Local {
    fn drop(&mut self) {
        unsafe { LocalFree(self.0) };
    }
}
struct Sid(*mut std::ffi::c_void);
impl Drop for Sid {
    fn drop(&mut self) {
        unsafe { FreeSid(self.0) };
    }
}
pub(super) fn sid_text(sid: PSID) -> Result<String> {
    let mut raw = std::ptr::null_mut();
    if unsafe { ConvertSidToStringSidW(sid, &mut raw) } == 0 {
        return Err(failure("SID text"));
    }
    let _memory = Local(raw.cast());
    let mut length = 0;
    while length < 256 && unsafe { *raw.add(length) } != 0 {
        length += 1;
    }
    if length == 256 {
        return Err(Failure {
            operation: "SID text length",
            native: 0,
        });
    }
    String::from_utf16(unsafe { std::slice::from_raw_parts(raw, length) }).map_err(|_| Failure {
        operation: "SID text encoding",
        native: 0,
    })
}
fn named_capability(name: &str) -> Result<Vec<u64>> {
    let mut groups = std::ptr::null_mut();
    let mut group_count = 0;
    let mut capabilities = std::ptr::null_mut();
    let mut count = 0;
    if unsafe {
        DeriveCapabilitySidsFromName(
            wide(name).as_ptr(),
            &mut groups,
            &mut group_count,
            &mut capabilities,
            &mut count,
        )
    } == 0
    {
        return Err(failure("derive named capability"));
    }
    let result = if count == 1 && !capabilities.is_null() {
        let sid = unsafe { *capabilities };
        let length = unsafe { GetLengthSid(sid) };
        if length > 0 && length <= 256 {
            let mut bytes = vec![0u64; (length as usize + 7) / 8];
            if unsafe { CopySid(length, bytes.as_mut_ptr().cast(), sid) } == 0 {
                Err(failure("copy capability"))
            } else {
                Ok(bytes)
            }
        } else {
            Err(Failure {
                operation: "capability length",
                native: 0,
            })
        }
    } else {
        Err(Failure {
            operation: "capability count",
            native: count,
        })
    };
    // API allocates arrays and each SID with LocalAlloc, not FreeSid.
    for (array, length) in [(groups, group_count), (capabilities, count)] {
        if !array.is_null() {
            for index in 0..length {
                unsafe { LocalFree((*array.add(index as usize)).cast()) };
            }
            unsafe { LocalFree(array.cast()) };
        }
    }
    result
}
fn install_sd(path: &Path, sddl: &str) -> Result<()> {
    let mut raw = std::ptr::null_mut();
    if unsafe {
        ConvertStringSecurityDescriptorToSecurityDescriptorW(
            wide(sddl).as_ptr(),
            1,
            &mut raw,
            std::ptr::null_mut(),
        )
    } == 0
    {
        return Err(failure("synthetic descriptor parse"));
    }
    let _memory = Local(raw);
    let mut acl = std::ptr::null_mut();
    let mut present = 0;
    let mut defaulted = 0;
    if unsafe { GetSecurityDescriptorDacl(raw, &mut present, &mut acl, &mut defaulted) } == 0
        || present == 0
        || acl.is_null()
    {
        return Err(failure("synthetic descriptor DACL"));
    }
    let handle = unsafe {
        CreateFileW(
            wide(path).as_ptr(),
            WRITE_DAC | READ_CONTROL,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            std::ptr::null(),
            OPEN_EXISTING,
            FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT,
            std::ptr::null_mut(),
        )
    };
    if handle == INVALID_HANDLE_VALUE {
        return Err(failure("synthetic descriptor open"));
    }
    let handle = unsafe { OwnedHandle::from_raw_handle(handle) };
    let code = unsafe {
        SetSecurityInfo(
            handle.as_raw_handle(),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            acl,
            std::ptr::null(),
        )
    };
    if code != 0 {
        return Err(Failure {
            operation: "synthetic descriptor install",
            native: code,
        });
    }
    Ok(())
}
fn descriptor(path: &Path) -> Result<Vec<u8>> {
    let handle = unsafe {
        CreateFileW(
            wide(path).as_ptr(),
            READ_CONTROL,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            std::ptr::null(),
            OPEN_EXISTING,
            FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT,
            std::ptr::null_mut(),
        )
    };
    if handle == INVALID_HANDLE_VALUE {
        return Err(failure("descriptor read open"));
    }
    let handle = unsafe { OwnedHandle::from_raw_handle(handle) };
    let mut raw = std::ptr::null_mut();
    let code = unsafe {
        GetSecurityInfo(
            handle.as_raw_handle(),
            SE_FILE_OBJECT,
            OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            &mut raw,
        )
    };
    if code != 0 {
        return Err(Failure {
            operation: "descriptor read",
            native: code,
        });
    }
    let _memory = Local(raw);
    let length = unsafe { GetSecurityDescriptorLength(raw) };
    if length == 0 || length > 65536 {
        return Err(Failure {
            operation: "descriptor length",
            native: 0,
        });
    }
    Ok(unsafe { std::slice::from_raw_parts(raw.cast::<u8>(), length as usize) }.to_vec())
}
fn require_target_descriptor(path: &Path, user: PSID, capability: PSID) -> Result<Vec<u8>> {
    let bytes = descriptor(path)?;
    // Read back self-relative descriptor using public accessors, independent of SDDL success.
    let raw = bytes.as_ptr().cast_mut().cast();
    let mut control = 0u16;
    let mut revision = 0;
    if unsafe { GetSecurityDescriptorControl(raw, &mut control, &mut revision) } == 0
        || control & SE_DACL_PROTECTED == 0
    {
        return Err(failure("synthetic private DACL protection"));
    }
    let mut owner = std::ptr::null_mut();
    let mut defaulted = 0;
    if unsafe { GetSecurityDescriptorOwner(raw, &mut owner, &mut defaulted) } == 0
        || unsafe { EqualSid(owner, user) } == 0
    {
        return Err(failure("target actual owner"));
    }
    let mut acl = std::ptr::null_mut();
    let mut present = 0;
    if unsafe { GetSecurityDescriptorDacl(raw, &mut present, &mut acl, &mut defaulted) } == 0
        || present == 0
        || acl.is_null()
    {
        return Err(failure("target DACL readback"));
    }
    if unsafe { (*acl).AceCount } != 3 {
        return Err(Failure {
            operation: "target ACE count",
            native: 0,
        });
    }
    let mut seen = [false; 3];
    for index in 0..3 {
        let mut ace = std::ptr::null_mut();
        if unsafe { GetAce(acl, index, &mut ace) } == 0 {
            return Err(failure("target ACE readback"));
        }
        let header = unsafe { &*ace.cast::<ACE_HEADER>() };
        if header.AceType != 0 || header.AceSize < 20 {
            return Err(Failure {
                operation: "target ACE shape",
                native: 0,
            });
        }
        let allow = unsafe { &*ace.cast::<ACCESS_ALLOWED_ACE>() };
        let sid = (&allow.SidStart as *const u32).cast_mut().cast();
        let slot = if unsafe { EqualSid(sid, user) } != 0
            && allow.Mask == 0x001f01ff
            && header.AceFlags == 3
        {
            0
        } else if unsafe { EqualSid(sid, capability) } != 0
            && allow.Mask == EFFECTIVE
            && header.AceFlags == 0
        {
            1
        } else if unsafe { EqualSid(sid, capability) } != 0
            && allow.Mask == INHERITED
            && header.AceFlags == 11
        {
            2
        } else {
            return Err(Failure {
                operation: "unexpected target grant",
                native: 0,
            });
        };
        if seen[slot] {
            return Err(Failure {
                operation: "duplicate target grant",
                native: 0,
            });
        }
        seen[slot] = true;
    }
    if !seen.iter().all(|value| *value) {
        return Err(Failure {
            operation: "target grant missing",
            native: 0,
        });
    }
    Ok(bytes)
}
fn require_inherited_child(path: &Path, user: PSID, capability: PSID) -> Result<Vec<u8>> {
    let bytes = descriptor(path)?;
    let raw = bytes.as_ptr().cast_mut().cast();
    let mut owner = std::ptr::null_mut();
    let mut defaulted = 0;
    if unsafe { GetSecurityDescriptorOwner(raw, &mut owner, &mut defaulted) } == 0
        || unsafe { EqualSid(owner, user) } == 0
    {
        return Err(failure("inherited child owner"));
    }
    let mut acl = std::ptr::null_mut();
    let mut present = 0;
    if unsafe { GetSecurityDescriptorDacl(raw, &mut present, &mut acl, &mut defaulted) } == 0
        || present == 0
        || acl.is_null()
    {
        return Err(failure("inherited child DACL"));
    }
    if unsafe { (*acl).AceCount } != 2 {
        return Err(Failure {
            operation: "inherited child ACE count",
            native: 0,
        });
    }
    let mut seen = [false; 2];
    for index in 0..2 {
        let mut raw_ace = std::ptr::null_mut();
        if unsafe { GetAce(acl, index, &mut raw_ace) } == 0 {
            return Err(failure("inherited child ACE"));
        }
        let ace = unsafe { &*raw_ace.cast::<ACCESS_ALLOWED_ACE>() };
        if ace.Header.AceType != 0
            || ace.Header.AceFlags & 0x10 == 0
            || ace.Header.AceFlags & !0x13 != 0
        {
            return Err(Failure {
                operation: "inherited child ACE flags",
                native: 0,
            });
        }
        let sid = (&ace.SidStart as *const u32).cast_mut().cast();
        let slot = if unsafe { EqualSid(sid, user) } != 0 && ace.Mask == 0x001f01ff {
            0
        } else if unsafe { EqualSid(sid, capability) } != 0 && ace.Mask == EFFECTIVE {
            1
        } else {
            return Err(Failure {
                operation: "unexpected inherited grant",
                native: 0,
            });
        };
        if seen[slot] {
            return Err(Failure {
                operation: "duplicate inherited grant",
                native: 0,
            });
        }
        seen[slot] = true;
    }
    if !seen.iter().all(|value| *value) {
        return Err(Failure {
            operation: "inherited grant missing",
            native: 0,
        });
    }
    Ok(bytes)
}
fn validate_token_size(returned: bool, native: u32, required: u32) -> Result<()> {
    if !returned && native != ERROR_INSUFFICIENT_BUFFER {
        return Err(Failure {
            operation: "probe token size query",
            native,
        });
    }
    if returned || required == 0 || required > 65536 {
        return Err(Failure {
            operation: "probe token size contract",
            native: 0,
        });
    }
    Ok(())
}
fn validate_token_result(
    returned: bool,
    native: u32,
    required: u32,
    capacity: u32,
    minimum: u32,
) -> Result<()> {
    if !returned {
        return Err(Failure {
            operation: "probe token query",
            native,
        });
    }
    if required < minimum || required > capacity {
        return Err(Failure {
            operation: "probe token result bounds",
            native: 0,
        });
    }
    Ok(())
}
fn token_query_failure(
    class: TOKEN_INFORMATION_CLASS,
    stage: u32,
    returned: bool,
    required: u32,
    error: Failure,
) -> Failure {
    // Stages: 1=size, 2=result, 3=group extent. Clamp untrusted lengths only in logs.
    eprintln!(
        "CAPABILITY_TOKEN_QUERY stage={} class={} returned={} required={} native={}",
        stage,
        class,
        returned,
        required.min(65537),
        error.native
    );
    error
}
pub(super) fn token_bytes(token: &OwnedHandle, class: TOKEN_INFORMATION_CLASS) -> Result<Vec<u64>> {
    let mut size = 0;
    unsafe { SetLastError(0) };
    let returned = unsafe {
        GetTokenInformation(
            token.as_raw_handle(),
            class,
            std::ptr::null_mut(),
            0,
            &mut size,
        )
    } != 0;
    let native = unsafe { GetLastError() };
    validate_token_size(returned, native, size)
        .map_err(|error| token_query_failure(class, 1, returned, size, error))?;
    let capacity = size;
    // Keep the backing allocation large enough for even a zero-group typed header.
    let storage = (size as usize).max(std::mem::size_of::<TOKEN_GROUPS>());
    let mut bytes = vec![0u64; (storage + 7) / 8];
    unsafe { SetLastError(0) };
    let returned = unsafe {
        GetTokenInformation(
            token.as_raw_handle(),
            class,
            bytes.as_mut_ptr().cast(),
            capacity,
            &mut size,
        )
    } != 0;
    let native = unsafe { GetLastError() };
    let minimum = if class == TokenAppContainerSid {
        std::mem::size_of::<TOKEN_APPCONTAINER_INFORMATION>() as u32
    } else if class == TokenUser {
        std::mem::size_of::<TOKEN_USER>() as u32
    } else if class == TokenIntegrityLevel {
        std::mem::size_of::<TOKEN_MANDATORY_LABEL>() as u32
    } else {
        std::mem::size_of::<u32>() as u32
    };
    validate_token_result(returned, native, size, capacity, minimum)
        .map_err(|error| token_query_failure(class, 2, returned, size, error))?;
    if class == TokenGroups || class == TokenCapabilities {
        let count = bytes[0] as u32;
        let offset = std::mem::offset_of!(TOKEN_GROUPS, Groups);
        let extent = offset.checked_add(
            (count as usize).saturating_mul(std::mem::size_of::<SID_AND_ATTRIBUTES>()),
        );
        if count != 0 && extent.map_or(true, |extent| extent > size as usize) {
            return Err(token_query_failure(
                class,
                3,
                true,
                size,
                Failure {
                    operation: "probe token group extent",
                    native: 0,
                },
            ));
        }
    }
    Ok(bytes)
}
fn token_number(token: &OwnedHandle, class: TOKEN_INFORMATION_CLASS) -> Result<u32> {
    Ok(token_bytes(token, class)?[0] as u32)
}
fn inspect_probe_token(
    token: &OwnedHandle,
    user: PSID,
    sandbox: bool,
    capability: Option<PSID>,
    expected_package: Option<PSID>,
) -> Result<()> {
    super::privileges::require_probe_privileges_disabled(token)?;
    let actual = token_bytes(token, TokenUser)?;
    if unsafe { EqualSid((*(actual.as_ptr().cast::<TOKEN_USER>())).User.Sid, user) } == 0 {
        return Err(Failure {
            operation: "probe effective user mismatch",
            native: 0,
        });
    }
    if token_number(token, TokenType)? != TokenPrimary as u32
        || token_number(token, TokenIsAppContainer)? != u32::from(sandbox)
    {
        return Err(Failure {
            operation: "probe token flags mismatch",
            native: 0,
        });
    }
    if sandbox {
        let package = token_bytes(token, TokenAppContainerSid)?;
        let actual_package = unsafe {
            (*package.as_ptr().cast::<TOKEN_APPCONTAINER_INFORMATION>()).TokenAppContainer
        };
        if actual_package.is_null()
            || unsafe {
                EqualSid(
                    actual_package,
                    expected_package.ok_or(Failure {
                        operation: "owned package expectation missing",
                        native: 0,
                    })?,
                )
            } == 0
        {
            return Err(Failure {
                operation: "actual child package identity mismatch",
                native: 0,
            });
        }
    }
    // Owner-approved claim: public AppContainer launch plus observed AAP access.
    // No supported LPAC flag query is established; do not fabricate that result.
    let integrity = token_bytes(token, TokenIntegrityLevel)?;
    let integrity_sid = unsafe {
        (*(integrity.as_ptr().cast::<TOKEN_MANDATORY_LABEL>()))
            .Label
            .Sid
    };
    let count = unsafe { *GetSidSubAuthorityCount(integrity_sid) };
    if count == 0 {
        return Err(Failure {
            operation: "probe integrity SID",
            native: 0,
        });
    }
    let integrity_rid = unsafe { *GetSidSubAuthority(integrity_sid, u32::from(count - 1)) };
    if sandbox && integrity_rid != 4096 {
        return Err(Failure {
            operation: "sandbox is not low integrity",
            native: integrity_rid,
        });
    }
    eprintln!(
        "CAPABILITY_TOKEN integrity_rid={} appcontainer={} lpac_flag=not_queried installed_lpac=not_tested expected_user_match=true",
        integrity_rid, sandbox
    );
    let groups = token_bytes(token, TokenGroups)?;
    let groups = unsafe { &*groups.as_ptr().cast::<TOKEN_GROUPS>() };
    let mut admin = [0u64; 9];
    let mut size = std::mem::size_of_val(&admin) as u32;
    if unsafe {
        CreateWellKnownSid(
            WinBuiltinAdministratorsSid,
            std::ptr::null_mut(),
            admin.as_mut_ptr().cast(),
            &mut size,
        )
    } == 0
    {
        return Err(failure("probe admin SID"));
    }
    for group in
        unsafe { std::slice::from_raw_parts(groups.Groups.as_ptr(), groups.GroupCount as usize) }
    {
        if unsafe { EqualSid(group.Sid, admin.as_mut_ptr().cast()) } != 0 {
            return Err(Failure {
                operation: "probe has administrator group",
                native: 0,
            });
        }
    }
    let caps = token_bytes(token, TokenCapabilities)?;
    let caps = unsafe { &*caps.as_ptr().cast::<TOKEN_GROUPS>() };
    if sandbox {
        if caps.GroupCount != 1 {
            return Err(Failure {
                operation: "probe capability count",
                native: caps.GroupCount,
            });
        }
        let actual = unsafe { *caps.Groups.as_ptr() };
        if unsafe {
            EqualSid(
                actual.Sid,
                capability.ok_or(Failure {
                    operation: "expected capability absent",
                    native: 0,
                })?,
            )
        } == 0
            || actual.Attributes & (SE_GROUP_ENABLED as u32) == 0
        {
            return Err(Failure {
                operation: "probe capability identity or flags",
                native: 0,
            });
        }
    } else if caps.GroupCount != 0 {
        return Err(Failure {
            operation: "ordinary token unexpectedly has capability",
            native: 0,
        });
    }
    Ok(())
}
fn open_matrix(path: &Path, allow: bool) -> Result<()> {
    for rights in [GENERIC_READ, GENERIC_WRITE, DELETE] {
        let raw = unsafe {
            CreateFileW(
                wide(path).as_ptr(),
                rights,
                FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                std::ptr::null(),
                OPEN_EXISTING,
                FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT,
                std::ptr::null_mut(),
            )
        };
        if raw == INVALID_HANDLE_VALUE {
            let error = failure("actual kernel open");
            if allow || error.native != ERROR_ACCESS_DENIED {
                return Err(error);
            }
        } else {
            drop(unsafe { OwnedHandle::from_raw_handle(raw) }); // DELETE access only; never delete-on-close.
            if !allow {
                return Err(Failure {
                    operation: "private open unexpectedly allowed",
                    native: rights,
                });
            }
        }
    }
    Ok(())
}
struct Attributes {
    buffer: Vec<usize>,
    initialized: bool,
}
impl Attributes {
    fn new(capabilities: &SECURITY_CAPABILITIES) -> Result<Self> {
        let mut size = 0;
        unsafe { InitializeProcThreadAttributeList(std::ptr::null_mut(), 1, 0, &mut size) };
        if size == 0 || size > 65536 {
            return Err(failure("sandbox attributes size"));
        }
        let mut result = Self {
            buffer: vec![
                0;
                (size + std::mem::size_of::<usize>() - 1) / std::mem::size_of::<usize>()
            ],
            initialized: false,
        };
        if unsafe { InitializeProcThreadAttributeList(result.ptr(), 1, 0, &mut size) } == 0 {
            return Err(failure("sandbox attributes initialize"));
        }
        result.initialized = true;
        if unsafe {
            UpdateProcThreadAttribute(
                result.ptr(),
                0,
                PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES as usize,
                (capabilities as *const SECURITY_CAPABILITIES).cast(),
                std::mem::size_of::<SECURITY_CAPABILITIES>(),
                std::ptr::null_mut(),
                std::ptr::null(),
            )
        } == 0
        {
            return Err(failure("sandbox security capabilities"));
        }
        Ok(result)
    }
    fn ptr(&mut self) -> LPPROC_THREAD_ATTRIBUTE_LIST {
        self.buffer.as_mut_ptr().cast()
    }
}
impl Drop for Attributes {
    fn drop(&mut self) {
        if self.initialized {
            unsafe { DeleteProcThreadAttributeList(self.ptr()) };
        }
    }
}

fn readiness_committed(bytes: &[u8], expected: &[u8]) -> Result<bool> {
    if bytes.len() >= 128 {
        return Err(Failure {
            operation: "oversized readiness signal",
            native: 0,
        });
    }
    if bytes.last() != Some(&b'!') {
        return Ok(false);
    }
    if bytes != expected {
        return Err(Failure {
            operation: "wrong owned-child readiness identity",
            native: 0,
        });
    }
    Ok(true)
}
struct Readiness {
    path: PathBuf,
    file: Option<std::fs::File>,
    nonce: String,
}
impl Readiness {
    fn create(base: &Path, owner: PSID) -> Result<Self> {
        let nonce = format!(
            "{:016x}{:016x}",
            rand::random::<u64>(),
            rand::random::<u64>()
        );
        let path = base.join(format!("ready-{nonce}.bin"));
        let file = std::fs::OpenOptions::new()
            .create_new(true)
            .read(true)
            .write(true)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
            .open(&path)
            .map_err(|_| Failure {
                operation: "exclusive readiness file",
                native: 0,
            })?;
        let result = Self {
            path,
            file: Some(file),
            nonce,
        };
        install_sd(
            &result.path,
            &format!(
                "D:P(A;;GRGW;;;{})(A;;FA;;;SY)(A;;FA;;;BA)",
                sid_text(owner)?
            ),
        )?;
        Ok(result)
    }
    fn wait(&mut self, process: &OwnedHandle, pid: u32, probe_deadline: Instant) -> Result<()> {
        let expected = format!("ready:{}:{pid}!", self.nonce).into_bytes();
        loop {
            if probe_deadline.saturating_duration_since(Instant::now())
                <= Duration::from_millis(1000)
            {
                return Err(Failure {
                    operation: "post-open readiness missing within probe budget",
                    native: 258,
                });
            }
            if unsafe { WaitForSingleObject(process.as_raw_handle(), 0) } != 258 {
                return Err(Failure {
                    operation: "probe exited before post-open readiness",
                    native: 0,
                });
            }
            let file = self.file.as_mut().expect("retained readiness handle");
            file.seek(SeekFrom::Start(0)).map_err(|_| Failure {
                operation: "readiness seek",
                native: 0,
            })?;
            let mut bytes = [0u8; 128];
            let length = file.read(&mut bytes).map_err(|_| Failure {
                operation: "readiness bounded read",
                native: 0,
            })?;
            if readiness_committed(&bytes[..length], &expected)? {
                return Ok(());
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    }
}
impl Drop for Readiness {
    fn drop(&mut self) {
        drop(self.file.take());
        let _ = std::fs::remove_file(&self.path); // Exact attempt-owned file only.
    }
}
fn signal_post_open_readiness() -> Result<()> {
    let path = std::env::var_os("TUARI_CAPABILITY_READY_PATH").ok_or(Failure {
        operation: "readiness path missing",
        native: 0,
    })?;
    let nonce = std::env::var("TUARI_CAPABILITY_READY_NONCE").map_err(|_| Failure {
        operation: "readiness nonce missing",
        native: 0,
    })?;
    if nonce.len() != 32 || !nonce.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(Failure {
            operation: "readiness nonce malformed",
            native: 0,
        });
    }
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)
        .map_err(|_| Failure {
            operation: "owned child readiness open",
            native: 0,
        })?;
    let payload = format!("ready:{nonce}:{}", unsafe { GetCurrentProcessId() });
    file.write_all(payload.as_bytes()).map_err(|_| Failure {
        operation: "readiness payload",
        native: 0,
    })?;
    file.sync_all().map_err(|_| Failure {
        operation: "readiness flush",
        native: 0,
    })?;
    file.write_all(b"!").map_err(|_| Failure {
        operation: "readiness commit",
        native: 0,
    })?;
    Ok(())
}
#[derive(Debug, PartialEq)]
enum ProbeWait {
    Completed,
    TimedOut,
}
fn require_wait_budget(remaining: u32) -> Result<()> {
    if remaining == 0 {
        return Err(Failure {
            operation: "probe budget exhausted before wait",
            native: 258,
        });
    }
    Ok(())
}
fn classify_probe_wait(waited: u32, native: u32) -> Result<ProbeWait> {
    match waited {
        WAIT_OBJECT_0 => Ok(ProbeWait::Completed),
        258 => Ok(ProbeWait::TimedOut),
        u32::MAX => Err(Failure {
            operation: "probe wait API failure",
            native,
        }),
        _ => Err(Failure {
            operation: "unexpected probe wait result",
            native: 0,
        }),
    }
}
fn probe_phase(stage: u32, context: u32, started: Instant) {
    // At most seven probes and five phase observations per probe.
    eprintln!(
        "CAPABILITY_PROBE_PHASE stage={} context={} elapsed_ms={}",
        stage,
        context,
        started.elapsed().as_millis().min(u128::from(u32::MAX))
    );
}
fn run_probe(
    coordinator: &mut Coordinator,
    identity_index: usize,
    capability: Option<&[u64]>,
    exe: &Path,
    base: &Path,
    target_allow: bool,
    deadline: Instant,
    behavior: &str,
) -> Result<()> {
    let probe_started = Instant::now();
    let probe_deadline = deadline.min(probe_started + Duration::from_secs(8));
    let context = (identity_index as u32) * 2 + u32::from(capability.is_some());
    let identity = &coordinator.identities[identity_index];
    if identity_index == 0 && capability.is_none() && behavior == "matrix" {
        coordinator
            .private_user
            .as_ref()
            .ok_or(Failure {
                operation: "private USER objects unavailable",
                native: 0,
            })?
            .preflight(identity)?;
    }
    let mut diagnostic_status =
        if identity_index == 0 && capability.is_none() && behavior == "matrix" {
            Some(as_identity(identity, || {
                probe_status::Observation::create(base, identity.sid_ptr())
            })?)
        } else {
            None
        };
    let source_token = identity.token()?;
    super::privileges::require_probe_privileges_disabled(source_token)?;
    let mut readiness = if behavior == "timeout" {
        Some(Readiness::create(base, identity.sid_ptr())?)
    } else {
        None
    };
    let user_text = sid_text(identity.sid_ptr())?;
    let mut package = std::ptr::null_mut();
    let package_status = unsafe {
        DeriveAppContainerSidFromAppContainerName(identity.profile.name.as_ptr(), &mut package)
    };
    if package_status < 0 {
        return Err(Failure {
            operation: "probe package identity",
            native: package_status as u32,
        });
    }
    let _package = Sid(package);
    let mut cap = SID_AND_ATTRIBUTES {
        Sid: capability.map_or(std::ptr::null_mut(), |value| {
            value.as_ptr().cast_mut().cast()
        }),
        Attributes: SE_GROUP_ENABLED as u32,
    };
    let security = SECURITY_CAPABILITIES {
        AppContainerSid: package,
        Capabilities: &mut cap,
        CapabilityCount: u32::from(capability.is_some()),
        Reserved: 0,
    };
    let mut attrs = if capability.is_some() {
        Some(Attributes::new(&security)?)
    } else {
        None
    };
    let mut startup = STARTUPINFOEXW::default();
    // Explicit desktop prevents WithToken from automatically granting the user
    // inherited desktop/window-station ACLs. Missing existing access is failure.
    let desktop = coordinator
        .private_user
        .as_ref()
        .ok_or(Failure {
            operation: "private USER launch missing",
            native: 0,
        })?
        .launch()?
        .to_vec();
    startup.StartupInfo.lpDesktop = desktop.as_ptr().cast_mut();
    startup.StartupInfo.cb = if attrs.is_some() {
        std::mem::size_of::<STARTUPINFOEXW>()
    } else {
        std::mem::size_of::<STARTUPINFOW>()
    } as u32;
    if let Some(attrs) = &mut attrs {
        startup.lpAttributeList = attrs.ptr();
    }
    let target = base.join("private/child.txt");
    let control = base.join("control.txt");
    let mut variables = std::collections::BTreeMap::from([
        ("GITHUB_ACTIONS", "true".to_string()),
        ("RUNNER_OS", "Windows".to_string()),
        ("RUNNER_ENVIRONMENT", "github-hosted".to_string()),
        ("TUARI_DISPOSABLE_CAPABILITY_PROOF", "1".to_string()),
        ("TUARI_CAPABILITY_PROBE", "1".to_string()),
        ("TUARI_CAPABILITY_BEHAVIOR", behavior.to_string()),
        ("TUARI_AAP_READ", u32::from(identity_index == 0).to_string()),
        ("TUARI_CAPABILITY_USER", user_text),
        (
            "TUARI_CAPABILITY_TARGET",
            target.to_string_lossy().into_owned(),
        ),
        (
            "TUARI_CAPABILITY_CONTROL",
            control.to_string_lossy().into_owned(),
        ),
        (
            "TUARI_CAPABILITY_ALLOW",
            u32::from(target_allow).to_string(),
        ),
        (
            "TUARI_CAPABILITY_SANDBOX",
            u32::from(capability.is_some()).to_string(),
        ),
        (
            "SystemRoot",
            std::env::var("SystemRoot").map_err(|_| Failure {
                operation: "SystemRoot prerequisite",
                native: 0,
            })?,
        ),
    ]);
    if let Some(status) = &diagnostic_status {
        status.environment(&mut variables);
    }
    if let Some(ready) = &readiness {
        variables.insert(
            "TUARI_CAPABILITY_READY_PATH",
            ready.path.to_string_lossy().into_owned(),
        );
        variables.insert("TUARI_CAPABILITY_READY_NONCE", ready.nonce.clone());
    }
    if capability.is_some() {
        variables.insert(
            "TUARI_CAPABILITY_PACKAGE",
            sid_text(
                coordinator
                    .private_user
                    .as_ref()
                    .ok_or(Failure {
                        operation: "private USER package missing",
                        native: 0,
                    })?
                    .package(identity_index)?,
            )?,
        );
    }
    if let Some(value) = capability {
        variables.insert(
            "TUARI_CAPABILITY_EXPECTED",
            sid_text(value.as_ptr().cast_mut().cast())?,
        );
    }
    let mut environment = Vec::new();
    for (key, value) in variables {
        environment.extend(wide(format!("{key}={value}")));
    }
    environment.push(0);
    let mut command = wide(format!(
        "\"{}\" --exact {CHILD} --ignored --nocapture",
        exe.display()
    ));
    let mut info = PROCESS_INFORMATION::default();
    let flags = CREATE_SUSPENDED
        | CREATE_NO_WINDOW
        | CREATE_UNICODE_ENVIRONMENT
        | if attrs.is_some() {
            EXTENDED_STARTUPINFO_PRESENT
        } else {
            0
        };
    probe_phase(1, context, probe_started);
    let launched = unsafe {
        CreateProcessWithTokenW(
            source_token.as_raw_handle(),
            0,
            wide(exe).as_ptr(),
            command.as_mut_ptr(),
            flags,
            environment.as_ptr().cast(),
            wide(base).as_ptr(),
            &startup.StartupInfo,
            &mut info,
        )
    };
    let launch_native = if launched == 0 {
        unsafe { GetLastError() }
    } else {
        0
    };
    probe_phase(2, context, probe_started);
    eprintln!(
        "CAPABILITY_PROBE_LAUNCH context={} returned={} native={}",
        context,
        launched != 0,
        launch_native
    );
    if launched == 0 {
        return Err(Failure {
            operation: "documented sandbox process launch prerequisite",
            native: launch_native,
        });
    }
    let process = unsafe { OwnedHandle::from_raw_handle(info.hProcess) };
    let thread = unsafe { OwnedHandle::from_raw_handle(info.hThread) };
    let index = coordinator.hold_suspended_probe(process, thread)?;
    let mut token = std::ptr::null_mut();
    if unsafe {
        OpenProcessToken(
            coordinator.probes[index].process.as_raw_handle(),
            TOKEN_QUERY,
            &mut token,
        )
    } == 0
    {
        return Err(failure("actual child token"));
    }
    let token = unsafe { OwnedHandle::from_raw_handle(token) };
    probe_phase(3, context, probe_started);
    inspect_probe_token(
        &token,
        coordinator.identities[identity_index].sid_ptr(),
        capability.is_some(),
        capability.map(|value| value.as_ptr().cast_mut().cast()),
        if capability.is_some() {
            Some(
                coordinator
                    .private_user
                    .as_ref()
                    .ok_or(Failure {
                        operation: "private USER expected package missing",
                        native: 0,
                    })?
                    .package(identity_index)?,
            )
        } else {
            None
        },
    )?;
    probe_phase(4, context, probe_started);
    coordinator.resume_probe(index)?;
    probe_phase(5, context, probe_started);
    if let Some(ready) = &mut readiness {
        ready.wait(
            &coordinator.probes[index].process,
            info.dwProcessId,
            probe_deadline,
        )?;
        if probe_deadline.saturating_duration_since(Instant::now()) < Duration::from_millis(1000) {
            return Err(Failure {
                operation: "readiness left insufficient timeout budget",
                native: 258,
            });
        }
    }
    let remaining = probe_deadline
        .saturating_duration_since(Instant::now())
        .as_millis()
        .min(if behavior == "timeout" { 1000 } else { 8000 }) as u32;
    eprintln!(
        "CAPABILITY_PROBE_WAIT_BEGIN case={} context={} remaining_ms={} elapsed_ms={}",
        index,
        context,
        remaining,
        probe_started
            .elapsed()
            .as_millis()
            .min(u128::from(u32::MAX))
    );
    require_wait_budget(remaining)?;
    let waited = unsafe {
        WaitForSingleObject(coordinator.probes[index].process.as_raw_handle(), remaining)
    };
    let wait_native = if waited == u32::MAX {
        unsafe { GetLastError() }
    } else {
        0
    };
    let mut observed_exit = 0;
    let exit_returned = unsafe {
        GetExitCodeProcess(
            coordinator.probes[index].process.as_raw_handle(),
            &mut observed_exit,
        )
    };
    let exit_native = if exit_returned == 0 {
        unsafe { GetLastError() }
    } else {
        0
    };
    eprintln!("CAPABILITY_PROBE_WAIT_END case={} context={} waited={} native={} exit_returned={} exit_code={} exit_native={} elapsed_ms={}", index, context, waited, wait_native, exit_returned != 0, observed_exit, exit_native, probe_started.elapsed().as_millis().min(u128::from(u32::MAX)));
    let outcome = classify_probe_wait(waited, wait_native)?;
    if behavior == "timeout" {
        if outcome != ProbeWait::TimedOut {
            return Err(Failure {
                operation: "timeout oracle did not observe live owned child",
                native: waited,
            });
        }
        coordinator.probes[index].stop()?;
        eprintln!("CAPABILITY_LIFECYCLE timeout-owned-job-reaped=true");
        return Ok(());
    }
    if outcome == ProbeWait::TimedOut {
        if let Some(status) = &mut diagnostic_status {
            status.snapshot(info.dwProcessId);
        }
        return Err(Failure {
            operation: "bounded probe timeout",
            native: 258,
        });
    }
    if exit_returned == 0 {
        return Err(Failure {
            operation: "probe exit",
            native: exit_native,
        });
    }
    let exit = observed_exit;
    coordinator.probes[index].stop()?;
    if exit != if behavior == "entry-exit" { 88 } else { 77 } {
        return Err(Failure {
            operation: "probe kernel assertion or initialization failed",
            native: exit,
        });
    }
    if behavior == "entry-exit" {
        eprintln!(
            "CAPABILITY_ENTRY_CONTROL opted_in_entry=true owned_exit=88 post_open=not_proven"
        );
        return Ok(());
    }
    eprintln!("CAPABILITY_CASE user_match=true nonadmin=true appcontainer={} lpac_flag=not_queried installed_lpac=not_tested capability_match={} target_allowed={} control_pass=true", capability.is_some(), capability.is_some(), target_allow);
    if identity_index == 0 {
        eprintln!("CAPABILITY_AAP_CASE appcontainer={} aap_control_allowed=true user_only_allowed={} lpac_flag=not_queried installed_lpac=not_tested", capability.is_some(), capability.is_none());
    }
    Ok(())
}

fn report_windows_version() -> Result<()> {
    let root = std::env::var_os("SystemRoot").ok_or(Failure {
        operation: "Windows version prerequisite",
        native: 0,
    })?;
    let path = wide(PathBuf::from(root).join("System32/kernel32.dll"));
    let mut ignored = 0;
    let size = unsafe { GetFileVersionInfoSizeW(path.as_ptr(), &mut ignored) };
    if size == 0 || size > 1024 * 1024 {
        return Err(failure("Windows file version size"));
    }
    let mut bytes = vec![0u64; (size as usize + 7) / 8];
    if unsafe { GetFileVersionInfoW(path.as_ptr(), 0, size, bytes.as_mut_ptr().cast()) } == 0 {
        return Err(failure("Windows file version"));
    }
    let mut raw = std::ptr::null_mut();
    let mut length = 0;
    if unsafe {
        VerQueryValueW(
            bytes.as_ptr().cast(),
            wide("\\").as_ptr(),
            &mut raw,
            &mut length,
        )
    } == 0
        || length < std::mem::size_of::<VS_FIXEDFILEINFO>() as u32
        || raw.is_null()
    {
        return Err(failure("Windows fixed version"));
    }
    let value = unsafe { &*raw.cast::<VS_FIXEDFILEINFO>() };
    if value.dwSignature != 0xfeef04bd {
        return Err(Failure {
            operation: "Windows version signature",
            native: 0,
        });
    }
    eprintln!(
        "CAPABILITY_WINDOWS_KERNEL_FILE_VERSION {}.{}.{}.{}",
        value.dwFileVersionMS >> 16,
        value.dwFileVersionMS & 65535,
        value.dwFileVersionLS >> 16,
        value.dwFileVersionLS & 65535
    );
    Ok(())
}

#[test]
fn wait_classification_distinguishes_budget_timeout_api_failure_and_completion() {
    assert_eq!(
        require_wait_budget(0).unwrap_err().operation,
        "probe budget exhausted before wait"
    );
    assert_eq!(require_wait_budget(0).unwrap_err().native, 258);
    assert!(require_wait_budget(1).is_ok());
    assert_eq!(
        classify_probe_wait(WAIT_OBJECT_0, 87).unwrap(),
        ProbeWait::Completed
    );
    assert_eq!(classify_probe_wait(258, 87).unwrap(), ProbeWait::TimedOut);
    assert_eq!(classify_probe_wait(u32::MAX, 6).unwrap_err().native, 6);
    assert_eq!(classify_probe_wait(128, 87).unwrap_err().native, 0);
    assert_eq!(
        classify_probe_wait(7, 87).unwrap_err().operation,
        "unexpected probe wait result"
    );
}

#[test]
fn token_query_status_preserves_api_failure_and_rejects_stale_structural_errors() {
    assert!(validate_token_size(false, ERROR_INSUFFICIENT_BUFFER, 32).is_ok());
    assert_eq!(validate_token_size(false, 87, 0).unwrap_err().native, 87);
    assert_eq!(validate_token_size(false, 87, 32).unwrap_err().native, 87);
    for required in [0, 65537, u32::MAX] {
        assert_eq!(
            validate_token_size(false, ERROR_INSUFFICIENT_BUFFER, required)
                .unwrap_err()
                .native,
            0
        );
    }
    assert_eq!(validate_token_size(true, 87, 0).unwrap_err().native, 0);
    assert_eq!(validate_token_size(true, 87, 32).unwrap_err().native, 0);
    assert_eq!(
        validate_token_result(false, 87, 32, 32, 4)
            .unwrap_err()
            .native,
        87
    );
    assert!(validate_token_result(true, 87, 4, 32, 4).is_ok());
    assert_eq!(
        validate_token_result(true, 87, 33, 32, 4)
            .unwrap_err()
            .native,
        0
    );
    assert_eq!(
        validate_token_result(true, 87, 3, 32, 4)
            .unwrap_err()
            .native,
        0
    );
}

#[test]
fn readiness_requires_committed_owned_pid_and_attempt_nonce_without_native_operations() {
    let expected = b"ready:0123456789abcdef0123456789abcdef:123!";
    assert!(!readiness_committed(b"", expected).unwrap());
    assert!(!readiness_committed(b"ready:0123456789abcdef0123456789abcdef:123", expected).unwrap());
    assert!(readiness_committed(expected, expected).unwrap());
    assert!(readiness_committed(b"ready:0123456789abcdef0123456789abcdef:999!", expected).is_err());
    assert!(readiness_committed(b"ready:ffffffffffffffffffffffffffffffff:123!", expected).is_err());
    assert!(readiness_committed(&[b'!'; 128], expected).is_err());
}

#[test]
#[ignore = "Disposable hosted CI explicit sandbox/account opt-in only"]
fn capability_open_probe() {
    if !hosted_opt_in() || std::env::var("TUARI_CAPABILITY_PROBE").as_deref() != Ok("1") {
        panic!("probe opt-in missing");
    }
    // This one existing control proves entry only, before diagnostic or file work.
    if matches!(
        std::env::var("TUARI_CAPABILITY_BEHAVIOR").as_deref(),
        Ok("entry-exit")
    ) {
        std::process::exit(88);
    }
    let mut diagnostic_status = probe_status::Writer::optional();
    probe_status::mark(&mut diagnostic_status, 1);
    let result = (|| -> Result<()> {
        let mut raw = std::ptr::null_mut();
        if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut raw) } == 0 {
            return Err(failure("probe self token"));
        }
        let token = unsafe { OwnedHandle::from_raw_handle(raw) };
        let mut user = std::ptr::null_mut();
        if unsafe {
            ConvertStringSidToSidW(
                wide(std::env::var("TUARI_CAPABILITY_USER").map_err(|_| Failure {
                    operation: "probe expected user",
                    native: 0,
                })?)
                .as_ptr(),
                &mut user,
            )
        } == 0
        {
            return Err(failure("probe expected user encoding"));
        }
        let _user = Local(user);
        let sandbox = std::env::var("TUARI_CAPABILITY_SANDBOX").as_deref() == Ok("1");
        let mut cap = std::ptr::null_mut();
        let _cap = if sandbox {
            if unsafe {
                ConvertStringSidToSidW(
                    wide(
                        std::env::var("TUARI_CAPABILITY_EXPECTED").map_err(|_| Failure {
                            operation: "probe expected capability",
                            native: 0,
                        })?,
                    )
                    .as_ptr(),
                    &mut cap,
                )
            } == 0
            {
                return Err(failure("probe capability encoding"));
            }
            Some(Local(cap))
        } else {
            None
        };
        let mut package = std::ptr::null_mut();
        let _package = if sandbox {
            let expected = std::env::var("TUARI_CAPABILITY_PACKAGE").map_err(|_| Failure {
                operation: "probe owned package expected",
                native: 0,
            })?;
            if unsafe { ConvertStringSidToSidW(wide(expected).as_ptr(), &mut package) } == 0 {
                return Err(failure("probe owned package encoding"));
            }
            Some(Local(package))
        } else {
            None
        };
        inspect_probe_token(
            &token,
            user,
            sandbox,
            sandbox.then_some(cap),
            sandbox.then_some(package),
        )?;
        probe_status::mark(&mut diagnostic_status, 2);
        let control =
            PathBuf::from(std::env::var_os("TUARI_CAPABILITY_CONTROL").ok_or(Failure {
                operation: "probe control path",
                native: 0,
            })?);
        let target = PathBuf::from(std::env::var_os("TUARI_CAPABILITY_TARGET").ok_or(Failure {
            operation: "probe target path",
            native: 0,
        })?);
        open_matrix(&control, true)?;
        probe_status::mark(&mut diagnostic_status, 3);
        if std::env::var("TUARI_AAP_READ").as_deref() == Ok("1") {
            aap_control::observe(
                control.parent().ok_or(Failure {
                    operation: "AAP control base",
                    native: 0,
                })?,
                sandbox,
            )?;
        }
        probe_status::mark(&mut diagnostic_status, 4);
        open_matrix(
            &target.parent().ok_or(Failure {
                operation: "probe target directory",
                native: 0,
            })?,
            std::env::var("TUARI_CAPABILITY_ALLOW").as_deref() == Ok("1"),
        )?;
        open_matrix(
            &target,
            std::env::var("TUARI_CAPABILITY_ALLOW").as_deref() == Ok("1"),
        )?;
        probe_status::mark(&mut diagnostic_status, 5);
        Ok(())
    })();
    if let Err(error) = result {
        if let Some(status) = &mut diagnostic_status {
            status.fail(error.native);
        }
        panic!(
            "kernel probe operation={} native={}",
            error.operation, error.native
        );
    }
    // Distinct from test-harness zero (which could mean an empty filter).
    // Parent owns all persistent state; OS process exit closes probe-only handles.
    match std::env::var("TUARI_CAPABILITY_BEHAVIOR").as_deref() {
        Ok("matrix") => {
            probe_status::mark(&mut diagnostic_status, 6);
            std::process::exit(77)
        }
        Ok("timeout") => {
            signal_post_open_readiness().expect("post-open owned-child readiness");
            loop {
                std::thread::sleep(Duration::from_secs(1));
            }
        }
        _ => panic!("unknown exact probe behavior"),
    }
}

#[test]
#[ignore = "Disposable hosted CI two accounts and exact attempt-owned AppContainer profiles"]
fn required_capability_kernel_proof() {
    assert!(
        hosted_opt_in(),
        "explicit hosted capability opt-in required"
    );
    report_windows_version().expect("actual Windows kernel library version prerequisite");
    let started = Instant::now();
    let deadline = started + Duration::from_secs(90);
    let exact = named_capability(EXACT).expect("public capability derivation");
    let wrong = named_capability(WRONG).expect("wrong capability control derivation");
    assert_eq!(
        unsafe {
            EqualSid(
                exact.as_ptr().cast_mut().cast(),
                wrong.as_ptr().cast_mut().cast(),
            )
        },
        0
    );
    let mut coordinator = Coordinator::new().expect("coordinator prerequisites");
    let base = std::env::temp_dir().join(format!(
        "tuari-capability-kernel-{:016x}",
        rand::random::<u64>()
    ));
    let result = coordinator.run(|coordinator| {
        if Instant::now() >= deadline { return Err(Failure { operation: "setup deadline", native: 258 }); }
        let owner = sid_text(coordinator.identities[0].sid_ptr())?;
        let foreign = sid_text(coordinator.identities[1].sid_ptr())?;
        let cap = sid_text(exact.as_ptr().cast_mut().cast())?;
        let wrong_text = sid_text(wrong.as_ptr().cast_mut().cast())?;
        std::fs::create_dir(&base).map_err(|_| Failure { operation: "exclusive synthetic fixture", native: 0 })?;
        install_sd(&base, &format!("D:P(A;OICI;FA;;;{owner})(A;OICI;FA;;;{foreign})(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;GRGX;;;{cap})(A;OICI;GRGX;;;{wrong_text})"))?;
        // Preserve the built test image's dependency search context. Synthetic
        // working directory and all control/target paths remain unchanged.
        let exe = std::env::current_exe().map_err(|_| Failure { operation: "probe image source", native: 0 })?;
        let _ = writeln!(std::io::stderr(), "CAPABILITY_PROBE_IMAGE image_context=original_test_binary");
        let control = base.join("control.txt");
        std::fs::write(&control, b"independent sandbox positive control").map_err(|_| Failure { operation: "control fixture", native: 0 })?;
        install_sd(&control, &format!("D:P(A;;FA;;;{owner})(A;;FA;;;{foreign})(A;;FA;;;SY)(A;;FA;;;BA)(A;;0x001301bf;;;{cap})(A;;0x001301bf;;;{wrong_text})"))?;
        let private = base.join("private");
        as_identity(&coordinator.identities[0], || {
            std::fs::create_dir(&private).map_err(|_| Failure { operation: "owner private fixture", native: 0 })?;
            install_sd(&private, &format!("D:P(A;OICI;FA;;;{owner})(A;;0x001301bf;;;{cap})(A;OICIIO;0xe0010000;;;{cap})"))?;
            let mut file = std::fs::OpenOptions::new().create_new(true).write(true).open(private.join("child.txt")).map_err(|_| Failure { operation: "inherited private child", native: 0 })?;
            file.write_all(b"synthetic private bytes preserved").map_err(|_| Failure { operation: "private fixture bytes", native: 0 })?;
            Ok(())
        })?;
        let (directory_sd, file_sd) = as_identity(&coordinator.identities[0], || {
            let directory = require_target_descriptor(&private, coordinator.identities[0].sid_ptr(), exact.as_ptr().cast_mut().cast())?;
            Ok((directory, require_inherited_child(&private.join("child.txt"), coordinator.identities[0].sid_ptr(), exact.as_ptr().cast_mut().cast())?))
        })?;
        let aap = as_identity(&coordinator.identities[0], || aap_control::Controls::create(&base, coordinator.identities[0].sid_ptr()))?;
        // Reuse the single controlled-exit process as an entry-only oracle.
        // No post-open completion is inferred; all matrix controls remain below.
        run_probe(coordinator, 0, None, &exe, &base, true, deadline, "entry-exit")?;
        // Both owner-context and foreign-context processes use actual primary tokens.
        for (identity, capability, allow) in [(0, None, true), (1, None, false),
            (0, Some(exact.as_slice()), true), (1, Some(exact.as_slice()), false), (0, Some(wrong.as_slice()), false)] {
            run_probe(coordinator, identity, capability, &exe, &base, allow, deadline, "matrix")?;
        }
        // The live timeout still requires its original post-open readiness.
        // Entry-only exit above does not substitute for any of the five opens.
        run_probe(coordinator, 0, None, &exe, &base, true, deadline, "timeout")?;
        as_identity(&coordinator.identities[0], || {
            if descriptor(&private)? != directory_sd || descriptor(&private.join("child.txt"))? != file_sd
                || std::fs::read(&control).map_err(|_| Failure { operation: "control preservation read", native: 0 })? != b"independent sandbox positive control"
                || std::fs::read(private.join("child.txt")).map_err(|_| Failure { operation: "private preservation read", native: 0 })? != b"synthetic private bytes preserved" {
                return Err(Failure { operation: "fixture byte or security preservation", native: 0 });
            }
            aap.verify(coordinator.identities[0].sid_ptr())?;
            aap.cleanup()?;
            // Remove only these exact synthetic objects while their owner token is alive.
            std::fs::remove_file(private.join("child.txt")).map_err(|_| Failure { operation: "private fixture cleanup", native: 0 })?;
            std::fs::remove_dir(&private).map_err(|_| Failure { operation: "private directory cleanup", native: 0 })?;
            Ok(())
        })?;
        Ok(())
    });
    if let Err(error) = result {
        panic!(
            "CAPABILITY_KERNEL_PROOF_FAILED operation={} native={}",
            error.operation, error.native
        );
    }
    // Remaining known synthetic files, no recursion or profile traversal.
    for name in ["control.txt"] {
        std::fs::remove_file(base.join(name)).expect("exact fixture cleanup");
    }
    std::fs::remove_dir(&base).expect("empty fixture cleanup");
    assert!(coordinator.cleaned, "cleanup must precede success");
    println!("CAPABILITY_KERNEL_APPCONTAINER_COMPLETE own-ordinary own-capability foreign-ordinary-denied foreign-same-capability-denied wrong-capability-denied controls-preserved profiles-accounts-cleaned owned_user_handles_released=true namespace_absence=not_proven aap-read-observed lpac_flag=not_queried installed_lpac=not_tested");
}
