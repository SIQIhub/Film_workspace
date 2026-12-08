import { useRef, useState } from 'react';
import { UiButton, UiModal, UiSelect, UiSwitch, UiTextArea } from '@/components/ui';
import { submitCustomChatCompletion } from '@/features/channels/runtime/channelChat';
import { useCanvasStore } from '@/stores/canvasStore';
import { useChatModelCatalog } from '../application/chatModelCatalog';
import { normalizePortraitTextureSettings, PORTRAIT_TEXTURE_GROUPS } from '../application/portraitTexture';
import type { ImageEditNodeData } from '../domain/canvasNodes';
import type { PromptDraft } from './usePromptDraft';

export function ImageDraftSettings({ nodeId, data, draft, onClose }: {
  nodeId: string; data: ImageEditNodeData; draft: PromptDraft; onClose(): void;
}) {
  const catalog = useChatModelCatalog();
  const update = useCanvasStore(state => state.updateNodeData);
  const model = catalog.find(item => item.id === data.promptOptimizerModel && item.usable);
  const [busy, setBusy] = useState(false);
  const selection = useRef(model?.id); selection.current = model?.id;
  const [suggestion, setSuggestion] = useState<{ original: string; text: string } | null>(null);
  const [error, setError] = useState('');
  const texture = normalizePortraitTextureSettings(data.portraitTexture);
  const polish = async () => {
    if (busy || !model) return;
    const original = draft.read();
    if (!original.trim()) return;
    setBusy(true); setError(''); setSuggestion(null);
    try {
      const response = await submitCustomChatCompletion(model.id, {
        model: model.modelId, messages: [
          { role: 'system', content: '润色用户的图片生成提示词。保留原意、语言和所有 @素材引用，只返回可直接使用的提示词。' },
          { role: 'user', content: original },
        ],
      });
      if (selection.current !== model.id) return;
      if (!response.text.trim()) throw new Error('模型未返回提示词');
      setSuggestion({ original, text: response.text.trim() });
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  };
  return <UiModal isOpen onClose={onClose} title="图片草稿设置" widthClassName="w-[min(560px,90vw)]"
    footer={<><UiButton variant="ghost" onClick={onClose}>关闭</UiButton>{suggestion && <UiButton variant="primary" onClick={() => {
      if (draft.read() !== suggestion.original) { setError('原提示词已变化，请重新润色'); return; }
      draft.flush(suggestion.text); onClose();
    }}>应用润色建议</UiButton>}</>}>
    <div className="flex flex-col gap-3">
      <label className="flex items-center justify-between gap-2">提示词字号
        <UiSelect aria-label="提示词字号" value={Number(data.composerFontSize) || 13} onChange={e => update(nodeId, { composerFontSize: Number(e.target.value) })}>
          {[12,13,14,16,18,20,24].map(size => <option key={size} value={size}>{size} px</option>)}
        </UiSelect></label>
      <label className="flex items-center justify-between gap-2">用 Tab 关联素材名称
        <UiSwitch aria-label="自动关联引用" checked={data.composerAutoLink !== false} onCheckedChange={checked => update(nodeId,{ composerAutoLink: checked })} /></label>
      <label className="flex items-center justify-between gap-2">提示词润色模型
        <UiSelect disabled={busy} aria-label="润色模型" value={String(data.promptOptimizerModel || '')} onChange={e => { setSuggestion(null); update(nodeId, { promptOptimizerModel: e.target.value }); }}>
          <option value="">停用</option>{catalog.filter(entry => entry.usable).map(entry => <option key={entry.id} value={entry.id}>{entry.providerLabel} · {entry.modelLabel}</option>)}
        </UiSelect></label>
      {model && <UiButton disabled={busy || !draft.read().trim()} onClick={() => void polish()}>{busy ? '正在润色…' : '润色当前草稿'}</UiButton>}
      {suggestion && <label>润色建议<UiTextArea rows={5} value={suggestion.text} onChange={e => setSuggestion({ ...suggestion, text: e.target.value })} /></label>}
      {data.portraitTexture && PORTRAIT_TEXTURE_GROUPS.map(group => <label key={group.key} className="flex items-center justify-between gap-2">{group.label}
        <UiSelect aria-label={group.label} value={texture[group.key]} onChange={e => update(nodeId, { portraitTexture: { ...texture, [group.key]: e.target.value } })}>
          {group.options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
        </UiSelect></label>)}
      {error && <p role="alert">{error}</p>}
    </div>
  </UiModal>;
}
