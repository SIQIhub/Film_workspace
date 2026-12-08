import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Character } from '../domain/types';
import type { AssetRecord } from '@/features/assets/application/assetCatalog';
import { useCanvasStore } from '@/stores/canvasStore';
import { useCharacterLibraryStore } from '../store/characterLibraryStore';
import { canvasCommandRegistry } from '@/features/canvas/application/canvasCommandService';
import { collectInputReferences } from '@/features/canvas/application/graphReferenceResolver';
import { createCharacterCardCommand, resolveCharacterReference } from './characterReferences';
import { prepareCharacterReferencesForGeneration } from './characterGraphReferences';
import { useChannelStore } from '@/features/channels/store/channelStore';
import { genericAudioProfile } from '@/features/channels/presets/audio';
import { buildChannelAudioModelCatalog } from '@/features/channels/application/audioModelCatalog';
import { assembleChannelAudioRequest } from '@/features/canvas/application/generation/channelAudioGeneration';
import { attachCharacterComposerReference } from './useCharacterComposerMentions';

const fixtures = vi.hoisted(() => ({ characters: [] as Character[], assets: new Map<string, AssetRecord>() }));
vi.mock('./characterLibraryService', () => ({ characterLibrary: { snapshot: async () => ({ characters: structuredClone(fixtures.characters), issues: [], storageStatus: { mode: 'persistent' } }) } }));
vi.mock('@/features/assets/application/assetCatalog', async (original) => ({ ...await original<typeof import('@/features/assets/application/assetCatalog')>(), resolveAsset: async (id: string) => fixtures.assets.get(id) || null }));
const reference = { characterId: 'actor' };

beforeEach(() => {
  fixtures.characters = [{ id: 'actor', name: '验收角色', images: [{ assetId: 'red' }, { assetId: 'blue' }], mainImage: { assetId: 'red' }, tags: ['测试'], createdAt: 1, updatedAt: 1,
    revision: 3, definition: { role: '测试角色', appearance: '同一张脸', clothing: '默认服装', personality: '安静' },
    outfits: [{ id: 'a', name: '红衣', assetId: 'red', clothing: '红衣' }, { id: 'b', name: '蓝衣', assetId: 'blue', clothing: '蓝衣' }], defaultOutfitId: 'a', voice: { kind: 'sample', sampleAssetId: 'voice' } }];
  fixtures.assets = new Map(['red', 'blue', 'voice'].map((id) => [id, { id, kind: id === 'voice' ? 'audio' : 'image', name: id, source: `/${id}.${id === 'voice' ? 'wav' : 'png'}`, createdAt: 1, favorite: false, origin: 'uploaded', metadata: {} }]));
  useCharacterLibraryStore.setState({ initialized: false, characters: [] });
  useCanvasStore.setState({ nodes: [], edges: [], revision: 0, selectedNodeId: null, history: { past: [], future: [] } });
});

describe('character reference contract', () => {
  it('selects exactly the per-card outfit and keeps sample audio distinct from provider voice', async () => {
    const first = await resolveCharacterReference({ ...reference, selectedOutfitId: 'a' });
    const second = await resolveCharacterReference({ ...reference, selectedOutfitId: 'b' });
    expect(first.images.map((x) => x.id)).toEqual(['red']);
    expect(second.images.map((x) => x.id)).toEqual(['blue']);
    expect(second.prompt).toContain('蓝衣'); expect(second.prompt).not.toContain('红衣');
    expect(second.sampleAudio?.id).toBe('voice'); expect(second.providerVoice).toBeUndefined();
    fixtures.characters[0].voice = { kind: 'provider', providerId: 'audio-channel', voiceId: 'voice-key' };
    const provider = await resolveCharacterReference(reference);
    expect(provider.providerVoice).toEqual({ providerId: 'audio-channel', voiceId: 'voice-key' }); expect(provider.sampleAudio).toBeUndefined();
  });
  it('rejects deleted roles, deleted outfits and stale fixed revisions instead of silently switching', async () => {
    await expect(resolveCharacterReference({ ...reference, selectedOutfitId: 'missing' })).rejects.toThrow('造型已被删除');
    await expect(resolveCharacterReference({ ...reference, revisionPolicy: 'pinned', revision: 2 })).rejects.toThrow('固定版本');
    fixtures.characters = [];
    await expect(resolveCharacterReference(reference)).rejects.toThrow('角色已被删除');
  });
  it('validates only media required by the consumer while retaining valid references', async () => {
    fixtures.assets.delete('voice');
    expect((await resolveCharacterReference(reference, { requiredKinds: ['image'] })).images).toHaveLength(1);
    await expect(resolveCharacterReference(reference, { requiredKinds: ['audio'] })).rejects.toThrow('声音样本');
    fixtures.assets.delete('red');
    expect((await resolveCharacterReference(reference, { requiredKinds: [] })).prompt).toContain('测试角色');
    await expect(resolveCharacterReference(reference, { requiredKinds: ['image'] })).rejects.toThrow('形象素材');
  });
  it('creates real character variants through the existing command, undo and redo without changing plain text', () => {
    const commands = [createCharacterCardCommand(fixtures.characters[0], { x: 1, y: 2 }, 'card-a', 'a'), createCharacterCardCommand(fixtures.characters[0], { x: 4, y: 5 }, 'card-b', 'b')];
    const result = canvasCommandRegistry.executeTransaction({ id: 'cards', origin: 'ui', expectedRevision: 0, commands });
    expect(result.ok).toBe(true);
    expect(useCanvasStore.getState().nodes.map((x) => [x.type, x.data.variant, x.data.selectedOutfitId])).toEqual([['textAnnotationNode', 'character', 'a'], ['textAnnotationNode', 'character', 'b']]);
    useCanvasStore.getState().undo(); expect(useCanvasStore.getState().nodes).toEqual([]);
    useCanvasStore.getState().redo(); expect(useCanvasStore.getState().nodes).toHaveLength(2);
    const plain = useCanvasStore.getState().addNode('textAnnotationNode', { x: 0, y: 0 }, { content: '普通文本' });
    expect(useCanvasStore.getState().nodes.find((x) => x.id === plain)?.data.variant).toBeUndefined();
  });
  it('hydrates connected cards for image/video requests with outfit, voice, profile and version identity', async () => {
    const store = useCanvasStore.getState();
    const card = store.addNode('textAnnotationNode', { x: 0, y: 0 }, { variant: 'character', characterId: 'actor', selectedOutfitId: 'b', revisionPolicy: 'current' });
    const image = store.addNode('imageNode', { x: 400, y: 0 });
    const video = store.addNode('aiVideoNode', { x: 400, y: 300 });
    store.addEdge(card, image); store.addEdge(card, video);
    for (const consumer of [image, video]) {
      const state = useCanvasStore.getState(); await prepareCharacterReferencesForGeneration(consumer, state.nodes, state.edges);
      const refs = collectInputReferences(consumer, state.nodes, state.edges);
      expect(refs.filter((x) => x.kind === 'image').map((x) => x.imageUrl)).toEqual(['/blue.png']);
      expect(refs.find((x) => x.kind === 'text')).toMatchObject({ content: expect.stringContaining('蓝衣'), characterId: 'actor', characterRevision: 3, characterOutfitId: 'b' });
      expect(refs.find((x) => x.kind === 'audio')).toMatchObject({ audioUrl: '/voice.wav' });
    }
  });
  it('ignores unrelated broken cards but rejects a connected stale fixed revision', async () => {
    const store = useCanvasStore.getState();
    const broken = store.addNode('textAnnotationNode', { x: 0, y: 0 }, { variant: 'character', characterId: 'missing' });
    const target = store.addNode('imageNode', { x: 100, y: 0 });
    await expect(prepareCharacterReferencesForGeneration(target, useCanvasStore.getState().nodes, [])).resolves.toBeUndefined();
    store.addEdge(broken, target);
    await expect(prepareCharacterReferencesForGeneration(target, useCanvasStore.getState().nodes, useCanvasStore.getState().edges)).rejects.toThrow('角色已被删除');
    store.updateNodeData(broken, { characterId: 'actor', revisionPolicy: 'pinned', revision: 2 });
    await expect(prepareCharacterReferencesForGeneration(target, useCanvasStore.getState().nodes, useCanvasStore.getState().edges)).rejects.toThrow('固定版本');
  });
  it('does not use a thumbnail when an image generator has no real original', () => {
    const store = useCanvasStore.getState();
    const source = store.addNode('imageNode', { x: 0, y: 0 }, { previewImageUrl: '/thumbnail.png' });
    const target = store.addNode('imageNode', { x: 100, y: 0 }); store.addEdge(source, target);
    expect(collectInputReferences(target, useCanvasStore.getState().nodes, useCanvasStore.getState().edges).filter((x) => x.kind === 'image')).toEqual([]);
  });
  it('maps a matching channel voice to its declared parameter and refuses sample-as-voice or wrong channels', async () => {
    const profile = { ...structuredClone(genericAudioProfile), auth: { type: 'none' as const } };
    useChannelStore.setState({ channels: [{ profile, origin: 'native', migrationIssues: [], createdAt: 1, updatedAt: 1 }] });
    const model = buildChannelAudioModelCatalog(useChannelStore.getState().channels)[0];
    const store = useCanvasStore.getState();
    const card = store.addNode('textAnnotationNode', { x: 0, y: 0 }, { variant: 'character', characterId: 'actor' });
    const audio = store.addNode('aiAudioNode', { x: 100, y: 0 }, { modelId: model.id, prompt: '验收台词' }); store.addEdge(card, audio);
    const hydrate = () => prepareCharacterReferencesForGeneration(audio, useCanvasStore.getState().nodes, useCanvasStore.getState().edges);
    await hydrate(); expect(() => assembleChannelAudioRequest(audio, '验收台词')).toThrow('不支持角色声音样本');
    fixtures.characters[0].voice = { kind: 'provider', providerId: profile.id, voiceId: 'test-voice' }; fixtures.characters[0].revision = 4;
    await hydrate();
    const request = assembleChannelAudioRequest(audio, '验收台词');
    expect(request.input.params).toMatchObject({ voice: 'test-voice' }); expect(request.input.prompt).toBe('验收台词');
    fixtures.characters[0].voice = { kind: 'provider', providerId: 'wrong-channel', voiceId: 'test-voice' }; fixtures.characters[0].revision = 5;
    await hydrate(); expect(() => assembleChannelAudioRequest(audio, '验收台词')).toThrow('渠道与所选音频模型不同');
  });
  it('selecting a character mention attaches a reusable real role card rather than an unbound image', async () => {
    const target = useCanvasStore.getState().addNode('imageNode', { x: 200, y: 100 });
    useCanvasStore.setState({ selectedNodeId: target });
    const candidate = { id: 'character:actor', nodeId: 'actor', kind: 'character' as const, title: '验收角色', label: '验收角色', active: false };
    const added = await attachCharacterComposerReference(target, candidate);
    expect(added).toMatchObject({ active: true, kind: 'image', mentionToken: '@图1' });
    expect(useCanvasStore.getState().nodes.find((node) => node.data.variant === 'character')?.data).toMatchObject({ characterId: 'actor', selectedOutfitId: 'a', revisionPolicy: 'current' });
    expect(useCanvasStore.getState().edges).toHaveLength(1);
    await attachCharacterComposerReference(target, candidate);
    expect(useCanvasStore.getState().nodes).toHaveLength(2); expect(useCanvasStore.getState().edges).toHaveLength(1);
    useCanvasStore.getState().undo(); expect(useCanvasStore.getState().nodes).toHaveLength(1); expect(useCanvasStore.getState().edges).toEqual([]);
  });
});
