// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { useCanvasStore } from '@/stores/canvasStore';
import { useProjectStore } from '@/stores/projectStore';
import { duplicateCanvasGraph } from '../clipboard/canvasDuplication';
import { CANVAS_NODE_TYPES, isImageEditNode } from '../domain/canvasNodes';
import { collectInputReferences, graphReferenceKey } from '../application/graphReferenceResolver';
import { applyDraftRatio, preferredDraftRatio } from '../application/imageDraftGeometry';
import { chooseImageReference, linkImageNames, moveImageReference } from './imageComposerReferences';
import type { PromptDraft } from './usePromptDraft';

describe('image composer inputs', () => {
  it('keeps prompt identity, request order, and input slots aligned on reorder and in-place replacement', async () => {
    const graph = useCanvasStore.getState();
    useProjectStore.setState({currentProjectId: 'project'});
    const ids = ['A','B','C'].map(label => graph.addNode(CANVAS_NODE_TYPES.upload,{x:0,y:0}, {imageUrl: '/'+label+'.png', displayName: label}));
    const node = graph.addNode(CANVAS_NODE_TYPES.imageEdit,{x:300,y:0},{ prompt:'@图1 follows @图2', referenceSlots:{ images:['/A.png','/B.png'] } });
    graph.addEdge(ids[0], node); graph.addEdge(ids[1],node); graph.setSelectedNode(node);
    const status = () => {
      const { nodes, edges } = useCanvasStore.getState();
      const target = nodes.find(item => item.id === node);
      if (!isImageEditNode(target)) throw Error('Missing editable node');
      return { refs: collectInputReferences(node,nodes,edges), data: target.data, nodes, edges };
    };
    const draft: PromptDraft = { value:'', read: () => String(status().data.prompt), set:vi.fn(), flush:vi.fn(), acceptCommitted:vi.fn() };
    moveImageReference(node,graphReferenceKey(status().refs[1]),0,draft);
    expect(status().refs.map(ref => ref.imageUrl)).toEqual(['/B.png','/A.png']);
    expect(status().data.prompt).toBe('@图2 follows @图1');
    expect(status().data.referenceSlots?.images).toEqual(['/B.png','/A.png']);
    expect(linkImageNames('B A @图2 @图1', status().refs)).toBe('@图1 @图2 @图2 @图1');
    await chooseImageReference(node,{ id:'c', nodeId:ids[2], projectId:'project', kind:'image', name:'C', source:'/C.png',origin:'canvas',createdAt:1,favorite:false,metadata:{} },draft,status().refs[0]);
    expect(status().refs.map(ref => ref.imageUrl)).toEqual(['/C.png','/A.png']);
    expect(status().data.referenceSlots?.images).toEqual(['/C.png','/A.png']);
    expect(status().data.prompt).toBe('@图2 follows @图1');
    expect(status().nodes.some(item => item.id === ids[1])).toBe(true);
  });
  it('replaces one member for this consumer while the same group still supplies every member to other nodes', async () => {
    const graph = useCanvasStore.getState();
    useProjectStore.setState({ currentProjectId: 'project' });
    const ids = ['One','Two','Three'].map(name => graph.addNode(CANVAS_NODE_TYPES.upload, { x: 0, y: 0 }, { imageUrl: '/' + name, displayName: name }));
    const group = graph.addNode(CANVAS_NODE_TYPES.tagGroup, { x: 0, y: 0 }, { memberNodeIds: ids.slice(0, 2), label: 'Collection', enabled: true });
    const target = graph.addNode(CANVAS_NODE_TYPES.imageEdit, { x: 300, y: 0 }, { prompt: '@图1+@图2' });
    const other = graph.addNode(CANVAS_NODE_TYPES.imageEdit, { x: 300, y: 150 });
    graph.addEdge(group, target); graph.addEdge(group, other); graph.setSelectedNode(target);
    const refs = (id: string) => collectInputReferences(id,useCanvasStore.getState().nodes,useCanvasStore.getState().edges);
    const draft = { value: '', read: () => '@图1+@图2', set: vi.fn(), flush: vi.fn() };
    expect(refs(target)).toHaveLength(2);
    await chooseImageReference(target, { id: 'three', projectId: 'project', nodeId: ids[2], name: 'Three', source: '/Three', kind: 'image', origin: 'canvas', createdAt: 1, favorite: false, metadata: {} }, draft, refs(target)[0]);
    expect(refs(target).map(ref => ref.sourceNodeId)).toEqual([ids[2], ids[1]]);
    expect(refs(other).map(ref => ref.sourceNodeId)).toEqual(ids.slice(0,2));
    expect(draft.flush).toHaveBeenCalledWith('@图1+@图2');
    const state = useCanvasStore.getState();
    const copied = duplicateCanvasGraph({ sourceNodes: state.nodes, sourceEdges: state.edges, existingNodes: state.nodes, existingEdges: state.edges,
      copies: [...ids, group, target].map(id => ({ sourceNodeId: id, nodeId: id + '-copy' })) });
    expect(collectInputReferences(target+'-copy', [...state.nodes,...copied.nodes], [...state.edges,...copied.edges]).map(ref => ref.sourceNodeId))
      .toEqual([ids[2]+'-copy',ids[1]+'-copy']);
  });

  it('matches first image or preset to declared shapes while honoring explicit parameters', () => {
    const specs = [{ key:'aspect_ratio',label:'比例',type:'enum' as const,options:['1:1','16:9','3:2'].map(value=>({label:value,value})) }];
    expect(applyDraftRatio(specs,{aspect_ratio:'1:1'},{},'1920:1080')).toEqual({aspect_ratio:'16:9'});
    expect(applyDraftRatio(specs,{aspect_ratio:'3:2'},{aspect_ratio:'3:2'},'1920:1080')).toEqual({aspect_ratio:'3:2'});
    expect(preferredDraftRatio(undefined,'3:2')).toBe('3:2');
  });
});
