# 业务平台架构与接口

先读[架构知识库](architecture/overview.md)了解设计依据、现状与边界。评审变更时对照[数据模型](architecture/data-model.md)和[审核规范](architecture/review.md)。

[返回首页](../README.md) · [图文演示](demo.md) · [运行与升级](operations.md) · [SDK 接入说明](../packages/database/docs/sdk.md)

当前采用 NestJS 模块化单体。浏览器和本机脚本共用同一套业务逻辑。模块间在进程内调用。联调时连接 PostgreSQL，快速演示仍可用 SQLite WASM。两条路径都使用 ObjectStack，详见[数据库选择与迁移](postgres.md)。

```mermaid
flowchart TD
  C["共效社"] --> X["共享数组数元编辑器"]
  W["公务侯"] --> X
  H["企业业务平台"] --> X
  X --> A
  H --> A["请求校验与身份解析"]
  S["进程内脚本"] --> A
  A --> P["模块接口"]
  P --> M["组织与三级授权"]
  P --> B["岗位登记与取数"]
  M --> D["数据适配器"]
  B --> D
  D --> SDK["ObjectStack Data SDK"]
  SDK --> PG["PostgreSQL · 租户 schema"]
  SDK --> SQ["SQLite · 租户文件"]
  PG --> T["同一事务"]
  SQ --> T
  T --> F["组织修订与岗位动作"]
  T --> J["平台事件日志"]
  J --> E["进程内订阅与确认"]
```

以交接材料员为例。管理端提交一条命令，原任职结束和继任者上岗一起提交。组织版本、修订记录和一条平台事件在同一事务中写入。下一次操作按新任职校验，即使事件订阅者暂时失败，原任职人也不能继续使用旧岗。旧记录保留当时的经办人。

## 工作区依赖

| 应用或包 | 职责 | 允许的工作区依赖 |
| --- | --- | --- |
| [platform-admin](../apps/platform-admin) | 共效社标准、扩展与产品授权 | array-designer 和 contracts |
| [product-admin](../apps/product-admin) | 公务侯继承与企业授权 | array-designer 和 contracts |
| [array-designer](../packages/array-designer) | 数元编辑与校验、目录布局、发布及授权表单控件 | contracts |
| [enterprise-web](../apps/enterprise-web) | 企业工作台和配置页面 | array-designer 和 contracts |
| [api](../apps/api) | NestJS 接口、权限、事件调度、静态资源托管 | contracts 和 database |
| [contracts](../packages/contracts) | 共享路由、视图类型、数组与授权模型 | 仅在类型检查时引用 SDK 声明 |
| [database](../packages/database) | 组织版本、数据写入、查询、事务与事件进度 | 无内部上游依赖，保留独立包名和发布入口 |

前后端通过包名导入共享契约，禁止相互引用源文件。SDK 以 `workspace:*` 直接链接，修改数据层后即可联合验证。API 编译到 `apps/api/build`，其他构建结果在各应用或包的 `dist` 目录。SDK 使用 ESM 源文件和类型声明，无需编译。服务启动时仍在一个进程中提供网页和 API。

## 模块接口

[PlatformService](../apps/api/src/platform.service.ts) 从[三个业务模块](../apps/api/src/modules)装配处理器，每个模块声明自己的校验规则、处理函数和读写类型。公共层固定资源作用域，在请求队列中解析身份，成功写入后才通知订阅者。各模块通过[公共接口](../apps/api/src/core/ports.ts)及[企业接口](../apps/api/src/modules/enterprise/ports.ts)使用 Nest 注入服务。[路由表](../packages/contracts/src/routes.ts)合并三端地址，并校验操作名及路径唯一。

| 模块 | 接口 | 操作 |
| --- | --- | --- |
| [三级配置](../apps/api/src/resources/resources.module.ts) | ResourcesPort | `platform`、`product`、`enterprise` 各有 `Catalog` 读目录和 `Change` 发布、授权或撤权 |
| [通用事项](../apps/api/src/modules/enterprise/matters/matters.module.ts) | MattersPort | `matterOperate` 办理、`matterDetail` 查询单据和历史，兼容 `paymentOperate`、`paymentDetail` |
| [消息中心](../apps/api/src/modules/enterprise/messages/messages.module.ts) | MessageOperations | `messageSend` 发送、`messageList` 本人收发、`messageRead` 确认已读 |
| [款项](../apps/api/src/modules/enterprise/payments/payments.module.ts) | PaymentsPort | `paymentOverview` 按款项口径汇总 |
| [工作台](../apps/api/src/modules/enterprise/workspace/workspace.module.ts) | WorkspacePort | `state` 按身份返回配置或授权目录 |
| [组织](../apps/api/src/modules/enterprise/organization/organization.module.ts) | OrganizationPort | `orgPreview`、`orgExecute`、`orgHistory` 管理部门、人岗和变更记录 |
| [数组](../apps/api/src/arrays/arrays.module.ts) | ArraysPort | `preview`、`publish`、`directory`、`history` 管理定义、授权、基础数组和数元版本 |
| [登记](../apps/api/src/modules/enterprise/records/records.module.ts) | RecordsPort | `record` 写入原始动作，`event` 回查当时的组织与数元 |
| [取数](../apps/api/src/modules/enterprise/query/query.module.ts) | QueryPort | `report` 编排明细、筛选、分组与联合统计 |
| [平台事件](../apps/api/src/events/events.module.ts) | EventsPort | `events` 供管理员查提交日志，`notify()` 仅供服务端唤醒订阅者 |

普通业务优先使用[数组配置](../apps/enterprise-web/src/catalog.tsx)与[岗位录入](../apps/enterprise-web/src/operations.tsx)。新增通用能力时先定义接口，在对应模块绑定实现，再补充 [本级 DTO 校验](../apps/api/src/modules/enterprise/inputs.ts)、路由、操作的身份要求以及新旧接口测试。运营事实写入要在 SDK 事务中登记事件，并在提交后唤醒订阅者。消息正文和已读状态留在[模块私有表](module-data.md)，不写入公共事件日志。消息模型 V3 声明三个只读数组。SDK 在写入时保存相应岗位和部门，在取数时按授权将分组聚合下推到原表。已读率按投递归属计算，首次阅读量按实际操作岗位计算。见[取数示例](message-reports.md)。

## 三级配置与办理

- [演示路径](payment.md)中，共效社、公务侯和企业分别使用 `platform-admin`、`product-admin`、`admin`。服务端将路由绑定到管理层级，核验演示身份后由适配器提供限定范围的 `ResourceData`。上两级的资源接口只返回配置和分配目标，不提供企业岗位客户端。
- 目录为 `POST /api/{platform|product|enterprise}/resources`，变更在路径后加 `/change`。上两级分别授权给 `gongwuhou` 和当前企业，企业通过 `publish` 分配岗位。授予、收回、发布命令按全局配置修订号检查并发。企业发布另验组织版本。见 [SDK 类型](../packages/database/sdk.d.mts)。
- 模块取数用 `reportAccess` 在相同目录逐级授权。共效社和公务侯设定权限上限和最少人数，企业为岗位分配统计或受限明细、本部门或全企业范围。上级变更会清除下级分配。个人收件箱按用户隔离，经营取数按岗位授权。
- [配置事项](matters.md)将数元、动作、前置状态、目标状态与比较规则组成模板。共效社发布后由公务侯和企业继承。办理和回查分别使用 `POST /api/matters/operate` 和 `POST /api/matters/detail`。表单按当前岗位的动作和单据状态生成。
- 款项采用 `POST /api/payments/operate`、`/api/payments/overview` 和 `/api/payments/detail`，始终按当前任职验证权限。经营取数对事项使用 `current`，对独立登记使用 `actions`。按单号查询显示发起地址和原版本的数元名称，按操作记录显示各次经办人。
- 保留原企业本地数组和岗位授权。继承数组使用保留的 `res_` 前缀，普通配置发布接口拒绝改写这些绑定及其定义。组织变更仍由组织命令处理。

## 数据适配器

[DataAdapter](../apps/api/src/data/ports.ts) 定义打开、关闭、管理员能力、岗位能力和事件源。[LocalDataAdapter](../apps/api/src/data/local.adapter.ts) 是服务端唯一加载 SDK 的实现，负责恢复数据、初始化示例和刷新组织快照。

- 管理员取得 `AdminData`，可以执行组织命令、预览和发布配置。数组配置发布不能改动人员和任职。
- 岗位取得 `PostData`，只能使用已绑定身份的查询和登记能力。SDK 在操作时复核任职、授权和版本。
- [模块数据仓库](module-data.md)通过 `FeatureDataModule.forFeature(import.meta.url)` 绑定所属目录。企业模块以岗位客户端和已注册模型获取读写能力。表结构由 Schema SDK 统一检查和升级，复用 ObjectStack 驱动的连接。
- [请求队列](../apps/api/src/data/data.module.ts)将身份解析、执行和快照刷新放在同一排队操作内。进程持有一个租户句柄，跨进程启动同租户 PostgreSQL 实例时数据库会话锁会拒绝第二个写入者。

替换存储时实现 `DataAdapter`，通过 `openPlatform(folder, { adapter })` 或 `startServer(folder, port, { adapter })` 注入。[测试中的替代实现](../apps/api/test/architecture.test.ts)可在空目录运行工作台。未来如需独立部署数据服务，可在适配器里转换请求与返回值。跨进程只传身份上下文和业务参数，数据库句柄、调用日志和客户端对象留在各自进程中。

## 请求上下文

[HTTP 入口](../apps/api/src/http/http.module.ts)保留 `POST /api` 和按操作命名的接口。[进程内入口](../apps/api/src/platform.ts)无需监听端口。两者都进入同一组模块。

PostgreSQL 模式使用[统一登录](accounts.md)，要求登录会话、受信任的 Host、同源 Origin 和请求头。以下 actor 示例仅用于 SQLite 本机演示。服务仍监听 `127.0.0.1`，浏览器通过同源地址访问页面和接口。

```sh
curl -i http://127.0.0.1:3280/api/query/report \
  -H 'Content-Type: application/json' \
  -d '{"actor":"wang/manager","input":{"arrayId":"arr_arrival","measure":"quantity","withPosts":true}}'

curl -i http://127.0.0.1:3280/api \
  -H 'Content-Type: application/json' \
  -d '{"actor":"wang/manager","op":"report","input":{"arrayId":"arr_arrival","measure":"quantity","withPosts":true}}'
```

两次调用应得到相同的明细和统计。成功响应含 `value` 和 `trace`，失败响应含 `error`。独立路径拒绝请求体指定 `op`。每次操作的[上下文](../apps/api/src/access/access.module.ts)单独创建并冻结，含租户、企业、人员和岗位，或管理员身份。SQLite 演示允许通过 `actor` 切换身份。PostgreSQL 模式拒绝客户端传入 `actor`，从登录会话和当前任职解析并核验权限。

| 编号 | 作用 |
| --- | --- |
| `X-Request-Id` | 服务端为每次 HTTP 尝试生成。响应主体中的调用轨迹以 `requestId` 标识本次尝试 |
| `X-Trace-Id` | 同一链路的 HTTP、SDK 调用轨迹和平台事件共享 `traceId`。外部传入的同名请求头不生效 |
| `input.requestId` | 登记、办理、资源与组织命令的幂等键。重试时保持编号与载荷不变，平台事件用 `commandId` 记录它 |
| 平台事件 `eventId` | 每条已提交事件的唯一编号，订阅方据此去重。回查业务原始动作应使用登记回执的 `eventId` |

## 进程内事件

管理员可在「SDK 调用 → 平台事件」或 `POST /api/events/history` 按 `traceId` 查找。可选 `limit` 为 1 至 100，下一页将 `next` 传给 `after`。岗位回查一笔业务使用 `/api/records/event`，仍受数元读权控制。

[SDK 事件说明](../packages/database/docs/sdk.md#请求上下文与平台事件)列出了组织、任职、配置、三级授权、独立登记与事项办理等事件。事件只带标识、版本与变更键等元数据。预览、读取、失败回滚和幂等重放不产生新事件。初次建库的六条示例登记也会出现在日志中。

在服务端启动时按名称注册订阅。下面的调试订阅打印交接编号，不会向外部发送消息。使用编译后的入口，在仓库根目录执行。

```sh
node --input-type=module <<'JS'
import { openPlatform } from './apps/api/build/src/platform.js'
const app = await openPlatform('./var/subscription-demo', {
  subscribers: {
    'handover.log.v1': event => {
      if (event.type === 'organization.appointment.changed') {
        console.log(event.eventId, event.context.traceId)
      }
      return 'applied'
    }
  }
})
try {
  await app.run({ actor: 'admin', op: 'orgExecute', input: {
    requestId: 'handover_1', expectedVersion: 1, reason: '材料交接',
    changes: [
      { op: 'leave', user: 'lin', post: 'buyer' },
      { op: 'appoint', user: 'chen', post: 'buyer' }
    ]
  }})
} finally {
  await app.close()
}
JS
```

默认启动只记录事件，按需注册订阅。订阅名决定持久化进度。启动时补读，写入提交后唤醒。各订阅独立按序处理，回调成功返回 `applied`，已处理返回 `duplicate`。异常后从 1 秒开始退避，最长 30 秒，重启后继续未确认的事件。关闭应用会等待正在处理的批次，未处理的事件保留到下次启动。

采用至少一次投递，订阅者应将事件编号去重和自己的业务更新一起提交。示例输出只用于调试，允许重复打印。现阶段限单进程，未引入消息中间件或分布式锁。
