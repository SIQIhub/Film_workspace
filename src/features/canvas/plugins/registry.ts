import { useSyncExternalStore } from 'react';
import { PLUGIN_API_VERSION, type RegisteredPlugin, type PluginNodeDefinition, type CanvasPluginNodeType, type PluginPermission } from './types';

const plugins = new Map<string, RegisteredPlugin>();
const owners = new Map<string, string>();
const disabled = new Set<string>();
const listeners = new Set<() => void>();
let revision = 0;
const notify = () => { revision += 1; listeners.forEach(listener => listener()); };
export const subscribePluginRegistry = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export function usePluginRegistryRevision() { return useSyncExternalStore(subscribePluginRegistry, () => revision, () => revision); }

/** Source registerPlugin validation, bridged to the existing host node definitions. */
export function registerPlugin(plugin: RegisteredPlugin): void {
  const { manifest } = plugin;
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(manifest.id) || !manifest.name.trim() || !manifest.version.trim()) throw new Error('插件 ID、名称或版本无效');
  if (manifest.apiVersion !== PLUGIN_API_VERSION) throw new Error('不支持的插件 API 版本');
  if (new Set(manifest.permissions).size !== manifest.permissions.length) throw new Error('插件权限重复');
  if (manifest.permissions.some(permission => !['canvas.read', 'canvas.write', 'media.read', 'media.write', 'ai.text'].includes(permission))) throw new Error('插件声明了不支持的权限');
  const contributions = [...manifest.contributes.canvasNodes ?? [], ...manifest.contributes.transforms ?? []];
  if (!contributions.length || contributions.length !== plugin.nodes.length) throw new Error('插件贡献与节点实现不完整');
  if (new Set(contributions.map(node => node.id)).size !== contributions.length) throw new Error('插件节点 ID 重复');
  const previous = plugins.get(manifest.id);
  if (previous && previous.manifest.version !== manifest.version) throw new Error(`插件版本冲突：${manifest.id}`);
  for (const node of plugin.nodes) {
    if (!contributions.some(item => item.id === node.contribution.id)) throw new Error('节点未在 manifest 中声明');
    const owner = owners.get(node.contribution.id);
    if (owner && owner !== manifest.id) throw new Error(`节点已由其他插件注册：${node.contribution.id}`);
    if (!node.contribution.label.trim() || !Number.isInteger(node.contribution.maxInputCount) || node.contribution.maxInputCount < 1) throw new Error('插件节点契约无效');
  }
  if (previous === plugin) return;
  previous?.nodes.forEach(node => owners.delete(node.contribution.id));
  plugins.set(manifest.id, plugin);
  plugin.nodes.forEach(node => owners.set(node.contribution.id, manifest.id));
  notify();
}
export function unregisterPlugin(id: string): void {
  plugins.get(id)?.nodes.forEach(node => { if (owners.get(node.contribution.id) === id) owners.delete(node.contribution.id); });
  if (plugins.delete(id)) notify();
}
export function setPluginEnabled(id: string, enabled: boolean): void {
  if (disabled.has(id) === !enabled) return;
  if (enabled) disabled.delete(id); else disabled.add(id);
  notify();
}
export function isPluginEnabled(id: string): boolean { return plugins.has(id) && !disabled.has(id); }
export function assertPluginPermissions(id: string, required: PluginPermission[]): void {
  const plugin = plugins.get(id);
  if (!isPluginEnabled(id) || !plugin || required.some(permission => !plugin.manifest.permissions.includes(permission))) throw new Error('插件未启用或缺少所需权限');
}
export function getRegisteredPlugin(id: string) { return plugins.get(id); }
export function listRegisteredPlugins() { return [...plugins.values()]; }
export function getRegisteredPluginNode(type: string) { return plugins.get(owners.get(type) ?? '')?.nodes.find(node => node.contribution.id === type); }
export function getPluginInputConstraint(type: string) { return getRegisteredPluginNode(type)?.contribution; }
export function getPluginNodeDefinition(type: string): PluginNodeDefinition | undefined {
  const node = getRegisteredPluginNode(type);
  if (!node) return undefined;
  const { contribution } = node;
  return {
    type: contribution.id, menuLabelKey: contribution.label, menuIcon: 'sparkles', visibleInMenu: isPluginEnabled(owners.get(type) ?? ''),
    defaultSize: contribution.defaultSize, capabilities: { toolbar: true, selectionToolbar: 'full', promptInput: false },
    connectivity: { sourceHandle: contribution.showOutputConnection, targetHandle: true, manualSource: contribution.showOutputConnection,
      connectMenu: { fromSource: true, fromTarget: contribution.showOutputConnection } },
    createDefaultData: node.createDefaultData,
  };
}
export function getPluginNodeDefinitions(): PluginNodeDefinition[] { return [...owners.keys()].map(type => getPluginNodeDefinition(type)!).filter(Boolean); }
export const PLUGIN_NODE_TYPES: readonly CanvasPluginNodeType[] = ['media-conversion', 'ai-art-critique'];
