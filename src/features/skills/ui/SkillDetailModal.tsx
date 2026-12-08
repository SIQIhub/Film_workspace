import { Fragment, useEffect, useMemo, useState, type MouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  Check,
  ChevronRight,
  Code2,
  ExternalLink,
  File,
  FileArchive,
  FileCode2,
  FileImage,
  FileText,
  Folder,
  FolderOpen,
  Heart,
  Info,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  X,
} from "lucide-react";
import { UiButton, UiIconButton, UiInput, UiSegmented } from "@/components/ui";
import {
  formatSkillDate,
  skillCategoryLabel,
  skillSourceLabel,
} from "../domain/skillCatalogMeta";
import { splitSkillFrontmatter, type SkillFrontmatter } from "../domain/skillFrontmatter";
import {
  buildSkillTree,
  formatSkillBytes,
  isExternalSkillUrl,
  resolveSkillRelativePath,
  type SkillPackageTreeNode,
} from "../domain/skillWorkbenchModel";
import {
  getSkillFile,
  listSkillFiles,
  skillFileRawURL,
} from "../domain/sqiSkillStore";
import type {
  Skill,
  SkillCategory,
  SkillPackageFile,
  SkillPackageFileContent,
} from "../domain/types";
import "./skills.css";

type PreviewMode = "preview" | "source";

export interface SkillDetailModalProps {
  skill: Skill | null;
  loading?: boolean;
  mutating?: boolean;
  categories: SkillCategory[];
  onClose: () => void;
  onAdd: (skill: Skill) => void;
  onLike: (skill: Skill) => void;
  onEdit: (skill: Skill) => void;
  onOpenWorkbench: (skill: Skill) => void;
  onSync: (skill: Skill) => void;
  onRestoreBuiltin?: (skill: Skill) => void;
}

export function SkillDetailModal({
  skill,
  loading = false,
  mutating = false,
  categories,
  onClose,
  onAdd,
  onLike,
  onEdit,
  onOpenWorkbench,
  onSync,
  onRestoreBuiltin,
}: SkillDetailModalProps) {
  const [files, setFiles] = useState<SkillPackageFile[]>([]);
  const [filesLoading, setFilesLoading] = useState(false);
  const [filesError, setFilesError] = useState("");
  const [activePath, setActivePath] = useState("SKILL.md");
  const [content, setContent] = useState<SkillPackageFileContent | null>(null);
  const [contentLoading, setContentLoading] = useState(false);
  const [contentError, setContentError] = useState("");
  const [previewMode, setPreviewMode] = useState<PreviewMode>("preview");
  const [pathFilter, setPathFilter] = useState("");
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    if (!skill) {
      setFiles([]);
      setContent(null);
      return;
    }
    let cancelled = false;
    setFilesLoading(true);
    setFilesError("");
    setPathFilter("");
    listSkillFiles(skill.skillId)
      .then((result) => {
        if (cancelled) return;
        setFiles(result.files);
        const folders = new Set<string>();
        for (const f of result.files) {
          const segs = f.path.split("/");
          let prefix = "";
          for (let i = 0; i < segs.length - 1; i += 1) {
            prefix = prefix ? `${prefix}/${segs[i]}` : segs[i];
            folders.add(prefix);
          }
        }
        setExpandedFolders(folders);
        const first = result.files.find((f) => f.path === "SKILL.md")?.path || result.files[0]?.path || "";
        setActivePath(first);
      })
      .catch((error) => {
        if (cancelled) return;
        setFiles([]);
        setFilesError(error instanceof Error ? error.message : "技能文件加载失败");
      })
      .finally(() => {
        if (!cancelled) setFilesLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [skill?.skillId, skill?.versionId]);

  useEffect(() => {
    if (!skill || !activePath) {
      setContent(null);
      return;
    }
    let cancelled = false;
    setContentLoading(true);
    setContentError("");
    getSkillFile(skill.skillId, activePath)
      .then((result) => {
        if (!cancelled) setContent(result.file);
      })
      .catch((error) => {
        if (cancelled) return;
        setContent(null);
        setContentError(error instanceof Error ? error.message : "文件读取失败");
      })
      .finally(() => {
        if (!cancelled) setContentLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activePath, skill?.skillId, skill?.versionId]);

  useEffect(() => {
    setPreviewMode("preview");
  }, [activePath]);

  const visibleFiles = useMemo(() => {
    const needle = pathFilter.trim().toLowerCase();
    return needle ? files.filter((file) => file.path.toLowerCase().includes(needle)) : files;
  }, [files, pathFilter]);

  const treeNodes = useMemo(() => buildSkillTree(visibleFiles), [visibleFiles]);
  const filePaths = useMemo(() => new Set(files.map((file) => file.path)), [files]);
  const selectedFile = files.find((file) => file.path === activePath);
  const canPreviewMarkdown = selectedFile?.kind === "markdown" && !content?.binary;

  if (!skill || typeof document === "undefined") return null;

  const toggleFolder = (folderPath: string) => {
    setExpandedFolders((current) => {
      const next = new Set(current);
      if (next.has(folderPath)) next.delete(folderPath);
      else next.add(folderPath);
      return next;
    });
  };

  return createPortal(
    <div
      data-ui-modal="true"
      className="ui-modal-layer nokey nodrag nopan fixed inset-0 flex items-center justify-center p-4"
      style={{ zIndex: 14200 }}
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="ui-scrim" data-visible="true" onClick={onClose} />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`技能详情：${skill.skillName}`}
        data-visible="true"
        className="ui-panel ui-dialog relative z-10 flex h-[82vh] w-[82vw] max-w-[1440px] flex-col overflow-hidden rounded-[var(--r-xl,16px)] border border-[var(--line)] bg-[var(--panel-bg)] shadow-2xl"
      >
        <div className="skill-package-shell">
          <header className="skill-package-header">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2 text-xs text-text-muted">
                <span>{skillCategoryLabel(skill.tag, categories)}</span>
                <span aria-hidden="true">/</span>
                <span>{skillSourceLabel(skill.sourceType)}</span>
                <span aria-hidden="true">/</span>
                <span>v{skill.version || "1"}</span>
                <span aria-hidden="true">/</span>
                <span>更新于 {formatSkillDate(skill.updatedAt)}</span>
              </div>
              <h1 className="mt-1 truncate text-lg font-semibold text-text-dark">{skill.skillName}</h1>
              <p className="mt-1 line-clamp-2 max-w-4xl text-xs leading-5 text-text-muted">{skill.description}</p>
            </div>
            <div className="skill-package-actions">
              {skill.isOverridden && onRestoreBuiltin ? (
                <UiButton
                  size="sm"
                  variant="secondary"
                  loading={mutating}
                  icon={<RotateCcw className="size-3.5" />}
                  title="删除本地覆写文件，恢复系统内置默认版本"
                  onClick={() => onRestoreBuiltin(skill)}
                >
                  恢复内置默认
                </UiButton>
              ) : null}
              {skill.sourceType === "github" && skill.isOwner ? (
                <UiButton
                  size="sm"
                  variant="secondary"
                  loading={mutating}
                  icon={<RefreshCw className="size-3.5" />}
                  title={skill.syncError || "从 GitHub 检查并同步最新提交"}
                  onClick={() => onSync(skill)}
                >
                  同步
                </UiButton>
              ) : null}
              {skill.isOwner ? (
                <UiButton
                  size="sm"
                  variant="secondary"
                  icon={<Info className="size-3.5" />}
                  title="编辑名称、简介、分类和展示信息"
                  onClick={() => onEdit(skill)}
                >
                  技能信息
                </UiButton>
              ) : null}
              {skill.isOwner && skill.sourceType !== "github" ? (
                <UiButton
                  size="sm"
                  variant="secondary"
                  icon={<Pencil className="size-3.5" />}
                  onClick={() => onOpenWorkbench(skill)}
                >
                  编辑
                </UiButton>
              ) : (
                <UiButton
                  size="sm"
                  variant="secondary"
                  icon={<Code2 className="size-3.5" />}
                  title="在工作台中浏览文件"
                  onClick={() => onOpenWorkbench(skill)}
                >
                  工作台
                </UiButton>
              )}
              <UiButton
                size="sm"
                variant="secondary"
                loading={mutating}
                icon={<Heart className={`size-3.5 ${skill.isLike ? "fill-current text-rose-500" : ""}`} />}
                onClick={() => onLike(skill)}
              >
                {skill.isLike ? "已收藏" : "收藏"}
              </UiButton>
              <UiButton
                size="sm"
                variant={skill.isAdded || skill.isOwner ? "secondary" : "primary"}
                loading={mutating}
                disabled={skill.isOwner}
                icon={skill.isAdded || skill.isOwner ? <Check className="size-3.5" /> : <Plus className="size-3.5" />}
                onClick={() => onAdd(skill)}
              >
                {skill.isOwner ? "我的技能" : skill.isAdded ? "已加入" : "加入技能"}
              </UiButton>
              <UiIconButton size="sm" aria-label="关闭技能详情" title="关闭" onClick={onClose}>
                <X className="size-4" />
              </UiIconButton>
            </div>
          </header>

          <div className="skill-package-workspace">
            <aside className="skill-package-sidebar" aria-label="技能文件">
              <div className="skill-package-sidebar-summary">
                <span className="inline-flex items-center gap-1.5 font-medium text-text-dark">
                  <FileArchive className="size-3.5" />
                  {skill.fileCount || files.length} 个文件
                </span>
                <span>{formatSkillBytes(skill.totalBytes)}</span>
              </div>
              <UiInput
                value={pathFilter}
                onChange={(event) => setPathFilter(event.target.value)}
                placeholder="筛选文件…"
                aria-label="筛选技能包文件"
                className="h-8 text-xs"
              />
              <div className="skill-package-tree ui-scrollbar" role="tree" aria-label="技能包目录树">
                {filesLoading || loading ? (
                  <div className="py-8 text-center text-xs text-text-muted">正在加载文件列表…</div>
                ) : filesError ? (
                  <div className="py-8 text-center text-xs text-danger">{filesError}</div>
                ) : treeNodes.length ? (
                  <PackageTreeList
                    nodes={treeNodes}
                    depth={0}
                    activePath={activePath}
                    expandedFolders={expandedFolders}
                    forceExpand={Boolean(pathFilter.trim())}
                    onSelectFile={setActivePath}
                    onToggleFolder={toggleFolder}
                  />
                ) : (
                  <div className="py-8 text-center text-xs text-text-muted">没有匹配文件</div>
                )}
              </div>
              <div className="skill-package-sidebar-footer">
                <span>
                  {skill.isBuiltin
                    ? skill.isOverridden
                      ? "内置专用技能（本地覆写仅手动使用）"
                      : "内置专用技能"
                    : skillSourceLabel(skill.sourceType)}
                </span>
                <span className="font-mono text-[10.5px]">#{skill.contentHash.slice(0, 8)}</span>
              </div>
            </aside>

            <main className="skill-package-preview">
              <div className="skill-package-preview-toolbar">
                <div className="min-w-0 flex-1 truncate font-mono text-xs text-text-muted">
                  {activePath || "请选择文件"}
                  {selectedFile ? (
                    <span className="ml-2 text-[11px] opacity-65">({formatSkillBytes(selectedFile.size)})</span>
                  ) : null}
                </div>
                <div className="flex items-center gap-2">
                  {canPreviewMarkdown ? (
                    <UiSegmented
                      size="sm"
                      aria-label="文件查看模式"
                      value={previewMode}
                      onChange={(val) => setPreviewMode(val)}
                      options={[
                        { value: "preview", icon: <FileText className="size-3.5" />, label: "预览" },
                        { value: "source", icon: <Code2 className="size-3.5" />, label: "源码" },
                      ]}
                    />
                  ) : null}
                  {activePath ? (
                    <a
                      className="inline-flex h-7 w-7 items-center justify-center rounded-md text-text-muted hover:bg-[var(--hover)] hover:text-text-dark"
                      href={skillFileRawURL(skill.skillId, activePath)}
                      target="_blank"
                      rel="noreferrer"
                      aria-label="打开原始文件"
                      title="打开原始文件"
                    >
                      <ExternalLink className="size-3.5" />
                    </a>
                  ) : null}
                </div>
              </div>

              <div className="skill-package-preview-body ui-scrollbar">
                {contentLoading ? (
                  <div className="py-12 text-center text-xs text-text-muted">正在读取文件内容…</div>
                ) : contentError ? (
                  <div className="py-12 text-center text-xs text-danger">{contentError}</div>
                ) : content && selectedFile ? (
                  <SkillFilePreview
                    skill={skill}
                    file={selectedFile}
                    content={content}
                    mode={previewMode}
                    filePaths={filePaths}
                    onNavigate={setActivePath}
                  />
                ) : (
                  <div className="py-12 text-center text-xs text-text-muted">从左侧选择一个文件</div>
                )}
              </div>
            </main>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

function PackageTreeList({
  nodes,
  depth,
  activePath,
  expandedFolders,
  forceExpand,
  onSelectFile,
  onToggleFolder,
}: {
  nodes: SkillPackageTreeNode[];
  depth: number;
  activePath: string;
  expandedFolders: Set<string>;
  forceExpand: boolean;
  onSelectFile: (path: string) => void;
  onToggleFolder: (path: string) => void;
}) {
  return (
    <div className="space-y-0.5">
      {nodes.map((node) => {
        if (node.type === "folder") {
          const isExpanded = forceExpand || expandedFolders.has(node.path);
          return (
            <div key={node.key}>
              <button
                type="button"
                role="treeitem"
                aria-expanded={isExpanded}
                style={{ paddingLeft: `${8 + depth * 14}px` }}
                className="flex h-7 w-full items-center gap-1.5 rounded-md pr-2 text-left text-xs font-medium text-text-dark hover:bg-[var(--hover)]"
                onClick={() => onToggleFolder(node.path)}
              >
                <ChevronRight
                  className={`size-3.5 shrink-0 text-text-subtle transition-transform ${isExpanded ? "rotate-90" : ""}`}
                />
                {isExpanded ? (
                  <FolderOpen className="size-3.5 shrink-0 text-amber-400/80" />
                ) : (
                  <Folder className="size-3.5 shrink-0 text-amber-400/80" />
                )}
                <span className="truncate">{node.name}</span>
              </button>
              {isExpanded && node.children?.length ? (
                <PackageTreeList
                  nodes={node.children}
                  depth={depth + 1}
                  activePath={activePath}
                  expandedFolders={expandedFolders}
                  forceExpand={forceExpand}
                  onSelectFile={onSelectFile}
                  onToggleFolder={onToggleFolder}
                />
              ) : null}
            </div>
          );
        }

        const active = node.path === activePath;
        return (
          <button
            key={node.key}
            type="button"
            role="treeitem"
            aria-selected={active}
            style={{ paddingLeft: `${22 + depth * 14}px` }}
            className={`flex h-7 w-full items-center justify-between gap-2 rounded-md pr-2 text-left text-xs transition-colors ${
              active
                ? "bg-[color-mix(in_srgb,rgb(var(--accent-rgb))_18%,transparent)] font-semibold text-text-dark"
                : "text-text-muted hover:bg-[var(--hover)] hover:text-text-dark"
            }`}
            onClick={() => onSelectFile(node.path)}
          >
            <span className="flex min-w-0 items-center gap-1.5">
              {packageFileIcon(node.file)}
              <span className="truncate">{node.name}</span>
            </span>
            {node.file ? (
              <span className="shrink-0 font-mono text-[10px] text-text-subtle">
                {formatSkillBytes(node.file.size)}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}

function packageFileIcon(file?: SkillPackageFile): ReactNode {
  if (!file || file.kind === "markdown" || file.kind === "text") {
    return <FileText aria-hidden="true" className="size-3.5 shrink-0 text-sky-400" />;
  }
  if (file.kind === "code") {
    return <FileCode2 aria-hidden="true" className="size-3.5 shrink-0 text-emerald-400" />;
  }
  if (file.kind === "image") {
    return <FileImage aria-hidden="true" className="size-3.5 shrink-0 text-pink-400" />;
  }
  return <File aria-hidden="true" className="size-3.5 shrink-0 text-text-subtle" />;
}

function SkillFilePreview({
  skill,
  file,
  content,
  mode,
  filePaths,
  onNavigate,
}: {
  skill: Skill;
  file: SkillPackageFile;
  content: SkillPackageFileContent;
  mode: PreviewMode;
  filePaths: Set<string>;
  onNavigate: (path: string) => void;
}) {
  const rawURL = content.rawUrl || skillFileRawURL(skill.skillId, file.path);

  if (content.binary) {
    if (file.kind === "image") {
      return (
        <div className="flex min-h-[320px] items-center justify-center">
          <img src={rawURL} alt={file.path} className="max-h-[62vh] max-w-full rounded-lg border border-[var(--line)] object-contain" />
        </div>
      );
    }
    if (file.kind === "video") {
      return (
        <div className="flex min-h-[320px] items-center justify-center">
          <video src={rawURL} controls playsInline preload="metadata" className="max-h-[62vh] max-w-full rounded-lg" />
        </div>
      );
    }
    if (file.kind === "audio") {
      return (
        <div className="flex min-h-[220px] items-center justify-center">
          <audio src={rawURL} controls preload="metadata" className="w-full max-w-md" />
        </div>
      );
    }
    return (
      <div className="flex min-h-[220px] flex-col items-center justify-center text-xs text-text-muted">
        <FileArchive className="mb-3 size-8 opacity-60" />
        <div>该二进制文件不支持在线预览</div>
        <a
          className="mt-2 inline-flex items-center gap-1 text-accent underline"
          href={rawURL}
          target="_blank"
          rel="noreferrer"
        >
          打开原始文件
          <ExternalLink className="size-3.5" />
        </a>
      </div>
    );
  }

  if (file.kind === "markdown" && mode === "preview") {
    return (
      <SkillMarkdown
        source={content.content}
        currentPath={file.path}
        filePaths={filePaths}
        onNavigate={onNavigate}
      />
    );
  }

  const lines = content.content.split(/\r?\n/);
  return (
    <div className="overflow-x-auto rounded-lg border border-[var(--line)] bg-[var(--field-bg)] p-3 font-mono text-xs leading-6">
      <table className="w-full border-collapse">
        <tbody>
          {lines.map((line, idx) => (
            <tr key={idx} className="hover:bg-[var(--hover)]">
              <td
                className="w-10 select-none pr-3 text-right text-[11px] text-text-subtle"
                data-line-number={idx + 1}
              >
                {idx + 1}
              </td>
              <td className="whitespace-pre-wrap break-all text-text-dark">{line || " "}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const FRONTMATTER_PRIMARY_LABELS: Record<string, string> = {
  name: "名称",
  description: "描述",
  version: "版本",
};

function SkillFrontmatterPanel({ frontmatter }: { frontmatter: SkillFrontmatter }) {
  if (!frontmatter.entries) {
    return (
      <section className="mb-5 rounded-lg border border-[var(--line)] bg-[var(--field-bg)] p-3" aria-label="技能元数据">
        <div className="mb-1 text-xs text-text-muted">元数据（无法解析，显示原文）</div>
        <pre className="font-mono text-xs text-text-dark">
          <code>{frontmatter.raw}</code>
        </pre>
      </section>
    );
  }
  const primary = Object.keys(FRONTMATTER_PRIMARY_LABELS).flatMap((key) =>
    frontmatter.entries!.filter((entry) => entry.key === key),
  );
  const others = frontmatter.entries.filter((entry) => !(entry.key in FRONTMATTER_PRIMARY_LABELS));
  if (!primary.length && !others.length) return null;

  return (
    <section
      className="mb-6 rounded-lg border border-[var(--line)] bg-[var(--field-bg)] px-4 py-3 text-xs leading-5"
      aria-label="技能元数据"
    >
      {primary.length ? (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5">
          {primary.map((entry) => (
            <Fragment key={entry.key}>
              <dt className="font-medium text-text-muted">{FRONTMATTER_PRIMARY_LABELS[entry.key]}</dt>
              <dd className="m-0 whitespace-pre-wrap break-words text-text-dark">{entry.value || "—"}</dd>
            </Fragment>
          ))}
        </dl>
      ) : null}
      {others.length ? (
        <details className={primary.length ? "mt-2 border-t border-[var(--line)] pt-2" : undefined}>
          <summary className="cursor-pointer select-none text-text-muted hover:text-text-dark">
            其他字段（{others.length}）
          </summary>
          <dl className="mt-1.5 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1">
            {others.map((entry, index) => (
              <Fragment key={`${entry.key}-${index}`}>
                <dt className="font-mono text-text-muted">{entry.key}</dt>
                <dd className="m-0 whitespace-pre-wrap break-words text-text-dark">{entry.value || "—"}</dd>
              </Fragment>
            ))}
          </dl>
        </details>
      ) : null}
    </section>
  );
}

export function SkillMarkdown({
  source,
  currentPath,
  filePaths,
  onNavigate,
}: {
  source: string;
  currentPath: string;
  filePaths: Set<string>;
  onNavigate: (path: string) => void;
}) {
  const { frontmatter, body } = useMemo(() => splitSkillFrontmatter(source), [source]);

  const navigate = (event: MouseEvent<HTMLAnchorElement>, href?: string) => {
    const target = resolveSkillRelativePath(currentPath, href || "");
    if (!target || !filePaths.has(target)) return;
    event.preventDefault();
    onNavigate(target);
  };

  return (
    <article className="skill-package-markdown">
      {frontmatter ? <SkillFrontmatterPanel frontmatter={frontmatter} /> : null}
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ children, href }) => {
            const target = resolveSkillRelativePath(currentPath, href || "");
            const isInternalPackageFile = Boolean(target && filePaths.has(target));
            return (
              <a
                href={href}
                data-package-link={isInternalPackageFile ? target : undefined}
                target={isExternalSkillUrl(href) ? "_blank" : undefined}
                rel={isExternalSkillUrl(href) ? "noreferrer" : undefined}
                onClick={(event) => navigate(event, href)}
              >
                {children}
              </a>
            );
          },
          table: ({ children }) => (
            <div className="overflow-x-auto">
              <table>{children}</table>
            </div>
          ),
          img: ({ src, alt }) => {
            if (isExternalSkillUrl(src)) {
              return <img src={src} alt={alt || ""} loading="lazy" />;
            }
            const target = resolveSkillRelativePath(currentPath, src || "");
            if (target && filePaths.has(target)) {
              return (
                <button
                  type="button"
                  className="inline-flex items-center gap-1.5 rounded-md border border-[var(--line)] bg-[var(--field-bg)] px-2.5 py-1 text-xs text-text-dark hover:bg-[var(--hover)]"
                  onClick={() => onNavigate(target)}
                >
                  <FileImage className="size-3.5 text-accent" />
                  {alt || target}
                </button>
              );
            }
            return <span className="text-xs text-text-muted">{alt || src || "图片"}</span>;
          },
        }}
      >
        {body}
      </ReactMarkdown>
    </article>
  );
}
