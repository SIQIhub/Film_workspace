// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { parseMarkdown } from "@/features/knowledge/domain/markdown";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockBuildChatModelCatalog,
  mockGetChannelCatalogProviders,
  mockSubmitCustomChatCompletion,
} = vi.hoisted(() => ({
  mockBuildChatModelCatalog: vi.fn(),
  mockGetChannelCatalogProviders: vi.fn(() => []),
  mockSubmitCustomChatCompletion: vi.fn(),
}));

vi.mock("@/features/canvas/application/chatModelCatalog", () => ({
  buildChatModelCatalog: mockBuildChatModelCatalog,
}));

vi.mock("@/features/channels/application/channelCatalog", () => ({
  getChannelCatalogProviders: mockGetChannelCatalogProviders,
}));

vi.mock("@/features/channels/runtime/channelChat", () => ({
  submitCustomChatCompletion: mockSubmitCustomChatCompletion,
}));

import {
  SKILL_VERSION_CONFLICT_REASON,
  SkillApiError,
} from "./types";
import {
  buildSaveOperations,
  buildSkillTree,
} from "./skillWorkbenchModel";
import {
  addSkill,
  createSkill,
  createSkillLibraryCategory,
  deleteSkill,
  deleteSkillLibraryCategory,
  exportSkillZip,
  generateSkillDraft,
  getBuiltinAndCustomCountsSync,
  getSkill,
  getSkillFile,
  installGitHubSkill,
  installSkillRecommendations,
  installSkillUpload,
  likeSkill,
  listSkillFiles,
  listSkillLibraryCategories,
  listSkillRecommendations,
  listSkills,
  removeSkill,
  resetSqiSkillStoreForTests,
  restoreBuiltinSkill,
  saveSkillFiles,
  setSkillLibraryCategory,
  syncSkill,
  unlikeSkill,
  updateSkill,
} from "./sqiSkillStore";

describe("sqiSkillStore (browser workspace storage)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mockBuildChatModelCatalog.mockReturnValue([]);
    mockSubmitCustomChatCompletion.mockReset();
    resetSqiSkillStoreForTests();
  });

  it("loads all 12 real bundled disk skills without storing skill bodies in localStorage", async () => {
    const counts = getBuiltinAndCustomCountsSync();
    expect(counts.builtin).toBe(12);
    expect(counts.custom).toBe(0);
    expect(counts.total).toBe(12);

    const all = await listSkills({ scope: "public", pageSize: 50 });
    expect(all.totalCount).toBe(12);
    for (const s of all.skills) {
      expect(s.isBuiltin).toBe(true);
      expect(s.likeCount).toBe(0);
      expect(s.addedCount).toBe(0);
      expect(s.fileCount).toBeGreaterThanOrEqual(1);
      expect(s.totalBytes).toBeGreaterThan(0);
    }

    const createdCat = await createSkillLibraryCategory({ name: "核心分镜包", scope: "personal" });
    await setSkillLibraryCategory("aigc-text-to-singlefilm-v3", createdCat.category.id);

    const rawPrefs = window.localStorage.getItem("osc:sqi-skill-prefs:v2") ?? "";
    expect(rawPrefs).toContain("核心分镜包");
    expect(rawPrefs).not.toContain("references/script-review.md");
    expect(window.localStorage.getItem("osc:sqi-skill-center:v1")).toBeNull();

    const byCat = await listSkills({ scope: "mine", libraryCategoryId: createdCat.category.id });
    expect(byCat.skills.map((s) => s.skillId)).toEqual(["aigc-text-to-singlefilm-v3"]);

    const catList = await listSkillLibraryCategories("mine");
    expect(catList.categories.find((c) => c.id === createdCat.category.id)?.count).toBe(1);

    await deleteSkillLibraryCategory(createdCat.category.id);
    expect((await getSkill("aigc-text-to-singlefilm-v3")).skill.libraryCategoryId).toBe("");
  });

  it("enforces real chat model for generateSkillDraft with Chinese name, kebab-case skillId, and zero JSON tool schemas", async () => {
    await expect(
      generateSkillDraft("我要一个竖屏短剧情绪节拍拆解技能"),
    ).rejects.toMatchObject({
      name: "SkillApiError",
      status: 400,
    });

    mockBuildChatModelCatalog.mockReturnValue([
      {
        id: "custom:openai:gpt-4.1",
        providerId: "openai",
        modelId: "gpt-4.1",
        label: "GPT-4.1",
        usable: true,
      },
    ]);

    mockSubmitCustomChatCompletion.mockResolvedValueOnce({
      text: JSON.stringify({
        skillId: "Vertical_Short_Drama_Beat!!",
        skillName: "OnlyEnglishTitle",
        description: "输入剧本片段，拆解竖屏短剧高潮钩子与情绪曲线",
        tag: "drama",
        instruction: [
          "# 竖屏短剧节拍拆解",
          "",
          "## 执行步骤",
          "1. 识别前3秒强钩子与结尾悬念。",
          "",
          "```json",
          '{"type":"function","inputSchema":{"type":"object","properties":{"shot":{"type":"string"}}}}',
          "```",
        ].join("\n"),
      }),
    });

    const draft = await generateSkillDraft("我要一个竖屏短剧情绪节拍拆解技能，输出每集情绪曲线", "custom:openai:gpt-4.1");
    expect(/[\u4e00-\u9fff]/.test(draft.skillName)).toBe(true);
    expect(draft.skillId).toBe("vertical-short-drama-beat");
    expect(draft.instruction).toContain("skillId: vertical-short-drama-beat");
    expect(draft.instruction).not.toContain("inputSchema");
    expect(draft.instruction).not.toContain('"type":"function"');

    mockSubmitCustomChatCompletion.mockResolvedValueOnce({ text: "" });
    await expect(generateSkillDraft("空回复", "custom:openai:gpt-4.1")).rejects.toThrow("原稿已保留");
    const created = await createSkill({
      skillName: draft.skillName,
      description: draft.description,
      instruction: draft.instruction,
      tag: draft.tag || "drama",
      isPrivate: false,
      markdownUrl: "",
      showcaseMedia: [],
      extraInfo: "测试自建技能",
    });
    expect(created.skill.skillId).toBe("vertical-short-drama-beat");
    expect(created.skill.isOwner).toBe(true);
    expect(created.skill.isBuiltin).toBe(false);

    const updated = await updateSkill(created.skill.skillId, {
      skillName: "升级版竖屏短剧节拍技能",
      description: "更新后的简介",
      instruction: `${draft.instruction}\n## 质量检查\n确保节拍紧凑。`,
      tag: "drama",
      isPrivate: true,
      markdownUrl: "",
      showcaseMedia: [],
      extraInfo: "v2",
    });
    expect(updated.skill.skillName).toBe("升级版竖屏短剧节拍技能");
    expect(updated.skill.version).toBe("1.0.1");

    await deleteSkill(created.skill.skillId);
    await expect(getSkill(created.skill.skillId)).rejects.toThrow();
  });

  it("imports Markdown & multi-file ZIP archives, exports ZIP, and installs/syncs real GitHub skills", async () => {
    const mdText = `---\nname: 单文件测试技能\nskillId: single-md-test\ndescription: 从 Markdown 导入\n---\n\n# 单文件测试技能\n正文内容`;
    const mdFile = new File([mdText], "single-md-test.md", { type: "text/markdown" });
    const mdInstalled = await installSkillUpload({ file: mdFile, sourceType: "markdown", tag: "creative" });
    expect(mdInstalled.skill.skillId).toBe("single-md-test");
    expect(mdInstalled.skill.skillName).toBe("单文件测试技能");

    await expect(syncSkill("single-md-test")).rejects.toThrow(/不是通过 GitHub 安装/);

    const zippedBytes = zipSync({
      "my-pack/SKILL.md": strToU8(
        `---\nname: 多文件ZIP技能包\nskillId: multi-zip-pack\ndescription: 包含参考文档的ZIP技能\nlicense: sample license\ncompatibility: host\nmetadata:\n  flags: [a, b]\n  version: "2.1.0"\n---\n\n# 多文件ZIP技能包\n执行前必须先读取 [规范说明](references/spec.md)。`,
      ),
      "my-pack/references/spec.md": strToU8("# 规范说明\n这里是详细规范。"),
      "my-pack/templates/out.md": strToU8("# 模板\n输出模板内容。"),
      "my-pack/assets/sample.bin": Uint8Array.of(0, 128, 255),
    });
    const zipBuffer = zippedBytes.buffer.slice(
      zippedBytes.byteOffset,
      zippedBytes.byteOffset + zippedBytes.byteLength,
    ) as ArrayBuffer;
    const zipFile = new File([zipBuffer], "my-pack.zip", { type: "application/zip" });
    const zipInstalled = await installSkillUpload({ file: zipFile, sourceType: "zip", tag: "drama", name: "导入时改名" });
    expect(zipInstalled.skill.skillId).toBe("multi-zip-pack");
    expect(zipInstalled.skill.fileCount).toBe(4);
    expect(zipInstalled.skill.version).toBe("2.1.0");

    const listedFiles = await listSkillFiles("multi-zip-pack");
    expect(listedFiles.files.map((f) => f.path)).toEqual([
      "SKILL.md",
      "assets/sample.bin",
      "references/spec.md",
      "templates/out.md",
    ]);
    const tree = buildSkillTree(listedFiles.files);
    expect(tree.some((n) => n.type === "folder" && n.name === "references")).toBe(true);

    await updateSkill("multi-zip-pack", { ...zipInstalled.skill, skillName: "编辑: 显示名称", tag: "drama" });
    const header = (await getSkillFile("multi-zip-pack", "SKILL.md")).file.content;
    const doc = parseMarkdown(header);
    expect(doc.frontmatter).toMatchObject({ license: "sample license", compatibility: "host", name: "编辑: 显示名称", metadata: { flags: ["a", "b"], version: "2.1.1" } });
    expect(doc.body).toBe("\n# 多文件ZIP技能包\n执行前必须先读取 [规范说明](references/spec.md)。");
    const exportedB64 = await exportSkillZip("multi-zip-pack");
    const exportedBytes = Uint8Array.from(atob(exportedB64), (c) => c.charCodeAt(0));
    const unzipped = unzipSync(exportedBytes);
    expect(strFromU8(unzipped["multi-zip-pack/references/spec.md"])).toContain("这里是详细规范");
    expect([...unzipped["multi-zip-pack/assets/sample.bin"]]).toEqual([0, 128, 255]);

    const id = "remote-camera-director";
    const subdir = "skills/camera-director";
    const repo = "https://github.com/siqi-studio/storyboard-skills";
    const reference = "references/spec.md";
    const sha = (version: number) => String(version).repeat(40);
    let remote = 1;
    let download: (() => Promise<void>) | undefined;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/commits/production")) return Response.json({ sha: sha(remote), commit: { tree: { sha: "a".repeat(40) } } });
      if (url.pathname.includes("/git/trees/")) return Response.json({ tree: ["SKILL.md", reference, "assets/sample.bin"].map(path => ({ type: "blob", path: `${subdir}/${path}` })) });
      const commit = url.pathname.split("/")[3];
      expect(url.hostname).toBe("raw.githubusercontent.com");
      expect(commit).toBe(sha(remote));
      if (url.pathname.endsWith("/SKILL.md")) return new Response(`---\nname: 远程运镜指导\nskillId: ${id}\ndescription: GitHub 远程技能 ${remote}\nversion: "1.${remote}.0"\n---\n\n# 远程运镜指导`);
      if (url.pathname.endsWith(reference)) {
        await download?.();
        return new Response(`远程参考 ${remote}`);
      }
      return new Response(Uint8Array.of(0, 128, 255));
    });
    const install = () => installGitHubSkill({ url: `${repo}/blob/production/${subdir}/SKILL.md`, tag: "drama", autoUpdate: true });
    const edit = async (content: string) => saveSkillFiles(id, { baseVersionId: (await getSkill(id)).skill.versionId,
      operations: [{ op: "write", path: reference, content }] });
    const current = async () => (await getSkillFile(id, reference)).file.content;
    const installed = await install();
    expect(installed.skill).toMatchObject({ skillId: id, sourceType: "github", sourceCommit: sha(1), sourceRef: "production", sourceSubdir: subdir,
      fileCount: 3, autoUpdate: false, markdownUrl: `${repo}/blob/${sha(1)}/${subdir}/SKILL.md` });
    expect((await getSkillFile(id, "assets/sample.bin")).file.content).toBe("AID/");
    await edit("用户本地参考");
    fetchSpy.mockClear();
    await syncSkill(id);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(await current()).toBe("用户本地参考");

    remote = 2;
    await expect(syncSkill(id)).rejects.toThrow(/本地技能有改动/);
    expect(await current()).toBe("用户本地参考");
    await edit("远程参考 1");
    download = () => Promise.reject(new Error("下载中断"));
    await expect(syncSkill(id)).rejects.toThrow("下载中断");
    expect((await getSkill(id)).skill.sourceCommit).toBe(sha(1));
    expect(await current()).toBe("远程参考 1");

    download = async () => { await edit("下载期间的本地修改"); };
    await expect(syncSkill(id)).rejects.toThrow(/同步期间已更改/);
    expect(await current()).toBe("下载期间的本地修改");
    await edit("远程参考 1");
    download = undefined;
    const synced = await syncSkill(id);
    expect(synced.skill).toMatchObject({ version: "1.2.0", description: "GitHub 远程技能 2", sourceCommit: sha(2), markdownUrl: `${repo}/blob/${sha(2)}/${subdir}/SKILL.md` });
    expect(await current()).toBe("远程参考 2");
    await expect(install()).rejects.toThrow(/同名技能/);
    expect(await current()).toBe("远程参考 2");
  });

  it("supports workbench override saves on builtin skills, version conflict detection, and restoring builtin defaults", async () => {
    const skillId = "aigc-text-to-singlefilm-v3";
    const notePath = "references/custom-note.md";
    const initial = await getSkill(skillId);
    expect(initial.skill.isBuiltin).toBe(true);
    expect(initial.skill.isOverridden).toBe(false);

    const filesList = await listSkillFiles(skillId);
    const entryFile = await getSkillFile(skillId, "SKILL.md");

    const baseContents = new Map<string, string>([["SKILL.md", entryFile.file.content]]);
    const buffers = new Map<string, string>([
      ["SKILL.md", `${entryFile.file.content}\n<!-- local override note -->`],
      [notePath, "# 本地补充说明\n自定义导演备注"],
    ]);
    const entries = [
      ...filesList.files.map((f) => ({ path: f.path, origin: f.path })),
      { path: notePath, origin: null },
    ];

    const ops = buildSaveOperations({
      basePaths: filesList.files.map((f) => f.path),
      entries,
      buffers,
      baseContents,
    });

    const saved = await saveSkillFiles(skillId, {
      baseVersionId: initial.skill.versionId,
      operations: ops,
    });
    expect(saved.changed).toBe(true);
    expect(saved.skill.isOverridden).toBe(true);
    expect(saved.files.some((f) => f.path === notePath)).toBe(true);

    await expect(
      saveSkillFiles(skillId, {
        baseVersionId: initial.skill.versionId,
        operations: [{ op: "write", path: "SKILL.md", content: "stale" }],
      }),
    ).rejects.toMatchObject({
      status: 409,
      reason: SKILL_VERSION_CONFLICT_REASON,
    } satisfies Partial<SkillApiError>);

    const concurrent = await Promise.allSettled(["first", "second"].map(content => saveSkillFiles(saved.skill.skillId, {
      baseVersionId: saved.skill.versionId,
      operations: [{ op: "write", path: notePath, content }],
    })));
    expect(concurrent.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(concurrent.find(result => result.status === "rejected")).toMatchObject({
      reason: { status: 409, reason: SKILL_VERSION_CONFLICT_REASON },
    });

    const restored = await restoreBuiltinSkill(skillId);
    expect(restored.skill.isOverridden).toBe(false);
    const restoredFiles = await listSkillFiles(skillId);
    expect(restoredFiles.files.some((f) => f.path === notePath)).toBe(false);
  });

  it("manages installed recommendations and favorites", async () => {
    await removeSkill("audio-gen");
    expect((await getSkill("audio-gen")).skill.isAdded).toBe(false);
    const recs = await listSkillRecommendations();
    expect(recs.industries.length).toBeGreaterThanOrEqual(3);
    const audioGroup = recs.industries.find((i) => i.industryId === "audio-motion")!;
    const installRes = await installSkillRecommendations(audioGroup.industryId, ["audio-gen"]);
    expect(installRes.installed).toContain("audio-gen");
    await likeSkill("audio-gen");
    expect((await getSkill("audio-gen")).skill.isLike).toBe(true);
    await unlikeSkill("audio-gen");
    expect((await getSkill("audio-gen")).skill.isLike).toBe(false);
    await addSkill("audio-gen");
  });
});
