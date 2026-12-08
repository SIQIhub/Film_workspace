use std::collections::{BTreeMap, BTreeSet};
use std::io::{Cursor, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

static SKILL_WRITES: Mutex<()> = Mutex::new(());
const SKILL_BACKUPS: &str = ".skill-backups";
const ORIGIN_SIDECAR_FILE: &str = ".skill-origin.json";
const ENTRY_SKILL_FILE: &str = "SKILL.md";
const MAX_IMPORT_BYTES: usize = 32 * 1024 * 1024;
const MAX_GITHUB_FILE_BYTES: usize = 8 * 1024 * 1024;
const GITHUB_HTTP_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiskSkillSummary {
    pub skill_id: String,
    pub name: String,
    pub description: String,
    pub category: String,
    pub faces: Vec<String>,
    pub version: String,
    pub source_type: String,
    pub is_builtin: bool,
    pub is_overridden: bool,
    pub source_url: Option<String>,
    pub source_ref: Option<String>,
    pub source_subdir: Option<String>,
    pub source_commit: Option<String>,
    pub updated_at: u64,
    pub file_count: usize,
    pub total_bytes: u64,
    pub content_hash: String,
    pub entry_content: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillFileSummary {
    pub path: String,
    pub size: u64,
    pub sha256: String,
    pub binary: bool,
    pub mime_type: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillFileContent {
    pub path: String,
    pub content: String,
    pub binary: bool,
    pub mime_type: String,
    pub size: u64,
    pub sha256: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillFileOp {
    #[serde(default)]
    pub op: Option<String>,
    #[serde(default, rename = "type")]
    pub op_type: Option<String>,
    #[serde(default)]
    pub kind: Option<String>,
    pub path: String,
    #[serde(default)]
    pub content: Option<String>,
    #[serde(default, alias = "binary_base64")]
    pub binary_base64: Option<String>,
    #[serde(default)]
    pub to: Option<String>,
}

impl SkillFileOp {
    fn action(&self) -> Result<&str, String> {
        let raw = self
            .op
            .as_deref()
            .or(self.op_type.as_deref())
            .or(self.kind.as_deref())
            .ok_or_else(|| {
                "Skill file operation is missing 'op' ('write' | 'delete' | 'rename').".to_string()
            })?;
        match raw.trim() {
            "write" | "delete" | "rename" => Ok(raw.trim()),
            other => Err(format!("Unsupported skill file operation '{other}'.")),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VendorCardSummary {
    pub vendor_id: String,
    pub vendor: String,
    pub title: String,
    pub modality: String,
    pub status: String,
    pub provider: String,
    pub backend: String,
    pub size: u64,
    pub sha256: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VendorCardDetail {
    pub vendor_id: String,
    pub vendor: String,
    pub title: String,
    pub modality: String,
    pub status: String,
    pub provider: String,
    pub backend: String,
    pub size: u64,
    pub sha256: String,
    pub content: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SkillOriginSidecar {
    pub source_type: Option<String>,
    pub source_url: Option<String>,
    pub source_ref: Option<String>,
    pub source_subdir: Option<String>,
    pub source_commit: Option<String>,
    pub source_content_hash: Option<String>,
    pub updated_at: Option<u64>,
}

#[derive(Clone, Debug)]
pub(crate) struct SkillRoots {
    pub builtin_root: PathBuf,
    pub vendor_root: PathBuf,
    pub user_root: PathBuf,
    pub runtime_skills_root: PathBuf,
}

impl SkillRoots {
    pub fn from_app(app: &AppHandle) -> Result<Self, String> {
        let bundled_opencode =
            crate::commands::opencode_engine::resolve_bundled_opencode_resources_dir(Some(app))?;
        let builtin_root = bundled_opencode.join("skills");
        let vendor_root = bundled_opencode.join("knowledge").join("vendors");
        let user_root = app
            .path()
            .app_data_dir()
            .map_err(|error| format!("Failed to resolve app_data_dir: {error}"))?
            .join("skills");
        let runtime_skills_root = app
            .path()
            .app_local_data_dir()
            .map_err(|error| format!("Failed to resolve app_local_data_dir: {error}"))?
            .join("opencode-runtime")
            .join("workspace")
            .join(".opencode")
            .join("skills");
        Ok(Self {
            builtin_root,
            vendor_root,
            user_root,
            runtime_skills_root,
        })
    }
}

fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
        .min(u64::MAX as u128) as u64
}

fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    format!("{:x}", hasher.finalize())
}

fn validate_skill_id(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 128 {
        return Err("Skill ID must be 1..128 characters.".to_string());
    }
    if trimmed.starts_with('-')
        || trimmed.ends_with('-')
        || trimmed.starts_with('.')
        || trimmed.contains("..")
        || !trimmed
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'-' | b'_'))
    {
        return Err(format!(
            "Invalid skillId '{trimmed}'. Expected lowercase ASCII letters, digits, or hyphens."
        ));
    }
    Ok(trimmed.to_string())
}

fn try_slugify_ascii(raw: &str) -> Option<String> {
    let mut out = String::new();
    let mut prev_dash = false;
    for ch in raw.trim().chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if !prev_dash && !out.is_empty() {
            out.push('-');
            prev_dash = true;
        }
    }
    while out.ends_with('-') {
        out.pop();
    }
    (!out.is_empty()).then_some(out)
}

fn slugify_skill_id(raw: &str) -> String {
    try_slugify_ascii(raw).unwrap_or_else(|| format!("custom-skill-{}", now_millis() % 100_000))
}

fn validate_relative_skill_path(raw: &str) -> Result<String, String> {
    let normalized = raw.trim().replace('\\', "/");
    if normalized.is_empty()
        || normalized.starts_with('/')
        || normalized.ends_with('/')
        || normalized.contains(':')
        || normalized.chars().any(char::is_control)
    {
        return Err(format!("Invalid relative file path '{raw}'."));
    }
    let mut parts = Vec::new();
    for segment in normalized.split('/') {
        if segment.is_empty() || segment == "." || segment == ".." {
            return Err(format!("Path traversal is forbidden in '{raw}'."));
        }
        parts.push(segment);
    }
    let joined = parts.join("/");
    if joined == ORIGIN_SIDECAR_FILE {
        return Err("Internal origin metadata file cannot be accessed directly.".to_string());
    }
    Ok(joined)
}

fn guess_mime_type(relative_path: &str, binary: bool) -> String {
    let ext = relative_path
        .rsplit('.')
        .next()
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "md" | "markdown" => "text/markdown".to_string(),
        "json" | "jsonc" => "application/json".to_string(),
        "yaml" | "yml" => "application/yaml".to_string(),
        "toml" => "application/toml".to_string(),
        "txt" => "text/plain".to_string(),
        "ts" | "tsx" => "text/typescript".to_string(),
        "js" | "mjs" | "cjs" => "text/javascript".to_string(),
        "css" => "text/css".to_string(),
        "html" | "htm" => "text/html".to_string(),
        "svg" => "image/svg+xml".to_string(),
        "png" => "image/png".to_string(),
        "jpg" | "jpeg" => "image/jpeg".to_string(),
        "webp" => "image/webp".to_string(),
        "gif" => "image/gif".to_string(),
        _ if binary => "application/octet-stream".to_string(),
        _ => "text/plain".to_string(),
    }
}

fn decode_text_or_binary(bytes: &[u8]) -> (bool, String) {
    if !bytes.contains(&0) {
        if let Ok(text) = std::str::from_utf8(bytes) {
            return (false, text.to_string());
        }
    }
    (true, STANDARD.encode(bytes))
}

#[derive(Default)]
struct ParsedSkillFrontmatter {
    name: Option<String>,
    skill_id: Option<String>,
    description: Option<String>,
    category: Option<String>,
    faces: Vec<String>,
    version: Option<String>,
}

fn strip_yaml_quotes(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.starts_with('"') && trimmed.ends_with('"') && trimmed.len() >= 2 {
        serde_json::from_str::<String>(trimmed)
            .unwrap_or_else(|_| trimmed[1..trimmed.len() - 1].to_owned())
    } else if trimmed.starts_with('\'') && trimmed.ends_with('\'') && trimmed.len() >= 2 {
        trimmed[1..trimmed.len() - 1].replace("''", "'")
    } else {
        trimmed.to_string()
    }
}

fn parse_inline_yaml_array(raw: &str) -> Vec<String> {
    let trimmed = raw.trim();
    let Some(inner) = trimmed.strip_prefix('[').and_then(|s| s.strip_suffix(']')) else {
        return Vec::new();
    };
    inner
        .split(',')
        .map(strip_yaml_quotes)
        .filter(|item| !item.is_empty())
        .collect()
}

fn extract_frontmatter_and_body(markdown: &str) -> (Option<&str>, &str) {
    let normalized = markdown.strip_prefix('\u{feff}').unwrap_or(markdown);
    let Some(after_open) = normalized
        .strip_prefix("---\n")
        .or_else(|| normalized.strip_prefix("---\r\n"))
    else {
        return (None, normalized);
    };
    let mut offset = 0;
    for line in after_open.split_inclusive('\n') {
        if line.trim_end_matches(['\r', '\n']) == "---" {
            let header = after_open[..offset]
                .strip_suffix('\n')
                .unwrap_or(&after_open[..offset]);
            return (
                Some(header.strip_suffix('\r').unwrap_or(header)),
                &after_open[offset + line.len()..],
            );
        }
        offset += line.len();
    }
    (None, normalized)
}

fn first_markdown_h1(body: &str) -> Option<String> {
    for line in body.lines() {
        let trimmed = line.trim();
        if let Some(heading) = trimmed.strip_prefix("# ") {
            let clean = heading.trim();
            if !clean.is_empty() {
                return Some(clean.to_string());
            }
        }
    }
    None
}

fn parse_skill_frontmatter(markdown: &str) -> ParsedSkillFrontmatter {
    let (Some(fm), body) = extract_frontmatter_and_body(markdown) else {
        return ParsedSkillFrontmatter {
            name: first_markdown_h1(markdown),
            ..Default::default()
        };
    };

    let lines: Vec<String> = fm.lines().map(str::to_owned).collect();
    let field = |key: &str, nested: bool| {
        let range = yaml_field(&lines, 0..lines.len(), 0, key).or_else(|| {
            if !nested {
                return None;
            }
            let (section, indent) = yaml_metadata_section(&lines)?;
            yaml_field(&lines, section, indent, key)
        })?;
        let (_, value) = lines[range.start].split_once(':')?;
        Some((value.trim(), &lines[range.start + 1..range.end]))
    };
    let scalar = |key, nested| {
        let (value, children) = field(key, nested)?;
        if value.starts_with(['|', '>']) {
            let joiner = if value.starts_with('>') { " " } else { "\n" };
            Some(
                children
                    .iter()
                    .map(|l| l.trim_start())
                    .collect::<Vec<_>>()
                    .join(joiner),
            )
        } else {
            Some(strip_yaml_quotes(value))
        }
    };
    let faces = field("faces", true).map_or_else(Vec::new, |(value, children)| {
        if value.is_empty() {
            children
                .iter()
                .filter_map(|l| l.trim().strip_prefix("- ").map(strip_yaml_quotes))
                .collect()
        } else {
            parse_inline_yaml_array(value)
        }
    });
    ParsedSkillFrontmatter {
        name: scalar("name", false)
            .filter(|s| !s.is_empty())
            .or_else(|| first_markdown_h1(body)),
        skill_id: scalar("skillId", false),
        description: scalar("description", false),
        category: scalar("category", true),
        version: scalar("version", true),
        faces,
    }
}

fn format_yaml_scalar(value: &str) -> String {
    if value.contains(['\n', '\r', '\t']) {
        return serde_json::Value::String(value.to_string()).to_string();
    }
    if value.contains(':')
        || value.contains('#')
        || value.contains('[')
        || value.contains(']')
        || value.contains('"')
        || value.starts_with(' ')
        || value.ends_with(' ')
    {
        format!("\"{}\"", value.replace('\\', "\\\\").replace('"', "\\\""))
    } else {
        value.to_string()
    }
}

fn yaml_field(
    lines: &[String],
    section: std::ops::Range<usize>,
    indent: usize,
    key: &str,
) -> Option<std::ops::Range<usize>> {
    let start = section.clone().find(|&i| {
        let line = &lines[i];
        line.len() - line.trim_start().len() == indent
            && line
                .split_once(':')
                .is_some_and(|(k, _)| strip_yaml_quotes(k) == key)
    })?;
    let mut end = start + 1;
    for (i, line) in lines.iter().enumerate().take(section.end).skip(end) {
        let text = line.trim_start();
        if text.is_empty() || text.starts_with('#') {
            continue;
        }
        let depth = line.len() - text.len();
        if depth < indent || (depth == indent && !text.starts_with("- ")) {
            break;
        }
        end = i + 1;
    }
    Some(start..end)
}

fn yaml_metadata_section(lines: &[String]) -> Option<(std::ops::Range<usize>, usize)> {
    let block = yaml_field(lines, 0..lines.len(), 0, "metadata")?;
    let (_, v) = lines[block.start].split_once(':')?;
    if !v.trim().is_empty() && !v.trim_start().starts_with('#') {
        return None;
    }
    let section = block.start + 1..block.end;
    let indent = lines[section.clone()]
        .iter()
        .filter(|l| !l.trim().is_empty() && !l.trim_start().starts_with('#'))
        .map(|l| l.len() - l.trim_start().len())
        .min()
        .unwrap_or(2);
    Some((section, indent))
}

fn set_skill_yaml_field(
    lines: &mut Vec<String>,
    key: &str,
    value: &str,
    replace: bool,
    nested: bool,
) {
    let mut section = 0..lines.len();
    let mut indent = 0;
    if nested && yaml_field(lines, section.clone(), 0, key).is_none() {
        if yaml_field(lines, section.clone(), 0, "metadata").is_none() {
            lines.push("metadata:".into());
        }
        // Keep inline metadata intact. The catalogue also accepts root-level category, faces and version.
        if let Some(metadata) = yaml_metadata_section(lines) {
            (section, indent) = metadata;
        }
    }
    let existing = yaml_field(lines, section.clone(), indent, key);
    if existing.is_some() && !replace {
        return;
    }
    let range = existing.unwrap_or(section.end..section.end);
    lines.splice(range, [format!("{}{key}: {value}", " ".repeat(indent))]);
}

fn rewrite_skill_entry_frontmatter(
    raw_markdown: &str,
    default_skill_id: Option<&str>,
    name_override: Option<&str>,
    description_override: Option<&str>,
    category_override: Option<&str>,
) -> String {
    let (header, body) = extract_frontmatter_and_body(raw_markdown);
    let mut lines: Vec<String> = header
        .unwrap_or_default()
        .trim_end_matches('\r')
        .lines()
        .map(str::to_owned)
        .collect();
    let parsed = parse_skill_frontmatter(raw_markdown);
    let name_override = name_override.map(str::trim).filter(|s| !s.is_empty());
    let description_override = description_override
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let category_override = category_override.map(str::trim).filter(|s| !s.is_empty());
    let name = name_override
        .or(parsed.name.as_deref())
        .or(default_skill_id)
        .unwrap_or_default();
    let default_description = format!("{name} skill package");
    let mut write_field = |key: &str, requested: Option<&str>, fallback: Option<&str>, nested| {
        if let Some(value) = requested.or(fallback) {
            set_skill_yaml_field(
                &mut lines,
                key,
                &format_yaml_scalar(value),
                requested.is_some(),
                nested,
            );
        }
    };
    write_field("name", name_override, default_skill_id, false);
    let id_override = default_skill_id.filter(|id| Some(*id) != parsed.skill_id.as_deref());
    write_field("skillId", id_override, default_skill_id, false);
    write_field(
        "description",
        description_override,
        default_skill_id.map(|_| default_description.as_str()),
        false,
    );
    write_field(
        "category",
        category_override.filter(|tag| Some(*tag) != parsed.category.as_deref()),
        default_skill_id.map(|_| "canvas"),
        true,
    );
    if default_skill_id.is_some() {
        set_skill_yaml_field(&mut lines, "faces", "[storyboard]", false, true);
        set_skill_yaml_field(&mut lines, "version", "\"1.0.0\"", false, true);
    }
    let newline = if raw_markdown
        .split_once('\n')
        .is_some_and(|(line, _)| line.ends_with('\r'))
    {
        "\r\n"
    } else {
        "\n"
    };
    let bom = if raw_markdown.starts_with('\u{feff}') {
        "\u{feff}"
    } else {
        ""
    };
    let generated_body = format!("{newline}# {name}{newline}");
    let content = if body.is_empty() && default_skill_id.is_some() {
        &generated_body
    } else {
        body
    };
    format!(
        "{bom}---{newline}{}{newline}---{newline}{}{content}",
        lines.join(newline),
        if header.is_none() && !body.is_empty() {
            newline
        } else {
            ""
        }
    )
}

fn collect_skill_files_recursive(
    root: &Path,
    current: &Path,
    out: &mut BTreeMap<String, PathBuf>,
) -> Result<(), String> {
    let entries = std::fs::read_dir(current).map_err(|error| {
        format!(
            "Failed to read skill directory '{}': {error}",
            current.display()
        )
    })?;
    for entry in entries {
        let entry = entry.map_err(|error| error.to_string())?;
        let ft = entry.file_type().map_err(|error| error.to_string())?;
        if ft.is_symlink() {
            continue;
        }
        let path = entry.path();
        let rel = path
            .strip_prefix(root)
            .map_err(|error| error.to_string())?
            .to_string_lossy()
            .replace('\\', "/");
        if rel == ORIGIN_SIDECAR_FILE {
            continue;
        }
        if ft.is_dir() {
            collect_skill_files_recursive(root, &path, out)?;
        } else if ft.is_file() {
            out.insert(rel, path);
        }
    }
    Ok(())
}

fn read_origin_sidecar(skill_dir: &Path) -> Option<SkillOriginSidecar> {
    let bytes = std::fs::read(skill_dir.join(ORIGIN_SIDECAR_FILE)).ok()?;
    serde_json::from_slice(&bytes).ok()
}

fn write_origin_sidecar(skill_dir: &Path, origin: &SkillOriginSidecar) -> Result<(), String> {
    let mut json_str = serde_json::to_string_pretty(origin)
        .map_err(|error| format!("Failed to encode origin sidecar: {error}"))?;
    json_str = json_str.replace("\r\n", "\n");
    json_str.push('\n');
    std::fs::write(skill_dir.join(ORIGIN_SIDECAR_FILE), json_str.as_bytes())
        .map_err(|error| format!("Failed to write origin sidecar: {error}"))
}

fn copy_skill_tree_excluding_sidecar(src: &Path, dst: &Path) -> Result<(), String> {
    let mut files = BTreeMap::new();
    collect_skill_files_recursive(src, src, &mut files)?;
    std::fs::create_dir_all(dst)
        .map_err(|error| format!("Failed to create directory '{}': {error}", dst.display()))?;
    for (rel, src_file) in files {
        let target = dst.join(&rel);
        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
        }
        std::fs::copy(&src_file, &target).map_err(|error| {
            format!(
                "Failed to copy '{}' to '{}': {error}",
                src_file.display(),
                target.display()
            )
        })?;
    }
    Ok(())
}

pub(crate) fn skills_lock(root: &Path) -> Result<MutexGuard<'static, ()>, String> {
    let guard = SKILL_WRITES.lock().map_err(|error| error.to_string())?;
    recover_skill_swaps(root)?;
    Ok(guard)
}

fn recover_skill_swaps(root: &Path) -> Result<(), String> {
    let backups = root.join(SKILL_BACKUPS);
    if !backups.is_dir() {
        return Ok(());
    }
    for entry in std::fs::read_dir(&backups).map_err(|error| error.to_string())? {
        let entry = entry.map_err(|error| error.to_string())?;
        let name = entry.file_name();
        let Some(id) = name.to_str().filter(|name| validate_skill_id(name).is_ok()) else {
            continue;
        };
        let dest = root.join(id);
        if !dest.exists()
            && entry
                .file_type()
                .map_err(|error| error.to_string())?
                .is_dir()
            && entry.path().join(ENTRY_SKILL_FILE).is_file()
        {
            std::fs::rename(entry.path(), dest)
                .map_err(|error| format!("Cannot recover skill {id}: {error}"))?;
        }
    }
    Ok(())
}

fn replace_staged_package<T>(
    root: &Path,
    skill_id: &str,
    staged: &Path,
    finish: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    let dest = root.join(skill_id);
    let backup_root = root.join(SKILL_BACKUPS);
    let backup = backup_root.join(skill_id);
    if dest.exists() {
        std::fs::create_dir_all(&backup_root).map_err(|error| error.to_string())?;
        if backup.exists() {
            std::fs::remove_dir_all(&backup).map_err(|error| error.to_string())?;
        }
        std::fs::rename(&dest, &backup)
            .map_err(|error| format!("Cannot preserve skill {skill_id}: {error}"))?;
    }
    if let Err(error) = std::fs::rename(staged, &dest) {
        if backup.exists() {
            std::fs::rename(&backup, &dest).map_err(|restore| {
                format!("Cannot install skill {skill_id}: {error}; recovery copy retained at '{}': {restore}", backup.display())
            })?;
        }
        return Err(format!("Cannot install skill {skill_id}: {error}"));
    }
    let result = match finish() {
        Ok(result) => result,
        Err(error) => {
            std::fs::rename(&dest, staged).map_err(|restore| {
                format!("{error}; cannot roll back '{}': {restore}", dest.display())
            })?;
            if backup.exists() {
                std::fs::rename(&backup, &dest).map_err(|restore| {
                    format!(
                        "{error}; previous package retained at '{}': {restore}",
                        backup.display()
                    )
                })?;
            }
            return Err(error);
        }
    };
    // A failed cleanup does not undo the committed package.
    if backup.exists() {
        let _ = std::fs::remove_dir_all(backup);
    }
    Ok(result)
}

fn mirror_skill_to_runtime(roots: &SkillRoots, skill_id: &str) -> Result<(), String> {
    let root = &roots.runtime_skills_root;
    recover_skill_swaps(root)?;
    match resolve_active_skill_dir(roots, skill_id) {
        Ok(source) => {
            std::fs::create_dir_all(root).map_err(|error| error.to_string())?;
            let staged = tempfile::Builder::new()
                .prefix(".skill-mirror-")
                .tempdir_in(root)
                .map_err(|error| error.to_string())?;
            copy_skill_tree_excluding_sidecar(&source, staged.path())?;
            replace_staged_package(root, skill_id, staged.path(), || Ok(()))
        }
        Err(_) => {
            let target = root.join(skill_id);
            if target.exists() {
                std::fs::remove_dir_all(target).map_err(|error| error.to_string())?;
            }
            Ok(())
        }
    }
}

fn skill_package_info(active_dir: &Path) -> Result<(usize, u64, u64, String), String> {
    let mut files = BTreeMap::new();
    collect_skill_files_recursive(active_dir, active_dir, &mut files)?;

    let mut total_bytes = 0u64;
    let mut latest_mtime = 0u64;
    let mut package_hasher = Sha256::new();

    for (rel, path) in &files {
        let bytes = std::fs::read(path)
            .map_err(|error| format!("Failed to read '{}': {error}", path.display()))?;
        total_bytes = total_bytes.saturating_add(bytes.len() as u64);
        package_hasher.update(rel.as_bytes());
        package_hasher.update([0u8]);
        package_hasher.update(&bytes);
        package_hasher.update([0xffu8]);

        if let Ok(meta) = std::fs::metadata(path) {
            if let Ok(modified) = meta.modified() {
                let millis = modified
                    .duration_since(UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_millis()
                    .min(u64::MAX as u128) as u64;
                latest_mtime = latest_mtime.max(millis);
            }
        }
    }
    Ok((
        files.len(),
        total_bytes,
        latest_mtime,
        format!("{:x}", package_hasher.finalize()),
    ))
}

fn summarize_skill_at(roots: &SkillRoots, skill_id: &str) -> Result<DiskSkillSummary, String> {
    let builtin_dir = roots.builtin_root.join(skill_id);
    let user_dir = roots.user_root.join(skill_id);
    let is_builtin = builtin_dir.join(ENTRY_SKILL_FILE).is_file();
    let has_user = user_dir.join(ENTRY_SKILL_FILE).is_file();

    let active_dir = if has_user {
        &user_dir
    } else if is_builtin {
        &builtin_dir
    } else {
        return Err(format!("Skill '{skill_id}' was not found."));
    };

    let entry_path = active_dir.join(ENTRY_SKILL_FILE);
    let entry_bytes = std::fs::read(&entry_path)
        .map_err(|error| format!("Failed to read '{}': {error}", entry_path.display()))?;
    let entry_content = String::from_utf8_lossy(&entry_bytes).replace("\r\n", "\n");
    let fm = parse_skill_frontmatter(&entry_content);

    let (file_count, total_bytes, latest_mtime, content_hash) = skill_package_info(active_dir)?;

    let origin = if has_user {
        read_origin_sidecar(&user_dir)
    } else {
        None
    };

    let source_type = match origin.as_ref().and_then(|o| o.source_type.as_deref()) {
        Some("github") => "github".to_string(),
        Some("local") if !is_builtin => "local".to_string(),
        _ if is_builtin => "builtin".to_string(),
        _ => "local".to_string(),
    };

    let updated_at = origin
        .as_ref()
        .and_then(|o| o.updated_at)
        .unwrap_or(latest_mtime);

    Ok(DiskSkillSummary {
        skill_id: skill_id.to_string(),
        name: fm.name.unwrap_or_else(|| skill_id.to_string()),
        description: fm.description.unwrap_or_default(),
        category: fm.category.unwrap_or_else(|| "canvas".to_string()),
        faces: fm.faces,
        version: fm.version.unwrap_or_else(|| "1.0.0".to_string()),
        source_type,
        is_builtin,
        is_overridden: is_builtin && has_user,
        source_url: origin.as_ref().and_then(|o| o.source_url.clone()),
        source_ref: origin.as_ref().and_then(|o| o.source_ref.clone()),
        source_subdir: origin.as_ref().and_then(|o| o.source_subdir.clone()),
        source_commit: origin.as_ref().and_then(|o| o.source_commit.clone()),
        updated_at,
        file_count,
        total_bytes,
        content_hash,
        entry_content,
    })
}

fn resolve_active_skill_dir(roots: &SkillRoots, skill_id: &str) -> Result<PathBuf, String> {
    let skill_id = validate_skill_id(skill_id)?;
    let user_dir = roots.user_root.join(&skill_id);
    if user_dir.join(ENTRY_SKILL_FILE).is_file() {
        return Ok(user_dir);
    }
    let builtin_dir = roots.builtin_root.join(&skill_id);
    if builtin_dir.join(ENTRY_SKILL_FILE).is_file() {
        return Ok(builtin_dir);
    }
    Err(format!("Skill '{skill_id}' was not found."))
}

pub(crate) fn list_skills_in_roots(roots: &SkillRoots) -> Result<Vec<DiskSkillSummary>, String> {
    let _guard = skills_lock(&roots.user_root)?;
    let mut ids = BTreeSet::new();
    for dir in [&roots.builtin_root, &roots.user_root] {
        if !dir.is_dir() {
            continue;
        }
        let entries = std::fs::read_dir(dir)
            .map_err(|error| format!("Failed to scan skills root '{}': {error}", dir.display()))?;
        for entry in entries.flatten() {
            let Ok(ft) = entry.file_type() else {
                continue;
            };
            if !ft.is_dir() || ft.is_symlink() {
                continue;
            }
            let path = entry.path();
            if !path.join(ENTRY_SKILL_FILE).is_file() {
                continue;
            }
            if let Some(name) = entry.file_name().to_str() {
                if validate_skill_id(name).is_ok() {
                    ids.insert(name.to_string());
                }
            }
        }
    }

    let mut summaries = Vec::with_capacity(ids.len());
    for id in ids {
        summaries.push(summarize_skill_at(roots, &id)?);
    }
    Ok(summaries)
}

pub(crate) fn list_skill_files_in_roots(
    roots: &SkillRoots,
    skill_id: &str,
) -> Result<Vec<SkillFileSummary>, String> {
    let _guard = skills_lock(&roots.user_root)?;
    let active_dir = resolve_active_skill_dir(roots, skill_id)?;
    let mut files = BTreeMap::new();
    collect_skill_files_recursive(&active_dir, &active_dir, &mut files)?;

    let mut out = Vec::with_capacity(files.len());
    for (rel, path) in files {
        let bytes = std::fs::read(&path)
            .map_err(|error| format!("Failed to read '{}': {error}", path.display()))?;
        let binary = bytes.contains(&0) || std::str::from_utf8(&bytes).is_err();
        out.push(SkillFileSummary {
            mime_type: guess_mime_type(&rel, binary),
            path: rel,
            size: bytes.len() as u64,
            sha256: sha256_hex(&bytes),
            binary,
        });
    }
    out.sort_by(
        |a, b| match (a.path == ENTRY_SKILL_FILE, b.path == ENTRY_SKILL_FILE) {
            (true, false) => std::cmp::Ordering::Less,
            (false, true) => std::cmp::Ordering::Greater,
            _ => a.path.cmp(&b.path),
        },
    );
    Ok(out)
}

pub(crate) fn read_skill_file_in_roots(
    roots: &SkillRoots,
    skill_id: &str,
    relative_path: &str,
    builtin_only: bool,
) -> Result<SkillFileContent, String> {
    let _guard = skills_lock(&roots.user_root)?;
    let active_dir = if builtin_only {
        roots.builtin_root.join(validate_skill_id(skill_id)?)
    } else {
        resolve_active_skill_dir(roots, skill_id)?
    };
    let clean_rel = validate_relative_skill_path(relative_path)?;
    let target = active_dir.join(&clean_rel);
    if !target.is_file() {
        return Err(format!(
            "File '{clean_rel}' does not exist in skill '{skill_id}'."
        ));
    }
    let bytes = std::fs::read(&target)
        .map_err(|error| format!("Failed to read '{}': {error}", target.display()))?;
    let (binary, content) = decode_text_or_binary(&bytes);
    Ok(SkillFileContent {
        mime_type: guess_mime_type(&clean_rel, binary),
        path: clean_rel,
        content: if binary {
            content
        } else {
            content.replace("\r\n", "\n")
        },
        binary,
        size: bytes.len() as u64,
        sha256: sha256_hex(&bytes),
    })
}

fn commit_staged_skill_dir(
    roots: &SkillRoots,
    skill_id: &str,
    staged_dir: &Path,
    origin: SkillOriginSidecar,
) -> Result<DiskSkillSummary, String> {
    if !staged_dir.join(ENTRY_SKILL_FILE).is_file() {
        return Err(format!(
            "Skill '{skill_id}' must contain a root SKILL.md file."
        ));
    }
    write_origin_sidecar(staged_dir, &origin)?;
    replace_staged_package(&roots.user_root, skill_id, staged_dir, || {
        let summary = summarize_skill_at(roots, skill_id)?;
        mirror_skill_to_runtime(roots, skill_id)?;
        Ok(summary)
    })
}

pub(crate) fn save_skill_files_in_roots(
    roots: &SkillRoots,
    skill_id: &str,
    operations: Vec<SkillFileOp>,
    expected_hash: Option<&str>,
    create_only: bool,
) -> Result<DiskSkillSummary, String> {
    let _guard = skills_lock(&roots.user_root)?;
    let skill_id = validate_skill_id(skill_id)?;
    if create_only || expected_hash.is_some() {
        let active = resolve_active_skill_dir(roots, &skill_id).ok();
        if create_only && active.is_some() {
            return Err("skill_version_conflict".into());
        }
        if let Some(hash) = expected_hash {
            let actual = active.map(|path| skill_package_info(&path)).transpose()?;
            if !actual.is_some_and(|info| info.3 == hash) {
                return Err("skill_version_conflict".into());
            }
        }
    }
    std::fs::create_dir_all(&roots.user_root)
        .map_err(|error| format!("Failed to prepare user skills root: {error}"))?;

    let staging = tempfile::Builder::new()
        .prefix(".skill-save-")
        .tempdir_in(&roots.user_root)
        .map_err(|error| format!("Failed to create skill staging directory: {error}"))?;
    let staged_root = staging.path();

    let user_dir = roots.user_root.join(&skill_id);
    let builtin_dir = roots.builtin_root.join(&skill_id);
    let existing_origin = if user_dir.join(ENTRY_SKILL_FILE).is_file() {
        copy_skill_tree_excluding_sidecar(&user_dir, staged_root)?;
        read_origin_sidecar(&user_dir)
    } else if builtin_dir.join(ENTRY_SKILL_FILE).is_file() {
        copy_skill_tree_excluding_sidecar(&builtin_dir, staged_root)?;
        None
    } else {
        None
    };

    for op in operations {
        let action = op.action()?;
        let clean_path = validate_relative_skill_path(&op.path)?;
        match action {
            "write" => {
                let target = staged_root.join(&clean_path);
                if let Some(parent) = target.parent() {
                    std::fs::create_dir_all(parent)
                        .map_err(|error| format!("Failed to create parent folders: {error}"))?;
                }
                if let Some(b64) = op.binary_base64.as_deref().filter(|s| !s.is_empty()) {
                    let payload = b64
                        .split_once(";base64,")
                        .map(|(_, rest)| rest)
                        .unwrap_or(b64);
                    let bytes = STANDARD.decode(payload.trim()).map_err(|error| {
                        format!("Invalid binaryBase64 for '{clean_path}': {error}")
                    })?;
                    std::fs::write(&target, bytes)
                        .map_err(|error| format!("Failed to write '{clean_path}': {error}"))?;
                } else {
                    let text = op.content.unwrap_or_default().replace("\r\n", "\n");
                    std::fs::write(&target, text.as_bytes())
                        .map_err(|error| format!("Failed to write '{clean_path}': {error}"))?;
                }
            }
            "delete" => {
                if clean_path.eq_ignore_ascii_case(ENTRY_SKILL_FILE) {
                    return Err("Deleting SKILL.md is forbidden.".to_string());
                }
                let target = staged_root.join(&clean_path);
                if target.is_file() {
                    std::fs::remove_file(&target)
                        .map_err(|error| format!("Failed to delete '{clean_path}': {error}"))?;
                }
            }
            "rename" => {
                if clean_path.eq_ignore_ascii_case(ENTRY_SKILL_FILE) {
                    return Err("Renaming SKILL.md is forbidden.".to_string());
                }
                let raw_to = op.to.as_deref().ok_or_else(|| {
                    format!("Rename operation on '{clean_path}' is missing 'to'.")
                })?;
                let clean_to = validate_relative_skill_path(raw_to)?;
                if clean_to.eq_ignore_ascii_case(ENTRY_SKILL_FILE) {
                    return Err("Renaming a file over SKILL.md is forbidden.".to_string());
                }
                let from_path = staged_root.join(&clean_path);
                if !from_path.is_file() {
                    return Err(format!("Cannot rename missing file '{clean_path}'."));
                }
                let to_path = staged_root.join(&clean_to);
                if let Some(parent) = to_path.parent() {
                    std::fs::create_dir_all(parent)
                        .map_err(|error| format!("Failed to create target folder: {error}"))?;
                }
                std::fs::rename(&from_path, &to_path).map_err(|error| {
                    format!("Failed to rename '{clean_path}' to '{clean_to}': {error}")
                })?;
            }
            _ => unreachable!(),
        }
    }

    let is_builtin = builtin_dir.join(ENTRY_SKILL_FILE).is_file();
    let origin = SkillOriginSidecar {
        source_type: existing_origin
            .as_ref()
            .and_then(|o| o.source_type.clone())
            .or_else(|| Some(if is_builtin { "builtin" } else { "local" }.to_string())),
        source_url: existing_origin.as_ref().and_then(|o| o.source_url.clone()),
        source_ref: existing_origin.as_ref().and_then(|o| o.source_ref.clone()),
        source_subdir: existing_origin
            .as_ref()
            .and_then(|o| o.source_subdir.clone()),
        source_commit: existing_origin
            .as_ref()
            .and_then(|o| o.source_commit.clone()),
        source_content_hash: existing_origin
            .as_ref()
            .and_then(|o| o.source_content_hash.clone()),
        updated_at: Some(now_millis()),
    };

    let mut files = BTreeMap::new();
    collect_skill_files_recursive(staged_root, staged_root, &mut files)?;
    if files.len() > 512 {
        return Err("技能包最多包含 512 个文件".into());
    }
    commit_staged_skill_dir(roots, &skill_id, staged_root, origin)
}

pub(crate) fn delete_skill_in_roots(
    roots: &SkillRoots,
    skill_id: &str,
) -> Result<Option<DiskSkillSummary>, String> {
    let _guard = skills_lock(&roots.user_root)?;
    let skill_id = validate_skill_id(skill_id)?;
    let user_dir = roots.user_root.join(&skill_id);
    let builtin_dir = roots.builtin_root.join(&skill_id);
    let is_builtin = builtin_dir.join(ENTRY_SKILL_FILE).is_file();
    let has_user = user_dir.exists();

    if !has_user {
        if is_builtin {
            return Err(format!(
                "Skill '{skill_id}' is a built-in skill without any user override to reset."
            ));
        }
        return Err(format!("Skill '{skill_id}' was not found."));
    }

    std::fs::remove_dir_all(&user_dir).map_err(|error| {
        format!(
            "Failed to remove user skill '{}': {error}",
            user_dir.display()
        )
    })?;
    mirror_skill_to_runtime(roots, &skill_id)?;

    if is_builtin {
        Ok(Some(summarize_skill_at(roots, &skill_id)?))
    } else {
        Ok(None)
    }
}

fn decode_base64_payload(raw: &str) -> Result<Vec<u8>, String> {
    let trimmed = raw.trim();
    let encoded = trimmed
        .split_once(";base64,")
        .map(|(_, rest)| rest)
        .unwrap_or(trimmed);
    let bytes = STANDARD
        .decode(encoded)
        .map_err(|error| format!("Invalid base64 archive payload: {error}"))?;
    if bytes.is_empty() {
        return Err("Archive payload is empty.".to_string());
    }
    if bytes.len() > MAX_IMPORT_BYTES {
        return Err("Archive payload exceeds the 32 MiB limit.".to_string());
    }
    Ok(bytes)
}

fn locate_extracted_skill_root(extract_root: &Path) -> Result<(PathBuf, Option<String>), String> {
    if extract_root.join(ENTRY_SKILL_FILE).is_file() {
        return Ok((extract_root.to_path_buf(), None));
    }
    let mut subdirs = Vec::new();
    for entry in std::fs::read_dir(extract_root).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let ft = entry.file_type().map_err(|e| e.to_string())?;
        let name = entry.file_name().to_string_lossy().to_string();
        if name == "__MACOSX" || name.starts_with('.') {
            continue;
        }
        if ft.is_dir() && !ft.is_symlink() {
            subdirs.push((entry.path(), name));
        }
    }
    for (subdir_path, folder_name) in &subdirs {
        if subdir_path.join(ENTRY_SKILL_FILE).is_file() {
            return Ok((subdir_path.clone(), Some(folder_name.clone())));
        }
    }
    Err("Imported ZIP archive does not contain a root SKILL.md (or 1-folder-deep <skill>/SKILL.md).".to_string())
}

pub(crate) fn import_archive_in_roots(
    roots: &SkillRoots,
    file_name: &str,
    bytes_base64: &str,
    name_override: Option<&str>,
    description_override: Option<&str>,
    category_override: Option<&str>,
) -> Result<DiskSkillSummary, String> {
    let _guard = skills_lock(&roots.user_root)?;
    let bytes = decode_base64_payload(bytes_base64)?;
    let lower_name = file_name.trim().to_ascii_lowercase();
    let is_zip = lower_name.ends_with(".zip") || bytes.starts_with(b"PK\x03\x04");
    let is_md = lower_name.ends_with(".md") || lower_name.ends_with(".markdown");

    std::fs::create_dir_all(&roots.user_root)
        .map_err(|error| format!("Failed to prepare user skills root: {error}"))?;
    let temp_extract = tempfile::Builder::new()
        .prefix(".skill-import-")
        .tempdir_in(&roots.user_root)
        .map_err(|error| format!("Failed to create import temp dir: {error}"))?;

    let stem = Path::new(file_name.trim())
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("imported-skill");

    let (skill_src_dir, raw_entry, nested_name) = if is_zip {
        let mut archive = ZipArchive::new(Cursor::new(bytes))
            .map_err(|error| format!("Failed to open ZIP archive: {error}"))?;
        let mut extracted_total = 0usize;

        for idx in 0..archive.len() {
            let mut entry = archive
                .by_index(idx)
                .map_err(|error| format!("Failed to read ZIP entry #{idx}: {error}"))?;
            if let Some(mode) = entry.unix_mode() {
                if (mode & 0o170_000) == 0o120_000 {
                    return Err("ZIP archive contains a forbidden symbolic link entry.".to_string());
                }
            }
            let raw_entry_name = entry.name().replace('\\', "/");
            let trimmed_entry = raw_entry_name.trim_matches('/');
            if trimmed_entry.is_empty() {
                continue;
            }
            if raw_entry_name.starts_with('/')
                || raw_entry_name.contains(':')
                || trimmed_entry
                    .split('/')
                    .any(|seg| seg == ".." || seg == ".")
            {
                return Err(format!(
                    "Rejected unsafe ZIP entry path '{}'.",
                    entry.name()
                ));
            }
            if trimmed_entry.starts_with("__MACOSX/")
                || trimmed_entry.ends_with(ORIGIN_SIDECAR_FILE)
            {
                continue;
            }
            if entry.is_dir() {
                continue;
            }

            let mut file_bytes = Vec::new();
            entry
                .read_to_end(&mut file_bytes)
                .map_err(|error| format!("Failed to decompress '{}': {error}", trimmed_entry))?;
            extracted_total = extracted_total.saturating_add(file_bytes.len());
            if extracted_total > MAX_IMPORT_BYTES {
                return Err("Extracted ZIP contents exceed the 32 MiB limit.".to_string());
            }

            let out_path = temp_extract.path().join(trimmed_entry);
            if let Some(parent) = out_path.parent() {
                std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
            std::fs::write(&out_path, file_bytes).map_err(|e| e.to_string())?;
        }

        let (skill_src_dir, nested_name) = locate_extracted_skill_root(temp_extract.path())?;
        let raw_entry = std::fs::read_to_string(skill_src_dir.join(ENTRY_SKILL_FILE))
            .map_err(|error| format!("Failed to read imported SKILL.md as UTF-8: {error}"))?;
        (skill_src_dir, raw_entry, nested_name)
    } else if is_md {
        let raw_entry = String::from_utf8(bytes).map_err(|error| {
            format!("Markdown file must be valid UTF-8: {}", error.utf8_error())
        })?;
        (temp_extract.path().to_path_buf(), raw_entry, None)
    } else {
        return Err("Only .zip archives and .md skill files are supported.".to_string());
    };

    let fm = parse_skill_frontmatter(&raw_entry);
    let candidate_id = fm
        .skill_id
        .as_deref()
        .and_then(|id| validate_skill_id(id).ok())
        .or_else(|| nested_name.as_deref().and_then(try_slugify_ascii))
        .or_else(|| {
            (!stem.eq_ignore_ascii_case("skill"))
                .then_some(stem)
                .and_then(try_slugify_ascii)
        })
        .or_else(|| name_override.and_then(try_slugify_ascii))
        .or_else(|| fm.name.as_deref().and_then(try_slugify_ascii))
        .unwrap_or_else(|| slugify_skill_id(stem));
    let skill_id = validate_skill_id(&candidate_id)?;
    if !is_zip
        || name_override.is_some()
        || description_override.is_some()
        || category_override.is_some()
    {
        let rewritten = rewrite_skill_entry_frontmatter(
            &raw_entry,
            (!is_zip).then_some(skill_id.as_str()),
            name_override,
            description_override,
            category_override,
        );
        std::fs::write(skill_src_dir.join(ENTRY_SKILL_FILE), rewritten.as_bytes())
            .map_err(|e| e.to_string())?;
    }
    let origin = SkillOriginSidecar {
        source_type: Some("local".to_string()),
        updated_at: Some(now_millis()),
        ..Default::default()
    };
    commit_staged_skill_dir(roots, &skill_id, &skill_src_dir, origin)
}

pub(crate) fn export_skill_zip_in_roots(
    roots: &SkillRoots,
    skill_id: &str,
) -> Result<String, String> {
    let _guard = skills_lock(&roots.user_root)?;
    let clean_id = validate_skill_id(skill_id)?;
    let active_dir = resolve_active_skill_dir(roots, &clean_id)?;
    let mut files = BTreeMap::new();
    collect_skill_files_recursive(&active_dir, &active_dir, &mut files)?;

    let mut buffer = Cursor::new(Vec::new());
    {
        let mut writer = ZipWriter::new(&mut buffer);
        let options = SimpleFileOptions::default()
            .compression_method(CompressionMethod::Deflated)
            .unix_permissions(0o644);
        for (rel, path) in files {
            let bytes = std::fs::read(&path)
                .map_err(|error| format!("Failed to read '{}': {error}", path.display()))?;
            let archive_entry = format!("{clean_id}/{rel}");
            writer
                .start_file(archive_entry, options)
                .map_err(|error| format!("Failed to create ZIP entry '{rel}': {error}"))?;
            writer
                .write_all(&bytes)
                .map_err(|error| format!("Failed to write ZIP entry '{rel}': {error}"))?;
        }
        writer
            .finish()
            .map_err(|error| format!("Failed to finalize skill ZIP archive: {error}"))?;
    }

    Ok(STANDARD.encode(buffer.into_inner()))
}

struct ParsedGitHubTarget {
    owner: String,
    repo: String,
    canonical_url: String,
    url_ref: Option<String>,
    url_subdir: Option<String>,
}

fn parse_github_repo_url(raw_url: &str) -> Result<ParsedGitHubTarget, String> {
    let trimmed = raw_url.trim();
    let parsed =
        reqwest::Url::parse(trimmed).map_err(|_| format!("Invalid GitHub URL '{trimmed}'."))?;
    let host = parsed.host_str().unwrap_or_default();
    if !host.eq_ignore_ascii_case("github.com") && !host.eq_ignore_ascii_case("www.github.com") {
        return Err("GitHub installation URL must point to github.com.".to_string());
    }
    let segments: Vec<&str> = parsed
        .path_segments()
        .map(|s| s.filter(|part| !part.is_empty()).collect())
        .unwrap_or_default();
    if segments.len() < 2 {
        return Err(
            "GitHub URL must include both owner and repository (https://github.com/owner/repo)."
                .to_string(),
        );
    }
    let owner = segments[0].to_string();
    let repo = segments[1]
        .strip_suffix(".git")
        .unwrap_or(segments[1])
        .to_string();
    if owner.is_empty() || repo.is_empty() {
        return Err("GitHub owner and repository name cannot be empty.".to_string());
    }

    let mut url_ref = None;
    let mut url_subdir = None;
    if segments.len() >= 4 && matches!(segments[2], "tree" | "blob") {
        url_ref = Some(segments[3].to_string());
        if segments.len() > 4 {
            let tail = segments[4..].join("/");
            let normalized_tail = tail
                .strip_suffix("/SKILL.md")
                .or_else(|| (tail == "SKILL.md").then_some(""))
                .unwrap_or(&tail);
            if !normalized_tail.is_empty() {
                url_subdir = Some(normalized_tail.to_string());
            }
        }
    }

    Ok(ParsedGitHubTarget {
        canonical_url: format!("https://github.com/{owner}/{repo}"),
        owner,
        repo,
        url_ref,
        url_subdir,
    })
}

fn normalize_github_subdir(raw: Option<&str>) -> Result<Option<String>, String> {
    let Some(raw) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    let normalized = raw.replace('\\', "/");
    let trimmed = normalized.trim_matches('/');
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed
        .split('/')
        .any(|seg| seg.is_empty() || seg == "." || seg == "..")
    {
        return Err(format!("Invalid GitHub subdirectory '{raw}'."));
    }
    Ok(Some(trimmed.to_string()))
}

fn build_github_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent("open-storyboard-canvas")
        .timeout(GITHUB_HTTP_TIMEOUT)
        .build()
        .map_err(|error| format!("Failed to construct GitHub HTTP client: {error}"))
}

fn github_sync_baseline(
    roots: &SkillRoots,
    id: &str,
) -> Result<(DiskSkillSummary, Option<String>), String> {
    let summary = summarize_skill_at(roots, id)?;
    if summary.source_type != "github" {
        return Err("该技能的 GitHub 来源已变化。已保留本地文件。".to_string());
    }
    let hash = read_origin_sidecar(&roots.user_root.join(id))
        .and_then(|origin| origin.source_content_hash);
    Ok((summary, hash))
}

async fn install_or_sync_from_github(
    roots: &SkillRoots,
    raw_url: &str,
    git_ref: Option<&str>,
    subdir: Option<&str>,
    category_override: Option<&str>,
    forced_skill_id: Option<&str>,
) -> Result<DiskSkillSummary, String> {
    let target = parse_github_repo_url(raw_url)?;
    let effective_ref = git_ref
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or(target.url_ref.clone())
        .unwrap_or_else(|| "HEAD".to_string());
    let effective_subdir = match normalize_github_subdir(subdir)? {
        Some(explicit) => Some(explicit),
        None => normalize_github_subdir(target.url_subdir.as_deref())?,
    };

    let client = build_github_client()?;

    let commit_api_url = format!(
        "https://api.github.com/repos/{}/{}/commits/{}",
        urlencoding::encode(&target.owner),
        urlencoding::encode(&target.repo),
        urlencoding::encode(&effective_ref)
    );
    let commit_resp = client
        .get(&commit_api_url)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|error| format!("Failed to reach GitHub API ({commit_api_url}): {error}"))?;
    if !commit_resp.status().is_success() {
        return Err(format!(
            "GitHub commit lookup failed with HTTP {} for {}/{}@{}.",
            commit_resp.status(),
            target.owner,
            target.repo,
            effective_ref
        ));
    }
    let commit_json: Value = commit_resp
        .json()
        .await
        .map_err(|error| format!("Invalid JSON from GitHub commits endpoint: {error}"))?;
    let commit_sha = commit_json
        .get("sha")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "GitHub commit response did not contain a commit SHA.".to_string())?
        .to_string();

    let current_commit = if let Some(skill_id) = forced_skill_id {
        let _guard = skills_lock(&roots.user_root)?;
        let (summary, baseline) = github_sync_baseline(roots, skill_id)?;
        if summary.source_commit.as_deref() == Some(commit_sha.as_str()) {
            return Ok(summary);
        }
        if baseline.as_deref() != Some(summary.content_hash.as_str()) {
            return Err(
                "GitHub 已更新，但本地技能有改动或缺少同步基线。已保留本地文件。".to_string(),
            );
        }
        summary.source_commit
    } else {
        None
    };

    let tree_api_url = format!(
        "https://api.github.com/repos/{}/{}/git/trees/{}?recursive=1",
        urlencoding::encode(&target.owner),
        urlencoding::encode(&target.repo),
        urlencoding::encode(&commit_sha)
    );
    let tree_resp = client
        .get(&tree_api_url)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|error| format!("Failed to fetch GitHub tree ({tree_api_url}): {error}"))?;
    if !tree_resp.status().is_success() {
        return Err(format!(
            "GitHub tree lookup failed with HTTP {} for commit {}.",
            tree_resp.status(),
            commit_sha
        ));
    }
    let tree_json: Value = tree_resp
        .json()
        .await
        .map_err(|error| format!("Invalid JSON from GitHub tree endpoint: {error}"))?;
    if tree_json.get("truncated").and_then(Value::as_bool) == Some(true) {
        return Err("GitHub 文件树不完整，已保留本地文件。".to_string());
    }
    let tree_items = tree_json
        .get("tree")
        .and_then(Value::as_array)
        .ok_or_else(|| "GitHub tree response did not contain a 'tree' array.".to_string())?;

    let prefix = effective_subdir
        .as_ref()
        .map(|sub| format!("{sub}/"))
        .unwrap_or_default();

    let mut files_to_fetch: Vec<(String, String)> = Vec::new();
    for item in tree_items {
        if item.get("type").and_then(Value::as_str) != Some("blob") {
            continue;
        }
        let Some(repo_path) = item.get("path").and_then(Value::as_str) else {
            continue;
        };
        let rel = if prefix.is_empty() {
            repo_path
        } else {
            let Some(stripped) = repo_path.strip_prefix(&prefix) else {
                continue;
            };
            stripped
        };
        if rel == ORIGIN_SIDECAR_FILE {
            continue;
        }
        let clean_rel = validate_relative_skill_path(rel)?;
        files_to_fetch.push((repo_path.to_string(), clean_rel));
    }

    if !files_to_fetch
        .iter()
        .any(|(_, rel)| rel == ENTRY_SKILL_FILE)
    {
        return Err(format!(
            "SKILL.md was not found in {}/{}@{} (subdir: '{}').",
            target.owner,
            target.repo,
            commit_sha,
            effective_subdir.as_deref().unwrap_or("/")
        ));
    }

    std::fs::create_dir_all(&roots.user_root)
        .map_err(|error| format!("Failed to prepare user skills root: {error}"))?;
    let staging = tempfile::Builder::new()
        .prefix(".skill-gh-")
        .tempdir_in(&roots.user_root)
        .map_err(|error| format!("Failed to create GitHub staging dir: {error}"))?;

    for (repo_path, clean_rel) in &files_to_fetch {
        let encoded_path = repo_path
            .split('/')
            .map(|seg| urlencoding::encode(seg).into_owned())
            .collect::<Vec<_>>()
            .join("/");
        let raw_file_url = format!(
            "https://raw.githubusercontent.com/{}/{}/{}/{}",
            urlencoding::encode(&target.owner),
            urlencoding::encode(&target.repo),
            urlencoding::encode(&commit_sha),
            encoded_path
        );
        let resp = client
            .get(&raw_file_url)
            .send()
            .await
            .map_err(|error| format!("Failed to download '{repo_path}': {error}"))?;
        if !resp.status().is_success() {
            return Err(format!(
                "Downloading '{repo_path}' failed with HTTP {}.",
                resp.status()
            ));
        }
        let mut bytes = resp
            .bytes()
            .await
            .map_err(|error| format!("Failed reading bytes for '{repo_path}': {error}"))?
            .to_vec();
        if bytes.len() > MAX_GITHUB_FILE_BYTES {
            return Err(format!(
                "File '{repo_path}' exceeds the 8 MiB per-file limit."
            ));
        }
        if !bytes.contains(&0) {
            if let Ok(text) = std::str::from_utf8(&bytes) {
                bytes = text.replace("\r\n", "\n").into_bytes();
            }
        }
        let out_path = staging.path().join(clean_rel);
        if let Some(parent) = out_path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        std::fs::write(&out_path, bytes).map_err(|e| e.to_string())?;
    }

    let raw_entry = std::fs::read_to_string(staging.path().join(ENTRY_SKILL_FILE))
        .map_err(|error| format!("Downloaded SKILL.md is not valid UTF-8: {error}"))?;
    let fm = parse_skill_frontmatter(&raw_entry);

    let skill_id = if let Some(forced) = forced_skill_id {
        validate_skill_id(forced)?
    } else {
        let fallback_name = effective_subdir
            .as_deref()
            .and_then(|s| s.rsplit('/').next())
            .unwrap_or(&target.repo);
        let candidate = fm
            .skill_id
            .as_deref()
            .and_then(|id| validate_skill_id(id).ok())
            .unwrap_or_else(|| slugify_skill_id(fallback_name));
        validate_skill_id(&candidate)?
    };

    if category_override.is_some() || fm.skill_id.as_deref() != Some(skill_id.as_str()) {
        let rewritten = rewrite_skill_entry_frontmatter(
            &raw_entry,
            Some(&skill_id),
            None,
            None,
            category_override,
        );
        std::fs::write(staging.path().join(ENTRY_SKILL_FILE), rewritten.as_bytes())
            .map_err(|e| e.to_string())?;
    }

    let _guard = skills_lock(&roots.user_root)?;
    if forced_skill_id.is_some() {
        let (summary, baseline) = github_sync_baseline(roots, &skill_id)?;
        if summary.source_commit != current_commit
            || baseline.as_deref() != Some(summary.content_hash.as_str())
        {
            return Err("同步下载期间本地技能已更改。已保留本地文件。".to_string());
        }
    } else if roots.user_root.join(&skill_id).exists() {
        return Err("同名技能已存在，请使用手动同步或保留现有技能。".to_string());
    }
    let origin = SkillOriginSidecar {
        source_type: Some("github".to_string()),
        source_url: Some(target.canonical_url),
        source_ref: Some(effective_ref),
        source_subdir: effective_subdir,
        source_commit: Some(commit_sha),
        source_content_hash: Some(skill_package_info(staging.path())?.3),
        updated_at: Some(now_millis()),
    };

    commit_staged_skill_dir(roots, &skill_id, staging.path(), origin)
}

fn parse_vendor_card_bytes(vendor_id: &str, bytes: &[u8]) -> VendorCardDetail {
    let content = String::from_utf8_lossy(bytes).replace("\r\n", "\n");
    let (fm_opt, body) = extract_frontmatter_and_body(&content);
    let mut vendor = vendor_id.to_string();
    let mut modality = String::new();
    let mut status = "active".to_string();
    let mut provider = String::new();
    let mut backend = vendor_id.to_string();

    if let Some(fm) = fm_opt {
        for line in fm.lines() {
            let Some((k, v)) = line.trim().split_once(':') else {
                continue;
            };
            let val = strip_yaml_quotes(v);
            match k.trim() {
                "vendor" if !val.is_empty() => vendor = val,
                "modality" => modality = val,
                "status" if !val.is_empty() => status = val,
                "provider" => provider = val,
                "backend" if !val.is_empty() => backend = val,
                _ => {}
            }
        }
    }

    let title = first_markdown_h1(body).unwrap_or_else(|| vendor.clone());
    VendorCardDetail {
        vendor_id: vendor_id.to_string(),
        vendor,
        title,
        modality,
        status,
        provider,
        backend,
        size: bytes.len() as u64,
        sha256: sha256_hex(bytes),
        content,
    }
}

pub(crate) fn list_vendor_cards_in_dir(
    vendor_root: &Path,
) -> Result<Vec<VendorCardSummary>, String> {
    if !vendor_root.is_dir() {
        return Ok(Vec::new());
    }
    let entries = std::fs::read_dir(vendor_root)
        .map_err(|error| format!("Failed to read vendor cards directory: {error}"))?;
    let mut cards = Vec::new();
    for entry in entries.flatten() {
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if !ft.is_file() || ft.is_symlink() {
            continue;
        }
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("md") {
            continue;
        }
        let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        if stem.eq_ignore_ascii_case("readme") {
            continue;
        }
        let bytes = std::fs::read(&path)
            .map_err(|error| format!("Failed to read vendor card '{}': {error}", path.display()))?;
        let detail = parse_vendor_card_bytes(stem, &bytes);
        cards.push(VendorCardSummary {
            vendor_id: detail.vendor_id,
            vendor: detail.vendor,
            title: detail.title,
            modality: detail.modality,
            status: detail.status,
            provider: detail.provider,
            backend: detail.backend,
            size: detail.size,
            sha256: detail.sha256,
        });
    }
    cards.sort_by(|a, b| a.vendor_id.cmp(&b.vendor_id));
    Ok(cards)
}

pub(crate) fn read_vendor_card_in_dir(
    vendor_root: &Path,
    vendor_id: &str,
) -> Result<VendorCardDetail, String> {
    let trimmed = vendor_id.trim();
    let stem = trimmed.strip_suffix(".md").unwrap_or(trimmed);
    if stem.is_empty()
        || stem.contains('/')
        || stem.contains('\\')
        || stem.contains("..")
        || !stem
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
    {
        return Err(format!("Invalid vendorId '{vendor_id}'."));
    }
    let path = vendor_root.join(format!("{stem}.md"));
    if !path.is_file() {
        return Err(format!("Vendor card '{stem}' was not found."));
    }
    let bytes = std::fs::read(&path)
        .map_err(|error| format!("Failed to read vendor card '{stem}': {error}"))?;
    Ok(parse_vendor_card_bytes(stem, &bytes))
}

async fn run_skill_io<T: Send + 'static>(
    app: AppHandle,
    command: &'static str,
    work: impl FnOnce(&SkillRoots) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let roots = SkillRoots::from_app(&app)?;
    tokio::task::spawn_blocking(move || work(&roots))
        .await
        .map_err(|error| format!("skills_fs_{command} task failed: {error}"))?
}

#[tauri::command]
pub async fn skills_fs_list(app: AppHandle) -> Result<Vec<DiskSkillSummary>, String> {
    run_skill_io(app, "list", list_skills_in_roots).await
}

#[tauri::command]
pub async fn skills_fs_list_files(
    app: AppHandle,
    skill_id: String,
) -> Result<Vec<SkillFileSummary>, String> {
    run_skill_io(app, "list_files", move |roots| {
        list_skill_files_in_roots(roots, &skill_id)
    })
    .await
}

#[tauri::command]
pub async fn skills_fs_read_file(
    app: AppHandle,
    skill_id: String,
    relative_path: String,
    builtin_only: Option<bool>,
) -> Result<SkillFileContent, String> {
    run_skill_io(app, "read_file", move |roots| {
        read_skill_file_in_roots(
            roots,
            &skill_id,
            &relative_path,
            builtin_only.unwrap_or(false),
        )
    })
    .await
}

#[tauri::command]
pub async fn skills_fs_save_files(
    app: AppHandle,
    skill_id: String,
    operations: Vec<SkillFileOp>,
    expected_hash: Option<String>,
    create_only: Option<bool>,
) -> Result<DiskSkillSummary, String> {
    run_skill_io(app, "save_files", move |roots| {
        save_skill_files_in_roots(
            roots,
            &skill_id,
            operations,
            expected_hash.as_deref(),
            create_only.unwrap_or(false),
        )
    })
    .await
}

#[tauri::command]
pub async fn skills_fs_delete(
    app: AppHandle,
    skill_id: String,
) -> Result<Option<DiskSkillSummary>, String> {
    run_skill_io(app, "delete", move |roots| {
        delete_skill_in_roots(roots, &skill_id)
    })
    .await
}

#[tauri::command]
pub async fn skills_fs_import_archive(
    app: AppHandle,
    file_name: String,
    bytes_base64: String,
    name_override: Option<String>,
    description_override: Option<String>,
    category_override: Option<String>,
) -> Result<DiskSkillSummary, String> {
    run_skill_io(app, "import_archive", move |roots| {
        import_archive_in_roots(
            roots,
            &file_name,
            &bytes_base64,
            name_override.as_deref(),
            description_override.as_deref(),
            category_override.as_deref(),
        )
    })
    .await
}

#[tauri::command]
pub async fn skills_fs_export_zip(app: AppHandle, skill_id: String) -> Result<String, String> {
    run_skill_io(app, "export_zip", move |roots| {
        export_skill_zip_in_roots(roots, &skill_id)
    })
    .await
}

#[tauri::command]
pub async fn skills_fs_install_github(
    app: AppHandle,
    url: String,
    git_ref: Option<String>,
    subdir: Option<String>,
    category_override: Option<String>,
) -> Result<DiskSkillSummary, String> {
    let roots = SkillRoots::from_app(&app)?;
    install_or_sync_from_github(
        &roots,
        &url,
        git_ref.as_deref(),
        subdir.as_deref(),
        category_override.as_deref(),
        None,
    )
    .await
}

#[tauri::command]
pub async fn skills_fs_sync_github(
    app: AppHandle,
    skill_id: String,
) -> Result<DiskSkillSummary, String> {
    let roots = SkillRoots::from_app(&app)?;
    let clean_id = validate_skill_id(&skill_id)?;
    let user_dir = roots.user_root.join(&clean_id);
    let origin = {
        let _guard = skills_lock(&roots.user_root)?;
        read_origin_sidecar(&user_dir)
            .ok_or_else(|| format!("Skill '{clean_id}' has no GitHub origin metadata to sync."))?
    };
    if origin.source_type.as_deref() != Some("github") {
        return Err(format!("Skill '{clean_id}' was not installed from GitHub."));
    }
    let url = origin
        .source_url
        .as_deref()
        .ok_or_else(|| format!("Skill '{clean_id}' is missing sourceUrl metadata."))?;
    install_or_sync_from_github(
        &roots,
        url,
        origin.source_ref.as_deref(),
        origin.source_subdir.as_deref(),
        None,
        Some(&clean_id),
    )
    .await
}

#[tauri::command]
pub async fn skills_fs_list_vendor_cards(app: AppHandle) -> Result<Vec<VendorCardSummary>, String> {
    let roots = SkillRoots::from_app(&app)?;
    tokio::task::spawn_blocking(move || list_vendor_cards_in_dir(&roots.vendor_root))
        .await
        .map_err(|error| format!("skills_fs_list_vendor_cards task failed: {error}"))?
}

#[tauri::command]
pub async fn skills_fs_read_vendor_card(
    app: AppHandle,
    vendor_id: String,
) -> Result<VendorCardDetail, String> {
    let roots = SkillRoots::from_app(&app)?;
    tokio::task::spawn_blocking(move || read_vendor_card_in_dir(&roots.vendor_root, &vendor_id))
        .await
        .map_err(|error| format!("skills_fs_read_vendor_card task failed: {error}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_roots(temp: &Path) -> SkillRoots {
        let bundled = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("resources")
            .join("opencode");
        SkillRoots {
            builtin_root: bundled.join("skills"),
            vendor_root: bundled.join("knowledge").join("vendors"),
            user_root: temp.join("user-skills"),
            runtime_skills_root: temp.join("runtime-skills"),
        }
    }

    #[test]
    fn lists_real_builtin_skills_and_vendor_cards_with_sha256_hashes() {
        let temp = tempfile::tempdir().unwrap();
        let roots = test_roots(temp.path());

        let skills = list_skills_in_roots(&roots).unwrap();
        assert_eq!(skills.len(), 12);
        let film_assets = skills
            .iter()
            .find(|s| s.skill_id == "aigc-film-assets")
            .expect("aigc-film-assets present");
        assert!(film_assets.is_builtin);
        assert!(!film_assets.is_overridden);
        assert_eq!(film_assets.source_type, "builtin");
        assert_eq!(film_assets.category, "asset");
        assert!(film_assets.faces.contains(&"storyboard".to_string()));
        assert_eq!(film_assets.content_hash.len(), 64);
        assert!(film_assets.file_count >= 4);

        let cards = list_vendor_cards_in_dir(&roots.vendor_root).unwrap();
        assert!(cards.iter().any(|c| c.vendor_id == "seedance"));
        let seedance = read_vendor_card_in_dir(&roots.vendor_root, "seedance").unwrap();
        assert_eq!(seedance.modality, "video");
        assert!(seedance.content.contains("Seedance"));
    }

    #[test]
    fn override_mirrors_to_runtime_forbids_skill_md_deletion_and_resets_cleanly() {
        let temp = tempfile::tempdir().unwrap();
        let roots = test_roots(temp.path());

        assert!(
            read_skill_file_in_roots(&roots, "imagegen", "../audio-gen/SKILL.md", false).is_err()
        );

        use serde_json::json;
        let save = |roots: &SkillRoots, op, hash: Option<&str>, new| {
            save_skill_files_in_roots(
                roots,
                "imagegen",
                vec![serde_json::from_value(op).unwrap()],
                hash,
                new,
            )
        };
        let custom_path = "references/custom-guide.md";
        let write = |content: &str| json!({"op": "write", "path": custom_path, "content": content});
        assert!(save(
            &roots,
            json!({"op":"delete","path":"SKILL.md"}),
            None,
            false
        )
        .is_err());
        assert!(save(
            &roots,
            json!({"op":"rename","path":"SKILL.md","to":"OTHER.md"}),
            None,
            false
        )
        .is_err());
        assert_eq!(
            save(&roots, write("duplicate"), None, true).unwrap_err(),
            "skill_version_conflict"
        );
        let original = summarize_skill_at(&roots, "imagegen").unwrap().content_hash;
        let updated = save(&roots, write("line1\r\nline2\r\n"), Some(&original), false).unwrap();
        assert_eq!(
            save(&roots, write("stale"), Some(&original), false).unwrap_err(),
            "skill_version_conflict"
        );
        let mut broken = test_roots(temp.path());
        broken.runtime_skills_root = temp.path().join("blocked");
        std::fs::write(&broken.runtime_skills_root, b"occupied").unwrap();
        assert!(save(
            &broken,
            write("uncommitted"),
            Some(&updated.content_hash),
            false
        )
        .is_err());
        assert_eq!(
            summarize_skill_at(&roots, "imagegen").unwrap().content_hash,
            updated.content_hash
        );
        assert!(updated.is_builtin);
        assert!(updated.is_overridden);

        let mirrored_guide = roots
            .runtime_skills_root
            .join("imagegen")
            .join("references/custom-guide.md");
        assert_eq!(
            std::fs::read_to_string(&mirrored_guide).unwrap(),
            "line1\nline2\n"
        );
        assert!(read_skill_file_in_roots(&roots, "imagegen", custom_path, true).is_err());
        assert_eq!(
            read_skill_file_in_roots(&roots, "imagegen", custom_path, false)
                .unwrap()
                .content,
            "line1\nline2\n"
        );

        assert!(replace_staged_package(
            &roots.user_root,
            "imagegen",
            &temp.path().join("missing"),
            || Ok(())
        )
        .is_err());
        let old_package = roots.user_root.join("imagegen");
        let backup = roots.user_root.join(SKILL_BACKUPS).join("imagegen");
        std::fs::rename(old_package, backup).unwrap();
        assert_eq!(
            read_skill_file_in_roots(&roots, "imagegen", custom_path, false)
                .unwrap()
                .content,
            "line1\nline2\n"
        );

        let restored = delete_skill_in_roots(&roots, "imagegen").unwrap().unwrap();
        assert!(restored.is_builtin);
        assert!(!restored.is_overridden);
        assert!(!mirrored_guide.exists());
        assert!(roots
            .runtime_skills_root
            .join("imagegen/SKILL.md")
            .is_file());
    }

    #[test]
    fn skill_import_overrides_preserve_other_frontmatter_and_body() {
        let source = "\u{feff}---\r\nname: Original\r\nskillId: sample\r\ndescription: |\r\n  First\r\n  Second\r\nlicense: Sample-License\r\ncompatibility: Offline\r\nallowed-tools:\r\n- Read\r\n- Write\r\nextension:\r\n  name: Independent\r\n  skillId: unrelated\r\nmetadata:\r\n  extension:\r\n    category: untouched\r\n  category: old\r\n  faces:\r\n    - storyboard\r\n  version: '2.1.0'\r\n---\r\n\r\nFirst\r\n\r\nSecond";
        let updated =
            rewrite_skill_entry_frontmatter(source, Some("sample"), None, None, Some("creative"));
        assert_eq!(
            updated,
            source.replace("category: old", "category: creative")
        );
        let parsed = parse_skill_frontmatter(&updated);
        assert_eq!(parsed.skill_id.as_deref(), Some("sample"));
        assert_eq!(parsed.name.as_deref(), Some("Original"));
        assert_eq!(parsed.description.as_deref(), Some("First\nSecond"));
        assert_eq!(parsed.category.as_deref(), Some("creative"));
        let renamed = rewrite_skill_entry_frontmatter(
            &updated,
            Some("sample"),
            Some("Display"),
            Some("New text"),
            None,
        );
        assert_eq!(
            renamed,
            updated.replace("name: Original", "name: Display").replace(
                "description: |\r\n  First\r\n  Second",
                "description: New text"
            )
        );
    }

    #[test]
    fn zip_round_trip_preserves_bytes_and_changes_only_requested_category() {
        let temp = tempfile::tempdir().unwrap();
        let roots = test_roots(temp.path());
        let entry =
            "---\r\nname: Sample\r\ndescription: Example\r\ncategory: others\r\n---\r\n\r\nBody";
        let reference = b"line 1\r\nline 2\r\n";
        let package = roots.user_root.join("sample");
        std::fs::create_dir_all(&package).unwrap();
        std::fs::write(package.join("SKILL.md"), entry).unwrap();
        std::fs::write(package.join("reference.md"), reference).unwrap();
        let zip = export_skill_zip_in_roots(&roots, "sample").unwrap();
        for category in [None, Some("creative")] {
            let imported =
                import_archive_in_roots(&roots, "sample.zip", &zip, None, None, category).unwrap();
            assert_eq!(imported.category, category.unwrap_or("others"));
            let expected = entry.replace(
                "category: others",
                &format!("category: {}", imported.category),
            );
            for root in [&roots.user_root, &roots.runtime_skills_root] {
                assert_eq!(
                    std::fs::read(root.join("sample/SKILL.md")).unwrap(),
                    expected.as_bytes()
                );
                assert_eq!(
                    std::fs::read(root.join("sample/reference.md")).unwrap(),
                    reference
                );
            }
        }
    }

    #[test]
    fn zip_export_import_round_trip_and_zip_slip_rejection() {
        let temp = tempfile::tempdir().unwrap();
        let roots = test_roots(temp.path());

        let md_b64 = STANDARD.encode("# 镜头灯光设计\r\n\r\n专注布光方案。");
        let imported_md = import_archive_in_roots(
            &roots,
            "lighting-design.md",
            &md_b64,
            Some("镜头灯光设计"),
            Some("电影级镜头布光与反差控制技能"),
            Some("image"),
        )
        .unwrap();
        assert_eq!(imported_md.skill_id, "lighting-design");
        assert_eq!(imported_md.source_type, "local");
        assert!(!imported_md.entry_content.contains("\r\n"));

        let zip_b64 = export_skill_zip_in_roots(&roots, "lighting-design").unwrap();
        delete_skill_in_roots(&roots, "lighting-design").unwrap();
        assert!(!roots.runtime_skills_root.join("lighting-design").exists());

        let reimported =
            import_archive_in_roots(&roots, "lighting-design.zip", &zip_b64, None, None, None)
                .unwrap();
        assert_eq!(reimported.skill_id, "lighting-design");
        assert_eq!(reimported.category, "image");
        assert!(roots
            .runtime_skills_root
            .join("lighting-design/SKILL.md")
            .is_file());

        let mut evil_buf = Cursor::new(Vec::new());
        {
            let mut zw = ZipWriter::new(&mut evil_buf);
            let opts = SimpleFileOptions::default();
            zw.start_file("../escape/SKILL.md", opts).unwrap();
            zw.write_all(b"# Escape").unwrap();
            zw.finish().unwrap();
        }
        let evil_b64 = STANDARD.encode(evil_buf.into_inner());
        assert!(import_archive_in_roots(&roots, "evil.zip", &evil_b64, None, None, None).is_err());
    }
}
