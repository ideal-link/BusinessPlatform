# 运行、验证与升级

[返回首页](../README.md) · [演示与验收](demo.md) · [开发接入](architecture.md)

## 本机启动

使用 Node.js 24 和 pnpm 11.25.0。若本机没有 pnpm，可先执行 `npm install --global pnpm@11.25.0`。在仓库根目录执行以下命令。

```sh
pnpm install --frozen-lockfile
pnpm run demo
```

重新启动用 `pnpm start`，代码修改后用 `pnpm run demo`。服务只监听 127.0.0.1，默认端口为 3280。工作区使用根目录的 `pnpm-lock.yaml`，Turborepo 按依赖关系编译共享契约、API 和前端。功能测试始终实际运行。

[PostgreSQL 运行与迁移](postgres.md)提供联调库搭建、旧账导入和回退步骤。未设置 `DATABASE_URL` 时本机演示库是根目录下的 `var/demo.sqlite`。相对路径的 `DATA_DIR` 也从仓库根目录解析。每个数据目录只启动一个进程。首次使用空目录时生成 3 个部门、7 个岗位、5 类组织基础数组、4 套业务数组和 6 条虚构记录。想保留原数据再做一次演示，可在构建后指定另一目录。

```sh
DATA_DIR=./var/second PORT=3281 pnpm start
```

## 从独立仓库升级

1. 停止服务并备份数据目录。建议在新目录检出 BusinessPlatform，执行 `pnpm install --frozen-lockfile` 和 `pnpm run build`。旧版根目录的 `node_modules`、`build` 和 `dist` 无需复制。
2. 从 `3fd89b0` 或首版 Monorepo `f7e9e62` 先在 SQLite 模式升级到 SDK 0.8.0 时，自动创建三级配置修订表。原本地数组保留，不会自动转成继承数组。先用 `DATA_DIR` 指向数据副本，核对组织版本、变更事由、原始动作、平台事件和授权范围。再验证交接与重启，最后切换正式使用的目录。
3. 从 SDK 0.5 升级时自动建立平台事件日志和订阅进度表。原始动作与组织修订仍可回查，新增事件仅覆盖升级后的新提交。回退时恢复整份备份和原应用。

### 更早使用 SDK 0.4 的版本

先停服，备份完整数据目录，在副本上验证。首次运行时恢复旧版 `pending.json` 尚未完成的发布，或读取库内已提交的组织版本。成功后将旧配置文件改名加上 `.imported`，后续重启直接调用 SDK 恢复。第一次新发布时，SDK 把旧版未变对象标记为导入，旧事件保留当年的组织地址。升级不追补没有记录的历史操作人。旧版没有显式基础授权时仍限本人和当前组织路径，需由管理员按需扩展后再演示三人统计。回退时请还原整份备份与旧应用。

## 构建与验证

在工作区根目录执行。

| 命令 | 验证范围 |
| --- | --- |
| `pnpm run check` | 共享契约、前端和 API 的 TypeScript 检查 |
| `pnpm run build` | 构建全部应用和契约。只构建服务端用 `pnpm run build:server` |
| `pnpm run start:postgres` | 从 `DATABASE_URL` 连接 PostgreSQL，缺少配置就退出 |
| `pnpm run db:diff` / `pnpm run db:migrate` / `pnpm run db:status` | 预览、升级和核对[业务模块表](module-data.md)，生产环境先停服迁移再启动 |
| `pnpm run migrate:postgres ./var/demo.sqlite` | 离线迁移标准库到指定租户，逐行核验，见[操作步骤](postgres.md) |
| `pnpm run test:postgres` / `pnpm run test:ui:postgres` | 在 `PG_TEST_URL` 指定的临时验证环境运行数据库与接口测试、两条浏览器流程 |
| `pnpm test` | 构建并运行 [数据层](../packages/database/test)、[API](../apps/api/test) 和 [工作区边界测试](../test/workspace.test.mjs) |
| `pnpm run test:api` | 只测业务平台的服务端、HTTP 和架构边界 |
| `pnpm run test:database` | 只测 SDK、历史重算与底层数据规则 |
| `pnpm run test:p0` | 复核一笔款项、独立登记、跨版本查询和事件 |
| `pnpm run test:ui` | [浏览器测试](../test/browser.mjs)自动启动临时服务，检查[原有演示路径](demo.md)、[三级款项与请假](../test/payment.mjs)、移动端和刷新持久化。使用 Chrome 或设置 `CHROME_PATH` 指向 Chromium |
| `pnpm run test:upgrade ../old-bp` | [升级验证](../test/upgrade.mjs)使用临时数据检查旧记录、历史事件、换岗、撤权和重启 |

### 在旧版本上生成测试数据

把下例中的提交号替换为 `3fd89b0`、`90ca5a0`、`60174cb` 或 `62ad5e3`，每次指定一个全新的旧版本目录。仅旧版本使用 npm 安装。测试不会读取真实业务库。

```sh
git worktree add --detach ../old-bp 3fd89b0
(cd ../old-bp && npm ci --ignore-scripts && npm run --if-present build:server)
pnpm run test:upgrade ../old-bp
```

## 更新和单独使用 SDK

原 Database 仓库的 [c8ee5c1](https://github.com/ideal-link/Database/commit/c8ee5c1132a342eda9dcddeb52f0e4f08d34d247) 连同历史合并到了 [packages/database](../packages/database)。后续在这里维护唯一的 SDK 源码。API 通过 `workspace:*` 直接引用 `@ideal-link/database`，工作区内联调不再手动更新压缩包。修改公共 API 时同时更新 `sdk.d.mts`、契约和调用方。修改依赖后在根目录执行 `pnpm install` 并提交统一锁文件。

独立使用仍可在根目录执行 `pnpm --filter @ideal-link/database pack`，按 [SDK 安装说明](../packages/database/docs/sdk.md#在另一个项目安装) 验证。独立包保留版本、公开入口和类型声明。未发布至公共 npm。

## 适用范围

本版支持一个演示企业、单次业务登记、[配置事项](matters.md)、组织变更、单数组统计及按部门对照当前任职。上级部门可按实例暂停或恢复，细粒度的数元授权在岗位侧配置。另有[三级授权与款项](payment.md)演示，覆盖发起、核定、复核和实付登记，企业可增加最多三个数元。跨企业交换、真实支付和任意跨数组报表设计器尚未接入本界面。正式上线前需由服务端从真实登录会话解析企业、人员、管理员资格与当前岗位，移除演示身份选择和调试回显，并补齐生产存储、备份和并发控制。
