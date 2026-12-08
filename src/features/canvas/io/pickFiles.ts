/**
 * Open the system file picker without tying the <input> to a React tree: menus close while the
 * native dialog has focus, and an unmounted input would drop the selection.
 */
export function pickFiles(options: { accept: string; multiple?: boolean }): Promise<File[]> {
  const { promise, resolve } = Promise.withResolvers<File[]>();
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = options.accept;
  input.multiple = options.multiple ?? true;
  input.hidden = true;
  const finish = (files: File[]) => { input.remove(); resolve(files); };
  input.addEventListener('change', () => finish(Array.from(input.files ?? [])), { once: true });
  input.addEventListener('cancel', () => finish([]), { once: true });
  document.body.append(input);
  input.click();
  return promise;
}

import { LOCAL_DOCUMENT_ACCEPT } from '@/features/canvas/application/localDocumentParser';

export const MEDIA_FILE_ACCEPT = `image/*,video/*,audio/*,${LOCAL_DOCUMENT_ACCEPT}`;
