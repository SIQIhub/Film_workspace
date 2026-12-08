import { QueryClient } from '@tanstack/react-query';
import { getAssetDisplaySource } from '@/features/assets/application/assetMediaStorage';
import { poseLibrary } from './poseLibrary';
import type { AdminPoseLibraryItem, AdminPoseLibraryParams, PoseLibraryBulkAction, PoseLibraryCatalogParams, PoseLibraryItem } from '../domain/types';
export * from '../domain/types';
export { previewPoseLibraryPack, isAdultPoseSystem } from '../domain/importer';

export const poseQueryClient = new QueryClient({ defaultOptions: { queries: { retry: 1, staleTime: 5000 } } });
poseLibrary.subscribe(() => { void poseQueryClient.invalidateQueries(); });
const imageUrls = new Map<string, string>();
const urlKey = (item: Pick<PoseLibraryItem, 'id' | 'version'>, variant: 'thumb' | 'image') => `${item.id}:${item.version}:${variant}`;
async function resolveImages(items: Pick<PoseLibraryItem, 'id' | 'version'>[]) {
  const records = new Map(poseLibrary.snapshot().items.map((x) => [x.id, x]));
  await Promise.all(items.map(async (item) => {
    const record = records.get(item.id); if (!record) return;
    for (const variant of ['thumb', 'image'] as const) {
      const key = urlKey(item, variant); const source = variant === 'thumb' ? record.thumbnailSource : record.imageSource;
      if (source && !imageUrls.has(key)) { try { imageUrls.set(key, await getAssetDisplaySource(source)); } catch { /* Missing files stay visibly broken and cannot be used. */ } }
    }
  }));
}
export function poseLibraryFileUrl(item: Pick<PoseLibraryItem, 'id' | 'version'>, variant: 'thumb' | 'image' = 'thumb') { return imageUrls.get(urlKey(item, variant)) || 'data:image/png;base64,invalid'; }
export async function listPoseLibrary(params: PoseLibraryCatalogParams, signal?: AbortSignal) { signal?.throwIfAborted(); const result = await poseLibrary.list(params); await resolveImages(result.poses.flatMap((x) => x.items)); signal?.throwIfAborted(); return result; }
export async function listAdminPoseLibrary(params: AdminPoseLibraryParams, signal?: AbortSignal) { signal?.throwIfAborted(); const result = await poseLibrary.listAdmin(params); await resolveImages(result.items); signal?.throwIfAborted(); return result; }
export const copyPoseLibraryItems = (ids: string[]) => poseLibrary.copyForCanvas(ids);
export async function importPoseLibrary(input: { file: File; baseUrl: string; systems: string[] }) { if (input.file.size > 16 * 1024 * 1024) throw new Error('导入文件不能超过 16 MB'); return await poseLibrary.importPack(await input.file.text(), input.baseUrl, input.systems); }
export const syncPoseLibraryImages = (input: { limit?: number; retryFailed?: boolean }, signal?: AbortSignal) => poseLibrary.sync(input, signal);
export async function createPoseLibraryItem(input: { file: File; name: string; system: string; category: string; angle: string; code: string }) { return { item: await poseLibrary.create(input) }; }
export async function updatePoseLibraryItem(id: string, input: Partial<Pick<AdminPoseLibraryItem, 'name' | 'system' | 'category' | 'angle' | 'code' | 'enabled'>>) { return { item: await poseLibrary.update(id, input) }; }
export const deletePoseLibraryItem = (id: string) => poseLibrary.bulk({ action: 'delete', ids: [id] });
export const bulkPoseLibraryItems = (input: { action: PoseLibraryBulkAction; ids?: string[]; sourceKey?: string; system?: string }) => poseLibrary.bulk(input);
