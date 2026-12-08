import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ArrowUp,
  AtSign,
  Copy,
  FilePlus2,
  FileText,
  Loader2,
  Maximize2,
  MessageSquare,
  Palette,
  Plus,
  Trash2,
  UserRound,
  X,
} from 'lucide-react';

import {
  collectUpstreamScriptContext,
  extractStyleNodeInfo,
  generateStoryboardScriptForNode,
  isStyleAnnotationNode,
  syncStoryboardVisualStyleNode,
} from '../application/canvasProductionWorkflows';
import { useCanvasUiStore } from '../state/canvasUiStore';
import { createCanvasNode } from '../engine/nodeCreation';
import { withCanvasHistoryGroup } from '@/stores/canvasHistory';
import { validateCanvasConnection } from '../application/canvasConnectionRules';
import { collidesWithNodes } from '../application/canvasNodePlacement';
import { resolveAbsoluteNodePosition } from '../clipboard/clipboardIO';
import {
  CANVAS_NODE_TYPES,
  DEFAULT_NODE_WIDTH,
  isGroupNode,
  isJsonCardNode,
  isTextAnnotationNode,
  type CanvasEdge,
  type CanvasNode,
} from '../domain/canvasNodes';
import { inspectCharacterGroup, resolveContainerKind } from '../domain/containerGroupInspector';
import { resolveNodeDisplayName } from '../domain/nodeDisplay';
import {
  OverwriteConfirmationDialog,
  rememberOverwriteSkip,
  shouldConfirmOverwrite,
} from '../overlays/InlineMediaPostEditBars';
import {
  SCRIPT_ASPECT_RATIOS,
  SCRIPT_MUSIC_STYLES,
  STORYBOARD_QUICK_ENTRIES,
} from '../siqi/batch/canvas-batch-table-node';
import { insertBatchRow } from '../siqi/batch/canvas-batch-table';
import type { BatchTableNodeData, CanvasBatchRow, CanvasBatchTableData } from '../siqi/batch/types';
import { UiModal } from '@/components/ui';
import { AssetMedia } from '@/features/assets/ui/AssetMedia';
import { useAssetDisplaySource } from '@/features/assets/ui/useAssetDisplaySource';
import { useCharacters } from '@/features/characters/store/useCharacters';
import { matchesMaterialScope, type MaterialEntry } from '@/features/library/materials/materials';
import { useMaterialLibraryStore } from '@/features/library/materials/materialStore';
import { useCanvasStore } from '@/stores/canvasStore';

export function useStoryboardVisualStyles() {
  const entries = useMaterialLibraryStore((state) => state.entries);
  return useMemo(() => entries.filter(entry => entry.enabled && entry.kind === 'style' && matchesMaterialScope(entry, 'storyboard')), [entries]);
}

export function StoryboardStylePreview({ style, className }: { style?: MaterialEntry; className: string }) {
  const video = useAssetDisplaySource(style?.previewVideoAsset);
  const poster = useAssetDisplaySource(style?.previewAsset);
  if (video.url) return <video src={video.url} poster={poster.url ?? undefined} muted playsInline loop preload="metadata"
    aria-label={style?.name} className={className} onMouseEnter={event => { void event.currentTarget.play().catch(() => undefined); }}
    onMouseLeave={event => event.currentTarget.pause()} />;
  if (style?.previewAsset) return <AssetMedia source={style.previewAsset} kind="image" alt={style.name} className={className} draggable={false} />;
  return <Palette className="size-4" />;
}

const PRESET_MODES = { 'script-to-storyboard': 'from-script', 'character-to-storyboard': 'from-character', 'sentence-to-storyboard': 'one-sentence' } as const;
const MENTION_TOKEN_RE = /(\{\{(?:role|scene|prop|media):[^}]+\}\})/g;

function renderTextWithEntityPills(
  text: string,
  roleAvatarByName: ReadonlyMap<string, string | undefined>,
): ReactNode {
  if (!text) return <span className="text-[#666]">点击输入内容</span>;
  const parts = text.split(MENTION_TOKEN_RE);
  return parts.map((part, idx) => {
    const match = /^\{\{(role|scene|prop|media):([^}]+)\}\}$/.exec(part);
    if (!match) return <span key={idx}>{part}</span>;
    const [, kind, name] = match;
    const avatar = roleAvatarByName.get(name);
    return (
      <span
        key={idx}
        className="mx-0.5 inline-flex h-[18px] items-center gap-1 rounded-full border border-[#00c1cd]/40 bg-[#00c1cd]/15 px-1.5 align-middle text-[11px] leading-none font-medium text-[#7ce8ef]"
      >
        {avatar ? (
          <img src={avatar} alt="" className="size-3.5 rounded-full object-cover" />
        ) : (
          <UserRound className="size-3" />
        )}
        <span>{kind === 'scene' ? `场景·${name}` : name}</span>
      </span>
    );
  });
}

interface StoryboardScriptNodeViewProps {
  id: string;
  data: BatchTableNodeData;
  table: CanvasBatchTableData;
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  selected: boolean;
  readOnly: boolean;
  onPatchTable: (patch: Partial<CanvasBatchTableData>) => void;
  onPatchData: (patch: Record<string, unknown>) => void;
  onOpenFullscreen: () => void;
  renderStoryboardAssets?: (rowId: string) => ReactNode;
  onReportError: (error: unknown) => void;
  errorMessage?: string;
}

export function StoryboardScriptNodeView({
  id,
  data,
  table,
  nodes,
  edges,
  selected,
  readOnly,
  onPatchTable,
  onPatchData,
  onOpenFullscreen,
  renderStoryboardAssets: _renderStoryboardAssets,
  onReportError,
  errorMessage = '',
}: StoryboardScriptNodeViewProps) {
  const composerInputRef = useRef<HTMLTextAreaElement>(null);
  const promptDraft = typeof data.scriptPrompt === 'string' ? data.scriptPrompt : (table.globalPrompt ?? '');
  const [referencesOpen, setReferencesOpen] = useState(false);
  const [promptExpanded, setPromptExpanded] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [styleOpen, setStyleOpen] = useState(false);
  const [styleTab, setStyleTab] = useState<'visual' | 'music'>('visual');
  const [activeRowId, setActiveRowId] = useState<string | null>(null);
  const [editingCell, setEditingCell] = useState<{ rowId: string; field: string } | null>(null);
  const [mentionMenuCell, setMentionMenuCell] = useState<{ rowId: string; field: string } | null>(null);
  const [dragRowIdx, setDragRowIdx] = useState<number | null>(null);
  const [overwriteConfirmOpen, setOverwriteConfirmOpen] = useState(false);

  const visualStyleOptions = useStoryboardVisualStyles();

  useEffect(() => {
    if (typeof indexedDB !== 'undefined') {
      void useMaterialLibraryStore.getState().initialize().catch(() => undefined);
    }
  }, []);

  const isGenerating = data.isGeneratingScript === true || busyAction === 'generate';

  const incomingNodes = useMemo(() => {
    const byId = new Map(nodes.map((n) => [n.id, n]));
    return edges
      .filter((e) => e.target === id)
      .map((e) => byId.get(e.source))
      .filter((n): n is CanvasNode => Boolean(n));
  }, [edges, id, nodes]);

  const connectedStyleNodes = useMemo(
    () => incomingNodes.filter((n) => isStyleAnnotationNode(n)),
    [incomingNodes],
  );

  const characters = useCharacters();
  const sourceContext = useMemo(() => collectUpstreamScriptContext(id, nodes, edges), [id, nodes, edges, characters]);
  const canGenerate = !readOnly && !isGenerating && Boolean(promptDraft.trim() || sourceContext.hasStoryInput);
  const referenceCandidates = referencesOpen ? nodes.filter(node => {
    if (incomingNodes.some(source => source.id === node.id)) return false;
    const kind = isGroupNode(node) && resolveContainerKind(node);
    const supported = isTextAnnotationNode(node) || isJsonCardNode(node) || node.type === CANVAS_NODE_TYPES.aiText
      || kind === 'character-group' || kind === 'character-set' || kind === 'asset-organizer';
    return supported && validateCanvasConnection(node.id, id, nodes, edges).valid;
  }) : [];

  const canvasEntities = useMemo(() => {
    const list: Array<{ name: string; kind: 'role' | 'scene'; avatar?: string }> = [];
    const seen = new Set<string>();
    for (const n of nodes) {
      if (isGroupNode(n) && resolveContainerKind(n) === 'character-group') {
        const name = resolveNodeDisplayName(n.type, n.data);
        if (seen.has(name)) continue;
        seen.add(name);
        const inspected = inspectCharacterGroup(nodes, n.id);
        list.push({ name, kind: 'role', avatar: inspected.image?.previewImageUrl ?? inspected.image?.imageUrl });
      } else if (n.type === CANVAS_NODE_TYPES.imageEdit && n.data.assetType === 'scene') {
        const name = resolveNodeDisplayName(n.type, n.data);
        if (seen.has(name)) continue;
        seen.add(name);
        list.push({ name, kind: 'scene', avatar: typeof n.data.imageUrl === 'string' ? n.data.imageUrl : undefined });
      }
    }
    return list;
  }, [nodes]);

  const roleAvatarByName = useMemo(
    () => new Map(canvasEntities.map((e) => [e.name, e.avatar] as const)),
    [canvasEntities],
  );

  const runScriptGenerate = async () => {
    if (!canGenerate || busyAction) return;
    setBusyAction('generate');
    onReportError(undefined);
    try {
      await generateStoryboardScriptForNode(id, promptDraft);
    } catch (error) {
      onReportError(error);
    } finally {
      setBusyAction(null);
    }
  };

  const requestGenerateWithConfirm = () => {
    if (!canGenerate) return;
    if (table.rows.length > 0 && shouldConfirmOverwrite(id)) {
      setOverwriteConfirmOpen(true);
      return;
    }
    void runScriptGenerate();
  };

  const choosePreset = (mode: 'from-script' | 'from-character' | 'one-sentence') => {
    if (readOnly || isGenerating) return;
    if (mode === 'one-sentence') {
      onPatchData({ scriptEntryMode: mode });
      composerInputRef.current?.focus();
      return;
    }
    const graph = useCanvasStore.getState();
    const byId = new Map(graph.nodes.map(node => [node.id, node]));
    const target = byId.get(id);
    if (!target) return;
    const existing = graph.edges.filter(edge => edge.target === id).map(edge => byId.get(edge.source))
      .find(node => node && isTextAnnotationNode(node) && !node.data.variant && !isStyleAnnotationNode(node) && node.data.annotationKind !== 'link');
    const sourceId = withCanvasHistoryGroup(crypto.randomUUID(), () => {
      let sourceId = existing?.id;
      if (!sourceId) {
        const anchor = resolveAbsoluteNodePosition(target, byId);
        const position = { x: anchor.x - DEFAULT_NODE_WIDTH - 96, y: anchor.y };
        const obstacles = graph.nodes.filter(node => !node.parentId);
        while (collidesWithNodes({ ...position, width: DEFAULT_NODE_WIDTH, height: DEFAULT_NODE_WIDTH }, obstacles)) {
          position.y += DEFAULT_NODE_WIDTH + 48;
        }
        sourceId = createCanvasNode({ type: CANVAS_NODE_TYPES.textAnnotation, position, connection: { nodeId: id, handleType: 'target' } }) ?? undefined;
      }
      if (sourceId) {
        onPatchData({ scriptEntryMode: mode });
        graph.setSelectedNode(sourceId);
      }
      return sourceId;
    });
    if (!sourceId) { onReportError(new Error('未能连接文本到分镜脚本')); return; }
    useCanvasUiStore.setState({ storyboardTextEdit: { nodeId: sourceId, scriptId: id } });
  };

  const updateRowCell = (rowId: string, cellKey: string, value: string) => {
    onPatchTable({
      rows: table.rows.map((row) => {
        if (row.id !== rowId) return row;
        const nextCells = { ...row.cells, [cellKey]: value };
        const nextPrompt = cellKey === 'storyboard-plotDescription' && !row.prompt.trim() ? value : row.prompt;
        return { ...row, cells: nextCells, prompt: nextPrompt };
      }),
    });
  };

  const duplicateRow = (row: CanvasBatchRow, index: number) => {
    const copy: CanvasBatchRow = {
      ...structuredClone(row),
      id: globalThis.crypto.randomUUID(),
    };
    const next = [...table.rows];
    next.splice(index + 1, 0, copy);
    onPatchTable({ rows: next });
  };

  const reorderRows = (fromIndex: number, toIndex: number) => {
    if (fromIndex === toIndex || fromIndex < 0 || toIndex < 0 || fromIndex >= table.rows.length || toIndex >= table.rows.length) return;
    const next = [...table.rows];
    const [moved] = next.splice(fromIndex, 1);
    next.splice(toIndex, 0, moved);
    onPatchTable({ rows: next });
  };

  const visualStyle = connectedStyleNodes.length ? extractStyleNodeInfo(connectedStyleNodes[0]).styleLabel : String(data.visualStyle ?? '');
  const aspectRatio = typeof data.aspectRatio === 'string' && data.aspectRatio ? data.aspectRatio : '16:9';
  const musicStyle = typeof data.musicStyle === 'string' ? data.musicStyle : '';

  const showConnectedPendingFace = table.rows.length === 0
    && (Boolean(data.scriptEntryMode) || incomingNodes.some(node => !isStyleAnnotationNode(node)) || promptDraft.trim().length > 0);

  const renderEditableCell = (row: CanvasBatchRow, fieldKey: string, value: string, placeholder: string, allowMention = false) => {
    const isFocused = editingCell?.rowId === row.id && editingCell.field === fieldKey;
    const mentionOpen = mentionMenuCell?.rowId === row.id && mentionMenuCell.field === fieldKey;
    return (
      <div className="relative min-w-0 py-0.5">
        {isFocused && allowMention && !readOnly ? (
          <button
            type="button"
            data-role-mention-trigger={row.id}
            title="提及角色或场景 (@)"
            aria-label="提及角色或场景"
            className="nodrag absolute -left-6 top-1 z-20 grid size-5 place-items-center rounded-full border border-[#00c1cd]/60 bg-[#1a2628] text-[#00c1cd] shadow hover:bg-[#00c1cd]/20"
            onMouseDown={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setMentionMenuCell((cur) => (cur?.rowId === row.id && cur.field === fieldKey ? null : { rowId: row.id, field: fieldKey }));
            }}
          >
            <AtSign className="size-3" />
          </button>
        ) : null}

        {isFocused && !readOnly ? (
          <textarea
            autoFocus
            value={value}
            placeholder={placeholder}
            rows={3}
            onBlur={() => setEditingCell(null)}
            onChange={(e) => updateRowCell(row.id, fieldKey, e.target.value)}
            className="thin-scrollbar w-full resize-none rounded-md border border-[#00c1cd]/55 bg-[#141518] px-2 py-1.5 text-xs leading-5 text-white outline-none"
          />
        ) : (
          <div
            role="button"
            tabIndex={0}
            onClick={(e) => {
              e.stopPropagation();
              setActiveRowId(row.id);
              if (!readOnly) setEditingCell({ rowId: row.id, field: fieldKey });
            }}
            onFocus={() => { if (!readOnly) setEditingCell({ rowId: row.id, field: fieldKey }); }}
            className="line-clamp-3 min-h-[38px] cursor-text whitespace-pre-wrap break-words rounded px-1.5 py-1 text-xs leading-5 text-[#e6e6e6] hover:bg-white/[0.04]"
          >
            {value ? renderTextWithEntityPills(value, roleAvatarByName) : <span className="text-[#666]">{placeholder}</span>}
          </div>
        )}

        {mentionOpen ? (
          <div
            role="menu"
            aria-label="角色与场景提及菜单"
            className="nodrag nopan absolute left-0 top-10 z-40 max-h-[260px] w-[208px] overflow-y-auto rounded-xl border border-white/15 bg-[#202126] p-1.5 shadow-2xl"
          >
            <div className="px-2 py-1 text-[10px] text-[#8e8e93]">选择角色 / 场景插入胶囊</div>
            {canvasEntities.length === 0 ? (
              <div className="px-2.5 py-2 text-[11px] text-[#8e8e93]">
                当前画布暂无角色或场景资产
              </div>
            ) : (
              canvasEntities.map((entity) => (
                <button
                  key={`${entity.kind}:${entity.name}`}
                  type="button"
                  className="flex h-[44px] w-full items-center gap-2.5 rounded-lg px-2 text-left text-xs hover:bg-white/10"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    const token = `{{${entity.kind}:${entity.name}}}`;
                    updateRowCell(row.id, fieldKey, value ? `${value} ${token}` : token);
                    setMentionMenuCell(null);
                  }}
                >
                  {entity.avatar ? (
                    <img src={entity.avatar} alt="" className="size-8 shrink-0 rounded-lg object-cover" />
                  ) : (
                    <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-white/10 text-[#00c1cd]">
                      <UserRound className="size-4" />
                    </span>
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium text-white">{entity.name}</div>
                    <div className="text-[10px] text-[#8e8e93]">{entity.kind === 'scene' ? '场景资产' : '角色设定'}</div>
                  </div>
                </button>
              ))
            )}
          </div>
        ) : null}
      </div>
    );
  };

  /**
   * Selecting or changing a visual style syncs an independent upstream `画风节点`
   * (`textAnnotation` with `annotationKind: 'style'`, `displayName: '画风 · ' + styleLabel`)
   * positioned cleanly above-left and connected `styleNode -> scriptNode`.
   */
  const selectVisualStyle = (styleLabel: string, stylePrompt?: string, materialId?: string) => {
    syncStoryboardVisualStyleNode(id, styleLabel, stylePrompt, materialId);
  };

  const promptInput = (expanded: boolean) => (
    <textarea
      ref={expanded ? undefined : composerInputRef}
      autoFocus={expanded}
      aria-label="分镜脚本生成提示词"
      value={promptDraft}
      disabled={isGenerating}
      onChange={event => onPatchData({ scriptPrompt: event.target.value })}
      onKeyDown={event => {
        if (!event.nativeEvent.isComposing && (event.ctrlKey || event.metaKey) && event.key === 'Enter') {
          event.preventDefault();
          if (canGenerate) { setPromptExpanded(false); requestGenerateWithConfirm(); }
        }
      }}
      placeholder="描述你想生成的分镜脚本"
      rows={expanded ? 10 : 2}
      className="thin-scrollbar w-full resize-none bg-transparent text-sm leading-5 text-white outline-none placeholder:text-[#79797e]"
    />
  );

  return (
    <>
      <div
        data-testid="storyboard-script-node-view"
        className="relative flex h-full w-full flex-col overflow-hidden text-xs text-text-dark"
        onDoubleClick={(e) => {
          if (table.rows.length === 0) return;
          const target = e.target as HTMLElement | null;
          if (target?.closest('input, textarea, select, button, [role="dialog"]')) return;
          e.stopPropagation();
          onOpenFullscreen();
        }}
      >
        {isGenerating ? (
          <div
            data-testid="script-generating-state"
            className="flex h-full w-full flex-col items-center justify-center gap-2.5 p-4 text-center"
          >
            <div className="grid size-10 place-items-center rounded-xl border border-white/10 bg-white/5">
              <Loader2 className="size-5 animate-spin text-[#00c1cd]" />
            </div>
            <div className="text-xs font-medium text-white/90">分镜脚本生成中...</div>
          </div>
        ) : table.rows.length === 0 ? (
          <div className="flex h-full w-full flex-col items-center justify-center p-4">
            {showConnectedPendingFace ? (
              <button
                type="button"
                aria-label="点击生成分镜脚本"
                disabled={!canGenerate}
                onClick={() => requestGenerateWithConfirm()}
                className="flex flex-col items-center justify-center gap-2.5 rounded-2xl p-4 text-[#a0a0a6] transition-colors hover:bg-white/[0.04] hover:text-white"
              >
                <FilePlus2 className="size-7 stroke-[1.5]" />
              </button>
            ) : (
              <div className="flex w-[188px] flex-col gap-2.5" data-testid="storyboard-script-quick-entries">
                {STORYBOARD_QUICK_ENTRIES.map(entry => (
                  <button key={entry.id} type="button" disabled={readOnly}
                    onClick={event => { event.stopPropagation(); choosePreset(PRESET_MODES[entry.id]); }}
                    className="nodrag flex h-10 items-center gap-2.5 rounded-xl border border-white/[0.08] bg-white/[0.05] px-3 text-left text-xs text-white/92 hover:bg-white/10">
                    <span className="grid size-5 shrink-0 place-items-center">
                      {entry.id === 'script-to-storyboard' ? 'T' : entry.id === 'character-to-storyboard' ? <UserRound size={14} /> : <MessageSquare size={14} />}
                    </span>
                    <span className="truncate font-medium">{entry.label}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="flex h-full min-h-0 flex-col bg-[#202022]">
            <div className="relative grid shrink-0 grid-cols-[minmax(0,1fr)_165px] gap-2.5 bg-[#262626] p-3.5">
              <div className="flex h-[36px] min-w-0 items-center gap-2.5 rounded-[8px] border border-[#323236] bg-[#1c1c1c] px-3">
                <span className="shrink-0 whitespace-nowrap text-[12px] text-[#949494]">画面风格</span>
                <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
                  {connectedStyleNodes.map((sn) => {
                    const snLabel = extractStyleNodeInfo(sn).styleLabel;
                    const style = visualStyleOptions.find(entry => sn.data.visualStyleMaterialId ? entry.id === sn.data.visualStyleMaterialId : entry.name === snLabel);
                    return (
                      <span
                        key={sn.id}
                        data-testid="connected-style-pill"
                        className="inline-flex h-[24px] shrink-0 items-center gap-1.5 rounded-md border border-[#00c1cd]/40 bg-[#00c1cd]/15 pl-1.5 pr-1 text-[11px] font-medium text-[#7ce8ef]"
                      >
                        <StoryboardStylePreview style={style} className="size-4 rounded-[3px] object-cover" />
                        <span className="max-w-[96px] truncate">{snLabel}</span>
                        {!readOnly ? (
                          <button
                            type="button"
                            aria-label={`移除画风连接 ${snLabel}`}
                            className="grid size-4 place-items-center rounded text-[#7ce8ef]/70 hover:bg-white/10 hover:text-white"
                            onClick={(e) => {
                              e.stopPropagation();
                              const edge = edges.find((ed) => ed.source === sn.id && ed.target === id);
                              if (edge) useCanvasStore.getState().deleteEdge(edge.id);
                            }}
                          >
                            <X className="size-3" />
                          </button>
                        ) : null}
                      </span>
                    );
                  })}
                  {connectedStyleNodes.length === 0 && visualStyle ? (
                    <span className="inline-flex h-[24px] shrink-0 items-center gap-1.5 rounded-md border border-white/15 bg-[#2a2b30] pl-1.5 pr-1 text-[11px] font-medium text-white">
                      <StoryboardStylePreview style={visualStyleOptions.find(entry => entry.name === visualStyle)} className="size-4 rounded-[3px] object-cover" />
                      <span className="max-w-[96px] truncate">{visualStyle}</span>
                      {!readOnly ? (
                        <button
                          type="button"
                          aria-label="清除画面风格"
                          className="grid size-4 place-items-center rounded text-white/65 hover:bg-white/15 hover:text-white"
                          onClick={(e) => {
                            e.stopPropagation();
                            onPatchData({ visualStyle: '' });
                          }}
                        >
                          <X className="size-3" />
                        </button>
                      ) : null}
                    </span>
                  ) : connectedStyleNodes.length === 0 ? (
                    <span className="truncate text-[11px] text-[#666]">选择或连入画面风格</span>
                  ) : null}
                </div>
                {!readOnly ? (
                  <button
                    type="button"
                    aria-label="打开画面风格预设"
                    data-testid="open-visual-style-presets"
                    className="nodrag grid size-6 shrink-0 place-items-center rounded-md text-[#aaa] hover:bg-white/10 hover:text-white"
                    onClick={() => {
                      setStyleTab('visual');
                      setStyleOpen((open) => !open);
                    }}
                  >
                    <Plus className="size-3.5" />
                  </button>
                ) : null}
              </div>

              <div className="flex h-[36px] shrink-0 items-center gap-2">
                <span className="shrink-0 whitespace-nowrap text-[12px] text-[#949494]">画面比例</span>
                <select
                  disabled={readOnly}
                  aria-label="画幅"
                  value={aspectRatio}
                  onChange={(e) => onPatchData({ aspectRatio: e.target.value })}
                  className="nodrag h-[36px] w-[124px] rounded-[8px] border border-[#323236] bg-[#1c1c1c] px-2.5 text-xs text-white outline-none focus:border-white/30"
                >
                  {SCRIPT_ASPECT_RATIOS.map((r) => (
                    <option key={r.value} value={r.value}>{r.label}</option>
                  ))}
                </select>
              </div>

              <div className="col-span-2 flex h-[36px] min-w-0 items-center gap-2.5 rounded-[8px] border border-[#323236] bg-[#1c1c1c] px-3">
                <span className="shrink-0 whitespace-nowrap text-[12px] text-[#949494]">音乐风格</span>
                <input
                  readOnly={readOnly}
                  aria-label="配乐风格"
                  value={musicStyle}
                  placeholder="输入音乐风格"
                  onChange={(e) => onPatchData({ musicStyle: e.target.value })}
                  className="nodrag h-full min-w-0 flex-1 bg-transparent text-xs text-white outline-none placeholder:text-[#666]"
                />
              </div>

              {styleOpen ? (
                <div
                  role="dialog"
                  aria-label="画面与音乐风格预设"
                  data-testid="script-style-preset-popover"
                  className="nodrag nowheel absolute left-3.5 top-[50px] z-40 w-[396px] rounded-2xl border border-white/15 bg-[#222328] p-3 shadow-2xl"
                >
                  <div className="mb-2.5 flex items-center justify-between border-b border-white/10 pb-2">
                    <div className="flex gap-1.5">
                      <button
                        type="button"
                        className={`rounded-md px-2.5 py-1 text-xs font-medium ${styleTab === 'visual' ? 'bg-white/15 text-white' : 'text-[#8e8e93] hover:text-white'}`}
                        onClick={() => setStyleTab('visual')}
                      >
                        画面风格
                      </button>
                      <button
                        type="button"
                        className={`rounded-md px-2.5 py-1 text-xs font-medium ${styleTab === 'music' ? 'bg-white/15 text-white' : 'text-[#8e8e93] hover:text-white'}`}
                        onClick={() => setStyleTab('music')}
                      >
                        音乐风格
                      </button>
                    </div>
                    <button type="button" className="text-xs text-[#8e8e93] hover:text-white" onClick={() => setStyleOpen(false)}>关闭</button>
                  </div>
                  {styleTab === 'visual' ? (
                    <div className="grid max-h-[280px] grid-cols-3 gap-2 overflow-y-auto pr-0.5">
                      {visualStyleOptions.map((preset) => (
                        <button
                          key={preset.id}
                          type="button"
                          className={`group/sp flex flex-col gap-1.5 rounded-xl border p-1.5 text-left transition-all hover:border-white/35 ${
                            visualStyle === preset.name ? 'border-[#00c1cd] bg-[#00c1cd]/15 ring-1 ring-[#00c1cd]/50' : 'border-white/10 bg-[#18191d]'
                          }`}
                          onClick={() => {
                            selectVisualStyle(preset.name, preset.prompt, preset.id);
                            setStyleOpen(false);
                          }}
                        >
                          <div className="relative h-12 w-full overflow-hidden rounded-lg border border-white/10 bg-black">
                            <StoryboardStylePreview style={preset} className="h-full w-full object-cover transition-transform duration-200 group-hover/sp:scale-105" />
                            <span className="absolute bottom-1 right-1 rounded bg-black/65 px-1 py-0.2 text-[9px] font-semibold text-white/90 backdrop-blur-xs">
                              {preset.subCategory || preset.tags[0] || '画风'}
                            </span>
                          </div>
                          <span className="truncate px-0.5 text-[11px] font-medium text-white">{preset.name}</span>
                        </button>
                      ))}
                    </div>
                  ) : (
                    <div className="grid grid-cols-2 gap-1.5">
                      {SCRIPT_MUSIC_STYLES.map((m) => (
                        <button
                          key={m}
                          type="button"
                          className={`rounded-lg border px-2.5 py-2 text-left text-xs text-white hover:bg-white/10 ${
                            musicStyle === m ? 'border-[#00c1cd] bg-[#00c1cd]/15' : 'border-white/10 bg-[#18191d]'
                          }`}
                          onClick={() => {
                            onPatchData({ musicStyle: m });
                            setStyleOpen(false);
                          }}
                        >
                          {m}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ) : null}
            </div>

            <div className="thin-scrollbar mx-3.5 mb-3.5 min-h-0 flex-1 overflow-auto rounded-[8px] border border-[#303030] bg-[#1c1c1c]">
              <div className="min-w-[700px]">
                <div
                  className="sticky top-0 z-20 grid h-[38px] items-center gap-2 border-b border-[#2e2e32] bg-[#242428] px-3 text-[11px] font-medium text-[#949494] shadow-xs"
                  style={{ gridTemplateColumns: '42px 48px minmax(165px, 1.6fr) minmax(92px, 0.95fr) minmax(92px, 0.95fr) minmax(105px, 1fr) minmax(96px, 0.95fr)' }}
                >
                  <span>分镜号</span>
                  <span>时长</span>
                  <span>剧情描述</span>
                  <span>光影氛围</span>
                  <span>运镜</span>
                  <span>台词/旁白</span>
                  <span>音乐音效</span>
                </div>

                {table.rows.map((row, idx) => {
                  const isRowSelected = (activeRowId ?? table.rows[0]?.id) === row.id;
                  const cells = row.cells ?? {};
                  return (
                    <Fragment key={row.id}>
                      <div
                        draggable={!readOnly}
                        onDragStart={() => setDragRowIdx(idx)}
                        onDragOver={(e) => e.preventDefault()}
                        onDrop={() => {
                          if (dragRowIdx !== null) reorderRows(dragRowIdx, idx);
                          setDragRowIdx(null);
                        }}
                        onClick={() => setActiveRowId(row.id)}
                        className={`group relative grid min-h-[56px] items-start gap-2 border-b border-[#262629] px-3 py-2.5 transition-colors ${
                          isRowSelected ? 'bg-[#00c1cd]/[0.05] shadow-[inset_3px_0_0_#00c1cd]' : idx % 2 === 1 ? 'bg-white/[0.012] hover:shadow-[inset_3px_0_0_rgba(0,193,205,0.45)]' : 'hover:shadow-[inset_3px_0_0_rgba(0,193,205,0.45)]'
                        }`}
                        style={{ gridTemplateColumns: '42px 48px minmax(165px, 1.6fr) minmax(92px, 0.95fr) minmax(92px, 0.95fr) minmax(105px, 1fr) minmax(96px, 0.95fr)' }}
                      >
                        <div className="flex cursor-grab items-center gap-1 pt-1 font-mono text-xs font-semibold tabular-nums text-[#d4d4d8] active:cursor-grabbing">
                          <span>{String(idx + 1).padStart(2, '0')}</span>
                        </div>

                        <div className="pt-0.5">
                          <input
                            readOnly={readOnly}
                            aria-label={`分镜 ${idx + 1} 时长`}
                            value={cells['storyboard-durationSeconds'] ? `${String(cells['storyboard-durationSeconds']).replace(/s$/i, '')}s` : '6s'}
                            onChange={(e) => updateRowCell(row.id, 'storyboard-durationSeconds', e.target.value.replace(/[^\d.]/g, '') || '6')}
                            className="h-[22px] w-[44px] rounded bg-white/[0.04] px-1 text-center font-mono text-xs tabular-nums text-[#e6e6e6] outline-none focus:border focus:border-[#00c1cd]/60"
                          />
                        </div>

                        <div className="min-w-0">
                          {renderEditableCell(row, 'storyboard-plotDescription', cells['storyboard-plotDescription'] ?? row.prompt ?? '', '输入画面剧情描述', true)}
                        </div>

                        {renderEditableCell(
                          row,
                          'storyboard-lightingAndAtmosphere',
                          cells['storyboard-lightingAndAtmosphere'] || cells['storyboard-shotSize'] || '',
                          '景别与光影',
                        )}

                        {renderEditableCell(
                          row,
                          'storyboard-motion',
                          cells['storyboard-motion'] || cells['storyboard-camera'] || '',
                          '运镜设计',
                        )}

                        {renderEditableCell(
                          row,
                          'storyboard-dialogue',
                          cells['storyboard-dialogue'] || '',
                          '台词或旁白',
                          true,
                        )}

                        {renderEditableCell(
                          row,
                          'storyboard-audioEffects',
                          cells['storyboard-audioEffects'] || '',
                          '音乐与音效',
                        )}

                        {isRowSelected && !readOnly ? (
                          <div className="nodrag absolute right-2 top-1.5 z-20 flex h-[30px] items-center gap-0.5 rounded-lg border border-white/15 bg-[#26272c]/90 px-1 backdrop-blur-md">
                            <button
                              type="button"
                              title="复制该镜"
                              aria-label={`复制分镜 ${idx + 1}`}
                              className="grid size-6 place-items-center rounded text-[#ccc] hover:bg-white/10 hover:text-white"
                              onClick={(e) => { e.stopPropagation(); duplicateRow(row, idx); }}
                            >
                              <Copy className="size-3" />
                            </button>
                            {table.rows.length > 1 ? (
                              <button
                                type="button"
                                title="删除该镜"
                                aria-label={`删除分镜 ${idx + 1}`}
                                className="grid size-6 place-items-center rounded text-red-400/85 hover:bg-red-500/15"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onPatchTable({ rows: table.rows.filter((r) => r.id !== row.id) });
                                }}
                              >
                                <Trash2 className="size-3" />
                              </button>
                            ) : null}
                          </div>
                        ) : null}
                      </div>

                      {!readOnly ? (
                        <div className="group/ins relative h-0 w-full">
                          <div className="pointer-events-auto absolute inset-x-0 -top-1.5 z-20 flex h-3 items-center justify-center opacity-0 transition-opacity group-hover/ins:opacity-100">
                            <div className="h-[1px] w-full bg-[#00c1cd]" />
                            <button
                              type="button"
                              data-batch-insert-shot={row.id}
                              title="在此处插入新分镜"
                              aria-label={`在镜头 ${idx + 1} 下方插入`}
                              className="absolute grid size-5 place-items-center rounded-full bg-[#00c1cd] text-black shadow hover:scale-105"
                              onClick={(e) => {
                                e.stopPropagation();
                                const inserted = insertBatchRow(table, row.id);
                                if (inserted) onPatchTable({ rows: inserted.rows });
                              }}
                            >
                              <Plus className="size-3.5 stroke-[2.5]" />
                            </button>
                          </div>
                        </div>
                      ) : null}
                    </Fragment>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </div>

      {selected && !readOnly && table.rows.length === 0 ? (
        <div
          data-node-overlay-owner={id}
          data-canvas-no-marquee="true"
          data-testid="storyboard-script-composer-anchor"
          className="nodrag nopan nowheel absolute left-1/2 z-30"
          style={{ top: 'calc(100% + 12px * var(--canvas-ui-scale))', transform: 'translateX(-50%) scale(var(--canvas-ui-scale))', transformOrigin: 'center top' }}
          onPointerDown={event => event.stopPropagation()}
          onClick={event => event.stopPropagation()}
          onDoubleClick={event => event.stopPropagation()}
          onKeyDown={event => {
            event.stopPropagation();
            if (event.key === 'Escape') setReferencesOpen(false);
          }}
        >
          <div data-testid="storyboard-script-bottom-composer" className="node-composer w-[min(560px,82vw)] p-3">
            <div className="relative flex items-start justify-between gap-2">
              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                <button type="button" aria-label="添加分镜参考" aria-expanded={referencesOpen} disabled={isGenerating}
                  className="node-composer__add-reference" onClick={() => setReferencesOpen(!referencesOpen)}>
                  <Plus />
                </button>
                {incomingNodes.map(source => (
                  <span key={source.id} className="inline-flex items-center gap-1 rounded-md border border-white/12 px-2 py-1 text-xs">
                    {isGroupNode(source) ? <UserRound className="size-3" /> : <FileText className="size-3" />}
                    {resolveNodeDisplayName(source.type, source.data)}
                  </span>
                ))}
              </div>
              <button type="button" className="canvas-action canvas-action--icon" aria-label="放大分镜提示词" disabled={isGenerating}
                onClick={() => setPromptExpanded(true)}><Maximize2 className="size-3.5" /></button>
              {referencesOpen && !isGenerating && (
                <div role="dialog" aria-label="添加分镜参考" className="thin-scrollbar absolute bottom-full left-0 z-40 mb-1 max-h-56 w-64 overflow-y-auto rounded-xl border border-white/15 bg-[#222328] p-2 text-xs text-white shadow-2xl">
                  {referenceCandidates.length ? referenceCandidates.map(candidate => (
                    <button type="button" key={candidate.id} className="block w-full truncate rounded px-2 py-1.5 text-left hover:bg-white/10"
                      onClick={() => {
                        if (useCanvasStore.getState().addEdge(candidate.id, id)) setReferencesOpen(false);
                      }}>{resolveNodeDisplayName(candidate.type, candidate.data)}</button>
                  )) : <p className="p-2">画布中暂无可添加的分镜参考</p>}
                </div>
              )}
            </div>
            {promptInput(false)}
            {errorMessage && <p role="alert" className="text-xs text-red-300">{errorMessage}</p>}
            <div className="flex justify-end">
              <button type="button" aria-label="生成分镜脚本" aria-busy={isGenerating} disabled={!canGenerate}
                className="node-composer__send disabled:opacity-40" onClick={requestGenerateWithConfirm}>
                {isGenerating ? <span className="ui-spinner" /> : <ArrowUp strokeWidth={2.4} />}
              </button>
            </div>
          </div>
          <UiModal isOpen={promptExpanded} title="分镜脚本生成提示词" onClose={() => setPromptExpanded(false)}>
            {promptInput(true)}
          </UiModal>
        </div>
      ) : null}

      <OverwriteConfirmationDialog
        open={overwriteConfirmOpen}
        title="新生成的内容将覆盖已有内容"
        description="若希望保留当前版本，可引用此节点新建下游节点"
        onCancel={() => setOverwriteConfirmOpen(false)}
        onConfirm={(skip) => {
          rememberOverwriteSkip(skip);
          setOverwriteConfirmOpen(false);
          void runScriptGenerate();
        }}
      />
    </>
  );
}
