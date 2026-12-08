import { z } from 'zod';
import { redactSensitiveValue } from '@/features/canvas/agent/application/agentRedaction';
import {
  deleteBibleEntry,
  listBibleEntries,
  suggestAssetBindingsForPlot,
  upsertBibleEntry,
} from '@/features/bible/bibleStore';
import { ensureKnowledgeService } from '@/features/knowledge/application/ensureKnowledgeService';
import { useKnowledgeStore } from '@/features/knowledge/application/knowledgeStore';
import { defineScopedAgentTool, type ScopedAgentTool } from './scopedAgentToolDefinition';

const kindSchema = z.enum(['world', 'character', 'scene', 'prop', 'other']);
const text = z.string().trim().min(1);

function sanitizeVaultTitle(raw: string): string {
  return raw.replace(/[\\/:*?"<>|]+/g, '_').trim().slice(0, 80) || '设定条目';
}

const baseBibleTools = (scope: 'home' | 'canvas'): ScopedAgentTool[] => [
  defineScopedAgentTool({
    name: 'bible_list',
    scope,
    risk: 'read',
    description: 'List project world-bible entries (world, character, scene, prop, other). Read-only.',
    schema: z.object({
      kind: kindSchema.nullable().optional(),
    }).strict(),
    async execute(input, context) {
      const entries = await listBibleEntries(input.kind ?? undefined, scope === 'canvas' ? context.projectId : undefined);
      return redactSensitiveValue({ count: entries.length, entries: entries.slice(0, 200) });
    },
  }),
  defineScopedAgentTool({
    name: 'bible_upsert',
    scope,
    risk: 'edit',
    description: 'Create or update one world-bible entry (world, character, scene, prop, other) and mirror it into the Knowledge Vault. Requires approval.',
    schema: z.object({
      id: text.max(120).nullable().optional(),
      kind: kindSchema,
      title: text.max(200),
      body: z.string().max(50_000),
      tags: z.array(z.string().max(80)).max(30).nullable().optional(),
    }).strict(),
    async execute(input, context) {
      const saved = await upsertBibleEntry({
        id: input.id ?? undefined,
        projectId: scope === 'canvas' ? context.projectId : undefined,
        kind: input.kind,
        title: input.title,
        body: input.body,
        tags: input.tags ?? [],
      });
      let knowledgePath: string | undefined;
      try {
        const kb = await ensureKnowledgeService();
        const safeName = sanitizeVaultTitle(saved.title);
        const notePath = `设定与世界观/${saved.kind}/${saved.projectId ? sanitizeVaultTitle(saved.id) : safeName}.md`;
        const tagLine = saved.tags.length ? `\n标签：${saved.tags.map((t) => `#${t}`).join(' ')}\n` : '';
        const mdContent = `# ${saved.title}\n\n- **设定分类**：${saved.kind}${tagLine}\n---\n\n${saved.body}\n`;
        await kb.write(notePath, mdContent, false);
        await useKnowledgeStore.getState().refresh();
        knowledgePath = notePath;
      } catch {
        // Knowledge vault sync is best-effort in headless test environments.
      }
      return redactSensitiveValue({ entry: saved, ...(knowledgePath ? { knowledgePath } : {}) });
    },
  }),
  defineScopedAgentTool({
    name: 'bible_delete',
    scope,
    risk: 'destructive',
    description: 'Delete one world-bible entry by id. Destructive; requires explicit approval.',
    schema: z.object({ id: text.max(120) }).strict(),
    async execute(input, context) {
      const deleted = await deleteBibleEntry(input.id, scope === 'canvas' ? context.projectId : undefined);
      return { id: input.id, deleted };
    },
  }),
  defineScopedAgentTool({
    name: 'bible_suggest_bindings',
    scope,
    risk: 'read',
    description: 'Suggest storyboard row assetBindings ({ entryId, role, reason }) from plot text against registered bible entries.',
    schema: z.object({
      plotText: text.max(10_000),
      kind: kindSchema.nullable().optional(),
    }).strict(),
    async execute(input, context) {
      const suggestions = await suggestAssetBindingsForPlot(input.plotText, input.kind ?? undefined, scope === 'canvas' ? context.projectId : undefined);
      return redactSensitiveValue({ suggestions });
    },
  }),
];

export const scopedBibleTools: ScopedAgentTool[] = [
  ...baseBibleTools('home'),
  ...baseBibleTools('canvas'),
];
