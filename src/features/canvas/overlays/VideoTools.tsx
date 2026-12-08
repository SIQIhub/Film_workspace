import { lazy, Suspense } from 'react';
import { create } from 'zustand';
import { AudioLines, Clapperboard, Crop, Film, History, Layers, Sparkles, Scissors, FileDown } from 'lucide-react';
import type { NodeAction } from './nodeActions';
import { useCanvasStore } from '@/stores/canvasStore';
import { useProjectStore } from '@/stores/projectStore';
import { generatedVideoVersions, resolveVideoNodeResult } from '../application/videoNodeResult';
import { createVideoRemakeDraft, requireVideoTarget, type VideoActionTarget } from '../application/videoToolbarOperations';
import { buildVideoModelCatalog } from '../application/videoModelCatalog';
import { getChannelCatalogProviders } from '@/features/channels/application/channelCatalog';
import { useSettingsStore } from '@/stores/settingsStore';
import { MEDIAKIT_TOOLS } from '@/features/mediakit/catalog';
import { openMediaKitTool } from '@/features/mediakit/MediaKitTools';

export type SiqiVideoTool = 'frames' | 'audio' | 'segment' | 'remake' | 'enhance' | 'depth' | 'crop' | 'versions';
export type VideoToolTarget = VideoActionTarget & { tool: SiqiVideoTool };
const Editor = lazy(() => import('./VideoToolEditor'));
const useDialog = create<{ target: VideoToolTarget | null }>(() => ({ target: null }));
export function openSiqiVideoTool(tool: SiqiVideoTool, anchorId: string) {
  const graph = useCanvasStore.getState();
  const owner = resolveVideoNodeResult(anchorId, graph.nodes, graph.edges);
  if (!owner) throw new Error('此节点尚无可用的视频结果');
  const target: VideoToolTarget = { tool, anchorId, sourceId: owner.id, original: owner.data.localVideoUrl || owner.data.videoUrl || '', projectId: useProjectStore.getState().currentProjectId };
  requireVideoTarget(target); useDialog.setState({ target });
}
export function siqiVideoActions(anchorId: string): NodeAction[] {
  const graph = useCanvasStore.getState();
  const owner = resolveVideoNodeResult(anchorId, graph.nodes, graph.edges);
  if (!owner || owner.data.isGenerating) return [];
  const entries = [ ['frames', '提取画面', Film], ['audio', '提取音频', AudioLines], ['segment', '参考片段', Scissors],
    ['depth', '相对深度', Layers], ['crop', '裁剪视频', Crop] ] as const;
  const actions: NodeAction[] = entries.map(([tool, label, Icon]) => ({ id: `siqi-video-${tool}`, label, icon: <Icon />, disclosure: true,
    effect: { kind: 'run', run: () => openSiqiVideoTool(tool, anchorId) } }));
  actions.push(...MEDIAKIT_TOOLS.filter(tool => tool.media === 'video').map(tool => ({
    id: tool.id === 'enhance-video-generative' ? 'siqi-video-enhance' : `mediakit-${tool.id}`, label: tool.label, icon: <Sparkles />, disclosure: true,
    effect: { kind: 'run' as const, run: () => openMediaKitTool(tool.id, anchorId) },
  })));
  if (!owner.data.fileUpload) actions.splice(3, 0, { id: 'siqi-video-remake', label: '视频复刻', icon: <Clapperboard />, effect: { kind: 'run', run: () => {
    createVideoRemakeDraft({ anchorId, sourceId: owner.id, original: owner.data.localVideoUrl || owner.data.videoUrl || '', projectId: useProjectStore.getState().currentProjectId },
      buildVideoModelCatalog(getChannelCatalogProviders(), useSettingsStore.getState().dreaminaStatus));
  } } });
  if (generatedVideoVersions(anchorId, graph.nodes, graph.edges).ready.length > 1) actions.push({ id: 'siqi-video-versions', label: '历史版本', icon: <History />, disclosure: true, effect: { kind: 'run', run: () => openSiqiVideoTool('versions', anchorId) } });
  if (Array.isArray(owner.data.subtitleEntries) && owner.data.subtitleEntries.length) actions.push({ id: 'siqi-video-subtitles', label: '下载字幕', icon: <FileDown />, effect: { kind: 'run', run: () => downloadVideoSubtitles(anchorId) } });
  return actions;
}
export function VideoToolsHost() {
  const target = useDialog(state => state.target);
  return target && <Suspense fallback={null}><Editor key={`${target.projectId}:${target.anchorId}:${target.sourceId}:${target.tool}`} target={target} onClose={() => useDialog.setState({ target: null })} /></Suspense>;
}
export function downloadVideoSubtitles(anchorId: string) {
  const graph = useCanvasStore.getState();
  const owner = resolveVideoNodeResult(anchorId, graph.nodes, graph.edges);
  const entries = owner?.data.subtitleEntries;
  if (!Array.isArray(entries)) throw new Error('此视频没有字幕');
  const stamp = (ms: number) => { const n = Math.max(0, Math.round(ms)); return `${String(Math.floor(n / 3600000)).padStart(2,'0')}:${String(Math.floor(n / 60000) % 60).padStart(2,'0')}:${String(Math.floor(n / 1000) % 60).padStart(2,'0')},${String(n % 1000).padStart(3,'0')}`; };
  const content = entries.flatMap((raw, index) => {
    if (!raw || typeof raw !== 'object') return [];
    const row = raw as Record<string, unknown>;
    if (typeof row.startMs !== 'number' || typeof row.endMs !== 'number' || typeof row.text !== 'string') return [];
    return [`${index + 1}\n${stamp(row.startMs)} --> ${stamp(row.endMs)}\n${row.text}\n`];
  }).join('\n');
  if (!content) throw new Error('字幕格式无效');
  const url = URL.createObjectURL(new Blob([content], { type: 'application/x-subrip;charset=utf-8' }));
  const link = document.createElement('a'); link.href = url; link.download = '字幕.srt'; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
