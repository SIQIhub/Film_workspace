import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  ArrowLeft,
  BookOpen,
  ChevronRight,
  ChevronsDownUp,
  Code2,
  Columns2,
  Command,
  ExternalLink,
  Eye,
  File,
  FileArchive,
  FileAudio,
  FileBraces,
  FileCode2,
  FileImage,
  FilePlus,
  FileText,
  FileVideo,
  FileWarning,
  Folder,
  FolderOpen,
  FolderPlus,
  Info,
  LoaderCircle,
  Lock,
  PanelLeft,
  PencilLine,
  Plus,
  RefreshCw,
  Save,
  Search,
  Trash2,
  Undo2,
  Upload,
  X,
} from "lucide-react";
import { UiButton, UiIconButton, UiSegmented } from "@/components/ui";
import {
  SKILL_ASSET_LIMIT_BYTES,
  SKILL_ENTRY_PATH,
  SKILL_MAX_FILES,
  SKILL_TEXT_LIMIT_BYTES,
  baseName,
  buildFileTree,
  buildSaveOperations,
  collectFolders,
  fileExtension,
  flattenTree,
  formatSkillBytes,
  fuzzyScore,
  inferSkillFileKindAndMime,
  isDescendantPath,
  isEntryDirty,
  isImagePath,
  isMarkdownPath,
  isTextEditablePath,
  joinPath,
  languageLabel,
  parentPath,
  pathConflict,
  utf8ByteLength,
  validateSkillPath,
  type SkillFileOperation,
  type WorkbenchEntry,
} from "../domain/skillWorkbenchModel";
import {
  addSkill,
  localSkillWorkbenchApi,
  syncSkill,
} from "../domain/sqiSkillStore";
import {
  SKILL_VERSION_CONFLICT_REASON,
  SkillApiError,
  type Skill,
  type SkillInfoInput,
  type SkillPackageFile,
  type SkillWorkbenchApi,
} from "../domain/types";
import { SkillMarkdown } from "./SkillDetailModal";
import { SkillEditorDrawer } from "./SkillEditorDrawer";
import "./skills.css";

type Tab = { path: string; preview: boolean };
type MarkdownMode = "edit" | "split" | "preview";
type FileState = { status: "loading" } | { status: "binary" } | { status: "error"; message: string };
export type ExplorerInput =
  | { mode: "new-file" | "new-folder"; parent: string }
  | { mode: "rename"; path: string; type: "file" | "folder" };

const MIN_EXPLORER = 180;
const MAX_EXPLORER = 520;
const DEFAULT_EXPLORER = 264;
const ROW_INDENT = 12;
const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
const modKey = isMac ? "⌘" : "Ctrl";

function layoutKey() {
  return "siqi:skill-workbench:local:layout";
}

function expandedKey(skillId: string) {
  return `siqi:skill-workbench:local:expanded:${skillId}`;
}

function readLayout(): { width: number; markdownMode: MarkdownMode } {
  if (typeof window === "undefined" || !window.localStorage) {
    return { width: DEFAULT_EXPLORER, markdownMode: "split" };
  }
  try {
    const raw = JSON.parse(window.localStorage.getItem(layoutKey()) || "{}") as {
      width?: number;
      markdownMode?: MarkdownMode;
    };
    const width =
      typeof raw.width === "number"
        ? Math.min(MAX_EXPLORER, Math.max(MIN_EXPLORER, raw.width))
        : DEFAULT_EXPLORER;
    const markdownMode =
      raw.markdownMode === "edit" || raw.markdownMode === "preview" || raw.markdownMode === "split"
        ? raw.markdownMode
        : "split";
    return { width, markdownMode };
  } catch {
    return { width: DEFAULT_EXPLORER, markdownMode: "split" };
  }
}

function writeLayout(value: { width: number; markdownMode: MarkdownMode }) {
  if (typeof window === "undefined" || !window.localStorage) return;
  try {
    window.localStorage.setItem(layoutKey(), JSON.stringify(value));
  } catch {
    // Ignore storage error
  }
}

function readExpanded(skillId: string): Set<string> | null {
  if (typeof window === "undefined" || !window.localStorage) return null;
  try {
    const raw = window.localStorage.getItem(expandedKey(skillId));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? new Set(parsed.filter((item): item is string => typeof item === "string"))
      : null;
  } catch {
    return null;
  }
}

function sourceLabel(source: string) {
  if (source === "github") return "GitHub";
  if (source === "zip") return "技能包";
  if (source === "builtin") return "内置技能";
  return "Markdown";
}

export function fileIconFor(path: string, className = "size-4"): ReactNode {
  if (path === SKILL_ENTRY_PATH) {
    return <BookOpen aria-hidden="true" className={`${className} text-accent`} />;
  }
  const extension = fileExtension(path);
  if (["md", "mdx", "markdown", "txt", "csv"].includes(extension)) {
    return <FileText aria-hidden="true" className={`${className} text-sky-400`} />;
  }
  if (["json", "yaml", "yml", "toml"].includes(extension)) {
    return <FileBraces aria-hidden="true" className={`${className} text-amber-400`} />;
  }
  if (["py", "js", "jsx", "ts", "tsx", "go", "sh", "html", "css"].includes(extension)) {
    return <FileCode2 aria-hidden="true" className={`${className} text-emerald-400`} />;
  }
  if (["png", "jpg", "jpeg", "gif", "webp", "svg"].includes(extension)) {
    return <FileImage aria-hidden="true" className={`${className} text-pink-400`} />;
  }
  if (["mp4", "webm", "mov"].includes(extension)) {
    return <FileVideo aria-hidden="true" className={`${className} text-violet-400`} />;
  }
  if (["mp3", "wav", "m4a", "ogg"].includes(extension)) {
    return <FileAudio aria-hidden="true" className={`${className} text-orange-400`} />;
  }
  if (["zip", "gz", "tar"].includes(extension)) {
    return <FileArchive aria-hidden="true" className={className} />;
  }
  return <File aria-hidden="true" className={className} />;
}

export interface SkillWorkbenchModalProps {
  open: boolean;
  skillId: string;
  api?: SkillWorkbenchApi;
  admin?: { saveInfo: (skillId: string, input: SkillInfoInput) => Promise<{ skill: Skill }> };
  onClose: () => void;
  onSaved?: (skill: Skill) => void;
}

export function SkillWorkbenchModal({
  open,
  skillId,
  api = localSkillWorkbenchApi,
  admin,
  onClose,
  onSaved,
}: SkillWorkbenchModalProps) {
  if (!open || !skillId || typeof document === "undefined") return null;

  return createPortal(
    <div
      data-ui-modal="true"
      className="ui-modal-layer nokey nodrag nopan fixed inset-0 flex items-center justify-center p-3"
      style={{ zIndex: 14400 }}
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="ui-scrim" data-visible="true" onClick={onClose} />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="技能 IDE 工作台"
        data-visible="true"
        className="ui-panel relative z-10 flex h-[90vh] w-[92vw] max-w-[1600px] flex-col overflow-hidden rounded-[var(--r-xl,16px)] border border-[var(--line)] bg-[var(--panel-bg)] shadow-2xl"
      >
        <SkillWorkbench
          skillId={skillId}
          api={api}
          admin={admin}
          onBack={onClose}
          onSaved={onSaved}
        />
      </div>
    </div>,
    document.body,
  );
}

export function SkillWorkbench({
  skillId,
  api = localSkillWorkbenchApi,
  admin,
  onBack,
  onSaved,
}: {
  skillId: string;
  api?: SkillWorkbenchApi;
  admin?: { saveInfo: (skillId: string, input: SkillInfoInput) => Promise<{ skill: Skill }> };
  onBack: () => void;
  onSaved?: (skill: Skill) => void;
}) {
  const generationRef = useRef(0);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);

  const [skill, setSkill] = useState<Skill | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [reloadKey, setReloadKey] = useState(0);

  const [baseVersionId, setBaseVersionId] = useState("");
  const [baseFiles, setBaseFiles] = useState<Map<string, SkillPackageFile>>(() => new Map());
  const [baseContents, setBaseContents] = useState<Map<string, string>>(() => new Map());
  const [fileStates, setFileStates] = useState<Map<string, FileState>>(() => new Map());

  const [entries, setEntries] = useState<WorkbenchEntry[]>([]);
  const [buffers, setBuffers] = useState<Map<string, string>>(() => new Map());
  const [binaryBuffers, setBinaryBuffers] = useState<Map<string, string>>(() => new Map());
  const [explicitFolders, setExplicitFolders] = useState<Set<string>>(() => new Set());

  const [tabs, setTabs] = useState<Tab[]>([]);
  const [activePath, setActivePath] = useState("");
  const [focusedPath, setFocusedPath] = useState("");
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [filter, setFilter] = useState("");
  const [explorerInput, setExplorerInput] = useState<ExplorerInput | null>(null);
  const [layout, setLayout] = useState(readLayout);
  const [explorerOpen, setExplorerOpen] = useState(true);
  const [cursor, setCursor] = useState({ line: 1, column: 1 });
  const [saving, setSaving] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [adding, setAdding] = useState(false);
  const [quickOpen, setQuickOpen] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const [bannerNotice, setBannerNotice] = useState<{ tone: "info" | "success" | "danger"; text: string } | null>(null);
  const [confirmDialog, setConfirmDialog] = useState<{
    title: string;
    content: string;
    okText: string;
    onConfirm: () => void;
  } | null>(null);

  const readOnly = Boolean(
    !skill ||
      skill.sourceType === "github" ||
      (!admin && !skill.isOwner && skill.sourceType !== "builtin"),
  );
  const canEditInfo = Boolean(skill && (admin || skill.isOwner));

  useEffect(() => {
    if (!skillId) return;
    const generation = ++generationRef.current;
    setLoading(true);
    setLoadError("");
    Promise.all([api.getSkill(skillId), api.listFiles(skillId)])
      .then(([detail, list]) => {
        if (generation !== generationRef.current) return;
        const files = new Map(list.files.map((file) => [file.path, file]));
        setSkill(detail.skill);
        setBaseVersionId(detail.skill.versionId);
        setBaseFiles(files);
        setBaseContents(new Map());
        setFileStates(new Map());
        setEntries(list.files.map((file) => ({ path: file.path, origin: file.path })));
        setBuffers(new Map());
        setBinaryBuffers(new Map());
        setExplicitFolders(new Set());
        const stored = readExpanded(skillId);
        if (stored) {
          setExpanded(stored);
        } else {
          const allDirs = collectFolders(list.files.map((f) => f.path));
          setExpanded(allDirs);
        }
        setTabs((current) => {
          const kept = current.filter((tab) => files.has(tab.path));
          if (kept.length) return kept;
          const entry = files.has(SKILL_ENTRY_PATH) ? SKILL_ENTRY_PATH : list.files[0]?.path;
          return entry ? [{ path: entry, preview: false }] : [];
        });
        setActivePath((current) =>
          files.has(current)
            ? current
            : files.has(SKILL_ENTRY_PATH)
              ? SKILL_ENTRY_PATH
              : list.files[0]?.path || "",
        );
        setFocusedPath((current) => current || SKILL_ENTRY_PATH);
      })
      .catch((error) => {
        if (generation === generationRef.current) {
          setLoadError(error instanceof Error ? error.message : "技能文件加载失败");
        }
      })
      .finally(() => {
        if (generation === generationRef.current) setLoading(false);
      });
  }, [api, skillId, reloadKey]);

  useEffect(() => {
    if (!skillId || loading || typeof window === "undefined" || !window.localStorage) return;
    try {
      window.localStorage.setItem(expandedKey(skillId), JSON.stringify([...expanded]));
    } catch {
      // Ignore
    }
  }, [expanded, loading, skillId]);

  useEffect(() => writeLayout(layout), [layout]);

  const entryByPath = useMemo(() => new Map(entries.map((entry) => [entry.path, entry])), [entries]);
  const filePaths = useMemo(() => new Set(entries.map((entry) => entry.path)), [entries]);
  const folders = useMemo(() => collectFolders(filePaths, explicitFolders), [explicitFolders, filePaths]);
  const tree = useMemo(() => buildFileTree(filePaths, explicitFolders), [explicitFolders, filePaths]);
  const rows = useMemo(() => flattenTree(tree, expanded, filter), [expanded, filter, tree]);
  const dirtyPaths = useMemo(
    () =>
      new Set(
        entries
          .filter((entry) => isEntryDirty(entry, buffers, baseContents, binaryBuffers))
          .map((entry) => entry.path),
      ),
    [baseContents, binaryBuffers, buffers, entries],
  );
  const deletedCount = useMemo(() => {
    const kept = new Set(entries.flatMap((entry) => (entry.origin ? [entry.origin] : [])));
    return [...baseFiles.keys()].filter((path) => !kept.has(path)).length;
  }, [baseFiles, entries]);
  const pendingCount = dirtyPaths.size + deletedCount;
  const sortedPaths = useMemo(() => [...filePaths].sort(), [filePaths]);

  const textFor = useCallback(
    (path: string): string | undefined => {
      const buffer = buffers.get(path);
      if (buffer !== undefined) return buffer;
      const entry = entryByPath.get(path);
      if (!entry) return undefined;
      if (!entry.origin) return binaryBuffers.has(path) ? undefined : "";
      return baseContents.get(entry.origin);
    },
    [baseContents, binaryBuffers, buffers, entryByPath],
  );

  const activeEntry = entryByPath.get(activePath);
  const activeOrigin = activeEntry?.origin ?? null;
  const activeState = activeOrigin
    ? fileStates.get(activeOrigin)
    : binaryBuffers.has(activePath)
      ? ({ status: "binary" } as const)
      : undefined;
  const activeText = activePath ? textFor(activePath) : undefined;
  const activeIsText = Boolean(activeEntry && activeText !== undefined && !activeState);
  const activeMeta = activeOrigin ? baseFiles.get(activeOrigin) : undefined;
  const activeSize =
    activeIsText && activeText !== undefined ? utf8ByteLength(activeText) : (activeMeta?.size ?? 0);
  const activeIsMarkdown = activeIsText && isMarkdownPath(activePath);
  const markdownMode: MarkdownMode = activeIsMarkdown ? layout.markdownMode : "edit";

  const ensureContent = useCallback(
    (path: string) => {
      const entry = entryByPath.get(path);
      if (!entry?.origin || !skill) return;
      const origin = entry.origin;
      if (baseContents.has(origin) || fileStates.has(origin)) return;
      const meta = baseFiles.get(origin);
      if (meta && (meta.kind === "image" || meta.kind === "video" || meta.kind === "audio")) {
        setFileStates((current) => new Map(current).set(origin, { status: "binary" }));
        return;
      }
      if (meta && meta.size > SKILL_TEXT_LIMIT_BYTES) {
        setFileStates((current) =>
          new Map(current).set(origin, {
            status: "error",
            message: "文件超过 512KB，无法在线编辑，请下载后查看。",
          }),
        );
        return;
      }
      const generation = generationRef.current;
      setFileStates((current) => new Map(current).set(origin, { status: "loading" }));
      api
        .getFile(skill.skillId, origin)
        .then((result) => {
          if (generation !== generationRef.current) return;
          if (result.file.binary) {
            setFileStates((current) => new Map(current).set(origin, { status: "binary" }));
            return;
          }
          setBaseContents((current) => new Map(current).set(origin, result.file.content));
          setFileStates((current) => {
            const next = new Map(current);
            next.delete(origin);
            return next;
          });
        })
        .catch((error) => {
          if (generation !== generationRef.current) return;
          setFileStates((current) =>
            new Map(current).set(origin, {
              status: "error",
              message: error instanceof Error ? error.message : "文件读取失败",
            }),
          );
        });
    },
    [api, baseContents, baseFiles, entryByPath, fileStates, skill],
  );

  useEffect(() => {
    if (activePath) ensureContent(activePath);
  }, [activePath, ensureContent]);

  const revealPath = useCallback((path: string) => {
    setExpanded((current) => {
      let changed = false;
      const next = new Set(current);
      for (let dir = parentPath(path); dir; dir = parentPath(dir)) {
        if (!next.has(dir)) {
          next.add(dir);
          changed = true;
        }
      }
      return changed ? next : current;
    });
  }, []);

  const openFile = useCallback(
    (path: string, options: { preview?: boolean } = {}) => {
      setTabs((current) => {
        const existing = current.find((tab) => tab.path === path);
        if (existing) {
          return options.preview || !existing.preview
            ? current
            : current.map((tab) => (tab.path === path ? { ...tab, preview: false } : tab));
        }
        if (options.preview) {
          const previewIndex = current.findIndex((tab) => tab.preview);
          if (previewIndex >= 0) {
            return current.map((tab, index) => (index === previewIndex ? { path, preview: true } : tab));
          }
          return [...current, { path, preview: true }];
        }
        return [...current, { path, preview: false }];
      });
      setActivePath(path);
      setFocusedPath(path);
      revealPath(path);
    },
    [revealPath],
  );

  const closeTab = useCallback((path: string) => {
    setTabs((current) => {
      const index = current.findIndex((tab) => tab.path === path);
      if (index < 0) return current;
      const next = current.filter((tab) => tab.path !== path);
      setActivePath((active) => (active === path ? next[Math.min(index, next.length - 1)]?.path || "" : active));
      return next;
    });
  }, []);

  const toggleFolder = useCallback((path: string, force?: boolean) => {
    setExpanded((current) => {
      const next = new Set(current);
      const open = force ?? !next.has(path);
      if (open) next.add(path);
      else next.delete(path);
      return next;
    });
  }, []);

  const handleTextChange = useCallback((path: string, value: string) => {
    setBuffers((current) => new Map(current).set(path, value));
    setTabs((current) =>
      current.some((tab) => tab.path === path && tab.preview)
        ? current.map((tab) => (tab.path === path ? { ...tab, preview: false } : tab))
        : current,
    );
  }, []);

  const renamePrefix = (from: string, to: string, folder: boolean) => {
    const map = (path: string) =>
      folder ? (isDescendantPath(path, from) ? to + path.slice(from.length) : path) : path === from ? to : path;
    setEntries((current) => current.map((entry) => ({ ...entry, path: map(entry.path) })));
    setBuffers((current) => new Map([...current].map(([path, value]) => [map(path), value])));
    setBinaryBuffers((current) => new Map([...current].map(([path, value]) => [map(path), value])));
    setTabs((current) => current.map((tab) => ({ ...tab, path: map(tab.path) })));
    setActivePath((current) => map(current));
    setFocusedPath(to);
    if (folder) {
      setExplicitFolders((current) =>
        new Set([...current].map((path) => (path === from || isDescendantPath(path, from) ? to + path.slice(from.length) : path))),
      );
      setExpanded((current) =>
        new Set([...current].map((path) => (path === from || isDescendantPath(path, from) ? to + path.slice(from.length) : path))),
      );
    }
    revealPath(to);
  };

  const submitExplorerInput = (raw: string): string | null => {
    const input = explorerInput;
    if (!input) return null;
    if (input.mode === "rename") {
      const target = joinPath(parentPath(input.path), raw);
      const invalid = validateSkillPath(target);
      if (invalid) return invalid;
      if (target === SKILL_ENTRY_PATH) return "SKILL.md 是技能入口，不能被替换";
      const ignore = (path: string) => (input.type === "file" ? path === input.path : isDescendantPath(path, input.path));
      const conflict = pathConflict(
        target,
        filePaths,
        input.type === "folder"
          ? new Set([...folders].filter((path) => path !== input.path && !isDescendantPath(path, input.path)))
          : folders,
        ignore,
      );
      if (conflict) return conflict;
      if (input.type === "folder" && isDescendantPath(target, input.path)) return "不能移动到自身内部";
      if (input.type === "file" && isTextEditablePath(input.path) && !isTextEditablePath(target) && dirtyPaths.has(input.path)) {
        return "有未保存修改的文本文件不能改为二进制扩展名";
      }
      renamePrefix(input.path, target, input.type === "folder");
      setExplorerInput(null);
      return null;
    }

    const target = joinPath(input.parent, raw);
    const invalid = validateSkillPath(target);
    if (invalid) return invalid;
    const conflict = pathConflict(target, filePaths, folders);
    if (conflict) return conflict;

    if (input.mode === "new-folder") {
      setExplicitFolders((current) => new Set(current).add(target));
      revealPath(joinPath(target, "_"));
      setFocusedPath(target);
      setExplorerInput(null);
      return null;
    }

    if (!isTextEditablePath(target)) return "这里只能新建文本文件；图片等二进制资源请通过上传按钮添加";
    if (filePaths.size >= SKILL_MAX_FILES) return `技能包最多 ${SKILL_MAX_FILES} 个文件`;

    setEntries((current) => [...current, { path: target, origin: null }]);
    setBuffers((current) => new Map(current).set(target, ""));
    setExplorerInput(null);
    openFile(target);
    requestAnimationFrame(() => textareaRef.current?.focus());
    return null;
  };

  const handleUploadFiles = async (event: ChangeEvent<HTMLInputElement>) => {
    const fileList = event.target.files;
    if (!fileList?.length || readOnly) return;
    const focusedRow = rows.find((r) => r.path === focusedPath);
    const parentDir = focusedRow ? (focusedRow.type === "folder" ? focusedRow.path : focusedRow.parent) : "";

    for (const file of Array.from(fileList)) {
      if (file.size > SKILL_ASSET_LIMIT_BYTES) {
        setBannerNotice({ tone: "danger", text: `文件 ${file.name} 超过 8MB 限制` });
        continue;
      }
      const target = joinPath(parentDir, file.name);
      const invalid = validateSkillPath(target);
      if (invalid) {
        setBannerNotice({ tone: "danger", text: `${file.name}：${invalid}` });
        continue;
      }
      const kindMeta = inferSkillFileKindAndMime(target);
      if (kindMeta.binary) {
        const buf = new Uint8Array(await file.arrayBuffer());
        let bin = "";
        for (let i = 0; i < buf.length; i += 0x8000) {
          bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
        }
        const b64 = btoa(bin);
        setEntries((curr) => (curr.some((e) => e.path === target) ? curr : [...curr, { path: target, origin: null }]));
        setBinaryBuffers((curr) => new Map(curr).set(target, b64));
      } else {
        const text = await file.text();
        setEntries((curr) => (curr.some((e) => e.path === target) ? curr : [...curr, { path: target, origin: null }]));
        setBuffers((curr) => new Map(curr).set(target, text));
      }
      openFile(target);
    }
    event.target.value = "";
  };

  const deleteRow = (row: { path: string; type: "file" | "folder" }) => {
    if (readOnly || row.path === SKILL_ENTRY_PATH) return;
    const affected =
      row.type === "file"
        ? [row.path]
        : entries.filter((entry) => isDescendantPath(entry.path, row.path)).map((entry) => entry.path);
    setConfirmDialog({
      title: row.type === "file" ? `删除“${baseName(row.path)}”？` : `删除文件夹“${baseName(row.path)}”？`,
      content:
        row.type === "file"
          ? "保存后才会从技能包中移除；保存前可通过“放弃修改”恢复。"
          : `将移除其中 ${affected.length} 个文件。保存后生效，保存前可通过“放弃修改”恢复。`,
      okText: "删除",
      onConfirm: () => {
        const removed = new Set(affected);
        setEntries((current) => current.filter((entry) => !removed.has(entry.path)));
        setBuffers((current) => new Map([...current].filter(([path]) => !removed.has(path))));
        setBinaryBuffers((current) => new Map([...current].filter(([path]) => !removed.has(path))));
        setTabs((current) => current.filter((tab) => !removed.has(tab.path)));
        setActivePath((current) => (removed.has(current) ? "" : current));
        if (row.type === "folder") {
          setExplicitFolders((current) =>
            new Set([...current].filter((path) => path !== row.path && !isDescendantPath(path, row.path))),
          );
        }
        setFocusedPath(parentPath(row.path) || SKILL_ENTRY_PATH);
        setConfirmDialog(null);
      },
    });
  };

  const revertFile = (path: string) => {
    const entry = entryByPath.get(path);
    if (!entry) return;
    setBuffers((current) => {
      const next = new Map(current);
      if (entry.origin) next.delete(path);
      else next.set(path, "");
      return next;
    });
  };

  const resetToBaseline = () => {
    setEntries([...baseFiles.keys()].map((path) => ({ path, origin: path })));
    setBuffers(new Map());
    setBinaryBuffers(new Map());
    setExplicitFolders(new Set());
    setTabs((current) => current.filter((tab) => baseFiles.has(tab.path)));
    setActivePath((current) =>
      baseFiles.has(current) ? current : baseFiles.has(SKILL_ENTRY_PATH) ? SKILL_ENTRY_PATH : "",
    );
    setConfirmDialog(null);
  };

  const discardAll = () => {
    if (!pendingCount) return;
    setConfirmDialog({
      title: "放弃全部未保存的修改？",
      content: `${pendingCount} 处修改（含新建、改名和删除）将恢复到当前版本。`,
      okText: "放弃修改",
      onConfirm: resetToBaseline,
    });
  };

  const save = async () => {
    if (!skill || readOnly || saving) return;
    if (!pendingCount) {
      setBannerNotice({ tone: "info", text: "没有需要保存的修改" });
      return;
    }
    for (const entry of entries) {
      const text = buffers.get(entry.path);
      if (text !== undefined && utf8ByteLength(text) > SKILL_TEXT_LIMIT_BYTES) {
        setBannerNotice({ tone: "danger", text: `${entry.path} 超过 512KB，无法保存` });
        return;
      }
    }
    const operations: SkillFileOperation[] = buildSaveOperations({
      basePaths: baseFiles.keys(),
      entries,
      buffers,
      baseContents,
      binaryBuffers,
    });
    if (!operations.length) {
      setBannerNotice({ tone: "info", text: "没有需要保存的修改" });
      return;
    }

    setSaving(true);
    setBannerNotice(null);
    try {
      const result = await api.saveFiles(skill.skillId, { baseVersionId, operations });
      const nextContents = new Map<string, string>();
      const nextStates = new Map<string, FileState>();
      for (const entry of entries) {
        const text = textFor(entry.path);
        if (text !== undefined) nextContents.set(entry.path, text);
        const state = entry.origin ? fileStates.get(entry.origin) : undefined;
        if (state && state.status !== "loading") nextStates.set(entry.path, state);
      }
      const files = new Map(result.files.map((file) => [file.path, file]));
      generationRef.current += 1;
      setSkill(result.skill);
      setBaseVersionId(result.skill.versionId);
      setBaseFiles(files);
      setBaseContents(nextContents);
      setFileStates(nextStates);
      setEntries(result.files.map((file) => ({ path: file.path, origin: file.path })));
      setBuffers(new Map());
      setBinaryBuffers(new Map());
      setExplicitFolders((current) =>
        new Set([...current].filter((folder) => ![...files.keys()].some((path) => isDescendantPath(path, folder)))),
      );
      setTabs((current) => current.filter((tab) => files.has(tab.path)).map((tab) => ({ ...tab, preview: false })));
      setBannerNotice({
        tone: "success",
        text: result.changed ? `已保存，生成版本 v${result.skill.version || "1"}` : "内容没有变化，未生成新版本",
      });
      onSaved?.(result.skill);
    } catch (error) {
      if (error instanceof SkillApiError && error.reason === SKILL_VERSION_CONFLICT_REASON) {
        setConfirmDialog({
          title: "技能已在其他地方更新",
          content: "当前编辑基于旧版本，无法直接保存。重新加载会丢弃这里的未保存修改；也可以先复制需要保留的内容再重新加载。",
          okText: "重新加载",
          onConfirm: () => {
            setConfirmDialog(null);
            setReloadKey((v) => v + 1);
          },
        });
        return;
      }
      setBannerNotice({
        tone: "danger",
        text: error instanceof Error ? error.message : "保存失败",
      });
    } finally {
      setSaving(false);
    }
  };

  const saveRef = useRef(save);
  saveRef.current = save;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const mod = isMac ? event.metaKey : event.ctrlKey;
      if (!mod || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key === "s") {
        event.preventDefault();
        void saveRef.current();
      } else if (key === "p" && !event.shiftKey) {
        event.preventDefault();
        setQuickOpen(true);
      } else if (key === "b" && !event.shiftKey) {
        event.preventDefault();
        setExplorerOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);

  const resizeRef = useRef<{ startX: number; startWidth: number } | null>(null);
  const onResizeStart = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    resizeRef.current = { startX: event.clientX, startWidth: layout.width };
  };
  const onResizeMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const start = resizeRef.current;
    if (!start) return;
    const width = Math.min(MAX_EXPLORER, Math.max(MIN_EXPLORER, start.startWidth + event.clientX - start.startX));
    setLayout((current) => (current.width === width ? current : { ...current, width }));
  };
  const onResizeEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    resizeRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };
  const onResizeKey = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 48 : 16;
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    setLayout((current) => ({
      ...current,
      width: Math.min(MAX_EXPLORER, Math.max(MIN_EXPLORER, current.width + (event.key === "ArrowRight" ? step : -step))),
    }));
  };

  const updateCursorFromTextarea = (el: HTMLTextAreaElement) => {
    const pos = el.selectionStart || 0;
    const before = el.value.slice(0, pos);
    const lines = before.split("\n");
    const line = lines.length;
    const column = (lines[lines.length - 1]?.length ?? 0) + 1;
    setCursor((curr) => (curr.line === line && curr.column === column ? curr : { line, column }));
  };

  if (loadError && !skill) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-xs text-danger">
        <p>{loadError}</p>
        <div className="flex gap-2">
          <UiButton size="sm" variant="secondary" onClick={onBack}>
            返回技能库
          </UiButton>
          <UiButton size="sm" variant="primary" onClick={() => setReloadKey((v) => v + 1)}>
            重试
          </UiButton>
        </div>
      </div>
    );
  }

  if (!skill) {
    return (
      <div className="flex h-full items-center justify-center gap-2 text-xs text-text-muted" role="status">
        <LoaderCircle className="size-4 animate-spin" />
        <span>正在打开技能工作台…</span>
      </div>
    );
  }

  const breadcrumbs = activePath ? activePath.split("/") : [];
  const rawURL = activeOrigin ? api.rawURL(skill.skillId, activeOrigin) : "";
  const statusText = readOnly ? "只读" : saving ? "正在保存…" : pendingCount ? `${pendingCount} 处未保存修改` : "已保存";

  const focusedRow = rows.find((r) => r.path === focusedPath);
  const newInputParent = explorerInput && explorerInput.mode !== "rename" ? explorerInput.parent : null;
  const newInputDepth =
    newInputParent === null
      ? 0
      : newInputParent === ""
        ? 0
        : (rows.find((row) => row.path === newInputParent)?.depth ?? -1) + 1;

  return (
    <div
      className="skill-wb skill-wb-page"
      style={{ "--skill-wb-explorer-width": `${layout.width}px` } as CSSProperties}
      data-explorer={explorerOpen ? "open" : "closed"}
    >
      <header className="skill-wb-header">
        <div className="flex min-w-0 items-center gap-2">
          <UiButton size="sm" variant="ghost" icon={<ArrowLeft className="size-3.5" />} onClick={onBack}>
            技能库
          </UiButton>
          <span className="h-4 w-px bg-[var(--line)]" aria-hidden="true" />
          <UiIconButton
            size="sm"
            active={explorerOpen}
            aria-label={explorerOpen ? "隐藏资源管理器" : "显示资源管理器"}
            title={`资源管理器 (${modKey}+B)`}
            onClick={() => setExplorerOpen((v) => !v)}
          >
            <PanelLeft className="size-4" />
          </UiIconButton>
          <h1 className="truncate text-sm font-semibold text-text-dark">{skill.skillName}</h1>
          <span className="rounded-full border border-[var(--line)] px-2 py-0.5 text-[11px] text-text-muted">
            v{skill.version || "1"}
          </span>
          <span className="rounded-full border border-[var(--line)] px-2 py-0.5 text-[11px] text-text-muted">
            {sourceLabel(skill.sourceType)}
          </span>
          {readOnly ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-[var(--line)] bg-[var(--field-bg)] px-2 py-0.5 text-[11px] text-text-muted">
              <Lock className="size-3" />
              只读
            </span>
          ) : null}
        </div>

        <div className="flex items-center gap-2">
          <UiButton
            size="sm"
            variant="secondary"
            icon={<Command className="size-3.5" />}
            onClick={() => setQuickOpen(true)}
          >
            快速打开 ({modKey}+P)
          </UiButton>
          {canEditInfo ? (
            <UiButton
              size="sm"
              variant="secondary"
              icon={<Info className="size-3.5" />}
              onClick={() => setInfoOpen(true)}
            >
              技能信息
            </UiButton>
          ) : null}
          {!readOnly && pendingCount ? (
            <UiButton
              size="sm"
              variant="secondary"
              icon={<Undo2 className="size-3.5" />}
              onClick={discardAll}
            >
              放弃修改
            </UiButton>
          ) : null}
          {!readOnly ? (
            <UiButton
              size="sm"
              variant="primary"
              loading={saving}
              disabled={!pendingCount}
              icon={<Save className="size-3.5" />}
              onClick={() => void save()}
            >
              保存{pendingCount ? `（${pendingCount}）` : ""}
            </UiButton>
          ) : null}
        </div>
      </header>

      {bannerNotice ? (
        <div
          role="status"
          className={`flex items-center justify-between border-b border-[var(--line)] px-4 py-1.5 text-xs ${
            bannerNotice.tone === "danger"
              ? "bg-danger/15 text-danger"
              : bannerNotice.tone === "success"
                ? "bg-emerald-500/15 text-emerald-300"
                : "bg-[var(--field-bg)] text-text-muted"
          }`}
        >
          <span>{bannerNotice.text}</span>
          <button
            type="button"
            className="text-text-muted hover:text-text-dark"
            onClick={() => setBannerNotice(null)}
          >
            <X className="size-3.5" />
          </button>
        </div>
      ) : null}

      {readOnly ? (
        <div className="flex flex-wrap items-center gap-2 border-b border-[var(--line)] bg-[var(--field-bg)] px-4 py-2 text-xs text-text-muted" role="note">
          <Lock className="size-3.5 shrink-0" />
          {skill.isOwner && skill.sourceType === "github" ? (
            <>
              <span>GitHub 技能以仓库内容为准，这里仅供浏览。请在仓库修改后执行同步。</span>
              <UiButton
                size="sm"
                variant="secondary"
                loading={syncing}
                icon={<RefreshCw className="size-3.5" />}
                onClick={async () => {
                  setSyncing(true);
                  try {
                    await syncSkill(skill.skillId);
                    setReloadKey((v) => v + 1);
                  } finally {
                    setSyncing(false);
                  }
                }}
              >
                同步
              </UiButton>
            </>
          ) : (
            <>
              <span>只读模式：可以浏览全部文件，但不能直接修改。</span>
              {!skill.isAdded ? (
                <UiButton
                  size="sm"
                  variant="secondary"
                  loading={adding}
                  icon={<Plus className="size-3.5" />}
                  onClick={async () => {
                    setAdding(true);
                    try {
                      const res = await addSkill(skill.skillId);
                      setSkill(res.skill);
                    } finally {
                      setAdding(false);
                    }
                  }}
                >
                  加入我的技能
                </UiButton>
              ) : null}
            </>
          )}
        </div>
      ) : null}

      <div className="skill-wb-body">
        {explorerOpen ? (
          <>
            <aside className="skill-wb-sidebar" aria-label="技能包文件资源管理器">
              <div className="flex h-9 items-center justify-between gap-2 px-3">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-text-muted">
                  <span>文件</span>
                  <span className="font-mono text-[11px] opacity-70">({filePaths.size})</span>
                </div>
                <div className="flex items-center gap-0.5">
                  {!readOnly ? (
                    <>
                      <input
                        ref={uploadInputRef}
                        type="file"
                        multiple
                        className="hidden"
                        onChange={(e) => void handleUploadFiles(e)}
                      />
                      <UiIconButton
                        size="sm"
                        aria-label="新建文件"
                        title="新建文件"
                        onClick={() => {
                          setFilter("");
                          setExplorerInput({
                            mode: "new-file",
                            parent: focusedRow ? (focusedRow.type === "folder" ? focusedRow.path : focusedRow.parent) : "",
                          });
                        }}
                      >
                        <FilePlus className="size-3.5" />
                      </UiIconButton>
                      <UiIconButton
                        size="sm"
                        aria-label="新建文件夹"
                        title="新建文件夹"
                        onClick={() => {
                          setFilter("");
                          setExplorerInput({
                            mode: "new-folder",
                            parent: focusedRow ? (focusedRow.type === "folder" ? focusedRow.path : focusedRow.parent) : "",
                          });
                        }}
                      >
                        <FolderPlus className="size-3.5" />
                      </UiIconButton>
                      <UiIconButton
                        size="sm"
                        aria-label="上传文件"
                        title="上传文件"
                        onClick={() => uploadInputRef.current?.click()}
                      >
                        <Upload className="size-3.5" />
                      </UiIconButton>
                    </>
                  ) : null}
                  <UiIconButton
                    size="sm"
                    aria-label="全部折叠"
                    title="全部折叠"
                    onClick={() => setExpanded(new Set())}
                  >
                    <ChevronsDownUp className="size-3.5" />
                  </UiIconButton>
                </div>
              </div>

              <div className="px-2 pb-2">
                <div className="flex h-7 items-center gap-1.5 rounded-md border border-[var(--line)] bg-[var(--panel-bg)] px-2">
                  <Search className="size-3.5 text-text-subtle" />
                  <input
                    value={filter}
                    placeholder="筛选文件…"
                    aria-label="筛选资源管理器文件"
                    className="min-w-0 flex-1 bg-transparent text-xs text-text-dark outline-none"
                    onChange={(e) => setFilter(e.target.value)}
                  />
                  {filter ? (
                    <button
                      type="button"
                      aria-label="清除文件筛选"
                      className="text-text-subtle hover:text-text-dark"
                      onClick={() => setFilter("")}
                    >
                      <X className="size-3" />
                    </button>
                  ) : null}
                </div>
              </div>

              <div className="ui-scrollbar min-h-0 flex-1 overflow-y-auto px-1.5 pb-3" role="tree" aria-label="技能文件树">
                {newInputParent === "" && explorerInput && explorerInput.mode !== "rename" ? (
                  <ExplorerInlineInput
                    depth={newInputDepth}
                    initial=""
                    ariaLabel={explorerInput.mode === "new-folder" ? "新建文件夹名称" : "新建文件名称"}
                    onCancel={() => setExplorerInput(null)}
                    onSubmit={submitExplorerInput}
                  />
                ) : null}

                {rows.map((row) => {
                  const renaming = explorerInput?.mode === "rename" && explorerInput.path === row.path;
                  const dirty =
                    row.type === "file"
                      ? dirtyPaths.has(row.path)
                      : [...dirtyPaths].some((p) => p.startsWith(`${row.path}/`));
                  const isEntry = row.path === SKILL_ENTRY_PATH;

                  return (
                    <div key={row.path}>
                      {renaming ? (
                        <ExplorerInlineInput
                          depth={row.depth}
                          initial={row.name}
                          ariaLabel={`重命名 ${row.name}`}
                          onCancel={() => setExplorerInput(null)}
                          onSubmit={submitExplorerInput}
                        />
                      ) : (
                        <div
                          role="treeitem"
                          data-path={row.path}
                          aria-selected={row.path === activePath}
                          aria-expanded={row.type === "folder" ? row.expanded : undefined}
                          style={{ paddingLeft: `${8 + row.depth * ROW_INDENT}px` }}
                          className={`group flex h-7 cursor-pointer items-center gap-1.5 rounded-md pr-1.5 text-xs ${
                            row.path === activePath
                              ? "bg-[color-mix(in_srgb,rgb(var(--accent-rgb))_18%,transparent)] font-semibold text-text-dark"
                              : "text-text-muted hover:bg-[var(--hover)] hover:text-text-dark"
                          }`}
                          onClick={() => {
                            setFocusedPath(row.path);
                            if (row.type === "folder") toggleFolder(row.path);
                            else openFile(row.path, { preview: true });
                          }}
                          onDoubleClick={() => {
                            if (row.type === "file") openFile(row.path, { preview: false });
                          }}
                        >
                          <span className={`inline-flex w-3.5 justify-center ${row.type === "folder" ? "" : "invisible"}`}>
                            <ChevronRight
                              className={`size-3.5 transition-transform ${row.expanded ? "rotate-90" : ""}`}
                            />
                          </span>
                          {row.type === "folder" ? (
                            row.expanded ? (
                              <FolderOpen className="size-3.5 shrink-0 text-amber-400" />
                            ) : (
                              <Folder className="size-3.5 shrink-0 text-amber-400" />
                            )
                          ) : (
                            fileIconFor(row.path, "size-3.5 shrink-0")
                          )}
                          <span className={`min-w-0 flex-1 truncate ${dirty ? "text-accent" : ""}`}>{row.name}</span>
                          {dirty && row.type === "file" ? (
                            <span
                              className="size-2 shrink-0 rounded-full bg-accent group-hover:hidden"
                              aria-label="有未保存修改"
                            />
                          ) : null}
                          {!readOnly ? (
                            <span className="hidden items-center gap-0.5 group-hover:inline-flex">
                              {row.type === "file" && dirty ? (
                                <button
                                  type="button"
                                  aria-label={`还原 ${row.name}`}
                                  title="还原未保存修改"
                                  className="rounded p-0.5 hover:bg-black/20"
                                  onClick={(e: ReactMouseEvent) => {
                                    e.stopPropagation();
                                    revertFile(row.path);
                                  }}
                                >
                                  <Undo2 className="size-3" />
                                </button>
                              ) : null}
                              {!isEntry ? (
                                <>
                                  <button
                                    type="button"
                                    aria-label={`重命名 ${row.name}`}
                                    title="重命名 (F2)"
                                    className="rounded p-0.5 hover:bg-black/20"
                                    onClick={(e: ReactMouseEvent) => {
                                      e.stopPropagation();
                                      setExplorerInput({ mode: "rename", path: row.path, type: row.type });
                                    }}
                                  >
                                    <PencilLine className="size-3" />
                                  </button>
                                  <button
                                    type="button"
                                    aria-label={`删除 ${row.name}`}
                                    title="删除"
                                    className="rounded p-0.5 text-danger hover:bg-danger/20"
                                    onClick={(e: ReactMouseEvent) => {
                                      e.stopPropagation();
                                      deleteRow(row);
                                    }}
                                  >
                                    <Trash2 className="size-3" />
                                  </button>
                                </>
                              ) : null}
                            </span>
                          ) : null}
                        </div>
                      )}
                      {newInputParent === row.path && row.type === "folder" && explorerInput && explorerInput.mode !== "rename" ? (
                        <ExplorerInlineInput
                          depth={newInputDepth}
                          initial=""
                          ariaLabel={explorerInput.mode === "new-folder" ? "新建文件夹名称" : "新建文件名称"}
                          onCancel={() => setExplorerInput(null)}
                          onSubmit={submitExplorerInput}
                        />
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </aside>

            <div
              className="skill-wb-resizer"
              role="separator"
              aria-orientation="vertical"
              aria-label="调整资源管理器宽度"
              aria-valuemin={MIN_EXPLORER}
              aria-valuemax={MAX_EXPLORER}
              aria-valuenow={layout.width}
              tabIndex={0}
              onPointerDown={onResizeStart}
              onPointerMove={onResizeMove}
              onPointerUp={onResizeEnd}
              onPointerCancel={onResizeEnd}
              onDoubleClick={() => setLayout((c) => ({ ...c, width: DEFAULT_EXPLORER }))}
              onKeyDown={onResizeKey}
            />
          </>
        ) : null}

        <main className="skill-wb-main">
          <div className="skill-wb-tabs ui-scrollbar" role="tablist" aria-label="已打开的文件">
            {tabs.map((tab) => {
              const dirty = dirtyPaths.has(tab.path);
              const active = tab.path === activePath;
              return (
                <div
                  key={tab.path}
                  className={`skill-wb-tab${active ? " is-active" : ""}${tab.preview ? " is-preview" : ""}${dirty ? " is-dirty" : ""}`}
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={active}
                    className="skill-wb-tab-main"
                    title={tab.path}
                    onClick={() => {
                      setActivePath(tab.path);
                      setFocusedPath(tab.path);
                    }}
                    onDoubleClick={() => openFile(tab.path, { preview: false })}
                  >
                    {fileIconFor(tab.path, "size-3.5")}
                    <span>{baseName(tab.path)}</span>
                  </button>
                  <button
                    type="button"
                    className="skill-wb-tab-close"
                    aria-label={dirty ? `${baseName(tab.path)} 有未保存修改，关闭标签` : `关闭 ${baseName(tab.path)}`}
                    onClick={() => closeTab(tab.path)}
                  >
                    {dirty ? <span className="size-2 rounded-full bg-accent" aria-hidden="true" /> : <X className="size-3.5" />}
                  </button>
                </div>
              );
            })}
          </div>

          {activePath ? (
            <div className="flex min-h-[34px] items-center justify-between gap-2 border-b border-[var(--line)] px-4 py-1">
              <nav className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden text-xs text-text-muted" aria-label="文件路径">
                {breadcrumbs.map((segment, index) => {
                  const path = breadcrumbs.slice(0, index + 1).join("/");
                  const last = index === breadcrumbs.length - 1;
                  return (
                    <span key={path} className="inline-flex items-center gap-1">
                      {index > 0 ? <span className="opacity-45">/</span> : null}
                      {last ? (
                        <span aria-current="page" className="font-medium text-text-dark">
                          {segment}
                        </span>
                      ) : (
                        <button
                          type="button"
                          className="hover:text-text-dark"
                          onClick={() => {
                            setExplorerOpen(true);
                            revealPath(joinPath(path, "_"));
                            setFocusedPath(path);
                          }}
                        >
                          {segment}
                        </button>
                      )}
                    </span>
                  );
                })}
                {dirtyPaths.has(activePath) ? (
                  <span className="ml-2 rounded-full bg-accent/20 px-2 py-0.5 text-[10px] font-medium text-accent">
                    未保存
                  </span>
                ) : null}
              </nav>

              <div className="flex items-center gap-2">
                {activeIsMarkdown ? (
                  <UiSegmented
                    size="sm"
                    aria-label="Markdown 视图"
                    value={markdownMode}
                    onChange={(value) => setLayout((current) => ({ ...current, markdownMode: value }))}
                    options={[
                      { value: "edit", icon: <Code2 className="size-3.5" />, label: "编辑" },
                      { value: "split", icon: <Columns2 className="size-3.5" />, label: "分栏" },
                      { value: "preview", icon: <Eye className="size-3.5" />, label: "预览" },
                    ]}
                  />
                ) : null}
                {rawURL ? (
                  <a
                    className="inline-flex h-7 w-7 items-center justify-center rounded-md text-text-muted hover:bg-[var(--hover)] hover:text-text-dark"
                    href={rawURL}
                    target="_blank"
                    rel="noreferrer"
                    aria-label="打开已保存的原始文件"
                    title="打开已保存的原始文件"
                  >
                    <ExternalLink className="size-3.5" />
                  </a>
                ) : null}
              </div>
            </div>
          ) : null}

          <div className={`skill-wb-content is-${markdownMode}`}>
            {activeIsText && markdownMode !== "preview" ? (
              <div className="skill-wb-editor-pane flex flex-col">
                <textarea
                  ref={textareaRef}
                  aria-label={`编辑文件 ${activePath}`}
                  value={activeText ?? ""}
                  readOnly={readOnly}
                  spellCheck={false}
                  onChange={(e) => {
                    handleTextChange(activePath, e.target.value);
                    updateCursorFromTextarea(e.currentTarget);
                  }}
                  onKeyUp={(e) => updateCursorFromTextarea(e.currentTarget)}
                  onClick={(e) => updateCursorFromTextarea(e.currentTarget)}
                  className="ui-scrollbar h-full w-full flex-1 resize-none border-0 bg-transparent p-4 font-mono text-xs leading-6 text-text-dark outline-none"
                />
              </div>
            ) : null}

            {activeIsMarkdown && markdownMode !== "edit" ? (
              <div className="skill-wb-preview-pane ui-scrollbar p-5" aria-label="Markdown 预览">
                <SkillMarkdown
                  source={activeText ?? ""}
                  currentPath={activePath}
                  filePaths={filePaths}
                  onNavigate={(path) => openFile(path)}
                />
              </div>
            ) : null}

            {!activePath ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center text-xs text-text-muted">
                <Code2 className="size-8 opacity-50" />
                <div className="font-medium text-text-dark">选择一个文件开始</div>
                <div>从左侧资源管理器选择文件，或使用 {modKey}+P 快速打开文件。</div>
              </div>
            ) : activeEntry && !activeIsText ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center text-xs text-text-muted">
                {activeState?.status === "binary" && isImagePath(activePath) && rawURL ? (
                  <img src={rawURL} alt={activePath} className="max-h-[60vh] max-w-full rounded-lg border border-[var(--line)]" />
                ) : activeState?.status === "binary" || activeState?.status === "error" ? (
                  <>
                    <FileWarning className="size-8 opacity-60" />
                    <div className="font-medium text-text-dark">
                      {activeState.status === "error" ? "无法在线编辑" : "二进制文件"}
                    </div>
                    <div>
                      {activeState.status === "error" ? activeState.message : "该文件不是文本，只能只读查看或下载。"}
                    </div>
                  </>
                ) : (
                  <div className="flex items-center gap-2">
                    <LoaderCircle className="size-4 animate-spin" />
                    <span>正在读取 {baseName(activePath)}…</span>
                  </div>
                )}
              </div>
            ) : null}
          </div>

          <footer className="skill-wb-status">
            <span className={pendingCount && !readOnly ? "font-semibold text-accent" : ""} role="status">
              {statusText}
            </span>
            <span title={skill.versionId}>版本 v{skill.version || "1"}</span>
            <span className="flex-1" />
            {activeIsText ? (
              <span>
                行 {cursor.line}，列 {cursor.column}
              </span>
            ) : null}
            {activeEntry ? <span>{formatSkillBytes(activeSize)}</span> : null}
            {activeIsText ? <span>UTF-8</span> : null}
            {activeEntry ? (
              <span>{activeIsText ? languageLabel(activePath) : activeMeta?.mimeType || "二进制"}</span>
            ) : null}
          </footer>
        </main>
      </div>

      {quickOpen ? (
        <WorkbenchQuickOpenDialog
          paths={sortedPaths}
          onClose={() => setQuickOpen(false)}
          onPick={(path) => {
            openFile(path);
            setQuickOpen(false);
            requestAnimationFrame(() => textareaRef.current?.focus());
          }}
        />
      ) : null}

      {canEditInfo ? (
        <SkillEditorDrawer
          open={infoOpen}
          skill={skill}
          admin={admin ? { save: admin.saveInfo } : undefined}
          onClose={() => setInfoOpen(false)}
          onSaved={(next) => {
            setInfoOpen(false);
            if (next.versionId !== skill.versionId && !pendingCount) {
              setReloadKey((v) => v + 1);
            } else {
              setSkill((current) => (current ? { ...current, ...next } : next));
            }
            onSaved?.(next);
          }}
        />
      ) : null}

      {confirmDialog ? (
        <div
          role="alertdialog"
          aria-label={confirmDialog.title}
          className="absolute inset-0 z-30 flex items-center justify-center bg-black/60 p-4"
        >
          <div className="w-full max-w-md rounded-xl border border-[var(--line)] bg-[var(--panel-bg)] p-4 shadow-xl">
            <h3 className="text-sm font-semibold text-text-dark">{confirmDialog.title}</h3>
            <p className="mt-1.5 text-xs leading-5 text-text-muted">{confirmDialog.content}</p>
            <div className="mt-4 flex justify-end gap-2">
              <UiButton size="sm" variant="secondary" onClick={() => setConfirmDialog(null)}>
                取消
              </UiButton>
              <UiButton size="sm" variant="danger" onClick={confirmDialog.onConfirm}>
                {confirmDialog.okText}
              </UiButton>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function ExplorerInlineInput({
  depth,
  initial,
  ariaLabel,
  onSubmit,
  onCancel,
}: {
  depth: number;
  initial: string;
  ariaLabel: string;
  onSubmit: (value: string) => string | null;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(initial);
  const [error, setError] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);
  const doneRef = useRef(false);

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.focus();
    const dot = initial.lastIndexOf(".");
    el.setSelectionRange(0, dot > 0 ? dot : initial.length);
  }, [initial]);

  const commit = () => {
    if (doneRef.current) return;
    const trimmed = value.trim();
    if (!trimmed || trimmed === initial) {
      doneRef.current = true;
      onCancel();
      return;
    }
    const failure = onSubmit(trimmed);
    if (failure) {
      setError(failure);
      inputRef.current?.focus();
      return;
    }
    doneRef.current = true;
  };

  return (
    <div style={{ paddingLeft: `${8 + depth * ROW_INDENT}px` }} className="py-0.5 pr-2">
      <input
        ref={inputRef}
        value={value}
        aria-label={ariaLabel}
        aria-invalid={Boolean(error)}
        spellCheck={false}
        className={`h-6 w-full rounded border px-2 text-xs text-text-dark outline-none ${
          error ? "border-danger bg-danger/10" : "border-accent bg-[var(--panel-bg)]"
        }`}
        onChange={(e) => {
          setValue(e.target.value);
          setError("");
        }}
        onBlur={() => {
          if (!error) commit();
          else {
            doneRef.current = true;
            onCancel();
          }
        }}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter") {
            e.preventDefault();
            commit();
          } else if (e.key === "Escape") {
            e.preventDefault();
            doneRef.current = true;
            onCancel();
          }
        }}
      />
      {error ? (
        <div role="alert" className="mt-0.5 text-[11px] text-danger">
          {error}
        </div>
      ) : null}
    </div>
  );
}

function WorkbenchQuickOpenDialog({
  paths,
  onClose,
  onPick,
}: {
  paths: string[];
  onClose: () => void;
  onPick: (path: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);

  const results = useMemo(
    () =>
      paths
        .map((path) => ({ path, score: fuzzyScore(path, query) }))
        .filter((item) => item.score >= 0)
        .sort((left, right) => right.score - left.score || left.path.localeCompare(right.path))
        .slice(0, 60),
    [paths, query],
  );

  return (
    <div
      role="dialog"
      aria-label="快速打开文件"
      className="absolute inset-0 z-30 flex items-start justify-center bg-black/50 pt-16"
      onClick={onClose}
    >
      <div
        className="w-[min(540px,calc(100%-2rem))] overflow-hidden rounded-xl border border-[var(--line)] bg-[var(--panel-bg)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex h-11 items-center gap-2 border-b border-[var(--line)] px-3">
          <Search className="size-4 text-text-muted" />
          <input
            autoFocus
            value={query}
            placeholder="输入文件名快速跳转…"
            aria-label="快速打开文件搜索"
            className="min-w-0 flex-1 bg-transparent text-xs text-text-dark outline-none"
            onChange={(e) => {
              setQuery(e.target.value);
              setIndex(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setIndex((v) => Math.min(results.length - 1, v + 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setIndex((v) => Math.max(0, v - 1));
              } else if (e.key === "Enter") {
                e.preventDefault();
                if (results[index]) onPick(results[index].path);
              } else if (e.key === "Escape") {
                e.preventDefault();
                onClose();
              }
            }}
          />
          <kbd className="rounded border border-[var(--line)] px-1.5 py-0.5 text-[10px] text-text-subtle">Esc</kbd>
        </div>
        <div role="listbox" aria-label="匹配的文件列表" className="ui-scrollbar max-h-72 overflow-y-auto p-1.5">
          {results.length ? (
            results.map((item, idx) => (
              <div
                key={item.path}
                role="option"
                aria-selected={idx === index}
                className={`flex h-8 cursor-pointer items-center gap-2 rounded-md px-2.5 text-xs ${
                  idx === index ? "bg-accent/20 text-text-dark" : "text-text-muted hover:bg-[var(--hover)]"
                }`}
                onMouseMove={() => setIndex(idx)}
                onClick={() => onPick(item.path)}
              >
                {fileIconFor(item.path, "size-3.5")}
                <span className="font-medium text-text-dark">{baseName(item.path)}</span>
                <span className="truncate text-[11px] text-text-subtle">{parentPath(item.path)}</span>
              </div>
            ))
          ) : (
            <div className="py-6 text-center text-xs text-text-muted">没有匹配的文件</div>
          )}
        </div>
      </div>
    </div>
  );
}
