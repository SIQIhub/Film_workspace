// @vitest-environment jsdom
import { createElement } from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { builtInMaterials } from '@/features/library/materials/builtInMaterials';
import { useMaterialLibraryStore } from '@/features/library/materials/materialStore';
import { usePromptLibraryStore } from '@/stores/promptLibraryStore';
import type { MaterialEntry } from '@/features/library/materials/materials';
import { CanvasChooseMotionPicker } from './canvas-choose-motion-picker';
import { findVideoTool, listTools } from './video-tools';
import {
  applyToolMention,
  canvasToolMentionToken,
  parseToolMentionTokens,
  removeToolMentions,
  replaceToolMentionTokens,
} from '../canvas-resource-references';

const original = useMaterialLibraryStore.getState();
const favorites = usePromptLibraryStore.getState().favoritePrompts;
const effect: MaterialEntry = {
  id: 'material:effect-test',
  kind: 'effect',
  name: '薄雾',
  description: '柔和体积光薄雾',
  prompt: '光线穿过缓慢流动的薄雾',
  previewAsset: 'https://example.com/mist.webp',
  previewVideoAsset: 'https://example.com/mist.mp4',
  subCategory: 'atmosphere',
  tags: ['氛围'],
  enabled: true,
  order: 0,
  builtIn: false,
  source: { type: 'custom' },
};
const motion: MaterialEntry = {
  ...effect,
  id: 'material:motion-test',
  kind: 'cameraMotion',
  name: '慢推',
  prompt: '镜头缓慢推进',
  subCategory: undefined,
  tags: ['基础控制'],
};
const request = { signal: new AbortController().signal };
const query = { type: 'effect', scope: 'custom', page: 1, pageSize: 40 } as const;

beforeEach(() => {
  const seeds = builtInMaterials();
  const entries = [...seeds, effect, motion];
  useMaterialLibraryStore.setState({
    initialized: true,
    ownEntries: entries,
    entries,
    metadata: {},
    revision: 1,
  });
});

afterEach(() => {
  cleanup();
  useMaterialLibraryStore.setState(original);
  usePromptLibraryStore.setState({ favoritePrompts: favorites });
});

describe('video tool directory uses the workspace material library', () => {
  it('lists enabled custom effects and motion with independent tag domains, and resolves live edits immediately', async () => {
    const listedEffects = (await listTools(query, request)).tools;
    expect(listedEffects).toMatchObject([
      {
        id: effect.id,
        prompt: effect.prompt,
        tag: 'atmosphere',
        cover: 'https://example.com/mist.webp',
        mediaUrl: 'https://example.com/mist.mp4',
      },
    ]);
    expect((await listTools({ ...query, type: 'motion', tag: 'basic' }, request)).tools).toMatchObject([
      { id: motion.id },
    ]);

    const nextEntries = useMaterialLibraryStore.getState().entries.map(item => {
      if (item.id === effect.id) return { ...item, prompt: '修改后的薄雾' };
      if (item.id === motion.id) return { ...item, enabled: false };
      if (item.numericId === 46) {
        return {
          ...item,
          name: '稳态固定机位',
          prompt: '运镜：编辑后的固定机位指令',
          previewVideoAsset: 'https://example.com/edited-static.mp4',
        };
      }
      return item;
    });
    useMaterialLibraryStore.setState({ entries: nextEntries, revision: 2 });

    expect(findVideoTool(effect.id, 'effect')?.prompt).toBe('修改后的薄雾');
    expect(findVideoTool(motion.id, 'motion')).toBeUndefined();
    expect(findVideoTool(effect.id, 'motion')).toBeUndefined();
    expect(findVideoTool(46, 'motion')).toMatchObject({
      id: 46,
      label: '稳态固定机位',
      prompt: '运镜：编辑后的固定机位指令',
      mediaUrl: 'https://example.com/edited-static.mp4',
    });
  });

  it('matches favorites across custom tools and preserves the source numeric motion IDs', async () => {
    usePromptLibraryStore.setState({
      favoritePrompts: {
        test: {
          id: effect.id,
          title: effect.name,
          prompt: effect.prompt,
          excerpt: '',
          category: 'video',
          source: '',
          tags: [],
          coverUrl: '',
          createdAt: '',
          updatedAt: '',
          origin: 'local',
        },
      },
    });
    expect((await listTools({ ...query, scope: 'favorites' }, request)).tools.map(tool => tool.id)).toEqual([
      effect.id,
    ]);
    expect(findVideoTool(46, 'motion')?.label).toBe('固定镜头');
    expect(findVideoTool('static_shot', 'motion')?.id).toBe(46);
  });

  it('round trips host string IDs and source numeric IDs through source tool tokens', () => {
    const token = canvasToolMentionToken(effect.id, '薄雾:轻柔', 'effect', 'Aperture');
    const source = canvasToolMentionToken(46, '固定镜头', 'motion', 'Camera');
    expect(parseToolMentionTokens(token + source).map(tool => tool.toolId)).toEqual([effect.id, 46]);
    expect(replaceToolMentionTokens(token, tool => findVideoTool(tool.toolId, 'effect')?.prompt)).toBe(
      effect.prompt,
    );
    expect(removeToolMentions(`${token} 主体行走 ${source}`, 'effect')).toBe(`主体行走 ${source}`);
    expect(
      parseToolMentionTokens(applyToolMention(token, { id: 'material:effect-new', type: 'effect', label: '新特效' })),
    ).toMatchObject([{ toolId: 'material:effect-new' }]);
  });

  it('updates CanvasChooseMotionPicker chip label immediately when material revision increments', () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(CanvasChooseMotionPicker, { activeToolIds: [46], onSelect: vi.fn() }),
      ),
    );
    expect(screen.getByText('固定镜头')).toBeTruthy();

    const renamed = useMaterialLibraryStore
      .getState()
      .entries.map(item => (item.numericId === 46 ? { ...item, name: '三脚架死锁镜头' } : item));
    act(() => {
      useMaterialLibraryStore.setState({ entries: renamed, revision: 3 });
    });

    expect(screen.getByText('三脚架死锁镜头')).toBeTruthy();
  });
});
