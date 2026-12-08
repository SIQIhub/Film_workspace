import { z } from 'zod';
import {
  CLIP_AGENT_TOOL_NAMES,
  CLIP_EXTENDED_TOOL_NAMES,
  getOscClipEditingHost,
  isClipReadOnly,
} from '@/features/clip/application/oscClipEditingHost';
import { defineScopedAgentTool } from './scopedAgentToolDefinition';

const text = z.string().trim().min(1);
const nullableText = z.string().nullable().optional();
const nullableNumber = z.number().nullable().optional();

const toolDefinitions = {
  clip_get_project: {
    description: 'Read the in-process OpenReel clip project (timeline, media library, revision).',
    schema: z.strictObject({}),
  },
  clip_add_media: {
    description: 'Register one media item in the clip project library. Requires assetId or url.',
    schema: z.strictObject({
      assetId: nullableText,
      url: nullableText,
      title: nullableText,
      durationSeconds: nullableNumber,
      mediaId: nullableText,
    }),
  },
  clip_add_clip: {
    description: 'Place a library media item on the timeline (default main track).',
    schema: z.strictObject({
      mediaId: text,
      trackId: nullableText,
      start: nullableNumber,
      duration: nullableNumber,
      clipId: nullableText,
    }),
  },
  clip_trim_clip: {
    description: 'Adjust clip start offset on the timeline and/or duration.',
    schema: z.strictObject({
      clipId: text,
      start: nullableNumber,
      duration: nullableNumber,
    }),
  },
  clip_remove_clip: {
    description: 'Remove one clip from the timeline by clipId.',
    schema: z.strictObject({ clipId: text }),
  },
  clip_split_clip: {
    description: 'Split a timeline clip at the specified playheadSec.',
    schema: z.strictObject({
      clipId: text,
      playheadSec: z.number().positive(),
    }),
  },
  clip_duplicate_clip: {
    description: 'Duplicate an existing timeline clip immediately after the original.',
    schema: z.strictObject({ clipId: text }),
  },
  clip_close_gap: {
    description: 'Close the timeline gap immediately preceding a clip.',
    schema: z.strictObject({ clipId: text }),
  },
  clip_cut_silences: {
    description: 'Automatically detect and remove silent pauses in spoken clips and close gaps.',
    schema: z.strictObject({ clipId: nullableText }),
  },
  clip_insert_creation: {
    description: 'Insert a pending AI generation slot (待生成片段) onto the timeline.',
    schema: z.strictObject({
      kind: z.enum(['video', 'image', 'audio', 'subtitle', 'group']).nullable().optional(),
      startSec: nullableNumber,
      durationSec: nullableNumber,
      label: nullableText,
      prompt: nullableText,
      trackId: nullableText,
    }),
  },
  clip_fill_creation: {
    description: 'Recover the original accepted generation job and place its verified media in the pending timeline slot. Never submits a job.',
    schema: z.strictObject({
      creationId: text,
      mediaUrl: nullableText,
      title: nullableText,
      durationSeconds: nullableNumber,
      assetId: nullableText,
      prompt: nullableText,
      modelId: nullableText,
    }),
  },
  clip_import_from_canvas: {
    description: 'Import a canvas video node payload into the clip media library (nodeId plus assetId or url).',
    schema: z.strictObject({
      nodeId: text,
      assetId: nullableText,
      url: nullableText,
      durationSeconds: nullableNumber,
      title: nullableText,
    }),
  },
  clip_export_to_canvas: {
    description: 'Build an export descriptor for returning clips to the canvas (does not create a canvas node).',
    schema: z.strictObject({
      clipIds: z.array(text).max(200).nullable().optional(),
      title: nullableText,
      assetId: nullableText,
    }),
  },
};

export const clipAgentTools = [...CLIP_AGENT_TOOL_NAMES, ...CLIP_EXTENDED_TOOL_NAMES].map((name) => (
  defineScopedAgentTool({
    ...toolDefinitions[name],
    name,
    scope: 'clip',
    risk: isClipReadOnly(name) ? 'read' : 'edit',
    async execute(input) {
      const host = getOscClipEditingHost();
      await host.ensureReady();
      return host.executeTool(name, input);
    },
  })
));
