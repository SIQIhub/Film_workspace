import type { Skill, SkillCategory } from "./types";

export const fallbackSkillCategories: SkillCategory[] = [
  { value: "drama", label: "短剧漫剧" },
  { value: "ecommerce", label: "电商带货" },
  { value: "creative", label: "创意视觉" },
  { value: "social", label: "社媒运营" },
  { value: "others", label: "其他工具" },
];

export function skillCategoryLabel(value: string, categories: SkillCategory[] = fallbackSkillCategories): string {
  return categories.find((item) => item.value === value)?.label || "其他工具";
}

export function groupSkills(skills: Skill[], categories: SkillCategory[]) {
  const ordered = categories.length ? categories : fallbackSkillCategories;
  return ordered
    .map((category) => ({ ...category, skills: skills.filter((skill) => skill.tag === category.value) }))
    .filter((group) => group.skills.length > 0);
}

export const skillAccentNames = ["blue", "orange", "pink", "green", "violet", "cyan"] as const;
export type SkillAccent = (typeof skillAccentNames)[number];

const fixedSkillAccents: Record<string, SkillAccent> = {
  drama: "blue",
  ecommerce: "orange",
  creative: "pink",
  social: "green",
  others: "violet",
};

export function skillAccent(category: string | undefined): SkillAccent {
  const key = (category || "").trim();
  if (fixedSkillAccents[key]) return fixedSkillAccents[key];
  let hash = 0;
  for (const char of key) hash = (hash * 31 + (char.codePointAt(0) || 0)) >>> 0;
  return skillAccentNames[hash % skillAccentNames.length];
}

export function skillGlyph(name: string | undefined, locale = "zh-CN"): string {
  const value = (name || "").trim();
  const first =
    typeof Intl !== "undefined" && "Segmenter" in Intl
      ? new Intl.Segmenter(locale, { granularity: "grapheme" }).segment(value)[Symbol.iterator]().next().value?.segment
      : Array.from(value)[0];
  return first ? first.toLocaleUpperCase("en-US") : "技";
}

export function formatSkillCount(value: number, locale = "zh-CN"): string {
  return new Intl.NumberFormat(locale, { notation: "compact", maximumFractionDigits: 1 }).format(value || 0);
}

export function formatSkillDate(value: string, locale = "zh-CN"): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "未知时间";
  return new Intl.DateTimeFormat(locale, { year: "numeric", month: "short", day: "numeric" }).format(date);
}

export function skillSourceLabel(sourceType: string): string {
  if (sourceType === "github") return "GitHub";
  if (sourceType === "zip") return "ZIP 技能包";
  if (sourceType === "builtin") return "内置技能";
  if (sourceType === "local") return "本地磁盘";
  return "Markdown";
}
