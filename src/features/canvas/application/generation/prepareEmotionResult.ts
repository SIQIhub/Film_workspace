import { normalizeGenerationJobResults, type GenerationJobStatus } from '@/commands/ai';
import { useCanvasStore } from '@/stores/canvasStore';
import { getAssetPortableSource, persistAssetMedia } from '@/features/assets/application/assetMediaStorage';
import type { NodeImageData } from '../../domain/canvasNodes';
import { compositeEmotionImage } from '../../siqi/canvas-emotion';
import { detectAspectRatio } from '../imageData';
import { captureGenerationContext, generationCanvasMutations } from './canvasMutations';

/** Keep the source-sized SIQI composite durable before publishing a successful result. */
export async function prepareEmotionResult(nodeId: string, job: GenerationJobStatus): Promise<GenerationJobStatus> {
  const node = useCanvasStore.getState().nodes.find(candidate => candidate.id === nodeId);
  const recipe = (node?.data as NodeImageData | undefined)?.imageEmotionComposite;
  if (!recipe || job.status !== 'succeeded') return job;
  const cached = { ...((node!.data.imageEmotionResults as Record<string, string> | undefined) ?? {}) };
  const context = captureGenerationContext(nodeId);
  const mutations = generationCanvasMutations(typeof node!.data.generationAgentTurnId === 'string' ? node!.data.generationAgentTurnId : undefined, context);
  const outputs = normalizeGenerationJobResults(job).map(result => ({ ...result }));
  try {
    for (const output of outputs) {
      if (output.kind !== 'image') continue;
      const source = output.source;
      if (!cached[source]) {
        const [original, generated] = await Promise.all([getAssetPortableSource(recipe.original), getAssetPortableSource(source)]);
        const composite = await compositeEmotionImage(original, generated, recipe.region, recipe.faceBox);
        const aspectRatio = await detectAspectRatio(composite);
        cached[source] = await persistAssetMedia(composite, false, 'image');
        const current = useCanvasStore.getState().nodes.find(candidate => candidate.id === nodeId);
        mutations.assertCurrent();
        if ((current?.data.generationJobId || current?.data.generationLastJobId) !== job.job_id) {
          throw new Error('表情结果所属任务已改变，未覆盖当前图片。');
        }
        mutations.updateNodeData(nodeId, { imageEmotionResults: cached, aspectRatio });
      }
      output.source = cached[source];
    }
    return { ...job, result: outputs[0]?.source ?? job.result, results: outputs };
  } finally { context.dispose(); }
}
