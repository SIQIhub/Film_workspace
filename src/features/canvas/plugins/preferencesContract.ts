import { z } from 'zod';

export const BUILTIN_CANVAS_PLUGIN_IDS = ['media-conversion', 'ai-art-critique'] as const;
export type BuiltinCanvasPluginId = typeof BUILTIN_CANVAS_PLUGIN_IDS[number];
export const canvasPluginPreferencesSchema = z.object({
  'media-conversion': z.boolean(),
  'ai-art-critique': z.boolean(),
}).strict();
export type CanvasPluginPreferences = z.infer<typeof canvasPluginPreferencesSchema>;

/** Old settings enable the two built-ins; malformed values cannot introduce plugin IDs. */
export function normalizeCanvasPluginPreferences(input: unknown): CanvasPluginPreferences {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {};
  return { 'media-conversion': typeof source['media-conversion'] === 'boolean' ? source['media-conversion'] : true,
    'ai-art-critique': typeof source['ai-art-critique'] === 'boolean' ? source['ai-art-critique'] : true };
}
