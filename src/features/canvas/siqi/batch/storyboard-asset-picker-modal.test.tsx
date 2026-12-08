// @vitest-environment jsdom
import { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CanvasNode } from '../../domain/canvasNodes';
import { StoryboardAssetPickerModal, type StoryboardAssetPickerModalProps } from './storyboard-asset-picker-modal';

vi.mock('./storyboard-assets-cell', () => ({ AssetThumbnail: () => <span>缩略图</span> }));
// The host Select owns popup placement; exercise its value contract without jsdom geometry.
vi.mock('../siqi-select', () => ({ Select: ({ ariaLabel, value, onChange, options, disabled }: { ariaLabel: string; value: string; onChange(value: string): void; options: { value: string; label: string }[]; disabled?: boolean }) =>
  <select aria-label={ariaLabel} value={value} disabled={disabled} onChange={event => onChange(event.target.value)}>{options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select> }));
vi.mock('@/features/assets/ui/AssetPickerDialog', () => ({ AssetPickerDialog: ({ onPick, onClose }: { onPick(assets: unknown[]): void; onClose(): void }) => <button onClick={() => { onPick([{ id: 'catalog', kind: 'image', source: 'asset-media://photo' }]); onClose(); }}>导入选定素材</button> }));
vi.mock('@/features/characters/ui/CharacterDetailsDialog', () => ({ CharacterLibraryPicker: ({ onInsert }: { onInsert(value: { characterId: string }[]): Promise<void> }) => <button onClick={() => void onInsert([{ characterId: 'person' }])}>导入选定角色</button> }));
const image = (id: string): CanvasNode => ({ id, type: 'uploadNode', position: { x: 0, y: 0 }, data: { imageUrl: `${id}.png`, aspectRatio: '1:1', displayName: id } });
const first = image('原图片'), second = image('新图片');
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} })));
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
function Surface(props: Partial<StoryboardAssetPickerModalProps> & { onSave: StoryboardAssetPickerModalProps['onSave'] }) {
  const [open, setOpen] = useState(true);
  return <><button onClick={() => setOpen(true)}>重开</button>{open && <StoryboardAssetPickerModal nodes={[first, second]} bindings={[{ nodeId: first.id, role: 'style', priority: 60 }]} shotNumber={1} onImport={async () => []} {...props} onClose={() => { props.onClose?.(); setOpen(false); }} />}</>;
}
describe('storyboard binding draft', () => {
  it('keeps add/remove changes local until Save and discards them on Cancel', async () => {
    const save = vi.fn(); render(<Surface onSave={save} />);
    fireEvent.click(screen.getByRole('button', { name: '移除资产：原图片' }));
    fireEvent.click(screen.getByRole('button', { name: '选择资产：新图片' }));
    expect(save).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /取\s*消/ }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: '重开' }));
    expect(screen.getByRole('button', { name: '移除资产：原图片' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '移除资产：新图片' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '选择资产：新图片' }));
    fireEvent.click(screen.getByRole('button', { name: '保存关联' }));
    await waitFor(() => expect(save).toHaveBeenCalledWith([{ nodeId: first.id, role: 'style', priority: 60 }, { nodeId: second.id, role: 'style', priority: 60 }]));
  });
  it('retains the edited draft and visible error when an async graph transaction rejects', async () => {
    const save = vi.fn().mockRejectedValue(new Error('镜头已被删除'));
    render(<Surface onSave={save} />);
    fireEvent.click(screen.getByRole('button', { name: '选择资产：新图片' }));
    fireEvent.click(screen.getByRole('button', { name: '保存关联' }));
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', '镜头已被删除');
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.getByRole('button', { name: '移除资产：新图片' })).toBeTruthy();
  });
  it('merges host-imported media and character identities into draft without prematurely saving bindings', async () => {
    const save = vi.fn(), onImport = vi.fn(async () => [image('已导入')]);
    const character: CanvasNode = { id: 'character-card', type: 'textAnnotationNode', position: { x: 0, y: 0 }, data: { content: '', variant: 'character', characterId: 'person', displayName: '角色甲' } };
    const onImportCharacters = vi.fn(async () => [character]);
    render(<Surface onSave={save} onImport={onImport} onImportCharacters={onImportCharacters} />);
    fireEvent.click(screen.getByRole('button', { name: '引用项目资产' }));
    fireEvent.click(screen.getByRole('button', { name: '导入选定素材' }));
    expect(await screen.findByRole('button', { name: '移除资产：已导入' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '引用角色' }));
    fireEvent.click(screen.getByRole('button', { name: '导入选定角色' }));
    expect(await screen.findByRole('button', { name: '移除资产：角色甲' })).toBeTruthy();
    expect(onImportCharacters).toHaveBeenCalledWith([{ characterId: 'person' }]);
    expect(save).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button', { name: /保存关联/ }));
    await waitFor(() => expect(save).toHaveBeenCalled());
    expect(save.mock.calls[0][0]).toEqual([{ nodeId: character.id, role: 'character', priority: 100 }, { nodeId: first.id, role: 'style', priority: 60 }, { nodeId: '已导入', role: 'style', priority: 60 }]);
  });
  it('saves the chosen asset usage and supports name filtering without modifying the parent list', async () => {
    const save = vi.fn(); render(<Surface onSave={save} />);
    fireEvent.change(screen.getByRole('textbox', { name: '搜索资产名称或标签' }), { target: { value: '新图片' } });
    expect(screen.queryByRole('button', { name: '选择资产：原图片' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '选择资产：新图片' }));
    fireEvent.change(screen.getByRole('combobox', { name: '新图片的用途' }), { target: { value: 'wardrobe' } });
    fireEvent.click(screen.getByRole('button', { name: '保存关联' }));
    await waitFor(() => expect(save).toHaveBeenCalled());
    expect(save.mock.calls[0][0]).toContainEqual({ nodeId: second.id, role: 'wardrobe', priority: 60 });
  });
});
