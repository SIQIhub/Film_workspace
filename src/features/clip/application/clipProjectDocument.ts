import { createWorkspaceDocument } from '@/features/workbench/application/workspaceDocument';
import { useProjectStore } from '@/stores/projectStore';
import { clipProjectSchema, createEmptyClipProject, parseClipProject } from '../domain/clipProject';

export function getClipProjectDocumentKey(): string {
  const projectId = useProjectStore.getState().currentProjectId;
  return projectId?.trim() ? `storyboard-copilot:clip-project:v2:${projectId}` : 'storyboard-copilot:clip-project:v1';
}

export function openClipProjectDocument(key: string) {
  const document = createWorkspaceDocument(key, createEmptyClipProject, parseClipProject);
  return { load: () => clipProjectSchema.parse(document.load()), save: document.save, ensure: document.initialize, flush: document.flush };
}
