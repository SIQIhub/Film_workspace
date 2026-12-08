import { useAssetDisplaySource } from "./useAssetDisplaySource";
import { mediaSourceExtension } from "../application/mediaFileName";
export { downloadMediaSource as downloadAssetSource } from "../application/assetDownloads";

type Props = {
  source: string;
  kind: "image" | "video" | "audio";
  alt?: string;
  className?: string;
  controls?: boolean;
  onClick?: () => void;
  draggable?: boolean;
};
export function AssetMedia({
  source,
  kind,
  alt = "",
  className = "",
  controls = false,
  onClick,
  draggable,
}: Props) {
  const { url, error } = useAssetDisplaySource(source);
  if (error)
    return (
      <span role="alert" className="block break-words p-3 text-xs text-danger">
        {error}
      </span>
    );
  if (!url)
    return (
      <span
        className={`block animate-pulse rounded-lg bg-text-dark/5 ${className}`}
      />
    );
  if (kind === "video")
    return (
      <video
        src={url}
        controls={controls}
        preload="metadata"
        className={className}
        onClick={onClick}
        draggable={draggable}
      />
    );
  if (kind === "audio" && mediaSourceExtension(source) === 'pcm')
    return <span className={`block p-3 text-xs text-text-muted ${className}`}>PCM 原始音频 · 请下载后使用兼容播放器</span>;
  if (kind === "audio")
    return (
      <audio
        src={url}
        controls={controls}
        preload="metadata"
        className={className}
      />
    );
  return (
    <img
      src={url}
      alt={alt}
      className={className}
      loading="lazy"
      onClick={onClick}
      draggable={draggable}
    />
  );
}
