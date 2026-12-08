// Migrated from SIQI pages/canvas/list-mode-generator.ts: parse and table projection helpers.
import { createStoryboardRow, type StoryboardRow } from "./storyboard-model";
type StoryboardColumn = keyof StoryboardRow;
export const STORYBOARD_EDITABLE_FIELDS = ['shotNumber', 'durationSeconds', 'videoMotionPrompt', 'dialogue', 'shotSize', 'narrativeIntent', 'viewerPOV',
    'performanceBlocking', 'camera', 'motion', 'timeBeats', 'lightingAndAtmosphere', 'emotion', 'plotDescription', 'imageGenerationPrompt',
    'audioEffects', 'mustHave', 'optionalDetails', 'continuityOut', 'negativePrompt', 'sourceStartMs', 'sourceEndMs', 'keyframeTimeMs',
    'characters', 'imagePromptTemplateVariables', 'videoPromptTemplateVariables'] as const satisfies readonly StoryboardColumn[];
export function parseStoryboardJson(text: string): { title?: string; rows: StoryboardRow[] } | null {
    const candidates = [
        text.trim(),
        ...Array.from(text.matchAll(/```(?:json)?\s*([\s\S]*?)\s*```/gi), (match) => match[1].trim()),
        ...balancedJsonObjects(text),
    ];
    for (const candidate of candidates) {
        try {
            const parsed = JSON.parse(candidate) as { title?: unknown; rows?: unknown };
            if (!Array.isArray(parsed.rows) || !parsed.rows.length) continue;
            const rows = parsed.rows
                .filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === "object" && !Array.isArray(row))
                .map((row, index) => createStoryboardRow(index + 1, {
                    ...(typeof row.id === "string" && row.id.trim() ? { id: row.id.trim() } : {}),
                    shotNumber: Number(row.shotNumber) || index + 1,
                    durationSeconds: Math.max(1, Math.min(60, Number(row.durationSeconds) || 6)),
                    sourceStartMs: sourceTimeMs(row.sourceStartSeconds) ?? sourceMilliseconds(row.sourceStartMs),
                    sourceEndMs: sourceTimeMs(row.sourceEndSeconds) ?? sourceMilliseconds(row.sourceEndMs),
                    keyframeTimeMs: sourceTimeMs(row.keyframeTimeSeconds) ?? sourceMilliseconds(row.keyframeTimeMs),
                    characters: Array.isArray(row.characters) ? row.characters : [],
                    assetBindings: Array.isArray(row.assetBindings) ? row.assetBindings : [],
                    ...Object.fromEntries(['imageNodeId', 'videoNodeId', 'previsSceneId', 'previsSnapshotUrl'].flatMap(key => typeof row[key] === 'string' ? [[key, row[key]]] : [])),
                    ...Object.fromEntries(['imagePromptTemplateVariables', 'videoPromptTemplateVariables'].flatMap(key => row[key] && typeof row[key] === 'object' && !Array.isArray(row[key]) ? [[key, row[key]]] : [])),
                    plotDescription: listCellText(row.plotDescription),
                    dialogue: listCellText(row.dialogue),
                    narrativeIntent: listCellText(row.narrativeIntent),
                    viewerPOV: listCellText(row.viewerPOV),
                    performanceBlocking: listCellText(row.performanceBlocking),
                    shotSize: listCellText(row.shotSize),
                    emotion: listCellText(row.emotion),
                    lightingAndAtmosphere: listCellText(row.lightingAndAtmosphere),
                    audioEffects: listCellText(row.audioEffects),
                    camera: listCellText(row.camera),
                    motion: listCellText(row.motion),
                    timeBeats: listCellText(row.timeBeats),
                    imageGenerationPrompt: listCellText(row.imageGenerationPrompt) || listCellText(row.plotDescription),
                    videoMotionPrompt: listCellText(row.videoMotionPrompt) || [listCellText(row.plotDescription), listCellText(row.motion)].filter(Boolean).join("；"),
                    mustHave: Array.isArray(row.mustHave) ? row.mustHave.map(listCellText).filter(Boolean) : [],
                    optionalDetails: Array.isArray(row.optionalDetails) ? row.optionalDetails.map(listCellText).filter(Boolean) : [],
                    continuityOut: listCellText(row.continuityOut),
                    negativePrompt: listCellText(row.negativePrompt),
                }));
            if (rows.length) return { title: typeof parsed.title === "string" ? parsed.title : undefined, rows };
        } catch {
            // Continue with the next JSON candidate.
        }
    }
    return null;
}

function sourceTimeMs(value: unknown) {
    if ((typeof value !== "string" && typeof value !== "number") || String(value).trim() === "") return undefined;
    const seconds = Number(value);
    return Number.isFinite(seconds) && seconds >= 0 ? Math.round(seconds * 1000) : undefined;
}

function sourceMilliseconds(value: unknown) {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value) : undefined;
}

export function storyboardColumnLabel(column: StoryboardColumn) {
    const labels: Partial<Record<StoryboardColumn, string>> = {
        shotNumber: "镜头号", mustHave: "必须包含", optionalDetails: "可选细节", characters: "角色描述",
        sourceStartMs: "原片起点（毫秒）", sourceEndMs: "原片终点（毫秒）", keyframeTimeMs: "关键帧时间（毫秒）",
        imagePromptTemplateVariables: "图片模板变量", videoPromptTemplateVariables: "视频模板变量",
        durationSeconds: "时长（秒）",
        plotDescription: "画面描述",
        dialogue: "台词/旁白",
        narrativeIntent: "叙事目的",
        viewerPOV: "观看视角",
        performanceBlocking: "动作调度",
        shotSize: "景别",
        emotion: "情绪",
        lightingAndAtmosphere: "光影氛围",
        audioEffects: "音效/音乐",
        camera: "镜头设计",
        motion: "运镜",
        timeBeats: "时间节拍",
        imageGenerationPrompt: "首帧提示词",
        videoMotionPrompt: "视频提示词",
        continuityOut: "结尾状态",
        negativePrompt: "负面提示词",
    };
    return labels[column] || column;
}

export function storyboardCells(row: StoryboardRow) {
    const values: Record<string, string> = {};
    STORYBOARD_EDITABLE_FIELDS.forEach((field) => { const value = row[field]; values[`storyboard-${field}`] = value === undefined ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value); });
    values[`storyboard-mustHave`] = row.mustHave.join("、");
    values[`storyboard-optionalDetails`] = row.optionalDetails.join("、");
    return values;
}

function balancedJsonObjects(text: string) {
    const results: string[] = [];
    let start = -1;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let index = 0; index < text.length; index += 1) {
        const char = text[index];
        if (inString) {
            if (escaped) escaped = false;
            else if (char === "\\") escaped = true;
            else if (char === '"') inString = false;
            continue;
        }
        if (char === '"') {
            inString = true;
            continue;
        }
        if (char === "{") {
            if (depth === 0) start = index;
            depth += 1;
        } else if (char === "}" && depth > 0) {
            depth -= 1;
            if (depth === 0 && start >= 0) {
                results.push(text.slice(start, index + 1));
                start = -1;
            }
        }
    }
    return results;
}

function listCellText(value: unknown): string {
    if (typeof value === "string") return value.trim();
    if (value === null || value === undefined) return "";
    if (Array.isArray(value)) return value.map(listCellText).filter(Boolean).join("、");
    if (typeof value === "object") return JSON.stringify(value);
    return String(value);
}


