import { create } from 'zustand';
import type { HandleType } from '@xyflow/react';

import type { ConnectionRejectReason } from '@/features/canvas/application/canvasConnectionRules';
import type { CanvasNodeType } from '@/features/canvas/domain/canvasNodes';
import { IDLE_CANVAS_ZOOM_RENDERING, type CanvasZoomRendering } from '@/features/canvas/engine/canvasZoomRendering';
import type { AlignmentGuides } from '@/features/canvas/engine/alignment';
import type { MenuAnchor } from '@/components/ui/Menu';
import type { BatchScroll } from '../siqi/batch/canvas-batch-references';

export type CanvasTool = 'select' | 'hand';

export interface FlowPoint {
  x: number;
  y: number;
}

export interface PendingConnection {
  nodeId: string;
  /** Expanded source node IDs for group / temporary multi-selection batch connections. */
  sourceNodeIds?: string[];
  handleType: HandleType;
  handleId?: string;
}

/** Add-node menu, opened by double-click, `+`, Tab, or by dropping a connection on empty canvas. */
export interface AddMenuState {
  anchor?: MenuAnchor;
  clientX: number;
  clientY: number;
  flowPosition: FlowPoint;
  allowedTypes?: CanvasNodeType[];
  /** Set when the menu was opened by releasing a connection drag on empty canvas. */
  connection?: PendingConnection & { preview: { path: string; origin: FlowPoint; zoom: number } };
}

export interface ContextMenuState {
  anchor?: MenuAnchor;
  clientX: number;
  clientY: number;
  flowPosition: FlowPoint;
  nodeId: string | null;
  selectedText?: string;
}

export type CanvasSheet = 'shortcuts' | 'palette' | null;

/** Canvas asset panel: browse (locate/rename) or pick an image as input for `targetNodeId`. */
export interface AssetPanelState {
  mode: 'browse' | 'select';
  /** Client rect the panel attaches to (rail button or menu point). */
  anchor: { x: number; y: number; width: number; height: number };
  targetNodeId?: string;
}

interface CanvasUiState {
  tool: CanvasTool;
  /** Space held: temporary hand tool. */
  spacePan: boolean;
  minimapOpen: boolean;
  edgesHidden: boolean;
  snapToGrid: boolean;
  addMenu: AddMenuState | null;
  contextMenu: ContextMenuState | null;
  sheet: CanvasSheet;
  assetPanel: AssetPanelState | null;
  connecting: PendingConnection | null;
  /** Card under the pointer during a connection drag that would refuse it, and why. */
  connectionReject: { nodeId: string; reason: ConnectionRejectReason } | null;
  /** Keep the paste location fixed while the newly selected node's composer opens. */
  preservePasteViewportFor: string | null;
  storyboardTextEdit: { nodeId: string; scriptId: string; ready?: boolean } | null;
  zoomRendering: CanvasZoomRendering;
  /** Table scrolling affects edge visibility, never persisted graph bindings. */
  batchScrolls: Record<string, BatchScroll>;

  setTool: (tool: CanvasTool) => void;
  setSpacePan: (active: boolean) => void;
  toggleMinimap: () => void;
  toggleEdgesHidden: () => void;
  toggleSnapToGrid: () => void;
  openAddMenu: (state: AddMenuState) => void;
  openContextMenu: (state: ContextMenuState) => void;
  setSheet: (sheet: CanvasSheet) => void;
  setAssetPanel: (panel: AssetPanelState | null) => void;
  setConnecting: (connection: PendingConnection | null) => void;
  setConnectionReject: (reject: CanvasUiState['connectionReject']) => void;
  setZoomRendering: (rendering: CanvasZoomRendering) => void;
  setBatchScroll: (nodeId: string, scroll: BatchScroll) => void;
  clearBatchScroll: (nodeId: string) => void;
  /** Close every transient menu; panels and sheets stay. */
  closeMenus: () => void;
  reset: () => void;
}

const INITIAL = {
  tool: 'select' as CanvasTool,
  spacePan: false,
  minimapOpen: false,
  edgesHidden: false,
  snapToGrid: false,
  addMenu: null,
  contextMenu: null,
  sheet: null as CanvasSheet,
  assetPanel: null as AssetPanelState | null,
  connecting: null,
  connectionReject: null as CanvasUiState['connectionReject'],
  preservePasteViewportFor: null as string | null,
  storyboardTextEdit: null,
  zoomRendering: IDLE_CANVAS_ZOOM_RENDERING,
  batchScrolls: {} as Record<string, BatchScroll>,
};

interface CanvasAlignmentState {
  alignmentGuides: AlignmentGuides | null;
  setAlignmentGuides: (guides: AlignmentGuides | null) => void;
}

/** Drag-frame guides must not notify every card's connection/menu/LOD subscription. */
export const useCanvasAlignmentStore = create<CanvasAlignmentState>((set) => ({
  alignmentGuides: null,
  setAlignmentGuides: (alignmentGuides) => set((state) => (
    state.alignmentGuides === alignmentGuides
    || (state.alignmentGuides !== null && alignmentGuides !== null
      && state.alignmentGuides.x.length === alignmentGuides.x.length
      && state.alignmentGuides.y.length === alignmentGuides.y.length
      && state.alignmentGuides.x.every((value, index) => value === alignmentGuides.x[index])
      && state.alignmentGuides.y.every((value, index) => value === alignmentGuides.y[index]))
      ? state : { alignmentGuides }
  )),
}));

export const useCanvasUiStore = create<CanvasUiState>((set) => ({
  ...INITIAL,
  setTool: (tool) => set({ tool }),
  setSpacePan: (spacePan) => set((state) => (state.spacePan === spacePan ? state : { spacePan })),
  setBatchScroll: (nodeId, scroll) => set((state) => (
    state.batchScrolls[nodeId]?.top === scroll.top && state.batchScrolls[nodeId]?.left === scroll.left
      ? state : { batchScrolls: { ...state.batchScrolls, [nodeId]: scroll } }
  )),
  clearBatchScroll: (nodeId) => set((state) => {
    if (!(nodeId in state.batchScrolls)) return state;
    const batchScrolls = { ...state.batchScrolls };
    delete batchScrolls[nodeId];
    return { batchScrolls };
  }),
  setZoomRendering: (zoomRendering) => set((state) => (
    state.zoomRendering.keepAllNodesRendered === zoomRendering.keepAllNodesRendered
    && state.zoomRendering.simplifyNodes === zoomRendering.simplifyNodes
    && state.zoomRendering.thumbnailZoom === zoomRendering.thumbnailZoom
      ? state
      : { zoomRendering }
  )),
  toggleMinimap: () => set((state) => ({ minimapOpen: !state.minimapOpen })),
  toggleEdgesHidden: () => set((state) => ({ edgesHidden: !state.edgesHidden })),
  toggleSnapToGrid: () => set((state) => ({ snapToGrid: !state.snapToGrid })),
  openAddMenu: (addMenu) => set({ addMenu, contextMenu: null }),
  openContextMenu: (contextMenu) => set({ contextMenu, addMenu: null }),
  setSheet: (sheet) => set({ sheet, addMenu: null, contextMenu: null }),
  setAssetPanel: (assetPanel) => set({ assetPanel, addMenu: null, contextMenu: null }),
  setConnecting: (connecting) => set(connecting ? { connecting } : { connecting: null, connectionReject: null }),
  setConnectionReject: (connectionReject) => set((state) => (
    state.connectionReject?.nodeId === connectionReject?.nodeId
    && state.connectionReject?.reason.type === connectionReject?.reason.type
      ? state
      : { connectionReject }
  )),
  closeMenus: () => set((state) => (
    state.addMenu || state.contextMenu ? { addMenu: null, contextMenu: null } : state
  )),
  reset: () => {
    useCanvasAlignmentStore.getState().setAlignmentGuides(null);
    set(INITIAL);
  },
}));
