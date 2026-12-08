import { useEffect, useState } from 'react';
import { create } from 'zustand';
import { open } from '@tauri-apps/plugin-dialog';
import { isTauri } from '@tauri-apps/api/core';
import { persistImageSource, persistVideoSource } from '@/commands/image';
import { AppModal } from '@/features/canvas/siqi/app-modal';
import { UiButton, UiCheckbox, UiInput, UiSelect } from '@/components/ui';
import { openSettingsDialog } from '@/features/settings/settingsEvents';
import { useCanvasStore } from '@/stores/canvasStore';
import { useProjectStore } from '@/stores/projectStore';
import type { JsonValue } from '@/features/channels/runtime/types';
import { mediaKitFieldValue, mediaKitInputExtensions, mediaKitTool, setMediaKitField, type MediaKitToolId } from './catalog';
import { importMediaKitAudio, requireMediaKitTarget, resolveMediaKitTarget, submitMediaKitCanvas, type MediaKitTarget } from './execution';

const labels: Record<string, string> = { standard: '标准版', professional: '专业版', low: '低', medium: '中', high: '高', black: '黑色', white: '白色', green: '绿色',
  general: '通用主体', human: '人像', product: '商品', Audio: '通用音频', Music: '音乐', full_screen_text_erase: '全图文字', full_screen_icon_erase: '全图图标' };

export function MediaKitOptionsForm({ toolId, values, onChange, disabled }: { toolId: MediaKitToolId; values: Record<string, JsonValue>;
  onChange(values: Record<string, JsonValue>): void; disabled?: boolean }) {
  const tool = mediaKitTool(toolId);
  return <div className="grid gap-3 sm:grid-cols-2">{tool.fields.map(field => {
    if (field.key === 'background_color' && values.format !== 'MP4') return null;
    if (field.key.startsWith('video.scale_') && field.key !== 'video.scale_type') {
      const mode = mediaKitFieldValue(values, 'video.scale_type');
      if (mode === 0 || (mode === 1 ? !['video.scale_short', 'video.scale_long'].includes(field.key) : !['video.scale_width', 'video.scale_height'].includes(field.key))) return null;
    }
    const value = mediaKitFieldValue(values, field.key);
    const change = (next: JsonValue | undefined) => onChange(setMediaKitField(values, field.key, next));
    return <label key={field.key} className={`flex flex-col gap-1.5 text-xs ${field.type === 'text' ? 'sm:col-span-2' : ''}`}>
      <span>{field.label}</span>
      {field.type === 'select' ? <UiSelect value={String(value ?? '')} disabled={disabled} onChange={event => change(event.target.value)}>
        {field.options?.map(option => <option key={option} value={option}>{labels[option] ?? option}</option>)}
      </UiSelect> : field.type === 'boolean' ? <UiCheckbox aria-label={field.label} checked={value === true} disabled={disabled} onCheckedChange={change} />
        : field.type === 'text' ? <textarea className="min-h-24 rounded-md border border-[var(--line)] bg-transparent p-2 text-sm" value={String(value ?? '')} disabled={disabled} onChange={event => change(event.target.value)} />
          : <UiInput type="number" value={typeof value === 'number' ? value : ''} placeholder="沿用默认" min={field.min} max={field.max} step={field.step} disabled={disabled} onChange={event => change(event.target.value === '' ? undefined : Number(event.target.value))} />}
    </label>;
  })}</div>;
}
export async function pickMediaKitFiles(kind: 'image' | 'video' | 'audio', multiple: boolean, toolId: MediaKitToolId): Promise<string[]> {
  if (!isTauri()) throw new Error('请在桌面应用中选择文件');
  const extensions = mediaKitInputExtensions(toolId, kind);
  const selected = await open({ multiple, directory: false, filters: [{ name: kind === 'video' ? '视频' : kind === 'image' ? '图片' : '音频', extensions }] });
  const files = typeof selected === 'string' ? [selected] : selected ?? [];
  const imported: string[] = [];
  for (const source of files) {
    if (kind === 'image') imported.push(await persistImageSource(source));
    else if (kind === 'video') imported.push(await persistVideoSource(source));
    else imported.push(await importMediaKitAudio(source));
  }
  return imported;
}
const useToolDialog = create<{ target: (MediaKitTarget & { toolId: MediaKitToolId }) | null }>(() => ({ target: null }));
export function openMediaKitTool(toolId: MediaKitToolId, anchorId: string): void {
  const tool = mediaKitTool(toolId);
  useToolDialog.setState({ target: { ...resolveMediaKitTarget(anchorId, tool.media), toolId } });
}
export function MediaKitToolsHost() {
  const target = useToolDialog(state => state.target);
  return target && <MediaKitToolDialog key={`${target.projectId}:${target.sourceId}:${target.toolId}`} target={target} onClose={() => useToolDialog.setState({ target: null })} />;
}
function MediaKitToolDialog({ target, onClose }: { target: MediaKitTarget & { toolId: MediaKitToolId }; onClose(): void }) {
  const [toolId, setToolId] = useState(target.toolId);
  const tool = mediaKitTool(toolId);
  const [values, setValues] = useState<Record<string, JsonValue>>(structuredClone(tool.defaults));
  const [files, setFiles] = useState<{ original: string; target?: MediaKitTarget }[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const projectId = useProjectStore(state => state.currentProjectId);
  const nodes = useCanvasStore(state => state.nodes);
  useEffect(() => { if (projectId !== target.projectId) onClose(); }, [projectId, target.projectId, onClose]);
  const extraKind = tool.extra === 'videos' ? 'video' : tool.extra;
  const available = extraKind ? nodes.flatMap(node => {
    try { const item = resolveMediaKitTarget(node.id, extraKind); return item.sourceId === target.sourceId ? [] : [{ id: node.id, label: String(node.data.displayName || node.id), target: item }]; }
    catch { return []; }
  }) : [];
  const choose = async () => {
    setBusy(true); setError('');
    try {
      const selected = (await pickMediaKitFiles(extraKind!, tool.extra === 'videos', toolId)).map(original => ({ original }));
      setFiles(current => tool.extra === 'videos' ? [...current, ...selected] : selected.length ? selected.slice(0, 1) : current);
    }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  };
  const submit = async () => {
    setBusy(true); setError('');
    try {
      const sources = files.map(file => file.original);
      await submitMediaKitCanvas(target, toolId, values,
        tool.extra === 'image' ? { image: sources[0] } : tool.extra === 'audio' ? { audio: sources[0] } : { additionalVideos: sources },
        { verifySource: () => { for (const file of files) if (file.target) requireMediaKitTarget(file.target); } });
      onClose();
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  };
  return <AppModal open title={tool.label} onCancel={busy ? undefined : onClose} maskClosable={!busy} closable={!busy} width={580}
    footer={<div className="flex justify-end gap-2"><UiButton variant="ghost" disabled={busy} onClick={onClose}>取消</UiButton><UiButton disabled={busy || !isTauri()} onClick={() => void submit()}>{busy ? '正在准备任务…' : '开始处理'}</UiButton></div>}>
    <div className="space-y-4">
      <p className="text-xs text-text-muted">使用火山云端处理并按服务规则计费。保留原件，结果生成新节点。</p>
      {(target.toolId === 'erase-video-subtitle' || target.toolId === 'erase-video-subtitle-pro') && <label className="flex flex-col gap-1.5 text-xs">擦除版本
        <UiSelect disabled={busy} value={toolId} onChange={event => { const next = event.target.value as MediaKitToolId; setToolId(next); setValues(structuredClone(mediaKitTool(next).defaults)); }}>
          <option value="erase-video-subtitle">标准版</option><option value="erase-video-subtitle-pro">精细化版</option>
        </UiSelect></label>}
      <MediaKitOptionsForm toolId={toolId} values={values} onChange={setValues} disabled={busy} />
      {toolId.startsWith('matte-') && <p className="text-xs text-text-muted">MOV、WebM 保留透明通道；MP4 使用所选纯色背景。MOV 原件可下载，预览取决于系统支持。</p>}
      {toolId === 'drama-recap' && <p className="text-xs text-text-muted">原片需要内嵌硬字幕，适用于真人剧情。单片不超过 120 分钟，总时长不超过 300 分钟。</p>}
      {extraKind && <div className="space-y-2">
        <h3 className="text-sm">{tool.extra === 'image' ? '目标人脸图片' : tool.extra === 'audio' ? '驱动音频' : '追加视频（按顺序处理）'}</h3>
        <div className="flex gap-2"><UiButton disabled={busy} onClick={() => void choose()}>选择文件</UiButton>
          <UiSelect aria-label="选择画布素材" value="" disabled={busy} onChange={event => {
            const selected = available.find(item => item.id === event.target.value);
            if (!selected) return;
            const file = { original: selected.target.original, target: selected.target };
            setFiles(current => tool.extra === 'videos' ? [...current, file] : [file]);
          }}>
            <option value="">选择画布素材…</option>{available.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
          </UiSelect></div>
        {files.map(({ original }, index) => <div key={`${index}:${original}`} className="flex items-center gap-2 text-xs"><span className="min-w-0 flex-1 truncate">{index + 1}. {original.split(/[\\/]/).pop()}</span>
          {tool.extra === 'videos' && index > 0 && <UiButton variant="ghost" size="sm" disabled={busy} onClick={() => setFiles(current => { const next = [...current]; [next[index - 1], next[index]] = [next[index], next[index - 1]]; return next; })}>上移</UiButton>}
          <UiButton variant="ghost" size="sm" disabled={busy} onClick={() => setFiles(current => current.filter((_, itemIndex) => itemIndex !== index))}>移除</UiButton></div>)}
      </div>}
      {toolId === 'face-swap-video' && <p className="text-xs text-text-muted">处理画面中主要人脸；多人画面可能出现目标切换。</p>}
      {error && <p role="alert" className="text-sm text-red-500">{error}</p>}
      <UiButton variant="ghost" disabled={busy} onClick={() => { onClose(); openSettingsDialog({ category: 'mediakit' }); }}>打开 AI MediaKit CLI 设置</UiButton>
    </div>
  </AppModal>;
}
