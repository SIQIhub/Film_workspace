import { useEffect, useState, useSyncExternalStore } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { strFromU8, unzipSync } from "fflate";
import {
  Briefcase,
  Clapperboard,
  Film,
  Landmark,
  Megaphone,
  Palette,
  Puzzle,
  Shapes,
  ShoppingBag,
  Users,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import {
  listBundledDiskSkillsSync,
  cachedWebSkillFiles,
  resetMemorySkillOverlayForTests,
  skillsFsDelete,
  skillsFsExportZip,
  skillsFsImportArchive,
  skillsFsInstallGithub,
  skillsFsList,
  skillsFsListFiles,
  skillsFsReadFile,
  skillRevisionKey,
  skillsFsSaveFiles,
  skillsFsSyncGithub,
  type DiskSkillSummary,
  type SkillFileOp,
} from "@/commands/skillsFs";
import { buildChatModelCatalog } from "@/features/canvas/application/chatModelCatalog";
import { getChannelCatalogProviders } from "@/features/channels/application/channelCatalog";
import { submitCustomChatCompletion } from "@/features/channels/runtime/channelChat";
import { fallbackSkillCategories, skillCategoryLabel } from "./skillCatalogMeta";
import { splitSkillFrontmatter, updateSkillFrontmatter } from "./skillFrontmatter";
import {
  SKILL_ASSET_LIMIT_BYTES,
  SKILL_ENTRY_PATH,
  SKILL_TEXT_LIMIT_BYTES,
  inferSkillFileKindAndMime,
  utf8ByteLength,
  validateSkillPath,
} from "./skillWorkbenchModel";
import {
  SKILL_VERSION_CONFLICT_REASON,
  SkillApiError,
  type InstallGitHubSkillInput,
  type InstallSkillUploadInput,
  type ListSkillsInput,
  type SaveSkillFilesInput,
  type SaveSkillFilesResult,
  type Skill,
  type SkillCategory,
  type SkillCuration,
  type SkillInfoInput,
  type SkillLibraryCategory,
  type SkillLibraryCategoryList,
  type SkillLibraryCategoryMutationInput,
  type SkillList,
  type SkillMutationInput,
  type SkillPackageFile,
  type SkillPackageFileContent,
  type SkillRecommendationIndustry,
  type SkillRecommendationInstallResult,
  type SkillRecommendationList,
  type SkillScope,
  type SkillShowcaseMedia,
  type SkillWorkbenchApi,
} from "./types";

const PREFS_STORAGE_KEY = "osc:sqi-skill-prefs:v2";
const LEGACY_STORAGE_KEY = "osc:sqi-skill-center:v1";
const CURRENT_USER_UID = "local-creator";
const CURRENT_USER_NAME = "本地创作者";
const SYSTEM_USER_UID = "system-builtin";
const SYSTEM_USER_NAME = "系统内置";

export const SKILL_SELECTION_LIMIT = 4;

export interface StoredFileRecord {
  path: string;
  content: string;
  binary: boolean;
  mimeType: string;
  kind: SkillPackageFile["kind"];
  size: number;
  sha256: string;
}

interface SkillItemUiPref {
  isAdded?: boolean;
  isLike?: boolean;
  libraryCategoryId?: string;
  isPrivate?: boolean;
  tagOverride?: string;
  sourceTypeOverride?: string;
  markdownUrl?: string;
  showcaseMedia?: SkillShowcaseMedia[];
  extraInfo?: string;
  lastCheckedAt?: string;
  lastSyncedAt?: string;
  syncStatus?: "synced" | "failed" | "syncing";
  syncError?: string;
}

interface LightweightSkillPrefs {
  libraryCategories: Array<{ id: string; name: string; scope: "personal" | "platform" }>;
  itemPrefs: Record<string, SkillItemUiPref>;
}

interface PersistedSkillRecord {
  skill: Skill;
  files: Record<string, StoredFileRecord>;
}

export interface PersistedStoreState {
  revision: number;
  curation: SkillCuration;
  libraryCategories: Array<{ id: string; name: string; scope: "personal" | "platform" }>;
  records: Record<string, PersistedSkillRecord>;
}

const DISABLED_CURATION: SkillCuration = {
  enabled: false,
  revision: 1,
  categories: [],
  assignments: [],
  roots: [],
  rootAssignments: [],
};

const DISK_SKILL_SCENARIOS: ReadonlyArray<{
  industryId: string;
  name: string;
  description: string;
  icon: string;
  skills: ReadonlyArray<{ skillId: string; reason: string }>;
}> = [
  {
    industryId: "short-drama",
    name: "短剧与单集制作",
    description: "从剧本审校、角色场景道具资产提取到九宫格与分镜脚本编排的完整短剧工作流。",
    icon: "film",
    skills: [
      { skillId: "aigc-text-to-singlefilm-v3", reason: "单集短剧与漫剧全流程核心编排规范（含剧本与分镜审校参考）" },
      { skillId: "aigc-film-assets", reason: "角色四视图设定板、无人空镜场景与关键道具提取契约" },
      { skillId: "grid-image-generation", reason: "多镜连贯宫格图像生成与空间一致性控制" },
    ],
  },
  {
    industryId: "world-visual",
    name: "世界观与图像视频生成",
    description: "构建统一美术世界观、高质量文生图与多厂商视频模型按秒运镜提示词。",
    icon: "palette",
    skills: [
      { skillId: "mokeaigc-v25", reason: "MOKEAIGC V25 电影级世界观设定与视觉锚点体系" },
      { skillId: "imagegen", reason: "多模型文生图与参考图一致性控制提示词规范" },
      { skillId: "video-gen", reason: "多厂商视频模型按秒分段运镜与首尾帧提示词规范" },
    ],
  },
  {
    industryId: "audio-motion",
    name: "配音音效与动态图形",
    description: "配音口播、多通道音效音乐生成、离线 HTML5 动态图形（MG）与自定义技能沉淀。",
    icon: "megaphone",
    skills: [
      { skillId: "audio-gen", reason: "纯净口播文案、角色试听台词与多通道语音音乐生成规范" },
      { skillId: "mg-sdk", reason: "离线自包含 60fps HTML5/SVG/Canvas 动态图形生成规范" },
      { skillId: "skill-creator", reason: "标准无 Schema 纯 Markdown 技能包（SKILL.md）架构与编写规范" },
    ],
  },
  {
    industryId: "clip-review",
    name: "剪辑包装与成片审片",
    description: "视频粗剪精剪技法、口播切片包装与成片视听连贯性审校。",
    icon: "shapes",
    skills: [
      { skillId: "video-cut-craft", reason: "叙事节奏、转场点位与多轨时间线剪辑技法" },
      { skillId: "spoken-video-cut-packaging", reason: "口播视频气口剪辑、字幕节奏与动态包装规范" },
      { skillId: "editing-review", reason: "成片镜头连贯性、音画同步与剪辑质量复核" },
    ],
  },
];

function buildStoredFileRecord(path: string, content: string, isBase64Binary = false, sha256Override?: string): StoredFileRecord {
  const normalized = path.replace(/\\/g, "/").replace(/^\/+/, "");
  const meta = inferSkillFileKindAndMime(normalized);
  const binary = isBase64Binary || meta.binary;
  const size = binary
    ? atob(content).length
    : utf8ByteLength(content);
  const sha256 = sha256Override && /^[0-9a-f]{64}$/i.test(sha256Override)
    ? sha256Override.toLowerCase()
    : "";
  return {
    path: normalized,
    content,
    binary,
    mimeType: meta.mimeType,
    kind: meta.kind,
    size,
    sha256,
  };
}

function normalizeSkillCategory(rawCategory?: string): string {
  const validValues = new Set(fallbackSkillCategories.map((c) => c.value));
  const clean = (rawCategory || "").trim().toLowerCase();
  if (validValues.has(clean)) return clean;
  if (["storyboard", "script", "film", "workflow", "cinema", "action"].includes(clean)) return "drama";
  if (["visual", "image", "video", "style", "motion", "cinematography", "mg", "art"].includes(clean)) return "creative";
  if (["shop", "product", "commerce"].includes(clean)) return "ecommerce";
  if (["marketing", "media"].includes(clean)) return "social";
  return "others";
}

function computeVersionId(skillId: string, version: string, contentHash: string): string {
  const safeVer = (version || "1.0.0").replace(/[^A-Za-z0-9_-]+/g, "_");
  return `ver_${skillId}_${safeVer}_${contentHash.slice(0, 12)}`;
}

function defaultPrefs(): LightweightSkillPrefs {
  return {
    libraryCategories: [
      { id: "cat-short-drama", name: "短剧主力工作流", scope: "personal" },
      { id: "cat-visual-style", name: "视觉与提示词母版", scope: "personal" },
    ],
    itemPrefs: {},
  };
}

function loadLightweightPrefs(): LightweightSkillPrefs {
  const fallback = defaultPrefs();
  if (typeof window === "undefined") {
    return fallback;
  }
  try {
    window.localStorage.removeItem(LEGACY_STORAGE_KEY);
    const raw = window.localStorage.getItem(PREFS_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<LightweightSkillPrefs>;
    if (!parsed || typeof parsed !== "object") return fallback;
    return {
      libraryCategories: Array.isArray(parsed.libraryCategories) ? parsed.libraryCategories : fallback.libraryCategories,
      itemPrefs: parsed.itemPrefs && typeof parsed.itemPrefs === "object" ? parsed.itemPrefs : {},
    };
  } catch {
    return fallback;
  }
}

function persistLightweightPrefs(prefs: LightweightSkillPrefs): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(LEGACY_STORAGE_KEY);
    window.localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota errors
  }
}

function summaryToSkillRecord(
  summary: DiskSkillSummary,
  pref: SkillItemUiPref | undefined,
  existingFiles?: Record<string, StoredFileRecord>,
): PersistedSkillRecord {
  const bundledFiles = cachedWebSkillFiles(summary.skillId);
  const fileMap: Record<string, StoredFileRecord> = {};

  if (Object.keys(bundledFiles).length > 0) {
    for (const [rawPath, file] of Object.entries(bundledFiles)) {
      const rec = buildStoredFileRecord(rawPath, file.content, file.binary);
      fileMap[rec.path] = rec;
    }
  } else if (existingFiles && Object.keys(existingFiles).length > 0) {
    for (const [p, f] of Object.entries(existingFiles)) {
      fileMap[p] = f;
    }
  }

  if (summary.entryContent && !fileMap[SKILL_ENTRY_PATH]) {
    fileMap[SKILL_ENTRY_PATH] = buildStoredFileRecord(SKILL_ENTRY_PATH, summary.entryContent, false);
  } else if (summary.entryContent && fileMap[SKILL_ENTRY_PATH] && fileMap[SKILL_ENTRY_PATH].content !== summary.entryContent) {
    fileMap[SKILL_ENTRY_PATH] = buildStoredFileRecord(SKILL_ENTRY_PATH, summary.entryContent, false);
  }

  const isoUpdated = new Date(summary.updatedAt || 1764547200000).toISOString();
  const isBuiltin = Boolean(summary.isBuiltin);
  const isOwner = !isBuiltin;
  const isAdded = pref?.isAdded ?? true;
  const isLike = Boolean(pref?.isLike);
  const tag = pref?.tagOverride || normalizeSkillCategory(summary.category);
  const rawSourceType = isBuiltin
    ? "builtin"
    : (pref?.sourceTypeOverride || summary.sourceType || "local");

  const authorName = isBuiltin
    ? (summary.isOverridden ? `${SYSTEM_USER_NAME}（已本地覆写）` : SYSTEM_USER_NAME)
    : (summary.sourceType === "github" && summary.sourceUrl
      ? (summary.sourceUrl.split("/")[3] || CURRENT_USER_NAME)
      : CURRENT_USER_NAME);

  const skill: Skill = {
    skillId: summary.skillId,
    skillName: summary.name || summary.skillId,
    description: summary.description || "",
    instruction: summary.entryContent || fileMap[SKILL_ENTRY_PATH]?.content || "",
    versionId: computeVersionId(summary.skillId, summary.version || "1.0.0", summary.contentHash),
    version: summary.version || "1.0.0",
    contentHash: summary.contentHash,
    fileCount: summary.fileCount,
    totalBytes: summary.totalBytes,
    sourceType: rawSourceType,
    sourceUrl: summary.sourceUrl || (isBuiltin ? `builtin://${summary.skillId}` : ""),
    sourceRef: summary.sourceRef || "main",
    sourceSubdir: summary.sourceSubdir || "",
    sourceCommit: summary.sourceCommit || (summary.sourceType === "github" ? "" : summary.contentHash.slice(0, 7)),
    syncStatus: pref?.syncStatus || "synced",
    syncError: pref?.syncError,
    autoUpdate: false,
    lastCheckedAt: pref?.lastCheckedAt || isoUpdated,
    lastSyncedAt: pref?.lastSyncedAt || isoUpdated,
    status: 1,
    markdownUrl: summary.sourceType === "github" && summary.sourceUrl && summary.sourceCommit
      ? `${summary.sourceUrl}/blob/${[summary.sourceCommit, ...((summary.sourceSubdir || "").split("/").filter(Boolean)), SKILL_ENTRY_PATH].map(encodeURIComponent).join("/")}`
      : pref?.markdownUrl || "",
    createdAt: isoUpdated,
    updatedAt: isoUpdated,
    source: isBuiltin ? 0 : summary.sourceType === "github" ? 2 : 1,
    tag,
    sortWeight: isBuiltin ? 100 : 50,
    isPrivate: pref?.isPrivate ?? !isBuiltin,
    likeCount: 0,
    isLike,
    ownerUid: isBuiltin ? SYSTEM_USER_UID : CURRENT_USER_UID,
    effectiveUser: {
      name: authorName,
      avatarUrl: "",
      uid: isBuiltin ? SYSTEM_USER_UID : CURRENT_USER_UID,
    },
    originalSkillId: null,
    showcaseMedia: pref?.showcaseMedia ?? [],
    addedCount: 0,
    isTest: false,
    extraInfo: pref?.extraInfo ?? "",
    isAdded,
    isOwner,
    isBuiltin,
    isOverridden: Boolean(summary.isOverridden),
    faces: summary.faces,
    libraryCategoryId: pref?.libraryCategoryId ?? "",
    agentMode: isBuiltin && !summary.isOverridden ? "auto" : "manual",
  };

  return { skill, files: fileMap };
}

let memoryPrefs: LightweightSkillPrefs | null = null;
let memoryState: PersistedStoreState | null = null;
let tauriHydratePromise: Promise<void> | null = null;
let tauriHydrated = false;
const listeners = new Set<() => void>();

function getPrefs(): LightweightSkillPrefs {
  if (!memoryPrefs) {
    memoryPrefs = loadLightweightPrefs();
  }
  return memoryPrefs;
}

function buildStateFromSummaries(
  summaries: DiskSkillSummary[],
  prefs: LightweightSkillPrefs,
  prevRecords?: Record<string, PersistedSkillRecord>,
  revision = 1,
): PersistedStoreState {
  const records: Record<string, PersistedSkillRecord> = {};
  for (const summary of summaries) {
    records[summary.skillId] = summaryToSkillRecord(
      summary,
      prefs.itemPrefs[summary.skillId],
      prevRecords?.[summary.skillId]?.files,
    );
  }
  return {
    revision,
    curation: DISABLED_CURATION,
    libraryCategories: [...prefs.libraryCategories],
    records,
  };
}

function notifyStoreChanged(): void {
  for (const listener of listeners) {
    listener();
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event("canvas-skills-changed"));
  }
}

function readStorageState(): PersistedStoreState {
  if (memoryState) return memoryState;
  const prefs = getPrefs();
  const summaries = isTauri() ? [] : listBundledDiskSkillsSync();
  memoryState = buildStateFromSummaries(summaries, prefs, undefined, 1);
  if (isTauri() && !tauriHydrated && !tauriHydratePromise) {
    void ensureDiskHydrated().catch(() => undefined);
  }
  return memoryState;
}

export async function ensureDiskHydrated(force = false): Promise<PersistedStoreState> {
  if (!isTauri()) {
    const summaries = await skillsFsList();
    const current = readStorageState();
    const changed = summaries.length !== Object.keys(current.records).length || summaries.some(summary => {
      const skill = current.records[summary.skillId]?.skill;
      return !skill || skill.contentHash !== summary.contentHash || skill.isOverridden !== summary.isOverridden
        || Date.parse(skill.updatedAt) !== summary.updatedAt || (summary.sourceCommit && skill.sourceCommit !== summary.sourceCommit);
    });
    if (changed) {
      const prefs = getPrefs();
      memoryState = buildStateFromSummaries(summaries, prefs, current.records, current.revision + 1);
      notifyStoreChanged();
    }
    return memoryState!;
  }

  if (tauriHydrated && !force) {
    return memoryState!;
  }
  if (!tauriHydratePromise) {
    tauriHydratePromise = skillsFsList()
      .then((summaries) => {
        const prefs = getPrefs();
        const prev = memoryState;
        memoryState = buildStateFromSummaries(summaries, prefs, prev?.records, (prev?.revision ?? 1) + 1);
        tauriHydrated = true;
        notifyStoreChanged();
      })
      .finally(() => {
        tauriHydratePromise = null;
      });
  }
  await tauriHydratePromise;
  return memoryState!;
}

function commitPrefsUpdate(mutator: (prefs: LightweightSkillPrefs) => void): PersistedStoreState {
  const current = readStorageState();
  const prefs = getPrefs();
  mutator(prefs);
  persistLightweightPrefs(prefs);

  const summaries = isTauri()
    ? Object.values(current.records).map((rec): DiskSkillSummary => ({
        skillId: rec.skill.skillId,
        name: rec.skill.skillName,
        description: rec.skill.description,
        category: rec.skill.tag,
        faces: rec.skill.faces ?? [],
        version: rec.skill.version,
        sourceType: rec.skill.isBuiltin ? "builtin" : rec.skill.sourceType,
        isBuiltin: Boolean(rec.skill.isBuiltin),
        isOverridden: Boolean(rec.skill.isOverridden),
        sourceUrl: rec.skill.sourceUrl,
        sourceRef: rec.skill.sourceRef,
        sourceSubdir: rec.skill.sourceSubdir,
        sourceCommit: rec.skill.sourceCommit,
        updatedAt: Date.parse(rec.skill.updatedAt) || 1764547200000,
        fileCount: rec.skill.fileCount,
        totalBytes: rec.skill.totalBytes,
        contentHash: rec.skill.contentHash,
        entryContent: rec.skill.instruction ?? "",
      }))
    : listBundledDiskSkillsSync();

  memoryState = buildStateFromSummaries(summaries, prefs, current.records, current.revision + 1);
  notifyStoreChanged();
  return memoryState;
}

async function upsertRecordFromDiskSummary(summary: DiskSkillSummary): Promise<Skill> {
  const prefs = getPrefs();
  const record = summaryToSkillRecord(summary, prefs.itemPrefs[summary.skillId]);
  if (isTauri()) {
    try {
      const diskFiles: Record<string, StoredFileRecord> = {};
      for (const { path } of await skillsFsListFiles(summary.skillId)) {
        const file = await skillsFsReadFile(summary.skillId, path);
        diskFiles[path] = buildStoredFileRecord(path, file.content, file.binary, file.sha256);
      }
      if (Object.keys(diskFiles).length) record.files = diskFiles;
    } catch {
      if (summary.entryContent) record.files[SKILL_ENTRY_PATH] = buildStoredFileRecord(SKILL_ENTRY_PATH, summary.entryContent);
    }
  }
  const current = readStorageState();
  memoryState = {
    ...current,
    revision: current.revision + 1,
    records: {
      ...current.records,
      [summary.skillId]: record,
    },
    libraryCategories: [...prefs.libraryCategories],
  };
  notifyStoreChanged();
  return record.skill;
}

export function subscribeSqiSkillStore(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getSqiSkillStoreSnapshot(): PersistedStoreState {
  return readStorageState();
}

export function useSqiSkillStore(): PersistedStoreState {
  return useSyncExternalStore(subscribeSqiSkillStore, getSqiSkillStoreSnapshot, getSqiSkillStoreSnapshot);
}

export function resetSqiSkillStoreForTests(): void {
  resetMemorySkillOverlayForTests();
  tauriHydrated = false;
  tauriHydratePromise = null;
  memoryPrefs = defaultPrefs();
  if (typeof window !== "undefined" && window.localStorage) {
    window.localStorage.removeItem(LEGACY_STORAGE_KEY);
    window.localStorage.removeItem(PREFS_STORAGE_KEY);
  }
  const summaries = listBundledDiskSkillsSync();
  memoryState = buildStateFromSummaries(summaries, memoryPrefs, undefined, (memoryState?.revision ?? 0) + 1);
  notifyStoreChanged();
}

// ---------- Curation helpers ----------

export const curationIconKeys = ["shapes", "film", "shopping-bag", "megaphone", "landmark", "palette", "users", "wrench"] as const;

const CURATION_ICON_MAP: Record<string, LucideIcon> = {
  film: Film,
  "shopping-bag": ShoppingBag,
  megaphone: Megaphone,
  landmark: Landmark,
  palette: Palette,
  users: Users,
  wrench: Wrench,
  shapes: Shapes,
  drama: Clapperboard,
  ecommerce: ShoppingBag,
  creative: Palette,
  social: Megaphone,
  others: Puzzle,
  general: Briefcase,
};

export function curationIcon(key?: string): LucideIcon {
  return CURATION_ICON_MAP[key || ""] || Shapes;
}

export function effectiveCurationRoot(skill: Skill, data: SkillCuration): string {
  const id = (!skill.isPrivate && data.rootAssignments?.find((item) => item.skillId === skill.skillId)?.rootId) || skill.tag;
  return data.roots?.some((root) => root.id === id && root.enabled !== false) ? id : "__unassigned__";
}

export function matchesCuration(skill: Skill, data: SkillCuration | null, category: string): boolean {
  if (!data?.enabled || !category) return true;
  if (category.startsWith("root:")) {
    return effectiveCurationRoot(skill, data) === category.slice(5);
  }
  const ids = data.assignments.filter((item) => item.skillId === skill.skillId).map((item) => item.categoryId);
  return category === "__uncategorized__" ? ids.length === 0 : ids.includes(category);
}

export function curationQuery(data: SkillCuration | null, value: string): Partial<ListSkillsInput> {
  if (!data?.enabled || !value) return {};
  if (value.startsWith("root:")) return { platformRootId: value.slice(5) };
  return value === "__uncategorized__" ? { platformUncategorized: true } : { platformCategoryId: value };
}

export function getSkillCuration(): Promise<SkillCuration> {
  return Promise.resolve(readStorageState().curation);
}

export function useSkillCuration(active = true) {
  const snapshot = useSqiSkillStore();
  const [error, setError] = useState("");
  useEffect(() => {
    if (active) setError("");
  }, [active]);
  return {
    curation: active ? snapshot.curation : null,
    error,
    retry: () => setError(""),
  };
}

// ---------- Scope & Filter Predicates ----------

function matchesScope(skill: Skill, scope: SkillScope): boolean {
  switch (scope) {
    case "public":
      return true;
    case "mine":
      return skill.isAdded || skill.isOwner;
    case "created":
      return !skill.isBuiltin;
    case "favorites":
      return skill.isLike;
    default:
      return true;
  }
}

export function listSkillsSync(input: ListSkillsInput = {}): SkillList {
  const state = readStorageState();
  const scope: SkillScope = input.scope ?? "public";
  const sort = input.sort ?? "popular";
  const page = Math.max(1, input.page ?? 1);
  const pageSize = Math.max(1, input.pageSize ?? 20);
  const keyword = (input.search ?? "").trim().toLocaleLowerCase("zh-CN");

  const allSkills = Object.values(state.records).map((r) => r.skill);
  const scopedSkills = allSkills.filter((skill) => {
    if (!matchesScope(skill, scope)) return false;
    if (input.sourceFilter === "builtin") return Boolean(skill.isBuiltin);
    if (input.sourceFilter === "custom") return !skill.isBuiltin;
    return true;
  });

  const categories: SkillCategory[] = fallbackSkillCategories.map((cat) => ({
    ...cat,
    count: scopedSkills.filter((s) => s.tag === cat.value).length,
  }));

  const filtered = scopedSkills.filter((skill) => {
    if (input.tag && input.tag !== "all" && skill.tag !== input.tag) {
      return false;
    }
    if (input.platformRootId) {
      if (effectiveCurationRoot(skill, state.curation) !== input.platformRootId) return false;
    }
    if (input.platformCategoryId) {
      const assigned = state.curation.assignments.some(
        (a) => a.skillId === skill.skillId && a.categoryId === input.platformCategoryId,
      );
      if (!assigned) return false;
    }
    if (input.platformUncategorized) {
      const hasSubcategory = state.curation.assignments.some((a) => a.skillId === skill.skillId);
      if (hasSubcategory) return false;
    }
    if (input.libraryUncategorized) {
      if (skill.libraryCategoryId) return false;
    } else if (input.libraryCategoryId && input.libraryCategoryId !== "all") {
      if (skill.libraryCategoryId !== input.libraryCategoryId) return false;
    }
    if (keyword) {
      const catLabel = skillCategoryLabel(skill.tag, fallbackSkillCategories);
      const haystack = `${skill.skillId} ${skill.skillName} ${skill.description} ${skill.instruction || ""} ${skill.extraInfo || ""} ${skill.effectiveUser.name} ${catLabel}`.toLocaleLowerCase("zh-CN");
      if (!haystack.includes(keyword)) return false;
    }
    return true;
  });

  filtered.sort((left, right) => {
    if (sort === "new") {
      return Date.parse(right.createdAt) - Date.parse(left.createdAt) || left.skillName.localeCompare(right.skillName, "zh-CN");
    }
    if (sort === "updated") {
      return Date.parse(right.updatedAt) - Date.parse(left.updatedAt) || left.skillName.localeCompare(right.skillName, "zh-CN");
    }
    if (Boolean(left.isBuiltin) !== Boolean(right.isBuiltin)) {
      return left.isBuiltin ? -1 : 1;
    }
    return left.skillName.localeCompare(right.skillName, "zh-CN");
  });

  const totalCount = filtered.length;
  const offset = (page - 1) * pageSize;
  const paged = filtered.slice(offset, offset + pageSize);
  const nextOffset = offset + paged.length;

  return {
    skills: paged,
    totalCount,
    hasMore: nextOffset < totalCount,
    nextOffset,
    page,
    pageSize,
    categories,
  };
}

export async function listSkills(input: ListSkillsInput = {}): Promise<SkillList> {
  await ensureDiskHydrated();
  return listSkillsSync(input);
}

export function getScopeCountsSync(): Record<SkillScope, number> {
  const state = readStorageState();
  const all = Object.values(state.records).map((r) => r.skill);
  return {
    public: all.filter((s) => matchesScope(s, "public")).length,
    mine: all.filter((s) => matchesScope(s, "mine")).length,
    created: all.filter((s) => matchesScope(s, "created")).length,
    favorites: all.filter((s) => matchesScope(s, "favorites")).length,
  };
}

export function getBuiltinAndCustomCountsSync(): { total: number; builtin: number; custom: number } {
  const state = readStorageState();
  const all = Object.values(state.records).map((r) => r.skill);
  const builtin = all.filter((s) => s.isBuiltin).length;
  return {
    total: all.length,
    builtin,
    custom: all.length - builtin,
  };
}

// ---------- Library Categories ----------

export async function listSkillLibraryCategories(scope: "mine" | "created" = "mine"): Promise<SkillLibraryCategoryList> {
  await ensureDiskHydrated();
  const state = readStorageState();
  const scoped = Object.values(state.records)
    .map((r) => r.skill)
    .filter((skill) => matchesScope(skill, scope));

  const validCategoryIds = new Set(state.libraryCategories.map((c) => c.id));
  const categories: SkillLibraryCategory[] = state.libraryCategories.map((cat) => ({
    id: cat.id,
    name: cat.name,
    scope: cat.scope,
    count: scoped.filter((s) => s.libraryCategoryId === cat.id).length,
  }));

  const uncategorizedCount = scoped.filter(
    (s) => !s.libraryCategoryId || !validCategoryIds.has(s.libraryCategoryId),
  ).length;

  return {
    categories,
    totalCount: scoped.length,
    uncategorizedCount,
  };
}

export async function createSkillLibraryCategory(
  input: SkillLibraryCategoryMutationInput,
): Promise<{ category: SkillLibraryCategory }> {
  const name = input.name.trim();
  if (!name) throw new SkillApiError("请输入分类名称", { status: 400 });
  if (name.length > 64) throw new SkillApiError("分类名称最多 64 个字符", { status: 400 });

  const state = readStorageState();
  if (state.libraryCategories.some((c) => c.name.toLocaleLowerCase("zh-CN") === name.toLocaleLowerCase("zh-CN"))) {
    throw new SkillApiError("同名分类已存在", { status: 409 });
  }

  const id = `libcat_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const scope = input.scope ?? "personal";
  commitPrefsUpdate((prefs) => {
    prefs.libraryCategories.push({ id, name, scope });
  });

  return {
    category: { id, name, scope, count: 0 },
  };
}

export async function deleteSkillLibraryCategory(id: string): Promise<{ deleted: boolean }> {
  commitPrefsUpdate((prefs) => {
    prefs.libraryCategories = prefs.libraryCategories.filter((c) => c.id !== id);
    for (const itemPref of Object.values(prefs.itemPrefs)) {
      if (itemPref.libraryCategoryId === id) {
        itemPref.libraryCategoryId = "";
      }
    }
  });
  return { deleted: true };
}

function requireSkillRecord(id: string, message = "技能不存在"): PersistedSkillRecord {
  const record = readStorageState().records[id];
  if (!record) throw new SkillApiError(message, { status: 404 });
  return record;
}

async function finishSkillSave(prefs: LightweightSkillPrefs, summary: DiskSkillSummary): Promise<{ skill: Skill }> {
  persistLightweightPrefs(prefs);
  return { skill: await upsertRecordFromDiskSummary(summary) };
}

export async function setSkillLibraryCategory(skillId: string, categoryId: string): Promise<{ skill: Skill }> {
  await ensureDiskHydrated();
  requireSkillRecord(skillId);

  const next = commitPrefsUpdate((prefs) => {
    const existing = prefs.itemPrefs[skillId] ?? {};
    prefs.itemPrefs[skillId] = { ...existing, libraryCategoryId: categoryId };
  });
  return { skill: next.records[skillId].skill };
}

// ---------- Skill Read & Package File Operations ----------

export async function getSkill(id: string): Promise<{ skill: Skill }> {
  await ensureDiskHydrated();
  const rec = requireSkillRecord(id, `未找到技能：${id}`);

  let entry = rec.files[SKILL_ENTRY_PATH]?.content ?? rec.skill.instruction ?? "";
  if (!entry) {
    try {
      const read = await skillsFsReadFile(id, SKILL_ENTRY_PATH);
      entry = read.content;
      rec.files[SKILL_ENTRY_PATH] = buildStoredFileRecord(SKILL_ENTRY_PATH, read.content, read.binary, read.sha256);
    } catch {
      // Keep existing instruction
    }
  }
  return {
    skill: {
      ...rec.skill,
      instruction: entry,
    },
  };
}

export async function listSkillFiles(id: string): Promise<{ files: SkillPackageFile[] }> {
  await getSkill(id);
  let diskFiles;
  try {
    diskFiles = await skillsFsListFiles(id);
  } catch (err) {
    throw new SkillApiError(err instanceof Error ? err.message : `读取技能文件列表失败：${id}`, { status: 404 });
  }
  const files: SkillPackageFile[] = diskFiles
    .map((f) => {
      const inferred = inferSkillFileKindAndMime(f.path);
      return {
        path: f.path,
        kind: inferred.kind,
        mimeType: f.mimeType || inferred.mimeType,
        size: f.size,
        sha256: f.sha256,
      };
    })
    .sort((a, b) => {
      if (a.path === SKILL_ENTRY_PATH) return -1;
      if (b.path === SKILL_ENTRY_PATH) return 1;
      return a.path.localeCompare(b.path, "zh-CN");
    });
  return { files };
}

export function skillFileRawURL(id: string, path: string): string {
  const state = readStorageState();
  const rec = state.records[id];
  const normalized = path.replace(/\\/g, "/").replace(/^\/+/, "");
  const file = rec?.files[normalized];
  if (!file) {
    const bundled = cachedWebSkillFiles(id)[normalized];
    if (bundled) {
      return bundled.binary ? `data:${bundled.mimeType};base64,${bundled.content}`
        : `data:${bundled.mimeType};charset=utf-8,${encodeURIComponent(bundled.content)}`;
    }
    return `about:blank#skill=${encodeURIComponent(id)}&path=${encodeURIComponent(normalized)}`;
  }
  if (file.binary) {
    return `data:${file.mimeType};base64,${file.content}`;
  }
  return `data:${file.mimeType};charset=utf-8,${encodeURIComponent(file.content)}`;
}

export async function getSkillFile(id: string, path: string): Promise<{ file: SkillPackageFileContent }> {
  await getSkill(id);
  const normalized = path.replace(/\\/g, "/").replace(/^\/+/, "");
  let loaded;
  try {
    loaded = await skillsFsReadFile(id, normalized);
  } catch (err) {
    throw new SkillApiError(
      err instanceof Error ? err.message : `未找到文件：${normalized}`,
      { status: 404 },
    );
  }

  const stored = buildStoredFileRecord(loaded.path, loaded.content, loaded.binary, loaded.sha256);
  const state = readStorageState();
  if (state.records[id]) {
    state.records[id].files[stored.path] = stored;
  }

  return {
    file: {
      file: {
        path: stored.path,
        kind: stored.kind,
        mimeType: loaded.mimeType || stored.mimeType,
        size: loaded.size,
        sha256: stored.sha256,
      },
      content: loaded.content,
      binary: loaded.binary,
      rawUrl: skillFileRawURL(id, stored.path),
    },
  };
}

export async function exportSkillZip(id: string): Promise<string> {
  await getSkill(id);
  try {
    return await skillsFsExportZip(id);
  } catch (err) {
    throw new SkillApiError(err instanceof Error ? err.message : "导出技能 ZIP 失败", { status: 400 });
  }
}

function bumpPatchVersion(version: string): string {
  const match = /^(\d+)\.(\d+)\.(\d+)(.*)$/.exec(version.trim());
  if (!match) {
    const num = Number.parseInt(version, 10);
    return Number.isFinite(num) ? `${num + 1}.0.0` : "1.0.1";
  }
  return `${match[1]}.${match[2]}.${Number(match[3]) + 1}${match[4] || ""}`;
}

function skillSaveError(error: unknown, message: string) {
  const detail = error instanceof Error ? error.message : String(error);
  return detail === SKILL_VERSION_CONFLICT_REASON
    ? new SkillApiError("技能版本已变更，请刷新后重试", { status: 409, reason: SKILL_VERSION_CONFLICT_REASON })
    : new SkillApiError(message + "：" + detail, { status: 400 });
}

export async function saveSkillFiles(id: string, input: SaveSkillFilesInput): Promise<SaveSkillFilesResult> {
  await ensureDiskHydrated();
  const rec = requireSkillRecord(id, `未找到技能：${id}`);

  if (input.baseVersionId && input.baseVersionId !== rec.skill.versionId) {
    throw new SkillApiError("技能版本已变更，请刷新后重试", {
      status: 409,
      reason: SKILL_VERSION_CONFLICT_REASON,
    });
  }

  const fsOps: SkillFileOp[] = [];
  for (let index = 0; index < input.operations.length; index += 1) {
    const op = input.operations[index];
    if (op.op === "delete") {
      if (op.path === SKILL_ENTRY_PATH) {
        throw new SkillApiError("不能删除入口文件 SKILL.md", {
          status: 400,
          details: { operationIndex: index },
        });
      }
      fsOps.push({ op: "delete", path: op.path });
    } else if (op.op === "rename") {
      if (op.path === SKILL_ENTRY_PATH) {
        throw new SkillApiError("不能重命名入口文件 SKILL.md", {
          status: 400,
          details: { operationIndex: index },
        });
      }
      const err = validateSkillPath(op.to);
      if (err) {
        throw new SkillApiError(err, { status: 400, details: { operationIndex: index } });
      }
      fsOps.push({ op: "rename", path: op.path, to: op.to });
    } else if (op.op === "write") {
      const err = validateSkillPath(op.path);
      if (err) {
        throw new SkillApiError(err, { status: 400, details: { operationIndex: index } });
      }
      const isBin = Boolean(op.binaryBase64);
      const rawContent = isBin ? op.binaryBase64! : op.content;
      if (!isBin && utf8ByteLength(rawContent) > SKILL_TEXT_LIMIT_BYTES) {
        throw new SkillApiError(`${op.path} 超过 512KB 限制`, {
          status: 400,
          details: { operationIndex: index },
        });
      }
      fsOps.push({
        op: "write",
        path: op.path,
        content: isBin ? undefined : op.content,
        binaryBase64: isBin ? op.binaryBase64 : undefined,
      });
    }
  }

  const prevHash = rec.skill.contentHash;
  let savedSummary: DiskSkillSummary;
  try {
    savedSummary = await skillsFsSaveFiles(id, fsOps, input.baseVersionId ? prevHash : undefined);
  } catch (err) {
    throw skillSaveError(err, "保存技能文件失败");
  }

  const savedSkill = await upsertRecordFromDiskSummary(savedSummary);
  const { files } = await listSkillFiles(id);
  const changed = savedSummary.contentHash !== prevHash;
  return { skill: savedSkill, files, changed };
}

export const localSkillWorkbenchApi: SkillWorkbenchApi = {
  getSkill,
  listFiles: listSkillFiles,
  getFile: getSkillFile,
  saveFiles: saveSkillFiles,
  rawURL: skillFileRawURL,
};

// ---------- Local State & Disk CRUD ----------

export async function addSkill(id: string): Promise<{ skill: Skill }> {
  await ensureDiskHydrated();
  requireSkillRecord(id);

  const next = commitPrefsUpdate((prefs) => {
    const existing = prefs.itemPrefs[id] ?? {};
    prefs.itemPrefs[id] = { ...existing, isAdded: true };
  });
  return { skill: next.records[id].skill };
}

export async function removeSkill(id: string): Promise<{ skill: Skill }> {
  await ensureDiskHydrated();
  const rec = requireSkillRecord(id);

  const next = commitPrefsUpdate((prefs) => {
    if (!rec.skill.isOwner) {
      const existing = prefs.itemPrefs[id] ?? {};
      prefs.itemPrefs[id] = { ...existing, isAdded: false };
    }
  });
  return { skill: next.records[id].skill };
}

export async function likeSkill(id: string): Promise<{ skill: Skill }> {
  await ensureDiskHydrated();
  requireSkillRecord(id);

  const next = commitPrefsUpdate((prefs) => {
    const existing = prefs.itemPrefs[id] ?? {};
    prefs.itemPrefs[id] = { ...existing, isLike: true };
  });
  return { skill: next.records[id].skill };
}

export async function unlikeSkill(id: string): Promise<{ skill: Skill }> {
  await ensureDiskHydrated();
  requireSkillRecord(id);

  const next = commitPrefsUpdate((prefs) => {
    const existing = prefs.itemPrefs[id] ?? {};
    prefs.itemPrefs[id] = { ...existing, isLike: false };
  });
  return { skill: next.records[id].skill };
}

function slugifyKebabSkillId(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/\.(zip|md|markdown)$/i, "")
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-{2,}/g, "-");
  return cleaned;
}

function buildEntryMarkdownWithFrontmatter(params: {
  skillId: string;
  name: string;
  description: string;
  tag: string;
  bodyOrMarkdown: string;
  version?: string;
  previous?: string;
}): string {
  const source = splitSkillFrontmatter(params.bodyOrMarkdown).body.trim()
    ? params.bodyOrMarkdown : `# ${params.name.trim()}\n\n${params.description.trim()}\n`;
  return updateSkillFrontmatter(source, {
    name: params.name.trim(), skillId: params.skillId, description: params.description.trim(),
    category: params.tag, version: params.version || "1.0.0",
  }, params.previous || params.bodyOrMarkdown);
}

export async function createSkill(input: SkillMutationInput): Promise<{ skill: Skill }> {
  await ensureDiskHydrated();
  const skillName = input.skillName.trim();
  const description = input.description.trim();
  if (!skillName) throw new SkillApiError("请填写技能名称", { status: 400 });
  if (!description) throw new SkillApiError("请填写技能简介", { status: 400 });

  const state = readStorageState();
  const { frontmatter } = splitSkillFrontmatter(input.instruction || "");
  const fmSkillId = frontmatter?.entries?.find((e) => e.key === "skillId")?.value?.trim() || "";
  let baseId = slugifyKebabSkillId(fmSkillId) || slugifyKebabSkillId(skillName);
  if (!baseId) {
    baseId = `custom-skill-${Date.now().toString(36)}`;
  }
  let skillId = baseId;
  if (state.records[skillId]) {
    skillId = `${baseId}-${Date.now().toString(36).slice(-4)}`;
  }

  const tag = input.tag || "creative";
  const entryMd = buildEntryMarkdownWithFrontmatter({
    skillId,
    name: skillName,
    description,
    tag,
    bodyOrMarkdown: input.instruction || `# ${skillName}\n\n${description}`,
    version: "1.0.0",
  });

  let savedSummary: DiskSkillSummary;
  try {
    savedSummary = await skillsFsSaveFiles(skillId, [{ op: "write", path: SKILL_ENTRY_PATH, content: entryMd }], null);
  } catch (err) {
    throw skillSaveError(err, "创建技能失败");
  }

  const prefs = getPrefs();
  prefs.itemPrefs[skillId] = {
    isAdded: true,
    isPrivate: Boolean(input.isPrivate),
    tagOverride: tag,
    sourceTypeOverride: "markdown",
    markdownUrl: input.markdownUrl || "",
    showcaseMedia: input.showcaseMedia || [],
    extraInfo: input.extraInfo || "",
  };
  return finishSkillSave(prefs, savedSummary);
}

export async function updateSkill(id: string, input: SkillMutationInput): Promise<{ skill: Skill }> {
  await ensureDiskHydrated();
  const rec = requireSkillRecord(id);

  const nextName = input.skillName.trim() || rec.skill.skillName;
  const nextDesc = input.description.trim() || rec.skill.description;
  const nextTag = input.tag || rec.skill.tag;
  const isSingleFile = rec.skill.fileCount <= 1 && rec.skill.sourceType !== "github";

  const currentEntry = (await getSkillFile(id, SKILL_ENTRY_PATH)).file.content;
  const bodySource = isSingleFile && typeof input.instruction === "string" && input.instruction.trim()
    ? input.instruction
    : currentEntry;
  const nextVersion = bumpPatchVersion(rec.skill.version);
  const nextMd = buildEntryMarkdownWithFrontmatter({
    skillId: id,
    name: nextName,
    description: nextDesc,
    tag: nextTag,
    bodyOrMarkdown: bodySource,
    previous: currentEntry,
    version: nextVersion,
  });

  let savedSummary: DiskSkillSummary;
  try {
    savedSummary = await skillsFsSaveFiles(id, [{ op: "write", path: SKILL_ENTRY_PATH, content: nextMd }], rec.skill.contentHash);
  } catch (err) {
    throw skillSaveError(err, "更新技能失败");
  }

  const prefs = getPrefs();
  const prevPref = prefs.itemPrefs[id] ?? {};
  prefs.itemPrefs[id] = {
    ...prevPref,
    isPrivate: Boolean(input.isPrivate),
    tagOverride: nextTag,
    markdownUrl: input.markdownUrl ?? rec.skill.markdownUrl,
    showcaseMedia: input.showcaseMedia ?? rec.skill.showcaseMedia,
    extraInfo: input.extraInfo ?? rec.skill.extraInfo,
  };
  return finishSkillSave(prefs, savedSummary);
}

export async function updateSkillInfo(id: string, input: SkillInfoInput): Promise<{ skill: Skill }> {
  const current = (await getSkill(id)).skill;
  return updateSkill(id, {
    ...input,
    isPrivate: current.isPrivate,
  });
}

export async function restoreBuiltinSkill(id: string): Promise<{ skill: Skill }> {
  await ensureDiskHydrated();
  const rec = requireSkillRecord(id);
  if (!rec.skill.isBuiltin) {
    throw new SkillApiError("仅系统内置技能支持恢复内置默认", { status: 400 });
  }

  let restored: DiskSkillSummary | null;
  try {
    restored = await skillsFsDelete(id);
  } catch (err) {
    throw new SkillApiError(err instanceof Error ? err.message : "恢复内置默认失败", { status: 400 });
  }

  if (!restored) {
    await ensureDiskHydrated(true);
    const refreshed = readStorageState().records[id]?.skill;
    if (!refreshed) throw new SkillApiError("恢复内置技能后未能读取默认版本", { status: 500 });
    return { skill: refreshed };
  }

  const skill = await upsertRecordFromDiskSummary(restored);
  return { skill };
}

export async function deleteSkill(id: string): Promise<{ deleted: boolean }> {
  await ensureDiskHydrated();
  requireSkillRecord(id);

  let restored: DiskSkillSummary | null;
  try {
    restored = await skillsFsDelete(id);
  } catch (err) {
    throw new SkillApiError(err instanceof Error ? err.message : "删除技能失败", { status: 400 });
  }

  const prefs = getPrefs();
  if (restored) {
    await upsertRecordFromDiskSummary(restored);
    return { deleted: true };
  }

  delete prefs.itemPrefs[id];
  persistLightweightPrefs(prefs);

  const current = readStorageState();
  const nextRecords = { ...current.records };
  delete nextRecords[id];
  memoryState = {
    ...current,
    revision: current.revision + 1,
    records: nextRecords,
  };
  notifyStoreChanged();
  return { deleted: true };
}

// ---------- Install from Markdown / ZIP / GitHub ----------

export async function installSkillUpload(input: InstallSkillUploadInput): Promise<{ skill: Skill }> {
  await ensureDiskHydrated();
  const file = input.file;
  if (!file) throw new SkillApiError("请选择要安装的技能文件", { status: 400 });
  if (file.size > 20 * 1024 * 1024) {
    throw new SkillApiError("技能文件不能超过 20MB", { status: 400 });
  }

  const mode = input.sourceType ?? (file.name.toLowerCase().endsWith(".zip") ? "zip" : "markdown");
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);

  if (mode === "zip") {
    let archive: Record<string, Uint8Array>;
    try {
      archive = unzipSync(bytes);
    } catch {
      throw new SkillApiError("ZIP 技能包解压失败，请检查压缩包格式", { status: 400 });
    }
    const entries = Object.entries(archive).filter(([p]) => {
      const norm = p.replace(/\\/g, "/").replace(/^\/+/, "");
      return norm && !norm.endsWith("/") && !norm.startsWith("__MACOSX/") && !norm.startsWith(".git/") && !norm.endsWith(".DS_Store");
    });
    if (!entries.length) {
      throw new SkillApiError("ZIP 技能包为空", { status: 400 });
    }
    for (const [, entryBytes] of entries) {
      if (entryBytes.byteLength > SKILL_ASSET_LIMIT_BYTES) {
        throw new SkillApiError("ZIP 技能包中存在超过 8MB 限制的单文件", { status: 400 });
      }
    }
  } else {
    const text = new TextDecoder().decode(bytes);
    if (!text.trim()) {
      throw new SkillApiError("Markdown 文件内容不能为空", { status: 400 });
    }
  }

  let summary: DiskSkillSummary;
  try {
    summary = await skillsFsImportArchive({
      fileName: file.name,
      bytesBase64: btoa(strFromU8(bytes, true)),
      nameOverride: input.name?.trim() || undefined,
      descriptionOverride: input.description?.trim() || undefined,
      categoryOverride: input.tag || undefined,
    });
  } catch (err) {
    throw new SkillApiError(err instanceof Error ? err.message : "技能包导入失败", { status: 400 });
  }

  const prefs = getPrefs();
  prefs.itemPrefs[summary.skillId] = {
    ...(prefs.itemPrefs[summary.skillId] ?? {}),
    isAdded: true,
    isPrivate: Boolean(input.isPrivate),
    tagOverride: input.tag || normalizeSkillCategory(summary.category),
    sourceTypeOverride: mode,
    extraInfo: mode === "zip"
      ? `从 ZIP 技能包 ${file.name} 导入（共 ${summary.fileCount} 个文件）`
      : `从 Markdown 文件 ${file.name} 导入`,
  };
  return finishSkillSave(prefs, summary);
}

export async function installGitHubSkill(input: InstallGitHubSkillInput): Promise<{ skill: Skill }> {
  await ensureDiskHydrated();
  const tag = input.tag || "creative";
  const now = new Date().toISOString();

  let summary: DiskSkillSummary;
  try {
    summary = await skillsFsInstallGithub({
      url: input.url.trim(),
      gitRef: input.ref?.trim(),
      subdir: input.subdir?.trim(),
      categoryOverride: tag,
    });
  } catch (err) {
    throw new SkillApiError(
      err instanceof Error ? err.message : "从 GitHub 安装技能失败",
      { status: 502 },
    );
  }

  const { sourceUrl, sourceRef, sourceSubdir } = summary;
  const prefs = getPrefs();
  prefs.itemPrefs[summary.skillId] = {
    ...(prefs.itemPrefs[summary.skillId] ?? {}),
    isAdded: true,
    isPrivate: Boolean(input.isPrivate),
    tagOverride: tag,
    sourceTypeOverride: "github",
    lastCheckedAt: now,
    lastSyncedAt: now,
    syncStatus: "synced",
    syncError: undefined,
    extraInfo: `GitHub 仓库：${sourceUrl} (${sourceRef}${sourceSubdir ? ` · ${sourceSubdir}` : ""})`,
  };
  return finishSkillSave(prefs, summary);
}

export async function syncSkill(id: string): Promise<{ skill: Skill }> {
  await ensureDiskHydrated();
  const state = readStorageState();
  if (!state.records[id]) {
    throw new SkillApiError("技能不存在", { status: 404 });
  }

  const now = new Date().toISOString();
  let summary: DiskSkillSummary;
  try {
    summary = await skillsFsSyncGithub(id);
  } catch (err) {
    const message = err instanceof Error ? err.message : "GitHub 技能同步失败";
    commitPrefsUpdate((prefs) => {
      const existing = prefs.itemPrefs[id] ?? {};
      prefs.itemPrefs[id] = {
        ...existing,
        lastCheckedAt: now,
        syncStatus: "failed",
        syncError: message,
      };
    });
    throw new SkillApiError(message, { status: 400 });
  }

  const prefs = getPrefs();
  prefs.itemPrefs[id] = {
    ...(prefs.itemPrefs[id] ?? {}),
    lastCheckedAt: now,
    ...(summary.sourceCommit !== state.records[id].skill.sourceCommit ? { lastSyncedAt: now } : {}),
    syncStatus: "synced",
    syncError: undefined,
  };
  return finishSkillSave(prefs, summary);
}

// ---------- Scenario Recommendations ----------

export async function listSkillRecommendations(_signal?: AbortSignal): Promise<SkillRecommendationList> {
  await ensureDiskHydrated();
  const state = readStorageState();
  const industries: SkillRecommendationIndustry[] = DISK_SKILL_SCENARIOS.map((ind) => {
    const items = ind.skills.flatMap((entry) => {
      const rec = state.records[entry.skillId];
      if (!rec) return [];
      return [
        {
          skillId: rec.skill.skillId,
          skillName: rec.skill.skillName,
          description: rec.skill.description,
          tag: rec.skill.tag,
          reason: entry.reason,
          isAdded: rec.skill.isAdded || rec.skill.isOwner,
        },
      ];
    });
    return {
      industryId: ind.industryId,
      name: ind.name,
      description: ind.description,
      icon: ind.icon,
      skills: items,
      installedCount: items.filter((i) => i.isAdded).length,
    };
  });

  const installedTotal = Object.values(state.records).filter(
    (r) => r.skill.isAdded || r.skill.isOwner,
  ).length;

  return { industries, installedTotal };
}

export async function installSkillRecommendations(
  industryId: string,
  skillIds: string[] = [],
): Promise<SkillRecommendationInstallResult> {
  await ensureDiskHydrated();
  const ind = DISK_SKILL_SCENARIOS.find((i) => i.industryId === industryId);
  if (!ind) throw new SkillApiError("未找到对应推荐分组", { status: 404 });

  const targetIds = skillIds.length ? skillIds : ind.skills.map((s) => s.skillId);
  const installed: string[] = [];
  const skipped: string[] = [];
  const state = readStorageState();

  commitPrefsUpdate((prefs) => {
    for (const sid of targetIds) {
      const rec = state.records[sid];
      if (!rec) continue;
      if (rec.skill.isAdded || rec.skill.isOwner) {
        skipped.push(sid);
      } else {
        prefs.itemPrefs[sid] = { ...(prefs.itemPrefs[sid] ?? {}), isAdded: true };
        installed.push(sid);
      }
    }
  });

  return { industryId, installed, skipped };
}

// ---------- AI Skill Drafting ----------

export type SkillDraft = {
  skillId?: string;
  skillName: string;
  description: string;
  instruction: string;
  tag?: string;
};

function stripJsonToolSchemas(markdown: string): string {
  return markdown
    .replace(/```json[\s\S]*?(?:"inputSchema"|"parameters"\s*:\s*\{|"type"\s*:\s*"function"|"tools"\s*:\s*\[)[\s\S]*?```/gi, "")
    .replace(/\{[\s\S]*?(?:"inputSchema"|"parameters"\s*:\s*\{\s*"type"\s*:\s*"object")[\s\S]*?\}/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function ensureChineseSkillName(candidate: string, idea: string): string {
  const cleaned = candidate.trim().slice(0, 80);
  if (/[\u4e00-\u9fff]/.test(cleaned)) {
    return cleaned;
  }
  const clause = idea
    .split(/[，。！？；—\n]/)[0]
    ?.replace(/^(我要一个|帮我写一个|创建一个|设计一个|关于)/, "")
    .trim()
    .slice(0, 24);
  if (clause && /[\u4e00-\u9fff]/.test(clause)) {
    return clause;
  }
  return cleaned ? `创作工作流：${cleaned}`.slice(0, 80) : "定制创作工作流技能";
}

function ensureKebabSkillId(candidate: string, fallbackSeed: string): string {
  const slug = slugifyKebabSkillId(candidate) || slugifyKebabSkillId(fallbackSeed);
  if (slug && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
    return slug.slice(0, 64).replace(/-+$/g, "");
  }
  const hash = skillRevisionKey(fallbackSeed).slice(0, 8);
  return `custom-skill-${hash}`;
}

function parseSkillDraft(text: string): SkillDraft {
  try {
    const raw = JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/gi, "")) as Partial<SkillDraft>;
    const { skillId, skillName, description, instruction, tag } = raw;
    if (typeof skillName !== "string" || !skillName.trim() || typeof description !== "string" || !description.trim() ||
        typeof instruction !== "string" || !instruction.trim() || typeof skillId !== "string" || !skillId.trim()) {
      throw new Error("Incomplete result");
    }
    return { skillId, skillName, description, instruction, tag: typeof tag === "string" ? tag : undefined };
  } catch {
    throw new SkillApiError("模型没有返回可用的技能草稿，原稿已保留。", { status: 502 });
  }
}

function inferTagFromIdea(idea: string): "drama" | "ecommerce" | "creative" | "social" | "others" {
  if (/短剧|剧本|分镜|角色|台词|故事|导演|漫剧|场次/.test(idea)) return "drama";
  if (/电商|商品|详情页|带货|试穿|SKU|转化|淘宝|主图/.test(idea)) return "ecommerce";
  if (/小红书|抖音|种草|社媒|IP|公众号|爆款|选题/.test(idea)) return "social";
  if (/生图|提示词|色彩|海报|光影|摄影|视觉|风格/.test(idea)) return "creative";
  return "others";
}

export async function generateSkillDraft(idea: string, modelId?: string): Promise<SkillDraft> {
  const clean = idea.trim();
  if (!clean) {
    throw new SkillApiError("请先描述你想沉淀的技能想法", { status: 400 });
  }

  const catalog = buildChatModelCatalog(getChannelCatalogProviders());
  const usableModel = catalog.find((m) => m.usable && m.id === modelId);
  if (!usableModel) {
    throw new SkillApiError(
      "请选择已配置且可用的对话模型。",
      { status: 400, reason: "missing_chat_model" },
    );
  }

  const suggestedTag = inferTagFromIdea(clean);
  const systemPrompt = [
    "你是一名专业的 AI 创作技能（SKILL.md）架构师。请将用户的创作想法沉淀为一份高水准、可直接落盘供 Agent 执行的纯 Markdown 技能规范。",
    "硬性红线：",
    "1. skillName（技能名称）必须使用简洁准确的中文名称（严禁纯英文名称）。",
    "2. skillId 必须使用全小写英文连字符格式（kebab-case，例如 short-drama-storyboard）。",
    "3. instruction 正文必须是纯自然语言 Markdown 工作流（包含适用场景、输入契约、标准执行步骤、质量门禁与输出格式模板），严禁包含任何 JSON Tool Schema（禁止出现 inputSchema、parameters JSON 定义或 function schema）。",
    '4. 请严格只输出一个合法 JSON 对象：{"skillId":"kebab-case-id","skillName":"中文技能名","description":"中文一句话简介","tag":"drama|ecommerce|creative|social|others","instruction":"# 技能标题\\n\\n## 适用场景..."}',
  ].join("\n");

  let responseText: string;
  try {
    const completion = await submitCustomChatCompletion(usableModel.id, {
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: `请为以下需求起草技能包：\n${clean}` },
      ],
    });
    responseText = completion.text;
  } catch (err) {
    throw new SkillApiError(
      err instanceof Error ? `调用对话模型生成技能草稿失败：${err.message}` : "调用对话模型生成技能草稿失败",
      { status: 502 },
    );
  }

  const parsed = parseSkillDraft(responseText);
  const skillName = ensureChineseSkillName(parsed.skillName || "", clean);
  const skillId = ensureKebabSkillId(parsed.skillId || "", `${suggestedTag}-${clean}`);
  const tag = normalizeSkillCategory(parsed.tag || suggestedTag);
  const description = parsed.description.trim().slice(0, 500);
  const sanitizedBody = stripJsonToolSchemas(parsed.instruction);
  if (!sanitizedBody) throw new SkillApiError("模型返回的技能正文为空，原稿已保留。", { status: 502 });
  const instruction = buildEntryMarkdownWithFrontmatter({
    skillId,
    name: skillName,
    description,
    tag,
    bodyOrMarkdown: sanitizedBody,
    version: "1.0.0",
  });

  return {
    skillId,
    skillName,
    description,
    instruction,
    tag,
  };
}
