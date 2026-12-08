import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Button, Input, Select, Tag } from "antd";
import { Layers3, Plus, RotateCcw, X } from "lucide-react";

import { ModelConfigPicker, type ModelConfigValue } from "../ui/ModelConfigPicker";
import { useChatModelCatalog } from "../application/chatModelCatalog";
import { AppModal } from "./app-modal";

export type CanvasImageLayerDecompositionPayload = {
    prompt: string;
    plannerModel: string;
    regions: Array<[number, number, number, number]>;
    generationConfig?: ModelConfigValue;
};

const DEFAULT_PROMPT = "拆出完整不透明背景和必要的独立前景。背景移除已拆内容并修补，保留其他环境与设计结构；框内完整照片或场景保留内部内容，不拆碎。前景保持原始比例、位置和细节，使用真实透明背景；不扩展原图画幅。";

export function CanvasNodeLayerDecompositionDialog({
    dataUrl,
    open,
    config,
    anchorId,
    sourceSize,
    onClose,
    onConfirm,
}: {
    dataUrl: string;
    open: boolean;
    config?: ModelConfigValue;
    anchorId?: string;
    sourceSize?: { width: number; height: number };
    onClose: () => void;
    onConfirm: (payload: CanvasImageLayerDecompositionPayload) => void;
}) {
    const [prompt, setPrompt] = useState(DEFAULT_PROMPT);
    const [measuredSize, setMeasuredSize] = useState<{ width: number; height: number }>();
    const [generationConfig, setGenerationConfig] = useState(config);
    const visionModels = useChatModelCatalog().filter(model => model.usable && model.supportsMultimodal);
    const [plannerModel, setPlannerModel] = useState("");
    const [regions, setRegions] = useState<Array<[number, number, number, number]>>([]);
    const [drawing, setDrawing] = useState<{ x: number; y: number } | null>(null);
    const [draft, setDraft] = useState<[number, number, number, number] | null>(null);
    const imageFrameRef = useRef<HTMLDivElement>(null);
    const configRef = useRef(config);
    configRef.current = config;

    useEffect(() => {
        if (!open) return;
        const current = configRef.current;
        setGenerationConfig(current);
        setPlannerModel("");
        setPrompt(DEFAULT_PROMPT);
        setMeasuredSize(undefined);
        setRegions([]);
        setDrawing(null);
        setDraft(null);
    }, [dataUrl, open]);

    const activePlanner = plannerModel || visionModels[0]?.id || "";
    const plannerError = activePlanner ? "" : "请先配置支持图片输入的视觉规划模型。";
    const supported = Boolean(generationConfig?.entryId);
    const outputSize = sourceSize || measuredSize;
    const outputSizeError = supported && !outputSize ? "正在读取原图尺寸…" : "";

    const point = (event: ReactPointerEvent<HTMLDivElement>) => {
        const rect = imageFrameRef.current?.getBoundingClientRect();
        if (!rect) return null;
        return {
            x: Math.max(0, Math.min(1000, ((event.clientX - rect.left) / Math.max(1, rect.width)) * 1000)),
            y: Math.max(0, Math.min(1000, ((event.clientY - rect.top) / Math.max(1, rect.height)) * 1000)),
        };
    };
    const finishBox = (event: ReactPointerEvent<HTMLDivElement>) => {
        if (!drawing) return;
        const next = point(event);
        const box = next ? [Math.min(drawing.x, next.x), Math.min(drawing.y, next.y), Math.max(drawing.x, next.x), Math.max(drawing.y, next.y)] : draft;
        if (box && box[2] - box[0] >= 2 && box[3] - box[1] >= 2) setRegions((current) => [...current, box.map(Math.round) as [number, number, number, number]]);
        setDrawing(null);
        setDraft(null);
        if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    };

    return (
        <AppModal flush open={open && Boolean(dataUrl)} onCancel={onClose} footer={null} centered width={1120} title="AI 图层拆分">
            <div className="grid max-h-[82vh] gap-6 overflow-y-auto p-5 md:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]" data-canvas-no-zoom>
                <div className="grid min-h-[260px] place-items-center overflow-hidden rounded-xl bg-(--canvas-node-field-bg) p-3 md:min-h-[480px]">
                    <div
                        ref={imageFrameRef}
                        aria-label="框选重点区域"
                        className="relative inline-block max-h-[60vh] max-w-full touch-none select-none"
                        onPointerDown={(event) => {
                            if (event.button !== 0) return;
                            const next = point(event);
                            if (!next) return;
                            event.preventDefault();
                            event.currentTarget.setPointerCapture(event.pointerId);
                            setDrawing(next);
                            setDraft([next.x, next.y, next.x, next.y]);
                        }}
                        onPointerMove={(event) => {
                            if (!drawing) return;
                            const next = point(event);
                            if (next) setDraft([Math.min(drawing.x, next.x), Math.min(drawing.y, next.y), Math.max(drawing.x, next.x), Math.max(drawing.y, next.y)]);
                        }}
                        onPointerUp={finishBox}
                        onPointerCancel={() => {
                            setDrawing(null);
                            setDraft(null);
                        }}
                    >
                        <img
                            src={dataUrl}
                            alt="待拆分图片"
                            className="block max-h-[60vh] max-w-full object-contain"
                            draggable={false}
                            onLoad={(event) => setMeasuredSize({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })}
                        />
                        <div className="pointer-events-none absolute inset-0">
                            {regions.map((region, index) => (
                                <RegionBox key={`${region.join("-")}-${index}`} region={region} label={index + 1} />
                            ))}
                            {draft ? <RegionBox region={draft} label={regions.length + 1} draft /> : null}
                        </div>
                    </div>
                </div>
                <div className="flex min-w-0 flex-col gap-4">
                    <div className="flex flex-wrap items-center gap-2">
                        {regions.length ? <Tag>已框选 {regions.length} 个区域</Tag> : <span className="rounded-md bg-(--canvas-node-field-bg) px-2 py-1 text-xs text-text-muted">未框选，按描述拆分</span>}
                        {regions.length ? (
                            <Button size="small" icon={<RotateCcw className="size-3.5" />} onClick={() => setRegions([])}>
                                清除选区
                            </Button>
                        ) : (
                            <span className="text-xs text-text-muted">
                                <Plus className="mr-1 inline size-3" />
                                在图片上拖动添加选区
                            </span>
                        )}
                    </div>
                    <Input.TextArea aria-label="拆层要求" rows={5} value={prompt} placeholder="描述需要拆分的内容" onChange={(event) => setPrompt(event.target.value)} />
                    <div className="space-y-2">
                        <div className="text-sm font-medium text-text-muted">视觉规划模型</div>
                        <Select className="w-full" aria-label="视觉规划模型" placeholder="选择视觉规划模型" value={activePlanner || undefined}
                            options={visionModels.map(model => ({ value: model.id, label: model.modelLabel }))} onChange={setPlannerModel} />
                        {plannerError ? (
                            <p role="alert" className="text-xs text-danger">
                                {plannerError}
                            </p>
                        ) : null}
                    </div>
                    <div className="space-y-2">
                        <div className="text-sm font-medium text-text-muted">图层拆分模型</div>
                        <ModelConfigPicker editAnchorId={anchorId} panelKey="siqi-layer-repair" value={generationConfig} onChange={setGenerationConfig} />
                        {!supported ? (
                            <p role="alert" className="text-xs text-danger">
                                请选择可编辑参考图的图片模型，用于补全背景。
                            </p>
                        ) : null}
                        {outputSizeError ? (
                            <p role="alert" className="text-xs text-danger">
                                {outputSizeError}
                            </p>
                        ) : null}
                    </div>
                    <div className="mt-auto flex justify-end gap-2 pt-2">
                        <Button icon={<X className="size-4" />} onClick={onClose}>
                            取消
                        </Button>
                        <Button
                            type="primary"
                            icon={<Layers3 className="size-4" />}
                            disabled={!prompt.trim() || !supported || !dataUrl || Boolean(drawing) || Boolean(plannerError) || Boolean(outputSizeError)}
                            onClick={() => {
                                const scopePrompt = `${prompt.trim()}\n自动拆分：根据实际图像结构选择必要图层，不固定题材或层数；保留完整底图，避免过度拆碎。`;
                                const selectedPrompt = regions.length
                                    ? `${scopePrompt}\n\n重点处理用户框选的区域。选区坐标（图像 0-1000 坐标系）：${regions.map((region, index) => `区域${index + 1} <bbox>${region.join(" ")}</bbox>`).join("；")}`
                                    : scopePrompt;
                                onConfirm({ prompt: selectedPrompt, plannerModel: activePlanner, regions, generationConfig });
                            }}
                        >
                            开始拆分
                        </Button>
                    </div>
                </div>
            </div>
        </AppModal>
    );
}

function RegionBox({ region, label, draft = false }: { region: [number, number, number, number]; label: number; draft?: boolean }) {
    const [x1, y1, x2, y2] = region;
    return (
        <div
            className={`absolute rounded-sm border-2 shadow-[0_0_0_1px_rgb(0_0_0/65%)] ${draft ? "border-dashed border-white bg-white/10" : "border-solid border-white bg-white/10"}`}
            style={{ left: `${x1 / 10}%`, top: `${y1 / 10}%`, width: `${(x2 - x1) / 10}%`, height: `${(y2 - y1) / 10}%` }}
        >
            <span className="absolute -left-0.5 -top-0.5 grid size-5 -translate-y-1/2 -translate-x-1/2 place-items-center rounded-full bg-black/75 text-[var(--fs-label)] font-semibold text-white shadow">{label}</span>
        </div>
    );
}
