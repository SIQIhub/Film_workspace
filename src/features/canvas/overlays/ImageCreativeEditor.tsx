import { useEffect, useRef, useState } from 'react';
import { UiButton, UiModal, UiSelect } from '@/components/ui';
import { useAssetDisplaySource } from '@/features/assets/ui/useAssetDisplaySource';
import { useChatModelCatalog } from '../application/chatModelCatalog';
import { createStageFromImage } from '../application/imageCreativeEdits';
import { MigratedImageDialog } from './MigratedImageDialog';
import { assertCreativeTarget, type CreativeEditTarget } from './ImageCreativeTools';

type Props = { target: CreativeEditTarget; onClose(): void };

export default function ImageCreativeEditor(props: Props) {
  return props.target.tool === 'previs' ? <VisionStageEditor {...props} /> : <MigratedImageDialog {...props} />;
}

function VisionStageEditor({ target, onClose }: Props) {
  const image = useAssetDisplaySource(target.original);
  const models = useChatModelCatalog().filter(entry => entry.supportsMultimodal && entry.usable);
  const [selected, setSelected] = useState('');
  const model = models.find(entry => entry.id === selected) ?? models[0];
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const task = useRef<AbortController | null>(null);
  useEffect(() => () => task.current?.abort(), []);

  async function submit() {
    if (task.current || !model || !image.url) return;
    const controller = new AbortController();
    task.current = controller;
    setBusy(true);
    setError('');
    const check = () => { controller.signal.throwIfAborted(); assertCreativeTarget(target); };
    try {
      check();
      await createStageFromImage(target.sourceId, model.id, check, controller.signal);
      onClose();
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (!controller.signal.aborted) { task.current = null; setBusy(false); }
    }
  }
  return <UiModal isOpen onClose={onClose} title={target.title} widthClassName="w-[min(860px,94vw)]" footer={<>
    <UiButton onClick={onClose}>取消</UiButton>
    <UiButton variant="primary" disabled={!model || !image.url || busy} loading={busy} onClick={() => void submit()}>生成可编辑预演台</UiButton>
  </>}>
    <label className="block">视觉模型
      <UiSelect value={model?.id ?? ''} onChange={event => setSelected(event.target.value)}>
        {!model && <option value="">请在渠道与模型中配置支持图片输入的文本模型</option>}
        {models.map(entry => <option key={entry.id} value={entry.id}>{entry.providerLabel} · {entry.modelLabel}</option>)}
      </UiSelect>
    </label>
    {image.url && <img className="mx-auto max-h-52 max-w-full object-contain" alt="操作原图" src={image.url} />}
    {(error || image.error) && <p role="alert">{error || image.error}</p>}
  </UiModal>;
}
