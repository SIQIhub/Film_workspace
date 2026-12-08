import { invoke, isTauri } from '@tauri-apps/api/core';
import { getAssetPortableSource } from '@/features/assets/application/assetMediaStorage';

export interface DetectedFaceBox {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  normX: number;
  normY: number;
  normW: number;
  normH: number;
  confidence: number;
}

export interface FaceDetectionOutput {
  imageWidth: number;
  imageHeight: number;
  faces: DetectedFaceBox[];
}

export async function detectImageFacesNative(input: {
  source: string;
  confThreshold?: number;
  iouThreshold?: number;
}): Promise<FaceDetectionOutput> {
  if (!isTauri()) {
    throw new Error('Native UltraFace detector requires Tauri desktop runtime.');
  }
  return invoke<FaceDetectionOutput>('detect_image_faces', {
    source: await getAssetPortableSource(input.source),
    confThreshold: input.confThreshold ?? null,
    iouThreshold: input.iouThreshold ?? null,
  });
}
