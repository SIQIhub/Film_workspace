# 角色库来源与适配

来源只读：`E:/Cursor/SIQI Design`。角色资料卡继续使用宿主文本节点的 character 变体；图片引用继续为普通图片节点。

| 源文件 | 宿主落点 |
| --- | --- |
| `web/src/components/canvas/canvas-character-library-modal.tsx` | `siqi/canvas-character-library-modal.tsx`：个人目录、分页、搜索和创建组件 |
| `web/src/components/canvas/canvas-character-reference-modal.tsx` | `siqi/canvas-character-reference-modal.tsx`：个人角色资料、形象、声音内部组件 |
| 同目录 `character-outfit-bar.tsx`、`character-outfits.ts`、`character-media-library.tsx` | `siqi/` 同名文件：造型和媒体选择交互 |
| `web/src/services/api/projects.ts` 与 `backend/internal/app/project_character.go` | `siqi/hostBridge.tsx`、`application/characterLibrary.ts`：个人角色操作改接本地角色/媒体服务 |

12 字段、造型、视图、样本和 provider 音色引用映射现有宿主持久化；请求、版本、删除和归档执行见 `application/characterReferences.ts`、`characterGraphReferences.ts`、`portability.ts`。样本不是克隆音色，也不会自动填成 provider voiceId。

官方和共享分支有独立边界：源官方素材读取需要登录、官方素材库插件权限及已发布素材；共享详情仅消费共享画布快照并只读展示。宿主本地个人目录未冒充这些远端目录；没有迁入源登录和 Go 账号数据库。

执行及验证记录：`docs/plans/siqi-character-migration-progress.md`。
