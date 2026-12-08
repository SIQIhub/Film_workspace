use super::{json, run, AppHandle, Duration, Manager, Path, PathBuf, Value};
use sha2::{Digest, Sha256};
use std::io::{Cursor, Read};
const DOWNLOAD_LIMIT: usize = 64 << 20;
const FILE_LIMIT: u64 = 96 << 20;
pub(super) const VERSION: &str = "0.2.2";
fn release() -> Option<(&'static str, &'static str)> {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("windows", "x86_64") => Some((
            "windows_amd64.zip",
            "6b1f4a47f82a12122053bf6c6485f97456d0c2e5966591a671c9160ffe5bdf75",
        )),
        ("macos", "x86_64") => Some((
            "darwin_amd64.tar.gz",
            "093319951bd840a6b3230869c44143928dd94c512412430a565eafa0aab315f1",
        )),
        ("macos", "aarch64") => Some((
            "darwin_arm64.tar.gz",
            "6df20fcee3bd130ce3a38ab8f0e82f641e9d8341515d6717075cb7b098795169",
        )),
        _ => None,
    }
}
fn exe_name() -> &'static str {
    if cfg!(windows) {
        "mediakit-cli.exe"
    } else {
        "mediakit-cli"
    }
}
fn root(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_local_data_dir()
        .map_err(|e| e.to_string())?
        .join("tools")
        .join("mediakit"))
}
fn selected_dir(root: &Path) -> Result<PathBuf, String> {
    match std::fs::read_to_string(root.join(format!("{VERSION}.active"))) {
        Ok(id) => {
            let id = uuid::Uuid::parse_str(&id).map_err(|_| "MediaKit 安装记录损坏")?;
            Ok(root.join("revisions").join(VERSION).join(id.to_string()))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(root.join(VERSION)),
        Err(_) => Err("无法读取 MediaKit 安装记录".into()),
    }
}
pub(super) fn paths(app: &AppHandle) -> Result<(PathBuf, PathBuf), String> {
    let root = root(app)?;
    Ok((selected_dir(&root)?.join(exe_name()), root.join("runtime")))
}
fn complete(dir: &Path) -> bool {
    [exe_name(), "LICENSE", "Open Source Notice.txt"]
        .iter()
        .all(|n| dir.join(n).is_file())
}
// A damaged active slot can still be in use. Publish a fresh immutable slot,
// then replace one small selector atomically; failed publication leaves the old selection intact.
fn publish(root: &Path, stage: &Path) -> Result<(), String> {
    if !complete(stage) {
        return Err("安装包缺少必要文件".into());
    }
    let legacy = root.join(VERSION);
    let selector = root.join(format!("{VERSION}.active"));
    if !selector.exists() && !legacy.exists() {
        match std::fs::rename(stage, &legacy) {
            Ok(()) => return Ok(()),
            Err(e) if !legacy.exists() => return Err(e.to_string()),
            _ => {}
        }
    }
    let revisions = root.join("revisions").join(VERSION);
    std::fs::create_dir_all(&revisions).map_err(|e| e.to_string())?;
    let id = uuid::Uuid::new_v4().to_string();
    let mut marker = tempfile::NamedTempFile::new_in(root).map_err(|e| e.to_string())?;
    std::io::Write::write_all(&mut marker, id.as_bytes()).map_err(|e| e.to_string())?;
    marker.as_file().sync_all().map_err(|e| e.to_string())?;
    let slot = revisions.join(id);
    std::fs::rename(stage, &slot).map_err(|e| e.to_string())?;
    if let Err(e) = marker.persist(selector) {
        // No caller could select this UUID before marker publication.
        let _ = std::fs::rename(&slot, stage);
        return Err(e.to_string());
    }
    Ok(())
}
async fn version(exe: &Path, home: &Path) -> Result<(), String> {
    let (bytes, ok) = run(exe, &["version".into()], None, home, 10).await?;
    if ok && String::from_utf8_lossy(&bytes).lines().next() == Some("mediakit-cli 0.2.2") {
        Ok(())
    } else {
        Err("MediaKit 可执行文件版本不匹配".into())
    }
}
#[tauri::command]
pub async fn mediakit_status(app: AppHandle) -> Result<Value, String> {
    let root = root(&app)?;
    let home = root.join("runtime");
    let exe = match selected_dir(&root) {
        Ok(dir) => dir.join(exe_name()),
        Err(error) => {
            return Ok(
                json!({"supported":release().is_some(),"installed":false,"version":null,"path":null,"error":error}),
            )
        }
    };
    let supported = release().is_some();
    let error = if supported && exe.parent().is_some_and(|p| p.exists() && !complete(p)) {
        Some("MediaKit 安装不完整".into())
    } else if supported && exe.is_file() {
        version(&exe, &home).await.err()
    } else {
        None
    };
    let installed = supported && exe.is_file() && error.is_none();
    Ok(
        json!({"supported":supported,"installed":installed,"version":installed.then_some(VERSION),"path":installed.then_some(exe),"error":error}),
    )
}
fn verify(bytes: &[u8], digest: &str) -> Result<(), String> {
    if format!("{:x}", Sha256::digest(bytes)) != digest {
        Err("MediaKit 安装包校验失败".into())
    } else {
        Ok(())
    }
}
fn copy_entry(reader: impl Read, path: &Path) -> Result<(), String> {
    let mut file = std::fs::File::create_new(path).map_err(|e| e.to_string())?;
    if std::io::copy(&mut reader.take(FILE_LIMIT + 1), &mut file).map_err(|e| e.to_string())?
        > FILE_LIMIT
    {
        return Err("安装文件超大".into());
    }
    Ok(())
}
fn extract_zip(bytes: &[u8], stage: &Path) -> Result<(), String> {
    let mut zip = zip::ZipArchive::new(Cursor::new(bytes)).map_err(|_| "安装包格式错误")?;
    if zip.len() > 4096 {
        return Err("安装包文件过多".into());
    }
    for i in 0..zip.len() {
        let entry = zip.by_index(i).map_err(|_| "安装包读取失败")?;
        let path = entry.enclosed_name().ok_or("安装包路径不安全")?;
        if entry.is_symlink() {
            return Err("安装包包含链接".into());
        }
        if ["mediakit-cli.exe", "LICENSE", "Open Source Notice.txt"]
            .iter()
            .any(|n| path == Path::new(n))
        {
            copy_entry(entry, &stage.join(path))?;
        }
    }
    Ok(())
}
#[cfg(target_os = "macos")]
fn extract_tar(bytes: &[u8], stage: &Path) -> Result<(), String> {
    use std::{
        os::unix::fs::PermissionsExt,
        process::{Command, Stdio},
    };
    let mut archive = tempfile::NamedTempFile::new_in(stage).map_err(|e| e.to_string())?;
    std::io::Write::write_all(&mut archive, bytes).map_err(|e| e.to_string())?;
    for name in ["mediakit-cli", "LICENSE", "Open Source Notice.txt"] {
        // Only the three literal members are streamed; tar never writes archive paths.
        let mut child = Command::new("/usr/bin/tar")
            .arg("-xOf")
            .arg(archive.path())
            .arg(name)
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .stdout(Stdio::piped())
            .spawn()
            .map_err(|e| e.to_string())?;
        let result = copy_entry(
            child.stdout.take().ok_or("缺少 tar 输出")?,
            &stage.join(name),
        );
        if result.is_err() {
            let _ = child.kill();
        }
        let status = child.wait().map_err(|e| e.to_string())?;
        result?;
        if !status.success() {
            return Err("安装包解压失败".into());
        }
    }
    std::fs::set_permissions(
        stage.join(exe_name()),
        std::fs::Permissions::from_mode(0o755),
    )
    .map_err(|e| e.to_string())
}
#[tauri::command]
pub async fn mediakit_install(app: AppHandle) -> Result<Value, String> {
    static LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _guard = LOCK.lock().await;
    let (platform, digest) = release().ok_or("不支持此平台")?;
    let root = root(&app)?;
    let home = root.join("runtime");
    if let Ok(dir) = selected_dir(&root) {
        if complete(&dir) && version(&dir.join(exe_name()), &home).await.is_ok() {
            return mediakit_status(app).await;
        }
    }
    std::fs::create_dir_all(&root).map_err(|e| e.to_string())?;
    let stage = tempfile::tempdir_in(&root).map_err(|e| e.to_string())?;
    let url=format!("https://github.com/volcengine/mediakit-cli/releases/download/v{VERSION}/mediakit-cli_{VERSION}_{platform}");
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(180))
        .build()
        .map_err(|e| e.to_string())?;
    let mut resp = client
        .get(url)
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|_| "官方下载失败")?;
    let mut bytes = Vec::new();
    while let Some(chunk) = resp.chunk().await.map_err(|_| "安装包读取失败")? {
        if bytes.len() + chunk.len() > DOWNLOAD_LIMIT {
            return Err("安装包超大".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    verify(&bytes, digest)?;
    if platform.ends_with(".zip") {
        extract_zip(&bytes, stage.path())?
    }
    #[cfg(target_os = "macos")]
    if platform.ends_with(".tar.gz") {
        extract_tar(&bytes, stage.path())?
    }
    for name in [exe_name(), "LICENSE", "Open Source Notice.txt"] {
        if !stage.path().join(name).is_file() {
            return Err("安装包缺少必要文件".into());
        }
    }
    version(&stage.path().join(exe_name()), &home).await?;
    publish(&root, stage.path())?;
    mediakit_status(app).await
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    #[test]
    fn repair_preserves_previous_slot_until_pointer_switch() {
        let root = tempfile::tempdir().unwrap();
        let original = root.path().join(VERSION);
        std::fs::create_dir(&original).unwrap();
        std::fs::write(original.join(exe_name()), b"damaged").unwrap();
        assert!(!complete(&original));
        for generation in [1, 2] {
            let before = selected_dir(root.path()).unwrap();
            let stage = tempfile::tempdir_in(root.path()).unwrap();
            assert!(publish(root.path(), stage.path()).is_err());
            assert_eq!(selected_dir(root.path()).unwrap(), before);
            for name in [exe_name(), "LICENSE", "Open Source Notice.txt"] {
                std::fs::write(stage.path().join(name), [generation]).unwrap();
            }
            #[cfg(windows)]
            if generation == 2 {
                use std::os::windows::fs::OpenOptionsExt;
                let marker = std::fs::OpenOptions::new()
                    .read(true)
                    .share_mode(1)
                    .open(root.path().join(format!("{VERSION}.active")))
                    .unwrap();
                assert!(publish(root.path(), stage.path()).is_err());
                assert_eq!(selected_dir(root.path()).unwrap(), before);
                assert!(complete(stage.path()));
                drop(marker);
            }
            publish(root.path(), stage.path()).unwrap();
            assert!(before.is_dir());
            assert_ne!(selected_dir(root.path()).unwrap(), before);
            assert_eq!(
                std::fs::read(selected_dir(root.path()).unwrap().join(exe_name())).unwrap(),
                [generation]
            );
        }
        assert_eq!(
            std::fs::read(original.join(exe_name())).unwrap(),
            b"damaged"
        );
    }
    #[test]
    fn archive_failure_keeps_installed_directory() {
        let root = tempfile::tempdir().unwrap();
        let dest = root.path().join(VERSION);
        std::fs::create_dir(&dest).unwrap();
        std::fs::write(dest.join(exe_name()), b"original").unwrap();
        let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
        zip.start_file("../escape", zip::write::SimpleFileOptions::default())
            .unwrap();
        zip.write_all(b"x").unwrap();
        let bytes = zip.finish().unwrap().into_inner();
        let stage = tempfile::tempdir_in(root.path()).unwrap();
        assert!(verify(&bytes, "invalid").is_err());
        assert!(extract_zip(&bytes, stage.path()).is_err());
        assert_eq!(std::fs::read(dest.join(exe_name())).unwrap(), b"original");
    }
}
#[cfg(test)]
mod release_smoke {
    use super::*;
    #[tokio::test]
    #[ignore = "set MEDIAKIT_RELEASE_FIXTURE to the pinned official Windows archive"]
    async fn signed_release_doctor_in_isolated_home() {
        let archive = std::fs::read(std::env::var_os("MEDIAKIT_RELEASE_FIXTURE").unwrap()).unwrap();
        let stage = tempfile::tempdir().unwrap();
        verify(&archive, release().unwrap().1).unwrap();
        extract_zip(&archive, stage.path()).unwrap();
        let exe = stage.path().join(exe_name());
        let root = tempfile::tempdir().unwrap();
        let home = root.path().join("home");
        version(&exe, &home).await.unwrap();
        let damaged = root.path().join(VERSION);
        std::fs::create_dir(&damaged).unwrap();
        for name in [exe_name(), "LICENSE", "Open Source Notice.txt"] {
            std::fs::write(damaged.join(name), b"broken").unwrap();
        }
        assert!(version(&damaged.join(exe_name()), &home).await.is_err());
        publish(root.path(), stage.path()).unwrap();
        let exe = selected_dir(root.path()).unwrap().join(exe_name());
        version(&exe, &home).await.unwrap();
        let (bytes, ok) = run(
            &exe,
            &["--cloud".into(), "doctor".into()],
            Some("synthetic-test-value"),
            &home,
            25,
        )
        .await
        .unwrap();
        assert!(
            ok && String::from_utf8_lossy(&bytes).contains("cloud_ready: true"),
            "doctor failed"
        );
        assert!(!String::from_utf8_lossy(&bytes).contains("synthetic-test-value"));
    }
}
