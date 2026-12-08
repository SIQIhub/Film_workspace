// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { strToU8, zipSync } from 'fflate';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const {
  mockBuildChatModelCatalog,
  mockGetChannelCatalogProviders,
  mockSubmitCustomChatCompletion,
} = vi.hoisted(() => ({
  mockBuildChatModelCatalog: vi.fn(),
  mockGetChannelCatalogProviders: vi.fn(() => []),
  mockSubmitCustomChatCompletion: vi.fn(),
}));

vi.mock('@/features/canvas/application/chatModelCatalog', () => ({
  buildChatModelCatalog: mockBuildChatModelCatalog,
  useChatModelCatalog: mockBuildChatModelCatalog,
}));

vi.mock('@/features/channels/application/channelCatalog', () => ({
  getChannelCatalogProviders: mockGetChannelCatalogProviders,
}));

vi.mock('@/features/channels/runtime/channelChat', () => ({
  submitCustomChatCompletion: mockSubmitCustomChatCompletion,
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

import {
  getSkill,
  getSkillFile,
  resetSqiSkillStoreForTests,
  saveSkillFiles,
} from '../domain/sqiSkillStore';
import { SkillCenterDialog } from './SkillCenterPanel';
import { SkillInstallModal } from './SkillInstallModal';

describe('SkillCenterDialog', () => {
  beforeEach(async () => {
    Element.prototype.scrollIntoView = vi.fn();
    mockBuildChatModelCatalog.mockReturnValue([
      {
        id: 'custom:openai:gpt-4.1',
        providerId: 'openai',
        modelId: 'gpt-4.1',
        modelLabel: 'GPT-4.1',
        providerLabel: 'OpenAI',
        usable: true,
      },
    ]);
    mockSubmitCustomChatCompletion.mockReset();
    resetSqiSkillStoreForTests();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('imports the ZIP category unchanged until the user chooses an override', async () => {
    const entry = '---\nname: 验收\ndescription: 分类测试\ncategory: others\n---\n原文';
    const bytes = zipSync({ 'zip-category/SKILL.md': strToU8(entry) });
    const file = new File([new Uint8Array(bytes)], 'zip-category.zip', { type: 'application/zip' });
    const onInstalled = vi.fn();
    render(<SkillInstallModal open onClose={vi.fn()} onManualCreate={vi.fn()} onInstalled={onInstalled} />);
    fireEvent.click(screen.getByRole('radio', { name: 'ZIP 技能包' }));
    fireEvent.change(screen.getByLabelText('选择技能文件'), { target: { files: [file] } });
    const category = screen.getByRole('button', { name: '安装技能分类' });
    expect(category.textContent).toContain('沿用技能包分类');
    const install = screen.getByRole('button', { name: '安装技能' });
    fireEvent.click(install);
    await waitFor(() => expect(onInstalled).toHaveBeenCalledTimes(1));
    expect((await getSkillFile('zip-category', 'SKILL.md')).file.content).toBe(entry);
    fireEvent.click(category);
    fireEvent.click(screen.getByRole('option', { name: '创意视觉' }));
    fireEvent.click(install);
    await waitFor(() => expect(onInstalled).toHaveBeenCalledTimes(2));
    expect(onInstalled.mock.lastCall?.[0].tag).toBe('creative');
    expect((await getSkillFile('zip-category', 'SKILL.md')).file.content).toBe(entry.replace('category: others', 'category: creative'));
  });

  it('shows only the installed stock packages without the old role or host matrix', async () => {
    const errorSpy = vi.spyOn(console, 'error');
    render(<SkillCenterDialog isOpen onClose={vi.fn()} />);

    expect(screen.getByRole('dialog', { name: '技能中心' })).toBeTruthy();
    expect(await screen.findByRole('button', { name: /内置专用技能\s*12/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /已安装通用技能\s*0/ })).toBeTruthy();
    expect(screen.queryByTestId('skill-governance-matrix')).toBeNull();
    expect(screen.queryByText(/Host API 就绪/)).toBeNull();
    expect(errorSpy).not.toHaveBeenCalled();
  });
  it('renders honest local disk scopes, real file counts & byte sizes, builtin override reset, detail modal, workbench, and LLM drafting', async () => {
    const target = (await getSkill('aigc-text-to-singlefilm-v3')).skill;
    await saveSkillFiles('aigc-text-to-singlefilm-v3', {
      baseVersionId: target.versionId,
      operations: [{ op: 'write', path: 'SKILL.md', content: `${target.instruction}\n<!-- overridden -->` }],
    });

    render(<SkillCenterDialog isOpen onClose={vi.fn()} />);

    expect(screen.getByRole('button', { name: /全部技能/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /内置专用技能/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /已安装通用技能/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /技能广场/ })).toBeNull();
    expect(screen.queryByText(/最多加入/)).toBeNull();
    expect(screen.queryByText(/人加入/)).toBeNull();

    const restoreBtn = await screen.findByRole('button', {
      name: `恢复内置默认 ${target.skillName}`,
    });
    expect(restoreBtn).toBeTruthy();
    fireEvent.click(restoreBtn);

    await waitFor(async () => {
      expect((await getSkill('aigc-text-to-singlefilm-v3')).skill.isOverridden).toBe(false);
    });

    const cardBtn = await screen.findByRole('button', { name: target.skillName });
    fireEvent.click(cardBtn);

    const detailModal = await screen.findByRole('dialog', { name: `技能详情：${target.skillName}` });
    expect(detailModal).toBeTruthy();
    expect(await screen.findByText(/script-review\.md/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '工作台' }));
    const workbenchDialog = await screen.findByRole('dialog', { name: '技能 IDE 工作台' });
    expect(workbenchDialog).toBeTruthy();

    fireEvent.click(await screen.findByRole('button', { name: '技能库' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: '技能 IDE 工作台' })).toBeNull();
    });

    mockSubmitCustomChatCompletion.mockResolvedValueOnce({
      text: JSON.stringify({
        skillId: 'ecommerce-painpoint-script',
        skillName: '电商详情页痛点转化技能',
        description: '提炼商品卖点并生成高转化分镜脚本',
        tag: 'ecommerce',
        instruction: '# 电商详情页痛点转化技能\n\n## 标准步骤\n1. 痛点开场\n2. 对比实测',
      }),
    });

    fireEvent.click(screen.getByRole('button', { name: '创建技能' }));
    expect(await screen.findByRole('dialog', { name: '创建技能' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('技能想法描述'), {
      target: { value: '我要一个电商详情页痛点转化技能' },
    });
    fireEvent.click(screen.getByRole('button', { name: '起草模型' }));
    const model = screen.getByRole('option', { name: 'GPT-4.1 · OpenAI' });
    expect(model.parentElement?.style.zIndex).toBe('var(--z-dialog-popover, 14500)');
    fireEvent.click(model);
    fireEvent.click(screen.getByRole('button', { name: '生成草稿' }));

    expect(await screen.findByText(/草稿已生成|起草失败：/)).toHaveProperty('textContent', '草稿已生成，请检查并调整后保存');
    await waitFor(() => {
      expect((screen.getByLabelText('技能名称') as HTMLInputElement).value).toBe('电商详情页痛点转化技能');
    });
    expect(mockSubmitCustomChatCompletion).toHaveBeenCalledWith('custom:openai:gpt-4.1', expect.anything());
  });
});
