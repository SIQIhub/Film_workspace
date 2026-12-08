import { Tooltip } from "antd";
import { AppModal as Modal } from "../app-modal";
import { useEffect, useMemo, useState } from "react";

import { Image as ImageIcon, Music2, Play, Plus, UserRound } from "lucide-react";

import type { CanvasNode, CanvasEdge } from '../../domain/canvasNodes';
import { AssetMedia } from '@/features/assets/ui/AssetMedia';
import { isCharacterCard, refreshCharacterGraphReference } from '@/features/characters/application/characterGraphReferences';
import { useCharacterLibraryStore } from '@/features/characters/store/characterLibraryStore';
import { STORYBOARD_ASSET_ROLE_LABELS, storyboardAssetKind, storyboardAssetMedia, storyboardAssetTitle, isStoryboardPreviewAsset, type StoryboardAssetBinding } from './storyboard-assets';
import "./storyboard-assets-cell.css";

export { STORYBOARD_ASSET_ROLE_LABELS } from "./storyboard-assets";

export function StoryboardAssetsCell({ bindings, nodes, edges = [], limit = 4, onEdit, disabled = false }: { bindings: StoryboardAssetBinding[]; nodes: CanvasNode[]; edges?: CanvasEdge[]; limit?: number; onEdit?: () => void; disabled?: boolean }) {
    const [previewNode, setPreviewNode] = useState<CanvasNode | null>(null);
    const nodeById = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes]);
    const assets = bindings.map((binding) => ({ binding, node: nodeById.get(binding.nodeId) })).filter((item) => !item.node || isStoryboardPreviewAsset(item.node));
    const visible = assets.slice(0, onEdit ? Math.min(limit, 2) : limit);
    const hiddenCount = Math.max(0, assets.length - visible.length);

    if (!assets.length && !onEdit) return <span className="text-[var(--fs-caption)] text-foreground/35">未关联</span>;
    return (
        <>
            <div className="storyboard-assets-cell canvas-themed-surface flex min-w-0 max-w-full items-center gap-2" aria-label={`已关联 ${assets.length} 个资产`}>
                {visible.map(({ binding, node }) => (
                    <Tooltip key={binding.nodeId} title={`${node ? storyboardAssetTitle(node) : "资产已失效"} · ${STORYBOARD_ASSET_ROLE_LABELS[binding.role]}`}>
                        <button
                            type="button"
                            data-icon-only
                            disabled={!node}
                            className="storyboard-assets-cell-preview relative grid size-8 shrink-0 place-items-center overflow-hidden rounded-md border border-foreground/10 bg-foreground/[0.035] text-foreground/45 outline-none transition enabled:hover:border-foreground/30 enabled:hover:text-foreground/70 focus-visible:ring-2 focus-visible:ring-[var(--color-primary)] disabled:cursor-not-allowed"
                            aria-label={`预览${node ? storyboardAssetTitle(node) : "失效资产"}`}
                            onMouseDown={(event) => event.stopPropagation()}
                            onPointerDown={(event) => event.stopPropagation()}
                            onClick={(event) => {
                                event.stopPropagation();
                                if (node) setPreviewNode(node);
                            }}
                        >
                            {node ? <AssetThumbnail node={node} nodes={nodes} edges={edges} /> : <ImageIcon className="size-4" />}
                            <span className="absolute bottom-0.5 right-0.5 rounded bg-black/65 px-1 text-[var(--fs-label)] leading-3 text-white">{STORYBOARD_ASSET_ROLE_LABELS[binding.role].slice(0, 1)}</span>
                        </button>
                    </Tooltip>
                ))}
                {hiddenCount ? <span className="shrink-0 text-[var(--fs-caption)] font-medium text-foreground/45">+{hiddenCount}</span> : null}
                {onEdit ? (
                    <button
                        type="button"
                        aria-label={assets.length ? "管理关联资产" : "选择关联资产"}
                        disabled={disabled}
                        data-icon-only={assets.length ? true : undefined}
                        className={`inline-flex h-8 shrink-0 items-center justify-center gap-1 rounded-md border border-dashed border-foreground/20 text-xs text-foreground/60 outline-none transition hover:border-foreground/40 hover:text-foreground focus-visible:ring-2 focus-visible:ring-[var(--color-primary)] disabled:opacity-40 ${assets.length ? "w-8 p-0" : "px-2"}`}
                        onMouseDown={(event) => event.stopPropagation()}
                        onPointerDown={(event) => event.stopPropagation()}
                        onClick={(event) => {
                            event.stopPropagation();
                            onEdit();
                        }}
                    >
                        <Plus className="size-3.5" />
                        {assets.length ? null : "选择资产"}
                    </button>
                ) : null}
            </div>
            <AssetPreviewModal node={previewNode} nodes={nodes} edges={edges} onClose={() => setPreviewNode(null)} />
        </>
    );
}

export function AssetThumbnail({ node, nodes = [node], edges = [] }: { node: CanvasNode; nodes?: CanvasNode[]; edges?: CanvasEdge[] }) {
    const media = useStoryboardAssetPreview(node, nodes, edges, true);
    const kind = storyboardAssetKind(node);
    return <span className="storyboard-asset-thumbnail">
        {kind === 'audio' ? <Music2 className="size-4" />
            : media.source ? <AssetMedia source={media.source} kind="image" alt="" draggable={false} className="size-full object-cover" />
            : kind === 'character' ? <UserRound className="size-4" />
            : kind === 'video' ? <Play className="size-4" /> : <ImageIcon className="size-4" />}
        {kind === 'video' && <span className="absolute inset-0 grid place-items-center bg-black/15"><Play className="size-3.5 fill-white text-white" /></span>}
    </span>;
}

export function AssetPreviewModal({ node, nodes = [], edges = [], onClose }: { node: CanvasNode | null; nodes?: CanvasNode[]; edges?: CanvasEdge[]; onClose(): void }) {
    const media = useStoryboardAssetPreview(node, nodes, edges);
    return <Modal className="storyboard-assets-panel canvas-themed-surface" title={node ? storyboardAssetTitle(node) : '资产预览'} open={Boolean(node)} onCancel={onClose} footer={null} width={880} centered destroyOnHidden>
        {node && <div className="storyboard-asset-preview grid min-h-56 place-items-center overflow-hidden rounded-lg p-3" data-canvas-no-zoom onPointerDown={event => event.stopPropagation()} onWheel={event => event.stopPropagation()}>
            {media.source ? <AssetMedia source={media.source} kind={media.kind} controls={media.kind !== 'image'} alt={storyboardAssetTitle(node)} className={media.kind === 'audio' ? 'w-full max-w-xl' : 'max-h-[68vh] max-w-full object-contain'} />
                : <span role={media.error ? 'alert' : 'status'} className="text-sm text-text-muted">{media.error || (media.loading ? '加载中' : '当前资产没有可预览的媒体内容')}</span>}
        </div>}
    </Modal>;
}

function useStoryboardAssetPreview(node: CanvasNode | null, nodes: CanvasNode[], edges: CanvasEdge[], thumbnail = false) {
    const characters = useCharacterLibraryStore(state => state.characters);
    const characterKey = node && isCharacterCard(node) ? JSON.stringify([node.data, characters.find(character => character.id === node.data.characterId)]) : '';
    const [characterMedia, setCharacterMedia] = useState({ key: '', source: '', error: '' });
    useEffect(() => {
        let active = true;
        if (node && isCharacterCard(node)) void refreshCharacterGraphReference(node.data, []).then(resolved => {
            const image = resolved.images[0];
            if (active) setCharacterMedia({ key: characterKey, source: image ? thumbnail ? image.previewUrl || image.source : image.source : '', error: '' });
        }, error => { if (active) setCharacterMedia({ key: characterKey, source: '', error: error instanceof Error ? error.message : '角色素材无法读取' }); });
        return () => { active = false; };
    }, [characterKey, thumbnail]);
    if (characterKey) return { source: characterMedia.key === characterKey ? characterMedia.source : '', error: characterMedia.key === characterKey ? characterMedia.error : '', loading: characterMedia.key !== characterKey, kind: 'image' as const };
    const media = node ? storyboardAssetMedia(node, nodes, edges) : null;
    // A video without a real poster keeps its play icon; its original is used only by preview.
    const source = thumbnail && media?.kind === 'video' && media.preview === media.source ? '' : thumbnail ? media?.preview : media?.source;
    return { source: source || '', error: '', loading: false, kind: media?.kind || 'image' as const };
}
