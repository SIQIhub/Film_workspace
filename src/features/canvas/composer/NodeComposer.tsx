import { lazy, Suspense, useMemo, useRef, useState, type ReactNode } from 'react';
import { Position } from '@xyflow/react';
import { ArrowUp, AtSign, Bookmark, FileText, ImagePlus, Maximize2, Music, Plus, Slash, Video, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { MenuItem, MenuSurface, anchorBelow, type MenuAnchor, Tooltip, UiButton, UiModal } from '@/components/ui';
import {
  submitNodeGeneration,
  type GenerationRequestOptions,
  type GenerationSubmitOutcome,
} from '@/features/canvas/application/generation';
import { formatChord } from '@/features/canvas/engine/shortcuts';
import { SafeNodeToolbar } from '@/features/canvas/ui/SafeNodeToolbar';
import { PromptEditor, type PastedImageResolver, type SlashCommand } from './PromptEditor';
import { useNodeReferences, type ComposerReference } from './useNodeReferences';
import type { PromptDraft } from './usePromptDraft';
import { useCanvasStore } from '@/stores/canvasStore';
import { getCanvasHistoryReuseOptions } from '@/features/library/application/projectLibraryActions';
import { openGenerationDraftOptionsEditor } from '@/features/canvas/ui/GenerationDraftOptionsDialog';
import { AssetMedia } from '@/features/assets/ui/AssetMedia';
import { AssetPickerDialog, type AssetPickerSource } from '@/features/assets/ui/AssetPickerDialog';
import { listAssets } from '@/features/assets/application/assetCatalog';
import { useProjectStore } from '@/stores/projectStore';
import { findSiqiStyle } from '../siqi/siqi-tools';
import { chooseImageReference, linkImageNames, moveImageReference } from './imageComposerReferences';
import { IMAGE_CREATIVE_PRESETS } from '../application/imageCreativePresets';
import { CANVAS_NODE_TYPES, isImageEditNode, isAiVideoNode, isJsonCardNode, isTextAnnotationNode } from '@/features/canvas/domain/canvasNodes';
import { OverwriteConfirmationDialog, rememberOverwriteSkip, shouldConfirmOverwrite } from '@/features/canvas/overlays/InlineMediaPostEditBars';
import { chooseVideoReference, moveVideoReference } from './videoComposerReferences';
import { openCanvasAssetEditor } from '@/features/assets/ui/CanvasAssetEditHost';
import { ComposerPromptPicker } from './ComposerPromptPicker';
import { applyComposerPrompt, useSourceCommands, type ComposerPromptOption } from './useSourceCommands';
import { planNodeReferenceRemoval, referenceIdentityKey, type ReferenceIdentity, type ReferencePromptTarget } from '@/features/canvas/application/removeNodeReference';

const SiqiImageComposer = lazy(() => import('./SiqiImageComposer').then(module => ({ default: module.SiqiImageComposer })));
const SiqiVideoComposer = lazy(() => import('./SiqiVideoComposer').then(module => ({ default: module.SiqiVideoComposer })));

interface NodeComposerProps {
  nodeId: string;
  /** Shown while the node is the sole selection. */
  open: boolean;
  draft: PromptDraft;
  /** Explicit persisted text location for a composer editing a storyboard shot. */
  referencePromptTarget?: ReferencePromptTarget;
  placeholder: string;
  promptFocusRequest?: number;
  slashCommands?: readonly SlashCommand[];
  sourceChip?: { label: string; onClear(): void } | null;
  onPasteImage?: (file: File) => Promise<string | null>;
  resolvePastedImage?: PastedImageResolver;
  /** Model, ratio, count… for this node kind. */
  params: ReactNode;
  /** Essential actions stay outside the shrinking model/parameter area. */
  trailingActions?: ReactNode;
  /** Read at submit time, so it always reflects the latest params. */
  requestOptions?: () => GenerationRequestOptions;
  generateLabel?: string;
  /** Disable generation with a reason (no model, missing input…). */
  blockedReason?: string | null;
  /** References the current model can take; others stay connected but aren't offered. */
  acceptsReference?: (reference: ComposerReference) => boolean;
  /** Studio compact header layout (top-left [+] ref slot, top-right custom icon actions + expand, no legacy 预设/功能 row). */
  compactHeaderActions?: ReactNode;
  useCompactHeader?: boolean;
}

/**
 * The floating generator under a selected node — one component for image, video, audio and
 * text. Screen-constant size, docks to the viewport bottom when the node is low, and the top
 * toolbar yields to it. Generation goes through the canvas generation service, the same path
 * the Agent and batch run use.
 */
export function NodeComposer(props: NodeComposerProps) {
  // Hidden composers do not need graph-reference or React Flow subscriptions.
  // Prompt and parameter drafts remain owned by the node, so deselection does not discard them.
  return props.open ? <ActiveNodeComposer {...props} /> : null;
}

function ActiveNodeComposer({
  nodeId,
  open,
  draft,
  referencePromptTarget,
  placeholder,
  promptFocusRequest,
  slashCommands,
  sourceChip,
  onPasteImage,
  resolvePastedImage,
  params,
  trailingActions,
  requestOptions,
  generateLabel,
  blockedReason,
  acceptsReference,
  compactHeaderActions,
  useCompactHeader = false,
}: NodeComposerProps) {
  const { t } = useTranslation();
  const node = useCanvasStore(state => state.nodes.find(node => node.id === nodeId));
  const nodeData = node?.data;
  const restored = nodeData ? getCanvasHistoryReuseOptions(nodeData) : null;
  const upstream = useNodeReferences(nodeId);
  const references = useMemo(() => acceptsReference
    ? { all: upstream.all.filter(acceptsReference), pickable: upstream.pickable.filter(acceptsReference) }
    : upstream, [acceptsReference, upstream]);
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const busyImage = useCanvasStore(state => {
    if (!isImageEditNode(node) && !isAiVideoNode(node)) return false;
    if (node.data.isGenerating) return true;
    const resultIds = new Set(state.edges.filter(edge => edge.source === nodeId && edge.data?.provenance === 'generationResult').map(edge => edge.target));
    return resultIds.size > 0 && state.nodes.some(result => resultIds.has(result.id) && result.data.isGenerating === true);
  });
  const [addingReference, setAddingReference] = useState(false);
  const referenceInput = useRef<HTMLInputElement>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pickerGroup, setPickerGroup] = useState<'preset' | 'image' | 'creative' | 'style' | null>(null);
  const [sourceMenu, setSourceMenu] = useState<{ anchor: MenuAnchor; ref?: ComposerReference } | null>(null);
  const [assetPicker, setAssetPicker] = useState<{ source: AssetPickerSource; ref?: ComposerReference } | null>(null);
  const replacementFile = useRef<ComposerReference | undefined>(undefined);
  const [pickerSearch, setPickerSearch] = useState('');
  const [slashRequest, setSlashRequest] = useState(0);
  const [referenceRequest, setReferenceRequest] = useState(0);
  const [expandRequest, setExpandRequest] = useState(0);
  const [pendingRemoval, setPendingRemoval] = useState<{ reference: ReferenceIdentity; count: number; signature: string; draftKey?: string } | null>(null);
  const [overwriteOpen, setOverwriteOpen] = useState(false);
  const supportsImageFunctions = node?.type === CANVAS_NODE_TYPES.imageEdit;
  const usesMediaLayout = supportsImageFunctions || node?.type === CANVAS_NODE_TYPES.aiVideo;
  const canUploadReference = usesMediaLayout && Boolean(onPasteImage);
  const addReferenceLabel = t('rework.addReference');
  const promptOptions = useSourceCommands(supportsImageFunctions);
  const images = references.all.filter(reference => reference.kind === 'image' && reference.imageUrl);
  const imageData = isImageEditNode(node) ? node.data : undefined;
  const videoData = isAiVideoNode(node) ? node.data : undefined;
  const creative = imageData && IMAGE_CREATIVE_PRESETS.find(item => item.id === imageData.imageCreativePresetId);
  const report = (error: unknown) => setNotice(error instanceof Error ? error.message : String(error));
  const moveReference = (key: string, to: number) => {
    try { moveImageReference(nodeId, key, to, draft); } catch (cause) { report(cause); }
  };
  const applyOption = (option: ComposerPromptOption, replace = false, reference?: ComposerReference) => {
    if (imageData && (option.group === 'creative' || option.group === 'style')) {
      draft.flush();
      useCanvasStore.getState().updateNodeData(nodeId, option.group === 'style'
        ? { imageStyleId: option.id || undefined } : { imageCreativePresetId: option.id || undefined });
      return;
    }
    const text = reference ? `${t('ui.canvas.referencePromptTarget', { token: reference.token })}\n\n${option.prompt}` : option.prompt;
    applyComposerPrompt(draft, text, replace);
    setNotice(t('ui.canvas.promptApplied'));
  };
  const legacyOption = promptOptions.find(option => option.id === `preset:${nodeData?.selectedPromptPresetId}`
    || option.id === `function:${nodeData?.selectedFunctionChip}`);
  const editReference = (reference: ComposerReference) => {
    try { openCanvasAssetEditor(reference.sourceNodeId); }
    catch (error) { setNotice(error instanceof Error ? error.message : String(error)); }
  };
  const commands: SlashCommand[] = [
    { id: 'browse-presets', label: t('ui.canvas.promptPresets'), hint: t('ui.canvas.promptChoicesHint'), icon: <Bookmark />, focusEditor: false, run: () => setPickerGroup('preset') },
    { id: 'reference', label: t('rework.references'), hint: t('ui.canvas.referenceCommandHint'), icon: <AtSign />, focusEditor: false, run: () => setReferenceRequest(value => value + 1) },
    ...(supportsImageFunctions ? [{ id: 'browse-image-tools', label: t('ui.canvas.imageFunctions'), icon: <ImagePlus />, focusEditor: false, run: () => setPickerGroup('image') }] : []),
    ...(imageData ? [
      { id: 'creative', label: '创意预设', focusEditor: false, run: () => setPickerGroup('creative') },
      { id: 'style', label: '图片风格', focusEditor: false, run: () => setPickerGroup('style') },
      { id: 'link-names', label: '一键关联全文中的参考素材', run: () => { const text = draft.read(); const next = linkImageNames(text, references.all); draft.flush(next); setNotice(next === text ? '没有待关联的素材名称' : '已关联全文中的参考素材'); } },
    ] : []),
    ...promptOptions.filter(option => option.group !== 'style' && option.group !== 'creative' && (option.group !== 'image' || images.length > 0)).map(option => ({
      id: option.id, label: option.label, hint: option.hint ?? option.prompt, icon: option.group === 'image' ? <ImagePlus /> : <Bookmark />, focusEditor: option.group !== 'image' || images.length === 1,
      run: () => { if (option.group === 'image' && images.length !== 1) { setPickerSearch(option.label); setPickerGroup('image'); } else applyOption(option, false, option.group === 'image' ? images[0] : undefined); },
    })),
    ...(slashCommands ?? []),
  ];

  const imageHasPrompt = !imageData || Boolean(draft.value.trim() || creative || findSiqiStyle(imageData.imageStyleId)
    || imageData.portraitTexture || references.all.some(ref => ref.kind === 'text' && ref.content?.trim())
    || (legacyOption?.prompt.trim() && (images.length || Object.values(imageData.referenceSlots ?? {}).some(slot => slot.length))));
  const imageBlock = blockedReason || (!imageHasPrompt ? t('node.imageEdit.promptRequired') : undefined);
  const runGenerate = async () => {
    if (submittingRef.current || busyImage || blockedReason) {
      if (blockedReason) setNotice(blockedReason);
      return;
    }
    draft.flush();
    submittingRef.current = true;
    setSubmitting(true);
    setNotice(null);
    let outcome: GenerationSubmitOutcome;
    try {
      const live = useCanvasStore.getState().nodes.find(node => node.id === nodeId);
      const defaults = live ? getCanvasHistoryReuseOptions(live.data) : null;
      outcome = await submitNodeGeneration(nodeId, { ...(defaults ?? {}), ...(requestOptions?.() ?? {}) });
    } catch (cause) {
      report(cause); return;
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
    // Upstream failures surface on the result node; only input problems are explained here.
    if (!outcome.ok && outcome.reason !== 'failed') setNotice(outcome.message);
  };

  const generate = async () => {
    const scriptLike = isJsonCardNode(node) || (isTextAnnotationNode(node) && node.data.annotationKind === 'script');
    const textLike = isTextAnnotationNode(node) && !node.data.characterId && node.data.annotationKind !== 'script';
    if ((scriptLike || textLike || node?.type === CANVAS_NODE_TYPES.aiText) && shouldConfirmOverwrite(nodeId)) {
      setOverwriteOpen(true);
      return;
    }
    await runGenerate();
  };

  const insertReference = (reference: ComposerReference) => {
    const text = draft.read();
    const spacer = text && !/\s$/.test(text) ? ' ' : '';
    draft.flush(`${text}${spacer}${reference.token} `);
  };

  const removeReference = (reference: ReferenceIdentity, confirmedSignature?: string) => {
    if (confirmedSignature !== undefined && pendingRemoval?.draftKey !== draft.key) {
      setPendingRemoval(null); setNotice(t('ui.canvas.referenceRemovalChanged')); return;
    }
    const graph = useCanvasStore.getState();
    const plan = planNodeReferenceRemoval({ nodeId, reference, nodes: graph.nodes, edges: graph.edges, prompt: draft.read(), promptTarget: referencePromptTarget });
    if (!plan) { setPendingRemoval(null); setNotice(t('ui.canvas.referenceRemovalChanged')); return; }
    const signature = JSON.stringify([plan.edgeIds.slice().sort(), plan.removed.map(referenceIdentityKey).sort()]);
    if (confirmedSignature !== undefined && confirmedSignature !== signature) {
      setPendingRemoval(null); setNotice(t('ui.canvas.referenceRemovalChanged')); return;
    }
    if (plan.removed.length > 1 && confirmedSignature === undefined) {
      setPendingRemoval({ reference, count: plan.removed.length, signature, draftKey: draft.key }); return;
    }
    const committed = graph.commitGraphTransaction({ expectedRevision: graph.revision, nodes: plan.nodes, edges: plan.edges, selectedNodeId: graph.selectedNodeId });
    if (committed === null) { setNotice(t('ui.canvas.referenceRemovalChanged')); return; }
    // Adopt the already persisted text without invoking a frame writer that rebuilds its
    // array. Custom drafts can keep the older flush contract as a fallback.
    if (draft.acceptCommitted) draft.acceptCommitted(plan.prompt);
    else draft.flush(plan.prompt);
    setPendingRemoval(null);
    setNotice(t('ui.canvas.referenceRemoved', { count: plan.removed.length }));
  };

  const addImageReference = async (file: File) => {
    if (!onPasteImage || addingReference) return;
    setNotice(null);
    setAddingReference(true);
    try {
      if (!await onPasteImage(file)) setNotice(t('node.upload.uploadFailed'));
    } catch (error) {
      setNotice(error instanceof Error ? error.message : t('node.upload.uploadFailed'));
    } finally {
      setAddingReference(false);
    }
  };

  const promptActions = (
    <div className="node-composer__actions">
      <button type="button" title={t('ui.canvas.promptPresets')} aria-label={t('ui.canvas.promptPresets')} onClick={() => setPickerGroup('preset')}><Bookmark /><span>{t('ui.canvas.promptPresets')}</span></button>
      {supportsImageFunctions && <button type="button" title={t('ui.canvas.imageFunctions')} aria-label={t('ui.canvas.imageFunctions')} onClick={() => setPickerGroup('image')}><ImagePlus /><span>{t('ui.canvas.imageFunctions')}</span></button>}
      <button type="button" className={usesMediaLayout ? undefined : 'ml-auto'} title={t('rework.canvas.composer.functions')} aria-label={t('rework.canvas.composer.functions')} onClick={() => setSlashRequest(value => value + 1)}><Slash /><span>{t('ui.canvas.slashHint')}</span></button>
    </div>
  );

  const dialogs = <>
        {sourceMenu && <MenuSurface anchor={sourceMenu.anchor} label={sourceMenu.ref ? '更换引用素材' : '添加引用素材'} onClose={() => setSourceMenu(null)}>
          <MenuItem label={videoData ? '本地素材' : '本地图片'} onClick={() => { replacementFile.current = sourceMenu.ref; setSourceMenu(null); referenceInput.current?.click(); }} />
          <MenuItem label="从画布选择" onClick={() => { setAssetPicker({ source: 'canvas', ref: sourceMenu.ref }); setSourceMenu(null); }} />
          <MenuItem label="从资产库选择" onClick={() => { setAssetPicker({ source: 'assets', ref: sourceMenu.ref }); setSourceMenu(null); }} />
        </MenuSurface>}
        {assetPicker && <AssetPickerDialog source={assetPicker.source} accept={videoData ? ['image', 'video', 'audio'] : ['image']} remaining={videoData ? { image: 1, video: 1, audio: 1 } : { image: 1 }} onClose={() => setAssetPicker(null)}
          onPick={([asset]) => { if (asset) void (videoData ? chooseVideoReference(nodeId, asset, draft, assetPicker.ref) : chooseImageReference(nodeId, asset, draft, assetPicker.ref)).catch(report); }} />}
        {pickerGroup && <ComposerPromptPicker key={`${draft.key}:${pickerGroup}`} options={promptOptions.filter(option => option.group !== 'creative' && option.group !== 'style')} initialGroup={pickerGroup} initialSearch={pickerSearch} images={images}
          onApply={applyOption} onEditImage={editReference} onClose={() => { setPickerGroup(null); setPickerSearch(''); }} />}
        <OverwriteConfirmationDialog
          open={overwriteOpen}
          title="覆盖现有内容？"
          description="节点已有正文，重新生成将替换当前内容。"
          onCancel={() => setOverwriteOpen(false)}
          onConfirm={(skip) => {
            rememberOverwriteSkip(skip);
            setOverwriteOpen(false);
            void runGenerate();
          }}
        />
        <UiModal isOpen={pendingRemoval !== null} title={t('ui.canvas.removeSharedReferenceTitle')}
          description={t('ui.canvas.removeSharedReferenceHint', { count: pendingRemoval?.count ?? 0 })} onClose={() => setPendingRemoval(null)}
          footer={<><UiButton variant="secondary" onClick={() => setPendingRemoval(null)}>{t('common.cancel')}</UiButton>
            <UiButton variant="destructive" onClick={() => { if (pendingRemoval) removeReference(pendingRemoval.reference, pendingRemoval.signature); }}>{t('ui.canvas.disconnectReferences')}</UiButton></>}>{null}</UiModal>
  </>;
  if (imageData) {
    const replace = async (target: ComposerReference, source: File | string) => {
      if (typeof source !== 'string') return chooseImageReference(nodeId, source, draft, target);
      const projectId = useProjectStore.getState().currentProjectId;
      const asset = (await listAssets({ kind: 'image' })).find(item => item.nodeId === source && item.projectId === projectId);
      if (!asset || asset.kind !== 'image') throw new Error('未找到用于替换的画布原图');
      return chooseImageReference(nodeId, { ...asset, kind: 'image' }, draft, target);
    };
    return <SafeNodeToolbar nodeId={nodeId} position={Position.Bottom} isVisible={open} offset={16} isComposer>
      <Suspense fallback={null}><SiqiImageComposer nodeId={nodeId} data={imageData} draft={draft} references={references.all} placeholder={placeholder}
        params={params} trailingActions={trailingActions} notice={notice} commands={commands} sendLabel={generateLabel ?? t('canvas.generate')}
        blocked={imageBlock} busy={submitting || busyImage} onGenerate={() => void generate()} onReport={report}
        onPick={(element, replacing) => setSourceMenu({ anchor: anchorBelow(element), ref: replacing })}
        onUploadReference={() => { replacementFile.current = undefined; referenceInput.current?.click(); }}
        onRemove={removeReference} onMove={moveReference} onReplace={(target, source) => void replace(target, source).catch(report)}
        onPasteImage={onPasteImage} resolvePastedImage={resolvePastedImage}>
        <input ref={referenceInput} type="file" accept="image/*" hidden onChange={event => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          const previous = replacementFile.current;
          replacementFile.current = undefined;
          if (file && previous) void replace(previous, file).catch(report);
          else if (file) void addImageReference(file);
        }} />
        {dialogs}
      </SiqiImageComposer></Suspense>
    </SafeNodeToolbar>;
  }
  if (videoData) {
    const replaceVideo = async (target: ComposerReference, source: File | string) => {
      if (typeof source !== 'string') return chooseVideoReference(nodeId, source, draft, target);
      const projectId = useProjectStore.getState().currentProjectId;
      const asset = (await listAssets({})).find(item => item.nodeId === source && item.projectId === projectId && item.kind === target.kind);
      if (!asset || (asset.kind !== 'image' && asset.kind !== 'video' && asset.kind !== 'audio')) throw new Error('未找到用于替换的原始素材');
      return chooseVideoReference(nodeId, { ...asset, kind: asset.kind }, draft, target);
    };
    return <SafeNodeToolbar nodeId={nodeId} position={Position.Bottom} isVisible={open} offset={16} isComposer>
      <Suspense fallback={null}><SiqiVideoComposer nodeId={nodeId} data={videoData} draft={draft} references={references.all} placeholder={placeholder}
        params={params} trailingActions={trailingActions} notice={notice} commands={commands} sendLabel={generateLabel ?? t('canvas.generate')}
        blocked={blockedReason} busy={submitting || busyImage} onGenerate={() => void generate()} onReport={report}
        onPick={(element, replacing) => setSourceMenu({ anchor: anchorBelow(element), ref: replacing })}
        onUploadReference={() => { replacementFile.current = undefined; referenceInput.current?.click(); }}
        onRemove={removeReference} onMove={(key, to) => moveVideoReference(nodeId, key, to, draft)} onReplace={(target, source) => void replaceVideo(target, source).catch(report)}
        onPasteImage={async file => (await chooseVideoReference(nodeId, file, draft))?.token ?? null} resolvePastedImage={resolvePastedImage}>
        <input ref={referenceInput} type="file" accept="image/*,video/*,audio/*" hidden onChange={event => {
          const file = event.currentTarget.files?.[0]; event.currentTarget.value = '';
          const previous = replacementFile.current; replacementFile.current = undefined;
          if (file) void chooseVideoReference(nodeId, file, draft, previous).catch(report);
        }} />
        {dialogs}
      </SiqiVideoComposer></Suspense>
    </SafeNodeToolbar>;
  }
  return (
    <SafeNodeToolbar nodeId={nodeId} position={Position.Bottom} isVisible={open} offset={16} isComposer>
      <div
        className={`node-composer${usesMediaLayout ? ' node-composer--media' : ''}${supportsImageFunctions ? ' node-composer--image' : ''}`}
        onKeyDown={(event) => event.stopPropagation()}
        onWheel={(event) => event.stopPropagation()}
      >
        {useCompactHeader ? (
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-1.5" aria-label={t('rework.canvas.composer.references')}>
              <button
                type="button"
                aria-label="添加参考节点"
                title="从画布或资产库添加参考"
                className="grid size-8 shrink-0 place-items-center rounded-lg border border-white/12 bg-white/[0.04] text-white/75 transition-colors hover:border-white/25 hover:bg-white/[0.08] hover:text-white"
                onClick={(event) => setSourceMenu({ anchor: anchorBelow(event.currentTarget) })}
              >
                <Plus className="size-4" />
              </button>
              {references.all.map((reference) => (
                <span key={referenceIdentityKey(reference)} className="node-composer__ref-tile">
                  <Tooltip label={reference.title || reference.label} side="top">
                    <button
                      type="button"
                      className="node-composer__ref"
                      onClick={() => insertReference(reference)}
                      aria-label={t('rework.canvas.composer.insertReference', { label: reference.label })}
                    >
                      {reference.displayUrl ? (
                        <AssetMedia source={reference.displayUrl} kind="image" className="h-full w-full object-cover" draggable={false} />
                      ) : (
                        <span className="node-composer__ref-icon">
                          {reference.kind === 'video' ? <Video /> : reference.kind === 'audio' ? <Music /> : <FileText />}
                        </span>
                      )}
                      <span className="node-composer__ref-label">{reference.label}</span>
                    </button>
                  </Tooltip>
                  <button
                    type="button"
                    className="node-composer__ref-remove"
                    aria-label={t('ui.canvas.removeReference', { label: reference.label })}
                    title={t('ui.canvas.removeReference', { label: reference.label })}
                    onPointerDown={(event) => { event.preventDefault(); event.stopPropagation(); }}
                    onClick={(event) => { event.stopPropagation(); removeReference(reference); }}
                  >
                    <X />
                  </button>
                </span>
              ))}
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {compactHeaderActions}
              <button
                type="button"
                aria-label={t('ui.workbench.expandPrompt')}
                title={t('ui.workbench.expandPrompt')}
                className="canvas-action canvas-action--icon text-white/70 hover:text-white"
                onClick={() => setExpandRequest((v) => v + 1)}
              >
                <Maximize2 className="size-3.5" />
              </button>
            </div>
          </div>
        ) : (
          <>
            {!usesMediaLayout && promptActions}
            {(canUploadReference || references.all.length > 0) && (
              <div className="node-composer__refs" aria-label={t('rework.canvas.composer.references')}>
                {canUploadReference && (
                  <>
                    <input ref={referenceInput} type="file" accept="image/*" hidden onChange={(event) => {
                      const file = event.currentTarget.files?.[0];
                      event.currentTarget.value = '';
                      const replacing = replacementFile.current;
                      replacementFile.current = undefined;
                      if (file && replacing) void chooseImageReference(nodeId, file, draft, replacing).catch(report);
                      else if (file) void addImageReference(file);
                    }} />
                    <button type="button" className="node-composer__add-reference" aria-label={addReferenceLabel} title={addReferenceLabel} disabled={addingReference} onClick={event => { if (imageData) setSourceMenu({ anchor: anchorBelow(event.currentTarget) }); else referenceInput.current?.click(); }}>
                      {addingReference ? <span className="ui-spinner" /> : <Plus />}
                    </button>
                  </>
                )}
                {references.all.map(reference => (
                  <span key={referenceIdentityKey(reference)} className="node-composer__ref-tile">
                    <Tooltip label={reference.title || reference.label} side="top">
                      <button
                        type="button"
                        className="node-composer__ref"
                        onClick={() => insertReference(reference)}
                        aria-label={t('rework.canvas.composer.insertReference', { label: reference.label })}
                      >
                        {reference.displayUrl ? (
                          <AssetMedia source={reference.displayUrl} kind="image" className="h-full w-full object-cover" draggable={false} />
                        ) : (
                          <span className="node-composer__ref-icon">
                            {reference.kind === 'video' ? <Video /> : reference.kind === 'audio' ? <Music /> : <FileText />}
                          </span>
                        )}
                        <span className="node-composer__ref-label">{reference.label}</span>
                      </button>
                    </Tooltip>
                    <button type="button" className="node-composer__ref-remove"
                      aria-label={t('ui.canvas.removeReference', { label: reference.label })}
                      title={t('ui.canvas.removeReference', { label: reference.label })}
                      onPointerDown={event => { event.preventDefault(); event.stopPropagation(); }}
                      onClick={event => { event.stopPropagation(); removeReference(reference); }}><X /></button>
                  </span>
                ))}
              </div>
            )}
          </>
        )}
        {restored && <button type="button" className="ui-chip mb-2 text-[11px]" onClick={() => openGenerationDraftOptionsEditor(nodeId)}>
          {t('rework.generationHistory.restoredOptions')}{restored.tool ? ` · ${restored.tool.id}` : ''}
        </button>}
        {legacyOption && <button type="button" className="ui-chip self-start text-xs" onClick={() => applyOption(legacyOption)}>{legacyOption.label} · {t('ui.canvas.loadLegacyPrompt')}</button>}
        <PromptEditor
          inNodePanel
          draft={draft}
          references={references.all}
          pickable={references.pickable}
          slashCommands={commands}
          slashPickerRequest={slashRequest}
          referencePickerRequest={referenceRequest}
          expandRequest={expandRequest}
          hideInlineExpandButton={useCompactHeader}
          sourceChip={sourceChip}
          placeholder={placeholder}
          focusRequest={promptFocusRequest}
          onSubmit={() => void generate()}
          onPasteImage={onPasteImage}
          resolvePastedImage={resolvePastedImage}
          onUploadReference={canUploadReference ? () => { replacementFile.current = undefined; referenceInput.current?.click(); } : undefined}
        />
        {dialogs}
        {notice ? <p className="node-composer__notice" role="status">{notice}</p> : null}
        <div className="node-composer__bar">
          <div className="node-composer__params">{params}</div>
          {usesMediaLayout && promptActions}
          {trailingActions && <div className="node-composer__trailing-actions">{trailingActions}</div>}
          {useCompactHeader ? (
            <span className="mr-1 shrink-0 text-[11px] whitespace-nowrap text-[#8e8e93]">内容由AI生成，仅供参考</span>
          ) : null}
          <Tooltip label={blockedReason || (busyImage ? '正在生成' : generateLabel ?? t('canvas.generate'))} shortcut={formatChord('mod+enter')} side="top">
            <button
              type="button"
              className="node-composer__send rounded-full!"
              aria-label={generateLabel ?? t('canvas.generate')}
              data-busy={submitting || busyImage || undefined}
              disabled={submitting || busyImage}
              onClick={() => void generate()}
            >
              {submitting || busyImage ? <span className="ui-spinner" /> : <ArrowUp strokeWidth={2.4} />}
            </button>
          </Tooltip>
        </div>
      </div>
    </SafeNodeToolbar>
  );
}
