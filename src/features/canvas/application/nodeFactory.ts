import type { XYPosition } from '@xyflow/react';

import { CANVAS_NODE_TYPES, MOTION_GRAPHIC_NODE_SIZE, type CanvasNode, type CanvasNodeData, type CanvasNodeType } from '../domain/canvasNodes';
import type { IdGenerator, NodeCatalog, NodeFactory } from './ports';

export class CanvasNodeFactory implements NodeFactory {
  constructor(
    private readonly idGenerator: IdGenerator,
    private readonly nodeCatalog: NodeCatalog
  ) {}

  createNode(
    type: CanvasNodeType,
    position: XYPosition,
    data: Partial<CanvasNodeData> = {}
  ): CanvasNode {
    const definition = this.nodeCatalog.getDefinition(type);
    const nodeData = {
      ...definition.createDefaultData(),
      ...data,
    } as CanvasNodeData;

    const node: CanvasNode = {
      id: this.idGenerator.next(),
      type,
      position,
      data: nodeData,
    };

    const size = type === CANVAS_NODE_TYPES.aiVideo && data.motionGraphicMode === true
      ? MOTION_GRAPHIC_NODE_SIZE : definition.defaultSize;
    if (size) node.style = { ...size };

    return node;
  }
}
