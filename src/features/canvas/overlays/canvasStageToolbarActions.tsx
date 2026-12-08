import type { TFunction } from 'i18next';
import {
  ArrowRight,
  BookmarkPlus,
  Camera,
  Clapperboard,
  Copy,
  Download,
  Edit,
  Expand,
  Film,
  Globe2,
  Grid3x3,
  Highlighter,
  Layers,
  LayoutGrid,
  Maximize2,
  MessageSquare,
  Music2,
  PenLine,
  Play,
  Scissors,
  Sparkles,
  Upload,
  Video,
  Volume2,
  Wand2,
} from 'lucide-react';

import { downloadAsset } from '@/features/assets/application/assetDownloads';
import { downloadAssetSource } from '@/features/assets/ui/AssetMedia';
import {
  addNodesToFilmPreview,
  capturePanoramaPerspectives,
  isStyleAnnotationNode,
  openClipEditorForFilmNode,
  confirmAssetOrganize,
  runCreateStoryboardGroup,
  runScriptToStoryboard,
} from '@/features/canvas/application/canvasProductionWorkflows';
import { canvasCommandRegistry } from '@/features/canvas/application/canvasCommandService';
import { runNodeMediaEdit } from '@/features/canvas/application/media';
import { collectDownloadableMedia, saveNodesToAssets } from '@/features/canvas/application/selectionAssets';
import { CANVAS_COMMAND_VERSION } from '@/features/canvas/domain/canvasCommands';
import {
  CANVAS_NODE_TYPES,
  NODE_TOOL_TYPES,
  isAiVideoNode,
  isAudioNode,
  isExportImageNode,
  isGroupNode,
  isImageEditNode,
  isJsonCardNode,
  isPanoramaNode,
  isTextAnnotationNode,
  isUploadNode,
  isVideoNode,
  type CanvasNode,
} from '@/features/canvas/domain/canvasNodes';
import { resolveNodeDisplayName } from '@/features/canvas/domain/nodeDisplay';
import { openKnowledgeCapture } from '@/features/knowledge/ui/KnowledgeCaptureDialog';
import { useCanvasStore } from '@/stores/canvasStore';

import { canvasEventBus } from '../application/canvasServices';
import { canConvertPlainGroupToCharacterGroup, resolveContainerKind } from '../domain/containerGroupInspector';
import { batchData } from '../siqi/batch/hostGraph';
import { openSiqiImageTool } from './ImageCreativeTools';
import { openSiqiVideoTool } from './VideoTools';
import type { NodeAction, NodeActionEffect } from './nodeActions';

function run(effect: NodeActionEffect): NodeAction['effect'] {
  return effect;
}

function isScriptNode(node: CanvasNode): boolean {
  if (isJsonCardNode(node)) return true;
  if (isTextAnnotationNode(node) && node.data.annotationKind === 'script') return true;
  if (node.type === CANVAS_NODE_TYPES.batchTable) {
    const t = batchData(node)?.batchTable;
    if (t?.contentKind === 'storyboard' || (!t && String(node.data.displayName ?? '').includes('分镜脚本'))) return true;
  }
  return false;
}

function isLinkNode(node: CanvasNode): boolean {
  if (!isTextAnnotationNode(node)) return false;
  if (node.data.annotationKind === 'link') return true;
  if (typeof node.data.linkUrl === 'string' && node.data.linkUrl.trim().length > 0) return true;
  const content = typeof node.data.content === 'string' ? node.data.content.trim() : '';
  return /^https?:\/\/\S+$/i.test(content);
}

function isPlainTextNode(node: CanvasNode): boolean {
  return isTextAnnotationNode(node) && !node.data.characterId && node.data.annotationKind !== 'script' && !isLinkNode(node) && !isStyleAnnotationNode(node);
}

function collectGroupLeafIds(groupId: string): string[] {
  const nodes = useCanvasStore.getState().nodes;
  const result: string[] = [];
  const visit = (parentId: string, seen = new Set<string>()) => {
    if (seen.has(parentId)) return;
    seen.add(parentId);
    for (const child of nodes) {
      if (child.parentId !== parentId) continue;
      if (isGroupNode(child)) visit(child.id, seen);
      else result.push(child.id);
    }
  };
  visit(groupId);
  return result;
}

export function appendStageToolbarActions(actions: NodeAction[], node: CanvasNode, t: TFunction): void {
  const priorityActions: NodeAction[] = [];
  const pushPriority = (action: NodeAction) => {
    if (!priorityActions.some((item) => item.id === action.id) && !actions.some((item) => item.id === action.id)) {
      priorityActions.push(action);
    }
  };
  const push = (action: NodeAction) => {
    if (!actions.some((item) => item.id === action.id) && !priorityActions.some((item) => item.id === action.id)) {
      actions.push(action);
    }
  };

  const spawnDownstreamReferenceNode = async (
    nodeType: typeof CANVAS_NODE_TYPES.aiText | typeof CANVAS_NODE_TYPES.aiVideo | typeof CANVAS_NODE_TYPES.aiAudio,
    prompt: string,
    eventType: Parameters<typeof canvasEventBus.publish>[0],
    extraPatch?: Record<string, unknown>,
  ) => {
    const position = { x: (node.position?.x ?? 0) + 420, y: node.position?.y ?? 0 };
    const result = await canvasCommandRegistry.execute({
      type: 'canvas.batch',
      version: CANVAS_COMMAND_VERSION,
      input: {
        steps: [
          {
            type: 'node.create',
            version: CANVAS_COMMAND_VERSION,
            input: {
              nodeType,
              position,
              configuration: { prompt },
            },
          },
          {
            type: 'edge.connect',
            version: CANVAS_COMMAND_VERSION,
            input: {
              sourceNodeId: node.id,
              targetNodeId: '$step[0].nodeId',
            },
          },
        ],
      },
    }, 'ui');
    canvasEventBus.publish(eventType, { nodeId: node.id });
    if (!result.ok) throw new Error(result.error.message);
    const createdId = result.output.references.nodeId;
    if (createdId) {
      if (extraPatch) useCanvasStore.getState().updateNodeData(createdId, extraPatch);
      useCanvasStore.getState().setSelectedNode(createdId);
    }
  };

  if (isAiVideoNode(node) && node.data.motionGraphicMode === true) {
    actions.length = 0;
    pushPriority({
      id: 'stage-mg-local-edit',
      label: '局部编辑',
      icon: <Edit />,
      effect: run({
        kind: 'run',
        run: () => {
          useCanvasStore.getState().updateNodeData(node.id, {
            motionLocalEditOpen: !node.data.motionLocalEditOpen,
            motionComposeBarOpen: false,
          });
        },
      }),
    });
    pushPriority({
      id: 'stage-mg-compose-video',
      label: '合成视频',
      icon: <Film />,
      disclosure: true,
      effect: run({
        kind: 'run',
        run: () => {
          useCanvasStore.getState().updateNodeData(node.id, {
            motionComposeBarOpen: !node.data.motionComposeBarOpen,
            motionLocalEditOpen: false,
          });
        },
      }),
    });
    pushPriority({
      id: 'stage-mg-expand',
      label: '展开',
      icon: <Maximize2 />,
      effect: run({
        kind: 'run',
        run: () => {
          useCanvasStore.getState().updateNodeData(node.id, { motionGraphicGenerated: true });
        },
      }),
    });
    pushPriority({
      id: 'stage-mg-download',
      label: '下载',
      icon: <Download />,
      effect: run({
        kind: 'run',
        run: async () => {
          const specPayload = JSON.stringify({
            title: resolveNodeDisplayName(node.type, node.data),
            prompt: node.data.prompt,
            style: node.data.motionStylePreset ?? '赛博朋克 HUD',
            aspectRatio: node.data.motionAspectRatio ?? '16:9',
            durationSec: node.data.motionDurationSec ?? 5,
          }, null, 2);
          await downloadAsset({
            id: node.id,
            kind: 'text',
            source: specPayload,
            name: `${resolveNodeDisplayName(node.type, node.data)}-mg-project`,
          });
          return '已下载 MG 动态图形描述包';
        },
      }),
    });
    actions.unshift(...priorityActions);
    return;
  }

  const filmPreview = (isVideoNode(node) || isAiVideoNode(node)) && node.data.filmPreview === true;
  if (filmPreview) {
    actions.length = 0;
    pushPriority({
      id: 'stage-more-edit',
      label: '更多剪辑',
      icon: <Scissors />,
      effect: run({ kind: 'run', run: () => openClipEditorForFilmNode(node.id) }),
    });
    pushPriority({
      id: 'stage-film-edit',
      label: '编辑',
      icon: <Edit />,
      effect: run({
        kind: 'run',
        run: () => {
          canvasEventBus.publish('canvas/film-edit', { nodeId: node.id });
          return openClipEditorForFilmNode(node.id);
        },
      }),
    });
    pushPriority({
      id: 'stage-export-film',
      label: '导出成片',
      icon: <Download />,
      effect: run({
        kind: 'run',
        run: async () => {
          canvasEventBus.publish('canvas/film-export', { nodeId: node.id });
          const state = useCanvasStore.getState();
          const directUrl = node.data.localVideoUrl || node.data.videoUrl;
          const upstreamVideo = state.edges
            .filter((e) => e.target === node.id)
            .map((e) => state.nodes.find((n) => n.id === e.source))
            .find((n) => Boolean(n?.data.localVideoUrl || n?.data.videoUrl));
          const exportUrl = (typeof directUrl === 'string' && directUrl)
            || (typeof upstreamVideo?.data.localVideoUrl === 'string' && upstreamVideo.data.localVideoUrl)
            || (typeof upstreamVideo?.data.videoUrl === 'string' && upstreamVideo.data.videoUrl)
            || '';
          if (!exportUrl) throw new Error('成片预览尚未连接已生成的视频素材，请先连接视频或进入剪辑台合成');
          await downloadAssetSource(exportUrl, `${resolveNodeDisplayName(node.type, node.data)}.mp4`);
          return '成片已开始导出下载';
        },
      }),
    });
    push({
      id: 'stage-apply-compare',
      label: '应用对比',
      icon: <Layers />,
      effect: run({
        kind: 'run',
        run: () => {
          useCanvasStore.getState().updateNodeData(node.id, {
            filmCompareModalOpen: !node.data.filmCompareModalOpen,
          });
          canvasEventBus.publish('canvas/film-apply-compare', { nodeId: node.id });
        },
      }),
    });
    push({
      id: 'stage-detect-recipe',
      label: '识别 Recipe',
      icon: <Sparkles />,
      effect: run({
        kind: 'run',
        run: async () => {
          const state = useCanvasStore.getState();
          const connected = state.edges
            .filter((e) => e.target === node.id)
            .map((e) => state.nodes.find((n) => n.id === e.source))
            .filter((n): n is CanvasNode => Boolean(n));
          const segs = Array.isArray(node.data.filmTimelineSegments)
            ? (node.data.filmTimelineSegments as Array<{ title: string; durationSeconds: number }>)
            : [];
          const summary = [
            `# 成片剪辑 Recipe 分析`,
            `- 镜头数量：${segs.length || connected.length} 个`,
            `- 总时长：${segs.reduce((s, c) => s + c.durationSeconds, 0) || connected.length * 4}s`,
            `- 节奏结构：${(segs.length ? segs.map((c, i) => `镜头${i + 1}「${c.title}」(${c.durationSeconds}s)`) : ['待连接镜头']).join(' → ')}`,
            `- 建议转场与卡点：首尾硬切保留动作连贯，情绪转折点配合低频环境音过渡。`,
          ].join('\n');
          const res = await canvasCommandRegistry.execute({
            type: 'node.create',
            version: CANVAS_COMMAND_VERSION,
            input: {
              nodeType: CANVAS_NODE_TYPES.textAnnotation,
              position: { x: (node.position?.x ?? 0) + 420, y: node.position?.y ?? 0 },
              configuration: { displayName: '成片 Recipe 模板', content: summary },
            },
          }, 'ui');
          canvasEventBus.publish('canvas/film-detect-recipe', { nodeId: node.id });
          if (!res.ok) throw new Error(res.error.message);
          return '已提取成片 Recipe 卡片';
        },
      }),
    });
    actions.unshift(...priorityActions);
    return;
  }

  if (isPanoramaNode(node) || node.data.toolbarPanoramaMode === true) {
    pushPriority({
      id: 'stage-pano-capture',
      label: '当前视角截图',
      icon: <Camera />,
      effect: run({
        kind: 'run',
        run: async () => {
          canvasEventBus.publish('canvas/panorama-capture', { nodeId: node.id, mode: 'current' });
          await capturePanoramaPerspectives(node.id, 'current');
          return '已生成当前视角截图节点';
        },
      }),
    });
    pushPriority({
      id: 'stage-pano-four',
      label: '4大视角截图',
      icon: <Globe2 />,
      effect: run({
        kind: 'run',
        run: async () => {
          canvasEventBus.publish('canvas/panorama-capture', { nodeId: node.id, mode: 'four' });
          await capturePanoramaPerspectives(node.id, 'four');
          return '已导出正前/右/后/左 4 大视角截图节点';
        },
      }),
    });
    pushPriority({
      id: 'stage-pano-twelve',
      label: '12大视角截图',
      icon: <Globe2 />,
      effect: run({
        kind: 'run',
        run: async () => {
          canvasEventBus.publish('canvas/panorama-capture', { nodeId: node.id, mode: 'twelve' });
          await capturePanoramaPerspectives(node.id, 'twelve');
          return '已导出 30° 环绕 12 视角截图节点';
        },
      }),
    });
    pushPriority({
      id: 'stage-pano-open',
      label: '展开全景图',
      icon: <Maximize2 />,
      disclosure: true,
      effect: run({ kind: 'panel', panel: 'panorama' }),
    });
  }

  if (isLinkNode(node)) {
    pushPriority({
      id: 'stage-link-parse',
      label: '内容解析',
      icon: <MessageSquare />,
      effect: run({
        kind: 'run',
        run: () => spawnDownstreamReferenceNode(
          CANVAS_NODE_TYPES.aiText,
          '内容解析：解析链接内容并帮我提取关键信息',
          'canvas/content-parse',
        ),
      }),
    });
    pushPriority({
      id: 'stage-link-to-text',
      label: '转为文本',
      icon: <Edit />,
      effect: run({
        kind: 'run',
        run: () => {
          const url = typeof node.data.linkUrl === 'string' && node.data.linkUrl.trim()
            ? node.data.linkUrl.trim()
            : typeof node.data.content === 'string'
              ? node.data.content.trim()
              : '';
          const title = typeof node.data.linkTitle === 'string' && node.data.linkTitle.trim()
            ? node.data.linkTitle.trim()
            : '网页链接摘要';
          const desc = typeof node.data.linkDescription === 'string' && node.data.linkDescription.trim()
            ? node.data.linkDescription.trim()
            : '';
          const md = [`# ${title}`, desc, url].filter(Boolean).join('\n\n');
          useCanvasStore.getState().updateNodeData(node.id, {
            annotationKind: undefined,
            linkUrl: undefined,
            content: md,
          });
        },
      }),
    });
    pushPriority({
      id: 'stage-link-maximize',
      label: '全屏展开',
      icon: <Maximize2 />,
      effect: run({
        kind: 'run',
        run: () => canvasEventBus.publish('link-node/maximize', { nodeId: node.id }),
      }),
    });
  }

  if (isPlainTextNode(node)) {
    const textBody = typeof node.data.content === 'string' ? node.data.content : '';
    pushPriority({
      id: 'stage-save-system-setting',
      label: '保存为系统设定',
      icon: <BookmarkPlus />,
      effect: run({ kind: 'run', run: () => openKnowledgeCapture([node.id]) }),
    });
    pushPriority({
      id: 'stage-text-copy',
      label: '复制',
      icon: <Copy />,
      effect: run({
        kind: 'run',
        run: async () => {
          await navigator.clipboard.writeText(textBody);
          return '已复制文本';
        },
      }),
    });
    pushPriority({
      id: 'stage-text-edit',
      label: '编辑',
      icon: <Edit />,
      effect: run({
        kind: 'run',
        run: () => {
          useCanvasStore.getState().setSelectedNode(node.id);
          canvasEventBus.publish('text-node/focus-edit', { nodeId: node.id });
        },
      }),
    });
  }

  if (isScriptNode(node)) {
    pushPriority({
      id: 'stage-script-export',
      label: '下载导出',
      icon: <Download />,
      effect: run({
        kind: 'run',
        run: async () => {
          const table = batchData(node)?.batchTable;
          const payload = table
            ? JSON.stringify({ title: table.storyboardTitle || '分镜脚本', rows: table.storyboardRows ?? table.rows }, null, 2)
            : String(node.data.rawContent ?? node.data.content ?? '');
          await downloadAsset({
            id: node.id,
            kind: 'text',
            source: payload,
            name: resolveNodeDisplayName(node.type, node.data) || 'storyboard-script',
          });
          return '已导出分镜脚本';
        },
      }),
    });
  }

  if (isPlainTextNode(node) || isScriptNode(node)) {
    const storyboard = node.type === CANVAS_NODE_TYPES.batchTable;
    pushPriority({
      id: 'stage-asset-organize',
      label: storyboard ? '确认分镜并整理资产' : '整理资产',
      icon: <ArrowRight />,
      effect: run({
        kind: 'run',
        run: () => storyboard
          ? confirmAssetOrganize(node.id)?.then(() => '已整理资产，请检查并生成所需媒体')
          : runScriptToStoryboard(node.id).then(() => '已生成分镜，请检查后确认'),
      }),
    });
  }

  const imageAnchor = (isUploadNode(node) || isImageEditNode(node) || isExportImageNode(node)) ? node.id : null;
  if (imageAnchor) {
    push({
      id: 'stage-content-parse',
      label: '内容解析',
      icon: <MessageSquare />,
      effect: run({
        kind: 'run',
        run: () => spawnDownstreamReferenceNode(CANVAS_NODE_TYPES.aiText, '解析上游图片主体、构图、光影与风格设定', 'canvas/content-parse'),
      }),
    });
    push({
      id: 'stage-doodle',
      label: '涂鸦编辑',
      icon: <PenLine />,
      effect: run({
        kind: 'run',
        run: () => {
          const graph = useCanvasStore.getState();
          const source = graph.nodes.find((item) => item.id === node.id);
          const url = source?.data.imageUrl;
          if (typeof url !== 'string' || !url) throw new Error('当前节点没有可处理的图片');
          openSiqiImageTool('annotate', node.id, node.id, url);
        },
      }),
    });
    push({
      id: 'stage-to-panorama',
      label: '全景图',
      icon: <Globe2 />,
      effect: run({
        kind: 'run',
        run: () => {
          useCanvasStore.getState().updateNodeData(node.id, {
            toolbarPanoramaMode: !node.data.toolbarPanoramaMode,
          });
        },
      }),
    });
    push({
      id: 'stage-to-video',
      label: '转视频',
      icon: <Video />,
      effect: run({
        kind: 'run',
        run: () => spawnDownstreamReferenceNode(CANVAS_NODE_TYPES.aiVideo, '以参考图为首帧生成自然动态镜头', 'canvas/image-to-video'),
      }),
    });
    push({
      id: 'stage-hd',
      label: '高清',
      icon: <Sparkles />,
      disclosure: true,
      effect: run({
        kind: 'run',
        run: () => {
          const owner = useCanvasStore.getState().nodes.find((item) => item.id === node.id);
          const url = owner?.data.imageUrl;
          if (typeof url !== 'string' || !url) throw new Error('找不到原图');
          openSiqiImageTool('resize', node.id, node.id, url);
        },
      }),
    });
    push({
      id: 'stage-expand',
      label: '扩图',
      icon: <Expand />,
      effect: run({
        kind: 'run',
        run: () => {
          canvasEventBus.publish('canvas/image-expand', { nodeId: node.id });
          const owner = useCanvasStore.getState().nodes.find((item) => item.id === node.id);
          const url = owner?.data.imageUrl;
          if (typeof url !== 'string' || !url) throw new Error('请先生成或上传图片后再进行扩图');
          useCanvasStore.getState().openToolDialog({
            nodeId: node.id,
            imageAnchor: { nodeId: node.id, source: url },
            toolType: NODE_TOOL_TYPES.outpainting,
          });
        },
      }),
    });
    push({
      id: 'stage-grid-crop',
      label: '宫格裁切',
      icon: <Grid3x3 />,
      disclosure: true,
      effect: run({
        kind: 'run',
        run: () => {
          useCanvasStore.getState().updateNodeData(node.id, {
            isGridCropMode: !node.data.isGridCropMode,
            gridCropRows: typeof node.data.gridCropRows === 'number' ? node.data.gridCropRows : 3,
            gridCropCols: typeof node.data.gridCropCols === 'number' ? node.data.gridCropCols : 3,
          });
        },
      }),
    });
    push({
      id: 'stage-replace-material',
      label: '替换',
      icon: <Upload />,
      disclosure: true,
      effect: run({
        kind: 'run',
        run: () => {
          canvasEventBus.publish('canvas/replace-material', { nodeId: node.id, kind: 'image' });
        },
      }),
    });
    push({
      id: 'stage-add-to-film',
      label: '添加到成片',
      icon: <Film />,
      effect: run({ kind: 'run', run: async () => { await addNodesToFilmPreview([node.id]); return '已添加到成片预览'; } }),
    });
  }

  const videoAnchor = (isVideoNode(node) || isAiVideoNode(node)) && !filmPreview ? node.id : null;
  if (videoAnchor) {
    push({
      id: 'stage-video-parse',
      label: '内容解析',
      icon: <MessageSquare />,
      effect: run({
        kind: 'run',
        run: () => spawnDownstreamReferenceNode(CANVAS_NODE_TYPES.aiText, '解析上游视频镜头动作、运镜与节奏', 'canvas/content-parse'),
      }),
    });
    push({
      id: 'stage-video-doodle',
      label: '涂鸦编辑',
      icon: <PenLine />,
      effect: run({
        kind: 'run',
        run: async () => {
          const result = await runNodeMediaEdit(node.id, { kind: 'video.captureFrame', timeSeconds: 0 });
          const frameNodeId = result.nodeIds[0];
          const frameNode = frameNodeId ? useCanvasStore.getState().nodes.find((n) => n.id === frameNodeId) : undefined;
          if (frameNode && typeof frameNode.data.imageUrl === 'string' && frameNode.data.imageUrl) {
            openSiqiImageTool('annotate', frameNode.id, frameNode.id, frameNode.data.imageUrl);
          }
        },
      }),
    });
    push({
      id: 'stage-video-extend',
      label: '视频延长',
      icon: <Layers />,
      effect: run({
        kind: 'run',
        run: () => spawnDownstreamReferenceNode(CANVAS_NODE_TYPES.aiVideo, '延续上一镜头尾部动作与运镜继续生成', 'canvas/video-extend'),
      }),
    });
    push({
      id: 'stage-remove-subtitles',
      label: '去字幕',
      icon: <Highlighter />,
      effect: run({
        kind: 'run',
        run: () => {
          useCanvasStore.getState().updateNodeData(node.id, {
            subtitleRemovalMode: node.data.subtitleRemovalMode ? null : 'smart',
          });
        },
      }),
    });
    push({
      id: 'stage-audio-optimize',
      label: '音频优化',
      icon: <Volume2 />,
      effect: run({
        kind: 'run',
        run: () => {
          const next = !node.data.audioOptimizeComposerMode;
          useCanvasStore.getState().updateNodeData(node.id, { audioOptimizeComposerMode: next });
          canvasEventBus.publish('canvas/video-dubbing-mode', { nodeId: node.id });
        },
      }),
    });
    push({
      id: 'stage-video-trim',
      label: '截取',
      icon: <Scissors />,
      effect: run({
        kind: 'run',
        run: () => {
          useCanvasStore.getState().updateNodeData(node.id, {
            isVideoFrameTrimMode: !node.data.isVideoFrameTrimMode,
          });
        },
      }),
    });
    push({
      id: 'stage-capture-frame',
      label: '截取视频帧',
      icon: <Wand2 />,
      disclosure: true,
      effect: run({ kind: 'run', run: () => openSiqiVideoTool('frames', node.id) }),
    });
    push({
      id: 'stage-replace-material',
      label: '替换',
      icon: <Upload />,
      disclosure: true,
      effect: run({
        kind: 'run',
        run: () => {
          canvasEventBus.publish('canvas/replace-material', { nodeId: node.id, kind: 'video' });
        },
      }),
    });
    push({
      id: 'stage-add-to-film',
      label: '添加到成片',
      icon: <Film />,
      effect: run({ kind: 'run', run: async () => { await addNodesToFilmPreview([node.id]); return '已添加到成片预览'; } }),
    });
  }

  if (isAudioNode(node)) {
    pushPriority({
      id: 'stage-audio-parse',
      label: '内容解析',
      icon: <MessageSquare />,
      effect: run({
        kind: 'run',
        run: () => spawnDownstreamReferenceNode(CANVAS_NODE_TYPES.aiText, '解析上游音频内容、情绪与节拍', 'canvas/content-parse'),
      }),
    });
    pushPriority({
      id: 'stage-audio-trim',
      label: '截取音频',
      icon: <Scissors />,
      effect: run({
        kind: 'run',
        run: () => {
          useCanvasStore.getState().updateNodeData(node.id, { isAudioTrimMode: !node.data.isAudioTrimMode });
        },
      }),
    });
    pushPriority({
      id: 'stage-audio-speed',
      label: '变速',
      icon: <Music2 />,
      effect: run({
        kind: 'run',
        run: () => {
          useCanvasStore.getState().updateNodeData(node.id, {
            audioSpeedEditMode: !node.data.audioSpeedEditMode,
            audioPlaybackRate: node.data.audioPlaybackRate ?? 1,
          });
        },
      }),
    });
    pushPriority({
      id: 'stage-replace-material',
      label: '替换',
      icon: <Upload />,
      disclosure: true,
      effect: run({
        kind: 'run',
        run: () => {
          canvasEventBus.publish('canvas/replace-material', { nodeId: node.id, kind: 'audio' });
        },
      }),
    });
    pushPriority({
      id: 'stage-add-to-film',
      label: '添加到成片',
      icon: <Film />,
      effect: run({ kind: 'run', run: async () => { await addNodesToFilmPreview([node.id]); return '已添加到成片预览'; } }),
    });
  }

  if (isGroupNode(node)) {
    const kind = resolveContainerKind(node.data);
    const batchDownload = async () => {
      const ids = collectGroupLeafIds(node.id);
      const media = collectDownloadableMedia(ids);
      if (!media.length) throw new Error(t('rework.canvas.downloadNothing'));
      for (const item of media) {
        if (item.kind === 'text') await downloadAsset({ id: item.nodeId, kind: 'text', source: item.source, name: item.fileStem });
        else await downloadAssetSource(item.source, item.fileStem);
      }
      return t('rework.canvas.downloaded', { count: media.length });
    };
    const saveMembers = async () => {
      const ids = collectGroupLeafIds(node.id);
      const result = await saveNodesToAssets(ids);
      if (!result.assetIds.length) throw new Error(t('rework.canvas.saveToAssetsNothing'));
      return t('rework.canvas.savedToAssets', { count: result.assetIds.length });
    };

    if (kind === 'group') {
      if (canConvertPlainGroupToCharacterGroup(useCanvasStore.getState().nodes, node.id)) {
        pushPriority({
          id: 'stage-to-character-group',
          label: '转为角色组',
          icon: <LayoutGrid />,
          effect: run({
            kind: 'run',
            run: async () => {
              const result = await canvasCommandRegistry.execute({
                type: 'characterGroup.convert',
                version: CANVAS_COMMAND_VERSION,
                input: { groupId: node.id, direction: 'plain-to-character' },
              }, 'ui');
              if (!result.ok) throw new Error(result.error.message);
              return '已转为三槽位角色组';
            },
          }),
        });
      }
      pushPriority({
        id: 'stage-add-to-film',
        label: '添加到成片',
        icon: <Film />,
        effect: run({
          kind: 'run',
          run: async () => {
            await addNodesToFilmPreview([node.id]);
            return '已将分组素材添加到成片预览';
          },
        }),
      });
      pushPriority({ id: 'stage-batch-download', label: '批量下载', icon: <Download />, effect: run({ kind: 'run', run: batchDownload }) });
    }
    if (kind === 'character-group') {
      pushPriority({
        id: 'stage-to-plain-group',
        label: '转为普通组',
        icon: <LayoutGrid />,
        effect: run({
          kind: 'run',
          run: async () => {
            const res = await canvasCommandRegistry.execute({
              type: 'characterGroup.convert',
              version: CANVAS_COMMAND_VERSION,
              input: { groupId: node.id, direction: 'character-to-plain' },
            }, 'ui');
            if (!res.ok) throw new Error(res.error.message);
            return '已转为普通组';
          },
        }),
      });
      pushPriority({
        id: 'stage-replace-character-material',
        label: '替换',
        icon: <Upload />,
        disclosure: true,
        effect: run({ kind: 'run', run: () => canvasEventBus.publish('canvas/replace-material', { nodeId: node.id }) }),
      });
      pushPriority({ id: 'stage-save-asset-subject', label: '保存到资产主体', icon: <BookmarkPlus />, effect: run({ kind: 'run', run: saveMembers }) });
      pushPriority({ id: 'stage-batch-download', label: '下载', icon: <Download />, effect: run({ kind: 'run', run: batchDownload }) });
    }
    if (kind === 'character-set') {
      pushPriority({
        id: 'stage-duplicate-set',
        label: '创建副本',
        icon: <Copy />,
        effect: run({
          kind: 'run',
          run: async () => {
            canvasEventBus.publish('canvas/duplicate-container', { nodeId: node.id });
            const result = await canvasCommandRegistry.execute({
              type: 'node.duplicate',
              version: CANVAS_COMMAND_VERSION,
              input: { copies: [{ sourceNodeId: node.id }] },
            }, 'ui');
            if (!result.ok) throw new Error(result.error.message);
          },
        }),
      });
      pushPriority({ id: 'stage-batch-download', label: '批量下载', icon: <Download />, effect: run({ kind: 'run', run: batchDownload }) });
    }
    if (kind === 'asset-organizer') {
      pushPriority({
        id: 'stage-batch-generate-assets',
        label: '批量生成资产',
        icon: <Play />,
        effect: run({
          kind: 'run',
          run: () => {
            useCanvasStore.getState().updateNodeData(node.id, { batchGenerationOverlay: true, batchGenerationOverlayKind: 'asset' });
          },
        }),
      });
      pushPriority({ id: 'stage-batch-download', label: '批量下载', icon: <Download />, effect: run({ kind: 'run', run: batchDownload }) });
      pushPriority({
        id: 'stage-storyboard-prompts',
        label: '生成分镜提示词',
        icon: <ArrowRight />,
        effect: run({
          kind: 'run',
          run: async () => {
            await runCreateStoryboardGroup(node.id);
            return '已打开分镜画面组，请查看各镜头提示词';
          },
        }),
      });
    }
    if (kind === 'storyboard-group' || kind === 'edit-storyboard-group') {
      pushPriority({
        id: 'stage-to-plain-group',
        label: '转为普通组',
        icon: <LayoutGrid />,
        effect: run({
          kind: 'run',
          run: () => {
            useCanvasStore.getState().updateNodeData(node.id, { containerKind: 'group' });
          },
        }),
      });
      pushPriority({
        id: 'stage-reorder-shots',
        label: '调整顺序',
        icon: <Layers />,
        effect: run({
          kind: 'run',
          run: () => {
            const nextSort = !node.data.storyboardSort;
            useCanvasStore.getState().updateNodeData(node.id, {
              storyboardSort: nextSort,
              sortMode: nextSort ? 'shot' : 'manual',
            });
            canvasEventBus.publish('canvas/storyboard-reorder', { nodeId: node.id });
          },
        }),
      });
      if (kind === 'storyboard-group') {
        pushPriority({
          id: 'stage-batch-generate-video',
          label: '批量生成视频',
          icon: <Play />,
          effect: run({
            kind: 'run',
            run: () => {
              useCanvasStore.getState().updateNodeData(node.id, { batchGenerationOverlay: true, batchGenerationOverlayKind: 'storyboard' });
            },
          }),
        });
      }
      pushPriority({ id: 'stage-batch-download', label: '批量下载', icon: <Download />, effect: run({ kind: 'run', run: batchDownload }) });
      pushPriority({
        id: 'stage-preview-film',
        label: '预览成片 →',
        icon: <Clapperboard />,
        effect: run({
          kind: 'run',
          run: async () => {
            await addNodesToFilmPreview([node.id]);
            return '已连接到成片预览';
          },
        }),
      });
    }
  }

  if (priorityActions.length > 0) {
    actions.unshift(...priorityActions);
  }
}
