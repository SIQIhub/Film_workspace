import { describe, expect, it } from 'vitest';

import { CANVAS_NODE_TYPES, type CanvasNode } from '@/features/canvas/domain/canvasNodes';
import { classifyNodeForPickSession, type CanvasPickSession } from '@/features/canvas/state/canvasPickSessionStore';
import { splitMentionText } from '@/features/canvas/siqi/canvas-mention-editable';
import { syncFilmPreviewSegments } from '@/features/canvas/overlays/InlineMediaPostEditBars';
import { sanitizeWebLinkUrl } from '@/features/canvas/application/canvasProductionWorkflows';
import { MOTION_STYLES } from '@/features/canvas/nodes/MotionGraphicNodeView';
import type { CanvasResourceReference } from '@/features/canvas/siqi/canvas-resource-references';

function mkNode(
  id: string,
  type: CanvasNode['type'],
  data: Record<string, unknown>,
  position = { x: 0, y: 0 },
  parentId?: string,
): CanvasNode {
  return {
    id,
    type,
    position,
    ...(parentId ? { parentId } : {}),
    data: data as CanvasNode['data'],
  } as CanvasNode;
}

describe('Deep Audit Fixes Regression Verification', () => {
  it('#2 character-group pick session accepts another character group, standalone image, or standalone audio', () => {
    const nodes: CanvasNode[] = [
      mkNode('cg-owner', CANVAS_NODE_TYPES.group, { containerKind: 'character-group', displayName: '主角A' }),
      mkNode('cg-owner-img', CANVAS_NODE_TYPES.imageEdit, { containerSlot: 'image', imageUrl: '/a.png' }, { x: 0, y: 0 }, 'cg-owner'),
      mkNode('cg-other', CANVAS_NODE_TYPES.group, { containerKind: 'character-group', displayName: '主角B' }),
      mkNode('cg-other-img', CANVAS_NODE_TYPES.imageEdit, { containerSlot: 'image', imageUrl: '/b.png' }, { x: 0, y: 0 }, 'cg-other'),
      mkNode('free-img', CANVAS_NODE_TYPES.upload, { displayName: '新形象', imageUrl: '/img.png' }),
      mkNode('free-audio', CANVAS_NODE_TYPES.audio, { displayName: '新音色', audioUrl: '/voice.wav' }),
      mkNode('free-vid', CANVAS_NODE_TYPES.video, { displayName: '视频', videoUrl: '/v.mp4' }),
    ];
    const session: CanvasPickSession = {
      requestId: 1,
      mode: 'material-replace',
      source: 'canvas',
      targetNodeId: 'cg-owner',
      ownerRootNodeId: 'cg-owner',
      kind: 'character-group',
      exiting: false,
    };
    expect(classifyNodeForPickSession(nodes, session, 'cg-owner')?.state).toBe('owner');
    expect(classifyNodeForPickSession(nodes, session, 'cg-other')?.state).toBe('candidate');
    expect(classifyNodeForPickSession(nodes, session, 'free-img')?.state).toBe('candidate');
    expect(classifyNodeForPickSession(nodes, session, 'free-audio')?.state).toBe('candidate');
    expect(classifyNodeForPickSession(nodes, session, 'free-vid')?.state).toBe('blocked');
  });

  it('#4 exposes all 15 official JianyingPro MG styles', () => {
    expect(MOTION_STYLES).toHaveLength(15);
    const labels = MOTION_STYLES.map((s) => s.label);
    expect(labels).toContain('扁平矢量');
    expect(labels).toContain('液态流动');
    expect(labels).toContain('综艺花字');
    expect(labels).toContain('像素风');
    expect(labels).toContain('赛博 HUD / FUI');
  });

  it('#6 syncFilmPreviewSegments preserves edits on connected clips, removes disconnected clips, and appends newly wired clips in order', () => {
    const n1 = mkNode('v1', CANVAS_NODE_TYPES.video, { displayName: '分镜1', durationSeconds: 5 });
    const n2 = mkNode('v2', CANVAS_NODE_TYPES.video, { displayName: '分镜2', durationSeconds: 4 });
    const n3 = mkNode('v3', CANVAS_NODE_TYPES.video, { displayName: '分镜3', durationSeconds: 6 });

    const initial = syncFilmPreviewSegments([n1, n2], undefined);
    expect(initial.map((s) => s.nodeId)).toEqual(['v1', 'v2']);

    // Simulate user trimming v1 and disconnecting v2 while connecting v3
    const edited = [
      { ...initial[0], outSeconds: 3 },
      initial[1],
    ];
    const synced = syncFilmPreviewSegments([n1, n3], edited);
    expect(synced.map((s) => s.nodeId)).toEqual(['v1', 'v3']);
    expect(synced[0].outSeconds).toBe(3);
    expect(synced[1].durationSeconds).toBe(6);
  });

  it('#10 sanitizeWebLinkUrl auto-fixes comma/fullwidth-dot host typos', () => {
    expect(sanitizeWebLinkUrl('https://www,baidu.com')).toBe('https://www.baidu.com');
    expect(sanitizeWebLinkUrl('www。baidu。com/s?wd=a,b')).toBe('https://www.baidu.com/s?wd=a,b');
  });

  it('#11 splitMentionText resolves both canonical @[node:ID] and legacy {{role:...}} / {{visual_style:...}} into atomic mention chips', () => {
    const items: CanvasResourceReference[] = [
      { id: 'n-style', nodeId: 'n-style', kind: 'text', label: '画风 · 电影级写实光影', title: '画风 · 电影级写实光影', active: true },
      { id: 'n-role', nodeId: 'n-role', kind: 'image', label: '林夏 · 形象', title: '林夏 · 形象', active: true },
    ];
    const canonical = splitMentionText('@[node:n-style] @[node:n-role] 在雨夜奔跑', items);
    expect(canonical.filter((t) => t.type === 'mention').map((t) => t.reference.nodeId)).toEqual(['n-style', 'n-role']);

    const legacy = splitMentionText('{{visual_style:电影级写实光影}} {role:林夏}}镜头推进', items);
    expect(legacy.filter((t) => t.type === 'mention').map((t) => t.reference.nodeId)).toEqual(['n-style', 'n-role']);
  });
});
