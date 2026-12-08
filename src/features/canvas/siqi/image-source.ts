import { getAssetPortableSource } from '@/features/assets/application/assetMediaStorage';
import { imageUrlToDataUrl } from '../application/imageData';

export async function imageToDataUrl(image: { url: string; storageKey?: string }) {
    return imageUrlToDataUrl(await getAssetPortableSource(image.url));
}
