import { useEffect, useState } from "react";
import {
  Check,
  Film,
  Landmark,
  LoaderCircle,
  Megaphone,
  Palette,
  Plus,
  Shapes,
  ShoppingBag,
  Users,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import { UiButton, UiModal } from "@/components/ui";
import {
  installSkillRecommendations,
  listSkillRecommendations,
} from "../domain/sqiSkillStore";
import type {
  SkillRecommendationIndustry,
  SkillRecommendationList,
} from "../domain/types";

const INDUSTRY_ICONS: Record<string, LucideIcon> = {
  shapes: Shapes,
  film: Film,
  "shopping-bag": ShoppingBag,
  megaphone: Megaphone,
  landmark: Landmark,
  palette: Palette,
  users: Users,
  wrench: Wrench,
};

export interface SkillRecommendationsModalProps {
  open: boolean;
  onClose: () => void;
  onInstalled?: (skillIds: string[]) => void;
}

function markInstalled(list: SkillRecommendationList, installed: string[]): SkillRecommendationList {
  if (!installed.length) return list;
  const ids = new Set(installed);
  return {
    installedTotal: list.installedTotal + installed.length,
    industries: list.industries.map((industry) => {
      const skills = industry.skills.map((skill) =>
        ids.has(skill.skillId) ? { ...skill, isAdded: true } : skill,
      );
      return {
        ...industry,
        skills,
        installedCount: skills.filter((skill) => skill.isAdded).length,
      };
    }),
  };
}

export function SkillRecommendationsModal({
  open,
  onClose,
  onInstalled,
}: SkillRecommendationsModalProps) {
  const [data, setData] = useState<SkillRecommendationList | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [industryId, setIndustryId] = useState("");
  const [installing, setInstalling] = useState("");
  const [statusNote, setStatusNote] = useState("");

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    setError("");
    setStatusNote("");
    listSkillRecommendations()
      .then((result) => {
        setData(result);
        setIndustryId((current) =>
          result.industries.some((ind) => ind.industryId === current)
            ? current
            : result.industries[0]?.industryId || "",
        );
      })
      .catch((cause) => {
        setError(cause instanceof Error ? cause.message : "推荐技能读取失败");
      })
      .finally(() => {
        setLoading(false);
      });
  }, [open]);

  const industry = data?.industries.find((item) => item.industryId === industryId) || data?.industries[0];
  const pendingIds = industry ? industry.skills.filter((skill) => !skill.isAdded).map((skill) => skill.skillId) : [];

  const install = async (target: SkillRecommendationIndustry, skillIds: string[]) => {
    if (installing) return;
    setInstalling(skillIds.length === 1 ? skillIds[0] : `all:${target.industryId}`);
    setStatusNote("");
    try {
      const result = await installSkillRecommendations(target.industryId, skillIds);
      setData((current) => (current ? markInstalled(current, result.installed) : current));
      if (result.installed.length) {
        setStatusNote(`已添加 ${result.installed.length} 个技能到技能库`);
      } else {
        setStatusNote("这些技能已经在你的技能库里");
      }
      onInstalled?.(result.installed);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "安装推荐技能失败");
    } finally {
      setInstalling("");
    }
  };

  return (
    <UiModal
      isOpen={open}
      title="按行业推荐技能"
      onClose={() => !installing && onClose()}
      widthClassName="w-[min(760px,calc(100vw-2rem))]"
    >
      <div className="space-y-4">
        <p className="text-xs leading-5 text-text-muted">
          选择行业可安装常用技能。使用时，在助手、支持技能的画布节点或润色界面手动选择。
        </p>

        {statusNote ? (
          <div role="status" className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">
            {statusNote}
          </div>
        ) : null}

        {loading && !data ? (
          <div className="flex items-center justify-center gap-2 py-12 text-xs text-text-muted" role="status">
            <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
            正在读取推荐技能…
          </div>
        ) : null}

        {error && !data ? (
          <div role="alert" className="rounded-lg border border-danger/40 bg-danger/10 p-4 text-xs text-danger">
            {error}
          </div>
        ) : null}

        {data && industry ? (
          <div className="flex min-w-0 flex-col gap-4">
            <div className="flex flex-wrap gap-2" role="group" aria-label="选择行业">
              {data.industries.map((item) => {
                const Icon = INDUSTRY_ICONS[item.icon] || Shapes;
                const active = item.industryId === industry.industryId;
                return (
                  <button
                    key={item.industryId}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setIndustryId(item.industryId)}
                    className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs transition-colors ${
                      active
                        ? "border-accent bg-accent/15 font-semibold text-text-dark"
                        : "border-[var(--line)] bg-[var(--field-bg)] text-text-muted hover:text-text-dark"
                    }`}
                  >
                    <Icon className="size-3.5" aria-hidden="true" />
                    <span>{item.name}</span>
                    <span className="text-[11px] opacity-75">
                      {item.installedCount}/{item.skills.length}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="min-w-0 flex-1 text-xs leading-5 text-text-muted">{industry.description}</p>
              <UiButton
                size="sm"
                variant="primary"
                icon={<Plus className="size-3.5" />}
                disabled={!pendingIds.length || Boolean(installing)}
                loading={installing === `all:${industry.industryId}`}
                onClick={() => void install(industry, [])}
              >
                {pendingIds.length ? `全部安装（${pendingIds.length}）` : "已全部安装"}
              </UiButton>
            </div>

            <ul
              className="ui-scrollbar max-h-[48vh] space-y-2 overflow-y-auto pr-1"
              aria-label={`${industry.name}推荐技能`}
            >
              {industry.skills.map((skill) => (
                <li
                  key={skill.skillId}
                  className="flex min-w-0 items-start gap-3 rounded-xl border border-[var(--line)] bg-[var(--field-bg)] px-4 py-3"
                >
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-semibold text-text-dark">{skill.skillName}</div>
                    <p className="mt-1 text-xs leading-5 text-text-dark/80">{skill.reason}</p>
                    {skill.description ? (
                      <p className="mt-1 line-clamp-2 text-[11px] leading-4 text-text-muted" title={skill.description}>
                        {skill.description}
                      </p>
                    ) : null}
                  </div>
                  {skill.isAdded ? (
                    <span className="inline-flex shrink-0 items-center gap-1 py-1 text-xs text-emerald-400">
                      <Check className="size-3.5" aria-hidden="true" />
                      已安装
                    </span>
                  ) : (
                    <UiButton
                      size="sm"
                      variant="secondary"
                      icon={<Plus className="size-3.5" />}
                      disabled={Boolean(installing)}
                      loading={installing === skill.skillId}
                      aria-label={`安装技能 ${skill.skillName}`}
                      onClick={() => void install(industry, [skill.skillId])}
                    >
                      安装
                    </UiButton>
                  )}
                </li>
              ))}
            </ul>

            <p className="text-[11px] leading-4 text-text-subtle">
              安装完成后，可以在助手或画布节点手动选择使用通用技能。
            </p>
          </div>
        ) : null}
      </div>
    </UiModal>
  );
}
