//! Owns API process construction, readiness, failed-start cleanup and shutdown.
use std::fs::{create_dir_all, remove_file, OpenOptions};
use std::io::{BufReader, Read, Write};
#[cfg(test)]
use std::io::BufRead;
use std::net::TcpStream;
#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc;
use std::sync::Mutex;
use std::thread::sleep;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};

use super::{
    api_runtime_dir, api_sidecar_entry_path, ensure_runtime_files,
    is_api_sidecar_command_line, license_failure_env_map, load_runtime_secrets,
    resolve_api_runtime_dir, resolve_attachments_root, resolve_private_runtime_dir,
    resolve_tuari_dir, strip_windows_extended_path_prefix, to_sqlite_url,
    API_HOST, API_PORT, ALLOWED_ORIGINS,
};
const API_STARTUP_TIMEOUT: Duration = Duration::from_secs(15);
const API_STARTUP_POLL_INTERVAL: Duration = Duration::from_millis(250);
#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

pub(super) struct PortableChildJob {
    #[cfg(target_os = "windows")]
    handle: std::os::windows::io::OwnedHandle,
}

impl PortableChildJob {
    fn new() -> Result<Self, String> {
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle, RawHandle};
            use windows_sys::Win32::System::JobObjects::{
                CreateJobObjectW, SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
                JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, JobObjectExtendedLimitInformation,
            };
            let handle = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
            if handle.is_null() {
                return Err(format!("Failed to create Portable API job: {}", std::io::Error::last_os_error()));
            }
            let handle = unsafe { OwnedHandle::from_raw_handle(handle as RawHandle) };
            let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let configured = unsafe {
                SetInformationJobObject(
                    handle.as_raw_handle() as _,
                    JobObjectExtendedLimitInformation,
                    (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                    std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                )
            };
            if configured == 0 {
                return Err(format!("Failed to configure Portable API job lifetime: {}", std::io::Error::last_os_error()));
            }
            return Ok(Self { handle });
        }
        #[cfg(not(target_os = "windows"))]
        Ok(Self {})
    }

    fn assign(&self, child: &Child) -> Result<(), String> {
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::io::AsRawHandle;
            use windows_sys::Win32::System::JobObjects::AssignProcessToJobObject;
            if unsafe { AssignProcessToJobObject(self.handle.as_raw_handle() as _, child.as_raw_handle() as _) } == 0 {
                return Err(format!("Failed to contain Portable API in its parent-lifetime job: {}", std::io::Error::last_os_error()));
            }
        }
        #[cfg(not(target_os = "windows"))]
        let _ = child;
        Ok(())
    }
}

pub(super) struct PortableStartupGuard {
    child: Option<Child>,
    job: Option<PortableChildJob>,
    lock: Option<std::fs::File>,
}

impl PortableStartupGuard {
    pub(super) fn new(child: Child, lock: Option<std::fs::File>) -> Self {
        Self::with_job(child, lock, None)
    }

    pub(super) fn with_job(
        child: Child,
        lock: Option<std::fs::File>,
        job: Option<PortableChildJob>,
    ) -> Self {
        Self {
            child: Some(child),
            job,
            lock,
        }
    }

    fn contain_child(&mut self, job: PortableChildJob) -> Result<(), String> {
        job.assign(self.child.as_ref().expect("startup guard owns its child"))?;
        self.job = Some(job);
        Ok(())
    }

    pub(super) fn abort(&mut self) {
        if let Some(child) = self.child.as_mut() {
            stop_child_process(child);
        }
    }

    fn child_mut(&mut self) -> &mut Child {
        self.child.as_mut().expect("startup guard owns its child")
    }

    fn release_child(mut self) -> (Child, Option<PortableChildJob>) {
        (
            self.child.take().expect("startup guard owns its child"),
            self.job.take(),
        )
    }

    #[cfg(test)]
    pub(super) fn child_is_reaped(&mut self) -> bool {
        self.child
            .as_mut()
            .and_then(|child| child.try_wait().ok().flatten())
            .is_some()
    }

    fn into_parts(mut self) -> (Option<Child>, Option<PortableChildJob>, Option<std::fs::File>) {
        (self.child.take(), self.job.take(), self.lock.take())
    }
}

impl Drop for PortableStartupGuard {
    fn drop(&mut self) {
        self.abort();
        self.job.take();
        self.lock.take();
    }
}

#[derive(Default)]
pub(super) struct ApiRuntime {
    child: Mutex<Option<Child>>,
    _portable_job: Option<PortableChildJob>,
    _portable_lock: Option<std::fs::File>,
}

impl ApiRuntime {
    pub(super) fn with_portable_guard(guard: Option<PortableStartupGuard>) -> Self {
        let (child, job, lock) = guard.map_or((None, None, None), PortableStartupGuard::into_parts);
        Self {
            child: Mutex::new(child),
            _portable_job: job,
            _portable_lock: lock,
        }
    }

    pub(super) fn start(&self, app: &AppHandle) -> Result<(), String> {
        let mut guard = self.child.lock().map_err(|error| error.to_string())?;
        if guard.is_none() {
            *guard = Some(spawn_api_process(app)?);
        }
        Ok(())
    }

    pub(super) fn require_portable_child_alive(&self) -> Result<(), String> {
        let mut child = self.child.lock().map_err(|e| e.to_string())?;
        portable_child_alive(child.as_mut().ok_or("Owned Portable child is missing")?)
    }

    pub(super) fn stop(&self) {
        if let Ok(mut guard) = self.child.lock() {
            if let Some(mut child) = guard.take() {
                if self._portable_lock.is_some() {
                    stop_normal_portable_child(&mut child);
                } else {
                    stop_child_process(&mut child);
                }
            }
        }
    }
}

impl Drop for ApiRuntime {
    fn drop(&mut self) {
        let child = self
            .child
            .get_mut()
            .unwrap_or_else(|error| error.into_inner());
        if let Some(mut child) = child.take() {
            if self._portable_lock.is_some() {
                stop_normal_portable_child(&mut child);
            } else {
                stop_child_process(&mut child);
            }
        }
    }
}

/// Stops stale API sidecar children left over from a previous run (e.g.
/// after a crash) before a fresh child is spawned.
///
/// Matching is by process identity — command lines that look like OUR child
/// (`node <install>/bin/api-runtime/dist/index.cjs`) — never by port. The
/// previous port-based cleanup could terminate an unrelated process that
/// happened to listen on `API_PORT`.
fn cleanup_stale_api_processes(app: &AppHandle) {
    if cfg!(debug_assertions) {
        return;
    }

    // Never guess: if we cannot determine this installation's runtime path we
    // leave every process alone rather than risk killing a foreign sidecar.
    let install_runtime_dir = match resolve_api_runtime_dir(app) {
        Ok(dir) => dir,
        Err(_) => return,
    };

    #[cfg(target_os = "windows")]
    {
        // Enumerate candidate node.exe processes (read-only), then let the
        // unit-tested identity predicate decide which PIDs are ours before
        // killing. The kill list is never derived from the listening port.
        let output = Command::new("powershell")
            .args([
                "-NoProfile",
                "-Command",
                "Get-CimInstance Win32_Process -Filter \"Name = 'node.exe'\" -ErrorAction SilentlyContinue | ForEach-Object { \"$($_.ProcessId)|$($_.CommandLine)\" }",
            ])
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW)
            .output();

        if let Ok(output) = output {
            let stdout = String::from_utf8_lossy(&output.stdout);
            for line in stdout.lines() {
                let Some((pid, command_line)) = line.split_once('|') else {
                    continue;
                };
                if is_api_sidecar_command_line(command_line, &install_runtime_dir) {
                    let _ = Command::new("taskkill")
                        .args(["/PID", pid, "/T", "/F"])
                        .stdout(Stdio::null())
                        .stderr(Stdio::null())
                        .creation_flags(CREATE_NO_WINDOW)
                        .status();
                }
            }
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        // pgrep -a prints "<pid> <full command line>" for node processes;
        // only the ones the identity predicate recognizes as our sidecar
        // child are stopped.
        let output = Command::new("pgrep")
            .args(["-a", "node"])
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .output();

        if let Ok(output) = output {
            let stdout = String::from_utf8_lossy(&output.stdout);
            for line in stdout.lines() {
                let Some((pid, command_line)) = line.split_once(' ') else {
                    continue;
                };
                if is_api_sidecar_command_line(command_line, &install_runtime_dir) {
                    let _ = Command::new("kill")
                        .args(["-9", pid])
                        .stdout(Stdio::null())
                        .stderr(Stdio::null())
                        .status();
                }
            }
        }
    }
}

fn workspace_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..")
        .join("..")
}

fn is_api_ready(port: u16) -> bool {
    let mut stream = match TcpStream::connect((API_HOST, port)) {
        Ok(stream) => stream,
        Err(_) => return false,
    };

    let _ = stream.set_read_timeout(Some(Duration::from_secs(1)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(1)));

    let request = format!(
        "GET /health HTTP/1.1\r\nHost: {API_HOST}:{port}\r\nConnection: close\r\n\r\n"
    );

    if stream.write_all(request.as_bytes()).is_err() {
        return false;
    }

    let mut response = String::new();
    if stream.read_to_string(&mut response).is_err() {
        return false;
    }

    response.starts_with("HTTP/1.1 200") || response.contains(r#"{"status":"ok"}"#)
}

fn ensure_ready(
    child: &mut Child,
    wait: impl FnOnce(&mut Child) -> Result<(), String>,
) -> Result<(), String> {
    if let Err(error) = wait(child) {
        stop_child_process(child);
        return Err(error);
    }
    Ok(())
}

/// Normal Portable exit first requests the API's HTTP/worker/DB drain via EOF.
/// The caller still owns its desktop lock, cleanup job and root capability.
/// Startup abort retains the separate immediate force-cleanup path below.
fn stop_normal_portable_child(child: &mut Child) -> bool {
    stop_normal_portable_child_with_timeout(child, Duration::from_millis(3500))
}

fn stop_normal_portable_child_with_timeout(child: &mut Child, grace: Duration) -> bool {
    drop(child.stdin.take());
    let graceful_deadline = Instant::now() + grace;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return status.success(),
            Err(_) => break,
            Ok(None) if Instant::now() < graceful_deadline => sleep(Duration::from_millis(10)),
            Ok(None) => break,
        }
    }
    // Kill only the process handle owned by this Child, never a guessed PID.
    // Its in-process workers terminate with it; the retained job contains its
    // Windows subprocesses. Neither pipe nor desktop lock is released early.
    let _ = child.kill();
    let reap_deadline = Instant::now() + Duration::from_millis(500);
    while Instant::now() < reap_deadline {
        match child.try_wait() {
            Ok(Some(_)) | Err(_) => return false,
            Ok(None) => sleep(Duration::from_millis(10)),
        }
    }
    // No unbounded wait after an OS termination failure. The runtime still
    // owns the Job Object until its fields drop; the API lease fails closed.
    false
}

fn stop_child_process(child: &mut Child) {
    if child.try_wait().ok().flatten().is_some() {
        return;
    }
    #[cfg(target_os = "windows")]
    {
        let _ = Command::new("taskkill")
            .args(["/PID", &child.id().to_string(), "/T", "/F"])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW)
            .status();
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = child.kill();
    }
    let _ = child.wait();
}

fn wait_for_api_ready(child: &mut Child, server_log_path: &Path, port: u16) -> Result<(), String> {
    wait_for_api_ready_with(child, server_log_path, API_STARTUP_TIMEOUT, || is_api_ready(port))
}

fn wait_for_api_ready_with(
    child: &mut Child,
    server_log_path: &Path,
    timeout: Duration,
    mut ready: impl FnMut() -> bool,
) -> Result<(), String> {
    let deadline = Instant::now() + timeout;

    loop {
        let healthy = ready();

        match child.try_wait() {
            Ok(Some(status)) => {
                return Err(format!(
                    "The local API stopped before startup completed ({status}). Check day-folder JSONL logs in {}.",
                    server_log_path.display()
                ));
            }
            Ok(None) => {}
            Err(error) => {
                return Err(format!(
                    "Failed while waiting for the local API to start: {error}"
                ));
            }
        }

        if healthy {
            return Ok(());
        }

        if Instant::now() >= deadline {
            return Err(format!(
                "Timed out while starting the local API. Check day-folder JSONL logs in {}.",
                server_log_path.display()
            ));
        }

        sleep(API_STARTUP_POLL_INTERVAL);
    }
}

pub(super) fn prepare_api_temp_directory(runtime_dir: &Path) -> Result<PathBuf, String> {
    let temp_dir = runtime_dir.join("temp");
    let failure =
        |error: std::io::Error| format!("Failed to prepare API temporary directory: {error}");
    create_dir_all(&temp_dir).map_err(failure)?;
    let metadata = std::fs::symlink_metadata(&temp_dir).map_err(failure)?;
    if !metadata.is_dir() || metadata.file_type().is_symlink() {
        return Err("API temporary directory must be a real directory".to_string());
    }
    let temp_dir = std::fs::canonicalize(temp_dir).map_err(failure)?;
    static PROBE_ID: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let id = PROBE_ID.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|_| "API temporary directory probe clock is before Unix epoch".to_string())?
        .as_nanos();
    let probe = temp_dir.join(format!(".write-probe-{}-{stamp}-{id}", std::process::id()));
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&probe)
        .map_err(failure)?;
    let result = std::io::Write::write_all(&mut file, b"tuari-temp-probe");
    drop(file);
    let cleanup = remove_file(&probe);
    result.and(cleanup).map_err(failure)?;
    Ok(temp_dir)
}

pub(super) fn configure_api_child_environment(command: &mut Command, development: bool, temp_dir: &Path) {
    command.env_clear();
    for key in ["TEMP", "TMP", "SQLITE_TMPDIR"] {
        command.env(key, temp_dir);
    }

    // Bundled Node needs SystemRoot on Windows. Keep that existing exception to
    // the cleared environment in both development and release.
    #[cfg(target_os = "windows")]
    if let Some(system_root) = std::env::var_os("SystemRoot") {
        command.env("SystemRoot", system_root);
    }

    // Development tools such as pnpm.cmd invoke `node` through PATH. Release
    // launches bundled Node by absolute path and does not inherit PATH.
    if development {
        if let Some(path) = std::env::var_os("PATH") {
            command.env("PATH", path);
        }
    }
}

fn initialize_license_for_api(
    root: &Path,
) -> Result<crate::license::LicenseManager, crate::error::RustCoreError> {
    let result = crate::license::LicenseManager::initialize(root);
    if result.is_ok() {
        crate::event_sink::emit("info", "license validation complete", None);
    } else {
        crate::event_sink::emit("error", "license validation failed", None);
    }
    result
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct PortableAnnouncement {
    version: u8,
    #[serde(rename = "type")]
    kind: String,
    token: String,
    #[serde(rename = "rootId")]
    root_id: String,
    port: Option<u16>,
}

fn portable_announcement(line: &str, token: &str, root_id: &str) -> Result<Option<PortableAnnouncement>, String> {
    let Some(json) = line.strip_prefix("TUARI_PORTABLE/1 ") else { return Ok(None); };
    let frame: PortableAnnouncement = serde_json::from_str(json).map_err(|_| "Malformed Portable announcement")?;
    if frame.version != 1 || frame.token != token || frame.root_id != root_id ||
        !matches!(frame.kind.as_str(), "LEASED" | "BOUND") ||
        (frame.kind == "LEASED" && frame.port.is_some()) ||
        (frame.kind == "BOUND" && !frame.port.is_some_and(|port| port != 0)) {
        return Err("Portable announcement version/token/root/type/port mismatch".into());
    }
    Ok(Some(frame))
}

fn portable_frame(kind: &str, token: &str, root_id: &str, env: Option<&std::collections::HashMap<String, String>>) -> Result<Vec<u8>, String> {
    let mut value = serde_json::json!({ "version": 1, "type": kind, "token": token, "rootId": root_id });
    if let Some(env) = env { value["env"] = serde_json::to_value(env).map_err(|e| e.to_string())?; }
    let mut bytes = serde_json::to_vec(&value).map_err(|e| e.to_string())?;
    bytes.push(b'\n');
    if bytes.len() > 30 * 1024 { return Err("Portable provisioning exceeds the 30KiB frame budget".into()); }
    Ok(bytes)
}

fn portable_child_alive(child: &mut Child) -> Result<(), String> {
    match child.try_wait().map_err(|e| e.to_string())? {
        None => Ok(()),
        Some(status) => Err(format!("Owned Portable API exited during provisioning: {status}")),
    }
}

#[cfg(unix)]
fn configure_portable_lock_inheritance(command: &mut Command, lock: &std::fs::File) -> Result<std::fs::File, String> {
    use std::os::fd::{AsRawFd, FromRawFd};
    use std::os::unix::process::CommandExt;
    let source = lock.as_raw_fd();
    let reserved = unsafe { libc::fcntl(source, libc::F_DUPFD_CLOEXEC, 200) };
    if reserved < 0 { return Err(format!("Cannot reserve child Portable flock fd: {}", std::io::Error::last_os_error())); }
    let slot = unsafe { std::fs::File::from_raw_fd(reserved) };
    command.env("TUARI_PORTABLE_LOCK_FD", reserved.to_string());
    unsafe {
        command.pre_exec(move || {
            if libc::dup2(source, reserved) < 0 || libc::fcntl(reserved, libc::F_SETFD, 0) < 0 {
                return Err(std::io::Error::last_os_error());
            }
            Ok(())
        });
    }
    Ok(slot)
}

pub(super) fn spawn_portable_api_process(
    executable_dir: &Path,
    root: &std::sync::Arc<super::trusted_portable_root::TrustedPortableRoot>,
    desktop_lock: &std::fs::File,
) -> Result<(Child, Option<PortableChildJob>, u16), String> {
    let runtime_dir = api_runtime_dir(executable_dir);
    let node_path = executable_dir.join("bin").join(if cfg!(windows) { "node.exe" } else { "node" });
    let mut command = Command::new(node_path);
    command.arg(strip_windows_extended_path_prefix(&api_sidecar_entry_path(&runtime_dir).to_string_lossy()));
    command.current_dir(&runtime_dir).env_clear();
    #[cfg(windows)]
    {
        command.creation_flags(CREATE_NO_WINDOW);
        if let Some(value) = std::env::var_os("SystemRoot") { command.env("SystemRoot", value); }
    }
    let token = super::generate_secret(16);
    let root_id = root.id().to_string();
    command.env("TUARI_PORTABLE_RUNTIME", "1")
        .env("TUARI_PORTABLE_STARTUP_TOKEN", &token)
        .env("TUARI_PORTABLE_ROOT_ID", &root_id)
        .env("TUARI_PORTABLE_USER", root.lease_user()?)
        .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());

    // Reserve a CLOEXEC duplicate in the parent. Only the owned API exec gets
    // its CLOEXEC cleared, inside pre_exec. Unrelated spawns cannot retain it.
    #[cfg(unix)]
    let inherited_slot = configure_portable_lock_inheritance(&mut command, desktop_lock)?;
    #[cfg(windows)]
    let _ = desktop_lock;
    let job = PortableChildJob::new()?;
    let child = command.spawn().map_err(|e| format!("Cannot spawn sterile Portable API: {e}"))?;
    #[cfg(unix)]
    drop(inherited_slot);
    let mut startup = PortableStartupGuard::new(child, None);
    startup.contain_child(job)?;
    let stdout = startup.child_mut().stdout.take().ok_or("Portable stdout was not piped")?;
    let (sender, receiver) = mpsc::sync_channel(4);
    let announced_token = token.clone();
    let announced_root = root_id.clone();
    std::thread::spawn(move || {
        let mut reader = BufReader::new(stdout);
        let mut total = 0usize;
        let mut bound = false;
        loop {
            let mut bytes = Vec::new();
            let read = std::io::BufRead::read_until(&mut std::io::Read::take(&mut reader, 8193), b'\n', &mut bytes);
            match read {
                Ok(0) | Err(_) => { let _ = sender.send(Err("Portable stdout closed before startup completed".to_string())); break; }
                Ok(_) => {}
            }
            if bound { continue; }
            total += bytes.len();
            if bytes.len() > 8192 || total > 65536 {
                let _ = sender.send(Err("Portable stdout exceeded startup byte budget".to_string())); break;
            }
            let line = match std::str::from_utf8(&bytes) {
                Ok(value) => value.trim_end_matches(['\r', '\n']),
                Err(_) => { let _ = sender.send(Err("Portable stdout is not UTF-8".to_string())); break; }
            };
            match portable_announcement(line, &announced_token, &announced_root) {
                Ok(Some(frame)) => { bound = frame.kind == "BOUND"; if sender.send(Ok(frame)).is_err() { break; } }
                Ok(None) => {}
                Err(error) => { let _ = sender.send(Err(error)); break; }
            }
        }
    });
    if let Some(mut stderr) = startup.child_mut().stderr.take() {
        std::thread::spawn(move || {
            let mut buffer = [0u8; 8192];
            while let Ok(size) = stderr.read(&mut buffer) {
                if size == 0 { break; }
                // No local log state is opened before LEASED.
                eprintln!("Portable API: {}", String::from_utf8_lossy(&buffer[..size]));
            }
        });
    }
    startup.child_mut().stdin.as_mut().ok_or("Portable stdin missing")?
        .write_all(&portable_frame("GATE", &token, &root_id, None)?).map_err(|e| e.to_string())?;
    let leased = receiver.recv_timeout(API_STARTUP_TIMEOUT).map_err(|_| "Portable LEASED deadline/EOF")??;
    if leased.kind != "LEASED" { return Err("Portable child did not acquire its own lease first".into()); }
    portable_child_alive(startup.child_mut())?;

    // All application state preparation is after exact owned-child LEASED.
    root.prepare_state()?;
    portable_child_alive(startup.child_mut())?;
    super::PORTABLE_ROOT.set(std::sync::Arc::clone(root)).map_err(|_| "Portable root already installed")?;
    let data_dir = root.path();
    let license = initialize_license_for_api(data_dir);
    portable_child_alive(startup.child_mut())?;
    let encrypted = license.as_ref().map_or(true, |manager| manager.has_feature("encrypted_db"));
    let secrets = super::load_portable_runtime_secrets(root, encrypted)?;
    portable_child_alive(startup.child_mut())?;
    let database_path = data_dir.join("projects/default/tuari.sqlite");
    if !database_path.exists() && ["auth.sqlite", "app.sqlite"].iter().any(|name| data_dir.join("projects/default").join(name).exists()) {
        return Err("Portable legacy database requires an explicit supported migration; no files were moved".into());
    }
    let text_path = |path: &Path| strip_windows_extended_path_prefix(&path.to_string_lossy());
    let temp = data_dir.join("runtime/temp");
    let mut env = std::collections::HashMap::from([
        ("API_HOST".into(), API_HOST.into()), ("API_PORT".into(), "0".into()),
        ("ALLOWED_ORIGINS".into(), ALLOWED_ORIGINS.into()),
        ("BETTER_AUTH_URL".into(), format!("http://{API_HOST}")),
        ("BETTER_AUTH_SECRET".into(), secrets.better_auth_secret),
        ("APP_DB_KEY".into(), if encrypted { secrets.app_db_key.clone() } else { String::new() }),
        ("AUTH_DB_PATH".into(), text_path(&database_path)), ("APP_DB_PATH".into(), text_path(&database_path)),
        ("APP_ATTACHMENTS_ROOT".into(), text_path(&resolve_attachments_root(&database_path))),
        ("APP_BACKUPS_ROOT".into(), text_path(&data_dir.join("backups"))),
        ("DATABASE_URL".into(), to_sqlite_url(&database_path)),
        ("TUARI_LOGS_DIR".into(), text_path(&data_dir.join("logs"))),
        ("TUARI_CONFIG_FILE".into(), text_path(&data_dir.join("config.json"))),
        ("TEMP".into(), text_path(&temp)), ("TMP".into(), text_path(&temp)), ("SQLITE_TMPDIR".into(), text_path(&temp)),
    ]);
    match license {
        Ok(manager) => {
            env.extend(manager.to_env_map());
            if encrypted { env.insert("APP_DB_KEY".into(), secrets.app_db_key); }
        }
        Err(error) => env.extend(license_failure_env_map(&error)),
    }
    portable_child_alive(startup.child_mut())?;
    let config_frame = portable_frame("CONFIG", &token, &root_id, Some(&env))?;
    let start_frame = portable_frame("START", &token, &root_id, None)?;
    let stdin = startup.child_mut().stdin.as_mut().ok_or("Portable stdin missing")?;
    stdin.write_all(&config_frame).and_then(|_| stdin.write_all(&start_frame)).map_err(|e| e.to_string())?;
    let bound = receiver.recv_timeout(API_STARTUP_TIMEOUT).map_err(|_| "Portable BOUND deadline/EOF")??;
    if bound.kind != "BOUND" { return Err("Portable child repeated LEASED instead of BOUND".into()); }
    let port = bound.port.ok_or("Portable BOUND has no port")?;
    portable_child_alive(startup.child_mut())?;
    ensure_ready(startup.child_mut(), |child| wait_for_api_ready(child, &data_dir.join("logs"), port))?;
    let (child, job) = startup.release_child();
    Ok((child, job, port))
}

fn spawn_api_process(app: &AppHandle) -> Result<Child, String> {
    // Check portable key compatibility before ensure_runtime_files can create a
    // database placeholder in an otherwise empty data directory.
    let runtime_secrets = load_runtime_secrets(app)?;
    let (auth_db_path, app_db_path, server_log_path) = ensure_runtime_files(app)?;
    let temp_dir = prepare_api_temp_directory(&resolve_private_runtime_dir(app)?)?;
    let attachments_root = resolve_attachments_root(&app_db_path);
    cleanup_stale_api_processes(app);

    let logs_dir = server_log_path.parent().ok_or("Invalid log directory")?;

    let mut command = if cfg!(debug_assertions) {
        let mut cmd = Command::new(if cfg!(target_os = "windows") {
            "pnpm.cmd"
        } else {
            "pnpm"
        });
        cmd.arg("--filter")
            .arg("@tuari/api")
            .arg("dev")
            .current_dir(workspace_root());
        cmd
    } else {
        let resource_dir = app
            .path()
            .resource_dir()
            .map_err(|error| error.to_string())?;
        let node_binary_name = if cfg!(target_os = "windows") {
            "node.exe"
        } else {
            "node"
        };
        let node_path = resource_dir.join("bin").join(node_binary_name);
        let runtime_dir = api_runtime_dir(&resource_dir);
        let sidecar_path = api_sidecar_entry_path(&runtime_dir);

        let mut cmd = Command::new(node_path);
        cmd.arg(strip_windows_extended_path_prefix(
            &sidecar_path.to_string_lossy(),
        ));
        cmd.current_dir(runtime_dir);
        cmd
    };

    #[cfg(target_os = "windows")]
    command.creation_flags(CREATE_NO_WINDOW);

    configure_api_child_environment(&mut command, cfg!(debug_assertions), &temp_dir);

    command
        .env("API_HOST", API_HOST)
        .env("API_PORT", API_PORT.to_string())
        .env("ALLOWED_ORIGINS", ALLOWED_ORIGINS)
        .env("BETTER_AUTH_SECRET", runtime_secrets.better_auth_secret)
        .env("BETTER_AUTH_URL", format!("http://{API_HOST}:{API_PORT}"))
        .env("AUTH_DB_PATH", auth_db_path.as_os_str())
        .env("APP_DB_PATH", app_db_path.as_os_str())
        .env("APP_ATTACHMENTS_ROOT", attachments_root.as_os_str())
        .env("DATABASE_URL", to_sqlite_url(&app_db_path))
        .env("TUARI_LOGS_DIR", logs_dir)
        .stdout(Stdio::null())
        .stderr(Stdio::piped());

    // Point the API sidecar at the user-editable config.json (may not exist
    // yet — the API treats a missing file as "use env/defaults").
    if let Ok(tuari_dir) = resolve_tuari_dir(app) {
        command.env(
            "TUARI_CONFIG_FILE",
            tuari_dir.join("config.json").as_os_str(),
        );
    }

    // Set structured license env vars for the API sidecar per Licensing Architecture §15.5.
    // #399: on an initialization failure the block is still emitted, with an
    // explicit status (clock -> "suspicious", everything else -> "unknown"), so
    // the API and support can tell WHY licensing failed instead of seeing an
    // omitted variable. The API keeps its own fail-closed default regardless.
    if let Ok(tuari_dir) = resolve_tuari_dir(app) {
        match initialize_license_for_api(&tuari_dir) {
            Ok(manager) => {
                let env_map = manager.to_env_map();
                for (key, value) in &env_map {
                    command.env(key, value);
                }
                // Only expose APP_DB_KEY if the license includes the EncryptedDb feature
                if manager.has_feature("encrypted_db") {
                    command.env("APP_DB_KEY", runtime_secrets.app_db_key);
                }
            }
            Err(error) => {
                for (key, value) in license_failure_env_map(&error) {
                    command.env(key, value);
                }
            }
        }
    }

    let mut child = command
        .spawn()
        .map_err(|error| format!("Failed to launch API process: {error}"))?;

    if let Some(mut stderr) = child.stderr.take() {
        std::thread::spawn(move || {
            let mut buffer = [0_u8; 8192];
            loop {
                match stderr.read(&mut buffer) {
                    Ok(0) | Err(_) => break,
                    Ok(size) => crate::event_sink::emit("error", "API stderr", Some(String::from_utf8_lossy(&buffer[..size]).into_owned())),
                }
            }
        });
    }
    ensure_ready(&mut child, |child| wait_for_api_ready(child, logs_dir, API_PORT))?;
    Ok(child)
}


#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::remove_dir_all;

    #[test]
    fn normal_portable_runtime_stop_observes_http_worker_and_db_cleanup_before_exit() {
        let test_started = Instant::now();
        let initialization_deadline = test_started + Duration::from_secs(4);
        let marker = std::env::temp_dir().join(format!("tuari-normal-stop-{}.json", rand::random::<u64>()));
        let fixture = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../apps/api/tests/fixtures/portable-normal-shutdown-child.mjs");
        assert!(fixture.is_file(), "normal-shutdown fixture is missing: {}", fixture.display());
        let node = std::env::var_os("TUARI_TEST_NODE").unwrap_or_else(|| "node".into());
        let mut child = Command::new(&node).args(["--experimental-strip-types"])
            .arg(&fixture).arg(&marker).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped())
            .spawn().expect("spawn owned production-shutdown fixture");
        let stderr_capture = std::sync::Arc::new(Mutex::new(Vec::<u8>::new()));
        let captured = std::sync::Arc::clone(&stderr_capture);
        let (stderr_done, stderr_drained) = mpsc::channel();
        let mut stderr = child.stderr.take().expect("fixture stderr is piped");
        std::thread::spawn(move || {
            let mut chunk = [0u8; 1024];
            while let Ok(size) = stderr.read(&mut chunk) {
                if size == 0 { break; }
                let mut bytes = captured.lock().unwrap();
                let available = (16 * 1024usize).saturating_sub(bytes.len());
                bytes.extend_from_slice(&chunk[..size.min(available)]);
            }
            let _ = stderr_done.send(());
        });
        let stdout = child.stdout.take().unwrap();
        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines() {
                if matches!(line.as_deref(), Ok("TUARI_NORMAL_SHUTDOWN_READY")) { let _ = tx.send(()); break; }
            }
        });
        // Cold Node/HTTP/worker initialization is not the operation measured
        // below. Keep its hard budget separate from production stop's budget.
        if rx.recv_timeout(initialization_deadline.saturating_duration_since(Instant::now())).is_err() {
            let before = child.try_wait();
            let _ = child.kill();
            let deadline = Instant::now() + Duration::from_millis(500);
            let mut after = child.try_wait();
            while matches!(after, Ok(None)) && Instant::now() < deadline {
                sleep(Duration::from_millis(10));
                after = child.try_wait();
            }
            let _ = stderr_drained.recv_timeout(Duration::from_millis(100));
            let stderr = String::from_utf8_lossy(&stderr_capture.lock().unwrap()).into_owned();
            panic!("normal-shutdown fixture did not acknowledge real HTTP/worker startup; node={node:?}; fixture={}; native_before={before:?}; native_after={after:?}; stderr={stderr}", fixture.display());
        }
        let lock_path = std::env::temp_dir().join(format!("tuari-stop-lock-{}", rand::random::<u64>()));
        let lock = OpenOptions::new().write(true).create_new(true).open(lock_path).unwrap();
        let runtime = ApiRuntime {
            child: Mutex::new(Some(child)), _portable_job: None, _portable_lock: Some(lock),
        };
        // Exercise the same ApiRuntime::stop reached by ExitRequested/Exit,
        // not a test's direct stdin.close impersonation of the desktop caller.
        let stop_started = Instant::now();
        runtime.stop();
        assert!(stop_started.elapsed() < Duration::from_secs(4), "normal stop exceeded its unchanged 3.5s grace + 500ms force/reap bound");
        assert!(runtime.child.lock().unwrap().is_none());
        let phases: Vec<String> = serde_json::from_slice(&std::fs::read(marker).expect("cleanup marker before exit")).unwrap();
        assert_eq!(phases, ["HTTP_CLOSED", "WORKER_DRAIN_STARTED", "WORKER_EXIT_OBSERVED", "DB_CLOSE_CALLBACK", "EXIT"]);
        runtime.stop();
        assert!(test_started.elapsed() < Duration::from_secs(9), "normal-stop test exceeded its 4s initialization + 4s stop + 1s overhead budget");
    }

    #[test]
    fn portable_normal_shutdown_has_a_bounded_force_fallback() {
        let mut child = child();
        let started = Instant::now();
        assert!(!stop_normal_portable_child_with_timeout(&mut child, Duration::ZERO));
        assert!(started.elapsed() < Duration::from_secs(1));
        assert!(child.try_wait().unwrap().is_some(), "owned noncooperative child must be reaped");
    }

    #[test]
    fn portable_announcements_require_exact_root_token_version_and_nonzero_port() {
        let token = "8b26a1d5c0e7493fa2e1c6d7049b358f";
        let root = "0000000000000001-00000000000000000000000000000002";
        let line = format!("TUARI_PORTABLE/1 {{\"version\":1,\"type\":\"BOUND\",\"token\":\"{token}\",\"rootId\":\"{root}\",\"port\":49321}}");
        assert_eq!(portable_announcement(&line, token, root).unwrap().unwrap().port, Some(49321));
        assert!(portable_announcement(&line, "wrong-token", root).is_err());
        assert!(portable_announcement(&line, token, "wrong-root").is_err());
        assert!(portable_announcement(&line.replace("49321", "0"), token, root).is_err());
        assert!(portable_announcement(&line.replace("\"version\":1", "\"version\":2"), token, root).is_err());
    }

    #[test]
    fn context_configuration_failure_reaps_child_before_unlocking_portable_root() {
        let root =
            std::env::temp_dir().join(format!("tuari-portable-guard-{}", rand::random::<u64>()));
        let mut guard = PortableStartupGuard::new(
            child(),
            Some(crate::acquire_portable_instance_lock(&root).unwrap()),
        );
        let mut context: tauri::Context<tauri::Wry> = tauri::generate_context!();
        context.config_mut().app.security.csp = Some(tauri::utils::config::Csp::Policy(
            "default-src 'self'".to_string(),
        ));

        let error = crate::configure_portable_context_guarded(&mut context, 49321, &mut guard)
            .expect_err("invalid CSP must abort pre-runtime child ownership");

        assert!(error.contains("loopback API sources"));
        assert!(
            guard.child_is_reaped(),
            "the owned helper child must be waited on"
        );
        assert!(crate::acquire_portable_instance_lock(&root).is_err());
        drop(guard);
        let reacquired = crate::acquire_portable_instance_lock(&root)
            .expect("the root lock is released after child cleanup");
        drop(reacquired);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn license_caller_records_success_and_invalid_license_failure() {
        let root = std::env::temp_dir().join(format!("tuari-license-events-{}", rand::random::<u64>()));
        create_dir_all(&root).unwrap();
        let events = crate::event_sink::capture_events(|| {
            assert!(initialize_license_for_api(&root).is_ok());
            std::fs::write(root.join("license.lic"), "invalid-license").unwrap();
            assert!(initialize_license_for_api(&root).is_err());
        });
        assert!(events.iter().any(|e| e["message"] == "license validation complete" && e["severity"] == "info" && e["lifecycle"] == true));
        assert!(events.iter().any(|e| e["message"] == "license validation failed" && e["severity"] == "error"));
        std::fs::remove_dir_all(root).unwrap();
    }
    const HELPER_STARTUP_CONTENT: &str = "api_runtime::tests::sleeping_child";

    fn rename_marker_no_replace(source: &Path, destination: &Path) -> std::io::Result<()> {
        #[cfg(windows)] {
            use std::os::windows::ffi::OsStrExt;
            let source: Vec<u16> = source.as_os_str().encode_wide().chain(Some(0)).collect();
            let destination: Vec<u16> = destination.as_os_str().encode_wide().chain(Some(0)).collect();
            // Flags zero: no MOVEFILE_REPLACE_EXISTING and no cross-volume copy.
            if unsafe { windows_sys::Win32::Storage::FileSystem::MoveFileExW(source.as_ptr(), destination.as_ptr(), 0) } == 0 { return Err(std::io::Error::last_os_error()); }
            Ok(())
        }
        #[cfg(unix)] {
            use std::os::unix::ffi::OsStrExt;
            let source = std::ffi::CString::new(source.as_os_str().as_bytes()).map_err(|_| std::io::Error::new(std::io::ErrorKind::InvalidInput, "marker source NUL"))?;
            let destination = std::ffi::CString::new(destination.as_os_str().as_bytes()).map_err(|_| std::io::Error::new(std::io::ErrorKind::InvalidInput, "marker destination NUL"))?;
            #[cfg(target_os = "linux")]
            let status = unsafe { libc::renameat2(libc::AT_FDCWD, source.as_ptr(), libc::AT_FDCWD, destination.as_ptr(), libc::RENAME_NOREPLACE) };
            #[cfg(target_os = "macos")]
            let status = unsafe { libc::renamex_np(source.as_ptr(), destination.as_ptr(), libc::RENAME_EXCL) };
            #[cfg(not(any(target_os = "linux", target_os = "macos")))]
            return Err(std::io::Error::new(std::io::ErrorKind::Unsupported, "exclusive marker rename unsupported"));
            #[cfg(any(target_os = "linux", target_os = "macos"))]
            if status != 0 { return Err(std::io::Error::last_os_error()); }
            Ok(())
        }
    }
    fn marker_identity(file: &std::fs::File) -> std::io::Result<(u64, u64)> {
        #[cfg(unix)] { use std::os::unix::fs::MetadataExt; let metadata = file.metadata()?; Ok((metadata.dev(), metadata.ino())) }
        #[cfg(windows)] {
            use std::os::windows::io::AsRawHandle;
            use windows_sys::Win32::Storage::FileSystem::{GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION};
            let mut info = BY_HANDLE_FILE_INFORMATION::default();
            if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 { return Err(std::io::Error::last_os_error()); }
            Ok((u64::from(info.dwVolumeSerialNumber), (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow)))
        }
    }
    struct MarkerCleanup { pending: PathBuf, published: PathBuf, identity: (u64, u64), armed: bool }
    impl MarkerCleanup {
        fn created(file: &std::fs::File, marker: &Path) -> std::io::Result<Self> {
            Ok(Self { pending: marker.with_extension("pending"), published: marker.into(), identity: marker_identity(file)?, armed: true })
        }
        fn matches(&self, path: &Path) -> bool {
            if std::fs::symlink_metadata(path).map(|metadata| !metadata.is_file() || metadata.file_type().is_symlink()).unwrap_or(true) { return false; }
            std::fs::File::open(path).and_then(|file| marker_identity(&file)).map(|identity| identity == self.identity).unwrap_or(false)
        }
    }
    impl Drop for MarkerCleanup {
        fn drop(&mut self) {
            if self.armed { for path in [&self.pending, &self.published] { if self.matches(path) { let _ = std::fs::remove_file(path); } } }
        }
    }
    fn publish_helper_marker_file(marker: &Path, mut file: std::fs::File, mut cleanup: MarkerCleanup, before_publish: impl FnOnce(&Path, &Path) -> std::io::Result<()>) -> std::io::Result<()> {
        // File drops before the cleanup guard on error/panic, including Windows.
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            file.write_all(HELPER_STARTUP_CONTENT.as_bytes())?;
            file.flush()?;
            Ok::<_, std::io::Error>(())
        }));
        drop(file);
        match result { Ok(result) => result?, Err(payload) => std::panic::resume_unwind(payload) }
        before_publish(&cleanup.pending, marker)?;
        rename_marker_no_replace(&cleanup.pending, marker)?;
        cleanup.armed = false; // Successful publication transfers cleanup to parent/caller.
        Ok(())
    }
    fn publish_helper_marker_with(marker: &Path, before_publish: impl FnOnce(&Path, &Path) -> std::io::Result<()>) -> std::io::Result<()> {
        let file = OpenOptions::new().create_new(true).read(true).write(true).open(marker.with_extension("pending"))?;
        let cleanup = MarkerCleanup::created(&file, marker)?;
        publish_helper_marker_file(marker, file, cleanup, before_publish)
    }
    fn marker_observation(read: std::io::Result<String>) -> Result<Option<String>, String> {
        match read {
            Ok(content) => Ok(Some(content)),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(format!("helper startup marker read failed: {error}")),
        }
    }
    fn initialize_helper_with<T>(child: &mut T, initialize: impl FnOnce(&mut T) -> Result<(), String>, cleanup: impl FnOnce(&mut T)) -> Result<(), String> {
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| initialize(child)));
        match result {
            Ok(Ok(())) => Ok(()),
            Ok(Err(error)) => { cleanup(child); Err(error) },
            Err(payload) => { cleanup(child); std::panic::resume_unwind(payload) },
        }
    }
    #[test]
    fn helper_marker_is_invisible_until_completed_atomic_publication() {
        let root = std::env::temp_dir().join(format!("tuari-marker-barrier-{:016x}", rand::random::<u64>()));
        std::fs::create_dir(&root).unwrap();
        let marker = root.join("ready");
        let reached = std::cell::Cell::new(false);
        publish_helper_marker_with(&marker, |pending, final_path| {
            reached.set(true);
            assert!(pending.is_file());
            assert_eq!(marker_observation(std::fs::read_to_string(final_path)), Ok(None));
            assert_eq!(std::fs::read_to_string(pending).unwrap(), HELPER_STARTUP_CONTENT);
            Ok(())
        }).unwrap();
        assert!(reached.get());
        assert_eq!(marker_observation(std::fs::read_to_string(&marker)).unwrap(), Some(HELPER_STARTUP_CONTENT.into()));
        std::fs::remove_file(marker).unwrap();
        std::fs::remove_dir(root).unwrap();
    }
    #[test]
    fn helper_marker_publication_never_overwrites_existing_paths() {
        for existing_pending in [false, true] {
            let root = std::env::temp_dir().join(format!("tuari-marker-existing-{:016x}", rand::random::<u64>()));
            std::fs::create_dir(&root).unwrap();
            let marker = root.join("ready");
            let existing = if existing_pending { marker.with_extension("pending") } else { marker.clone() };
            std::fs::write(&existing, b"do-not-adopt-or-overwrite").unwrap();
            assert!(publish_helper_marker_with(&marker, |_, _| Ok(())).is_err());
            assert_eq!(std::fs::read_to_string(&existing).unwrap(), "do-not-adopt-or-overwrite");
            if !existing_pending { assert!(!marker.with_extension("pending").exists()); }
            std::fs::remove_file(existing).unwrap();
            std::fs::remove_dir(root).unwrap();
        }
    }
    #[test]
    fn helper_publication_failure_and_panic_remove_only_owned_staging() {
        let root = std::env::temp_dir().join(format!("tuari-marker-guard-{:016x}", rand::random::<u64>()));
        std::fs::create_dir(&root).unwrap();
        let marker = root.join("ready");
        let result = std::panic::catch_unwind(|| publish_helper_marker_with(&marker, |_, _| panic!("injected publication panic")));
        assert!(result.is_err());
        assert!(!marker.with_extension("pending").exists());
        let original = OpenOptions::new().create_new(true).read(true).write(true).open(marker.with_extension("pending")).unwrap();
        let cleanup = MarkerCleanup::created(&original, &marker).unwrap(); drop(original);
        let read_only = std::fs::File::open(marker.with_extension("pending")).unwrap();
        assert!(publish_helper_marker_file(&marker, read_only, cleanup, |_, _| Ok(())).is_err());
        assert!(!marker.with_extension("pending").exists());
        std::fs::remove_dir(root).unwrap();
    }
    #[test]
    fn parent_failure_guard_removes_owned_final_but_preserves_collision() {
        let root = std::env::temp_dir().join(format!("tuari-parent-marker-{:016x}", rand::random::<u64>()));
        std::fs::create_dir(&root).unwrap();
        let marker = root.join("ready");
        for panic_case in [false, true] {
            let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                let file = OpenOptions::new().create_new(true).read(true).write(true).open(marker.with_extension("pending")).unwrap();
                let _owned = MarkerCleanup::created(&file, &marker).unwrap(); drop(file);
                rename_marker_no_replace(&marker.with_extension("pending"), &marker).unwrap();
                initialize_helper_with(&mut (), |_| {
                    if panic_case { assert_eq!(String::new(), HELPER_STARTUP_CONTENT); }
                    Err("injected parent marker read error".into())
                }, |_| {})
            }));
            assert!(outcome.is_err() || outcome.unwrap().is_err());
            assert!(!marker.exists());
        }
        let file = OpenOptions::new().create_new(true).read(true).write(true).open(marker.with_extension("pending")).unwrap();
        let owned = MarkerCleanup::created(&file, &marker).unwrap(); drop(file);
        std::fs::write(&marker, b"unowned collision").unwrap();
        drop(owned);
        assert!(!marker.with_extension("pending").exists());
        assert_eq!(std::fs::read(&marker).unwrap(), b"unowned collision");
        std::fs::remove_file(marker).unwrap(); std::fs::remove_dir(root).unwrap();
    }
    #[test]
    fn helper_read_error_cleans_exact_owned_resource_and_preserves_error() {
        let mut cleanups = 0;
        let result = initialize_helper_with(&mut cleanups, |_| {
            marker_observation(Err(std::io::Error::new(std::io::ErrorKind::PermissionDenied, "injected marker read")))?;
            Ok(())
        }, |count| *count += 1);
        assert!(result.unwrap_err().contains("injected marker read"));
        assert_eq!(cleanups, 1);
    }
    #[test]
    fn helper_malformed_assertion_cleans_before_resuming_panic() {
        let mut cleanups = 0;
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            initialize_helper_with(&mut cleanups, |_| {
                let content = marker_observation(Ok(String::new()))?.unwrap();
                assert_eq!(content, HELPER_STARTUP_CONTENT);
                Ok(())
            }, |count| *count += 1)
        }));
        assert!(result.is_err());
        assert_eq!(cleanups, 1);
    }
    #[test]
    fn helper_success_keeps_resource_owned_by_caller() {
        let mut cleanups = 0;
        initialize_helper_with(&mut cleanups, |_| Ok(()), |count| *count += 1).unwrap();
        assert_eq!(cleanups, 0);
    }
    fn child() -> Child { child_with_lock(None) }

    fn child_with_lock(lock: Option<&std::fs::File>) -> Child {
        let marker = std::env::temp_dir().join(format!("tuari-helper-started-{}", rand::random::<u64>()));
        for path in [&marker, &marker.with_extension("pending")] {
            match std::fs::symlink_metadata(path) {
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {},
                _ => panic!("refuse existing or unqueryable helper marker path"),
            }
        }
        // Parent owns the same staged object before spawning, so it can clean
        // both names after a child abort without adopting a collision by name.
        let reservation = OpenOptions::new().create_new(true).read(true).write(true).open(marker.with_extension("pending")).unwrap();
        let marker_cleanup = MarkerCleanup::created(&reservation, &marker).unwrap();
        drop(reservation);
        let mut command = Command::new(std::env::current_exe().unwrap());
        command.env("TUARI_LIFECYCLE_MARKER_ID", format!("{}:{}", marker_cleanup.identity.0, marker_cleanup.identity.1));
        command.args(["--exact", "api_runtime::tests::sleeping_child", "--nocapture"])
            .env("TUARI_LIFECYCLE_TEST_CHILD", "1")
            .env("TUARI_LIFECYCLE_STARTED_FILE", &marker)
            .stdout(Stdio::piped());
        #[cfg(unix)]
        let slot = lock.map(|file| configure_portable_lock_inheritance(&mut command, file).unwrap());
        #[cfg(windows)]
        let _ = lock;
        let mut child = command.spawn().unwrap();
        #[cfg(unix)]
        drop(slot);
        initialize_helper_with(&mut child, |child| {
            let deadline = Instant::now() + Duration::from_secs(2);
            let content = loop {
                if let Some(status) = child.try_wait().map_err(|error| format!("helper liveness query failed: {error}"))? {
                    return Err(format!("exact helper exited before startup handshake: {status}"));
                }
                if let Some(content) = marker_observation(std::fs::read_to_string(&marker))? {
                    if !marker_cleanup.matches(&marker) { return Err("helper final marker is not the reserved object".into()); }
                    break content;
                }
                if Instant::now() >= deadline { return Err("exact helper did not publish its real startup handshake within two seconds".into()); }
                sleep(Duration::from_millis(10));
            };
            assert_eq!(content, HELPER_STARTUP_CONTENT, "exact helper published a malformed startup handshake");
            std::fs::remove_file(&marker).map_err(|error| format!("owned marker cleanup failed: {error}"))?;
            Ok(())
        }, stop_child_process).unwrap_or_else(|error| panic!("{error}"));
        child
    }

    fn assert_stopped(child: &mut Child) {
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            if child.try_wait().unwrap().is_some() {
                return;
            }
            if Instant::now() >= deadline {
                let _ = child.kill();
                panic!("owned child survived cleanup");
            }
            sleep(Duration::from_millis(10));
        }
    }

    #[test]
    fn sleeping_child() {
        if std::env::var_os("TUARI_LIFECYCLE_TEST_CHILD").is_some() {
            if let Some(path) = std::env::var_os("TUARI_LIFECYCLE_STARTED_FILE") {
                let marker = Path::new(&path);
                let file = OpenOptions::new().read(true).write(true).open(marker.with_extension("pending")).expect("parent reserved marker");
                let identity = marker_identity(&file).unwrap();
                assert_eq!(std::env::var("TUARI_LIFECYCLE_MARKER_ID").unwrap(), format!("{}:{}", identity.0, identity.1), "reserved marker identity changed");
                let cleanup = MarkerCleanup::created(&file, marker).unwrap();
                publish_helper_marker_file(marker, file, cleanup, |_, _| Ok(())).expect("exclusive completed helper marker publication");
            }
            println!("TUARI_CHILD_STARTED");
            std::io::stdout().flush().unwrap();
            sleep(Duration::from_secs(5));
        }
    }

    #[cfg(unix)]
    #[test]
    fn sleeping_inherited_lock_owner() {
        let Some(root) = std::env::var_os("TUARI_LOCK_TEST_ROOT") else {
            return;
        };
        let root = PathBuf::from(root);
        let pid_file = PathBuf::from(std::env::var_os("TUARI_LOCK_TEST_PID_FILE").unwrap());
        let _lock = crate::acquire_portable_instance_lock(&root).expect("helper owns root lock");
        let child = child_with_lock(Some(&_lock));
        std::fs::write(pid_file, child.id().to_string()).expect("publish inherited-lock child pid");
        sleep(Duration::from_secs(5));
    }

    #[cfg(unix)]
    #[test]
    fn abrupt_parent_death_keeps_root_locked_until_api_child_exits() {
        let root = std::env::temp_dir().join(format!("tuari-lock-owner-{}", rand::random::<u64>()));
        let pid_file = root.join("owned-child.pid");
        create_dir_all(&root).unwrap();
        let mut owner = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "api_runtime::tests::sleeping_inherited_lock_owner", "--nocapture"])
            .env("TUARI_LOCK_TEST_ROOT", &root)
            .env("TUARI_LOCK_TEST_PID_FILE", &pid_file)
            .stdout(Stdio::null())
            .spawn()
            .expect("spawn isolated lock owner");
        let deadline = Instant::now() + Duration::from_secs(5);
        while !pid_file.exists() && owner.try_wait().unwrap().is_none() && Instant::now() < deadline {
            sleep(Duration::from_millis(10));
        }
        assert!(pid_file.exists(), "lock owner did not publish its owned child");
        let pid = std::fs::read_to_string(&pid_file).unwrap();
        owner.kill().expect("terminate exact helper parent");
        owner.wait().expect("reap helper parent");
        assert!(
            crate::acquire_portable_instance_lock(&root).is_err(),
            "inherited API lock must block a second instance after parent death"
        );
        let _ = Command::new("kill").args(["-9", pid.trim()]).status();
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            if let Ok(lock) = crate::acquire_portable_instance_lock(&root) {
                drop(lock);
                break;
            }
            assert!(Instant::now() < deadline, "root lock stayed held after helper child death");
            sleep(Duration::from_millis(10));
        }
        remove_dir_all(root).unwrap();
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn sleeping_job_owner() {
        let Some(root) = std::env::var_os("TUARI_JOB_TEST_ROOT") else {
            return;
        };
        let root = PathBuf::from(root);
        let pid_file = PathBuf::from(std::env::var_os("TUARI_JOB_TEST_PID_FILE").unwrap());
        let _lock = crate::acquire_portable_instance_lock(&root).expect("helper owns root lock");
        let mut child = child();
        let job = PortableChildJob::new().expect("create kill-on-close job");
        job.assign(&child).expect("assign exact helper child to job");
        let stdout = child.stdout.take().unwrap();
        let mut reader = BufReader::new(stdout);
        let mut started = String::new();
        for _ in 0..8 {
            assert_ne!(reader.read_line(&mut started).expect("read child startup"), 0);
            if started.contains("TUARI_CHILD_STARTED") { break; }
            started.clear();
        }
        assert!(started.contains("TUARI_CHILD_STARTED"), "helper did not run its matched test");
        std::fs::write(pid_file, child.id().to_string()).expect("publish owned child pid");
        sleep(Duration::from_secs(5));
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn abrupt_parent_death_eventually_reaps_job_child_not_an_exclusion_oracle() {
        use std::os::windows::process::CommandExt;
        use windows_sys::Win32::Foundation::{CloseHandle, WAIT_OBJECT_0, WAIT_TIMEOUT};
        use windows_sys::Win32::System::Threading::{OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE};

        let root = std::env::temp_dir().join(format!("tuari-job-owner-{}", rand::random::<u64>()));
        let pid_file = root.join("owned-child.pid");
        create_dir_all(&root).unwrap();
        let mut owner = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "api_runtime::tests::sleeping_job_owner", "--nocapture"])
            .env("TUARI_JOB_TEST_ROOT", &root)
            .env("TUARI_JOB_TEST_PID_FILE", &pid_file)
            .creation_flags(CREATE_NO_WINDOW)
            .stdout(Stdio::null())
            .spawn()
            .expect("spawn isolated job owner");
        let deadline = Instant::now() + Duration::from_secs(5);
        while !pid_file.exists() && owner.try_wait().unwrap().is_none() && Instant::now() < deadline {
            sleep(Duration::from_millis(10));
        }
        assert!(pid_file.exists(), "job owner did not publish its owned child");
        let pid: u32 = std::fs::read_to_string(&pid_file).unwrap().parse().unwrap();
        assert!(crate::acquire_portable_instance_lock(&root).is_err(), "root lock must stay held while parent lives");
        owner.kill().expect("terminate exact helper parent");
        owner.wait().expect("reap helper parent");
        let _reopened_lock = crate::acquire_portable_instance_lock(&root)
            .expect("relaunch should acquire the released root lock");

        let process = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, 0, pid) };
        if !process.is_null() {
            let wait = unsafe { WaitForSingleObject(process, 5_000) };
            unsafe { CloseHandle(process); }
            assert_eq!(wait, WAIT_OBJECT_0, "orphaned API helper survived parent death");
            assert_ne!(wait, WAIT_TIMEOUT);
        }
        remove_dir_all(root).unwrap();
    }

    #[test]
    fn readiness_success_keeps_child_running_until_stop() {
        let mut child = child();
        ensure_ready(&mut child, |_| Ok(())).unwrap();
        assert!(child.try_wait().unwrap().is_none());
        stop_child_process(&mut child);
        assert_stopped(&mut child);
    }

    #[test]
    fn exited_child_is_not_ready_even_when_health_succeeds() {
        let mut child = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "api_runtime::tests::sleeping_child"])
            .env_remove("TUARI_LIFECYCLE_TEST_CHILD")
            .stdout(Stdio::null())
            .spawn().unwrap();
        child.wait().unwrap();
        let error = wait_for_api_ready_with(
            &mut child, Path::new("data/logs"), Duration::ZERO, || true,
        ).unwrap_err();
        assert!(error.contains("stopped before startup completed"), "{error}");
    }

    #[test]
    fn readiness_deadline_stops_a_live_child() {
        let mut child = child();
        let error = ensure_ready(&mut child, |child| wait_for_api_ready_with(
            child, Path::new("data/logs"), Duration::ZERO, || false,
        )).unwrap_err();
        assert!(error.contains("Timed out"), "{error}");
        assert!(error.contains("day-folder JSONL logs in data/logs"), "{error}");
        assert!(!error.contains("api-server.log"), "{error}");
        assert_stopped(&mut child);
    }

    #[test]
    fn readiness_failure_preserves_error_and_stops_child() {
        let mut child = child();
        let result = ensure_ready(&mut child, |_| Err("readiness failed".into()));
        assert_eq!(result, Err("readiness failed".into()));
        assert_stopped(&mut child);
    }

    #[test]
    fn exit_cleanup_takes_owned_child_and_is_idempotent() {
        use std::io::BufRead;
        let mut child = child();
        let pid = child.id();
        let stdout = child.stdout.take().unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        let observer = std::thread::spawn(move || {
            let mut reader = std::io::BufReader::new(stdout);
            let mut line = String::new();
            while reader.read_line(&mut line).unwrap() != 0 {
                if line.contains("TUARI_CHILD_STARTED") {
                    tx.send("started").unwrap();
                    break;
                }
                line.clear();
            }
            let mut remainder = String::new();
            reader.read_to_string(&mut remainder).unwrap();
            let _ = tx.send("exited");
        });
        let runtime = ApiRuntime {
            child: Mutex::new(Some(child)),
            _portable_job: None,
            _portable_lock: None,
        };
        let started = rx.recv_timeout(Duration::from_secs(5));
        runtime.stop();
        assert!(runtime.child.lock().unwrap().is_none());
        runtime.stop();
        let exited = rx.recv_timeout(Duration::from_secs(5));
        if exited != Ok("exited") {
            // Clean up the exact fixture even when a mutation removes stop().
            #[cfg(target_os = "windows")]
            let _ = Command::new("taskkill")
                .args(["/PID", &pid.to_string(), "/T", "/F"]).status();
            #[cfg(not(target_os = "windows"))]
            let _ = Command::new("kill").args(["-9", &pid.to_string()]).status();
        }
        observer.join().unwrap();
        assert_eq!(started, Ok("started"), "fixture never became live");
        assert_eq!(exited, Ok("exited"), "stop() left its child running");
    }
}
