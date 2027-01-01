//! Portable storage capability. Existing objects are inspected, never repaired.
//! Trust excludes administrators and hostile code running as the current user.
use std::fs::File;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

const MAX_OBJECTS: usize = 10_000;
const MAX_AUDIT_TIME: Duration = Duration::from_secs(5);
const MAX_SECRET_BYTES: u64 = 16 * 1024;

pub(super) struct TrustedPortableRoot {
    path: PathBuf,
    id: String,
    user: String,
    // No-share-delete directory handles on Windows. Unix ancestors must deny
    // other-user replacement rights; handles alone do not prevent Unix rename.
    pins: Mutex<Vec<File>>,
    state_prepared: std::sync::atomic::AtomicBool,
}

fn advance_ancestor(walking: &mut PathBuf, component: Component<'_>) -> bool {
    walking.push(component.as_os_str());
    // Rust considers a bare VerbatimDisk prefix absolute via an implicit root.
    // Neither drive-prefix spelling is an openable volume-root component.
    #[cfg(windows)]
    if matches!(component, Component::Prefix(_)) {
        return false;
    }
    walking.is_absolute()
}

impl TrustedPortableRoot {
    /// Only data/runtime and the control lock may be created before LEASED.
    pub(super) fn prepare(path: &Path) -> Result<Self, String> {
        if !path.is_absolute()
            || path
                .components()
                .any(|c| matches!(c, Component::ParentDir | Component::CurDir))
        {
            return Err(
                "Portable root must be an absolute local path without dot components".into(),
            );
        }
        #[cfg(windows)]
        if !matches!(path.components().next(), Some(Component::Prefix(prefix)) if matches!(prefix.kind(), std::path::Prefix::Disk(_) | std::path::Prefix::VerbatimDisk(_)))
        {
            return Err(
                "Portable storage must be a local drive path, not UNC or a device namespace".into(),
            );
        }
        let user = platform::current_user()?;
        let mut pins = Vec::new();
        let mut walking = PathBuf::new();
        for component in path.components() {
            if !advance_ancestor(&mut walking, component) {
                continue;
            }
            let private = walking == path;
            let handle = match platform::open(&walking, false, false, false) {
                Ok(file) => file,
                Err(error) if private && error.kind() == std::io::ErrorKind::NotFound => {
                    platform::create_dir(&walking, &user)?;
                    platform::open(&walking, false, false, false)
                        .map_err(|e| problem(&walking, e))?
                }
                Err(error) => return Err(problem(&walking, error)),
            };
            platform::validate(&handle, &walking, &user, private, true)?;
            pins.push(handle);
        }
        let root = pins.last().ok_or("Portable root has no volume directory")?;
        platform::validate_volume(root, path)?;
        let id = platform::identity(root)?;
        let path = platform::canonical(root, path)?;
        let this = Self {
            path,
            id,
            user,
            pins: Mutex::new(pins),
            state_prepared: std::sync::atomic::AtomicBool::new(false),
        };
        this.directory(Path::new("runtime"), true)?;
        Ok(this)
    }

    pub(super) fn path(&self) -> &Path {
        &self.path
    }
    pub(super) fn id(&self) -> &str {
        &self.id
    }

    fn relative(path: &Path) -> Result<(), String> {
        if path.as_os_str().is_empty()
            || path
                .components()
                .any(|c| !matches!(c, Component::Normal(_)))
        {
            return Err("Portable capability requires a nonempty relative path".into());
        }
        #[cfg(windows)]
        if path
            .components()
            .any(|c| c.as_os_str().to_string_lossy().contains(':'))
        {
            return Err("Portable paths must not name alternate data streams".into());
        }
        Ok(())
    }

    /// Create missing components one at a time under already trusted parents.
    pub(super) fn directory(&self, relative: &Path, create: bool) -> Result<PathBuf, String> {
        Self::relative(relative)?;
        let mut path = self.path.clone();
        let mut handles = Vec::new();
        for part in relative.components() {
            path.push(part.as_os_str());
            let file = match platform::open(&path, false, false, false) {
                Ok(file) => file,
                Err(error) if create && error.kind() == std::io::ErrorKind::NotFound => {
                    platform::create_dir(&path, &self.user)?;
                    platform::open(&path, false, false, false).map_err(|e| problem(&path, e))?
                }
                Err(error) => return Err(problem(&path, error)),
            };
            platform::validate(&file, &path, &self.user, true, true)?;
            handles.push(file);
        }
        self.pins
            .lock()
            .map_err(|_| "Portable directory pin lock poisoned")?
            .extend(handles);
        Ok(path)
    }

    /// Read-only metadata audit, before license/config/DB/profile consumers.
    pub(super) fn audit_existing(&self) -> Result<(), String> {
        let started = Instant::now();
        let mut remaining = vec![self.path.clone()];
        let mut count = 0;
        while let Some(path) = remaining.pop() {
            if count >= MAX_OBJECTS || started.elapsed() >= MAX_AUDIT_TIME {
                return Err("Portable state exceeds the 10000-object / 5-second trust-audit budget; state was not repaired".into());
            }
            count += 1;
            let file = platform::open(&path, false, false, false).map_err(|e| problem(&path, e))?;
            let directory = file.metadata().map_err(|e| problem(&path, e))?.is_dir();
            platform::validate(&file, &path, &self.user, true, directory)?;
            if directory {
                for entry in std::fs::read_dir(&path).map_err(|e| problem(&path, e))? {
                    if count + remaining.len() >= MAX_OBJECTS || started.elapsed() >= MAX_AUDIT_TIME
                    {
                        return Err("Portable state exceeds the 10000-object / 5-second trust-audit budget; state was not repaired".into());
                    }
                    remaining.push(entry.map_err(|e| problem(&path, e))?.path());
                }
            }
        }
        if started.elapsed() >= MAX_AUDIT_TIME {
            return Err("Portable trust audit exceeded 5 seconds".into());
        }
        Ok(())
    }

    pub(super) fn prepare_state(&self) -> Result<(), String> {
        self.audit_existing()?;
        for path in [
            "runtime/secrets",
            "runtime/temp",
            "runtime/updates",
            "logs",
            "webview",
            "projects/default/attachments/invoices",
            "backups",
        ] {
            self.directory(Path::new(path), true)?;
        }
        self.state_prepared
            .store(true, std::sync::atomic::Ordering::Release);
        Ok(())
    }

    pub(super) fn desktop_lock(&self) -> Result<File, String> {
        let path = self.path.join("runtime").join("instance.lock");
        let file = self.open_private(&path, true)?;
        platform::lock(&file)?;
        Ok(file)
    }

    fn open_private(&self, path: &Path, create: bool) -> Result<File, String> {
        let file = if create {
            match platform::create_file(path, &self.user) {
                Ok(file) => file,
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                    platform::open(path, true, true, false).map_err(|e| problem(path, e))?
                }
                Err(error) => return Err(problem(path, error)),
            }
        } else {
            platform::open(path, true, false, false).map_err(|e| problem(path, e))?
        };
        platform::validate(&file, path, &self.user, true, false)?;
        Ok(file)
    }

    fn secret_path(&self, account: &str) -> Result<PathBuf, String> {
        let account_path = Path::new(account);
        Self::relative(account_path)?;
        if account_path.components().count() != 1 {
            return Err("Portable secret account must be one filename".into());
        }
        if !self
            .state_prepared
            .load(std::sync::atomic::Ordering::Acquire)
        {
            return Err("Portable state has not been audited after LEASED".into());
        }
        Ok(self.path.join("runtime/secrets").join(account))
    }

    pub(super) fn read_secret(&self, account: &str) -> Result<Option<String>, String> {
        let path = self.secret_path(account)?;
        let mut file = match platform::open(&path, true, false, false) {
            Ok(file) => file,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(problem(&path, error)),
        };
        platform::validate(&file, &path, &self.user, true, false)?;
        if file.metadata().map_err(|e| problem(&path, e))?.len() > MAX_SECRET_BYTES {
            return Err(format!("Portable secret '{}' exceeds size budget", account));
        }
        let mut value = String::new();
        Read::by_ref(&mut file)
            .take(MAX_SECRET_BYTES + 1)
            .read_to_string(&mut value)
            .map_err(|e| problem(&path, e))?;
        if value.len() as u64 > MAX_SECRET_BYTES {
            return Err("Portable secret exceeds size budget".into());
        }
        Ok(Some(value))
    }

    pub(super) fn write_secret(&self, account: &str, value: &str) -> Result<(), String> {
        if value.len() as u64 >= MAX_SECRET_BYTES {
            return Err("Portable secret exceeds size budget".into());
        }
        let path = self.secret_path(account)?;
        let mut file = self.open_private(&path, true)?;
        // Validation above precedes any truncation and uses this exact handle.
        file.set_len(0).map_err(|e| problem(&path, e))?;
        file.seek(SeekFrom::Start(0))
            .map_err(|e| problem(&path, e))?;
        file.write_all(format!("{value}\n").as_bytes())
            .map_err(|e| problem(&path, e))?;
        file.sync_all().map_err(|e| problem(&path, e))
    }

    pub(super) fn delete_secret(&self, account: &str) -> Result<(), String> {
        let path = self.secret_path(account)?;
        let file = match platform::open(&path, true, true, true) {
            Ok(file) => file,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(error) => return Err(problem(&path, error)),
        };
        platform::validate(&file, &path, &self.user, true, false)?;
        platform::delete(file, &path)
    }
}

fn problem(path: &Path, error: impl std::fmt::Display) -> String {
    format!("Portable storage rejected '{}': {error}", path.display())
}

#[cfg(windows)]
mod platform {
    use super::*;
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::io::{AsRawHandle, FromRawHandle};
    use windows_sys::Win32::Foundation::{
        LocalFree, GENERIC_READ, GENERIC_WRITE, INVALID_HANDLE_VALUE,
    };
    use windows_sys::Win32::Security::Authorization::{
        ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW,
        GetSecurityInfo, SE_FILE_OBJECT,
    };
    use windows_sys::Win32::Security::*;
    use windows_sys::Win32::Storage::FileSystem::*;
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

    struct Local(*mut c_void);
    impl Drop for Local {
        fn drop(&mut self) {
            unsafe {
                LocalFree(self.0);
            }
        }
    }
    fn wide(path: &Path) -> Vec<u16> {
        path.as_os_str().encode_wide().chain(Some(0)).collect()
    }
    fn sid_string(sid: PSID) -> Result<String, String> {
        if sid.is_null() || unsafe { IsValidSid(sid) } == 0 {
            return Err("invalid owner/ACE SID".into());
        }
        let mut output = std::ptr::null_mut();
        if unsafe { ConvertSidToStringSidW(sid, &mut output) } == 0 {
            return Err("cannot encode owner SID".into());
        }
        let _memory = Local(output.cast());
        let mut length = 0;
        while unsafe { *output.add(length) } != 0 {
            length += 1;
        }
        Ok(String::from_utf16_lossy(unsafe {
            std::slice::from_raw_parts(output, length)
        }))
    }
    fn trusted(sid: &str, user: &str) -> bool {
        sid == user
            || sid == "S-1-5-18"
            || sid == "S-1-5-32-544"
            || sid == "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464"
    }
    pub(super) fn current_user() -> Result<String, String> {
        let mut raw = std::ptr::null_mut();
        if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut raw) } == 0 {
            return Err("cannot query actual Portable token user".into());
        }
        let token = unsafe { std::os::windows::io::OwnedHandle::from_raw_handle(raw) };
        let mut size = 0;
        unsafe {
            GetTokenInformation(
                token.as_raw_handle(),
                TokenUser,
                std::ptr::null_mut(),
                0,
                &mut size,
            );
        }
        if size == 0 || size > 65536 {
            return Err("invalid token user buffer size".into());
        }
        let mut buffer = vec![0_u64; (size as usize + 7) / 8];
        if unsafe {
            GetTokenInformation(
                token.as_raw_handle(),
                TokenUser,
                buffer.as_mut_ptr().cast(),
                size,
                &mut size,
            )
        } == 0
        {
            return Err("cannot read Portable token user".into());
        }
        let user = sid_string(unsafe { (*(buffer.as_ptr().cast::<TOKEN_USER>())).User.Sid })?;
        let mut owner_size = 0;
        unsafe {
            GetTokenInformation(
                token.as_raw_handle(),
                TokenOwner,
                std::ptr::null_mut(),
                0,
                &mut owner_size,
            );
        }
        if owner_size == 0 || owner_size > 65536 {
            return Err("invalid token default-owner size".into());
        }
        let mut owner_buffer = vec![0_u64; (owner_size as usize + 7) / 8];
        if unsafe {
            GetTokenInformation(
                token.as_raw_handle(),
                TokenOwner,
                owner_buffer.as_mut_ptr().cast(),
                owner_size,
                &mut owner_size,
            )
        } == 0
        {
            return Err("cannot query token default owner".into());
        }
        if sid_string(unsafe { (*(owner_buffer.as_ptr().cast::<TOKEN_OWNER>())).Owner })? != user {
            return Err("Portable requires an actual-user default owner; elevated group-owner tokens are unsupported".into());
        }
        Ok(user)
    }
    pub(super) fn sid_hex(user: &str) -> Result<String, String> {
        use windows_sys::Win32::Security::Authorization::ConvertStringSidToSidW;
        let text: Vec<u16> = user.encode_utf16().chain(Some(0)).collect();
        let mut sid = std::ptr::null_mut();
        if unsafe { ConvertStringSidToSidW(text.as_ptr(), &mut sid) } == 0 {
            return Err("cannot encode actual Portable SID".into());
        }
        let _memory = Local(sid);
        let bytes =
            unsafe { std::slice::from_raw_parts(sid.cast::<u8>(), GetLengthSid(sid) as usize) };
        Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
    }
    fn descriptor(user: &str) -> Result<Local, String> {
        let sddl: Vec<u16> = format!("O:{user}D:P(A;OICI;FA;;;{user})")
            .encode_utf16()
            .chain(Some(0))
            .collect();
        let mut raw = std::ptr::null_mut();
        if unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                sddl.as_ptr(),
                1,
                &mut raw,
                std::ptr::null_mut(),
            )
        } == 0
        {
            return Err("cannot construct actual-user Portable DACL".into());
        }
        Ok(Local(raw))
    }
    pub(super) fn create_dir(path: &Path, user: &str) -> Result<(), String> {
        let descriptor = descriptor(user)?;
        let attributes = SECURITY_ATTRIBUTES {
            nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: descriptor.0,
            bInheritHandle: 0,
        };
        if unsafe { CreateDirectoryW(wide(path).as_ptr(), &attributes) } == 0 {
            return Err(problem(path, std::io::Error::last_os_error()));
        }
        Ok(())
    }
    pub(super) fn open(
        path: &Path,
        contents: bool,
        write: bool,
        delete: bool,
    ) -> std::io::Result<File> {
        let rights = READ_CONTROL
            | FILE_READ_ATTRIBUTES
            | if contents { GENERIC_READ } else { 0 }
            | if write { GENERIC_WRITE } else { 0 }
            | if delete { DELETE } else { 0 };
        let handle = unsafe {
            CreateFileW(
                wide(path).as_ptr(),
                rights,
                FILE_SHARE_READ | FILE_SHARE_WRITE,
                std::ptr::null(),
                OPEN_EXISTING,
                FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT,
                std::ptr::null_mut(),
            )
        };
        if handle == INVALID_HANDLE_VALUE {
            return Err(std::io::Error::last_os_error());
        }
        Ok(unsafe { File::from_raw_handle(handle) })
    }
    pub(super) fn create_file(path: &Path, user: &str) -> std::io::Result<File> {
        let descriptor = descriptor(user).map_err(std::io::Error::other)?;
        let attributes = SECURITY_ATTRIBUTES {
            nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: descriptor.0,
            bInheritHandle: 0,
        };
        let handle = unsafe {
            CreateFileW(
                wide(path).as_ptr(),
                GENERIC_READ | GENERIC_WRITE | READ_CONTROL,
                FILE_SHARE_READ | FILE_SHARE_WRITE,
                &attributes,
                CREATE_NEW,
                FILE_FLAG_OPEN_REPARSE_POINT,
                std::ptr::null_mut(),
            )
        };
        if handle == INVALID_HANDLE_VALUE {
            return Err(std::io::Error::last_os_error());
        }
        Ok(unsafe { File::from_raw_handle(handle) })
    }
    pub(super) fn validate(
        file: &File,
        path: &Path,
        user: &str,
        private: bool,
        directory: bool,
    ) -> Result<(), String> {
        let handle = file.as_raw_handle();
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        let mut tag = FILE_ATTRIBUTE_TAG_INFO::default();
        if unsafe { GetFileType(handle) } != FILE_TYPE_DISK
            || unsafe { GetFileInformationByHandle(handle, &mut info) } == 0
            || unsafe {
                GetFileInformationByHandleEx(
                    handle,
                    FileAttributeTagInfo,
                    (&mut tag as *mut FILE_ATTRIBUTE_TAG_INFO).cast(),
                    std::mem::size_of_val(&tag) as u32,
                )
            } == 0
        {
            return Err(problem(path, "cannot query file type/identity"));
        }
        if tag.FileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0
            || tag.ReparseTag != 0
            || (tag.FileAttributes & FILE_ATTRIBUTE_DIRECTORY != 0) != directory
            || (!directory && info.nNumberOfLinks != 1)
        {
            return Err(problem(
                path,
                "reparse point, hardlink or unsupported object type",
            ));
        }
        let mut owner = std::ptr::null_mut();
        let mut acl = std::ptr::null_mut();
        let mut descriptor = std::ptr::null_mut();
        let error = unsafe {
            GetSecurityInfo(
                handle,
                SE_FILE_OBJECT,
                OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
                &mut owner,
                std::ptr::null_mut(),
                &mut acl,
                std::ptr::null_mut(),
                &mut descriptor,
            )
        };
        let _memory = Local(descriptor);
        if error != 0 || acl.is_null() {
            return Err(problem(path, "missing/query-failed DACL"));
        }
        let owner = sid_string(owner)?;
        if (private && owner != user) || (!private && !trusted(&owner, user)) {
            return Err(problem(path, "untrusted actual object owner"));
        }
        // Conservative grammar: ordinary allow ACEs only. No effective-rights
        // solver, deny/object/callback ACE assumptions, or OW ownership claim.
        let count = unsafe { (*acl).AceCount };
        for index in 0..count {
            let mut raw = std::ptr::null_mut();
            if unsafe { GetAce(acl, index as u32, &mut raw) } == 0 || raw.is_null() {
                return Err(problem(path, "cannot read DACL ACE"));
            }
            let header = unsafe { &*raw.cast::<ACE_HEADER>() };
            if header.AceType != 0 || header.AceSize < 16 || header.AceFlags & !0x1f != 0 {
                return Err(problem(path, "unsupported DACL ACE shape"));
            }
            let ace = unsafe { &*raw.cast::<ACCESS_ALLOWED_ACE>() };
            let sid: PSID = (&ace.SidStart as *const u32).cast_mut().cast();
            let subauthorities = unsafe { *sid.cast::<u8>().add(1) } as u32;
            if 8 + subauthorities * 4 > header.AceSize as u32 - 8
                || unsafe { IsValidSid(sid) } == 0
                || unsafe { GetLengthSid(sid) } > header.AceSize as u32 - 8
            {
                return Err(problem(path, "malformed DACL SID"));
            }
            let principal = sid_string(sid)?;
            if !private && u32::from(header.AceFlags) & INHERIT_ONLY_ACE != 0 {
                continue;
            }
            if !trusted(&principal, user) {
                // Ancestors permit read/traverse and the narrow directory
                // creation exception below, never replacement/security writes.
                const SAFE_READ: u32 = 0x0012_00a9 | 0x8000_0000 | 0x2000_0000;
                // Creating a distinct child directory is not replacement of
                // an existing pinned component. Never allow its append-data
                // alias on files or any untrusted right on private objects.
                let allowed = SAFE_READ
                    | if !private && directory {
                        FILE_ADD_SUBDIRECTORY
                    } else {
                        0
                    };
                if (private && ace.Mask != 0) || ace.Mask & !allowed != 0 {
                    #[cfg(test)]
                    super::prerequisite_diagnostics::windows_rejected_ace(
                        path,
                        ace.Mask,
                        header.AceFlags,
                        directory,
                    );
                    return Err(problem(path, "untrusted ACL read or replacement rights"));
                }
            }
        }
        Ok(())
    }
    pub(super) fn validate_volume(file: &File, path: &Path) -> Result<(), String> {
        let mut flags = 0;
        let mut filesystem = [0_u16; 32];
        if unsafe {
            GetVolumeInformationByHandleW(
                file.as_raw_handle(),
                std::ptr::null_mut(),
                0,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                &mut flags,
                filesystem.as_mut_ptr(),
                filesystem.len() as u32,
            )
        } == 0
        {
            return Err(problem(path, "cannot query persistent ACL support"));
        }
        let filesystem = String::from_utf16_lossy(
            &filesystem[..filesystem
                .iter()
                .position(|v| *v == 0)
                .unwrap_or(filesystem.len())],
        );
        let volume: PathBuf = path.components().take(2).collect();
        let kind = unsafe { GetDriveTypeW(wide(&volume).as_ptr()) };
        if flags & 8 == 0 || filesystem != "NTFS" || !matches!(kind, 2 | 3) {
            return Err(problem(
                path,
                "only local persistent-ACL NTFS Portable storage is supported",
            ));
        }
        Ok(())
    }
    pub(super) fn identity(file: &File) -> Result<String, String> {
        let mut info = FILE_ID_INFO::default();
        if unsafe {
            GetFileInformationByHandleEx(
                file.as_raw_handle(),
                FileIdInfo,
                (&mut info as *mut FILE_ID_INFO).cast(),
                std::mem::size_of_val(&info) as u32,
            )
        } == 0
        {
            return Err("cannot query stable PortableRootId".into());
        }
        let id: String = info
            .FileId
            .Identifier
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect();
        Ok(format!("{:016x}-{id}", info.VolumeSerialNumber))
    }
    pub(super) fn canonical(file: &File, _: &Path) -> Result<PathBuf, String> {
        use std::os::windows::ffi::OsStringExt;
        let mut text = vec![0_u16; 32768];
        let size = unsafe {
            GetFinalPathNameByHandleW(
                file.as_raw_handle(),
                text.as_mut_ptr(),
                text.len() as u32,
                0,
            )
        } as usize;
        if size == 0 || size >= text.len() {
            return Err("cannot obtain handle-derived Portable operational path".into());
        }
        Ok(PathBuf::from(std::ffi::OsString::from_wide(&text[..size])))
    }
    pub(super) fn lock(file: &File) -> Result<(), String> {
        let mut overlapped: windows_sys::Win32::System::IO::OVERLAPPED =
            unsafe { std::mem::zeroed() };
        if unsafe {
            LockFileEx(
                file.as_raw_handle(),
                LOCKFILE_EXCLUSIVE_LOCK | LOCKFILE_FAIL_IMMEDIATELY,
                0,
                1,
                0,
                &mut overlapped,
            )
        } == 0
        {
            return Err("Portable desktop lock is occupied or unavailable".into());
        }
        Ok(())
    }
    pub(super) fn delete(file: File, path: &Path) -> Result<(), String> {
        let info = FILE_DISPOSITION_INFO { DeleteFile: true };
        if unsafe {
            SetFileInformationByHandle(
                file.as_raw_handle(),
                FileDispositionInfo,
                (&info as *const FILE_DISPOSITION_INFO).cast(),
                std::mem::size_of_val(&info) as u32,
            )
        } == 0
        {
            return Err(problem(path, std::io::Error::last_os_error()));
        }
        Ok(())
    }
}

#[cfg(unix)]
mod platform {
    use super::*;
    use std::os::fd::AsRawFd;
    use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt};
    pub(super) fn current_user() -> Result<String, String> {
        Ok(format!("unix-{}", unsafe { libc::getuid() }))
    }
    pub(super) fn open(path: &Path, contents: bool, write: bool, _: bool) -> std::io::Result<File> {
        let mut options = std::fs::OpenOptions::new();
        options
            .read(true)
            .write(write)
            .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC | libc::O_NONBLOCK);
        let _ = contents;
        options.open(path)
    }
    pub(super) fn create_dir(path: &Path, _: &str) -> Result<(), String> {
        std::fs::DirBuilder::new()
            .mode(0o700)
            .create(path)
            .map_err(|e| problem(path, e))
    }
    pub(super) fn create_file(path: &Path, _: &str) -> std::io::Result<File> {
        std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create_new(true)
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC)
            .open(path)
    }
    #[cfg(target_os = "linux")]
    fn reject_stored_posix_acls(file: &File, path: &Path, directory: bool) -> Result<(), String> {
        let names: &[(&[u8], &str)] = if directory {
            &[
                (b"system.posix_acl_access\0", "access"),
                (b"system.posix_acl_default\0", "default"),
            ]
        } else {
            &[(b"system.posix_acl_access\0", "access")]
        };
        for (name, kind) in names {
            // A size-only query on this validated open object is sufficient:
            // every stored ACL is unsupported, including a zero-length value.
            let size = unsafe {
                libc::fgetxattr(
                    file.as_raw_fd(),
                    name.as_ptr().cast(),
                    std::ptr::null_mut(),
                    0,
                )
            };
            let error = std::io::Error::last_os_error();
            #[cfg(test)]
            super::prerequisite_diagnostics::record(
                path,
                serde_json::json!({
                    "platform":"linux", "aclKind":kind, "size":size,
                    "errno":if size == -1 { error.raw_os_error() } else { None }
                }),
            );
            if size >= 0 {
                return Err(problem(
                    path,
                    format!("unsupported stored {kind} POSIX ACL"),
                ));
            }
            if size != -1 || error.raw_os_error() != Some(libc::ENODATA) {
                // EINTR, EOPNOTSUPP, permission errors and all other failures
                // are not evidence of absence. No retry or pathname fallback.
                return Err(problem(
                    path,
                    format!("cannot establish absence of {kind} POSIX ACL: {error}"),
                ));
            }
        }
        Ok(())
    }

    pub(super) fn validate(
        file: &File,
        path: &Path,
        _: &str,
        private: bool,
        directory: bool,
    ) -> Result<(), String> {
        let metadata = file.metadata().map_err(|e| problem(path, e))?;
        let uid = unsafe { libc::getuid() };
        if metadata.is_dir() != directory
            || (!directory && (!metadata.is_file() || metadata.nlink() != 1))
            || (private && (metadata.uid() != uid || metadata.mode() & 0o077 != 0))
            || (!private
                && ((metadata.uid() != uid && metadata.uid() != 0) || metadata.mode() & 0o022 != 0))
        {
            return Err(problem(path, "unsafe owner/mode/link/type"));
        }
        #[cfg(target_os = "linux")]
        reject_stored_posix_acls(file, path, directory)?;
        Ok(())
    }
    pub(super) fn validate_volume(file: &File, path: &Path) -> Result<(), String> {
        #[cfg(target_os = "linux")]
        {
            let mut info: libc::statfs = unsafe { std::mem::zeroed() };
            if unsafe { libc::fstatfs(file.as_raw_fd(), &mut info) } != 0
                || !matches!(info.f_type as u64, 0xef53 | 0x58465342 | 0x9123683e)
            {
                return Err(problem(
                    path,
                    "Portable Linux requires local ext/XFS/Btrfs storage",
                ));
            }
            Ok(())
        }
        #[cfg(not(target_os = "linux"))]
        {
            let _ = file;
            Err(problem(path, "Portable ACL trust on this Unix platform is not verified or supported by the current narrow storage policy"))
        }
    }
    pub(super) fn identity(file: &File) -> Result<String, String> {
        let m = file.metadata().map_err(|e| e.to_string())?;
        Ok(format!("{:016x}-{:032x}", m.dev(), m.ino()))
    }
    pub(super) fn canonical(_: &File, path: &Path) -> Result<PathBuf, String> {
        Ok(path.to_path_buf())
    }
    pub(super) fn lock(file: &File) -> Result<(), String> {
        if unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } != 0 {
            return Err("Portable desktop/API lock is occupied or unavailable".into());
        }
        Ok(())
    }
    pub(super) fn delete(_: File, path: &Path) -> Result<(), String> {
        std::fs::remove_file(path).map_err(|e| problem(path, e))
    }
}

#[cfg(all(test, target_os = "linux"))]
#[path = "portable_linux_acl_tests.rs"]
mod linux_acl_tests;
#[cfg(test)]
#[path = "portable_prerequisite_diagnostics.rs"]
mod prerequisite_diagnostics;
#[cfg(test)]
#[path = "trusted_portable_root_tests.rs"]
mod tests;
#[cfg(all(test, windows))]
#[path = "portable_windows_acceptance.rs"]
mod windows_acceptance;
#[cfg(all(test, windows))]
#[allow(dead_code)] // Dormant supervisor slice; no native proof entry is wired yet.
#[path = "portable_capability_coordinator.rs"]
mod capability_coordinator;

impl TrustedPortableRoot {
    pub(super) fn lease_user(&self) -> Result<String, String> {
        #[cfg(windows)]
        {
            platform::sid_hex(&self.user)
        }
        #[cfg(unix)]
        {
            Ok(self.user.clone())
        }
    }
}
