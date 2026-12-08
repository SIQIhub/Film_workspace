import { useSettingsStore } from '@/stores/settingsStore';
import { CharacterLibraryPicker } from '@/features/characters/ui/CharacterDetailsDialog';
import { insertCharacterCards, prepareCharacterPackSelection, type CharacterPackSelection } from '@/features/characters/application/characterCanvasActions';
import { showErrorDialog } from '@/features/canvas/application/errorDialog';
import { getNodeDefinition } from '@/features/canvas/domain/nodeRegistry';
import { usePluginRegistryRevision } from '../plugins/registry';
import { PoseLibraryPicker } from '@/features/poseLibrary/ui/PoseLibraryPicker';
import { insertPoseImages } from '@/features/poseLibrary/application/poseCanvas';
import { requestPoseLibraryManagement } from '@/features/poseLibrary/application/settingsEntry';
import { POSE_LIBRARY_PICKER_EVENT, requestPoseLibraryPicker, type PoseLibraryPickerRequest } from '@/features/poseLibrary/application/canvasEntry';
import { openSettingsDialog } from '@/features/settings/settingsEvents';
import { arrangeToolbarItems } from '@/features/settings/workspacePreferences';
import { ToolbarPreferencesDialog } from '@/features/settings/ToolbarPreferencesDialog';
import { lazy, memo, Suspense, useEffect, useState, type ComponentType } from 'react';
import { useReactFlow } from '@xyflow/react';
import { useTranslation } from 'react-i18next';
import {
  AudioLines,
  Boxes,
  Clapperboard,
  FolderOpen,
  FileClock,
  Globe,
  Hand,
  ImagePlus,
  Keyboard,
  Loader2,
  ListPlus,
  MousePointer2,
  MoreHorizontal,
  Scissors,
  Sparkles,
  SlidersHorizontal,
  Palette,
  Plus,
  ScrollText,
  Film,
  Type,
  Users,
  Video,
} from 'lucide-react';

import { MenuItem, MenuSurface, Tooltip, UiModal, anchorToElement, type MenuAnchor } from '@/components/ui';
import {
  buildPromptImportNodeDrafts,
  getPromptImportNodeBounds,
  type PromptImportMappedRow,
} from '@/features/canvas/application/promptImport';
import type { CanvasNodeCreateConfiguration } from '@/features/canvas/domain/canvasCommands';
import { CANVAS_NODE_TYPES, type CanvasNodeType } from '@/features/canvas/domain/canvasNodes';
import { shortcutLabel } from '@/features/canvas/engine/shortcuts';
import { useCanvasUiStore } from '@/features/canvas/state/canvasUiStore';
import { CanvasDiagnosticDrawer } from '@/features/canvas/ui/CanvasDiagnosticDrawer';
import { QaReportPanel } from '@/features/qa/ui/QaReportPanel';
import { subscribeOpenQaReportPanel } from '@/features/qa/qaEvents';
import { listQaReports } from '@/features/qa/application/qaReportRepository';
import { runCanvasQaInspect } from '@/features/qa/application/runCanvasQaInspect';
import { ClipWorkspacePanel } from '@/features/clip/ui/ClipWorkspacePanel';
import { subscribeOpenClipWorkspacePanel } from '@/features/clip/clipEvents';
import { canvasEventBus } from '@/features/canvas/application/canvasServices';
import { openClipEditorForFilmNode } from '@/features/canvas/application/canvasProductionWorkflows';
import type { QaReport } from '@/features/qa/domain/types';
import { PromptImportDialog } from '@/features/canvas/ui/PromptImportDialog';
import { useCanvasStore } from '@/stores/canvasStore';
import type { CanvasLibraryTab } from '@/features/canvas/ui/CanvasLibraryDialog';

// Library editors are only needed after a deliberate rail click, not while loading a large canvas.
const CanvasLibraryDialog = lazy(() => import('@/features/canvas/ui/CanvasLibraryDialog').then(module => ({ default: module.CanvasLibraryDialog })));

interface QuickAddItem {
  type: CanvasNodeType;
  labelKey: string;
  icon: ComponentType<{ className?: string }>;
  configuration?: CanvasNodeCreateConfiguration;
}

const QUICK_ADD: QuickAddItem[] = [
  { type: CANVAS_NODE_TYPES.batchTable, labelKey: '批量创作', icon: ListPlus },
  { type: CANVAS_NODE_TYPES.mediaConversion, labelKey: '媒体转换', icon: ImagePlus },
  { type: CANVAS_NODE_TYPES.artCritique, labelKey: 'AI 审美批改', icon: Sparkles },
  { type: CANVAS_NODE_TYPES.textAnnotation, labelKey: 'rework.canvas.rail.text', icon: Type },
  { type: CANVAS_NODE_TYPES.imageEdit, labelKey: 'rework.canvas.rail.image', icon: ImagePlus },
  { type: CANVAS_NODE_TYPES.aiVideo, labelKey: 'rework.canvas.rail.video', icon: Video },
  { type: CANVAS_NODE_TYPES.aiAudio, labelKey: 'rework.canvas.rail.audio', icon: AudioLines },
  {
    type: CANVAS_NODE_TYPES.blueprint,
    labelKey: 'rework.canvas.rail.stage',
    icon: Clapperboard,
    configuration: { openDirectorStudio: true, directorStudioMode: 'flat' },
  },
];

interface CanvasToolRailProps {
  onOpenAddMenu: () => void;
  onQuickAdd: (type: CanvasNodeType, configuration?: CanvasNodeCreateConfiguration) => void;
  onOpenAssets: (anchor: DOMRect) => void;
}

/** Left rail: tools first, then the five most-used node types, then panels. Bottom stays free for composers. */
export const CanvasToolRail = memo(function CanvasToolRail({ onOpenAddMenu, onQuickAdd, onOpenAssets }: CanvasToolRailProps) {
  usePluginRegistryRevision();
  const { t } = useTranslation();
  const reactFlow = useReactFlow();
  const tool = useCanvasUiStore((state) => state.tool);
  const setTool = useCanvasUiStore((state) => state.setTool);
  const setSheet = useCanvasUiStore((state) => state.setSheet);
  const addNodesBatch = useCanvasStore((state) => state.addNodesBatch);
  const config = useSettingsStore((state) => state.workspacePreferences.canvasRail);
  const [menu, setMenu] = useState<{ kind: 'create' | 'more'; anchor: MenuAnchor } | null>(null);
  const [customizing, setCustomizing] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const [libraryTab, setLibraryTab] = useState<CanvasLibraryTab | null>(null);
  const [poseOpen, setPoseOpen] = useState(false);
  const [posePosition, setPosePosition] = useState<{ x: number; y: number }>();
  const [charactersOpen, setCharactersOpen] = useState(false);
  const [characterPack, setCharacterPack] = useState<CharacterPackSelection>({});
  const [qaOpen, setQaOpen] = useState(false);
  const [qaReport, setQaReport] = useState<QaReport | null>(null);
  const [qaScopeNodeIds, setQaScopeNodeIds] = useState<string[] | undefined>(undefined);
  const [clipOpen, setClipOpen] = useState(false);
  const openCharacters = async () => { try { setCharacterPack(await prepareCharacterPackSelection()); setCharactersOpen(true); } catch (error) { await showErrorDialog(error instanceof Error ? error.message : String(error), '人物库'); } };
  const nodes = useCanvasStore((state) => (diagnosticsOpen ? state.nodes : EMPTY_NODES));
  useEffect(() => {
    const open = (event: Event) => { setPosePosition((event as CustomEvent<PoseLibraryPickerRequest>).detail?.position); setPoseOpen(true); };
    window.addEventListener(POSE_LIBRARY_PICKER_EVENT, open);
    return () => window.removeEventListener(POSE_LIBRARY_PICKER_EVENT, open);
  }, []);

  const runQaAndOpen = async (nodeIds?: string[]) => {
    try {
      setClipOpen(false);
      setDiagnosticsOpen(false);
      setQaScopeNodeIds(nodeIds);
      const report = await runCanvasQaInspect(nodeIds);
      setQaReport(report);
      setQaOpen(true);
    } catch (error) {
      void showErrorDialog(error instanceof Error ? error.message : String(error), '质检');
    }
  };
  void runQaAndOpen;

  useEffect(() => subscribeOpenQaReportPanel((detail) => {
    setClipOpen(false);
    setDiagnosticsOpen(false);
    setQaScopeNodeIds(detail.nodeIds);
    if (detail.report) {
      setQaReport(detail.report);
      setQaOpen(true);
      return;
    }
    if (detail.inspect === false) {
      setQaReport(listQaReports()[0] ?? null);
      setQaOpen(true);
      return;
    }
    void runQaAndOpen(detail.nodeIds);
  }), []);

  useEffect(() => subscribeOpenClipWorkspacePanel((detail) => {
    if (detail.preferStudioView) return;
    setQaOpen(false);
    setDiagnosticsOpen(false);
    setClipOpen(true);
  }), []);

  useEffect(() => canvasEventBus.subscribe('canvas/open-clip-editor', ({ nodeId }) => {
    setQaOpen(false);
    setDiagnosticsOpen(false);
    void openClipEditorForFilmNode(nodeId);
    setClipOpen(true);
  }), []);

  const handleImport = (rows: PromptImportMappedRow[], options: { fitView: boolean }) => {
    const container = document.querySelector<HTMLElement>('.canvas-root');
    const rect = container?.getBoundingClientRect();
    const origin = rect
      ? reactFlow.screenToFlowPosition({ x: rect.left + Math.min(120, rect.width * 0.1), y: rect.top + Math.min(96, rect.height * 0.1) })
      : { x: 120, y: 80 };
    const drafts = buildPromptImportNodeDrafts(rows, origin, (index) => t('promptImport.defaultNodeName', { index }));
    addNodesBatch(drafts.map((draft) => ({
      type: CANVAS_NODE_TYPES.imageEdit,
      position: draft.position,
      dimensions: draft.dimensions,
      data: draft.data,
    })));
    const bounds = getPromptImportNodeBounds(drafts);
    if (options.fitView && bounds) void reactFlow.fitBounds(bounds, { padding: 0.12, duration: 300 });
  };

  const entries = [
    { id: 'create', label: '创作节点', icon: Sparkles, run: (rect: DOMRect) => setMenu({ kind: 'create', anchor: { x: rect.right + 8, y: rect.top } }) },
    { id: 'stage', label: t('rework.canvas.rail.stage'), icon: Clapperboard, run: () => onQuickAdd(CANVAS_NODE_TYPES.blueprint, { openDirectorStudio: true, directorStudioMode: 'flat' }) },
    { id: 'assets', label: t('rework.canvas.rail.assets'), icon: FolderOpen, run: (rect: DOMRect) => onOpenAssets(rect) },
    { id: 'history', label: t('rework.generationHistory.title'), icon: FileClock, run: () => setLibraryTab('history') },
    { id: 'toolbox', label: t('rework.toolbox.title'), icon: Boxes, run: () => setLibraryTab('toolbox') },
    { id: 'materials', label: t('rework.materialLibrary.title'), icon: Palette, run: () => setLibraryTab('materials') },
    { id: 'characters', label: t('characters.title'), icon: Users, run: () => { void openCharacters(); } },
    { id: 'poses', label: '姿势库', icon: Users, run: () => requestPoseLibraryPicker() },
    { id: 'import', label: t('canvasToolbar.bulkPromptImportTitle'), icon: ListPlus, run: () => setImportOpen(true) },
    { id: 'diagnostics', label: t('canvasToolbar.logsTitle'), icon: ScrollText, run: () => { setQaOpen(false); setClipOpen(false); setDiagnosticsOpen(true); } },
    { id: 'shortcuts', label: t('rework.canvas.shortcuts'), icon: Keyboard, run: () => setSheet('shortcuts') },
  ];
  const arranged = arrangeToolbarItems(entries, config);
  return (
    <>
      <div
        data-canvas-overlay=""
        data-testid="canvas-top-left-clip-entry"
        className="absolute left-3 top-10 z-[10115] inline-flex h-8 items-center gap-0.5 rounded-xl border border-[var(--line-strong)] bg-surface/90 p-0.5 font-sans text-xs shadow-[var(--shadow-pop)] backdrop-blur-xl"
      >
        <button
          type="button"
          onClick={() => setClipOpen(false)}
          className={`inline-flex h-7 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition ${
            !clipOpen
              ? 'bg-[var(--press)] text-text-dark'
              : 'text-text-muted hover:bg-[var(--hover)] hover:text-text-dark'
          }`}
        >
          <Globe className="h-3.5 w-3.5" aria-hidden="true" />
          <span>浏览器</span>
        </button>
        <button
          type="button"
          data-action-ui-id="canvas.top-left-clip-entry"
          aria-pressed={clipOpen}
          onClick={() => {
            setMenu(null);
            setQaOpen(false);
            setDiagnosticsOpen(false);
            setClipOpen((open) => !open);
          }}
          className={`inline-flex h-7 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition ${
            clipOpen
              ? 'bg-[var(--press)] text-text-dark shadow-xs'
              : 'text-text-muted hover:bg-[var(--hover)] hover:text-text-dark'
          }`}
        >
          <Scissors className="h-3.5 w-3.5" aria-hidden="true" />
          <span>剪辑</span>
        </button>
      </div>

      <nav className="canvas-chrome canvas-rail" data-canvas-overlay="" aria-label={t('rework.canvas.rail.label')}>
        <Tooltip label={t('rework.canvas.add')} shortcut={shortcutLabel('node.add')}>
          <button type="button" className="canvas-tool canvas-tool--primary" aria-label={t('rework.canvas.add')} onClick={(event) => { const ui = useCanvasUiStore.getState(); if (ui.addMenu?.anchor?.trigger === event.currentTarget) { ui.closeMenus(); return; } setMenu(null); onOpenAddMenu(); const opened = useCanvasUiStore.getState().addMenu; if (opened) ui.openAddMenu({ ...opened, anchor: anchorToElement(event.currentTarget, { x: opened.clientX, y: opened.clientY }) }); }}><Plus /></button>
        </Tooltip>
        <span className="canvas-rail__rule" />
        <Tooltip label={t('rework.canvas.select')} shortcut={shortcutLabel('tool.select')}>
          <button type="button" className="canvas-tool" aria-label={t('rework.canvas.select')} aria-pressed={tool === 'select'} onClick={() => { setMenu(null); setTool('select'); }}><MousePointer2 /></button>
        </Tooltip>
        <Tooltip label={t('rework.canvas.hand')} shortcut={shortcutLabel('tool.hand')}>
          <button type="button" className="canvas-tool" aria-label={t('rework.canvas.hand')} aria-pressed={tool === 'hand'} onClick={() => { setMenu(null); setTool('hand'); }}><Hand /></button>
        </Tooltip>
        <span className="canvas-rail__rule" />
        {arranged.visible.map((item) => <Tooltip key={item.id} label={item.label}>
          <button type="button" className="canvas-tool" aria-label={item.label} aria-haspopup={item.id === 'create' ? 'menu' : undefined}
            onClick={(event) => {
              if (item.id === 'create') {
                const rect = event.currentTarget.getBoundingClientRect();
                setMenu(menu?.kind === 'create' ? null : { kind: 'create', anchor: anchorToElement(event.currentTarget, { x: rect.right + 8, y: rect.top }) });
              } else { setMenu(null); item.run(event.currentTarget.getBoundingClientRect()); }
            }}><item.icon /></button>
        </Tooltip>)}
        <span className="canvas-rail__rule" />
        <Tooltip label="剪辑">
          <button
            type="button"
            className="canvas-tool"
            aria-label="剪辑"
            aria-pressed={clipOpen}
            onClick={() => { setMenu(null); setQaOpen(false); setDiagnosticsOpen(false); setClipOpen((open) => !open); }}
          >
            <Film />
          </button>
        </Tooltip>
        <span className="canvas-rail__rule" />
        <Tooltip label="更多工具与侧栏设置"><button type="button" className="canvas-tool" aria-label="更多工具与侧栏设置" aria-expanded={menu?.kind === 'more'}
          onClick={(event) => { const rect = event.currentTarget.getBoundingClientRect(); setMenu(menu?.kind === 'more' ? null : { kind: 'more', anchor: anchorToElement(event.currentTarget, { x: rect.right + 8, y: rect.top }) }); }}><MoreHorizontal /></button></Tooltip>
      </nav>
      {menu && <MenuSurface anchor={menu.anchor} onClose={() => setMenu(null)} label={menu.kind === 'create' ? '创作节点' : '更多画布工具'}>
        {menu.kind === 'create' ? QUICK_ADD.filter((item) => item.type !== CANVAS_NODE_TYPES.blueprint && getNodeDefinition(item.type).visibleInMenu).map((item) => <MenuItem key={item.type} icon={<item.icon />} label={t(item.labelKey)} onClick={() => { setMenu(null); onQuickAdd(item.type, item.configuration); }} />)
          : <>{arranged.more.map((item) => <MenuItem key={item.id} icon={<item.icon />} label={item.label} onClick={(event) => { setMenu(null); item.run(event.currentTarget.getBoundingClientRect()); }} />)}
            <div className="ui-menu__separator" /><MenuItem icon={<SlidersHorizontal />} label="自定义侧栏…" onClick={() => { setMenu(null); setCustomizing(true); }} /></>}
      </MenuSurface>}
      {customizing && <ToolbarPreferencesDialog target="canvasRail" items={entries.map(({ id, label }) => ({ id, label }))} onClose={() => setCustomizing(false)} />}
      <CanvasDiagnosticDrawer isOpen={diagnosticsOpen} nodes={nodes} onClose={() => setDiagnosticsOpen(false)} />
      <QaReportPanel isOpen={qaOpen} initialReport={qaReport} scopeNodeIds={qaScopeNodeIds} onClose={() => setQaOpen(false)} />
      {clipOpen ? <ClipWorkspacePanel variant="drawer" onClose={() => setClipOpen(false)} /> : null}
      <PromptImportDialog isOpen={importOpen} onClose={() => setImportOpen(false)} onImport={handleImport} />
      {charactersOpen && <CharacterLibraryPicker open {...characterPack} onClose={() => setCharactersOpen(false)} onInsert={async (ids) => { await insertCharacterCards(ids); }} />}
      {poseOpen && <PoseLibraryPicker open onClose={() => setPoseOpen(false)}
        onManage={() => { setPoseOpen(false); requestPoseLibraryManagement(); openSettingsDialog({ category: 'promptManagement' }); }}
        onInsert={async images => {
          const bounds = document.querySelector('.canvas-root')?.getBoundingClientRect();
          const ids = insertPoseImages(images, posePosition ?? reactFlow.screenToFlowPosition({ x: bounds ? bounds.left + bounds.width / 2 : 400, y: bounds ? bounds.top + bounds.height / 2 : 300 }));
          if (ids.length) { setPoseOpen(false); void reactFlow.fitView({ nodes: ids.map(id => ({ id })), padding: 0.2, maxZoom: 1 }); }
          return ids;
        }} />}
      {libraryTab && <Suspense fallback={<UiModal isOpen title={t('rework.libraryHub.title')} onClose={() => setLibraryTab(null)}><p role="status" className="flex items-center gap-2 text-xs text-text-muted"><Loader2 className="h-4 w-4 animate-spin" />{t('common.loading')}</p></UiModal>}>
        <CanvasLibraryDialog initialTab={libraryTab} onClose={() => setLibraryTab(null)} />
      </Suspense>}
    </>
  );
});

const EMPTY_NODES: never[] = [];
