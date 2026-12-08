const OPEN_CLIP_WORKSPACE_EVENT = 'storyboard:open-clip-workspace';

export interface OpenClipWorkspaceEventDetail {
  /** When set, navigate to studio clip view instead of in-canvas drawer. */
  preferStudioView?: boolean;
}

export function openClipWorkspacePanel(detail: OpenClipWorkspaceEventDetail = {}): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<OpenClipWorkspaceEventDetail>(OPEN_CLIP_WORKSPACE_EVENT, { detail }));
}

export function subscribeOpenClipWorkspacePanel(
  callback: (detail: OpenClipWorkspaceEventDetail) => void,
): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = (event: Event) => {
    const customEvent = event as CustomEvent<OpenClipWorkspaceEventDetail>;
    callback(customEvent.detail ?? {});
  };
  window.addEventListener(OPEN_CLIP_WORKSPACE_EVENT, handler as EventListener);
  return () => window.removeEventListener(OPEN_CLIP_WORKSPACE_EVENT, handler as EventListener);
}