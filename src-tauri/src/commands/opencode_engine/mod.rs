use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;

use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::{Method, StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, BufReader};
use tokio::process::Command;
use tokio::sync::{mpsc, oneshot, Mutex};

use crate::commands::external_agent::process_tree::{spawn_with_visibility, ProcessTree};
use crate::commands::external_agent::{ExternalAgentState, ExternalAgentToolDefinition};
use crate::commands::image::MediaNetworkRouteDto;
mod network;

pub const OPENCODE_SESSION_EVENT_NAME: &str = "opencode-session-event";
const INTERNAL_MCP_SESSION_ID: &str = "opencode-internal";
const STARTUP_LINE_TIMEOUT: Duration = Duration::from_secs(15);
const AGENT_READY_TIMEOUT: Duration = Duration::from_secs(5);
const AGENT_READY_POLL_INTERVAL: Duration = Duration::from_millis(150);
const SESSION_TURN_TIMEOUT: Duration = Duration::from_secs(30 * 60);
const DEFAULT_PROVIDER_PACKAGE: &str = "@opencode/ai/providers/openai-compatible";
const STDERR_TAIL_BYTES: usize = 4096;

fn default_provider_package() -> String {
    DEFAULT_PROVIDER_PACKAGE.to_string()
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenCodeProviderModelSyncInput {
    pub id: String,
    #[serde(default, alias = "model_id", alias = "modelID")]
    pub model_id: Option<String>,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default, alias = "context_limit")]
    pub context_limit: Option<u64>,
    #[serde(default, alias = "output_limit")]
    pub output_limit: Option<u64>,
    #[serde(default)]
    pub reasoning_effort: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenCodeProviderSyncInput {
    pub id: String,
    pub name: String,
    #[serde(default = "default_provider_package")]
    pub package: String,
    #[serde(default, alias = "base_url", alias = "baseURL")]
    pub base_url: Option<String>,
    #[serde(default, alias = "api_key")]
    pub api_key: Option<String>,
    #[serde(default)]
    pub headers: HashMap<String, String>,
    #[serde(default)]
    pub models: Vec<OpenCodeProviderModelSyncInput>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenCodeModelRefInput {
    #[serde(alias = "provider_id", alias = "providerID")]
    pub provider_id: String,
    pub id: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenCodeFileAttachmentInput {
    pub uri: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OpenCodeAgentSummary {
    pub id: String,
    pub mode: String,
    pub hidden: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OpenCodeSkillSummary {
    pub id: String,
    pub name: String,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenCodeEngineStatus {
    pub running: bool,
    pub base_url: Option<String>,
    pub version: Option<String>,
    pub agents: Vec<OpenCodeAgentSummary>,
    pub skills: Vec<OpenCodeSkillSummary>,
    pub mcp_session_id: Option<String>,
    pub error: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenCodeSessionEventPayload {
    pub session_id: String,
    pub event: String,
    pub data: Value,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenCodeGenerateTextResponse {
    pub text: String,
}

#[derive(Clone)]
struct ConnectionHandle {
    client: reqwest::Client,
    base_url: String,
    global_location: String,
    auth_header: String,
    turn_interrupt: Arc<Mutex<Option<SessionTurnInterrupt>>>,
    version: Option<String>,
    mcp_session_id: String,
}

struct SessionTurnInterrupt {
    session_id: String,
    turn_id: String,
    send: oneshot::Sender<()>,
}

struct RunningDaemon {
    process: ProcessTree,
    connection: ConnectionHandle,
    applied_env: BTreeMap<String, String>,
    applied_config_json: String,
    applied_tools_json: String,
    stderr_tail: Arc<std::sync::Mutex<Vec<u8>>>,
}

struct EngineInner {
    daemon: Option<RunningDaemon>,
    last_error: Option<String>,
}

#[derive(Clone)]
pub struct OpenCodeEngineState {
    inner: Arc<Mutex<EngineInner>>,
}

impl Default for OpenCodeEngineState {
    fn default() -> Self {
        Self::new()
    }
}

impl OpenCodeEngineState {
    pub fn new() -> Self {
        Self {
            inner: Arc::new(Mutex::new(EngineInner {
                daemon: None,
                last_error: None,
            })),
        }
    }

    async fn active_connection(&self) -> Result<ConnectionHandle, String> {
        let mut guard = self.inner.lock().await;
        if let Some(daemon) = guard.daemon.as_mut() {
            match daemon.process.try_wait() {
                Ok(None) => return Ok(daemon.connection.clone()),
                Ok(Some(status)) => {
                    let tail = read_stderr_tail(&daemon.stderr_tail);
                    let detail = if tail.is_empty() {
                        format!("OpenCode daemon exited with status {status}.")
                    } else {
                        format!("OpenCode daemon exited with status {status}: {tail}")
                    };
                    guard.last_error = Some(detail.clone());
                    guard.daemon = None;
                    return Err(detail);
                }
                Err(error) => {
                    let detail = format!("Failed to inspect OpenCode daemon status: {error}");
                    guard.last_error = Some(detail.clone());
                    guard.daemon = None;
                    return Err(detail);
                }
            }
        }
        Err(guard.last_error.clone().unwrap_or_else(|| {
            "OpenCode engine is not running. Call opencode_ensure_started first.".to_string()
        }))
    }
}

pub(crate) fn strip_windows_verbatim_prefix(path: PathBuf) -> PathBuf {
    let text = path.to_string_lossy();
    if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        return PathBuf::from(format!(r"\\{rest}"));
    }
    if let Some(rest) = text.strip_prefix(r"\\?\") {
        if rest.as_bytes().get(1) == Some(&b':') {
            return PathBuf::from(rest);
        }
    }
    path
}

pub(crate) fn canonicalize_clean_path(path: &Path) -> Result<PathBuf, String> {
    let canonical = std::fs::canonicalize(path)
        .map_err(|error| format!("Failed to canonicalize '{}': {error}", path.display()))?;
    Ok(strip_windows_verbatim_prefix(canonical))
}

fn target_triple() -> &'static str {
    #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
    {
        "x86_64-pc-windows-msvc"
    }
    #[cfg(all(target_os = "windows", target_arch = "aarch64"))]
    {
        "aarch64-pc-windows-msvc"
    }
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    {
        "aarch64-apple-darwin"
    }
    #[cfg(all(target_os = "macos", target_arch = "x86_64"))]
    {
        "x86_64-apple-darwin"
    }
    #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
    {
        "x86_64-unknown-linux-gnu"
    }
    #[cfg(all(target_os = "linux", target_arch = "aarch64"))]
    {
        "aarch64-unknown-linux-gnu"
    }
}

fn binary_names() -> Vec<String> {
    let ext = if cfg!(windows) { ".exe" } else { "" };
    let triple = target_triple();
    vec![format!("opencode-{triple}{ext}"), format!("opencode{ext}")]
}

fn is_runnable_opencode_file(path: &Path) -> bool {
    let Ok(meta) = std::fs::metadata(path) else {
        return false;
    };
    if !meta.is_file() {
        return false;
    }
    let Some(name) = path.file_name().and_then(|item| item.to_str()) else {
        return false;
    };
    let lower = name.to_ascii_lowercase();
    if lower.ends_with(".version")
        || lower.ends_with(".sha256")
        || lower.ends_with(".json")
        || lower.ends_with(".md")
        || lower.ends_with(".txt")
    {
        return false;
    }
    #[cfg(windows)]
    {
        lower.ends_with(".exe")
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        meta.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(any(windows, unix)))]
    {
        true
    }
}

pub(crate) fn resolve_opencode_binary(app: Option<&AppHandle>) -> Result<PathBuf, String> {
    let names = binary_names();
    let mut candidates = Vec::new();

    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            for name in &names {
                candidates.push(dir.join(name));
                candidates.push(dir.join("binaries").join(name));
            }
        }
    }

    if let Some(app) = app {
        if let Ok(resource_dir) = app.path().resource_dir() {
            for name in &names {
                candidates.push(resource_dir.join("binaries").join(name));
                candidates.push(resource_dir.join(name));
            }
            let binaries_dir = resource_dir.join("binaries");
            if let Ok(entries) = std::fs::read_dir(&binaries_dir) {
                for entry in entries.flatten() {
                    let path = entry.path();
                    if path
                        .file_name()
                        .and_then(|n| n.to_str())
                        .is_some_and(|n| n.starts_with("opencode"))
                    {
                        candidates.push(path);
                    }
                }
            }
        }
    }

    let manifest_binaries = Path::new(env!("CARGO_MANIFEST_DIR")).join("binaries");
    for name in &names {
        candidates.push(manifest_binaries.join(name));
    }

    for candidate in candidates {
        if is_runnable_opencode_file(&candidate) {
            return canonicalize_clean_path(&candidate).or(Ok(candidate));
        }
    }

    Err("Bundled opencode sidecar binary was not found adjacent to the executable, in resources/binaries, or in src-tauri/binaries.".to_string())
}

pub(crate) fn resolve_bundled_opencode_resources_dir(
    app: Option<&AppHandle>,
) -> Result<PathBuf, String> {
    let mut candidates = Vec::new();
    if let Some(app) = app {
        if let Ok(resource_dir) = app.path().resource_dir() {
            candidates.push(resource_dir.join("resources").join("opencode"));
            candidates.push(resource_dir.join("opencode"));
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("resources").join("opencode"));
        }
    }
    candidates.push(
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("resources")
            .join("opencode"),
    );

    for candidate in candidates {
        if candidate.join("agents").is_dir() && candidate.join("skills").is_dir() {
            return canonicalize_clean_path(&candidate).or(Ok(candidate));
        }
    }
    Err("Bundled resources/opencode directory was not found.".to_string())
}

pub(crate) fn resolve_runtime_workspace_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let base = app
        .path()
        .app_local_data_dir()
        .map_err(|error| format!("Failed to resolve app_local_data_dir: {error}"))?;
    let raw = base.join("opencode-runtime").join("workspace");
    std::fs::create_dir_all(&raw)
        .map_err(|error| format!("Failed to create OpenCode runtime workspace: {error}"))?;
    canonicalize_clean_path(&raw)
}

fn copy_directory_filtered(src: &Path, dst: &Path, skip_names: &[&str]) -> Result<(), String> {
    if !src.is_dir() {
        return Ok(());
    }
    std::fs::create_dir_all(dst)
        .map_err(|error| format!("Failed to create directory '{}': {error}", dst.display()))?;
    let entries = std::fs::read_dir(src)
        .map_err(|error| format!("Failed to read directory '{}': {error}", src.display()))?;
    for entry in entries {
        let entry = entry.map_err(|error| error.to_string())?;
        let file_type = entry.file_type().map_err(|error| error.to_string())?;
        if file_type.is_symlink() {
            continue;
        }
        let name = entry.file_name();
        let Some(name_str) = name.to_str() else {
            continue;
        };
        if skip_names.contains(&name_str) {
            continue;
        }
        let src_path = entry.path();
        let dst_path = dst.join(&name);
        if file_type.is_dir() {
            copy_directory_filtered(&src_path, &dst_path, skip_names)?;
        } else if file_type.is_file() {
            std::fs::copy(&src_path, &dst_path).map_err(|error| {
                format!(
                    "Failed to copy '{}' to '{}': {error}",
                    src_path.display(),
                    dst_path.display()
                )
            })?;
        }
    }
    Ok(())
}

fn replace_directory_clean(src: &Path, dst: &Path, skip_names: &[&str]) -> Result<(), String> {
    if dst.exists() {
        std::fs::remove_dir_all(dst)
            .map_err(|error| format!("Failed to clean directory '{}': {error}", dst.display()))?;
    }
    copy_directory_filtered(src, dst, skip_names)
}

pub(crate) fn sync_workspace_resources(
    bundled_root: &Path,
    user_skills_root: &Path,
    workspace_dir: &Path,
    user_motion_skill: bool,
) -> Result<(), String> {
    let dot_opencode = workspace_dir.join(".opencode");
    std::fs::create_dir_all(&dot_opencode)
        .map_err(|error| format!("Failed to create .opencode directory: {error}"))?;

    replace_directory_clean(
        &bundled_root.join("agents"),
        &dot_opencode.join("agents"),
        &[],
    )?;
    replace_directory_clean(
        &bundled_root.join("knowledge"),
        &dot_opencode.join("knowledge"),
        &[],
    )?;
    replace_directory_clean(
        &bundled_root.join("knowledge"),
        &workspace_dir.join("knowledge"),
        &[],
    )?;

    let _skills_guard = crate::commands::skills_fs::skills_lock(user_skills_root)?;
    let mut motion_source = (!user_motion_skill).then(|| bundled_root.join("skills/mg-sdk"));
    let runtime_skills = dot_opencode.join("skills");
    replace_directory_clean(
        &bundled_root.join("skills"),
        &runtime_skills,
        &[".skill-origin.json"],
    )?;

    if user_skills_root.is_dir() {
        let entries = std::fs::read_dir(user_skills_root)
            .map_err(|error| format!("Failed to read user skills directory: {error}"))?;
        for entry in entries.flatten() {
            let Ok(ft) = entry.file_type() else {
                continue;
            };
            if !ft.is_dir()
                || ft.is_symlink()
                || entry.file_name().to_string_lossy().starts_with('.')
            {
                continue;
            }
            let skill_dir = entry.path();
            if !skill_dir.join("SKILL.md").is_file() {
                continue;
            }
            let target = runtime_skills.join(entry.file_name());
            replace_directory_clean(&skill_dir, &target, &[".skill-origin.json"])?;
            if user_motion_skill && entry.file_name() == "mg-sdk" {
                motion_source = Some(target);
            }
        }
    }

    replace_directory_clean(
        &motion_source.ok_or("选中的用户动效技能已移除，请重新选择。")?,
        &dot_opencode.join("agent-skills/mg-sdk"),
        &[],
    )
}

pub fn provider_secret_env_name(provider_id: &str, used: &mut HashSet<String>) -> String {
    let mut sanitized = String::with_capacity(provider_id.len());
    for ch in provider_id.chars() {
        if ch.is_ascii_alphanumeric() {
            sanitized.push(ch.to_ascii_uppercase());
        } else {
            sanitized.push('_');
        }
    }
    let trimmed = sanitized.trim_matches('_');
    let base = if trimmed.is_empty() {
        "OSC_OC_KEY_PROVIDER".to_string()
    } else {
        format!("OSC_OC_KEY_{trimmed}")
    };
    if used.insert(base.clone()) {
        return base;
    }
    let mut suffix = 2usize;
    loop {
        let candidate = format!("{base}_{suffix}");
        if used.insert(candidate.clone()) {
            return candidate;
        }
        suffix += 1;
    }
}

pub fn build_opencode_config_and_secrets(
    providers: &[OpenCodeProviderSyncInput],
    default_model: Option<&str>,
    current_exe_path: &Path,
) -> Result<(String, BTreeMap<String, String>), String> {
    let mut secret_env = BTreeMap::new();
    let mut used_env_names = HashSet::new();
    let mut providers_obj = Map::new();

    for provider in providers {
        let provider_id = provider.id.trim();
        if provider_id.is_empty() {
            continue;
        }

        let mut provider_entry = Map::new();
        let display_name = if provider.name.trim().is_empty() {
            provider_id
        } else {
            provider.name.trim()
        };
        provider_entry.insert("name".to_string(), Value::String(display_name.to_string()));

        let pkg = if provider.package.trim().is_empty() {
            DEFAULT_PROVIDER_PACKAGE
        } else {
            provider.package.trim()
        };
        provider_entry.insert("package".to_string(), Value::String(pkg.to_string()));

        let mut settings = Map::new();
        if let Some(base_url) = provider
            .base_url
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            settings.insert("baseURL".to_string(), Value::String(base_url.to_string()));
        }

        if let Some(raw_key) = provider
            .api_key
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            let resolved_opt = if raw_key.contains("__SC_SECRET_") {
                crate::commands::secrets::resolve_secret_markers(raw_key)
                    .ok()
                    .map(|cow| cow.trim().to_string())
                    .filter(|s| !s.is_empty())
            } else {
                Some(raw_key.to_string())
            };
            if let Some(resolved_key) = resolved_opt {
                let env_name = provider_secret_env_name(provider_id, &mut used_env_names);
                secret_env.insert(env_name.clone(), resolved_key);
                provider_entry.insert("env".to_string(), json!([env_name]));
                settings.insert(
                    "apiKey".to_string(),
                    Value::String(format!("{{env:{env_name}}}")),
                );
            }
        }

        if !settings.is_empty() {
            provider_entry.insert("settings".to_string(), Value::Object(settings));
        }

        if !provider.headers.is_empty() {
            let mut headers_map = Map::new();
            for (k, v) in &provider.headers {
                let key_trimmed = k.trim();
                if key_trimmed.is_empty() {
                    continue;
                }
                if v.contains("__SC_SECRET_") {
                    if let Ok(resolved_hdr) = crate::commands::secrets::resolve_secret_markers(v) {
                        let hdr_trimmed = resolved_hdr.trim();
                        if !hdr_trimmed.is_empty() {
                            let hdr_env = provider_secret_env_name(
                                &format!("{provider_id}_hdr_{key_trimmed}"),
                                &mut used_env_names,
                            );
                            secret_env.insert(hdr_env.clone(), hdr_trimmed.to_string());
                            headers_map.insert(
                                key_trimmed.to_string(),
                                Value::String(format!("{{env:{hdr_env}}}")),
                            );
                        }
                    }
                } else {
                    headers_map.insert(key_trimmed.to_string(), Value::String(v.clone()));
                }
            }
            if !headers_map.is_empty() {
                provider_entry.insert("headers".to_string(), Value::Object(headers_map));
            }
        }

        let mut models_map = Map::new();
        for model in &provider.models {
            let key_id = model.id.trim();
            if key_id.is_empty() {
                continue;
            }
            let wire_model_id = model
                .model_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(key_id);
            let model_name = model
                .name
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(key_id);

            let mut model_obj = Map::new();
            model_obj.insert(
                "modelID".to_string(),
                Value::String(wire_model_id.to_string()),
            );
            model_obj.insert("name".to_string(), Value::String(model_name.to_string()));
            if let Some(effort) = model.reasoning_effort.as_deref() {
                model_obj.insert("settings".into(), json!({ "reasoningEffort": effort }));
            }

            if model.context_limit.is_some() || model.output_limit.is_some() {
                let mut limit_obj = Map::new();
                if let Some(ctx) = model.context_limit {
                    limit_obj.insert("context".to_string(), json!(ctx));
                }
                if let Some(out) = model.output_limit {
                    limit_obj.insert("output".to_string(), json!(out));
                }
                model_obj.insert("limit".to_string(), Value::Object(limit_obj));
            }
            models_map.insert(key_id.to_string(), Value::Object(model_obj));
        }
        provider_entry.insert("models".to_string(), Value::Object(models_map));

        providers_obj.insert(provider_id.to_string(), Value::Object(provider_entry));
    }

    let clean_exe = strip_windows_verbatim_prefix(current_exe_path.to_path_buf());
    let exe_str = clean_exe.to_string_lossy().into_owned();

    let mut root = Map::new();
    root.insert(
        "$schema".to_string(),
        Value::String("https://opencode.ai/config.json".to_string()),
    );
    root.insert(
        "default_agent".to_string(),
        Value::String("agent".to_string()),
    );
    if let Some(model_str) = default_model
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.contains('/'))
    {
        root.insert("model".to_string(), Value::String(model_str.to_string()));
    }
    root.insert(
        "agents".to_string(),
        json!({
            "build": { "disabled": true },
            "plan": { "disabled": true },
            "general": { "disabled": true },
            "explore": { "disabled": true }
        }),
    );
    root.insert("providers".to_string(), Value::Object(providers_obj));
    root.insert(
        "mcp".to_string(),
        json!({
            "servers": {
                "storyboard_canvas": {
                    "type": "local",
                    "command": [exe_str, "--external-agent-mcp"],
                    "codemode": false,
                    "protocol": "legacy",
                    "environment": {
                        "STORYBOARD_EXTERNAL_AGENT_BROKER": "{env:STORYBOARD_EXTERNAL_AGENT_BROKER}",
                        "STORYBOARD_EXTERNAL_AGENT_TOKEN": "{env:STORYBOARD_EXTERNAL_AGENT_TOKEN}",
                        "STORYBOARD_EXTERNAL_AGENT_SESSION": "{env:STORYBOARD_EXTERNAL_AGENT_SESSION}"
                    }
                }
            }
        }),
    );

    let mut serialized = serde_json::to_string_pretty(&Value::Object(root))
        .map_err(|error| format!("Failed to serialize opencode.jsonc: {error}"))?;
    serialized = serialized.replace("\r\n", "\n");
    if !serialized.ends_with('\n') {
        serialized.push('\n');
    }

    Ok((serialized, secret_env))
}

fn write_utf8_lf_atomic(path: &Path, content: &str) -> Result<(), String> {
    let normalized = content.replace("\r\n", "\n");
    let parent = path
        .parent()
        .ok_or_else(|| format!("Target file '{}' has no parent directory.", path.display()))?;
    std::fs::create_dir_all(parent).map_err(|error| {
        format!(
            "Failed to create parent directory '{}': {error}",
            parent.display()
        )
    })?;
    let mut temp = tempfile::NamedTempFile::new_in(parent)
        .map_err(|error| format!("Failed to create temporary config file: {error}"))?;
    temp.write_all(normalized.as_bytes())
        .and_then(|_| temp.as_file().sync_all())
        .map_err(|error| format!("Failed to write config file '{}': {error}", path.display()))?;
    temp.persist(path).map_err(|error| {
        format!(
            "Failed to persist config file '{}': {}",
            path.display(),
            error.error
        )
    })?;
    Ok(())
}

fn build_loopback_http_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .no_proxy()
        .pool_idle_timeout(Duration::from_secs(90))
        .tcp_keepalive(Duration::from_secs(60))
        .build()
        .map_err(|error| format!("Failed to create loopback HTTP client: {error}"))
}

fn read_stderr_tail(buffer: &Arc<std::sync::Mutex<Vec<u8>>>) -> String {
    let Ok(guard) = buffer.lock() else {
        return String::new();
    };
    String::from_utf8_lossy(&guard).trim().to_string()
}

fn spawn_pipe_drainer<R>(mut reader: R, tail: Option<Arc<std::sync::Mutex<Vec<u8>>>>)
where
    R: AsyncRead + Unpin + Send + 'static,
{
    tokio::spawn(async move {
        let mut chunk = [0_u8; 4096];
        loop {
            match reader.read(&mut chunk).await {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if let Some(tail) = &tail {
                        if let Ok(mut guard) = tail.lock() {
                            guard.extend_from_slice(&chunk[..n]);
                            if guard.len() > STDERR_TAIL_BYTES {
                                let excess = guard.len() - STDERR_TAIL_BYTES;
                                guard.drain(..excess);
                            }
                        }
                    }
                }
            }
        }
    });
}

async fn read_startup_handshake<R>(reader: &mut BufReader<R>) -> Result<(String, String), String>
where
    R: AsyncRead + Unpin,
{
    let deadline = tokio::time::Instant::now() + STARTUP_LINE_TIMEOUT;
    let mut base_url: Option<String> = None;
    let mut password: Option<String> = None;
    let mut line = String::new();

    while base_url.is_none() || password.is_none() {
        line.clear();
        let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
        if remaining.is_zero() {
            return Err("Timed out waiting for OpenCode server startup handshake.".to_string());
        }
        let read_res = tokio::time::timeout(remaining, reader.read_line(&mut line))
            .await
            .map_err(|_| "Timed out reading OpenCode server startup output.".to_string())?
            .map_err(|error| format!("Failed to read OpenCode stdout: {error}"))?;
        if read_res == 0 {
            return Err(
                "OpenCode process exited before printing server address and password.".to_string(),
            );
        }
        let trimmed = line.trim();
        if let Some(url) = trimmed.strip_prefix("server listening on ") {
            let normalized = url.trim().trim_end_matches('/').to_string();
            if !normalized.is_empty() {
                base_url = Some(normalized);
            }
        } else if let Some(secret) = trimmed.strip_prefix("server password ") {
            let secret_trimmed = secret.trim().to_string();
            if !secret_trimmed.is_empty() {
                password = Some(secret_trimmed);
            }
        }
    }

    Ok((base_url.unwrap(), password.unwrap()))
}

async fn request_json(
    conn: &ConnectionHandle,
    method: Method,
    path_and_query: &str,
    body: Option<Value>,
) -> Result<Value, String> {
    let url = format!("{}{}", conn.base_url, path_and_query);
    let mut req = conn
        .client
        .request(method.clone(), &url)
        .header("Authorization", &conn.auth_header);
    if let Some(payload) = body {
        req = req.json(&payload);
    }
    let resp = req.send().await.map_err(|error| {
        format!(
            "OpenCode HTTP {} {} failed: {error}",
            method, path_and_query
        )
    })?;
    let status = resp.status();
    if status == StatusCode::NO_CONTENT {
        return Ok(json!({ "ok": true }));
    }
    let bytes = resp.bytes().await.map_err(|error| {
        format!("Failed to read OpenCode response from {path_and_query}: {error}")
    })?;
    if !status.is_success() {
        let message = serde_json::from_slice::<Value>(&bytes)
            .ok()
            .and_then(|val| {
                val.get("message")
                    .and_then(Value::as_str)
                    .map(str::to_string)
                    .or_else(|| {
                        val.pointer("/error/message")
                            .and_then(Value::as_str)
                            .map(str::to_string)
                    })
            })
            .unwrap_or_else(|| String::from_utf8_lossy(&bytes).trim().to_string());
        return Err(format!(
            "OpenCode {} {} returned {}: {}",
            method, path_and_query, status, message
        ));
    }
    if bytes.is_empty() {
        return Ok(json!({ "ok": true }));
    }
    serde_json::from_slice::<Value>(&bytes)
        .map_err(|error| format!("Invalid JSON from OpenCode {path_and_query}: {error}"))
}

fn listed_items(payload: &Value) -> impl Iterator<Item = &Value> {
    payload
        .get("data")
        .and_then(Value::as_array)
        .or_else(|| payload.as_array())
        .into_iter()
        .flatten()
}

fn parse_agents_list(payload: &Value) -> Vec<OpenCodeAgentSummary> {
    listed_items(payload)
        .filter_map(|item| {
            let id = item.get("id").and_then(Value::as_str)?.to_string();
            let mode = item
                .get("mode")
                .and_then(Value::as_str)
                .unwrap_or("primary")
                .to_string();
            let hidden = item.get("hidden").and_then(Value::as_bool).unwrap_or(false);
            Some(OpenCodeAgentSummary { id, mode, hidden })
        })
        .collect()
}

fn parse_skills_list(payload: &Value) -> Vec<OpenCodeSkillSummary> {
    listed_items(payload)
        .filter_map(|item| {
            let id = item.get("id").and_then(Value::as_str)?.to_string();
            let name = item
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or(&id)
                .to_string();
            Some(OpenCodeSkillSummary { id, name })
        })
        .collect()
}

async fn wait_for_storyboard_agent(
    conn: &ConnectionHandle,
) -> Result<Vec<OpenCodeAgentSummary>, String> {
    let _ = request_json(conn, Method::GET, "/api/location", None).await?;
    let deadline = tokio::time::Instant::now() + AGENT_READY_TIMEOUT;
    let mut last_agents = Vec::new();
    loop {
        if let Ok(agents) = conn.agents().await {
            if agents.iter().any(|agent| agent.id == "agent") {
                return Ok(agents);
            }
            last_agents = agents;
        }
        if tokio::time::Instant::now() >= deadline {
            let seen = last_agents
                .iter()
                .map(|item| item.id.as_str())
                .collect::<Vec<_>>()
                .join(", ");
            return Err(format!(
                "OpenCode started, but primary 'agent' was not registered within 5s (found: [{seen}])."
            ));
        }
        tokio::time::sleep(AGENT_READY_POLL_INTERVAL).await;
    }
}

async fn wait_for_project_skills(conn: &ConnectionHandle) -> Vec<OpenCodeSkillSummary> {
    let deadline = tokio::time::Instant::now() + AGENT_READY_TIMEOUT;
    let mut last = Vec::new();
    loop {
        if let Ok(skills) = conn.skills().await {
            if skills.iter().any(|skill| skill.id == "aigc-film-assets") {
                return skills;
            }
            last = skills;
        }
        if tokio::time::Instant::now() >= deadline {
            return last;
        }
        tokio::time::sleep(AGENT_READY_POLL_INTERVAL).await;
    }
}

impl ConnectionHandle {
    async fn agents(&self) -> Result<Vec<OpenCodeAgentSummary>, String> {
        Ok(parse_agents_list(
            &request_json(self, Method::GET, "/api/agent", None).await?,
        ))
    }

    async fn skills(&self) -> Result<Vec<OpenCodeSkillSummary>, String> {
        Ok(parse_skills_list(
            &request_json(self, Method::GET, "/api/skill", None).await?,
        ))
    }

    async fn read_version(&self) -> Option<String> {
        let info = request_json(self, Method::GET, "/api/info", None)
            .await
            .ok()?;
        info["version"].as_str().map(str::to_owned)
    }

    fn status(
        &self,
        agents: Vec<OpenCodeAgentSummary>,
        skills: Vec<OpenCodeSkillSummary>,
    ) -> OpenCodeEngineStatus {
        OpenCodeEngineStatus {
            running: true,
            agents,
            skills,
            version: self.version.clone(),
            base_url: Some(self.base_url.clone()),
            mcp_session_id: Some(self.mcp_session_id.clone()),
            error: None,
        }
    }
}

async fn query_live_status(conn: &ConnectionHandle) -> Result<OpenCodeEngineStatus, String> {
    let version = match &conn.version {
        Some(v) => Some(v.clone()),
        None => conn.read_version().await,
    };
    Ok(OpenCodeEngineStatus {
        version,
        ..conn.status(conn.agents().await?, conn.skills().await?)
    })
}

/// Scope the sidecar's config and compatibility discovery to this app.
fn apply_isolated_opencode_env(
    workspace_dir: &Path,
    env_vars: &mut BTreeMap<String, String>,
) -> Result<(), String> {
    let home = workspace_dir.join("isolated-home");
    let config = home.join("config");
    let data = home.join("data");
    let cache = home.join("cache");
    for dir in [&home, &config, &data, &cache] {
        std::fs::create_dir_all(dir).map_err(|error| {
            format!(
                "Failed to create OpenCode isolation directory '{}': {error}",
                dir.display()
            )
        })?;
    }
    env_vars.insert(
        "XDG_CONFIG_HOME".to_string(),
        config.to_string_lossy().into_owned(),
    );
    env_vars.insert(
        "XDG_DATA_HOME".to_string(),
        data.to_string_lossy().into_owned(),
    );
    env_vars.insert(
        "XDG_CACHE_HOME".to_string(),
        cache.to_string_lossy().into_owned(),
    );
    env_vars.insert(
        "OPENCODE_CONFIG_DIR".to_string(),
        workspace_dir
            .join(".opencode")
            .to_string_lossy()
            .into_owned(),
    );
    env_vars.insert(
        "OPENCODE_CONFIG".to_string(),
        workspace_dir
            .join(".opencode/opencode.jsonc")
            .to_string_lossy()
            .into_owned(),
    );
    env_vars.insert(
        "OPENCODE_TEST_HOME".to_string(),
        home.to_string_lossy().into_owned(),
    );
    env_vars.insert(
        "OPENCODE_DISABLE_PROJECT_CONFIG".to_string(),
        "1".to_string(),
    );
    Ok(())
}

async fn spawn_opencode_daemon(
    binary_path: &Path,
    workspace_dir: &Path,
    env_vars: &BTreeMap<String, String>,
    mcp_session_id: &str,
) -> Result<(RunningDaemon, OpenCodeEngineStatus), String> {
    let mut isolated_env = env_vars.clone();
    apply_isolated_opencode_env(workspace_dir, &mut isolated_env)?;

    let mut cmd = Command::new(binary_path);
    // `--standalone` is a TUI global flag. On v2.4.3 it is rejected by `serve`.
    cmd.args(["serve", "--hostname", "127.0.0.1", "--port", "0"])
        .current_dir(workspace_dir)
        .env_remove("OPENCODE_CONFIG_CONTENT")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    for (key, value) in &isolated_env {
        cmd.env(key, value);
    }

    let mut process = spawn_with_visibility(&mut cmd, true).map_err(|error| {
        format!(
            "Failed to spawn OpenCode sidecar '{}': {error}",
            binary_path.display()
        )
    })?;

    let stdout = process
        .take_stdout()
        .ok_or_else(|| "OpenCode stdout pipe is unavailable.".to_string())?;
    let stderr = process
        .take_stderr()
        .ok_or_else(|| "OpenCode stderr pipe is unavailable.".to_string())?;

    let stderr_tail = Arc::new(std::sync::Mutex::new(Vec::new()));
    spawn_pipe_drainer(stderr, Some(stderr_tail.clone()));

    let mut stdout_reader = BufReader::new(stdout);
    let (base_url, password) = match read_startup_handshake(&mut stdout_reader).await {
        Ok(pair) => pair,
        Err(handshake_err) => {
            let _ = process.terminate_and_wait().await;
            let stderr_msg = read_stderr_tail(&stderr_tail);
            if stderr_msg.is_empty() {
                return Err(handshake_err);
            }
            return Err(format!("{handshake_err} ({stderr_msg})"));
        }
    };

    spawn_pipe_drainer(stdout_reader, None);

    let basic_token = STANDARD.encode(format!("opencode:{password}"));
    let auth_header = format!("Basic {basic_token}");
    let client = build_loopback_http_client()?;

    let mut conn = ConnectionHandle {
        client,
        base_url: base_url.clone(),
        global_location: format!(
            "location%5Bdirectory%5D={}",
            urlencoding::encode(&workspace_dir.join(".opencode").to_string_lossy())
        ),
        auth_header,
        turn_interrupt: Arc::new(Mutex::new(None)),
        version: None,
        mcp_session_id: mcp_session_id.to_string(),
    };

    let agents = match wait_for_storyboard_agent(&conn).await {
        Ok(list) => list,
        Err(err) => {
            let _ = process.terminate_and_wait().await;
            return Err(err);
        }
    };

    conn.version = conn.read_version().await;
    let status = conn.status(agents, wait_for_project_skills(&conn).await);

    let daemon = RunningDaemon {
        process,
        connection: conn,
        applied_env: env_vars.clone(),
        applied_config_json: String::new(),
        applied_tools_json: String::new(),
        stderr_tail,
    };

    Ok((daemon, status))
}

#[derive(Default)]
struct SseFrameParser {
    buffer: Vec<u8>,
    current_event: String,
    data_lines: Vec<String>,
}

impl SseFrameParser {
    fn push_chunk(&mut self, chunk: &[u8]) -> Vec<(String, Value)> {
        self.buffer.extend_from_slice(chunk);
        let mut emitted = Vec::new();
        while let Some(pos) = self.buffer.iter().position(|&b| b == b'\n') {
            let mut line_bytes: Vec<u8> = self.buffer.drain(..=pos).collect();
            while matches!(line_bytes.last(), Some(b'\n' | b'\r')) {
                line_bytes.pop();
            }
            let line = String::from_utf8_lossy(&line_bytes);
            if line.is_empty() {
                if !self.data_lines.is_empty() || !self.current_event.is_empty() {
                    let event_name = if self.current_event.is_empty() {
                        "message".to_string()
                    } else {
                        std::mem::take(&mut self.current_event)
                    };
                    let raw_data = self.data_lines.join("\n");
                    self.data_lines.clear();
                    let parsed = serde_json::from_str::<Value>(&raw_data)
                        .unwrap_or_else(|_| Value::String(raw_data));
                    emitted.push((event_name, parsed));
                }
                continue;
            }
            if line.starts_with(':') {
                continue;
            }
            if let Some(rest) = line.strip_prefix("event:") {
                self.current_event = rest.trim().to_string();
            } else if let Some(rest) = line.strip_prefix("data:") {
                let value = rest.strip_prefix(' ').unwrap_or(rest);
                self.data_lines.push(value.to_string());
            }
        }
        emitted
    }
}

fn terminal_error(data: &Value) -> String {
    data.pointer("/error/message")
        .and_then(Value::as_str)
        .map(crate::commands::diagnostic_log::redact_text)
        .unwrap_or_else(|| "OpenCode 本轮已停止。".into())
}

async fn reconcile_session_delivery(
    conn: &ConnectionHandle,
    session: &str,
    prompt_id: &str,
) -> Result<(), String> {
    let path = format!("/api/session/{session}");
    loop {
        tokio::time::sleep(Duration::from_secs(3)).await;
        let Ok(state) = request_json(conn, Method::GET, &path, None).await else {
            continue;
        };
        let state = state.get("data").unwrap_or(&state);
        if state.get("outcome").and_then(Value::as_str).is_none() {
            continue;
        }
        let Ok(rows) = request_json(
            conn,
            Method::GET,
            &format!("{path}/message?order=asc"),
            None,
        )
        .await
        else {
            continue;
        };
        let rows = unwrap_opencode_list(rows);
        let Some(rows) = rows.as_array() else {
            continue;
        };
        let Some(start) = rows.iter().rposition(|r| r["type"] == "user") else {
            continue;
        };
        if rows[start]["id"] != prompt_id {
            continue;
        }
        let Some(idle) = rows.last().filter(|r| r["type"] == "idle") else {
            continue;
        };
        match idle["outcome"].as_str() {
            Some("failed" | "interrupted" | "cancelled") => return Err(terminal_error(idle)),
            // The native event path awaits child receipts. An idle parent alone cannot release their bridge.
            Some("succeeded")
                if !rows[start..]
                    .iter()
                    .filter_map(|r| r["content"].as_array())
                    .flatten()
                    .any(|part| part["name"] == "subagent") =>
            {
                return Ok(())
            }
            _ => {}
        }
    }
}

async fn wait_for_session_delivery(
    events: &mut mpsc::UnboundedReceiver<(String, Value)>,
    prompt_id: &str,
) -> Result<(), String> {
    let mut started = false;
    let mut last_seq = None;
    let mut calls = HashSet::new();
    let mut children = HashSet::new();
    let mut receipts = HashSet::new();
    while let Some((event, frame)) = events.recv().await {
        let data = frame.get("data").unwrap_or(&frame);
        let inbox = data["inboxID"].as_str();
        if event == "session.inbox.enqueued" && inbox == Some(prompt_id) {
            started = true;
        }
        if !started {
            continue;
        }
        if let Some(seq) = frame.pointer("/durable/seq").and_then(Value::as_u64) {
            if last_seq.is_some_and(|last| seq > last + 1) {
                return Err("OpenCode 事件缺失，无法确认当前回合及子代理已结束。".into());
            }
            last_seq = Some(seq);
        }
        match event.as_str() {
            "session.tool.input.started" if data["name"] == "subagent" => {
                if let Some(id) = data["id"].as_str() {
                    calls.insert(id.to_owned());
                }
            }
            "session.tool.success" | "session.tool.failure" | "session.tool.error" => {
                if data["id"].as_str().is_some_and(|id| calls.remove(id))
                    && data["metadata"]["status"] == "running"
                {
                    let child = data["metadata"]["sessionID"]
                        .as_str()
                        .ok_or("OpenCode 未返回子代理会话标识。")?;
                    children.insert(child.to_owned());
                }
            }
            "session.inbox.enqueued" => {
                let metadata = &data["item"]["payload"]["metadata"];
                if data["item"]["type"] == "synthetic"
                    && metadata["source"] == "subagent"
                    && metadata["childID"]
                        .as_str()
                        .is_some_and(|child| children.remove(child))
                {
                    receipts.insert(inbox.ok_or("OpenCode 未返回子代理回执标识。")?.to_owned());
                }
            }
            "session.inbox.delivered" => {
                if let Some(id) = inbox {
                    receipts.remove(id);
                }
            }
            "session.execution.succeeded"
                if calls.is_empty() && children.is_empty() && receipts.is_empty() =>
            {
                return Ok(())
            }
            "session.execution.failed"
            | "session.execution.interrupted"
            | "session.execution.cancelled" => return Err(terminal_error(data)),
            _ => {}
        }
    }
    Err("OpenCode 事件流提前关闭。".into())
}

async fn spawn_session_sse_listener(
    app: AppHandle,
    conn: ConnectionHandle,
    session_id: String,
    events: mpsc::UnboundedSender<(String, Value)>,
) -> Result<tokio::task::JoinHandle<()>, String> {
    let request = conn
        .client
        .get(format!("{}/api/event", conn.base_url))
        .header("Authorization", &conn.auth_header)
        .header("Accept", "text/event-stream");
    let mut response =
        tokio::time::timeout(AGENT_READY_TIMEOUT, request.try_clone().unwrap().send())
            .await
            .map_err(|_| "OpenCode event stream startup timed out.".to_string())?
            .and_then(reqwest::Response::error_for_status)
            .map_err(|err| format!("OpenCode event stream unavailable: {err}"))?;
    Ok(tokio::spawn(async move {
        let mut seen = HashSet::new();
        loop {
            let mut parser = SseFrameParser::default();
            while let Ok(Some(chunk)) = response.chunk().await {
                for (event_name, data) in parser.push_chunk(&chunk) {
                    let detail = data.get("data").unwrap_or(&data);
                    if detail
                        .get("sessionID")
                        .or_else(|| detail.pointer("/form/sessionID"))
                        .and_then(Value::as_str)
                        != Some(session_id.as_str())
                        || data
                            .get("id")
                            .and_then(Value::as_str)
                            .is_some_and(|id| !seen.insert(id.to_owned()))
                    {
                        continue;
                    }
                    let event = data
                        .get("type")
                        .and_then(Value::as_str)
                        .unwrap_or(&event_name)
                        .to_owned();
                    if data.get("durable").is_some() {
                        let _ = events.send((event.clone(), data.clone()));
                    }
                    let _ = app.emit(
                        OPENCODE_SESSION_EVENT_NAME,
                        OpenCodeSessionEventPayload {
                            session_id: session_id.clone(),
                            event,
                            data,
                        },
                    );
                }
            }
            loop {
                tokio::time::sleep(AGENT_READY_POLL_INTERVAL).await;
                if let Ok(next) = request
                    .try_clone()
                    .unwrap()
                    .send()
                    .await
                    .and_then(reqwest::Response::error_for_status)
                {
                    response = next;
                    break;
                }
            }
        }
    }))
}

fn normalize_permission_decision(decision: &str) -> &str {
    match decision.trim() {
        "always" => "always",
        "reject" | "deny" | "denied" => "reject",
        "once" | "allow" | "approved" => "once",
        other => other,
    }
}

#[tauri::command]
pub async fn opencode_engine_status(
    engine: State<'_, OpenCodeEngineState>,
) -> Result<OpenCodeEngineStatus, String> {
    let (conn_opt, last_error) = {
        let mut guard = engine.inner.lock().await;
        if let Some(daemon) = guard.daemon.as_mut() {
            match daemon.process.try_wait() {
                Ok(None) => (Some(daemon.connection.clone()), None),
                Ok(Some(status)) => {
                    let tail = read_stderr_tail(&daemon.stderr_tail);
                    let err = if tail.is_empty() {
                        format!("OpenCode exited with status {status}.")
                    } else {
                        format!("OpenCode exited with status {status}: {tail}")
                    };
                    guard.last_error = Some(err.clone());
                    guard.daemon = None;
                    (None, Some(err))
                }
                Err(error) => {
                    let err = format!("Failed to inspect OpenCode process: {error}");
                    guard.last_error = Some(err.clone());
                    guard.daemon = None;
                    (None, Some(err))
                }
            }
        } else {
            (None, guard.last_error.clone())
        }
    };

    if let Some(conn) = conn_opt {
        match query_live_status(&conn).await {
            Ok(status) => Ok(status),
            Err(error) => Ok(OpenCodeEngineStatus {
                base_url: Some(conn.base_url),
                version: conn.version,
                mcp_session_id: Some(conn.mcp_session_id),
                error: Some(error),
                ..Default::default()
            }),
        }
    } else {
        Ok(OpenCodeEngineStatus {
            error: last_error,
            ..Default::default()
        })
    }
}

#[tauri::command]
pub async fn opencode_ensure_started(
    app: AppHandle,
    engine: State<'_, OpenCodeEngineState>,
    external_agent: State<'_, ExternalAgentState>,
    providers: Option<Vec<OpenCodeProviderSyncInput>>,
    default_model: Option<String>,
    tools: Option<Vec<ExternalAgentToolDefinition>>,
    network: Option<MediaNetworkRouteDto>,
    user_motion_skill: Option<bool>,
) -> Result<OpenCodeEngineStatus, String> {
    let providers = providers.unwrap_or_default();
    let mut tools = tools.unwrap_or_default();
    tools.sort_by(|left, right| left.name.cmp(&right.name));
    let tools_json = serde_json::to_string(&tools).map_err(|error| {
        format!("Failed to serialize the current OpenCode tool manifest: {error}")
    })?;

    let (broker_addr, mcp_session_id, capability_token) = external_agent
        .upsert_internal_opencode_session(INTERNAL_MCP_SESSION_ID.to_string(), tools)
        .await?;

    let binary_path = resolve_opencode_binary(Some(&app))?;
    let bundled_root = resolve_bundled_opencode_resources_dir(Some(&app))?;
    let workspace_dir = resolve_runtime_workspace_dir(&app)?;
    let user_skills_root = app
        .path()
        .app_data_dir()
        .map_err(|error| format!("Failed to resolve app_data_dir: {error}"))?
        .join("skills");

    sync_workspace_resources(
        &bundled_root,
        &user_skills_root,
        &workspace_dir,
        user_motion_skill.unwrap_or_default(),
    )?;

    let current_exe = std::env::current_exe()
        .map_err(|error| format!("Failed to resolve current executable path: {error}"))?;
    let (config_json, mut process_env) =
        build_opencode_config_and_secrets(&providers, default_model.as_deref(), &current_exe)?;
    network::apply(&mut process_env, network.as_ref(), &providers)?;

    process_env.insert(
        "STORYBOARD_EXTERNAL_AGENT_BROKER".to_string(),
        broker_addr.to_string(),
    );
    process_env.insert(
        "STORYBOARD_EXTERNAL_AGENT_TOKEN".to_string(),
        capability_token,
    );
    process_env.insert(
        "STORYBOARD_EXTERNAL_AGENT_SESSION".to_string(),
        mcp_session_id.clone(),
    );

    let config_path = workspace_dir.join(".opencode/opencode.jsonc");
    write_utf8_lf_atomic(&config_path, &config_json)?;

    let mut guard = engine.inner.lock().await;
    if let Some(daemon) = guard.daemon.as_mut() {
        let still_alive = matches!(daemon.process.try_wait(), Ok(None));
        if still_alive && daemon.applied_env == process_env {
            let conn = daemon.connection.clone();
            let config_changed = daemon.applied_config_json != config_json;
            if config_changed || daemon.applied_tools_json != tools_json {
                if request_json(&conn, Method::POST, "/api/location/reload", None)
                    .await
                    .is_ok()
                    && request_json(
                        &conn,
                        Method::POST,
                        &format!("/api/location/reload?{}", conn.global_location),
                        None,
                    )
                    .await
                    .is_ok()
                {
                    if let Ok(agents) = wait_for_storyboard_agent(&conn).await {
                        daemon.applied_config_json = config_json;
                        daemon.applied_tools_json = tools_json;
                        let skills = conn.skills().await.unwrap_or_default();
                        guard.last_error = None;
                        return Ok(conn.status(agents, skills));
                    }
                }
                if !config_changed {
                    return Err("OpenCode 工具清单未能刷新，本轮未发送。".to_string());
                }
            } else if let Ok(status) = query_live_status(&conn).await {
                guard.last_error = None;
                return Ok(status);
            }
        }
    }

    if let Some(mut old_daemon) = guard.daemon.take() {
        let _ = old_daemon.process.terminate_and_wait().await;
    }

    match spawn_opencode_daemon(&binary_path, &workspace_dir, &process_env, &mcp_session_id).await {
        Ok((mut daemon, status)) => {
            daemon.applied_config_json = config_json;
            daemon.applied_tools_json = tools_json;
            guard.daemon = Some(daemon);
            guard.last_error = None;
            Ok(status)
        }
        Err(error) => {
            guard.last_error = Some(error.clone());
            Err(error)
        }
    }
}

#[tauri::command]
pub async fn opencode_stop_engine(
    engine: State<'_, OpenCodeEngineState>,
) -> Result<OpenCodeEngineStatus, String> {
    let mut guard = engine.inner.lock().await;
    if let Some(mut daemon) = guard.daemon.take() {
        let _ = daemon.process.terminate_and_wait().await;
    }
    guard.last_error = None;
    Ok(OpenCodeEngineStatus::default())
}

fn normalize_session_id(id: Option<&str>) -> Option<String> {
    id.map(str::trim).filter(|id| !id.is_empty()).map(|id| {
        if id.starts_with("ses") {
            id.to_string()
        } else {
            format!("ses_{id}")
        }
    })
}

#[tauri::command]
pub async fn opencode_create_session(
    engine: State<'_, OpenCodeEngineState>,
    id: Option<String>,
    title: Option<String>,
    model: Option<OpenCodeModelRefInput>,
) -> Result<Value, String> {
    let conn = engine.active_connection().await?;
    let mut body = Map::new();
    body.insert("agent".to_string(), Value::String("agent".to_string()));
    if let Some(session_id) = normalize_session_id(id.as_deref()) {
        body.insert("id".to_string(), Value::String(session_id));
    }
    if let Some(raw_title) = title.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        body.insert("title".to_string(), Value::String(raw_title.to_string()));
    }
    if let Some(model_ref) = model {
        let provider_id = model_ref.provider_id.trim();
        let model_id = model_ref.id.trim();
        if !provider_id.is_empty() && !model_id.is_empty() {
            body.insert(
                "model".to_string(),
                json!({
                    "providerID": provider_id,
                    "id": model_id
                }),
            );
        }
    }
    let resp = request_json(
        &conn,
        Method::POST,
        "/api/session",
        Some(Value::Object(body)),
    )
    .await?;
    if let Some(data_obj) = resp.get("data").and_then(Value::as_object).cloned() {
        let mut merged = data_obj.clone();
        merged.insert("data".to_string(), Value::Object(data_obj));
        return Ok(Value::Object(merged));
    }
    Ok(resp)
}

fn unwrap_opencode_list(resp: Value) -> Value {
    if resp.is_array() {
        return resp;
    }
    for key in ["data", "items", "messages", "sessions"] {
        if let Some(arr) = resp.get(key).and_then(Value::as_array) {
            return Value::Array(arr.clone());
        }
    }
    Value::Array(Vec::new())
}

#[tauri::command]
pub async fn opencode_list_sessions(
    engine: State<'_, OpenCodeEngineState>,
    limit: Option<u32>,
) -> Result<Value, String> {
    let conn = engine.active_connection().await?;
    let path = match limit {
        Some(n) => format!("/api/session?limit={n}"),
        None => "/api/session".to_string(),
    };
    let resp = request_json(&conn, Method::GET, &path, None).await?;
    Ok(unwrap_opencode_list(resp))
}

#[tauri::command]
pub async fn opencode_get_session_messages(
    engine: State<'_, OpenCodeEngineState>,
    session_id: String,
) -> Result<Value, String> {
    let conn = engine.active_connection().await?;
    let encoded = urlencoding::encode(session_id.trim());
    let path = format!("/api/session/{encoded}/message?order=asc");
    let resp = request_json(&conn, Method::GET, &path, None).await?;
    Ok(unwrap_opencode_list(resp))
}

#[tauri::command]
pub async fn opencode_send_turn(
    app: AppHandle,
    engine: State<'_, OpenCodeEngineState>,
    external_agent: State<'_, ExternalAgentState>,
    turn_id: String,
    session_id: String,
    text: String,
    model: Option<OpenCodeModelRefInput>,
    files: Option<Vec<OpenCodeFileAttachmentInput>>,
    context_instructions: Option<String>,
) -> Result<Value, String> {
    let conn = engine.active_connection().await?;
    let session_trimmed = session_id.trim().to_string();
    if session_trimmed.is_empty() {
        return Err("sessionId cannot be empty.".to_string());
    }
    let encoded_session = urlencoding::encode(&session_trimmed).into_owned();

    let (cancel, cancelled) = oneshot::channel();
    {
        let mut interrupt = conn.turn_interrupt.lock().await;
        external_agent
            .bind_internal_opencode_turn(&conn.mcp_session_id, Some(turn_id.clone()))
            .await?;
        *interrupt = Some(SessionTurnInterrupt {
            session_id: session_trimmed.clone(),
            turn_id,
            send: cancel,
        });
    }
    let mut sse_task = None;
    let turn = async {
        if let Some(model_ref) = model {
            let provider_id = model_ref.provider_id.trim();
            let model_id = model_ref.id.trim();
            if !provider_id.is_empty() && !model_id.is_empty() {
                let model_path = format!("/api/session/{encoded_session}/model");
                request_json(
                    &conn,
                    Method::POST,
                    &model_path,
                    Some(json!({
                        "model": {
                            "providerID": provider_id,
                            "id": model_id
                        }
                    })),
                )
                .await?;
            }
        }

        if let Some(instructions) = context_instructions
            .as_deref()
            .filter(|value| !value.trim().is_empty())
        {
            let instructions_path = format!(
                "/api/experimental/session/{encoded_session}/instructions/entries/osc_context"
            );
            request_json(
                &conn,
                Method::PUT,
                &instructions_path,
                Some(json!({ "value": instructions })),
            )
            .await?;
        }

        let (event_tx, mut events) = mpsc::unbounded_channel();
        sse_task =
            Some(spawn_session_sse_listener(app, conn.clone(), session_trimmed, event_tx).await?);

        let files_payload: Vec<Value> = files
            .unwrap_or_default()
            .into_iter()
            .filter(|f| !f.uri.trim().is_empty())
            .map(
                |f| match f.name.as_deref().map(str::trim).filter(|n| !n.is_empty()) {
                    Some(name) => json!({ "uri": f.uri, "name": name }),
                    None => json!({ "uri": f.uri }),
                },
            )
            .collect();

        let prompt_path = format!("/api/session/{encoded_session}/prompt");
        let accepted = request_json(
            &conn,
            Method::POST,
            &prompt_path,
            Some(json!({
                "text": text,
                "files": files_payload
            })),
        )
        .await?;
        let prompt_id = accepted
            .pointer("/data/id")
            .or_else(|| accepted.get("id"))
            .and_then(Value::as_str)
            .ok_or("OpenCode 未返回本轮消息标识。")?;
        tokio::select! {
            result = wait_for_session_delivery(&mut events, prompt_id) => result,
            result = reconcile_session_delivery(&conn, &encoded_session, prompt_id) => result,
        }
    };
    let outcome = tokio::select! {
        result = tokio::time::timeout(SESSION_TURN_TIMEOUT, turn) => result.unwrap_or_else(|_| Err("OpenCode 本轮已超时。".into())),
        _ = cancelled => Err("OpenCode 本轮已取消。".into()),
    };
    if let Some(task) = sse_task {
        task.abort();
    }
    if outcome.is_err() {
        // A background child can still hold the shared MCP capability until its process exits.
        let mut guard = engine.inner.lock().await;
        if let Some(daemon) = guard
            .daemon
            .as_mut()
            .filter(|daemon| daemon.connection.auth_header == conn.auth_header)
        {
            daemon
                .process
                .terminate_and_wait()
                .await
                .map_err(|error| format!("无法停止 OpenCode 回合：{error}"))?;
            guard.daemon = None;
        }
    }
    conn.turn_interrupt.lock().await.take();
    external_agent
        .bind_internal_opencode_turn(&conn.mcp_session_id, None)
        .await?;
    outcome?;

    let messages_path = format!("/api/session/{encoded_session}/message?order=asc");
    let resp = request_json(&conn, Method::GET, &messages_path, None).await?;
    Ok(unwrap_opencode_list(resp))
}

#[tauri::command]
pub async fn opencode_interrupt_session(
    engine: State<'_, OpenCodeEngineState>,
    session_id: String,
    turn_id: String,
) -> Result<Value, String> {
    let conn = engine.active_connection().await?;
    let mut interrupt = conn.turn_interrupt.lock().await;
    if interrupt
        .as_ref()
        .is_some_and(|active| active.session_id == session_id && active.turn_id == turn_id)
    {
        let _ = interrupt.take().unwrap().send.send(());
        return Ok(json!({ "ok": true }));
    }
    Err("OpenCode 当前没有匹配的待取消回合。".into())
}

#[tauri::command]
pub async fn opencode_reply_permission(
    engine: State<'_, OpenCodeEngineState>,
    session_id: String,
    request_id: String,
    decision: String,
    message: Option<String>,
) -> Result<Value, String> {
    let conn = engine.active_connection().await?;
    let encoded_session = urlencoding::encode(session_id.trim());
    let encoded_request = urlencoding::encode(request_id.trim());
    let path = format!("/api/session/{encoded_session}/permission/{encoded_request}/reply");
    let normalized_decision = normalize_permission_decision(&decision);
    let mut body = Map::new();
    body.insert(
        "decision".to_string(),
        Value::String(normalized_decision.to_string()),
    );
    if let Some(msg) = message.as_deref().filter(|m| !m.trim().is_empty()) {
        body.insert("message".to_string(), Value::String(msg.to_string()));
    }
    request_json(&conn, Method::POST, &path, Some(Value::Object(body))).await
}

#[tauri::command]
pub async fn opencode_reply_form(
    engine: State<'_, OpenCodeEngineState>,
    session_id: String,
    form_id: String,
    answer: Value,
) -> Result<Value, String> {
    let conn = engine.active_connection().await?;
    let encoded_session = urlencoding::encode(session_id.trim());
    let encoded_form = urlencoding::encode(form_id.trim());
    let action = if answer.is_null() { "cancel" } else { "reply" };
    let path = format!("/api/session/{encoded_session}/form/{encoded_form}/{action}");
    request_json(
        &conn,
        Method::POST,
        &path,
        (!answer.is_null()).then(|| json!({ "answer": answer })),
    )
    .await
}

#[tauri::command]
pub async fn opencode_generate_text(
    engine: State<'_, OpenCodeEngineState>,
    prompt: String,
    model: OpenCodeModelRefInput,
    parent_turn_id: Option<String>,
) -> Result<OpenCodeGenerateTextResponse, String> {
    let provider_id = model.provider_id.trim();
    let model_id = model.id.trim();
    if provider_id.is_empty() || model_id.is_empty() {
        return Err("请先选择可用的文字模型。".to_string());
    }
    let conn = engine.active_connection().await?;
    wait_for_model(&conn, provider_id, model_id).await?;
    if let Some(owner) = parent_turn_id {
        if !conn
            .turn_interrupt
            .lock()
            .await
            .as_ref()
            .is_some_and(|turn| turn.turn_id == owner)
        {
            return Err("发起此节点任务的回合已结束，本次未发送。".into());
        }
    }
    let resp = request_json(
        &conn,
        Method::POST,
        "/api/experimental/generate/text",
        Some(json!({ "prompt": prompt, "model": { "providerID": provider_id, "id": model_id } })),
    )
    .await?;
    let text = resp
        .pointer("/data/text")
        .and_then(Value::as_str)
        .or_else(|| resp.get("text").and_then(Value::as_str))
        .unwrap_or_default()
        .to_string();
    Ok(OpenCodeGenerateTextResponse { text })
}

async fn wait_for_model(
    conn: &ConnectionHandle,
    provider_id: &str,
    model_id: &str,
) -> Result<(), String> {
    let path = format!("/api/model?{}", conn.global_location);
    tokio::time::timeout(AGENT_READY_TIMEOUT, async {
        loop {
            let models = request_json(conn, Method::GET, &path, None).await?;
            if models
                .get("data")
                .unwrap_or(&models)
                .as_array()
                .is_some_and(|items| {
                    items.iter().any(|model| {
                        model["providerID"].as_str() == Some(provider_id)
                            && model["id"].as_str() == Some(model_id)
                    })
                })
            {
                return Ok(());
            }
            tokio::time::sleep(AGENT_READY_POLL_INTERVAL).await;
        }
    })
    .await
    .map_err(|_| format!("OpenCode 模型尚未就绪：{provider_id}/{model_id}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn opencode_config_disables_default_agents_and_never_persists_plaintext_api_keys() {
        let raw_secret = "sk-live-ultra-secret-token-99887766";
        let providers = vec![OpenCodeProviderSyncInput {
            id: "openai-main".to_string(),
            name: "Main OpenAI Gateway".to_string(),
            package: "@opencode/ai/providers/openai-compatible".to_string(),
            base_url: Some("https://api.example.com/v1".to_string()),
            api_key: Some(raw_secret.to_string()),
            headers: HashMap::from([("X-Client".to_string(), "osc".to_string())]),
            models: vec![OpenCodeProviderModelSyncInput {
                id: "gpt-4.1".to_string(),
                model_id: Some("gpt-4.1-2025-04-14".to_string()),
                name: Some("GPT-4.1".to_string()),
                context_limit: Some(128_000),
                output_limit: Some(16_384),
                reasoning_effort: None,
            }],
        }];

        let (jsonc, secrets) = build_opencode_config_and_secrets(
            &providers,
            Some("openai-main/gpt-4.1"),
            Path::new(r"\\?\E:\apps\open-storyboard-canvas.exe"),
        )
        .expect("build opencode.jsonc");

        assert!(!jsonc.contains("\r\n"), "config must use LF line endings");
        assert!(
            !jsonc.contains(raw_secret),
            "plaintext API key must never appear in opencode.jsonc"
        );
        assert_eq!(
            secrets.get("OSC_OC_KEY_OPENAI_MAIN").map(String::as_str),
            Some(raw_secret)
        );

        let parsed: Value = serde_json::from_str(&jsonc).expect("valid JSON document");
        assert_eq!(parsed["default_agent"], "agent");
        assert_eq!(parsed["model"], "openai-main/gpt-4.1");
        for built_in in ["build", "plan", "general", "explore"] {
            assert_eq!(parsed["agents"][built_in]["disabled"], true);
        }

        let prov = &parsed["providers"]["openai-main"];
        assert_eq!(prov["env"], json!(["OSC_OC_KEY_OPENAI_MAIN"]));
        assert_eq!(prov["settings"]["apiKey"], "{env:OSC_OC_KEY_OPENAI_MAIN}");
        assert_eq!(prov["settings"]["baseURL"], "https://api.example.com/v1");
        assert_eq!(prov["models"]["gpt-4.1"]["modelID"], "gpt-4.1-2025-04-14");
        assert_eq!(prov["models"]["gpt-4.1"]["limit"]["context"], 128_000);
        assert_eq!(prov["models"]["gpt-4.1"]["limit"]["output"], 16_384);

        let mcp = &parsed["mcp"]["servers"]["storyboard_canvas"];
        assert_eq!(mcp["type"], "local");
        assert_eq!(mcp["codemode"], false);
        assert_eq!(mcp["protocol"], "legacy");
        assert_eq!(
            mcp["command"],
            json!([
                "E:\\apps\\open-storyboard-canvas.exe",
                "--external-agent-mcp"
            ])
        );
        assert_eq!(
            mcp["environment"]["STORYBOARD_EXTERNAL_AGENT_TOKEN"],
            "{env:STORYBOARD_EXTERNAL_AGENT_TOKEN}"
        );
    }

    #[test]
    fn isolated_opencode_env_stays_inside_the_runtime_workspace() {
        let temp = tempfile::tempdir().expect("tempdir");
        let mut env = BTreeMap::new();
        env.insert(
            "STORYBOARD_EXTERNAL_AGENT_TOKEN".to_string(),
            "keep".to_string(),
        );
        apply_isolated_opencode_env(temp.path(), &mut env).expect("isolate");
        let config = PathBuf::from(env.get("XDG_CONFIG_HOME").expect("XDG_CONFIG_HOME"));
        let home = config.parent().expect("isolated home").to_path_buf();
        assert!(home.starts_with(temp.path()));
        assert!(home.ends_with("isolated-home"));
        assert!(PathBuf::from(env.get("XDG_DATA_HOME").unwrap()).starts_with(&home));
        assert!(PathBuf::from(env.get("XDG_CACHE_HOME").unwrap()).starts_with(&home));
        assert_eq!(
            Path::new(&env["OPENCODE_CONFIG_DIR"]),
            temp.path().join(".opencode")
        );
        assert_eq!(
            Path::new(&env["OPENCODE_CONFIG"]),
            temp.path().join(".opencode/opencode.jsonc")
        );
        assert_eq!(Path::new(&env["OPENCODE_TEST_HOME"]), home);
        assert_eq!(env["OPENCODE_DISABLE_PROJECT_CONFIG"], "1");
        assert_eq!(
            env.get("STORYBOARD_EXTERNAL_AGENT_TOKEN")
                .map(String::as_str),
            Some("keep")
        );
        assert!(config.is_dir());
    }

    #[test]
    fn strips_windows_verbatim_prefix_for_drive_and_unc_paths() {
        assert_eq!(
            strip_windows_verbatim_prefix(PathBuf::from(r"\\?\C:\Users\Administrator\work")),
            PathBuf::from(r"C:\Users\Administrator\work")
        );
        assert_eq!(
            strip_windows_verbatim_prefix(PathBuf::from(r"\\?\UNC\server\share\dir")),
            PathBuf::from(r"\\server\share\dir")
        );
    }

    #[test]
    fn sse_parser_reassembles_fragmented_frames() {
        let mut parser = SseFrameParser::default();
        assert!(parser
            .push_chunk(b"event: session.step\ndata: {\"step\":")
            .is_empty());
        let out = parser.push_chunk(b"1}\n\n");
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].0, "session.step");
        assert_eq!(out[0].1, json!({"step": 1}));
    }

    #[tokio::test]
    async fn bundled_sidecar_boots_syncs_workspace_and_registers_storyboard_agent() {
        let Ok(binary) = resolve_opencode_binary(None) else {
            return;
        };
        let bundled = resolve_bundled_opencode_resources_dir(None).expect("bundled resources");
        let temp = tempfile::tempdir().expect("tempdir");
        let raw_ws = temp.path().join("workspace");
        let user_skills = temp.path().join("user-skills");
        std::fs::create_dir_all(&raw_ws).unwrap();
        std::fs::create_dir_all(&user_skills).unwrap();
        let clean_ws = canonicalize_clean_path(&raw_ws).unwrap();

        let selected = user_skills.join("mg-sdk");
        std::fs::create_dir_all(&selected).unwrap();
        std::fs::write(
            selected.join("SKILL.md"),
            "---\nname: mg-sdk\ndescription: Fixture motion package\n---\n[example](sample.md)",
        )
        .unwrap();
        std::fs::write(selected.join("sample.md"), "user reference").unwrap();
        sync_workspace_resources(&bundled, &user_skills, &clean_ws, true).unwrap();
        let projected = clean_ws.join(".opencode/agent-skills/mg-sdk");
        for file in ["SKILL.md", "sample.md"] {
            assert_eq!(
                std::fs::read(projected.join(file)).unwrap(),
                std::fs::read(selected.join(file)).unwrap()
            );
        }
        sync_workspace_resources(&bundled, &user_skills, &clean_ws, false).unwrap();
        assert!(!projected.join("sample.md").exists());
        for file in ["SKILL.md", "references/styles.md"] {
            assert_eq!(
                std::fs::read(projected.join(file)).unwrap(),
                std::fs::read(bundled.join("skills/mg-sdk").join(file)).unwrap()
            );
        }

        let proxy = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let network = serde_json::from_value(json!({"route":"custom-proxy","customProxyUrl":format!("http://{}",proxy.local_addr().unwrap())})).unwrap();
        let provider = serde_json::from_value(json!({
            "id": "local-probe", "name": "Local probe", "baseUrl": "http://fixture.invalid/v1", "apiKey": "local-only-test",
            "package": "@ai-sdk/openai-compatible", "models": [{ "id": "probe-model", "reasoningEffort":"none" }]
        })).unwrap();
        let (cfg, mut env_map) = build_opencode_config_and_secrets(
            std::slice::from_ref(&provider),
            Some("local-probe/probe-model"),
            &std::env::current_exe().unwrap(),
        )
        .unwrap();
        network::apply(&mut env_map, Some(&network), &[provider]).unwrap();
        let request = tokio::spawn(async move {
            use tokio::io::AsyncWriteExt;
            loop {
                let (socket, _) = proxy.accept().await.unwrap();
                let mut reader = BufReader::new(socket);
                let mut lines = (&mut reader).lines();
                let path = lines.next_line().await.unwrap().unwrap();
                assert!(path.starts_with("POST http://fixture.invalid/v1/chat/completions"));
                let mut length = 0;
                while let Some(line) = lines.next_line().await.unwrap() {
                    if line.is_empty() {
                        break;
                    }
                    if let Some((key, value)) = line.split_once(':') {
                        if key.eq_ignore_ascii_case("content-length") {
                            length = value.trim().parse().unwrap();
                        }
                    }
                }
                let mut payload = vec![0; length];
                reader.read_exact(&mut payload).await.unwrap();
                let payload: Value = serde_json::from_slice(&payload).unwrap();
                assert_eq!(payload["reasoning_effort"], "none");
                reader.get_mut().write_all(b"HTTP/1.1 400 Bad Request\r\nContent-Type: application/json\r\nContent-Length: 39\r\nConnection: close\r\n\r\n{\"error\":{\"message\":\"fixture refusal\"}}").await.unwrap();
                if payload["tools"]
                    .as_array()
                    .is_some_and(|tools| !tools.is_empty())
                {
                    break;
                }
            }
        });
        env_map.insert(
            "OPENCODE_DISABLE_MODELS_FETCH".to_string(),
            "true".to_string(),
        );
        env_map.insert(
            "STORYBOARD_EXTERNAL_AGENT_BROKER".to_string(),
            "127.0.0.1:9".to_string(),
        );
        env_map.insert(
            "STORYBOARD_EXTERNAL_AGENT_TOKEN".to_string(),
            "test-token".to_string(),
        );
        env_map.insert(
            "STORYBOARD_EXTERNAL_AGENT_SESSION".to_string(),
            "opencode-internal".to_string(),
        );
        write_utf8_lf_atomic(&clean_ws.join(".opencode/opencode.jsonc"), &cfg).unwrap();

        let (mut daemon, status) =
            spawn_opencode_daemon(&binary, &clean_ws, &env_map, "opencode-internal")
                .await
                .expect("spawn opencode v2.4.3 daemon");

        assert!(status.running);
        assert!(clean_ws.join("isolated-home").join("config").is_dir());
        assert!(clean_ws.join("isolated-home").join("data").is_dir());
        assert!(status.agents.iter().any(|a| a.id == "agent"));
        assert!(status.agents.iter().any(|a| a.id == "code-agent"));
        assert!(!status
            .agents
            .iter()
            .any(|a| ["build", "plan", "general", "explore"].contains(&a.id.as_str())));
        wait_for_model(&daemon.connection, "local-probe", "probe-model")
            .await
            .unwrap();
        let app_skills: HashSet<String> = std::fs::read_dir(bundled.join("skills"))
            .unwrap()
            .map(Result::unwrap)
            .filter(|item| item.path().join("SKILL.md").is_file())
            .map(|item| item.file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(app_skills.len(), 12);
        assert!(!app_skills.contains("canvas-ops"));
        let expected: HashSet<String> = app_skills
            .into_iter()
            .chain(["browser", "opencode", "report"].map(str::to_string))
            .collect();
        let skill_ids: HashSet<String> = status.skills.into_iter().map(|skill| skill.id).collect();
        assert_eq!(skill_ids, expected);

        for run_id in [
            "b708e2c7-17d0-4e54-b967-54a3b2f24ad1",
            "a8695b98-6394-43f2-aeb8-b24035231a35",
        ] {
            let expected = normalize_session_id(Some(run_id)).unwrap();
            let response = request_json(
                &daemon.connection,
                Method::POST,
                "/api/session",
                Some(json!({ "id": expected, "agent": "agent", "title":"Engine test", "model":{"providerID":"local-probe","id":"probe-model"} })),
            )
            .await
            .unwrap();
            assert_eq!(response["data"]["id"], expected);
        }
        let session = "ses_a8695b98-6394-43f2-aeb8-b24035231a35";
        let accepted = request_json(
            &daemon.connection,
            Method::POST,
            &format!("/api/session/{session}/prompt"),
            Some(json!({"text":"fixture","files":[]})),
        )
        .await
        .unwrap();
        let error = tokio::time::timeout(
            Duration::from_secs(20),
            reconcile_session_delivery(
                &daemon.connection,
                session,
                accepted["data"]["id"].as_str().unwrap(),
            ),
        )
        .await
        .unwrap()
        .unwrap_err();
        assert!(error.contains("fixture refusal"), "{error}");
        request.await.unwrap();
        daemon.process.terminate_and_wait().await.unwrap();
    }
}
