import { invoke } from '@tauri-apps/api/core';

export interface MediaKitCliStatus {
  supported: boolean;
  installed: boolean;
  version: string | null;
  path: string | null;
  error?: string | null;
}
export const getMediaKitStatus = () => invoke<MediaKitCliStatus>('mediakit_status');
export const installMediaKit = () => invoke<MediaKitCliStatus>('mediakit_install');
export const diagnoseMediaKit = (credentialToken: string) => invoke<unknown>('mediakit_doctor', { credentialToken });
