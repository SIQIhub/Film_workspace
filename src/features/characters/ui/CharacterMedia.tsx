import { useEffect, useState } from 'react';
import { ImageOff } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { AssetMedia } from '@/features/assets/ui/AssetMedia';
import { resolveAsset, type AssetRecord } from '@/features/assets/application/assetCatalog';
/** Character records own catalog ids, not display URLs. Resolve before rendering any media. */
export function CharacterMedia({ assetId, kind = 'image', className = '' }: {
  assetId?: string; kind?: 'image' | 'audio'; className?: string;
}) {
  const { t } = useTranslation();
  const [resolved, setResolved] = useState<{ id: string; asset: AssetRecord | null; error?: string } | null>(null);
  useEffect(() => {
    if (!assetId) return;
    let active = true;
    void resolveAsset(assetId).then(
      asset => { if (active) setResolved({ id: assetId, asset }); },
      (cause: unknown) => { if (active) setResolved({ id: assetId, asset: null, error: cause instanceof Error ? cause.message : String(cause) }); },
    );
    return () => { active = false; };
  }, [assetId]);
  if (!assetId) return <span className={`flex items-center justify-center bg-[var(--hover)] text-text-subtle ${className}`}><ImageOff className="h-6 w-6" aria-label={t('characters.noImage')} /></span>;
  if (resolved?.id !== assetId) return <span className={`block animate-pulse bg-[var(--hover)] ${className}`} aria-label={t('common.loading')} />;
  if (!resolved.asset) return <span role="alert" className={`flex items-center justify-center bg-[var(--hover)] p-2 text-xs text-danger ${className}`} title={resolved.error}>{t('characters.errors.assetNotFound')}</span>;
  return <AssetMedia kind={kind} source={kind === 'image' ? resolved.asset.previewUrl || resolved.asset.source : resolved.asset.source}
    alt={resolved.asset.name} controls={kind === 'audio'} className={className} draggable={false} />;
}

