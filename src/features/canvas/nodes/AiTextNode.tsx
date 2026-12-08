import { memo, useEffect, useMemo, useState } from 'react';
import type { NodeProps } from '@xyflow/react';
import { Bug, FileText, LayoutGrid, Loader2, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import ReactMarkdown from 'react-markdown';
import remarkBreaks from 'remark-breaks';
import remarkGfm from 'remark-gfm';

import { useTextNodePresets } from '@/features/canvas/application/prompts/productionPrompts';
import { normalizeNodeTextPreset } from '@/features/canvas/application/nodeSkillRunner';
import { NodeExecutionSkillPicker } from '@/features/canvas/composer/NodeExecutionSkillPicker';
import { CANVAS_NODE_TYPES, type AiTextNodeData } from '@/features/canvas/domain/canvasNodes';
import { resolveNodeDisplayName } from '@/features/canvas/domain/nodeDisplay';
import { collectAiTextInputs, computeAiTextInputHash } from '@/features/canvas/application/aiText/helpers';
import { useChatModelCatalog } from '@/features/canvas/application/chatModelCatalog';
import { NodeComposer } from '@/features/canvas/composer/NodeComposer';
import { ModelPickerChip } from '@/features/canvas/composer/ModelPicker';
import { PayloadPreviewDialog } from '@/features/canvas/composer/PayloadPreviewDialog';
import { useNodeReferences } from '@/features/canvas/composer/useNodeReferences';
import { usePromptDraft } from '@/features/canvas/composer/usePromptDraft';
import { GeneratorFace } from '@/features/canvas/ui/GeneratorFace';
import { NodeVersionSelect } from '@/features/canvas/ui/NodeVersionSelect';
import { NodeFrame, resolveNodeBox, type NodeFrameStatus } from '@/features/canvas/ui/NodeFrame';
import { useCanvasStore } from '@/stores/canvasStore';
import { useSettingsStore } from '@/stores/settingsStore';



type AiTextNodeProps = NodeProps & {
  id: string;
  data: AiTextNodeData;
  selected?: boolean;
};

const RESIZE = { minWidth: 300, minHeight: 180, maxWidth: 1200, maxHeight: 1000 } as const;
const LEGACY_TEXT_AGENT_NOTICE_STORAGE_KEY = 'storyboard:legacy-text-agent-retirement-notice:v1';

/** Text generator: streams and renders generated text in-place (or to jsonCard when configured). */
export const AiTextNode = memo(({ id, data, selected = false, width, height }: AiTextNodeProps) => {
  const { t } = useTranslation();
  const updateNodeData = useCanvasStore((state) => state.updateNodeData);
  const showPayloadPreview = useSettingsStore((state) => state.showNodePayloadPreview);
  const catalog = useChatModelCatalog();
  const draft = usePromptDraft(id, 'prompt', data.prompt ?? '');
  const references = useNodeReferences(id);
  const [payloadOpen, setPayloadOpen] = useState(false);
  const [legacyNotice, setLegacyNotice] = useState(false);
  const [presetMenuOpen, setPresetMenuOpen] = useState(false);
  const [promptFocusRequest, setPromptFocusRequest] = useState(0);

  const entry = catalog.find((candidate) => candidate.id === data.model)
    ?? catalog.find((candidate) => candidate.providerId === data.providerId && candidate.usable)
    ?? catalog.find((candidate) => candidate.usable)
    ?? null;

  const presets = useTextNodePresets();
  const activePreset = useMemo(() => {
    const canonicalId = normalizeNodeTextPreset(data.textPresetKind);
    return presets.find((item) => item.id === canonicalId) ?? null;
  }, [data.textPresetKind, presets]);

  const stale = useMemo(() => {
    if (!data.lastRunInputHash) return false;
    const { nodes, edges } = useCanvasStore.getState();
    const hash = computeAiTextInputHash({
      providerId: entry?.providerId ?? data.providerId ?? null,
      model: entry?.id ?? data.model,
      agentPrompt: activePreset?.id ?? '',
      userPrompt: draft.value,
      parts: collectAiTextInputs(id, nodes, edges),
    });
    return hash !== data.lastRunInputHash;
  }, [activePreset?.id, data.lastRunInputHash, data.model, data.providerId, draft.value, entry, id, references.all]);

  useEffect(() => {
    if (!data.agentId) return;
    try {
      if (window.localStorage.getItem(LEGACY_TEXT_AGENT_NOTICE_STORAGE_KEY)) return;
      window.localStorage.setItem(LEGACY_TEXT_AGENT_NOTICE_STORAGE_KEY, 'shown');
    } catch {
      // ignore storage errors
    }
    setLegacyNotice(true);
  }, [data.agentId]);

  const isGenerating = data.isGenerating === true;
  const startedAt = typeof data.generationStartedAt === 'number' ? data.generationStartedAt : null;
  const inPlaceText = (typeof data.content === 'string' && data.content.trim())
    || (typeof data.rawContent === 'string' && data.rawContent.trim())
    || (typeof data.streamPreview === 'string' && data.streamPreview.trim())
    || '';

  const textCount = references.all.filter((reference) => reference.kind === 'text').length;
  const imageCount = references.all.filter((reference) => reference.kind === 'image').length;
  const badge = textCount || imageCount
    ? [textCount ? t('node.aiText.textInputCount', { count: textCount }) : null, imageCount ? t('node.aiText.imageInputCount', { count: imageCount }) : null]
      .filter(Boolean).join(' · ')
    : null;

  const status: NodeFrameStatus | null = isGenerating
    ? { kind: 'generating', startedAt }
    : data.lastError
      ? { kind: 'error', label: data.lastError }
      : legacyNotice
        ? { kind: 'attention', label: t('node.aiText.legacyAgentNotice') }
        : stale
          ? { kind: 'attention', label: t('node.aiText.staleResult') }
          : null;

  return (
    <>
      <NodeFrame
        type={CANVAS_NODE_TYPES.aiText}
        selected={selected}
        icon={<FileText />}
        title={resolveNodeDisplayName(CANVAS_NODE_TYPES.aiText, data)}
        onRename={(displayName) => updateNodeData(id, { displayName })}
        status={status}
        badges={selected && <NodeVersionSelect nodeId={id} kind="text" />}
        actions={showPayloadPreview ? (
          <button
            type="button"
            className="nodrag"
            aria-label={t('node.aiText.payloadDebug')}
            title={t('node.aiText.payloadDebug')}
            onClick={(event) => {
              event.stopPropagation();
              setPayloadOpen(true);
            }}
          >
            <Bug />
          </button>
        ) : null}
        variant="media"
        {...resolveNodeBox(CANVAS_NODE_TYPES.aiText, width, height, RESIZE)}
        resize={RESIZE}
      >
        <div className="relative h-full w-full overflow-hidden">
          {inPlaceText ? (
            <div className="nowheel thin-scrollbar h-full w-full overflow-y-auto p-3.5 text-xs leading-5 text-[#e6e6eb]">
              <div className="node-markdown select-text">
                <ReactMarkdown remarkPlugins={[remarkGfm, remarkBreaks]}>
                  {inPlaceText}
                </ReactMarkdown>
              </div>
            </div>
          ) : (
            <GeneratorFace
              kind="text"
              generating={isGenerating}
              badge={badge}
              caption={isGenerating ? '文本生成中...' : (draft.value.trim() ? draft.value : undefined)}
            />
          )}
          {isGenerating && !inPlaceText ? (
            <div className="pointer-events-none absolute inset-0 z-20 flex flex-col items-center justify-center gap-2 bg-black/55 backdrop-blur-[1px]">
              <Loader2 className="size-5 animate-spin text-[#00c1cd]" />
              <span className="text-xs text-white">文本生成中...</span>
            </div>
          ) : null}
        </div>
      </NodeFrame>
      <NodeComposer
        nodeId={id}
        open={selected}
        draft={draft}
        placeholder={activePreset ? activePreset.placeholder : '输入你的生成要求'}
        promptFocusRequest={promptFocusRequest}
        useCompactHeader
        params={(
          <div className="relative flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              aria-label="文本生成预设"
              title="文本生成预设"
              data-testid="text-preset-menu-trigger"
              className="composer-chip"
              onClick={() => setPresetMenuOpen((open) => !open)}
            >
              <LayoutGrid className="size-3.5" />
              {!activePreset ? <span className="composer-chip__text">预设</span> : null}
            </button>
            {activePreset ? (
              <span
                data-testid="text-preset-active-chip"
                className="inline-flex items-center gap-1 rounded-full border border-white/15 bg-white/10 px-2.5 py-0.5 text-[11px] font-medium text-white/95"
              >
                <span>{activePreset.label}</span>
                <button
                  type="button"
                  aria-label={`移除预设 ${activePreset.label}`}
                  className="rounded-full p-0.5 text-white/60 hover:bg-white/10 hover:text-white"
                  onClick={() => updateNodeData(id, { textPresetKind: undefined })}
                >
                  <X className="size-3" />
                </button>
              </span>
            ) : null}
            <ModelPickerChip
              options={catalog.map((candidate) => ({
                id: candidate.id,
                group: candidate.providerLabel,
                label: candidate.modelLabel,
                usable: candidate.usable,
                hint: candidate.notReadyReason,
              }))}
              value={entry?.id ?? null}
              onChange={(model) => {
                const picked = catalog.find((candidate) => candidate.id === model);
                if (picked) updateNodeData(id, { model: picked.id, providerId: picked.providerId });
              }}
            />
            {activePreset?.id !== 'drama-script' && <NodeExecutionSkillPicker nodeId={id} />}
            {presetMenuOpen ? (
              <div
                role="menu"
                aria-label="文本生成预设菜单"
                data-testid="text-preset-menu"
                className="nodrag nopan absolute bottom-10 left-0 z-30 flex w-64 flex-col gap-1 rounded-xl border border-border/70 bg-[var(--surface-elevated,#1f1f23)] p-2 text-xs shadow-xl"
              >
                {presets.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    role="menuitem"
                    className={`flex flex-col items-start gap-0.5 rounded-lg px-2.5 py-1.5 text-left transition ${
                      activePreset?.id === item.id ? 'bg-white/15' : 'hover:bg-white/10'
                    }`}
                    onClick={() => {
                      updateNodeData(id, { textPresetKind: item.id });
                      setPresetMenuOpen(false);
                      setPromptFocusRequest(value => value + 1);
                    }}
                  >
                    <span className="font-semibold text-white">{item.label}</span>
                    <span className="text-[11px] text-text-muted">{item.subtitle}</span>
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        )}
      />
      <PayloadPreviewDialog nodeId={id} open={payloadOpen} onClose={() => setPayloadOpen(false)} />
    </>
  );
});

AiTextNode.displayName = 'AiTextNode';
