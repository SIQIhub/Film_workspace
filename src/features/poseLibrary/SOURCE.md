# 姿势库来源与适配

来源只读：`E:/Cursor/SIQI Design`。本模块保持宿主设置、画布、媒体存储和当前主题。

| 源文件 | 宿主落点 |
| --- | --- |
| `web/src/components/canvas/canvas-pose-library-modal.tsx` / `.css` | `ui/canvas-pose-library-modal.tsx` / `.css`：原选择器内部组件、分组、预览、筛选和多选 |
| `web/src/pages/admin/pose-library/pose-library-page.tsx` | `ui/pose-library-page.tsx`：原管理、导入、新建和编辑组件 |
| `backend/internal/poselibrary/{catalog,admin,importer,sync,files,service}.go` | `domain/importer.ts`、`application/{poseLibrary,media,portability}.ts`：目录、稳定导入、同步、校验、复制与持久化语义 |
| `web/src/services/api/pose-library.ts` | `domain/types.ts`、`application/api.ts`：本地服务接口和状态 |

第二轮核查修复了同步 worker 提前退出及排队提交遗漏取消的实际差异；对应源 `sync.go` 的等待所有 worker 行为。下载执行保留大小、类型、像素、路径和取消校验，无账号/代理服务迁移。

源仓库没有随附图库图片或 `pose-zh.json`；`docs/content/docs/canvas/pose-library.mdx` 明确需要外部数据。未下载第三方图库。真实外部同步与内建浏览器完整验收不能由隔离测试代替。

执行及验证记录：`docs/plans/siqi-pose-migration-progress.md`。
