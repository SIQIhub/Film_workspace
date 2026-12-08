import { useEffect, useRef, useState, type DragEvent } from "react";
import { FileArchive, FileText, GitBranch, UploadCloud, X } from "lucide-react";
import {
  UiButton,
  UiField,
  UiIconButton,
  UiInput,
  UiModal,
  UiSegmented,
  UiSelect,
  UiSwitch,
} from "@/components/ui";
import { fallbackSkillCategories } from "../domain/skillCatalogMeta";
import { formatSkillBytes } from "../domain/skillWorkbenchModel";
import {
  installGitHubSkill,
  installSkillUpload,
} from "../domain/sqiSkillStore";
import type { Skill } from "../domain/types";

type InstallMode = "markdown" | "zip" | "github";

export interface SkillInstallModalProps {
  open: boolean;
  onClose: () => void;
  onInstalled: (skill: Skill) => void;
  onManualCreate: () => void;
}

export function SkillInstallModal({
  open,
  onClose,
  onInstalled,
  onManualCreate,
}: SkillInstallModalProps) {
  const [mode, setMode] = useState<InstallMode>("markdown");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [tag, setTag] = useState("");
  const category = mode === "zip" ? tag : tag || "creative";
  const [isPublic, setIsPublic] = useState(false);
  const [githubUrl, setGithubUrl] = useState("");
  const [githubRef, setGithubRef] = useState("");
  const [githubSubdir, setGithubSubdir] = useState("");
  const [installing, setInstalling] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");
  const [dragActive, setDragActive] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setMode("markdown");
    setSelectedFile(null);
    setName("");
    setDescription("");
    setTag("");
    setIsPublic(false);
    setGithubUrl("");
    setGithubRef("");
    setGithubSubdir("");
    setInstalling(false);
    setErrorMessage("");
    setDragActive(false);
  }, [open]);

  const handleFileCandidate = (file: File | undefined | null) => {
    if (!file) return;
    if (file.size > 20 * 1024 * 1024) {
      setErrorMessage("技能文件不能超过 20MB");
      return;
    }
    setErrorMessage("");
    setSelectedFile(file);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragActive(false);
    const file = event.dataTransfer.files?.[0];
    handleFileCandidate(file);
  };

  const handleInstall = async () => {
    setErrorMessage("");
    if (mode !== "github" && !selectedFile) {
      setErrorMessage(`请选择一个 ${mode === "zip" ? "ZIP 技能包" : "Markdown 文件"}`);
      return;
    }
    if (mode === "github" && !githubUrl.trim()) {
      setErrorMessage("请填写 GitHub 仓库地址");
      return;
    }

    setInstalling(true);
    try {
      const result =
        mode === "github"
          ? await installGitHubSkill({
              url: githubUrl.trim(),
              ref: githubRef.trim() || undefined,
              subdir: githubSubdir.trim() || undefined,
              tag: category || undefined,
              isPrivate: !isPublic,
            })
          : await installSkillUpload({
              file: selectedFile!,
              sourceType: mode,
              name: name.trim() || undefined,
              description: description.trim() || undefined,
              tag: category || undefined,
              isPrivate: !isPublic,
            });
      onInstalled(result.skill);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "技能安装失败");
    } finally {
      setInstalling(false);
    }
  };

  return (
    <UiModal
      isOpen={open}
      title="安装技能"
      onClose={() => !installing && onClose()}
      widthClassName="w-[min(680px,calc(100vw-2rem))]"
      footer={
        <div className="flex w-full items-center justify-between gap-3">
          <UiButton variant="ghost" size="sm" onClick={onManualCreate}>
            从空白创建单文件技能
          </UiButton>
          <div className="flex items-center gap-2">
            <UiButton variant="secondary" size="sm" disabled={installing} onClick={onClose}>
              取消
            </UiButton>
            <UiButton
              variant="primary"
              size="sm"
              loading={installing}
              onClick={() => void handleInstall()}
            >
              安装技能
            </UiButton>
          </div>
        </div>
      }
    >
      <div className="space-y-4">
        <p className="text-xs leading-5 text-text-muted">
          支持标准 <code>SKILL.md</code>、包含多层目录的 ZIP 技能包，或公开 GitHub 仓库。名称和简介会优先从技能入口自动读取。
        </p>

        <UiSegmented
          aria-label="安装来源模式"
          value={mode}
          onChange={(nextMode) => {
            setMode(nextMode);
            setSelectedFile(null);
            setErrorMessage("");
          }}
          className="w-full"
          options={[
            { value: "markdown", icon: <FileText className="size-3.5" />, label: "Markdown" },
            { value: "zip", icon: <FileArchive className="size-3.5" />, label: "ZIP 技能包" },
            { value: "github", icon: <GitBranch className="size-3.5" />, label: "GitHub" },
          ]}
        />

        {errorMessage ? (
          <div role="alert" className="rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-danger">
            {errorMessage}
          </div>
        ) : null}

        {mode === "github" ? (
          <div className="space-y-3">
            <UiField label="GitHub 地址">
              <UiInput
                type="url"
                aria-label="GitHub 地址"
                value={githubUrl}
                placeholder="https://github.com/owner/repository"
                onChange={(e) => setGithubUrl(e.target.value)}
              />
            </UiField>
            <div className="grid gap-3 sm:grid-cols-2">
              <UiField label="分支或标签" hint="留空时使用默认分支">
                <UiInput
                  aria-label="分支或标签"
                  value={githubRef}
                  placeholder="默认分支"
                  onChange={(e) => setGithubRef(e.target.value)}
                />
              </UiField>
              <UiField label="技能子目录" hint="仓库仅含一个技能时可留空">
                <UiInput
                  aria-label="技能子目录"
                  value={githubSubdir}
                  placeholder="skills/ai-director"
                  onChange={(e) => setGithubSubdir(e.target.value)}
                />
              </UiField>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <input
              ref={fileInputRef}
              type="file"
              aria-label="选择技能文件"
              accept={mode === "zip" ? ".zip,application/zip" : ".md,.markdown,text/markdown"}
              className="hidden"
              onChange={(e) => handleFileCandidate(e.target.files?.[0])}
            />
            <div
              role="button"
              tabIndex={0}
              onDragOver={(e) => {
                e.preventDefault();
                setDragActive(true);
              }}
              onDragLeave={() => setDragActive(false)}
              onDrop={handleDrop}
              onClick={() => fileInputRef.current?.click()}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  fileInputRef.current?.click();
                }
              }}
              className={`flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed p-6 text-center transition-colors ${
                dragActive
                  ? "border-accent bg-accent/10"
                  : "border-[var(--line)] bg-[var(--field-bg)] hover:border-text-muted"
              }`}
            >
              <UploadCloud className="mb-2 size-8 text-text-muted" />
              <div className="text-xs font-medium text-text-dark">
                拖入或选择 {mode === "zip" ? "ZIP 技能包" : "Markdown 文件"}
              </div>
              <div className="mt-1 text-[11px] text-text-muted">
                {mode === "zip"
                  ? "根目录或唯一子目录中必须包含 SKILL.md"
                  : "普通 .md 会作为技能入口 SKILL.md 安装"}
              </div>
              {selectedFile ? (
                <div
                  className="mt-3 inline-flex items-center gap-2 rounded-lg border border-[var(--line)] bg-[var(--panel-bg)] px-3 py-1 text-xs text-text-dark"
                  onClick={(e) => e.stopPropagation()}
                >
                  <span>{selectedFile.name}</span>
                  <span className="text-text-subtle">({formatSkillBytes(selectedFile.size)})</span>
                  <UiIconButton
                    size="sm"
                    aria-label="移除所选文件"
                    onClick={() => setSelectedFile(null)}
                  >
                    <X className="size-3.5" />
                  </UiIconButton>
                </div>
              ) : null}
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <UiField label="覆盖名称" hint="可选，留空时自动读取">
                <UiInput
                  aria-label="覆盖名称"
                  maxLength={80}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </UiField>
              <UiField label="覆盖简介" hint="可选，留空时自动读取">
                <UiInput
                  aria-label="覆盖简介"
                  maxLength={500}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                />
              </UiField>
            </div>
          </div>
        )}

        <div className="grid gap-3 sm:grid-cols-2">
          <UiField label="技能分类">
            <UiSelect aria-label="安装技能分类" value={category} onChange={(e) => setTag(e.target.value)}>
              {mode === "zip" && <option value="">沿用技能包分类</option>}
              {fallbackSkillCategories.map((cat) => (
                <option key={cat.value} value={cat.value}>
                  {cat.label}
                </option>
              ))}
            </UiSelect>
          </UiField>
          <UiField label="可见状态" hint="控制在本地技能视图中的展示标记。">
            <div className="flex h-9 items-center gap-2">
              <UiSwitch
                aria-label="安装公开状态"
                checked={isPublic}
                onCheckedChange={setIsPublic}
              />
              <span className="text-xs text-text-muted">{isPublic ? "公开" : "私有"}</span>
            </div>
          </UiField>
        </div>

      </div>
    </UiModal>
  );
}
