use rand::{rngs::OsRng, RngCore};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::{copy, create_dir_all, read_to_string, remove_file, write, File};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, RunEvent};
use crate::update::{UpdateProvider, UpdateStrategy};

const API_HOST: &str = "127.0.0.1";
const API_PORT: u16 = 4318;
static RUNTIME_API_PORT: OnceLock<u16> = OnceLock::new();
#[cfg(target_os = "macos")]
static PORTABLE_WEBVIEW_STORE_ID: OnceLock<[u8; 16]> = OnceLock::new();

fn runtime_api_port() -> u16 {
    *RUNTIME_API_PORT.get_or_init(|| API_PORT)
}
const ALLOWED_ORIGINS: &str =
  "http://localhost:1420,http://127.0.0.1:1420,http://tauri.localhost,https://tauri.localhost,tauri://localhost";
const BETTER_AUTH_SECRET_BYTES: usize = 48;
const APP_DB_KEY_BYTES: usize = 32;
const SECRETS_KEYRING_SERVICE: &str = "com.tuari.desktop.secrets";
const BETTER_AUTH_SECRET_ACCOUNT: &str = "better-auth.secret";
const APP_DB_KEY_ACCOUNT: &str = "app-db.key";
const DESKTOP_AUTH_SERVICE: &str = "com.tuari.desktop.auth";
const DESKTOP_AUTH_ACCOUNT: &str = "desktop-bearer-token";
const DESKTOP_REQUEST_ORIGIN: &str = "https://tauri.localhost";

// ─── Sensitive-command window ACL ──────────────────────────────────
//
// Tauri v2 custom commands are NOT gated by capabilities/default.json
// (that file covers plugin commands only), so every command below is
// reachable by ANY webview content. Commands that can mutate machine state
// (update download/apply, license activation, the desktop→API bridge) are
// therefore gated on the *calling window's* label with a default-deny
// allowlist: a window must be explicitly listed here before its webview can
// invoke them. Today the app has a single window ("main"); any future window
// (e.g. one rendering external content) is denied by default.
const SENSITIVE_COMMAND_WINDOW_LABELS: &[&str] = &[MAIN_WINDOW_LABEL];

/// Returns `true` only for windows explicitly allowed to invoke sensitive
/// commands. Matching is exact and case-sensitive, like Tauri window labels.
fn is_sensitive_command_window_allowed(label: &str) -> bool {
    SENSITIVE_COMMAND_WINDOW_LABELS.contains(&label)
}

/// Rejects sensitive-command invocations from windows not in the ACL. Must be
/// the first statement of every gated command so no side effect or network I/O
/// can happen before the check.
fn assert_sensitive_command_window(window: &tauri::Window) -> Result<(), String> {
    if is_sensitive_command_window_allowed(window.label()) {
        Ok(())
    } else {
        Err("This command is not allowed from this window.".to_string())
    }
}

// ─── Splashscreen / window reveal ──────────────────────────────────
//
// Cold start shows a lightweight splashscreen window while the API
// sidecar boots and React mounts behind a hidden main window. The
// frontend calls `app_ready` once its first data load settles; the
// backend then closes the splashscreen and reveals the main window.
const MAIN_WINDOW_LABEL: &str = "main";
const SPLASHSCREEN_WINDOW_LABEL: &str = "splashscreen";
const SPLASHSCREEN_FALLBACK_REVEAL_DELAY: Duration = Duration::from_secs(45);

/// Tracks whether the frontend has signalled "app ready" so the reveal
/// happens exactly once (the frontend may invoke `app_ready` more than
/// once — e.g. React StrictMode double effects).
struct AppReadyState {
    notified: Mutex<bool>,
}

impl AppReadyState {
    fn new() -> Self {
        Self {
            notified: Mutex::new(false),
        }
    }

    /// Whether the frontend has signalled "app ready".
    fn is_ready(&self) -> Result<bool, String> {
        self.notified.lock().map(|guard| *guard).map_err(|error| error.to_string())
    }
}

/// Returns `true` when the splashscreen should be force-closed and the
/// main window revealed even though the frontend never signalled
/// readiness — the safety net for a JS crash in the hidden webview or a
/// hung first load.
fn should_force_reveal_main_window(ready: bool, elapsed: Duration) -> bool {
    !ready && elapsed >= SPLASHSCREEN_FALLBACK_REVEAL_DELAY
}

/// Closes the splashscreen (if it still exists) and reveals + focuses the
/// main window. Idempotent: safe to call repeatedly.
fn reveal_main_window(app: &AppHandle) -> Result<(), String> {
    if let Some(splashscreen) = app.get_webview_window(SPLASHSCREEN_WINDOW_LABEL) {
        let _ = splashscreen.close();
    }

    if let Some(main_window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        main_window.show().map_err(|error| error.to_string())?;
        let _ = main_window.set_focus();
    }

    Ok(())
}

/// Marks the app as ready on the first call, returning `true` only for the
/// caller that should perform the reveal. Idempotent: subsequent calls
/// return `false` (React StrictMode double effects, repeated renders).
fn mark_app_ready_if_first(state: &AppReadyState) -> Result<bool, String> {
    let mut notified = state.notified.lock().map_err(|error| error.to_string())?;
    if *notified {
        return Ok(false);
    }
    *notified = true;
    Ok(true)
}

/// Rolls the ready flag back so a failed reveal can be retried.
fn clear_app_ready(state: &AppReadyState) -> Result<(), String> {
    let mut notified = state.notified.lock().map_err(|error| error.to_string())?;
    *notified = false;
    Ok(())
}

/// Frontend signals that the first data load settled and the app shell is
/// ready to be shown: close the splashscreen, reveal the main window.
/// Idempotent and gated to the `main` window (default-deny ACL).
#[tauri::command]
fn app_ready(
    window: tauri::Window,
    app: AppHandle,
    state: tauri::State<'_, AppReadyState>,
) -> Result<(), String> {
    assert_sensitive_command_window(&window)?;

    // First caller wins; later calls are no-ops.
    if !mark_app_ready_if_first(&state)? {
        return Ok(());
    }

    // The ready flag is only committed once the reveal succeeds: a failed
    // reveal (e.g. the main window could not be shown) rolls the flag back
    // so a retry can still reveal the window.
    if let Err(error) = reveal_main_window(&app) {
        clear_app_ready(&state)?;
        return Err(error);
    }

    Ok(())
}

// ─── API sidecar identity (stale-process cleanup) ──────────────────
//
// The API sidecar child is always spawned as
// `node <install>/bin/api-runtime/dist/index.cjs`. The layout markers alone
// (`api-runtime`, `index.cjs`) are install-relative, so matching on them killed
// the sidecar of EVERY Tuari install on the machine — a portable build killed
// a running installed build, and vice versa (#403). Identity is therefore the
// absolute sidecar path of THIS installation's runtime directory.

/// The sidecar entry script inside this installation's runtime directory.
/// Single-sourced so the spawn path and the cleanup predicate cannot drift.
fn api_sidecar_entry_path(runtime_dir: &Path) -> PathBuf {
    runtime_dir.join("dist").join("index.cjs")
}

/// Normalizes a path or command line for identity comparison: drops the
/// Windows extended-length prefix, unifies separators, and folds case **on
/// Windows only**, because Windows filesystems are case-insensitive while
/// POSIX paths are not.
fn normalize_path_for_match(value: &str) -> String {
    let stripped = strip_windows_extended_path_prefix(value);
    let unified = stripped.replace('\\', "/");
    if cfg!(target_os = "windows") {
        unified.to_ascii_lowercase()
    } else {
        unified
    }
}

/// Returns `true` when `command_line` belongs to **this** installation's API
/// sidecar child, i.e. it references
/// `<install_runtime_dir>/dist/index.cjs`. A sidecar from a different install
/// carries a different absolute path and does not match. Used to narrow stale
/// cleanup to our own child instead of "anything listening on the API port".
///
/// Pure, so the predicate is unit-testable without spawning or killing a
/// process.
fn is_api_sidecar_command_line(command_line: &str, install_runtime_dir: &Path) -> bool {
    let sidecar_path = api_sidecar_entry_path(install_runtime_dir);
    let expected = normalize_path_for_match(&sidecar_path.to_string_lossy());
    command_line_contains_path(&normalize_path_for_match(command_line), &expected)
}

/// True when `command_line` contains `expected_path` as a whole argument —
/// bounded by whitespace, a quote, or the start/end of the string — rather
/// than as a substring of a longer path (`index.cjs.map`) or of another
/// argument (`--entry=.../index.cjs`).
fn command_line_contains_path(command_line: &str, expected_path: &str) -> bool {
    command_line
        .match_indices(expected_path)
        .any(|(start, _)| {
            is_argument_boundary_before(command_line, start)
                && is_argument_boundary_after(command_line, start + expected_path.len())
        })
}

/// True when the character before `index` bounds a command-line argument: the
/// start of the string, whitespace, or a quote that itself begins an argument.
/// A quote preceded by `=` (`--entry="<path>"`) is not an argument boundary.
fn is_argument_boundary_before(command_line: &str, index: usize) -> bool {
    let mut chars = command_line[..index].chars().rev();
    match chars.next() {
        None => true,
        Some('"') | Some('\'') => chars.next().map_or(true, char::is_whitespace),
        Some(c) => c.is_whitespace(),
    }
}

/// True when the character after `index` bounds a command-line argument: the
/// end of the string, whitespace, or a quote that itself ends an argument.
fn is_argument_boundary_after(command_line: &str, index: usize) -> bool {
    let mut chars = command_line[index..].chars();
    match chars.next() {
        None => true,
        Some('"') | Some('\'') => chars.next().map_or(true, char::is_whitespace),
        Some(c) => c.is_whitespace(),
    }
}

/// Strips the Windows extended-length ("verbatim") path prefix.
///
/// Tauri's `resource_dir()` returns `\\?\`-prefixed paths on Windows. The
/// prefix is fine for `CreateProcess` (the executable loads), but the bundled
/// Node runtime cannot resolve a main script whose argument carries it: the
/// CommonJS loader fails with `EISDIR: illegal operation on a directory,
/// lstat 'C:'` before any JavaScript runs.
///
/// `\\?\UNC\server\share` maps back to `\\server\share`; every other
/// `\\?\`-prefixed path drops the prefix. Paths without the prefix are
/// returned unchanged, so this is a no-op on POSIX and on already-plain
/// Windows paths.
fn strip_windows_extended_path_prefix(path: &str) -> String {
    const VERBATIM_PREFIX: &str = r"\\?\";

    let Some(rest) = path.strip_prefix(VERBATIM_PREFIX) else {
        return path.to_string();
    };

    // `\\?\UNC\server\share` is the verbatim spelling of `\\server\share`.
    // Windows paths are case-insensitive, so accept `unc\` too.
    if rest
        .get(..4)
        .is_some_and(|head| head.eq_ignore_ascii_case(r"UNC\"))
    {
        return format!(r"\\{}", &rest[4..]);
    }

    rest.to_string()
}

// Rust Core module declarations
pub mod error;
pub mod crypto;
pub mod clock;
pub mod event_sink;
mod support_zip;
mod support_bundle;
pub mod license;
pub mod recovery;
pub mod update;
pub mod trust;

#[path = "commands/api_runtime.rs"]
mod api_runtime;
#[cfg(target_os = "windows")]
mod portable_acl;
#[cfg(test)]
use api_runtime::{configure_api_child_environment, prepare_api_temp_directory};
use api_runtime::{ApiRuntime, PortableStartupGuard};

struct RuntimeSecrets {
    better_auth_secret: String,
    app_db_key: String,
}

struct DesktopAuthRuntimeState {
    session: Mutex<Option<DesktopAuthSession>>,
    persistent_token_store: SecretStore,
}

/// Tracks the DB encryption key rotation so a failed rekey can roll the
/// keyring back (issue #265). The Rust shell owns key rotation: the web flow
/// rotates `app-db.key` BEFORE calling the API rekey RPC, and restores it on
/// any rekey failure. `previous` holds the value that was current before the
/// last rotation (or `None` when no key existed).
struct DatabaseKeyRotationState {
    store: SecretStore,
    previous: Mutex<Option<String>>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DesktopAuthSession {
    token: String,
    remember_me: bool,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct RuntimeConfig {
    api_base_url: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DesktopPhoneSignInInput {
    phone_number: String,
    password: String,
    remember_me: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DesktopChangePasswordInput {
    current_password: String,
    new_password: String,
    revoke_other_sessions: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DesktopApiMultipartFile {
    field_name: String,
    file_name: String,
    mime_type: Option<String>,
    bytes: Vec<u8>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DesktopApiRequest {
    method: String,
    path: String,
    headers: HashMap<String, String>,
    body: Option<Vec<u8>>,
    authenticated: bool,
    multipart_files: Option<Vec<DesktopApiMultipartFile>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DesktopApiResponse {
    status: u16,
    headers: HashMap<String, String>,
    body: Vec<u8>,
}

const DESKTOP_API_BRIDGE_ERROR_KIND: &str = "desktop-api-bridge";
const DESKTOP_API_FAILURE_PRE_DELIVERY: &str = "pre-delivery";
const DESKTOP_API_FAILURE_RESPONSE_BODY_READ: &str = "response-body-read";
const DESKTOP_API_FAILURE_UNKNOWN: &str = "unknown";

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct DesktopApiBridgeErrorMetadata {
    kind: &'static str,
    phase: &'static str,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct DesktopApiBridgeError {
    message: String,
    desktop_bridge: DesktopApiBridgeErrorMetadata,
}

impl DesktopApiBridgeError {
    fn with_phase(message: impl Into<String>, phase: &'static str) -> Self {
        Self {
            message: message.into(),
            desktop_bridge: DesktopApiBridgeErrorMetadata {
                kind: DESKTOP_API_BRIDGE_ERROR_KIND,
                phase,
            },
        }
    }

    fn pre_delivery(message: impl Into<String>) -> Self {
        Self::with_phase(message, DESKTOP_API_FAILURE_PRE_DELIVERY)
    }

    fn response_body_read(message: impl Into<String>) -> Self {
        Self::with_phase(message, DESKTOP_API_FAILURE_RESPONSE_BODY_READ)
    }

    fn unknown(message: impl Into<String>) -> Self {
        Self::with_phase(message, DESKTOP_API_FAILURE_UNKNOWN)
    }

    fn into_message(self) -> String {
        self.message
    }
}

#[derive(Deserialize)]
struct DesktopTokenResponse {
    token: Option<String>,
}

#[derive(Deserialize)]
struct DesktopErrorResponse {
    message: Option<String>,
}

fn runtime_api_base_url(port: u16) -> String {
    format!("http://{API_HOST}:{port}")
}

#[tauri::command]
fn get_runtime_config(_app: AppHandle) -> Result<RuntimeConfig, String> {
    Ok(RuntimeConfig {
        api_base_url: runtime_api_base_url(runtime_api_port()),
    })
}

fn normalize_token(token: &str) -> Option<String> {
    let normalized = token.trim();
    if normalized.is_empty() {
        None
    } else {
        Some(normalized.to_string())
    }
}

fn resolve_desktop_auth_store(app: &AppHandle) -> Result<SecretStore, String> {
    if let Some(data_dir) = resolve_portable_data_dir()? {
        let secrets_dir = data_dir.join("runtime").join("secrets");
        create_dir_all(&secrets_dir).map_err(|error| error.to_string())?;
        #[cfg(unix)]
        restrict_dir_to_owner(&secrets_dir)?;
        return Ok(SecretStore::file(secrets_dir));
    }
    let _ = app;
    Ok(SecretStore::keyring(DESKTOP_AUTH_SERVICE))
}

fn get_desktop_runtime_auth_session(
    state: &tauri::State<'_, DesktopAuthRuntimeState>,
) -> Result<Option<DesktopAuthSession>, String> {
    let guard = state.session.lock().map_err(|error| error.to_string())?;
    Ok(guard.clone())
}

fn set_desktop_runtime_auth_session(
    token: String,
    remember_me: bool,
    state: &tauri::State<'_, DesktopAuthRuntimeState>,
) -> Result<(), String> {
    let mut guard = state.session.lock().map_err(|error| error.to_string())?;
    *guard = normalize_token(&token).map(|token| DesktopAuthSession { token, remember_me });
    Ok(())
}

fn clear_desktop_runtime_auth_session(
    state: &tauri::State<'_, DesktopAuthRuntimeState>,
) -> Result<(), String> {
    let mut guard = state.session.lock().map_err(|error| error.to_string())?;
    *guard = None;
    Ok(())
}

fn get_desktop_auth_token(
    state: &tauri::State<'_, DesktopAuthRuntimeState>,
) -> Result<Option<String>, String> {
    Ok(state
        .persistent_token_store
        .read(DESKTOP_AUTH_ACCOUNT)?
        .as_deref()
        .and_then(normalize_token))
}

fn set_desktop_auth_token(
    token: String,
    state: &tauri::State<'_, DesktopAuthRuntimeState>,
) -> Result<(), String> {
    match normalize_token(&token) {
        Some(token) => state.persistent_token_store.write(DESKTOP_AUTH_ACCOUNT, &token),
        None => clear_desktop_auth_token(state),
    }
}

fn clear_desktop_auth_token(
    state: &tauri::State<'_, DesktopAuthRuntimeState>,
) -> Result<(), String> {
    state.persistent_token_store.delete(DESKTOP_AUTH_ACCOUNT)
}

fn persist_desktop_auth_session(
    token: Option<&str>,
    remember_me: bool,
    state: &tauri::State<'_, DesktopAuthRuntimeState>,
) -> Result<(), String> {
    let normalized_token = token.and_then(normalize_token);

    match normalized_token.as_deref() {
        Some(normalized_token) => {
            set_desktop_runtime_auth_session(normalized_token.to_string(), remember_me, state)?;

            if remember_me {
                set_desktop_auth_token(normalized_token.to_string(), state)?;
            } else {
                clear_desktop_auth_token(state)?;
            }
        }
        None => {
            clear_desktop_runtime_auth_session(state)?;
            clear_desktop_auth_token(state)?;
        }
    }

    Ok(())
}

fn resolve_active_desktop_auth_session(
    state: &tauri::State<'_, DesktopAuthRuntimeState>,
) -> Result<Option<DesktopAuthSession>, String> {
    if let Some(runtime_session) = get_desktop_runtime_auth_session(state)? {
        return Ok(Some(runtime_session));
    }

    let Some(stored_token) = get_desktop_auth_token(state)? else {
        return Ok(None);
    };

    let restored_session = DesktopAuthSession {
        token: stored_token,
        remember_me: true,
    };

    set_desktop_runtime_auth_session(
        restored_session.token.clone(),
        restored_session.remember_me,
        state,
    )?;

    Ok(Some(restored_session))
}

fn resolve_api_url(path: &str) -> Result<String, String> {
    let normalized_path = path.trim();

    if !normalized_path.starts_with('/') || normalized_path.starts_with("//") {
        return Err("Desktop API bridge requires an absolute local API path.".to_string());
    }

    if normalized_path.contains('\r') || normalized_path.contains('\n') {
        return Err("Desktop API bridge path contains invalid newline characters.".to_string());
    }

    Ok(format!("{}{normalized_path}", runtime_api_base_url(runtime_api_port())))
}

fn matches_inventory_attachment_upload_path(path: &str) -> bool {
    let path_without_query = path.split('?').next().unwrap_or(path);
    let Some(remaining_path) = path_without_query.strip_prefix("/api/inventory/invoice-groups/") else {
        return false;
    };

    let mut segments = remaining_path.split('/');
    matches!(
        (segments.next(), segments.next(), segments.next()),
        (Some(invoice_group_id), Some("attachments"), None) if !invoice_group_id.is_empty()
    )
}

fn matches_inventory_attachment_download_path(path: &str) -> bool {
    let path_without_query = path.split('?').next().unwrap_or(path);
    let Some(remaining_path) = path_without_query.strip_prefix("/api/inventory/attachments/") else {
        return false;
    };

    !remaining_path.is_empty() && !remaining_path.contains('/')
}

#[test]
fn expense_attachment_bridge_paths_are_scoped() {
    assert!(matches_expense_attachment_path("/api/expenses/one/attachments"));
    assert!(matches_expense_attachment_path("/api/expenses/one/attachments/file"));
    assert!(!matches_expense_attachment_path("/api/expenses/one/attachments/file/extra"));
    assert!(!matches_expense_attachment_path("/api/expenses//attachments"));
}

fn matches_expense_attachment_path(path: &str) -> bool {
    let path = path.split('?').next().unwrap_or(path);
    let Some(rest) = path.strip_prefix("/api/expenses/") else { return false; };
    let parts: Vec<_> = rest.split('/').collect();
    matches!(parts.as_slice(), [expense, "attachments"] if !expense.is_empty())
        || matches!(parts.as_slice(), [expense, "attachments", file] if !expense.is_empty() && !file.is_empty())
}

fn is_allowed_desktop_bridge_path(path: &str) -> bool {
    matches!(path, "/rpc" | "/api/auth/profile")
        || path.starts_with("/rpc/")
        || path.starts_with("/rpc?")
        || path.starts_with("/api/auth/profile?")
        || matches_expense_attachment_path(path)
        || matches_inventory_attachment_upload_path(path)
        || matches_inventory_attachment_download_path(path)
}

fn should_forward_request_header(name: &str) -> bool {
    !matches!(
        name.trim().to_ascii_lowercase().as_str(),
        "authorization" | "cookie" | "host" | "origin" | "content-length"
    )
}

fn extract_response_error_message(status: reqwest::StatusCode, body: &[u8], fallback: &str) -> String {
    serde_json::from_slice::<DesktopErrorResponse>(body)
        .ok()
        .and_then(|payload| payload.message)
        .filter(|message| !message.trim().is_empty())
        .unwrap_or_else(|| {
            status
                .canonical_reason()
                .map(str::to_string)
                .unwrap_or_else(|| fallback.to_string())
        })
}

async fn send_desktop_api_request(
    request: DesktopApiRequest,
    state: &tauri::State<'_, DesktopAuthRuntimeState>,
) -> Result<DesktopApiResponse, DesktopApiBridgeError> {
    if request.body.is_some() && request.multipart_files.is_some() {
        return Err(DesktopApiBridgeError::pre_delivery(
            "Desktop API bridge cannot send raw and multipart bodies together.",
        ));
    }

    let method = reqwest::Method::from_bytes(request.method.trim().as_bytes())
        .map_err(|error| {
            DesktopApiBridgeError::pre_delivery(format!(
                "Unsupported desktop API method: {error}"
            ))
        })?;
    let url = resolve_api_url(&request.path).map_err(DesktopApiBridgeError::pre_delivery)?;

    let client = reqwest::Client::builder().build().map_err(|error| {
        DesktopApiBridgeError::pre_delivery(format!(
            "Failed to initialize desktop API client: {error}"
        ))
    })?;
    let mut builder = client.request(method, url).header("Origin", DESKTOP_REQUEST_ORIGIN);

    for (name, value) in request.headers {
        if should_forward_request_header(&name) {
            builder = builder.header(name, value);
        }
    }

    if request.authenticated {
        if let Some(session) = resolve_active_desktop_auth_session(state)
            .map_err(DesktopApiBridgeError::pre_delivery)?
        {
            builder = builder.bearer_auth(session.token);
        }
    }

    if let Some(files) = request.multipart_files {
        let mut form = reqwest::multipart::Form::new();

        for file in files {
            let mut part = reqwest::multipart::Part::bytes(file.bytes).file_name(file.file_name);
            if let Some(mime_type) = file
                .mime_type
                .as_deref()
                .filter(|mime_type| !mime_type.trim().is_empty())
            {
                part = part.mime_str(mime_type).map_err(|error| {
                    DesktopApiBridgeError::pre_delivery(format!(
                        "Invalid desktop upload mime type: {error}"
                    ))
                })?;
            }

            form = form.part(file.field_name, part);
        }

        builder = builder.multipart(form);
    } else if let Some(body) = request.body {
        builder = builder.body(body);
    }

    let response = builder.send().await.map_err(|error| {
        let message = format!("Desktop API bridge request failed: {error}");
        if error.is_connect() {
            DesktopApiBridgeError::pre_delivery(message)
        } else {
            DesktopApiBridgeError::unknown(message)
        }
    })?;
    let status = response.status();
    let headers = response
        .headers()
        .iter()
        .filter_map(|(name, value)| {
            value
                .to_str()
                .ok()
                .map(|value| (name.as_str().to_string(), value.to_string()))
        })
        .collect::<HashMap<_, _>>();
    let body = response
        .bytes()
        .await
        .map_err(|error| {
            DesktopApiBridgeError::response_body_read(format!(
                "Failed to read desktop API bridge response body: {error}"
            ))
        })?
        .to_vec();

    Ok(DesktopApiResponse {
        status: status.as_u16(),
        headers,
        body,
    })
}

#[tauri::command]
async fn desktop_api_request(
    window: tauri::Window,
    request: DesktopApiRequest,
    state: tauri::State<'_, DesktopAuthRuntimeState>,
) -> Result<DesktopApiResponse, DesktopApiBridgeError> {
    assert_sensitive_command_window(&window).map_err(DesktopApiBridgeError::pre_delivery)?;
    if !is_allowed_desktop_bridge_path(&request.path) {
        return Err(DesktopApiBridgeError::pre_delivery(
            "Desktop API bridge path is not allowed.",
        ));
    }
    send_desktop_api_request(request, &state).await
}

/// Core rotation logic (testable without a Tauri window/state): read the
/// current key, write `new_key`, remember the previous value for rollback.
fn rotate_db_key_in_store(
    store: &SecretStore,
    previous: &mut Option<String>,
    new_key: &str,
) -> Result<(), String> {
    if new_key.trim().is_empty() {
        return Err("New DB key must not be empty.".to_string());
    }

    let current = store.read(APP_DB_KEY_ACCOUNT)?;
    store.write(APP_DB_KEY_ACCOUNT, new_key)?;
    *previous = current;
    Ok(())
}

/// Core rollback logic: restore the previous key, or delete the entry when
/// there was none before the rotation. The rollback slot is cleared only
/// AFTER the write succeeds — clearing it first would lose the pre-rotation
/// key on a transient write failure, and a subsequent restore would then
/// DELETE the (new) key from the store, orphaning a database that is still
/// on the old key.
fn restore_db_key_in_store(
    store: &SecretStore,
    previous: &mut Option<String>,
) -> Result<(), String> {
    match previous.as_ref() {
        Some(key) => {
            store.write(APP_DB_KEY_ACCOUNT, key)?;
            *previous = None;
            Ok(())
        }
        None => store.delete(APP_DB_KEY_ACCOUNT),
    }
}

/// Core completion logic: accept the rotated key as final and clear the
/// rollback slot WITHOUT restoring — called when the rekey succeeded or its
/// outcome is unknown (an ambiguous network failure must not overwrite the
/// new key with the old one, or a rekeyed database would be orphaned).
fn complete_db_key_rotation_in_store(previous: &mut Option<String>) -> Result<(), String> {
    *previous = None;
    Ok(())
}

/// Rotate the persisted DB encryption key (`app-db.key`) to `new_key`.
///
/// The web flow calls this BEFORE the API `changeDbEncryptionKey` RPC so the
/// keyring holds the new key by the time the database is re-encrypted — a
/// restart then opens the database with the key it was actually rekeyed to.
/// The previous value is remembered so `restore_db_key` can roll the rotation
/// back when the rekey fails (issue #265).
#[tauri::command]
fn rotate_db_key(
    window: tauri::Window,
    new_key: String,
    state: tauri::State<'_, DatabaseKeyRotationState>,
) -> Result<(), String> {
    assert_sensitive_command_window(&window)?;
    let mut previous = state.previous.lock().map_err(|error| error.to_string())?;
    rotate_db_key_in_store(&state.store, &mut previous, &new_key)
}

/// Roll back a DB key rotation to the value that was current before
/// `rotate_db_key` (or delete the key when there was none). Called by the web
/// flow when the API rekey RPC returns a definitive failure, so the keyring
/// never diverges from the database's actual key (issue #265).
#[tauri::command]
fn restore_db_key(
    window: tauri::Window,
    state: tauri::State<'_, DatabaseKeyRotationState>,
) -> Result<(), String> {
    assert_sensitive_command_window(&window)?;
    let mut previous = state.previous.lock().map_err(|error| error.to_string())?;
    restore_db_key_in_store(&state.store, &mut previous)
}

/// Accept the rotated key as final and clear the rollback slot without
/// restoring. Called after a confirmed rekey (the new key is now the correct
/// one) or after an ambiguous failure (a lost response must not overwrite the
/// new key with the old one — that would permanently orphan a database that
/// WAS re-encrypted server-side).
#[tauri::command]
fn complete_db_key_rotation(
    window: tauri::Window,
    state: tauri::State<'_, DatabaseKeyRotationState>,
) -> Result<(), String> {
    assert_sensitive_command_window(&window)?;
    let mut previous = state.previous.lock().map_err(|error| error.to_string())?;
    complete_db_key_rotation_in_store(&mut previous)
}

#[tauri::command]
async fn desktop_sign_in_with_phone_number(
    input: DesktopPhoneSignInInput,
    state: tauri::State<'_, DesktopAuthRuntimeState>,
) -> Result<(), String> {
    let request_body = serde_json::to_vec(&serde_json::json!({
        "phoneNumber": input.phone_number,
        "password": input.password,
        "rememberMe": input.remember_me,
    }))
    .map_err(|error| format!("Failed to serialize desktop sign-in request: {error}"))?;

    let response = send_desktop_api_request(
        DesktopApiRequest {
            authenticated: false,
            body: Some(request_body),
            headers: HashMap::from([(
                "content-type".to_string(),
                "application/json".to_string(),
            )]),
            method: "POST".to_string(),
            multipart_files: None,
            path: "/api/auth/sign-in/phone-number".to_string(),
        },
        &state,
    )
    .await
    .map_err(DesktopApiBridgeError::into_message)?;

    if !(200..300).contains(&response.status) {
        return Err(extract_response_error_message(
            reqwest::StatusCode::from_u16(response.status)
                .unwrap_or(reqwest::StatusCode::INTERNAL_SERVER_ERROR),
            &response.body,
            "تعذر تسجيل الدخول الآن.",
        ));
    }

    let token_response = serde_json::from_slice::<DesktopTokenResponse>(&response.body)
        .map_err(|error| format!("Failed to parse desktop sign-in response: {error}"))?;
    let Some(token) = token_response.token.as_deref().and_then(normalize_token) else {
        return Err("لم يتم استلام رمز جلسة صالح من الخادم.".to_string());
    };

    persist_desktop_auth_session(Some(&token), input.remember_me, &state)
}

#[tauri::command]
async fn desktop_change_password(
    input: DesktopChangePasswordInput,
    state: tauri::State<'_, DesktopAuthRuntimeState>,
) -> Result<(), String> {
    let existing_session = resolve_active_desktop_auth_session(&state)?;
    let request_body = serde_json::to_vec(&serde_json::json!({
        "currentPassword": input.current_password,
        "newPassword": input.new_password,
        "revokeOtherSessions": input.revoke_other_sessions,
    }))
    .map_err(|error| format!("Failed to serialize desktop password-change request: {error}"))?;

    let response = send_desktop_api_request(
        DesktopApiRequest {
            authenticated: true,
            body: Some(request_body),
            headers: HashMap::from([(
                "content-type".to_string(),
                "application/json".to_string(),
            )]),
            method: "POST".to_string(),
            multipart_files: None,
            path: "/api/auth/change-password".to_string(),
        },
        &state,
    )
    .await
    .map_err(DesktopApiBridgeError::into_message)?;

    if !(200..300).contains(&response.status) {
        return Err(extract_response_error_message(
            reqwest::StatusCode::from_u16(response.status)
                .unwrap_or(reqwest::StatusCode::INTERNAL_SERVER_ERROR),
            &response.body,
            "تعذر تنفيذ العملية الآن.",
        ));
    }

    let token_response = serde_json::from_slice::<DesktopTokenResponse>(&response.body)
        .map_err(|error| format!("Failed to parse desktop password-change response: {error}"))?;

    if let Some(token) = token_response.token.as_deref().and_then(normalize_token) {
        let remember_me = existing_session
            .map(|session| session.remember_me)
            .unwrap_or(false);
        persist_desktop_auth_session(Some(&token), remember_me, &state)?;
    }

    Ok(())
}

#[tauri::command]
async fn desktop_sign_out_session(
    state: tauri::State<'_, DesktopAuthRuntimeState>,
) -> Result<(), String> {
    let _ = send_desktop_api_request(
        DesktopApiRequest {
            authenticated: true,
            body: None,
            headers: HashMap::new(),
            method: "POST".to_string(),
            multipart_files: None,
            path: "/api/auth/sign-out".to_string(),
        },
        &state,
    )
    .await;

    persist_desktop_auth_session(None, false, &state)?;
    Ok(())
}

// ─── License Tauri Commands ───────────────────────────────────────

/// Map an edition string to its Arabic label.
fn edition_label(edition: &str) -> &'static str {
    match edition {
        "enterprise" => "انتربرايز",
        "professional" => "احترافي",
        _ => "قياسي",
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LicenseInfoResponse {
    success: bool,
    edition: String,
    edition_label: String,
    customer_name: String,
    customer_email: String,
    license_type: String,
    message: String,
}

#[tauri::command]
fn activate_license(
    window: tauri::Window,
    app: AppHandle,
    key: String,
) -> Result<LicenseInfoResponse, String> {
    assert_sensitive_command_window(&window)?;
    let tuari_dir = resolve_tuari_dir(&app)?;
    let manager = crate::license::LicenseManager::initialize(&tuari_dir)
        .map_err(|e| format!("فشل تحميل مدير الترخيص: {e}"))?;

    let result = manager
        .activate_from_key(&key, &tuari_dir)
        .map_err(|e| {
            let msg = match e {
                crate::error::RustCoreError::InvalidSignature => {
                    "مفتاح الترخيص غير صالح أو تم العبث به.".to_string()
                }
                crate::error::RustCoreError::InvalidFormat => {
                    "صيغة مفتاح الترخيص غير صحيحة.".to_string()
                }
                crate::error::RustCoreError::InvalidPayload => {
                    "بيانات الترخيص غير صالحة.".to_string()
                }
                crate::error::RustCoreError::LicenseFileNotFound => {
                    "ملف الترخيص غير موجود.".to_string()
                }
                crate::error::RustCoreError::Expired => {
                    "انتهت صلاحية الترخيص.".to_string()
                }
                crate::error::RustCoreError::ClockTampered { .. } => {
                    "تعذر التحقق من تاريخ النظام.".to_string()
                }
                _ => format!("فشل التفعيل: {e}"),
            };
            msg
        })?;

    let (info, replaced) = match result {
        crate::license::ActivationResult::Activated(info) => (info, false),
        crate::license::ActivationResult::Replaced(_old, new) => (*new, true),
    };

    let label = edition_label(&info.edition);
    let restart_hint = " يرجى إعادة تشغيل التطبيق لتطبيق التغييرات.";
    let message = if replaced {
        format!("تم تحديث الترخيص إلى النسخة {label} بنجاح.{restart_hint}")
    } else {
        format!("تم تفعيل النسخة {label} بنجاح.{restart_hint}")
    };

    Ok(LicenseInfoResponse {
        success: true,
        edition: info.edition,
        edition_label: label.to_string(),
        customer_name: info.issued_to.clone(),
        customer_email: info.email.clone(),
        license_type: info.license_type,
        message,
    })
}

// ─── Update Tauri Commands ───────────────────────────────────────

#[tauri::command]
fn restart_app(app: AppHandle) {
    app.restart();
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct UpdateCheckResult {
    update_available: bool,
    latest_version: String,
    download_url: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct UpdateApplyResult {
    success: bool,
    message: String,
}

#[derive(serde::Serialize)]
struct RecentDiagnosticEvents {
    events: Vec<crate::event_sink::DiagnosticEvent>,
    status: crate::event_sink::DiagnosticStatus,
}

#[tauri::command]
fn get_recent_diagnostic_events() -> RecentDiagnosticEvents {
    let (events, status) = crate::event_sink::recent_diagnostics();
    RecentDiagnosticEvents { events, status }
}

#[tauri::command]
async fn export_support_bundle(window: tauri::Window, app: AppHandle) -> Result<serde_json::Value, String> {
    assert_sensitive_command_window(&window)?;
    use tauri_plugin_dialog::DialogExt;
    let destination = app.dialog().file().set_file_name("tuari-support.zip").add_filter("ZIP", &["zip"]).blocking_save_file();
    let Some(destination) = destination else { return Ok(serde_json::json!({"status":"cancelled"})); };
    let path = destination.into_path().map_err(|_| "Invalid destination".to_string())?;
    let root = resolve_logs_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        crate::support_bundle::save(&root, Some(&path)).map_err(|_| "Unable to save complete support bundle; choose a new filename and check retained logs")?;
        Ok(serde_json::json!({"status":"saved","savedPath":path.to_string_lossy()}))
    }).await.map_err(|_| "Support export failed".to_string())?.map_err(str::to_string)
}

#[tauri::command]
fn record_ui_failure(id: u32) {
    crate::event_sink::record_ui_failure(id);
}

#[tauri::command]
fn get_current_version() -> Result<String, String> {
    Ok(env!("CARGO_PKG_VERSION").to_string())
}

#[tauri::command]
fn check_for_updates() -> Result<UpdateCheckResult, String> {
    let provider = crate::update::GithubReleasesProvider::new("AmaraNecib", "tuari_react_hono");
    check_for_updates_with(&provider)
}

fn check_for_updates_with(provider: &dyn UpdateProvider) -> Result<UpdateCheckResult, String> {
    crate::event_sink::emit("info", "update check started", None);
    let info = provider
        .check_for_updates(env!("CARGO_PKG_VERSION"))
        .map_err(|e| {
            crate::event_sink::emit("error", "update check failed", None);
            e.to_string()
        })?;
    crate::event_sink::emit("info", "update check complete", None);
    match info {
        Some(update) => Ok(UpdateCheckResult {
            update_available: true,
            latest_version: update.version,
            download_url: update.download_url,
        }),
        None => Ok(UpdateCheckResult {
            update_available: false,
            latest_version: String::new(),
            download_url: String::new(),
        }),
    }
}

#[tauri::command]
fn apply_update(window: tauri::Window, path: String) -> Result<UpdateApplyResult, String> {
    assert_sensitive_command_window(&window)?;
    let file_path = std::path::PathBuf::from(&path);

    // Validate file exists
    if !file_path.exists() {
        return Ok(UpdateApplyResult {
            success: false,
            message: "الملف غير موجود.".to_string(),
        });
    }

    // Validate file extension
    let ext = file_path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("");
    if ext != "update" {
        return Ok(UpdateApplyResult {
            success: false,
            message: "يرجى اختيار ملف .update صالح.".to_string(),
        });
    }

    let strategy = crate::update::FullReplaceStrategy::new(&std::path::PathBuf::from("."));
    let result = strategy
        .apply_update(&file_path)
        .map_err(|e| e.to_string())?;
    Ok(UpdateApplyResult {
        success: result.success,
        message: result.message,
    })
}

// ─── License Tauri Command ────────────────────────────────────────

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct GetLicenseStatusResult {
    edition: String,
    edition_label: String,
    issued_to: String,
    email: String,
    customer_name: Option<String>,
    features: Vec<String>,
    max_users: u32,
    has_license: bool,
    is_grace_period: bool,
    is_expired: bool,
    is_locked: bool,
    valid_from: String,
    valid_until: Option<String>,
    license_type: String,
    status: String,
    days_remaining: i64,
}

#[tauri::command]
fn get_license_status(app: AppHandle) -> Result<GetLicenseStatusResult, String> {
    let tuari_dir = resolve_tuari_dir(&app)?;
    let manager = crate::license::LicenseManager::initialize(&tuari_dir)
        .map_err(|e| format!("Failed to read license: {e}"))?;

    let status = manager.status();
    let snapshot = manager.license_info();
    let status_str = match status {
        crate::license::LicenseStatus::Valid => "valid",
        crate::license::LicenseStatus::Warning => "warning",
        crate::license::LicenseStatus::Expired => "expired",
        crate::license::LicenseStatus::ExpiredGrace => "expired_grace",
        crate::license::LicenseStatus::NotYetActive => "not_yet_active",
        crate::license::LicenseStatus::Tampered => "tampered",
        crate::license::LicenseStatus::Grace => "grace",
        crate::license::LicenseStatus::Invalid => "invalid",
        crate::license::LicenseStatus::Locked => "locked",
    };

    // Cap at i32::MAX (well within JS Number.MAX_SAFE_INTEGER = 2^53-1)
    // to avoid precision loss when i64::MAX (perpetual sentinel) crosses the IPC bridge.
    let days_remaining = std::cmp::min(manager.days_remaining(), i32::MAX as i64);
    let has_license = !matches!(
        status,
        crate::license::LicenseStatus::Invalid
            | crate::license::LicenseStatus::Grace
            | crate::license::LicenseStatus::Locked
            | crate::license::LicenseStatus::Tampered
            | crate::license::LicenseStatus::NotYetActive
    );
    let is_grace_period = matches!(status, crate::license::LicenseStatus::Grace);
    let is_expired = matches!(status, crate::license::LicenseStatus::Expired | crate::license::LicenseStatus::ExpiredGrace | crate::license::LicenseStatus::Locked);
    let is_locked = matches!(status, crate::license::LicenseStatus::Locked);

    match snapshot {
        Some(info) => Ok(GetLicenseStatusResult {
            edition: info.edition.clone(),
            edition_label: edition_label(&info.edition).to_string(),
            issued_to: info.issued_to.clone(),
            email: info.email.clone(),
            customer_name: Some(info.issued_to.clone()),
            features: info.features.clone(),
            max_users: info.max_users,
            has_license,
            is_grace_period,
            is_expired,
            is_locked,
            valid_from: info.valid_from.to_rfc3339(),
            valid_until: info.valid_until.map(|dt| dt.to_rfc3339()),
            license_type: info.license_type.clone(),
            status: status_str.to_string(),
            days_remaining,
        }),
        None => Ok(GetLicenseStatusResult {
            edition: String::new(),
            edition_label: edition_label("").to_string(),
            issued_to: String::new(),
            email: String::new(),
            customer_name: None,
            features: Vec::new(),
            max_users: 0,
            has_license,
            is_grace_period,
            is_expired,
            is_locked,
            valid_from: String::new(),
            valid_until: None,
            license_type: String::new(),
            status: status_str.to_string(),
            days_remaining,
        }),
    }
}

// ─── Download Progress ────────────────────────────────────────────

/// Shared state for tracking download cancellation requests and
/// serializing in-flight downloads so concurrent invocations cannot
/// interleave writes to the same output file.
struct DownloadState {
    cancellation_requested: Mutex<bool>,
    download_in_progress: Mutex<bool>,
}

impl DownloadState {
    fn new() -> Self {
        Self {
            cancellation_requested: Mutex::new(false),
            download_in_progress: Mutex::new(false),
        }
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DownloadProgress {
    downloaded_bytes: u64,
    total_bytes: u64,
    speed_bytes_per_sec: u64,
    percentage: f64,
    status: String,
    error: Option<String>,
}

#[tauri::command]
async fn start_update_download(
    window: tauri::Window,
    url: String,
    app: AppHandle,
    state: tauri::State<'_, DownloadState>,
) -> Result<String, String> {
    assert_sensitive_command_window(&window)?;
    // Backend re-entrancy guard: reject concurrent invocations so two
    // tasks never write to the same output file or stomp on each
    // other's cancellation flag. Mirrors the frontend downloadInFlightRef
    // but lives here so direct invoke calls (DevTools, other windows,
    // tests) are also covered.
    {
        let mut in_progress = state
            .download_in_progress
            .lock()
            .map_err(|e| e.to_string())?;
        if *in_progress {
            return Err("Another download is already in progress.".to_string());
        }
        *in_progress = true;
    }

    // RAII guard that releases the in-progress flag on every exit path
    // (success, error, cancellation, panic) without needing manual
    // `let _ = ...; return ...` in every branch.
    struct InProgressGuard<'a> {
        flag: &'a Mutex<bool>,
    }
    impl Drop for InProgressGuard<'_> {
        fn drop(&mut self) {
            if let Ok(mut g) = self.flag.lock() {
                *g = false;
            }
        }
    }
    let _guard = InProgressGuard {
        flag: &state.download_in_progress,
    };

    // Reset cancellation flag for this new download.
    {
        let mut cancel = state
            .cancellation_requested
            .lock()
            .map_err(|e| e.to_string())?;
        *cancel = false;
    }

    let client = reqwest::Client::new();
    let response = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("Failed to start download: {e}"))?;

    if !response.status().is_success() {
        return Err(format!(
            "Download server returned {}",
            response.status()
        ));
    }

    let total_bytes = response.content_length().unwrap_or(0);
    let dest_dir = match resolve_portable_data_dir()? {
        Some(data_dir) => data_dir.join("runtime").join("updates"),
        None => std::env::temp_dir().join("tuari-update"),
    };
    create_dir_all(&dest_dir).map_err(|e| e.to_string())?;
    let dest_path = dest_dir.join("update-package.update");

    // Use async I/O so the Tokio worker is not blocked on disk writes
    // for the duration of the download.
    use tokio::io::AsyncWriteExt;
    let mut file = tokio::fs::File::create(&dest_path)
        .await
        .map_err(|e| e.to_string())?;

    let start_time = Instant::now();
    let mut downloaded: u64 = 0;

    use futures_util::StreamExt;
    let mut stream = response.bytes_stream();

    while let Some(chunk_result) = stream.next().await {
        let chunk = chunk_result.map_err(|e| format!("Download error: {e}"))?;
        file.write_all(&chunk).await.map_err(|e| e.to_string())?;
        downloaded += chunk.len() as u64;

        let elapsed = start_time.elapsed().as_secs_f64();
        let speed = if elapsed > 0.0 {
            (downloaded as f64 / elapsed) as u64
        } else {
            0
        };
        let percentage = if total_bytes > 0 {
            (downloaded as f64 / total_bytes as f64) * 100.0
        } else {
            0.0
        };

        app.emit(
            "download-progress",
            DownloadProgress {
                downloaded_bytes: downloaded,
                total_bytes,
                speed_bytes_per_sec: speed,
                percentage,
                status: "downloading".to_string(),
                error: None,
            },
        )
        .map_err(|e| e.to_string())?;

        // Check cancellation
        if *state
            .cancellation_requested
            .lock()
            .map_err(|e| e.to_string())?
        {
            drop(file);
            let _ = tokio::fs::remove_file(&dest_path).await;
            let _ = app.emit(
                "download-progress",
                DownloadProgress {
                    downloaded_bytes: downloaded,
                    total_bytes,
                    speed_bytes_per_sec: speed,
                    percentage,
                    status: "cancelled".to_string(),
                    error: None,
                },
            );
            return Err("Download cancelled by user.".to_string());
        }
    }

    file.flush().await.map_err(|e| e.to_string())?;

    // Note: we intentionally do NOT emit a "completed" download-progress event
    // here. Completion is signalled by the invoke return value (the file path),
    // which the frontend treats as the authoritative completion. Emitting both
    // would either duplicate UI work or create a race where the event handler
    // sets state before the invoke-return handler can attach the real filePath.

    Ok(dest_path
        .to_str()
        .ok_or_else(|| "Invalid download path.".to_string())?
        .to_string())
}

#[tauri::command]
fn cancel_update_download(
    state: tauri::State<'_, DownloadState>,
) -> Result<(), String> {
    let mut cancel = state
        .cancellation_requested
        .lock()
        .map_err(|e| e.to_string())?;
    *cancel = true;
    Ok(())
}

fn has_portable_runtime_layout(root: &Path) -> bool {
    let node_binary_name = if cfg!(target_os = "windows") {
        "node.exe"
    } else {
        "node"
    };

    root.join("bin").join(node_binary_name).exists()
        && api_sidecar_entry_path(&api_runtime_dir(root)).exists()
}

/// This installation's `<install>/bin/api-runtime` directory — the directory
/// `spawn_api_process` runs the sidecar from and the path prefix that
/// identifies our own stale child (#403).
fn api_runtime_dir(resource_dir: &Path) -> PathBuf {
    resource_dir.join("bin").join("api-runtime")
}

/// This installation's runtime directory from the app's resource directory.
/// Errors (rather than guessing) when the resource directory is unavailable,
/// so stale cleanup can fail open and leave every process alone.
fn resolve_api_runtime_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .resource_dir()
        .map(|resource_dir| api_runtime_dir(&resource_dir))
        .map_err(|error| error.to_string())
}

fn resolve_portable_data_dir() -> Result<Option<PathBuf>, String> {
    let exe_path = std::env::current_exe().map_err(|error| error.to_string())?;
    let exe_dir = exe_path
        .parent()
        .ok_or_else(|| "Failed to determine executable directory.".to_string())?;

    if has_portable_runtime_layout(exe_dir) {
        return Ok(Some(exe_dir.join("data")));
    }

    Ok(None)
}

fn resolve_tuari_dir(app: &AppHandle) -> Result<PathBuf, String> {
    if let Some(portable_data_dir) = resolve_portable_data_dir()? {
        return Ok(portable_data_dir);
    }

    let base_dir = app
        .path()
        .app_data_dir()
        .or_else(|_| app.path().app_local_data_dir())
        .map_err(|error| error.to_string())?;

    Ok(base_dir.join("Tuari"))
}

fn resolve_project_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(resolve_tuari_dir(app)?.join("projects").join("default"))
}

fn resolve_logs_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(resolve_tuari_dir(app)?.join("logs"))
}

fn resolve_legacy_project_dir(app: &AppHandle) -> Result<PathBuf, String> {
    #[cfg(target_os = "windows")]
    {
        if let Ok(public_dir) = std::env::var("PUBLIC") {
            return Ok(PathBuf::from(public_dir)
                .join("Documents")
                .join("Tuari")
                .join("projects")
                .join("default"));
        }
    }

    let base_dir = app
        .path()
        .document_dir()
        .or_else(|_| app.path().app_data_dir())
        .map_err(|error| error.to_string())?;

    Ok(base_dir.join("Tuari").join("projects").join("default"))
}

fn resolve_legacy_tuari_dir(app: &AppHandle) -> Result<Option<PathBuf>, String> {
    #[cfg(target_os = "windows")]
    {
        if let Ok(public_dir) = std::env::var("PUBLIC") {
            return Ok(Some(
                PathBuf::from(public_dir).join("Documents").join("Tuari"),
            ));
        }

        let document_dir = app
            .path()
            .document_dir()
            .map_err(|error| error.to_string())?;
        Ok(Some(document_dir.join("Tuari")))
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = app;
        Ok(None)
    }
}

fn acquire_portable_instance_lock(data_dir: &Path) -> Result<File, String> {
    let runtime_dir = data_dir.join("runtime");
    create_dir_all(&runtime_dir).map_err(|error| error.to_string())?;
    let lock_path = runtime_dir.join("portable-instance.lock");
    let file = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .open(&lock_path)
        .map_err(|error| format!("Failed to open Portable instance lock: {error}"))?;


    #[cfg(unix)]
    {
        use std::os::fd::AsRawFd;
        extern "C" {
            fn flock(fd: i32, operation: i32) -> i32;
        }
        const LOCK_EX: i32 = 2;
        const LOCK_NB: i32 = 4;
        if unsafe { flock(file.as_raw_fd(), LOCK_EX | LOCK_NB) } != 0 {
            return Err(
                "This Portable data folder is already open in another process.".to_string(),
            );
        }
        if unsafe { libc::fcntl(file.as_raw_fd(), libc::F_SETFD, 0) } == -1 {
            return Err(format!(
                "Failed to retain Portable root lock in its API child: {}",
                std::io::Error::last_os_error()
            ));
        }
    }
    #[cfg(windows)]
    {
        use std::ffi::c_void;
        use std::os::windows::io::AsRawHandle;
        #[repr(C)]
        struct Overlapped {
            internal: usize,
            internal_high: usize,
            offset: u32,
            offset_high: u32,
            event: *mut c_void,
        }
        #[link(name = "kernel32")]
        extern "system" {
            fn LockFileEx(
                handle: *mut c_void,
                flags: u32,
                reserved: u32,
                low: u32,
                high: u32,
                overlapped: *mut Overlapped,
            ) -> i32;
        }
        const LOCKFILE_EXCLUSIVE_LOCK: u32 = 0x2;
        const LOCKFILE_FAIL_IMMEDIATELY: u32 = 0x1;
        let mut overlapped = Overlapped {
            internal: 0,
            internal_high: 0,
            offset: 0,
            offset_high: 0,
            event: std::ptr::null_mut(),
        };
        if unsafe {
            LockFileEx(
                file.as_raw_handle() as *mut c_void,
                LOCKFILE_EXCLUSIVE_LOCK | LOCKFILE_FAIL_IMMEDIATELY,
                0,
                1,
                0,
                &mut overlapped,
            )
        } == 0
        {
            return Err(
                "This Portable data folder is already open in another process.".to_string(),
            );
        }
    }

    Ok(file)
}

fn resolve_private_runtime_dir(app: &AppHandle) -> Result<PathBuf, String> {
    if let Some(portable_data_dir) = resolve_portable_data_dir()? {
        return Ok(portable_data_dir.join("runtime"));
    }

    app.path()
        .app_data_dir()
        .or_else(|_| app.path().app_local_data_dir())
        .map_err(|error| error.to_string())
        .map(|path| path.join("runtime"))
}

fn resolve_secrets_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(resolve_private_runtime_dir(app)?.join("secrets"))
}

fn configure_portable_context<R: tauri::Runtime>(
    context: &mut tauri::Context<R>,
    port: u16,
) -> Result<(), String> {
    let csp = context
        .config()
        .app
        .security
        .csp
        .as_ref()
        .map(ToString::to_string)
        .ok_or_else(|| "Portable CSP must be configured".to_string())?;
    context.config_mut().app.security.csp = Some(tauri::utils::config::Csp::Policy(
        portable_csp_for_port(&csp, port)?,
    ));
    let dev_csp = context
        .config()
        .app
        .security
        .dev_csp
        .as_ref()
        .map(ToString::to_string);
    if let Some(dev_csp) = dev_csp {
        context.config_mut().app.security.dev_csp = Some(tauri::utils::config::Csp::Policy(
            portable_csp_for_port(&dev_csp, port)?,
        ));
    }
    for window in &mut context.config_mut().app.windows {
        window.create = false;
    }
    Ok(())
}

fn configure_portable_context_guarded<R: tauri::Runtime>(
    context: &mut tauri::Context<R>,
    port: u16,
    startup: &mut PortableStartupGuard,
) -> Result<(), String> {
    match configure_portable_context(context, port) {
        Ok(()) => Ok(()),
        Err(error) => {
            startup.abort();
            Err(error)
        }
    }
}

fn portable_profile_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("webview")
}

fn portable_csp_for_port(csp: &str, port: u16) -> Result<String, String> {
    if port == 0 {
        return Err("Portable API listener port must be nonzero.".to_string());
    }
    let loopback_ip = format!("http://127.0.0.1:{API_PORT}");
    let loopback_name = format!("http://localhost:{API_PORT}");
    let mut found_ip = false;
    let mut found_name = false;
    let mut selected = String::with_capacity(csp.len());

    for directive in csp.split_inclusive(';') {
        let (body, delimiter) = directive
            .strip_suffix(';')
            .map_or((directive, ""), |body| (body, ";"));
        let mut sources = body.split_whitespace();
        let Some(name) = sources.next() else {
            selected.push_str(directive);
            continue;
        };
        if name != "connect-src" {
            selected.push_str(directive);
            continue;
        }
        selected.push_str(name);
        for source in sources {
            let replacement = if source == loopback_ip {
                found_ip = true;
                format!("http://127.0.0.1:{port}")
            } else if source == loopback_name {
                found_name = true;
                format!("http://localhost:{port}")
            } else {
                source.to_string()
            };
            selected.push(' ');
            selected.push_str(&replacement);
        }
        selected.push_str(delimiter);
    }

    if !found_ip || !found_name {
        return Err("Portable CSP is missing the expected loopback API sources.".to_string());
    }
    Ok(selected)
}

fn portable_webview_store_id(data_dir: &Path) -> Result<[u8; 16], String> {
    let secret_dir = data_dir.join("runtime").join("secrets");
    #[cfg(unix)]
    create_dir_all(&secret_dir).map_err(|error| error.to_string())?;
    #[cfg(any(unix, windows))]
    restrict_dir_to_owner(&secret_dir)?;
    let path = secret_dir.join("webview-store-id");
    let value = load_or_create_secret_file(&path, 16)?;
    let mut identifier = [0_u8; 16];
    for (index, byte) in identifier.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&value[index * 2..index * 2 + 2], 16)
            .map_err(|error| format!("Invalid Portable WebView store identifier: {error}"))?;
    }
    Ok(identifier)
}

fn to_sqlite_url(path: &Path) -> String {
    let normalized = path
        .display()
        .to_string()
        .trim_start_matches(r"\\?\")
        .replace('\\', "/");
    format!("file:{normalized}")
}

fn is_valid_secret(secret: &str, byte_len: usize) -> bool {
    secret.len() == byte_len * 2 && secret.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn encode_secret(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn generate_secret(byte_len: usize) -> String {
    let mut bytes = vec![0_u8; byte_len];
    OsRng.fill_bytes(&mut bytes);
    encode_secret(&bytes)
}

/// Where a runtime secret lives at rest.
///
/// `Keyring` is the OS credential store — DPAPI on Windows, Keychain on
/// macOS, Secret Service on Linux — and is the primary store. `File` is a
/// plaintext fallback under the runtime `secrets/` directory, selected only
/// when the OS store is unavailable (e.g. headless Linux without a keyring
/// daemon); the directory and files are created owner-only so they are not
/// readable by other OS users.
enum SecretStore {
    Keyring { service: String },
    File { dir: PathBuf },
}

impl SecretStore {
    fn keyring(service: &str) -> Self {
        SecretStore::Keyring {
            service: service.to_string(),
        }
    }

    fn file(dir: PathBuf) -> Self {
        SecretStore::File { dir }
    }

    /// Whether the OS credential store actually responds. Probed once at
    /// startup to pick between the OS store and the plaintext fallback.
    fn is_usable(&self) -> bool {
        match self {
            SecretStore::File { .. } => true,
            SecretStore::Keyring { .. } => self.read("probe").is_ok(),
        }
    }

    fn entry(&self, account: &str) -> Result<keyring::Entry, String> {
        match self {
            SecretStore::Keyring { service } => keyring::Entry::new(service, account).map_err(
                |error| format!("Failed to open the desktop secrets store: {error}"),
            ),
            SecretStore::File { .. } => {
                unreachable!("the plaintext fallback store has no keyring entry")
            }
        }
    }

    fn read(&self, account: &str) -> Result<Option<String>, String> {
        match self {
            SecretStore::Keyring { .. } => match self.entry(account)?.get_password() {
                Ok(secret) => Ok(Some(secret)),
                Err(keyring::Error::NoEntry) => Ok(None),
                Err(error) => Err(format!(
                    "Failed to read secret '{account}' from the OS store: {error}"
                )),
            },
            SecretStore::File { dir } => {
                let path = dir.join(account);
                match read_to_string(&path) {
                    Ok(secret) => Ok(Some(secret)),
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
                    Err(error) => Err(format!(
                        "Failed to read secret file '{}': {error}",
                        path.display()
                    )),
                }
            }
        }
    }

    fn write(&self, account: &str, secret: &str) -> Result<(), String> {
        match self {
            SecretStore::Keyring { .. } => self.entry(account)?.set_password(secret).map_err(
                |error| format!("Failed to store secret '{account}' in the OS store: {error}"),
            ),
            SecretStore::File { dir } => write_secret_file(&dir.join(account), secret),
        }
    }

    /// Delete a secret (no-op when the entry does not exist).
    fn delete(&self, account: &str) -> Result<(), String> {
        match self {
            SecretStore::Keyring { .. } => match self.entry(account)?.delete_credential() {
                Ok(()) => Ok(()),
                Err(keyring::Error::NoEntry) => Ok(()),
                Err(error) => Err(format!(
                    "Failed to delete secret '{account}' from the OS store: {error}"
                )),
            },
            SecretStore::File { dir } => {
                let path = dir.join(account);
                match remove_file(&path) {
                    Ok(()) => Ok(()),
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
                    Err(error) => Err(format!(
                        "Failed to delete secret file '{}': {error}",
                        path.display()
                    )),
                }
            }
        }
    }
}

fn write_secret_file(path: &Path, secret: &str) -> Result<(), String> {
    #[cfg(windows)]
    return portable_acl::write_secret_file(path, secret);

    #[cfg(not(windows))]
    write(path, format!("{secret}\n"))
        .map_err(|error| format!("Failed to write secret file '{}': {error}", path.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600)).map_err(
            |error| {
                format!(
                    "Failed to restrict secret file permissions '{}': {error}",
                    path.display()
                )
            },
        )?;
    }
    Ok(())
}

/// Restrict a directory to the current user (0700) so a plaintext secret
/// fallback is never readable by other OS users.
#[cfg(unix)]
fn restrict_dir_to_owner(dir: &Path) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))
        .map_err(|error| format!("Failed to restrict secrets directory permissions: {error}"))
}

#[cfg(target_os = "windows")]
fn restrict_dir_to_owner(dir: &Path) -> Result<(), String> {
    portable_acl::restrict_dir_to_owner(dir)
}

fn load_or_create_secret_file(file_path: &Path, byte_len: usize) -> Result<String, String> {
    if let Ok(existing_secret) = read_to_string(file_path) {
        let secret = existing_secret.trim();
        if is_valid_secret(secret, byte_len) {
            return Ok(secret.to_string());
        }
    }

    let secret = generate_secret(byte_len);
    write_secret_file(file_path, &secret)?;
    Ok(secret)
}

/// Adopt a legacy plaintext secret file into the store, then delete the
/// plaintext copy. Returns `Ok(None)` when no adoptable legacy file exists.
/// Only meaningful for the OS store (the plaintext fallback file IS the
/// store, so there is nothing to migrate).
fn migrate_legacy_secret_file(
    store: &SecretStore,
    account: &str,
    byte_len: usize,
    fallback_dir: &Path,
) -> Result<Option<String>, String> {
    let file_path = fallback_dir.join(account);
    if let Ok(existing) = read_to_string(&file_path) {
        let secret = existing.trim();
        if is_valid_secret(secret, byte_len) {
            store.write(account, secret)?;
            let _ = remove_file(&file_path);
            return Ok(Some(secret.to_string()));
        }
    }
    Ok(None)
}

/// Load (or create) a runtime secret, preferring the OS credential store.
///
/// Order of preference:
/// 1. An existing entry in the OS store (validated; the legacy plaintext
///    copy, if any, is best-effort removed).
/// 2. A legacy plaintext file in `fallback_dir` — adopted into the OS store
///    and then deleted (migration for pre-#273 installs).
/// 3. A freshly generated secret persisted in the OS store.
///
/// When the store is the plaintext fallback itself, the file simply is the
/// store (no migration, no deletion). If the OS store becomes unavailable
/// mid-flight, the owner-only plaintext file is used so the app still starts.
fn load_or_create_secret(
    store: &SecretStore,
    account: &str,
    byte_len: usize,
    fallback_dir: &Path,
) -> Result<String, String> {
    let file_path = fallback_dir.join(account);

    if matches!(store, SecretStore::File { .. }) {
        return load_or_create_secret_file(&file_path, byte_len);
    }

    match store.read(account) {
        Ok(Some(existing)) => {
            let secret = existing.trim();
            if is_valid_secret(secret, byte_len) {
                // Best-effort cleanup of the pre-#273 plaintext copy.
                let _ = remove_file(&file_path);
                return Ok(secret.to_string());
            }
            // Foreign/corrupt value in the store — regenerate below.
        }
        Ok(None) => {
            // Migration: a legacy plaintext file may hold the current secret.
            if let Some(secret) =
                migrate_legacy_secret_file(store, account, byte_len, fallback_dir)?
            {
                return Ok(secret);
            }
        }
        Err(_error) => {
            // OS store unavailable — fall back to the owner-only file.
            return load_or_create_secret_file(&file_path, byte_len);
        }
    }

    let secret = generate_secret(byte_len);
    match store.write(account, &secret) {
        Ok(()) => Ok(secret),
        Err(error) => {
            eprintln!(
                "[tuari] OS secret store unavailable; falling back to plaintext file storage: {error}"
            );
            write_secret_file(&file_path, &secret)?;
            Ok(secret)
        }
    }
}

/// Resolve the runtime secret store: the OS credential store (DPAPI /
/// Keychain / Secret Service) when usable, otherwise the owner-only
/// plaintext directory under the runtime secrets dir. Shared by
/// `load_runtime_secrets` and the DB-key rotation commands so they operate
/// on the SAME store instance.
fn select_secret_store(
    portable_data_dir: Option<PathBuf>,
    installed_secrets_dir: PathBuf,
    keyring_is_usable: impl FnOnce() -> bool,
) -> SecretStore {
    if let Some(portable_data_dir) = portable_data_dir {
        return SecretStore::file(portable_data_dir.join("runtime").join("secrets"));
    }

    if keyring_is_usable() {
        SecretStore::keyring(SECRETS_KEYRING_SERVICE)
    } else {
        SecretStore::file(installed_secrets_dir)
    }
}

fn resolve_secret_store(app: &AppHandle) -> Result<SecretStore, String> {
    // Decide Portable mode before creating or probing any OS credential entry.
    let portable_data_dir = resolve_portable_data_dir()?;
    let secrets_dir = resolve_secrets_dir(app)?;
    // Only Portable file secrets require a protected filesystem DACL on Windows;
    // installed mode continues to use its existing keyring-first selection.
    #[cfg(unix)]
    {
        create_dir_all(&secrets_dir).map_err(|error| error.to_string())?;
        restrict_dir_to_owner(&secrets_dir)?;
    }
    #[cfg(windows)]
    if portable_data_dir.is_some() {
        restrict_dir_to_owner(&secrets_dir)?;
    }

    Ok(select_secret_store(portable_data_dir, secrets_dir, || {
        SecretStore::keyring(SECRETS_KEYRING_SERVICE).is_usable()
    }))
}

fn reject_existing_portable_database_without_local_key(
    store: &SecretStore,
    database_paths: &[PathBuf],
    encrypted_database: bool,
) -> Result<(), String> {
    if !encrypted_database {
        return Ok(());
    }
    let Some(database_path) = database_paths.iter().find(|path| path.exists()) else {
        return Ok(());
    };
    if !matches!(store, SecretStore::File { .. }) {
        return Ok(());
    }

    let local_key = store.read(APP_DB_KEY_ACCOUNT)?;
    if local_key
        .as_deref()
        .is_some_and(|secret| is_valid_secret(secret.trim(), APP_DB_KEY_BYTES))
    {
        return Ok(());
    }

    Err(format!(
        "This Portable data folder contains an existing database but no valid local database key. The database was left unchanged. Use the supported migration process before opening this data folder: {}",
        database_path.display()
    ))
}

fn load_portable_runtime_secrets(
    data_dir: &Path,
    encrypted_database: bool,
) -> Result<RuntimeSecrets, String> {
    let secrets_dir = data_dir.join("runtime").join("secrets");
    #[cfg(unix)]
    {
        create_dir_all(&secrets_dir).map_err(|error| error.to_string())?;
        restrict_dir_to_owner(&secrets_dir)?;
    }
    #[cfg(windows)]
    restrict_dir_to_owner(&secrets_dir)?;

    let store = SecretStore::file(secrets_dir.clone());
    let project_dir = data_dir.join("projects").join("default");
    let database_paths =
        ["tuari.sqlite", "auth.sqlite", "app.sqlite"].map(|name| project_dir.join(name));
    reject_existing_portable_database_without_local_key(
        &store,
        &database_paths,
        encrypted_database,
    )?;

    let better_auth_secret = load_or_create_secret(
        &store,
        BETTER_AUTH_SECRET_ACCOUNT,
        BETTER_AUTH_SECRET_BYTES,
        &secrets_dir,
    )?;
    let app_db_key =
        load_or_create_secret(&store, APP_DB_KEY_ACCOUNT, APP_DB_KEY_BYTES, &secrets_dir)?;

    Ok(RuntimeSecrets {
        better_auth_secret,
        app_db_key,
    })
}

fn load_runtime_secrets(app: &AppHandle) -> Result<RuntimeSecrets, String> {
    let store = resolve_secret_store(app)?;
    let secrets_dir = resolve_secrets_dir(app)?;
    if let Some(portable_data_dir) = resolve_portable_data_dir()? {
        let project_dir = resolve_project_dir(app)?;
        let database_paths =
            ["tuari.sqlite", "auth.sqlite", "app.sqlite"].map(|name| project_dir.join(name));
        let encrypted_database = crate::license::LicenseManager::initialize(&portable_data_dir)
            .map_or(true, |manager| manager.has_feature("encrypted_db"));
        reject_existing_portable_database_without_local_key(
            &store,
            &database_paths,
            encrypted_database,
        )?;
    }

    let better_auth_secret = load_or_create_secret(
        &store,
        BETTER_AUTH_SECRET_ACCOUNT,
        BETTER_AUTH_SECRET_BYTES,
        &secrets_dir,
    )?;

    let app_db_key =
        load_or_create_secret(&store, APP_DB_KEY_ACCOUNT, APP_DB_KEY_BYTES, &secrets_dir)?;

    Ok(RuntimeSecrets {
        better_auth_secret,
        app_db_key,
    })
}

fn ensure_file_exists(file_path: &Path) -> Result<(), String> {
    if file_path.exists() {
        return Ok(());
    }

    File::create(file_path).map_err(|error| error.to_string())?;
    Ok(())
}

fn migrate_legacy_db_if_needed(
    current_path: &Path,
    legacy_path: &Path,
) -> Result<(), String> {
    if current_path.exists() || !legacy_path.exists() {
        return Ok(());
    }

    copy(legacy_path, current_path).map_err(|error| error.to_string())?;
    Ok(())
}

fn copy_file_if_missing(source_path: &Path, destination_path: &Path) -> Result<(), String> {
    if destination_path.exists() {
        return Ok(());
    }

    if let Some(parent_dir) = destination_path.parent() {
        create_dir_all(parent_dir).map_err(|error| error.to_string())?;
    }

    copy(source_path, destination_path).map_err(|error| error.to_string())?;
    Ok(())
}

fn copy_allowlisted_legacy_runtime_files_if_missing(
    legacy_root: &Path,
    current_root: &Path,
) -> Result<(), String> {
    const ALLOWLIST: &[&[&str]] = &[
        &["projects", "default", "tuari.sqlite"],
        &["projects", "default", "auth.sqlite"],
        &["projects", "default", "app.sqlite"],
    ];

    for relative_segments in ALLOWLIST {
        let source_path = relative_segments
            .iter()
            .fold(legacy_root.to_path_buf(), |path, segment| {
                path.join(segment)
            });

        if !source_path.exists() {
            continue;
        }

        let destination_path = relative_segments
            .iter()
            .fold(current_root.to_path_buf(), |path, segment| {
                path.join(segment)
            });

        copy_file_if_missing(&source_path, &destination_path)?;
    }

    Ok(())
}

fn migrate_legacy_runtime_tree_if_needed(app: &AppHandle) -> Result<(), String> {
    let current_root = resolve_tuari_dir(app)?;
    let Some(legacy_root) = resolve_legacy_tuari_dir(app)? else {
        return Ok(());
    };

    if current_root == legacy_root || !legacy_root.exists() {
        return Ok(());
    }

    copy_allowlisted_legacy_runtime_files_if_missing(&legacy_root, &current_root)
}

fn ensure_runtime_files(app: &AppHandle) -> Result<(PathBuf, PathBuf, PathBuf), String> {
    migrate_legacy_runtime_tree_if_needed(app)?;

    let project_dir = resolve_project_dir(app)?;
    let logs_dir = resolve_logs_dir(app)?;
    create_dir_all(&project_dir).map_err(|error| error.to_string())?;
    let _ = create_dir_all(&logs_dir);

    let auth_db_path = project_dir.join("tuari.sqlite");
    let app_db_path = project_dir.join("tuari.sqlite");
    let server_log_path = logs_dir.join("api-server.log");
    let legacy_project_dir = resolve_legacy_project_dir(app)?;
    let legacy_auth_db_path = legacy_project_dir.join("auth.sqlite");
    let legacy_app_db_path = legacy_project_dir.join("app.sqlite");
    let local_legacy_auth_db_path = project_dir.join("auth.sqlite");
    let local_legacy_app_db_path = project_dir.join("app.sqlite");

    migrate_legacy_db_if_needed(&auth_db_path, &local_legacy_auth_db_path)?;
    migrate_legacy_db_if_needed(&auth_db_path, &legacy_auth_db_path)?;
    migrate_legacy_db_if_needed(&app_db_path, &local_legacy_app_db_path)?;
    migrate_legacy_db_if_needed(&app_db_path, &legacy_app_db_path)?;

    ensure_file_exists(&auth_db_path)?;
    // Log storage failure must not prevent the application from starting.

    Ok((auth_db_path, app_db_path, server_log_path))
}

fn resolve_attachments_root(app_db_path: &Path) -> PathBuf {
    app_db_path
        .parent()
        .map(|parent| parent.join("attachments").join("invoices"))
        .unwrap_or_else(|| PathBuf::from("attachments").join("invoices"))
}



/// Map a `LicenseManager::initialize` failure to the `TUARI_LICENSE_STATUS`
/// string the API sidecar understands (see
/// `apps/api/src/infrastructure/license.ts::LICENSE_STATUSES`).
///
/// `ClockTampered` is the only failure the shell can attribute to a specific
/// cause, so it is the only one that becomes `suspicious` (the API's message
/// tells the user to correct the system clock). Every other failure — a
/// malformed, tampered, or unreadable `license.lic`, a crypto error, an IO
/// error — is an opaque verification failure and fails closed as `unknown`,
/// matching the API's default for a missing value. #399.
fn license_status_for_error(error: &crate::error::RustCoreError) -> &'static str {
    match error {
        crate::error::RustCoreError::ClockTampered { .. } => "suspicious",
        _ => "unknown",
    }
}

/// Structured `TUARI_LICENSE_*` env block emitted when
/// `LicenseManager::initialize` fails.
///
/// Mirrors the neutral defaults `getLicenseInfo` assumes when a variable is
/// absent (`standard` edition, no features, unlimited seats, no customer, no
/// expiry) so the sidecar sees the same shape it already handles — but sets
/// `TUARI_LICENSE_STATUS` explicitly to the failure reason instead of leaving
/// it unset. Before #399 the whole block was omitted on this path, so a corrupt
/// `license.lic` and a tampered clock both surfaced as an opaque
/// "license not verified" lock.
fn license_failure_env_map(error: &crate::error::RustCoreError) -> HashMap<String, String> {
    HashMap::from([
        ("TUARI_LICENSE_EDITION".to_string(), "standard".to_string()),
        ("TUARI_LICENSE_FEATURES".to_string(), String::new()),
        ("TUARI_LICENSE_MAX_USERS".to_string(), "0".to_string()),
        ("TUARI_LICENSE_CUSTOMER".to_string(), "null".to_string()),
        ("TUARI_LICENSE_EXPIRES_AT".to_string(), String::new()),
        (
            "TUARI_LICENSE_STATUS".to_string(),
            license_status_for_error(error).to_string(),
        ),
    ])
}



#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // This partial redesign must not enter legacy Portable preparation, which
    // opens profile/license/key/log/DB state before API-owned exclusion. Keep
    // installed behavior separate until TrustedPortableRoot and provisioning
    // replace that path. Path selection here reads no application state.
    if resolve_portable_data_dir()
        .expect("Failed to determine Portable storage context")
        .is_some()
    {
        panic!("Portable startup unavailable: trusted-root validation and two-phase provisioning are not implemented. Application state was left unchanged.");
    }
    let mut context = tauri::generate_context!();
    let mut prestarted_portable_guard = None;
    let mut portable_instance_lock = None;
    if let Some(data_dir) = resolve_portable_data_dir()
        .expect("Failed to determine Portable storage context")
    {
        portable_instance_lock = Some(
            acquire_portable_instance_lock(&data_dir)
                .expect("Portable data folder is already active or cannot be locked"),
        );
        let profile_dir = portable_profile_dir(&data_dir);
        #[cfg(unix)]
        {
            create_dir_all(&profile_dir).expect("Portable WebView profile directory is not writable");
            restrict_dir_to_owner(&profile_dir)
                .expect("Portable WebView profile permissions could not be restricted");
        }
        #[cfg(windows)]
        restrict_dir_to_owner(&profile_dir)
            .expect("Portable WebView profile ACL could not be secured");
        #[cfg(target_os = "macos")]
        PORTABLE_WEBVIEW_STORE_ID
            .set(
                portable_webview_store_id(&data_dir)
                    .expect("Portable WebView data store identifier is unavailable"),
            )
            .expect("Portable WebView store identifier was initialized more than once");
        let executable_dir = std::env::current_exe()
            .ok()
            .and_then(|path| path.parent().map(Path::to_path_buf))
            .expect("portable executable directory is unavailable");
        let (child, job, port) = api_runtime::spawn_portable_api_process(&executable_dir, &data_dir)
            .expect("Portable API failed to start safely");
        let mut startup =
            PortableStartupGuard::with_job(child, portable_instance_lock.take(), job);
        RUNTIME_API_PORT
            .set(port)
            .expect("Portable API port was initialized more than once");

        configure_portable_context_guarded(&mut context, port, &mut startup)
            .expect("Portable window security configuration failed");
        prestarted_portable_guard = Some(startup);
    }

    tauri::Builder::default()
        .manage(ApiRuntime::with_portable_guard(prestarted_portable_guard))
        .plugin(tauri_plugin_dialog::init())
        .manage(DownloadState::new())
        .manage(AppReadyState::new())
        .invoke_handler(tauri::generate_handler![
            get_runtime_config,
            desktop_api_request,
            rotate_db_key,
            restore_db_key,
            complete_db_key_rotation,
            desktop_sign_in_with_phone_number,
            desktop_change_password,
            desktop_sign_out_session,
            activate_license,
            get_license_status,
            check_for_updates,
            apply_update,
            get_current_version,
            get_recent_diagnostic_events,
            export_support_bundle,
            record_ui_failure,
            start_update_download,
            cancel_update_download,
            restart_app,
            app_ready
        ])
        .setup(|app| {
            if let Some(data_dir) = resolve_portable_data_dir()? {
                let profile_dir = portable_profile_dir(&data_dir);
                for window_config in &app.config().app.windows {
                    let mut builder =
                        tauri::WebviewWindowBuilder::from_config(app.handle(), window_config)?
                            .data_directory(profile_dir.clone());
                    #[cfg(target_os = "macos")]
                    {
                        let store_id = PORTABLE_WEBVIEW_STORE_ID
                            .get()
                            .ok_or("Portable WebView store identifier is missing")?;
                        builder = builder.data_store_identifier(*store_id);
                    }
                    builder.build()?;
                }
            }
            app.manage(DesktopAuthRuntimeState {
                session: Mutex::new(None),
                persistent_token_store: resolve_desktop_auth_store(app.handle())?,
            });
            match resolve_logs_dir(app.handle()) {
                Ok(root) => crate::event_sink::initialize(root),
                Err(_) => eprintln!("Local logging degraded: cannot resolve log directory"),
            }
            // The DB-key rotation commands operate on the same secret store the
            // API sidecar's APP_DB_KEY comes from, so a rotation stays in sync
            // with what the next spawned process will read.
            let rotation_store = resolve_secret_store(app.handle())?;
            app.manage(DatabaseKeyRotationState {
                store: rotation_store,
                previous: Mutex::new(None),
            });

            app.state::<ApiRuntime>().start(app.handle())?;

            // Splashscreen fallback watcher: if the frontend never signals
            // `app_ready` (webview JS crash, hung first load), force-reveal
            // the main window after a grace period so the user is never
            // stuck on the splashscreen.
            let app_handle = app.handle().clone();
            let app_started_at = Instant::now();
            std::thread::spawn(move || loop {
                let ready = app_handle
                    .state::<AppReadyState>()
                    .is_ready()
                    .unwrap_or(false);
                let splashscreen_open = app_handle
                    .get_webview_window(SPLASHSCREEN_WINDOW_LABEL)
                    .is_some();

                // Reveal when the frontend signalled ready, when the
                // splashscreen was closed manually while not ready, or when
                // the fallback delay elapsed with no signal. The ready flag
                // is only PROVISIONAL — `app_ready` rolls it back if its own
                // reveal fails — so it is never treated as proof of success.
                // Only a successful reveal terminates the watcher; a failed
                // one (e.g. main_window.show() error) keeps the recovery
                // responsibility and retries after the poll interval.
                let reveal_now = ready
                    || !splashscreen_open
                    || should_force_reveal_main_window(ready, app_started_at.elapsed());
                if reveal_now && reveal_main_window(&app_handle).is_ok() {
                    return;
                }

                std::thread::sleep(Duration::from_secs(1));
            });

            Ok(())
        })
        .build(context)
        .expect("error while building tauri application")
        .run(|app, event| {
            if matches!(event, RunEvent::ExitRequested { .. } | RunEvent::Exit) {
                crate::event_sink::emit("info", "shutdown", None);
                kill_api(app);
            }
        });
}

fn kill_api(app: &AppHandle) {
    app.state::<ApiRuntime>().stop();
}

#[cfg(test)]
mod tests {
    #[test]
    fn update_caller_records_success_and_failure() {
        struct Provider(bool);
        impl crate::update::UpdateProvider for Provider {
            fn check_for_updates(&self, _: &str) -> Result<Option<crate::update::UpdateInfo>, crate::error::RustCoreError> {
                if self.0 { Err(crate::error::RustCoreError::Internal("offline".into())) } else { Ok(None) }
            }
            fn download_update(&self, _: &crate::update::UpdateInfo, _: &std::path::Path) -> Result<(), crate::error::RustCoreError> { unreachable!() }
        }
        let events = crate::event_sink::capture_events(|| {
            assert!(!super::check_for_updates_with(&Provider(false)).unwrap().update_available);
            assert!(super::check_for_updates_with(&Provider(true)).is_err());
        });
        assert!(events.iter().any(|e| e["message"] == "update check started" && e["severity"] == "info" && e["lifecycle"] == true));
        assert!(events.iter().any(|e| e["message"] == "update check complete" && e["severity"] == "info" && e["lifecycle"] == true));
        assert!(events.iter().any(|e| e["message"] == "update check failed" && e["severity"] == "error"));
    }
    use super::{
        acquire_portable_instance_lock, api_sidecar_entry_path, clear_app_ready,
        complete_db_key_rotation_in_store, configure_api_child_environment,
        configure_portable_context, copy_allowlisted_legacy_runtime_files_if_missing,
        encode_secret, has_portable_runtime_layout, is_allowed_desktop_bridge_path,
        is_api_sidecar_command_line, is_sensitive_command_window_allowed, is_valid_secret,
        license_failure_env_map, license_status_for_error, load_or_create_secret,
        load_portable_runtime_secrets,
        mark_app_ready_if_first, matches_inventory_attachment_download_path,
        matches_inventory_attachment_upload_path, migrate_legacy_secret_file, normalize_token,
        portable_csp_for_port, portable_profile_dir, reject_existing_portable_database_without_local_key,
        restore_db_key_in_store, rotate_db_key_in_store, runtime_api_base_url,
        select_secret_store, should_force_reveal_main_window,
        strip_windows_extended_path_prefix, AppReadyState, DesktopApiBridgeError, SecretStore,
        APP_DB_KEY_ACCOUNT, BETTER_AUTH_SECRET_ACCOUNT, BETTER_AUTH_SECRET_BYTES,
        APP_DB_KEY_BYTES, DESKTOP_API_BRIDGE_ERROR_KIND, DESKTOP_AUTH_ACCOUNT,
        SPLASHSCREEN_FALLBACK_REVEAL_DELAY,
    };
    use std::fs::{create_dir_all, remove_dir_all};
    use std::path::PathBuf;
    use std::process::Command;
    use std::time::{Duration, SystemTime, UNIX_EPOCH};

    use crate::error::RustCoreError;

    #[test]
    fn api_temp_directory_is_created_writable_and_reusable() {
        let root = unique_temp_dir();
        let path = super::prepare_api_temp_directory(&root).expect("prepare temp");
        assert_eq!(path, std::fs::canonicalize(root.join("temp")).unwrap());
        std::fs::write(path.join("sqlite-probe"), b"writable").unwrap();
        assert_eq!(
            std::fs::read(path.join("sqlite-probe")).unwrap(),
            b"writable"
        );
        std::fs::write(path.join(".write-probe"), b"stale probe owned by another launch").unwrap();
        assert_eq!(super::prepare_api_temp_directory(&root).unwrap(), path);
        assert_eq!(std::fs::read_dir(&path).unwrap().count(), 2);
        remove_dir_all(root).unwrap();
    }

    #[test]
    fn api_temp_directory_refuses_a_file() {
        let root = unique_temp_dir();
        create_dir_all(&root).unwrap();
        std::fs::write(root.join("temp"), b"do not replace").unwrap();
        let error = super::prepare_api_temp_directory(&root).unwrap_err();
        assert!(error.contains("API temporary directory"), "{error}");
        assert_eq!(std::fs::read(root.join("temp")).unwrap(), b"do not replace");
        remove_dir_all(root).unwrap();
    }

    #[test]
    fn api_temp_environment_is_explicit_in_both_modes() {
        let root = unique_temp_dir();
        let path = super::prepare_api_temp_directory(&root).unwrap();
        for development in [true, false] {
            let mut command = Command::new(std::env::current_exe().unwrap());
            command.env("TUARI_TEST_SECRET", "must-not-cross");
            configure_api_child_environment(&mut command, development, &path);
            let env: std::collections::HashMap<_, _> = command.get_envs().collect();
            for key in ["TEMP", "TMP", "SQLITE_TMPDIR"] {
                assert_eq!(
                    env.get(std::ffi::OsStr::new(key)),
                    Some(&Some(path.as_os_str()))
                );
            }
            assert!(!env.contains_key(std::ffi::OsStr::new("TUARI_TEST_SECRET")));
            command
                .args(["--exact", "tests::environment_probe_child", "--nocapture"])
                .env("TUARI_ENV_PROBE", "1")
                .env("TUARI_EXPECTED_TEMP", &path);
            let output = command.output().unwrap();
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
            assert!(String::from_utf8_lossy(&output.stdout).contains("SECRET_PRESENT=false"));
        }
        remove_dir_all(root).unwrap();
    }

    #[test]
    fn development_api_process_can_resolve_node_through_host_path() {
        let mut command = if cfg!(target_os = "windows") {
            let system_root = std::env::var_os("SystemRoot").expect("Windows SystemRoot");
            let mut command =
                Command::new(PathBuf::from(system_root).join("System32").join("cmd.exe"));
            command.args(["/d", "/c", "node --version"]);
            command
        } else {
            let mut command = Command::new("/bin/sh");
            command.args(["-c", "node --version"]);
            command
        };
        let root = unique_temp_dir();
        let temp_dir = super::prepare_api_temp_directory(&root).unwrap();
        configure_api_child_environment(&mut command, true, &temp_dir);

        let output = command.output().expect("launch node lookup probe");
        assert!(
            output.status.success(),
            "development child could not resolve node: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        assert!(String::from_utf8_lossy(&output.stdout)
            .trim()
            .starts_with('v'));
    }

    #[test]
    fn production_api_process_does_not_inherit_arbitrary_parent_secrets() {
        let mut command = Command::new(std::env::current_exe().expect("test executable"));
        command
            .args(["--exact", "tests::environment_probe_child", "--nocapture"])
            .env("PATH", "production-path-must-not-cross")
            .env("TUARI_TEST_SECRET", "parent-secret-must-not-cross");
        let root = unique_temp_dir();
        let temp_dir = super::prepare_api_temp_directory(&root).unwrap();
        configure_api_child_environment(&mut command, false, &temp_dir);
        command
            .env("TUARI_ENV_PROBE", "1")
            .env("TUARI_EXPECTED_TEMP", &temp_dir);

        let output = command.output().expect("launch isolated environment probe");
        assert!(output.status.success(), "environment probe child failed");
        let stdout = String::from_utf8_lossy(&output.stdout);
        assert!(
            stdout.contains("PATH_PRESENT=false"),
            "unexpected child PATH: {stdout}"
        );
        assert!(
            stdout.contains("SECRET_PRESENT=false"),
            "parent secret leaked: {stdout}"
        );
    }

    #[test]
    fn environment_probe_child() {
        if std::env::var_os("TUARI_ENV_PROBE").is_none() {
            return;
        }
        let expected = std::env::var_os("TUARI_EXPECTED_TEMP").unwrap();
        for key in ["TEMP", "TMP", "SQLITE_TMPDIR"] {
            assert_eq!(std::env::var_os(key), Some(expected.clone()));
        }
        let probe = PathBuf::from(expected).join("child-writable");
        std::fs::write(&probe, b"child").unwrap();
        std::fs::remove_file(probe).unwrap();
        println!("PATH_PRESENT={}", std::env::var_os("PATH").is_some());
        println!(
            "SECRET_PRESENT={}",
            std::env::var_os("TUARI_TEST_SECRET").is_some()
        );
    }

    fn unique_temp_dir() -> PathBuf {
        let unique_suffix = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system time before unix epoch")
            .as_nanos();
        std::env::temp_dir().join(format!("tuari-runtime-secrets-{unique_suffix}"))
    }

    #[test]
    fn maps_every_initialize_failure_to_an_explicit_license_status() {
        // The two categories from #399: clock inconsistency is the one failure
        // the shell can attribute (`suspicious`); every other failure is an
        // opaque verification failure that fails closed as `unknown`.
        let cases: Vec<(RustCoreError, &str)> = vec![
            (
                RustCoreError::ClockTampered {
                    estimated_time: chrono::Utc::now(),
                    reason: "system clock moved backwards".to_string(),
                },
                "suspicious",
            ),
            (RustCoreError::InvalidFormat, "unknown"),
            (RustCoreError::InvalidPayload, "unknown"),
            (RustCoreError::InvalidSignature, "unknown"),
            (RustCoreError::LicenseFileNotFound, "unknown"),
            (RustCoreError::Expired, "unknown"),
            (
                RustCoreError::CryptoError("verify failed".to_string()),
                "unknown",
            ),
            (RustCoreError::Internal("unexpected".to_string()), "unknown"),
            (
                RustCoreError::ActivationFailed("bad key".to_string()),
                "unknown",
            ),
            (
                RustCoreError::InsufficientDiskSpace {
                    required: 10,
                    available: 1,
                },
                "unknown",
            ),
            (
                RustCoreError::IoError(Box::new(std::io::Error::new(
                    std::io::ErrorKind::PermissionDenied,
                    "license.lic is unreadable",
                ))),
                "unknown",
            ),
        ];

        for (error, expected) in cases {
            assert_eq!(
                license_status_for_error(&error),
                expected,
                "unexpected status for {error:?}"
            );
        }
    }

    #[test]
    fn failed_init_env_map_contains_an_explicit_status_not_an_omitted_block() {
        // A corrupt license.lic: previously the whole TUARI_LICENSE_* block was
        // dropped, so the API saw no status at all. It must now be present,
        // explicit, and non-blank.
        let error = RustCoreError::InvalidFormat;
        let env_map = license_failure_env_map(&error);

        let status = env_map
            .get("TUARI_LICENSE_STATUS")
            .expect("failure env map must set TUARI_LICENSE_STATUS explicitly");
        assert!(!status.trim().is_empty(), "status must not be blank");
        assert_eq!(status, "unknown");

        // The rest of the block carries the neutral defaults the API already
        // assumes when a variable is absent (getLicenseInfo).
        assert_eq!(
            env_map.get("TUARI_LICENSE_EDITION").map(String::as_str),
            Some("standard")
        );
        assert_eq!(
            env_map.get("TUARI_LICENSE_FEATURES").map(String::as_str),
            Some("")
        );
        assert_eq!(
            env_map.get("TUARI_LICENSE_MAX_USERS").map(String::as_str),
            Some("0")
        );
        assert_eq!(
            env_map.get("TUARI_LICENSE_CUSTOMER").map(String::as_str),
            Some("null")
        );
        assert_eq!(
            env_map.get("TUARI_LICENSE_EXPIRES_AT").map(String::as_str),
            Some("")
        );

        // A tampered clock is the one failure that is attributed, not opaque.
        let clock_map = license_failure_env_map(&RustCoreError::ClockTampered {
            estimated_time: chrono::Utc::now(),
            reason: "clock moved backwards".to_string(),
        });
        assert_eq!(
            clock_map.get("TUARI_LICENSE_STATUS").map(String::as_str),
            Some("suspicious")
        );
    }

    #[test]
    fn serializes_bridge_failure_phases_for_the_web_classifier() {
        let pre_delivery = serde_json::to_value(DesktopApiBridgeError::pre_delivery(
            "connection refused",
        ))
        .expect("serialize pre-delivery error");
        assert_eq!(
            pre_delivery["desktopBridge"]["kind"],
            DESKTOP_API_BRIDGE_ERROR_KIND
        );
        assert_eq!(pre_delivery["desktopBridge"]["phase"], "pre-delivery");

        let response_body = serde_json::to_value(DesktopApiBridgeError::response_body_read(
            "response body read failed",
        ))
        .expect("serialize response-body error");
        assert_eq!(
            response_body["desktopBridge"]["phase"],
            "response-body-read"
        );

        let unknown = serde_json::to_value(DesktopApiBridgeError::unknown("request failed"))
            .expect("serialize unknown error");
        assert_eq!(unknown["desktopBridge"]["phase"], "unknown");
        assert_eq!(
            unknown["message"],
            "request failed",
            "the message survives so auth commands can still surface it"
        );
        assert_eq!(
            DesktopApiBridgeError::unknown("request failed").into_message(),
            "request failed"
        );
    }

    #[test]
    fn encodes_secrets_as_lowercase_hex() {
        assert_eq!(encode_secret(&[0, 10, 171, 255]), "000aabff");
    }

    #[test]
    fn validates_expected_secret_shape() {
        assert!(is_valid_secret(
            &"ab".repeat(BETTER_AUTH_SECRET_BYTES),
            BETTER_AUTH_SECRET_BYTES
        ));
        assert!(!is_valid_secret("invalid-secret", BETTER_AUTH_SECRET_BYTES));
    }

    #[test]
    fn normalizes_persisted_auth_tokens() {
        assert_eq!(
            normalize_token("  desktop-token  "),
            Some("desktop-token".to_string())
        );
        assert_eq!(normalize_token("   \n\t  "), None);
    }

    #[test]
    fn persists_secret_once_per_install_location() {
        let temp_dir = unique_temp_dir();
        create_dir_all(&temp_dir).expect("create temp dir");
        let store = SecretStore::file(temp_dir.clone());

        let first_secret = load_or_create_secret(
            &store,
            BETTER_AUTH_SECRET_ACCOUNT,
            BETTER_AUTH_SECRET_BYTES,
            &temp_dir,
        )
        .expect("create secret");
        let second_secret = load_or_create_secret(
            &store,
            BETTER_AUTH_SECRET_ACCOUNT,
            BETTER_AUTH_SECRET_BYTES,
            &temp_dir,
        )
        .expect("reuse existing secret");

        assert_eq!(first_secret, second_secret);
        assert!(is_valid_secret(&first_secret, BETTER_AUTH_SECRET_BYTES));

        remove_dir_all(&temp_dir).expect("remove temp dir");
    }

    #[test]
    fn migrates_a_legacy_plaintext_secret_into_the_store_and_removes_the_file() {
        let store_dir = unique_temp_dir();
        let legacy_dir = unique_temp_dir();
        create_dir_all(&store_dir).expect("create store dir");
        create_dir_all(&legacy_dir).expect("create legacy dir");

        // A pre-#273 install left a plaintext secret behind.
        let legacy_secret = encode_secret(&[0xAB; BETTER_AUTH_SECRET_BYTES]);
        std::fs::write(
            legacy_dir.join(BETTER_AUTH_SECRET_ACCOUNT),
            format!("{legacy_secret}\n"),
        )
        .expect("write legacy secret");

        let store = SecretStore::file(store_dir.clone());
        let migrated = migrate_legacy_secret_file(
            &store,
            BETTER_AUTH_SECRET_ACCOUNT,
            BETTER_AUTH_SECRET_BYTES,
            &legacy_dir,
        )
        .expect("migrate legacy secret")
        .expect("legacy file exists");

        assert_eq!(migrated, legacy_secret);
        // The plaintext copy must not survive the migration.
        assert!(!legacy_dir.join(BETTER_AUTH_SECRET_ACCOUNT).exists());
        // The secret now lives in the store.
        assert_eq!(
            std::fs::read_to_string(store_dir.join(BETTER_AUTH_SECRET_ACCOUNT))
                .expect("read stored secret")
                .trim(),
            legacy_secret
        );

        remove_dir_all(&store_dir).expect("remove store dir");
        remove_dir_all(&legacy_dir).expect("remove legacy dir");
    }

    #[test]
    fn regenerates_a_corrupt_stored_secret() {
        let temp_dir = unique_temp_dir();
        create_dir_all(&temp_dir).expect("create temp dir");
        let store = SecretStore::file(temp_dir.clone());
        std::fs::write(
            temp_dir.join(BETTER_AUTH_SECRET_ACCOUNT),
            "not-a-valid-hex-secret\n",
        )
        .expect("write corrupt secret");

        let loaded = load_or_create_secret(
            &store,
            BETTER_AUTH_SECRET_ACCOUNT,
            BETTER_AUTH_SECRET_BYTES,
            &temp_dir,
        )
        .expect("regenerate corrupt secret");

        assert!(is_valid_secret(&loaded, BETTER_AUTH_SECRET_BYTES));
        assert_ne!(loaded, "not-a-valid-hex-secret");

        remove_dir_all(&temp_dir).expect("remove temp dir");
    }

    #[test]
    fn falls_back_to_plaintext_when_the_secret_store_cannot_persist() {
        let fallback_dir = unique_temp_dir();
        create_dir_all(&fallback_dir).expect("create fallback dir");

        // A "store" whose directory slot is occupied by a regular file — every
        // read/write under it fails, mimicking an unusable OS store.
        let broken_store_path = unique_temp_dir();
        std::fs::write(&broken_store_path, "i am a file, not a directory")
            .expect("write store blocker");
        let broken_store = SecretStore::file(broken_store_path.clone());

        let loaded = load_or_create_secret(
            &broken_store,
            BETTER_AUTH_SECRET_ACCOUNT,
            BETTER_AUTH_SECRET_BYTES,
            &fallback_dir,
        )
        .expect("fall back to plaintext");

        assert!(is_valid_secret(&loaded, BETTER_AUTH_SECRET_BYTES));
        assert!(
            fallback_dir.join(BETTER_AUTH_SECRET_ACCOUNT).exists(),
            "fallback file must be written"
        );

        remove_dir_all(&fallback_dir).expect("remove fallback dir");
        std::fs::remove_file(broken_store_path).expect("remove store blocker");
    }

    #[test]
    fn portable_context_sets_exact_csp_before_any_window_is_created() {
        let mut context: tauri::Context<tauri::Wry> = tauri::generate_context!();
        configure_portable_context(&mut context, 49321).expect("configure Portable context");

        let csp = context
            .config()
            .app
            .security
            .csp
            .as_ref()
            .unwrap()
            .to_string();
        assert!(csp.contains("http://127.0.0.1:49321"));
        assert!(csp.contains("http://localhost:49321"));
        assert!(!csp.contains(":4318"));
        assert!(context
            .config()
            .app
            .windows
            .iter()
            .all(|window| !window.create));
    }

    #[test]
    fn portable_profile_and_csp_follow_the_selected_data_root_and_port() {
        let root = PathBuf::from("portable-root/data");
        assert_eq!(portable_profile_dir(&root), root.join("webview"));
        assert_eq!(runtime_api_base_url(49321), "http://127.0.0.1:49321");
        let csp = "default-src 'self'; connect-src 'self' http://127.0.0.1:4318 http://localhost:4318; img-src data: http://localhost:4318; object-src 'none'";
        let selected = portable_csp_for_port(csp, 49321).expect("replace API listener source");
        assert_eq!(
            selected,
            "default-src 'self'; connect-src 'self' http://127.0.0.1:49321 http://localhost:49321; img-src data: http://localhost:4318; object-src 'none'"
        );
        assert!(portable_csp_for_port(csp, 0).is_err());
        assert!(portable_csp_for_port(
            "connect-src http://127.0.0.1:43180 http://localhost:4318",
            49321,
        )
        .is_err());
    }

    #[test]
    fn portable_roots_get_distinct_ports_and_same_root_lock_fails_closed() {
        let first_root = unique_temp_dir();
        let second_root = unique_temp_dir();
        let first_lock = acquire_portable_instance_lock(&first_root)
            .expect("first process should lock its Portable root");
        let other_root_lock = acquire_portable_instance_lock(&second_root)
            .expect("different Portable root should have its own lock");

        assert!(acquire_portable_instance_lock(&first_root).is_err());
        drop(first_lock);
        assert!(acquire_portable_instance_lock(&first_root).is_ok());

        drop(other_root_lock);
        remove_dir_all(first_root).expect("remove first Portable root");
        remove_dir_all(second_root).expect("remove second Portable root");
    }

    #[test]
    fn portable_store_selection_never_probes_the_keyring() {
        let root = unique_temp_dir();
        let store = select_secret_store(
            Some(root.clone()),
            PathBuf::from("installed-secrets"),
            || {
                panic!("Portable selection must not invoke the keyring probe");
            },
        );

        match store {
            SecretStore::File { dir } => {
                assert_eq!(dir, root.join("runtime").join("secrets"));
            }
            SecretStore::Keyring { .. } => panic!("Portable mode selected the OS keyring"),
        }
    }

    #[test]
    fn portable_secret_roots_are_independent_and_survive_restart() {
        let first_root = unique_temp_dir();
        let second_root = unique_temp_dir();
        create_dir_all(first_root.join("data/runtime/secrets"))
            .expect("create first portable secret directory");
        create_dir_all(second_root.join("data/runtime/secrets"))
            .expect("create second portable secret directory");
        let first = select_secret_store(Some(first_root.join("data")), PathBuf::new(), || false);
        let second = select_secret_store(Some(second_root.join("data")), PathBuf::new(), || false);
        let first_secret = load_or_create_secret(
            &first,
            APP_DB_KEY_ACCOUNT,
            APP_DB_KEY_BYTES,
            &first_root.join("data/runtime/secrets"),
        )
        .expect("create first local key");
        let second_secret = load_or_create_secret(
            &second,
            APP_DB_KEY_ACCOUNT,
            APP_DB_KEY_BYTES,
            &second_root.join("data/runtime/secrets"),
        )
        .expect("create second local key");
        let restarted = select_secret_store(Some(first_root.join("data")), PathBuf::new(), || {
            panic!("Portable restart must not probe the keyring");
        });

        assert_ne!(first_secret, second_secret);
        assert_eq!(
            restarted
                .read(APP_DB_KEY_ACCOUNT)
                .expect("read first local key"),
            Some(first_secret)
        );

        remove_dir_all(first_root).expect("remove first portable root");
        remove_dir_all(second_root).expect("remove second portable root");
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn portable_acl_secures_existing_files_and_rejects_inherited_acl() {
        let root = unique_temp_dir();
        create_dir_all(&root).expect("create insecure fixture directory");
        let secret = root.join("app-db.key");
        std::fs::write(&secret, "secret\n").expect("write existing secret fixture");
        assert!(super::portable_acl::verify_owner_only_dacl(&root, true).is_err());

        super::restrict_dir_to_owner(&root).expect("secure Portable directory tree");
        super::portable_acl::verify_owner_only_dacl(&root, true)
            .expect("directory DACL must be protected and owner-only");
        super::portable_acl::verify_owner_only_dacl(&secret, false)
            .expect("existing secret file DACL must be protected and owner-only");
        remove_dir_all(root).expect("remove ACL fixture");
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn portable_acl_refuses_a_path_when_secure_creation_is_unavailable() {
        let root = unique_temp_dir();
        std::fs::write(&root, "not a directory").expect("create blocking file");
        let result = super::restrict_dir_to_owner(&root.join("secrets"));
        assert!(result.is_err(), "an unavailable secure directory must fail closed");
        assert!(root.is_file());
        std::fs::remove_file(root).expect("remove ACL fixture");
    }

    #[test]
    fn portable_auth_token_is_stored_under_its_own_root() {
        let root = unique_temp_dir();
        let secrets = root.join("data/runtime/secrets");
        create_dir_all(&secrets).expect("create Portable secrets");
        let store = SecretStore::file(secrets.clone());
        store
            .write(DESKTOP_AUTH_ACCOUNT, "portable-session-token")
            .expect("persist token locally");
        assert_eq!(
            store
                .read(DESKTOP_AUTH_ACCOUNT)
                .expect("read local token")
                .map(|token| token.trim().to_string()),
            Some("portable-session-token".to_string())
        );
        assert!(!root.join("installed-keyring-marker").exists());
        remove_dir_all(root).expect("remove Portable root");
    }

    #[test]
    fn unwritable_portable_runtime_fails_without_creating_global_secrets() {
        let root = unique_temp_dir();
        create_dir_all(&root).expect("create Portable root");
        std::fs::write(root.join("runtime"), "not a directory")
            .expect("write runtime path blocker");

        assert!(load_portable_runtime_secrets(&root, false).is_err());
        assert!(!root.join("better-auth.secret").exists());
        remove_dir_all(root).expect("remove Portable root");
    }

    #[test]
    fn portable_existing_database_without_local_key_fails_closed() {
        let root = unique_temp_dir();
        create_dir_all(&root).expect("create portable root");
        let database = root.join("tuari.sqlite");
        std::fs::write(&database, "existing database bytes").expect("write database marker");
        let store = SecretStore::file(root.join("secrets"));
        create_dir_all(root.join("secrets")).expect("create local secrets dir");

        let error = reject_existing_portable_database_without_local_key(
            &store,
            std::slice::from_ref(&database),
            true,
        )
        .expect_err("existing encrypted database without local key must stop startup");

        assert!(error.contains("migration process"));
        assert!(database.exists(), "guard must preserve existing database");
        assert!(!root.join("secrets").join(APP_DB_KEY_ACCOUNT).exists());
        remove_dir_all(root).expect("remove portable root");
    }

    #[test]
    fn portable_plaintext_database_does_not_require_an_encryption_key() {
        let root = unique_temp_dir();
        create_dir_all(root.join("secrets")).expect("create local secrets dir");
        let database = root.join("tuari.sqlite");
        std::fs::write(&database, "existing plaintext database").expect("write database marker");
        let store = SecretStore::file(root.join("secrets"));

        reject_existing_portable_database_without_local_key(
            &store,
            std::slice::from_ref(&database),
            false,
        )
        .expect("plaintext database must not require a local encryption key");
        assert!(database.exists());
        remove_dir_all(root).expect("remove portable root");
    }

    #[test]
    fn installed_store_selection_still_probes_keyring() {
        let called = std::cell::Cell::new(false);
        let store = select_secret_store(None, PathBuf::from("installed-secrets"), || {
            called.set(true);
            true
        });

        assert!(called.get());
        assert!(matches!(store, SecretStore::Keyring { .. }));
    }

    #[test]
    fn detects_portable_runtime_layout_from_sibling_bin_directory() {
        let temp_dir = unique_temp_dir();
        let runtime_dist_dir = temp_dir.join("bin").join("api-runtime").join("dist");
        create_dir_all(&runtime_dist_dir).expect("create runtime dist dir");
        std::fs::write(runtime_dist_dir.join("index.cjs"), "module.exports = {};")
            .expect("write sidecar entry");

        let node_binary_name = if cfg!(target_os = "windows") {
            "node.exe"
        } else {
            "node"
        };

        std::fs::write(temp_dir.join("bin").join(node_binary_name), "").expect("write node marker");

        assert!(has_portable_runtime_layout(&temp_dir));

        remove_dir_all(&temp_dir).expect("remove temp dir");
    }

    #[test]
    fn migrates_only_allowlisted_legacy_runtime_files_without_overwriting_existing_files() {
        let temp_dir = unique_temp_dir();
        let legacy_dir = temp_dir.join("legacy");
        let current_dir = temp_dir.join("current");
        let legacy_nested_dir = legacy_dir.join("projects").join("default");
        let current_nested_dir = current_dir.join("projects").join("default");

        create_dir_all(&legacy_nested_dir).expect("create legacy nested dir");
        create_dir_all(&current_nested_dir).expect("create current nested dir");

        std::fs::write(legacy_nested_dir.join("tuari.sqlite"), "legacy-db")
            .expect("write legacy db");
        std::fs::write(legacy_dir.join("logs.txt"), "legacy log").expect("write legacy log");
        std::fs::write(current_nested_dir.join("tuari.sqlite"), "current-db")
            .expect("write current db");

        copy_allowlisted_legacy_runtime_files_if_missing(&legacy_dir, &current_dir)
            .expect("copy allowlisted legacy files into current dir");

        assert_eq!(
            std::fs::read_to_string(current_nested_dir.join("tuari.sqlite"))
                .expect("read current db"),
            "current-db"
        );
        assert!(!current_dir.join("logs.txt").exists());

        copy_allowlisted_legacy_runtime_files_if_missing(&legacy_dir, &current_dir)
            .expect("re-run allowlisted legacy copy safely");

        assert_eq!(
            std::fs::read_to_string(current_nested_dir.join("tuari.sqlite"))
                .expect("read current db after second migration"),
            "current-db"
        );

        remove_dir_all(&temp_dir).expect("remove temp dir");
    }

    #[test]
    fn allows_only_expected_desktop_bridge_paths() {
        assert!(is_allowed_desktop_bridge_path("/rpc"));
        assert!(is_allowed_desktop_bridge_path("/rpc?batch=1"));
        assert!(is_allowed_desktop_bridge_path("/rpc/authSetupStatus"));
        assert!(is_allowed_desktop_bridge_path("/rpc/session"));
        assert!(is_allowed_desktop_bridge_path("/api/auth/profile"));
        assert!(is_allowed_desktop_bridge_path(
            "/api/inventory/invoice-groups/invoice-1/attachments"
        ));
        assert!(is_allowed_desktop_bridge_path(
            "/api/inventory/attachments/attachment-1"
        ));
        assert!(!is_allowed_desktop_bridge_path("/api/auth/change-password"));
        assert!(!is_allowed_desktop_bridge_path("/health"));
    }

    #[test]
    fn validates_inventory_attachment_bridge_paths() {
        assert!(matches_inventory_attachment_upload_path(
            "/api/inventory/invoice-groups/invoice-1/attachments"
        ));
        assert!(!matches_inventory_attachment_upload_path(
            "/api/inventory/invoice-groups/invoice-1/attachments/extra"
        ));
        assert!(matches_inventory_attachment_download_path(
            "/api/inventory/attachments/attachment-1"
        ));
        assert!(!matches_inventory_attachment_download_path(
            "/api/inventory/attachments/attachment-1/extra"
        ));
    }

    #[test]
    fn app_ready_state_starts_unnotified() {
        let state = AppReadyState::new();
        assert!(!*state.notified.lock().expect("lock app ready state"));
    }

    #[test]
    fn marks_notified_only_on_the_first_call() {
        let state = AppReadyState::new();

        assert!(mark_app_ready_if_first(&state).expect("first call proceeds"));
        assert!(!mark_app_ready_if_first(&state).expect("second call is deduped"));
        assert!(!mark_app_ready_if_first(&state).expect("third call is deduped"));
    }

    #[test]
    fn clears_the_ready_flag_so_a_failed_reveal_can_be_retried() {
        let state = AppReadyState::new();

        assert!(mark_app_ready_if_first(&state).expect("mark ready"));
        clear_app_ready(&state).expect("clear ready");
        assert!(mark_app_ready_if_first(&state).expect("retry after clear proceeds"));
    }

    #[test]
    fn force_reveals_main_window_only_after_the_fallback_delay_when_not_ready() {
        assert!(!should_force_reveal_main_window(true, Duration::ZERO));
        assert!(!should_force_reveal_main_window(true, Duration::from_secs(60)));
        assert!(!should_force_reveal_main_window(
            false,
            SPLASHSCREEN_FALLBACK_REVEAL_DELAY - Duration::from_secs(1)
        ));
        assert!(should_force_reveal_main_window(
            false,
            SPLASHSCREEN_FALLBACK_REVEAL_DELAY
        ));
        assert!(should_force_reveal_main_window(
            false,
            SPLASHSCREEN_FALLBACK_REVEAL_DELAY + Duration::from_secs(75)
        ));
    }

    #[test]
    fn allows_only_expected_sensitive_command_windows() {
        // The single app window (default label "main") is allowed.
        assert!(is_sensitive_command_window_allowed("main"));
        // Default-deny: any other label, empty, or case-mismatched label is
        // rejected (window label matching is exact and case-sensitive).
        assert!(!is_sensitive_command_window_allowed(""));
        assert!(!is_sensitive_command_window_allowed("settings"));
        assert!(!is_sensitive_command_window_allowed("about"));
        // The splashscreen window must never invoke sensitive commands.
        assert!(!is_sensitive_command_window_allowed("splashscreen"));
        assert!(!is_sensitive_command_window_allowed("MAIN"));
        assert!(!is_sensitive_command_window_allowed("main "));
    }

    #[test]
    fn strips_the_windows_extended_length_path_prefix() {
        // The form Tauri's resource_dir() produces on Windows.
        assert_eq!(
            strip_windows_extended_path_prefix(
                r"\\?\C:\Program Files\Tuari\bin\api-runtime\dist\index.cjs"
            ),
            r"C:\Program Files\Tuari\bin\api-runtime\dist\index.cjs"
        );

        // Verbatim UNC paths map back to their normal spelling.
        assert_eq!(
            strip_windows_extended_path_prefix(r"\\?\UNC\server\share\tuari\index.cjs"),
            r"\\server\share\tuari\index.cjs"
        );
        assert_eq!(
            strip_windows_extended_path_prefix(r"\\?\unc\server\share\tuari\index.cjs"),
            r"\\server\share\tuari\index.cjs"
        );

        // An already-plain path is unchanged.
        assert_eq!(
            strip_windows_extended_path_prefix(
                r"C:\Program Files\Tuari\bin\api-runtime\dist\index.cjs"
            ),
            r"C:\Program Files\Tuari\bin\api-runtime\dist\index.cjs"
        );
        assert_eq!(
            strip_windows_extended_path_prefix("/opt/tuari/bin/api-runtime/dist/index.cjs"),
            "/opt/tuari/bin/api-runtime/dist/index.cjs"
        );
        assert_eq!(strip_windows_extended_path_prefix(""), "");
    }

    #[test]
    fn stale_cleanup_matches_only_this_installations_api_sidecar() {
        let install = if cfg!(target_os = "windows") {
            PathBuf::from(r"C:\Program Files\Tuari\bin\api-runtime")
        } else {
            PathBuf::from("/opt/tuari/bin/api-runtime")
        };
        // Derived from the same helper the production predicate uses, so the
        // test guards the single-sourced sidecar path.
        let entry = api_sidecar_entry_path(&install);

        // This installation's own child, quoted and unquoted, with trailing
        // arguments, and Windows-only spelling variants.
        if cfg!(target_os = "windows") {
            assert!(is_api_sidecar_command_line(
                r#""C:\Program Files\Tuari\bin\node.exe" "C:\Program Files\Tuari\bin\api-runtime\dist\index.cjs""#,
                &install
            ));
            assert!(is_api_sidecar_command_line(
                r#""C:\PROGRAM FILES\TUARI\BIN\NODE.EXE" "C:\PROGRAM FILES\TUARI\BIN\API-RUNTIME\DIST\INDEX.CJS""#,
                &install
            ));
            assert!(is_api_sidecar_command_line(
                "node C:/Program Files/Tuari/bin/api-runtime/dist/index.cjs",
                &install
            ));
            assert!(is_api_sidecar_command_line(
                r"node \\srv\share\tuari\bin\api-runtime\dist\index.cjs",
                &PathBuf::from(r"\\srv\share\tuari\bin\api-runtime")
            ));
        } else {
            assert!(is_api_sidecar_command_line(
                "/opt/tuari/bin/node /opt/tuari/bin/api-runtime/dist/index.cjs",
                &install
            ));
            // POSIX paths are case-sensitive: a different-case install is a
            // different install.
            assert!(!is_api_sidecar_command_line(
                "node /OPT/TUARI/bin/api-runtime/dist/index.cjs",
                &install
            ));
        }

        assert!(is_api_sidecar_command_line(
            &format!("node {} --port 47821", entry.display()),
            &install
        ));
        assert!(is_api_sidecar_command_line(
            &entry.to_string_lossy(),
            &install
        ));

        // #403 regression: a second installation with the IDENTICAL
        // `bin/api-runtime/dist/index.cjs` layout must not match.
        assert!(!is_api_sidecar_command_line(
            r#""C:\Program Files\Other\bin\node.exe" "C:\Program Files\Other\bin\api-runtime\dist\index.cjs""#,
            &install
        ));
        assert!(!is_api_sidecar_command_line(
            "/opt/other/bin/node /opt/other/bin/api-runtime/dist/index.cjs",
            &install
        ));
        assert!(!is_api_sidecar_command_line(
            r#""D:\portable\Tuari\bin\node.exe" "D:\portable\Tuari\bin\api-runtime\dist\index.cjs""#,
            &install
        ));

        // Same runtime directory, but not the sidecar entry script.
        assert!(!is_api_sidecar_command_line(
            r#""C:\Program Files\Tuari\bin\node.exe" "C:\Program Files\Tuari\bin\api-runtime\server.js""#,
            &install
        ));
        assert!(!is_api_sidecar_command_line(
            "/opt/tuari/bin/node /opt/tuari/bin/api-runtime/dist/other.cjs",
            &install
        ));

        // The sidecar path as a substring of a longer path or of another
        // argument — including the quoted value form — is not our child.
        assert!(!is_api_sidecar_command_line(
            &format!("node {}.map", entry.display()),
            &install
        ));
        assert!(!is_api_sidecar_command_line(
            &format!("node runner.js --entry={}", entry.display()),
            &install
        ));
        assert!(!is_api_sidecar_command_line(
            &format!("node runner.js --entry=\"{}\"", entry.display()),
            &install
        ));

        // An unrelated node process that merely listens on the API port, and
        // empty input.
        assert!(!is_api_sidecar_command_line(
            "C:\\tools\\node.exe C:\\unrelated\\server.js",
            &install
        ));
        assert!(!is_api_sidecar_command_line("", &install));
    }

    #[test]
    fn rotates_and_restores_the_db_key_round_trip() {
        let temp_dir = unique_temp_dir();
        create_dir_all(&temp_dir).expect("create temp dir");
        let store = SecretStore::file(temp_dir.clone());

        // Seed the current key as the API sidecar would have.
        store
            .write(APP_DB_KEY_ACCOUNT, "original-key-123")
            .expect("seed current key");
        let mut previous = None;

        // Rotate BEFORE the rekey: the store now holds the new key.
        rotate_db_key_in_store(&store, &mut previous, "new-key-456")
            .expect("rotate");
        assert_eq!(
            store
                .read(APP_DB_KEY_ACCOUNT)
                .expect("read")
                .map(|key| key.trim().to_string())
                .as_deref(),
            Some("new-key-456")
        );

        // A failed rekey rolls the rotation back to the original key.
        restore_db_key_in_store(&store, &mut previous).expect("restore");
        assert_eq!(
            store
                .read(APP_DB_KEY_ACCOUNT)
                .expect("read")
                .map(|key| key.trim().to_string())
                .as_deref(),
            Some("original-key-123")
        );
    }

    #[test]
    fn restore_deletes_the_key_when_none_existed_before_rotation() {
        let temp_dir = unique_temp_dir();
        create_dir_all(&temp_dir).expect("create temp dir");
        let store = SecretStore::file(temp_dir.clone());
        let mut previous = None;

        // No key existed before the rotation (fresh install without the
        // encrypted-db feature).
        rotate_db_key_in_store(&store, &mut previous, "brand-new-key")
            .expect("rotate");
        assert!(previous.is_none());

        restore_db_key_in_store(&store, &mut previous).expect("restore");
        assert_eq!(
            store.read(APP_DB_KEY_ACCOUNT).expect("read"),
            None,
            "rollback must delete a key that did not exist before"
        );
    }

    #[test]
    fn completing_a_rotation_keeps_the_new_key_and_clears_the_rollback_slot() {
        let temp_dir = unique_temp_dir();
        create_dir_all(&temp_dir).expect("create temp dir");
        let store = SecretStore::file(temp_dir.clone());
        store
            .write(APP_DB_KEY_ACCOUNT, "original-key-123")
            .expect("seed current key");
        let mut previous = None;

        rotate_db_key_in_store(&store, &mut previous, "new-key-456")
            .expect("rotate");
        assert_eq!(previous.as_deref().map(str::trim), Some("original-key-123"));

        // A confirmed (or ambiguous) rekey acknowledges the new key as final:
        // the rollback slot clears WITHOUT restoring the old key.
        complete_db_key_rotation_in_store(&mut previous).expect("complete");
        assert!(previous.is_none());
        assert_eq!(
            store
                .read(APP_DB_KEY_ACCOUNT)
                .expect("read")
                .map(|key| key.trim().to_string())
                .as_deref(),
            Some("new-key-456")
        );
    }

    #[test]
    fn rejects_blank_rotation_keys_without_touching_the_store() {
        let temp_dir = unique_temp_dir();
        create_dir_all(&temp_dir).expect("create temp dir");
        let store = SecretStore::file(temp_dir.clone());
        store
            .write(APP_DB_KEY_ACCOUNT, "current-key-123")
            .expect("seed");
        let mut previous = None;

        assert!(rotate_db_key_in_store(&store, &mut previous, "   ").is_err());
        assert!(previous.is_none());
        assert_eq!(
            store
                .read(APP_DB_KEY_ACCOUNT)
                .expect("read")
                .map(|key| key.trim().to_string())
                .as_deref(),
            Some("current-key-123"),
            "a rejected rotation must leave the stored key untouched"
        );
    }

    #[test]
    fn restore_keeps_the_rollback_slot_when_the_write_fails() {
        let temp_dir = unique_temp_dir();
        create_dir_all(&temp_dir).expect("create temp dir");
        let store = SecretStore::file(temp_dir.clone());
        store
            .write(APP_DB_KEY_ACCOUNT, "original-key-123")
            .expect("seed current key");
        let mut previous = None;

        rotate_db_key_in_store(&store, &mut previous, "new-key-456")
            .expect("rotate");
        assert_eq!(previous.as_deref().map(str::trim), Some("original-key-123"));

        // Force the restore write to fail: replace the account file with a
        // directory so write_secret_file cannot write through it.
        let account_path = temp_dir.join(APP_DB_KEY_ACCOUNT);
        std::fs::remove_file(&account_path).expect("remove key file");
        create_dir_all(&account_path).expect("replace with dir");

        let error =
            restore_db_key_in_store(&store, &mut previous).expect_err("write must fail");
        assert!(error.contains("Failed to write secret file"));

        // The rollback slot is NOT cleared by a failed restore — a retry
        // after the store recovers can still roll back (and must not DELETE
        // the new key, which would orphan a database still on the old key).
        assert_eq!(previous.as_deref().map(str::trim), Some("original-key-123"));

        // Recover the store and retry: the restore now succeeds and clears
        // the slot.
        std::fs::remove_dir_all(&account_path).expect("remove dir");
        restore_db_key_in_store(&store, &mut previous).expect("restore after recovery");
        assert!(previous.is_none());
        assert_eq!(
            store
                .read(APP_DB_KEY_ACCOUNT)
                .expect("read")
                .map(|key| key.trim().to_string())
                .as_deref(),
            Some("original-key-123")
        );
    }

    #[test]
    fn double_rotation_remembers_the_first_new_key_for_rollback() {
        let temp_dir = unique_temp_dir();
        create_dir_all(&temp_dir).expect("create temp dir");
        let store = SecretStore::file(temp_dir.clone());
        store
            .write(APP_DB_KEY_ACCOUNT, "first-key-123")
            .expect("seed");
        let mut previous = None;

        rotate_db_key_in_store(&store, &mut previous, "second-key-456")
            .expect("first rotate");
        complete_db_key_rotation_in_store(&mut previous).expect("complete");
        assert!(previous.is_none());

        // A second rotation must remember the FIRST new key as the rollback
        // target — not None (which would make a later restore DELETE the key
        // instead of writing it back).
        rotate_db_key_in_store(&store, &mut previous, "third-key-789")
            .expect("second rotate");
        assert_eq!(previous.as_deref().map(str::trim), Some("second-key-456"));

        restore_db_key_in_store(&store, &mut previous).expect("restore");
        assert_eq!(
            store
                .read(APP_DB_KEY_ACCOUNT)
                .expect("read")
                .map(|key| key.trim().to_string())
                .as_deref(),
            Some("second-key-456")
        );
    }
}
