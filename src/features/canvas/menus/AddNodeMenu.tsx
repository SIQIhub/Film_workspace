import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Clapperboard, FileText, FolderOpen, Globe2, MessageSquarePlus, Search, Sparkles, Upload, Users } from 'lucide-react';
import { requestPoseLibraryPicker } from '@/features/poseLibrary/application/canvasEntry';

import { MenuItem, MenuLabel, MenuSeparator, MenuSurface } from '@/components/ui';
import { canvasCommandRegistry } from '@/features/canvas/application/canvasCommandService';
import { canvasEventBus } from '@/features/canvas/application/canvasServices';
import { showErrorDialog } from '@/features/canvas/application/errorDialog';
import { addNodesToFilmPreview, confirmAssetOrganize, runCreateStoryboardGroup } from '@/features/canvas/application/canvasProductionWorkflows';
import { resolveContainerKind } from '@/features/canvas/domain/containerGroupInspector';
import { CanvasConnectionPreviewStroke } from '@/features/canvas/edges/CanvasConnectionPreview';
import type { MaterialImportApi } from '@/features/canvas/io/useMaterialImport';
import { MEDIA_FILE_ACCEPT, pickFiles } from '@/features/canvas/io/pickFiles';
import { CANVAS_COMMAND_VERSION } from '@/features/canvas/domain/canvasCommands';
import { CANVAS_NODE_TYPES, MOTION_GRAPHIC_NODE_SIZE } from '@/features/canvas/domain/canvasNodes';
import { getNodeDefinition } from '@/features/canvas/domain/nodeRegistry';
import { createCanvasNode } from '@/features/canvas/engine/nodeCreation';
import { useCanvasUiStore, type AddMenuState } from '@/features/canvas/state/canvasUiStore';
import { useCanvasStore } from '@/stores/canvasStore';
import { ADD_NODE_CATALOG, type AddNodeEntry } from './addNodeCatalog';
import { usePluginRegistryRevision } from '../plugins/registry';

interface AddNodeMenuProps {
  menu: AddMenuState;
  materialImport: MaterialImportApi;
  scheduleCanvasPersist: (delayMs?: number) => void;
  /** Pick an existing canvas image as the input of `targetNodeId`. */
  onPickCanvasAsset: (targetNodeId: string, anchor: { x: number; y: number }) => void;
}

export function AddNodeMenu({ menu, materialImport, scheduleCanvasPersist, onPickCanvasAsset }: AddNodeMenuProps) {
  const pluginRevision = usePluginRegistryRevision();
  const { t } = useTranslation();
  const closeMenus = useCanvasUiStore((state) => state.closeMenus);
  const [query, setQuery] = useState('');
  const connection = menu.connection;

  const entries = useMemo(() => {
    const allowed = menu.allowedTypes ? new Set(menu.allowedTypes) : null;
    const needle = query.trim().toLowerCase();
    return ADD_NODE_CATALOG.filter((entry) => {
      if (!getNodeDefinition(entry.type).visibleInMenu) return false;
      if (allowed && !allowed.has(entry.type)) return false;
      if (!needle) return true;
      return `${t(entry.labelKey)} ${t(entry.hintKey)}`.toLowerCase().includes(needle);
    });
  }, [menu.allowedTypes, query, t, pluginRevision]);

  const targetNode = connection?.handleType === 'target'
    ? useCanvasStore.getState().nodes.find((node) => node.id === connection.nodeId)
    : undefined;
  const sourceNode = connection?.handleType === 'source'
    ? useCanvasStore.getState().nodes.find((node) => node.id === connection.nodeId)
    : undefined;
  const sourceContainerKind = sourceNode ? resolveContainerKind(sourceNode) : 'group';
  const isStoryboardScriptSource = Boolean(
    connection?.handleType === 'source'
    && sourceNode?.type === CANVAS_NODE_TYPES.batchTable
    && (sourceNode.data.batchTable as { contentKind?: unknown } | undefined)?.contentKind === 'storyboard',
  );
  const canPickCanvasAsset = targetNode?.type === CANVAS_NODE_TYPES.imageEdit;
  // Uploads are material sources; they fit any menu that is not "wire into a source handle".
  const canUpload = !connection || connection.handleType === 'target';
  const reportWorkflowError = (error: unknown) => showErrorDialog(
    error instanceof Error ? error.message : String(error), t('common.error'),
  );

  const pick = (entry: AddNodeEntry) => {
    const configuration = entry.type === CANVAS_NODE_TYPES.tagGroup
      ? { ...entry.configuration, displayName: t('node.menu.tagGroup') }
      : entry.configuration;
    const nodeId = createCanvasNode({
      type: entry.type,
      position: menu.flowPosition,
      configuration,
      connection,
    });
    if (nodeId) scheduleCanvasPersist(0);
    closeMenus();
  };

  const upload = async () => {
    // Capture what we need: the menu unmounts while the system dialog is open.
    const { flowPosition } = menu;
    closeMenus();
    const files = await pickFiles({ accept: MEDIA_FILE_ACCEPT });
    let offset = 0;
    for (const file of files) {
      const created = await materialImport.createFromFile(file, {
        x: flowPosition.x + offset,
        y: flowPosition.y + offset,
      });
      offset += 36;
      if (created && connection?.handleType === 'target') {
        await canvasCommandRegistry.execute({
          type: 'edge.connect',
          version: CANVAS_COMMAND_VERSION,
          input: { sourceNodeId: created.nodeId, targetNodeId: connection.nodeId, targetHandle: connection.handleId },
        }, 'ui');
        scheduleCanvasPersist(0);
      }
    }
  };

  const generate = entries.filter((entry) => entry.group === 'generate');
  const content = entries.filter((entry) => entry.group === 'content');

  return (
    <>
      {connection ? (
        <svg className="canvas-connection-preview" aria-hidden="true">
          <g transform={`translate(${connection.preview.origin.x} ${connection.preview.origin.y}) scale(${connection.preview.zoom})`}>
            <CanvasConnectionPreviewStroke path={connection.preview.path} />
          </g>
        </svg>
      ) : null}
      <MenuSurface
        anchor={menu.anchor ?? { x: menu.clientX, y: menu.clientY }}
        onClose={closeMenus}
        width={272}
        label={connection ? t('rework.canvas.addMenu.fromConnection') : t('rework.canvas.add')}
      >
        <label className="ui-menu__search">
          <Search className="h-4 w-4" />
          <input
            autoFocus
            value={query}
            placeholder={t('rework.canvas.addMenu.search')}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && entries[0]) {
                event.preventDefault();
                pick(entries[0]);
              }
            }}
          />
        </label>
        {isStoryboardScriptSource && sourceNode ? (
          <>
            <MenuItem
              icon={<MessageSquarePlus />}
              label="添加到创作助手"
              onClick={() => {
                closeMenus();
                canvasEventBus.publish('agent/attach-nodes', { nodeIds: [sourceNode.id] });
              }}
            />
            <MenuSeparator />
            <MenuLabel>分镜工作流下一步</MenuLabel>
            <MenuItem
              icon={<Sparkles />}
              label="资产整理"
              hint="拆解角色、场景与道具设定到资产组"
              onClick={() => {
                closeMenus();
                void confirmAssetOrganize(sourceNode.id)?.then(() => scheduleCanvasPersist(0)).catch(reportWorkflowError);
              }}
            />
          </>
        ) : (
        <>
        {connection ? (
          <>
            <MenuItem
              icon={<MessageSquarePlus />}
              label="添加到创作助手"
              onClick={() => {
                closeMenus();
                const ids = connection.sourceNodeIds?.length ? connection.sourceNodeIds : [connection.nodeId];
                canvasEventBus.publish('agent/attach-nodes', { nodeIds: ids });
              }}
            />
            <MenuSeparator />
            <MenuLabel>{t('rework.canvas.addMenu.fromConnection')}</MenuLabel>
          </>
        ) : null}
        {connection && sourceContainerKind === 'asset-organizer' ? (
          <>
            <MenuLabel>引用该节点生成</MenuLabel>
            <MenuItem
              icon={<Sparkles />}
              label="生成分镜提示词"
              onClick={() => {
                closeMenus();
                if (sourceNode) {
                  void runCreateStoryboardGroup(sourceNode.id).then(() => scheduleCanvasPersist(0)).catch(reportWorkflowError);
                }
              }}
            />
            <MenuSeparator />
          </>
        ) : null}
        {connection && (sourceContainerKind === 'storyboard-group' || sourceContainerKind === 'edit-storyboard-group') ? (
          <>
            <MenuLabel>引用该节点生成</MenuLabel>
            <MenuItem
              icon={<Clapperboard />}
              label="添加到成片预览"
              onClick={() => {
                closeMenus();
                if (sourceNode) {
                  void addNodesToFilmPreview([sourceNode.id]).then(() => scheduleCanvasPersist(0)).catch(reportWorkflowError);
                }
              }}
            />
            <MenuSeparator />
          </>
        ) : null}
        {!query || '分镜脚本'.includes(query.trim()) ? (
          <MenuItem
            icon={<FileText />}
            label="分镜脚本"
            hint="剧本/角色/一句话拆解多列分镜脚本"
            onClick={() => {
              const nodeId = createCanvasNode({
                type: CANVAS_NODE_TYPES.batchTable,
                position: menu.flowPosition,
                configuration: { displayName: '分镜脚本' },
                connection,
              });
              if (nodeId) {
                useCanvasStore.getState().updateNodeData(nodeId, {
                  displayName: '分镜脚本',
                  batchTable: {
                    operation: 'creative',
                    concurrency: 5,
                    contentKind: 'storyboard',
                    storyboardTitle: '分镜脚本',
                    rows: [],
                    storyboardRows: [],
                  },
                });
                useCanvasStore.setState((state) => ({
                  nodes: state.nodes.map((n) => (
                    n.id === nodeId ? { ...n, width: 240, height: 240, style: { ...(n.style ?? {}), width: 240, height: 240 } } : n
                  )),
                }));
                scheduleCanvasPersist(0);
              }
              closeMenus();
            }}
          />
        ) : null}
        {(() => {
          const q = query.trim().toLowerCase();
          const matchMg = !q || '动画动效'.includes(q);
          const matchFp = !q || '成片预览'.includes(q);
          const matchLink = !q || '网页链接'.includes(q);
          const matchScript = !q || '分镜脚本'.includes(q);
          return (
            <>
              {generate.length > 0 || matchMg || matchFp ? (
                <>
                  {connection ? null : <MenuLabel>{t('rework.canvas.addMenu.generate')}</MenuLabel>}
                  {generate.map((entry) => <CatalogItem key={entry.type} entry={entry} onPick={pick} />)}
                  {matchMg ? (
                    <MenuItem
                      icon={<Sparkles />}
                      label="动画动效"
                      hint="图表动效 / 有声 Vibe 知识动画"
                      onClick={() => {
                        const nodeId = createCanvasNode({
                          type: CANVAS_NODE_TYPES.aiVideo,
                          position: menu.flowPosition,
                          configuration: { displayName: '动画动效' },
                          dimensions: MOTION_GRAPHIC_NODE_SIZE,
                          connection,
                          ...(!connection ? { freePlacement: { viewport: null } } : {}),
                        });
                        if (nodeId) {
                          useCanvasStore.getState().updateNodeData(nodeId, { motionGraphicMode: true });
                          scheduleCanvasPersist(0);
                        }
                        closeMenus();
                      }}
                    />
                  ) : null}
                  {matchFp ? (
                    <MenuItem
                      icon={<Clapperboard />}
                      label="成片预览"
                      hint="连接分镜/视频素材实时粗剪与合成"
                      onClick={() => {
                        closeMenus();
                        void canvasCommandRegistry.execute({
                          type: 'filmPreview.create',
                          version: CANVAS_COMMAND_VERSION,
                          input: {
                            displayName: '成片预览',
                            ...(connection?.handleType === 'source'
                              ? { nodeIds: connection.sourceNodeIds?.length ? connection.sourceNodeIds : [connection.nodeId] }
                              : {}),
                          },
                        }, 'ui').then((res) => {
                          if (res.ok && res.output.references.nodeId && !connection) {
                            useCanvasStore.setState((state) => ({
                              nodes: state.nodes.map((n) => (
                                n.id === res.output.references.nodeId ? { ...n, position: { ...menu.flowPosition } } : n
                              )),
                            }));
                          }
                          scheduleCanvasPersist(0);
                        });
                      }}
                    />
                  ) : null}
                </>
              ) : null}
              {content.length > 0 || matchLink ? (
                <>
                  <MenuLabel>{t('rework.canvas.addMenu.content')}</MenuLabel>
                  {content.map((entry) => <CatalogItem key={entry.type} entry={entry} onPick={pick} />)}
                  {matchLink ? (
                    <MenuItem
                      icon={<Globe2 />}
                      label="网页链接"
                      hint="添加网页、文档或在线表格链接"
                      onClick={() => {
                        const nodeId = createCanvasNode({
                          type: CANVAS_NODE_TYPES.textAnnotation,
                          position: menu.flowPosition,
                          configuration: { displayName: '网页链接', content: '' },
                          connection,
                          ...(!connection ? { freePlacement: { viewport: null } } : {}),
                        });
                        if (nodeId) {
                          useCanvasStore.getState().updateNodeData(nodeId, {
                            annotationKind: 'link',
                            linkUrl: '',
                            linkTitle: '',
                            linkDescription: '',
                          });
                          useCanvasStore.setState((state) => ({
                            nodes: state.nodes.map((n) => (
                              n.id === nodeId ? { ...n, width: 420, height: 216, style: { ...(n.style ?? {}), width: 420, height: 216 } } : n
                            )),
                          }));
                          scheduleCanvasPersist(0);
                        }
                        closeMenus();
                      }}
                    />
                  ) : null}
                </>
              ) : null}
              {entries.length === 0 && q && !matchMg && !matchFp && !matchLink && !matchScript ? (
                <div className="ui-menu__empty">{t('rework.noMatches')}</div>
              ) : null}
            </>
          );
        })()}
        {!connection && (!query || '姿势库'.includes(query.trim())) && <MenuItem icon={<Users />} label="姿势库" onClick={() => { closeMenus(); requestPoseLibraryPicker({ position: menu.flowPosition }); }} />}
        {(canUpload || canPickCanvasAsset) && !query ? (
          <>
            <MenuSeparator />
            <MenuLabel>{t('rework.canvas.addMenu.resources')}</MenuLabel>
            {canUpload ? (
              <MenuItem
                icon={<Upload />}
                label={t('rework.canvas.addMenu.upload')}
                hint={t('rework.canvas.addMenu.uploadHint')}
                onClick={() => void upload()}
              />
            ) : null}
            {canPickCanvasAsset && targetNode ? (
              <MenuItem
                icon={<FolderOpen />}
                label={t('rework.canvas.addMenu.canvasAsset')}
                hint={t('rework.canvas.addMenu.canvasAssetHint')}
                onClick={() => {
                  closeMenus();
                  onPickCanvasAsset(targetNode.id, { x: menu.clientX, y: menu.clientY });
                }}
              />
            ) : null}
          </>
        ) : null}
        </>
        )}
      </MenuSurface>
    </>
  );
}

function CatalogItem({ entry, onPick }: { entry: AddNodeEntry; onPick: (entry: AddNodeEntry) => void }) {
  const { t } = useTranslation();
  const Icon = entry.icon;
  return <MenuItem icon={<Icon />} label={t(entry.labelKey)} hint={t(entry.hintKey)} onClick={() => onPick(entry)} />;
}

