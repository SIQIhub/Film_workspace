import { afterEach, describe, expect, it, vi } from 'vitest';
import * as assetMedia from '@/features/assets/application/assetMediaStorage';
import { submitCustomChatCompletion } from '@/features/channels/runtime/channelChat';
import { readCreativeImageText } from './imageCreativeEdits';

vi.mock('@/features/channels/runtime/channelChat', () => ({ submitCustomChatCompletion: vi.fn() }));

const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aV0AAAAASUVORK5CYII=';
const submit = vi.mocked(submitCustomChatCompletion);
afterEach(() => { vi.restoreAllMocks(); submit.mockReset(); });

describe('原图文字识别', () => {
  it('将选中原图的素材引用还原为字节发送，并保留逐行顺序和行内空格', async () => {
    const source = 'asset-media:image%2Fpng:' + 'd'.repeat(64);
    const portable = vi.spyOn(assetMedia, 'getAssetPortableSource').mockResolvedValue(png);
    submit.mockResolvedValue({ raw: {}, text: '```json\n[{"original":"第一行","location":"左上角"},"  第二行保留空格  ","","第三行"]\n```' });
    await expect(readCreativeImageText(source, 'vision')).resolves.toEqual([{ original: '第一行', text: '第一行', location: '左上角' }, { original: '  第二行保留空格  ', text: '  第二行保留空格  ', location: '原图第 2 行' }, { original: '第三行', text: '第三行', location: '原图第 4 行' }]);
    expect(portable).toHaveBeenCalledExactlyOnceWith(source);
    expect(submit).toHaveBeenCalledExactlyOnceWith('vision', { messages: [
      { role: 'system', content: expect.any(String) },
      { role: 'user', content: [{ type: 'image_url', image_url: { url: png } }] },
    ] });
  });

  it('保留视觉模型明确返回的空结果', async () => {
    submit.mockResolvedValue({ raw: {}, text: '[]' });
    await expect(readCreativeImageText(png, 'vision')).resolves.toEqual([]);
  });

  it('将解析失败转成文字识别错误提示', async () => {
    submit.mockResolvedValue({ raw: {}, text: '[被截断的 JSON' });
    await expect(readCreativeImageText(png, 'vision')).rejects.toThrow('文字识别结果不是有效的 JSON');
  });

  it.each(['{"lines":["文字"]}', '["有效行", 42]'])('拒绝非逐行文字列表 %s', async text => {
    submit.mockResolvedValue({ raw: {}, text });
    await expect(readCreativeImageText(png, 'vision')).rejects.toThrow('文字识别结果应为逐行文字列表');
  });
});
