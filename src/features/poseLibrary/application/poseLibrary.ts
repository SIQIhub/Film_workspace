// Ported catalogue/import/sync/copy semantics from SIQI internal/poselibrary and pose_library_bridge.go.
import type { LocalDocument } from '@/features/workbench/application/workbenchPersistence';
import { createWorkspaceDocument } from '@/features/workbench/application/workspaceDocument';
import { saveAsset, type AssetRecord } from '@/features/assets/application/assetCatalog';
import { angleRank, clip, normalizeAngle, parsePosePack, resolvePoseRemote, validatePoseRemoteUrl } from '../domain/importer';
import { emptyPoseLibrary, poseLibrarySchema, POSE_LIBRARY_MAX_USE, POSE_LIMITS, type AdminPoseLibraryItem, type AdminPoseLibraryParams, type AdminPoseLibraryPage, type PoseLibraryData, type PoseLibraryStats, type PoseLibraryCatalog, type PoseLibraryCatalogParams, type PoseLibraryBulkAction, type PoseLibraryImportResult, type PoseLibrarySyncResult, type PoseCanvasImage, type PoseLibraryFacet } from '../domain/types';
import { downloadPoseImage, inspectPoseImage, makePoseThumbnail, persistPoseBlob, readPoseBlob, sha256Blob, type InspectedPoseImage } from './media';

export const POSE_LIBRARY_STORAGE_KEY = 'storyboard-copilot:pose-library:v1';
type Dependencies = { document: LocalDocument<PoseLibraryData>; persistBlob: (blob: Blob) => Promise<string>; readBlob: (source: string) => Promise<Blob>; inspectImage: (blob: Blob) => Promise<InspectedPoseImage>; thumbnail: (image: InspectedPoseImage) => Promise<Blob>; download: typeof downloadPoseImage; saveAsset: (input: Parameters<typeof saveAsset>[0]) => Promise<AssetRecord> };
const search = (item: AdminPoseLibraryItem, keyword = '') => !keyword || item.searchText.includes(keyword.toLocaleLowerCase().trim());
const searchText = (item: Pick<AdminPoseLibraryItem, 'name' | 'system' | 'category' | 'code' | 'angle' | 'externalKey'>, keywords: string[] = []) => clip([item.name, item.system, item.category, item.code, item.angle, item.externalKey, ...keywords].join(' ').toLocaleLowerCase(), 1000);
const pageValues = (page?: number, size?: number) => [Math.max(1, Math.trunc(page || 1)), Math.max(1, Math.min(60, Math.trunc(size || 24)))];
const ordered = (items: AdminPoseLibraryItem[]) => [...items].sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id));
export function poseStats(items: AdminPoseLibraryItem[]): PoseLibraryStats { return { total: items.length, ready: items.filter((x) => x.status === 'ready').length, pending: items.filter((x) => x.status === 'pending').length, failed: items.filter((x) => x.status === 'failed').length, disabled: items.filter((x) => !x.enabled).length }; }

export class PoseLibraryService {
  private data = emptyPoseLibrary(); private initialized?: Promise<void>; private pending: Promise<unknown> = Promise.resolve();
  private listeners = new Set<() => void>(); private syncing = false;
  constructor(private readonly deps: Dependencies) {}
  initialize = () => this.initialized ??= (async () => { await this.deps.document.initialize?.(); this.data = poseLibrarySchema.parse(this.deps.document.load()); const status = this.deps.document.status(); if (status.mode === 'memory') throw new Error(`姿势库未能持久保存：${status.reason}`); })();
  snapshot = (): PoseLibraryData => structuredClone(this.data);
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private async commit(next: PoseLibraryData): Promise<void> {
    const verified = poseLibrarySchema.parse(next); const previous = this.data;
    this.deps.document.save(verified);
    try { await this.deps.document.flush?.(); if (this.deps.document.status().mode === 'memory') throw new Error('姿势库仅保留在内存，保存失败'); }
    catch (error) { this.deps.document.save(previous); try { await this.deps.document.flush?.(); } catch { /* Preserve the original failure; memory state is not reported as a save. */ } throw error; }
    this.data = verified; this.listeners.forEach((listener) => listener());
  }
  private transaction<T>(operation: () => Promise<T>): Promise<T> { const task = this.pending.then(async () => { await this.initialize(); return await operation(); }); this.pending = task.catch(() => undefined); return task; }
  restore(data: unknown): Promise<void> { const parsed = poseLibrarySchema.parse(data); return this.transaction(async () => { for (const item of parsed.items) { for (const source of [item.imageSource, item.thumbnailSource]) if (source) await this.deps.readBlob(source); } await this.commit(parsed); }); }
  async listAdmin(query: AdminPoseLibraryParams = {}): Promise<AdminPoseLibraryPage> {
    await this.initialize(); const [page, pageSize] = pageValues(query.page, query.pageSize || 50); const all = ordered(this.data.items);
    const items = all.filter((x) => search(x, query.keyword) && (!query.source || x.sourceKey === query.source) && (!query.system || x.system === query.system) && (!query.status || x.status === query.status));
    const systems = new Map<string, AdminPoseLibraryPage['systems'][number]>();
    for (const item of all) { const key = JSON.stringify([item.sourceKey, item.system]); const entry = systems.get(key) || { sourceKey: item.sourceKey, system: item.system, total: 0, ready: 0, enabled: 0 }; entry.total++; if (item.status === 'ready') entry.ready++; if (item.enabled) entry.enabled++; systems.set(key, entry); }
    return { items: items.slice((page - 1) * pageSize, page * pageSize), total: items.length, page, pageSize, stats: poseStats(all), sources: this.data.sources, systems: [...systems.values()] };
  }
  async list(query: PoseLibraryCatalogParams = {}): Promise<PoseLibraryCatalog> {
    await this.initialize(); const [page, pageSize] = pageValues(query.page, query.pageSize); const visible = ordered(this.data.items.filter((x) => x.enabled && x.status === 'ready'));
    const groups = new Map<string, AdminPoseLibraryItem[]>(); for (const item of visible) { const group = groups.get(item.groupKey) || []; group.push(item); groups.set(item.groupKey, group); }
    const filtered = [...groups].filter(([, group]) => group.some((x) => search(x, query.keyword) && (!query.system || x.system === query.system) && (!query.category || x.category === query.category) && (!query.angle || x.angle === query.angle)));
    const facets = (key: 'system' | 'category' | 'angle', filter: (x: AdminPoseLibraryItem) => boolean): PoseLibraryFacet[] => {
      const count = new Map<string, Set<string>>(); for (const item of visible.filter(filter)) { const ids = count.get(item[key]) || new Set<string>(); ids.add(item.groupKey); count.set(item[key], ids); }
      return [...count].map(([name, ids]) => ({ name, count: ids.size }));
    };
    return { total: filtered.length, page, pageSize, poses: filtered.slice((page - 1) * pageSize, page * pageSize).map(([key, items]) => { const sorted = [...items].sort((a, b) => angleRank(a.angle) - angleRank(b.angle) || a.sortOrder - b.sortOrder); const head = sorted[0]; return { key, code: head.code, name: head.name, system: head.system, category: head.category, sourceKey: head.sourceKey, items: sorted.map(({ id, angle, width, height, version }) => ({ id, angle, width, height, version })) }; }), facets: { systems: facets('system', () => true), categories: facets('category', (x) => !query.system || x.system === query.system), angles: facets('angle', (x) => (!query.system || x.system === query.system) && (!query.category || x.category === query.category)).sort((a, b) => angleRank(a.name) - angleRank(b.name)) } };
  }
  importPack(text: string, baseUrl: string, selectedSystems: string[]): Promise<PoseLibraryImportResult> {
    const pack = parsePosePack(text); const base = (baseUrl.trim() || pack.source.baseUrl).trim(); if (base) validatePoseRemoteUrl(base);
    const selected = new Set(selectedSystems.map((v) => clip(v, 80)).filter(Boolean)); if (!selected.size) return Promise.reject(new Error('请至少选择一个体系'));
    return this.transaction(async () => {
      const now = new Date().toISOString(); const source = { ...pack.source, baseUrl: base, createdAt: this.data.sources.find((s) => s.key === pack.source.key)?.createdAt || now, updatedAt: now };
      const result: PoseLibraryImportResult = { source, format: pack.format, total: pack.entries.length, created: 0, updated: 0, skipped: 0, invalid: [], systems: [] };
      const existing = new Map(this.data.items.filter((x) => x.sourceKey === source.key).map((x) => [x.externalKey, x])); const seen = new Set<string>(); const candidates: AdminPoseLibraryItem[] = [];
      const current = [...existing.values()]; const baseOrder = current.length ? Math.floor(Math.min(...current.map((x) => x.sortOrder)) / 100000) * 100000 : (Math.floor(Math.max(0, ...this.data.items.map((x) => x.sortOrder)) / 100000) + 1) * 100000;
      pack.entries.forEach((entry, index) => {
        let system = result.systems.find((s) => s.name === entry.system); if (!system) { system = { name: entry.system, count: 0, imported: selected.has(entry.system) }; result.systems.push(system); } system.count++;
        if (!selected.has(entry.system)) return;
        try {
          if (!entry.key || !entry.name) throw new Error('缺少 ID 或名称'); if (seen.has(entry.key)) throw new Error(`ID 重复：${entry.key}`);
          const remoteImage = resolvePoseRemote(base, entry.image); if (!remoteImage) throw new Error('缺少原图路径'); const remoteThumb = resolvePoseRemote(base, entry.thumb);
          const old = existing.get(entry.key); const item: AdminPoseLibraryItem = { id: old?.id || crypto.randomUUID(), sourceKey: source.key, externalKey: entry.key, groupKey: `${source.key}:${entry.group || entry.key}`, code: entry.code, system: entry.system, category: entry.category, name: entry.name, angle: entry.angle, sortOrder: baseOrder + index, enabled: old?.enabled ?? true, status: old?.status === 'ready' ? 'ready' : 'pending', imageBytes: 0, width: 0, height: 0, createdAt: old?.createdAt || now, updatedAt: now, version: old?.version || 0, searchText: '', ...old, remoteImage, remoteThumb };
          Object.assign(item, { groupKey: `${source.key}:${entry.group || entry.key}`, code: entry.code, system: entry.system, category: entry.category, name: entry.name, angle: entry.angle, sortOrder: baseOrder + index, updatedAt: now, status: old?.status === 'ready' ? 'ready' : 'pending', error: undefined }); item.searchText = searchText(item, entry.keywords);
          candidates.push(item); seen.add(entry.key); old ? result.updated++ : result.created++;
        } catch (error) { result.skipped++; if (result.invalid.length < 8) result.invalid.push(`第 ${index + 1} 条：${error instanceof Error ? error.message : '无效条目'}`); }
      });
      if (!candidates.length) throw new Error('所选体系里没有可导入的姿势');
      const ids = new Set(candidates.map((x) => x.id)); await this.commit({ version: 1, sources: [...this.data.sources.filter((s) => s.key !== source.key), source], items: [...this.data.items.filter((x) => !ids.has(x.id)), ...candidates] }); return result;
    });
  }
  async create(input: { file: Blob; name: string; system: string; category: string; angle: string; code: string }): Promise<AdminPoseLibraryItem> {
    const name = clip(input.name, 160); if (!name) throw new Error('请填写姿势名称');
    const prepared = await this.prepareImage(input.file);
    return this.transaction(async () => {
      const now = new Date().toISOString(); const id = crypto.randomUUID(); const code = clip(input.code, 40);
      const item: AdminPoseLibraryItem = { id, externalKey: id, sourceKey: 'custom', groupKey: `custom:${code || id}`, name, code, system: clip(input.system, 80) || '本地自建', category: clip(input.category, 80) || '其他', angle: normalizeAngle(input.angle), sortOrder: Math.max(0, ...this.data.items.map((x) => x.sortOrder)) + 1, enabled: true, status: 'ready', createdAt: now, updatedAt: now, syncedAt: now, version: 1, searchText: '', ...prepared }; item.searchText = searchText(item);
      const sources = this.data.sources.some((s) => s.key === 'custom') ? this.data.sources : [...this.data.sources, { key: 'custom', name: '本地自建', attribution: '用户上传', homepage: '', baseUrl: '', createdAt: now, updatedAt: now }];
      await this.commit({ version: 1, sources, items: [...this.data.items, item] }); return item;
    });
  }
  update(id: string, input: Partial<Pick<AdminPoseLibraryItem, 'name' | 'system' | 'category' | 'angle' | 'code' | 'enabled'>>): Promise<AdminPoseLibraryItem> {
    return this.transaction(async () => { const old = this.data.items.find((x) => x.id === id); if (!old) throw new Error('姿势不存在'); const item = { ...old };
      for (const [key, limit] of [['name', 160], ['system', 80], ['category', 80], ['code', 40]] as const) if (input[key] !== undefined) { item[key] = clip(input[key], limit); if (key !== 'code' && !item[key]) throw new Error(`${key} 不能为空`); }
      if (input.angle !== undefined) item.angle = normalizeAngle(input.angle); if (input.enabled !== undefined) item.enabled = input.enabled;
      if (item.sourceKey === 'custom' && input.code !== undefined) item.groupKey = `custom:${item.code || item.id}`;
      item.searchText = searchText(item); item.updatedAt = new Date().toISOString(); await this.commit({ ...this.data, items: this.data.items.map((x) => x.id === id ? item : x) }); return item;
    });
  }
  bulk(input: { action: PoseLibraryBulkAction; ids?: string[]; sourceKey?: string; system?: string }): Promise<{ affected: number }> {
    return this.transaction(async () => { if (!['enable', 'disable', 'delete', 'resync'].includes(input.action)) throw new Error('批量操作无效'); if ((!input.ids?.length && !input.system) || (input.ids?.length || 0) > 1000) throw new Error('请选择条目或体系，每次最多 1000 条'); const ids = new Set(input.ids);
      let affected = 0; const items = this.data.items.flatMap((item) => { const matches = input.ids?.length ? ids.has(item.id) : item.system === input.system && (!input.sourceKey || item.sourceKey === input.sourceKey); if (!matches || (input.action === 'resync' && !item.remoteImage)) return [item]; affected++; if (input.action === 'delete') return []; return [{ ...item, ...(input.action === 'resync' ? { status: 'pending' as const, error: undefined } : { enabled: input.action === 'enable' }), updatedAt: new Date().toISOString() }]; });
      // Content-addressed bytes can belong to inserted assets; deleting library membership never deletes those bytes.
      if (affected) await this.commit({ ...this.data, items }); return { affected };
    });
  }
  private async prepareImage(blob: Blob, thumb?: Blob): Promise<Pick<AdminPoseLibraryItem, 'imageSource' | 'thumbnailSource' | 'imageSha256' | 'imageMime' | 'imageBytes' | 'width' | 'height'>> {
    const image = await this.deps.inspectImage(blob); const thumbnail = thumb ? (await this.deps.inspectImage(thumb)).blob : await this.deps.thumbnail(image);
    const [imageSource, thumbnailSource, imageSha256] = await Promise.all([this.deps.persistBlob(image.blob), this.deps.persistBlob(thumbnail), sha256Blob(image.blob)]);
    return { imageSource, thumbnailSource, imageSha256, imageMime: image.mime, imageBytes: image.blob.size, width: image.width, height: image.height };
  }
  async sync(input: { limit?: number; retryFailed?: boolean }, signal?: AbortSignal): Promise<PoseLibrarySyncResult> {
    if (this.syncing) throw new Error('姿势图片正在同步'); this.syncing = true;
    const result: PoseLibrarySyncResult = { processed: 0, succeeded: 0, failed: 0, failures: [], stats: poseStats([]) };
    try {
      await this.initialize(); signal?.throwIfAborted();
      if (input.retryFailed) await this.transaction(async () => { signal?.throwIfAborted(); await this.commit({ ...this.data, items: this.data.items.map((x) => x.status === 'failed' && x.remoteImage ? { ...x, status: 'pending', error: undefined } : x) }); });
      const pending = ordered(this.data.items.filter((x) => x.status === 'pending' && x.remoteImage)).slice(0, Math.max(1, Math.min(40, input.limit || 12))); let next = 0; const deadline = Date.now() + 40000;
      // Match the source worker wait group: cancellation must drain every worker before releasing the sync lock.
      const workers = await Promise.allSettled(Array.from({ length: Math.min(4, pending.length) }, async () => { while (next < pending.length && Date.now() < deadline) {
        signal?.throwIfAborted(); const item = pending[next++];
        try {
          const original = await this.deps.download(item.remoteImage!, POSE_LIMITS.imageBytes, signal); let thumbnail: Blob | undefined;
          if (item.remoteThumb) { try { const candidate = await this.deps.download(item.remoteThumb, POSE_LIMITS.thumbBytes, signal); thumbnail = (await this.deps.inspectImage(candidate)).blob; } catch { signal?.throwIfAborted(); } }
          const prepared = await this.prepareImage(original, thumbnail); signal?.throwIfAborted();
          await this.transaction(async () => { signal?.throwIfAborted(); const current = this.data.items.find((x) => x.id === item.id); if (!current || current.remoteImage !== item.remoteImage || current.remoteThumb !== item.remoteThumb || current.version !== item.version) throw new Error('姿势条目在同步时已变化'); const now = new Date().toISOString(); await this.commit({ ...this.data, items: this.data.items.map((x) => x.id === item.id ? { ...x, ...prepared, status: 'ready', error: undefined, syncedAt: now, updatedAt: now, version: x.version + 1 } : x) }); }); result.succeeded++;
        } catch (error) {
          signal?.throwIfAborted(); const message = clip(error instanceof Error ? error.message : '图片同步失败', 300);
          await this.transaction(async () => { signal?.throwIfAborted(); const current = this.data.items.find((x) => x.id === item.id); if (!current || current.remoteImage !== item.remoteImage || current.remoteThumb !== item.remoteThumb || current.version !== item.version) return; await this.commit({ ...this.data, items: this.data.items.map((x) => x.id === item.id ? { ...x, status: 'failed', error: message, updatedAt: new Date().toISOString() } : x) }); });
          result.failed++; if (result.failures.length < 5) result.failures.push({ id: item.id, name: item.name, message });
        } finally { result.processed++; }
      } }));
      signal?.throwIfAborted();
      const rejected = workers.find((worker): worker is PromiseRejectedResult => worker.status === 'rejected');
      if (rejected) throw rejected.reason;
      result.stats = poseStats(this.data.items); return result;
    } finally { this.syncing = false; }
  }
  copyForCanvas(ids: string[]): Promise<PoseCanvasImage[]> {
    return this.transaction(async () => { if (!ids.length || ids.length > POSE_LIBRARY_MAX_USE || new Set(ids).size !== ids.length) throw new Error('请选择 1–16 张不同的姿势图');
      const items = ids.map((id) => { const item = this.data.items.find((x) => x.id === id); if (!item || !item.enabled || item.status !== 'ready' || !item.imageSource || !item.thumbnailSource || !item.imageSha256) throw new Error('所选姿势已停用、删除或尚未同步，请刷新后重新选择'); return item; });
      // Validate every original before inserting any catalog asset or returning a partial selection.
      for (const item of items) { const blob = await this.deps.readBlob(item.imageSource!); if (await sha256Blob(blob) !== item.imageSha256) throw new Error('姿势原图摘要不匹配，请重新同步'); }
      const output: PoseCanvasImage[] = [];
      for (const item of items) { const name = `姿势参考·${item.name}·${item.angle}`; const assetId = `pose-${item.id}-${item.imageSha256}`;
        const asset = await this.deps.saveAsset({ id: assetId, kind: 'image', source: item.imageSource!, previewUrl: item.thumbnailSource, origin: 'uploaded', name, metadata: { poseLibraryItemId: item.id, poseSourceKey: item.sourceKey, poseAngle: item.angle, poseImageSha256: item.imageSha256, width: item.width, height: item.height } });
        output.push({ itemId: item.id, assetId: asset.id, source: asset.source, thumbnailUrl: item.thumbnailSource!, width: item.width, height: item.height, mimeType: item.imageMime!, name, angle: item.angle, sourceKey: item.sourceKey, imageSha256: item.imageSha256! }); }
      return output;
    });
  }
}
export const poseLibrary = new PoseLibraryService({ document: createWorkspaceDocument(POSE_LIBRARY_STORAGE_KEY, emptyPoseLibrary, (input) => poseLibrarySchema.parse(input)), persistBlob: persistPoseBlob, readBlob: readPoseBlob, inspectImage: inspectPoseImage, thumbnail: makePoseThumbnail, download: downloadPoseImage, saveAsset });
