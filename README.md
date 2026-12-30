# 公务云业务平台

共效社定义标准数组，公务侯按产品配置并授权，企业把数组分配到岗位。员工按岗办理，管理者从原始记录取数。平台使用 React 和 NestJS，通过 [Data SDK 0.8.0](packages/database/README.md) 读写数据。

## 选择数据库

团队联调推荐 PostgreSQL。设置 `DATABASE_URL` 后执行 `pnpm run build`，首次部署先[初始化统一账号](docs/accounts.md)，按[模块升级流程](docs/module-data.md)执行 `pnpm run db:migrate`，再执行 `pnpm run start:postgres`。现有 SQLite 用户先看[PostgreSQL 启动与迁移](docs/postgres.md)，完成一次停机导入。数据库切换不改变三个管理入口或岗位 SDK 的使用方式。

## 本机启动

使用 Node.js 24 和 [pnpm 11.25.0](docs/operations.md#本机启动)。在仓库根目录执行以下命令，前端、API 和 SDK 会一起就绪。未设置 `DATABASE_URL` 时使用 SQLite WASM，无需单独克隆 Database 或启动数据库。

```sh
pnpm install --frozen-lockfile
pnpm run demo
```

打开 [http://127.0.0.1:3280](http://127.0.0.1:3280)。首次启动自动建立演示库，后续可直接执行 `pnpm start`。修改源码后重新执行 `pnpm run demo`。

> 演示环境允许直接切换管理员和岗位身份。仅限本机使用，请使用虚构数据。

## 演示一笔款项

| 入口 | 操作 |
| --- | --- |
| [共效社后台](http://127.0.0.1:3280/platform/) | 选「款项」并发布标准，授权给公务侯 |
| [公务侯后台](http://127.0.0.1:3280/product/) | 继承标准，发布平台版本，授权给企业 |
| [企业业务平台](http://127.0.0.1:3280/) | 在「继承数组」发布到岗位，再进入「款项办理」 |

按[三级配置与款项验收](docs/payment.md)添加三个必填数元。材料员申请 10,000 元，项目经理核定 9,600 元，财务复核，出纳登记实付。总经理可查 **1 笔款项、4 次办理、实付 9,600 元**。全程使用虚构数据，不发起转账。

## 用配置验证请假

在共效社点「新建请假事项」，逐级授权后到企业「继承数组」分配办理岗位。进入「事项办理」申请 3 天，批准 2 天，再销假。总经理从经营取数看到 **1 单、3 次动作、批准 2 天**。请假只提供[一份配置](apps/platform-admin/src/templates/leave.json)，使用共用的事项办理页面、接口和表。参见[请假操作及其他事项配置](docs/matters.md)。

## 用消息中心验证模块独立建表

进入「消息中心」，以王建明的身份给林晓发一条紧急消息。切到林晓打开消息，再回到王建明的「已发送」查看已读时间。消息中心通过[模块自己的表定义](apps/api/src/modules/enterprise/messages/schemas/message.schema.ts)建表，V2 把标题字段改名并给旧消息补上普通优先级。见[建表与迁移指南](docs/module-data.md)。

V3 把同一张消息表映射为发送、接收和首次阅读三个只读数组。共效社、公务侯和企业逐级授权后，在「经营取数」中选择「消息收发与阅读 · 发送量」，勾选另外两个数组，按部门或岗位核对收发量和已读率。见[消息取数演示与验收](docs/message-reports.md)。

## 用库存领用验证字段和修改记录

在仓库根目录运行 `node packages/database/examples/inventory.mjs`。示例先拦截遗漏金额的模型，再让材料员登记 9 件、项目经理改成 14 件。两次经办人分开保存，按登记值查到 9 件，按现值查到 14 件。示例使用临时库，见[库存领用验收与 SDK 用法](docs/inventory-history.md)。

## 试一次到货清点

全新演示库中已有两笔到货，共 20 件。

1. 在「岗位录入」选择 **林晓 · 材料员**，登记钢管 18 件，填写交接备注后提交。
2. 在「经营取数」选择 **王建明 · 项目经理**，查看「到货清点」。应有 3 笔、**38 件**。筛选清点数量大于 10，应剩 2 笔、30 件。
3. 点「追溯」核对当时的组织、经办人和数元版本。材料员可以写交接备注，项目经理可以读备注。

## 工作区

本仓库用 pnpm Workspace 管理依赖，Turborepo 按依赖顺序构建。[共效社](apps/platform-admin)、[公务侯](apps/product-admin)与[企业](apps/enterprise-web)共用[数组数元编辑器](packages/array-designer)和 [NestJS 服务端](apps/api)。前后端共用 [路由和数据契约](packages/contracts/src)，只有服务端加载 [Data SDK](packages/database)。原有数据目录仍是仓库根下的 `var/`。

运行 `pnpm test` 构建并验证整个工作区，运行 `pnpm run test:ui` 验证浏览器操作。

## 按需阅读

| 我想做什么 | 入口 |
| --- | --- |
| 理解产品原则、数据模型和长期技术选择 | [架构知识库](docs/architecture/overview.md) · [决策记录](docs/architecture/decisions/README.md) |
| 开发或审核 PR、设置 LoopForge 审核 Agent | [开发入口](AGENTS.md) · [审核规范](docs/architecture/review.md) · [角色指令](docs/architecture/loopforge-review.md) |
| 新建数组、设置岗位授权、演示换人交接 | [图文演示与验收](docs/demo.md) |
| 在 LoopForge 分项目开发、设置模块权限和回归检查 | [分项目开发指南](docs/loopforge.md) |
| 开发模块、替换数据适配器、订阅事件 | [架构与接口](docs/architecture.md) |
| 在代码中直接调用 SDK | [到货示例](apps/api/examples/arrival.ts) · `pnpm run example:sdk` |
| 连接 PostgreSQL、迁移已有 SQLite 数据 | [迁移与验收](docs/postgres.md) |
| 更换数据目录、升级旧版、运行测试 | [运行与升级](docs/operations.md) |
