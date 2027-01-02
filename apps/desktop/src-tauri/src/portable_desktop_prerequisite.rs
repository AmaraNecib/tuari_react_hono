//! Read-only discretionary-access diagnosis for the explicitly selected desktop.
use super::*;
use windows_sys::Win32::System::StationsAndDesktops::*;
const STATION_SPECIFIC_ALL: u32 = 0x037f;
// WINSTA_READATTRIBUTES: query metadata, not a descriptor or mutation right.
const STATION_READ_ATTRIBUTES: u32 = 0x0002;
fn invalid(operation: &'static str) -> Failure {
    Failure {
        operation,
        native: 0,
    }
}
struct Object {
    raw: *mut std::ffi::c_void,
    desktop: bool,
}
impl Object {
    fn close(&mut self) -> Result<()> {
        if self.raw.is_null() {
            return Ok(());
        }
        let returned = unsafe {
            if self.desktop {
                CloseDesktop(self.raw)
            } else {
                CloseWindowStation(self.raw)
            }
        };
        if returned == 0 {
            return Err(failure("desktop prerequisite query handle close"));
        }
        self.raw = std::ptr::null_mut();
        Ok(())
    }
}
impl Drop for Object {
    fn drop(&mut self) {
        if let Err(error) = self.close() {
            eprintln!(
                "CAPABILITY_DESKTOP_QUERY_CLOSE cleanup=UNKNOWN native={}",
                error.native
            );
        }
    }
}
#[derive(Clone, Copy)]
#[repr(u32)]
enum NameStage {
    CurrentStation = 1,
    OpenedStation = 2,
    OpenedDesktop = 3,
}
fn validate_name_query(returned: bool, native: u32, required: u32, capacity: u32) -> Result<()> {
    if !returned {
        return Err(Failure {
            operation: "desktop prerequisite object name query",
            native,
        });
    }
    if required == 0 || required > capacity || required % 2 != 0 {
        return Err(invalid("desktop prerequisite object name bounds"));
    }
    Ok(())
}
fn require_name(raw: *mut std::ffi::c_void, expected: &str, stage: NameStage) -> Result<()> {
    let mut name = [0u16; 128];
    let mut required = 0;
    let returned = unsafe {
        GetUserObjectInformationW(
            raw,
            UOI_NAME,
            name.as_mut_ptr().cast(),
            std::mem::size_of_val(&name) as u32,
            &mut required,
        )
    } != 0;
    let native = if !returned {
        unsafe { GetLastError() }
    } else {
        0
    };
    validate_name_query(returned, native, required, std::mem::size_of_val(&name) as u32)
        .map_err(|error| {
            // One fixed-buffer full query, not an insufficient-buffer size probe.
            // Never include UTF16 content or the compared object name.
            let _ = writeln!(std::io::stderr(), "CAPABILITY_DESKTOP_NAME_QUERY stage={} class=2 callphase=1 returned={} required={} native={}", stage as u32, returned, required.min(257), error.native);
            error
        })?;
    let end = name[..required as usize / 2]
        .iter()
        .position(|value| *value == 0)
        .ok_or_else(|| invalid("desktop prerequisite object name termination"))?;
    if !String::from_utf16(&name[..end])
        .map_err(|_| invalid("desktop prerequisite object name encoding"))?
        .eq_ignore_ascii_case(expected)
    {
        return Err(invalid("desktop prerequisite wrong object association"));
    }
    Ok(())
}
fn descriptor(raw: *mut std::ffi::c_void) -> Result<Vec<u64>> {
    let information =
        OWNER_SECURITY_INFORMATION | GROUP_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION;
    let mut required = 0;
    let returned =
        unsafe { GetUserObjectSecurity(raw, &information, std::ptr::null_mut(), 0, &mut required) };
    let native = if returned == 0 {
        unsafe { GetLastError() }
    } else {
        0
    };
    if returned != 0 || native != ERROR_INSUFFICIENT_BUFFER || required == 0 || required > 65536 {
        return Err(Failure {
            operation: "desktop prerequisite descriptor sizing",
            native: if returned == 0 && native != ERROR_INSUFFICIENT_BUFFER {
                native
            } else {
                0
            },
        });
    }
    let capacity = required;
    let mut bytes = vec![0u64; (capacity as usize + 7) / 8];
    if unsafe {
        GetUserObjectSecurity(
            raw,
            &information,
            bytes.as_mut_ptr().cast(),
            capacity,
            &mut required,
        )
    } == 0
    {
        return Err(failure("desktop prerequisite descriptor query"));
    }
    if required == 0
        || required > capacity
        || unsafe { IsValidSecurityDescriptor(bytes.as_ptr().cast_mut().cast()) } == 0
    {
        return Err(invalid("desktop prerequisite descriptor bounds"));
    }
    Ok(bytes)
}
fn mapping(desktop: bool) -> GENERIC_MAPPING {
    if desktop {
        GENERIC_MAPPING {
            GenericRead: READ_CONTROL | DESKTOP_READOBJECTS | DESKTOP_ENUMERATE,
            GenericWrite: READ_CONTROL
                | DESKTOP_CREATEMENU
                | DESKTOP_CREATEWINDOW
                | DESKTOP_HOOKCONTROL
                | DESKTOP_JOURNALRECORD
                | DESKTOP_JOURNALPLAYBACK
                | DESKTOP_WRITEOBJECTS,
            GenericExecute: READ_CONTROL | DESKTOP_SWITCHDESKTOP,
            GenericAll: 0x000f_0000 | 0x01ff,
        }
    } else {
        GENERIC_MAPPING {
            // Interactive station mapping from Microsoft's USER-object rights table.
            GenericRead: READ_CONTROL | 0x0303,
            GenericWrite: READ_CONTROL | 0x001c,
            GenericExecute: READ_CONTROL | 0x0060,
            GenericAll: 0x000f_0000 | STATION_SPECIFIC_ALL,
        }
    }
}
fn require_allowed(
    returned: bool,
    native: u32,
    allowed: bool,
    granted: u32,
    requested: u32,
) -> Result<()> {
    if !returned {
        return Err(Failure {
            operation: "desktop prerequisite access query",
            native,
        });
    }
    if !allowed || granted & requested != requested {
        return Err(Failure {
            operation: "specified desktop discretionary prerequisite denied",
            native: ERROR_ACCESS_DENIED,
        });
    }
    Ok(())
}
fn check(
    raw: *mut std::ffi::c_void,
    token: &OwnedHandle,
    desktop: bool,
    requested: u32,
) -> Result<()> {
    let sd = descriptor(raw)?;
    let mut generic = mapping(desktop);
    let mut privileges = vec![0u64; 8192];
    let mut length = 65536;
    let mut granted = 0;
    let mut allowed = 0;
    let returned = unsafe {
        AccessCheck(
            sd.as_ptr().cast_mut().cast(),
            token.as_raw_handle(),
            requested,
            &mut generic,
            privileges.as_mut_ptr().cast(),
            &mut length,
            &mut granted,
            &mut allowed,
        )
    };
    let native = if returned == 0 {
        unsafe { GetLastError() }
    } else {
        0
    };
    eprintln!("CAPABILITY_DESKTOP_PREREQUISITE kind={} target_verified=true requested={} granted={} query_returned={} allowed={} native={} discretionary_only=true", u32::from(desktop), requested, granted, returned != 0, allowed != 0, native);
    require_allowed(returned != 0, native, allowed != 0, granted, requested)
}
pub(super) fn inspect(identity: &Identity, selected: &str) -> Result<()> {
    if !selected.eq_ignore_ascii_case("winsta0\\default") {
        return Err(invalid("desktop prerequisite unsupported explicit target"));
    }
    // OpenDesktop resolves the process association, so independently bind it first.
    let current = unsafe { GetProcessWindowStation() };
    if current.is_null() {
        return Err(failure("desktop prerequisite process station"));
    }
    require_name(current, "WinSta0", NameStage::CurrentStation)?;
    let raw = unsafe {
        OpenWindowStationW(
            wide("WinSta0").as_ptr(),
            0,
            READ_CONTROL | STATION_READ_ATTRIBUTES,
        )
    };
    if raw.is_null() {
        return Err(failure("desktop prerequisite station open query"));
    }
    let mut station = Object {
        raw,
        desktop: false,
    };
    require_name(station.raw, "WinSta0", NameStage::OpenedStation)?;
    let raw = unsafe {
        OpenDesktopW(
            wide("Default").as_ptr(),
            0,
            0,
            READ_CONTROL | DESKTOP_READOBJECTS | DESKTOP_WRITEOBJECTS,
        )
    };
    if raw.is_null() {
        return Err(failure("desktop prerequisite desktop open query"));
    }
    let mut desktop = Object { raw, desktop: true };
    require_name(desktop.raw, "Default", NameStage::OpenedDesktop)?;
    let mut raw_token = std::ptr::null_mut();
    if unsafe {
        DuplicateTokenEx(
            identity.token()?.as_raw_handle(),
            TOKEN_QUERY | TOKEN_IMPERSONATE,
            std::ptr::null(),
            SecurityImpersonation,
            TokenImpersonation,
            &mut raw_token,
        )
    } == 0
    {
        return Err(failure(
            "desktop prerequisite ordinary impersonation duplicate",
        ));
    }
    let token = unsafe { OwnedHandle::from_raw_handle(raw_token) };
    // The explicit token is the subject. No thread/process identity switch occurs.
    let result = (|| {
        check(station.raw, &token, false, STATION_SPECIFIC_ALL)?;
        check(desktop.raw, &token, true, 0x01ff)?;
        Ok(())
    })();
    desktop.close()?;
    station.close()?;
    result
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn name_query_validator_preserves_api_failure_and_never_uses_stale_structural_error() {
        assert!(validate_name_query(true, 5, 16, 256).is_ok());
        assert_eq!(validate_name_query(false, 5, 0, 256).unwrap_err().native, 5);
        assert_eq!(
            validate_name_query(false, ERROR_INSUFFICIENT_BUFFER, 300, 256)
                .unwrap_err()
                .native,
            ERROR_INSUFFICIENT_BUFFER
        );
        for required in [0, 1, 257, 258, u32::MAX] {
            assert_eq!(
                validate_name_query(true, 5, required, 256)
                    .unwrap_err()
                    .native,
                0
            );
        }
        assert!(validate_name_query(true, 0, 256, 256).is_ok());
        assert_eq!(NameStage::CurrentStation as u32, 1);
        assert_eq!(NameStage::OpenedStation as u32, 2);
        assert_eq!(NameStage::OpenedDesktop as u32, 3);
    }
    #[test]
    fn discretionary_decision_distinguishes_query_failure_partial_denial_and_allowed() {
        assert!(require_allowed(true, 87, true, 0x37f, 0x37f).is_ok());
        assert_eq!(
            require_allowed(false, 87, false, 0, 0x37f)
                .unwrap_err()
                .native,
            87
        );
        assert_eq!(
            require_allowed(true, 0, false, 0, 0x37f)
                .unwrap_err()
                .native,
            ERROR_ACCESS_DENIED
        );
        assert!(require_allowed(true, 0, true, 1, 0x37f).is_err());
        assert_eq!(mapping(false).GenericRead, 0x0002_0303);
        assert_eq!(mapping(true).GenericAll, 0x000f_01ff);
    }
}
