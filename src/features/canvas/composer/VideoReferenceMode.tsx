import { useState } from 'react';
import { Layers } from 'lucide-react';
import { MenuItem, MenuSurface, anchorAbove, type MenuAnchor } from '@/components/ui';
import type { AiVideoNodeData } from '../domain/canvasNodes';
import type { VideoInputSchema } from '../application/videoInputSchema';

export function VideoReferenceMode({ data, schema, imageCount, mediaCount, firstImageId, onChange }: { data: AiVideoNodeData; schema?: VideoInputSchema; imageCount: number; mediaCount: number; firstImageId?: string; onChange(patch: Partial<AiVideoNodeData>): void }) {
  const [anchor, setAnchor] = useState<MenuAnchor | null>(null);
  const mode = data.videoReferenceMode || (mediaCount ? 'all' : 'text');
  const options = [{ value: 'text' as const, label: '文生视频', disabled: false }, { value: 'all' as const, label: '全能参考', disabled: !mediaCount },
    { value: 'frames' as const, label: !schema?.images.roles.includes('lastFrame') ? '首帧参考' : '首尾帧参考', disabled: !imageCount || schema?.images.enabled === false }];
  const label = options.find(item => item.value === mode)?.label || '视频参考模式';
  return <><button className="composer-chip composer-chip--icon" type="button" title={label} aria-label={`视频参考模式：${label}`} aria-expanded={Boolean(anchor)} disabled={data.isGenerating || data.imagePositionLocked === true} onClick={event => setAnchor(anchor ? null : anchorAbove(event.currentTarget))}><Layers /></button>
    {anchor && <MenuSurface anchor={anchor} label="视频参考模式" onClose={() => setAnchor(null)}>{options.map(item => <MenuItem key={item.value} label={item.label} aria-pressed={mode === item.value} disabled={item.disabled} onClick={() => { onChange({ videoReferenceMode: item.value, channelModeId: undefined, videoRemake: undefined, referenceSlots: undefined,
      ...(item.value === 'frames' ? { videoStartFrameNodeId: data.videoStartFrameNodeId || firstImageId,
        ...((schema?.images.max ?? 0) < 2 || !schema?.images.roles.includes('lastFrame') ? { videoEndFrameNodeId: undefined } : {}) } : {}) }); setAnchor(null); }} />)}</MenuSurface>}</>;
}
