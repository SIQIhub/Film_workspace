// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BibleEntry, BibleEntryKind } from '../types';
import { BibleLibraryPage } from './BibleLibraryPage';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const mocks = vi.hoisted(() => {
  let entries: BibleEntry[] = [];
  return {
    reset(seed: BibleEntry[] = []) {
      entries = structuredClone(seed);
    },
    listBibleEntries: vi.fn(async (kind?: BibleEntryKind) => (
      kind ? entries.filter((entry) => entry.kind === kind) : [...entries]
    )),
    upsertBibleEntry: vi.fn(async (input: Omit<BibleEntry, 'id' | 'updatedAt'> & { id?: string }) => {
      const next: BibleEntry = {
        id: input.id ?? `id-${entries.length + 1}`,
        kind: input.kind,
        title: input.title.trim(),
        body: input.body,
        tags: input.tags,
        updatedAt: entries.length + 10,
      };
      const index = entries.findIndex((entry) => entry.id === next.id);
      entries = index >= 0
        ? [...entries.slice(0, index), next, ...entries.slice(index + 1)]
        : [...entries, next];
      return next;
    }),
    deleteBibleEntry: vi.fn(async (id: string) => {
      const before = entries.length;
      entries = entries.filter((entry) => entry.id !== id);
      return entries.length < before;
    }),
  };
});

vi.mock('../bibleStore', () => ({
  listBibleEntries: mocks.listBibleEntries,
  upsertBibleEntry: mocks.upsertBibleEntry,
  deleteBibleEntry: mocks.deleteBibleEntry,
}));

describe('BibleLibraryPage', () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
    mocks.reset();
    vi.clearAllMocks();
  });

  afterEach(() => cleanup());

  it('renders kind filter tabs and filters entries by kind', async () => {
    mocks.reset([
      { id: 'w1', kind: 'world', title: '蒸汽纪元', body: '齿轮都市', tags: ['赛博'], updatedAt: 1 },
      { id: 'c1', kind: 'character', title: '林澈', body: '机械师', tags: ['主角'], updatedAt: 2 },
    ]);
    render(<BibleLibraryPage />);

    expect(screen.getByRole('heading', { name: 'rework.bible.title' })).toBeTruthy();
    for (const kind of ['all', 'world', 'character', 'scene', 'prop', 'other']) {
      expect(screen.getByRole('tab', { name: `rework.bible.kinds.${kind}` })).toBeTruthy();
    }

    await waitFor(() => {
      expect(screen.getByText('蒸汽纪元')).toBeTruthy();
      expect(screen.getByText('林澈')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('tab', { name: 'rework.bible.kinds.character' }));
    await waitFor(() => {
      expect(mocks.listBibleEntries).toHaveBeenCalledWith('character');
      expect(screen.queryByText('蒸汽纪元')).toBeNull();
      expect(screen.getByText('林澈')).toBeTruthy();
    });
  });

  it('creates, edits, and deletes bible entries', async () => {
    render(<BibleLibraryPage />);
    await waitFor(() => expect(mocks.listBibleEntries).toHaveBeenCalledWith(undefined));

    fireEvent.click(screen.getByRole('button', { name: 'rework.bible.kindField' }));
    fireEvent.click(screen.getByRole('option', { name: 'rework.bible.kinds.prop' }));
    fireEvent.change(screen.getByLabelText('rework.bible.titleField'), { target: { value: '青铜怀表' } });
    fireEvent.change(screen.getByLabelText('rework.bible.bodyField'), { target: { value: '可逆转三秒时间' } });
    fireEvent.change(screen.getByLabelText('rework.bible.tagsField'), { target: { value: '核心道具，信物' } });
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));

    await waitFor(() => {
      expect(mocks.upsertBibleEntry).toHaveBeenCalledWith({
        id: undefined,
        kind: 'prop',
        title: '青铜怀表',
        body: '可逆转三秒时间',
        tags: ['核心道具', '信物'],
      });
      expect(screen.getByText('青铜怀表')).toBeTruthy();
    });

    fireEvent.change(screen.getByLabelText('rework.bible.titleField'), { target: { value: '裂纹青铜怀表' } });
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));

    await waitFor(() => {
      expect(mocks.upsertBibleEntry).toHaveBeenLastCalledWith(
        expect.objectContaining({ id: 'id-1', title: '裂纹青铜怀表' }),
      );
      expect(screen.getByText('裂纹青铜怀表')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'common.delete 裂纹青铜怀表' }));
    const confirmButtons = await screen.findAllByRole('button', { name: 'common.delete' });
    fireEvent.click(confirmButtons[confirmButtons.length - 1]);

    await waitFor(() => {
      expect(mocks.deleteBibleEntry).toHaveBeenCalledWith('id-1');
      expect(screen.queryByText('裂纹青铜怀表')).toBeNull();
    });
  });
});
