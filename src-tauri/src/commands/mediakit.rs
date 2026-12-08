use super::external_agent::process_tree::spawn_with_visibility;
use serde_json::{json, Value};
use std::{
    path::{Path, PathBuf},
    process::Stdio,
    sync::LazyLock,
    time::Duration,
};
use tauri::{AppHandle, Manager};
use tokio::{
    io::{AsyncRead, AsyncReadExt},
    process::Command,
};
#[path = "mediakit_install.rs"]
pub(crate) mod install;
#[path = "mediakit_upload.rs"]
mod upload;

pub(super) const ENDPOINT: &str = "https://mediakit.cn-beijing.volces.com";
static SCHEMAS: LazyLock<Value> = LazyLock::new(|| {
    serde_json::from_str(include_str!("mediakit-schemas.json")).expect("pinned schemas")
});
static INPUT_FORMATS: LazyLock<Value> = LazyLock::new(|| {
    serde_json::from_str(include_str!(
        "../../../src/features/mediakit/input-formats.json"
    ))
    .expect("MediaKit input formats")
});

pub(super) fn supports_tool(id: &str) -> bool {
    SCHEMAS.get(id).is_some()
}
fn bound_ref(token: &str) -> Result<super::secrets::SecretRef, String> {
    let r = super::secrets::credential_ref_from_token(token).map_err(|e| e.to_string())?;
    if r.namespace != "settings" || r.id != "mediakit-cloud-api-key" {
        return Err("MediaKit 凭证与渠道不匹配".into());
    }
    Ok(r)
}
fn credential(token: &str) -> Result<String, String> {
    super::secrets::resolve_required(&bound_ref(token)?).map_err(|e| e.to_string())
}
async fn read_pipe(pipe: impl AsyncRead + Unpin) -> std::io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    pipe.take(2_097_153).read_to_end(&mut bytes).await?;
    if bytes.len() > 2_097_152 {
        return Err(std::io::Error::other("MediaKit output limit"));
    }
    Ok(bytes)
}
async fn run(
    exe: &Path,
    args: &[String],
    key: Option<&str>,
    home: &Path,
    seconds: u64,
) -> Result<(Vec<u8>, bool), String> {
    std::fs::create_dir_all(home).map_err(|e| e.to_string())?;
    let mut cmd = Command::new(exe);
    cmd.args(args).current_dir(home).env_clear();
    for name in [
        "SystemRoot",
        "WINDIR",
        "TEMP",
        "TMP",
        "TMPDIR",
        "HTTP_PROXY",
        "HTTPS_PROXY",
        "NO_PROXY",
        "http_proxy",
        "https_proxy",
        "no_proxy",
        "SSL_CERT_FILE",
        "SSL_CERT_DIR",
    ] {
        if let Some(value) = std::env::var_os(name) {
            cmd.env(name, value);
        }
    }
    cmd.env("USERPROFILE", home)
        .env("HOME", home)
        .env("MEDIAKIT_DISABLE_UPDATE_CHECK", "true")
        .env("MEDIAKIT_ENDPOINT", ENDPOINT);
    if let Some(key) = key {
        cmd.env("MEDIAKIT_API_KEY", key);
    }
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut tree = spawn_with_visibility(&mut cmd, true).map_err(|_| "MediaKit 启动失败")?;
    let stdout = tree.take_stdout().ok_or("缺少标准输出")?;
    let stderr = tree.take_stderr().ok_or("缺少诊断输出")?;
    match tokio::time::timeout(Duration::from_secs(seconds), async {
        tokio::try_join!(read_pipe(stdout), read_pipe(stderr), tree.wait())
    })
    .await
    {
        Ok(Ok((bytes, _, status))) => Ok((bytes, status.success())),
        _ => {
            let _ = tree.terminate_and_wait().await;
            Err("MediaKit 超时或输出超限，请查询已有任务".into())
        }
    }
}
fn parse_reply(bytes: &[u8], ok: bool, query: bool, key: &str) -> Result<Value, String> {
    let mut value: Value =
        serde_json::from_slice(bytes).map_err(|_| "MediaKit 未返回有效 JSON，提交状态未知")?;
    fn redact(v: &mut Value, key: &str) {
        match v {
            Value::String(s) if !key.is_empty() => *s = s.replace(key, "[redacted]"),
            Value::Array(a) => a.iter_mut().for_each(|v| redact(v, key)),
            Value::Object(m) => m.values_mut().for_each(|v| redact(v, key)),
            _ => {}
        }
    }
    redact(&mut value, key);
    let terminal_failure = query
        && matches!(
            value["status"].as_str(),
            Some("failed" | "canceled" | "cancelled")
        );
    if terminal_failure
        || !ok
        || !value.is_object()
        || value["success"] == false
        || !value["error"].is_null()
    {
        // Server errors may echo signed media URLs, request headers or local paths.
        let code = value
            .pointer("/error/code")
            .and_then(Value::as_str)
            .filter(|s| {
                s.len() < 96
                    && s.bytes()
                        .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
            })
            .unwrap_or("request_failed");
        let message = format!("MediaKit 请求失败 ({code})");
        let definite_failure = value["success"] == false
            && (matches!(value["error_type"].as_str(), Some("client" | "api"))
                || (value["error_type"].is_null() && value.pointer("/error/code").is_some()));
        if terminal_failure || definite_failure {
            let mut failure = json!({"success":false,"error":{"code":code,"message":message}});
            if terminal_failure {
                failure["status"] = value["status"].clone();
                failure["task_id"] = value["task_id"].clone();
            }
            return Ok(failure);
        }
        return Err(message);
    }
    Ok(value)
}
fn checked_source(input: &str, root: &Path) -> Result<String, String> {
    if let Ok(url) = reqwest::Url::parse(input) {
        if matches!(url.scheme(), "https" | "http" | "mediakit" | "tos" | "vod")
            && url.has_host()
            && url.username().is_empty()
            && url.password().is_none()
        {
            return Ok(input.into());
        }
    }
    let path = if input.starts_with("file:") {
        let url = reqwest::Url::parse(input).map_err(|_| "无效本地媒体地址")?;
        if url.host().is_some() {
            return Err("拒绝网络文件路径".into());
        }
        url.to_file_path().map_err(|_| "无效本地媒体地址")?
    } else {
        PathBuf::from(input)
    };
    use std::path::Component;
    if !path.is_absolute()
        || path.to_string_lossy().starts_with("//")
        || path.to_string_lossy().starts_with(r"\\")
    {
        return Err("拒绝网络、设备或相对路径".into());
    }
    #[cfg(windows)]
    if !matches!(path.components().next(),Some(Component::Prefix(p)) if matches!(p.kind(),std::path::Prefix::Disk(_)))
    {
        return Err("拒绝网络或设备路径".into());
    }
    let relative = path
        .strip_prefix(root)
        .map_err(|_| "本地文件须先导入画布媒体库")?;
    for part in relative.components() {
        let Component::Normal(name) = part else {
            return Err("无效本地媒体路径".into());
        };
        #[cfg(windows)]
        {
            let name = name.to_string_lossy();
            let stem = name
                .split('.')
                .next()
                .unwrap_or("")
                .trim_end()
                .to_ascii_uppercase();
            if name.contains(':')
                || name.ends_with(['.', ' '])
                || matches!(
                    stem.as_str(),
                    "CON" | "PRN" | "NUL" | "AUX" | "CONIN$" | "CONOUT$"
                )
                || ["COM", "LPT"].iter().any(|prefix| {
                    stem.strip_prefix(prefix).is_some_and(|n| {
                        ["1", "2", "3", "4", "5", "6", "7", "8", "9", "¹", "²", "³"].contains(&n)
                    })
                })
            {
                return Err("拒绝设备或备用数据流".into());
            }
        }
        #[cfg(not(windows))]
        let _ = name;
    }
    let allowed = ["images", "videos", "audio", "audios"]
        .iter()
        .any(|name| relative.starts_with(name));
    let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("");
    let stem = stem
        .strip_prefix("custom-local-channel-job-")
        .unwrap_or(stem);
    let uuid = stem
        .rsplit_once('-')
        .filter(|(_, i)| i.parse::<u32>().is_ok())
        .map(|(id, _)| id);
    let managed_audio = path.parent() == Some(root)
        && (uuid::Uuid::parse_str(stem).is_ok()
            || uuid.is_some_and(|s| uuid::Uuid::parse_str(s).is_ok()))
        && matches!(
            path.extension().and_then(|e| e.to_str()),
            Some("mp3" | "wav" | "m4a" | "ogg" | "aac" | "flac" | "opus" | "webm")
        );
    let extension = media_extension(&path);
    if !(allowed || managed_audio) || !is_managed_extension(&extension) {
        return Err("本地文件须先导入画布媒体库".into());
    }
    // Only inspect components after the lexical allowlist, without following user-controlled links.
    let mut current = root.to_path_buf();
    for part in relative.components() {
        current.push(part);
        let meta = std::fs::symlink_metadata(&current).map_err(|_| "找不到本地媒体")?;
        #[cfg(windows)]
        let link = std::os::windows::fs::MetadataExt::file_attributes(&meta) & 0x400 != 0;
        #[cfg(not(windows))]
        let link = meta.is_symlink();
        if link {
            return Err("拒绝链接媒体路径".into());
        }
        if current == path && !meta.is_file() {
            return Err("本地媒体必须为普通文件".into());
        }
    }
    Ok(path.to_string_lossy().into_owned())
}
fn is_managed_extension(extension: &str) -> bool {
    INPUT_FORMATS["managedMedia"]
        .as_array()
        .unwrap()
        .iter()
        .any(|value| value == extension)
}
fn media_extension(path: &Path) -> String {
    path.extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
}
fn check_tool_format(tool: &str, field: &str, source: &str) -> Result<(), String> {
    let role = match field {
        "video_url" | "video_urls" => "video",
        "target_face_url" => "image",
        "audio_url" => "audio",
        _ => return Ok(()),
    };
    let Some(allowed) = INPUT_FORMATS["overrides"][tool][role]
        .as_array()
        .or_else(|| INPUT_FORMATS[role].as_array())
    else {
        return Ok(());
    };
    let remote = reqwest::Url::parse(source)
        .ok()
        .filter(|u| matches!(u.scheme(), "http" | "https" | "vod" | "tos" | "mediakit"));
    let path = remote.as_ref().map_or(source, |u| u.path());
    let ext = media_extension(Path::new(path));
    let known_suffix = ext == "m3u8" || is_managed_extension(&ext);
    if (remote.is_none() || known_suffix) && !allowed.iter().any(|value| value == &ext) {
        return Err("媒体文件格式不受此工具支持".into());
    }
    Ok(())
}
fn validate(schema: &Value, v: &Value) -> bool {
    let all = |k: &str| schema[k].as_array().into_iter().flatten();
    if schema.get("const").is_some_and(|c| c != v)
        || schema["enum"].as_array().is_some_and(|a| !a.contains(v))
    {
        return false;
    }
    if all("required").any(|k| k.as_str().is_none_or(|k| v.get(k).is_none())) {
        return false;
    }
    if schema["anyOf"]
        .as_array()
        .is_some_and(|a| !a.iter().any(|s| validate(s, v)))
        || all("allOf").any(|s| validate(&s["if"], v) && !validate(&s["then"], v))
    {
        return false;
    }
    if let (Some(props), Some(obj)) = (schema["properties"].as_object(), v.as_object()) {
        if obj.iter().any(|(k, v)| match props.get(k) {
            Some(s) => !validate(s, v),
            None => schema["type"] == "object",
        }) {
            return false;
        }
    }
    let range = |n: f64, lo: &str, hi: &str| {
        schema[lo].as_f64().is_none_or(|m| n >= m) && schema[hi].as_f64().is_none_or(|m| n <= m)
    };
    if v.as_f64().is_some_and(|n| !range(n, "minimum", "maximum")) {
        return false;
    }
    match schema["type"].as_str() {
        None => true,
        Some("object") => v.is_object(),
        Some("array") => v.as_array().is_some_and(|a| {
            range(a.len() as f64, "minItems", "maxItems")
                && a.iter().all(|i| validate(&schema["items"], i))
        }),
        Some("string") => v.as_str().is_some_and(|s| {
            !s.contains('\0')
                && range(s.chars().count() as f64, "minLength", "maxLength")
                && schema["pattern"]
                    .as_str()
                    .is_none_or(|p| regex::Regex::new(p).is_ok_and(|r| r.is_match(s)))
        }),
        Some("number") => v.is_number(),
        Some("integer") => v.is_i64() || v.is_u64(),
        Some("boolean") => v.is_boolean(),
        _ => false,
    }
}
fn is_async(tool: &str) -> bool {
    SCHEMAS[tool]["parameters"]["properties"]
        .get("client_token")
        .is_some()
}
pub(super) fn valid_id(s: &str) -> bool {
    (1..=256).contains(&s.len())
        && s.as_bytes()[0].is_ascii_alphanumeric()
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"_-.".contains(&c))
}
fn submit_reply(tool: &str, value: Value) -> Result<Value, String> {
    if value["success"] == false {
        return Ok(value);
    }
    if is_async(tool) {
        let id = value["task_id"]
            .as_str()
            .filter(|s| valid_id(s))
            .ok_or("缺少有效云端任务编号，提交状态未知")?;
        if value["success"] != true {
            return Err("未确认云端受理，提交状态未知".into());
        }
        let mut receipt = json!({"success":true,"task_id":id});
        if let Some(request) = value["request_id"].as_str().filter(|s| valid_id(s)) {
            receipt["request_id"] = json!(request);
        }
        return Ok(receipt);
    }
    let url = value["image_url"]
        .as_str()
        .filter(|s| {
            reqwest::Url::parse(s).is_ok_and(|u| {
                matches!(u.scheme(), "http" | "https" | "tos" | "vod")
                    && u.has_host()
                    && u.username().is_empty()
                    && u.password().is_none()
            })
        })
        .ok_or("缺少有效图片结果")?;
    let mut output = json!({"image_url":url});
    for key in ["image_width", "image_height", "image_size"] {
        if let Some(n) = value[key].as_u64() {
            output[key] = json!(n);
        }
    }
    if let Some(format) = value["image_format"]
        .as_str()
        .filter(|s| s.len() <= 16 && s.bytes().all(|c| c.is_ascii_alphanumeric()))
    {
        output["image_format"] = json!(format);
    }
    Ok(output)
}
fn prepare(tool: &str, params: &mut Value, root: &Path) -> Result<Vec<String>, String> {
    let spec = SCHEMAS.get(tool).ok_or("未知 MediaKit 工具")?;
    let schema = &spec["parameters"];
    if params.to_string().len() > 80_000 || !validate(schema, params) {
        return Err("MediaKit 参数不符合工具定义".into());
    }
    if is_async(tool) && !params["client_token"].is_string() {
        return Err("异步任务必须提供 client_token".into());
    }
    if params["client_token"]
        .as_str()
        .is_some_and(|s| s.is_empty() || s.len() > 64 || !s.bytes().all(|c| (32..127).contains(&c)))
    {
        return Err("无效 client_token".into());
    }
    fn media(v: &mut Value, s: &Value, root: &Path, tool: &str, field: &str) -> Result<(), String> {
        if s["format"]
            .as_str()
            .is_some_and(|f| f.starts_with("media-"))
        {
            let source = checked_source(v.as_str().ok_or("无效媒体参数")?, root)?;
            check_tool_format(tool, field, &source)?;
            *v = Value::String(source);
        } else if let Some(a) = v.as_array_mut() {
            for item in a {
                media(item, &s["items"], root, tool, field)?
            }
        } else if let Some(m) = v.as_object_mut() {
            for (k, item) in m {
                media(item, &s["properties"][k], root, tool, k)?
            }
        }
        Ok(())
    }
    media(params, schema, root, tool, "")?;
    let mut args = vec![
        "--cloud".into(),
        spec["domain"].as_str().unwrap().into(),
        tool.into(),
    ];
    for (key, v) in params.as_object().ok_or("无效工具参数")? {
        args.push(format!(
            "--{}={}",
            key.replace('_', "-"),
            v.as_str()
                .map(String::from)
                .unwrap_or_else(|| v.to_string())
        ));
    }
    Ok(args)
}
#[tauri::command]
pub async fn mediakit_doctor(app: AppHandle, credential_token: String) -> Result<Value, String> {
    let key = credential(&credential_token)?;
    let (exe, home) = install::paths(&app)?;
    let (bytes, ok) = run(
        &exe,
        &["--cloud".into(), "doctor".into()],
        Some(&key),
        &home,
        30,
    )
    .await?;
    let ready = String::from_utf8_lossy(&bytes)
        .lines()
        .any(|l| l.trim() == "- cloud_ready: true");
    Ok(json!({"ok":ok&&ready,"cloudReady":ready,"version":install::VERSION}))
}
#[tauri::command]
pub async fn mediakit_execute(
    app: AppHandle,
    tool: String,
    mut params: Value,
    credential_token: String,
) -> Result<Value, String> {
    let mut prepare_request = || -> Result<_, String> {
        let root = app.path().app_data_dir().map_err(|e| e.to_string())?;
        let args = prepare(&tool, &mut params, &root)?;
        let key = credential(&credential_token)?;
        if key.is_empty()
            || args
                .iter()
                .any(|arg| arg.contains(&key) || arg.contains("__SC_SECRET_"))
        {
            return Err("请求参数不能包含凭据".into());
        }
        let (exe, home) = install::paths(&app)?;
        if !exe.is_file() {
            return Err("MediaKit 尚未安装".into());
        }
        Ok((args, key, exe, home))
    };
    let (args, key, exe, home) = match prepare_request() {
        Ok(prepared) => prepared,
        Err(message) => {
            return Ok(
                json!({"success":false,"error":{"code":"PreflightFailed","message":message}}),
            )
        }
    };
    if tool == "lip-sync" {
        return submit_reply(&tool, upload::lip_sync(params, &key).await?);
    }
    let (bytes, ok) = run(&exe, &args, Some(&key), &home, 3600).await?;
    submit_reply(&tool, parse_reply(&bytes, ok, false, &key)?)
}
#[tauri::command]
pub async fn mediakit_query(
    app: AppHandle,
    task_id: String,
    credential_token: String,
) -> Result<Value, String> {
    if !valid_id(&task_id) {
        return Err("无效任务编号".into());
    }
    let key = credential(&credential_token)?;
    let (exe, home) = install::paths(&app)?;
    let (bytes, ok) = run(
        &exe,
        &[
            "--cloud".into(),
            "shared".into(),
            "query-task".into(),
            "--task-id".into(),
            task_id,
        ],
        Some(&key),
        &home,
        90,
    )
    .await?;
    parse_reply(&bytes, ok, true, &key)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn structured_flags_and_errors() {
        let mut p = json!({"video_urls":["https://a.test/a,b","https://a.test/c"],"client_token":"test-id"});
        let args = prepare("drama-script", &mut p, std::path::Path::new(".")).unwrap();
        assert!(args.contains(&r#"--video-urls=["https://a.test/a,b","https://a.test/c"]"#.into()));
        assert!(parse_reply(
            br#"{"success":false,"error":"secret-value"}"#,
            true,
            false,
            "secret-value"
        )
        .unwrap_err()
        .find("secret-value")
        .is_none());
        let rejected=parse_reply(br#"{"success":false,"error_type":"api","error":{"code":"InvalidParameter","message":"secret-value"}}"#,true,false,"secret-value").unwrap();
        assert_eq!(rejected["success"], false);
        assert!(!rejected.to_string().contains("secret-value"));
        assert!(parse_reply(
            br#"{"success":false,"error_type":"transport","error":"network"}"#,
            false,
            false,
            "secret-value"
        )
        .is_err());
        assert!(prepare(
            "drama-script",
            &mut json!({"video_urls":["C:/private.txt"]}),
            std::path::Path::new(".")
        )
        .is_err());
    }
}
#[cfg(test)]
mod review_tests {
    use super::*;
    #[test]
    fn dedicated_ref_only_without_keyring_access() {
        use crate::commands::secrets::SecretRef;
        for (namespace, id, expected) in [
            ("settings", "mediakit-cloud-api-key", true),
            ("channel", "volcengine-mediakit", false),
            ("settings", "other", false),
        ] {
            let token = SecretRef {
                namespace: namespace.into(),
                id: id.into(),
            }
            .token()
            .unwrap();
            assert_eq!(bound_ref(&token).is_ok(), expected);
        }
    }
    #[test]
    fn receipt_contains_only_valid_durable_fields() {
        let result=submit_reply("drama-script",json!({"success":true,"task_id":"job-1","request_id":"r1","video_url":"https://example.org/private","headers":{"Authorization":"sensitive"}})).unwrap();
        assert_eq!(
            result,
            json!({"success":true,"task_id":"job-1","request_id":"r1"})
        );
        for id in ["", ".", "..", "https://example.org", "a/b", "bad space"] {
            assert!(submit_reply("drama-script", json!({"success":true,"task_id":id})).is_err());
        }
        let sync=submit_reply("enhance-image",json!({"image_url":"https://example.org/result.png","image_width":12,"input":"private"})).unwrap();
        assert_eq!(
            sync,
            json!({"image_url":"https://example.org/result.png","image_width":12})
        );
        assert!(submit_reply("enhance-image", json!({"input":"private"})).is_err());
    }
    #[cfg(windows)]
    #[test]
    fn rejects_unc_devices_and_streams_before_io() {
        let root = Path::new(r"C:\fixture");
        for s in [
            r"\\server\share\x.mp4",
            r"\\?\C:\fixture\images\x.jpg",
            r"\\.\pipe\invalid",
            r"C:\fixture\images\CON.jpg",
            r"C:\fixture\images\file:other.jpg",
            "file://server/share/x.mp4",
            r"C:\fixture\images\..\private.mp4",
        ] {
            let e = checked_source(s, root).unwrap_err();
            assert_ne!(e, "找不到本地媒体", "{s}");
        }
    }
    #[test]
    fn review_submit_requires_token_before_media_io() {
        let mut body = json!({"video_url":"https://example.org/v.mp4"});
        assert!(prepare("erase-video-subtitle", &mut body, Path::new(".")).is_err());
    }
    #[test]
    fn imported_and_named_audio_files_remain_usable() {
        let root = tempfile::tempdir().unwrap();
        std::fs::create_dir(root.path().join("images")).unwrap();
        for name in [
            "images/source.jpg",
            "custom-local-channel-job-11da2d7d-ac75-4df7-8517-f3fa8cb3eae8-0.wav",
        ] {
            let p = root.path().join(name);
            std::fs::write(&p, b"fixture").unwrap();
            assert_eq!(
                Path::new(&checked_source(p.to_str().unwrap(), root.path()).unwrap()),
                p
            );
        }
    }
    #[tokio::test]
    async fn picked_and_portable_audio_saved_under_audio_pass_lip_sync_validation() {
        let root = tempfile::tempdir().unwrap();
        let original = root.path().join("picked.wav");
        std::fs::write(&original, b"picked").unwrap();
        for (source, ext, bytes) in [
            (original.to_str().unwrap(), "wav", b"picked".as_slice()),
            ("data:audio/mp4;base64,YXVkaW8=", "m4a", b"audio".as_slice()),
        ] {
            let destination = root
                .path()
                .join("audio")
                .join(format!("mediakit-{}", uuid::Uuid::new_v4()));
            let saved = crate::commands::image::save_audio_source_to_path(
                source.into(),
                destination.to_string_lossy().into(),
            )
            .await
            .unwrap();
            assert_eq!(Path::new(&saved), destination.with_extension(ext));
            assert_eq!(std::fs::read(&saved).unwrap(), bytes);
            let mut body = json!({"video_url":"https://example.org/v.mp4","audio_url":saved,"client_token":"fixture"});
            assert!(prepare("lip-sync", &mut body, root.path()).is_ok());
        }
    }
    #[test]
    fn imported_video_containers_follow_tool_contract() {
        let root = tempfile::tempdir().unwrap();
        let videos = root.path().join("videos");
        std::fs::create_dir(&videos).unwrap();
        for ext in [
            "mp4", "flv", "ts", "avi", "mov", "wmv", "mkv", "m3u8", "webm",
        ] {
            let path = videos.join(format!("source.{ext}"));
            std::fs::write(&path, b"fixture").unwrap();
            let mut matting = json!({"video_url":path, "client_token":"fixture"});
            assert_eq!(
                prepare("matte-portrait-video", &mut matting, root.path()).is_ok(),
                !matches!(ext, "m3u8" | "webm"),
                "{ext}"
            );
            let mut lip = json!({"video_url":path, "audio_url":"https://example.org/a.wav", "client_token":"fixture"});
            assert_eq!(
                prepare("lip-sync", &mut lip, root.path()).is_ok(),
                ext == "mp4",
                "{ext}"
            );
            let mut face = json!({"video_url":path, "face_mappings":[{"target_face_url":"https://example.org/f.png"}], "client_token":"fixture"});
            assert_eq!(
                prepare("face-swap-video", &mut face, root.path()).is_ok(),
                ext == "mp4",
                "{ext}"
            );
        }
    }
    #[test]
    fn review_outside_path_rejected_before_filesystem_probe() {
        let root = tempfile::tempdir().unwrap();
        let wrong = root.path().join("private").join("does-not-exist.mp4");
        assert_eq!(
            checked_source(wrong.to_str().unwrap(), root.path()).unwrap_err(),
            "本地文件须先导入画布媒体库"
        );
    }
}
