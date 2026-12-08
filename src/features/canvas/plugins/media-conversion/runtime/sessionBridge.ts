import { LocalRuntimeSessionClient } from './local-runtime-session';

let client: LocalRuntimeSessionClient | undefined;
let state = { connection: 'idle', error: '' };
let pending: Promise<void> | undefined;
export function getLocalRuntimeSessionClient() { return client ??= new LocalRuntimeSessionClient(); }
/** Ephemeral transport session only. Canvas data and media continue using host persistence. */
async function connect(signal?: AbortSignal) {
  if (pending) return pending;
  pending = (async () => {
    const timeout = AbortSignal.timeout(8000);
    try {
      const result = await getLocalRuntimeSessionClient().connect(signal ? AbortSignal.any([signal, timeout]) : timeout);
      state = result.state === 'connected' ? { connection: 'connected', error: '' } : { connection: 'origin_not_trusted', error: '本机运行时未授权当前页面来源' };
    } catch (error) { state = { connection: 'unreachable', error: error instanceof Error ? error.message : '本机运行时连接失败' }; }
  })().finally(() => { pending = undefined; });
  return pending;
}
export const useLocalRuntimeStore = { getState: () => ({ ...state, connect }) };
export async function reconnectLocalConversionRuntime() { getLocalRuntimeSessionClient().revokeLocalSession(); await connect(); return useLocalRuntimeStore.getState(); }
