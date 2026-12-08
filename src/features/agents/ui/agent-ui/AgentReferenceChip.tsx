import {
  Clapperboard,
  Crosshair,
  Film,
  Image as ImageIcon,
  Link2,
  Music,
  Type,
  Users,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { AssetMedia } from '@/features/assets/ui/AssetMedia';
import { inferNodeKindLabel } from '@/features/agents/domain/agentToolPresentation';

export interface AgentReferenceChipProps {
  nodeId?: string;
  assetId?: string;
  title?: string;
  thumbUrl?: string;
  onLocate?: (nodeId: string) => void;
}

function TypeIcon({ nodeId }: { nodeId?: string }) {
  const id = nodeId ?? '';
  if (id.startsWith('image')) return <ImageIcon className="h-3 w-3" aria-hidden="true" />;
  if (id.startsWith('video')) return <Film className="h-3 w-3" aria-hidden="true" />;
  if (id.startsWith('audio')) return <Music className="h-3 w-3" aria-hidden="true" />;
  if (id.startsWith('character')) return <Users className="h-3 w-3" aria-hidden="true" />;
  if (id.startsWith('storyboard')) return <Clapperboard className="h-3 w-3" aria-hidden="true" />;
  if (id.startsWith('text')) return <Type className="h-3 w-3" aria-hidden="true" />;
  return <Link2 className="h-3 w-3" aria-hidden="true" />;
}

export function AgentReferenceChip({ nodeId, assetId: _assetId, title, thumbUrl, onLocate }: AgentReferenceChipProps) {
  const { t } = useTranslation();
  const kindLabel = nodeId ? inferNodeKindLabel(nodeId) : '资产';
  const displayTitle = title?.trim() || kindLabel;
  const content = (
    <>
      {thumbUrl ? (
        <AssetMedia kind="image" source={thumbUrl} alt="" className="h-5 w-5 shrink-0 rounded object-cover" />
      ) : (
        <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded bg-[#00c1cd]/12 text-[#00c1cd]" aria-hidden="true">
          <TypeIcon nodeId={nodeId} />
        </span>
      )}
      {nodeId && onLocate ? (
        <Crosshair className="h-3 w-3 shrink-0 text-accent" aria-hidden="true" />
      ) : null}
      <span className="min-w-0 truncate">
        <span className="text-text-subtle">{kindLabel}</span>
        <span className="text-text-dark"> · {displayTitle}</span>
      </span>
    </>
  );

  if (nodeId && onLocate) {
    return (
      <button
        type="button"
        className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-[var(--line)] bg-[var(--hover)] px-1.5 py-0.5 text-[11px] text-text-muted transition-colors hover:border-accent/50 hover:text-text-dark"
        title={displayTitle}
        aria-label={t('canvasAgent.locateReference', {
          defaultValue: `定位 ${displayTitle}`,
          label: displayTitle,
        })}
        onClick={() => onLocate(nodeId)}
      >
        {content}
      </button>
    );
  }

  return (
    <span
      className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-[var(--line)] bg-[var(--hover)] px-1.5 py-0.5 text-[11px] text-text-muted"
      title={displayTitle}
    >
      {content}
    </span>
  );
}
