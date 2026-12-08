import { z } from 'zod';

export const POSE_LIBRARY_MAX_USE = 16;
export const POSE_LIBRARY_DEFAULT_BASE_URL = 'https://ai-pose-gallery.anhao.app/';
export const POSE_LIBRARY_UPSTREAM_REPO = 'https://github.com/anhao/ai-pose-gallery-zh';
export const POSE_LIBRARY_ANGLES = ['正面', '斜侧', '侧面', '背面', '俯视', '仰视'] as const;
export const POSE_LIMITS = { importBytes: 16 * 1024 * 1024, importItems: 20000, imageBytes: 20 * 1024 * 1024, thumbBytes: 4 * 1024 * 1024, edge: 8192, pixels: 40 * 1024 * 1024, thumbEdge: 480 } as const;

const sourceSchema = z.object({ key: z.string().regex(/^[a-z0-9_-]{2,64}$/), name: z.string().max(120), attribution: z.string().max(300), homepage: z.string().max(500), baseUrl: z.string().max(600), createdAt: z.string(), updatedAt: z.string() }).strict();
const mediaRef = z.string().regex(/^asset-media:(?:image%2F(?:png|jpeg|webp)):[a-f0-9]{64}$/i);
export const poseItemSchema = z.object({
  id: z.string().min(1).max(64).regex(/^[\w-]+$/), sourceKey: z.string().min(2).max(64), externalKey: z.string().min(1).max(160), groupKey: z.string().min(1).max(230),
  code: z.string().max(40), name: z.string().min(1).max(160), system: z.string().min(1).max(80), category: z.string().min(1).max(80), angle: z.string().min(1).max(20),
  sortOrder: z.number().int().nonnegative(), enabled: z.boolean(), status: z.enum(['pending', 'ready', 'failed']), error: z.string().max(500).optional(), searchText: z.string().max(1100),
  remoteThumb: z.string().max(1200).optional(), remoteImage: z.string().max(1200).optional(),
  imageSource: mediaRef.optional(), thumbnailSource: mediaRef.optional(), imageSha256: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  imageMime: z.enum(['image/png', 'image/jpeg', 'image/webp']).optional(), imageBytes: z.number().int().min(0).max(POSE_LIMITS.imageBytes),
  width: z.number().int().min(0).max(POSE_LIMITS.edge), height: z.number().int().min(0).max(POSE_LIMITS.edge),
  syncedAt: z.string().optional(), createdAt: z.string(), updatedAt: z.string(), version: z.number().int().nonnegative(),
}).strict().superRefine((item, ctx) => {
  if (item.width * item.height > POSE_LIMITS.pixels) ctx.addIssue({ code: 'custom', message: '姿势图像素过多' });
  if (item.status === 'ready' && (!item.imageSource || !item.thumbnailSource || !item.imageSha256 || !item.imageMime || !item.width || !item.height || !item.imageBytes)) ctx.addIssue({ code: 'custom', message: '就绪姿势缺少原图或缩略图' });
});
export const poseLibrarySchema = z.object({ version: z.literal(1), sources: z.array(sourceSchema).max(20000), items: z.array(poseItemSchema).max(100000) }).strict().superRefine((data, ctx) => {
  const sources = new Set(data.sources.map((s) => s.key));
  const identities = new Set<string>();
  const ids = new Set<string>();
  if (sources.size !== data.sources.length) ctx.addIssue({ code: 'custom', message: '姿势来源 ID 重复' });
  for (const item of data.items) {
    const identity = `${item.sourceKey}:${item.externalKey}`;
    if (!sources.has(item.sourceKey) || ids.has(item.id) || identities.has(identity)) ctx.addIssue({ code: 'custom', message: '姿势来源缺失或条目身份重复' });
    ids.add(item.id); identities.add(identity);
  }
});
export type AdminPoseLibraryItem = z.infer<typeof poseItemSchema>;
export type AdminPoseLibrarySource = z.infer<typeof sourceSchema>;
export type PoseLibraryData = z.infer<typeof poseLibrarySchema>;
export type PoseLibraryFacet = { name: string; count: number };
export type PoseLibraryItem = Pick<AdminPoseLibraryItem, 'id' | 'angle' | 'width' | 'height' | 'version'>;
export type PoseLibraryPose = { key: string; code: string; name: string; system: string; category: string; sourceKey: string; items: PoseLibraryItem[] };
export type PoseLibraryCatalog = { poses: PoseLibraryPose[]; total: number; page: number; pageSize: number; facets: { systems: PoseLibraryFacet[]; categories: PoseLibraryFacet[]; angles: PoseLibraryFacet[] } };
export type PoseLibraryCatalogParams = { keyword?: string; system?: string; category?: string; angle?: string; page?: number; pageSize?: number };
export type AdminPoseLibraryParams = { keyword?: string; source?: string; system?: string; status?: string; page?: number; pageSize?: number };
export type AdminPoseLibrarySystem = { sourceKey: string; system: string; total: number; ready: number; enabled: number };
export type PoseLibraryStats = { total: number; ready: number; pending: number; failed: number; disabled: number };
export type AdminPoseLibraryPage = { items: AdminPoseLibraryItem[]; total: number; page: number; pageSize: number; stats: PoseLibraryStats; sources: AdminPoseLibrarySource[]; systems: AdminPoseLibrarySystem[] };
export type PoseLibraryBulkAction = 'enable' | 'disable' | 'delete' | 'resync';
export type PoseLibraryImportResult = { source: AdminPoseLibrarySource; format: string; total: number; created: number; updated: number; skipped: number; invalid: string[]; systems: { name: string; count: number; imported: boolean }[] };
export type PoseLibrarySyncResult = { processed: number; succeeded: number; failed: number; failures: { id: string; name: string; message: string }[]; stats: PoseLibraryStats };
export type PoseLibraryPackPreview = { format: 'ai-pose-gallery-zh' | 'yingce-pose-library'; sourceName: string; baseUrl: string; total: number; systems: { name: string; count: number }[] };
export type PoseCanvasImage = { itemId: string; assetId: string; source: string; thumbnailUrl: string; width: number; height: number; mimeType: string; name: string; angle: string; sourceKey: string; imageSha256: string };
export const emptyPoseLibrary = (): PoseLibraryData => ({ version: 1, sources: [], items: [] });
