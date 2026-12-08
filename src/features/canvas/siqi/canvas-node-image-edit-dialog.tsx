import { useEffect, useState } from "react";
import { Button, Input, Modal } from "antd";
import { X, PenLine } from "lucide-react";
import { ModelConfigPicker, type ModelConfigValue } from "../ui/ModelConfigPicker";

export type CanvasImageEditPayload = { prompt: string; generationConfig?: ModelConfigValue };

export function CanvasNodeImageEditDialog({
    dataUrl,
    open,
    config,
    anchorId,
    preset,
    onClose,
    onConfirm,
}: {
    dataUrl: string;
    open: boolean;
    onClose: () => void;
    onConfirm: (payload: CanvasImageEditPayload) => void;
    config?: ModelConfigValue;
    anchorId?: string;
    preset?: "remove-background" | null;
}) {
    const [prompt, setPrompt] = useState(preset === "remove-background" ? "移除图片背景，保留主体完整轮廓、细节和边缘，输出透明背景。" : "");
    const [generationConfig, setGenerationConfig] = useState(config);

    useEffect(() => {
        if (open) setPrompt(preset === "remove-background" ? "移除图片背景，保留主体完整轮廓、细节和边缘，输出透明背景。" : "");
        if (open) setGenerationConfig(config);
    }, [config, open, dataUrl]);

    return (
        <Modal open={open && Boolean(dataUrl)} onCancel={onClose} footer={null} centered destroyOnHidden width={860} title={preset === "remove-background" ? "去除背景" : "图片编辑"}>
            <div className="grid gap-5 md:grid-cols-[minmax(0,1fr)_300px]">
                <div className="grid min-h-[320px] place-items-center overflow-hidden rounded-xl bg-(--canvas-node-field-bg) p-3">
                    <img src={dataUrl} alt="待编辑图片" className="max-h-[58vh] max-w-full object-contain" draggable={false} />
                </div>
                <div className="flex flex-col gap-4">
                    <label className="text-sm font-medium" htmlFor="siqi-image-edit-prompt">修改要求</label>
                    <Input.TextArea
                        id="siqi-image-edit-prompt"
                        autoFocus
                        rows={7}
                        value={prompt}
                        placeholder="描述要修改的内容"
                        onChange={(event) => setPrompt(event.target.value)}
                    />
                    <div className="space-y-2">
                        <div className="text-sm font-medium text-text-muted">编辑模型</div>
                        <ModelConfigPicker editAnchorId={anchorId} panelKey="siqi-image-edit" value={generationConfig} onChange={setGenerationConfig} />
                    </div>
                    <div className="mt-auto flex justify-end gap-2">
                        <Button icon={<X className="size-4" />} onClick={onClose}>取消</Button>
                        <Button type="primary" icon={<PenLine className="size-4" />} disabled={!prompt.trim()} onClick={() => onConfirm({ prompt: prompt.trim(), generationConfig })}>
                            开始编辑
                        </Button>
                    </div>
                </div>
            </div>
        </Modal>
    );
}
