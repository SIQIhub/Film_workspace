import { useRef, useState } from 'react';
import { Button, Input } from 'antd';
import { FileUp } from 'lucide-react';
import { useReactFlow } from '@xyflow/react';
import { useProjectStore } from '@/stores/projectStore';
import { AppModal } from '../app-modal';
import { createStoryboardBatch, parseStoryboardImport, parseStoryboardImportFile } from './hostStoryboardImport';

export function BatchStoryboardImport({ nodeId, disabled }: { nodeId: string; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const project = useRef<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const flow = useReactFlow();
  const report = (cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause));
  const show = () => { project.current = useProjectStore.getState().currentProjectId; setText(''); setError(''); setOpen(true); };
  const importFile = async (file: File) => {
    setBusy(true); setError('');
    try {
      const parsed = await parseStoryboardImportFile(file);
      if (project.current !== useProjectStore.getState().currentProjectId) throw new Error('画布已切换');
      setText(JSON.stringify(parsed, null, 2));
    } catch (cause) { report(cause); }
    finally { setBusy(false); }
  };
  const create = () => {
    setError('');
    try {
      if (project.current !== useProjectStore.getState().currentProjectId) throw new Error('画布已切换');
      const id = createStoryboardBatch(nodeId, parseStoryboardImport(text));
      setOpen(false);
      requestAnimationFrame(() => void flow.fitView({ nodes: [{ id }], duration: 200, maxZoom: 0.75 }));
    } catch (cause) { report(cause); }
  };
  return <>
    <Button size="small" disabled={disabled} icon={<FileUp size={14} />} onClick={show}>导入分镜</Button>
    <AppModal open={open} title="导入分镜" onCancel={() => { if (!busy) setOpen(false); }} width={640} centered
      footer={<Button type="primary" disabled={!text.trim() || busy} onClick={create}>创建分镜表</Button>}>
      <div className="flex flex-col gap-3" data-canvas-no-drag data-canvas-no-zoom>
        <input ref={input} type="file" accept=".json,.txt,.csv,.tsv,.xlsx" hidden onChange={event => {
          const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (file) void importFile(file);
        }} />
        <Button disabled={busy} loading={busy} icon={<FileUp size={14} />} onClick={() => input.current?.click()}>选择文件</Button>
        <Input.TextArea aria-label="分镜 JSON" value={text} onChange={event => setText(event.target.value)} rows={12} placeholder="粘贴分镜 JSON" disabled={busy} />
        {error && <p role="alert" className="text-sm text-warning">{error}</p>}
      </div>
    </AppModal>
  </>;
}
