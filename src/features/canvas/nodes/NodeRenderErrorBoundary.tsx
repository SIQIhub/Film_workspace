import { Component, memo, type ComponentType, type ErrorInfo, type ReactNode } from 'react';
import type { NodeProps } from '@xyflow/react';
import { resolveContainerKind } from '@/features/canvas/domain/containerGroupInspector';
import { useCanvasStore } from '@/stores/canvasStore';
import { NodeLevelOfDetail } from './NodeLevelOfDetail';
import { NodeResizeCorner } from '../ui/NodeFrame';

/** Custom canvas bodies do not consume absolute position or dragging; the Flow wrapper owns both. */
const BODY_PROPS = [
  'id', 'data', 'type', 'width', 'height', 'sourcePosition', 'targetPosition', 'dragHandle', 'parentId',
  'zIndex', 'selectable', 'deletable', 'selected', 'draggable', 'isConnectable',
] as const satisfies readonly (keyof NodeProps)[];

export function sameCanvasNodeBodyProps(previous: NodeProps, next: NodeProps): boolean {
  for (const key of BODY_PROPS) {
    if (!Object.is(previous[key], next[key])) return false;
  }
  return true;
}

interface NodeRenderErrorBoundaryProps {
  nodeId: string;
  selected: boolean;
  width?: number;
  height?: number;
  children: ReactNode;
}

interface NodeRenderErrorBoundaryState {
  error: Error | null;
}

class NodeRenderErrorBoundary extends Component<
  NodeRenderErrorBoundaryProps,
  NodeRenderErrorBoundaryState
> {
  state: NodeRenderErrorBoundaryState = {
    error: null,
  };

  static getDerivedStateFromError(error: Error): NodeRenderErrorBoundaryState {
    return { error };
  }

  componentDidUpdate(previousProps: NodeRenderErrorBoundaryProps): void {
    if (previousProps.nodeId !== this.props.nodeId && this.state.error) {
      this.setState({ error: null });
    }
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo): void {
    console.error('[NodeRenderErrorBoundary] Canvas node render failed', {
      nodeId: this.props.nodeId,
      error,
      componentStack: errorInfo.componentStack,
    });
  }

  render() {
    if (!this.state.error) {
      return this.props.children;
    }

    return (
      <div className="node-frame" data-selected={this.props.selected || undefined} style={{ width: this.props.width ?? 360, height: this.props.height }}>
        <div className="node-frame__card p-3 text-xs leading-5 text-text-dark">
          <div className="mb-1 font-semibold text-danger">节点渲染失败</div>
          <div className="text-text-muted">这个节点的数据触发了渲染异常，画布已继续加载。</div>
          <pre className="ui-scrollbar mt-2 max-h-28 overflow-auto whitespace-pre-wrap wrap-break-word rounded-sm border border-(--canvas-node-border) bg-[var(--field-bg)] p-2 text-[11px]">
            {this.state.error.message}
          </pre>
        </div>
        {this.props.selected && <NodeResizeCorner />}
      </div>
    );
  }
}

export function withNodeRenderErrorBoundary<TProps extends NodeProps>(
  NodeComponent: ComponentType<TProps>
): ComponentType<NodeProps> {
  function SafeNode(props: TProps) {
    const insideCharacterGroup = useCanvasStore((state) => {
      if (!props.parentId) return false;
      const parent = state.nodes.find((n) => n.id === props.parentId);
      return Boolean(parent && resolveContainerKind(parent) === 'character-group');
    });

    if (insideCharacterGroup) {
      return (
        <div
          data-character-slot-proxy={String(props.id)}
          style={{ width: 1, height: 1, opacity: 0, overflow: 'hidden', pointerEvents: 'none' }}
        >
          {props.selected ? <NodeComponent {...props} /> : null}
        </div>
      );
    }

    return (
      <NodeRenderErrorBoundary nodeId={String(props.id)} selected={props.selected} width={props.width} height={props.height}>
        <NodeLevelOfDetail nodeId={String(props.id)}><NodeComponent {...props} /></NodeLevelOfDetail>
      </NodeRenderErrorBoundary>
    );
  }

  SafeNode.displayName = `Safe${NodeComponent.displayName || NodeComponent.name || 'CanvasNode'}`;
  return memo(SafeNode, sameCanvasNodeBodyProps) as unknown as ComponentType<NodeProps>;
}
