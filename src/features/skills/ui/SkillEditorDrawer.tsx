import { useEffect, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { Code2, Minus, PenLine, Plus, Save, X } from "lucide-react";
import {
  UiButton,
  UiField,
  UiIconButton,
  UiInput,
  UiSelect,
  UiSwitch,
  UiTextArea,
} from "@/components/ui";
import { useChatModelCatalog } from "@/features/canvas/application/chatModelCatalog";
import { fallbackSkillCategories } from "../domain/skillCatalogMeta";
import {
  createSkill,
  generateSkillDraft,
  updateSkill,
} from "../domain/sqiSkillStore";
import type {
  Skill,
  SkillInfoInput,
  SkillMutationInput,
  SkillShowcaseMedia,
} from "../domain/types";

export interface SkillEditorDrawerProps {
  open: boolean;
  skill: Skill | null;
  onClose: () => void;
  onSaved: (skill: Skill) => void;
  onOpenWorkbench?: (skill: Skill) => void;
  admin?: { save: (skillId: string, input: SkillInfoInput) => Promise<{ skill: Skill }> };
}

export function SkillEditorDrawer({
  open,
  skill,
  onClose,
  onSaved,
  onOpenWorkbench,
  admin,
}: SkillEditorDrawerProps) {
  const [skillName, setSkillName] = useState("");
  const [tag, setTag] = useState("creative");
  const [description, setDescription] = useState("");
  const [instruction, setInstruction] = useState("");
  const [markdownUrl, setMarkdownUrl] = useState("");
  const [isPublic, setIsPublic] = useState(true);
  const [showcaseMedia, setShowcaseMedia] = useState<SkillShowcaseMedia[]>([]);
  const [extraInfo, setExtraInfo] = useState("");
  const [draftIdea, setDraftIdea] = useState("");
  const [draftModelId, setDraftModelId] = useState("");
  const draftModels = useChatModelCatalog().filter((model) => model.usable);
  const [drafting, setDrafting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");
  const [statusMessage, setStatusMessage] = useState("");

  const isPackageSkill = Boolean(
    skill &&
      ((skill.fileCount && skill.fileCount > 1) ||
        (skill.sourceType !== "markdown" && skill.sourceType !== "" && skill.sourceType !== "builtin")),
  );
  const infoOnly = Boolean(admin);

  useEffect(() => {
    if (!open) return;
    setSkillName(skill?.skillName || "");
    setTag(skill?.tag || "creative");
    setDescription(skill?.description || "");
    setInstruction(skill?.instruction || "");
    setMarkdownUrl(skill?.markdownUrl || skill?.sourceUrl || "");
    setIsPublic(skill ? !skill.isPrivate : true);
    setShowcaseMedia(skill?.showcaseMedia ? [...skill.showcaseMedia] : []);
    setExtraInfo(skill?.extraInfo || "");
    setDraftIdea("");
    setDirty(false);
    setConfirmDiscardOpen(false);
    setErrorMessage("");
    setStatusMessage("");
  }, [open, skill]);

  if (!open || typeof document === "undefined") return null;

  const requestClose = () => {
    if (!dirty) {
      onClose();
      return;
    }
    setConfirmDiscardOpen(true);
  };

  const handleDraftFromIdea = async () => {
    const idea = draftIdea.trim();
    if (!idea) {
      setErrorMessage("请先描述你想沉淀的技能想法");
      return;
    }
    setDrafting(true);
    setErrorMessage("");
    setStatusMessage("");
    try {
      const draft = await generateSkillDraft(idea, draftModelId);
      if (draft.skillName) setSkillName(draft.skillName);
      if (draft.description) setDescription(draft.description);
      if (draft.instruction) setInstruction(draft.instruction);
      if (draft.tag) setTag(draft.tag);
      setDirty(true);
      setStatusMessage("草稿已生成，请检查并调整后保存");
    } catch (error) {
      setErrorMessage(error instanceof Error ? `起草失败：${error.message}` : "起草失败");
    } finally {
      setDrafting(false);
    }
  };

  const handleSubmit = async (event?: FormEvent) => {
    event?.preventDefault();
    setErrorMessage("");
    setStatusMessage("");
    if (!skillName.trim()) {
      setErrorMessage("请填写技能名称");
      return;
    }
    if (!description.trim()) {
      setErrorMessage("请填写技能简介");
      return;
    }
    if (!isPackageSkill && !infoOnly && !instruction.trim()) {
      setErrorMessage("请填写技能指令");
      return;
    }

    setSaving(true);
    try {
      const input: SkillMutationInput = {
        skillName: skillName.trim(),
        description: description.trim(),
        instruction: instruction.trim(),
        tag,
        isPrivate: !isPublic,
        markdownUrl: markdownUrl.trim(),
        showcaseMedia: showcaseMedia
          .filter((item) => item.showcaseUrl.trim())
          .map((item) => ({
            type: item.type,
            showcaseUri: item.showcaseUri || "",
            showcaseUrl: item.showcaseUrl.trim(),
          })),
        extraInfo: extraInfo.trim(),
      };

      const result =
        admin && skill
          ? await admin.save(skill.skillId, {
              skillName: input.skillName,
              description: input.description,
              tag: input.tag,
              markdownUrl: input.markdownUrl,
              showcaseMedia: input.showcaseMedia,
              extraInfo: input.extraInfo,
            })
          : skill
            ? await updateSkill(skill.skillId, input)
            : await createSkill(input);

      setDirty(false);
      onSaved(result.skill);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "技能保存失败");
    } finally {
      setSaving(false);
    }
  };

  const addMediaRow = () => {
    if (showcaseMedia.length >= 8) return;
    setShowcaseMedia((prev) => [...prev, { type: "image", showcaseUri: "", showcaseUrl: "" }]);
    setDirty(true);
  };

  const updateMediaRow = (index: number, patch: Partial<SkillShowcaseMedia>) => {
    setShowcaseMedia((prev) => prev.map((item, idx) => (idx === index ? { ...item, ...patch } : item)));
    setDirty(true);
  };

  const removeMediaRow = (index: number) => {
    setShowcaseMedia((prev) => prev.filter((_, idx) => idx !== index));
    setDirty(true);
  };

  const title = admin ? "编辑技能信息" : skill ? "编辑技能" : "创建技能";

  return createPortal(
    <div
      data-ui-modal="true"
      className="ui-modal-layer canvas-themed-surface nokey nodrag nopan fixed inset-0 flex justify-end"
      style={{ zIndex: 14300 }}
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="ui-scrim" data-visible="true" onClick={requestClose} />
      <aside
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="relative z-10 flex h-full w-[min(720px,100vw)] flex-col border-l border-[var(--line)] bg-[var(--panel-bg)] shadow-2xl"
      >
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--line)] px-5 py-3.5">
          <div className="min-w-0">
            <h2 className="truncate text-base font-semibold text-text-dark">{title}</h2>
          </div>
          <div className="flex items-center gap-2">
            <UiButton
              variant="primary"
              size="sm"
              loading={saving}
              icon={<Save className="size-3.5" />}
              onClick={() => void handleSubmit()}
            >
              保存技能
            </UiButton>
            <UiIconButton size="sm" aria-label="关闭抽屉" onClick={requestClose}>
              <X className="size-4" />
            </UiIconButton>
          </div>
        </header>

        <form className="ui-scrollbar min-h-0 flex-1 space-y-4 overflow-y-auto p-5" onSubmit={(e) => void handleSubmit(e)}>
          {errorMessage ? (
            <div role="alert" className="rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-danger">
              {errorMessage}
            </div>
          ) : null}
          {statusMessage ? (
            <div role="status" className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">
              {statusMessage}
            </div>
          ) : null}

          {!infoOnly && !isPackageSkill ? (
            <section className="rounded-xl border border-[var(--line)] bg-[var(--field-bg)] p-3.5" aria-label="AI 起草">
              <div className="mb-2 flex items-center gap-2 text-xs font-semibold text-text-dark">
                <PenLine className="size-3.5 text-accent" />
                <span>AI 起草</span>
                <span className="font-normal text-text-muted">描述想法，一键生成名称、简介与指令草稿（可再编辑）</span>
              </div>
              <UiTextArea
                value={draftIdea}
                onChange={(e) => setDraftIdea(e.target.value)}
                rows={3}
                maxLength={2000}
                disabled={drafting}
                aria-label="技能想法描述"
                placeholder="例如：我要一个竖屏短剧分镜技能——输入剧本段落，输出按景别排列的分镜表，每个镜头包含画面、台词、时长与转场…"
                className="text-xs"
              />
              <div className="mt-2 flex items-center justify-between gap-2">
                <UiSelect aria-label="起草模型" value={draftModelId} disabled={drafting} onChange={(event) => setDraftModelId(event.target.value)}>
                  <option value="">{draftModels.length ? "选择起草模型" : "暂无可用模型"}</option>
                  {draftModels.map((model) => <option key={model.id} value={model.id}>{model.modelLabel} · {model.providerLabel}</option>)}
                </UiSelect>
                <UiButton
                  type="button"
                  variant="secondary"
                  size="sm"
                  loading={drafting}
                  disabled={!draftIdea.trim()}
                  icon={<PenLine className="size-3.5" />}
                  onClick={() => void handleDraftFromIdea()}
                >
                  生成草稿
                </UiButton>
              </div>
            </section>
          ) : isPackageSkill ? (
            <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--line)] bg-[var(--field-bg)] p-3.5 text-xs text-text-muted">
              <p className="min-w-0 flex-1 leading-5">
                这是多文件技能包。这里仅编辑名称、简介、分类和展示信息；正文与附属文件请在技能 IDE 工作台中修改。
              </p>
              {skill && onOpenWorkbench ? (
                <UiButton
                  type="button"
                  size="sm"
                  variant="secondary"
                  icon={<Code2 className="size-3.5" />}
                  onClick={() => {
                    onClose();
                    onOpenWorkbench(skill);
                  }}
                >
                  打开工作台编辑文件
                </UiButton>
              ) : null}
            </section>
          ) : null}

          <div className="grid gap-4 sm:grid-cols-2">
            <UiField label="技能名称" hint={`${skillName.length}/80`}>
              <UiInput
                value={skillName}
                maxLength={80}
                aria-label="技能名称"
                placeholder="例如：短剧导演分镜"
                onChange={(e) => {
                  setSkillName(e.target.value);
                  setDirty(true);
                }}
              />
            </UiField>
            <UiField label="技能分类">
              <UiSelect
                aria-label="技能分类"
                value={tag}
                onChange={(e) => {
                  setTag(e.target.value);
                  setDirty(true);
                }}
              >
                {fallbackSkillCategories.map((cat) => (
                  <option key={cat.value} value={cat.value}>
                    {cat.label}
                  </option>
                ))}
              </UiSelect>
            </UiField>
          </div>

          <UiField label="技能简介" hint={`${description.length}/500`}>
            <UiTextArea
              value={description}
              maxLength={500}
              rows={3}
              aria-label="技能简介"
              placeholder="说明适用场景、输入条件和最终产出"
              onChange={(e) => {
                setDescription(e.target.value);
                setDirty(true);
              }}
            />
          </UiField>

          {!isPackageSkill && !infoOnly ? (
            <UiField
              label="技能指令"
              hint="单文件技能会作为 SKILL.md 安装，Agent 按任务需要读取。"
            >
              <UiTextArea
                value={instruction}
                maxLength={100000}
                rows={12}
                aria-label="技能指令"
                className="font-mono text-xs leading-5"
                placeholder="使用 Markdown 编写角色、约束、流程、检查清单和输出格式"
                onChange={(e) => {
                  setInstruction(e.target.value);
                  setDirty(true);
                }}
              />
            </UiField>
          ) : null}

          <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_180px]">
            <UiField label={isPackageSkill ? "来源地址" : "Markdown 地址"}>
              <UiInput
                type="url"
                value={markdownUrl}
                aria-label="参考链接"
                placeholder="https://example.com/SKILL.md"
                onChange={(e) => {
                  setMarkdownUrl(e.target.value);
                  setDirty(true);
                }}
              />
            </UiField>
            {!infoOnly ? (
              <UiField label="公开状态" hint={isPublic ? "在全部技能列表中展示" : "标记为本地私有"}>
                <div className="flex h-9 items-center gap-2">
                  <UiSwitch
                    aria-label="公开状态"
                    checked={isPublic}
                    onCheckedChange={(checked) => {
                      setIsPublic(checked);
                      setDirty(true);
                    }}
                  />
                  <span className="text-xs text-text-muted">{isPublic ? "公开" : "私有"}</span>
                </div>
              </UiField>
            ) : null}
          </div>

          <section aria-labelledby="skill-media-title" className="space-y-2.5 pt-1">
            <div className="flex items-center justify-between">
              <div>
                <h3 id="skill-media-title" className="text-xs font-semibold text-text-dark">
                  展示媒体
                </h3>
                <p className="mt-0.5 text-[11px] text-text-muted">可选，最多 8 个公开图片或视频链接。</p>
              </div>
              <UiButton
                type="button"
                size="sm"
                variant="secondary"
                disabled={showcaseMedia.length >= 8}
                icon={<Plus className="size-3.5" />}
                onClick={addMediaRow}
              >
                添加媒体
              </UiButton>
            </div>
            {showcaseMedia.map((media, index) => (
              <div key={index} className="grid grid-cols-[110px_minmax(0,1fr)_34px] items-center gap-2">
                <UiSelect
                  aria-label={`媒体类型 ${index + 1}`}
                  value={media.type}
                  onChange={(e) => updateMediaRow(index, { type: e.target.value as "image" | "video" })}
                >
                  <option value="image">图片</option>
                  <option value="video">视频</option>
                </UiSelect>
                <UiInput
                  type="url"
                  aria-label={`媒体链接 ${index + 1}`}
                  value={media.showcaseUrl}
                  placeholder="https://example.com/media.png"
                  onChange={(e) => updateMediaRow(index, { showcaseUrl: e.target.value })}
                />
                <UiIconButton
                  size="sm"
                  aria-label={`移除媒体 ${index + 1}`}
                  title="移除媒体"
                  onClick={() => removeMediaRow(index)}
                >
                  <Minus className="size-3.5" />
                </UiIconButton>
              </div>
            ))}
          </section>

          <UiField label="补充信息" hint={`${extraInfo.length}/2000`}>
            <UiTextArea
              value={extraInfo}
              maxLength={2000}
              rows={3}
              aria-label="补充信息"
              placeholder="版本说明、依赖工具或使用注意事项"
              onChange={(e) => {
                setExtraInfo(e.target.value);
                setDirty(true);
              }}
            />
          </UiField>
        </form>

        {confirmDiscardOpen ? (
          <div
            role="alertdialog"
            aria-label="放弃未保存的修改？"
            className="absolute inset-0 z-20 flex items-center justify-center bg-black/60 p-4"
          >
            <div className="w-full max-w-sm rounded-xl border border-[var(--line)] bg-[var(--panel-bg)] p-4 shadow-xl">
              <h3 className="text-sm font-semibold text-text-dark">放弃未保存的修改？</h3>
              <p className="mt-1.5 text-xs text-text-muted">当前填写内容不会保留。</p>
              <div className="mt-4 flex justify-end gap-2">
                <UiButton size="sm" variant="secondary" onClick={() => setConfirmDiscardOpen(false)}>
                  继续编辑
                </UiButton>
                <UiButton
                  size="sm"
                  variant="danger"
                  onClick={() => {
                    setConfirmDiscardOpen(false);
                    setDirty(false);
                    onClose();
                  }}
                >
                  放弃修改
                </UiButton>
              </div>
            </div>
          </div>
        ) : null}
      </aside>
    </div>,
    document.body,
  );
}
