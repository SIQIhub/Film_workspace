import type { MediaConversionNodeState } from '../media-conversion/contracts';
import type { ArtCritiqueNodeState } from '../ai-art-critique/source/contracts';

/** Data-only port for migrated SIQI components. The host remains the graph owner. */
export interface SourceNode {
  id: string;
  type: string;
  title?: string;
  metadata?: {
    content?: string; previewContent?: string; storageKey?: string; mimeType?: string; bytes?: number;
    naturalWidth?: number; naturalHeight?: number; durationMs?: number;
    mediaConversion?: MediaConversionNodeState; artCritique?: ArtCritiqueNodeState;
  };
}
