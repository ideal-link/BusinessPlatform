# 在业务系统接入公务云数据 SDK

`@ideal-link/database` 0.8.0 是运行在 Node.js 24 服务端的私有 ESM 包，提供 TypeScript 声明。仓库同时保留原型、旧表单和分析实验。主要服务端入口是 `openDatabase` 和 `openTenantRegistry`，内部使用 `openDataLayer`、ObjectStack 19、ObjectQL 事务与 PostgreSQL 或 SQLite WASM 驱动。

## 先试跑一次

在 BusinessPlatform 根目录执行以下命令。工作区内由 API 通过 `workspace:*` 引用本包。

```bash
pnpm install --frozen-lockfile
pnpm run demo:sdk
pnpm --filter @ideal-link/database run test:sdk
pnpm run demo:payment
```

[独立示例](../examples/sdk.mjs) 只从包名导入 SDK，临时数据在示例结束后删除。甲项目材料员在 V1 清点 12 件。管理员发布 V2，把“清点数量”改名为“实收数量”，新增必填的“批次”。再录 8 件和批次 B02。经理看到旧批次为 null，跨版本合计 20 件。

## 在另一个项目安装

在 BusinessPlatform 根目录执行 `pnpm --filter @ideal-link/database pack`，把生成的 `ideal-link-database-0.8.0.tgz` 复制到目标后端目录。以下命令在目标目录执行。

```sh
npm install ./ideal-link-database-0.8.0.tgz
node ./node_modules/@ideal-link/database/examples/sdk.mjs
```

包没有发布到公共 npm。业务前端只请求自己的 BFF。当前应由一个服务进程持有企业数据库句柄。多个 BFF 实例需要访问同一企业时，集中在一处数据服务打开句柄，其他实例通过内部接口访问。仓库尚未提供独立的 HTTP 服务或分布式写入协调。

## 选择数据库

用 `openDatabase({postgresUrl, tenant, organization, resume: true})` 连接 PostgreSQL，或使用原有的 `openDatabase({directory, tenant, organization, resume: true})` 打开 SQLite。两项互斥。SDK 本身不读取环境变量。由宿主解析配置并选择租户。可用 `db.storage.engine` 检查驱动，`db.storage.initialized` 表示本次首次建立组织版本。切换已有数据时可传 `requireExisting: true` 防止意外初始化空租户。

PostgreSQL 使用 ObjectStack SqlDriver 和 pg，每个租户对应 `bp_<tenant>` schema。每租户单一会话持有数据库咨询锁，连接丢失须由宿主重启实例。所有调用方继续使用 `db.forActor`、`db.resources`、`db.organization` 和 `db.events`。受控迁移使用包内 `migrate.mjs`，源库只读，目标表有记录时拒绝合并。

## 三级数组的继承与授权

可信服务端使用 `db.resources.catalog(scope)` 读取目录，使用 `db.resources.execute(scope, command, context)` 写入。宿主核验管理员身份并决定 scope。岗位客户端不提供这两个接口。参见[完整命令与断言](../test/resources.test.mjs)。

1. 共效社 `platform` 建立稳定数组键。内置 `payment` 的核心数元和金额规则固定，其他键默认创建独立登记数组。首发传入 `workflow` 时创建配置事项。`publish` 只传本级数元和本级必填键。上游版本用 `sourceVersion` 指定，根级为 0。
2. `grant` 明确指定目标、动作集合与扩展许可。公务侯 `product` 继承后单独发布，并在上级范围内分配给企业。每一级的 `own` 保留已经采用的版本，`source` 给出当前可采用的版本。升级须下级再次发布。
3. 企业 `enterprise` 发送 `organizationVersion`、动作岗位映射 `assignments` 和额外查阅岗 `readers`。每数组最多三个企业扩展数元。SDK 写入真实的企业、部门、岗位授权，并把三级版本写入 `address.array.lineage`。发起岗固定为责任岗。上级收窄或撤销授权后，已有客户端也按最新权限执行。
4. 每条命令携带目录 `revision` 和唯一 `requestId`。相同命令重试返回原修订号。配置快照、受影响的组织版本和事件在同一个事务内写入。已发布的键、类型、引用对象和单位不可更换。历史追溯先检查当前读权，再取原版本。

当前按租户保存一个产品和一家企业的配置链。管理动作只发布配置，不向上级复制企业的业务值。扩展数元在发起环节填写，金额在 SDK 中使用整数分。配置事项和款项共用 `operate`、`getMatter` 与 `listOperations`。款项另有 `paymentTotals`，独立登记使用 `recordFact`。按单据汇总应选择 `grain: 'current'`。

### 配置事项

共效社首发可将 [JSON 模板](../../../apps/platform-admin/src/templates/leave.json) 与 `op: 'publish'`、稳定的 `key`、`requestId`、`revision` 和 `sourceVersion: 0` 合并。下级发布时省略 `workflow`。SDK 自动编译为带 `kind: 'matter'` 的组织数组定义，检查流转和比较规则，按企业分配编译动作权限。详见[配置约束和验证步骤](../../../docs/matters.md)。

`expectedVersion` 指单据已成功办理的次数，发起时为 0。`definitionVersion` 指单据发起时的定义版本。取数用 `queryRows` 和 `combine`，`current` 按单号一行，`actions` 按动作一行。经营统计中使用 `$state` 筛选或分组，使用 `$number` 回查原单。

## 业务开发人员怎么调用

从示例的 `config()` 了解组织配置的最低要求。实际部署由平台提供已发布的组织版本。每个租户在启动时打开一次，进程关闭时执行 `await db.close()`。首次启动使用组织版本 1。设置 `resume: true` 后，重启会核对企业编码并使用库中最后一次成功发布的版本。默认严格模式需要提供当前完整配置，或显式发布下一版。

```ts
import { openDatabase, type Organization } from '@ideal-link/database';

export async function start(organization: Organization) {
  const db = await openDatabase({ directory: './storage', tenant: 'site', organization, resume: true });
  return {
    // userId 来自认证会话。postId 是用户选择的岗位，服务端逐次校验任职。
    async receive(userId: string, postId: string, requestId: string, quantity: number, batch: string) {
      const client = db.forActor({ userId, postId });
      return client.recordFact({
        arrayId: 'goods-A', action: 'check', requestId, definitionVersion: 2,
        values: { quantity, batch },
      });
    },
    async report(userId: string, postId: string) {
      const client = db.forActor({ userId, postId });
      return client.combine({ sources: [{
        arrayId: 'goods-A', grain: 'actions',
        measures: { pieces: { op: 'sum', field: 'quantity' } },
      }] });
    },
    close: db.close,
  };
}
```

此例约定业务代码已经支持 V2。动态表单应从 `arrayDirectory()` 读取 `address.array.version` 并在提交时原样携带。用户填表期间定义已更新时，提示重新确认，避免把旧内容按新含义自动提交。一次动作生成一个请求号，超时重试复用同一请求号和同一载荷。

| 调用 | 适用场景 |
| --- | --- |
| `await client.catalog()` | 同时列出当前岗位可用的组织基础数组与业务实例，含范围和可用数元 |
| `client.directory()`、`client.baseArrays()` | 前者描述当前经办身份，后者提供已裁剪的基础数组与引用候选 |
| `client.arrayDirectory(policyVersion?)` | 当前可用的数组和读写范围，或指定组织版本的只读目录 |
| `client.unitHistory('goods-A', 'quantity')` | 逐版查看数元定义、标签和必填动作。按组织版本倒序，最多 50 条。用返回的 next 作为第三个参数翻页 |
| `client.recordFact(command)` | 独立清点、见证、工时记录，无须单号 |
| `client.operate(command)` | 提交事项动作，携带单号、预期事项版本和发起时的定义版本。款项金额单位为分 |
| `client.getMatter(arrayId, number, version?)` | 查当前事项或还原当时的值 |
| `client.listOperations(query)` | 从实际岗位、归属地址、人员、事件或时间查原始动作 |
| `client.queryRows(plan)`、`combine(plan)` | 选明细、筛选、分组、组合统计。使用 `$definitionVersion` 区分不同版本 |
| `client.paymentTotals(arrayId)` | 每笔款以当前值汇总一次，避免累加审批和复核动作 |

## 组织也是数组

企业、部门、岗位、人员、任职使用固定结构。企业随租户初始化，部门与岗位独立建立，人员可以先进入名册，再同时任职多岗。部门职能、岗位职能、职责仍是三种只读视图。服务端通过 `db.organization.definitions()` 取得结构，通过 `snapshot()` 取得当前完整配置。只有经授权的管理端可取得快照和变更记录。

### 组织写入

以下示例基于 `examples/sdk.mjs` 的初始组织。每次人工操作应持有独立的请求号。确认前可调整事由，执行时再次检查当前权限和组织版本。

```ts
const operator = { adminId: 'admin_1', name: '人事管理员' };
const current = await db.organization.snapshot();
const command = {
  expectedVersion: current.version,
  requestId: 'handover_001',
  reason: '材料员交接',
  changes: [
    { op: 'user', id: 'xia', name: '小夏' },
    { op: 'leave', user: 'lin', post: 'buyer' },
    { op: 'appoint', user: 'xia', post: 'buyer' },
  ],
} as const;
const input = { ...command, changes: [...command.changes] };
const preview = await db.organization.preview(operator, input);
// 向管理员展示 preview.organizationChanges，确认后再执行。
await db.organization.execute(operator, input);
const log = await db.organization.history({ kind: 'appointment', limit: 20 });
```

- 操作者只由宿主在服务端构造。受信任管理员用 `adminId` 与 `name`，受委托的企业人事岗用 `{userId, postId}`，后者须在职且岗位列入 `organizationManagers`。委托范围是全企业人事操作，不能把管理员接口开放给普通填表人。
- 一次请求包含 1 至 50 项变更，支持新增部门、岗位、人员，任职、离岗、更名、移除无引用对象。任职以人员、岗位和生效时刻共同标识。离岗关闭区间，历史留存。请求重试复用原编号和内容。并发发布时旧版本会被拒绝。
- `gwy_base_revision` 只追加实际变化的对象，保存前后值、经办身份、事由和时间。组织版本记录引用以及定义与授权。业务实例的定义或责任地址发生变化才会追加 `gwy_org_array`。记录按当时版本解释，回查按当前授权。
- 0.4 的完整快照仍能读。升级前备份，首次新发布将原样保留的旧对象标记为导入，保留旧快照。不会根据快照虚构历史经办人或补造逐次变更日志。

### 权限、引用与联合统计

企业可在配置中设置基础数组的读取上限。例如给经理查看本部门和下级任职的权限，并允许按部门统计。

```ts
const next = await db.organization.snapshot();
next.version++;
next.baseAccess ??= {};
next.baseAccess.appointment = {
  ...next.baseAccess.appointment,
  posts: {
    ...next.baseAccess.appointment?.posts,
    manager: { scope: 'subtree', read: ['user', 'post', 'department'] },
  },
};
await db.previewOrganization(next);
await db.publishOrganization(next);

const manager = db.forActor({ userId: 'ma', postId: 'manager' });
const plan = await manager.combine({
  sources: [
    { arrayId: 'base:appointment', grain: 'current', measures: { roles: { op: 'count' } } },
    { arrayId: 'goods-A', grain: 'actions', measures: { pieces: { op: 'sum', field: 'quantity' } } },
  ],
  groupBy: ['$ownerDepartment'],
});
```

- `baseAccess` 下每种基础数组可设置 `company`、`departments[部门编码]`、`posts[岗位编码]`。读取字段取交集，范围按 `none / self / department / subtree / company` 逐级收窄。未设置岗位授权时只开放当前任职及其组织路径。企业级人员范围包括未任职者。空读权或禁止使用时从目录移除。
- 基础数组用 `grain: 'current'` 读取当前状态。人员一人一条，任职一段有效人岗关系一条。多来源先各自按同一维度汇总，再合并。没有对应数据时保留空值。基础行的 `$event` 仅是当前视图行号，不可当作组织编码或历史事件使用。当前实现先在内存裁剪可见行，再交给所选 SQL 数据库查询，尚未针对大规模通讯录压测。
- 业务数元可声明 `{type:'text', label:'复核人', max:48, target:'user'}`。目标可选企业、部门、岗位、人员。通过 `client.baseArrays()` 取得有权读取编码和名称的候选项，写入时再次核对当前范围。业务记录保存编码。目标名称按当前权限解析，未授权时不提供名称。已发布引用不能改成另一种目标。
- `client.recordFact` 和 `client.operate` 都不能修改组织。管理端旧接口 `publishOrganization` 继续用于受信任的整体发布和升级。业务平台将其限制为数组定义、绑定和授权发布，人员及组织变动必须走专用命令。

## 平台人员如何管理变更

宿主负责登录、租户选择、发布者鉴权及数据库备份。不要将 `db` 直接透传给浏览器或动态按客户端传入的字符串调用方法。普通业务模块只使用 `client`。

1. 从当前已发布配置复制出下一版。组织配置的 `version` 每次加 1。数组定义有独立的 `version`。只调整组织或权限时保持定义版本不变。
2. 用 `await db.previewOrganization(next)` 验证配置，查看变动的定义、实例、字段及动作。还可查看基础对象变更，未计算下游报表依赖或受影响行数。
3. 用 `await db.publishOrganization(next)` 重新校验并在同一事务写组织版本和数组快照。发布失败时旧配置继续有效。历史记录保持原样。
4. 查旧数据仍要通过当前授权。岗位职责可省略。公司、各级部门和岗位逐级收窄动作、读取和写入权限。集团和附建组织可通过 `organizationLinks` 保存独立 ID、名称、类别及挂靠关系，挂靠不会自动授予读取权限。旧表单与跨企业交换继续沿用原服务的独立授权规则。

### 三种版本分别表示什么

| 字段 | 说明 |
| --- | --- |
| `organization.version` | 发布组织与配置的版本。历史目录按它查找 |
| `definitionVersion` | 当时适用的数组定义版本。省略只兼容 V1 |
| `expectedVersion` | 一笔款项已经办理到第几次，发起为 0，后续使用前次回执的 version |

数元身份由定义键和字段键共同确定。标签可以换。可新增字段、修改文本限制和枚举、调整新动作的必填规则。停用独立数组的字段时保留定义，设 `retired: true`，同时移出写入动作、必填项和各级写权。历史可见性由当前读权决定。直接删除、换类型、换引用目标、换计量单位或改已声明的 `meaning` 会被拒绝。名称变更是否实质改变业务含义须由发布人判断。含税金额改为不含税金额时应另建字段。

### 款项中途加必填项

[付款回归测试](../test/sdk.test.mjs) 中的 `requireContract()` 给新版实付动作增加合同号。定义和各层授权需要一起修改。

```js
next.paymentExtension = {
  version: 2,
  fields: { contract: { type: 'text', label: '合同号', max: 15 } },
  actions: { pay: { write: ['contract'], required: ['contract'] } },
};
```

把合同号写权显式加到企业、经办部门及出纳岗位，保留原有支付动作所需写权。读权另行分配。原款项沿用发起时的定义版本，继续按当前岗位权限校验。查看已有单据时从 `getMatter(...).address.array.version` 取得该版本。新单使用新规则。

款项核心字段用固定类型的业务表。独立清点和款项扩展字段继续由 ObjectStack 管理事件和数元变化，读取时按版本和稳定键解释。扩展字段仅支持在发起、核定、复核或实付中的一个动作写入一次。此版本不提供自动类型迁移、历史批量回填、任意物理表变更或银行支付。先备份并在测试副本上完成升级演练。

## 请求上下文与平台事件

服务端从已确认的会话和当前企业构造上下文。不要透传浏览器声明的租户、权限或操作者。每次调用使用新的 requestId，同一条调用链共享 traceId。两者为 1 到 96 位字母、数字或 `_.:-`。组织命令和业务命令中的 requestId 仍是重试时保持不变的幂等键，在平台事件中称为 commandId。岗位动作的 commandId 可作为原始操作的 eventId 回查，平台投递去重则使用平台事件自己的 eventId。

```ts
import { randomUUID } from 'node:crypto'
const actor = { userId: 'lin', postId: 'buyer' }
const context = { tenantId: 'test', companyId: 'builder',
  ...actor, requestId: randomUUID(), traceId: randomUUID() }
const client = db.forActor(actor, context)
await client.recordFact({ requestId: 'delivery_001', arrayId: 'goods-A',
  definitionVersion: 1, action: 'check', values: { quantity: 12 } })
const page = await db.events.read({ traceId: context.traceId, limit: 20 })
```

示例假定以租户 test、示例企业 builder 的第一版配置打开 db。SDK 会核对身份和企业，逐次检查任职与授权。管理命令使用 `db.organization.execute(operator, command, context)`，配置发布使用 `db.publishOrganization(next, context)`。平台管理员上下文用 adminId 代替 userId 和 postId。发布接口属于受信任的服务端，调用前须确认管理权限。旧调用省略上下文时 SDK 自动补编号，未指定操作者的配置发布记为 system。

| 事件类型 | 何时写入 |
| --- | --- |
| organization.appointment.changed | 同一命令内的离岗、上岗及伴随调整合成一条，见 data.changes |
| organization.changed | 其余组织变更 |
| configuration.published | 没有组织变动的配置发布，包括授权调整，按 organizationVersion 找对应版本 |
| fact.recorded | 一次独立登记 |
| matter.operated | 一次事项办理，附办理版本 |
| resource.publish / resource.grant / resource.revoke | 三级配置、分配或收回，附管理范围、数组键、修订号 |

事件记录身份、版本、动作及变更键等元数据，不复制数元值。授权按当前版本同步生效。初始化配置、预览、取数、幂等重放和事务回滚均不追加事件。升级时保留旧业务数据，从升级后的新提交开始记录平台事件，不补造旧事件。事件日志 gwy_platform_event 和订阅进度 gwy_event_cursor 由 ObjectStack 管理，与原加班示例的发件箱分开。

### 订阅与恢复

仅服务端 db 持有事件接口，岗位 client 无此能力。`read({ after, limit, traceId })` 按序号递增读取，每页 1 至 100 条，下一页用返回的 next 作为 after，null 表示已读完。读取不推进订阅进度。

```ts
// applyOnce 在订阅方将 eventId 去重记录和自己的业务变更一起提交。
const batch = await db.events.consume('audit.v1', async event => {
  const applied = await applyOnce(event.eventId, event)
  return applied ? 'applied' : 'duplicate'
}, 50)
const position = await db.events.checkpoint('audit.v1')
```

每个订阅名独立，从第一条开始。每次 consume 处理一批，hasMore 为真时继续拉取。回调在写事务和 SDK 串行队列外运行。仅明确返回 applied 或 duplicate 才推进该条进度。异常中止本批，下一次使用原名从首条未确认事件继续。同名并发消费会被拒绝。消费成功到确认落库之间崩溃可能重复投递，按至少一次处理。应用负责启动、唤醒及失败重试，BusinessPlatform 已提供进程内调度。现阶段每份数据库由单进程持有，无跨进程抢占或自动清理。停机时先停调度，再 await db.close()。

## 业务模块自定义事务

服务端业务可以用 `ModuleData.transaction(client, work)` 组合本模块的多个模型。公共服务从模块路径确定 owner，用当前有效岗位绑定 client。直接调用 SDK 时使用 `db.forActor(identity).transaction(owner, work)`。只有服务端装配层能选择 owner。不要从 HTTP 请求接收模块名、模型定义、回调或 SQL。

```ts
return this.data.transaction(client, async (tx) => {
  const requests = tx.model(Request)
  const tasks = tx.model(Task)
  const [request] = await requests.list({ id, status: 'pending' })
  if (!request || request.created_by !== client.actor.userId) throw new Error('UNAVAILABLE')
  await requests.update(id, { status: 'pending' }, { status: 'withdrawn' })
  await tasks.update(taskId, { request_id: id, status: 'open' }, { status: 'closed' })
  return id
})
```

业务决定顺序、条件和结果，负责检查业务数据的可见性与操作权限。事务只接收同一租户、同一模块已注册的模型，保留字段校验、岗位归属和报表映射。回调成功才提交，业务抛错、模型操作失败或条件更新未命中时全部回滚。事务内更新未命中抛出 `TRANSITION_REJECTED`，普通仓库仍返回 false。回调结束后仓库失效。只通过 tx 读写并逐步 await，在事务内重新进入外层 SDK 队列会报 `USE_TRANSACTION_HANDLE`。普通事务重试要由业务声明唯一键和处理重复请求。

## 个人账号事务和受控租户操作

没有企业岗位时，业务模块使用 `ModuleData.accountTransaction({ requestId, input }, work)`。业务决定查询、判断和写入的顺序。创建租户和初始化组织是可选操作。例如发起申请时可以只创建申请和待办，审批时可以在建租户之前或之后更新记录。初始化一个新租户也无需创建任何申请表。

### 业务示例

下面的 Application 和 Task 是业务模块自行声明的 private 模型，均有 handler、binding、status、expires_at 字段。组织配置由服务端从已核验的数据生成。identity 服务应按本次请求核验办理账号和可创建的目标主体。

```ts
return this.data.accountTransaction(
  { requestId, input: { applicationId, taskId, organization, rule: 'approval-v1' } },
  async (tx, input) => {
    const applications = tx.model(Application)
    const application = await applications.get(input.applicationId)
    if (application.status !== 'pending') throw new Error('NOT_PENDING')
    const binding = application.binding

    await applications.update(input.applicationId, { binding, status: 'pending' }, { status: 'approved' })
    const target = await tx.createTenant()
    await target.initOrganization(input.organization)
    await tx.model(Task).update(input.taskId, { binding, status: 'open' }, { status: 'closed' })
    return { tenant: target.tenant, companyId: target.companyId }
  },
)
```

- `tx.model(M)` 只接受本模块已注册的模型对象。create 返回记录 ID，办理人字段由服务端指定，系统记录发起账号。get 和 update 限定当前办理人，update 必须提供非空条件。办理人和有效期不可改。业务需校验关联键、原始状态及业务权限。
- `tx.createTenant()` 预留授权指定的租户、企业 ID 和主体唯一键。每笔事务最多创建一个租户，已有租户禁止覆盖。只允许用返回的句柄执行一次 `initOrganization`，配置须为版本 1，企业 ID 须匹配授权。人员、任职和管理岗位列表 `organizationManagers` 由业务定义。漏掉初始化、初始化失败、条件不匹配、业务抛错都会回滚整笔事务。
- 创建租户时，对本次读取或更新过的带有效期记录检查时限，包括预留之前访问的记录。提交前再次检查，过期报 `TRANSACTION_EXPIRED`。独立的模型事务仍可用于关闭过期记录。外部请求、通知、其他数据库和已有企业的管理命令不在此事务范围内。
- 每次尝试都先验权。同一模块内相同 requestId、账号、授权目标和 input 重试时直接返回已提交结果，不再次执行回调。更换账号、授权或输入会报 `REQUEST_CONFLICT`。不同请求重复创建同一主体报 `TENANT_CONFLICT`。所有影响回调的参数、操作名或规则版本都应随 input 传递，避免依赖可变闭包。用稳定的时间戳及 ID。input 为普通 JSON 对象，返回值为 JSON 或 void。回执正文最多 65535 个 UTF-16 代码单元，只返回必要标识，避免持久化敏感内容。

### 服务端接入

```ts
const registry = await openTenantRegistry({
  postgresUrl, tenant: 'registry', mode: 'verify',
  models: [Application, Task].map(model => ({
    owner, model, principal: 'handler', expiresAt: 'expires_at',
  })),
  tenantModels, // 新企业启动时需要的普通模型清单
})

// 配置到 PlatformOptions.accountTransactions，默认关闭
const accountTransactions = {
  registry,
  async authorize(owner: string, requestId: string) {
    // 由宿主提供，按当前登录会话、模块和请求校验权限。无权时抛错。
    const { accountId, tenantGrant } = await resolveAuthorizedAccount(owner, requestId)
    return { accountId, tenantGrant }
  },
}
```

服务端根据已有会话绑定账号。只授权读写私有记录时省略 tenantGrant。允许建租户时由服务端签发 `{ tenant, companyId, subjectKey }`，其中 subjectKey 是业务规范化的主体唯一键。不要从浏览器或业务回调接收账号、授权、表名、组织授权或 SQL。业务模块拿不到登记库句柄。账号与人员映射及多企业切换由身份服务负责。

独立使用 SDK 时，宿主通过 `registry.bind({ owner, accountId, tenantGrant })` 获取本次请求的客户端。调用 `client.transaction({ requestId, input }, work)` 可使用上述能力。`client.transaction(work)` 仅用于不需要回执和租户创建的模型操作。两个入口的回调结束后，事务句柄和新租户句柄都失效。

### 迁移和恢复

使用全平台共用的独立登记库，与新租户处于同一个 PostgreSQL 数据库或同一个 SQLite 目录。新增的 transaction_receipt 和租户预留表 tenant_receipt 都是私有模型。首次初始化或升级登记库时先停写、备份，显式使用 apply，再关闭并以 verify 启动。已有企业库无须为登记库升级。宿主停机时等待 `registry.close()`。开通后用 `openDatabase`、`resume: true` 和同一模型清单接入企业。

备份和恢复时保持登记库和企业数据的时间点一致，并核对租户预留记录和组织版本。SQLite 限单进程、同磁盘、DELETE 回滚日志，异常退出后先完成数据库恢复，再检查残留空文件。PostgreSQL 使用同一会话和事务，新租户忙时报 `TENANT_BUSY`。
