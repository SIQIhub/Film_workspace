import { QueryClientProvider } from '@tanstack/react-query';
import { SiqiComponentsProvider } from '@/features/canvas/siqi/SiqiComponentsProvider';
import { CanvasPoseLibraryModal } from './canvas-pose-library-modal';
import { poseQueryClient } from '../application/api';
import type { PoseCanvasImage } from '../domain/types';
import './pose-host.css';

export type { PoseCanvasImage } from '../domain/types';
export function PoseLibraryPicker(props: { open: boolean; onClose: () => void; onInsert: (images: PoseCanvasImage[]) => Promise<unknown>; onManage: () => void }) {
  return <QueryClientProvider client={poseQueryClient}><SiqiComponentsProvider><CanvasPoseLibraryModal {...props} /></SiqiComponentsProvider></QueryClientProvider>;
}
