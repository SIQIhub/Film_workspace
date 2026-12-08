---
vendor: veo
modality: video
status: active
provider: google
backend: veo3
---

# veo -- video 后端卡片

## 调用约定

- 推荐五段式组织：`[Cinematography] + [Subject] + [Action] + [Context] + [Style & Ambiance]`。
- 具象视觉细节决定控制力：`a woman in her twenties with wavy brown hair and light freckles` 显著优于泛泛的 `a brown-haired woman`。
- 需要对白、SFX、环境音或配乐时，同步写清画面声源动作、说话人身份与声音质感意图；参考音频接入方式以当前模型能力契约为准。
- 排除项改用**正向缺席描述**（如 `a desolate landscape with no buildings or roads`），避免无结构地堆砌负面排除词列表。

## 已知问题与规避

- 抽象画风名称需先拆解为可观察的媒介、材质、光线与色彩描述；若所选模式仅接受图像锚点，先用符合目标画风的首帧/关键帧承载视觉风格。
- 所有生成视频均内置 Google SynthID 隐形数字水印，属于平台强制机制不可关闭。
- 单条长 Prompt 硬塞多镜头复杂切镜容易丢失镜头边界，多机位重切分镜优先按独立镜头拆分生成后送入剪辑时间线组装。
