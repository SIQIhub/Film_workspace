import { v4 as uuid } from 'uuid';
import { useCanvasStore } from '@/stores/canvasStore';
import { generatedVideoVersions } from '../application/videoNodeResult';

type HistoryVersion = { id: string; url?: string; content?: string; prompt?: string; createdAt?: number };

export function NodeVersionSelect({ nodeId, kind }: { nodeId: string; kind: 'text' | 'audio' | 'video' }) {
  const data = useCanvasStore(state => state.nodes.find(node => node.id === nodeId)?.data);
  const stored = data?.mediaVersions;
  if (!data || !Array.isArray(stored)) return null;
  const field = kind === 'text' ? 'content' : 'url';
  const versions = stored.filter((version): version is HistoryVersion =>
    typeof version?.id === 'string' && typeof version[field] === 'string' && Boolean(version[field]));
  if (!versions.length) return null;
  const current = kind === 'text' ? data.content || data.rawContent : kind === 'audio'
    ? data.localAudioUrl || data.audioUrl : data.localVideoUrl || data.videoUrl;
  return <select className="nodrag node-frame__badge" aria-label="切换历史版本"
    disabled={data.isGenerating === true || Boolean(data.generationJobId)}
    value={versions.find(version => version[field] === current)?.id ?? ''}
    onChange={event => {
      const chosen = versions.find(version => version.id === event.target.value);
      const latest = useCanvasStore.getState();
      if (!chosen || latest.nodes.find(node => node.id === nodeId)?.data !== data) return;
      const value = chosen[field];
      const history = typeof current === 'string' && current && !versions.some(version => version[field] === current)
        ? [...stored, { id: uuid(), [field]: current, prompt: data.sourcePrompt, createdAt: Date.now() }] : stored;
      const latestResultId = kind === 'video' ? generatedVideoVersions(nodeId, latest.nodes, latest.edges).latestResultId : undefined;
      const restored = kind === 'text' ? { content: value, rawContent: value, lastError: null }
        : kind === 'audio' ? { audioUrl: value, localAudioUrl: null, durationSeconds: null, lastError: null }
          : { videoUrl: value, localVideoUrl: null, thumbnailUrl: null, durationSeconds: null,
            videoVersionSelection: latestResultId ? { latestResultId, resultId: nodeId } : undefined };
      latest.updateNodeData(nodeId, { ...restored, sourcePrompt: chosen.prompt ?? '', mediaVersions: history,
        generationError: null, generationFailure: null, generationJobState: null });
    }}>
    <option value="" disabled>当前版本</option>
    {versions.map((version, index) => <option key={version.id} value={version.id}>版本 {index + 1}</option>)}
  </select>;
}
