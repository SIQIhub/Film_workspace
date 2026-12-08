import { invoke, isTauri } from '@tauri-apps/api/core';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { isMap, isSeq, parseDocument } from 'yaml';
import { splitSkillFrontmatter, updateSkillFrontmatter } from '@/features/skills/domain/skillFrontmatter';
import { openWorkspaceDatabase, readWorkspaceRecord } from '@/features/assets/application/assetMediaStorage';
import { inferSkillFileKindAndMime, SKILL_MAX_FILES, SKILL_VERSION_CONFLICT_REASON, validateSkillPath } from '@/features/skills/domain/skillWorkbenchModel';

export interface DiskSkillSummary {
  skillId: string;
  name: string;
  description: string;
  category: string;
  faces: string[];
  version: string;
  sourceType: 'builtin' | 'local' | 'github' | string;
  isBuiltin: boolean;
  isOverridden: boolean;
  sourceUrl?: string | null;
  sourceRef?: string | null;
  sourceSubdir?: string | null;
  sourceCommit?: string | null;
  updatedAt: number;
  fileCount: number;
  totalBytes: number;
  contentHash: string;
  entryContent: string;
}

export interface SkillFileSummary {
  path: string;
  size: number;
  sha256: string;
  binary: boolean;
  mimeType: string;
}

export interface SkillFileContent {
  path: string;
  content: string;
  binary: boolean;
  mimeType: string;
  size: number;
  sha256: string;
}

export interface SkillFileOp {
  op: 'write' | 'delete' | 'rename';
  path: string;
  content?: string;
  binaryBase64?: string;
  to?: string;
}

export interface VendorCardSummary {
  vendorId: string;
  vendor: string;
  title: string;
  modality: string;
  status: string;
  provider: string;
  backend: string;
  size: number;
  sha256: string;
}

export interface VendorCardDetail extends VendorCardSummary {
  content: string;
}

// Bundled real disk markdown files for synchronous boot & non-Tauri Vitest tests
const BUNDLED_SKILL_FILES = import.meta.glob<string>(
  '../../src-tauri/resources/opencode/skills/**/*.md',
  { query: '?raw', import: 'default', eager: true },
);

const BUNDLED_VENDOR_FILES = import.meta.glob<string>(
  '../../src-tauri/resources/opencode/knowledge/vendors/*.md',
  { query: '?raw', import: 'default', eager: true },
);

const BUNDLED_AGENT_FILES = import.meta.glob<string>(
  '../../src-tauri/resources/opencode/agents/*.md',
  { query: '?raw', import: 'default', eager: true },
);

export function getBundledAgentMarkdown(agentId: 'agent' | 'code-agent'): string {
  for (const [rawPath, content] of Object.entries(BUNDLED_AGENT_FILES)) {
    if (rawPath.endsWith(`/${agentId}.md`)) return content;
  }
  return '';
}

export function skillRevisionKey(input: string): string {
  const seeds = [0x811c9dc5, 0x9e3779b9, 0x85ebca6b, 0xc2b2ae35, 0x27d4eb2f, 0x165667b1, 0xd3a2646c, 0xfd7046c5];
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    for (let lane = 0; lane < 8; lane += 1) {
      let h = seeds[lane] ^ ((code + lane * 31) & 0xffff);
      h = Math.imul(h, 0x01000193 + lane * 2);
      h ^= h >>> 13;
      seeds[lane] = h >>> 0;
    }
  }
  return seeds.map((h) => (h >>> 0).toString(16).padStart(8, '0')).join('');
}

function utf8Size(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

async function fileMeasurements(content: string, binary = false) {
  const bytes = binary ? Uint8Array.from(atob(content), c => c.charCodeAt(0)) : new TextEncoder().encode(content);
  const digest = globalThis.crypto?.subtle && await crypto.subtle.digest('SHA-256', bytes);
  return { size: bytes.length, sha256: digest ? Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('') : '' };
}

function parseSimpleFrontmatter(md: string): {
  name?: string;
  skillId?: string;
  description?: string;
  category?: string;
  faces: string[];
  version?: string;
  vendor?: string;
  modality?: string;
  status?: string;
  provider?: string;
  backend?: string;
} {
  const header = splitSkillFrontmatter(md).frontmatter;
  if (!header) return { faces: [] };
  const doc = parseDocument(header.raw);
  if (!isMap(doc.contents)) return { faces: [] };
  const pick = (key: string) => {
    const value = doc.get(key) ?? doc.getIn(['metadata', key]);
    return typeof value === 'string' || typeof value === 'number' ? String(value) : undefined;
  };
  const faceList = doc.get('faces', true) ?? doc.getIn(['metadata', 'faces'], true);
  const faces = isSeq(faceList) ? faceList.items.map(String).filter(Boolean) : [];
  return {
    name: pick('name'),
    skillId: pick('skillId'),
    description: pick('description'),
    category: pick('category'),
    faces,
    version: pick('version'),
    vendor: pick('vendor'),
    modality: pick('modality'),
    status: pick('status'),
    provider: pick('provider'),
    backend: pick('backend'),
  };
}

interface OverlaySkillRecord {
  files: Record<string, { content: string; binary: boolean; mimeType: string }>;
  sourceType: 'local' | 'github' | 'builtin';
  sourceUrl?: string;
  sourceRef?: string;
  sourceSubdir?: string;
  sourceCommit?: string;
  sourceFiles?: OverlaySkillRecord['files'];
  updatedAt: number;
  categoryOverride?: string;
}

const memoryOverlay = new Map<string, OverlaySkillRecord>();

type StoredSkill = OverlaySkillRecord & { skillId: string; revision: string };
const skillKeyPrefix = 'skill-package:v1:';
const skillKeyRange = () => IDBKeyRange.bound(skillKeyPrefix, skillKeyPrefix + '\uffff');
let resetting: Promise<void> | undefined;

export function resetMemorySkillOverlayForTests(): void {
  memoryOverlay.clear();
  if (typeof indexedDB === 'undefined') return;
  resetting = openWorkspaceDatabase().then(db => new Promise<void>((resolve, reject) => {
    const tx = db.transaction('documents', 'readwrite');
    tx.objectStore('documents').delete(skillKeyRange());
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
  }));
}

async function readWebSkill(id: string): Promise<StoredSkill | undefined> {
  if (typeof indexedDB === 'undefined') return undefined;
  await resetting;
  return readWorkspaceRecord<StoredSkill>('documents', skillKeyPrefix + id);
}

async function changeWebSkill(id: string, change: (previous?: StoredSkill) => OverlaySkillRecord | null) {
  await resetting;
  const db = await openWorkspaceDatabase();
  const key = skillKeyPrefix + id;
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction('documents', 'readwrite');
    const store = tx.objectStore('documents');
    const read = store.get(key);
    let next: StoredSkill | null;
    read.onsuccess = () => {
      try {
        const value = change(read.result);
        next = value && { ...value, skillId: id, revision: crypto.getRandomValues(new Uint32Array(4)).join('.') };
        if (next) store.put(next, key);
        else store.delete(key);
      } catch (error) { tx.abort(); reject(error); }
    };
    tx.onabort = () => {
      const error = tx.error;
      const message = error?.name === 'QuotaExceededError' ? '浏览器存储空间不足，技能包未保存' : error?.message || error?.name;
      reject(new Error(message || '浏览器未能保存技能包'));
    };
    tx.oncomplete = () => {
      if (next) memoryOverlay.set(id, next);
      else memoryOverlay.delete(id);
      resolve();
    };
  });
}

function bundledFiles(skillId: string, bundled = buildBundledSkillMap()): OverlaySkillRecord['files'] {
  return Object.fromEntries(Object.entries(bundled.get(skillId) ?? {})
    .map(([p, content]) => [p, { content, binary: false, mimeType: 'text/markdown' }]));
}

function packageRevision(files: OverlaySkillRecord['files']): string {
  return skillRevisionKey(Object.entries(files).sort(([a], [b]) => a.localeCompare(b))
    .map(([p, f]) => p + ':' + skillRevisionKey(f.content)).join('|'));
}

function buildBundledSkillMap(): Map<string, Record<string, string>> {
  const map = new Map<string, Record<string, string>>();
  const marker = '/resources/opencode/skills/';
  for (const [rawKey, content] of Object.entries(BUNDLED_SKILL_FILES)) {
    const norm = rawKey.replace(/\\/g, '/');
    const idx = norm.indexOf(marker);
    if (idx < 0) continue;
    const rel = norm.slice(idx + marker.length);
    const slash = rel.indexOf('/');
    if (slash <= 0) continue;
    const skillId = rel.slice(0, slash);
    const filePath = rel.slice(slash + 1);
    const bucket = map.get(skillId) ?? {};
    bucket[filePath] = content;
    map.set(skillId, bucket);
  }
  return map;
}

export function listBundledDiskSkillsSync(builtinOnly = false): DiskSkillSummary[] {
  const bundled = buildBundledSkillMap();
  const overlays = builtinOnly ? undefined : memoryOverlay;
  const allIds = new Set([...bundled.keys(), ...(overlays?.keys() ?? [])]);
  const result: DiskSkillSummary[] = [];

  for (const skillId of Array.from(allIds).sort()) {
    const baseFiles = bundled.get(skillId);
    const overlay = overlays?.get(skillId);
    const merged = overlay?.files ?? bundledFiles(skillId, bundled);
    const entry = merged['SKILL.md'];
    if (!entry) continue;
    const fm = parseSimpleFrontmatter(entry.content);
    const entries = Object.entries(merged).sort(([a], [b]) => a.localeCompare(b));
    const totalBytes = entries.reduce((acc, [, f]) => acc + (f.binary ? atob(f.content).length : utf8Size(f.content)), 0);
    const contentHash = packageRevision(merged);
    result.push({
      skillId,
      name: fm.name || skillId,
      description: fm.description || '',
      category: overlay?.categoryOverride || fm.category || 'drama',
      faces: fm.faces,
      version: fm.version || '1.0.0',
      sourceType: baseFiles ? 'builtin' : (overlay?.sourceType ?? 'local'),
      isBuiltin: Boolean(baseFiles),
      isOverridden: Boolean(baseFiles && overlay),
      sourceUrl: overlay?.sourceUrl ?? null,
      sourceRef: overlay?.sourceRef ?? null,
      sourceSubdir: overlay?.sourceSubdir ?? null,
      sourceCommit: overlay?.sourceCommit ?? null,
      updatedAt: overlay?.updatedAt ?? 1764547200000,
      fileCount: entries.length,
      totalBytes,
      contentHash,
      entryContent: entry.content,
    });
  }
  return result;
}

export function cachedWebSkillFiles(skillId: string): OverlaySkillRecord['files'] {
  return memoryOverlay.get(skillId)?.files ?? bundledFiles(skillId);
}

export function listBundledVendorCardsSync(): Omit<VendorCardDetail, 'sha256'>[] {
  const items: Omit<VendorCardDetail, 'sha256'>[] = [];
  for (const [rawPath, content] of Object.entries(BUNDLED_VENDOR_FILES)) {
    const norm = rawPath.replace(/\\/g, '/');
    const fileName = norm.split('/').pop() ?? '';
    const vendorId = fileName.replace(/\.md$/i, '');
    if (!vendorId) continue;
    const fm = parseSimpleFrontmatter(content);
    const headingMatch = /^#\s+(.+)$/m.exec(content);
    items.push({
      vendorId,
      vendor: fm.vendor || vendorId,
      title: headingMatch?.[1]?.trim() || vendorId,
      modality: fm.modality || 'image',
      status: fm.status || 'active',
      provider: fm.provider || vendorId,
      backend: fm.backend || vendorId,
      size: utf8Size(content),
      content,
    });
  }
  return items.sort((a, b) => a.vendorId.localeCompare(b.vendorId));
}

export async function skillsFsList(): Promise<DiskSkillSummary[]> {
  if (isTauri()) {
    return invoke<DiskSkillSummary[]>('skills_fs_list');
  }
  if (typeof indexedDB !== 'undefined') {
    await resetting;
    const db = await openWorkspaceDatabase();
    const packages = await new Promise<StoredSkill[]>((resolve, reject) => {
      const request = db.transaction('documents').objectStore('documents').getAll(skillKeyRange());
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    memoryOverlay.clear();
    for (const record of packages) memoryOverlay.set(record.skillId, record);
  }
  return listBundledDiskSkillsSync();
}

export async function skillsFsListFiles(skillId: string): Promise<SkillFileSummary[]> {
  if (isTauri()) {
    return invoke<SkillFileSummary[]>('skills_fs_list_files', { skillId });
  }
  const files = (await readWebSkill(skillId))?.files ?? bundledFiles(skillId);
  return Promise.all(Object.entries(files)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(async ([path, f]) => ({
      path,
      ...await fileMeasurements(f.content, f.binary),
      binary: f.binary,
      mimeType: f.mimeType,
    })));
}

export async function skillsFsReadFile(skillId: string, relativePath: string, builtinOnly = false): Promise<SkillFileContent> {
  const cleanPath = relativePath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (cleanPath.includes('..')) throw new Error('Invalid skill file path');
  if (isTauri()) {
    return invoke<SkillFileContent>('skills_fs_read_file', { skillId, relativePath: cleanPath, ...(builtinOnly && { builtinOnly }) });
  }
  const files = (builtinOnly ? undefined : await readWebSkill(skillId))?.files ?? bundledFiles(skillId);
  const f = files[cleanPath];
  if (!f) throw new Error(`Skill file not found: ${skillId}/${cleanPath}`);
  return {
    path: cleanPath,
    content: f.content,
    binary: f.binary,
    mimeType: f.mimeType,
    ...await fileMeasurements(f.content, f.binary),
  };
}

export async function skillsFsReadInstructions(
  skillId: string,
  builtinOnly = false,
  referencePaths?: readonly string[],
): Promise<string> {
  const entry = await skillsFsReadFile(skillId, 'SKILL.md', builtinOnly);
  const body = entry.content.replace(/\r\n?/g, '\n').replace(/^---\n[\s\S]*?\n---(?:\n|$)/, '').trim();
  if (entry.binary || !body) throw new Error(`技能「${skillId}」缺少可读的 SKILL.md 内容`);
  const paths = referencePaths ?? [...new Set(
    [...body.matchAll(/\]\((?:<([^<>\r\n]+?)>|([^()\s]+?))\)/g)]
      .map(([, bracketed, plain]) => (bracketed ?? plain).split('#')[0])
      .filter((href) => /\.md$/i.test(href) && !href.includes(':'))
      .map((href) => decodeURIComponent(href).replace(/^\.\//, ''))
      .filter((path) => path !== 'SKILL.md' && !path.includes(':') && !validateSkillPath(path)),
  )];
  const references = await Promise.all(paths.map(async (path) => {
    const file = await skillsFsReadFile(skillId, path, builtinOnly);
    if (file.binary || !file.content.trim()) throw new Error(`技能「${skillId}」的参考文件 ${path} 不可读`);
    return `### 参考规范 (${path})\n${file.content.trim()}`;
  }));
  return [body, ...references].join('\n\n');
}

export async function skillsFsSaveFiles(skillId: string, operations: SkillFileOp[], expectedHash?: string | null): Promise<DiskSkillSummary> {
  if (isTauri()) {
    return invoke<DiskSkillSummary>('skills_fs_save_files', { skillId, operations, expectedHash: expectedHash || undefined, createOnly: expectedHash === null });
  }
  await changeWebSkill(skillId, previous => {
    const existing = previous?.files ?? bundledFiles(skillId);
    const alreadyExists = expectedHash === null && !!existing['SKILL.md'];
    if (alreadyExists || (expectedHash && expectedHash !== packageRevision(existing))) {
      throw new Error(SKILL_VERSION_CONFLICT_REASON);
    }
    const next = { ...existing };
    for (const op of operations) {
      const p = op.path.replace(/\\/g, '/').replace(/^\/+/, '');
      if (p.includes('..')) throw new Error('Invalid path');
      if (op.op === 'delete') {
        if (p === 'SKILL.md') throw new Error('不能删除入口文件 SKILL.md');
        delete next[p];
      } else if (op.op === 'rename') {
        if (p === 'SKILL.md') throw new Error('不能重命名入口文件 SKILL.md');
        const to = (op.to ?? '').replace(/\\/g, '/').replace(/^\/+/, '');
        if (!to || to.includes('..') || !next[p]) throw new Error('Invalid rename');
        next[to] = next[p];
        delete next[p];
      } else if (op.op === 'write') {
        const binary = op.binaryBase64 !== undefined;
        next[p] = {
          content: binary ? op.binaryBase64! : (op.content ?? ''),
          binary,
          mimeType: binary ? 'application/octet-stream' : (p.endsWith('.json') ? 'application/json' : 'text/markdown'),
        };
      }
    }
    if (!next['SKILL.md']) throw new Error('技能包必须包含 SKILL.md');
    if (Object.keys(next).length > SKILL_MAX_FILES) throw new Error(`技能包最多包含 ${SKILL_MAX_FILES} 个文件`);
    return { ...previous, files: next, sourceType: previous?.sourceType ?? 'local', updatedAt: Date.now() };
  });
  const found = listBundledDiskSkillsSync().find((s) => s.skillId === skillId);
  if (!found) throw new Error(`Failed to save skill: ${skillId}`);
  return found;
}

export async function skillsFsDelete(skillId: string): Promise<DiskSkillSummary | null> {
  if (isTauri()) {
    return invoke<DiskSkillSummary | null>('skills_fs_delete', { skillId });
  }
  await changeWebSkill(skillId, () => null);
  return listBundledDiskSkillsSync().find((s) => s.skillId === skillId) ?? null;
}

function slugifySkillId(raw: string): string {
  const ascii = raw
    .toLowerCase()
    .replace(/\.(zip|md|markdown)$/i, '')
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-');
  return ascii || `skill-${Date.now().toString(36)}`;
}

export async function skillsFsImportArchive(input: {
  fileName: string;
  bytesBase64: string;
  nameOverride?: string;
  descriptionOverride?: string;
  categoryOverride?: string;
}): Promise<DiskSkillSummary> {
  if (isTauri()) {
    return invoke<DiskSkillSummary>('skills_fs_import_archive', {
      fileName: input.fileName,
      bytesBase64: input.bytesBase64,
      nameOverride: input.nameOverride ?? null,
      descriptionOverride: input.descriptionOverride ?? null,
      categoryOverride: input.categoryOverride ?? null,
    });
  }
  const binaryStr = atob(input.bytesBase64);
  const bytes = new Uint8Array(binaryStr.length);
  for (let i = 0; i < binaryStr.length; i += 1) bytes[i] = binaryStr.charCodeAt(i);

  const files: Record<string, { content: string; binary: boolean; mimeType: string }> = {};
  let detectedId = '';
  const isZip = input.fileName.toLowerCase().endsWith('.zip');
  if (isZip) {
    const unzipped = unzipSync(bytes);
    const paths = Object.keys(unzipped).filter((p) => !p.endsWith('/'));
    const topDirs = new Set(paths.map((p) => p.split('/')[0]));
    const stripPrefix = topDirs.size === 1 && paths.some((p) => p === `${Array.from(topDirs)[0]}/SKILL.md`)
      ? `${Array.from(topDirs)[0]}/`
      : '';
    if (stripPrefix) detectedId = slugifySkillId(stripPrefix.slice(0, -1));
    for (const [rawP, data] of Object.entries(unzipped)) {
      if (rawP.endsWith('/')) continue;
      if (rawP.includes('..')) throw new Error('Archive contains unsafe path');
      const rel = stripPrefix && rawP.startsWith(stripPrefix) ? rawP.slice(stripPrefix.length) : rawP;
      if (!rel) continue;
      const { binary, mimeType } = inferSkillFileKindAndMime(rel);
      files[rel] = { content: binary ? btoa(strFromU8(data, true)) : strFromU8(data), binary, mimeType };
    }
  } else {
    files['SKILL.md'] = { content: strFromU8(bytes), binary: false, mimeType: 'text/markdown' };
  }
  if (!files['SKILL.md']) throw new Error('导入的技能包缺少 SKILL.md');
  const fm = parseSimpleFrontmatter(files['SKILL.md'].content);
  const skillId = fm.skillId ? slugifySkillId(fm.skillId) : (detectedId || slugifySkillId(input.nameOverride || input.fileName));
  if (input.nameOverride || input.descriptionOverride || input.categoryOverride) {
    files['SKILL.md'].content = updateSkillFrontmatter(files['SKILL.md'].content, {
      ...(!isZip && { skillId }),
      ...(input.nameOverride && { name: input.nameOverride }),
      ...(input.descriptionOverride && { description: input.descriptionOverride }),
      ...(input.categoryOverride && { category: input.categoryOverride }),
    });
  }
  await changeWebSkill(skillId, () => ({ files, sourceType: 'local', updatedAt: Date.now(), categoryOverride: input.categoryOverride }));
  const saved = listBundledDiskSkillsSync().find((s) => s.skillId === skillId);
  if (!saved) throw new Error('Failed to register imported skill');
  return saved;
}

export async function skillsFsExportZip(skillId: string): Promise<string> {
  if (isTauri()) {
    return invoke<string>('skills_fs_export_zip', { skillId });
  }
  const files = (await readWebSkill(skillId))?.files ?? bundledFiles(skillId);
  if (!files['SKILL.md']) throw new Error(`技能「${skillId}」缺少 SKILL.md`);
  const entries: Record<string, Uint8Array> = {};
  for (const [path, file] of Object.entries(files)) {
    entries[`${skillId}/${path}`] = file.binary ? strToU8(atob(file.content), true) : strToU8(file.content);
  }
  return btoa(strFromU8(zipSync(entries), true));
}

type GithubSkillInput = {
  url: string;
  gitRef?: string;
  subdir?: string;
  categoryOverride?: string;
};

async function readGithub(url: string): Promise<Response> {
  const response = await fetch(url, { credentials: 'omit', signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`无法从 GitHub 读取技能包 (HTTP ${response.status})。已保留本地文件。`);
  return response;
}

function githubPath(path: string): string {
  if (path.split('/').some(segment => !segment || segment === '.' || segment === '..' || /[\\:\p{Cc}]/u.test(segment))) {
    throw new Error(`GitHub 技能包含无效路径：${path}`);
  }
  return path.split('/').map(encodeURIComponent).join('/');
}

async function loadGithubSkill(input: GithubSkillInput, initial?: StoredSkill): Promise<DiskSkillSummary> {
  const url = new URL(input.url.trim());
  const [owner, repository, kind, urlRef, ...tail] = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  const repo = repository?.replace(/\.git$/i, '');
  if (!/^https?:$/.test(url.protocol) || !['github.com', 'www.github.com'].includes(url.hostname) || !owner || !repo) {
    throw new Error('请输入合法的 GitHub 仓库地址（https://github.com/owner/repo）');
  }
  const addressedPath = kind === 'tree' || kind === 'blob';
  const ref = input.gitRef?.trim() || (addressedPath && urlRef) || 'HEAD';
  const urlSubdir = addressedPath ? (tail.at(-1) === 'SKILL.md' ? tail.slice(0, -1) : tail).join('/') : '';
  const subdir = input.subdir?.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '') || urlSubdir;
  if (subdir) githubPath(subdir);
  const root = `${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  const api = `https://api.github.com/repos/${root}`;
  const skillId = initial?.skillId;
  const { sha, commit } = await (await readGithub(`${api}/commits/${encodeURIComponent(ref)}`)).json();
  if (typeof sha !== 'string' || !/^[a-f\d]{40}$/i.test(sha)) throw new Error('GitHub 返回的提交 SHA 无效。');
  const summary = (id: string) => listBundledDiskSkillsSync().find((skill) => skill.skillId === id)!;
  if (skillId && initial) {
    const current = await readWebSkill(skillId);
    if (current?.sourceType === 'github' && current.sourceUrl === initial.sourceUrl && current.sourceRef === initial.sourceRef && current.sourceSubdir === initial.sourceSubdir && current.sourceCommit === sha) {
      memoryOverlay.set(skillId, current);
      return summary(skillId);
    }
    if (current?.revision !== initial.revision) throw new Error('同步期间本地技能已更改。已保留本地文件。');
    const baseline = initial.sourceFiles;
    if (!baseline || Object.keys(baseline).length !== Object.keys(initial.files).length || Object.entries(initial.files).some(([path, file]) => baseline[path]?.content !== file.content || baseline[path]?.binary !== file.binary)) {
      throw new Error('GitHub 已更新，但本地技能有改动或缺少同步基线。已保留本地文件。');
    }
  }

  const treeSha = commit?.tree?.sha;
  if (typeof treeSha !== 'string' || !/^[a-f\d]{40}$/i.test(treeSha)) throw new Error('GitHub 返回的文件树 SHA 无效。');
  const { tree, truncated } = await (await readGithub(`${api}/git/trees/${treeSha}?recursive=1`)).json();
  if (truncated || !Array.isArray(tree)) throw new Error('GitHub 文件树不完整，已保留本地文件。');
  const prefix = subdir ? `${subdir}/` : '';
  const entries = tree.filter(item => item?.type === 'blob' && typeof item.path === 'string' && item.path.startsWith(prefix));
  if (!entries.some(item => item.path === `${prefix}SKILL.md`)) throw new Error('GitHub 技能包缺少 SKILL.md。');
  const files = Object.create(null) as OverlaySkillRecord['files'];
  for (const item of entries) {
    const path = item.path.slice(prefix.length);
    if (path === '.skill-origin.json') continue;
    const encoded = githubPath(item.path);
    const limit = 8 * 1024 * 1024;
    if (item.size > limit || Object.hasOwn(files, path)) throw new Error(`GitHub 技能文件过大或路径重复：${path}`);
    const bytes = new Uint8Array(await (await readGithub(`https://raw.githubusercontent.com/${root}/${sha}/${encoded}`)).arrayBuffer());
    if (bytes.byteLength > limit) throw new Error(`GitHub 技能文件超过 8 MiB：${path}`);
    const { binary, mimeType } = inferSkillFileKindAndMime(path);
    let text: string | undefined;
    if (!binary && !bytes.includes(0)) {
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/\r\n/g, '\n'); }
      catch { /* Preserve non-UTF-8 files as binary. */ }
    }
    files[path] = { content: text ?? btoa(strFromU8(bytes, true)), binary: text === undefined, mimeType: text === undefined && !binary ? 'application/octet-stream' : mimeType };
  }
  const entry = files['SKILL.md'];
  if (!entry || entry.binary) throw new Error('GitHub 技能包缺少 UTF-8 格式的 SKILL.md。');
  const frontmatter = parseSimpleFrontmatter(entry.content);
  const target = skillId ?? slugifySkillId(frontmatter.skillId || subdir.split('/').at(-1) || repo);
  if (frontmatter.skillId !== target || input.categoryOverride) {
    entry.content = updateSkillFrontmatter(entry.content, { skillId: target, ...(input.categoryOverride && { category: input.categoryOverride }) });
  }
  await changeWebSkill(target, current => {
    if (current?.revision !== initial?.revision) {
      throw new Error('本地已存在同名技能或同步期间已更改。已保留本地文件。');
    }
    return { files, sourceFiles: files, sourceType: 'github', sourceUrl: `https://github.com/${root}`, sourceRef: ref,
      sourceSubdir: subdir, sourceCommit: sha, categoryOverride: input.categoryOverride, updatedAt: Date.now() };
  });
  return summary(target);
}

export async function skillsFsInstallGithub(input: GithubSkillInput): Promise<DiskSkillSummary> {
  if (isTauri()) {
    return invoke<DiskSkillSummary>('skills_fs_install_github', {
      url: input.url,
      gitRef: input.gitRef ?? null,
      subdir: input.subdir ?? null,
      categoryOverride: input.categoryOverride ?? null,
    });
  }
  return loadGithubSkill(input);
}

export async function skillsFsSyncGithub(skillId: string): Promise<DiskSkillSummary> {
  if (isTauri()) {
    return invoke<DiskSkillSummary>('skills_fs_sync_github', { skillId });
  }
  const existing = await readWebSkill(skillId);
  if (!existing || existing.sourceType !== 'github' || !existing.sourceUrl) {
    throw new Error(`技能「${skillId}」不是通过 GitHub 安装的技能包，无法执行远程仓库同步`);
  }
  return loadGithubSkill({
    url: existing.sourceUrl,
    gitRef: existing.sourceRef,
    subdir: existing.sourceSubdir,
    categoryOverride: existing.categoryOverride,
  }, existing);
}
