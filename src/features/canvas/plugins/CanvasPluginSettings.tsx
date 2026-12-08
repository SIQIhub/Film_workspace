import { UiSwitch } from '@/components/ui';
import { useSettingsStore } from '@/stores/settingsStore';
import { artCritiquePlugin, mediaConversionPlugin } from './definitions';

export function CanvasPluginSettings() {
  const preferences = useSettingsStore(state => state.canvasPluginPreferences);
  const setEnabled = useSettingsStore(state => state.setCanvasPluginEnabled);
  const isHydrated = useSettingsStore(state => state.isHydrated);
  return <section className="rounded-[var(--r-lg)] border border-[var(--line)] p-4" aria-label="画布插件">
    <h3 className="mb-3 text-[13px] font-medium text-text-dark">画布插件</h3>
    <div className="space-y-3">{[mediaConversionPlugin, artCritiquePlugin].map(plugin => {
      const id = plugin.manifest.id as 'media-conversion' | 'ai-art-critique';
      return <div key={id} className="flex items-center justify-between gap-4">
        <span className="text-[13px] text-text-dark">{plugin.manifest.name}</span>
        <UiSwitch aria-label={`启用${plugin.manifest.name}`} checked={preferences[id]} disabled={!isHydrated} onCheckedChange={enabled => setEnabled(id, enabled)} />
      </div>;
    })}</div>
  </section>;
}
