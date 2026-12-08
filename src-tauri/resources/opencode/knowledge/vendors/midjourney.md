---
vendor: midjourney
modality: image
status: active
provider: midjourney
backend: midjourney
---

# midjourney -- image 后端卡片

## 调用约定

- 短而聚焦的描述更稳定，主体、媒介和关键氛围组成 10–40 word 的 prompt 即可。
- subject 写最前（V7 attention bias 偏向句首前置 token）。
- 唯一支持英文，禁止使用中文（in-prompt 和 in-image 均不可用中文）。
- 一次只定一种媒介（medium），禁止 `oil painting + photorealistic` 等跨媒介混搭，否则画面浑浊（muddled）。
- 美学控制按目标取舍：较克制的风格化保持主体写实，更强的风格化用于装饰性和绘画感；探索程度随用户需要的候选差异调整。
- 画幅描述与本次输出设置保持一致，主体构图布局服务作品用途。
- 排除要求只表达用户明确不要的内容；具体参数形式按当前模型能力契约设置。

## 已知问题与规避

- 画内多词英文文本（in-image text）失败可重现，正文与标题留给后期或剪辑叠加（post-overlay）。
- 同一账号的 personalization profile 会影响出图倾向，跨环境复现存在波动。
- 200+ word 长 mega-prompt 官方明确不推荐，会导致焦点发散。
