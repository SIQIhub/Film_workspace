import { strFromU8, strToU8, unzip, zip } from 'fflate';
import type { SettingsBundlePayload } from '@/features/portability/application/types';
import { poseLibrarySchema, type PoseLibraryData } from '../domain/types';
import { inspectPoseImage, persistPoseBlob, readPoseBlob, sha256Blob } from './media';
import { parseCharacterBackup } from '@/features/characters/domain/characterBackup';

export const SETTINGS_MEDIA_ARCHIVE_MAX_BYTES = 512 * 1024 * 1024;
const MAX_ARCHIVE_FILES = 10001;
type MediaEntry = { path: string; source: string; sha256: string; size: number; mime: string };
type MediaManifest = { format: 'open-storyboard-settings-media'; version: 1; media: MediaEntry[] };
export type PreparedSettingsImport = { payload: SettingsBundlePayload; media: Map<string, Blob> };
export function poseMediaSources(data: PoseLibraryData): string[] { return [...new Set(data.items.flatMap((x) => [x.imageSource, x.thumbnailSource]).filter((x): x is string => Boolean(x)))]; }
const blobBytes = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer());

/** Settings remain JSON; image bytes are separate content-addressed ZIP entries. */
export async function packPoseSettingsMedia(payload: SettingsBundlePayload): Promise<Uint8Array> {
  const data = payload.categories.prompts?.poseLibrary === undefined ? undefined : poseLibrarySchema.parse(payload.categories.prompts.poseLibrary);
  const characters = payload.categories.prompts?.characterLibrary === undefined ? undefined : parseCharacterBackup(payload.categories.prompts.characterLibrary);
  const poseSources = new Set(data ? poseMediaSources(data) : []);
  const files: Record<string, Uint8Array> = { 'settings.json': strToU8(JSON.stringify(payload)) }; const manifest: MediaManifest = { format: 'open-storyboard-settings-media', version: 1, media: [] }; let bytes = files['settings.json'].byteLength;
  for (const source of new Set([...poseSources, ...(characters?.assets.map((asset) => asset.source) || [])])) {
    const blob = await readPoseBlob(source); const image = poseSources.has(source) ? await inspectPoseImage(blob) : { blob, mime: blob.type }; const hash = await sha256Blob(image.blob);
    if (source !== `asset-media:${encodeURIComponent(image.mime)}:${hash}`) throw new Error('姿势备份媒体摘要不匹配');
    const extension = ['image/png', 'image/jpeg', 'image/webp'].includes(image.mime) ? image.mime.split('/')[1] : 'bin';
    const path = `media/${hash}.${extension}`; const content = await blobBytes(blob); bytes += content.byteLength;
    if (bytes > SETTINGS_MEDIA_ARCHIVE_MAX_BYTES || manifest.media.length + 2 > MAX_ARCHIVE_FILES) throw new Error('设置与姿势媒体包超过 512 MB 或文件数限制');
    files[path] = content; manifest.media.push({ path, source, sha256: hash, size: blob.size, mime: image.mime });
  }
  files['manifest.json'] = strToU8(JSON.stringify(manifest));
  return await new Promise((resolve, reject) => zip(files, { level: 0 }, (error, data) => error ? reject(error) : resolve(data)));
}
export async function inspectPoseSettingsMedia(bytes: Uint8Array, parsePayload: (text: string) => SettingsBundlePayload): Promise<PreparedSettingsImport> {
  if (!bytes.byteLength || bytes.byteLength > SETTINGS_MEDIA_ARCHIVE_MAX_BYTES) throw new Error('设置备份包大小无效');
  let expanded = 0; let count = 0; let rejected = false;
  const entryNames = new Set<string>();
  const files = await new Promise<Record<string, Uint8Array>>((resolve, reject) => unzip(bytes, { filter: (entry) => {
    count++; expanded += entry.originalSize;
    const safe = !entryNames.has(entry.name) && (entry.name === 'settings.json' || entry.name === 'manifest.json' || /^media\/[a-f0-9]{64}\.(png|jpeg|webp|bin)$/.test(entry.name)) && expanded <= SETTINGS_MEDIA_ARCHIVE_MAX_BYTES && count <= MAX_ARCHIVE_FILES && entry.originalSize <= 64 * 1024 * 1024;
    entryNames.add(entry.name);
    if (!safe) rejected = true; return safe;
  } }, (error, value) => error ? reject(error) : resolve(value)));
  if (rejected || !files['settings.json'] || !files['manifest.json']) throw new Error('设置备份包含非法路径、过大文件或缺少清单');
  const payload = parsePayload(strFromU8(files['settings.json']));
  const manifest = JSON.parse(strFromU8(files['manifest.json'])) as MediaManifest;
  if (manifest.format !== 'open-storyboard-settings-media' || manifest.version !== 1 || !Array.isArray(manifest.media)) throw new Error('设置媒体清单格式无效');
  const media = new Map<string, Blob>(); const paths = new Set(['settings.json', 'manifest.json']);
  for (const entry of manifest.media) {
    if (!entry || typeof entry.source !== 'string' || typeof entry.path !== 'string' || paths.has(entry.path) || media.has(entry.source) || !/^media\/[a-f0-9]{64}\.(png|jpeg|webp|bin)$/.test(entry.path) || !/^(image|audio)\/[a-zA-Z0-9.+-]+$/.test(entry.mime)) throw new Error('设置媒体清单条目重复或无效');
    const file = files[entry.path]; if (!file || file.byteLength !== entry.size) throw new Error('姿势备份图片缺失或长度不符');
    const rawBlob = new Blob([new Uint8Array(file)], { type: entry.mime });
    const poseSources = payload.categories.prompts?.poseLibrary === undefined ? [] : poseMediaSources(poseLibrarySchema.parse(payload.categories.prompts.poseLibrary));
    const image = poseSources.includes(entry.source) ? await inspectPoseImage(rawBlob) : { blob: rawBlob, mime: entry.mime }; const hash = await sha256Blob(image.blob);
    if (hash !== entry.sha256 || image.mime !== entry.mime || entry.source !== `asset-media:${encodeURIComponent(image.mime)}:${hash}`) throw new Error('姿势备份图片摘要不符');
    media.set(entry.source, image.blob); paths.add(entry.path);
  }
  if (Object.keys(files).some((path) => !paths.has(path))) throw new Error('设置备份包含未登记文件');
  const raw = payload.categories.prompts?.poseLibrary;
  if (raw !== undefined) { const data = poseLibrarySchema.parse(raw); for (const source of poseMediaSources(data)) if (!media.has(source)) throw new Error('姿势目录引用了缺失的媒体文件'); for (const item of data.items) if (item.imageSource && item.imageSha256 && !item.imageSource.endsWith(`:${item.imageSha256}`)) throw new Error('姿势原图与条目摘要不一致'); }
  if (payload.categories.prompts?.characterLibrary !== undefined) for (const asset of parseCharacterBackup(payload.categories.prompts.characterLibrary).assets) if (!media.has(asset.source)) throw new Error('人物库引用了缺失的媒体文件');
  return { payload, media };
}
export async function materializePoseSettingsMedia(prepared: PreparedSettingsImport): Promise<void> {
  for (const [expected, blob] of prepared.media) if (await persistPoseBlob(blob) !== expected) throw new Error('恢复媒体身份不一致');
}
