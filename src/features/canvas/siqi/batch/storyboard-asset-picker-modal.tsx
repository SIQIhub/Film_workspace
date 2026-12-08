// Adapted from SIQI web/src/components/canvas/storyboard-asset-picker-modal.tsx.
import { Button, Input } from 'antd';
import { Check, Library, Search, UsersRound, X } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { AssetPickerDialog, type MediaAssetRecord } from '@/features/assets/ui/AssetPickerDialog';
import { CharacterLibraryPicker } from '@/features/characters/ui/CharacterDetailsDialog';
import type { CanvasEdge, CanvasNode } from '../../domain/canvasNodes';
import { AppModal as Modal } from '../app-modal';
import { Select } from '../siqi-select';
import { AssetThumbnail } from './storyboard-assets-cell';
import {
  STORYBOARD_ASSET_ROLE_LABELS, bindingForConnectedNode, normalizeStoryboardAssetBindings,
  selectableStoryboardAssets, storyboardAssetTitle, type StoryboardAssetBinding,
} from './storyboard-assets';

export type StoryboardAssetPickerModalProps = {
  nodes: CanvasNode[];
  edges?: CanvasEdge[];
  bindings: StoryboardAssetBinding[];
  shotNumber: number;
  onClose(): void;
  onSave(bindings: StoryboardAssetBinding[]): void | Promise<void>;
  /** Import through the host graph transaction; returned nodes are available immediately in this draft. */
  onImport(assets: MediaAssetRecord[]): Promise<CanvasNode[]>;
  onImportCharacters?(characters: { characterId: string }[]): Promise<CanvasNode[]>;
};

export function StoryboardAssetPickerModal({ nodes, edges = [], bindings, shotNumber, onClose, onSave, onImport, onImportCharacters }: StoryboardAssetPickerModalProps) {
  const [draft, setDraft] = useState(() => normalizeStoryboardAssetBindings(bindings));
  const [query, setQuery] = useState('');
  const [role, setRole] = useState('all');
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [charactersOpen, setCharactersOpen] = useState(false);
  const [importedNodes, setImportedNodes] = useState<CanvasNode[]>([]);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState('');
  const allNodes = useMemo(() => [...new Map([...importedNodes, ...nodes].map(node => [node.id, node])).values()], [importedNodes, nodes]);
  const nodeById = useMemo(() => new Map(allNodes.map(node => [node.id, node])), [allNodes]);
  const selectedIds = new Set(draft.map(binding => binding.nodeId));
  const filtered = selectableStoryboardAssets(allNodes, edges, draft, query, role);
  const titleFor = (id: string) => { const node = nodeById.get(id); return node ? storyboardAssetTitle(node) : '资产已失效'; };
  const toggle = (node: CanvasNode) => setDraft(current => {
    if (current.some(binding => binding.nodeId === node.id)) return current.filter(binding => binding.nodeId !== node.id);
    const binding = bindingForConnectedNode(node);
    return binding ? [...current, binding] : current;
  });
  const requestClose = () => { if (!busyRef.current) onClose(); };
  const importNodes = async (load: () => Promise<CanvasNode[]>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError('');
    try {
      const imported = await load();
      setImportedNodes(current => [...new Map([...current, ...imported].map(node => [node.id, node])).values()]);
      const additions = imported.flatMap(node => { const binding = bindingForConnectedNode(node); return binding ? [binding] : []; });
      setDraft(current => normalizeStoryboardAssetBindings([...current, ...additions]));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '资产导入失败');
      throw cause;
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };
  const save = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError('');
    try {
      await onSave(normalizeStoryboardAssetBindings(draft));
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '关联资产保存失败');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };
  return <>
    <Modal open title={`镜头 ${shotNumber} · 关联资产`} className="storyboard-assets-panel canvas-themed-surface" width={760} centered onCancel={requestClose} footer={null} closable={!busy} keyboard={!busy}>
      <div data-canvas-no-zoom data-canvas-wheel-scroll onPointerDown={event => event.stopPropagation()} onWheel={event => event.stopPropagation()} aria-busy={busy}>
        <div className="mb-4 flex flex-wrap gap-2">
          <Input className="min-w-40 flex-1" prefix={<Search className="size-4 text-foreground/40" />} allowClear aria-label="搜索资产名称或标签" placeholder="搜索资产名称或标签" value={query} onChange={event => setQuery(event.target.value)} />
          <Select className="w-32" ariaLabel="筛选资产类型" value={role} onChange={setRole} options={[{ value: 'all', label: '全部类型' }, ...Object.entries(STORYBOARD_ASSET_ROLE_LABELS).map(([value, label]) => ({ value, label }))]} />
          <Button disabled={busy} icon={<Library className="size-4" />} onClick={() => setLibraryOpen(true)}>引用项目资产</Button>
          {onImportCharacters && <Button disabled={busy} icon={<UsersRound className="size-4" />} onClick={() => setCharactersOpen(true)}>引用角色</Button>}
        </div>
        <div className="grid max-h-[38vh] min-h-40 auto-rows-max grid-cols-2 content-start gap-2 overflow-y-auto p-1 sm:grid-cols-3" aria-label="可选资产">
          {filtered.map(node => <button key={node.id} type="button" disabled={busy} aria-pressed={selectedIds.has(node.id)} aria-label={`选择资产：${storyboardAssetTitle(node)}`} onClick={() => toggle(node)}
            className={`relative flex items-center gap-2 rounded-lg border p-2 text-left outline-none transition focus-visible:ring-2 focus-visible:ring-[var(--color-primary)] ${selectedIds.has(node.id) ? 'border-foreground/50 bg-foreground/[0.08]' : 'border-foreground/10 hover:bg-foreground/[0.04]'}`}>
            <span className="relative grid size-12 shrink-0 place-items-center overflow-hidden rounded-md bg-foreground/[0.04]"><AssetThumbnail node={node} nodes={allNodes} edges={edges} /></span>
            <span className="min-w-0 flex-1"><span className="block truncate text-sm" title={storyboardAssetTitle(node)}>{storyboardAssetTitle(node)}</span><span className="text-xs text-foreground/45">{STORYBOARD_ASSET_ROLE_LABELS[bindingForConnectedNode(node)!.role]}</span></span>
            {selectedIds.has(node.id) && <Check className="size-4 shrink-0" />}
          </button>)}
          {!filtered.length && <div className="col-span-full grid place-items-center px-4 py-8 text-center text-sm text-foreground/45">{query.trim() || role !== 'all' ? '没有匹配的资产，试试其他搜索条件' : '当前画布还没有可选资产，点击“引用项目资产”添加'}</div>}
        </div>
        <div className="mt-4 border-t border-foreground/10 pt-3">
          <div className="mb-2 flex items-center justify-between text-xs text-foreground/55"><span>已选 {draft.length} 项</span><Button type="text" size="small" disabled={busy || !draft.length} onClick={() => setDraft([])}>清空选择</Button></div>
          <div className="flex max-h-28 flex-wrap gap-2 overflow-y-auto" aria-label="已选资产">
            {draft.map(binding => <span key={binding.nodeId} className="inline-flex max-w-full items-center gap-1 rounded-md bg-foreground/[0.06] px-2 py-1 text-xs">
              <span className="max-w-40 truncate">{titleFor(binding.nodeId)}</span>
              <Select size="small" className="w-20" ariaLabel={`${titleFor(binding.nodeId)}的用途`} disabled={busy} value={binding.role} options={Object.entries(STORYBOARD_ASSET_ROLE_LABELS).map(([value, label]) => ({ value, label }))}
                onChange={value => setDraft(current => current.map(item => item.nodeId === binding.nodeId ? { ...item, role: value as StoryboardAssetBinding['role'] } : item))} />
              <button type="button" disabled={busy} aria-label={`移除资产：${titleFor(binding.nodeId)}`} className="rounded p-1 outline-none hover:bg-foreground/10 focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]" onClick={() => setDraft(current => current.filter(item => item.nodeId !== binding.nodeId))}><X className="size-3" /></button>
            </span>)}
          </div>
        </div>
        {error && <p role="alert" className="mt-2 text-sm text-[var(--color-danger)]">{error}</p>}
        <div className="mt-4 flex justify-end gap-2"><Button disabled={busy} onClick={requestClose}>取消</Button><Button type="primary" loading={busy} onClick={() => void save()}>保存关联</Button></div>
      </div>
    </Modal>
    {libraryOpen && <AssetPickerDialog source="canvas" title="引用项目资产" onClose={() => setLibraryOpen(false)} onPick={assets => { void importNodes(() => onImport(assets)).catch(() => undefined); }} />}
    {charactersOpen && onImportCharacters && <CharacterLibraryPicker open onClose={() => setCharactersOpen(false)} onInsert={async characters => { await importNodes(() => onImportCharacters(characters)); setCharactersOpen(false); }} />}
  </>;
}
