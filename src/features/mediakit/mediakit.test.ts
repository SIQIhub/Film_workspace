import { describe, expect, it } from 'vitest';
import { MEDIAKIT_TOOLS, mediaKitParams, mediaKitProfile } from './catalog';
import { mediaKitOutputs, mediaKitFailure, MediaKitAdapter } from './adapter';
import { channelProfileSchema } from '@/features/channels/domain/profile';
import type { JobInput } from '@/features/channels/runtime/types';

describe('MediaKit processing contract', () => {
  it('exposes the approved 14 tools and five batch operations without LLM tools', () => {
    expect(MEDIAKIT_TOOLS).toHaveLength(14);
    expect(MEDIAKIT_TOOLS.filter(tool => tool.batch).map(tool => tool.id)).toEqual([
      'erase-video-subtitle', 'matte-greenscreen-video', 'matte-portrait-video', 'face-swap-video', 'lip-sync',
    ]);
    for (const tool of MEDIAKIT_TOOLS) expect(channelProfileSchema.safeParse(mediaKitProfile(tool.id)).success).toBe(true);
  });
  it('constructs one target face and keeps each input in its declared role', () => {
    expect(mediaKitParams('face-swap-video', {}, { source: 'C:/片源/人物.mov', image: 'C:/人物.png' }))
      .toEqual({ video_url: 'C:/片源/人物.mov', face_mappings: [{ target_face_url: 'C:/人物.png' }] });
    expect(() => mediaKitParams('lip-sync', {}, { source: 'clip.mp4' })).toThrow('音频');
  });
  it('keeps transparent MOV free of a solid background and validates dimensions/options', () => {
    expect(mediaKitParams('matte-portrait-video', { format: 'MOV', background_color: 'green' }, { source: 'clip.mov' }))
      .toEqual({ video_url: 'clip.mov', format: 'MOV' });
    expect(() => mediaKitParams('matte-portrait-video', { format: 'AVI' }, { source: 'clip.mov' })).toThrow();
    expect(() => mediaKitParams('enhance-image', { multiple: 9, tool_version: 'standard' }, { source: 'a.png' })).toThrow();
  });
  it('does not accept an error envelope as successful output', () => {
    expect(mediaKitFailure({ success: false, error: { message: '余额不足' } })?.message).toContain('余额不足');
    expect(() => mediaKitOutputs('matte-portrait-video', { status: 'completed' })).toThrow('结果');
  });
  it('requires and labels both separated audio tracks', () => {
    const outputs = mediaKitOutputs('separate-voice', { voice_audio_url: 'https://out.test/voice.wav', background_audio_url: 'https://out.test/bg.wav' });
    expect(outputs.map(output => output.kind === 'audio' && output.metadata?.label)).toEqual(['人声', '背景音']);
    expect(() => mediaKitOutputs('separate-voice', { voice_audio_url: 'https://out.test/voice.wav' })).toThrow('背景音');
  });
  it('keeps scene times in a report and chronological clip metadata', () => {
    const outputs = mediaKitOutputs('segment-scenes', { segments: [
      { start_time: 4, end_time: 8, segment_video_url: 'https://out.test/2.mp4' },
      { start_time: 0, end_time: 4, segment_video_url: 'https://out.test/1.mp4' },
    ] });
    expect(outputs[0].kind).toBe('text');
    expect(outputs.flatMap(output => output.kind === 'video' ? [output.metadata?.startSeconds] : [])).toEqual([0, 4]);
  });
  it('queries an accepted job without submitting it again', async () => {
    const receipts: string[] = [];
    const adapter = new MediaKitAdapter({ credential: 'opaque-token', submit: {},
      invoke: async (command) => { receipts.push(command); return { status: 'completed', result: { video_url: 'https://out.test/clip.mp4' } }; },
      onSubmitted: async () => { throw new Error('query must not submit'); },
    });
    const input = { modelId: 'matte-portrait-video', params: {}, refs: [] } as unknown as JobInput;
    expect((await adapter.poll(input, 'accepted-123')).state).toBe('done');
    expect(receipts).toEqual(['mediakit_query']);
  });
  it('persists only a validated receipt, never echoed input or signed upload addresses', async () => {
    const saved: Record<string, unknown> = {};
    const adapter = new MediaKitAdapter({ credential: 'opaque-token', submit: saved,
      invoke: async () => ({ success: true, task_id: 'accepted-1', request_id: 'request-1', video_url: 'https://upload.test/?secret=value' }),
      onSubmitted: async (_id, checkpoint) => { Object.assign(saved, checkpoint); },
    });
    const input = { modelId: 'matte-portrait-video', params: {}, refs: [] } as unknown as JobInput;
    expect((await adapter.submit(input)).state).toBe('submitted');
    expect(saved).toEqual({ success: true, task_id: 'accepted-1', request_id: 'request-1' });
  });
  it('chains commentary using the business script id and a stable second-stage token', async () => {
    const submissions: Record<string, unknown>[] = [];
    const saved: Record<string, unknown> = { stage: 'script-accepted' };
    const adapter = new MediaKitAdapter({ credential: 'opaque-token', submit: saved,
      invoke: async (command, args) => {
        if (command === 'mediakit_query') return { status: 'completed', drama_script_task_id: 'business-script' };
        submissions.push(args!); return { success: true, task_id: 'recap-receipt' };
      },
      onSubmitted: async (id, checkpoint) => { expect(id).toBe(checkpoint.stage === 'recap' ? 'recap-receipt' : 'script-receipt'); Object.assign(saved, checkpoint); },
    });
    const input = { modelId: 'drama-recap', params: { client_token: 'attempt-1', speaker_config: { voice_type: 'Yunxi' } }, refs: [] } as unknown as JobInput;
    expect((await adapter.poll(input, 'script-receipt')).state).toBe('pending');
    expect(submissions[0]).toMatchObject({ tool: 'drama-recap', params: { drama_script_task_id: 'business-script', client_token: 'attempt-1-recap' } });
    expect(saved.stage).toBe('recap');
  });
});

it.each(['lost', 'invalid', 'disk'])('checkpoints the script before recap and blocks uncertain replay: %s', async mode => {
  const input = { modelId: 'drama-recap', params: { client_token: 'stable' } } as unknown as JobInput;
  let saved: Record<string, unknown> = { stage: 'script-accepted', task_id: 'script-id' };
  let executions = 0;
  const adapter = new MediaKitAdapter({ credential: 'opaque', submit: saved, onSubmitted: async (_, checkpoint) => {
    if (mode === 'disk') throw new Error('disk failure');
    saved = checkpoint;
  }, invoke: async command => {
    if (command === 'mediakit_query') return { status: 'completed', drama_script_task_id: 'business-id' };
    executions++;
    expect(saved).toMatchObject({ stage: 'recap-submitting', script_task_id: 'script-id', drama_script_task_id: 'business-id' });
    if (mode === 'lost') throw new Error('socket closed');
    return { success: true };
  } });
  await expect(adapter.poll(input, 'script-id')).rejects.toThrow(mode === 'disk' ? 'disk failure' : '核对');
  expect(executions).toBe(mode === 'disk' ? 0 : 1);
  if (mode !== 'disk') {
    const restored = new MediaKitAdapter({ credential: 'opaque', submit: saved, onSubmitted: async () => {}, invoke: async () => { throw new Error('unexpected CLI call'); } });
    await expect(restored.poll(input, 'script-id')).rejects.toThrow('核对');
  }
});

it('only queries a legacy script receipt whose older client may have already submitted recap', async () => {
  let checkpoint = {};
  const calls: string[] = [];
  const adapter = new MediaKitAdapter({ credential: 'opaque', submit: { stage: 'script', task_id: 'script-id' },
    onSubmitted: async (_, saved) => { checkpoint = saved; },
    invoke: async command => { calls.push(command); return { status: 'completed', drama_script_task_id: 'business-id' }; },
  });
  const input = { modelId: 'drama-recap', params: { client_token: 'stable' } } as unknown as JobInput;
  await expect(adapter.poll(input, 'script-id')).rejects.toThrow('核对');
  expect(calls).toEqual(['mediakit_query']);
  expect(checkpoint).toMatchObject({ stage: 'recap-submitting', script_task_id: 'script-id', drama_script_task_id: 'business-id' });
});
