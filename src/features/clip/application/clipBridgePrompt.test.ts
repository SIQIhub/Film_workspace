import { beforeEach, describe, expect, it } from 'vitest';
import { createEmptyClipProject } from '../domain/clipProject';
import {
  adaptClipBridgeForVendor,
  buildClipBridgeGenerationPlan,
  buildClipBridgeOutputFromIntent,
  buildClipBridgePromptRequest,
  CLIP_BRIDGE_SKILL_ID,
  CLIP_BRIDGE_TRANSITION_TYPES,
  formatClipBridgePromptYaml,
  parseClipBridgePromptYaml,
  placeGeneratedBridgeClip,
  renderClipBridgePromptZh,
  validateClipBridgePromptOutput,
} from './clipBridgePrompt';
import { OscClipEditingHost, resetOscClipEditingHostForTests } from './oscClipEditingHost';

describe('clipBridgePrompt', () => {
  let host: OscClipEditingHost;

  beforeEach(() => {
    let project = createEmptyClipProject('bridge-test-proj');
    host = new OscClipEditingHost({
      load: () => project,
      save: (next) => { project = next; },
    });
    resetOscClipEditingHostForTests(host);
  });

  it('renders the canonical Chinese template, formats YAML, and parses fenced or raw YAML deterministically', () => {
    const output = buildClipBridgeOutputFromIntent({
      prevEndState: '主角冲出昏暗走廊末尾',
      prevTailVisual: '风衣下摆向右扬起，暖黄壁灯在左后方虚化',
      nextStartState: '主角推开天台铁门迎向冷蓝夜雨',
      nextHeadVisual: '双手按住潮湿铁门边缘，冷色顶光打亮肩线',
      bridgeAction: '主角跨上最后两级台阶并伸手推向铁门把手',
      cameraMove: '手持中近景跟拍微推',
      durationSec: 5,
      aspectRatio: '16:9',
      styleLock: '赛博新黑色电影写实风',
      userBrief: '门缝透出冷光过渡自然',
      promptEn: 'Handheld medium tracking shot bridging corridor exit into rain-soaked rooftop doorway over 5 seconds.',
      transition: {
        type: 'action_continues',
        notes: '利用推门动作与光色由暖转冷完成连续衔接',
      },
      continuity: {
        keep: ['深灰风衣', '走廊至楼梯间冷暖光比过渡', '角色面部特征'],
        avoid: ['换脸', '服装突变', '道具瞬移'],
      },
      risks: '楼梯间中段无实拍帧，台阶数量按动作节奏推断补全',
    });

    expect(output.prompt_zh).toContain('【衔接镜头】在「主角冲出昏暗走廊末尾」与「主角推开天台铁门迎向冷蓝夜雨」之间的过渡。');
    expect(output.prompt_zh).toContain('随后 5 秒内：主角跨上最后两级台阶并伸手推向铁门把手；运镜：手持中近景跟拍微推。');
    expect(output.duration_sec).toBe(5);
    expect(output.aspect_ratio).toBe('16:9');

    const yamlText = formatClipBridgePromptYaml(output);
    const fenced = `下面是为您生成的桥接契约：\n\`\`\`yaml\n${yamlText}\n\`\`\`\n请确认是否继续生成。`;
    const parsed = parseClipBridgePromptYaml(fenced);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.data).toEqual(output);
    }
  });

  it.each(CLIP_BRIDGE_TRANSITION_TYPES)('accepts transition.type = %s', (transitionType) => {
    const result = validateClipBridgePromptOutput({
      prompt_zh: renderClipBridgePromptZh({
        prevEndState: 'A 尾',
        prevTailVisual: 'A 画面',
        nextStartState: 'B 首',
        nextHeadVisual: 'B 画面',
        bridgeAction: '平滑过渡',
        cameraMove: '缓慢横移',
        durationSec: 4,
      }),
      duration_sec: 4,
      transition: { type: transitionType },
      continuity: { keep: ['主体身份'], avoid: ['跳切'] },
      risks: '无明显证据缺口',
    });
    expect(result.ok).toBe(true);
  });

  it('rejects malformed YAML, duplicate keys, out-of-range duration, invalid transition, and unknown fields', () => {
    expect(parseClipBridgePromptYaml('')).toMatchObject({ ok: false });
    expect(parseClipBridgePromptYaml('prompt_zh: [unclosed')).toMatchObject({ ok: false });

    const duplicateKeys = [
      'prompt_zh: 过渡镜头 A 到 B',
      'prompt_zh: 重复键',
      'duration_sec: 5',
      'transition:',
      '  type: match_cut',
      'continuity:',
      '  keep: ["服装"]',
      '  avoid: ["换脸"]',
      'risks: 无',
    ].join('\n');
    expect(parseClipBridgePromptYaml(duplicateKeys)).toMatchObject({ ok: false });

    const badValues = validateClipBridgePromptOutput({
      prompt_zh: '过渡提示词',
      duration_sec: 15,
      transition: { type: 'wipe_spin' },
      continuity: { keep: ['服装'], avoid: ['跳切'] },
      risks: '无',
      autoExecuted: true,
    });
    expect(badValues.ok).toBe(false);
    if (!badValues.ok) {
      expect(badValues.issues.join(' | ')).toMatch(/duration_sec/);
      expect(badValues.issues.join(' | ')).toMatch(/transition\.type/);
      expect(badValues.issues.join(' | ')).toMatch(/autoExecuted|unrecognized/i);
    }
  });

  it('rejects data URLs, local absolute paths, and secret tokens in bridge YAML output', () => {
    const base = {
      prompt_zh: '正常主提示词',
      duration_sec: 5,
      transition: { type: 'dissolve' as const, notes: '柔和叠化' },
      continuity: { keep: ['主光方向'], avoid: ['穿模'] },
      risks: '无明显证据缺口',
    };

    const withDataUrl = validateClipBridgePromptOutput({
      ...base,
      prompt_zh: '参考首帧 data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAUA',
    });
    expect(withDataUrl.ok).toBe(false);
    if (!withDataUrl.ok) expect(withDataUrl.issues.join(' ')).toMatch(/data URL/i);

    const withWindowsPath = validateClipBridgePromptOutput({
      ...base,
      risks: '读取自 E:\\projects\\secret\\shot01.png',
    });
    expect(withWindowsPath.ok).toBe(false);
    if (!withWindowsPath.ok) expect(withWindowsPath.issues.join(' ')).toMatch(/local absolute path/i);

    const withSecret = validateClipBridgePromptOutput({
      ...base,
      continuity: { keep: ['Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9'], avoid: [] },
    });
    expect(withSecret.ok).toBe(false);
    if (!withSecret.ok) expect(withSecret.issues.join(' ')).toMatch(/secret|credential/i);
  });

  it('builds sanitized bridge prompt requests, injects vendor card hints, and flags missing sides', () => {
    const complete = buildClipBridgePromptRequest({
      prevShot: {
        label: '镜 3',
        nodeId: 'node-shot-3',
        tailFrameAssetId: 'asset-tail-3',
        tailFrameDataUrl: 'data:image/png;base64,AAAA',
        description: '角色停在雨夜霓虹街角回头',
        endTimecodeSec: 4.2,
      },
      nextShot: {
        label: '镜 4',
        nodeId: 'node-shot-4',
        headFrameAssetId: 'asset-head-4',
        description: '角色转身跑入巷口阴影',
        startTimecodeSec: 0,
      },
      userBrief: '保持雨滴反光连贯',
      constraints: {
        maxDurationSec: 5,
        aspectRatio: '16:9',
        styleLock: '赛博雨夜胶片感',
        targetModelId: 'seedance-2.5',
      },
    });

    expect(complete.skillId).toBe(CLIP_BRIDGE_SKILL_ID);
    expect(complete.explicitSkillIds).toEqual(['video-cut-craft']);
    expect(complete.needsClarification).toBe(false);
    expect(complete.missingSides).toEqual([]);
    expect(complete.referencedAssetIds).toEqual(['asset-tail-3', 'asset-head-4']);
    expect(complete.referencedNodeIds).toEqual(['node-shot-3', 'node-shot-4']);
    expect(complete.warnings).toHaveLength(1);
    expect(complete.prompt).not.toContain('data:image/png');
    expect(complete.prompt).toContain('doubao-seedance-2-5-260628');

    const missingNext = buildClipBridgePromptRequest({
      prevShot: { description: '前镜收在咖啡杯特写' },
      nextShot: { headFrameDataUrl: 'data:image/jpeg;base64,BBBB' },
    });
    expect(missingNext.needsClarification).toBe(true);
    expect(missingNext.missingSides).toEqual(['nextShot']);
    expect(missingNext.prompt).toContain('禁止编造角色身份或画面细节');
  });

  it('adapts validated bridge output across Seedance, Wan, and Kling without duplicating vendor stores', () => {
    const validated = validateClipBridgePromptOutput({
      prompt_zh: '【衔接镜头】产品瓶身顺时针旋转接特写光斑。',
      prompt_en: 'Product bottle rotates clockwise into macro specular highlight.',
      duration_sec: 6,
      aspect_ratio: '9:16',
      transition: { type: 'motivated_pan', notes: '顺势摇镜衔接' },
      continuity: { keep: ['琥珀玻璃瓶身', '右侧轮廓硬光'], avoid: ['标签文字变形', '手部突然入画'] },
      risks: '无明显证据缺口',
    });
    expect(validated.ok).toBe(true);
    if (!validated.ok) return;

    const seedance = adaptClipBridgeForVendor(validated.data, {
      modelId: 'seedance-2.5',
      firstFrameAssetId: 'asset-first',
      lastFrameAssetId: 'asset-last',
    });
    expect(seedance.vendor).toBe('doubao');
    expect(seedance.matchedCardId).toBe('doubao-seedance-2-5-260628');
    expect(seedance.prompt).toContain('[0-3s]');
    expect(seedance.referenceSlots).toEqual({
      first_frame: ['asset-first'],
      last_frame: ['asset-last'],
    });

    const wan = adaptClipBridgeForVendor(validated.data, { modelId: 'wan' });
    expect(wan.vendor).toBe('wan');
    expect(wan.prompt).toMatch(/^\[0s-6s\]/);
    expect(wan.negativePrompt).toContain('标签文字变形');

    const kling = adaptClipBridgeForVendor(validated.data, { modelId: 'kling-v2' });
    expect(kling.vendor).toBe('kling');
    expect(kling.prompt).toBe('Product bottle rotates clockwise into macro specular highlight.');
  });

  it('builds an explicit non-executing generation plan and places an already-generated asset onto OscClipEditingHost', () => {
    const bridgeResult = validateClipBridgePromptOutput({
      prompt_zh: '【衔接镜头】从镜头一结尾自然摇镜过渡到镜头二开场。',
      duration_sec: 4,
      aspect_ratio: '16:9',
      transition: { type: 'match_cut', notes: '相似运动方向匹配剪辑' },
      continuity: { keep: ['主角红围巾'], avoid: ['跳切'] },
      risks: '无明显证据缺口',
    });
    expect(bridgeResult.ok).toBe(true);
    if (!bridgeResult.ok) return;

    const plan = buildClipBridgeGenerationPlan(bridgeResult.data, {
      modelId: 'seedance-2.5',
      prevTailFrameAssetId: 'asset-prev-tail',
      nextHeadFrameAssetId: 'asset-next-head',
      resolution: '1080p',
      modeId: 'first-last-frame',
      position: { x: 240, y: 120 },
    });
    expect(plan.requiresExplicitApproval).toBe(true);
    expect(plan.autoSubmitted).toBe(false);
    expect(plan.canvasNodeCreate).toMatchObject({
      type: 'node.create',
      input: {
        nodeType: 'aiVideoNode',
        position: { x: 240, y: 120 },
        configuration: {
          modelId: 'seedance-2.5',
          aspectRatio: '16:9',
          duration: '4',
          resolution: '1080p',
          modeId: 'first-last-frame',
          referenceSlots: {
            first_frame: ['asset-prev-tail'],
            last_frame: ['asset-next-head'],
          },
        },
      },
    });
    expect(plan.homeGenerationSubmit).toMatchObject({
      kind: 'video',
      model: 'seedance-2.5',
      config: { size: '1080p', aspectRatio: '16:9', seconds: 4 },
      referenceAssetIds: ['asset-prev-tail', 'asset-next-head'],
    });
    expect(host.getProject().mediaLibrary.items).toHaveLength(0);

    const shotA = host.executeTool('clip_add_media', { assetId: 'asset-shot-a', title: 'Shot A', durationSeconds: 6 }) as { mediaId: string };
    host.executeTool('clip_add_clip', { mediaId: shotA.mediaId, clipId: 'clip-a', start: 0, duration: 6 });

    const placed = placeGeneratedBridgeClip(host, {
      assetId: 'asset-bridge-ab',
      title: 'Bridge A→B',
      durationSeconds: bridgeResult.data.duration_sec,
      afterClipId: 'clip-a',
    });
    expect(placed).toMatchObject({
      trackId: 'main',
      start: 6,
      duration: 4,
    });
    expect(host.getProject().timeline.tracks[0].clips).toHaveLength(2);
    expect(host.getProject().timeline.tracks[0].clips[1]).toMatchObject({
      id: placed.clipId,
      start: 6,
      duration: 4,
    });
  });
});
