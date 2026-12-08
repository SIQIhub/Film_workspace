import { createDefaultMediaConversionState } from './media-conversion/contracts';
import { createDefaultArtCritiqueState } from './ai-art-critique/source/contracts';
import { getRegisteredPlugin, registerPlugin } from './registry';
import type { PluginNodeContribution, RegisteredPlugin } from './types';

const conversion: PluginNodeContribution = { id: 'media-conversion', label: '媒体转换', defaultTitle: '媒体转换', defaultSize: { width: 480, height: 320 }, acceptsInputKind: ['image', 'video'], maxInputCount: 1, showOutputConnection: true, renderer: 'declarative' };
const critique: PluginNodeContribution = { id: 'ai-art-critique', label: 'AI 审美批改', defaultTitle: 'AI 审美批改', defaultSize: { width: 560, height: 420 }, acceptsInputKind: ['image'], maxInputCount: 1, showOutputConnection: false, renderer: 'declarative' };
export const mediaConversionPlugin: RegisteredPlugin = {
  manifest: { apiVersion: 'yingce.plugin/v1', id: 'media-conversion', name: '媒体转换节点', version: '0.1.0', author: '影策团队', publishedAt: '2026-09-08', updatedAt: '2026-09-08', surfaces: ['node'], trusted: true, runtime: { web: 'declarative' }, permissions: ['canvas.read', 'canvas.write', 'media.read'], contributes: { transforms: [conversion] } },
  nodes: [{ contribution: conversion, createDefaultData: () => ({ pluginId: 'media-conversion', pluginNodeId: conversion.id, displayName: conversion.defaultTitle, mediaConversion: createDefaultMediaConversionState(), imageUrl: null }) }],
};
export const artCritiquePlugin: RegisteredPlugin = {
  manifest: { apiVersion: 'yingce.plugin/v1', id: 'ai-art-critique', name: 'AI 审美批改', version: '0.1.0', author: '内置工具', surfaces: ['node', 'fullscreen'], trusted: true, runtime: { web: 'declarative' }, permissions: ['canvas.read', 'canvas.write', 'media.read', 'ai.text'], contributes: { canvasNodes: [critique] } },
  nodes: [{ contribution: critique, createDefaultData: () => ({ pluginId: 'ai-art-critique', pluginNodeId: critique.id, displayName: critique.defaultTitle, artCritique: createDefaultArtCritiqueState() }) }],
};
export function ensureCanvasPluginsRegistered() {
  for (const plugin of [mediaConversionPlugin, artCritiquePlugin]) if (!getRegisteredPlugin(plugin.manifest.id)) registerPlugin(plugin);
}
ensureCanvasPluginsRegistered();
export { getPluginNodeDefinition, getPluginNodeDefinitions, getPluginInputConstraint } from './registry';
