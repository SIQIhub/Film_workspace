import { IDBFactory } from 'fake-indexeddb';
import { afterEach, expect, it, vi } from 'vitest';
import { browserChannelVault } from './browserChannelVault';
import { createSecretStore, resolveSecretTokens, secretToken, type SecretRef } from './secretStore';

afterEach(() => vi.unstubAllGlobals());

it('reopens committed browser credentials only for the configured origin and removes them on deletion', async () => {
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.stubGlobal('isSecureContext', true);
  const ref: SecretRef = { namespace: 'channel', id: 'browser-test' };
  const origin = 'https://channel.example';
  await createSecretStore(browserChannelVault).set(ref, 'test-only-key', origin + '/v1');
  const reopened = createSecretStore(browserChannelVault);
  const header = 'Bearer ' + secretToken(ref);
  expect(await resolveSecretTokens(header, false, reopened, origin + '/v1/models')).toBe('Bearer test-only-key');
  await expect(resolveSecretTokens(header, false, reopened, 'https://other.example')).rejects.toMatchObject({ code: 'invalid_credential_binding' });
  expect(reopened.state(ref)).toBe('present');
  await reopened.delete(ref);
  expect(await reopened.has(ref)).toBe(false);
  expect(await reopened.get(ref)).toBeNull();
});
