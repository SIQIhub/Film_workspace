# OpenCode V2 技能包结构与零 Schema 契约

本契约定义 `src-tauri/resources/opencode/skills/<skill-id>/` 下所有生产级技能包的目录布局、Frontmatter 元数据规范、内容分层原则与工具信息隔离红线。任何新建、迁移或修订的技能包在交付前均须逐条满足本契约。

## 一、目录与文件命名规范

| 路径层级 | 规范等级 | 格式与内容要求 |
| --- | --- | --- |
| `<skill-id>/` | MUST | 技能包根目录，名称必须严格匹配正则 `^[a-z0-9]+(-[a-z0-9]+)*$`（全小写字母、数字与单连字符，不以连字符开头或结尾，不含点号或下划线） |
| `<skill-id>/SKILL.md` | MUST | 技能唯一根入口文件（文件名全大写 `SKILL.md`），包含合法 YAML frontmatter 与一级中文标题 |
| `<skill-id>/references/*.md` | CONDITIONAL | 按需加载的子规范、质检标准、风格矩阵或节奏表；文件名使用小写 kebab-case，**内部禁止写 YAML frontmatter**，且必须在 `SKILL.md` 正文中用相对 Markdown 链接指明读取条件 |

- **编码与换行硬标准**：包内所有文件必须采用 **UTF-8（无 BOM）** 编码与 **LF（`\n`）** 换行符，严禁出现任何 `\r\n`（CRLF）字节。

## 二、`SKILL.md` Frontmatter 强制契约

每个 `SKILL.md` 顶部必须以标准三横线包裹以下 YAML 元数据结构，不得遗漏必填字段或拼错键名：

```yaml
---
name: <中文显示名称，与正文 # 一级标题严格一致>
skillId: <与所在目录名完全一致的 lowercase-kebab-case 标识>
description: <一句话精准概括触发场景、核心产出与明确的不适用排除边界>
metadata:
  category: <drama | asset | image | video | audio | motion | clip | canvas | meta>
  faces: [<适用的工作面列表，取自: script, bible, storyboard, bridge, qa, clip>]
  version: "1.0.0"
---
```

### 字段取值细则

1. **`name`**：面向创作者展示的中文技能名称（除非用户明确要求纯英文命名；AIGC、MG、TTS 等行业通用缩写可保留），禁止偷懒直接填英文 `skillId`。正文首个一级标题 `# ...` 必须与 `name` 保持一致。
2. **`skillId`**：稳定机器标识，必须与父文件夹名逐字符相等。
3. **`description`（召回描述）**：供路由层在未加载全文前判断是否激活本技能。必须同时写清**何时使用（用户意图与核心能力）**与**何时不使用（与相邻技能的职责切分边界）**，不塞入具体执行步骤细节。
4. **`metadata.category`**：唯一归属大类——
   - `drama`：短剧/漫剧全链路编排、剧本分镜或世界观构建；
   - `asset`：角色、场景、道具影视资产提取、设定与组装；
   - `image`：单张位图生图编辑或多视角/剧情宫格图生成；
   - `video`：多模态视频镜头生成、首尾帧过渡与视频续接；
   - `audio`：TTS 朗读配音、拟音环境声与背景音乐/歌曲创作；
   - `motion`：确定性代码驱动 MG 动态图形与图表动画；
   - `clip`：多轨时间线剪辑、节奏卡点、重构图与口播粗剪花字包装；
   - `canvas`：画布全局质检、节点编排与连续性审查；
   - `meta`：技能创建、转换、沉淀与包契约审计。
5. **`metadata.faces`**：声明本技能适用的创作切面子集，仅从 `script`、`bible`、`storyboard`、`bridge`、`qa`、`clip` 六个标准枚举中按实际职责勾选，不虚报无关切面。

## 三、零工具 Schema 硬编码铁律（Zero Hardcoded Tool Schemas）

这是保障技能包跨版本演进不腐烂的核心架构防线：

1. **仅允许点名真实注册工具标识符**：
   - 允许在正文中以业务分工方式引用 Open Storyboard Canvas 真实工具名：`request_user_input`、`canvas_command`、`asset_read`、`asset_search`、`asset_view`、`canvas_prepare_plan`、`canvas_open_plan`、`generation_models`、`home_generation_submit`、`home_generation_status`、`stage_query`、`stage_create`、`stage_open`、`stage_command`、`stage_direct`、`stage_draft_scene`、`stage_capture`、`stage_record`、`kb_search`、`kb_read`、`kb_write`、`kb_organize`、`clip_get_project`、`clip_add_media`、`clip_add_clip`、`clip_trim_clip`、`clip_remove_clip`、`clip_split_clip`、`clip_duplicate_clip`、`clip_close_gap`、`clip_cut_silences`、`clip_insert_creation`、`clip_fill_creation`、`clip_import_from_canvas`、`clip_export_to_canvas`、`bible_list`、`bible_upsert`、`bible_delete`、`bible_suggest_bindings`、`prompting_vendor_card_get`、`qa_inspect`、`qa_get_report`、`qa_propose_fix`、`media_detect_faces`、`diagnostics`、`config_patch`。
2. **全包严禁写入以下任何内容**：
   - 严禁写入工具的 JSON Schema（如 `inputSchema`、`outputSchema`、参数字段类型表、枚举值定义表、返回值 JSON 结构定义）；
   - 严禁写入带具体工具参数键值的 JSON/YAML 工具调用块；
   - 严禁写入终端命令行工具的 `--flag` 参数说明表、stdin 管道编码教程或外部 Shell 打包脚本调用命令；
   - 严禁残留任何外部闭源宿主内部专有词（如异构 CLI 名称、内部扩写 Guideline ID、私有 XML 草稿标签或其它产品品牌欢迎语）。
3. **保留纯粹的业务与创作契约**：
   - 技能自身面向用户的输出格式契约（如提示词分段文本模板、分镜 7 列业务规范、桥接镜头交付 YAML 模板、质检三段式报告结构）属于**创作领域契约**而非工具 API Schema，应当清晰完整地保留在技能包中。

## 四、交付前语义与结构核验清单

每次创建或修改技能包后，逐项打钩确认：

- [ ] 目录名与 `skillId` 完全一致且符合 `^[a-z0-9]+(-[a-z0-9]+)*$`；
- [ ] `SKILL.md` 具备完整合法的 `name`、`skillId`、`description`、`metadata.category`、`metadata.faces`、`metadata.version`；
- [ ] `name` 为中文显示名且与 `# 一级标题` 完全匹配，`references/*.md` 无多余 frontmatter；
- [ ] `SKILL.md` 中所有 `references/...` 链接均指向包内真实存在的文件，且写清了按需读取时机；
- [ ] 正文使用 Open Storyboard Canvas 真实领域概念（`剧本节点`、`分镜脚本 7列表`、`独立画风节点`、`资产整理组`、`角色组(设定+纯白背景四视图+TTS音色)`、`无人空镜场景卡`、`独立道具卡`、`分镜画面组`、`原节点就地生成(inPlace)`、`多轨剪辑台`）；
- [ ] 全包零工具 JSON Schema、零 CLI flag 协议、零异构平台私有词残留；
- [ ] 全包所有文件字节级验证为 UTF-8 无 BOM + 纯 LF（`\n`）换行。
