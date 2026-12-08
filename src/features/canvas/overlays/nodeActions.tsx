import { isTauri } from '@tauri-apps/api/core';
import { useShallow } from 'zustand/react/shallow';
import { useMemo, type ReactNode } from 'react';
import { save } from '@tauri-apps/plugin-dialog';
import {
  AudioLines,
  BookmarkPlus,
  Camera,
  Copy,
  Download,
  FlipHorizontal2,
  FlipVertical2,
  Globe2,
  Grid3x3,
  Info,
  LayoutGrid,
  Maximize2,
  MessageSquare,
  NotebookPen,
  PenLine,
  Power,
  PowerOff,
  RotateCcw,
  RotateCw,
  Scissors,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Trash2,
  Ungroup,
  Upload,
  UserRoundPlus,
} from 'lucide-react';
import { canvasEventBus } from '../application/canvasServices';
import { generatedImageVersions, useImageNodeResult } from '../application/imageNodeResult';
import { failedImageSlots, retryFailedImageSlots, imageVersions, replaceNodeImage, requireImageTarget, copyOriginalImage, createReversePromptDraft, setImageNodeLocked, type ImageActionTarget } from '../application/imageToolbarOperations';
import { imageCreativeActions, openSiqiImageTool } from './ImageCreativeTools';
import { siqiVideoActions } from './VideoTools';
import { useVideoNodeResult } from '../application/videoNodeResult';
import { openVideoGenerationSettings, replaceNodeVideo, requireVideoTarget } from '../application/videoToolbarOperations';
import { useProjectStore } from '@/stores/projectStore';
import { downloadAssetSource } from '@/features/assets/ui/AssetMedia';
import { downloadAsset } from '@/features/assets/application/assetDownloads';
import { useTranslation } from 'react-i18next';

import {
  saveAudioSourceToPath,
  saveImageSourceToDirectory,
  saveImageSourceToDownloads,
  saveImageSourceToPath,
  saveVideoSourceToDirectory,
  saveVideoSourceToPath,
} from '@/commands/image';
import { canvasCommandRegistry } from '@/features/canvas/application/canvasCommandService';
import { runNodeMediaEdit, type MediaEditOperation } from '@/features/canvas/application/media';
import { saveNodesToAssets } from '@/features/canvas/application/selectionAssets';
import { CANVAS_GENERATION_NODE_TYPES } from '@/features/canvas/domain/canvasCapabilities';
import { openMediaEditor, mediaEditErrorText } from '@/features/canvas/ui/MediaEditDialog';


import { useCharacterLibraryStore } from '@/features/characters/store/characterLibraryStore';
import { isCharacterCard } from '@/features/characters/application/characterGraphReferences';
import { applyCharacterImage, openCharacterDetails, prepareCharacterMultiView } from '@/features/characters/application/characterCanvasActions';
import { openGenerationDraftOptionsEditor } from '@/features/canvas/ui/GenerationDraftOptionsDialog';
import { getCanvasHistoryReuseOptions } from '@/features/library/application/projectLibraryActions';
import { openKnowledgeCapture } from '@/features/knowledge/ui/KnowledgeCaptureDialog';
import {
  extractFileNameFromPath,
  resolveGeneratedImageSaveFileName,
  resolveGeneratedVideoSaveFileName,
  resolveSuggestedImageStem,
  resolveSuggestedVideoStem,
} from '@/features/canvas/application/generatedMediaNaming';
import { buildRetryGenerationFetchPatch, canRetryGenerationFetch } from '@/features/canvas/application/generationRetry';
import { CANVAS_COMMAND_VERSION } from '@/features/canvas/domain/canvasCommands';
import {
  CANVAS_NODE_TYPES,
  isAudioNode,
  isAiVideoNode,
  isExportImageNode,
  isImageEditNode,
  isUploadNode,
  isVideoNode,
  type CanvasNode,
} from '@/features/canvas/domain/canvasNodes';
import { getNodeSelectionToolbarMode } from '@/features/canvas/domain/nodeRegistry';
import { useCanvasStore } from '@/stores/canvasStore';
import type { PanelType } from '@/stores/panelStateStore';
import { useSettingsStore } from '@/stores/settingsStore';
import { openGenerationDetails } from '@/features/library/ui/GenerationDetailsDialog';
import { createStoryboardBatchFromNode } from '../siqi/batch/hostStoryboardImport';
import { appendStageToolbarActions } from './canvasStageToolbarActions';

/** What a toolbar action does when picked; the toolbar owns anchoring, menus and feedback. */
export type NodeActionEffect =
  | { kind: 'panel'; panel: PanelType }
  | { kind: 'run'; run: () => void | Promise<string | void> }
  /** Save media: one click when at most one download folder is configured, else a folder menu. */
  | { kind: 'download'; targets: DownloadTarget[] }
  /** Durable node source (asset-media/path/URL); the toolbar resolves it to a display URL on open. */
  | { kind: 'preview'; media: 'image' | 'video'; source: string };

export interface DownloadTarget {
  label: string;
  save: () => Promise<boolean>;
}

export interface NodeAction {
  id: string;
  label: string;
  icon: ReactNode;
  tone?: 'danger';
  imageTarget?: ImageActionTarget;
  validate?: () => void;
  /** Opens a panel or menu (renders a disclosure chevron). */
  disclosure?: boolean;
  effect: NodeActionEffect;
}

function sanitizeFileStem(raw: string): string {
  const compact = raw.trim().replace(/[<>:"/\\|?*\u0000-\u001f]+/g, '').replace(/\s+/g, '-');
  return compact.replace(/^\.+|\.+$/g, '') || 'audio';
}

export function inferAudioExtension(source: string, fallback = 'wav'): string {
  if (source.startsWith('asset-media:')) {
    try { return inferAudioExtension(`data:${decodeURIComponent(source.split(':')[1])};base64,`, fallback); }
    catch { return fallback; }
  }
  const mime = /^data:audio\/([^;,]+)/i.exec(source.trim());
  if (mime) {
    const subtype = mime[1].toLowerCase();
    if (subtype.includes('mpeg')) return 'mp3';
    if (subtype === 'mp4' || subtype === 'x-m4a') return 'm4a';
    if (subtype.includes('x-wav') || subtype.includes('wave')) return 'wav';
    return subtype.replace(/[^a-z0-9]+/g, '') || fallback;
  }
  let path = source;
  try { path = new URL(source).pathname; } catch { /* plain path */ }
  return /\.([a-z0-9]{2,5})(?:[?#].*)?$/i.exec(path)?.[1]?.toLowerCase() ?? fallback;
}

/**
 * How many leading actions fit in `available` pixels, given each action's measured width.
 * When not all fit, room is reserved for the "More" button. Returns 0 until measured.
 */
export function fitActionCount(widths: readonly number[], available: number, moreWidth: number, gap: number): number {
  if (widths.length === 0) return 0;
  const total = widths.reduce((sum, width) => sum + width, 0) + gap * (widths.length - 1);
  if (total <= available) return widths.length;
  let used = moreWidth;
  let count = 0;
  for (const width of widths) {
    if (used + gap + width > available) break;
    used += gap + width;
    count += 1;
  }
  return count;
}

const unique = (paths: readonly string[]) => Array.from(new Set(paths.map((path) => path.trim()).filter(Boolean)));

/**
 * Selection toolbar actions for one node, most frequent first. One list per node kind; the
 * toolbar decides how many fit. Generation inputs (functions, presets) live in the composer's
 * `/` menu, so generator nodes only get node-level actions here.
 */
export function useNodeActions(node: CanvasNode): NodeAction[] {
  const { t } = useTranslation();
  const imageOwner = useImageNodeResult(node.id);
  const videoOwner = useVideoNodeResult(node.id);
  const failedSlots = useCanvasStore(useShallow(state => isImageEditNode(node) ? failedImageSlots(node.id, state.nodes, state.edges).map(slot => slot.id) : []));
  const hasGenerationVersions = useCanvasStore(state => isImageEditNode(node) && imageOwner !== null
    && generatedImageVersions(node.id, state.nodes, state.edges).ready.some(result => result.id !== imageOwner.id));
  const downloadPresetPaths = useSettingsStore((state) => state.downloadPresetPaths);

  return useMemo(() => {
    const actions: NodeAction[] = [];
    const folders = unique(downloadPresetPaths);
    const panel = (id: PanelType, label: string, icon: ReactNode): NodeAction =>
      ({ id, label, icon, disclosure: true, effect: { kind: 'panel', panel: id } });
    const downloads = (
      saveAs: () => Promise<boolean>,
      toFolder: ((dir: string) => Promise<boolean>) | null,
      quick?: () => Promise<boolean>,
    ): DownloadTarget[] => {
      if (!toFolder || folders.length === 0) return [{ label: t('nodeToolbar.saveAs'), save: quick ?? saveAs }];
      if (folders.length === 1) return [{ label: folders[0], save: () => toFolder(folders[0]) }];
      return [{ label: t('nodeToolbar.saveAs'), save: saveAs }, ...folders.map((dir) => ({ label: dir, save: () => toFolder(dir) }))];
    };
    /** One undoable media-edit transaction; the toolbar shows the returned message or the thrown error. */
    const transform = async (operation: MediaEditOperation) => {
      try {
        if (!imageOwner) throw new Error('找不到原图');
        const verifySource = () => { requireImageTarget(node.id, { nodeId: imageOwner.id, source: imageOwner.data.imageUrl }); };
        await runNodeMediaEdit(imageOwner.id, operation, { verifySource });
        return t('mediaEdit.done', { count: 1 });
      } catch (error) {
        throw new Error(mediaEditErrorText(t, error));
      }
    };
    const saveToAssets = async () => {
      const result = await saveNodesToAssets([imageOwner?.id ?? videoOwner?.id ?? node.id]);
      if (!result.assetIds.length) throw new Error(t('rework.canvas.saveToAssetsNothing'));
      return t('rework.canvas.savedToAssets', { count: result.assetIds.length });
    };

    const imageSource = imageOwner?.data.imageUrl;
    const mode = getNodeSelectionToolbarMode(node.type);

    if (isCharacterCard(node)) {
      const currentCharacter = () => { const character = useCharacterLibraryStore.getState().characters.find((item) => item.id === node.data.characterId); if (!character) throw new Error('角色已被删除或不存在'); return character; };
      actions.push(
        { id: 'characterDetails', label: '角色资料', icon: <UserRoundPlus />, effect: { kind: 'run', run: () => openCharacterDetails(node.id) } },
        { id: 'characterImage', label: '应用人物图片', icon: <Copy />, effect: { kind: 'run', run: async () => { await applyCharacterImage(currentCharacter(), node.data.selectedOutfitId); } } },
        { id: 'characterMultiView', label: '多视图生成', icon: <LayoutGrid />, effect: { kind: 'run', run: async () => { await prepareCharacterMultiView(currentCharacter().id, node.data.selectedOutfitId); } } },
        { id: 'characterRevision', label: node.data.revisionPolicy === 'pinned' ? '改为跟随角色更新' : '固定当前版本', icon: <BookmarkPlus />, effect: { kind: 'run', run: () => { useCanvasStore.getState().updateNodeData(node.id, { revisionPolicy: node.data.revisionPolicy === 'pinned' ? 'current' : 'pinned', revision: currentCharacter().revision || 1 }); } } },
      );
      if (node.data.revisionPolicy === 'pinned') actions.push({ id: 'characterRefreshRevision', label: '重新固定当前版本', icon: <RotateCw />, effect: { kind: 'run', run: () => { useCanvasStore.getState().updateNodeData(node.id, { revision: currentCharacter().revision || 1 }); } } });
    }

    if (mode === 'full' && imageOwner && imageSource) {
      const target = { nodeId: imageOwner.id, source: imageSource };
      const validate = () => { requireImageTarget(node.id, target); };
      const stem = isExportImageNode(imageOwner) ? resolveSuggestedImageStem(imageOwner.data) : `node-${imageOwner.id}`;
      const fileName = isExportImageNode(imageOwner) ? resolveGeneratedImageSaveFileName(imageOwner.data) : `node-${imageOwner.id}.png`;
      actions.push(
        panel('edit', t('nodeToolbar.edit'), <PenLine />),
        panel('imagePresets', '创意预设', <Grid3x3 />),
        panel('multiAngle', t('nodeToolbar.multiAngle'), <Camera />),
        panel('lighting', t('nodeToolbar.lighting'), <Sun />),
        panel('panorama', t('nodeToolbar.panorama'), <Globe2 />),
        panel('gridSplit', t('nodeToolbar.gridSplit'), <LayoutGrid />),
        panel('promptPreset', t('nodeToolbar.promptPreset'), <Sparkles />),
        { id: 'preview', label: t('nodeToolbar.zoomPreview'), icon: <Maximize2 />, effect: { kind: 'preview', media: 'image', source: imageSource } },
        {
          id: 'download', label: t('nodeToolbar.download'), icon: <Download />,
          effect: { kind: 'download', targets: !isTauri() ? [{ label: t('nodeToolbar.download'), save: async () => { validate(); await downloadAssetSource(imageSource, fileName); return true; } }] : downloads(
            async () => {
              const path = await save({ defaultPath: fileName });
              if (!path || Array.isArray(path)) return false;
              await saveImageSourceToPath(imageSource, path);
              return true;
            },
            async (dir) => { await saveImageSourceToDirectory(imageSource, dir, stem); return true; },
            async () => { await saveImageSourceToDownloads(imageSource, stem); return true; },
          ) },
        },
        { id: 'copy', label: t('nodeToolbar.copy'), icon: <Copy />, effect: { kind: 'run', run: async () => {
          await copyOriginalImage(imageSource);
          return t('nodeToolbar.copySuccess');
        } } },
        { id: 'editContent', label: '编辑图片', icon: <SlidersHorizontal />, disclosure: true, effect: { kind: 'run', run: () => openSiqiImageTool('edit', node.id, imageOwner.id, imageSource) } },
        { id: 'rotate', label: t('mediaEdit.rotate'), icon: <RotateCw />, effect: { kind: 'run', run: () => transform({ kind: 'image.transform', rotate: 90 }) } },
        { id: 'flipX', label: t('mediaEdit.flipX'), icon: <FlipHorizontal2 />, effect: { kind: 'run', run: () => transform({ kind: 'image.transform', rotate: 0, flipX: true }) } },
        { id: 'flipY', label: t('mediaEdit.flipY'), icon: <FlipVertical2 />, effect: { kind: 'run', run: () => transform({ kind: 'image.transform', rotate: 0, flipY: true }) } },
        { id: 'saveAsset', label: t('rework.canvas.saveToAssets'), icon: <BookmarkPlus />, effect: { kind: 'run', run: saveToAssets } },
        { id: 'createCharacter', label: t('rework.canvas.createCharacter'), icon: <UserRoundPlus />, effect: { kind: 'run', run: async () => {
          const store = useCharacterLibraryStore.getState();
          await store.initialize();
          const character = await store.createFromCanvasImageNode({ id: imageOwner.id, imageUrl: imageSource });
          if (!character) throw new Error(useCharacterLibraryStore.getState().error?.message ?? t('rework.canvas.createCharacterFailed'));
          return t('rework.canvas.characterCreated', { name: character.name });
        } } },
      );
      const turns = Number(imageOwner.data.imageQuarterTurns) % 4;
      actions.push(
        { id: 'editCopy', label: '创建编辑副本', icon: <Copy />, effect: { kind: 'run', run: () => transform({ kind: 'image.transform', rotate: 0 }) } },
        { id: 'rotateLeft', label: '向左旋转 90°', icon: <RotateCcw />, effect: { kind: 'run', run: () => transform({ kind: 'image.transform', rotate: 270 }) } },
        { id: 'imageResize', label: '调整图片尺寸', icon: <Maximize2 />, disclosure: true, effect: { kind: 'run', run: () => openSiqiImageTool('resize', node.id, imageOwner.id, imageSource) } },
        isUploadNode(node)
          ? { id: 'reupload', label: t('rework.canvas.reupload'), icon: <Upload />, effect: { kind: 'run', run: () => { canvasEventBus.publish('upload-node/reupload', { nodeId: node.id }); } } }
          : { id: 'replaceImage', label: '替换图片', icon: <Upload />, effect: { kind: 'run', run: () => replaceNodeImage(node.id, target) } },
        { id: 'reversePrompt', label: '反推提示词', icon: <PenLine />, effect: { kind: 'run', run: () => createReversePromptDraft(node.id, target) } },
        ...imageCreativeActions(node.id, imageOwner.id, imageSource),
      );
      const sourcePrompt = imageOwner.data.sourcePrompt;
      if (typeof sourcePrompt === 'string' && sourcePrompt.trim()) actions.push({ id: 'copySourcePrompt', label: '复制生成提示词', icon: <Copy />, effect: { kind: 'run', run: () => navigator.clipboard.writeText(sourcePrompt) } });
      if (turns === 1 || turns === 2 || turns === 3) actions.push({ id: 'restoreOrientation', label: '恢复原方向', icon: <RotateCcw />, effect: { kind: 'run', run: () => transform({ kind: 'image.transform', rotate: turns === 1 ? 270 : turns === 2 ? 180 : 90 }) } });
      if (hasGenerationVersions || imageVersions(imageOwner).some(version => version.imageUrl !== imageSource)) actions.push(panel('imageVersions', '图片版本', <RotateCcw />));
      for (const action of actions) {
        action.imageTarget = target;
        action.validate = validate;
        if (action.effect.kind === 'download') action.effect.targets = action.effect.targets.map(item => ({ ...item, save: () => { validate(); return item.save(); } }));
      }
    } else if (isImageEditNode(node)) {
      actions.push({ id: 'uploadImage', label: '上传图片到节点', icon: <Upload />, effect: { kind: 'run', run: () => replaceNodeImage(node.id) } });
    }
    if (isImageEditNode(node) || isExportImageNode(node) || isUploadNode(node)) {
      const locked = node.data.imagePositionLocked === true;
      actions.push({ id: 'lockImage', label: locked ? '解锁位置与尺寸' : '锁定位置与尺寸', icon: <SlidersHorizontal />, effect: { kind: 'run', run: () => setImageNodeLocked(node.id, !locked) } });
    }

    if (isAiVideoNode(node) || isVideoNode(node)) {
      const source = videoOwner?.data.localVideoUrl || videoOwner?.data.videoUrl;
      const firstVideoAction = actions.length;
      if (videoOwner && source) {
        const target = { anchorId: node.id, sourceId: videoOwner.id, original: source, projectId: useProjectStore.getState().currentProjectId };
        const validate = () => { requireVideoTarget(target); };
        const stem = resolveSuggestedVideoStem(videoOwner.data);
        const fileName = resolveGeneratedVideoSaveFileName(videoOwner.data);
        actions.push(
          ...siqiVideoActions(node.id),
          { id: 'videoGenerationSettings', label: '生成设置', icon: <MessageSquare />, effect: { kind: 'run', run: () => { openVideoGenerationSettings(target); } } },
          { id: 'preview', label: t('nodeToolbar.zoomPreview'), icon: <Maximize2 />, effect: { kind: 'preview', media: 'video', source } },
          { id: 'download', label: t('nodeToolbar.download'), icon: <Download />, effect: { kind: 'download', targets: !isTauri()
            ? [{ label: t('nodeToolbar.download'), save: async () => { validate(); await downloadAssetSource(source, fileName); return true; } }]
            : downloads(async () => { const path = await save({ defaultPath: fileName }); if (!path || Array.isArray(path)) return false; validate(); await saveVideoSourceToPath(source, path); return true; },
              async (dir) => { validate(); await saveVideoSourceToDirectory(source, dir, stem); return true; }) } },
          { id: 'copy', label: t('nodeToolbar.copy'), icon: <Copy />, effect: { kind: 'run', run: async () => { await navigator.clipboard.writeText(source); return t('nodeToolbar.copySuccess'); } } },
          { id: 'saveAsset', label: t('rework.canvas.saveToAssets'), icon: <BookmarkPlus />, effect: { kind: 'run', run: saveToAssets } },
        );
        if (videoOwner.data.sourcePrompt) actions.push({ id: 'copySourcePrompt', label: '复制生成提示词', icon: <Copy />, effect: { kind: 'run', run: () => navigator.clipboard.writeText(String(videoOwner.data.sourcePrompt)) } });
        for (const action of actions.slice(firstVideoAction)) action.validate = validate;
      }
      actions.push({ id: 'replaceVideo', label: source ? '替换视频' : '上传视频到节点', icon: <Upload />, effect: { kind: 'run', run: () => replaceNodeVideo(node.id) } });
      const locked = node.data.imagePositionLocked === true;
      actions.push({ id: 'lockVideo', label: locked ? '解锁位置与尺寸' : '锁定位置与尺寸', icon: <SlidersHorizontal />, effect: { kind: 'run', run: () => setImageNodeLocked(node.id, !locked) } });
    }

    if (mode === 'full' && isAudioNode(node)) {
      const source = node.data.localAudioUrl || node.data.audioUrl || null;
      if (source) {
        const stem = sanitizeFileStem(extractFileNameFromPath(node.data.generatedFileName) || extractFileNameFromPath(node.data.sourceFileName) || node.data.displayName || `audio-${node.id}`).replace(/\.(wav|mp3|m4a|mp4|ogg|opus|flac|aac|webm)$/i, '');
        const fileName = `${stem}.${inferAudioExtension(source)}`;
        actions.push(
          { id: 'mediakit-separate-voice', label: '人声背景音分离', icon: <AudioLines />, disclosure: true, effect: { kind: 'run', run: async () => {
            const { openMediaKitTool } = await import('@/features/mediakit/MediaKitTools'); openMediaKitTool('separate-voice', node.id);
          } } },
          {
            id: 'download', label: t('nodeToolbar.download'), icon: <Download />,
            effect: { kind: 'download', targets: !isTauri()
              ? [{ label: t('nodeToolbar.download'), save: async () => { await downloadAssetSource(source, fileName); return true; } }]
              : downloads(async () => {
              const path = await save({ defaultPath: fileName });
              if (!path || Array.isArray(path)) return false;
              await saveAudioSourceToPath(source, path);
              return true;
            }, null) },
          },
          { id: 'audioTrim', label: t('nodeToolbar.audioTrim'), icon: <Scissors />, effect: { kind: 'run', run: () => {
            const duration = typeof node.data.durationSeconds === 'number' && node.data.durationSeconds > 0 ? node.data.durationSeconds : 1;
            useCanvasStore.getState().updateNodeData(node.id, {
              isAudioTrimMode: true,
              audioTrimStartSeconds: 0,
              audioTrimEndSeconds: Math.min(duration, Math.max(0.1, duration * 0.5)),
            });
          } } },
          { id: 'audioEdit', label: t('mediaEdit.audioTitle'), icon: <AudioLines />, disclosure: true, effect: { kind: 'run', run: () => openMediaEditor(node.id, 'audio') } },
          { id: 'saveAsset', label: t('rework.canvas.saveToAssets'), icon: <BookmarkPlus />, effect: { kind: 'run', run: saveToAssets } },
        );
      }
    }

    if (failedSlots.length) actions.push({
      id: 'retryFailedImageSlots', label: `重试失败的 ${failedSlots.length} 张（当前参数）`, icon: <RotateCcw />,
      effect: { kind: 'run', run: () => retryFailedImageSlots(node.id, failedSlots) },
    });
    if (canRetryGenerationFetch(node)) {
      const state = String((node.data as Record<string, unknown>).generationJobState ?? '');
      actions.push({
        id: 'retry',
        label: t(state === 'recoverable_wait' || state === 'unknown' ? 'nodeToolbar.safeRecover' : 'nodeToolbar.retryFetch'),
        icon: <RotateCcw />,
        effect: { kind: 'run', run: () => useCanvasStore.getState().updateNodeData(node.id, buildRetryGenerationFetchPatch(node)) },
      });
    }
    if (node.type === CANVAS_NODE_TYPES.textAnnotation && !isCharacterCard(node)) {
      const content = typeof node.data.content === 'string' ? node.data.content : '';
      actions.push({ id: 'downloadText', label: t('rework.download'), icon: <Download />, effect: { kind: 'run', run: () => downloadAsset({ id: node.id, kind: 'text', source: content, name: String(node.data.displayName ?? 'text') }) } });
    }
    if ((node.type === CANVAS_NODE_TYPES.textAnnotation && !isCharacterCard(node)) || node.type === CANVAS_NODE_TYPES.jsonCard) {
      actions.push({ id: 'createStoryboardBatch', label: '转为分镜表', icon: <Grid3x3 />, effect: { kind: 'run', run: () => {
        createStoryboardBatchFromNode(node.id);
      } } });
    }
    if (node.type === CANVAS_NODE_TYPES.group) {
      actions.push({ id: 'ungroup', label: t('nodeToolbar.ungroup'), icon: <Ungroup />, effect: { kind: 'run', run: () => { useCanvasStore.getState().ungroupNode(node.id); } } });
    }
    if (CANVAS_GENERATION_NODE_TYPES.some((type) => type === node.type)) {
      const enabled = !('enabled' in node.data && node.data.enabled === false);
      actions.push({
        id: 'toggleEnabled',
        label: t(enabled ? 'rework.canvas.disableNode' : 'rework.canvas.enableNode'),
        icon: enabled ? <PowerOff /> : <Power />,
        effect: { kind: 'run', run: async () => {
          const result = await canvasCommandRegistry.execute({ type: 'node.setEnabled', version: CANVAS_COMMAND_VERSION, input: { nodeIds: [node.id], enabled: !enabled } }, 'ui');
          if (!result.ok) throw new Error(result.error.message);
        } },
      });
    }
    if (getCanvasHistoryReuseOptions(node.data)) {
      actions.push({ id: 'restoredOptions', label: t('rework.generationHistory.restoredOptions'), icon: <SlidersHorizontal />, disclosure: true,
        effect: { kind: 'run', run: () => openGenerationDraftOptionsEditor(node.id) } });
    }
    if (!isCharacterCard(node)) actions.push({ id: 'generationDetails', label: t('ui.details.title'), icon: <Info />, disclosure: true,
      effect: { kind: 'run', run: () => openGenerationDetails({ nodeId: node.id }) } });
    actions.push({ id: 'saveKnowledge', label: t('rework.knowledge.captureTitle'), icon: <NotebookPen />,
      effect: { kind: 'run', run: () => openKnowledgeCapture([node.id]) } });
    appendStageToolbarActions(actions, node, t);
    actions.push({
      id: 'delete',
      label: t('common.delete'),
      icon: <Trash2 />,
      tone: 'danger',
      effect: { kind: 'run', run: () => {
        void canvasCommandRegistry.execute({ type: 'node.delete', version: CANVAS_COMMAND_VERSION, input: { nodeIds: [node.id] } }, 'ui');
      } },
    });
    return actions;
  }, [downloadPresetPaths, failedSlots, hasGenerationVersions, imageOwner, videoOwner, node, t]);
}
