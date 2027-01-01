//! Owner-approved AAP access observation, not an LPAC flag classifier.
use super::*;
const CONTENT: &[u8] = b"synthetic AAP read control";
const READ: u32 = 0x0012_0089;
const TRAVERSE: u32 = 0x0012_00a9;

#[derive(Clone, Copy, Debug, PartialEq)]
enum Principal {
    User,
    Aap,
    Other,
}
#[derive(Clone, Copy, Debug)]
struct Grant {
    principal: Principal,
    mask: u32,
    flags: u8,
    kind: u8,
}
fn validate_grants(grants: &[Grant], directory: bool, aap: bool) -> Result<()> {
    if grants.len() != 1 + usize::from(aap) {
        return Err(invalid("AAP control grant count"));
    }
    let mut user_seen = false;
    let mut aap_seen = false;
    for grant in grants {
        if grant.kind != 0 || grant.flags != 0 {
            return Err(invalid("AAP control grant shape"));
        }
        match grant.principal {
            Principal::User
                if !user_seen && grant.mask == if directory { 0x001f_01ff } else { READ } =>
            {
                user_seen = true
            }
            Principal::Aap
                if aap && !aap_seen && grant.mask == if directory { TRAVERSE } else { READ } =>
            {
                aap_seen = true
            }
            _ => return Err(invalid("AAP control unexpected grant")),
        }
    }
    if !user_seen || aap_seen != aap {
        return Err(invalid("AAP control missing grant"));
    }
    Ok(())
}
fn validate_label(kind: u8, flags: u8, mask: u32, low: bool) -> Result<()> {
    if kind != 0x11 || flags != 0 || mask != 1 || !low {
        return Err(invalid("AAP exact low mandatory label"));
    }
    Ok(())
}
fn validate_read_outcome(opened: bool, native: u32, allow: bool) -> Result<()> {
    if !opened && (allow || native != ERROR_ACCESS_DENIED) {
        return Err(Failure {
            operation: "AAP actual read open",
            native,
        });
    }
    if opened && !allow {
        return Err(invalid("AAP user-only unexpectedly allowed"));
    }
    Ok(())
}
fn invalid(operation: &'static str) -> Failure {
    Failure {
        operation,
        native: 0,
    }
}
fn parse(sddl: &str) -> Result<Local> {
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
        return Err(failure("AAP descriptor parse"));
    }
    Ok(Local(raw))
}
fn pin(path: &Path, directory: bool, sddl: &str) -> Result<std::fs::File> {
    let raw = unsafe {
        CreateFileW(
            wide(path).as_ptr(),
            GENERIC_READ | READ_CONTROL | WRITE_DAC | WRITE_OWNER,
            FILE_SHARE_READ,
            std::ptr::null(),
            OPEN_EXISTING,
            FILE_FLAG_OPEN_REPARSE_POINT
                | if directory {
                    FILE_FLAG_BACKUP_SEMANTICS
                } else {
                    0
                },
            std::ptr::null_mut(),
        )
    };
    if raw == INVALID_HANDLE_VALUE {
        return Err(failure("AAP control retained open"));
    }
    let file = std::fs::File::from(unsafe { OwnedHandle::from_raw_handle(raw) });
    let sd = parse(sddl)?;
    let mut present = 0;
    let mut defaulted = 0;
    let mut dacl = std::ptr::null_mut();
    let mut sacl = std::ptr::null_mut();
    if unsafe { GetSecurityDescriptorDacl(sd.0, &mut present, &mut dacl, &mut defaulted) } == 0
        || present == 0
        || dacl.is_null()
    {
        return Err(failure("AAP setup DACL"));
    }
    if unsafe { GetSecurityDescriptorSacl(sd.0, &mut present, &mut sacl, &mut defaulted) } == 0
        || present == 0
        || sacl.is_null()
    {
        return Err(failure("AAP setup label"));
    }
    let code = unsafe {
        SetSecurityInfo(
            file.as_raw_handle(),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION
                | PROTECTED_DACL_SECURITY_INFORMATION
                | LABEL_SECURITY_INFORMATION,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            dacl,
            sacl,
        )
    };
    if code != 0 {
        return Err(Failure {
            operation: "AAP protected DACL and low label install",
            native: code,
        });
    }
    Ok(file)
}
fn inspect(file: &std::fs::File, user: PSID, directory: bool, aap: bool) -> Result<Vec<u8>> {
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
        return Err(failure("AAP pinned object metadata"));
    }
    if info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0
        || (info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY != 0) != directory
        || (!directory && info.nNumberOfLinks != 1)
    {
        return Err(invalid("AAP unexpected pinned object"));
    }
    let mut raw = std::ptr::null_mut();
    let code = unsafe {
        GetSecurityInfo(
            file.as_raw_handle(),
            SE_FILE_OBJECT,
            OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION | LABEL_SECURITY_INFORMATION,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            &mut raw,
        )
    };
    if code != 0 {
        return Err(Failure {
            operation: "AAP descriptor readback",
            native: code,
        });
    }
    let _memory = Local(raw);
    let mut owner = std::ptr::null_mut();
    let mut defaulted = 0;
    let mut control = 0;
    let mut revision = 0;
    if unsafe { GetSecurityDescriptorOwner(raw, &mut owner, &mut defaulted) } == 0
        || unsafe { EqualSid(owner, user) } == 0
    {
        return Err(invalid("AAP exact owner"));
    }
    if unsafe { GetSecurityDescriptorControl(raw, &mut control, &mut revision) } == 0
        || control & SE_DACL_PROTECTED == 0
    {
        return Err(invalid("AAP protected descriptor"));
    }
    let aap_sid = parse("D:(A;;FR;;;AC)")?;
    let low_sid = parse("S:(ML;;NW;;;LW)")?;
    let mut acl = std::ptr::null_mut();
    let mut present = 0;
    if unsafe { GetSecurityDescriptorDacl(aap_sid.0, &mut present, &mut acl, &mut defaulted) } == 0
        || acl.is_null()
    {
        return Err(invalid("AAP reference SID"));
    }
    let mut ace = std::ptr::null_mut();
    if unsafe { GetAce(acl, 0, &mut ace) } == 0 {
        return Err(failure("AAP reference ACE"));
    }
    let aap_principal = unsafe { &(*ace.cast::<ACCESS_ALLOWED_ACE>()).SidStart as *const u32 };
    if unsafe { GetSecurityDescriptorDacl(raw, &mut present, &mut acl, &mut defaulted) } == 0
        || present == 0
        || acl.is_null()
    {
        return Err(invalid("AAP readback DACL"));
    }
    if unsafe { (*acl).AceCount } > 2 {
        return Err(invalid("AAP extra grants"));
    }
    let mut grants = Vec::new();
    for index in 0..unsafe { (*acl).AceCount } {
        if unsafe { GetAce(acl, u32::from(index), &mut ace) } == 0 {
            return Err(failure("AAP readback ACE"));
        }
        let header = unsafe { &*ace.cast::<ACE_HEADER>() };
        if header.AceType != 0 || header.AceSize < 20 {
            return Err(invalid("AAP grant layout"));
        }
        let allow = unsafe { &*ace.cast::<ACCESS_ALLOWED_ACE>() };
        let sid = (&allow.SidStart as *const u32).cast_mut().cast();
        let principal = if unsafe { EqualSid(sid, user) } != 0 {
            Principal::User
        } else if unsafe { EqualSid(sid, aap_principal.cast_mut().cast()) } != 0 {
            Principal::Aap
        } else {
            Principal::Other
        };
        grants.push(Grant {
            principal,
            mask: allow.Mask,
            flags: header.AceFlags,
            kind: header.AceType,
        });
    }
    validate_grants(&grants, directory, aap)?;
    let mut expected_sacl = std::ptr::null_mut();
    if unsafe {
        GetSecurityDescriptorSacl(low_sid.0, &mut present, &mut expected_sacl, &mut defaulted)
    } == 0
        || expected_sacl.is_null()
    {
        return Err(invalid("AAP reference low label"));
    }
    let mut expected = std::ptr::null_mut();
    if unsafe { GetAce(expected_sacl, 0, &mut expected) } == 0 {
        return Err(failure("AAP reference label ACE"));
    }
    let expected_sid =
        unsafe { &(*expected.cast::<SYSTEM_MANDATORY_LABEL_ACE>()).SidStart as *const u32 };
    let mut sacl = std::ptr::null_mut();
    if unsafe { GetSecurityDescriptorSacl(raw, &mut present, &mut sacl, &mut defaulted) } == 0
        || present == 0
        || sacl.is_null()
        || unsafe { (*sacl).AceCount } != 1
    {
        return Err(invalid("AAP exact mandatory label count"));
    }
    if unsafe { GetAce(sacl, 0, &mut ace) } == 0 {
        return Err(failure("AAP low label ACE"));
    }
    let label = unsafe { &*ace.cast::<SYSTEM_MANDATORY_LABEL_ACE>() };
    if label.Header.AceSize < 20 {
        return Err(invalid("AAP label layout"));
    }
    validate_label(
        label.Header.AceType,
        label.Header.AceFlags,
        label.Mask,
        unsafe {
            EqualSid(
                (&label.SidStart as *const u32).cast_mut().cast(),
                expected_sid.cast_mut().cast(),
            )
        } != 0,
    )?;
    let length = unsafe { GetSecurityDescriptorLength(raw) };
    if length == 0 || length > 65536 {
        return Err(invalid("AAP descriptor length"));
    }
    Ok(unsafe { std::slice::from_raw_parts(raw.cast::<u8>(), length as usize) }.to_vec())
}
fn bytes(file: &std::fs::File) -> Result<()> {
    let mut reader = file;
    reader
        .seek(SeekFrom::Start(0))
        .map_err(|_| invalid("AAP retained seek"))?;
    let mut data = Vec::new();
    reader
        .take(128)
        .read_to_end(&mut data)
        .map_err(|_| invalid("AAP control read"))?;
    if data != CONTENT {
        return Err(invalid("AAP control bytes changed"));
    }
    Ok(())
}
pub(super) struct Controls {
    directory: std::fs::File,
    user: std::fs::File,
    aap: std::fs::File,
    captured: [Vec<u8>; 3],
    path: PathBuf,
}
impl Controls {
    pub(super) fn create(base: &Path, user: PSID) -> Result<Self> {
        let owner = sid_text(user)?;
        let path = base.join("aap-read");
        std::fs::create_dir(&path).map_err(|_| invalid("exclusive AAP directory"))?;
        let directory = pin(
            &path,
            true,
            &format!("D:P(A;;FA;;;{owner})(A;;FRFX;;;AC)S:(ML;;NW;;;LW)"),
        )?;
        for name in ["user.txt", "aap.txt"] {
            let mut file = std::fs::OpenOptions::new()
                .create_new(true)
                .write(true)
                .open(path.join(name))
                .map_err(|_| invalid("exclusive AAP file"))?;
            file.write_all(CONTENT)
                .map_err(|_| invalid("AAP initial bytes"))?;
        }
        let user_file = pin(
            &path.join("user.txt"),
            false,
            &format!("D:P(A;;FR;;;{owner})S:(ML;;NW;;;LW)"),
        )?;
        let aap = pin(
            &path.join("aap.txt"),
            false,
            &format!("D:P(A;;FR;;;{owner})(A;;FR;;;AC)S:(ML;;NW;;;LW)"),
        )?;
        let captured = [
            inspect(&directory, user, true, true)?,
            inspect(&user_file, user, false, false)?,
            inspect(&aap, user, false, true)?,
        ];
        let result = Self {
            directory,
            user: user_file,
            aap,
            captured,
            path,
        };
        result.verify(user)?;
        Ok(result)
    }
    pub(super) fn verify(&self, user: PSID) -> Result<()> {
        let now = [
            inspect(&self.directory, user, true, true)?,
            inspect(&self.user, user, false, false)?,
            inspect(&self.aap, user, false, true)?,
        ];
        if now != self.captured {
            return Err(invalid("AAP descriptor changed"));
        }
        bytes(&self.user)?;
        bytes(&self.aap)?;
        Ok(())
    }
    pub(super) fn cleanup(self) -> Result<()> {
        let path = self.path.clone();
        drop(self);
        // The exact owner has directory FILE_DELETE_CHILD; no ACL repair needed.
        for name in ["user.txt", "aap.txt"] {
            std::fs::remove_file(path.join(name)).map_err(|_| invalid("AAP exact file cleanup"))?;
        }
        std::fs::remove_dir(path).map_err(|_| invalid("AAP empty directory cleanup"))?;
        Ok(())
    }
}
fn read_open(path: &Path, allow: bool) -> Result<()> {
    let raw = unsafe {
        CreateFileW(
            wide(path).as_ptr(),
            GENERIC_READ,
            FILE_SHARE_READ,
            std::ptr::null(),
            OPEN_EXISTING,
            FILE_FLAG_OPEN_REPARSE_POINT,
            std::ptr::null_mut(),
        )
    };
    if raw == INVALID_HANDLE_VALUE {
        let error = failure("AAP actual read open");
        validate_read_outcome(false, error.native, allow)?;
    } else {
        let file = std::fs::File::from(unsafe { OwnedHandle::from_raw_handle(raw) });
        validate_read_outcome(true, 0, allow)?;
        bytes(&file)?;
    }
    Ok(())
}
pub(super) fn observe(base: &Path, sandbox: bool) -> Result<()> {
    read_open(&base.join("aap-read/user.txt"), !sandbox)?;
    read_open(&base.join("aap-read/aap.txt"), true)?;
    eprintln!("CAPABILITY_AAP_READ appcontainer={} user_only_allowed={} aap_control_allowed=true lpac_flag=not_queried installed_lpac=not_tested", sandbox, !sandbox);
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    fn grant(principal: Principal, mask: u32) -> Grant {
        Grant {
            principal,
            mask,
            flags: 0,
            kind: 0,
        }
    }
    #[test]
    fn mic_and_actual_read_outcomes_fail_closed_without_lpactype_guessing() {
        assert!(validate_label(0x11, 0, 1, true).is_ok());
        for (kind, flags, mask, low) in [
            (0, 0, 1, true),
            (0x11, 16, 1, true),
            (0x11, 0, 0, true),
            (0x11, 0, 1, false),
        ] {
            assert!(validate_label(kind, flags, mask, low).is_err());
        }
        assert!(validate_read_outcome(true, 0, true).is_ok());
        assert!(validate_read_outcome(false, ERROR_ACCESS_DENIED, false).is_ok());
        assert!(validate_read_outcome(true, 0, false).is_err());
        assert!(validate_read_outcome(false, ERROR_ACCESS_DENIED, true).is_err());
        assert_eq!(
            validate_read_outcome(false, 87, false).unwrap_err().native,
            87
        );
        assert_eq!(
            validate_read_outcome(false, 32, false).unwrap_err().native,
            32
        );
    }
    #[test]
    fn descriptor_rejects_broad_duplicate_capability_and_mutated_grants() {
        let user = grant(Principal::User, READ);
        let aap = grant(Principal::Aap, READ);
        assert!(validate_grants(&[user], false, false).is_ok());
        assert!(validate_grants(&[user, aap], false, true).is_ok());
        assert!(validate_grants(&[user, grant(Principal::Other, READ)], false, true).is_err());
        assert!(validate_grants(&[user, aap, grant(Principal::Other, READ)], false, true).is_err());
        assert!(validate_grants(&[user, user], false, true).is_err());
        assert!(validate_grants(&[aap], false, false).is_err());
        assert!(
            validate_grants(&[user, grant(Principal::Aap, GENERIC_READ)], false, true).is_err()
        );
        for changed in [Grant { flags: 16, ..aap }, Grant { kind: 1, ..aap }] {
            assert!(validate_grants(&[user, changed], false, true).is_err());
        }
        assert!(validate_grants(
            &[
                grant(Principal::User, 0x001f_01ff),
                grant(Principal::Aap, TRAVERSE)
            ],
            true,
            true
        )
        .is_ok());
    }
}
