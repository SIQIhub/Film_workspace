import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { v4 as uuidv4 } from 'uuid';
import { readWorkspaceRecord } from '@/features/assets/application/assetMediaStorage';
import { blobToDataUrl } from '@/features/canvas/application/imageData';
import { collectProjectMediaSources } from '@/features/portability/application/projectMedia';
import { WEB_PROJECT_BUNDLE_MAX_BYTES } from '@/features/portability/application/types';
import { getProjectRecord } from './projectState';
import type {
  PortabilityProgress,
  ProjectBundlePreview,
  ProjectImportMode,
  ProjectImportResult,
} from '@/features/portability/application/types';

interface NativeProgressEvent extends PortabilityProgress {
  jobId: string;
}

interface NativeOperationOptions {
  signal?: AbortSignal;
  onProgress?: (progress: PortabilityProgress) => void;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException('The operation was cancelled.', 'AbortError');
  }
}

async function runNativeOperation<T>(
  command: string,
  args: Record<string, unknown>,
  options: NativeOperationOptions
): Promise<T> {
  throwIfAborted(options.signal);
  const jobId = uuidv4();
  const unlisten = await listen<NativeProgressEvent>('portability-progress', (event) => {
    if (event.payload.jobId !== jobId) return;
    const { stage, completed, total } = event.payload;
    options.onProgress?.({ stage, completed, total });
  });
  const handleAbort = () => {
    void invoke('cancel_portability_operation', { jobId });
  };
  options.signal?.addEventListener('abort', handleAbort, { once: true });
  try {
    throwIfAborted(options.signal);
    return await invoke<T>(command, { ...args, jobId });
  } finally {
    options.signal?.removeEventListener('abort', handleAbort);
    unlisten();
  }
}

export async function exportTauriProjectBundle(
  projectId: string,
  destinationPath: string,
  options: NativeOperationOptions = {}
): Promise<ProjectBundlePreview> {
  const record = await getProjectRecord(projectId);
  if (!record) throw new Error('项目不存在');
  const workspaceMedia: Record<string, string> = {};
  let totalBytes = 0;
  for (const { source } of collectProjectMediaSources(record)) {
    throwIfAborted(options.signal);
    if (!source.startsWith('asset-media:')) continue;
    const blob = await readWorkspaceRecord<Blob>('media', source);
    if (!blob?.size) continue;
    totalBytes += blob.size;
    if (totalBytes > WEB_PROJECT_BUNDLE_MAX_BYTES) throw new Error('项目内的浏览器素材超过 512 MB 导出限制。');
    workspaceMedia[source] = await blobToDataUrl(blob);
  }
  return runNativeOperation('export_project_bundle', { projectId, destinationPath, workspaceMedia }, options);
}

export function inspectTauriProjectBundle(
  path: string,
  options: NativeOperationOptions = {}
): Promise<ProjectBundlePreview> {
  return runNativeOperation('inspect_project_bundle', { path }, options);
}

export function importTauriProjectBundle(
  path: string,
  mode: ProjectImportMode,
  importedSuffix: string,
  options: NativeOperationOptions = {}
): Promise<ProjectImportResult> {
  return runNativeOperation('import_project_bundle', { path, mode, importedSuffix }, options);
}

export function writePortabilityTextFile(path: string, content: string): Promise<void> {
  return invoke('write_portability_text_file', { path, content });
}

export function readPortabilityTextFile(path: string): Promise<string> {
  return invoke<string>('read_portability_text_file', { path });
}
