/** Unknown plugin payloads remain opaque, recoverable data until their implementation is installed. */
export function isPersistedPluginNode(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const node = value as { type?: unknown; data?: { pluginId?: unknown } };
  return typeof node.type === 'string' && Boolean(node.type.trim())
    && typeof node.data?.pluginId === 'string' && Boolean(node.data.pluginId.trim());
}
