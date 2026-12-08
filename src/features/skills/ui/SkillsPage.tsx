import { createPortal } from "react-dom";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Boxes,
  Check,
  ChevronDown,
  ChevronRight,
  Clapperboard,
  Code2,
  Download,
  FileArchive,
  FolderInput,
  FolderPlus,
  GitBranch,
  Globe2,
  Heart,
  Info,
  LayoutGrid,
  Library,
  LoaderCircle,
  Lock,
  Megaphone,
  MoreHorizontal,
  Palette,
  Pencil,
  Plus,
  Puzzle,
  RotateCcw,
  Search,
  ShoppingBag,
  Sparkles,
  Trash2,
  type LucideIcon,
} from "lucide-react";
import {
  UiButton,
  UiIconButton,
  UiInput,
  UiModal,
  UiSelect,
} from "@/components/ui";
import {
  fallbackSkillCategories,
  formatSkillCount,
  skillAccent,
  skillCategoryLabel,
  skillGlyph,
  skillSourceLabel,
} from "../domain/skillCatalogMeta";
import { formatSkillBytes } from "../domain/skillWorkbenchModel";
import {
  addSkill,
  createSkillLibraryCategory,
  curationIcon,
  curationQuery,
  deleteSkill,
  deleteSkillLibraryCategory,
  effectiveCurationRoot,
  exportSkillZip,
  getBuiltinAndCustomCountsSync,
  getScopeCountsSync,
  getSkill,
  likeSkill,
  listSkillLibraryCategories,
  listSkills,
  removeSkill,
  restoreBuiltinSkill,
  setSkillLibraryCategory,
  syncSkill,
  unlikeSkill,
  useSkillCuration,
  useSqiSkillStore,
} from "../domain/sqiSkillStore";
import type {
  Skill,
  SkillCategory,
  SkillLibraryCategory,
  SkillLibraryCategoryList,
  SkillScope,
  SkillSort,
} from "../domain/types";
import { SkillDetailModal } from "./SkillDetailModal";
import { SkillEditorDrawer } from "./SkillEditorDrawer";
import { SkillInstallModal } from "./SkillInstallModal";
import { SkillRecommendationsModal } from "./SkillRecommendationsModal";
import { SkillWorkbenchModal } from "./SkillWorkbenchModal";
import "./skills.css";

type DiskViewMode = "all" | "builtin" | "custom" | "mine" | "favorites";

const viewOptions: { label: string; value: DiskViewMode; icon: LucideIcon }[] = [
  { label: "全部技能", value: "all", icon: Boxes },
  { label: "内置专用技能", value: "builtin", icon: Sparkles },
  { label: "已安装通用技能", value: "custom", icon: GitBranch },
  { label: "我的分类库", value: "mine", icon: Library },
  { label: "我的收藏", value: "favorites", icon: Heart },
];

const categoryIcons: Record<string, LucideIcon> = {
  drama: Clapperboard,
  ecommerce: ShoppingBag,
  creative: Palette,
  social: Megaphone,
  others: Puzzle,
};
const categoryIconOf = (value: string) => categoryIcons[value] ?? Boxes;

const sortOptions: { label: string; value: SkillSort }[] = [
  { label: "默认排序", value: "popular" },
  { label: "最近更新", value: "updated" },
  { label: "最新安装", value: "new" },
];

function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    if (!value) {
      setDebounced(value);
      return;
    }
    const timer = window.setTimeout(() => setDebounced(value), delayMs);
    return () => window.clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

export interface SkillsPageProps {
  embedded?: boolean;
  initialSkillId?: string;
}

export function SkillsPage({ embedded = false, initialSkillId }: SkillsPageProps) {
  const storeState = useSqiSkillStore();
  const { curation, error: curationError, retry: retryCuration } = useSkillCuration();

  const [viewMode, setViewMode] = useState<DiskViewMode>("all");
  const [sort, setSort] = useState<SkillSort>("popular");
  const [search, setSearch] = useState("");
  const debouncedSearch = useDebouncedValue(search, 250);
  const [tag, setTag] = useState("all");
  const [platformCategory, setPlatformCategory] = useState("");
  const [libraryCategoryId, setLibraryCategoryId] = useState("all");
  const [libraryCategoryList, setLibraryCategoryList] = useState<SkillLibraryCategoryList | null>(null);
  const [categoryEditorOpen, setCategoryEditorOpen] = useState(false);
  const [categoryName, setCategoryName] = useState("");
  const [categoryScope, setCategoryScope] = useState<"personal" | "platform">("personal");
  const [categoryError, setCategoryError] = useState("");
  const [categorySaving, setCategorySaving] = useState(false);

  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [skills, setSkills] = useState<Skill[]>([]);
  const [categories, setCategories] = useState<SkillCategory[]>(fallbackSkillCategories);
  const [total, setTotal] = useState(0);
  const [scopeCounts, setScopeCounts] = useState<Record<SkillScope, number>>(() => getScopeCountsSync());
  const [diskCounts, setDiskCounts] = useState(() => getBuiltinAndCustomCountsSync());
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [reloadKey, setReloadKey] = useState(0);

  const [activeSkill, setActiveSkill] = useState<Skill | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [mutatingID, setMutatingID] = useState("");
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingSkill, setEditingSkill] = useState<Skill | null>(null);
  const [installOpen, setInstallOpen] = useState(false);
  const [recommendationsOpen, setRecommendationsOpen] = useState(false);
  const [workbenchSkillId, setWorkbenchSkillId] = useState("");
  const [confirmDeleteSkill, setConfirmDeleteSkill] = useState<Skill | null>(null);
  const [confirmDeleteCategory, setConfirmDeleteCategory] = useState<SkillLibraryCategory | null>(null);
  const [toastText, setToastText] = useState("");

  const scope: SkillScope =
    viewMode === "mine"
      ? "mine"
      : viewMode === "custom"
        ? "created"
        : viewMode === "favorites"
          ? "favorites"
          : "public";
  const sourceFilter =
    viewMode === "builtin"
      ? "builtin"
      : viewMode === "custom"
        ? "custom"
        : "all";

  const isLibraryScope = viewMode === "mine" || viewMode === "custom";
  const libraryCategoryScope = viewMode === "custom" ? "created" : "mine";

  const showToast = useCallback((msg: string) => {
    setToastText(msg);
  }, []);

  useEffect(() => {
    if (!toastText) return;
    const timer = window.setTimeout(() => setToastText(""), 3200);
    return () => window.clearTimeout(timer);
  }, [toastText]);

  const reload = useCallback(() => setReloadKey((v) => v + 1), []);

  useEffect(() => {
    if (curation?.enabled) setTag("all");
  }, [curation?.enabled]);

  useEffect(() => {
    if (!initialSkillId) return;
    void getSkill(initialSkillId)
      .then((res) => setActiveSkill(res.skill))
      .catch(() => undefined);
  }, [initialSkillId]);

  useEffect(() => {
    if (!platformCategory) return;
    const valid =
      platformCategory === "__uncategorized__" ||
      (platformCategory.startsWith("root:")
        ? curation?.roots?.some((root) => root.id === platformCategory.slice(5))
        : curation?.categories.some((item) => item.id === platformCategory));
    if (!curation?.enabled || !valid) {
      setPlatformCategory("");
      setPage(1);
    }
  }, [curation, platformCategory]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError("");
    const libraryFilter = isLibraryScope
      ? libraryCategoryId === "__uncategorized__"
        ? { libraryUncategorized: true }
        : libraryCategoryId !== "all"
          ? { libraryCategoryId }
          : {}
      : {};
    listSkills({
      page,
      pageSize,
      scope,
      sourceFilter,
      sort,
      search: debouncedSearch || undefined,
      tag: !isLibraryScope && tag !== "all" ? tag : undefined,
      ...libraryFilter,
      ...(isLibraryScope ? {} : curationQuery(curation, platformCategory)),
    })
      .then((result) => {
        if (cancelled) return;
        setSkills(result.skills);
        setTotal(result.totalCount);
        if (result.categories.length) setCategories(result.categories);
        setScopeCounts(getScopeCountsSync());
        setDiskCounts(getBuiltinAndCustomCountsSync());
      })
      .catch((error) => {
        if (cancelled) return;
        setSkills([]);
        setTotal(0);
        setLoadError(error instanceof Error ? error.message : "技能加载失败");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [
    debouncedSearch,
    isLibraryScope,
    libraryCategoryId,
    page,
    pageSize,
    reloadKey,
    scope,
    sourceFilter,
    sort,
    tag,
    curation,
    platformCategory,
    storeState.revision,
  ]);

  useEffect(() => {
    let cancelled = false;
    listSkillLibraryCategories(libraryCategoryScope)
      .then((result) => {
        if (!cancelled) setLibraryCategoryList(result);
      })
      .catch(() => {
        if (!cancelled) setLibraryCategoryList(null);
      });
    return () => {
      cancelled = true;
    };
  }, [libraryCategoryScope, reloadKey, storeState.revision]);

  const selectViewMode = (next: DiskViewMode) => {
    setViewMode(next);
    setTag("all");
    setPlatformCategory("");
    setLibraryCategoryId("all");
    setPage(1);
  };

  const selectCategory = (categoryId: string, nextPlatformCategory = "") => {
    setTag(categoryId);
    setPlatformCategory(nextPlatformCategory);
    setPage(1);
  };

  const selectLibraryCategory = (categoryId: string) => {
    setLibraryCategoryId(categoryId);
    setPage(1);
  };

  const curationRoots = curation?.enabled
    ? (curation.roots || []).filter((root) => root.enabled !== false)
    : [];
  const browseCategories: (SkillCategory & { iconKey?: string })[] = curation?.enabled
    ? curationRoots.map((root) => ({ value: root.id, label: root.name, iconKey: root.iconKey }))
    : categories;
  const activeCurationCategory =
    curation?.enabled &&
    platformCategory &&
    !platformCategory.startsWith("root:") &&
    platformCategory !== "__uncategorized__"
      ? curation.categories.find((item) => item.id === platformCategory)
      : undefined;
  const activeCurationRootId = platformCategory.startsWith("root:")
    ? platformCategory.slice(5)
    : activeCurationCategory?.rootTag || "";
  const libraryCategories = libraryCategoryList?.categories ?? [];
  const scopeLabel = viewOptions.find((option) => option.value === viewMode)?.label || "全部技能";
  const viewLabel = isLibraryScope
    ? libraryCategoryId === "all"
      ? scopeLabel
      : libraryCategoryId === "__uncategorized__"
        ? "未分类"
        : libraryCategories.find((category) => category.id === libraryCategoryId)?.name || "分类"
    : curation?.enabled && platformCategory
      ? platformCategory === "__uncategorized__"
        ? "未细分"
        : [
            curationRoots.find((root) => root.id === activeCurationRootId)?.name,
            activeCurationCategory?.name,
          ]
            .filter(Boolean)
            .join(" / ") || "分类"
      : tag !== "all"
        ? skillCategoryLabel(tag, categories)
        : scopeLabel;

  const categoryFiltered = isLibraryScope
    ? libraryCategoryId !== "all"
    : Boolean(platformCategory) || tag !== "all";
  const filtersActive = Boolean(search || categoryFiltered || sort !== "popular");

  const resetFilters = useCallback(() => {
    setSearch("");
    setTag("all");
    setPlatformCategory("");
    setLibraryCategoryId("all");
    setSort("popular");
    setPage(1);
  }, []);

  const patchSkill = (next: Skill) => {
    setSkills((items) =>
      items.map((item) =>
        item.skillId === next.skillId
          ? { ...item, ...next, instruction: next.instruction || item.instruction }
          : item,
      ),
    );
    setActiveSkill((current) =>
      current?.skillId === next.skillId
        ? { ...current, ...next, instruction: next.instruction || current.instruction }
        : current,
    );
  };

  const openSkill = async (skill: Skill) => {
    setActiveSkill(skill);
    setDetailLoading(true);
    try {
      const result = await getSkill(skill.skillId);
      setActiveSkill(result.skill);
      patchSkill(result.skill);
    } catch (error) {
      showToast(error instanceof Error ? error.message : "技能详情加载失败");
    } finally {
      setDetailLoading(false);
    }
  };

  const openEditor = async (skill?: Skill) => {
    if (!skill) {
      setEditingSkill(null);
      setEditorOpen(true);
      return;
    }
    try {
      const result = skill.instruction ? { skill } : await getSkill(skill.skillId);
      setActiveSkill(null);
      setEditingSkill(result.skill);
      setEditorOpen(true);
    } catch (error) {
      showToast(error instanceof Error ? error.message : "技能读取失败");
    }
  };

  const openWorkbench = (skill: Skill) => {
    setActiveSkill(null);
    setWorkbenchSkillId(skill.skillId);
  };

  const toggleAdded = async (skill: Skill) => {
    if (skill.isOwner) return;
    setMutatingID(skill.skillId);
    try {
      const result = skill.isAdded ? await removeSkill(skill.skillId) : await addSkill(skill.skillId);
      patchSkill(result.skill);
      showToast(result.skill.isAdded ? "已启用至我的分类库" : "已从我的分类库移出");
      if (viewMode === "mine") reload();
    } catch (error) {
      showToast(error instanceof Error ? error.message : "技能状态更新失败");
    } finally {
      setMutatingID("");
    }
  };

  const toggleLiked = async (skill: Skill) => {
    setMutatingID(skill.skillId);
    try {
      const result = skill.isLike ? await unlikeSkill(skill.skillId) : await likeSkill(skill.skillId);
      patchSkill(result.skill);
      showToast(result.skill.isLike ? "已收藏" : "已取消收藏");
      if (viewMode === "favorites" && !result.skill.isLike) reload();
    } catch (error) {
      showToast(error instanceof Error ? error.message : "收藏状态更新失败");
    } finally {
      setMutatingID("");
    }
  };

  const synchronizeSkill = async (skill: Skill) => {
    setMutatingID(skill.skillId);
    try {
      const result = await syncSkill(skill.skillId);
      patchSkill(result.skill);
      showToast("已从 GitHub 同步最新版本");
      reload();
    } catch (error) {
      showToast(error instanceof Error ? error.message : "GitHub 技能同步失败");
    } finally {
      setMutatingID("");
    }
  };

  const handleRestoreBuiltin = async (skill: Skill) => {
    setMutatingID(skill.skillId);
    try {
      const result = await restoreBuiltinSkill(skill.skillId);
      patchSkill(result.skill);
      showToast(`已将「${result.skill.skillName}」恢复为系统内置默认版本`);
      reload();
    } catch (error) {
      showToast(error instanceof Error ? error.message : "恢复内置默认失败");
    } finally {
      setMutatingID("");
    }
  };

  const handleExportZip = async (skill: Skill) => {
    setMutatingID(skill.skillId);
    try {
      const base64 = await exportSkillZip(skill.skillId);
      const bin = atob(base64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
      const url = URL.createObjectURL(new Blob([bytes], { type: "application/zip" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = `${skill.skillId}.zip`;
      link.click();
      URL.revokeObjectURL(url);
      showToast(`已导出 ${skill.skillId}.zip`);
    } catch (error) {
      showToast(error instanceof Error ? error.message : "导出技能包失败");
    } finally {
      setMutatingID("");
    }
  };

  const assignLibraryCategory = async (skill: Skill, categoryId: string) => {
    setMutatingID(skill.skillId);
    try {
      const result = await setSkillLibraryCategory(skill.skillId, categoryId);
      patchSkill(result.skill);
      showToast(categoryId ? "技能已归类" : "已取消技能归类");
      reload();
    } catch (error) {
      showToast(error instanceof Error ? error.message : "技能归类失败");
    } finally {
      setMutatingID("");
    }
  };

  const saveLibraryCategory = async () => {
    const name = categoryName.trim();
    if (!name) {
      setCategoryError("请输入分类名称");
      return;
    }
    setCategorySaving(true);
    setCategoryError("");
    try {
      await createSkillLibraryCategory({ name, scope: categoryScope });
      setCategoryEditorOpen(false);
      setCategoryName("");
      setLibraryCategoryId("all");
      setPage(1);
      showToast("技能库分类已创建");
      reload();
    } catch (error) {
      setCategoryError(error instanceof Error ? error.message : "分类创建失败");
    } finally {
      setCategorySaving(false);
    }
  };

  const countForViewMode = (mode: DiskViewMode): number => {
    if (mode === "all") return diskCounts.total;
    if (mode === "builtin") return diskCounts.builtin;
    if (mode === "custom") return diskCounts.custom;
    if (mode === "mine") return scopeCounts.mine;
    return scopeCounts.favorites;
  };

  const railItem = ({
    key,
    label,
    icon: Icon,
    count,
    active,
    nested = false,
    onClick,
  }: {
    key: string;
    label: string;
    icon?: LucideIcon;
    count?: number;
    active: boolean;
    nested?: boolean;
    onClick: () => void;
  }) => (
    <button
      key={key}
      type="button"
      className={`skills-rail-item${nested ? " is-nested" : ""}`}
      aria-pressed={active}
      onClick={onClick}
    >
      {Icon ? <Icon aria-hidden="true" /> : null}
      <span className="skills-rail-item-label">{label}</span>
      {count !== undefined ? <span className="skills-rail-count">{formatSkillCount(count)}</span> : null}
    </button>
  );

  const allCategoryActive = tag === "all" && !platformCategory;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  return (
    <div className="skills-library-page flex min-h-0 flex-col gap-4">
      {!embedded ? (
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--line)] pb-3">
          <div>
            <h1 className="text-base font-semibold text-text-dark">本地磁盘技能管理</h1>
            <p className="mt-0.5 text-xs text-text-muted">
              管理内置专用技能和已安装的通用技能。通用技能手动选择后使用。
            </p>
          </div>
        </header>
      ) : null}

      {toastText ? (
        <div
          role="status"
          className="rounded-lg border border-accent/40 bg-accent/15 px-3 py-1.5 text-xs text-text-dark"
        >
          {toastText}
        </div>
      ) : null}

      <div className="skills-browser">
        <aside className="skills-rail" aria-label="技能导航">
          <nav className="skills-rail-group" aria-label="技能来源范围">
            {viewOptions.map((option) =>
              railItem({
                key: option.value,
                label: option.label,
                icon: option.icon,
                count: countForViewMode(option.value),
                active: viewMode === option.value,
                onClick: () => selectViewMode(option.value),
              }),
            )}
          </nav>

          {!isLibraryScope ? (
            <section className="skills-rail-section" aria-labelledby="skills-rail-categories">
              <div className="skills-rail-heading">
                <span id="skills-rail-categories">领域分类</span>
              </div>
              {curationError ? (
                <div className="px-2 text-xs text-danger" role="alert">
                  {curationError}
                  <button type="button" className="ml-2 underline" onClick={retryCuration}>
                    重试
                  </button>
                </div>
              ) : null}
              <div className="skills-rail-group">
                {railItem({
                  key: "all",
                  label: "全部",
                  icon: LayoutGrid,
                  active: allCategoryActive,
                  onClick: () => selectCategory("all"),
                })}
                {browseCategories.flatMap((category) => {
                  const Icon = curation?.enabled
                    ? curationIcon(category.iconKey)
                    : categoryIconOf(category.value);
                  if (!curation?.enabled) {
                    return [
                      railItem({
                        key: category.value,
                        label: category.label,
                        icon: Icon,
                        count: category.count,
                        active: tag === category.value,
                        onClick: () => selectCategory(category.value),
                      }),
                    ];
                  }
                  const children =
                    activeCurationRootId === category.value
                      ? curation.categories.filter(
                          (item) => item.rootTag === category.value && item.enabled !== false,
                        )
                      : [];
                  return [
                    railItem({
                      key: category.value,
                      label: category.label,
                      icon: Icon,
                      active: platformCategory === `root:${category.value}`,
                      onClick: () => selectCategory("all", `root:${category.value}`),
                    }),
                    ...children.map((child) =>
                      railItem({
                        key: child.id,
                        label: child.name,
                        nested: true,
                        active: platformCategory === child.id,
                        onClick: () => selectCategory("all", child.id),
                      }),
                    ),
                  ];
                })}
              </div>
            </section>
          ) : (
            <section className="skills-rail-section" aria-labelledby="skills-rail-library">
              <div className="skills-rail-heading">
                <span id="skills-rail-library">自定义分组</span>
                <UiIconButton
                  size="sm"
                  aria-label="新建技能库分类"
                  title="新建分类"
                  onClick={() => {
                    setCategoryName("");
                    setCategoryScope("personal");
                    setCategoryError("");
                    setCategoryEditorOpen(true);
                  }}
                >
                  <FolderPlus className="size-3.5" />
                </UiIconButton>
              </div>
              <div className="skills-rail-group">
                {railItem({
                  key: "all",
                  label: "全部",
                  icon: Library,
                  count: libraryCategoryList?.totalCount,
                  active: libraryCategoryId === "all",
                  onClick: () => selectLibraryCategory("all"),
                })}
                {railItem({
                  key: "__uncategorized__",
                  label: "未分类",
                  icon: FolderInput,
                  count: libraryCategoryList?.uncategorizedCount,
                  active: libraryCategoryId === "__uncategorized__",
                  onClick: () => selectLibraryCategory("__uncategorized__"),
                })}
                {libraryCategories.map((category) => (
                  <div key={category.id} className="skills-rail-row">
                    {railItem({
                      key: category.id,
                      label: category.name,
                      icon: category.scope === "platform" ? Globe2 : FolderInput,
                      count: category.count,
                      active: libraryCategoryId === category.id,
                      onClick: () => selectLibraryCategory(category.id),
                    })}
                    <UiIconButton
                      size="sm"
                      className="skills-rail-delete"
                      aria-label={`删除分类${category.name}`}
                      title="删除分类"
                      onClick={() => setConfirmDeleteCategory(category)}
                    >
                      <Trash2 className="size-3.5" />
                    </UiIconButton>
                  </div>
                ))}
                {!libraryCategories.length && libraryCategoryList ? (
                  <button
                    type="button"
                    className="skills-rail-item is-hint"
                    onClick={() => {
                      setCategoryName("");
                      setCategoryScope("personal");
                      setCategoryError("");
                      setCategoryEditorOpen(true);
                    }}
                  >
                    <Plus aria-hidden="true" />
                    <span className="skills-rail-item-label">新建分类整理技能</span>
                  </button>
                ) : null}
              </div>
            </section>
          )}
        </aside>

        <section className="skills-results" aria-labelledby="skills-results-title">
          <div className="skills-results-header">
            <div className="skills-results-title">
              {viewLabel !== scopeLabel ? (
                <>
                  <button
                    type="button"
                    className="skills-results-scope"
                    onClick={() => selectViewMode(viewMode)}
                  >
                    {scopeLabel}
                  </button>
                  <ChevronRight className="size-3.5 text-text-subtle" aria-hidden="true" />
                </>
              ) : null}
              <h2 id="skills-results-title">{viewLabel}</h2>
              <span className="rounded-full bg-[var(--field-bg)] px-2 py-0.5 text-xs text-text-muted">
                {loading && !skills.length ? "—" : `${total} 个`}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-2.5 size-3.5 text-text-subtle" />
                <UiInput
                  value={search}
                  placeholder="搜索技能名称或 ID"
                  aria-label="搜索技能名称或 ID"
                  className="h-8 w-48 pl-8 text-xs"
                  onChange={(event) => {
                    setSearch(event.target.value);
                    setPage(1);
                  }}
                />
              </div>

              <UiSelect
                aria-label="技能排序"
                value={sort}
                className="h-8 w-28 text-xs"
                onChange={(event) => {
                  setSort(event.target.value as SkillSort);
                  setPage(1);
                }}
              >
                {sortOptions.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </UiSelect>

              {filtersActive ? (
                <UiButton
                  size="sm"
                  variant="ghost"
                  icon={<RotateCcw className="size-3.5" />}
                  onClick={resetFilters}
                >
                  重置筛选
                </UiButton>
              ) : null}

              <UiButton
                size="sm"
                variant="secondary"
                icon={<Sparkles className="size-3.5" />}
                onClick={() => setRecommendationsOpen(true)}
              >
                按场景启用
              </UiButton>

              <UiButton
                size="sm"
                variant="secondary"
                icon={<Plus className="size-3.5" />}
                onClick={() => setInstallOpen(true)}
              >
                安装技能
              </UiButton>

              <UiButton
                size="sm"
                variant="primary"
                icon={<Pencil className="size-3.5" />}
                onClick={() => void openEditor()}
              >
                创建技能
              </UiButton>
            </div>
          </div>

          {loadError ? (
            <div role="alert" className="rounded-xl border border-danger/40 bg-danger/10 p-6 text-center text-xs text-danger">
              <p>{loadError}</p>
              <UiButton size="sm" variant="secondary" className="mt-3" onClick={reload}>
                重试
              </UiButton>
            </div>
          ) : skills.length ? (
            <div className="skill-tile-grid" aria-busy={loading}>
              {skills.map((skill) => {
                const rootId = curation?.enabled ? effectiveCurationRoot(skill, curation) : "";
                const rootLabel = rootId
                  ? curationRoots.find((root) => root.id === rootId)?.name
                  : undefined;
                return (
                  <SkillCard
                    key={skill.skillId}
                    skill={skill}
                    accentKey={rootId && rootId !== "__unassigned__" ? rootId : skill.tag}
                    categoryLabel={
                      !isLibraryScope && !categoryFiltered
                        ? rootLabel || skillCategoryLabel(skill.tag, categories)
                        : undefined
                    }
                    libraryCategories={libraryCategories}
                    canCategorize={isLibraryScope}
                    loading={mutatingID === skill.skillId}
                    onOpen={() => void openSkill(skill)}
                    onAdd={() => void toggleAdded(skill)}
                    onLike={() => void toggleLiked(skill)}
                    onEdit={() => void openEditor(skill)}
                    onOpenWorkbench={() => openWorkbench(skill)}
                    onSync={() => void synchronizeSkill(skill)}
                    onRestoreBuiltin={() => void handleRestoreBuiltin(skill)}
                    onExportZip={() => void handleExportZip(skill)}
                    onDelete={() => setConfirmDeleteSkill(skill)}
                    onSetLibraryCategory={(catId) => void assignLibraryCategory(skill, catId)}
                  />
                );
              })}
            </div>
          ) : (
            <div className="flex min-h-[200px] flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-[var(--line)] bg-[var(--field-bg)] p-6 text-center">
              <p className="text-sm font-medium text-text-dark">
                {filtersActive
                  ? search.trim()
                    ? `没有找到与“${search.trim()}”相关的技能`
                    : "没有符合筛选条件的技能"
                  : viewMode === "custom"
                    ? "尚未安装通用技能"
                    : viewMode === "favorites"
                      ? "还没有收藏技能"
                      : "当前视图下暂无技能"}
              </p>
              <p className="text-xs text-text-muted">
                {filtersActive
                  ? "换一个关键词或分类，或清除筛选后查看全部。"
                  : viewMode === "favorites"
                    ? "点击技能卡片左下角心形即可收藏常用技能。"
                    : "支持导入本地 Markdown / ZIP 技能包，或从 GitHub 仓库直接拉取安装。"}
              </p>
              <div className="mt-2 flex gap-2">
                {filtersActive ? (
                  <UiButton size="sm" variant="secondary" onClick={resetFilters}>
                    清除筛选
                  </UiButton>
                ) : viewMode === "favorites" ? (
                  <UiButton size="sm" variant="secondary" onClick={() => selectViewMode("all")}>
                    浏览全部技能
                  </UiButton>
                ) : (
                  <UiButton
                    size="sm"
                    variant="primary"
                    icon={<Plus className="size-3.5" />}
                    onClick={() => setInstallOpen(true)}
                  >
                    安装技能
                  </UiButton>
                )}
              </div>
            </div>
          )}

          <footer
            className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--line)] pt-3 text-xs text-text-muted"
            aria-label="分页导航"
          >
            <span>
              共 {total} 个技能 · 第 {page} / {totalPages} 页
            </span>
            <div className="flex items-center gap-2">
              <UiSelect
                aria-label="每页数量"
                value={String(pageSize)}
                className="h-7 w-24 text-xs"
                onChange={(e) => {
                  const nextSize = Number(e.target.value) || 20;
                  setPageSize(nextSize);
                  setPage(1);
                }}
              >
                <option value="20">20 / 页</option>
                <option value="40">40 / 页</option>
                <option value="80">80 / 页</option>
              </UiSelect>
              <UiButton
                size="sm"
                variant="secondary"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                上一页
              </UiButton>
              <UiButton
                size="sm"
                variant="secondary"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              >
                下一页
              </UiButton>
            </div>
          </footer>
        </section>
      </div>

      {/* Create Custom Library Category Modal */}
      <UiModal
        isOpen={categoryEditorOpen}
        title="新建分类"
        onClose={() => setCategoryEditorOpen(false)}
        widthClassName="w-[min(460px,calc(100vw-2rem))]"
        footer={
          <>
            <UiButton size="sm" variant="secondary" onClick={() => setCategoryEditorOpen(false)}>
              取消
            </UiButton>
            <UiButton
              size="sm"
              variant="primary"
              loading={categorySaving}
              disabled={!categoryName.trim()}
              onClick={() => void saveLibraryCategory()}
            >
              创建分类
            </UiButton>
          </>
        }
      >
        <div className="space-y-3">
          {categoryError ? (
            <div role="alert" className="rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-danger">
              {categoryError}
            </div>
          ) : null}
          <div>
            <label htmlFor="skills-library-category-name" className="mb-1 block text-xs font-medium text-text-dark">
              分类名称
            </label>
            <UiInput
              id="skills-library-category-name"
              autoFocus
              maxLength={64}
              value={categoryName}
              placeholder="例如：角色设定、分镜、宣发"
              onChange={(event) => setCategoryName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  void saveLibraryCategory();
                }
              }}
            />
            <span className="mt-1 block text-[11px] text-text-muted">
              最多 64 个字符；名称不能与已有自定义分类重名。
            </span>
          </div>
          <div className="flex items-start gap-2 rounded-lg border border-[var(--line)] bg-[var(--field-bg)] p-3 text-xs text-text-muted">
            <Info className="mt-0.5 size-4 shrink-0 text-accent" />
            <p>
              个人分组仅保存轻量元数据，用于整理本地磁盘技能与画布 Agent 常用工具集。
            </p>
          </div>
        </div>
      </UiModal>

      {/* Confirm Delete Skill */}
      <UiModal
        isOpen={Boolean(confirmDeleteSkill)}
        title={confirmDeleteSkill ? `删除“${confirmDeleteSkill.skillName}”？` : "删除技能"}
        onClose={() => setConfirmDeleteSkill(null)}
        widthClassName="w-[min(420px,calc(100vw-2rem))]"
        footer={
          <>
            <UiButton size="sm" variant="secondary" onClick={() => setConfirmDeleteSkill(null)}>
              取消
            </UiButton>
            <UiButton
              size="sm"
              variant="danger"
              onClick={async () => {
                if (!confirmDeleteSkill) return;
                const target = confirmDeleteSkill;
                setConfirmDeleteSkill(null);
                try {
                  await deleteSkill(target.skillId);
                  setActiveSkill(null);
                  showToast("技能已从本地磁盘移除");
                  reload();
                } catch (error) {
                  showToast(error instanceof Error ? error.message : "技能删除失败");
                }
              }}
            >
              删除技能
            </UiButton>
          </>
        }
      >
        <p className="text-xs leading-5 text-text-muted">
          将从本地技能目录删除该技能文件，操作不可撤销。
        </p>
      </UiModal>

      {/* Confirm Delete Category */}
      <UiModal
        isOpen={Boolean(confirmDeleteCategory)}
        title={confirmDeleteCategory ? `删除分类“${confirmDeleteCategory.name}”？` : "删除分类"}
        onClose={() => setConfirmDeleteCategory(null)}
        widthClassName="w-[min(420px,calc(100vw-2rem))]"
        footer={
          <>
            <UiButton size="sm" variant="secondary" onClick={() => setConfirmDeleteCategory(null)}>
              取消
            </UiButton>
            <UiButton
              size="sm"
              variant="danger"
              onClick={async () => {
                if (!confirmDeleteCategory) return;
                const target = confirmDeleteCategory;
                setConfirmDeleteCategory(null);
                try {
                  await deleteSkillLibraryCategory(target.id);
                  if (libraryCategoryId === target.id) setLibraryCategoryId("all");
                  showToast("分类已删除，本地技能文件不受影响");
                  reload();
                } catch (error) {
                  showToast(error instanceof Error ? error.message : "分类删除失败");
                }
              }}
            >
              删除分类
            </UiButton>
          </>
        }
      >
        <p className="text-xs leading-5 text-text-muted">
          删除分类只会解除技能与该分类的关联，不会删除磁盘上的技能包文件。
        </p>
      </UiModal>

      <SkillDetailModal
        skill={activeSkill}
        loading={detailLoading}
        mutating={Boolean(activeSkill && mutatingID === activeSkill.skillId)}
        categories={categories}
        onClose={() => setActiveSkill(null)}
        onAdd={(skill) => void toggleAdded(skill)}
        onLike={(skill) => void toggleLiked(skill)}
        onEdit={(skill) => void openEditor(skill)}
        onOpenWorkbench={openWorkbench}
        onSync={(skill) => void synchronizeSkill(skill)}
        onRestoreBuiltin={(skill) => void handleRestoreBuiltin(skill)}
      />

      <SkillInstallModal
        open={installOpen}
        onClose={() => setInstallOpen(false)}
        onInstalled={(skill) => {
          setInstallOpen(false);
          setActiveSkill(skill);
          showToast("技能已安装至本地磁盘");
          reload();
        }}
        onManualCreate={() => {
          setInstallOpen(false);
          void openEditor();
        }}
      />

      <SkillRecommendationsModal
        open={recommendationsOpen}
        onClose={() => setRecommendationsOpen(false)}
        onInstalled={(installed) => {
          if (installed.length) {
            reload();
          }
        }}
      />

      <SkillEditorDrawer
        open={editorOpen}
        skill={editingSkill}
        onClose={() => setEditorOpen(false)}
        onOpenWorkbench={(skill) => openWorkbench(skill)}
        onSaved={(skill) => {
          setEditorOpen(false);
          setEditingSkill(null);
          setActiveSkill(skill);
          showToast(editingSkill ? "技能已更新" : "技能已创建并写入本地磁盘");
          reload();
        }}
      />

      <SkillWorkbenchModal
        open={Boolean(workbenchSkillId)}
        skillId={workbenchSkillId}
        onClose={() => setWorkbenchSkillId("")}
        onSaved={() => reload()}
      />
    </div>
  );
}

function SkillCard({
  skill,
  accentKey,
  categoryLabel,
  libraryCategories,
  canCategorize,
  loading,
  onOpen,
  onAdd,
  onLike,
  onEdit,
  onOpenWorkbench,
  onSync,
  onRestoreBuiltin,
  onExportZip,
  onDelete,
  onSetLibraryCategory,
}: {
  skill: Skill;
  accentKey: string;
  categoryLabel?: string;
  libraryCategories: SkillLibraryCategory[];
  canCategorize: boolean;
  loading: boolean;
  onOpen: () => void;
  onAdd: () => void;
  onLike: () => void;
  onEdit: () => void;
  onOpenWorkbench: () => void;
  onSync: () => void;
  onRestoreBuiltin: () => void;
  onExportZip: () => void;
  onDelete: () => void;
  onSetLibraryCategory: (categoryId: string) => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<{ top: number; left: number } | null>(null);
  const [categoryMenuOpen, setCategoryMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const menuPortalRef = useRef<HTMLDivElement | null>(null);
  const catMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menuOpen && !categoryMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (
        menuOpen &&
        menuRef.current &&
        !menuRef.current.contains(target) &&
        (!menuPortalRef.current || !menuPortalRef.current.contains(target))
      ) {
        setMenuOpen(false);
      }
      if (categoryMenuOpen && catMenuRef.current && !catMenuRef.current.contains(target)) {
        setCategoryMenuOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [menuOpen, categoryMenuOpen]);

  const currentLibraryCategory = libraryCategories.find(
    (category) => category.id === skill.libraryCategoryId,
  );
  const libraryCategoryLabel =
    currentLibraryCategory?.name || (skill.libraryCategoryId ? "已归类" : "未分类");
  const workbenchLabel = skill.sourceType === "github" ? "在工作台查看" : "在工作台编辑";
  const likeLabel = skill.isLike ? `取消收藏 ${skill.skillName}` : `收藏 ${skill.skillName}`;

  return (
    <article
      className={`skill-tile${skill.isAdded ? " is-added" : ""}`}
      data-accent={skillAccent(accentKey)}
    >
      <div className="skill-tile-head">
        <span className="skill-tile-glyph" aria-hidden="true">
          {skillGlyph(skill.skillName)}
        </span>
        <div className="skill-tile-heading">
          <h3 className="skill-tile-name">
            <button type="button" className="skill-tile-open" title={skill.skillName} onClick={onOpen}>
              <span className="line-clamp-2">{skill.skillName}</span>
            </button>
          </h3>
          <div className="skill-tile-byline">
            <span className="truncate font-mono text-[10.5px]" title={`Skill ID: ${skill.skillId}`}>
              {skill.skillId}
            </span>
            <span className="skill-tile-chip">
              {skill.isBuiltin ? "内置专用" : `${skillSourceLabel(skill.sourceType)} · 手动调用`}
            </span>
            <span className="skill-tile-chip font-mono">v{skill.version || "1.0.0"}</span>
            {skill.isOverridden ? (
              <span className="skill-tile-chip border-warning/40 text-warning" title="默认运行使用系统原版，手动选择时使用本地覆写">
                本地覆写
              </span>
            ) : null}
            {canCategorize ? (
              <div ref={catMenuRef} className="relative">
                <button
                  type="button"
                  className="skill-tile-chip cursor-pointer hover:border-text-muted hover:text-text-dark"
                  aria-label={`设置技能分类，当前为${libraryCategoryLabel}`}
                  title="设置技能库分类"
                  disabled={loading}
                  onClick={() => setCategoryMenuOpen((v) => !v)}
                >
                  <FolderInput className="size-3" aria-hidden="true" />
                  <span>{libraryCategoryLabel}</span>
                  <ChevronDown className="size-3" aria-hidden="true" />
                </button>
                {categoryMenuOpen ? (
                  <div
                    role="menu"
                    className="absolute left-0 top-full z-30 mt-1 min-w-[140px] rounded-lg border border-[var(--line)] bg-[var(--panel-bg)] p-1 shadow-xl"
                  >
                    <button
                      type="button"
                      role="menuitem"
                      className="flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left text-xs text-text-dark hover:bg-[var(--hover)]"
                      onClick={() => {
                        setCategoryMenuOpen(false);
                        onSetLibraryCategory("");
                      }}
                    >
                      <span>未分类</span>
                      {!skill.libraryCategoryId ? <Check className="size-3 text-accent" /> : null}
                    </button>
                    {libraryCategories.map((cat) => (
                      <button
                        key={cat.id}
                        type="button"
                        role="menuitem"
                        className="flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left text-xs text-text-dark hover:bg-[var(--hover)]"
                        onClick={() => {
                          setCategoryMenuOpen(false);
                          onSetLibraryCategory(cat.id);
                        }}
                      >
                        <span className="truncate">{cat.name}</span>
                        {skill.libraryCategoryId === cat.id ? (
                          <Check className="size-3 text-accent" />
                        ) : null}
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : categoryLabel ? (
              <span className="skill-tile-chip">{categoryLabel}</span>
            ) : null}
            {skill.isPrivate && !skill.isBuiltin ? (
              <span title="本地私有技能" role="img" aria-label="本地私有技能">
                <Lock className="size-3 text-text-subtle" aria-hidden="true" />
              </span>
            ) : null}
          </div>
        </div>
      </div>

      <p className="skill-tile-description">{skill.description || "暂无技能简介"}</p>

      <div className="skill-tile-footer">
        <button
          type="button"
          disabled={loading}
          className="skill-tile-stat is-like"
          aria-pressed={skill.isLike}
          aria-label={likeLabel}
          title={likeLabel}
          onClick={onLike}
        >
          <Heart className={`size-3.5 ${skill.isLike ? "fill-current text-danger" : ""}`} aria-hidden="true" />
        </button>

        <span
          className="skill-tile-stat text-text-muted"
          title={`包含 ${skill.fileCount} 个文件，总大小 ${formatSkillBytes(skill.totalBytes)}`}
        >
          <FileArchive className="size-3.5" aria-hidden="true" />
          <span>
            {skill.fileCount} 个文件 · {formatSkillBytes(skill.totalBytes)}
          </span>
        </span>

        <div className="ml-auto flex items-center gap-1" ref={menuRef}>
          <UiIconButton
            size="sm"
            aria-label={`${workbenchLabel}：${skill.skillName}`}
            title={workbenchLabel}
            onClick={onOpenWorkbench}
          >
            {skill.sourceType === "github" ? <Code2 className="size-3.5" /> : <Pencil className="size-3.5" />}
          </UiIconButton>

          <div className="relative">
            <UiIconButton
              size="sm"
              aria-label={`${skill.skillName} 更多操作`}
              title="更多操作"
              onClick={(event) => {
                const rect = event.currentTarget.getBoundingClientRect();
                const menuWidth = 176;
                const menuHeight = 188;
                const spaceBelow = window.innerHeight - rect.bottom;
                const top = spaceBelow >= menuHeight + 12 ? rect.bottom + 6 : Math.max(8, rect.top - menuHeight - 6);
                const left = Math.max(8, Math.min(window.innerWidth - menuWidth - 8, rect.right - menuWidth));
                setMenuPos({ top, left });
                setMenuOpen((v) => !v);
              }}
            >
              <MoreHorizontal className="size-3.5" />
            </UiIconButton>
            {menuOpen && typeof document !== "undefined"
              ? createPortal(
                  <div
                    ref={menuPortalRef}
                    role="menu"
                    style={{ top: menuPos?.top ?? 120, left: menuPos?.left ?? 120, zIndex: 'var(--z-dialog-popover, 14500)' }}
                    className="fixed min-w-[172px] rounded-[var(--r-md)] border border-[var(--line-strong)] bg-elevated p-1 shadow-[var(--shadow-float)]"
                  >
                    <button
                      type="button"
                      role="menuitem"
                      className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left text-xs text-text-dark hover:bg-[var(--hover)]"
                      onClick={() => {
                        setMenuOpen(false);
                        onOpen();
                      }}
                    >
                      查看详情
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left text-xs text-text-dark hover:bg-[var(--hover)]"
                      onClick={() => {
                        setMenuOpen(false);
                        onOpenWorkbench();
                      }}
                    >
                      {workbenchLabel}
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left text-xs text-text-dark hover:bg-[var(--hover)]"
                      onClick={() => {
                        setMenuOpen(false);
                        onExportZip();
                      }}
                    >
                      <Download className="size-3.5" />
                      导出 ZIP
                    </button>
                    {skill.isOverridden ? (
                      <button
                        type="button"
                        role="menuitem"
                        disabled={loading}
                        className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left text-xs text-warning hover:bg-warning/15"
                        onClick={() => {
                          setMenuOpen(false);
                          onRestoreBuiltin();
                        }}
                      >
                        <RotateCcw className="size-3.5" />
                        恢复内置默认
                      </button>
                    ) : null}
                    {skill.isOwner ? (
                      <>
                        <button
                          type="button"
                          role="menuitem"
                          className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left text-xs text-text-dark hover:bg-[var(--hover)]"
                          onClick={() => {
                            setMenuOpen(false);
                            onEdit();
                          }}
                        >
                          编辑技能信息
                        </button>
                        {skill.sourceType === "github" ? (
                          <button
                            type="button"
                            role="menuitem"
                            className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left text-xs text-text-dark hover:bg-[var(--hover)]"
                            onClick={() => {
                              setMenuOpen(false);
                              onSync();
                            }}
                          >
                            同步 GitHub
                          </button>
                        ) : null}
                        <div className="my-1 h-px bg-[var(--line)]" />
                        <button
                          type="button"
                          role="menuitem"
                          className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left text-xs text-danger hover:bg-danger/15"
                          onClick={() => {
                            setMenuOpen(false);
                            onDelete();
                          }}
                        >
                          删除技能
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        role="menuitem"
                        disabled={loading}
                        className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left text-xs text-text-dark hover:bg-[var(--hover)]"
                        onClick={() => {
                          setMenuOpen(false);
                          onAdd();
                        }}
                      >
                        {skill.isAdded ? "移出我的分类库" : "加入我的分类库"}
                      </button>
                    )}
                  </div>,
                  document.body,
                )
              : null}
          </div>
        </div>
      </div>

      {skill.isOverridden ? (
        <div className="skill-tile-corner">
          <button
            type="button"
            disabled={loading}
            onClick={onRestoreBuiltin}
            aria-label={`恢复内置默认 ${skill.skillName}`}
            title="删除本地覆写文件，恢复系统内置默认版本"
            className="inline-flex h-6 items-center gap-1 rounded-md border border-warning/40 bg-warning/10 px-2 text-[11px] font-medium text-warning transition-colors hover:bg-warning/20"
          >
            {loading ? (
              <LoaderCircle className="size-3 animate-spin" aria-hidden="true" />
            ) : (
              <RotateCcw className="size-3" aria-hidden="true" />
            )}
            <span>恢复内置默认</span>
          </button>
        </div>
      ) : skill.isOwner ? (
        <div className="skill-tile-corner">
          <span
            className="inline-flex h-6 items-center rounded-md bg-[var(--field-bg)] px-2 text-[11px] font-medium text-text-muted"
            title="本地导入或 GitHub 安装的扩展技能"
          >
            {skill.sourceType === "github" ? "GitHub" : "本地"}
          </span>
        </div>
      ) : (
        <div className="skill-tile-corner">
          <span
            className="inline-flex h-6 items-center rounded-md bg-[var(--field-bg)] px-2 text-[11px] font-medium text-text-muted"
            title="系统磁盘内置核心技能"
          >
            内置
          </span>
        </div>
      )}
    </article>
  );
}

export default SkillsPage;
