import type { ParamSpec } from '../domain/profile';

export const seedreamImageWatermark: ParamSpec = {
  key: 'watermark', label: '添加水印', type: 'boolean', default: false,
};

// https://docs.volcengine.com/docs/ark/image-generation-api?lang=zh — Seedream 5.5 / 5.0 pro / flash.
const sizes = [
  ['1:1', '1024x1024', '1536x1536', '2048x2048'],
  ['4:3', '1152x864', '1792x1344', '2368x1776'],
  ['3:4', '864x1152', '1344x1792', '1776x2368'],
  ['16:9', '1424x800', '2048x1152', '2816x1584'],
  ['9:16', '800x1424', '1152x2048', '1584x2816'],
  ['3:2', '1248x832', '1872x1248', '2496x1664'],
  ['2:3', '832x1248', '1248x1872', '1664x2496'],
  ['21:9', '1568x672', '2352x1008', '3136x1344'],
];
export const seedreamImageSize: ParamSpec = {
  key: 'size', label: '画面尺寸', type: 'enum', default: '2K', sizeDisplay: 'ratio-resolution',
  options: ['1K', '1.5K', '2K'].flatMap((resolution, index) => [
    { label: `${resolution} · 自动`, value: resolution, size: { ratio: 'auto', resolution } },
    ...sizes.map(([ratio, ...pixels]) => ({ label: `${resolution} · ${ratio}`, value: pixels[index], size: { ratio, resolution } })),
  ]),
};
