// @vitest-environment jsdom
import { createElement } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { builtInMaterials } from '@/features/library/materials/builtInMaterials';
import { useMaterialLibraryStore } from '@/features/library/materials/materialStore';
import { usePromptLibraryStore } from '@/stores/promptLibraryStore';
import type { MaterialEntry } from '@/features/library/materials/materials';
import { CanvasChooseImageStylePicker } from './canvas-choose-image-style-picker';
import { CanvasPresetPicker } from './video/canvas-preset-picker';
import { findSiqiStyle, listTools, resolveSiqiStyle } from './siqi-tools';
import { CANVAS_IMAGE_PRESETS } from './canvas-image-presets';
import catalog from '../application/imageCreativeCatalog.json';

afterEach(() => cleanup());

const firstPage = { type: 'style', scope: 'public', page: 1, pageSize: 40 } as const;
const request = { signal: new AbortController().signal };

describe('SIQI 图片工具目录', () => {
  it('保留原始数字 ID、宿主草稿 ID、封面、标签及分镜脚本视觉风格分页 (40 + 15)，排除纯 MG 动效风格', async () => {
    const first = await listTools(firstPage, request);
    const second = await listTools({ ...firstPage, page: 2 }, request);
    expect([first.tools.length, second.tools.length, second.hasMore]).toEqual([40, 15, false]);
    const all = [...first.tools, ...second.tools];
    expect(all.slice(0, 45).map(row => row.labelEn)).toEqual(catalog.styles.map(row => row.id));
    expect(all.some(row => row.label === '赛博 HUD / FUI')).toBe(false);
    for (const row of all.slice(0, 45)) {
      expect(findSiqiStyle(row.labelEn)).toEqual(findSiqiStyle(row.id));
      expect(row.cover).toMatch(/\.webp/);
      expect(row.prompt).toBeTruthy();
    }
    expect((await listTools({ ...firstPage, tag: 'period', search: '古装偶像' }, request)).tools.map(tool => tool.id)).toEqual([1]);
    expect(CANVAS_IMAGE_PRESETS.map(row => row.key)).toEqual(catalog.presets.map(row => row.id));
  });

  it('实时反映资料库对内置和自定义风格的编辑，并在公共与自定义标签同步展示启用项', async () => {
    const prior = useMaterialLibraryStore.getState();
    const favorites = usePromptLibraryStore.getState().favoritePrompts;
    try {
      const seeds = builtInMaterials();
      const customEntry: MaterialEntry = {
        id: 'material:test',
        kind: 'style',
        name: '试拍',
        prompt: '一束白光',
        tags: ['生活'],
        builtIn: false,
        enabled: true,
        order: seeds.length,
        source: { type: 'custom' },
      };
      const editedSeeds = seeds.map(entry =>
        entry.id === 'builtin:style:period_idol'
          ? { ...entry, name: '古偶精修版', prompt: '实时修改后的古偶提示词', previewVideoAsset: 'https://example.com/preview.mp4' }
          : entry,
      );
      const entries = [...editedSeeds, customEntry];
      useMaterialLibraryStore.setState({
        initialized: true,
        initialize: vi.fn(async () => {}),
        entries,
        ownEntries: entries,
        revision: prior.revision + 1,
      });

      expect(findSiqiStyle(1)).toMatchObject({
        id: 1,
        labelEn: 'period_idol',
        label: '古偶精修版',
        prompt: '实时修改后的古偶提示词',
        mediaUrl: 'https://example.com/preview.mp4',
      });
      expect(findSiqiStyle('period_idol')?.label).toBe('古偶精修版');

      const publicLife = (await listTools({ ...firstPage, scope: 'public', tag: 'life' }, request)).tools;
      expect(publicLife.some(tool => tool.id === 'material:test')).toBe(true);

      const custom = (await listTools({ ...firstPage, scope: 'custom', tag: 'life' }, request)).tools;
      expect(custom).toHaveLength(1);
      expect(await resolveSiqiStyle(custom[0].labelEn)).toMatchObject({ id: 'material:test', prompt: '一束白光' });

      const favorite = {
        title: '试拍',
        excerpt: '',
        category: '图片',
        source: '',
        tags: [],
        coverUrl: '',
        createdAt: '',
        updatedAt: '',
        origin: 'local' as const,
      };
      usePromptLibraryStore.setState({
        favoritePrompts: {
          photo: { ...favorite, id: 'photo', prompt: custom[0].prompt },
          unrelated: { ...favorite, id: 'unrelated', prompt: '其他任务' },
        },
      });
      expect((await listTools({ ...firstPage, scope: 'favorites' }, request)).tools).toEqual(custom);
    } finally {
      useMaterialLibraryStore.setState(prior);
      usePromptLibraryStore.setState({ favoritePrompts: favorites });
    }
  });

  it('CanvasChooseImageStylePicker 和 CanvasPresetPicker 实时同步资料库修改', () => {
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    const prior = useMaterialLibraryStore.getState();
    try {
      const seeds = builtInMaterials();
      useMaterialLibraryStore.setState({
        initialized: true,
        entries: seeds,
        ownEntries: seeds,
        metadata: {},
        revision: 1,
      });

      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const onSelectPreset = vi.fn();
      render(
        createElement(
          QueryClientProvider,
          { client: queryClient },
          createElement(CanvasChooseImageStylePicker, { activeToolId: 1, onSelect: vi.fn() }),
          createElement(CanvasPresetPicker, {
            mode: 'image',
            open: true,
            compact: true,
            appearance: 'quiet',
            onSelect: onSelectPreset,
          }),
        ),
      );

      expect(screen.getByText('古装偶像')).toBeTruthy();
      expect(screen.getByText('角色设定图')).toBeTruthy();
      expect(screen.queryByText('内容解析')).toBeNull(); // text-only preset excluded in image mode

      // Mutate built-in style & image preset in Material Library store and bump revision
      const updated = seeds.map(entry => {
        if (entry.id === 'builtin:style:period_idol') return { ...entry, name: '新宋韵古偶' };
        if (entry.id === 'builtin:preset:character-sheet') {
          return { ...entry, name: '角色四视图设定', prompt: '实时同步的角色设定提示词' };
        }
        return entry;
      });
      act(() => {
        useMaterialLibraryStore.setState({
          entries: updated,
          ownEntries: updated,
          revision: 2,
        });
      });

      expect(screen.getByText('新宋韵古偶')).toBeTruthy();
      fireEvent.click(screen.getByText('角色四视图设定'));
      expect(onSelectPreset).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'builtin:preset:character-sheet',
          name: '角色四视图设定',
          prompt: '实时同步的角色设定提示词',
        }),
      );
    } finally {
      useMaterialLibraryStore.setState(prior);
    }
  });
});
