import { useState } from 'react';
import { UiButton, UiCheckbox } from '@/components/ui';
import { addMediaKitScenes, readMediaKitScenes } from './scenes';

export function MediaKitScenes({ nodeId, value }: { nodeId: string; value: unknown }) {
  const scenes = readMediaKitScenes(value);
  const [selected, setSelected] = useState<number[]>([]);
  const [error, setError] = useState('');
  if (!scenes.length) return null;
  return <div className="mb-3 space-y-2 border-b border-[var(--line)] pb-3" onClick={event => event.stopPropagation()}>
    <p className="text-xs text-text-muted">片段已保存到本机，选择需要加入画布的片段。</p>
    {scenes.map((scene, index) => <label key={`${index}:${scene.videoUrl}`} className="flex items-center gap-2 text-xs">
      <UiCheckbox checked={selected.includes(index)} onCheckedChange={checked => setSelected(current => checked ? [...current, index] : current.filter(item => item !== index))} />
      {scene.label} · {scene.startSeconds.toFixed(2)}–{scene.endSeconds.toFixed(2)} 秒
    </label>)}
    <UiButton size="sm" disabled={!selected.length} onClick={() => { try { addMediaKitScenes(nodeId, selected); setSelected([]); setError(''); } catch (cause) { setError(String(cause)); } }}>添加所选片段到画布</UiButton>
    {error && <p role="alert" className="text-xs text-red-500">{error}</p>}
  </div>;
}
