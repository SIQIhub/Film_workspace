// Migrated from SIQI canvas-video-segment-dialog; model selection uses host catalog.
import { useEffect, useMemo, useRef, useState } from "react";
import { App, Button, Input, InputNumber, Select } from "antd";
import { AppModal } from "../app-modal";
import { resolveMediaUrl as resolveVideoMediaUrl, type CanvasNodeData } from "./video-media-adapter";
import { resolveVideoCatalogInputSchema, type VideoCatalogEntry } from "../../application/videoModelCatalog";
import { videoReferenceDurationError } from './video-reference-validation';
const nanoid = () => crypto.randomUUID();
type CanvasVideoEditOperation = string;
type AiConfig = { model: string; videoModel?: string; videoSeconds?: string; models: readonly VideoCatalogEntry[] };
export type CanvasVideoSegmentItem = { id: string; startMs: number; endMs: number; sourceNodeId?: string; sourceStorageKey?: string; sourceUrl?: string };
export type CanvasVideoSegmentParams = {
    mode: "audio" | "video";
    startMs: number;
    endMs: number;
    prompt?: string;
    segments?: CanvasVideoSegmentItem[];
    model?: string;
    operation?: CanvasVideoEditOperation;
};

type Props = { node: CanvasNodeData; open: boolean; mode: "audio" | "video"; config: AiConfig; onClose: () => void; onConfirm: (params: CanvasVideoSegmentParams) => void | Promise<void> };
const operationLabels: Partial<Record<CanvasVideoEditOperation, string>> = {
    extend: "视频续写",
    inpaint: "局部修改",
    replace_element: "元素替换",
    camera_motion: "运镜调整",
    style_transfer: "风格迁移",
    reference_to_video: "参考视频生成",
    enhance: "画质增强",
};

/** 只选择一个模型参考或声音样本范围，专业剪辑交给外部工具。 */
export function CanvasVideoSegmentDialog({ node, open, mode, config, onClose, onConfirm }: Props) {
    const { message } = App.useApp();
    const player = useRef<HTMLVideoElement>(null);
    const [url, setUrl] = useState("");
    const [error, setError] = useState("");
    const [duration, setDuration] = useState(0);
    const [start, setStart] = useState(0);
    const [end, setEnd] = useState(0);
    const [prompt, setPrompt] = useState("");
    const models = useMemo(() => config.models.filter(row => row.usable && row.inputSchema.video.enabled).map(row => row.id), [config.models]);
    const [model, setModel] = useState("");
    const [operation, setOperation] = useState<CanvasVideoEditOperation>("reference_to_video");
    const submitted = useRef(false);
    useEffect(() => {
        if (!open) return;
        let active = true;
        submitted.current = false;
        setUrl("");
        setError("");
        setStart(0);
        setEnd(0);
        setDuration(0);
        setPrompt("");
        setModel(models.includes(config.videoModel || config.model) ? config.videoModel || config.model : models[0] || "");
        void resolveVideoMediaUrl(node.metadata?.storageKey, node.metadata?.content || "")
            .then((source) => {
                if (active) {
                    setUrl(source);
                    if (!source) setError("视频不可用，请重新选择素材");
                }
            })
            .catch((cause) => {
                if (active) setError(cause instanceof Error ? cause.message : "读取视频失败");
            });
        return () => {
            active = false;
        };
    }, [open, node.id, node.metadata?.storageKey, node.metadata?.content]);
    const resolvedModel = model;
    const operations = useMemo(() => {
      const modes = config.models.find(row => row.id === model)?.modes;
      const entry = config.models.find(row => row.id === model);
      return modes?.length && entry ? modes.filter(mode => resolveVideoCatalogInputSchema(entry, mode.mode.id).video.enabled).map(mode => mode.mode.id) : ['reference_to_video'];
    }, [config.models, model]);
    useEffect(() => {
        if (operations.length && !operations.includes(operation)) setOperation(operations[0]);
    }, [operations, operation]);
    const validRange = Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end <= duration && end - start >= 0.1;
    const entry = config.models.find(row => row.id === resolvedModel);
    const rangeError = mode === 'video' && entry && validRange && operations.includes(operation) ? videoReferenceDurationError(entry, [(end - start) * 1000], entry.modes?.length ? operation : undefined) : '';
    const confirm = () => {
        if (submitted.current || !validRange) return;
        if (mode === "video" && (!models.includes(resolvedModel) || !operations.includes(operation))) {
            message.warning("请选择支持参考视频的模型与模式");
            return;
        }
        if (rangeError) { message.warning(rangeError); return; }
        const range = { startMs: Math.round(start * 1000), endMs: Math.round(end * 1000) };
        submitted.current = true;
        Promise.resolve(onConfirm(mode === "audio" ? { mode, ...range } : { mode, ...range, segments: [{ id: nanoid(), ...range, sourceNodeId: node.id }], model: resolvedModel, operation, prompt: prompt.trim() })).finally(() => { submitted.current = false; });
    };
    return (
        <AppModal className="canvas-themed-surface siqi-video-dialog" open={open} onCancel={onClose} title={mode === "video" ? "选择参考片段" : "提取声音样本"} footer={null} width={640} centered destroyOnHidden>
            <div className="space-y-4">
                {url && !error ? (
                    <video
                        ref={player}
                        src={url}
                        controls
                        playsInline
                        preload="metadata"
                        className="max-h-[40vh] w-full rounded-[var(--r-lg)] bg-[var(--media-surface)]"
                        onLoadedMetadata={(event) => {
                            const value = event.currentTarget.duration;
                            if (Number.isFinite(value) && value > 0) {
                                setDuration(value);
                                setEnd(value);
                            } else setError("无法读取视频时长");
                        }}
                        onError={() => setError("视频预览失败，请检查素材")}
                    />
                ) : (
                    <p role={error ? "alert" : "status"}>{error || "正在读取视频…"}</p>
                )}
                <div className="flex flex-wrap items-end gap-3">
                    <label>
                        起点（秒）
                        <InputNumber aria-label="参考片段起点（秒）" min={0} max={duration} step={0.1} value={start} onChange={(value) => setStart(value ?? 0)} />
                    </label>
                    <label>
                        终点（秒）
                        <InputNumber aria-label="参考片段终点（秒）" min={0} max={duration} step={0.1} value={end} onChange={(value) => setEnd(value ?? 0)} />
                    </label>
                    <Button
                        disabled={!duration}
                        onClick={() => {
                            if (player.current) {
                                player.current.currentTime = start;
                                void player.current.play().catch(() => undefined);
                            }
                        }}
                    >
                        预览起点
                    </Button>
                    <Button
                        disabled={!duration}
                        onClick={() => {
                            setStart(0);
                            setEnd(duration);
                        }}
                    >
                        使用全部
                    </Button>
                </div>
                {mode === "video" ? (
                    <>
                        <div className="grid grid-cols-2 gap-3">
                            <Select aria-label="参考视频模型" value={resolvedModel || undefined} onChange={setModel} options={config.models.filter(row => models.includes(row.id)).map(row => ({ value: row.id, label: row.modelLabel }))} />
                            <Select value={operation} options={operations.map((value) => ({ value, label: operationLabels[value] || config.models.find(row => row.id === model)?.modes?.find(mode => mode.mode.id === value)?.mode.label || value }))} onChange={(value) => setOperation(value as CanvasVideoEditOperation)} />
                        </div>
                        <Input.TextArea aria-label="参考片段生成提示词" value={prompt} onChange={(event) => setPrompt(event.target.value)} autoSize={{ minRows: 2, maxRows: 4 }} placeholder="描述希望生成的内容…" />
                        
                    </>
                ) : (
                    <p className="text-xs text-muted-foreground">保留原视频音轨，输出格式由可用编码器决定。</p>
                )}
                {rangeError && <p role="alert" className="text-sm">{rangeError}</p>}
                <div className="flex justify-end gap-2">
                    <Button onClick={onClose}>取消</Button>
                    <Button type="primary" disabled={!validRange || Boolean(error) || Boolean(rangeError) || (mode === "video" && !models.length)} onClick={confirm}>
                        {mode === "video" ? "创建参考与生成节点" : "保存声音样本"}
                    </Button>
                </div>
            </div>
        </AppModal>
    );
}
