import { QueryClientProvider } from '@tanstack/react-query';
import { SiqiComponentsProvider } from '@/features/canvas/siqi/SiqiComponentsProvider';
import { AppModal } from '@/features/canvas/siqi/app-modal';
import PoseLibraryAdminPage from './pose-library-page';
import { poseQueryClient } from '../application/api';
import './pose-host.css';

export function PoseLibraryManager({ open, onClose }: { open: boolean; onClose: () => void }) {
  return <QueryClientProvider client={poseQueryClient}><SiqiComponentsProvider><AppModal open={open} onCancel={onClose} title={null} footer={null} width="min(1200px,calc(100vw - 40px))" centered rootClassName="pose-library-modal pose-manager-modal canvas-themed-surface" styles={{ body: { maxHeight: 'calc(100dvh - 100px)', overflowY: 'auto' } }}><PoseLibraryAdminPage /></AppModal></SiqiComponentsProvider></QueryClientProvider>;
}
