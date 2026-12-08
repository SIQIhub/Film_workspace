import type { AgentScope } from '@/features/canvas/agent/domain/agentModel';
import { ensureDiskHydrated, getSqiSkillStoreSnapshot } from '../domain/sqiSkillStore';
import type { Skill } from '../domain/types';

export type SkillSurface = AgentScope | 'all';

const BUILTIN_SURFACES: Readonly<Record<string, readonly SkillSurface[]>> = {
  'aigc-text-to-singlefilm-v3': ['home', 'canvas', 'clip'],
  'aigc-film-assets': ['home', 'canvas', 'stage'],
  'mokeaigc-v25': ['home', 'canvas', 'stage'],
  imagegen: ['home', 'canvas', 'stage'],
  'grid-image-generation': ['home', 'canvas', 'stage'],
  'video-gen': ['home', 'canvas', 'stage', 'clip'],
  'audio-gen': ['home', 'canvas', 'clip'],
  'mg-sdk': ['home', 'canvas', 'clip'],
  'video-cut-craft': ['clip', 'canvas'],
  'spoken-video-cut-packaging': ['clip', 'canvas'],
  'editing-review': ['clip', 'canvas', 'stage'],
  'skill-creator': ['home', 'canvas'],
};

export interface SkillCatalogEntry {
  id: string;
  name: string;
  summary: string;
  source: 'builtin' | 'user';
  surfaces: readonly SkillSurface[];
}

function toEntry(skill: Skill, source: SkillCatalogEntry['source']): SkillCatalogEntry {
  return {
    id: skill.skillId,
    name: skill.skillName,
    summary: skill.description || '',
    source,
    surfaces: source === 'builtin' ? (BUILTIN_SURFACES[skill.skillId] ?? ['canvas']) : ['all'],
  };
}

export function listSkillCatalog(): SkillCatalogEntry[] {
  return Object.values(getSqiSkillStoreSnapshot().records)
    .map(({ skill }) => toEntry(skill, skill.isBuiltin && !skill.isOverridden ? 'builtin' : 'user'))
    .sort((left, right) => left.source.localeCompare(right.source) || left.name.localeCompare(right.name, 'zh'));
}

export async function refreshInstalledSkillCatalog(): Promise<SkillCatalogEntry[]> {
  await ensureDiskHydrated(true);
  return listSkillCatalog();
}
