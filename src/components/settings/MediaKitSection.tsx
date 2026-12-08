import { useEffect, useState } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { openUrl } from '@tauri-apps/plugin-opener';
import { Activity, Download, RefreshCw } from 'lucide-react';
import { UiButton, UiInput } from '@/components/ui';
import { diagnoseMediaKit, getMediaKitStatus, installMediaKit, type MediaKitCliStatus } from '@/commands/mediakit';
import { secretStore, useCredentialState, retrySecretAccess } from '@/features/secrets/secretStore';
import { MEDIAKIT_CREDENTIAL_TOKEN, MEDIAKIT_SECRET_REF } from '@/features/mediakit/credential';
import { redactChannelErrorText } from '@/features/channels/domain/errors';

export function MediaKitSection() {
  const desktop = isTauri();
  const [status, setStatus] = useState<MediaKitCliStatus>();
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [key, setKey] = useState('');
  const credentialState = useCredentialState(MEDIAKIT_SECRET_REF);
  const configured = credentialState === 'present';
  const [diagnostics, setDiagnostics] = useState('');
  useEffect(() => {
    let live = true;
    if (desktop) void getMediaKitStatus().then(value => { if (live) setStatus(value); }, cause => { if (live) setError(String(cause)); });
    if (desktop) void secretStore.has(MEDIAKIT_SECRET_REF).catch(cause => { if (live) setError(String(cause)); });
    return () => { live = false; };
  }, [desktop]);
  const run = async (name: string, action: () => Promise<void>) => {
    if (busy) return;
    setBusy(name); setError(''); setMessage('');
    try { await action(); }
    catch (cause) { setError(redactChannelErrorText(cause instanceof Error ? cause.message : String(cause), key)); }
    finally { setBusy(''); }
  };
  return <>
    <div className="border-b border-[var(--line)] px-6 py-5">
      <h2 className="text-[15px] font-semibold text-text-dark">AI MediaKit CLI</h2>
      <p className="mt-1 text-[13px] text-text-muted">视频、图像和音频云端处理，在节点工具栏和批量创作中使用。</p>
    </div>
    <div className="ui-scrollbar flex-1 space-y-4 overflow-y-auto p-6" aria-busy={Boolean(busy)}>
      {!desktop ? <p role="status" className="text-sm text-text-muted">AI MediaKit CLI 仅支持桌面端，请在桌面应用中安装和使用。</p> : <>
        <section className="space-y-3 rounded-xl border border-[var(--line)] bg-surface p-4">
          <div className="flex items-center justify-between gap-3">
            <h3 className="text-sm font-medium">CLI 安装</h3>
            <span className="text-xs text-text-muted">{status ? status.installed ? `已安装 ${status.version ?? ''}` : status.supported ? '未安装' : '当前平台不支持' : '正在检查…'}</span>
          </div>
          <p className="text-xs leading-5 text-text-muted">使用经过校验的官方 v0.2.2，保存在应用目录。云端处理需要 MediaKit API Key，并按服务规则计费。</p>
          {status?.path && <p className="break-all text-xs text-text-muted">{status.path}</p>}
          {status?.error && <p role="alert" className="text-xs text-red-500">{status.error}</p>}
          <div className="flex flex-wrap gap-2">
            <UiButton disabled={Boolean(busy) || !status?.supported} onClick={() => void run('install', async () => { setStatus(await installMediaKit()); setMessage('CLI 安装及校验完成'); })}>
              <Download className="h-4 w-4" />{busy === 'install' ? '正在下载并校验…' : status?.installed ? '修复安装' : '安装 CLI'}
            </UiButton>
            <UiButton variant="ghost" disabled={Boolean(busy)} onClick={() => void run('check', async () => { setStatus(await getMediaKitStatus()); })}><RefreshCw className="h-4 w-4" />检查状态</UiButton>
          </div>
        </section>
        <section className="space-y-3 rounded-xl border border-[var(--line)] bg-surface p-4">
          <h3 className="text-sm font-medium">MediaKit API Key</h3>
          <p className="text-xs text-text-muted">{configured ? '密钥已保存在系统安全存储中。' : '请在此单独填写 AI MediaKit API Key；不会读取其他渠道的密钥。'}</p>
          <label className="block"><span className="sr-only">MediaKit API Key</span>
            <UiInput type="password" value={key} autoComplete="off" placeholder={configured ? '输入新密钥可替换' : '输入 API Key'} onChange={event => setKey(event.target.value)} />
          </label>
          <div className="flex flex-wrap gap-2">
            <UiButton disabled={Boolean(busy) || !key.trim()} onClick={() => void run('key', async () => {
              await secretStore.set(MEDIAKIT_SECRET_REF, key.trim()); setKey(''); setMessage('密钥已安全保存');
            })}>保存密钥</UiButton>
            {(credentialState === 'locked' || credentialState === 'error') && <UiButton variant="ghost" disabled={Boolean(busy)} onClick={() => void run('unlock', async () => {
              if (!await retrySecretAccess(MEDIAKIT_SECRET_REF)) throw new Error('未找到已保存的密钥，请重新填写');
              setMessage('安全存储已重新授权');
            })}>重新授权安全存储</UiButton>}
            <UiButton variant="ghost" onClick={() => void openUrl('https://console.volcengine.com/imp/ai-mediakit')}>打开 MediaKit 控制台</UiButton>
          </div>
        </section>
        <section className="space-y-3 rounded-xl border border-[var(--line)] bg-surface p-4">
          <UiButton variant="ghost" disabled={Boolean(busy) || !status?.installed || !configured} onClick={() => void run('doctor', async () => {
            setDiagnostics(redactChannelErrorText(JSON.stringify(await diagnoseMediaKit(MEDIAKIT_CREDENTIAL_TOKEN), null, 2)));
          })}><Activity className="h-4 w-4" />{busy === 'doctor' ? '正在诊断…' : '运行诊断'}</UiButton>
          <p className="text-xs text-text-muted">诊断检查 CLI 和密钥读取状态，不验证账户权限或余额。</p>
          {diagnostics && <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-all text-xs">{diagnostics}</pre>}
        </section>
      </>}
      {error && <p role="alert" className="text-sm text-red-500">{error}</p>}
      {message && <p role="status" className="text-sm text-text-muted">{message}</p>}
    </div>
  </>;
}
