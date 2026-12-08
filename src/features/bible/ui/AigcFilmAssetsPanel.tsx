import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Box,
  MapPin,
  SendToBack,
  Sparkles,
  Square,
  Upload,
  UserRound,
  Volume2,
} from 'lucide-react';
import { UiButton, UiChipButton, UiSelect } from '@/components/ui';
import { AssetMedia } from '@/features/assets/ui/AssetMedia';
import { persistAssetBlob } from '@/features/assets/application/assetMediaStorage';
import { ProjectLibraryDialog } from '@/features/library/ui/ProjectLibraryDialog';
import { upsertBibleEntry } from '../bibleStore';
import { useChannelStore } from '@/features/channels/store/channelStore';
import {
  buildAigcFilmAssetUnits,
  declaredVoiceSelectionId,
  listDeclaredChannelVoices,
  seedStarterAigcFilmAssets,
  useAigcFilmAssetsStore,
  type AigcFilmUnitKind,
} from '../aigcFilmAssetsModel';
import type { BibleEntry } from '../types';

type UnitFilter = 'all' | AigcFilmUnitKind;

export interface AigcFilmAssetsPanelProps {
  readonly entries: readonly BibleEntry[];
  readonly onEntriesChanged?: () => Promise<unknown> | void;
  readonly compact?: boolean;
}

export function AigcFilmAssetsPanel({
  entries,
  onEntriesChanged,
  compact = false,
}: AigcFilmAssetsPanelProps) {
  const overrides = useAigcFilmAssetsStore((state) => state.overrides);
  const setUnitOverride = useAigcFilmAssetsStore((state) => state.setUnitOverride);
  const [unitFilter, setUnitFilter] = useState<UnitFilter>('all');
  const [playingUnitId, setPlayingUnitId] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  useEffect(() => () => audioRef.current?.pause(), []);
  const [reuseIds, setReuseIds] = useState<string[]>([]);
  const [statusNotice, setStatusNotice] = useState<string>('');
  const [seeding, setSeeding] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const uploadTargetRef = useRef<{ id: string; kind: 'image' | 'audio' } | null>(null);
  const pickMedia = (id: string, kind: 'image' | 'audio') => {
    const element = fileInputRef.current;
    if (!element) return;
    uploadTargetRef.current = { id, kind };
    element.accept = kind + '/*';
    element.click();
  };

  const channels = useChannelStore((state) => state.channels);
  const declaredVoices = useMemo(() => listDeclaredChannelVoices(channels), [channels]);
  const allUnits = useMemo(
    () => buildAigcFilmAssetUnits(entries, overrides, declaredVoices),
    [declaredVoices, entries, overrides],
  );

  const visibleUnits = useMemo(
    () => (unitFilter === 'all' ? allUnits : allUnits.filter((u) => u.kind === unitFilter)),
    [allUnits, unitFilter],
  );

  const handleSeedExamples = async () => {
    setSeeding(true);
    try {
      await seedStarterAigcFilmAssets();
      await onEntriesChanged?.();
      setStatusNotice('已生成角色单元、场景单元与道具单元标准资产组。');
    } finally {
      setSeeding(false);
    }
  };

  return (
    <section
      className="rounded-[20px] border border-[var(--line-strong)] bg-surface/90 p-4 font-sans sm:p-5"
      data-testid="aigc-film-assets-panel"
      aria-label="AI 成片资产组 (aigc-film-assets)"
    >
      <input
        ref={fileInputRef}
        type="file"
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          const target = uploadTargetRef.current;
          const entry = entries.find(item => item.id === target?.id);
          event.target.value = '';
          if (!file || !entry || !target) return;
          if (!file.type.startsWith(target.kind + '/')) { setStatusNotice('所选文件类型不符合该槽位。'); return; }
          void persistAssetBlob(file).then(async (source) => {
            const { imageUrl: _image, audioUrl: _audio, ...metadata } = entry;
            await upsertBibleEntry({ ...metadata, [target.kind === 'image' ? 'imageUrl' : 'audioUrl']: source });
            await onEntriesChanged?.();
            setStatusNotice('已保存素材。');
          }).catch(error => setStatusNotice(error instanceof Error ? error.message : String(error)));
        }}
      />

      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="inline-flex h-6 w-6 items-center justify-center rounded-lg bg-[#00c1cd]/15 text-[#00c1cd]">
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
            </span>
            <h2 className="text-sm font-semibold text-text-dark">
              AI 成片资产组 (aigc-film-assets)
            </h2>
            <span className="rounded-full bg-[var(--hover)] px-2 py-0.5 font-mono text-[10.5px] text-text-muted">
              {allUnits.length} 组
            </span>
          </div>
          <p className="mt-1 text-xs text-text-muted">
            标准资产三单元结构：角色单元（设定卡 + 形象图 + 音色试听）、场景单元（无人场景图）、道具单元（独立道具图）
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {allUnits.length === 0 ? (
            <UiButton
              type="button"
              variant="secondary"
              size="sm"
              loading={seeding}
              onClick={() => void handleSeedExamples()}
            >
              一键生成示例资产组
            </UiButton>
          ) : (
            <UiButton
              type="button"
              variant="secondary"
              size="sm"
              className="gap-1.5 text-xs"
              onClick={() => setReuseIds(visibleUnits.map(unit => unit.bibleEntryId))}
            >
              <SendToBack className="h-3.5 w-3.5" />
              全部铺设到画布
            </UiButton>
          )}
        </div>
      </header>

      <div className="mt-3 flex flex-wrap items-center gap-1.5" role="group" aria-label="成片资产单元类型筛选">
        {([
          ['all', `全部单元 (${allUnits.length})`],
          ['character', `角色单元 (${allUnits.filter((u) => u.kind === 'character').length})`],
          ['scene', `场景单元 (${allUnits.filter((u) => u.kind === 'scene').length})`],
          ['prop', `道具单元 (${allUnits.filter((u) => u.kind === 'prop').length})`],
        ] as const).map(([key, label]) => (
          <UiChipButton
            key={key}
            active={unitFilter === key}
            onClick={() => setUnitFilter(key)}
          >
            {label}
          </UiChipButton>
        ))}
      </div>

      {statusNotice ? (
        <p role="status" className="mt-2.5 text-xs text-[#00c1cd]">
          {statusNotice}
        </p>
      ) : null}

      {visibleUnits.length === 0 ? (
        <div className="mt-4 rounded-2xl border border-dashed border-[var(--line)] px-4 py-8 text-center text-xs text-text-muted">
          当前筛选下暂无角色/场景/道具条目。可在上方登记设定条目，或点击「一键生成示例资产组」立即体验。
        </div>
      ) : (
        <div className="mt-4 grid grid-cols-1 gap-3.5">
          {visibleUnits.map((unit) => (
            <article
              key={unit.id}
              data-testid={`aigc-unit-${unit.kind}`}
              className="flex min-w-0 flex-col gap-3 rounded-[18px] border border-[var(--line-strong)] bg-surface/85 p-3.5 shadow-xs"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-[#00c1cd]/40 bg-[#00c1cd]/12 px-2.5 py-0.5 text-[11px] font-medium text-[#00c1cd]">
                    {unit.kind === 'character' ? (
                      <>
                        <UserRound className="h-3 w-3 shrink-0" aria-hidden="true" />
                        角色单元
                      </>
                    ) : unit.kind === 'scene' ? (
                      <>
                        <MapPin className="h-3 w-3 shrink-0" aria-hidden="true" />
                        场景单元
                      </>
                    ) : (
                      <>
                        <Box className="h-3 w-3 shrink-0" aria-hidden="true" />
                        道具单元
                      </>
                    )}
                  </span>
                  <h3 className="min-w-0 truncate text-sm font-semibold text-text-dark">{unit.label}</h3>
                </div>

                <UiButton
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 shrink-0 gap-1 whitespace-nowrap px-2 text-[11px]"
                  onClick={() => setReuseIds([unit.bibleEntryId])}
                >
                  <SendToBack className="h-3 w-3" />
                  铺设到画布
                </UiButton>
              </div>

              {unit.kind === 'character' ? (
                <div className={`grid gap-2.5 ${compact ? 'grid-cols-1' : 'grid-cols-1 md:grid-cols-3'}`}>
                  <div className="flex min-w-0 flex-col justify-between rounded-xl border border-[var(--line)] bg-elevated/70 p-2.5">
                    <div>
                      <div className="text-[10.5px] font-semibold text-text-subtle">设定档案卡</div>
                      <p className="mt-1.5 line-clamp-4 text-xs leading-5 text-text-dark">
                        {unit.description}
                      </p>
                    </div>
                    {unit.tags.length > 0 ? (
                      <div className="mt-2 flex flex-wrap gap-1">
                        {unit.tags.slice(0, 3).map((tag) => (
                          <span key={tag} className="whitespace-nowrap rounded bg-[var(--hover)] px-1.5 py-0.5 text-[10px] text-text-muted">
                            {tag}
                          </span>
                        ))}
                      </div>
                    ) : null}
                  </div>

                  <div className="flex min-w-0 flex-col justify-between rounded-xl border border-[var(--line)] bg-elevated/70 p-2">
                    <div className="relative aspect-[4/3] overflow-hidden rounded-lg bg-black/30">
                      {unit.imageUrl ? (
                        <AssetMedia kind="image"
                          source={unit.imageUrl}
                          alt={`角色形象 · ${unit.label}`}
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <div className="flex h-full items-center justify-center px-2 text-center text-[11px] text-text-muted">尚未生成形象</div>
                      )}
                    </div>
                    <button
                      type="button"
                      className="mt-1.5 inline-flex items-center justify-center gap-1 whitespace-nowrap rounded-md py-1 text-[11px] text-text-muted hover:bg-[var(--hover)] hover:text-text-dark"
                      onClick={() => pickMedia(unit.bibleEntryId, 'image')}
                    >
                      <Upload className="h-3 w-3 shrink-0" />
                      更换形象图
                    </button>
                  </div>

                  <div className="flex min-w-0 flex-col justify-between rounded-xl border border-[var(--line)] bg-elevated/70 p-2.5">
                    <div>
                      <div className="flex items-center justify-between gap-1 text-[10.5px] font-semibold text-text-subtle">
                        <span>音色试听卡</span>
                        <Volume2 className="h-3 w-3 text-[#00c1cd]" aria-hidden="true" />
                      </div>
                      <UiSelect
                        aria-label={`${unit.label} 音色预设`}
                        value={unit.voicePresetId ?? ''}
                        disabled={declaredVoices.length === 0}
                        className="mt-1.5 h-7 w-full text-[11px]"
                        onChange={(e) =>
                          setUnitOverride(unit.bibleEntryId, { voicePresetId: e.target.value })
                        }
                      >
                        {declaredVoices.length === 0 ? (
                          <option value="">当前音频渠道未声明音色</option>
                        ) : declaredVoices.map((voice) => (
                          <option key={declaredVoiceSelectionId(voice)} value={declaredVoiceSelectionId(voice)}>
                            {voice.label}
                          </option>
                        ))}
                      </UiSelect>
                      <p className="mt-1.5 line-clamp-2 text-[11px] leading-4 text-text-muted">
                        {unit.voiceSampleLine}
                      </p>
                    </div>

                    <div
                      onPlayingCapture={() => setPlayingUnitId(unit.id)}
                      onPauseCapture={() => setPlayingUnitId(id => id === unit.id ? null : id)}
                      onEndedCapture={() => setPlayingUnitId(id => id === unit.id ? null : id)}
                    >
                      {unit.audioDataUrl ? <AssetMedia kind="audio" source={unit.audioDataUrl} />
                        : <p className="mt-2 text-xs text-text-muted">尚无可试听的音频</p>}
                      <button
                        type="button"
                        data-testid={`voice-preview-btn-${unit.bibleEntryId}`}
                        aria-pressed={playingUnitId === unit.id}
                        disabled={!unit.audioDataUrl}
                        className={`mt-2 inline-flex min-h-8 w-full items-center justify-center gap-1.5 rounded-lg border px-2 text-xs font-medium transition-colors ${
                          playingUnitId === unit.id
                            ? 'border-[#00c1cd] bg-[#00c1cd]/18 text-[#00c1cd]'
                            : 'border-[var(--line-strong)] bg-surface text-text-dark hover:border-[#00c1cd]/50'
                        }`}
                        onClick={event => {
                          const audio = event.currentTarget.parentElement?.querySelector('audio');
                          if (!audio) return;
                          if (!audio.paused) { audio.pause(); audio.currentTime = 0; return; }
                          audioRef.current?.pause();
                          audioRef.current = audio;
                          void audio.play().catch(error => setStatusNotice(String(error)));
                        }}
                      >
                        {playingUnitId === unit.id ? <><Square className="h-3 w-3 fill-current" />停止试听</>
                          : <><Volume2 className="h-3.5 w-3.5 text-[#00c1cd]" />试听音色</>}
                      </button>
                    </div>
                    <UiButton size="sm" variant="ghost" icon={<Upload />} onClick={() => pickMedia(unit.bibleEntryId, 'audio')}>更换试听音频</UiButton>
                  </div>
                </div>
              ) : (
                <div className={`grid gap-3 ${compact ? 'grid-cols-1' : 'grid-cols-1 md:grid-cols-[200px_minmax(0,1fr)]'}`}>
                  <div className="relative aspect-[16/10] overflow-hidden rounded-xl border border-[var(--line)] bg-black/30">
                    {unit.imageUrl ? (
                      <AssetMedia kind="image"
                        source={unit.imageUrl}
                        alt={`${unit.kind === 'scene' ? '无人场景图' : '独立道具图'} · ${unit.label}`}
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <div className="flex h-full items-center justify-center px-3 text-center text-[11px] text-text-muted">尚未生成预览</div>
                    )}
                    <span className="absolute left-2 top-2 whitespace-nowrap rounded-md bg-black/65 px-1.5 py-0.5 text-[10px] font-medium text-white backdrop-blur-xs">
                      {unit.kind === 'scene' ? '无人空镜图' : '独立道具图'}
                    </span>
                  </div>
                  <div className="flex min-w-0 flex-col justify-between">
                    <div>
                      <p className="text-xs leading-5 text-text-dark">{unit.description}</p>
                      {unit.tags.length > 0 ? (
                        <div className="mt-2 flex flex-wrap gap-1">
                          {unit.tags.map((tag) => (
                            <span key={tag} className="whitespace-nowrap rounded bg-[var(--hover)] px-1.5 py-0.5 text-[10px] text-text-muted">
                              {tag}
                            </span>
                          ))}
                        </div>
                      ) : null}
                    </div>
                    <div className="mt-2 flex justify-end">
                      <button
                        type="button"
                        className="inline-flex items-center gap-1 whitespace-nowrap rounded-md px-2 py-1 text-[11px] text-text-muted hover:bg-[var(--hover)] hover:text-text-dark"
                        onClick={() => pickMedia(unit.bibleEntryId, 'image')}
                      >
                        <Upload className="h-3 w-3 shrink-0" />
                        {unit.kind === 'scene' ? '更换无人场景图' : '更换独立道具图'}
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </article>
          ))}
        </div>
      )}
      {reuseIds.length > 0 && <ProjectLibraryDialog action={{ kind: 'bible', entryIds: reuseIds }} onClose={() => setReuseIds([])} />}
    </section>
  );
}
