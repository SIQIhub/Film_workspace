// 技能工作台的纯函数：工作副本 → 文件树、路径校验（与 SQI-Design normalizeSkillEditPath 对齐）、
// 以及把本地修改折叠成 PUT /skills/:id/files 的有序批量操作。

import type { SkillPackageFile } from "./types";

export { splitSkillFrontmatter, parseSkillFrontmatter, type SkillFrontmatter, type SkillFrontmatterEntry } from "./skillFrontmatter";
export { SKILL_VERSION_CONFLICT_REASON } from "./types";

export const SKILL_ENTRY_PATH = "SKILL.md";
export const SKILL_TEXT_LIMIT_BYTES = 512 * 1024;
export const SKILL_ASSET_LIMIT_BYTES = 8 * 1024 * 1024;
export const SKILL_MAX_PATH_DEPTH = 8;
export const SKILL_MAX_FILES = 512;

export type SkillFileOperation =
  | { op: "write"; path: string; content: string; binaryBase64?: string }
  | { op: "rename"; path: string; to: string }
  | { op: "delete"; path: string };

/** 工作副本中的一个文件；origin 是它在基线版本里的路径，新建/上传文件为 null。 */
export type WorkbenchEntry = { path: string; origin: string | null };

export type TreeFolderNode = { type: "folder"; path: string; name: string; children: TreeNode[] };
export type TreeFileNode = { type: "file"; path: string; name: string };
export type TreeNode = TreeFolderNode | TreeFileNode;

export type TreeRow = { type: "folder" | "file"; path: string; name: string; depth: number; parent: string; expanded: boolean };

const binaryExtensions = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "svg",
  "bmp",
  "ico",
  "avif",
  "mp4",
  "webm",
  "mov",
  "mkv",
  "mp3",
  "wav",
  "m4a",
  "ogg",
  "flac",
  "zip",
  "gz",
  "tar",
  "rar",
  "7z",
  "pdf",
  "woff",
  "woff2",
  "ttf",
  "otf",
  "exe",
  "dll",
  "so",
  "dylib",
  "bin",
  "wasm",
]);
const imageExtensions = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg"]);

export function fileExtension(filePath: string) {
  const name = baseName(filePath);
  const index = name.lastIndexOf(".");
  return index > 0 ? name.slice(index + 1).toLowerCase() : "";
}

export function baseName(filePath: string) {
  const index = filePath.lastIndexOf("/");
  return index >= 0 ? filePath.slice(index + 1) : filePath;
}

export function parentPath(filePath: string) {
  const index = filePath.lastIndexOf("/");
  return index >= 0 ? filePath.slice(0, index) : "";
}

export function joinPath(parent: string, name: string) {
  return parent ? `${parent}/${name}` : name;
}

export function isImagePath(filePath: string) {
  return imageExtensions.has(fileExtension(filePath));
}

export function isMarkdownPath(filePath: string) {
  const extension = fileExtension(filePath);
  return extension === "md" || extension === "mdx" || extension === "markdown";
}

/** 新建空白文件只允许文本类型；图片/音视频等二进制资源可通过上传或 ZIP 安装。 */
export function isTextEditablePath(filePath: string) {
  return !binaryExtensions.has(fileExtension(filePath));
}

export function utf8ByteLength(value: string) {
  return new TextEncoder().encode(value).length;
}

const controlCharacter = /[\u0000-\u001f\u007f-\u009f]/;

/** 返回错误文案；合法时返回 null。规则与后端保持一致，提交前尽早拦截。 */
export function validateSkillPath(filePath: string): string | null {
  if (!filePath) return "名称不能为空";
  if (filePath.includes("\\")) return "路径不能包含反斜杠";
  if (filePath.startsWith("/")) return "请使用相对路径";
  const segments = filePath.split("/");
  if (segments.length > SKILL_MAX_PATH_DEPTH) return `目录层级不能超过 ${SKILL_MAX_PATH_DEPTH} 层`;
  for (const segment of segments) {
    if (!segment) return "路径不能包含空的层级";
    if (segment === "." || segment === "..") return "路径不能包含 . 或 ..";
    if (segment.trim() !== segment) return "名称不能以空格开头或结尾";
    if (controlCharacter.test(segment)) return "名称不能包含控制字符";
    if (utf8ByteLength(segment) > 255) return "名称过长";
  }
  if (segments[0] === ".git" || segments[0] === "__MACOSX") return "不能使用系统保留目录";
  if (segments[segments.length - 1] === ".DS_Store") return "不能使用系统保留文件名";
  return null;
}

export function isDescendantPath(filePath: string, folder: string) {
  return folder === "" || filePath.startsWith(`${folder}/`);
}

/** 所有文件的祖先目录 + 本地显式创建的空目录。 */
export function collectFolders(paths: Iterable<string>, explicitFolders: Iterable<string> = []) {
  const folders = new Set<string>();
  const add = (filePath: string) => {
    for (let dir = parentPath(filePath); dir; dir = parentPath(dir)) folders.add(dir);
  };
  for (const filePath of paths) add(filePath);
  for (const folder of explicitFolders) {
    folders.add(folder);
    add(folder);
  }
  return folders;
}

/** 新路径不能与已有文件或文件夹重名，也不能把文件当作文件夹使用。 */
export function pathConflict(
  target: string,
  filePaths: Set<string>,
  folders: Set<string>,
  ignore?: (filePath: string) => boolean,
): string | null {
  if ((filePaths.has(target) && !ignore?.(target)) || folders.has(target)) return "同名文件或文件夹已存在";
  for (let dir = parentPath(target); dir; dir = parentPath(dir)) {
    if (filePaths.has(dir) && !ignore?.(dir)) return `“${dir}” 是文件，不能作为文件夹`;
  }
  return null;
}

const collator = new Intl.Collator("zh-CN", { numeric: true, sensitivity: "base" });

export function buildFileTree(paths: Iterable<string>, explicitFolders: Iterable<string> = []): TreeNode[] {
  const root: TreeFolderNode = { type: "folder", path: "", name: "", children: [] };
  const folders = new Map<string, TreeFolderNode>([["", root]]);
  const ensureFolder = (folderPath: string): TreeFolderNode => {
    const existing = folders.get(folderPath);
    if (existing) return existing;
    const parent = ensureFolder(parentPath(folderPath));
    const node: TreeFolderNode = { type: "folder", path: folderPath, name: baseName(folderPath), children: [] };
    parent.children.push(node);
    folders.set(folderPath, node);
    return node;
  };
  for (const folder of explicitFolders) ensureFolder(folder);
  for (const filePath of paths) ensureFolder(parentPath(filePath)).children.push({ type: "file", path: filePath, name: baseName(filePath) });
  const sort = (nodes: TreeNode[]) => {
    nodes.sort((left, right) => {
      if (left.type !== right.type) return left.type === "folder" ? -1 : 1;
      if (left.path === SKILL_ENTRY_PATH) return -1;
      if (right.path === SKILL_ENTRY_PATH) return 1;
      return collator.compare(left.name, right.name);
    });
    for (const node of nodes) if (node.type === "folder") sort(node.children);
  };
  sort(root.children);
  return root.children;
}

export function flattenTree(nodes: TreeNode[], expanded: Set<string>, filter = ""): TreeRow[] {
  const needle = filter.trim().toLowerCase();
  const rows: TreeRow[] = [];
  const matches = (node: TreeNode): boolean =>
    node.type === "file"
      ? node.path.toLowerCase().includes(needle)
      : node.children.some(matches) || (node.path.toLowerCase().includes(needle) && node.children.length === 0);
  const walk = (items: TreeNode[], depth: number, parent: string) => {
    for (const node of items) {
      if (needle && !matches(node)) continue;
      const isExpanded = node.type === "folder" && (needle ? true : expanded.has(node.path));
      rows.push({ type: node.type, path: node.path, name: node.name, depth, parent, expanded: isExpanded });
      if (node.type === "folder" && isExpanded) walk(node.children, depth + 1, node.path);
    }
  };
  walk(nodes, 0, "");
  return rows;
}

function orderRenames(renames: Array<{ from: string; to: string }>, occupied: Set<string>): SkillFileOperation[] {
  const operations: SkillFileOperation[] = [];
  const pending = renames.filter((item) => item.from !== item.to).map((item) => ({ ...item }));
  let temporaryIndex = 0;
  while (pending.length) {
    const index = pending.findIndex((item) => !occupied.has(item.to));
    if (index >= 0) {
      const [item] = pending.splice(index, 1);
      operations.push({ op: "rename", path: item.from, to: item.to });
      occupied.delete(item.from);
      occupied.add(item.to);
      continue;
    }
    const item = pending[0];
    let temporary = "";
    do {
      temporary = `__siqi_rename_${temporaryIndex++}__${fileExtension(item.from) ? `.${fileExtension(item.from)}` : ""}`;
    } while (occupied.has(temporary));
    operations.push({ op: "rename", path: item.from, to: temporary });
    occupied.delete(item.from);
    occupied.add(temporary);
    item.from = temporary;
  }
  return operations;
}

export function buildSaveOperations(input: {
  basePaths: Iterable<string>;
  entries: WorkbenchEntry[];
  buffers: Map<string, string>;
  baseContents: Map<string, string>;
  binaryBuffers?: Map<string, string>;
}): SkillFileOperation[] {
  const basePaths = new Set(input.basePaths);
  const keptOrigins = new Set(input.entries.flatMap((entry) => (entry.origin ? [entry.origin] : [])));
  const deletes: SkillFileOperation[] = [...basePaths]
    .filter((filePath) => !keptOrigins.has(filePath))
    .sort()
    .map((filePath) => ({ op: "delete", path: filePath }));
  const occupied = new Set([...basePaths].filter((filePath) => keptOrigins.has(filePath)));
  const renames = orderRenames(
    input.entries.flatMap((entry) => (entry.origin && entry.origin !== entry.path ? [{ from: entry.origin, to: entry.path }] : [])),
    occupied,
  );
  const writes: SkillFileOperation[] = [];
  for (const entry of input.entries) {
    const binaryBase64 = input.binaryBuffers?.get(entry.path);
    if (binaryBase64 !== undefined) {
      writes.push({ op: "write", path: entry.path, content: "", binaryBase64 });
      continue;
    }
    const buffer = input.buffers.get(entry.path);
    if (!entry.origin) {
      writes.push({ op: "write", path: entry.path, content: buffer ?? "" });
      continue;
    }
    if (buffer !== undefined && buffer !== input.baseContents.get(entry.origin)) {
      writes.push({ op: "write", path: entry.path, content: buffer });
    }
  }
  return [...deletes, ...renames, ...writes];
}

export function isEntryDirty(
  entry: WorkbenchEntry,
  buffers: Map<string, string>,
  baseContents: Map<string, string>,
  binaryBuffers?: Map<string, string>,
) {
  if (!entry.origin || entry.origin !== entry.path) return true;
  if (binaryBuffers?.has(entry.path)) return true;
  const buffer = buffers.get(entry.path);
  return buffer !== undefined && buffer !== baseContents.get(entry.origin);
}

export function fuzzyScore(filePath: string, query: string) {
  const needle = query.trim().toLowerCase();
  if (!needle) return 0;
  const haystack = filePath.toLowerCase();
  const nameStart = haystack.lastIndexOf("/") + 1;
  let score = 0;
  let cursor = 0;
  let previous = -2;
  for (const char of needle) {
    const found = haystack.indexOf(char, cursor);
    if (found < 0) return -1;
    score += found === previous + 1 ? 3 : 1;
    if (found >= nameStart) score += 1;
    previous = found;
    cursor = found + 1;
  }
  if (haystack.slice(nameStart).includes(needle)) score += 10;
  return score - haystack.length * 0.01;
}

export function formatSkillBytes(value: number) {
  if (!value) return "0 B";
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(value < 10 * 1024 ? 1 : 0)} KB`;
  return `${(value / 1024 / 1024).toFixed(1)} MB`;
}

export function languageLabel(filePath: string) {
  const extension = fileExtension(filePath);
  const labels: Record<string, string> = {
    md: "Markdown",
    mdx: "MDX",
    markdown: "Markdown",
    json: "JSON",
    yaml: "YAML",
    yml: "YAML",
    toml: "TOML",
    py: "Python",
    js: "JavaScript",
    jsx: "JavaScript",
    ts: "TypeScript",
    tsx: "TypeScript",
    sh: "Shell",
    go: "Go",
    html: "HTML",
    css: "CSS",
    txt: "纯文本",
    csv: "CSV",
  };
  return labels[extension] || "纯文本";
}

export type SkillPackageTreeNode = {
  key: string;
  name: string;
  path: string;
  type: "folder" | "file";
  file?: SkillPackageFile;
  children?: SkillPackageTreeNode[];
};

export function buildSkillTree(files: SkillPackageFile[]): SkillPackageTreeNode[] {
  const roots: SkillPackageTreeNode[] = [];
  const folders = new Map<string, SkillPackageTreeNode>();
  const sorted = [...files].sort((left, right) => {
    if (left.path === SKILL_ENTRY_PATH) return -1;
    if (right.path === SKILL_ENTRY_PATH) return 1;
    return collator.compare(left.path, right.path);
  });

  for (const file of sorted) {
    const parts = file.path.split("/");
    let children = roots;
    let prefix = "";
    parts.forEach((part, index) => {
      const isLeaf = index === parts.length - 1;
      prefix = prefix ? `${prefix}/${part}` : part;
      if (isLeaf) {
        children.push({
          key: file.path,
          name: part,
          path: file.path,
          type: "file",
          file,
        });
        return;
      }
      let folder = folders.get(prefix);
      if (!folder) {
        folder = {
          key: `folder:${prefix}`,
          name: part,
          path: prefix,
          type: "folder",
          children: [],
        };
        folders.set(prefix, folder);
        children.push(folder);
      }
      children = folder.children || [];
    });
  }

  const sortNodes = (nodes: SkillPackageTreeNode[]) => {
    nodes.sort((left, right) => {
      if (left.type !== right.type) return left.type === "folder" ? -1 : 1;
      if (left.path === SKILL_ENTRY_PATH) return -1;
      if (right.path === SKILL_ENTRY_PATH) return 1;
      return collator.compare(left.name, right.name);
    });
    for (const node of nodes) {
      if (node.children) sortNodes(node.children);
    }
  };
  sortNodes(roots);
  return roots;
}

export function isExternalSkillUrl(value?: string) {
  return Boolean(value && /^(https?:|mailto:|data:|blob:)/i.test(value));
}

export function resolveSkillRelativePath(currentPath: string, href: string) {
  const cleanHref = href.split("#", 1)[0]?.split("?", 1)[0] || "";
  if (!cleanHref || isExternalSkillUrl(cleanHref) || cleanHref.startsWith("/")) return "";
  const base = currentPath.split("/").slice(0, -1);
  let decoded = cleanHref;
  try {
    decoded = decodeURIComponent(cleanHref);
  } catch {
    return "";
  }
  for (const segment of decoded.replaceAll("\\", "/").split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      if (base.length === 0) return "";
      base.pop();
    } else {
      base.push(segment);
    }
  }
  return base.join("/");
}

export function inferSkillFileKindAndMime(filePath: string): { kind: SkillPackageFile["kind"]; mimeType: string; binary: boolean } {
  const ext = fileExtension(filePath);
  if (ext === "md" || ext === "mdx" || ext === "markdown") {
    return { kind: "markdown", mimeType: "text/markdown", binary: false };
  }
  if (["json", "yaml", "yml", "toml", "py", "js", "jsx", "ts", "tsx", "sh", "go", "html", "css"].includes(ext)) {
    const mimeMap: Record<string, string> = {
      json: "application/json",
      yaml: "application/yaml",
      yml: "application/yaml",
      toml: "application/toml",
      py: "text/x-python",
      js: "text/javascript",
      jsx: "text/javascript",
      ts: "text/typescript",
      tsx: "text/typescript",
      sh: "text/x-shellscript",
      go: "text/x-go",
      html: "text/html",
      css: "text/css",
    };
    return { kind: "code", mimeType: mimeMap[ext] || "text/plain", binary: false };
  }
  if (["txt", "csv"].includes(ext) || !binaryExtensions.has(ext)) {
    return { kind: "text", mimeType: ext === "csv" ? "text/csv" : "text/plain", binary: false };
  }
  if (imageExtensions.has(ext) || ext === "bmp" || ext === "ico" || ext === "avif") {
    const imgMime: Record<string, string> = {
      png: "image/png",
      jpg: "image/jpeg",
      jpeg: "image/jpeg",
      gif: "image/gif",
      webp: "image/webp",
      svg: "image/svg+xml",
      bmp: "image/bmp",
      ico: "image/x-icon",
      avif: "image/avif",
    };
    return { kind: "image", mimeType: imgMime[ext] || "image/png", binary: true };
  }
  if (["mp4", "webm", "mov", "mkv"].includes(ext)) {
    const vidMime: Record<string, string> = {
      mp4: "video/mp4",
      webm: "video/webm",
      mov: "video/quicktime",
      mkv: "video/x-matroska",
    };
    return { kind: "video", mimeType: vidMime[ext] || "video/mp4", binary: true };
  }
  if (["mp3", "wav", "m4a", "ogg", "flac"].includes(ext)) {
    const audMime: Record<string, string> = {
      mp3: "audio/mpeg",
      wav: "audio/wav",
      m4a: "audio/mp4",
      ogg: "audio/ogg",
      flac: "audio/flac",
    };
    return { kind: "audio", mimeType: audMime[ext] || "audio/mpeg", binary: true };
  }
  return { kind: "binary", mimeType: "application/octet-stream", binary: true };
}

