import type { AssetCategory } from "./asset-category";
export type CanvasResourceKind = "image" | "video" | "audio" | "text" | "skill" | "character" | "tool";

export type CanvasResourceReference = {
    id: string;
    nodeId: string;
    groupNodeId?: string;
    kind: CanvasResourceKind;
    label: string;
    title: string;
    previewUrl?: string;
    /** 仅素材库视频在没有静态封面时使用的首帧回退源。 */
    mediaUrl?: string;
    durationMs?: number;
    storageKey?: string;
    /** 视频首帧是独立的图片资源，不能用视频 storageKey 解析。 */
    previewStorageKey?: string;
    /** 绘图预览保存在按项目隔离的本地绘图仓库，不复用普通图片 storageKey。 */
    drawingId?: string;
    drawingRevision?: number;
    text?: string;
    active: boolean;
    sourceType?: string;
    skill?: { skillId: string; description?: string; version?: string; fileCount?: number };
    assetId?: string;
    category?: AssetCategory;
    mentionToken?: string;
    /** 展示名可以包含资产名称与造型；序列化始终使用 mentionToken 或 label。 */
    displayLabel?: string;
    assetKind?: "character" | "scene" | "prop" | "image";
    assetKindLabel?: string;
    /** 仅 kind === "tool" 时使用，对应后端工具 ID。 */
    toolId?: number | string;
    /** 仅 kind === "tool" 时使用，对应工具类型（style/nine_grid/effect/motion）。 */
    toolType?: string;
    /** 仅 kind === "tool" 时使用，lucide 图标名称。 */
    toolIcon?: string;
};

export function canvasSkillMentionToken(skillId: string) {
    return `@[skill:${skillId}]`;
}

export function stripLegacyCanvasSkillMentions(prompt: string): string {
    return prompt.replace(/[^\S\r\n]*@\[skill:[^\]\r\n]+\][^\S\r\n]*/gu, " ");
}

export function canvasToolMentionToken(toolId: number | string, label: string, type: string, icon: string) {
    return `@[tool:${type}:${encodeURIComponent(String(toolId))}:${encodeURIComponent(label)}:${icon}]`;
}

const TOOL_REF_PATTERN = /@\[tool:(\w+):([^:\]]+):([^:\]]+):([^\]]+)\]/g;

function decodeToolMentionLabel(label: string) {
    try {
        return decodeURIComponent(label);
    } catch {
        // Keep readable text for malformed imported labels.
        return label;
    }
}

type ToolMention = { type: string; toolId: number | string; label: string; icon: string };

function parseToolMention(type: string, id: string, label: string, icon: string): ToolMention {
    return { type, toolId: /^\d+$/.test(id) ? Number(id) : decodeToolMentionLabel(id), label: decodeToolMentionLabel(label), icon };
}

/** Keep the original token unless the caller explicitly recognizes its tool. */
export function replaceToolMentionTokens(text: string, replace: (mention: ToolMention) => string | undefined) {
    return text.replace(TOOL_REF_PATTERN, (token: string, type: string, id: string, label: string, icon: string) =>
        replace(parseToolMention(type, id, label, icon)) ?? token);
}

/** 从文本中解析所有 @[tool:type:ID:label:icon] 令牌，返回去重的工具引用。 */
export function parseToolMentionTokens(text: string): ToolMention[] {
    const results: ToolMention[] = [];
    const seen = new Set<string>();
    for (const [, type, id, label, icon] of text.matchAll(TOOL_REF_PATTERN)) {
        const tool = parseToolMention(type, id, label, icon);
        const identity = `${tool.type}:${tool.toolId}`;
        if (seen.has(identity)) continue;
        seen.add(identity);
        results.push(tool);
    }
    return results;
}

/**
 * 提示词的单行可读摘要，用于节点标题等展示：工具标签换成名称，节点、素材、技能、附件这类只含内部 ID 的令牌去掉。
 * 提交生成仍使用原提示词。
 */
export function canvasPromptSummaryText(prompt: string) {
    return prompt
        .replace(TOOL_REF_PATTERN, (_token, _type: string, _id: string, label: string) => ` ${decodeToolMentionLabel(label)} `)
        .replace(/@\[(?:node|asset|skill|attachment):[^\]]*\]/gu, " ")
        .replace(/\s+/gu, " ")
        .trim();
}

export function removeToolMentions(prompt: string, type: string) {
    return replaceToolMentionTokens(prompt, mention => mention.type === type ? '' : undefined).trim();
}

export function applyToolMention(prompt: string, tool: { id: number | string; type: string; label: string }, icon = "Wrench") {
    const reference = buildToolMentionReference(tool.id, tool.label, tool.type, icon);
    const replaced = overwriteSameTypeToolMention(prompt, reference);
    if (replaced != null) return replaced;
    if (parseToolMentionTokens(prompt).some((item) => item.type === tool.type && item.toolId === tool.id)) return prompt;
    return [prompt.trim(), reference.mentionToken].filter(Boolean).join(" ");
}

export function canvasNodeMentionToken(nodeId: string) {
    return `@[node:${nodeId}]`;
}

export function canvasReferenceDisplayName(reference: CanvasResourceReference) {
    const displayLabel = reference.displayLabel?.trim();
    if (displayLabel) return displayLabel;
    const title = reference.title.trim();
    return title && title !== reference.label ? `${title} · ${reference.label}` : reference.label;
}

const ASSET_MENTION_PATTERN = /@\[asset:([^\]]+)\]/g;
const ASSET_ID_MAX_BYTES = 80;

/**
 * 提示词里 @[asset:ID] 只存在于字符串中，不会出现在 assetId 字段里。
 * 打开画布和生成前据此按需拉取素材；超出服务端 ID 约束的令牌直接忽略，交给生成校验报错。
 */
export function canvasPromptAssetMentionIds(text: string): string[] {
    if (!text.includes("@[asset:")) return [];
    const encoder = new TextEncoder();
    const ids = [...text.matchAll(ASSET_MENTION_PATTERN)].map((match) => match[1]).filter((id) => id === id.trim() && encoder.encode(id).length <= ASSET_ID_MAX_BYTES);
    return [...new Set(ids)];
}

/** 只有角色卡能作为生成引用；场景、道具设定尚无图片或角色合同。旧记录缺分类时与服务端一致按角色处理。 */


/** 这些工具类型的标签在提示词中唯一，再次选择时直接覆盖旧标签而不是追加。 */
const UNIQUE_TOOL_MENTION_TYPES = new Set(["style", "nine_grid", "effect"]);

/**
 * 用新工具标签覆盖提示词中已有的同类型（style/nine_grid/effect）标签：
 * 第一处原位替换，多余同类型标签连同其后一个空白一并清理。
 * 没有同类型旧标签时返回 null，由调用方走普通插入。
 */
export function overwriteSameTypeToolMention(prompt: string, reference: CanvasResourceReference): string | null {
    if (reference.kind !== "tool" || reference.toolId == null) return null;
    const toolType = reference.toolType ?? "nine_grid";
    if (!UNIQUE_TOOL_MENTION_TYPES.has(toolType)) return null;
    const token = canvasResourceMentionToken(reference);
    const pattern = new RegExp(`@\\[tool:${escapeRegExp(toolType)}:[^:\\]]+:[^\\]]*\\]`, "gu");
    const segments = prompt.split(pattern);
    if (segments.length === 1) return null;
    let result = `${segments[0]}${token}${segments[1]}`;
    for (let index = 2; index < segments.length; index += 1) {
        result += segments[index].replace(/^\s/, "");
    }
    return result;
}

export function canvasResourceMentionToken(reference: CanvasResourceReference) {
    if (reference.mentionToken) return reference.mentionToken;
    if (reference.kind === "skill" && reference.skill?.skillId) return canvasSkillMentionToken(reference.skill.skillId);
    if (reference.kind === "tool" && reference.toolId != null) return canvasToolMentionToken(reference.toolId, reference.label, reference.toolType ?? "nine_grid", reference.toolIcon ?? "Grid3x3");
    if (reference.assetId) return `@[asset:${reference.assetId}]`;
    return `@${reference.label}`;
}



/** 将提示词内已连接素材的名称替换为对应引用；同名的每处指代都会保留为独立引用。 */
export function autoMentionCanvasResourceReferences(prompt: string, references: CanvasResourceReference[]) {
    const referenceByName = new Map<string, CanvasResourceReference | null>();
    references
        .filter((reference) => reference.active && !reference.assetId && reference.kind !== "skill" && reference.kind !== "tool")
        .forEach((reference, index) => {
            canvasResourceMentionNames(reference, index, true).forEach((name) => {
                if (!referenceByName.has(name)) {
                    referenceByName.set(name, reference);
                    return;
                }
                if (referenceByName.get(name)?.id !== reference.id) referenceByName.set(name, null);
            });
        });
    const names = [...referenceByName]
        .filter(([, reference]) => Boolean(reference))
        .map(([name]) => name)
        .sort((left, right) => right.length - left.length);
    if (!names.length) return prompt;

    const matcher = new RegExp(`(^|[^A-Za-z0-9_@])(${names.map(escapeRegExp).join("|")})(?![A-Za-z0-9_])`, "gu");
    return prompt
        .split(/(@\[[^\]]+\]|@[^\s@,.;:!?，。；：！？、)\]}】）]+)/gu)
        .map((part) => {
            if (part.startsWith("@")) return part;
            return part.replace(matcher, (match, prefix: string, name: string, offset: number, source: string) => {
                const nextCharacter = source[offset + match.length];
                if (/^\d+$/u.test(name) && ((prefix && !/[\s,.!?;:，。！？；：、)\]}】）]/u.test(prefix)) || (nextCharacter && !/[\s,.!?;:，。！？；：、)\]}】）]/u.test(nextCharacter)))) return match;
                const separator = needsAutoMentionSeparator(nextCharacter) ? " " : "";
                return `${prefix}${canvasResourceMentionToken(referenceByName.get(name)!)}${separator}`;
            });
        })
        .join("");
}

export type CanvasResourceAutoLinkMatch = {
    reference: CanvasResourceReference;
    start: number;
    end: number;
    query: string;
};

export function findCanvasResourceAutoLinkMatch(prompt: string, cursor: number, references: CanvasResourceReference[]): CanvasResourceAutoLinkMatch | null {
    if (cursor <= 0 || cursor > prompt.length) return null;
    const prefix = prompt.slice(0, cursor);
    if (/@(?:\[[^\]]*|[^\s@,.;:!?，。；：！？、)\]}】）]*)$/u.test(prefix)) return null;
    const aliases = new Map<string, CanvasResourceReference | null>();
    references
        .filter((reference) => reference.active && !reference.assetId && reference.kind !== "skill" && reference.kind !== "tool")
        .forEach((reference, index) => {
            canvasResourceMentionNames(reference, index, true).forEach((name) => {
                if (!aliases.has(name)) aliases.set(name, reference);
                else if (aliases.get(name)?.id !== reference.id) aliases.set(name, null);
            });
        });
    const candidates = [...aliases]
        .filter(([, reference]) => Boolean(reference))
        .map(([name, reference]) => ({ name, reference: reference!, isBareOrder: /^\d+$/u.test(name) }))
        .sort((left, right) => right.name.length - left.name.length);
    for (const candidate of candidates) {
        if (!prefix.endsWith(candidate.name)) continue;
        const start = cursor - candidate.name.length;
        const previous = prompt[start - 1];
        const next = prompt[cursor];
        if (previous === "@") continue;
        if (next && /[A-Za-z0-9_]/u.test(next)) continue;
        if (candidate.isBareOrder && previous && !/[\s,.!?;:，。！？；：、)\]}】）]/u.test(previous)) continue;
        if (candidate.isBareOrder && next && !/[\s,.!?;:，。！？；：、)\]}】）]/u.test(next)) continue;
        if (/^[A-Za-z0-9_]+$/u.test(candidate.name) && previous && /[A-Za-z0-9_]/u.test(previous)) continue;
        return { reference: candidate.reference, start, end: cursor, query: candidate.name };
    }
    return null;
}

function canvasResourceMentionNames(reference: CanvasResourceReference, index: number, includeBareNumber: boolean) {
    const names = new Set([reference.label.trim(), reference.title.trim()].filter(Boolean));
    const order = index + 1;
    names.add(`图片${order}`);
    names.add(`图${order}`);
    names.add(`image${order}`);
    names.add(`image ${order}`);
    const imageLabelMatch = /^图片(\d+)$/u.exec(reference.label.trim());
    if (imageLabelMatch) {
        names.add(`图${imageLabelMatch[1]}`);
        names.add(`image${imageLabelMatch[1]}`);
        names.add(`image ${imageLabelMatch[1]}`);
    }
    if (includeBareNumber) names.add(String(order));
    return names;
}

function escapeRegExp(value: string) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function needsAutoMentionSeparator(nextCharacter: string | undefined) {
    return Boolean(nextCharacter && !/[\s,.!?;:，。！？；：、)\]}】）]/u.test(nextCharacter));
}



export function buildToolMentionReference(toolId: number | string, label: string, type: string, icon: string): CanvasResourceReference {
    return {
        id: `tool:${type}:${toolId}`,
        nodeId: `tool:${type}:${toolId}`,
        kind: "tool",
        label,
        title: label,
        active: true,
        toolId,
        toolType: type,
        toolIcon: icon,
        mentionToken: canvasToolMentionToken(toolId, label, type, icon),
    };
}
