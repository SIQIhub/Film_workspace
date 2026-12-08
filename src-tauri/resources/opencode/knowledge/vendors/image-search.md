---
vendor: image-search
modality: image.search
status: active
---

# image-search — 参考图检索查询手册

检索后端偏好具象审美、风格与光影短语而非单字关键词。2–6 词的英文描述短语优于碎片词堆砌（如 `"modern minimalist living room"`, `"watercolor portrait painting"`, `"Makoto Shinkai anime scenery"`）。

## 写查询前先将模糊意图展开为具象实体

- 模糊风格词（`风格化的动漫` / `Y2K` / `赛博朋克` / `甜酷` / `多巴胺` / `治愈系` / `氛围感`）→ 展开为 3–5 个具体子流派、代表作品或创作者，如 `赛博朋克` → `["Blade Runner 2049 city", "Akira Tokyo neon", "cyberpunk neon alley"]`。
- 真人 / 品牌型号 / 地标 / IP 作品 → 标准英文或罗马音名称 + 视角或场景锚点，如 `Tesla Model Y` → `["Tesla Model Y interior", "Tesla Model Y dashboard"]`。
- 具象主体保留用户要求的关键属性（如红色法拉利保留 `red Ferrari`），搭配易出可用参考的视角或场景；宽泛主题（动漫 / 风景 / 美食 / 生活感）结合上下文收敛到一致子类，分歧实质影响方向时先向用户确认。

## 格式与数量规则

- 仅用英文：每条查询 2–6 个词，不用完整长句。技法与光影必须使用标准影视美术英文术语（`chiaroscuro`, `cel-shaded`, `Rembrandt lighting`, `tilt shift`, `bokeh`），禁止机翻生造词。
- 复合约束（COMPOUND CONSTRAINT）：同时成立的多特征（如“白发长发男性二次元”）必须在每条查询中完整保留，仅沿单一未指定维度（视角或场景或子风格，不混变）展开，如 `"white-haired long-haired male anime portrait"` 与 `"white-haired long-haired male anime swordsman"`。
- 数量控制：用户指定总数 N 时设 `maxTotalImages = N`；`maxImagesPerQuery` 仅为单条上限而非总需求数。宽泛探索时分散视角，强身份或复合约束时集中深挖。
- 禁用噪音词（NOISE WORDS）：严禁出现 `4k` / `hd` / `no watermark` / `professional photography` / `stock photo` / `stylized` / `aesthetic` / `cinematic` / `mood` / `reference` / `reference sheet` 及中文“风格化/高级感/大片感/氛围感/治愈系/质感/参考/表情包”。

## 场景策略

- 指名作品 / IP（如“类似边缘行者的风格”）：按优先级检索：(1) 标准英文作品名（`"Cyberpunk Edgerunners key visual"`）；(2) 结果不足时查同主创/同工作室相近代表作（Studio Trigger → `"Promare key visual"`, `"Kill la Kill animation"`）；(3) 无代表作可查时才退回具象线色描述符（`"thick lineart neon anime style"`）。绝不裸搜工作室或导演人名。
- 时尚 / 美妆 / 消费品：附加品质锚点 `runway` / `Vogue` / `Elle` / `haute couture` 或标杆品牌名（机能风 → `ACRONYM` / `Nike ACG`）。
- 通用质量源锚点：按品类自然附加高水准出处，如风景 → `desktop wallpaper`，室内 → `architectural digest`，美食 → `food magazine editorial`，人像 → `magazine cover`。
- 多样对比（如“不同朝代纹样”）：逐项枚举具象条目（Tang / Song / Ming / Qing），每项独立一条查询。

## 发送前自检（任一为否即修正）

- 每条查询能否在脑中指向唯一明确的画面类别？（`anime character art` 横跨 Q 版贴纸到机甲设定，不合格。）
- 每条查询是否包含具体人物、品牌、作品、技法或具名流派，而非空泛大类？
- 是否有任何模糊风格词未经展开原样漏入查询？
- 用户同时指定多项特征时，是否每条查询都完整保留了全部必选特征？
