import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { NodeProps } from '@xyflow/react';
import { ArrowLeft, ArrowRight, ArrowUp, Camera, Check, Copy, CornerDownLeft, Expand, FileText, FileUp, IdCard, Link2, Loader2, Plus, RotateCw, SlidersHorizontal, Sparkles, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import ReactMarkdown from 'react-markdown';
import remarkBreaks from 'remark-breaks';
import remarkGfm from 'remark-gfm';

import { getAssetDisplaySource, persistAssetBlob } from '@/features/assets/application/assetMediaStorage';
import { reduceAspectRatio } from '@/features/canvas/application/imageData';
import { validateCanvasConnection } from '@/features/canvas/application/canvasConnectionRules';
import { resolveErrorContent, showErrorDialog } from '@/features/canvas/application/errorDialog';
import { sanitizeGenerationDiagnosticText } from '@/features/canvas/application/generationErrorReport';
import { extractStyleNodeInfo, fetchWebLinkMetadata, isStyleAnnotationNode, sanitizeWebLinkUrl } from '@/features/canvas/application/canvasProductionWorkflows';
import { runNodeTextSkill, takeNodeSkillIds } from '@/features/canvas/application/nodeSkillRunner';
import { NodeExecutionSkillPicker } from '@/features/canvas/composer/NodeExecutionSkillPicker';
import {
  useTextNodePresets,
  type TextNodePresetId,
} from '@/features/canvas/application/prompts/productionPrompts';
import { LOCAL_DOCUMENT_ACCEPT, parseLocalDocumentFile } from '@/features/canvas/application/localDocumentParser';
import { canvasEventBus, canvasNodeFactory } from '@/features/canvas/application/canvasServices';
import { CANVAS_NODE_TYPES, type TextAnnotationNodeData } from '@/features/canvas/domain/canvasNodes';
import { resolveNodeDisplayName } from '@/features/canvas/domain/nodeDisplay';
import { pickFiles } from '@/features/canvas/io/pickFiles';
import { useCanvasPickSessionStore } from '@/features/canvas/state/canvasPickSessionStore';
import { useCanvasUiStore } from '@/features/canvas/state/canvasUiStore';
import { NodeFrame } from '@/features/canvas/ui/NodeFrame';
import { TextPreviewModal } from '@/features/canvas/ui/TextPreviewModal';
import { formatGenerationElapsedMs } from '@/features/canvas/ui/generationElapsed';
import { useCanvasStore } from '@/stores/canvasStore';
import { useProjectStore } from '@/stores/projectStore';
import { usePromptDraft } from '@/features/canvas/composer/usePromptDraft';
import { CharacterCardContent } from '@/features/characters/ui/CharacterCardContent';
import { CharacterDetailsDialog } from '@/features/characters/ui/CharacterDetailsDialog';
import { useCharacters } from '@/features/characters/store/useCharacters';
import { refreshCharacterGraphReference } from '@/features/characters/application/characterGraphReferences';
import { CHARACTER_DETAILS_EVENT } from '@/features/characters/application/characterCanvasActions';

type TextAnnotationNodeProps = NodeProps & {
  id: string;
  data: TextAnnotationNodeData;
  selected?: boolean;
};

const DEFAULT_WIDTH = 240;
const DEFAULT_HEIGHT = 240;
const LINK_DEFAULT_WIDTH = 420;
const LINK_DEFAULT_HEIGHT = 216;
const RESIZE = { minWidth: 240, minHeight: 240, maxWidth: 1000, maxHeight: 1000 } as const;
const LINK_RESIZE = { minWidth: 320, minHeight: 168, maxWidth: 1000, maxHeight: 800 } as const;

const PlainTextAnnotationNode = memo(({ id, data, selected = false, width, height }: TextAnnotationNodeProps) => {
  const { t } = useTranslation();
  const updateNodeData = useCanvasStore((state) => state.updateNodeData);
  const [isEditing, setIsEditing] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [webModalOpen, setWebModalOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [pendingImportDoc, setPendingImportDoc] = useState<{ title: string; content: string; fileName: string } | null>(null);
  const [aiPrompt, setAiPrompt] = useState('');
  const aiPromptRef = useRef<HTMLTextAreaElement>(null);
  const [selectedPresetId, setSelectedPresetId] = useState<TextNodePresetId | null>(null);
  const [presetMenuOpen, setPresetMenuOpen] = useState(false);
  const [aiGenerating, setAiGenerating] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);

  const presets = useTextNodePresets();
  const activePreset = selectedPresetId
    ? presets.find((preset) => preset.id === selectedPresetId) ?? null
    : null;

  const generationInput = useRef({ aiPrompt, selectedPresetId });
  generationInput.current = { aiPrompt, selectedPresetId };
  const running = useRef(false);
  const handleGenerateTextWithAi = async (verbatim = false) => {
    const trimmedPrompt = aiPrompt.trim();
    if (running.current || (!trimmedPrompt && (verbatim || !activePreset))) return;
    draft.flush();
    const projectId = useProjectStore.getState().currentProjectId;
    const original = useCanvasStore.getState().nodes.find(node => node.id === id);
    if (!original) return;
    const readInputs = () => {
      const state = useCanvasStore.getState();
      let styleText = '';
      const referenceTexts: string[] = [];
      for (const edge of state.edges) {
        if (edge.target !== id) continue;
        const source = state.nodes.find(node => node.id === edge.source);
        if (!source) continue;
        if (isStyleAnnotationNode(source)) styleText = extractStyleNodeInfo(source).stylePrompt;
        else if (typeof source.data.content === 'string' && source.data.content.trim()) {
          referenceTexts.push(`【上游参考：${resolveNodeDisplayName(source.type, source.data)}】\n${source.data.content.trim()}`);
        }
      }
      const body = draft.read();
      if (body.trim()) referenceTexts.push(`【当前节点已有正文】\n${body.trim()}`);
      return { referenceTexts, styleText, body, ...generationInput.current };
    };
    const inputs = readInputs();
    const isOriginal = () => useProjectStore.getState().currentProjectId === projectId
      && useCanvasStore.getState().nodes.find(node => node.id === id)?.data === original.data;
    running.current = true;
    setAiGenerating(true);
    setAiError(null);
    try {
      const { referenceTexts, styleText } = inputs;
      const generated = await runNodeTextSkill({
        presetId: selectedPresetId,
        userPrompt: verbatim ? aiPrompt : trimmedPrompt || `请按「${activePreset?.label ?? '文本生成'}」规范处理以上内容`,
        referenceTexts,
        styleText: styleText || undefined,
        passthroughVerbatim: verbatim,
        skillIds: verbatim ? undefined : takeNodeSkillIds(id),
      });
      if (!isOriginal() || JSON.stringify(inputs) !== JSON.stringify(readInputs())) {
        if (useProjectStore.getState().currentProjectId === projectId) setAiError('输入或原节点已改变，已保留当前内容');
        return;
      }
      if (!generated.trim()) {
        setAiError('模型返回空内容，请重试或补充生成要求');
        return;
      }
      const nextPatch: Partial<TextAnnotationNodeData> = {
        content: generated,
      };
      if (activePreset?.annotationKind) {
        nextPatch.annotationKind = activePreset.annotationKind;
      }
      if (activePreset?.id === 'style-extract') {
        nextPatch.visualStyleNode = true;
      }
      updateNodeData(id, nextPatch);
      setAiPrompt('');
    } catch (err) {
      if (isOriginal()) setAiError(sanitizeGenerationDiagnosticText(resolveErrorContent(err, '文本生成失败，请检查模型渠道配置').message));
    } finally {
      running.current = false;
      setAiGenerating(false);
    }
  };

  const content = typeof data.content === 'string' ? data.content : '';
  const draft = usePromptDraft(id, 'content', content);
  const linkUrlRaw = typeof data.linkUrl === 'string' && data.linkUrl.trim()
    ? data.linkUrl.trim()
    : /^https?:\/\/\S+$/i.test(content.trim())
      ? content.trim()
      : '';
  const isLinkMode = data.annotationKind === 'link' || Boolean(linkUrlRaw);
  const hasLinkContent = isLinkMode && Boolean(linkUrlRaw);
  const isLongCollapsed = !isLinkMode && content.length > 2000;
  const [urlInput, setUrlInput] = useState(linkUrlRaw);
  const [iframeReloadKey, setIframeReloadKey] = useState(0);
  const [previewHtml, setPreviewHtml] = useState<string | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [nativeChildActive, setNativeChildActive] = useState(false);
  const [browserError, setBrowserError] = useState<string | null>(null);
  const [capturePending, setCapturePending] = useState(false);
  const [captureError, setCaptureError] = useState('');
  const browserHostRef = useRef<HTMLDivElement>(null);
  const browserFrameRef = useRef<HTMLIFrameElement>(null);
  const [urlHistory, setUrlHistory] = useState<string[]>(() => (linkUrlRaw ? [linkUrlRaw] : []));
  const [historyIndex, setHistoryIndex] = useState(0);
  const [activeBrowserUrl, setActiveBrowserUrl] = useState<string>(linkUrlRaw);
  const isStyleTag = data.annotationKind === 'style' || data.textPresetKind === 'style' || Boolean((data as Record<string, unknown>).visualStyle) || (data as Record<string, unknown>).visualStyleNode === true;

  const applyImportedDoc = (doc: { title: string; content: string; fileName: string }) => {
    draft.set(doc.content);
    updateNodeData(id, {
      displayName: doc.title,
      content: doc.content,
      sourceFileName: doc.fileName,
      annotationKind: undefined,
    });
    setPendingImportDoc(null);
  };

  const handlePickLocalDocument = async () => {
    const [file] = await pickFiles({ accept: LOCAL_DOCUMENT_ACCEPT, multiple: false });
    if (!file) return;
    try {
      const parsed = await parseLocalDocumentFile(file);
      const nextDoc = { title: parsed.title, content: parsed.content, fileName: file.name };
      if (content.trim().length > 0) {
        setPendingImportDoc(nextDoc);
        return;
      }
      applyImportedDoc(nextDoc);
    } catch (error) {
      useCanvasPickSessionStore.getState().showToast(
        error instanceof Error ? error.message : '文档解析失败，请重试',
      );
    }
  };

  const rememberBrowserUrl = (url: string) => {
    setUrlInput(url);
    setActiveBrowserUrl(url);
    setUrlHistory((prev) => {
      const next = prev.slice(0, historyIndex + 1);
      if (next.at(-1) === url) return next;
      next.push(url);
      setHistoryIndex(next.length - 1);
      return next;
    });
  };

  const commitLinkUrl = async (rawNextUrl: string) => {
    const trimmed = rawNextUrl.trim();
    const sanitized = sanitizeWebLinkUrl(trimmed);
    if (trimmed && sanitized !== trimmed && /[,，。]/.test(trimmed)) {
      useCanvasPickSessionStore.getState().showToast(`已自动修正域名格式：${sanitized}`);
    }
    setLoadingPreview(true);
    setBrowserError(null);
    setActiveBrowserUrl(sanitized);
    try {
      const meta = await fetchWebLinkMetadata(sanitized);
      rememberBrowserUrl(meta.normalizedUrl);
      if (meta.renderableHtml) setPreviewHtml(meta.renderableHtml);
      updateNodeData(id, {
        annotationKind: 'link',
        linkUrl: meta.normalizedUrl,
        linkTitle: meta.title,
        linkDescription: meta.description,
        ...(meta.previewImageUrl ? { linkPreviewImageUrl: meta.previewImageUrl } : {}),
        content: meta.textExcerpt
          ? `# ${meta.title}\n\n来源：${meta.normalizedUrl}\n\n${meta.description}\n\n${meta.textExcerpt}`
          : meta.normalizedUrl,
      } as Partial<TextAnnotationNodeData>);
    } finally {
      setLoadingPreview(false);
    }
  };

  // Sync activeBrowserUrl when opening modal
  useEffect(() => {
    if (webModalOpen) {
      setCaptureError('');
      const initialUrl = sanitizeWebLinkUrl(urlHistory[historyIndex] || linkUrlRaw || urlInput);
      if (initialUrl) setActiveBrowserUrl(initialUrl);
    }
  }, [webModalOpen]);

  // Dedicated native Tauri v2 WebView2 lifecycle — decoupled from linkUrlRaw / updateNodeData so metadata updates never close the window!
  useEffect(() => {
    if (!webModalOpen) {
      setNativeChildActive(false);
      setBrowserError(null);
      void import('@tauri-apps/api/core')
        .then(({ invoke }) => invoke('close_embedded_web_preview'))
        .catch(() => {});
      return;
    }
    const targetUrl = sanitizeWebLinkUrl(activeBrowserUrl || linkUrlRaw || urlInput);
    if (!targetUrl) return;
    let cancelled = false;
    setBrowserError(null);
    setLoadingPreview(true);

    const mountNativeChild = async () => {
      await new Promise((r) => setTimeout(r, 80));
      if (cancelled) return;
      const el = browserHostRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        await invoke('open_embedded_web_preview', {
          url: targetUrl,
          x: Math.round(rect.left),
          y: Math.round(rect.top),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        });
        if (!cancelled) {
          setNativeChildActive(true);
          setLoadingPreview(false);
        }
      } catch (err) {
        if (!cancelled) {
          setNativeChildActive(false);
          const msg = err instanceof Error ? err.message : String(err);
          // Only show visible error banner in desktop Tauri when real command fails (non-Tauri browser falls back to iframe)
          if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
            setBrowserError(`内置浏览器视图打开失败：${msg}`);
          }
        }
      }
    };
    void mountNativeChild();

    const syncBounds = () => {
      const el = browserHostRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      void import('@tauri-apps/api/core')
        .then(({ invoke }) => invoke('sync_embedded_web_preview_bounds', {
          x: Math.round(rect.left),
          y: Math.round(rect.top),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        }))
        .catch(() => {});
    };
    window.addEventListener('resize', syncBounds);

    return () => {
      cancelled = true;
      window.removeEventListener('resize', syncBounds);
      void import('@tauri-apps/api/core')
        .then(({ invoke }) => invoke('close_embedded_web_preview'))
        .catch(() => {});
    };
  }, [activeBrowserUrl, iframeReloadKey, webModalOpen]);

  // Independent metadata fetch effect (updates title/description/cover without tearing down WebView2!)
  useEffect(() => {
    if (!webModalOpen) return;
    const targetUrl = sanitizeWebLinkUrl(activeBrowserUrl || linkUrlRaw || urlInput);
    if (!targetUrl) return;
    let cancelled = false;
    void fetchWebLinkMetadata(targetUrl).then((meta) => {
      if (cancelled) return;
      if (meta.renderableHtml) setPreviewHtml(meta.renderableHtml);
      updateNodeData(id, {
        linkTitle: meta.title,
        linkDescription: meta.description,
        ...(meta.previewImageUrl ? { linkPreviewImageUrl: meta.previewImageUrl } : {}),
      } as Partial<TextAnnotationNodeData>);
    }).finally(() => {
      if (!cancelled) setLoadingPreview(false);
    });
    return () => { cancelled = true; };
  }, [activeBrowserUrl, id, updateNodeData, webModalOpen]);

  const handleCloseWebModal = async () => {
    const projectId = useProjectStore.getState().currentProjectId;
    let returnedUrl: string | undefined;
    try {
      if (nativeChildActive) {
        const { invoke } = await import('@tauri-apps/api/core');
        returnedUrl = await invoke<string | undefined>('close_embedded_web_preview');
      } else {
        returnedUrl = browserFrameRef.current?.contentWindow?.location.href;
      }
    } catch {
      // The browser cannot read another origin's location.
    }
    if (projectId !== useProjectStore.getState().currentProjectId) return;
    const changed = returnedUrl && /^https?:\/\//i.test(returnedUrl) && returnedUrl !== linkUrlRaw ? returnedUrl : undefined;
    updateNodeData(id, { linkPreviewImageUrl: undefined, ...(changed ? {
      linkUrl: changed, content: changed, linkTitle: undefined, linkDescription: undefined,
    } : {}) });
    setWebModalOpen(false);
    if (changed) {
      setPreviewHtml(null);
      rememberBrowserUrl(changed);
    }
  };

  const captureToCanvas = async () => {
    if (capturePending || !nativeChildActive) return;
    setCapturePending(true);
    setCaptureError('');
    const project = useProjectStore.getState().currentProjectId;
    const viewport = browserHostRef.current;
    if (!project) { setCapturePending(false); setCaptureError('请先打开画布项目'); return; }
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const png = await invoke<string>('capture_embedded_web_preview');
      const blob = await (await fetch(`data:image/png;base64,${png}`)).blob();
      const bitmap = await createImageBitmap(blob);
      const aspectRatio = reduceAspectRatio(bitmap.width, bitmap.height);
      bitmap.close();
      const imageUrl = await persistAssetBlob(blob);
      const state = useCanvasStore.getState();
      const node = state.nodes.find(item => item.id === id);
      if (!node || project !== useProjectStore.getState().currentProjectId || !viewport?.isConnected) return;
      const snapshot = canvasNodeFactory.createNode(CANVAS_NODE_TYPES.exportImage, { x: node.position.x + 460, y: node.position.y }, {
        displayName: `${typeof data.linkTitle === 'string' && data.linkTitle ? data.linkTitle.slice(0, 18) : '网页'} · 截图`,
        imageUrl, previewImageUrl: imageUrl, aspectRatio, resultKind: 'generic',
      });
      const nodes = [...state.nodes.map(item => item.id === id ? { ...item, data: { ...item.data, linkPreviewImageUrl: imageUrl } } : item), snapshot];
      const edge = { id: crypto.randomUUID(), source: id, target: snapshot.id, type: 'disconnectableEdge',
        sourceHandle: 'source', targetHandle: 'target', data: { provenance: 'generationResult' as const } };
      const link = validateCanvasConnection(id, snapshot.id, nodes, state.edges, edge.data);
      if (!link.valid) throw new Error(link.message);
      if (state.commitGraphTransaction({ expectedRevision: state.revision, nodes, edges: [...state.edges, edge], selectedNodeId: id }) === null) throw new Error('画布已更新，请重试截图');
      try {
        await useProjectStore.getState().waitForProjectPersistence(project, true);
      } catch (error) {
        setWebModalOpen(false);
        await showErrorDialog(`截图已加入当前画布，项目保存失败：${error instanceof Error ? error.message : String(error)}`, t('common.error'));
        return;
      }
      if (project !== useProjectStore.getState().currentProjectId || !viewport.isConnected) return;
      canvasEventBus.publish('canvas/link-screenshot', { nodeId: id, url: activeBrowserUrl });
      setWebModalOpen(false);
    } catch (error) {
      setCaptureError(error instanceof Error ? error.message : String(error));
    } finally {
      setCapturePending(false);
    }
  };

  useEffect(() => {
    if (linkUrlRaw) setUrlInput(linkUrlRaw);
  }, [linkUrlRaw]);

  useEffect(() => canvasEventBus.subscribe('link-node/maximize', ({ nodeId }) => {
    if (nodeId === id) setWebModalOpen(true);
  }), [id]);

  useEffect(() => canvasEventBus.subscribe('text-node/focus-edit', ({ nodeId }) => {
    if (nodeId === id) setIsEditing(true);
  }), [id]);
  const focusRequested = useCanvasUiStore(state => state.storyboardTextEdit?.nodeId === id && state.storyboardTextEdit.ready === true);
  useLayoutEffect(() => {
    if (!focusRequested || !selected || useCanvasStore.getState().selectedNodeId !== id) return;
    setIsEditing(true);
    useCanvasUiStore.setState({ storyboardTextEdit: null });
  }, [focusRequested, id, selected]);
  const isGenerating = data.isGenerating === true;
  const startedAt = typeof data.generationStartedAt === 'number' ? data.generationStartedAt : null;
  const title = resolveNodeDisplayName(CANVAS_NODE_TYPES.textAnnotation, data);
  const finishedElapsed = !isGenerating && data.sourceAiNodeId ? formatGenerationElapsedMs(data.generationElapsedMs) : '';

  const rawLinkPreviewImageUrl = typeof (data as Record<string, unknown>).linkPreviewImageUrl === 'string'
    ? String((data as Record<string, unknown>).linkPreviewImageUrl).trim()
    : '';
  const [resolvedLinkPreviewImageUrl, setResolvedLinkPreviewImageUrl] = useState<string>('');
  const [linkPreviewBroken, setLinkPreviewBroken] = useState(false);

  useEffect(() => {
    setLinkPreviewBroken(false);
    if (!rawLinkPreviewImageUrl) {
      setResolvedLinkPreviewImageUrl('');
      return;
    }
    let active = true;
    void getAssetDisplaySource(rawLinkPreviewImageUrl)
      .then((src) => {
        if (active) setResolvedLinkPreviewImageUrl(src || '');
      })
      .catch(() => {
        if (active) setResolvedLinkPreviewImageUrl('');
      });
    return () => { active = false; };
  }, [rawLinkPreviewImageUrl]);

  useEffect(() => {
    if (!selected) {
      draft.flush();
      setIsEditing(false);
      setPresetMenuOpen(false);
    }
  }, [selected]);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1200);
    return () => window.clearTimeout(timer);
  }, [copied]);

  return (
    <div className="relative">
      <NodeFrame
        type={CANVAS_NODE_TYPES.textAnnotation}
        selected={selected}
        icon={isLinkMode ? <Link2 /> : <FileText />}
        title={title}
        onRename={(displayName) => updateNodeData(id, { displayName })}
        meta={isLinkMode ? null : t('rework.canvas.node.chars', { count: Array.from(content).length })}
        connectivity={isLinkMode ? { sourceHandle: true, targetHandle: false } : undefined}
        status={isGenerating ? { kind: 'generating', startedAt } : null}
        badges={(
          <>
            {finishedElapsed ? <span className="node-frame__badge" title={t('rework.canvas.node.elapsed')}>{finishedElapsed}</span> : null}
            {isStyleTag ? <span className="node-frame__badge" data-testid="text-style-badge">画风</span> : null}
          </>
        )}
        actions={isLinkMode ? null : (
          <>
            <button
              type="button"
              className="nodrag"
              aria-label={copied ? t('rework.canvas.node.copied') : t('rework.canvas.node.copy')}
              title={copied ? t('rework.canvas.node.copied') : t('rework.canvas.node.copy')}
              disabled={!content}
              onClick={(event) => {
                event.stopPropagation();
                void navigator.clipboard.writeText(content).then(() => setCopied(true));
              }}
            >
              {copied ? <Check /> : <Copy />}
            </button>
            <button
              type="button"
              className="nodrag"
              aria-label={t('rework.canvas.node.expand')}
              title={t('rework.canvas.node.expand')}
              onClick={(event) => {
                event.stopPropagation();
                setPreviewOpen(true);
              }}
            >
              <Expand />
            </button>
          </>
        )}
        width={Math.max(
          isLinkMode ? LINK_RESIZE.minWidth : RESIZE.minWidth,
          Math.round(width ?? (isLinkMode ? LINK_DEFAULT_WIDTH : DEFAULT_WIDTH)),
        )}
        height={Math.max(
          isLinkMode ? LINK_RESIZE.minHeight : RESIZE.minHeight,
          Math.round(height ?? (isLinkMode ? LINK_DEFAULT_HEIGHT : DEFAULT_HEIGHT)),
        )}
        resize={isLinkMode ? LINK_RESIZE : RESIZE}
        bodyClassName="node-text relative"
      >
        {isLinkMode && !isEditing ? (
          hasLinkContent ? (
            <div
              data-testid="web-link-node-card"
              className="nowheel group relative flex h-full w-full flex-col overflow-hidden bg-[#141519] text-xs"
              onDoubleClick={(event) => {
                event.stopPropagation();
                setWebModalOpen(true);
              }}
            >
              {resolvedLinkPreviewImageUrl && !linkPreviewBroken ? (
                <img
                  src={resolvedLinkPreviewImageUrl}
                  alt={typeof data.linkTitle === 'string' ? data.linkTitle : linkUrlRaw}
                  className="h-full w-full object-cover object-top"
                  draggable={false}
                  onError={() => setLinkPreviewBroken(true)}
                />
              ) : (
                <div className="relative h-full w-full overflow-hidden bg-white">
                  <iframe
                    src={linkUrlRaw}
                    title={typeof data.linkTitle === 'string' && data.linkTitle.trim() ? data.linkTitle : linkUrlRaw}
                    sandbox="allow-scripts allow-same-origin"
                    referrerPolicy="no-referrer"
                    className="pointer-events-none h-[720px] w-[1280px] origin-top-left border-0 bg-white"
                    style={{ transform: 'scale(0.32)' }}
                  />
                </div>
              )}
              <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-between gap-2 bg-gradient-to-t from-black/90 via-black/65 to-transparent px-3 pb-2.5 pt-6 text-[11px] text-white/90">
                <div className="flex min-w-0 items-center gap-1.5">
                  <Link2 className="h-3 w-3 shrink-0 text-white/75" />
                  <span className="truncate font-medium">
                    {typeof data.linkTitle === 'string' && data.linkTitle.trim()
                      ? data.linkTitle
                      : (() => {
                          try { return new URL(linkUrlRaw).hostname; } catch { return linkUrlRaw; }
                        })()}
                  </span>
                </div>
                <span className="shrink-0 rounded bg-white/15 px-1.5 py-0.5 text-[10px] text-white/85">
                  双击全屏浏览
                </span>
              </div>
            </div>
          ) : (
            <div
              data-testid="web-link-empty-state"
              className="flex h-full w-full items-center justify-center text-[#7a7a7a]"
            >
              <Link2 className="h-6 w-6" />
            </div>
          )
        ) : isEditing ? (
          <textarea
            autoFocus
            value={draft.value}
            placeholder="双击开始编辑"
            className="nodrag nowheel node-text__editor"
            onChange={(event) => draft.set(event.target.value)}
            onBlur={() => {
              draft.flush();
              setIsEditing(false);
            }}
            onKeyDown={(event) => {
              event.stopPropagation();
              if (event.key === 'Escape' || ((event.metaKey || event.ctrlKey) && event.key === 'Enter')) {
                event.preventDefault();
                draft.flush();
                setIsEditing(false);
              }
            }}
          />
        ) : (
          <div
            className="nowheel node-text__view relative"
            onDoubleClick={(event) => {
              event.stopPropagation();
              if (isLongCollapsed) {
                setPreviewOpen(true);
              } else {
                setIsEditing(true);
              }
            }}
          >
            {content.trim() ? (
              <div className="node-markdown select-text">
                <ReactMarkdown remarkPlugins={[remarkGfm, remarkBreaks]}>
                  {isLongCollapsed ? `${content.slice(0, 2000)}\n\n...` : content}
                </ReactMarkdown>
                {isLongCollapsed ? (
                  <button
                    type="button"
                    className="nodrag mt-2 rounded bg-white/10 px-2 py-0.5 text-[11px] text-[#7ce8ef] hover:bg-white/15"
                    onClick={(e) => { e.stopPropagation(); setPreviewOpen(true); }}
                  >
                    仅展示部分内容，双击查看全文
                  </button>
                ) : null}
              </div>
            ) : (
              <p className="node-text__empty">双击开始编辑</p>
            )}
            {isStyleTag ? (
              <span
                data-testid="text-visual-style-pill"
                className="pointer-events-none absolute right-2.5 bottom-2.5 rounded-md bg-white/10 px-2 py-0.5 text-[11px] font-medium text-[#e0e0e0]"
              >
                画风
              </span>
            ) : null}
          </div>
        )}
      </NodeFrame>
      {selected && !isLinkMode && !isEditing ? (
        <div
          data-testid="text-node-bottom-composer"
          className="nodrag nowheel absolute left-1/2 top-[calc(100%+12px)] z-30 flex w-[min(460px,82vw)] -translate-x-1/2 flex-col gap-2 rounded-2xl border border-white/[0.1] bg-[#1f2024]/95 p-3 text-xs shadow-[0_16px_32px_rgba(0,0,0,0.45)] backdrop-blur-2xl"
          onClick={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
          onKeyDown={(event) => event.stopPropagation()}
        >
          <div className="flex items-start gap-2">
            <button
              type="button"
              data-testid="text-import-document-btn"
              title="导入本地文档（TXT / MD / DOCX / PDF）"
              aria-label="导入本地文档"
              className="grid size-7 shrink-0 place-items-center rounded-lg border border-white/[0.08] bg-white/[0.05] text-[#d4d4d8] transition-colors hover:bg-white/12 hover:text-white"
              onClick={() => void handlePickLocalDocument()}
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
            <textarea
              ref={aiPromptRef}
              aria-label="文本节点生成要求"
              value={aiPrompt}
              onChange={(event) => setAiPrompt(event.target.value)}
              onKeyDown={(event) => {
                if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                  event.preventDefault();
                  void handleGenerateTextWithAi();
                }
              }}
              placeholder={activePreset?.placeholder ?? '输入你的生成要求'}
              rows={2}
              className="thin-scrollbar min-h-[44px] min-w-0 flex-1 resize-none bg-transparent px-1 py-0.5 text-xs leading-5 text-[#f0f0f3] outline-none placeholder:text-[#7a7a82]"
            />
          </div>

          {aiError ? (
            <div role="alert" className="rounded-lg border border-red-500/30 bg-red-500/10 px-2.5 py-1 text-[11px] text-red-300">
              {aiError}
            </div>
          ) : null}

          <div className="relative flex items-center justify-between gap-2 pt-0.5">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                data-testid="text-preset-menu-trigger"
                aria-label="文本生成预设"
                aria-expanded={presetMenuOpen}
                className={`inline-flex h-7 items-center gap-1.5 rounded-lg border px-2 text-[11px] transition-colors ${
                  activePreset
                    ? 'border-[#00c1cd]/45 bg-[#00c1cd]/12 text-[#7ce8ef]'
                    : 'border-white/[0.08] bg-white/[0.05] text-[#c4c4cc] hover:bg-white/10 hover:text-white'
                }`}
                onClick={() => setPresetMenuOpen((open) => !open)}
              >
                <SlidersHorizontal className="h-3 w-3" />
                <span>{activePreset ? activePreset.label : '预设'}</span>
              </button>
              {activePreset ? (
                <button
                  type="button"
                  aria-label="清除当前预设"
                  className="grid size-6 place-items-center rounded-md text-[#8e8e93] hover:bg-white/10 hover:text-white"
                  onClick={() => setSelectedPresetId(null)}
                >
                  <X className="h-3 w-3" />
                </button>
              ) : null}
            </div>

            {presetMenuOpen ? (
              <div
                data-testid="text-preset-popover"
                className="absolute bottom-[calc(100%+8px)] left-0 z-40 flex w-[148px] flex-col gap-0.5 rounded-xl border border-white/12 bg-[#25262b] p-1.5 shadow-2xl"
              >
                {presets.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    className={`flex h-8 w-full items-center gap-2 rounded-lg px-2.5 text-left text-xs transition-colors ${
                      selectedPresetId === preset.id
                        ? 'bg-[#00c1cd]/15 font-medium text-[#7ce8ef]'
                        : 'text-[#e0e0e4] hover:bg-white/10'
                    }`}
                    onClick={() => {
                      setSelectedPresetId(preset.id);
                      setPresetMenuOpen(false);
                      aiPromptRef.current?.focus();
                    }}
                  >
                    <Sparkles className="h-3.5 w-3.5 shrink-0 opacity-80" />
                    <span>{preset.label}</span>
                  </button>
                ))}
                <div className="my-1 h-px bg-white/[0.08]" />
                <button
                  type="button"
                  className="flex h-8 w-full items-center gap-2 rounded-lg px-2.5 text-left text-xs text-[#c4c4cc] transition-colors hover:bg-white/10 hover:text-white"
                  onClick={() => {
                    setPresetMenuOpen(false);
                    void handlePickLocalDocument();
                  }}
                >
                  <FileUp className="h-3.5 w-3.5 shrink-0 opacity-80" />
                  <span>导入本地文档</span>
                </button>
              </div>
            ) : null}

            <div className="flex items-center gap-2.5">
              <span className="text-[11px] text-[#787880]">内容由AI生成，仅供参考</span>
              {activePreset?.id === 'drama-script' ? (
                <button type="button" className="composer-chip" disabled={aiGenerating || !aiPrompt.trim()}
                  onClick={() => void handleGenerateTextWithAi(true)}>原样保存剧本</button>
              ) : <NodeExecutionSkillPicker nodeId={id} />}
              <button
                type="button"
                aria-label="发送文本生成请求"
                disabled={aiGenerating || (!aiPrompt.trim() && !activePreset)}
                className="grid size-7 place-items-center rounded-lg bg-white text-[#111216] transition-opacity hover:opacity-90 disabled:bg-white/25 disabled:text-white/45"
                onClick={() => void handleGenerateTextWithAi()}
              >
                {aiGenerating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ArrowUp className="h-3.5 w-3.5" strokeWidth={2.5} />}
              </button>
            </div>
          </div>
        </div>
      ) : null}
      {selected && isLinkMode && !isEditing ? (
        <div
          data-testid="web-link-inline-url-bar"
          className="nodrag absolute left-1/2 top-[calc(100%+12px)] z-30 flex h-[38px] w-[min(360px,calc(100%-24px))] -translate-x-1/2 items-center gap-1 rounded-xl border border-white/[0.08] bg-[#262626]/90 p-1 text-xs shadow-[0_16px_24px_rgba(0,0,0,0.3)] backdrop-blur-2xl"
          onClick={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
        >
          <input
            aria-label="网页链接地址"
            value={urlInput}
            onChange={(event) => setUrlInput(event.target.value)}
            onKeyDown={(event) => {
              event.stopPropagation();
              if (event.key === 'Enter' && urlInput.trim()) {
                void commitLinkUrl(urlInput);
              }
            }}
            placeholder="在此输入网址"
            className="h-7 min-w-0 flex-1 rounded-lg border border-white/[0.06] bg-black/20 px-2.5 text-xs text-[#e0e0e0] outline-none placeholder:text-[#7a7a7a]"
          />
          <button
            type="button"
            aria-label="更新链接地址"
            disabled={!urlInput.trim()}
            className="grid size-7 shrink-0 place-items-center rounded-lg bg-white/90 text-[#101114] transition-opacity hover:bg-white disabled:bg-white/35"
            onClick={() => void commitLinkUrl(urlInput)}
          >
            <CornerDownLeft className="h-3.5 w-3.5" />
          </button>
        </div>
      ) : null}
      {pendingImportDoc ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="覆盖当前文本确认"
          data-testid="text-overwrite-confirm-dialog"
          className="nodrag nopan fixed inset-0 z-[1200] grid place-items-center bg-black/60"
          onClick={(e) => { e.stopPropagation(); setPendingImportDoc(null); }}
        >
          <div
            className="flex h-[168px] w-[300px] flex-col justify-between rounded-2xl border border-white/10 bg-[#262626] p-5 text-xs text-[#f5f5f5] shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex flex-col gap-2">
              <div className="text-sm font-semibold text-white">覆盖当前文本内容？</div>
              <p className="m-0 leading-5 text-[#aaaaaa]">
                导入「{pendingImportDoc.fileName}」将替换当前节点已有的正文内容。
              </p>
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                className="h-[30px] rounded-lg bg-[#363636] px-3.5 text-xs text-[#eeeeee] hover:brightness-110"
                onClick={() => setPendingImportDoc(null)}
              >
                取消
              </button>
              <button
                type="button"
                data-testid="text-overwrite-confirm-btn"
                className="h-[30px] rounded-lg bg-[#f5f5f5] px-3.5 text-xs font-semibold text-black hover:bg-white"
                onClick={() => applyImportedDoc(pendingImportDoc)}
              >
                确认覆盖
              </button>
            </div>
          </div>
        </div>
      ) : null}
      {webModalOpen && typeof document !== 'undefined' ? createPortal(
        <div
          role="dialog"
          aria-modal="true"
          aria-label="网页全屏浏览"
          data-testid="web-link-fullscreen-modal"
          className="nodrag nopan fixed inset-0 z-[1300] flex flex-col bg-[#121316]"
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.stopPropagation();
              void handleCloseWebModal();
            }
          }}
        >
          <div className="flex h-11 shrink-0 items-center gap-2 border-b border-white/[0.08] bg-[#1a1b1f] px-3 text-xs text-white/90">
            <button
              type="button"
              aria-label="后退"
              disabled={!nativeChildActive && historyIndex <= 0}
              className="grid size-7 place-items-center rounded-md text-white/80 hover:bg-white/10 disabled:opacity-35"
              onClick={() => {
                if (nativeChildActive) {
                  void import('@tauri-apps/api/core')
                    .then(({ invoke }) => invoke('control_embedded_web_preview', { action: 'back' }))
                    .catch(() => {});
                  return;
                }
                const nextIdx = Math.max(0, historyIndex - 1);
                setHistoryIndex(nextIdx);
                setUrlInput(urlHistory[nextIdx]);
                setActiveBrowserUrl(urlHistory[nextIdx]);
              }}
            >
              <ArrowLeft className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              aria-label="前进"
              disabled={!nativeChildActive && historyIndex >= urlHistory.length - 1}
              className="grid size-7 place-items-center rounded-md text-white/80 hover:bg-white/10 disabled:opacity-35"
              onClick={() => {
                if (nativeChildActive) {
                  void import('@tauri-apps/api/core')
                    .then(({ invoke }) => invoke('control_embedded_web_preview', { action: 'forward' }))
                    .catch(() => {});
                  return;
                }
                const nextIdx = Math.min(urlHistory.length - 1, historyIndex + 1);
                setHistoryIndex(nextIdx);
                setUrlInput(urlHistory[nextIdx]);
                setActiveBrowserUrl(urlHistory[nextIdx]);
              }}
            >
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              aria-label="刷新"
              className="grid size-7 place-items-center rounded-md text-white/80 hover:bg-white/10"
              onClick={() => {
                if (nativeChildActive) {
                  void import('@tauri-apps/api/core')
                    .then(({ invoke }) => invoke('control_embedded_web_preview', { action: 'reload' }))
                    .catch(() => setIframeReloadKey((k) => k + 1));
                  return;
                }
                setIframeReloadKey((k) => k + 1);
              }}
            >
              <RotateCw className="h-3.5 w-3.5" />
            </button>
            <input
              aria-label="全屏浏览器地址栏"
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void commitLinkUrl(urlInput);
              }}
              className="h-7 min-w-0 flex-1 rounded-lg border border-white/10 bg-black/30 px-3 font-mono text-[11px] text-white/90 outline-none focus:border-white/25"
            />
            {captureError && <span role="alert" className="text-red-400">{captureError}</span>}
            <button
              type="button"
              disabled={!nativeChildActive || capturePending}
              title={!nativeChildActive ? '需使用内置桌面网页视图截图' : undefined}
              className="flex h-7 shrink-0 items-center gap-1.5 rounded-lg border border-white/15 bg-white/10 px-2.5 text-xs font-medium text-white transition hover:bg-white/15 disabled:opacity-50"
              onClick={() => void captureToCanvas()}
            >
              <Camera className="h-3.5 w-3.5" />
              {capturePending ? '截图中...' : '截图到画布'}
            </button>
            <button
              type="button"
              aria-label="关闭全屏预览"
              className="grid size-7 shrink-0 place-items-center rounded-md text-white/75 hover:bg-white/10 hover:text-white"
              onClick={() => void handleCloseWebModal()}
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <div
            ref={browserHostRef}
            className="relative min-h-0 flex-1 w-full overflow-hidden bg-white"
          >
            {browserError ? (
              <div className="flex h-full w-full flex-col items-center justify-center gap-2 bg-[#18191d] p-4 text-center text-xs text-white/80">
                <span className="text-red-400">{browserError}</span>
                <button
                  type="button"
                  className="rounded-lg border border-white/15 bg-white/10 px-3 py-1 text-xs text-white hover:bg-white/15"
                  onClick={() => setIframeReloadKey((k) => k + 1)}
                >
                  重新加载内置浏览器
                </button>
              </div>
            ) : nativeChildActive || (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) ? (
              <div className="flex h-full w-full items-center justify-center bg-[#18191d] text-xs text-white/75">
                {nativeChildActive ? '内置 WebView2 浏览器已就绪' : '正在启动内置 WebView2 浏览器...'}
              </div>
            ) : loadingPreview && !previewHtml ? (
              <div className="flex h-full w-full items-center justify-center bg-[#18191d] text-xs text-white/75">
                正在加载网页内容...
              </div>
            ) : previewHtml ? (
              <iframe
                ref={browserFrameRef}
                key={`srcdoc:${activeBrowserUrl || linkUrlRaw || urlInput}:${iframeReloadKey}`}
                srcDoc={previewHtml}
                title="网页浏览预览"
                sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
                className="h-full w-full border-0 bg-white"
              />
            ) : (
              <iframe
                ref={browserFrameRef}
                key={`${activeBrowserUrl || linkUrlRaw || urlInput}:${iframeReloadKey}`}
                src={activeBrowserUrl || linkUrlRaw || urlInput}
                title="网页浏览预览"
                sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
                className="h-full w-full border-0 bg-white"
              />
            )}
          </div>
        </div>,
        document.body,
      ) : null}
      <TextPreviewModal
        open={previewOpen}
        title={t('rework.canvas.node.preview', { title })}
        mode="markdown"
        content={content}
        onClose={() => setPreviewOpen(false)}
      />
    </div>
  );
});

function CharacterAnnotationNode({ id, data, selected, width, height }: TextAnnotationNodeProps) {
  const [open, setOpen] = useState(false); const [error, setError] = useState('');
  const character = useCharacters().find((entry) => entry.id === data.characterId);
  useEffect(() => {
    let active = true;
    void refreshCharacterGraphReference(data).then(() => { if (active) { setError(''); useCanvasStore.setState((state) => ({ nodes: [...state.nodes] })); } }, (cause) => { if (active) setError(cause instanceof Error ? cause.message : String(cause)); });
    return () => { active = false; };
  }, [data.characterId, data.selectedOutfitId, data.revisionPolicy, data.revision, character]);
  useEffect(() => { const listener = (event: Event) => { if ((event as CustomEvent<{ nodeId: string }>).detail.nodeId === id) setOpen(true); }; window.addEventListener(CHARACTER_DETAILS_EVENT, listener); return () => window.removeEventListener(CHARACTER_DETAILS_EVENT, listener); }, [id]);
  const selectOutfit = (selectedOutfitId: string) => useCanvasStore.getState().updateNodeData(id, { selectedOutfitId });
  return <><NodeFrame type={CANVAS_NODE_TYPES.textAnnotation} selected={selected} icon={<IdCard />} title={String(data.displayName || character?.name || '角色卡')}
    onRename={(displayName) => useCanvasStore.getState().updateNodeData(id, { displayName })} width={Math.max(220, width || 320)} height={Math.max(240, height || 400)} resize={{ minWidth: 220, minHeight: 240, maxWidth: 1000, maxHeight: 1200 }}
    status={error ? { kind: 'error', label: error } : null} actions={<button type="button" className="nodrag" aria-label="角色资料" title="角色资料" onClick={() => setOpen(true)}><IdCard /></button>}>
    <CharacterCardContent characterId={data.characterId!} selectedOutfitId={data.selectedOutfitId} onSelectOutfit={selectOutfit} onOpenDetails={() => setOpen(true)} />
  </NodeFrame>{open && <CharacterDetailsDialog characterId={data.characterId!} selectedOutfitId={data.selectedOutfitId} onSelectOutfit={selectOutfit} onClose={() => setOpen(false)} />}</>;
}
export const TextAnnotationNode = memo((props: TextAnnotationNodeProps) => props.data.variant === 'character' && props.data.characterId ? <CharacterAnnotationNode {...props} /> : <PlainTextAnnotationNode {...props} />);
TextAnnotationNode.displayName = 'TextAnnotationNode';
