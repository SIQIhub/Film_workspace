// @vitest-environment jsdom
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as assetMediaStorage from '@/features/assets/application/assetMediaStorage';
import { createLocalDocument } from '@/features/workbench/application/workbenchPersistence';
import { useSettingsStore } from '@/stores/settingsStore';
import { MaterialLibraryPage } from '../ui/MaterialLibraryPage';
import { builtInMaterials } from './builtInMaterials';
import { applyMaterialToPrompt, MaterialError, matchesMaterialScope, migratePromptPresets } from './materials';
import { createMaterialLibraryStore, normalizeMaterialLibraryData, useMaterialLibraryStore, type MaterialLibraryData } from './materialStore';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts?.name ? `${key}:${String(opts.name)}` : key,
  }),
}));

const originalSettings = useSettingsStore.getState();
const originalGlobalMaterialState = useMaterialLibraryStore.getState();
const disposers: (() => void)[] = [];
afterEach(() => {
  cleanup();
  disposers.splice(0).forEach(dispose => dispose());
  useSettingsStore.setState(originalSettings, true);
  useMaterialLibraryStore.setState(originalGlobalMaterialState);
});

function fixture(preloaded?: MaterialLibraryData) {
  const values = new Map<string, string>();
  const makeDoc = () => createLocalDocument<MaterialLibraryData>(
    'materials-test',
    () => ({ ownEntries: builtInMaterials(), metadata: {}, removedBuiltInIds: [] }),
    normalizeMaterialLibraryData,
    {
      getItem: key => values.get(key) ?? null,
      setItem: (key, value) => { values.set(key, value); },
    },
  );
  if (preloaded) makeDoc().save(preloaded);
  const document = makeDoc();
  const store = createMaterialLibraryStore(document);
  disposers.push(store.getState().dispose);
  return { store, document, values };
}

describe('material management', () => {
  it('seeds canonical node styles, camera motions and presets with zero obsolete stubs', () => {
    const seeds = builtInMaterials();
    const ids = new Set(seeds.map(item => item.id));
    expect(ids.has('builtin:style:cinematic')).toBe(false);
    expect(ids.has('builtin:effect:rain')).toBe(false);
    expect(ids.has('builtin:cameraMotion:push')).toBe(false);

    // 45 SIQI styles + 10 StoryboardScript styles + 15 MotionGraphic styles = 70 styles
    expect(seeds.filter(item => item.kind === 'style')).toHaveLength(70);
    expect(seeds.filter(item => item.kind === 'style' && matchesMaterialScope(item, 'image'))).toHaveLength(55);
    expect(seeds.filter(item => item.kind === 'style' && item.scopes?.includes('motion'))).toHaveLength(15);
    expect(seeds.find(item => item.id === 'builtin:style:period_idol')).toMatchObject({
      numericId: 1,
      legacyKey: 'period_idol',
      subCategory: 'period',
      scopes: ['image', 'storyboard'],
    });
    expect(seeds.find(item => item.name === '古代写实')?.scopes).toEqual(['storyboard', 'image']);
    expect(seeds.find(item => item.name === '赛博 HUD / FUI')?.scopes).toEqual(['motion']);

    // 33 canonical camera motions from video-tools.json with image + video previews
    const motions = seeds.filter(item => item.kind === 'cameraMotion');
    expect(motions).toHaveLength(33);
    expect(motions[0]).toMatchObject({
      id: 'builtin:cameraMotion:static_shot',
      name: '固定镜头',
      numericId: 46,
      legacyKey: 'static_shot',
      scopes: ['video', 'storyboard'],
    });
    expect(motions[0].previewAsset).toMatch(/\.webp$/);
    expect(motions[0].previewVideoAsset).toMatch(/\.mp4$/);

    // 6 CANVAS_BUILTIN_PRESETS + 4 Text node canonical presets = 10 built-in presets
    const presets = seeds.filter(item => item.kind === 'preset');
    expect(presets).toHaveLength(10);
    expect(presets.map(p => p.name)).toEqual(expect.arrayContaining([
      '角色设定图', '多机位视角', '画面推演', '连续镜头', '电影光影优化', '视频提示词优化',
      '内容解析', '风格提取', '口播稿生成', '剧本生成',
    ]));
  });

  it('maintains CRUD, preview/video/description fields, monotonic revision and clean prompt composition', async () => {
    const { store } = fixture();
    expect(store.getState().revision).toBe(0);
    await store.getState().initialize();
    let lastRevision = store.getState().revision;
    expect(lastRevision).toBeGreaterThan(0);

    const entry = store.getState().create({
      kind: 'style',
      name: '  暖光 ',
      description: ' 黄金时刻柔暖侧光 ',
      prompt: ' 自然暖色光 ',
      previewAsset: 'asset-media:cover-1',
      previewVideoAsset: 'asset-media:video-1',
      scopes: ['image', 'video', 'image'],
      tags: ['光', '光', ' '],
    });
    expect(store.getState().revision).toBeGreaterThan(lastRevision);
    lastRevision = store.getState().revision;
    expect(entry).toMatchObject({
      name: '暖光',
      description: '黄金时刻柔暖侧光',
      prompt: '自然暖色光',
      previewAsset: 'asset-media:cover-1',
      previewVideoAsset: 'asset-media:video-1',
      scopes: ['image', 'video'],
      tags: ['光'],
      enabled: true,
    });
    expect(store.getState().entries.at(-1)?.id).toBe(entry.id);

    const ids = store.getState().entries.map(item => item.id).reverse();
    store.getState().reorder(ids);
    expect(store.getState().revision).toBeGreaterThan(lastRevision);
    lastRevision = store.getState().revision;

    store.getState().setEnabled(entry.id, false);
    expect(store.getState().revision).toBeGreaterThan(lastRevision);
    lastRevision = store.getState().revision;

    expect(store.getState().entries.map(item => item.id)).toEqual(ids);
    expect(store.getState().entries.map(item => item.order)).toEqual(ids.map((_, index) => index));

    const disabled = store.getState().entries.find(item => item.id === entry.id)!;
    expect(applyMaterialToPrompt('  主体\r\n动作 ', disabled)).toBe('主体\n动作');

    store.getState().update(entry.id, { enabled: true, prompt: '柔和暖光', previewVideoAsset: '' });
    expect(store.getState().revision).toBeGreaterThan(lastRevision);
    lastRevision = store.getState().revision;

    const enabled = store.getState().entries.find(item => item.id === entry.id)!;
    expect(enabled.previewVideoAsset).toBeUndefined();
    expect(applyMaterialToPrompt('主体', enabled)).toBe('主体\n\n柔和暖光');
    expect(applyMaterialToPrompt(applyMaterialToPrompt('主体', enabled), enabled)).toBe('主体\n\n柔和暖光');

    const before = store.getState().entries;
    expect(() => store.getState().update(entry.id, { prompt: ' ' })).toThrow(MaterialError);
    expect(() => store.getState().reorder([entry.id, entry.id])).toThrow(MaterialError);
    expect(store.getState().entries).toBe(before);

    store.getState().remove(entry.id);
    expect(store.getState().revision).toBeGreaterThan(lastRevision);
    expect(store.getState().entries.some(item => item.id === entry.id)).toBe(false);
    expect(store.getState().entries.map(item => item.order)).toEqual(store.getState().entries.map((_, index) => index));
  });

  it('purges obsolete legacy built-ins on load while preserving canonical edits and resetBuiltIn', async () => {
    const legacySaved: MaterialLibraryData = {
      ownEntries: [
        {
          id: 'builtin:style:cinematic',
          kind: 'style',
          name: '电影写实',
          prompt: '旧残留文本',
          tags: ['写实'],
          enabled: true,
          order: 0,
          builtIn: true,
          source: { type: 'builtIn' },
        },
        {
          id: 'builtin:effect:rain',
          kind: 'effect',
          name: '雨夜反光',
          prompt: '旧残留雨效',
          tags: ['雨'],
          enabled: true,
          order: 1,
          builtIn: true,
          source: { type: 'builtIn' },
        },
        {
          id: 'builtin:cameraMotion:push',
          kind: 'cameraMotion',
          name: '推镜头',
          prompt: '旧残留推镜',
          tags: ['推'],
          enabled: true,
          order: 2,
          builtIn: true,
          source: { type: 'builtIn' },
        },
        {
          id: 'material:keep-custom',
          kind: 'style',
          name: '我的自定义画风',
          prompt: '保留用户自建内容',
          tags: ['自定义'],
          enabled: true,
          order: 3,
          builtIn: false,
          source: { type: 'custom' },
        },
      ],
      metadata: {
        'builtin:style:cinematic': { enabled: false },
        'material:keep-custom': { enabled: true },
      },
    };
    const { store, document } = fixture(legacySaved);
    await store.getState().initialize();

    expect(store.getState().entries.some(item => item.id === 'builtin:style:cinematic')).toBe(false);
    expect(store.getState().entries.some(item => item.id === 'builtin:effect:rain')).toBe(false);
    expect(store.getState().entries.some(item => item.id === 'builtin:cameraMotion:push')).toBe(false);
    expect(store.getState().entries.some(item => item.id === 'material:keep-custom')).toBe(true);

    const first = builtInMaterials()[0];
    store.getState().update(first.id, {
      name: '古偶定制版',
      description: '已修改简述',
      prompt: '自定义覆盖提示词',
      previewAsset: 'asset-media:custom-cover',
      previewVideoAsset: 'asset-media:custom-video',
      enabled: false,
    });
    expect(document.load().ownEntries.find(item => item.id === first.id)).toMatchObject({
      name: '古偶定制版',
      description: '已修改简述',
      prompt: '自定义覆盖提示词',
      previewAsset: 'asset-media:custom-cover',
      previewVideoAsset: 'asset-media:custom-video',
      enabled: false,
    });

    const revBeforeReset = store.getState().revision;
    store.getState().resetBuiltIn(first.id);
    expect(store.getState().revision).toBeGreaterThan(revBeforeReset);
    expect(store.getState().entries.find(item => item.id === first.id)).toMatchObject({
      name: first.name,
      prompt: first.prompt,
      previewAsset: first.previewAsset,
      enabled: true,
    });

    store.getState().remove(first.id);
    expect(store.getState().entries.some(item => item.id === first.id)).toBe(false);
    store.getState().resetBuiltIn(first.id);
    expect(store.getState().entries.find(item => item.id === first.id)?.prompt).toBe(first.prompt);
  });

  it('migrates legacy presets without duplicating canonical content or breaking existing settings callers', async () => {
    const presets = [{ id: 'legacy', name: ' 镜头 ', prompt: ' 缓慢推近 ', createdAt: 1, updatedAt: 2 }];
    expect(migratePromptPresets([...presets, ...presets, { id: 'broken', prompt: '' }, null])).toMatchObject([
      { id: 'preset:legacy', name: '镜头', prompt: '缓慢推近', source: { type: 'promptPreset', id: 'legacy' } },
    ]);
    useSettingsStore.setState({ promptPresets: presets });
    const { store, document } = fixture();
    await store.getState().initialize();
    store.getState().update('preset:legacy', { name: '推镜', prompt: '平稳推镜', enabled: false });
    expect(useSettingsStore.getState().promptPresets[0]).toMatchObject({ id: 'legacy', name: '推镜', prompt: '平稳推镜', createdAt: 1 });
    expect(document.load().ownEntries.every(item => item.source.type !== 'promptPreset')).toBe(true);
    expect(document.load().metadata['preset:legacy'].enabled).toBe(false);
    useSettingsStore.getState().updatePromptPreset('legacy', { prompt: '从旧设置修改' });
    expect(store.getState().entries.find(item => item.id === 'preset:legacy')).toMatchObject({ prompt: '从旧设置修改', enabled: false });
    store.getState().remove('preset:legacy');
    expect(useSettingsStore.getState().promptPresets).toEqual([]);
  });

  it('round-trips custom JSON and rejects malformed input before changes', async () => {
    const { store } = fixture();
    await store.getState().initialize();
    const entry = store.getState().create({
      kind: 'effect',
      name: '逆光',
      description: '金色轮廓逆光',
      prompt: '金色逆光，保留高光细节',
      previewVideoAsset: 'asset-media:backlight-mp4',
      enabled: false,
    });
    const json = store.getState().exportJSON();
    store.getState().remove(entry.id);
    const revBeforeImport = store.getState().revision;
    store.getState().importJSON(json);
    expect(store.getState().revision).toBeGreaterThan(revBeforeImport);
    expect(store.getState().entries.find(item => item.id === entry.id)).toMatchObject({
      name: '逆光',
      description: '金色轮廓逆光',
      prompt: entry.prompt,
      previewVideoAsset: 'asset-media:backlight-mp4',
      enabled: false,
    });
    const before = store.getState().entries;
    expect(() => store.getState().importJSON('{"version":2,"entries":[]}')).toThrow(MaterialError);
    expect(store.getState().entries).toBe(before);
  });

  it('renders video previews and descriptions on cards and supports editing text + image/video uploads in MaterialEditor', async () => {
    const persistSpy = vi
      .spyOn(assetMediaStorage, 'persistAssetBlob')
      .mockResolvedValueOnce('asset-media:uploaded-img')
      .mockResolvedValueOnce('asset-media:uploaded-vid');
    vi.spyOn(assetMediaStorage, 'getAssetDisplaySource').mockImplementation(async src => src);

    await useMaterialLibraryStore.getState().initialize();
    useMaterialLibraryStore.getState().resetBuiltIn();

    render(createElement(MaterialLibraryPage, { onUse: vi.fn() }));

    // Switch to cameraMotion tab and verify canonical video preview + description subtitle render
    fireEvent.click(screen.getByRole('radio', { name: /rework\.materialLibrary\.kinds\.cameraMotion/ }));
    expect(screen.getByText('固定镜头')).toBeTruthy();
    expect(screen.getByText('建立冷静秩序')).toBeTruthy();
    const firstVideoWrapper = document.querySelector('[data-video-preview="true"]')!;
    expect(firstVideoWrapper).toBeTruthy();
    fireEvent.mouseEnter(firstVideoWrapper);
    await waitFor(() => expect(firstVideoWrapper.querySelector('video')).toBeTruthy());

    // Edit first cameraMotion ("固定镜头")
    const editButtons = screen.getAllByRole('button', { name: /common\.edit/ });
    fireEvent.click(editButtons[0]);

    const nameInput = screen.getByDisplayValue('固定镜头');
    fireEvent.change(nameInput, { target: { value: '固定镜头·改' } });

    const descInput = screen.getByDisplayValue('建立冷静秩序');
    fireEvent.change(descInput, { target: { value: '全新运镜简述' } });

    const fileInputs = Array.from(document.querySelectorAll('input[type="file"]')) as HTMLInputElement[];
    const imageFileInput = fileInputs.find(el => el.accept === 'image/*')!;
    const videoFileInput = fileInputs.find(el => el.accept.includes('video/mp4'))!;

    fireEvent.change(imageFileInput, {
      target: { files: [new File(['img'], 'cover.png', { type: 'image/png' })] },
    });
    await waitFor(() => expect(persistSpy).toHaveBeenCalledTimes(1));

    fireEvent.change(videoFileInput, {
      target: { files: [new File(['vid'], 'clip.mp4', { type: 'video/mp4' })] },
    });
    await waitFor(() => expect(persistSpy).toHaveBeenCalledTimes(2));

    const saveButton = screen.getByRole('button', { name: 'common.save' }) as HTMLButtonElement;
    await waitFor(() => expect(saveButton.disabled).toBe(false));

    const revBeforeSave = useMaterialLibraryStore.getState().revision;
    fireEvent.click(saveButton);

    expect(useMaterialLibraryStore.getState().revision).toBeGreaterThan(revBeforeSave);
    const updated = useMaterialLibraryStore.getState().entries.find(e => e.id === 'builtin:cameraMotion:static_shot');
    expect(updated).toMatchObject({
      name: '固定镜头·改',
      description: '全新运镜简述',
      previewAsset: 'asset-media:uploaded-img',
      previewVideoAsset: 'asset-media:uploaded-vid',
    });

    persistSpy.mockRestore();
  });
});
