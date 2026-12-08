import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Blocks, Check, FileArchive, LoaderCircle, Plus, Search } from "lucide-react";
import { UiButton, UiInput, UiModal, UiSegmented } from "@/components/ui";
import { fallbackSkillCategories } from "../domain/skillCatalogMeta";
import { formatSkillBytes } from "../domain/skillWorkbenchModel";
import {
  SKILL_SELECTION_LIMIT,
  addSkill,
  curationIcon,
  effectiveCurationRoot,
  listSkillLibraryCategories,
  listSkills,
  matchesCuration,
  useSkillCuration,
  useSqiSkillStore,
} from "../domain/sqiSkillStore";
import type { Skill, SkillCategory, SkillLibraryCategory } from "../domain/types";

export type SkillLibraryTab = "enabled" | "installed" | "market";

export interface CanvasAgentSkillLibraryModalProps {
  open: boolean;
  onClose: () => void;
  selectedSkillIds: readonly string[];
  onToggleSkill: (skillId: string) => void;
  onInstallSkill?: (skill: Skill) => Promise<void>;
  nodeRunPurpose?: "生成" | "润色";
  onClearSelection?: () => void;
}

export function CanvasAgentSkillLibraryModal({
  open,
  onClose,
  selectedSkillIds,
  onToggleSkill,
  onInstallSkill,
  nodeRunPurpose,
  onClearSelection,
}: CanvasAgentSkillLibraryModalProps) {
  const storeState = useSqiSkillStore();
  const curationState = useSkillCuration(open);

  const [tab, setTab] = useState<SkillLibraryTab>(nodeRunPurpose ? "installed" : "market");
  const [platformCategory, setPlatformCategory] = useState("");
  const [category, setCategory] = useState("all");
  const [libraryCategoryId, setLibraryCategoryId] = useState("all");
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [installedSkills, setInstalledSkills] = useState<Skill[]>([]);
  const [marketSkills, setMarketSkills] = useState<Skill[]>([]);
  const [categories, setCategories] = useState<SkillCategory[]>(fallbackSkillCategories);
  const [libraryCategories, setLibraryCategories] = useState<SkillLibraryCategory[]>([]);
  const listRef = useRef<HTMLDivElement>(null);

  const selectedCount = selectedSkillIds.length;
  const selectedLabel = "已选择";

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    setLoadError(false);
    Promise.all([
      listSkills({ scope: "mine", page: 1, pageSize: Number.MAX_SAFE_INTEGER }),
      listSkills({ scope: "public", page: 1, pageSize: Number.MAX_SAFE_INTEGER }),
      listSkillLibraryCategories("mine"),
    ])
      .then(([mineRes, pubRes, libCatRes]) => {
        setInstalledSkills(mineRes.skills);
        setMarketSkills(pubRes.skills);
        if (pubRes.categories.length) setCategories(pubRes.categories);
        setLibraryCategories(libCatRes.categories);
      })
      .catch(() => setLoadError(true))
      .finally(() => {
        setLoading(false);
      });
  }, [open, storeState.revision]);

  useEffect(() => {
    if (listRef.current) listRef.current.scrollTop = 0;
  }, [category, libraryCategoryId, search, tab, platformCategory]);

  const librarySource = useMemo(
    () =>
      tab === "enabled"
        ? installedSkills.filter((skill) => selectedSkillIds.includes(skill.skillId))
        : installedSkills,
    [installedSkills, selectedSkillIds, tab],
  );

  const libraryCategoryCounts = useMemo(() => {
    const counts = new Map<string, number>();
    librarySource.forEach((skill) => {
      const catId = skill.libraryCategoryId || "__uncategorized__";
      counts.set(catId, (counts.get(catId) || 0) + 1);
    });
    return counts;
  }, [librarySource]);

  const visibleSkills = useMemo(() => {
    const keyword = search.trim().toLocaleLowerCase("zh-CN");
    const source = tab === "market" ? marketSkills : librarySource;
    return source.filter((skill) => {
      if (tab === "market" && !matchesCuration(skill, curationState.curation, platformCategory)) {
        return false;
      }
      if (tab === "market" && category !== "all" && skill.tag !== category) return false;
      if (tab !== "market") {
        if (libraryCategoryId === "__uncategorized__" && skill.libraryCategoryId) return false;
        if (
          libraryCategoryId !== "all" &&
          libraryCategoryId !== "__uncategorized__" &&
          skill.libraryCategoryId !== libraryCategoryId
        ) {
          return false;
        }
      }
      if (!keyword) return true;
      return `${skill.skillName} ${skill.description || ""} ${skill.instruction || ""} ${skill.extraInfo || ""} ${skill.effectiveUser?.name || ""} ${categories.find((item) => item.value === skill.tag)?.label || ""}`
        .toLocaleLowerCase("zh-CN")
        .includes(keyword);
    });
  }, [
    categories,
    category,
    curationState.curation,
    libraryCategoryId,
    librarySource,
    marketSkills,
    platformCategory,
    search,
    tab,
  ]);

  const handleInstall = async (skill: Skill) => {
    if (onInstallSkill) {
      await onInstallSkill(skill);
    } else {
      await addSkill(skill.skillId);
    }
  };

  const changeTab = (next: SkillLibraryTab) => {
    setTab(next);
    setLibraryCategoryId("all");
    setCategory("all");
    setPlatformCategory("");
  };

  return (
    <UiModal
      isOpen={open}
      title={nodeRunPurpose ? `选择本次${nodeRunPurpose}技能` : "选择本轮助手技能"}
      onClose={onClose}
      widthClassName="w-[min(1080px,calc(100vw-2rem))]"
    >
      <div className="grid min-h-[540px] grid-cols-1 gap-4 md:grid-cols-[200px_minmax(0,1fr)]">
        <aside className="flex flex-col gap-3 border-r border-[var(--line)] pr-3" aria-label="技能分类导航">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-2.5 size-3.5 text-text-subtle" />
            <UiInput
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索技能…"
              aria-label="搜索技能"
              className="h-8 pl-8 text-xs"
            />
          </div>

          <UiSegmented
            size="sm"
            aria-label="技能范围视图"
            value={tab}
            onChange={(val) => changeTab(val)}
            options={[
              { value: "enabled", label: `${selectedLabel} (${selectedCount})` },
              { value: "installed", label: "已安装" },
              { value: "market", label: "全部技能" },
            ]}
          />

          <nav className="ui-scrollbar flex-1 space-y-3 overflow-y-auto pr-1 text-xs">
            {tab === "market" && curationState.curation?.enabled ? (
              <div className="space-y-1" role="group" aria-label="平台策展分类">
                <div className="px-2 text-[11px] font-semibold text-text-subtle">平台分类</div>
                <SidebarTabButton
                  active={!platformCategory}
                  label="全部分类"
                  count={marketSkills.length}
                  onClick={() => setPlatformCategory("")}
                />
                <SidebarTabButton
                  active={platformCategory === "__uncategorized__"}
                  label="未细分"
                  onClick={() => setPlatformCategory("__uncategorized__")}
                />
                {(curationState.curation.roots || []).map((root) => {
                  const Icon = curationIcon(root.iconKey);
                  const children =
                    curationState.curation?.categories.filter((item) => item.rootTag === root.id) || [];
                  return (
                    <div key={root.id} className="space-y-0.5">
                      <SidebarTabButton
                        active={platformCategory === `root:${root.id}`}
                        icon={<Icon className="size-3.5" />}
                        label={root.name}
                        onClick={() => setPlatformCategory(`root:${root.id}`)}
                      />
                      {children.map((child) => (
                        <SidebarTabButton
                          key={child.id}
                          nested
                          active={platformCategory === child.id}
                          label={child.name}
                          onClick={() => setPlatformCategory(child.id)}
                        />
                      ))}
                    </div>
                  );
                })}
              </div>
            ) : null}

            {tab !== "market" ? (
              <div className="space-y-1" role="group" aria-label="我的技能库分类">
                <div className="px-2 text-[11px] font-semibold text-text-subtle">我的分类</div>
                <SidebarTabButton
                  active={libraryCategoryId === "all"}
                  label="全部"
                  count={librarySource.length}
                  onClick={() => setLibraryCategoryId("all")}
                />
                <SidebarTabButton
                  active={libraryCategoryId === "__uncategorized__"}
                  label="未分类"
                  count={libraryCategoryCounts.get("__uncategorized__") || 0}
                  onClick={() => setLibraryCategoryId("__uncategorized__")}
                />
                {libraryCategories.map((item) => (
                  <SidebarTabButton
                    key={item.id}
                    active={libraryCategoryId === item.id}
                    label={item.name}
                    count={libraryCategoryCounts.get(item.id) || 0}
                    onClick={() => setLibraryCategoryId(item.id)}
                  />
                ))}
              </div>
            ) : null}
          </nav>
        </aside>

        <div className="flex min-h-0 flex-col gap-3">
          <header className="flex items-center justify-between gap-3 border-b border-[var(--line)] pb-2.5">
            <div className="text-xs font-medium text-text-muted">
              {tab === "enabled"
                ? `${selectedLabel} ${selectedCount} 个技能`
                : tab === "installed"
                  ? `已安装 ${installedSkills.length} 个技能`
                  : `本地磁盘共 ${marketSkills.length} 个技能`}
            </div>
            <button
              type="button"
              onClick={() => changeTab("enabled")}
              className="rounded-full border border-[var(--line)] bg-[var(--field-bg)] px-3 py-1 text-xs text-text-dark hover:bg-[var(--hover)]"
              aria-label={`${selectedLabel} ${selectedCount} / ${SKILL_SELECTION_LIMIT}`}
            >
              {selectedLabel} <strong>{selectedCount}</strong>
              <span className="text-text-muted"> / {SKILL_SELECTION_LIMIT}</span>
            </button>
          </header>

          <div
            ref={listRef}
            className="ui-scrollbar grid min-h-0 flex-1 grid-cols-1 gap-3 overflow-y-auto pr-1 sm:grid-cols-2 lg:grid-cols-3"
            aria-label="技能列表"
          >
            {visibleSkills.map((skill) => {
              const selected = selectedSkillIds.includes(skill.skillId);
              const canSelect = selectedCount < SKILL_SELECTION_LIMIT || selected;
              const rootLabel = curationState.curation?.enabled
                ? curationState.curation.roots?.find(
                    (root) => root.id === effectiveCurationRoot(skill, curationState.curation!),
                  )?.name
                : undefined;
              const catLabel =
                rootLabel || categories.find((c) => c.value === skill.tag)?.label || "其他工具";

              return (
                <article
                  key={skill.skillId}
                  className={`flex flex-col justify-between gap-2 rounded-xl border p-3.5 transition-colors ${
                    selected
                      ? "border-accent bg-accent/10"
                      : "border-[var(--line)] bg-[var(--field-bg)] hover:border-text-muted"
                  }`}
                >
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="rounded bg-white/5 px-2 py-0.5 text-[10px] text-text-muted">
                        {catLabel}
                      </span>
                      {skill.isAdded || skill.isOwner ? (
                        <UiButton
                          size="sm"
                          variant={selected ? "primary" : "secondary"}
                          disabled={!canSelect}
                          aria-pressed={selected}
                          onClick={() => onToggleSkill(skill.skillId)}
                        >
                          {selected ? (
                            <>
                              <Check className="size-3" />
                              {selectedLabel}
                            </>
                          ) : (
                            "选择"
                          )}
                        </UiButton>
                      ) : (
                        <UiButton
                          size="sm"
                          variant="secondary"
                          icon={<Plus className="size-3" />}
                          onClick={() => void handleInstall(skill)}
                        >
                          加入
                        </UiButton>
                      )}
                    </div>
                    <h3 className="line-clamp-1 text-xs font-semibold text-text-dark" title={skill.skillName}>
                      {skill.skillName}
                    </h3>
                    <p className="line-clamp-3 text-[11px] leading-4 text-text-muted">
                      {skill.description || "暂无简介"}
                    </p>
                  </div>

                  <div className="flex items-center justify-between border-t border-[var(--line)] pt-2 text-[11px] text-text-subtle">
                    <span className="truncate">{skill.effectiveUser?.name || "系统内置"}</span>
                    <span className="inline-flex items-center gap-1">
                      <FileArchive className="size-3" />
                      {skill.fileCount} 文件 · {formatSkillBytes(skill.totalBytes)}
                    </span>
                  </div>
                </article>
              );
            })}

            {loading && visibleSkills.length === 0 ? (
              <div className="col-span-full flex items-center justify-center gap-2 py-16 text-xs text-text-muted">
                <LoaderCircle className="size-4 animate-spin" />
                正在加载技能…
              </div>
            ) : null}

            {loadError ? <p role="alert" className="col-span-full p-2 text-xs text-red-400">技能列表读取失败，请关闭后重试。</p> : null}
            {!loading && !loadError && visibleSkills.length === 0 ? (
              <div className="col-span-full flex flex-col items-center justify-center gap-2 py-16 text-xs text-text-muted">
                <Blocks className="size-6 opacity-60" />
                <span>
                  {tab === "enabled"
                    ? "本次尚未选择技能"
                    : tab === "installed"
                      ? "没有匹配的已安装技能"
                      : "没有匹配的磁盘技能"}
                </span>
                {tab !== "market" ? (
                  <UiButton size="sm" variant="secondary" onClick={() => changeTab("market")}>
                    浏览全部技能
                  </UiButton>
                ) : null}
              </div>
            ) : null}
          </div>

          <footer className="flex items-center justify-between border-t border-[var(--line)] pt-2 text-[11px] text-text-subtle">
            <span>共显示 {visibleSkills.length} 个技能</span>
            <span>本次仅执行所选技能。留空时按当前任务的默认方式运行。</span>
            {onClearSelection && selectedCount > 0 ? (
              <UiButton size="sm" variant="secondary" onClick={onClearSelection}>清空选择</UiButton>
            ) : null}
          </footer>
        </div>
      </div>
    </UiModal>
  );
}

function SidebarTabButton({
  active,
  nested = false,
  icon,
  label,
  count,
  onClick,
}: {
  active: boolean;
  nested?: boolean;
  icon?: ReactNode;
  label: string;
  count?: number;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`flex h-7 w-full items-center justify-between gap-2 rounded-md px-2 text-left text-xs transition-colors ${
        nested ? "pl-6 text-[11px]" : ""
      } ${
        active
          ? "bg-accent/15 font-semibold text-text-dark"
          : "text-text-muted hover:bg-[var(--hover)] hover:text-text-dark"
      }`}
    >
      <span className="flex min-w-0 items-center gap-1.5">
        {icon}
        <span className="truncate">{label}</span>
      </span>
      {typeof count === "number" ? <span className="font-mono text-[10px] opacity-70">{count}</span> : null}
    </button>
  );
}
