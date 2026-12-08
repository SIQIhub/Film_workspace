import { describe, expect, it } from 'vitest';
import { CLIP_BRIDGE_PROMPT_PRESET, MINIMAX_CLIP_PRESETS, SPOKEN_CUT_PACKAGING_BRANCH } from './clipPresets';

describe('clipPresets', () => {
  it('exposes seven MiniMax presets with skill hints', () => {
    expect(MINIMAX_CLIP_PRESETS).toHaveLength(7);
    expect(new Set(MINIMAX_CLIP_PRESETS.map((preset) => preset.id)).size).toBe(7);
    for (const preset of MINIMAX_CLIP_PRESETS) {
      expect(preset.vendor).toBe('minimax');
      expect(preset.skillHint.trim().length).toBeGreaterThan(0);
      expect(preset.label.trim().length).toBeGreaterThan(0);
    }
  });

  it('links spoken-cut-packaging to a preset subset and exposes clip-bridge-prompt preset', () => {
    expect(SPOKEN_CUT_PACKAGING_BRANCH.id).toBe('spoken-cut-packaging');
    for (const presetId of SPOKEN_CUT_PACKAGING_BRANCH.presetIds) {
      expect(MINIMAX_CLIP_PRESETS.some((preset) => preset.id === presetId)).toBe(true);
    }
    expect(CLIP_BRIDGE_PROMPT_PRESET).toMatchObject({
      id: 'clip-bridge-prompt',
      skillHint: 'video-cut-craft',
    });
    expect(CLIP_BRIDGE_PROMPT_PRESET.promptStarter).toContain('prompt_zh');
  });
});