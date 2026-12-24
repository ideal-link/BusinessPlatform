# 业务平台架构与接口

[返回首页](../README.md) · [图文演示](demo.md) · [运行与升级](operations.md) · [SDK 接入说明](https://github.com/ideal-link/Database/blob/c8ee5c1132a342eda9dcddeb52f0e4f08d34d247/docs/sdk.md)

当前采用 NestJS 模块化单体。浏览器和本机脚本共用同一套业务逻辑。正常请求在进程内调用，数据库、消息代理和其他服务都无需单独启动。

```mermaid
flowchart TD
  H["React / HTTP"] --> A["请求校验与身份解析"]
  S["进程内脚本"] --> A
  A --> P["模块接口"]
  P --> M["组织与配置"]
  P --> B["岗位登记与取数"]
  M --> D["数据适配器"]
  B --> D
  D --> SDK["ObjectStack Data SDK"]
  SDK --> T["同一事务"]
  T --> F["组织修订与岗位动作"]
  T --> J["平台事件日志"]
  J --> E["进程内订阅与确认"]
```

以交接材料员为例。管理端提交一条命令，原任职结束和继任者上岗一起提交。组织版本、修订记录和一条平台事件在同一事务中写入。下一次操作按新任职校验，即使事件订阅者暂时失败，原任职人也不能继续使用旧岗。旧记录保留当时的经办人。

## 模块接口

[PlatformService](../src/platform.service.ts) 通过[接口定义](../src/ports.ts)注入功能模块。各模块仅导出自己的接口，实际实现由 Nest 绑定。[路由表](../src/routes.ts)列出所有 POST 路径。

| 模块 | 接口 | 操作 |
| --- | --- | --- |
| [工作台](../src/workspace/workspace.module.ts) | WorkspacePort | `state` 按身份返回配置或授权目录 |
| [组织](../src/organization/organization.module.ts) | OrganizationPort | `orgPreview`、`orgExecute`、`orgHistory` 管理部门、人岗和变更记录 |
| [数组](../src/arrays/arrays.module.ts) | ArraysPort | `preview`、`publish`、`directory`、`history` 管理定义、授权、基础数组和数元版本 |
| [登记](../src/records/records.module.ts) | RecordsPort | `record` 写入原始动作，`event` 回查当时的组织与数元 |
| [取数](../src/query/query.module.ts) | QueryPort | `report` 编排明细、筛选、分组与联合统计 |
| [平台事件](../src/events/events.module.ts) | EventsPort | `events` 供管理员查提交日志，`notify()` 仅供服务端唤醒订阅者 |

普通业务优先使用[数组配置](../web/catalog.tsx)与[岗位录入](../web/operations.tsx)。新增通用能力时先定义接口，在对应模块绑定实现，再补充 [DTO 校验](../src/inputs.ts)、路由、操作的身份要求以及新旧接口测试。新增写入要在 SDK 事务中登记事件，并在提交后唤醒订阅者。

## 数据适配器

[DataAdapter](../src/data/ports.ts) 定义打开、关闭、管理员能力、岗位能力和事件源。[LocalDataAdapter](../src/data/local.adapter.ts) 是服务端唯一加载 SDK 的实现，负责恢复数据、初始化示例和刷新组织快照。

- 管理员取得 `AdminData`，可以执行组织命令、预览和发布配置。数组配置发布不能改动人员和任职。
- 岗位取得 `PostData`，只能使用已绑定身份的查询和登记能力。SDK 在操作时复核任职、授权和版本。
- [请求队列](../src/data/data.module.ts)将身份解析、执行和快照刷新放在同一排队操作内。整个进程只有一个本地数据库句柄。

替换存储时实现 `DataAdapter`，通过 `openPlatform(folder, { adapter })` 或 `startServer(folder, port, { adapter })` 注入。[测试中的替代实现](../test/architecture.test.ts)可在空目录运行工作台。未来如需独立部署数据服务，可在适配器里转换请求与返回值。跨进程只传身份上下文和业务参数，数据库句柄、调用日志和客户端对象留在各自进程中。

## 请求上下文

[HTTP 入口](../src/http/http.module.ts)保留 `POST /api` 和 12 个按操作命名的接口。[进程内入口](../src/platform.ts)无需监听端口。两者都进入同一组模块。

```sh
curl -i http://127.0.0.1:3280/api/query/report \
  -H 'Content-Type: application/json' -H 'X-Demo: local' \
  -d '{"actor":"wang/manager","input":{"arrayId":"arr_arrival","measure":"quantity","withPosts":true}}'

curl -i http://127.0.0.1:3280/api \
  -H 'Content-Type: application/json' -H 'X-Demo: local' \
  -d '{"actor":"wang/manager","op":"report","input":{"arrayId":"arr_arrival","measure":"quantity","withPosts":true}}'
```

两次调用应得到相同的明细和统计。成功响应含 `value` 和 `trace`，失败响应含 `error`。独立路径拒绝请求体指定 `op`。每次操作的[上下文](../src/access/access.module.ts)单独创建并冻结，含租户、企业、人员和岗位，或管理员身份。演示允许通过 `actor` 切换身份，正式部署必须从登录会话解析并确认权限。

| 编号 | 作用 |
| --- | --- |
| `X-Request-Id` | 服务端为每次 HTTP 尝试生成。响应主体中的调用轨迹以 `requestId` 标识本次尝试 |
| `X-Trace-Id` | 同一链路的 HTTP、SDK 调用轨迹和平台事件共享 `traceId`。外部传入的同名请求头不生效 |
| `input.requestId` | 登记和组织命令的幂等键。重试时保持编号与载荷不变，平台事件用 `commandId` 记录它 |
| 平台事件 `eventId` | 每条已提交事件的唯一编号，订阅方据此去重。回查业务原始动作应使用登记回执的 `eventId` |

## 进程内事件

管理员可在「SDK 调用 → 平台事件」或 `POST /api/events/history` 按 `traceId` 查找。可选 `limit` 为 1 至 100，下一页将 `next` 传给 `after`。岗位回查一笔业务使用 `/api/records/event`，仍受数元读权控制。

[SDK 事件说明](https://github.com/ideal-link/Database/blob/c8ee5c1132a342eda9dcddeb52f0e4f08d34d247/docs/sdk.md#请求上下文与平台事件)列出了组织、任职、配置、独立登记与事项办理五类事件。事件只带标识、版本与变更键等元数据。预览、读取、失败回滚和幂等重放不产生新事件。初次建库的六条示例登记也会出现在日志中。

在服务端启动时按名称注册订阅。下面的调试订阅打印交接编号，不会向外部发送消息。使用编译后的入口，在仓库根目录执行。

```sh
node --input-type=module <<'JS'
import { openPlatform } from './build/src/platform.js'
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
