import { afterEach, describe, expect, it } from 'vitest';
import { artCritiquePlugin, mediaConversionPlugin } from './definitions';
import { assertPluginPermissions, getPluginInputConstraint, getPluginNodeDefinition, getRegisteredPlugin, isPluginEnabled, registerPlugin, setPluginEnabled, unregisterPlugin } from './registry';
import type { RegisteredPlugin } from './types';

afterEach(() => { registerPlugin(mediaConversionPlugin); registerPlugin(artCritiquePlugin); setPluginEnabled('media-conversion', true); setPluginEnabled('ai-art-critique', true); });
describe('host plugin registration', () => {
  it('keeps one original manifest and builds independent defaults', () => {
    registerPlugin(mediaConversionPlugin); registerPlugin(mediaConversionPlugin);
    expect(getRegisteredPlugin('media-conversion')).toBe(mediaConversionPlugin);
    const definition = getPluginNodeDefinition('media-conversion')!;
    expect(definition.createDefaultData()).not.toBe(definition.createDefaultData());
    expect(getPluginInputConstraint('media-conversion')).toMatchObject({ maxInputCount: 1, acceptsInputKind: ['image', 'video'] });
  });
  it('rejects other versions, API versions and owner collisions without replacing existing definitions', () => {
    expect(() => registerPlugin({ ...mediaConversionPlugin, manifest: { ...mediaConversionPlugin.manifest, version: '2' } })).toThrow('版本冲突');
    expect(() => registerPlugin({ ...mediaConversionPlugin, manifest: { ...mediaConversionPlugin.manifest, apiVersion: 'yingce.plugin/v2' } } as unknown as RegisteredPlugin)).toThrow('API');
    expect(() => registerPlugin({ ...mediaConversionPlugin, manifest: { ...mediaConversionPlugin.manifest, id: 'different-owner' } })).toThrow('其他插件');
    expect(getRegisteredPlugin('media-conversion')).toBe(mediaConversionPlugin);
  });
  it('hides disabled creation while retaining defaults, then restores it', () => {
    const original = getPluginNodeDefinition('ai-art-critique')!.createDefaultData();
    setPluginEnabled('ai-art-critique', false);
    expect(getPluginNodeDefinition('ai-art-critique')!.visibleInMenu).toBe(false);
    expect(() => assertPluginPermissions('ai-art-critique', ['ai.text'])).toThrow();
    setPluginEnabled('ai-art-critique', true);
    expect(isPluginEnabled('ai-art-critique')).toBe(true);
    expect(getPluginNodeDefinition('ai-art-critique')!.createDefaultData()).toEqual(original);
  });
  it('unregisters without touching project data and permits exact restoration', () => {
    const stored = { ...getPluginNodeDefinition('ai-art-critique')!.createDefaultData(), customVersionField: { preserve: true } };
    const saved = JSON.stringify(stored);
    unregisterPlugin('ai-art-critique'); expect(getPluginNodeDefinition('ai-art-critique')).toBeUndefined();
    registerPlugin(artCritiquePlugin); expect(JSON.stringify(stored)).toBe(saved);
  });
});
