export const POSE_LIBRARY_PICKER_EVENT = 'canvas:pose-library-picker';
export interface PoseLibraryPickerRequest { position?: { x: number; y: number } }
export function requestPoseLibraryPicker(request: PoseLibraryPickerRequest = {}) {
  window.dispatchEvent(new CustomEvent(POSE_LIBRARY_PICKER_EVENT, { detail: request }));
}
