export const POSE_LIBRARY_SETTINGS_EVENT = 'canvas:pose-library-settings';
let requested = false;
/** The caller opens Settings → promptManagement; this preserves the nested request across mounting. */
export function requestPoseLibraryManagement(): void { requested = true; window.dispatchEvent(new Event(POSE_LIBRARY_SETTINGS_EVENT)); }
export function consumePoseLibraryManagementRequest(): boolean { const value = requested; requested = false; return value; }
