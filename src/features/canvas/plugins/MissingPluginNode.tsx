import { Puzzle } from 'lucide-react';
import type { NodeProps } from '@xyflow/react';
import { NodeFrame } from '../ui/NodeFrame';
import type { CanvasNodeType } from '../domain/canvasNodes';
/** Render-only recovery: unknown or uninstalled plugins never rewrite stored node data. */
export function MissingPluginNode({ data, type, selected, width, height }: NodeProps) {
  return <NodeFrame type={type as CanvasNodeType} title={typeof data.displayName === 'string' ? data.displayName : '插件节点'} selected={selected} icon={<Puzzle />} width={width || 400} height={height || 240} resize={{ minWidth: 240, minHeight: 160 }}>
    <div className="canvas-plugin-surface grid h-full place-items-center p-4 text-sm text-text-muted" role="status">插件不可用，节点数据已保留</div>
  </NodeFrame>;
}
