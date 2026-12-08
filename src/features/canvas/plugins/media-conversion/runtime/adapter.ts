import type { LocalModelRuntime } from '../execution';
import { readLocalDepthRuntimeStatus, runLocalDepthEstimation } from './depth-runtime';
import { readLocalLineartRuntimeStatus, runLocalLineartEstimation } from './lineart-runtime';
import { readLocalPoseRuntimeStatus, runLocalPoseEstimation } from './pose-runtime';
import { LocalRuntimeClientError } from './local-runtime-session';

const modules = {
  depth: { label: '深度', status: readLocalDepthRuntimeStatus, run: runLocalDepthEstimation },
  lineart: { label: '线稿', status: readLocalLineartRuntimeStatus, run: runLocalLineartEstimation },
  pose: { label: '姿态', status: readLocalPoseRuntimeStatus, run: runLocalPoseEstimation },
} as const;

export const localConversionRuntime: LocalModelRuntime = {
  async run(source, operation, signal) {
    signal.throwIfAborted();
    const module = modules[operation];
    // Reuse the source status contract before transferring an original to the local model service.
    const status = await module.status(signal);
    signal.throwIfAborted();
    if (!status.configured) throw new LocalRuntimeClientError(`${operation}_model_not_configured`, status.reason || `本机${module.label}模型尚未配置`);
    if (!status.modelCached) throw new LocalRuntimeClientError(`${operation}_model_missing`, status.reason || `本机${module.label}模型文件尚未安装`);
    if (!status.ready) throw new LocalRuntimeClientError(`${operation}_runtime_not_ready`, status.reason || `本机${module.label}模型尚未就绪`);
    // loaded=false is valid for a ready service that loads its cached model on first inference.
    return module.run(source, signal);
  },
};
