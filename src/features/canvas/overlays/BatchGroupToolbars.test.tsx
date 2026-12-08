// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, beforeEach } from 'vitest';

import { useCanvasStore } from '@/stores/canvasStore';
import { CANVAS_NODE_TYPES, type GroupNodeData } from '../domain/canvasNodes';
import { AssetBatchGenerationToolbar, resolveBatchOverlayVariant, StoryboardBatchGenerationToolbar } from './BatchGroupToolbars';

describe('BatchGroupToolbars', () => {
  afterEach(() => {
    cleanup();
  });

  beforeEach(() => {
    useCanvasStore.setState({
      nodes: [
        { id: 'asset-group', type: CANVAS_NODE_TYPES.group, position: { x: 0, y: 0 }, data: { label: '资产', containerKind: 'asset-organizer', batchGenerationOverlay: true, batchGenerationOverlayKind: 'asset' }, parentId: undefined },
        { id: 'child-a', type: CANVAS_NODE_TYPES.imageEdit, position: { x: 0, y: 0 }, data: { prompt: '' }, parentId: 'asset-group', selected: true },
        { id: 'child-b', type: CANVAS_NODE_TYPES.imageEdit, position: { x: 0, y: 0 }, data: { prompt: '' }, parentId: 'asset-group' },
        { id: 'story-group', type: CANVAS_NODE_TYPES.group, position: { x: 0, y: 0 }, data: { label: '分镜', containerKind: 'storyboard-group', batchGenerationOverlay: true, batchGenerationOverlayKind: 'storyboard' } },
        { id: 'batch-table', type: CANVAS_NODE_TYPES.batchTable, position: { x: 0, y: 0 }, data: { batchTable: { operation: 'creative', concurrency: 1, rows: [] } }, parentId: 'story-group', selected: true },
      ],
      edges: [],
      revision: 0,
    });
  });

  it('resolves overlay variant from container kind and explicit overlay kind', () => {
    const assetGroup = useCanvasStore.getState().nodes.find((node) => node.id === 'asset-group')!;
    const storyGroup = useCanvasStore.getState().nodes.find((node) => node.id === 'story-group')!;
    expect(resolveBatchOverlayVariant(assetGroup)).toBe('asset');
    expect(resolveBatchOverlayVariant(storyGroup)).toBe('storyboard');
    expect(resolveBatchOverlayVariant({ ...assetGroup, data: { ...assetGroup.data, batchGenerationOverlay: false } })).toBeNull();
  });

  it('renders selected counts for asset batch toolbar', () => {
    const group = useCanvasStore.getState().nodes.find((node) => node.id === 'asset-group')!;
    render(<AssetBatchGenerationToolbar groupId="asset-group" data={group.data as GroupNodeData} />);
    expect(screen.getByText('已选 1/2')).toBeTruthy();
    expect(screen.getByRole('button', { name: '生成' })).toBeTruthy();
  });

  it('renders storyboard batch toolbar shell', () => {
    render(<StoryboardBatchGenerationToolbar groupId="story-group" />);
    expect(screen.getByText('已选 1/1')).toBeTruthy();
    expect(screen.getByRole('button', { name: '生成' })).toBeTruthy();
  });
});