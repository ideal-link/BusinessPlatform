# BusinessPlatform 企业业务项目正式回接单

**接收方**　企业业务项目 · 企业入驻（需求 `issue-1798430177063675060`）
**交付方**　公共能力项目 `bp-shared` · P0 整改复测版，替代首版交接单

**公共侧复测**　整改后 PostgreSQL 17 整套测试通过，SQLite 4 组通过。HTTP 测试使用真实账号会话和隔离处理器。浏览器专项、权威实名、企业业务联调与正式审批仍未完成。

**回接决定**　可以按下列契约开展企业侧适配和独立测试。新代码未合入 main，另一工作区暂不能直接引用。取得受审版本前，仅使用企业工作区已实际具备的接口。新导航与未能证明原子性、实名和终态授权的写路径继续关闭。

依据《企业入驻｜公共能力补齐与回接方案》V1.4.1 第 1–6 节（第 14 行起），以及本次公共能力项目工作树。

| 项目 | 记录 |
| --- | --- |
| 日期、状态 | 2026-12-30，北京时间。仅本地，未提交、未推送，未发布，未操作生产数据 |
| 工作分支 | `bp-shared/5jght7etjhrp63fi` |
| HEAD 基线 | `f2ed1028f6127533a6f7b6b92376dfb5de2b8c6d`，含数据平台 PR #3。以下新增代码在工作树中，不能通过该 SHA 取得 |
| 本次 PR 编号 / 合入 main 的 SHA | — / — |
| 运行前提 | Node 24，pnpm 11.25.0，登记库和新租户在同一个 PostgreSQL 数据库，单一登记库写句柄 |
| 业务状态 | 新导航、新业务写入默认关闭。企业业务项目负责五类事务、四个私有模型、可靠调度、在途迁移和最终验收 |

**共享范围和目标租户共同提交**　在单一登记库写句柄、同一数据库、新租户初始化范围内，已通过 PostgreSQL 17 公开命令专项。共享标记与目标租户的组织、两条成员关联、初始授权由同一回调提交。R1–R8 均已验证整体回滚，含独立连接观察目标租户未提交状态及 SDK 重开核验。跨数据库、已有租户改造和企业五类业务事务不在此结论内。

## 企业项目接手事项

以下按原方案第 7 节（第 131 行起）列出企业侧工作。公共项目没有改动企业代码、四个业务私有模型或 SDK。企业目录位置以企业项目实际检出为准。

| 企业事务 | 公共侧可复用的能力 | 企业项目须补齐 |
| --- | --- | --- |
| 提交申请 | 个人会话授权、实名接口、受限仓库、条件更新与回放校验 | 可信核验、协议、全局占用、申请、待办、送达起算 72 小时、审计及回执。等待受邀期间不持有事务 |
| 同意并开通 | 同一 tx 的 reserve、initialize、link、authorize 和已登记模型写入 | 受邀人、有效期和两人身份复验，企业资料、法人和管理员 1 的两条绑定、管理员 2 空缺、终态、关待办、占用转正、任务与回执。一次提交 |
| 拒绝 | 原受邀人授权与条件写入 | 终态、关待办、释放占用、回执、审计和法人结果任务 |
| 撤回 | 原申请人授权与条件写入 | 终态、关待办、释放占用、回执与审计，不产生结果消息 |
| 到期 | 限定 sweep 授权、条件更新、截止时间约束 | 权威时间判定、释放占用、审计、回执及与人工决定竞争的唯一终态 |

接入顺序为核实可用导出，在企业侧 `capabilities/index.ts` 集中适配，随后在 `onboarding/host.ts` 与 `onboarding/onboarding.module.ts` 装配唯一正式提供方。公共能力合入后必须核对提交和签名，再进行跨项目联调。保留未装配时拒绝的测试。严禁把登记库的同码预留当成待确认申请的占用证明。

## 这次整改改变了什么

1. **重放重新验权。** `data/account-commands.ts` 把 tx.fence 实际收紧的最早截止时间、绑定版本和初始成员引用随 SDK 私有回执同事务保存。重试时重取当前 Permit，恢复原约束，校验当前身份和成员状态。过期、换绑、暂停、解除均不能经原键取回受限开通结果。回执仅用于确认原执行结果，不代表当前访问权。
2. **捕获错误也会回滚。** `data/command-guard.ts` 记录首个公共命令错误，覆盖模型与行权限、租户命令、撤权、时钟、占用、fence 和嵌套公共调用。回调吞掉错误仍会拒绝提交。若返回时仍有未完成操作则报 COMMAND_PENDING。业务自己捕获且不向外抛出的纯业务异常无法由公共层感知，企业必须抛出需要回滚的业务错误。
3. **权限查询后再次检查。** `access/tenant-access.ts` 在岗位范围解析前后校验终态、成员版本和绑定连续性。排队期间失效的会话在受控命令进入队列后及回调末尾复核。目标、代次或身份不符时不可沿用旧链接或缓存。
4. **统一同码冲突错误。** PostgreSQL 双会话初测中，SDK 异常在冲突码后附加断言详情，适配器误报 503。现在由 `data/account-commands.ts` 在事务回滚后识别首行完整的冲突码，返回精确的 `TENANT_CONFLICT`。企业处理器需把此项映射为脱敏的 409，不要直接回传异常文本。其他未知错误不归类为同码冲突。

### 接入版本与兼容性

- SDK 仍为 0.8.0。本次整改在首版公共模型基础上使用回执协议 2，不再新增表、不改变 SDK 及旧 `accountTransaction` 调用方式。幂等指纹增加协议号、可信站点与账号 revision。稳定业务键和 HTTP 请求的追踪编号分开管理。回执及其私有校验字段合计受 SDK 的 65535 个 UTF-16 代码单元限制。
- 首版未发布的适配层若在其他验证库已写过无约束回执，同一键会发生 REQUEST_CONFLICT。先隔离、查证原执行结果，禁止自动换键。不得把协议 2 库交给不理解该协议的旧适配器继续写入。正式迁移前盘点存量，原有历史查询走独立授权的只读入口。
- `Permit.deadline`、`tx.fence` 和 `policy.now()` 使用一致的毫秒时间尺度，等于截止时刻即拒绝。绑定版本须使用不可复用的稳定标识。提供方必须检查传入的每个版本，不识别的版本拒绝。账号停用和重绑的真实来源由身份服务提供。


## 事务边界与证据

`@ideal-link/database` 0.8.0 在 `packages/database/sdk.d.mts` 第 477 行起公开 `openTenantRegistry(options)`、`TenantRegistry.bind({owner, accountId, tenantGrant?})` 和 `RegistryClient.transaction({requestId,input},work)`。服务端只在 `apps/api/src/data/local.adapter.ts` 加载 SDK 运行时。旧 `ModuleData.model/transaction(PostData,…)` 仍用于岗位，`accountTransaction(command,work)` 旧签名不变。新增受控入口 `ModuleData.account?.atomic(grant,command,work)` 使用同一个 SDK 的登记库事务，两个入口不能互相嵌套。不要同时给同一功能装配绕过新策略的旧授权器。

示例在 `apps/api/examples/account-commands.ts`。构建后 `test/public-commands.mjs` 实际调用其 `initialize`，用同一 tx 写共享标记、预留租户、初始化组织、关联两人、登记授权并条件更新标记。每一步都要 await，抛错交给 SDK 回滚。业务回调只返回必要引用，不返回凭证、实名资料或 SDK 对象。成功审计由适配层在回调末尾写入。失败后在仍有效的授权生命周期内单独调用 `account.audit(g,'rollback')` 或 `account.audit(g,'rejected')`，它只记受控字段。会话已失效时不能靠失效凭证补写，需宿主独立运维审计。

### 可直接核对的 TypeScript 示例

以下为本次参与编译和测试的示例，导入路径相对 `apps/api/examples/`。marker 只用于隔离试验，企业使用自己的模型。示例中的空版本对象假设已有 Permit 绑定授权，正式回接时须通过 Permit 或 fence 传入并验证双方真实绑定版本。

```ts
import assert from 'node:assert/strict'
import type { ModuleData } from '../src/data/data.module.ts'
import type { Grant } from '../src/auth/grants.ts'
import type { Model } from '../src/data/schema.ts'

// Called by an already authorized server handler. The feature supplies its
// own private model and stable command key. No SDK or tenant handle escapes.
export function initialize(data: ModuleData, grant: Grant, requestId: string,
  marker: Model, people: string[], deadline: number) {
  assert(data.account, 'ACCOUNT_TRANSACTIONS_DISABLED')
  return data.account.atomic(grant, { requestId, input: { people, deadline } }, async (tx, input) => {
    assert(tx.tenant, 'TENANT_CREATION_FORBIDDEN')
    const row = await tx.model(marker).create({ handler: grant.id, status: 'pending' })
    tx.fence(input.deadline, {})
    await tx.tenant.reserve()
    await tx.tenant.initialize()
    for (const person of input.people) await tx.tenant.link(person)
    const receipt = await tx.tenant.authorize()
    // A condition miss here also rolls back the initial organization and links.
    await tx.model(marker).update(row, { status: 'pending' }, { status: 'done' })
    return { row, receipt }
  })
}
```

### 参与矩阵

下表中的 `g` 为本次可信请求或授权任务。R1–R8 对应测试中的 reserve、organization、one、two、authorization、fence、caught、result。最后两项为授权完成后吞掉权限错误及写入成功审计后 SDK 序列化失败。重开指关闭并重开 SDK 登记库，未模拟数据库主机断电。

| 命令及模块 | 签名及主体 | 范围、加入方式 | 可否单独提交 | 回滚和重开检查 | 限制 |
| --- | --- | --- | --- | --- | --- |
| core 模块私有行 | `tx.model(M).create/get/update`，个人、受邀人或限定任务 | 本 owner、登记模型、策略准许的行和动作，SDK 对读改再次限定办理人 | 否 | R1–R8 均查不到标记，成功组查到 done | 无 list、按业务键查找或多办理人读权 |
| core 租户与主体 | `tx.tenant.reserve()`，仅已核准计划 | SDK createTenant 按计划的租户、主体和标准化代码摘要做唯一预留 | 否 | R1 后相同键可重新预留 | 只创建新租户，不改已有企业 |
| core 组织、顶级部门、治理、岗位、人员、任职、管理岗 | `tx.tenant.initialize()` | 同一目标句柄一次 initOrganization，完整版本 1 快照 | 否 | R2 后目标迁移仍待执行，成功重开查两人、两任职和管理岗 | SDK 一次写入，不能在其中逐条注入故障。业务决定组织方案 |
| identity 成员关联 | `tx.tenant.link(person)` | 仅计划内账号、人员、绑定版本，登记库私有行 | 否 | R3、R4，同人重复返回原引用 | 示例两人，角色归属与管理员 2 空缺由企业方案确定 |
| core 初始授权凭据 | `tx.tenant.authorize()` | 同一事务写资源引用和成员证明，缺关联禁止结束 | 否 | R5–R8，失败后引用不可查，成功后按回执查证 | 不赋旧站点角色，不写默认管理员，实际准入还须终态和实时授权 |
| identity 暂停、解除 | `tx.revoke()`，显式 change 授权 | 同一登记库按资源、成员、状态和版本更新 | 否 | 主动抛错后原访问有效，暂停和解除后旧版本失效，另一租户仍可访问 | 只携带指定变更，不混入普通模型写权。不能在此修改已有租户组织快照 |
| core 成功审计与回执 | `atomic(g,{requestId,input},fn)` | 成功审计和 SDK 回执在同一外层事务 | 否 | R6 最后复验失败后同键能重做，成功回放同引用 | 不等价于企业申请回执或业务审计 |
| core 拒绝及回滚审计 | `audit(g,outcome)`、`readAudit(g,id)` | 当前主体，主事务结束后另开受限写入 | 是 | R1–R8 重开核对 trace、outcome | 非失效身份写通道 |
| 企业任务与事件 | `tx.model(私有模型)` | 已注册任务可同写，提交后由业务取出投递 | 外部投递不在事务中 | 标记模型覆盖同类写入 | 未接企业任务、消息、建群、缓存或外部投递 |

### 已知边界和最小复现

- 同一登记库用 `openAccountCommands(owner, options, policy)` 打开后再以 verify 打开第二个句柄，SDK PostgreSQL 驱动的会话锁拒绝第二写者，报 `ALREADY_OPEN`。用两个独立授权主体在一个句柄上竞争，后一请求等队列后得到 `TENANT_CONFLICT`。不能据此推断两条并行 SQL 写连接已竞争成功。测试用 `manageSchemas('diff',tenantModels,target)` 的独立只读连接观察新租户模型是否可见，重开登记库后再读私有行。不直查私表。
- `tx.model(M)` 的公开方法只有 create/get(id)/update(id,where,values)。同一事务内不能按标准化信用代码查询所有存量和待办，也不能锁定另一办理人的行。共同登记库 tenant_receipt 的主体唯一约束覆盖新租户创建，不覆盖建企前所有在途申请。适配层传给 `existing` 的键为去首尾空格、大写、校验 18 位字母数字后计算的 SHA-256 十六进制值。所有入口必须统一键算法和登记库，并核查旧数据。无提供方拒绝，测试中的存量查询是替身。
- `RegistryTransaction` 没有事务连接时钟或通用提交钩子。`tx.now()` 取宿主时钟，`fence(deadline,versions)` 只可缩短截止时间，在队列内和回调返回前复验。SDK 在创建租户时另对读改过的 expiresAt 行在写完回执后检查到期。无法保证外部身份变更与最后 COMMIT 间完全无窗口，未实测数据库行锁跨截止。数据平台需提供同一事务内权威时钟、条件提交、受限全局键查证与互斥，若要求双连接并发还需明确写锁方案。
- 同一 owner、requestId、授权主体、站点、账号修订、计划、策略版本和 JSON 输入重试，复验通过后返回原结果。变更输入报 REQUEST_CONFLICT，条件不命中报 TRANSITION_REJECTED，授权或过期失败不盲重试。TENANT_BUSY、网络超时先查原键和回执，未知时隔离，禁止换键重建、接管或删除。没有预制物理资源，无独立回收命令。仓库逃逸报 TRANSACTION_CLOSED，嵌套进队列报 USE_TRANSACTION_HANDLE。

## C01–C08 接入清单

路径均相对 `apps/api/src`。所有提供方在服务端装配，浏览器只取得企业处理器裁剪后的 DTO。

| 编号 | 公共模块、路径和新增接口 | 授权、错误及复验 | 证据和待接项 |
| --- | --- | --- | --- |
| C01 | identity `auth/grants.ts` 的 `createAuthority(ops?)`，`person(ids,site,id,revision,purpose,check,work)`、`job(ids,job,work)`、`verify(g)` | 仅宿主持有签发器。HTTP 复读 session、稳定 user_id、revision，完成或复制后 GRANT_EXPIRED。任务区分 system 的 sweep/activation 和 operator 的 inspect/replay，除 sweep 外需目标与代次。ops.authorize 每次复验，ops.record 记录尝试和结果 | `test/personal-access.mjs`。正式任务授权与操作审计接入待运维 |
| C02 | identity `auth/verified.ts` 的 `verifiedIdentity(verify,source?)`，current(g)、consumeMatchQuota(g)、exact(g,name,phone)、continuous(bindings) | 内部先验当前人再限流，精确匹配仅返回唯一绑定引用和是否同人。none、multiple、不可核验、MATCH_LIMIT 只供服务端判断。换号、重绑、注销须由权威源变更版本，任何不连续均拒绝 | 同上，替身覆盖。现有注册和资料导入没有权威证据，未开放真实资格 |
| C03 | identity + core `auth/personal.ts`、`auth/http.ts`、`http/bootstrap.ts`，PersonalPortal.actions 与 page | `/account` 登录后点“个人中心”到 `/?personal`。只有精确页面和已声明资产放行。未登录 401、伪造或跨站 403，错误后重新验权 | 同上，独立处理器。企业页面和正式 12 个处理器未合入 |
| C04 | identity + core `data/provisioning.ts`，link(person)、`account.inspect(g,receipt)`、`tx.revoke()` | 计划内账号和人员在租户内各自唯一，按 revision 暂停或解除。STALE_MEMBER 需重查。跨租户独立 | `test/public-commands.mjs`，两条绑定、重复调用、撤权与回滚 |
| C05 | core `access/tenant-access.ts`，`tenantAccess(verify,data,source).organizations(g)`、`route(g,tenant,action,post,execute)` | 每次从可信候选中唯一定位，再验终态、成员、企业、部门、任职、动作、范围和两版本。详情用 detail。ACCESS_DENIED 时不复用旧缓存。execute 只得本次冻结范围 | 同上，双租户并发、越权岗位、旧链接。真实候选索引和按租户适配器待装配 |
| C06 | core `data/data.module.ts`、`data/account-commands.ts`，`openAccountCommands(owner,options,policy)`、`ModuleData.account` | 见参与矩阵。无配置时 undefined。保留旧账号和岗位接口 | `test/workspace.test.mjs` 旧契约与 `test/public-commands.mjs` 新契约，限制见上 |
| C07 | core `data/provisioning.ts`、`data/account-commands.ts`，`lookup(g,key)`、`tx.tenant` | 申请、资源键、代次、摘要、租户、主体全匹配并核验原回执。缺权威引用报 RESOURCE_UNKNOWN，失配禁止重建。组织初始化一次生效 | 同上。tenant、companyId/organizationVersion、members 中的两条 ref 对应旧四类引用，企业按计划中的 person 分辨角色 |
| C08 | core `access/tenant-access.ts`、`data/provisioning.ts`，`source.terminal(receipt)`、`gate(g,receipt)` | 只接受 active 且完整回执一致。缺提供方、unknown、inactive、代次失配均拒绝。人员走 route，任务与事件走 gate，缓存不得替代校验 | 同上，终态为替身。当前旧端单租户路径不用于新租户，正式目录、管理、岗位、缓存、任务、事件接入前保持关闭 |

### 服务端类型与调用边界

| 文件 | 企业项目需对齐的类型 |
| --- | --- |
| `auth/grants.ts` | Grant 由服务端签发，含 origin、id、trace、purpose、requestId，按场景含 site、revision、target、generation。只在本次回调有效 |
| `data/account-commands.ts` | RegistryPolicy 的 verify(g)、authorize(g,requestKey)、revalidate(g,version,bindings)、existing(g,normalizedKey)、now()。Permit 含 version、rules，可限缩 deadline、versions、plan、change 或 inspect。每个 rule 绑定模型对象和 allow(action,id,values) |
| `data/provisioning.ts` | ResourceKey 由 application、generation、resourceKey、planDigest、tenant、companyId 组成。ProvisionPlan 另含 credit、organization 和 links。每个 Link 含 account、person、binding |
| `data/provisioning.ts` | Receipt 在 ResourceKey 上增加 custodian、ref、members、organizationVersion、authorizationVersion。成员另带 ref、revision。Change 指定 receipt、ref、revision 与 paused 或 removed。lookup 查历史资源，inspect 查各关联状态，二者均不可单独作为访问许可 |
| `access/tenant-access.ts` | DirectorySource.resolve 返回 tenant、companyId、department、post、person、action、range、authorizationVersion、organizationVersion。按动作核验，不能从管理范围推导经营读权 |

### 企业装配顺序

1. 宿主创建唯一 authority，传 `authority.verify` 给 RegistryPolicy，提供 authorize、revalidate、now、existing。授权器按 grant 的 origin、purpose、id、site、requestId、target、generation 和稳定业务键查服务端政策，返回 Permit。rules 按模型对象、动作、行 ID 和列值限制，创建时必须校验办理人。version 包含策略和对象范围版本，versions 包含双方权威绑定版本，revalidate 必须验证全部有效。只在核准开通时给 plan，查证时由服务端按资源键给 inspect 原回执，撤权时只给 change。不可接受客户端计划、授权证据或任职。
2. 以固定 owner、共用登记库、私有模型及 principal/expiresAt、租户模型清单调用 openAccountCommands。把返回值作为 PlatformOptions.accountCommands 传给 startServer，停机等待 close。企业功能用 `FeatureDataModule.forFeature(import.meta.url)` 注入 ModuleData，owner 从目录派生。面向业务只传 account 和 verify。不要将登记库模型混入普通租户模型发现清单。
3. 在 startServer 第四参数的 portal 传 authority、actions 和已部署的 page.assets。仅企业站及已配置单站同源，保留 Host、Origin、JSON、X-BP-Request=1、no-store、服务端 trace 和 requestId。只注册 POST `/api/enterprise/onboarding/` 下的 home、apply、receipt、history、copy、invitation、decide、decision-receipt、messages、read、organizations、organization。每个 handler(g,input) 独立校验 DTO、归属、动作及回执键。不重复注册相同 Nest 路由，不用旧 /api actor。生产需由有启动装配权限的宿主接线，当前 server.ts 只读且默认未配置。
4. 企业提供 DirectorySource.candidates、terminal、resolve、continuous。终态查询返回 `{state:'active',receipt}` 或拒绝态，必须核对企业自身开通记录。按当前岗位授权的 SDK 客户端执行经营操作，禁止按管理权推算取数权。旧企业只采用独立可信映射，无失败降级。业务负责原申请、邀请、到期、消息和可靠任务，不可在事务回调里外发。

## 外部服务

核对范围为本次本地工作树和隔离验证环境。没有可核验的正式联调环境或供应商授权。配置通过部署方的安全配置渠道注入，未确认的配置项不编造。

| 项目 | 现状与责任方 |
| --- | --- |
| 实名 | identity 复用会话和账号。权威实名源、跨重绑连续版本、生产限频待身份服务提供。BP_REGISTER_MODE 和 BP_DOCUMENT_KEY 仅为现有测试注册相关项 |
| X01 | 未发现天眼查正式提供方或已授权环境。由企业业务与供应商提供登记查询，未核实的结果不得放行 |
| X02 | 现有注册页为 test-v1，缺正式协议和隐私政策 HTTPS 地址及版本。由产品、法务与企业项目提供 |
| X03 | 现有企业消息为岗位收件箱，缺无岗本人收件、已展示 ID 约束与按稳定键查证的服务。企业消息负责人回接 |
| X04 | 未发现正式建群、补资料、去重投递和告警提供方。服务方与运维配合，核心提交后执行 |
| X05 | 任务和运维授权有接口，生产授权、重放审批、告警与联调环境未确认。运维与企业核对 X03–X05 最终分工 |

## 迁移、切换与恢复

- 新增 `data/registry-models.ts` 三个 Schema SDK V1 模型，均顶层 classification=private，无 reporting。tenant_binding 保存初始资源与授权证明，member_binding 维护账号到人员的唯一关联和撤权版本，access_audit 保存最少的公共操作结果。它们属于公共登记能力，随受控 owner 在共享登记库注册。建企前没有可用岗位，岗位事项不能提供租户级唯一和跨租户身份校验。没有平行账号、企业申请或经营模型。
- 停写并在同一时间点备份登记库、租户及账号数据。先在副本用 mode=apply 追加迁移，关闭，再用 verify 重开检查，核对旧账号、原授权和模型差异。生产只用 verify。运行环境项 DATABASE_URL、BP_TENANT、BP_ORIGIN、BP_SITE_IAM 走现有部署渠道，测试仅用 PG_TEST_URL 和派生的 BP_ACCOUNT_TEST_URL。
- 完成数据平台缺口、实名、企业终态与权限回接后，在隔离环境联合验证再切换。出现提前放权、跨租户泄露或部分提交，停用 portal、accountCommands 和新任务，保留审计与原键，核对实际提交状态。开放前可恢复一致性备份和旧版本，开放后优先追加修复，不反向删表或补偿删租户。在途申请和任务由企业项目处理。

## P0 验收证据与剩余责任

下表说明新增断言能证明的范围。各环境的实际执行结果见末尾验证记录。两个原始问题在修改前使用同一组 SQLite 用例均报 `Missing expected rejection`，修复后通过。新增的权限查询期间终态失效用例也经历了先失败、再修复通过的过程。

| 用例 | 公共项目独立断言 | 仍需验证或提供 |
| --- | --- | --- |
| T01 回放 | 仅在回调指定两个截止时间和成员绑定，重开后分别测试到期边界、换绑、当前授权失效、收窄期限。正常重试只执行一次，暂停后不返回原开通结果 | 身份服务的正式连续版本和注销联调。历史回执的本人查询由企业单独授权 |
| T02 异常 | 捕获行权限、模型、截止、版本冲突、嵌套调用、信用代码格式和条件写失败，重开后原行未变，原键可重试。R7 在新租户和授权写入后触发同类错误 | 企业自行捕获的业务异常必须按业务规则抛出 |
| T03 事务中撤权 | 事务内更换绑定后拒绝提交。HTTP 专项在写入暂停期间退出登录，恢复操作返回 401，重新登录查不到未提交标记 | 真实生产身份服务和与数据库提交间的最后时间窗口 |
| T04 同码竞争 | SDK 单写队列下两个主体使用大小写不同的同码、不同目标和业务键。HTTP 专项使用两个真实登录会话，测试适配器将冲突映射为 409。核对首次成功一次、冲突一次、同键重放不再创建 | 不覆盖并行数据库写连接、建企前跨入口在途和存量全局占用 |
| T05 时间 | 等队列跨截止后条件写回滚，等于截止时刻拒绝。occupied、registered、未知占用均不执行写回调 | 数据平台的权威时钟、实际数据库行锁等待和提交条件。当前时钟与查询由测试提供方注入 |
| T06 结果丢失 | 故意丢弃已提交的返回值，重开登记库后原键重放，检查回调计数、原引用、void 返回，同键异参与异人冲突 | 测试模拟丢弃响应，未切断生产网络、终止数据库或模拟断电 |
| T07 终态 | 缺提供方、查询异常、inactive、unknown、回执失配时不执行目录、详情、岗位、管理或缓存动作回调，任务 gate 拒绝。范围解析期间终态改变或撤权也拒绝 | 此处为公共路由动作和任务门禁，企业须在真实管理、岗位、缓存、任务和事件消费入口逐一接入并验权 |
| T08 隔离 | 其他 owner 不获 account。其他账号不能读取或修改标记、查看审计，跨租户替换回执字段或撤销他人关联失败，撤销 B 不影响 A | 企业真实对象权限和浏览器双标签页 |
| T09 回滚 | R1–R8 逐次重开核对，另用标记模拟待办、任务和回执。失败审计可查。R8 在成功审计写入后令 SDK 结果序列化失败，再用原键重试 | 没有直接遍历私表统计成功审计残留。企业真实任务、事件、通知、外部缓存及消息均未验收 |
| T10 版本 | 错误任务代次、过期成员版本、错组织或授权版本、错主体与资源证明、人员失配和绑定不连续均拒绝 | 企业还需验证旧开通任务、资源回收与新代次并存时的隔离 |

## 企业侧联合验收与放行

1. 公共改动尚在本地，先按本单核对类型和隔离接口。获得可核对的合入版本后，在保护企业项目未提交改动的前提下接入，复核四个模型的登记范围和一个正式提供方。不得用独立事务分步提交或补偿删除代替同一事务。
2. 数据平台核实事务内时钟、全局同码和条件提交。身份及运维团队提供可信实名、版本和正式授权。任何必需的校验缺失或不可用时，新写入继续关闭。
3. 企业项目补齐五类短事务、真实回执归属、未提交不可见、到期边界、相反决定竞争、任务重投和存量恢复。补资料、消息、建群及外部缓存更新全部在核心提交后执行，使用稳定键查证去重。禁止向个人开放任务表通用读写。
4. 企业在一次性 PostgreSQL、非特权浏览器和授权联调环境执行专项用例、01–28 验收和旧系统回归，附脱敏记录。按模块取得非作者审核并核对同一提交的三项 CI。本文不构成合并或上线批准。


## 验证记录与审批

以 2026-12-30 的工作树为准。验证使用 Node 24 和隔离副本。复现时先安装锁定依赖并运行构建，再执行下列命令。常规测试与专项测试分别计数，重复运行不累加。

| 命令 | 执行结果与证据范围 |
| --- | --- |
| `pnpm run check` | 8/8 任务通过，含 API 类型检查 |
| `pnpm run build` | 6/6 任务通过，复用构建缓存。公共示例也已通过服务器构建并被专项调用 |
| `pnpm test` | 8/8 任务通过，工作区 8 项通过。API 26 通过、1 跳过，SDK 89 通过、2 跳过。常规模式跳过三站账号和两项 SQLite 导入 PostgreSQL 场景 |
| `pnpm run test:api` | 26 通过、1 跳过，跳过项同上 |
| `pnpm run db:check` | 通过，普通模型清单为 enterprise.messages/message v3。公共登记库的三个私有模型另在专项按 apply、verify 重开核验 |
| `node test/public-commands.mjs --sqlite` | 4 组通过、0 跳过，覆盖 R1–R8、重开、回放、权限、竞争和失败后重试 |
| `pnpm run test:postgres` | 整改后整套通过，一次性 PostgreSQL 17、Node 24。包含项目原有数据库与账号回归、R1–R8、登录中断回滚、双会话同码争用、精确冲突码与 409、原键重试和权限复验 |
| `pnpm run test:ui:postgres` | 未执行。当前缺少非特权浏览器运行环境，HTTP 注入测试不覆盖浏览器点击、页面渲染和多标签切换 |

**执行记录**　首次进入数据库执行时，公共命令与个人入口合计 6 组，5 通过、1 失败。双会话冲突预期 409 实际 503。保留原 HTTP 断言，新增 SDK 事务外错误码完整匹配断言，修复后整套重跑，返回 `{"node":"24","paths":null,"script":"test:postgres","status":"passed"}`。最终结果为脚本级记录，不据此推算全库用例总数。前期排队超时未执行的轮次不计入测试结果。

在非特权 Linux x64 测试机上可用 `bash .github/scripts/with-postgres.sh pnpm run test:postgres` 创建一次性 PostgreSQL 并运行项目专项。由 `test/site-postgres.mjs` 创建独立账号验证库，自动执行 `test/public-commands.mjs` 和 `test/personal-access.mjs`。不要把专项指向生产库。实测范围受上文 T01–T10 限制。

**审查状态**　尚无本次改动对应的 CI 提交 SHA。bp-check、bp-postgres、bp-ui 均未核对，core 和 identity 仍需非作者负责人独立审核。旧账号与授权需结合正式数据副本演练升级与恢复，未执行生产切换。

### 复测文件校验

以下 SHA-256 用于比对本轮工作树的实现和测试文件，不能替代合入提交号。

```text
5cc7960711e656bbc5bcf98224187074a052a9863af3b8ff55c9757c2478cfb7  apps/api/account/app.js
6f3ca32b391da3da9b48fc6a50b1a5ebbaa3805e5f95418ce5369164cfd817ef  apps/api/src/auth/http.ts
6565837e5eda409c164352ae0bfacf73c52fcf567ebe129a30b71cb278668cdf  apps/api/src/data/data.module.ts
90713fa92e521a9213af20b925f6bdfa144bd32e5d872ccf1562ef761524cef9  apps/api/src/data/local.adapter.ts
ceb5ca80fa0eba0561c3bc6c05a9c093f2fd9257462f6b68c8331b8c9052fc59  apps/api/src/data/ports.ts
0d6ad465c68b01fbac6f0547699a7040cc8a1f390d06a14a7f47f7eeca11b8cc  apps/api/src/http/bootstrap.ts
ce00ddf8ce68f3ce9c730b3c332ee5d3fab4a513d2d82e6241c4f0631d44d327  test/site-postgres.mjs
da90536c4b246661f50f6dcd70755b8942094187522b38a454cc88e4de556af3  apps/api/examples/account-commands.ts
af03a2712b98ffa003a1ab4b217a74f905df36647350f1babc948cdec81a0f4a  apps/api/src/access/tenant-access.ts
46f4f6568a96c3bb6fd8ec21a1c941ffb36b1c78ccbe8827588eaae6a83b3735  apps/api/src/auth/grants.ts
a065ea8788449ed09fb962cc3c1cce3f02a5c96417efc48f6f08375fe950ae10  apps/api/src/auth/personal.ts
b631707e677d23e1e0c80d57d0862323ee7e7a8fed7792996333071228d8f7ba  apps/api/src/auth/verified.ts
99c4d641675efe903a0f5e07257ce8934245fcdc2350c2cc95a65d4c59618d0f  apps/api/src/data/account-commands.ts
a94569b12ffc5d5f875ed4fa693aeb577af711244a1224e65c0e74f0beadcd29  apps/api/src/data/command-guard.ts
daa79f3a915fa01157c194e76b48a8befbea61cb0bc9dda60fc75258fd524001  apps/api/src/data/provisioning.ts
2509e6d4976c8e014ca69ff9f941d512f31ca6be4bd50d90d6ef4a9a598c0b93  apps/api/src/data/registry-models.ts
970e8bad7e5049d51642123dec1692f389c77e5f677a9f9917b3f9fa41f54b78  test/personal-access.mjs
d6f6ba9c18e3282ffc128eca13f5c6c474dd700ba8262494509c98d1e7ef86d1  test/public-commands.mjs
11543540443c0bcd1c344980e3a1f45664bb8f4ae72d048980fd3a7c9121a4bc  test/registry-fixture.mjs
```
