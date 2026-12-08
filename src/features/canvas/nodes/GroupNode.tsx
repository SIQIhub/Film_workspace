import { memo, useMemo } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { ArrowDown, ArrowUp, CheckSquare, Clapperboard, LayoutGrid, Package, Scissors, Square, Users } from 'lucide-react';

import { canvasCommandRegistry } from '@/features/canvas/application/canvasCommandService';
import { CANVAS_COMMAND_VERSION } from '@/features/canvas/domain/canvasCommands';
import {
  CANVAS_NODE_TYPES,
  isAudioNode,
  type CanvasNode,
  type GroupNodeData,
} from '@/features/canvas/domain/canvasNodes';
import { resolveContainerKind } from '@/features/canvas/domain/containerGroupInspector';
import { resolveNodeDisplayName } from '@/features/canvas/domain/nodeDisplay';
import { NodeFrame } from '@/features/canvas/ui/NodeFrame';
import { useCanvasStore } from '@/stores/canvasStore';
import { CharacterGroupNode } from './CharacterGroupNode';

type GroupNodeProps = NodeProps & { data: GroupNodeData };

const RESIZE = { minWidth: 240, minHeight: 160, maxWidth: 6000, maxHeight: 6000 } as const;

function isSubordinateSharedVoiceNode(node: CanvasNode): boolean {
  if (!isAudioNode(node) && node.type !== CANVAS_NODE_TYPES.aiAudio) return false;
  const data = node.data as {
    sharedVoiceSubordinate?: unknown;
    sourceReferenceAudioId?: unknown;
    voiceAssociation?: { sourceAudioNodeId?: unknown };
  };
  if (data.sharedVoiceSubordinate === true) return true;
  const sourceId = typeof data.voiceAssociation?.sourceAudioNodeId === 'string'
    ? data.voiceAssociation.sourceAudioNodeId
    : typeof data.sourceReferenceAudioId === 'string'
      ? data.sourceReferenceAudioId
      : '';
  return Boolean(sourceId && sourceId !== node.id);
}

function containerMeta(kind: ReturnType<typeof resolveContainerKind>, memberCount: number, data: GroupNodeData) {
  if (kind === 'character-set') {
    return <span className="inline-flex items-center gap-1 text-xs"><Users className="h-3 w-3" />角色集 · {memberCount}</span>;
  }
  if (kind === 'asset-organizer') {
    return undefined;
  }
  if (kind === 'storyboard-group') {
    return <span className="inline-flex items-center gap-1 text-xs"><Clapperboard className="h-3 w-3" />分镜组 · {memberCount} 镜</span>;
  }
  if (kind === 'edit-storyboard-group') {
    const status = typeof data.splitStatus === 'string' ? data.splitStatus : '已拆镜';
    return <span className="inline-flex items-center gap-1 text-xs"><Scissors className="h-3 w-3" />{memberCount} 个镜头 · {status}</span>;
  }
  return undefined;
}

/** Clean container frame for 6 specialized group kinds; child nodes live cleanly inside React Flow space. */
export const GroupNode = memo((props: GroupNodeProps) => {
  const kind = resolveContainerKind(props.data);
  if (kind === 'character-group') {
    return <CharacterGroupNode id={props.id} data={props.data} selected={Boolean(props.selected)} />;
  }
  return <StandardGroupNode {...props} />;
});

const StandardGroupNode = memo(({ id, data, selected = false }: GroupNodeProps) => {
  const nodes = useCanvasStore((state) => state.nodes);
  const updateNodeData = useCanvasStore((state) => state.updateNodeData);
  const kind = resolveContainerKind(data);

  const children = useMemo(
    () => nodes.filter((node) => node.parentId === id),
    [nodes, id],
  );
  const memberCount = children.length;

  const eligibleBatchCandidates = useMemo(() => {
    const leaves: CanvasNode[] = [];
    const visit = (parentId: string, seen = new Set<string>()) => {
      if (seen.has(parentId)) return;
      seen.add(parentId);
      for (const candidate of nodes) {
        if (candidate.parentId !== parentId) continue;
        if (candidate.type === CANVAS_NODE_TYPES.group) {
          visit(candidate.id, seen);
        } else if (
          candidate.type !== CANVAS_NODE_TYPES.textAnnotation
          && !isSubordinateSharedVoiceNode(candidate)
        ) {
          leaves.push(candidate);
        }
      }
    };
    visit(id);
    return leaves;
  }, [nodes, id]);

  const batchProgressSummary = useMemo(() => {
    if (kind !== 'asset-organizer' && kind !== 'storyboard-group') return null;
    if (eligibleBatchCandidates.length === 0) return null;
    const generatingCount = eligibleBatchCandidates.filter((child) => child.data.isGenerating === true).length;
    const completedCount = eligibleBatchCandidates.filter((child) => (
      Boolean(child.data.imageUrl || child.data.videoUrl || (child.data as { audioUrl?: unknown }).audioUrl)
    )).length;
    const waitingCount = eligibleBatchCandidates.filter((child) => (
      !child.data.isGenerating
      && !child.data.imageUrl
      && !child.data.videoUrl
      && !(child.data as { audioUrl?: unknown }).audioUrl
      && typeof child.data.prompt === 'string'
      && child.data.prompt.trim().length > 0
    )).length;
    if (generatingCount === 0 && completedCount === 0 && data.batchGenerationOverlay !== true) return null;
    if (generatingCount > 0) return `已结束 ${completedCount}/${eligibleBatchCandidates.length} · 生成中`;
    if (waitingCount > 0) return `已结束 ${completedCount}/${eligibleBatchCandidates.length} · ${waitingCount} 个等待生成`;
    if (completedCount === 0) return null;
    return `已完成 ${completedCount}/${eligibleBatchCandidates.length}`;
  }, [eligibleBatchCandidates, kind, data.batchGenerationOverlay]);

  const associativeReferenceCount = useMemo(() => {
    if (kind !== 'asset-organizer') return 0;
    const seenTitles = new Map<string, number>();
    for (const child of children) {
      const name = resolveNodeDisplayName(child.type, child.data).trim();
      if (name) seenTitles.set(name, (seenTitles.get(name) ?? 0) + 1);
    }
    return Array.from(seenTitles.values()).filter((count) => count > 1).length;
  }, [children, kind]);

  const moveShotOrder = (index: number, delta: -1 | 1) => {
    const currentOrder = Array.isArray(data.memberOrder)
      ? (data.memberOrder as string[]).filter((itemId) => children.some((c) => c.id === itemId))
      : children.map((child) => child.id);
    const fullOrder = [
      ...currentOrder,
      ...children.map((c) => c.id).filter((cid) => !currentOrder.includes(cid)),
    ];
    const targetIndex = index + delta;
    if (targetIndex < 0 || targetIndex >= fullOrder.length) return;
    const nextOrder = [...fullOrder];
    const [moved] = nextOrder.splice(index, 1);
    nextOrder.splice(targetIndex, 0, moved);
    const cols = Math.max(1, Math.min(5, children.length >= 5 ? 5 : children.length));
    const positions = nextOrder.map((nodeId, idx) => ({
      nodeId,
      position: { x: 28 + (idx % cols) * 300, y: 52 + Math.floor(idx / cols) * 234 },
    }));
    void canvasCommandRegistry.execute({
      type: 'storyboardGroup.reorder',
      version: CANVAS_COMMAND_VERSION,
      input: { groupId: id, memberNodeIds: nextOrder },
    }, 'ui');
    void canvasCommandRegistry.execute({
      type: 'node.move',
      version: CANVAS_COMMAND_VERSION,
      input: { positions },
    }, 'ui');
  };

  const toggleCandidateSelection = (childId: string) => {
    useCanvasStore.setState((state) => ({
      nodes: state.nodes.map((node) => (
        node.id === childId ? { ...node, selected: !node.selected } : node
      )),
    }));
  };

  const badges = (
    <>
      {kind === 'edit-storyboard-group' ? (
        <span className="node-frame__badge">{memberCount} 个镜头</span>
      ) : null}
      {batchProgressSummary ? (
        <span className="node-frame__badge" data-testid="container-batch-progress-badge">{batchProgressSummary}</span>
      ) : null}
      {associativeReferenceCount > 0 ? (
        <span className="node-frame__badge" data-testid="container-associative-ref-badge">
          自动关联引用 · {associativeReferenceCount}
        </span>
      ) : null}
      {kind === 'edit-storyboard-group' ? (
        <span className="node-frame__badge">剪辑草稿</span>
      ) : null}
    </>
  );

  // Target handle stays hidden visually (data-passive via targetHandle: false? No: keep passive target so Reference edges attach cleanly without showing left + button!)
  const connectivity = useMemo(() => ({
    sourceHandle: kind !== 'group' || memberCount > 0,
    targetHandle: false,
  }), [kind, memberCount]);

  const showActiveDrawer = (data.batchGenerationOverlay === true && eligibleBatchCandidates.length > 0)
    || ((kind === 'storyboard-group' || kind === 'edit-storyboard-group') && data.storyboardSort === true && children.length > 0);

  return (
    <NodeFrame
      type={CANVAS_NODE_TYPES.group}
      selected={selected}
      icon={kind === 'asset-organizer' ? <Package /> : kind === 'storyboard-group' ? <Clapperboard /> : kind === 'edit-storyboard-group' ? <Scissors /> : kind === 'character-set' ? <Users /> : <LayoutGrid />}
      title={resolveNodeDisplayName(CANVAS_NODE_TYPES.group, data)}
      onRename={(name) => updateNodeData(id, { displayName: name, label: name })}
      variant="group"
      connectivity={connectivity}
      resize={RESIZE}
      meta={containerMeta(kind, memberCount, data)}
      badges={badges}
    >
      {/* Hidden passive target handle anchor for incoming Reference/Process edges */}
      <Handle
        type="target"
        id="target"
        position={Position.Left}
        isConnectableStart={false}
        style={{ width: 8, height: 8, opacity: 0, pointerEvents: 'none' }}
      />
      {showActiveDrawer ? (
        <div className="nodrag pointer-events-auto absolute inset-x-3 top-2 z-20 flex flex-wrap items-center gap-1.5 rounded-lg border border-white/12 bg-[#1c1c1f]/92 px-2.5 py-1.5 text-xs backdrop-blur-md">
          {data.batchGenerationOverlay === true && eligibleBatchCandidates.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1" data-testid="container-batch-candidates">
              {eligibleBatchCandidates.map((candidate) => (
                <button
                  key={candidate.id}
                  type="button"
                  className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] hover:bg-white/10"
                  aria-pressed={Boolean(candidate.selected)}
                  onClick={(event) => {
                    event.stopPropagation();
                    toggleCandidateSelection(candidate.id);
                  }}
                >
                  {candidate.selected ? <CheckSquare className="h-3 w-3 text-[#00c1cd]" /> : <Square className="h-3 w-3" />}
                  <span className="max-w-[110px] truncate">{resolveNodeDisplayName(candidate.type, candidate.data)}</span>
                </button>
              ))}
            </div>
          ) : null}

          {(kind === 'storyboard-group' || kind === 'edit-storyboard-group') && data.storyboardSort === true && children.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1" data-testid="storyboard-sort-strip">
              {children.map((shot, index) => (
                <div key={shot.id} className="inline-flex items-center gap-0.5 rounded border border-white/12 bg-black/30 px-1.5 py-0.5 text-[11px]">
                  <span className="font-mono text-[#00c1cd]">#{index + 1}</span>
                  <span className="max-w-[88px] truncate">{resolveNodeDisplayName(shot.type, shot.data)}</span>
                  <button
                    type="button"
                    aria-label={`镜头 ${index + 1} 前移`}
                    disabled={index === 0}
                    onClick={(event) => { event.stopPropagation(); moveShotOrder(index, -1); }}
                  >
                    <ArrowUp className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    aria-label={`镜头 ${index + 1} 后移`}
                    disabled={index === children.length - 1}
                    onClick={(event) => { event.stopPropagation(); moveShotOrder(index, 1); }}
                  >
                    <ArrowDown className="h-3 w-3" />
                  </button>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </NodeFrame>
  );
});

GroupNode.displayName = 'GroupNode';
