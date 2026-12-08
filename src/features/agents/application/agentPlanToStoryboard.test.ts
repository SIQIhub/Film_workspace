import { describe, expect, it } from 'vitest';
import { agentPlanToStoryboardImport } from './agentPlanToStoryboard';
import { buildStoryboardBatchTableData } from '@/features/canvas/siqi/batch/hostStoryboardImport';
import type { AgentCanvasPlan } from './agentCanvasPlan';

describe('agentPlanToStoryboardImport', () => {
  it('maps plan shots into production storyboardRows with generation metadata', () => {
    const plan: AgentCanvasPlan = {
      title: '测试短片',
      script: '一只猫回家。',
      shots: [
        { title: '镜头 1', prompt: '橘猫走出小巷', modelId: 'model-a', aspectRatio: '16:9', resolution: '2K' },
        { title: '镜头 2', prompt: '橘猫跳上窗台', modelId: 'model-a', aspectRatio: '16:9', resolution: '2K' },
      ],
    };
    const imported = agentPlanToStoryboardImport(plan, ['script-1']);
    expect(imported.title).toBe('测试短片');
    expect(imported.sourceNodeIds).toEqual(['script-1']);
    expect(imported.rows).toHaveLength(2);
    expect(imported.rows[0]).toMatchObject({
      shotNumber: 1,
      plotDescription: '镜头 1',
      imageGenerationPrompt: '橘猫走出小巷',
      videoMotionPrompt: '橘猫走出小巷',
      imagePromptTemplateVariables: { modelId: 'model-a', aspectRatio: '16:9', resolution: '2K' },
    });
    const table = buildStoryboardBatchTableData(imported);
    expect(table).toMatchObject({ operation: 'creative', contentKind: 'storyboard', storyboardTitle: '测试短片' });
    expect(table.storyboardRows).toHaveLength(2);
    expect(table.rows.map((row) => row.prompt)).toEqual(['橘猫走出小巷', '橘猫跳上窗台']);
  });
});
