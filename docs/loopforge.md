# 在 LoopForge 分项目开发

[返回首页](../README.md) · [模块接口](architecture.md) · [数据库与测试](postgres.md)

五个研发项目共用一个仓库和一个 NestJS 应用。开发者在所属项目的同一任务分支提交页面、接口、契约和测试。项目工作目录是定位入口，模块目录决定写入范围。三个前端仍由同一 API 提供页面和接口。

## 从旧配置迁移

1. 先将目录调整合入默认分支。使用同一 LoopForge 所有者分别绑定 `https://github.com/ideal-link/BusinessPlatform.git` 和 `main`，勾选「Monorepo · 多目录协作」与「按模块分配权限」。本页是手工配置清单。
2. 删除旧的 `packages/contracts`、`apps/api/test` 等父目录授权，以及原 `apps/api/src/payments`、`organization`、`query`、`records`、`workspace` 等已移动的目录。使用下表已有的子目录，不授予整个 `apps/api`。旧项目已有维护范围时，先收回其他项目冲突的写权限，再按新范围配置。
3. 公共能力项目先建立完整清单，其他项目复制同仓配置后按表设置权限。只读模块也需保留，以计算回归范围。各项目保存后独立生效。每次更改后重建受限云端 Docker 工作区，复核开放的 PR 和状态回写。

| 项目 | 工作目录 | 分支前缀 |
| --- | --- | --- |
| 共效社 | `apps/platform-admin` | `bp-platform` |
| 公务侯 | `apps/product-admin` | `bp-product` |
| 企业业务 | `apps/enterprise-web` | `bp-enterprise` |
| 公共能力 | `packages/array-designer` | `bp-shared` |
| 数据平台 | `packages/database` | `bp-data` |

## 模块与负责人

“读”表示只读。协作和维护均填写真实的 GitHub 负责人账号，维护方与协作方使用一致的路径、负责人和检查。建议每个共享模块指定两位负责人，避免作者本人是唯一审核人。协作、受保护维护均需要本次提交获得非作者负责人的批准。普通维护不会自动触发这一要求。

| 模块 | 共效社 | 公务侯 | 企业业务 | 公共能力 | 数据平台 | 保护 |
| --- | --- | --- | --- | --- | --- | --- |
| `platform` | 开发 | 读 | 读 | 读 | 读 | 否 |
| `product` | 读 | 开发 | 读 | 读 | 读 | 否 |
| `enterprise` | 读 | 读 | 开发 | 读 | 读 | 否 |
| `editor` | 协作 | 协作 | 协作 | 维护 | 读 | 否 |
| `resources` | 协作 | 协作 | 协作 | 维护 | 读 | 否 |
| `contracts` | 协作 | 协作 | 协作 | 维护 | 协作 | 否 |
| `core` | 读 | 读 | 读 | 维护 | 读 | 是 |
| `sdk` | 读 | 读 | 读 | 读 | 维护 | 是 |
| `tests` | 协作 | 协作 | 协作 | 维护 | 协作 | 否 |
| `build` | 读 | 读 | 读 | 维护 | 读 | 是 |
| `lock` | 协作 | 协作 | 协作 | 维护 | 协作 | 否 |
| `docs` | 协作 | 协作 | 协作 | 维护 | 协作 | 否 |

| 模块 | 路径（每条单独一行） | 依赖模块 | 检查 |
| --- | --- | --- | --- |
| `platform` | `apps/platform-admin`、`apps/api/src/modules/platform`、`apps/api/test/platform`、`packages/contracts/src/platform` | editor, resources, contracts | bp-check, bp-postgres, bp-ui |
| `product` | `apps/product-admin`、`apps/api/src/modules/product`、`apps/api/test/product`、`packages/contracts/src/product` | editor, resources, contracts | bp-check, bp-postgres, bp-ui |
| `enterprise` | `apps/enterprise-web`、`apps/api/src/modules/enterprise`、`apps/api/test/enterprise`、`packages/contracts/src/enterprise` | editor, resources, contracts, core | bp-check, bp-postgres, bp-ui |
| `editor` | `packages/array-designer` | contracts | bp-check |
| `resources` | `apps/api/src/resources` | core, contracts | bp-check, bp-postgres |
| `contracts` | `packages/contracts/src/shared` | sdk | bp-check |
| `core` | `apps/api/src/core`、`apps/api/src/access`、`apps/api/src/data`、`apps/api/src/events`、`apps/api/src/http`、`apps/api/src/arrays` | contracts, sdk | bp-check, bp-postgres |
| `sdk` | `packages/database` | — | bp-check, bp-postgres |
| `tests` | `test`、`apps/api/examples` | — | bp-check, bp-postgres, bp-ui |
| `build` | `package.json`、`pnpm-workspace.yaml`、`turbo.json`、`tsconfig.base.json` | — | bp-check, bp-postgres, bp-ui |
| `lock` | `pnpm-lock.yaml` | — | bp-check, bp-postgres, bp-ui |
| `docs` | `docs` | — | — |

公共入口、聚合导出、根目录下未列出的文件、`apps/api/test` 直属的跨平台测试、`.github` 工作流默认只读。需要修改这些文件时走仓库维护 PR。单独授权的根锁文件仅支持原地编辑。依赖关系用于回归计算，不会扩大可写范围。

## 示例与验收

新增公务侯查询只需以下四个目录。

1. [产品契约](../packages/contracts/src/product/index.ts) 增加唯一操作名、`/api/product/` 下的静态路径和需要的类型。
2. [产品模块](../apps/api/src/modules/product/product.module.ts) 通过本级 `inputs.ts` 声明 Zod 校验，在 `actions` 增加 `resource` 处理器。读取通过 `ResourcesPort.catalog`，写操作显式声明 `'write'`。服务器在队列内核验产品管理员并绑定产品范围。前端传入的参数不能切换到其他层级。
3. [公务侯页面](../apps/product-admin/src/main.tsx) 引用 `@ideal-link/contracts/product`。仅本平台的交互留在应用内。共用数元输入、版本展示和授权控件在 [array-designer](../packages/array-designer/src) 维护。
4. [产品测试](../apps/api/test/product) 增加 `*.test.ts`，覆盖本级成功、参数错误和其他身份被拒。运行 `pnpm run test:api`。原有 `@ideal-link/contracts/model` 和 `@ideal-link/contracts/routes` 继续支持旧调用方。新增操作会同时进入静态 POST 路由与兼容入口 `POST /api`。

预期只有 `product` 命中开发权限。若还要改通用编辑器，须审核 `editor`，三个业务项目均进入受影响范围。若要改 Data SDK，在数据平台项目处理并单独复核。组织、取数和办理逻辑在[企业模块](../apps/api/src/modules/enterprise)，核心权限与数据库事务沿用既有实现。

## 持续集成与部署

[回归工作流](../.github/workflows/regression.yml) 在每次分支推送后并行生成三个固定名称的检查。初期全部运行，避免因路径过滤跳过必需检查。LoopForge 在任务提交 SHA 上读取结果。验证 GitHub Actions 能运行、检查名唯一后，再在发布管理中填入对应检查名并启用 Webhook 与状态回写。混用外部 PR 时，先明确这些 PR 如何取得所需状态，再设置主分支保护。

| 检查 | 执行内容 |
| --- | --- |
| `bp-check` | `pnpm run check` 和 `pnpm test`，包含跨模块边界、接口兼容性、SDK 和工作区测试 |
| `bp-postgres` | `pnpm run test:postgres`，在临时 PostgreSQL 17 校验迁移、事务、隔离和 HTTP 入口 |
| `bp-ui` | `pnpm run test:ui:postgres`，通过 Chrome 验证原有业务及三级款项路径 |

本地使用 Node.js 24、pnpm 11.25.0，在可写的干净构建副本执行 `pnpm install --frozen-lockfile`。受限工作区的仓库根目录只读，直接安装依赖可能失败。独立构建副本不要整体回写到源码。预览时在仓库根执行 `pnpm run build` 构建三个前端及服务端，再按[启动说明](postgres.md)连接独立测试库。只构建 `apps/api` 不会生成三个前端。此工作流不发布应用、不修改 GitHub 分支保护或 LoopForge 权限。
