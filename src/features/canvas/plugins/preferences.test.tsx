// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useSettingsStore } from '@/stores/settingsStore';
import { useCanvasStore } from '@/stores/canvasStore';
import { applySettingsBundle, buildSettingsBundle } from '@/features/portability/application/settingsPortability';
import { CanvasPluginSettings } from './CanvasPluginSettings';
import { subscribeCanvasPluginPreferences } from './preferences';
import { normalizeCanvasPluginPreferences } from './preferencesContract';
import { artCritiquePlugin, mediaConversionPlugin } from './definitions';
import { assertPluginPermissions, getPluginNodeDefinition, isPluginEnabled, registerPlugin, setPluginEnabled, unregisterPlugin } from './registry';
import { getPluginNodeOutput, pluginInputs } from './shared/graph';
import { mediaConversionSourceFingerprint } from './media-conversion/contracts';
import type { CanvasEdge, CanvasNode } from '../domain/canvasNodes';

const originalSettings = useSettingsStore.getState(), originalCanvas = useCanvasStore.getState();
let stop = () => {};
beforeEach(async () => {
  await useSettingsStore.persist.rehydrate();
  useSettingsStore.setState({ isHydrated: true, canvasPluginPreferences: normalizeCanvasPluginPreferences(undefined) });
  registerPlugin(mediaConversionPlugin); registerPlugin(artCritiquePlugin);
  stop = subscribeCanvasPluginPreferences();
});
afterEach(() => {
  stop(); cleanup();
  useSettingsStore.setState(originalSettings, true); useCanvasStore.setState(originalCanvas, true);
  registerPlugin(mediaConversionPlugin); registerPlugin(artCritiquePlugin);
  setPluginEnabled('media-conversion', true); setPluginEnabled('ai-art-critique', true);
});

describe('built-in canvas plugin preferences', () => {
  it('exposes exactly the two plugin controls and immediately stops and restores registry eligibility', () => {
    render(<CanvasPluginSettings />);
    expect(screen.getAllByRole('switch')).toHaveLength(2);
    fireEvent.click(screen.getByRole('switch', { name: '启用AI 审美批改' }));
    expect(useSettingsStore.getState().canvasPluginPreferences['ai-art-critique']).toBe(false);
    expect(getPluginNodeDefinition('ai-art-critique')!.visibleInMenu).toBe(false);
    expect(() => assertPluginPermissions('ai-art-critique', ['ai.text'])).toThrow('未启用');
    fireEvent.click(screen.getByRole('switch', { name: '启用AI 审美批改' }));
    expect(isPluginEnabled('ai-art-critique')).toBe(true);
    expect(getPluginNodeDefinition('ai-art-critique')!.visibleInMenu).toBe(true);
  });
  it('persists disabled flags across actual settings storage rehydration', async () => {
    useSettingsStore.getState().setCanvasPluginEnabled('media-conversion', false);
    const options = useSettingsStore.persist.getOptions();
    let saved: Awaited<ReturnType<NonNullable<typeof options.storage>['getItem']>>;
    await waitFor(async () => {
      saved = await options.storage!.getItem(options.name!);
      expect(saved).toMatchObject({ state: { canvasPluginPreferences: { 'media-conversion': false, 'ai-art-critique': true } } });
    });
    useSettingsStore.getState().setCanvasPluginEnabled('media-conversion', true);
    await options.storage!.setItem(options.name!, saved!);
    await useSettingsStore.persist.rehydrate();
    expect(useSettingsStore.getState().canvasPluginPreferences['media-conversion']).toBe(false);
    expect(isPluginEnabled('media-conversion')).toBe(false);
  });
  it('keeps original node data and result bytes reachable after disabling then re-enabling', () => {
    const source = { id: 'source', type: 'uploadNode', position: { x: 0, y: 0 }, data: { imageUrl: 'asset-media://original', aspectRatio: '1:1' } } as CanvasNode;
    const conversion = { id: 'convert', type: 'media-conversion', position: { x: 200, y: 0 }, data: getPluginNodeDefinition('media-conversion')!.createDefaultData() } as CanvasNode;
    const nodes = [source, conversion];
    const edges: CanvasEdge[] = [{ id: 'ref', source: source.id, target: conversion.id }];
    conversion.data.mediaConversion = { schemaVersion: 1, operation: 'grayscale', status: 'completed', sourceFingerprint: mediaConversionSourceFingerprint(pluginInputs(conversion.id, nodes, edges)[0]), resultStorageKey: 'asset-media://saved-result' };
    useCanvasStore.setState({ nodes, edges });
    const snapshot = JSON.stringify({ nodes, edges });
    useSettingsStore.getState().setCanvasPluginEnabled('media-conversion', false);
    expect(getPluginNodeOutput(conversion, nodes, edges)).toBeNull();
    expect(JSON.stringify({ nodes: useCanvasStore.getState().nodes, edges: useCanvasStore.getState().edges })).toBe(snapshot);
    unregisterPlugin('media-conversion'); registerPlugin(mediaConversionPlugin);
    expect(isPluginEnabled('media-conversion')).toBe(false);
    useSettingsStore.getState().setCanvasPluginEnabled('media-conversion', true);
    expect(getPluginNodeOutput(conversion, nodes, edges)?.source).toBe('asset-media://saved-result');
    expect(JSON.stringify({ nodes: useCanvasStore.getState().nodes, edges: useCanvasStore.getState().edges })).toBe(snapshot);
  });
  it('round-trips enabled flags through settings backup and rejects unregistered IDs atomically', () => {
    useSettingsStore.getState().setCanvasPluginEnabled('ai-art-critique', false);
    const bundle = buildSettingsBundle();
    expect(bundle.categories.general.canvasPluginPreferences).toEqual({ 'media-conversion': true, 'ai-art-critique': false });
    useSettingsStore.getState().setCanvasPluginEnabled('ai-art-critique', true);
    applySettingsBundle(bundle, new Set(['general']));
    expect(isPluginEnabled('ai-art-critique')).toBe(false);
    const before = useSettingsStore.getState().canvasPluginPreferences;
    bundle.categories.general.canvasPluginPreferences = { ...before, 'unregistered-plugin': true };
    expect(() => applySettingsBundle(bundle, new Set(['general']))).toThrow();
    expect(useSettingsStore.getState().canvasPluginPreferences).toBe(before);
  });
  it('does not allow execution before preference hydration, and repairs legacy or malformed values', () => {
    render(<CanvasPluginSettings />);
    act(() => { useSettingsStore.setState({ isHydrated: false }); });
    expect(isPluginEnabled('media-conversion')).toBe(false);
    expect((screen.getByRole('switch', { name: '启用媒体转换节点' }) as HTMLButtonElement).disabled).toBe(true);
    act(() => { useSettingsStore.setState({ isHydrated: true }); });
    expect(isPluginEnabled('media-conversion')).toBe(true);
    const restored = useSettingsStore.persist.getOptions().merge!({ canvasPluginPreferences: { 'media-conversion': false, 'ai-art-critique': 'false', unsafe: true } }, useSettingsStore.getState());
    expect(restored.canvasPluginPreferences).toEqual({ 'media-conversion': false, 'ai-art-critique': true });
    expect(normalizeCanvasPluginPreferences(undefined)).toEqual({ 'media-conversion': true, 'ai-art-critique': true });
  });
});
