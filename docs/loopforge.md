# 在 LoopForge 分项目开发

评审角色可使用[五项目审核指令](architecture/loopforge-review.md)。[审核规范](architecture/review.md)说明如何从可信目标提交加载规则和计算影响范围。规则注入、模块授权、CI 与人工批准分别核验。

[返回首页](../README.md) · [模块接口](architecture.md) · [统一账号](accounts.md) · [数据库与测试](postgres.md)

五个研发项目共用一个仓库和一个 NestJS 应用。每个项目都配置下表的 **13 个模块**。工作目录用于定位代码，模块路径决定可写范围，依赖关系决定回归范围。开发者可以在同一任务分支提交本项目的页面、接口、契约和测试。

**已有 12 个模块的项目**保留现有工作目录和分支前缀，新增受保护的 `identity` 模块，并把它加入 `platform`、`product`、`enterprise` 的依赖。公共能力项目负责维护，另外四个项目只读。本页是手工配置清单，合并文档不会自动更新 LoopForge。

LoopForge 项目权限只控制研发协作。三个站点共用账号中心，业务权限由服务端根据站点、登录账号、有效任职和数组授权判断。仓库写权限不授予业务数据访问权。

## 从旧配置迁移

1. 在「项目管理 → 代码仓库」中，使用同一 LoopForge 所有者为五个项目分别绑定 `https://github.com/ideal-link/BusinessPlatform.git` 和 `main`，勾选「Monorepo · 多目录协作」与「按模块分配权限」。
2. 删除旧的 `packages/contracts`、`apps/api/test` 等父目录授权，以及原 `apps/api/src/payments`、`organization`、`query`、`records`、`workspace` 等已移动的目录。使用下表已有的子目录，不授予整个 `apps/api`。旧项目已有维护范围时，先收回其他项目冲突的写权限，再按新范围配置。
3. 先在公共能力项目建立完整清单。新项目可复制同仓配置，再按表分配权限。已有项目逐一同步路径、依赖和检查，保留各自的负责人、权限和分支前缀。只读模块也要保留，供 LoopForge 计算回归范围。
4. 各项目独立保存后，重建受限云端 Docker 工作区。在「发布管理 → 模块审核」复核开放的 PR，如使用状态回写则重新启用并核对结果。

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
| `identity` | 读 | 读 | 读 | 维护 | 读 | 是 |
| `core` | 读 | 读 | 读 | 维护 | 读 | 是 |
| `sdk` | 读 | 读 | 读 | 读 | 维护 | 是 |
| `tests` | 协作 | 协作 | 协作 | 维护 | 协作 | 否 |
| `build` | 读 | 读 | 读 | 维护 | 读 | 是 |
| `lock` | 协作 | 协作 | 协作 | 维护 | 协作 | 否 |
| `docs` | 协作 | 协作 | 协作 | 维护 | 协作 | 否 |

| 模块 | 路径（每条单独一行） | 依赖模块 | 检查 |
| --- | --- | --- | --- |
| `platform` | `apps/platform-admin`、`apps/api/src/modules/platform`、`apps/api/test/platform`、`packages/contracts/src/platform` | editor, resources, contracts, identity | bp-check, bp-postgres, bp-ui |
| `product` | `apps/product-admin`、`apps/api/src/modules/product`、`apps/api/test/product`、`packages/contracts/src/product` | editor, resources, contracts, identity | bp-check, bp-postgres, bp-ui |
| `enterprise` | `apps/enterprise-web`、`apps/api/src/modules/enterprise`、`apps/api/test/enterprise`、`packages/contracts/src/enterprise` | editor, resources, contracts, core, identity | bp-check, bp-postgres, bp-ui |
| `editor` | `packages/array-designer` | contracts | bp-check |
| `resources` | `apps/api/src/resources` | core, contracts | bp-check, bp-postgres |
| `contracts` | `packages/contracts/src/shared` | sdk | bp-check |
| `identity` | `apps/api/src/auth`、`apps/api/account` | core, contracts | bp-check, bp-postgres, bp-ui |
| `core` | `apps/api/src/core`、`apps/api/src/access`、`apps/api/src/data`、`apps/api/src/events`、`apps/api/src/http`、`apps/api/src/arrays` | contracts, sdk | bp-check, bp-postgres |
| `sdk` | `packages/database` | — | bp-check, bp-postgres |
| `tests` | `test`、`apps/api/examples` | — | bp-check, bp-postgres, bp-ui |
| `build` | `package.json`、`pnpm-workspace.yaml`、`turbo.json`、`tsconfig.base.json` | — | bp-check, bp-postgres, bp-ui |
| `lock` | `pnpm-lock.yaml` | — | bp-check, bp-postgres, bp-ui |
| `docs` | `docs` | — | — |

公共入口、聚合导出、根目录下未列出的文件、`apps/api/test` 直属的跨平台测试、`.github` 工作流默认只读。需要修改这些文件时走仓库维护 PR。单独授权的根锁文件仅支持原地编辑。依赖关系用于回归计算，不会扩大可写范围。

## 账号相关改动怎么分配

| 改动 | 目前走哪个模块 | 审核与验证 |
| --- | --- | --- |
| [登录、会话和站点授权](../apps/api/src/auth)、[账号页面和建表脚本](../apps/api/account) | `identity` | 公共能力项目维护，由非作者负责人批准，三端均纳入回归 |
| [HTTP 装配](../apps/api/src/http/bootstrap.ts)、[请求身份与岗位解析](../apps/api/src/access/access.module.ts) | `core` | 同时改动 `identity` 和 `core` 时分别核对两个模块的批准 |
| [前端会话与请求封装](../packages/array-designer/src/account.ts) | `editor` | 当前随编辑器共享，代码改动建议邀请账号负责人复核。LoopForge 不会对这个文件单独应用 `identity` 保护 |
| [三站账号测试](../apps/api/test/accounts.test.ts)、[服务启动入口](../apps/api/src/server.ts) | 仓库维护 PR | 保持父目录只读，账号测试按下文单独运行 |

LoopForge 支持目录和指定的根配置文件。嵌套的单个源码文件不能独立授权，父子目录不能重复分配。后续若将会话客户端和账号测试迁到独立目录，先合入目录变更，再把新路径加入五个项目的 `identity` 模块。

## 按业务需求选项目

- **共效社**负责标准数组和数元规则，**公务侯**负责采用标准、配置产品版本和授权给企业。下发数组定义不授予企业运营明细的读取权限。
- **企业业务**负责组织人岗、数组采用、岗位办理和经营取数。开发新场景时优先验证已有数组、动作和查询能力。单次采集走独立登记，多次办理走[配置事项](matters.md)。共效社可直接导入配置，内置[模板](../apps/platform-admin/src/templates)由共效社项目维护。款项复用通用事项接口并保留专用金额校验和汇总。
- **公共能力**维护共用编辑器、身份、请求上下文及跨端契约。**数据平台**维护 SDK 中的版本、组织授权计算、事实写入、查询和事务。涉及授权变化时，同时验证上级收窄权限、岗位交接和旧数据回查。

### 企业业务可以独立升级模块表

[消息中心](module-data.md)在 `apps/api/src/modules/enterprise/messages/schemas` 声明混合模型。在相同目录追加迁移版本，并修改该功能的读写逻辑。接口契约、页面和 [API 升级测试](../apps/api/test/enterprise/messages.test.ts)都归 `enterprise`。无需新增 LoopForge 模块或授予 `core`、`sdk` 写权限。跨端浏览器回归脚本仍由 `tests` 维护。

需要经营取数时，仍在本模块的模型中声明映射。参照[消息中心 V3](message-reports.md)选择允许对外统计的数元并补充测试。经营模型新增、改名时检查全部列的用途。参照[库存领用](inventory-history.md)验证漏映射会被拦截，改值后能按原岗位和修改人回查。通用的组织信息采集、变更记录、查询和鉴权由 `sdk` 维护，三端共用的授权控件由公共能力项目维护。

业务开发先运行 `pnpm run db:check`，针对独立验证库运行 `pnpm run db:diff`，提交模型版本、业务代码和验证用例。生产迁移由发布人员按租户执行。需要新增字段类型或迁移能力时，在数据平台项目维护 SDK。发现规则和 NestJS 注入由公共能力项目维护。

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
| `bp-ui` | `pnpm run test:ui:postgres`，通过 Chrome 使用演示身份验证仓库盘点、三级款项、请假、消息收发和组合取数 |

### 单独验证账号与站点隔离

当前工作流没有设置 `BP_ACCOUNT_TEST_URL`，`bp-check` 中的账号用例会跳过。三项检查通过后，涉及登录、会话或角色的改动仍需单独验证。不要在 LoopForge 中填写尚未由 GitHub Actions 生成的检查名。

在已安装依赖的 Linux x64 仓库根目录执行以下命令，使用[临时 PostgreSQL 脚本](../.github/scripts/with-postgres.sh)自动创建和销毁一次性集群。不要连接业务库。

```bash
pnpm run build
bash .github/scripts/with-postgres.sh bash -eu <<'SH'
cd apps/api
node --input-type=module <<'JS'
import pg from 'pg'
import { readFile } from 'node:fs/promises'
const db = new pg.Client({ connectionString: process.env.PG_TEST_URL })
await db.connect()
try {
  await db.query('CREATE SCHEMA bp_auth')
  await db.query(await readFile('account/schema.sql', 'utf8'))
} finally {
  await db.end()
}
JS
BP_ACCOUNT_TEST_URL="$PG_TEST_URL" node --test build/test/accounts.test.js
SH
```

检查输出中“三域单点登录、站点隔离、初始改密、本人岗位、撤权与退出”已通过且跳过数为 0。

### 本地构建与预览

本地使用 Node.js 24、pnpm 11.25.0，在可写的干净构建副本执行 `pnpm install --frozen-lockfile`。受限工作区的仓库根目录只读，直接安装依赖可能失败。独立构建副本不要整体回写到源码。预览时在仓库根执行 `pnpm run build` 构建三个前端及服务端，再按[启动说明](postgres.md)连接独立测试库。只构建 `apps/api` 不会生成三个前端。此工作流不发布应用、不修改 GitHub 分支保护或 LoopForge 权限。
