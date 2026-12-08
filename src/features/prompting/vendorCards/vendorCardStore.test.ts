import { describe, expect, it } from 'vitest';
import { summarizeVendorCardForSkill } from './summarizeVendorCardForSkill';
import { getVendorCard, listVendorCards } from './vendorCardStore';

const BUNDLED_VENDOR_IDS = [
  'seedance',
  'seedream',
  'kling-omni',
  'wan',
  'veo',
  'banana',
  'gpt-image',
  'midjourney',
  'minimax',
  'minimax-image',
  'seedaudio',
  'moss',
  'official-music',
  'image-search',
] as const;

describe('vendorCardStore', () => {
  it('lists all 14 bundled vendor cards plus legacy VENDOR_CARD_SAMPLES with required fields', () => {
    const cards = listVendorCards();
    expect(cards.length).toBeGreaterThanOrEqual(17);
    expect(cards.map(card => card.id)).toEqual(expect.arrayContaining([
      ...BUNDLED_VENDOR_IDS, 'doubao-seedance-2-5-260628', 'wan-v2.6-image', 'generic-t2i',
    ]));

    for (const card of cards) {
      expect(card.id).toBeTruthy();
      expect(card.vendor).toBeTruthy();
      expect(card.modality).toBeTruthy();
      expect(card.structure.length).toBeGreaterThan(0);
      expect(card.qc_checklist.length).toBeGreaterThan(0);
      expect(card.params.length).toBeGreaterThan(0);
    }
  });

  it('resolves all 14 real bundled vendor cards and summarizes markdown calibration', () => {
    for (const vendorId of BUNDLED_VENDOR_IDS) {
      const card = getVendorCard(vendorId);
      expect(card?.id).toBe(vendorId);
      expect(card?.markdown?.trim().length).toBeGreaterThan(20);

      const summary = summarizeVendorCardForSkill(vendorId);
      expect(summary).toContain(`card=${vendorId}`);
      expect(summary).toContain('校准规范：');
      expect(summary).not.toContain('---\nvendor:');
    }
  });

  it('preserves VENDOR_CARD_SAMPLES compatibility and fuzzy model id resolution', () => {
    const modelsByCard = {
      banana: [
        'fal-ai/nano-banana-pro', 'fal-ai/nano-banana-2', 'gemini-nano-banana-2.1',
        'gemini-3.1-flash-image', 'gemini-3.1-flash-lite-image', 'gemini-2.5-flash-image',
      ],
      seedance: [
        'dreamina-seedance-2-5-260628', 'dreamina-seedance-2-0-260128',
        'dreamina-seedance-2-0-fast-260128', 'dreamina-seedance-2-0-mini-260615',
      ],
      wan: ['wan3.0-video', 'wan3.0-video-prime'],
      'minimax-image': ['MiniMax-H3-Image', 'MiniMax-H3-Image-Highspeed', 'minimax-image-01'],
      minimax: ['MiniMax-H3-Max'],
      'generic-t2i': ['t2i'],
      seedream: ['doubao-seedream-4.0'],
      'kling-omni': ['kling-v2-master'],
      'gpt-image': ['gpt-image-1'],
      midjourney: ['midjourney-v7'],
    };
    for (const [card, models] of Object.entries(modelsByCard)) {
      for (const id of models) expect.soft(getVendorCard(id)?.id, id).toBe(card);
    }
    for (const id of [
      'gemini-3.1-flash', 'other/nano-banana-pro', 'fal-ai/unknown', 'viduq3-pro',
      'MiniMax-M3.1-Flash', 'MiniMax-H3-Speech', 'minimax-speech-02', 'speech-02-hd',
      'speech-02-turbo', 'minimax-audio', 'minimax-unknown', 'totally-unknown-model-xyz',
    ]) expect.soft(getVendorCard(id), id).toBeUndefined();
    expect(getVendorCard('doubao-seedance-2-5-260628')?.modality).toBe('video');
    expect(getVendorCard('wan-v2.6-image')?.vendor).toBe('wan');
    expect(getVendorCard('generic-t2i')?.aliases).toContain('t2i');
    expect(getVendorCard('seed-audio-1.0')).toMatchObject({ id: 'seedaudio', modality: 'audio' });
    expect(summarizeVendorCardForSkill('totally-unknown-model-xyz')).toBeUndefined();
  });
});
