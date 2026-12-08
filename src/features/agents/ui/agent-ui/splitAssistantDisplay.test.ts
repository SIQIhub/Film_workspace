import { describe, expect, it } from 'vitest';
import { partitionAssistantMessageContent } from './splitAssistantDisplay';

describe('partitionAssistantMessageContent', () => {
  it('keeps clean answers untouched', () => {
    const text = '画面里是三位女性，服饰偏赛博武侠风格。';
    expect(partitionAssistantMessageContent(text)).toEqual({ answer: text });
  });

  it('folds trailing English scratchpad into leakedReasoning', () => {
    const text = [
      '画面中三位女性站在原子朋克赛博武侠城市场景里，暖金色光线与飞碟剪影构成主视觉。',
      '',
      'The user wants an explanation of the attached image. I can describe it since the image is attached.',
      '',
      'I could also offer to use it as reference for a restyle. Tool policy allows canvas.read.',
    ].join('\n');
    const result = partitionAssistantMessageContent(text);
    expect(result.answer).toContain('三位女性');
    expect(result.answer).not.toContain('The user wants');
    expect(result.leakedReasoning).toContain('The user wants');
    expect(result.leakedReasoning).toContain('Tool policy');
  });

  it('extracts closed <think> and <thinking> tags without leaking them into the answer body', () => {
    const text = '<think>先检查角色服装与光源连续性，确认无手部畸变。</think>\n\n已完成分镜第 3 镜构图调整。';
    const result = partitionAssistantMessageContent(text);
    expect(result.answer).toBe('已完成分镜第 3 镜构图调整。');
    expect(result.answer).not.toContain('<think>');
    expect(result.leakedReasoning).toContain('先检查角色服装与光源连续性');
  });

  it('captures unclosed streaming <think> blocks so partial reasoning never flashes in answer bubble', () => {
    const text = '<think>正在推导前后两镜的 30fps 运动衔接与焦段变化';
    const result = partitionAssistantMessageContent(text);
    expect(result.answer).toBe('');
    expect(result.leakedReasoning).toBe('正在推导前后两镜的 30fps 运动衔接与焦段变化');
  });

  it('strips trailing Studio <reply> token and marks blocking inquiry', () => {
    const result = partitionAssistantMessageContent('希望对哪些素材做什么处理？<reply>');
    expect(result.answer).toBe('希望对哪些素材做什么处理？');
    expect(result.isBlockingInquiry).toBe(true);
  });

  it('does not treat mid-text <reply> as a blocking inquiry', () => {
    const result = partitionAssistantMessageContent('含 <reply> 的说明不应阻塞。');
    expect(result.answer).toBe('含  的说明不应阻塞。');
    expect(result.isBlockingInquiry).toBeUndefined();
  });
});
