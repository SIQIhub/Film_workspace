import { useEffect, useState } from 'react';
import { ImageOff } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { resolveAsset } from '@/features/assets/application/assetCatalog';
import { AssetMedia } from '@/features/assets/ui/AssetMedia';
import type { AgentMediaOrigin } from '@/features/canvas/agent/domain/agentModel';
import { UiModal } from '@/components/ui';

export interface AgentAttachmentCardProps {
  name: string;
  previewSource?: string;
  assetId?: string;
  nodeId?: string;
  origin?: AgentMediaOrigin;
  missing?: boolean;
}

function usablePreviewSource(source?: string): string | undefined {
  if (!source) return undefined;
  const trimmed = source.trim();
  if (!trimmed || trimmed.startsWith('[redacted')) return undefined;
  return trimmed;
}

export function AgentAttachmentCard({
  name,
  previewSource,
  assetId,
  origin,
  missing = false,
}: AgentAttachmentCardProps) {
  const { t } = useTranslation();
  const [previewOpen, setPreviewOpen] = useState(false);
  const directSource = usablePreviewSource(previewSource);
  const [resolvedLibrarySource, setResolvedLibrarySource] = useState<string | undefined>(undefined);

  useEffect(() => {
    setResolvedLibrarySource(undefined);
    if (directSource || missing || !assetId) return;
    let cancelled = false;
    void resolveAsset(assetId).then((asset) => {
      if (cancelled || !asset || asset.kind !== 'image') return;
      const fallback = usablePreviewSource(asset.previewUrl || asset.source);
      if (fallback) setResolvedLibrarySource(fallback);
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [assetId, directSource, missing]);

  const effectiveSource = directSource ?? resolvedLibrarySource;

  return (
    <>
      <button
        type="button"
        data-testid="agent-attachment-card"
        className={`flex max-w-[220px] flex-col overflow-hidden rounded-lg border text-left text-[11px] transition-colors ${
          missing
            ? 'border-danger/30 bg-danger/5 text-danger'
            : 'border-[var(--line)] bg-surface text-text-muted hover:border-[var(--line-strong)]'
        }`}
        aria-label={missing ? t('canvasAgent.missingAttachmentNamed', { name }) : name}
        disabled={!effectiveSource || missing}
        onClick={() => setPreviewOpen(true)}
      >
        <span className="relative flex h-20 w-full min-w-[112px] items-center justify-center bg-[var(--hover)]">
          {effectiveSource && !missing ? (
            <AssetMedia kind="image" source={effectiveSource} alt={name} className="h-full w-full object-cover" />
          ) : (
            <ImageOff className="h-5 w-5 text-text-subtle" aria-hidden="true" />
          )}
          {origin ? (
            <span className="absolute left-1.5 top-1.5 rounded bg-surface/85 px-1.5 py-0.5 text-[9.5px] font-medium text-text-muted backdrop-blur-xs">
              {t(`canvasAgent.attachmentOrigin.${origin}`, { defaultValue: origin === 'canvas-asset' ? 'Canvas' : 'Upload' })}
            </span>
          ) : null}
        </span>
        <span className="truncate px-2 py-1.5 text-text-dark">{name}</span>
      </button>
      <UiModal isOpen={previewOpen} title={name} onClose={() => setPreviewOpen(false)} widthClassName="w-[min(900px,90vw)]">
        {effectiveSource ? <AssetMedia kind="image" source={effectiveSource} alt={name} className="max-h-[70vh] w-full object-contain" /> : null}
      </UiModal>
    </>
  );
}
