import { createStoryboardRow, type StoryboardRow } from '@/features/canvas/siqi/batch/storyboard-model';
import type { StoryboardImport } from '@/features/canvas/siqi/batch/hostStoryboardImport';
import type { AgentCanvasPlan } from './agentCanvasPlan';

/** Map Home Agent plan shots onto production StoryboardRow[] (not loose imageNodes). */
export function agentPlanToStoryboardImport(plan: AgentCanvasPlan, sourceNodeIds?: string[]): StoryboardImport {
  const rows: StoryboardRow[] = plan.shots.map((shot, index) => createStoryboardRow(index + 1, {
    id: globalThis.crypto.randomUUID(),
    plotDescription: shot.title,
    imageGenerationPrompt: shot.prompt,
    videoMotionPrompt: shot.prompt,
    imagePromptTemplateVariables: {
      modelId: shot.modelId,
      aspectRatio: shot.aspectRatio,
      resolution: shot.resolution,
    },
  }));
  return {
    title: plan.title,
    rows,
    sourceNodeIds: sourceNodeIds?.length ? [...new Set(sourceNodeIds)] : undefined,
  };
}
