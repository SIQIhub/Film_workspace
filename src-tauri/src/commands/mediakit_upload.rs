use super::{json, parse_reply, Duration, Value, ENDPOINT};
use std::path::Path;
async fn api(
    client: &reqwest::Client,
    path: &str,
    body: &Value,
    key: &str,
) -> Result<Value, String> {
    let mut response = client
        .post(format!("{ENDPOINT}{path}"))
        .bearer_auth(key)
        .json(body)
        .send()
        .await
        .map_err(|_| "MediaKit 网络请求失败，提交状态未知")?;
    let ok = response.status().is_success();
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "MediaKit 响应不完整")? {
        if bytes.len() + chunk.len() > 2_097_152 {
            return Err("MediaKit 响应过大".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    parse_reply(&bytes, ok, false, key)
}
fn check_upload_url(url: &reqwest::Url) -> Result<(), String> {
    let host = url.host_str().unwrap_or("");
    if url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || !(host.ends_with(".volces.com")
            || host.ends_with(".volcengine.com")
            || host.ends_with(".bytepluses.com")
            || host.ends_with(".volcvod.com")
            || host.ends_with(".volccdn.com"))
    {
        return Err("上传地址不属于火山引擎".into());
    }
    Ok(())
}
async fn upload(client: &reqwest::Client, path: &Path, key: &str) -> Result<String, String> {
    let target = api(
        client,
        "/api/v1/tools-sync/request-media-upload-url",
        &json!({}),
        key,
    )
    .await?;
    if target["success"] == false {
        return Err(target
            .pointer("/error/message")
            .and_then(Value::as_str)
            .unwrap_or("申请上传凭证失败")
            .to_string());
    }
    let target = &target["result"];
    let file_id = target["file_id"]
        .as_str()
        .filter(|v| v.starts_with("mediakit://"))
        .ok_or("上传凭证缺少媒体编号")?;
    let url = reqwest::Url::parse(target["upload_url"].as_str().ok_or("缺少上传地址")?)
        .map_err(|_| "上传地址无效")?;
    check_upload_url(&url)?;
    if target["method"]
        .as_str()
        .is_some_and(|s| !s.eq_ignore_ascii_case("PUT"))
    {
        return Err("不支持的上传方式".into());
    }
    let file = tokio::fs::File::open(path)
        .await
        .map_err(|_| "无法打开本地媒体")?;
    let size = file.metadata().await.map_err(|_| "无法读取媒体大小")?.len();
    let mut req = client
        .put(url)
        .header(reqwest::header::CONTENT_LENGTH, size);
    let mut content_type = false;
    if let Some(headers) = target["upload_headers"].as_array() {
        for h in headers {
            let pair = if let Some(text) = h.as_str() {
                text.split_once(':')
            } else {
                h["key"]
                    .as_str()
                    .or(h["name"].as_str())
                    .or(h["header"].as_str())
                    .zip(h["value"].as_str().or(h["val"].as_str()))
            };
            let (k, v) = pair.ok_or("上传签名头不合法")?;
            if [
                "host",
                "cookie",
                "authorization",
                "content-length",
                "transfer-encoding",
                "proxy-authorization",
            ]
            .iter()
            .any(|n| k.trim().eq_ignore_ascii_case(n))
            {
                return Err("不支持的上传签名头".into());
            }
            content_type |= k.trim().eq_ignore_ascii_case("content-type");
            req = req.header(k.trim(), v.trim());
        }
    }
    if !content_type {
        let mime = match path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase()
            .as_str()
        {
            "mp3" => "audio/mpeg",
            "wav" => "audio/wav",
            "aac" => "audio/aac",
            "m4a" => "audio/mp4",
            "flac" => "audio/flac",
            "mp4" => "video/mp4",
            _ => "application/octet-stream",
        };
        req = req.header(reqwest::header::CONTENT_TYPE, mime);
    }
    let uploaded = req
        .body(reqwest::Body::from(file))
        .send()
        .await
        .map_err(|_| "媒体上传失败")?;
    require_uploaded(uploaded.status())?;
    Ok(file_id.to_string())
}
fn require_uploaded(status: reqwest::StatusCode) -> Result<(), String> {
    if status.is_success() {
        Ok(())
    } else {
        Err(format!("媒体上传未成功 (HTTP {})", status.as_u16()))
    }
}
pub(super) async fn lip_sync(mut params: Value, key: &str) -> Result<Value, String> {
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(3600))
        .build()
        .map_err(|_| "无法初始化 MediaKit 网络请求")?;
    for field in ["video_url", "audio_url"] {
        let source = params[field].as_str().ok_or("缺少对口型素材")?;
        if Path::new(source).is_absolute() {
            params[field] = Value::String(upload(&client, Path::new(source), key).await?)
        }
    }
    api(&client, "/api/v1/tools/lip-sync", &params, key).await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn upload_requires_success_status() {
        for code in [200, 201, 204, 206, 301, 302, 307, 308, 400] {
            assert_eq!(
                require_uploaded(reqwest::StatusCode::from_u16(code).unwrap()).is_ok(),
                (200..300).contains(&code)
            );
        }
    }
    #[test]
    fn accepts_documented_volcvod_upload_only_over_tls() {
        for (url, permitted) in [
            ("https://tob-upload-y.volcvod.com/tos-vod-cn-v/demo", true),
            ("https://tob-upload-y.volcvod.com.example.org/key", false),
            ("http://tob-upload-y.volcvod.com/upload", false),
            ("https://secret@tob-upload-y.volcvod.com/upload", false),
        ] {
            assert_eq!(
                check_upload_url(&reqwest::Url::parse(url).unwrap()).is_ok(),
                permitted
            );
        }
    }
}
