import type { NodeAction } from '../../overlays/nodeActions';
import type { ToolbarTool } from '../canvas-node-tool-menu';

// SIQI node-hover-tools.tsx and canvas-node-toolbar.tsx: retain the video Dock
// hierarchy while invoking the host's existing original-aware action contracts.
const placements: Record<string, Pick<ToolbarTool, 'group' | 'order' | 'section'>> = {
  retry: { group: 'primary', order: 5 },
  'siqi-video-remake': { group: 'primary', order: 9 },
  'siqi-video-segment': { group: 'primary', order: 10 },
  'siqi-video-frames': { group: 'process', order: 10, section: '提取素材' },
  'siqi-video-audio': { group: 'process', order: 20, section: '提取素材' },
  'siqi-video-enhance': { group: 'process', order: 30, section: '画质' },
  'siqi-video-depth': { group: 'process', order: 31, section: '深度' },
  'siqi-video-crop': { group: 'process', order: 40, section: '画面' },
  'siqi-video-versions': { group: 'workspace', order: 10, section: '版本' },
  'stage-video-parse': { group: 'primary', order: 12 },
  'stage-video-extend': { group: 'primary', order: 13 },
  'stage-remove-subtitles': { group: 'process', order: 42, section: '视频精修' },
  'stage-audio-optimize': { group: 'process', order: 43, section: '视频精修' },
  'stage-video-trim': { group: 'process', order: 44, section: '视频精修' },
  'stage-video-doodle': { group: 'process', order: 45, section: '视频精修' },
  'stage-add-to-film': { group: 'workspace', order: 15, section: '成片' },
  preview: { group: 'utility', order: 10 },
  download: { group: 'utility', order: 20, section: '素材' },
  saveAsset: { group: 'more', order: 40, section: '素材' },
  replaceVideo: { group: 'more', order: 45, section: '素材' },
  'siqi-video-subtitles': { group: 'more', order: 46, section: '素材' },
  generationDetails: { group: 'more', order: 10, section: '生成信息' },
  videoGenerationSettings: { group: 'more', order: 20, section: '生成信息' },
  copySourcePrompt: { group: 'more', order: 15, section: '生成信息' },
};

export function buildVideoToolbarTools(actions: readonly NodeAction[], invoke: (action: NodeAction) => void): ToolbarTool[] {
  return actions.map((action, index) => ({
    id: action.id, label: action.label, icon: action.icon, danger: action.tone === 'danger',
    ...(placements[action.id] ?? (action.id.startsWith('mediakit-') ? { group: 'process' as const, order: 50 + index, section: 'AI MediaKit' }
      : { group: 'more' as const, order: 100 + index, section: '节点操作' })),
    onClick: () => invoke(action),
  })).sort((left, right) => left.order - right.order);
}
