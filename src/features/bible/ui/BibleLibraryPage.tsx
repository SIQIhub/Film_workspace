import { useCallback, useEffect, useMemo, useState } from 'react';
import { BookMarked, Plus, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { UiButton, UiChipButton, UiConfirm, UiField, UiInput, UiSelect, UiTextArea } from '@/components/ui';
import { deleteBibleEntry, listBibleEntries, upsertBibleEntry } from '../bibleStore';
import type { BibleEntry, BibleEntryKind } from '../types';
import { AigcFilmAssetsPanel } from './AigcFilmAssetsPanel';
import { ProjectLibraryDialog } from '@/features/library/ui/ProjectLibraryDialog';
import { useProjectStore } from '@/stores/projectStore';

type KindFilter = 'all' | BibleEntryKind;
const KINDS: BibleEntryKind[] = ['world', 'character', 'scene', 'prop', 'other'];
const KIND_TABS: KindFilter[] = ['all', ...KINDS];

type Draft = { kind: BibleEntryKind; title: string; body: string; tags: string };

const emptyDraft = (kind: BibleEntryKind = 'world'): Draft => ({ kind, title: '', body: '', tags: '' });

export function BibleLibraryPage() {
  const { t } = useTranslation();
  const [entries, setEntries] = useState<BibleEntry[]>([]);
  const [filter, setFilter] = useState<KindFilter>('all');
  const [selectedEntry, setSelectedEntry] = useState<BibleEntry | null>(null);
  const [draft, setDraft] = useState<Draft>(() => emptyDraft());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [deleting, setDeleting] = useState<BibleEntry | null>(null);
  const [showFilmAssetsView, setShowFilmAssetsView] = useState(false);
  const [reusing, setReusing] = useState<string | null>(null);
  const projects = useProjectStore(state => state.projects);

  const refresh = useCallback(async (kind?: BibleEntryKind) => {
    const loaded = await listBibleEntries(kind);
    setEntries(loaded);
    return loaded;
  }, []);

  useEffect(() => {
    let cancelled = false;
    void listBibleEntries(filter === 'all' ? undefined : filter).then(
      (loaded) => {
        if (!cancelled) setEntries(loaded);
      },
      (cause: unknown) => {
        if (!cancelled) setError(cause instanceof Error ? cause.message : String(cause));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [filter]);

  const visible = useMemo(
    () => [...(filter === 'all' ? entries : entries.filter((entry) => entry.kind === filter))]
      .sort((a, b) => b.updatedAt - a.updatedAt),
    [entries, filter],
  );

  const select = (entry: BibleEntry | null, defaultKind: BibleEntryKind = filter === 'all' ? 'world' : filter) => {
    if (!entry) {
      setSelectedEntry(null);
      setDraft(emptyDraft(defaultKind));
      return;
    }
    setSelectedEntry(entry);
    setDraft({
      kind: entry.kind,
      title: entry.title,
      body: entry.body,
      tags: entry.tags.join(', '),
    });
  };

  const save = async () => {
    const title = draft.title.trim();
    if (!title) return;
    setBusy(true);
    setError('');
    try {
      const saved = await upsertBibleEntry({
        id: selectedEntry?.id,
        kind: draft.kind,
        title,
        body: draft.body,
        tags: draft.tags.split(/[,，]/).map((tag) => tag.trim()).filter(Boolean),
      });
      const nextFilter = filter !== 'all' && filter !== saved.kind ? saved.kind : filter;
      if (nextFilter !== filter) setFilter(nextFilter);
      await refresh(nextFilter === 'all' ? undefined : nextFilter);
      select(saved);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const confirmDelete = async () => {
    if (!deleting) return;
    setBusy(true);
    setError('');
    try {
      await deleteBibleEntry(deleting.id);
      if (selectedEntry?.id === deleting.id) select(null);
      await refresh(filter === 'all' ? undefined : filter);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
      setDeleting(null);
    }
  };

  return (
    <div className="studio-page ui-scrollbar h-full overflow-y-auto px-6 py-8 sm:px-10">
      <div className="mx-auto max-w-[1180px] space-y-5">
        <header className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-text-dark">{t('rework.bible.title')}</h1>
            <p className="mt-1 max-w-2xl text-xs leading-5 text-text-muted">{t('rework.bible.subtitle')}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <UiButton
              type="button"
              variant={showFilmAssetsView ? 'primary' : 'secondary'}
              aria-pressed={showFilmAssetsView}
              onClick={() => setShowFilmAssetsView((v) => !v)}
            >
              AI 成片资产组 (aigc-film-assets)
            </UiButton>
            <UiButton variant="primary" icon={<Plus />} disabled={busy} onClick={() => select(null)}>
              {t('rework.bible.newEntry')}
            </UiButton>
          </div>
        </header>

        <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label={t('rework.bible.kindFilter')}>
          {KIND_TABS.map((kind) => (
            <UiChipButton
              key={kind}
              role="tab"
              aria-selected={filter === kind}
              active={filter === kind}
              onClick={() => setFilter(kind)}
            >
              {t(`rework.bible.kinds.${kind}`)}
            </UiChipButton>
          ))}
        </div>

        {error && <p role="alert" className="text-xs leading-5 text-danger">{error}</p>}

        <div className="grid gap-5 lg:grid-cols-[minmax(0,320px)_minmax(0,1fr)]">
          <aside className="space-y-2">
            {visible.length > 0 ? (
              <ul className="space-y-2">
                {visible.map((entry) => {
                  const active = selectedEntry?.id === entry.id;
                  return (
                    <li key={entry.id} className="flex items-start gap-1.5">
                      <button
                        type="button"
                        className={`min-w-0 flex-1 rounded-[var(--r-md)] border px-3 py-2.5 text-left transition-colors ${active ? 'border-accent/40 bg-[var(--press)]' : 'border-[var(--line)] bg-surface hover:bg-[var(--hover)]'}`}
                        onClick={() => select(entry)}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-sm font-medium text-text-dark">{entry.title}</span>
                          <span className="shrink-0 rounded bg-raised px-1.5 py-0.5 text-[10px] text-text-subtle">
                            {t(`rework.bible.kinds.${entry.kind}`)}
                            {entry.projectId ? ` · ${projects.find(project => project.id === entry.projectId)?.name ?? '原项目'}` : ''}
                          </span>
                        </div>
                        {(entry.tags.length > 0 || entry.body.trim()) && (
                          <span className="mt-1 block truncate text-[11px] text-text-muted">
                            {entry.tags.length > 0 ? entry.tags.join(' · ') : entry.body.trim()}
                          </span>
                        )}
                      </button>
                      <UiButton
                        size="sm"
                        variant="ghost"
                        icon={<Trash2 />}
                        disabled={busy}
                        aria-label={`${t('common.delete')} ${entry.title}`}
                        onClick={() => setDeleting(entry)}
                      />
                    </li>
                  );
                })}
              </ul>
            ) : (
              <div className="flex min-h-64 flex-col items-center justify-center gap-3 rounded-[var(--r-md)] border border-[var(--line)] p-6 text-center">
                <span className="studio-tool__icon"><BookMarked className="h-6 w-6" /></span>
                <p className="text-sm text-text-muted">{t('rework.bible.empty')}</p>
              </div>
            )}
          </aside>

          <section className="rounded-[var(--r-md)] border border-[var(--line)] bg-surface p-5">
            <div className="space-y-4">
              <h2 className="text-sm font-medium text-text-dark">
                {selectedEntry ? t('rework.bible.editEntry') : t('rework.bible.newEntry')}
              </h2>
              <div className="grid gap-4 sm:grid-cols-[160px_minmax(0,1fr)]">
                <UiField label={t('rework.bible.kindField')}>
                  <UiSelect
                    aria-label={t('rework.bible.kindField')}
                    value={draft.kind}
                    disabled={busy}
                    onChange={(event) => setDraft((current) => ({ ...current, kind: event.target.value as BibleEntryKind }))}
                  >
                    {KINDS.map((kind) => (
                      <option key={kind} value={kind}>{t(`rework.bible.kinds.${kind}`)}</option>
                    ))}
                  </UiSelect>
                </UiField>
                <UiField label={t('rework.bible.titleField')}>
                  <UiInput
                    value={draft.title}
                    disabled={busy}
                    onChange={(event) => setDraft((current) => ({ ...current, title: event.target.value }))}
                  />
                </UiField>
              </div>
              <UiField label={t('rework.bible.bodyField')}>
                <UiTextArea
                  rows={8}
                  value={draft.body}
                  disabled={busy}
                  className="min-h-[180px] w-full text-sm"
                  onChange={(event) => setDraft((current) => ({ ...current, body: event.target.value }))}
                />
              </UiField>
              <UiField label={t('rework.bible.tagsField')}>
                <UiInput
                  value={draft.tags}
                  disabled={busy}
                  placeholder={t('rework.bible.tagsPlaceholder')}
                  onChange={(event) => setDraft((current) => ({ ...current, tags: event.target.value }))}
                />
              </UiField>
              <div className="flex flex-wrap items-center gap-2">
                <UiButton variant="primary" loading={busy} disabled={busy || !draft.title.trim()} onClick={() => void save()}>
                  {t('common.save')}
                </UiButton>
                {selectedEntry && (
                  <UiButton
                    variant="ghost"
                    icon={<Trash2 />}
                    disabled={busy}
                    onClick={() => setDeleting(selectedEntry)}
                  >
                    {t('common.delete')}
                  </UiButton>
                )}
                {selectedEntry && ['character', 'scene', 'prop'].includes(selectedEntry.kind) && (
                  <UiButton variant="ghost" onClick={() => setReusing(selectedEntry.id)}>复用到项目</UiButton>
                )}
              </div>
            </div>
          </section>
        </div>

        {showFilmAssetsView ? (
          <AigcFilmAssetsPanel
            entries={entries}
            onEntriesChanged={() => refresh(filter === 'all' ? undefined : filter)}
          />
        ) : null}
      </div>

      {reusing && <ProjectLibraryDialog action={{ kind: 'bible', entryIds: [reusing] }} onClose={() => setReusing(null)} />}
      <UiConfirm
        isOpen={Boolean(deleting)}
        title={t('rework.bible.deleteTitle')}
        description={t('rework.bible.deleteDescription', { name: deleting?.title ?? '' })}
        tone="danger"
        confirmLabel={t('common.delete')}
        onClose={() => setDeleting(null)}
        onConfirm={() => void confirmDelete()}
      />
    </div>
  );
}
