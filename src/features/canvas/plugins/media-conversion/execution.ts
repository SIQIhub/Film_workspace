import { useCanvasStore } from '@/stores/canvasStore';
import { useProjectStore } from '@/stores/projectStore';
import { pluginInputs } from '../shared/graph';
import { persistPluginMedia, resolvePluginMedia } from '../shared/media';
import { isPluginEnabled, subscribePluginRegistry, assertPluginPermissions } from '../registry';
import type { CanvasPluginNodeData } from '../types';
import { convertImageLocally, LocalImageConversionError } from './local-converter';
import { createDefaultMediaConversionState, mediaConversionSourceFingerprint, type MediaConversionOperation, type MediaConversionNodeState } from './contracts';
import { LocalRuntimeClientError } from './runtime/local-runtime-session';

export interface LocalModelRuntime {
  run(source: string, operation: 'lineart' | 'depth' | 'pose', signal: AbortSignal): Promise<{ blob: Blob; width: number; height: number; personCount?: number }>;
}
let localRuntime: LocalModelRuntime | null = null;
/** Only a real installed runtime may register here; no synthetic output fallback. */
export function registerLocalConversionRuntime(runtime: LocalModelRuntime | null) { localRuntime = runtime; }
const active = new Map<string, AbortController>();
export const isConversionRunning = (id: string) => active.has(id);
export function cancelMediaConversion(id: string) { active.get(id)?.abort(); }
export function changeConversionOperation(id: string, operation: MediaConversionOperation) {
  cancelMediaConversion(id);
  const canvas = useCanvasStore.getState();
  const node = canvas.nodes.find(node => node.id === id);
  if (!node) return;
  const state = (node.data as CanvasPluginNodeData).mediaConversion ?? createDefaultMediaConversionState();
  canvas.updateNodeData(id, { imageUrl: null, mediaConversion: { ...state, operation, status: state.resultStorageKey ? 'stale' : 'idle', errorCode: undefined, errorMessage: undefined, runId: undefined, updatedAt: new Date().toISOString() } });
}
export async function runMediaConversion(id: string): Promise<void> {
  if (active.has(id)) return;
  assertPluginPermissions('media-conversion', ['canvas.read', 'canvas.write', 'media.read']);
  const initial = useCanvasStore.getState();
  const node = initial.nodes.find(item => item.id === id);
  if (!node || node.data.enabled === false || node.data.pluginEnabled === false || !isPluginEnabled('media-conversion')) throw new Error('转换插件或节点未启用');
  const inputs = pluginInputs(id, initial.nodes, initial.edges);
  const connected = initial.edges.filter(edge => edge.target === id && edge.data?.provenance !== 'generationResult');
  if (inputs.length !== 1 || new Set(connected.map(edge => edge.source)).size !== 1) throw new Error('转换节点需要一个可读的图片或视频原件');
  const state = (node.data as CanvasPluginNodeData).mediaConversion ?? createDefaultMediaConversionState();
  const operation = state.operation;
  const source = inputs[0];
  const fingerprint = mediaConversionSourceFingerprint(source);
  const projectId = useProjectStore.getState().currentProjectId;
  const runId = crypto.randomUUID();
  const controller = new AbortController();
  active.set(id, controller);
  const current = () => {
    if (useProjectStore.getState().currentProjectId !== projectId) return undefined;
    const canvas = useCanvasStore.getState();
    const target = canvas.nodes.find(item => item.id === id);
    const latest = (target?.data as CanvasPluginNodeData | undefined)?.mediaConversion;
    return target && latest?.runId === runId ? { canvas, target, latest } : undefined;
  };
  const update = (patch: Partial<MediaConversionNodeState>, output?: string) => {
    const owned = current();
    if (!owned) return;
    owned.canvas.updateNodeData(id, { mediaConversion: { ...owned.latest, ...patch, updatedAt: new Date().toISOString() }, ...(output ? { imageUrl: output, previewImageUrl: output } : { imageUrl: null }) });
  };
  initial.updateNodeData(id, { imageUrl: null, mediaConversion: { ...state, runId, status: 'processing', sourceNodeId: source.id, sourceFingerprint: fingerprint, errorCode: undefined, errorMessage: undefined, startedAt: new Date().toISOString() } });
  const check = () => {
    const owned = current();
    const latestInputs = owned ? pluginInputs(id, owned.canvas.nodes, owned.canvas.edges) : [];
    const connectedCount = owned ? new Set(owned.canvas.edges.filter(edge => edge.target === id && edge.data?.provenance !== 'generationResult').map(edge => edge.source)).size : 0;
    if (!owned || !isPluginEnabled('media-conversion') || connectedCount !== 1 || owned.target.data.enabled === false || owned.target.data.pluginEnabled === false || latestInputs.length !== 1 || mediaConversionSourceFingerprint(latestInputs[0]) !== fingerprint) controller.abort();
  };
  const stopCanvas = useCanvasStore.subscribe(check);
  const stopProject = useProjectStore.subscribe(check);
  const stopRegistry = subscribePluginRegistry(check);
  try {
    if (source.type === 'video') { update({ status: 'unavailable', errorCode: 'video_not_ready', errorMessage: '视频转换执行器尚未就绪' }); return; }
    if (operation === 'cutout') { update({ status: 'unavailable', errorCode: 'model_missing', errorMessage: '透明抠图执行器尚未就绪' }); return; }
    if (['lineart', 'depth', 'pose'].includes(operation) && !localRuntime) { update({ status: 'unavailable', errorCode: 'local_runtime_unavailable', errorMessage: '未连接本机模型服务' }); return; }
    const original = await resolvePluginMedia(source.metadata!.storageKey!);
    check(); controller.signal.throwIfAborted();
    const result = operation === 'grayscale' || operation === 'edge-canny'
      ? await convertImageLocally(original, operation, { signal: controller.signal, maxDimension: 1024 })
      : await localRuntime!.run(original, operation, controller.signal);
    check(); controller.signal.throwIfAborted();
    const people = 'personCount' in result && typeof result.personCount === 'number' ? result.personCount : undefined;
    if (operation === 'pose' && people === 0) { update({ status: 'skipped', detectedPeople: 0, errorCode: 'pose_no_person', errorMessage: '未检测到可用人物姿态' }); return; }
    const stored = await persistPluginMedia(result.blob);
    check(); controller.signal.throwIfAborted();
    update({ status: 'completed', resultStorageKey: stored, resultWidth: result.width, resultHeight: result.height, outputKind: 'image', detectedPeople: people, errorCode: undefined, errorMessage: undefined }, stored);
  } catch (error) {
    if (controller.signal.aborted) update({ status: state.resultStorageKey ? 'stale' : 'idle', errorCode: 'aborted', errorMessage: '转换已停止' });
    else update({ status: error instanceof LocalRuntimeClientError || error instanceof LocalImageConversionError && error.code === 'model_missing' ? 'unavailable' : 'error', errorCode: error instanceof LocalImageConversionError || error instanceof LocalRuntimeClientError ? error.code : 'conversion_failed', errorMessage: error instanceof Error ? error.message : String(error) });
  } finally { stopCanvas(); stopProject(); stopRegistry(); if (active.get(id) === controller) active.delete(id); }
}
