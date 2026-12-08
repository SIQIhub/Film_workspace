import { useLayoutEffect } from 'react';
import { useSettingsStore } from '@/stores/settingsStore';
import { BUILTIN_CANVAS_PLUGIN_IDS, normalizeCanvasPluginPreferences } from './preferencesContract';
import { setPluginEnabled } from './registry';

/** Settings remains the durable owner. Registry stays free of store / renderer imports. */
export function subscribeCanvasPluginPreferences(): () => void {
  const apply = () => {
    const settings = useSettingsStore.getState();
    const preferences = normalizeCanvasPluginPreferences(settings.canvasPluginPreferences);
    for (const id of BUILTIN_CANVAS_PLUGIN_IDS) setPluginEnabled(id, settings.isHydrated && preferences[id]);
  };
  apply();
  return useSettingsStore.subscribe((next, previous) => {
    if (next.isHydrated !== previous.isHydrated || next.canvasPluginPreferences !== previous.canvasPluginPreferences) apply();
  });
}

export function useCanvasPluginPreferences() {
  useLayoutEffect(subscribeCanvasPluginPreferences, []);
}
