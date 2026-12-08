import { expect, it } from 'vitest';
import { readBrowserJobRecord } from './browserJobRecords';

it('retains audio response metadata when restoring a persisted browser job', () => {
  const job = { job_id: 'audio', status: 'succeeded', results: [{ kind: 'audio', source: '/sound.pcm',
    metadata: { format: 'pcm', duration: 1, subtitle: { text: 'fixture' }, logId: 'fixture-log' } }] };
  expect(readBrowserJobRecord(JSON.parse(JSON.stringify({ audio: job })), 'audio')).toEqual(job);
  expect(() => readBrowserJobRecord({ other: job }, 'other')).toThrow('任务记录编号');
});
