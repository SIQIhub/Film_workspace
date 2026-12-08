import { expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ArtCritiqueNodeContent, artCritiqueInputError } from './SourceNodeContent';
import type { SourceNode } from '../shared/sourceNode';
import { createDefaultArtCritiqueState } from './source/contracts';

const input: SourceNode = { id: 'image', type: 'image', metadata: { storageKey: 'asset:original' } };
function render(inputError: string, imageInputs = [input], report = false) {
  const state = createDefaultArtCritiqueState();
  if (report) state.report = { schemaVersion: 1, summary: '已存报告', strengths: [], issues: [], createdAt: 'today', sourceFingerprint: 'old' };
  return renderToStaticMarkup(<ArtCritiqueNodeContent node={{ id: 'review', type: 'ai-art-critique', metadata: { artCritique: state } }} imageInputs={imageInputs} enabled={!report} preview="" inputError={inputError} openArtCritique={() => {}} />);
}

it('shows the actual imported multiple-input error and disables starting', () => {
  const message = artCritiqueInputError(2, 1);
  const markup = render(message, [input]);
  expect(markup).toContain('仅支持一张图片，请移除多余连接');
  expect(markup).toContain('role="alert"');
  expect(markup).toContain('disabled=""');
});

it('distinguishes a missing original and a failed media read from an unconnected node', () => {
  expect(artCritiqueInputError(0, 0)).toBe('');
  expect(render(artCritiqueInputError(1, 0), [])).toContain('连接的素材没有可用图片原件');
  const markup = render(artCritiqueInputError(1, 1, '文件不存在'));
  expect(markup).toContain('图片原件无法读取：文件不存在');
  expect(markup).toContain('disabled=""');
});

it('keeps the saved report readable when the plugin or current original is unavailable', () => {
  const markup = render(artCritiqueInputError(1, 0), [], true);
  expect(markup).toContain('历史报告只读');
  expect(markup).not.toContain('disabled=""');
});
