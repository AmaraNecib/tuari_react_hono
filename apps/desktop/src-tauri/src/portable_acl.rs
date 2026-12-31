//! Portable directories must not inherit broad permissions from their parent.
//! Fail closed when the filesystem cannot retain and report the protected DACL.

use std::ffi::OsStr;
use std::os::windows::ffi::OsStrExt;
use std::path::Path;
use windows_sys::Win32::Foundation::LocalFree;
use windows_sys::Win32::Foundation::{GetLastError, ERROR_ALREADY_EXISTS};
use windows_sys::Win32::Security::Authorization::ConvertStringSecurityDescriptorToSecurityDescriptorW;
use windows_sys::Win32::Security::Authorization::{
    GetNamedSecurityInfoW, SetNamedSecurityInfoW, SE_FILE_OBJECT,
};
use windows_sys::Win32::Security::{
    AclSizeInformation, CreateWellKnownSid, GetAce, GetAclInformation,
    GetSecurityDescriptorControl, GetSecurityDescriptorDacl, WinCreatorOwnerRightsSid,
    ACCESS_ALLOWED_ACE, ACL_SIZE_INFORMATION, CONTAINER_INHERIT_ACE, DACL_SECURITY_INFORMATION,
    INHERITED_ACE, OBJECT_INHERIT_ACE, PROTECTED_DACL_SECURITY_INFORMATION, SECURITY_ATTRIBUTES,
    SE_DACL_PROTECTED,
};
use windows_sys::Win32::Storage::FileSystem::CreateDirectoryW;

const DIRECTORY_DACL: &str = "D:P(A;OICI;FA;;;OW)";
const FILE_DACL: &str = "D:P(A;;FA;;;OW)";

fn wide(value: &OsStr) -> Vec<u16> {
    value.encode_wide().chain(Some(0)).collect()
}

fn apply_protected_dacl(path: &Path, directory: bool) -> Result<(), String> {
    let sddl: Vec<u16> = (if directory { DIRECTORY_DACL } else { FILE_DACL })
        .encode_utf16()
        .chain(Some(0))
        .collect();
    let mut descriptor = std::ptr::null_mut();
    let converted = unsafe {
        ConvertStringSecurityDescriptorToSecurityDescriptorW(
            sddl.as_ptr(),
            1,
            &mut descriptor,
            std::ptr::null_mut(),
        )
    };
    if converted == 0 || descriptor.is_null() {
        return Err(format!(
            "Cannot construct Portable owner-only DACL: {}",
            std::io::Error::last_os_error()
        ));
    }

    let mut present = 0;
    let mut defaulted = 0;
    let mut dacl = std::ptr::null_mut();
    let valid_descriptor =
        unsafe { GetSecurityDescriptorDacl(descriptor, &mut present, &mut dacl, &mut defaulted) }
            != 0
            && present != 0
            && !dacl.is_null();
    if !valid_descriptor {
        unsafe {
            LocalFree(descriptor);
        }
        return Err("Windows did not produce a Portable owner-only DACL".to_string());
    }

    let path_wide = wide(path.as_os_str());
    let result = unsafe {
        SetNamedSecurityInfoW(
            path_wide.as_ptr(),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            dacl,
            std::ptr::null_mut(),
        )
    };
    unsafe {
        LocalFree(descriptor);
    }
    if result != 0 {
        return Err(format!(
            "Cannot secure Portable path '{}': {}",
            path.display(),
            std::io::Error::from_raw_os_error(result as i32)
        ));
    }
    verify_owner_only_dacl(path, directory)
}

pub(super) fn verify_owner_only_dacl(path: &Path, directory: bool) -> Result<(), String> {
    let path_wide = wide(path.as_os_str());
    let mut dacl = std::ptr::null_mut();
    let mut descriptor = std::ptr::null_mut();
    let result = unsafe {
        GetNamedSecurityInfoW(
            path_wide.as_ptr(),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            &mut dacl,
            std::ptr::null_mut(),
            &mut descriptor,
        )
    };
    if result != 0 || descriptor.is_null() || dacl.is_null() {
        return Err(format!(
            "Cannot verify Portable DACL for '{}': {}",
            path.display(),
            std::io::Error::from_raw_os_error(result as i32)
        ));
    }

    let mut control = 0;
    let mut revision = 0;
    let mut size = ACL_SIZE_INFORMATION::default();
    let valid = unsafe {
        GetSecurityDescriptorControl(descriptor, &mut control, &mut revision) != 0
            && GetAclInformation(
                dacl,
                (&mut size as *mut ACL_SIZE_INFORMATION).cast(),
                std::mem::size_of::<ACL_SIZE_INFORMATION>() as u32,
                AclSizeInformation,
            ) != 0
    };
    if !valid || control & SE_DACL_PROTECTED == 0 || size.AceCount != 1 {
        unsafe {
            LocalFree(descriptor);
        }
        return Err(format!(
            "Portable path '{}' does not have the required protected single-entry DACL",
            path.display()
        ));
    }

    let mut ace_ptr = std::ptr::null_mut();
    let ace_ok = unsafe { GetAce(dacl, 0, &mut ace_ptr) != 0 && !ace_ptr.is_null() };
    if !ace_ok {
        unsafe {
            LocalFree(descriptor);
        }
        return Err(format!(
            "Cannot inspect Portable DACL for '{}'",
            path.display()
        ));
    }
    let ace = unsafe { &*(ace_ptr as *const ACCESS_ALLOWED_ACE) };
    let mut owner_rights = [0_u8; 68];
    let mut owner_rights_len = owner_rights.len() as u32;
    let sid_ok = unsafe {
        CreateWellKnownSid(
            WinCreatorOwnerRightsSid,
            std::ptr::null_mut(),
            owner_rights.as_mut_ptr().cast(),
            &mut owner_rights_len,
        ) != 0
    };
    let ace_sid = (&ace.SidStart as *const u32).cast_mut().cast();
    let expected_flags = if directory {
        OBJECT_INHERIT_ACE | CONTAINER_INHERIT_ACE
    } else {
        0
    };
    let ace_valid = sid_ok
        && ace.Header.AceType == 0
        && ace.Header.AceFlags & !INHERITED_ACE == expected_flags
        && ace.Mask == 0x1f01ff
        && unsafe {
            windows_sys::Win32::Security::EqualSid(ace_sid, owner_rights.as_mut_ptr().cast()) != 0
        };
    unsafe {
        LocalFree(descriptor);
    }
    if !ace_valid {
        return Err(format!(
            "Portable path '{}' has a broad or malformed DACL",
            path.display()
        ));
    }
    Ok(())
}

pub(super) fn write_secret_file(path: &Path, secret: &str) -> Result<(), String> {
    use std::io::Write;
    use std::os::windows::io::{FromRawHandle, OwnedHandle, RawHandle};
    use windows_sys::Win32::Storage::FileSystem::{
        CreateFileW, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, FILE_SHARE_READ, GENERIC_WRITE,
    };

    let sddl: Vec<u16> = FILE_DACL.encode_utf16().chain(Some(0)).collect();
    let mut descriptor = std::ptr::null_mut();
    if unsafe {
        ConvertStringSecurityDescriptorToSecurityDescriptorW(
            sddl.as_ptr(),
            1,
            &mut descriptor,
            std::ptr::null_mut(),
        )
    } == 0
        || descriptor.is_null()
    {
        return Err(format!(
            "Cannot construct Portable secret-file DACL: {}",
            std::io::Error::last_os_error()
        ));
    }
    let attributes = SECURITY_ATTRIBUTES {
        nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
        lpSecurityDescriptor: descriptor,
        bInheritHandle: 0,
    };
    let path_wide = wide(path.as_os_str());
    let handle = unsafe {
        CreateFileW(
            path_wide.as_ptr(),
            GENERIC_WRITE,
            FILE_SHARE_READ,
            &attributes,
            CREATE_ALWAYS,
            FILE_ATTRIBUTE_NORMAL,
            std::ptr::null_mut(),
        )
    };
    unsafe {
        LocalFree(descriptor);
    }
    if handle == windows_sys::Win32::Foundation::INVALID_HANDLE_VALUE {
        return Err(format!(
            "Cannot create secure Portable secret '{}': {}",
            path.display(),
            std::io::Error::last_os_error()
        ));
    }
    let mut file =
        unsafe { std::fs::File::from(OwnedHandle::from_raw_handle(handle as RawHandle)) };
    file.write_all(format!("{secret}\n").as_bytes())
        .map_err(|error| format!("Cannot write Portable secret '{}': {error}", path.display()))?;
    verify_owner_only_dacl(path, false)
}

pub(super) fn restrict_dir_to_owner(path: &Path) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| format!("Portable path '{}' has no parent", path.display()))?;
    std::fs::create_dir_all(parent)
        .map_err(|error| format!("Cannot create Portable parent directory: {error}"))?;

    let sddl: Vec<u16> = DIRECTORY_DACL.encode_utf16().chain(Some(0)).collect();
    let mut descriptor = std::ptr::null_mut();
    let converted = unsafe {
        ConvertStringSecurityDescriptorToSecurityDescriptorW(
            sddl.as_ptr(),
            1,
            &mut descriptor,
            std::ptr::null_mut(),
        )
    };
    if converted == 0 || descriptor.is_null() {
        return Err(format!(
            "Cannot construct Portable directory DACL: {}",
            std::io::Error::last_os_error()
        ));
    }
    let attributes = SECURITY_ATTRIBUTES {
        nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
        lpSecurityDescriptor: descriptor,
        bInheritHandle: 0,
    };
    let path_wide = wide(path.as_os_str());
    let created = unsafe { CreateDirectoryW(path_wide.as_ptr(), &attributes) };
    let create_error = if created == 0 {
        unsafe { GetLastError() }
    } else {
        0
    };
    unsafe {
        LocalFree(descriptor);
    }
    if created == 0 && create_error != ERROR_ALREADY_EXISTS {
        return Err(format!(
            "Cannot create secure Portable directory '{}': {}",
            path.display(),
            std::io::Error::from_raw_os_error(create_error as i32)
        ));
    }

    let metadata = std::fs::symlink_metadata(path).map_err(|error| {
        format!(
            "Cannot inspect Portable directory '{}': {error}",
            path.display()
        )
    })?;
    if !metadata.is_dir() || metadata.file_type().is_symlink() {
        return Err(format!(
            "Portable path '{}' is not a plain directory",
            path.display()
        ));
    }
    apply_protected_dacl(path, true)?;
    let mut pending = vec![path.to_path_buf()];
    while let Some(directory) = pending.pop() {
        for entry in std::fs::read_dir(&directory).map_err(|error| {
            format!(
                "Cannot inspect Portable directory '{}': {error}",
                directory.display()
            )
        })? {
            let entry = entry.map_err(|error| format!("Cannot inspect Portable child: {error}"))?;
            let child = entry.path();
            let metadata = std::fs::symlink_metadata(&child).map_err(|error| {
                format!(
                    "Cannot inspect Portable child '{}': {error}",
                    child.display()
                )
            })?;
            if metadata.file_type().is_symlink() {
                return Err(format!(
                    "Portable profile contains a reparse point: {}",
                    child.display()
                ));
            }
            apply_protected_dacl(&child, metadata.is_dir())?;
            if metadata.is_dir() {
                pending.push(child);
            }
        }
    }
    Ok(())
}
