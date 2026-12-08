import type { SecretBackend, SecretRef } from './secretStore';

interface SealedCredential {
  key: CryptoKey;
  iv: Uint8Array<ArrayBuffer>;
  ciphertext: ArrayBuffer;
  origin?: string;
}

async function record<T>(mode: IDBTransactionMode, operation: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  if (!globalThis.isSecureContext || !globalThis.crypto?.subtle || !globalThis.indexedDB) {
    throw { state: 'locked', code: 'storage_unavailable' };
  }
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open('storyboard-copilot:channel-vault', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('credentials');
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction('credentials', mode);
      const request = operation(tx.objectStore('credentials'));
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error);
    });
  } finally { db.close(); }
}

function cipher(ref: SecretRef, iv: Uint8Array<ArrayBuffer>, origin?: string): AesGcmParams {
  return { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(JSON.stringify([ref.id, origin ?? null])) };
}

export const browserChannelVault: SecretBackend = {
  async set(ref, value, destination) {
    if (!globalThis.isSecureContext || !globalThis.crypto?.subtle) throw { state: 'locked', code: 'storage_unavailable' };
    // Each replacement commits its non-exportable key and ciphertext in one transaction.
    const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const origin = destination ? new URL(destination).origin : undefined;
    const ciphertext = await crypto.subtle.encrypt(cipher(ref, iv, origin), key, new TextEncoder().encode(value));
    await record('readwrite', (store) => store.put({ key, iv, ciphertext, origin } satisfies SealedCredential, ref.id));
  },
  async get(ref, destination) {
    const entry: SealedCredential | undefined = await record('readonly', (store) => store.get(ref.id));
    if (!entry) return null;
    if (destination && new URL(destination).origin !== entry.origin) throw { state: 'error', code: 'invalid_credential_binding' };
    const bytes = await crypto.subtle.decrypt(cipher(ref, entry.iv, entry.origin), entry.key, entry.ciphertext);
    return new TextDecoder().decode(bytes);
  },
  async has(ref) { return Boolean(await record('readonly', (store) => store.count(ref.id))); },
  async delete(ref) { await record('readwrite', (store) => store.delete(ref.id)); },
};
