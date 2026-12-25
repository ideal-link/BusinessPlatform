# 公务云业务平台

在一个工作台里配置组织、岗位和数组，让员工按岗登记，让管理者从原始记录取数。平台使用 React 和 NestJS，通过 [Data SDK 0.6.0](packages/database/README.md) 读写数据。

## 本机启动

使用 Node.js 24 和 [pnpm 11.25.0](docs/operations.md#本机启动)。在仓库根目录执行以下命令，前端、API 和 SDK 会一起就绪。无需单独克隆 Database 或启动数据服务。

```sh
pnpm install --frozen-lockfile
pnpm run demo
```

打开 [http://127.0.0.1:3280](http://127.0.0.1:3280)。首次启动自动建立演示库，后续可直接执行 `pnpm start`。修改源码后重新执行 `pnpm run demo`。

> 演示环境允许直接切换管理员和岗位身份。仅限本机使用，请使用虚构数据。

## 试一次到货清点

全新演示库中已有两笔到货，共 20 件。

1. 在「岗位录入」选择 **林晓 · 材料员**，登记钢管 18 件，填写交接备注后提交。
2. 在「经营取数」选择 **王建明 · 项目经理**，查看「到货清点」。应有 3 笔、**38 件**。筛选清点数量大于 10，应剩 2 笔、30 件。
3. 点「追溯」核对当时的组织、经办人和数元版本。材料员可以写交接备注，项目经理可以读备注。

## 工作区

本仓库用 pnpm Workspace 管理依赖，Turborepo 按依赖顺序构建。企业前端位于 [apps/enterprise-web](apps/enterprise-web)，NestJS 服务端位于 [apps/api](apps/api)。前后端共用 [路由和数据契约](packages/contracts/src)，只有服务端加载 [Data SDK](packages/database)。原有数据目录仍是仓库根下的 `var/`。

运行 `pnpm test` 构建并验证整个工作区，运行 `pnpm run test:ui` 验证浏览器操作。

## 按需阅读

| 我想做什么 | 入口 |
| --- | --- |
| 新建数组、设置岗位授权、演示换人交接 | [图文演示与验收](docs/demo.md) |
| 开发模块、替换数据适配器、订阅事件 | [架构与接口](docs/architecture.md) |
| 在代码中直接调用 SDK | [到货示例](apps/api/examples/arrival.ts) · `pnpm run example:sdk` |
| 更换数据目录、升级旧版、运行测试 | [运行与升级](docs/operations.md) |
