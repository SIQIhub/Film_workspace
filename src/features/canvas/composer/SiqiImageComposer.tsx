import { useCharacterComposerMentions } from '@/features/characters/application/useCharacterComposerMentions';
import { useEffect, useMemo, useRef, useState, type ClipboardEvent, type ReactNode } from 'react';
import { ArrowUp, ImagePlus, Maximize2, PenLine, X } from 'lucide-react';
import { MenuItem, MenuSurface, anchorBelow, type MenuAnchor } from '@/components/ui';
import { AppModal } from '../siqi/app-modal';
import { useCanvasStore } from '@/stores/canvasStore';
import { useMaterialLibraryStore } from '@/features/library/materials/materialStore';
import { listAssets } from '@/features/assets/application/assetCatalog';
import type { MediaAssetRecord } from '@/features/assets/ui/AssetPickerDialog';
import type { ImageEditNodeData } from '../domain/canvasNodes';
import { CanvasNineGridPicker } from '../siqi/canvas-nine-grid-picker';
import { CanvasChooseImageStylePicker } from '../siqi/canvas-choose-image-style-picker';
import { CanvasPresetPicker } from '../siqi/video/canvas-preset-picker';
import { CanvasPromptFontSizeControl } from '../siqi/canvas-prompt-font-size-control';
import { PromptModalResizeHandle, PromptResizeHandle, clampExpandedModalSize } from '../siqi/canvas-node-prompt-resize';
import { PROMPT_EDITOR_VIEWPORT_MARGIN } from '../siqi/canvas-prompt-editor-size';
import { ReferenceToolsPopover } from '../siqi/canvas-reference-tools-popover';
import { CanvasPortraitTexturePopover } from '../siqi/canvas-portrait-texture-popover';
import { CanvasPromptOptimizerDrawer } from '../siqi/canvas-prompt-optimizer-drawer';
import { ConnectedReferenceShelf, referenceShelfHeading } from '../siqi/canvas-node-prompt-references';
import { CanvasResourceMentionTextarea, type CanvasResourceMentionTextareaActions } from '../siqi/canvas-resource-mention-textarea';
import { autoMentionCanvasResourceReferences, buildToolMentionReference, replaceToolMentionTokens, stripLegacyCanvasSkillMentions, type CanvasResourceReference } from '../siqi/canvas-resource-references';
import { getNineGridMenuItems } from '../siqi/canvas-image-toolbar-tools';
import { findSiqiStyle } from '../siqi/siqi-tools';
import { canvasThemes, useActiveTheme } from '../siqi/siqi-theme';
import { useResolvedCanvasResourceReferences } from '../siqi/use-resolved-canvas-resource-references';
import { referenceIdentityKey } from '../application/removeNodeReference';
import { useChatModelCatalog } from '../application/chatModelCatalog';
import { chooseImageReference } from './imageComposerReferences';
import type { ComposerReference } from './useNodeReferences';
import type { PromptDraft } from './usePromptDraft';
import type { PastedImageResolver, SlashCommand } from './PromptEditor';

interface Props {
  nodeId: string; data: ImageEditNodeData; draft: PromptDraft; references: ComposerReference[];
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

export function SiqiImageComposer(props: Props) {
  const { nodeId, data, draft, references } = props;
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
  const [picker, setPicker] = useState<'creative' | 'style' | 'preset' | null>(null);
  const [slash, setSlash] = useState<{ anchor: MenuAnchor; query: string; typed: boolean } | null>(null);
  const [height, setHeight] = useState(120);
  const editor = useRef<CanvasResourceMentionTextareaActions | null>(null);
  const content = useRef<HTMLDivElement>(null);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    if (!libraryRequest) return;
    let active = true;
    void listAssets({ kind: 'image' }).then(rows => {
      if (active) setAssets(rows.filter((row): row is MediaAssetRecord => row.kind === 'image' && row.nodeId !== nodeId));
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
      kind: 'image', active: false, category: 'material', previewUrl: asset.previewUrl || asset.source,
    })),
  ], [assets, characterMentions.references]);
  const selectMention = (reference: CanvasResourceReference) => {
    if (reference.kind === 'character' && reference.id.startsWith('character:')) return characterMentions.select(reference).catch(error => { props.onReport(error); return undefined; });
    if (!reference.assetId) return reference;
    const asset = assets.find(item => item.id === reference.assetId);
    if (!asset) return undefined;
    const current = references.find(ref => ref.kind === 'image' && (ref.sourceNodeId === asset.nodeId || ref.imageUrl === asset.source));
    if (current) return rawRefs.find(ref => ref.id === referenceIdentityKey(current));
    return chooseImageReference(nodeId, asset, draft).then(added => added && ({
      ...reference, id: referenceIdentityKey(added), nodeId: added.sourceNodeId, groupNodeId: added.groupNodeId,
      label: added.label, displayLabel: added.groupTitle || added.title || added.label, title: added.title, mentionToken: added.token, active: true, assetId: undefined,
    })).catch(error => { props.onReport(error); return undefined; });
  };
  const refById = new Map(references.map(ref => [referenceIdentityKey(ref), ref]));
  const presets = getNineGridMenuItems();
  const preset = presets.find(row => row.id === data.imageCreativePresetId);
  const style = findSiqiStyle(data.imageStyleId);
  const presetRef = preset && buildToolMentionReference(preset.toolId, preset.label, 'nine_grid', preset.toolIconName);
  const styleRef = style && (typeof style.id === 'number' ? buildToolMentionReference(style.id, style.label, 'style', 'Palette') : {
    id: style.labelEn, nodeId: style.labelEn, kind: 'tool' as const, active: true, title: style.label, label: style.label,
    toolType: 'style', toolIcon: 'Palette', mentionToken: `@[style:${encodeURIComponent(style.labelEn)}]`,
  });
  const tools = [presetRef, styleRef].filter((ref): ref is CanvasResourceReference => Boolean(ref));
  const tokens = tools.map(ref => ref.mentionToken!);
  const richValue = tokens.join('') + stripLegacyCanvasSkillMentions(draft.value);
  const textareaRefs = [...mediaRefs, ...tools];
  const autoMentioned = autoMentionCanvasResourceReferences(draft.value, rawRefs);
  const changeText = (value: string) => {
    let nextPreset = preset ? undefined : data.imageCreativePresetId;
    let nextStyle = style ? undefined : data.imageStyleId;
    const setStyle = (id: string) => { if (!nextStyle || id !== data.imageStyleId) nextStyle = id; };
    // SIQI copies each chip as a serialized token. Resolve by kind and catalog ID, never by clipboard label.
    let text = replaceToolMentionTokens(value, ({ type, toolId }) => {
      if (type === 'nine_grid') {
        const match = presets.find(row => row.toolId === toolId);
        if (!match) return undefined;
        if (!nextPreset || match.id !== data.imageCreativePresetId) nextPreset = match.id;
        return '';
      }
      if (type === 'style') {
        const match = findSiqiStyle(toolId);
        if (!match) return undefined;
        setStyle(match.labelEn);
        return '';
      }
      return undefined;
    });
    text = text.replace(/@\[style:([^\]]+)\]/g, (token: string, encodedId: string) => {
      let id: string;
      try { id = decodeURIComponent(encodedId); } catch { return token; }
      const match = findSiqiStyle(id);
      if (match?.id !== id && match?.labelEn !== id) return token;
      setStyle(match.labelEn);
      return '';
    });
    if (nextPreset !== data.imageCreativePresetId || nextStyle !== data.imageStyleId) {
      updateNode(nodeId, { imageCreativePresetId: nextPreset, imageStyleId: nextStyle });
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
    else if (command.id === 'creative' || command.id === 'style' || command.id === 'preset') setPicker(command.id);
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
  const body = <div className={`node-composer node-composer--media node-composer--image${expanded ? ' node-composer--expanded' : ''}`} onWheel={event => event.stopPropagation()}>
    <div className="canvas-node-composer-header">
      {data.portraitTexture ? <CanvasPortraitTexturePopover value={data.portraitTexture} onChange={value => updateNode(nodeId, { portraitTexture: value })} />
        : <div className="canvas-node-composer-mode"><ImagePlus className="size-4" /><span className="canvas-node-composer-mode-title truncate">图片生成</span></div>}
      {rawRefs.length > 0 && <span className="canvas-node-composer-reference-heading">{referenceShelfHeading(rawRefs)}</span>}
      <div className="canvas-node-composer-header-tools"><div className="canvas-node-tool-controls canvas-node-tool-controls-inline flex items-center gap-1">
        <CanvasChooseImageStylePicker open={picker === 'style'} onOpenChange={open => setPicker(open ? 'style' : null)} activeToolId={style?.id} activeLabel={style?.label} onSelect={id => {
          const chosen = findSiqiStyle(id); if (chosen) { draft.flush(); updateNode(nodeId, { imageStyleId: chosen.labelEn }); }
        }} onClear={() => updateNode(nodeId, { imageStyleId: undefined })} />
        <CanvasNineGridPicker open={picker === 'creative'} onOpenChange={open => setPicker(open ? 'creative' : null)} selectedToolId={preset?.toolId} icon={preset?.toolIconName} onSelect={id => {
          draft.flush(); updateNode(nodeId, { imageCreativePresetId: presets.find(row => row.toolId === id)?.id });
        }} />
        <CanvasPresetPicker
          mode="image"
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
        onReorder={(_ids, key, to) => props.onMove(key, to)}
        onReferenceMenu={(ref, element) => props.onPick(element, refById.get(ref.id))}
        onReplaceReference={(ref, id) => { const target = refById.get(ref.id); if (target) props.onReplace(target, id); }}
        onReplaceReferenceFiles={(ref, files) => { const target = refById.get(ref.id); if (target && files[0]) props.onReplace(target, files[0]); }} />
      <CanvasResourceMentionTextarea value={richValue} references={textareaRefs} actionsRef={editor} onChange={changeText}
        includeAssetLibrary libraryReferences={libraryRefs} onSelectReference={selectMention} onUploadReference={props.onUploadReference}
        onSubmit={generate} sendOnEnter={false} onBlur={() => draft.flush()} autoLinkEnabled={data.composerAutoLink !== false}
        containerClassName="min-h-0 flex-1" className="thin-scrollbar h-full w-full resize-none overflow-y-auto border-none bg-transparent py-2 outline-none"
        placeholder={preset?.placeholder || props.placeholder} aria-label="图片提示词" style={{ color: theme.node.text, fontSize: Number(data.composerFontSize) || 13, lineHeight: 1.6 }}
        onReferenceFilesDrop={(ref, files) => { const target = refById.get(ref.id); if (target && files[0]) props.onReplace(target, files[0]); }}
        mentionMenuWidth={640} />
    </div>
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
    {props.children}
  </div>;
  return <CanvasPromptOptimizerDrawer nodeId={nodeId} open={optimizerOpen} onClose={() => setOptimizerOpen(false)} prompt={stripLegacyCanvasSkillMentions(draft.value)} references={mediaRefs} onApply={text => draft.flush(text)}>
    {expanded ? <AppModal flush centered open className="canvas-prompt-editor-modal canvas-themed-surface" title={<span className="sr-only">图片提示词</span>} onCancel={toggleExpand}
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
