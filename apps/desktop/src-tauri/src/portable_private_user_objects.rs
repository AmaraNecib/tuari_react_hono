//! Disposable CI launch infrastructure. Release proves owned handles, not namespace absence.
use super::*;
use std::io::Write;
use windows_sys::Win32::Foundation::GetLastError;
use windows_sys::Win32::Security::Authorization::ConvertStringSecurityDescriptorToSecurityDescriptorW;
use windows_sys::Win32::System::StationsAndDesktops::*;
const CREATE_ONLY: u32 = 1;
const STATION_RIGHTS: u32 = 0x037f;
const DESKTOP_RIGHTS: u32 = 0x01ff;
fn invalid(operation: &'static str) -> Failure {
    Failure {
        operation,
        native: 0,
    }
}
trait UserApi {
    fn same_thread(&self) -> bool;
    fn create_station(&mut self) -> Result<usize>;
    fn verify_station(&mut self, station: usize) -> Result<()>;
    fn select_station(&mut self, station: usize) -> Result<()>;
    fn create_desktop(&mut self) -> Result<usize>;
    fn verify_desktop(&mut self, desktop: usize) -> Result<()>;
    fn restore_station(&mut self) -> Result<()>;
    fn restore_thread(&mut self) -> Result<()>;
    fn verify_restored(&mut self) -> Result<()>;
    fn close_desktop(&mut self, desktop: usize) -> Result<()>;
    fn close_station(&mut self, station: usize) -> Result<()>;
}
struct Lifecycle<A: UserApi> {
    api: A,
    station: Option<usize>,
    desktop: Option<usize>,
    restored: bool,
    attempted: bool,
}
impl<A: UserApi> Lifecycle<A> {
    fn new(api: A) -> Self {
        Self {
            api,
            station: None,
            desktop: None,
            restored: true,
            attempted: false,
        }
    }
    fn restore(&mut self) -> Result<()> {
        if !self.api.same_thread() {
            return Err(invalid("private USER wrong cleanup thread"));
        }
        if !self.restored {
            self.api.restore_station()?;
            self.api.restore_thread()?;
            self.api.verify_restored()?;
            self.restored = true;
        } else {
            self.api.verify_restored()?;
        }
        Ok(())
    }
    fn prepare(&mut self) -> Result<()> {
        if self.attempted || !self.api.same_thread() {
            return Err(invalid("private USER setup not reusable or wrong thread"));
        }
        self.attempted = true;
        let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| -> Result<()> {
            self.station = Some(self.api.create_station()?);
            self.api.verify_station(self.station.unwrap())?;
            // Mark uncertain before the global association call, including unwind.
            self.restored = false;
            self.api.select_station(self.station.unwrap())?;
            self.desktop = Some(self.api.create_desktop()?);
            self.api.verify_desktop(self.desktop.unwrap())?;
            Ok(())
        }));
        let original = match outcome {
            Ok(result) => result,
            Err(_) => Err(invalid("private USER setup panicked")),
        };
        if let Err(error) = self.restore() {
            if let Err(original) = &original {
                let _ = writeln!(std::io::stderr(), "CAPABILITY_PRIVATE_USER_SETUP original_failed=true original_native={} restoration_failed=true", original.native);
            }
            return Err(error);
        }
        original
    }
    fn release(&mut self, jobs_reaped: bool) -> Result<()> {
        if !jobs_reaped {
            return Err(invalid(
                "private USER release requires all owned jobs reaped",
            ));
        }
        self.restore()?;
        if let Some(handle) = self.desktop {
            self.api.close_desktop(handle)?;
            self.desktop = None;
        }
        if let Some(handle) = self.station {
            self.api.close_station(handle)?;
            self.station = None;
        }
        Ok(())
    }
}
struct Descriptor(*mut std::ffi::c_void);
impl Drop for Descriptor {
    fn drop(&mut self) {
        unsafe { LocalFree(self.0) };
    }
}
fn descriptor(sddl: &str) -> Result<Descriptor> {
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
        return Err(failure("private USER descriptor parse"));
    }
    Ok(Descriptor(raw))
}
fn sid_text(sid: PSID) -> Result<String> {
    super::kernel_matrix::sid_text(sid)
}
fn name(raw: *mut std::ffi::c_void) -> Result<Vec<u16>> {
    let mut data = [0u16; 128];
    let mut bytes = 0;
    if unsafe {
        GetUserObjectInformationW(raw, UOI_NAME, data.as_mut_ptr().cast(), 256, &mut bytes)
    } == 0
    {
        return Err(failure("private USER name query"));
    }
    if bytes == 0 || bytes > 256 || bytes % 2 != 0 {
        return Err(invalid("private USER name bounds"));
    }
    let end = data[..bytes as usize / 2]
        .iter()
        .position(|v| *v == 0)
        .ok_or_else(|| invalid("private USER name termination"))?;
    Ok(data[..end].to_vec())
}
fn validate_visibility(inherited: bool, visible: bool) -> Result<()> {
    if inherited || visible {
        return Err(invalid("private USER inherited or visible station"));
    }
    Ok(())
}
fn validate_grants(grants: &[(usize, u32, u8, u8)], desktop: bool) -> Result<()> {
    if grants.len() != 5 {
        return Err(invalid("private USER exact grant count"));
    }
    let mut seen = [false; 5];
    for &(principal, mask, flags, kind) in grants {
        if principal >= 5 || seen[principal] || flags != 0 || kind != 0 {
            return Err(invalid("private USER extra or duplicate grant"));
        }
        let specific = if desktop {
            DESKTOP_RIGHTS
        } else {
            STATION_RIGHTS
        };
        let expected = if principal == 0 {
            0x000f_0000 | specific
        } else {
            specific
        };
        if mask != expected {
            return Err(invalid("private USER unexpected grant rights"));
        }
        seen[principal] = true;
    }
    Ok(())
}
struct Native {
    thread: u32,
    original_station: usize,
    original_desktop: usize,
    original_station_name: Vec<u16>,
    original_desktop_name: Vec<u16>,
    station_name: Vec<u16>,
    desktop_name: Vec<u16>,
    launch: Vec<u16>,
    station_sd: Descriptor,
    desktop_sd: Descriptor,
    // Exact in-memory SID strings used only for comparison, never logs.
    principals: Vec<String>,
    packages: [Vec<u64>; 2],
}
impl Native {
    fn new(identities: &[Identity]) -> Result<Self> {
        let arguments: Vec<_> = std::env::args_os().collect();
        let dedicated = arguments.iter().any(|arg| arg == "--exact")
            && arguments.iter().any(|arg| arg == "trusted_portable_root::capability_coordinator::kernel_matrix::required_capability_kernel_proof");
        if !hosted_opt_in() || identities.len() != 2 || !dedicated {
            return Err(invalid(
                "private USER disposable exact-process prerequisite",
            ));
        }
        let mut token = std::ptr::null_mut();
        if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) } == 0 {
            return Err(failure("private USER coordinator identity"));
        }
        let token = unsafe { OwnedHandle::from_raw_handle(token) };
        let user = super::kernel_matrix::token_bytes(&token, TokenUser)?;
        let owner = sid_text(unsafe { (*user.as_ptr().cast::<TOKEN_USER>()).User.Sid })?;
        let mut principals = vec![
            owner.clone(),
            sid_text(identities[0].sid_ptr())?,
            sid_text(identities[1].sid_ptr())?,
        ];
        let mut packages = [Vec::new(), Vec::new()];
        for (index, identity) in identities.iter().enumerate() {
            let mut raw = std::ptr::null_mut();
            let code = unsafe {
                DeriveAppContainerSidFromAppContainerName(identity.profile.name.as_ptr(), &mut raw)
            };
            if code < 0 {
                return Err(Failure {
                    operation: "private USER owned package derivation",
                    native: code as u32,
                });
            }
            let length = unsafe { GetLengthSid(raw) };
            let mut copy = vec![0u64; (length as usize + 7) / 8];
            let copied = unsafe { CopySid(length, copy.as_mut_ptr().cast(), raw) };
            let copy_native = if copied == 0 {
                unsafe { GetLastError() }
            } else {
                0
            };
            unsafe { FreeSid(raw) };
            if copied == 0 {
                return Err(Failure {
                    operation: "private USER package identity copy",
                    native: copy_native,
                });
            }
            principals.push(sid_text(copy.as_mut_ptr().cast())?);
            packages[index] = copy;
        }
        for (i, principal) in principals.iter().enumerate() {
            if principals[..i].contains(principal) {
                return Err(invalid("private USER principals must be distinct"));
            }
        }
        let make_sd = |specific: u32| {
            let mut sddl = format!("O:{owner}D:P");
            for (index, principal) in principals.iter().enumerate() {
                sddl.push_str(&format!(
                    "(A;;0x{:08x};;;{})",
                    if index == 0 {
                        0x000f_0000 | specific
                    } else {
                        specific
                    },
                    principal
                ));
            }
            descriptor(&sddl)
        };
        let station_sd = make_sd(STATION_RIGHTS)?;
        let desktop_sd = make_sd(DESKTOP_RIGHTS)?;
        let original_station = unsafe { GetProcessWindowStation() };
        let thread = unsafe { GetCurrentThreadId() };
        let original_desktop = unsafe { GetThreadDesktop(thread) };
        if original_station.is_null() || original_desktop.is_null() {
            return Err(failure("private USER original association"));
        }
        let station = format!("tuari-ci-{:032x}", rand::random::<u128>());
        let desktop = format!("probe-{:032x}", rand::random::<u128>());
        Ok(Self {
            thread,
            original_station: original_station as usize,
            original_desktop: original_desktop as usize,
            original_station_name: name(original_station)?,
            original_desktop_name: name(original_desktop)?,
            station_name: wide(&station),
            desktop_name: wide(&desktop),
            launch: wide(format!("{station}\\{desktop}")),
            station_sd,
            desktop_sd,
            principals,
            packages,
        })
    }
    fn verify_associations(&self) -> Result<()> {
        if !self.same_thread() {
            return Err(invalid("private USER wrong restoration thread"));
        }
        let station = unsafe { GetProcessWindowStation() };
        let desktop = unsafe { GetThreadDesktop(self.thread) };
        if station as usize != self.original_station
            || desktop as usize != self.original_desktop
            || name(station)? != self.original_station_name
            || name(desktop)? != self.original_desktop_name
        {
            return Err(invalid("private USER original association unproved"));
        }
        Ok(())
    }

    fn verify(&self, handle: usize, desktop: bool) -> Result<()> {
        let expected = if desktop {
            &self.desktop_name
        } else {
            &self.station_name
        };
        if name(handle as _)? != expected[..expected.len() - 1] {
            return Err(invalid("private USER wrong retained target"));
        }
        let information = OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION;
        let mut needed = 0;
        let result = unsafe {
            GetUserObjectSecurity(
                handle as _,
                &information,
                std::ptr::null_mut(),
                0,
                &mut needed,
            )
        };
        let native = if result == 0 {
            unsafe { GetLastError() }
        } else {
            0
        };
        if result != 0
            || native != windows_sys::Win32::Foundation::ERROR_INSUFFICIENT_BUFFER
            || needed == 0
            || needed > 65536
        {
            return Err(Failure {
                operation: "private USER security size",
                native,
            });
        }
        let capacity = needed;
        let mut bytes = vec![0u64; (needed as usize + 7) / 8];
        if unsafe {
            GetUserObjectSecurity(
                handle as _,
                &information,
                bytes.as_mut_ptr().cast(),
                capacity,
                &mut needed,
            )
        } == 0
        {
            return Err(failure("private USER security readback"));
        }
        let sd = bytes.as_mut_ptr().cast();
        if needed > capacity || unsafe { IsValidSecurityDescriptor(sd) } == 0 {
            return Err(invalid("private USER descriptor bounds"));
        }
        let mut owner = std::ptr::null_mut();
        let mut defaulted = 0;
        let mut control = 0;
        let mut revision = 0;
        if unsafe { GetSecurityDescriptorOwner(sd, &mut owner, &mut defaulted) } == 0
            || sid_text(owner)? != self.principals[0]
        {
            return Err(invalid("private USER actual owner"));
        }
        if unsafe { GetSecurityDescriptorControl(sd, &mut control, &mut revision) } == 0
            || control & SE_DACL_PROTECTED == 0
        {
            return Err(invalid("private USER unprotected DACL"));
        }
        let mut acl = std::ptr::null_mut();
        let mut present = 0;
        if unsafe { GetSecurityDescriptorDacl(sd, &mut present, &mut acl, &mut defaulted) } == 0
            || present == 0
            || acl.is_null()
            || unsafe { (*acl).AceCount } != 5
        {
            return Err(invalid("private USER DACL shape"));
        }
        let mut grants = Vec::new();
        for index in 0..5 {
            let mut ace = std::ptr::null_mut();
            if unsafe { GetAce(acl, index, &mut ace) } == 0 {
                return Err(failure("private USER grant readback"));
            }
            let header = unsafe { &*ace.cast::<ACE_HEADER>() };
            if header.AceSize < 20 || header.AceType != 0 {
                return Err(invalid("private USER grant layout"));
            }
            let allow = unsafe { &*ace.cast::<ACCESS_ALLOWED_ACE>() };
            let principal = sid_text((&allow.SidStart as *const u32).cast_mut().cast())?;
            let slot = self
                .principals
                .iter()
                .position(|value| *value == principal)
                .unwrap_or(5);
            grants.push((slot, allow.Mask, header.AceFlags, header.AceType));
        }
        validate_grants(&grants, desktop)?;
        let mut flags = USEROBJECTFLAGS::default();
        let mut length = 0;
        if unsafe {
            GetUserObjectInformationW(
                handle as _,
                UOI_FLAGS,
                (&mut flags as *mut USEROBJECTFLAGS).cast(),
                std::mem::size_of_val(&flags) as u32,
                &mut length,
            )
        } == 0
        {
            return Err(failure("private USER flags"));
        }
        if length != std::mem::size_of_val(&flags) as u32 {
            return Err(invalid("private USER flags size"));
        }
        validate_visibility(flags.fInherit != 0, !desktop && flags.dwFlags & 1 != 0)
    }
}
impl UserApi for Native {
    fn same_thread(&self) -> bool {
        (unsafe { GetCurrentThreadId() }) == self.thread
    }
    fn create_station(&mut self) -> Result<usize> {
        let attributes = SECURITY_ATTRIBUTES {
            nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: self.station_sd.0,
            bInheritHandle: 0,
        };
        let raw = unsafe {
            CreateWindowStationW(
                self.station_name.as_ptr(),
                CREATE_ONLY,
                0x000f_0000 | STATION_RIGHTS,
                &attributes,
            )
        };
        if raw.is_null() {
            return Err(failure("exclusive private USER station creation"));
        }
        Ok(raw as usize)
    }
    fn verify_station(&mut self, station: usize) -> Result<()> {
        self.verify(station, false)
    }
    fn select_station(&mut self, station: usize) -> Result<()> {
        if unsafe { SetProcessWindowStation(station as _) } == 0 {
            return Err(failure("private USER station association"));
        }
        Ok(())
    }
    fn create_desktop(&mut self) -> Result<usize> {
        let attributes = SECURITY_ATTRIBUTES {
            nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: self.desktop_sd.0,
            bInheritHandle: 0,
        };
        let raw = unsafe {
            CreateDesktopW(
                self.desktop_name.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                0,
                0x000f_0000 | DESKTOP_RIGHTS,
                &attributes,
            )
        };
        if raw.is_null() {
            return Err(failure("private USER desktop creation"));
        }
        Ok(raw as usize)
    }
    fn verify_desktop(&mut self, desktop: usize) -> Result<()> {
        self.verify(desktop, true)
    }
    fn restore_station(&mut self) -> Result<()> {
        if unsafe { SetProcessWindowStation(self.original_station as _) } == 0 {
            return Err(failure("private USER original station restoration"));
        }
        Ok(())
    }
    fn restore_thread(&mut self) -> Result<()> {
        if unsafe { SetThreadDesktop(self.original_desktop as _) } == 0 {
            return Err(failure("private USER original thread restoration"));
        }
        Ok(())
    }
    fn verify_restored(&mut self) -> Result<()> {
        self.verify_associations()
    }
    fn close_desktop(&mut self, desktop: usize) -> Result<()> {
        if unsafe { CloseDesktop(desktop as _) } == 0 {
            return Err(failure("private USER owned desktop close"));
        }
        Ok(())
    }
    fn close_station(&mut self, station: usize) -> Result<()> {
        if unsafe { CloseWindowStation(station as _) } == 0 {
            return Err(failure("private USER owned station close"));
        }
        Ok(())
    }
}
pub(super) struct PrivateUserObjects {
    life: Lifecycle<Native>,
}
impl PrivateUserObjects {
    pub(super) fn new(identities: &[Identity]) -> Result<Self> {
        Ok(Self {
            life: Lifecycle::new(Native::new(identities)?),
        })
    }
    pub(super) fn prepare(&mut self) -> Result<()> {
        self.life.prepare()?;
        let _ = writeln!(std::io::stderr(), "CAPABILITY_PRIVATE_USER_OBJECTS private_verified=true nonvisible=true original_associations_restored=true namespace_absence=not_proven");
        Ok(())
    }
    pub(super) fn launch(&self) -> Result<&[u16]> {
        self.life.api.verify_associations()?;
        if self.life.desktop.is_none() || !self.life.restored {
            return Err(invalid("private USER launch unavailable"));
        }
        Ok(&self.life.api.launch)
    }
    pub(super) fn package(&self, index: usize) -> Result<PSID> {
        self.life
            .api
            .packages
            .get(index)
            .map(|value| value.as_ptr().cast_mut().cast())
            .ok_or_else(|| invalid("private USER package slot"))
    }
    pub(super) fn preflight(&self, identity: &Identity) -> Result<()> {
        let station = self
            .life
            .station
            .ok_or_else(|| invalid("private USER station missing"))?;
        let desktop = self
            .life
            .desktop
            .ok_or_else(|| invalid("private USER desktop missing"))?;
        self.life.api.verify(station, false)?;
        self.life.api.verify(desktop, true)?;
        super::kernel_matrix::desktop_prerequisite::inspect_retained(
            identity,
            station as _,
            desktop as _,
        )
    }
    pub(super) fn release(&mut self, jobs_reaped: bool) -> Result<()> {
        self.life.release(jobs_reaped)?;
        let _ = writeln!(std::io::stderr(), "CAPABILITY_PRIVATE_USER_RELEASE owned_user_handles_released=true namespace_absence=not_proven");
        Ok(())
    }
}
// No Drop native cleanup: wrong-thread or un-reaped releases must never be guessed.
// Coordinator's explicit cleanup/Drop keeps this exact state alongside identity tokens.
#[cfg(test)]
mod tests {
    use super::*;
    use windows_sys::Win32::Storage::FileSystem::WRITE_DAC;
    #[derive(Default)]
    struct Fake {
        calls: Vec<&'static str>,
        fail: Option<&'static str>,
        panic_at: Option<&'static str>,
        wrong: bool,
    }
    impl Fake {
        fn call(&mut self, op: &'static str) -> Result<()> {
            self.calls.push(op);
            if self.panic_at == Some(op) {
                panic!("injected USER failure");
            }
            if self.fail == Some(op) {
                return Err(invalid(op));
            }
            Ok(())
        }
    }
    impl UserApi for Fake {
        fn same_thread(&self) -> bool {
            !self.wrong
        }
        fn create_station(&mut self) -> Result<usize> {
            self.call("create_station")?;
            Ok(1)
        }
        fn verify_station(&mut self, _: usize) -> Result<()> {
            self.call("verify_station")
        }
        fn select_station(&mut self, _: usize) -> Result<()> {
            self.call("select_station")
        }
        fn create_desktop(&mut self) -> Result<usize> {
            self.call("create_desktop")?;
            Ok(2)
        }
        fn verify_desktop(&mut self, _: usize) -> Result<()> {
            self.call("verify_desktop")
        }
        fn restore_station(&mut self) -> Result<()> {
            self.call("restore_station")
        }
        fn restore_thread(&mut self) -> Result<()> {
            self.call("restore_thread")
        }
        fn verify_restored(&mut self) -> Result<()> {
            self.call("verify_restored")
        }
        fn close_desktop(&mut self, _: usize) -> Result<()> {
            self.call("close_desktop")
        }
        fn close_station(&mut self, _: usize) -> Result<()> {
            self.call("close_station")
        }
    }
    #[test]
    fn release_requires_reap_restoration_and_exact_order_with_retry_progress() {
        let mut life = Lifecycle::new(Fake::default());
        life.prepare().unwrap();
        assert!(life.release(false).is_err());
        assert!(life.desktop.is_some());
        life.api.fail = Some("close_station");
        assert!(life.release(true).is_err());
        assert!(life.desktop.is_none());
        assert!(life.station.is_some());
        life.api.fail = None;
        life.release(true).unwrap();
        life.release(true).unwrap();
        assert_eq!(
            life.api
                .calls
                .iter()
                .filter(|v| **v == "close_desktop")
                .count(),
            1
        );
        assert_eq!(
            life.api
                .calls
                .iter()
                .filter(|v| **v == "close_station")
                .count(),
            2
        );
        let first_desktop = life
            .api
            .calls
            .iter()
            .position(|v| *v == "close_desktop")
            .unwrap();
        assert_eq!(life.api.calls[first_desktop + 1], "close_station");
    }
    #[test]
    fn desktop_close_and_wrong_thread_failures_prevent_station_release() {
        let mut life = Lifecycle::new(Fake::default());
        life.prepare().unwrap();
        let station_restore = life
            .api
            .calls
            .iter()
            .position(|v| *v == "restore_station")
            .unwrap();
        assert_eq!(life.api.calls[station_restore + 1], "restore_thread");
        life.api.fail = Some("close_desktop");
        assert!(life.release(true).is_err());
        assert!(life.desktop.is_some());
        assert!(life.station.is_some());
        assert!(!life.api.calls.contains(&"close_station"));
        life.api.fail = None;
        life.api.wrong = true;
        assert!(life.release(true).is_err());
        assert!(!life.api.calls.contains(&"close_station"));
        life.api.wrong = false;
        life.release(true).unwrap();
    }
    #[test]
    fn partial_collision_panic_and_restore_failure_keep_owned_state() {
        for failure in [
            "create_station",
            "create_desktop",
            "restore_station",
            "restore_thread",
        ] {
            let mut life = Lifecycle::new(Fake {
                fail: Some(failure),
                ..Fake::default()
            });
            assert!(life.prepare().is_err());
            assert_eq!(life.station.is_some(), failure != "create_station");
            if failure.starts_with("restore") {
                assert!(!life.restored);
            }
            life.api.fail = None;
            life.release(true).unwrap();
            assert!(life.station.is_none());
        }
        let mut life = Lifecycle::new(Fake {
            panic_at: Some("verify_desktop"),
            ..Fake::default()
        });
        assert!(life.prepare().is_err());
        assert!(life.restored);
        assert!(life.desktop.is_some());
        life.api.panic_at = None;
        life.release(true).unwrap();
        let mut life = Lifecycle::new(Fake {
            wrong: true,
            ..Fake::default()
        });
        assert!(life.prepare().is_err());
        assert!(life.api.calls.is_empty());
    }
    #[test]
    fn exact_descriptor_and_visibility_reject_broad_or_changed_grants() {
        let valid: Vec<_> = (0..5)
            .map(|i| (i, if i == 0 { 0x000f_037f } else { STATION_RIGHTS }, 0, 0))
            .collect();
        assert!(validate_grants(&valid, false).is_ok());
        let mut broad = valid.clone();
        broad[4].0 = 5;
        assert!(validate_grants(&broad, false).is_err());
        let mut duplicate = valid.clone();
        duplicate[4].0 = 3;
        assert!(validate_grants(&duplicate, false).is_err());
        let mut changed = valid.clone();
        changed[1].1 |= WRITE_DAC;
        assert!(validate_grants(&changed, false).is_err());
        assert!(validate_grants(&valid[..4], false).is_err());
        assert!(validate_visibility(false, false).is_ok());
        assert!(validate_visibility(false, true).is_err());
        assert!(validate_visibility(true, false).is_err());
    }
}
