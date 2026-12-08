import { useCharacterComposerMentions } from '@/features/characters/application/useCharacterComposerMentions';
import { useEffect, useMemo, useRef, useState, type ClipboardEvent, type ReactNode } from 'react';
import { ArrowUp, Video, Maximize2, PenLine, X } from 'lucide-react';
import { MenuItem, MenuSurface, anchorBelow, type MenuAnchor } from '@/components/ui';
import { AppModal } from '../siqi/app-modal';
import { useCanvasStore } from '@/stores/canvasStore';
import { useMaterialLibraryStore } from '@/features/library/materials/materialStore';
import { listAssets } from '@/features/assets/application/assetCatalog';
import type { MediaAssetRecord } from '@/features/assets/ui/AssetPickerDialog';
import type { AiVideoNodeData } from '../domain/canvasNodes';
import { CanvasPresetPicker } from '../siqi/video/canvas-preset-picker';
import { CanvasChooseEffectPicker } from '../siqi/video/canvas-choose-effect-picker';
import { CanvasChooseMotionPicker } from '../siqi/video/canvas-choose-motion-picker';
import { CanvasVideoPromptTools } from '../siqi/video/canvas-video-prompt-tools';
import { findVideoTool } from '../siqi/video/video-tools';
import { useVideoModelCatalog, resolveVideoModelConfig, resolveVideoCatalogInputSchema } from '../application/videoModelCatalog';

import { CanvasPromptFontSizeControl } from '../siqi/canvas-prompt-font-size-control';
import { PromptModalResizeHandle, PromptResizeHandle, clampExpandedModalSize } from '../siqi/canvas-node-prompt-resize';
import { PROMPT_EDITOR_VIEWPORT_MARGIN } from '../siqi/canvas-prompt-editor-size';
import { ReferenceToolsPopover } from '../siqi/canvas-reference-tools-popover';

import { CanvasPromptOptimizerDrawer } from '../siqi/canvas-prompt-optimizer-drawer';
import { ConnectedReferenceShelf, referenceShelfHeading } from '../siqi/canvas-node-prompt-references';
import { CanvasResourceMentionTextarea, type CanvasResourceMentionTextareaActions } from '../siqi/canvas-resource-mention-textarea';
import { autoMentionCanvasResourceReferences, buildToolMentionReference, replaceToolMentionTokens, stripLegacyCanvasSkillMentions, type CanvasResourceReference } from '../siqi/canvas-resource-references';

import { canvasThemes, useActiveTheme } from '../siqi/siqi-theme';
import { useResolvedCanvasResourceReferences } from '../siqi/use-resolved-canvas-resource-references';
import { referenceIdentityKey } from '../application/removeNodeReference';
import { useChatModelCatalog } from '../application/chatModelCatalog';
import { chooseVideoReference, moveVideoReference } from './videoComposerReferences';
import type { ComposerReference } from './useNodeReferences';
import type { PromptDraft } from './usePromptDraft';
import type { PastedImageResolver, SlashCommand } from './PromptEditor';

interface Props {
  nodeId: string; data: AiVideoNodeData; draft: PromptDraft; references: ComposerReference[];
  placeholder: string; params: ReactNode; trailingActions: ReactNode; notice: string | null;
  commands: SlashCommand[]; sendLabel: string; blocked?: string | null; busy: boolean;
  onGenerate(): void; onReport(error: unknown): void;
  onPick(element: HTMLElement, replacing?: ComposerReference): void;
  onUploadReference(): void;
  onRemove(ref: ComposerReference): void; onMove(key: string, position: number): void;
  onReplace(ref: ComposerReference, file: File | string): void;
  onPasteImage?(file: File): Promise<string | null>; resolvePastedImage?: PastedImageResolver;
  children: ReactNode;
}

export function SiqiVideoComposer(props: Props) {
  const { nodeId, data, draft, references } = props;
  useMaterialLibraryStore(state => state.entries);
  useMaterialLibraryStore(state => state.revision);
  useEffect(() => { void useMaterialLibraryStore.getState().initialize().catch(props.onReport); }, []);
  const characterMentions = useCharacterComposerMentions(nodeId);
  const theme = canvasThemes[useActiveTheme()];
  const updateNode = useCanvasStore(state => state.updateNodeData);
  const availableOptimizer = useChatModelCatalog().some(model => model.usable);
  const [expanded, setExpanded] = useState(false);
  const [expandedSize, setExpandedSize] = useState<{ width: number; height: number } | null>(null);
  const expandedContent = useRef<HTMLDivElement>(null);
  const [optimizerOpen, setOptimizerOpen] = useState(false);
  const [libraryRequest, setLibraryRequest] = useState(0);
  const [assets, setAssets] = useState<MediaAssetRecord[]>([]);
  const [picker, setPicker] = useState<'effect' | 'motion' | 'preset' | null>(null);
  const [slash, setSlash] = useState<{ anchor: MenuAnchor; query: string; typed: boolean } | null>(null);
  const [height, setHeight] = useState(120);
  const editor = useRef<CanvasResourceMentionTextareaActions | null>(null);
  const content = useRef<HTMLDivElement>(null);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    if (!libraryRequest) return;
    let active = true;
    void listAssets({}).then(rows => {
      if (active) setAssets(rows.filter((row): row is MediaAssetRecord => (row.kind === 'image' || row.kind === 'video' || row.kind === 'audio') && row.nodeId !== nodeId));
    }).catch(error => { if (active) props.onReport(error); });
    return () => { active = false; };
  }, [libraryRequest, nodeId]);
  useEffect(() => {
    if (!expanded) return;
    const constrain = () => setExpandedSize(size => {
      if (!size) return null;
      const clamped = clampExpandedModalSize(size);
      return clamped.width === size.width && clamped.height === size.height ? size : clamped;
    });
    constrain();
    window.addEventListener('resize', constrain);
    return () => window.removeEventListener('resize', constrain);
  }, [expanded]);
  const rawRefs = useMemo<CanvasResourceReference[]>(() => references.map(ref => ({
    id: referenceIdentityKey(ref),
    nodeId: ref.sourceNodeId,
    groupNodeId: ref.groupNodeId,
    kind: ref.kind,
    label: ref.label,
    displayLabel: ref.groupTitle || ref.title || ref.label,
    title: ref.title,
    mentionToken: ref.token,
    active: true,
    text: ref.content,
    previewUrl: ref.displayUrl ?? undefined,
  })), [references]);
  const mediaRefs = useResolvedCanvasResourceReferences(rawRefs);
  const libraryRefs = useMemo<CanvasResourceReference[]>(() => [
    ...characterMentions.references,
    ...assets.map<CanvasResourceReference>(asset => ({
      id: asset.id, assetId: asset.id, nodeId: asset.nodeId || asset.id, label: asset.name, title: asset.name,
      kind: asset.kind as 'image' | 'video' | 'audio', active: false, category: 'material', previewUrl: asset.previewUrl || asset.source,
    })),
  ], [assets, characterMentions.references]);
  const selectMention = (reference: CanvasResourceReference) => {
    if (reference.kind === 'character' && reference.id.startsWith('character:')) return characterMentions.select(reference).catch(error => { props.onReport(error); return undefined; });
    if (!reference.assetId) return reference;
    const asset = assets.find(item => item.id === reference.assetId);
    if (!asset) return undefined;
    const current = references.find(ref => ref.kind === asset.kind && (ref.sourceNodeId === asset.nodeId || (ref.imageUrl || ref.videoUrl || ref.audioUrl) === asset.source));
    if (current) return rawRefs.find(ref => ref.id === referenceIdentityKey(current));
    return chooseVideoReference(nodeId, asset, draft).then(added => added && ({
      ...reference, id: referenceIdentityKey(added), nodeId: added.sourceNodeId, groupNodeId: added.groupNodeId,
      label: added.label, displayLabel: added.groupTitle || added.title || added.label, title: added.title, mentionToken: added.token, active: true, assetId: undefined,
    })).catch(error => { props.onReport(error); return undefined; });
  };
  const refById = new Map(references.map(ref => [referenceIdentityKey(ref), ref]));
  const input = useRef<HTMLInputElement>(null);
  const catalog = useVideoModelCatalog();
  const config = resolveVideoModelConfig(catalog, data.modelConfig);
  const entry = catalog.find(row => row.id === config?.entryId);
  const modeId = entry?.modes?.some(mode => mode.mode.id === data.channelModeId) ? data.channelModeId : undefined;
  const schema = entry ? resolveVideoCatalogInputSchema(entry, modeId) : undefined;
  const effect = findVideoTool(data.videoEffectId, 'effect');
  const motions = (data.videoMotionIds ?? []).map(id => findVideoTool(id, 'motion')).filter(tool => Boolean(tool));
  const tools = [effect && buildToolMentionReference(effect.id, effect.label, 'effect', 'Aperture'),
    ...motions.map(tool => buildToolMentionReference(tool!.id, tool!.label, 'motion', 'Camera'))].filter((ref): ref is CanvasResourceReference => Boolean(ref));
  const richValue = tools.map(ref => ref.mentionToken!).join('') + stripLegacyCanvasSkillMentions(draft.value);
  const textareaRefs = [...mediaRefs, ...tools];
  const autoMentioned = autoMentionCanvasResourceReferences(draft.value, rawRefs);
  const changeText = (value: string) => {
    let nextEffect: number | string | undefined;
    const nextMotions: (number | string)[] = [];
    const text = replaceToolMentionTokens(value, ({ type, toolId }) => {
      if ((type === 'effect' || type === 'motion') && findVideoTool(toolId, type)) {
        if (type === 'effect') nextEffect = toolId;
        else if (!nextMotions.includes(toolId)) nextMotions.push(toolId);
        return '';
      }
      return undefined;
    });
    if (nextEffect !== data.videoEffectId || nextMotions.join(',') !== (data.videoMotionIds ?? []).join(',')) {
      updateNode(nodeId, { videoEffectId: nextEffect, videoMotionIds: nextMotions });
    }
    draft.set(stripLegacyCanvasSkillMentions(text));
    if (!libraryRequest && /[@＠]/u.test(text)) setLibraryRequest(1);
    const query = /(?:^|[\s，。！？：；\p{Script=Han}])[/／]([^/／\s]*)$/u.exec(text);
    if (query && content.current) setSlash({ anchor: anchorBelow(content.current), query: query[1], typed: true });
    else if (slash?.typed) setSlash(null);
  };
  const openReferencePicker = () => {
    setLibraryRequest(count => count + 1);
    editor.current?.openReferencePicker();
  };
  const runCommand = (command: SlashCommand) => {
    if (slash?.typed) draft.flush(draft.read().replace(/[/／][^/／\s]*$/u, ''));
    setSlash(null);
    if (command.id === 'reference') openReferencePicker();
    else if (command.id === 'effect' || command.id === 'motion' || command.id === 'preset') setPicker(command.id);
    else command.run();
  };
  const paste = (event: ClipboardEvent<HTMLDivElement>) => {
    const file = props.resolvePastedImage?.(event as unknown as Parameters<PastedImageResolver>[0]) ?? Array.from(event.clipboardData.files).find(item => item.type.startsWith('image/'));
    if (!file || !props.onPasteImage) return;
    event.preventDefault(); event.stopPropagation();
    void props.onPasteImage(file).then(token => { if (token && mounted.current) editor.current?.insertTextAtSelection(token + ' '); }).catch(props.onReport);
  };
  const generate = () => { if (!props.blocked && !props.busy) { draft.flush(stripLegacyCanvasSkillMentions(draft.read())); props.onGenerate(); } };
  const toggleExpand = () => { draft.flush(); setSlash(null); setExpanded(!expanded); };
  const body = <div className={`node-composer node-composer--media node-composer--video${expanded ? ' node-composer--expanded' : ''}`} onWheel={event => event.stopPropagation()}>
    <div className="canvas-node-composer-header">
      <div className="canvas-node-composer-mode"><Video className="size-4" /><span className="canvas-node-composer-mode-title truncate">视频生成</span></div>
      {rawRefs.length > 0 && <span className="canvas-node-composer-reference-heading">{referenceShelfHeading(rawRefs)}</span>}
      <div className="canvas-node-composer-header-tools"><div className="canvas-node-tool-controls canvas-node-tool-controls-inline flex items-center gap-1">
        <CanvasChooseEffectPicker open={picker === 'effect'} onOpenChange={open => setPicker(open ? 'effect' : null)} activeToolId={data.videoEffectId} activeLabel={effect?.label}
          onSelect={id => { draft.flush(); updateNode(nodeId, { videoEffectId: id }); }} onClear={() => updateNode(nodeId, { videoEffectId: undefined })} />
        <CanvasChooseMotionPicker open={picker === 'motion'} onOpenChange={open => setPicker(open ? 'motion' : null)} activeToolIds={data.videoMotionIds} activeLabel={motions.map(tool => tool!.label).join('、')}
          onSelect={id => { draft.flush(); const ids = data.videoMotionIds ?? []; updateNode(nodeId, { videoMotionIds: ids.includes(id) ? ids.filter(value => value !== id) : [...ids, id] }); }}
          onClear={() => updateNode(nodeId, { videoMotionIds: [] })} />
        <CanvasPresetPicker
          mode="video"
          open={picker === 'preset'}
          onOpenChange={open => setPicker(open ? 'preset' : null)}
          compact
          appearance="quiet"
          onSelect={selectedPreset => {
            draft.flush([stripLegacyCanvasSkillMentions(draft.read()).trim(), selectedPreset.prompt.trim()].filter(Boolean).join('\n\n'));
          }}
        />
      </div>
      {availableOptimizer && <button type="button" className="canvas-node-composer-header-action is-labeled" aria-label="润色提示词" onClick={() => setOptimizerOpen(true)}><PenLine /><span>润色</span></button>}
      </div>
      <div className="canvas-node-composer-window-tools">
        <CanvasPromptFontSizeControl compact fontSize={Number(data.composerFontSize) || 13} setFontSize={size => updateNode(nodeId, { composerFontSize: size })} />
        {!expanded && <><button type="button" title="放大编辑提示词" aria-label="放大编辑提示词" className="canvas-node-composer-header-action is-icon" onClick={toggleExpand}><Maximize2 /></button>
        <button type="button" title="关闭创作面板" aria-label="关闭创作面板" className="canvas-node-composer-header-action is-icon" onClick={() => { draft.flush(); useCanvasStore.getState().setSelectedNode(null); }}><X /></button></>}
      </div>
    </div>
    <div className="canvas-node-composer-editor" ref={content} onPasteCapture={paste} style={{ minHeight: expanded ? 230 : 82, height: expanded ? undefined : height }}>
      <ConnectedReferenceShelf references={mediaRefs} targetNodeId={nodeId} theme={theme}
        onPick={openReferencePicker}
        onInsert={ref => { if (editor.current?.insertTextAtSelection(ref.mentionToken + ' ')) draft.flush(); }}
        onRemove={ref => { const target = refById.get(ref.id); if (target) props.onRemove(target); }}
        onReorder={(_ids, key, to) => { try { moveVideoReference(nodeId, key, to, draft); } catch (error) { props.onReport(error); } }}
        onReferenceMenu={(ref, element) => props.onPick(element, refById.get(ref.id))}
        onReplaceReference={(ref, id) => { const target = refById.get(ref.id); if (target) props.onReplace(target, id); }}
        onReplaceReferenceFiles={(ref, files) => { const target = refById.get(ref.id); if (target && files[0]) props.onReplace(target, files[0]); }} />
      <CanvasResourceMentionTextarea value={richValue} references={textareaRefs} actionsRef={editor} onChange={changeText}
        includeAssetLibrary libraryReferences={libraryRefs} onSelectReference={selectMention} onUploadReference={() => input.current?.click()}
        onSubmit={generate} sendOnEnter={false} onBlur={() => draft.flush()} autoLinkEnabled={data.composerAutoLink !== false}
        containerClassName="min-h-0 flex-1" className="thin-scrollbar h-full w-full resize-none overflow-y-auto border-none bg-transparent py-2 outline-none"
        placeholder={props.placeholder} aria-label="视频提示词" style={{ color: theme.node.text, fontSize: Number(data.composerFontSize) || 13, lineHeight: 1.6 }}
        onReferenceFilesDrop={(ref, files) => { const target = refById.get(ref.id); if (target && files[0]) props.onReplace(target, files[0]); }}
        mentionMenuWidth={640} />
    </div>
    {data.videoReferenceMode === 'frames' && <CanvasVideoPromptTools metadata={data} frameOptions={mediaRefs.filter(ref => ref.kind === 'image').map(ref => ({ nodeId: ref.id, label: ref.label, title: ref.title || ref.label, previewUrl: ref.previewUrl }))}
      singleFrame={Boolean(schema && (schema.images.max < 2 || !schema.images.roles.includes('lastFrame')))} disabled={props.busy || data.imagePositionLocked === true}
      onMetadataChange={patch => updateNode(nodeId, patch)} />}
    {!expanded && <PromptResizeHandle height={height} min={82} max={420} onResize={setHeight} />}
    {props.notice && <p className="node-composer__notice" role="status">{props.notice}</p>}
    <div className="node-composer__bar">
      <div className="node-composer__params">{props.params}</div>
      <ReferenceToolsPopover compact canAutoMention={autoMentioned !== draft.value} autoLinkEnabled={data.composerAutoLink !== false}
        onAutoMention={() => draft.flush(autoMentioned)} onAutoLinkEnabledChange={checked => updateNode(nodeId, { composerAutoLink: checked })} accent={theme.node.text} />
      {props.trailingActions}
      <button type="button" className="node-composer__send" disabled={Boolean(props.blocked || props.busy)} aria-busy={props.busy} title={props.blocked || props.sendLabel} aria-label={props.sendLabel} onClick={generate}>{props.busy ? <span className="ui-spinner" /> : <ArrowUp />}</button>
    </div>
    {slash && <MenuSurface anchor={slash.anchor} label="提示词命令" onClose={() => setSlash(null)}>
      {props.commands.filter(command => command.label.toLowerCase().includes(slash.query.toLowerCase())).map(command =>
        <MenuItem key={command.id} label={command.label} onClick={() => runCommand(command)} />)}
    </MenuSurface>}
    <input ref={input} hidden type="file" accept="image/*,video/*,audio/*" onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (file) void chooseVideoReference(nodeId, file, draft).catch(props.onReport); }} />
    {props.children}
  </div>;
  return <CanvasPromptOptimizerDrawer nodeId={nodeId} generationMode="video" targetModel={config?.entryId} open={optimizerOpen} onClose={() => setOptimizerOpen(false)} prompt={stripLegacyCanvasSkillMentions(draft.value)} references={mediaRefs} onApply={text => draft.flush(text)}>
    {expanded ? <AppModal flush centered open className="canvas-prompt-editor-modal canvas-themed-surface" title={<span className="sr-only">视频提示词</span>} onCancel={toggleExpand}
      footer={null} width={expandedSize?.width ?? 'min(1200px, 92vw)'} style={{ maxWidth: `calc(100vw - ${PROMPT_EDITOR_VIEWPORT_MARGIN}px)` }}
      styles={{ container: { background: 'var(--canvas-node-bg)' }, header: { margin: 0, background: 'var(--canvas-node-bg)' }, body: { minHeight: 0, background: 'var(--canvas-node-bg)' } }}>
      <div ref={expandedContent} className="siqi-expanded-image-prompt" style={{ maxHeight: `calc(100dvh - ${PROMPT_EDITOR_VIEWPORT_MARGIN}px)`, height: expandedSize?.height }}>
        {body}
        <PromptModalResizeHandle size={expandedSize} measure={() => {
          const rect = expandedContent.current?.getBoundingClientRect();
          return rect?.width && rect.height ? { width: Math.round(rect.width), height: Math.round(rect.height) } : { width: 1200, height: 420 };
        }} onResize={setExpandedSize} accent={theme.node.muted} />
      </div>
    </AppModal> : body}
  </CanvasPromptOptimizerDrawer>;
}
