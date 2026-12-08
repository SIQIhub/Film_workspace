import { useEffect, useMemo, useRef, useState } from 'react';

import { canvasCommandRegistry } from '@/features/canvas/application/canvasCommandService';
import { canvasEventBus } from '@/features/canvas/application/canvasServices';
import { AssetPickerDialog } from '@/features/assets/ui/AssetPickerDialog';
import { CANVAS_COMMAND_VERSION } from '@/features/canvas/domain/canvasCommands';
import { inspectCharacterGroup } from '@/features/canvas/domain/containerGroupInspector';
import {
  classifyNodeForPickSession,
  isCanvasTransferPickActive,
  useCanvasPickSessionStore,
} from '@/features/canvas/state/canvasPickSessionStore';
import { useCanvasStore } from '@/stores/canvasStore';
import { useProjectStore } from '@/stores/projectStore';

export function CanvasSelectionPromptBar() {
  const session = useCanvasPickSessionStore((state) => state.session);
  const replaceMenu = useCanvasPickSessionStore((state) => state.replaceMenu);
  const toastMessage = useCanvasPickSessionStore((state) => state.toastMessage);
  const openReplaceMenu = useCanvasPickSessionStore((state) => state.openReplaceMenu);
  const closeReplaceMenu = useCanvasPickSessionStore((state) => state.closeReplaceMenu);
  const startMaterialReplace = useCanvasPickSessionStore((state) => state.startMaterialReplace);
  const exitSession = useCanvasPickSessionStore((state) => state.exitSession);
  const showToast = useCanvasPickSessionStore((state) => state.showToast);
  const projectId = useProjectStore((state) => state.currentProjectId);
  const allNodes = useCanvasStore((state) => state.nodes);
  const ownerExists = session ? allNodes.some((n) => n.id === session.ownerRootNodeId) : true;
  const pickTransferActive = isCanvasTransferPickActive(session);
  const candidateCount = useMemo(() => {
    if (!pickTransferActive || !session) return 0;
    let count = 0;
    for (const node of allNodes) {
      if (classifyNodeForPickSession(allNodes, session, node.id)?.state === 'candidate') {
        count += 1;
      }
    }
    return count;
  }, [allNodes, pickTransferActive, session]);
  const [pointer, setPointer] = useState<{ x: number; y: number } | null>(null);
  const [ownerOrigin, setOwnerOrigin] = useState<{ x: number; y: number } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const prevProjectIdRef = useRef(projectId);

  useEffect(() => {
    if (!pickTransferActive) {
      setPointer(null);
      setOwnerOrigin(null);
      return;
    }
    const updateOrigin = () => {
      const ownerEl = document.querySelector<HTMLElement>('.node-frame[data-flow-owner]');
      if (!ownerEl) {
        setOwnerOrigin(null);
        return;
      }
      const rect = ownerEl.getBoundingClientRect();
      setOwnerOrigin({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 });
    };
    updateOrigin();
    const onMove = (event: PointerEvent) => {
      updateOrigin();
      setPointer({ x: event.clientX, y: event.clientY });
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    return () => window.removeEventListener('pointermove', onMove);
  }, [pickTransferActive, session?.requestId]);

  useEffect(() => {
    if (prevProjectIdRef.current !== projectId) {
      prevProjectIdRef.current = projectId;
      exitSession(true);
      closeReplaceMenu();
    }
  }, [closeReplaceMenu, exitSession, projectId]);

  useEffect(() => {
    if (session && !session.exiting && !ownerExists) {
      exitSession(true);
    }
  }, [exitSession, ownerExists, session]);

  useEffect(() => canvasEventBus.subscribe('canvas/replace-material', ({ nodeId, anchor, kind }) => {
    openReplaceMenu({ targetNodeId: nodeId, anchor: anchor ?? null, kind });
  }), [openReplaceMenu]);

  useEffect(() => {
    if (!replaceMenu) return;
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && menuRef.current?.contains(event.target)) return;
      closeReplaceMenu();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closeReplaceMenu();
      }
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [closeReplaceMenu, replaceMenu]);

  useEffect(() => {
    if (!session || session.exiting) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        exitSession();
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [exitSession, session]);

  const promptMessage = session
    ? session.mode === 'voice-association'
      ? `从画布选择要关联的形象${candidateCount > 0 ? `（可选 ${candidateCount} 项）` : '（暂无可选角色）'}`
      : session.source === 'library'
        ? '从资产库选择要替换的素材'
        : candidateCount > 0
          ? `从画布选择要替换的素材（可选 ${candidateCount} 项）· Esc 退出`
          : '从画布选择要替换的素材（暂无同类就绪素材，可切换「从资产库选择」）'
    : '';

  const librarySession = session?.mode === 'material-replace' && session.source === 'library' && !session.exiting
    ? session
    : null;

  const transferPath = useMemo(() => {
    if (!pickTransferActive || !ownerOrigin || !pointer) return null;
    const dx = Math.max(48, Math.abs(pointer.x - ownerOrigin.x) * 0.45);
    return `M ${ownerOrigin.x} ${ownerOrigin.y} C ${ownerOrigin.x + dx} ${ownerOrigin.y}, ${pointer.x - dx} ${pointer.y}, ${pointer.x} ${pointer.y}`;
  }, [ownerOrigin, pickTransferActive, pointer]);

  return (
    <>
      {transferPath && pointer ? (
        <svg
          aria-hidden="true"
          data-testid="canvas-transfer-connection-line"
          className="pointer-events-none fixed inset-0 z-[55] h-full w-full overflow-visible"
        >
          <path
            d={transferPath}
            fill="none"
            stroke="#b8fbff"
            strokeWidth={1.75}
            strokeDasharray="6 4"
            opacity={0.9}
          />
          <circle cx={pointer.x} cy={pointer.y} r={4} fill="#62d9df" stroke="#ffffff" strokeWidth={1.5} />
        </svg>
      ) : null}

      {toastMessage ? (
        <div
          role="status"
          aria-live="polite"
          data-testid="canvas-pick-rejection-toast"
          className="pointer-events-none absolute top-[min(126px,22%)] left-1/2 z-[60] -translate-x-1/2 rounded-[15px] bg-white px-4 py-2 text-xs font-normal text-black shadow-xl"
        >
          {toastMessage}
        </div>
      ) : null}

      {replaceMenu ? (
        <div
          ref={menuRef}
          role="menu"
          aria-label="替换素材来源"
          data-testid="material-replace-source-menu"
          style={
            replaceMenu.anchor
              ? { left: replaceMenu.anchor.x, top: replaceMenu.anchor.y, transform: 'translateX(-50%)' }
              : { left: '50%', top: 72, transform: 'translateX(-50%)' }
          }
          className="nodrag nopan fixed z-[70] flex w-[166px] flex-col gap-1 rounded-xl bg-[#262626] p-2 shadow-[inset_0_0_0_0.5px_rgba(255,255,255,0.06),0_18px_36px_rgba(0,0,0,0.45)] backdrop-blur-2xl"
        >
          <button
            type="button"
            role="menuitem"
            data-testid="material-replace-from-canvas"
            className="flex h-[34px] w-full items-center rounded-lg px-2 text-left text-xs text-[#e0e0e0] hover:bg-white/[0.08] active:bg-white/[0.12]"
            onClick={(event) => {
              event.stopPropagation();
              startMaterialReplace({
                targetNodeId: replaceMenu.targetNodeId,
                ownerRootNodeId: replaceMenu.ownerRootNodeId,
                kind: replaceMenu.kind,
                source: 'canvas',
              });
            }}
          >
            <span className="truncate">从画布选择</span>
          </button>
          <button
            type="button"
            role="menuitem"
            data-testid="material-replace-from-library"
            className="flex h-[34px] w-full items-center rounded-lg px-2 text-left text-xs text-[#e0e0e0] hover:bg-white/[0.08] active:bg-white/[0.12]"
            onClick={(event) => {
              event.stopPropagation();
              startMaterialReplace({
                targetNodeId: replaceMenu.targetNodeId,
                ownerRootNodeId: replaceMenu.ownerRootNodeId,
                kind: replaceMenu.kind,
                source: 'library',
              });
            }}
          >
            <span className="truncate">从资产库选择</span>
          </button>
        </div>
      ) : null}

      {session ? (
        <div
          role="region"
          aria-label={session.mode === 'voice-association' ? '关联形象' : '替换素材'}
          data-canvas-selection-prompt-bar=""
          data-exiting={session.exiting ? 'true' : undefined}
          data-testid="canvas-replace-pick-banner"
          className="canvas-selection-prompt-bar nodrag nopan"
          onClick={(event) => event.stopPropagation()}
          onPointerDown={(event) => event.stopPropagation()}
        >
          <span aria-live="polite" className="canvas-selection-prompt-bar__message">
            {promptMessage}
          </span>
          <span aria-hidden="true" className="canvas-selection-prompt-bar__divider" />
          <span className="canvas-selection-prompt-bar__actions">
            {session.mode === 'material-replace' && session.source === 'canvas' ? (
              <button
                type="button"
                data-testid="canvas-replace-switch-library"
                className="canvas-selection-prompt-bar__action"
                onClick={() => startMaterialReplace({
                  targetNodeId: session.targetNodeId,
                  ownerRootNodeId: session.ownerRootNodeId,
                  kind: session.kind,
                  source: 'library',
                })}
              >
                从资产库选择
              </button>
            ) : null}
            <button
              type="button"
              data-testid="canvas-replace-pick-exit"
              className="canvas-selection-prompt-bar__action"
              onClick={() => exitSession()}
            >
              退出
            </button>
            {session.mode === 'voice-association' ? (
              <button
                type="button"
                data-testid="canvas-voice-pick-save"
                className="canvas-selection-prompt-bar__action"
                onClick={() => exitSession()}
              >
                保存
              </button>
            ) : null}
          </span>
        </div>
      ) : null}

      {librarySession ? (
        <AssetPickerDialog
          source="assets"
          accept={
            librarySession.kind === 'audio'
              ? ['audio']
              : librarySession.kind === 'video'
                ? ['video']
                : ['image']
          }
          remaining={
            librarySession.kind === 'audio'
              ? { audio: 1 }
              : librarySession.kind === 'video'
                ? { video: 1 }
                : { image: 1 }
          }
          onClose={() => exitSession()}
          onPick={async ([asset]) => {
            if (!asset) {
              exitSession();
              return;
            }
            if (librarySession.kind === 'character-group') {
              const inspection = inspectCharacterGroup(useCanvasStore.getState().nodes, librarySession.targetNodeId);
              const imgSlotId = inspection.image?.nodeId;
              if (!imgSlotId) {
                showToast('当前角色卡缺少可替换的形象槽');
                exitSession();
                return;
              }
              const res = await canvasCommandRegistry.execute({
                type: 'node.replaceMaterial',
                version: CANVAS_COMMAND_VERSION,
                input: {
                  nodeId: imgSlotId,
                  source: 'library',
                  assetUrl: asset.source,
                  assetKind: 'image',
                  assetName: asset.name,
                },
              }, 'ui');
              if (!res.ok) {
                showToast(res.error.message || '替换失败，请重试');
              }
              exitSession();
              return;
            }

            const res = await canvasCommandRegistry.execute({
              type: 'node.replaceMaterial',
              version: CANVAS_COMMAND_VERSION,
              input: {
                nodeId: librarySession.targetNodeId,
                source: 'library',
                assetUrl: asset.source,
                assetKind: asset.kind === 'video' ? 'video' : asset.kind === 'audio' ? 'audio' : 'image',
                assetName: asset.name,
              },
            }, 'ui');
            if (!res.ok) {
              showToast(res.error.message || '替换失败，请重试');
            }
            exitSession();
          }}
        />
      ) : null}
    </>
  );
}
