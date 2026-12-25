# 后续开发指南

文中命令在 `packages/database` 目录执行，依赖在工作区根目录统一安装。

[首页](../README.md) · [新旧对照](legacy-map.md) · [数据层设计](architecture.md)

先跑 `pnpm run demo` 看业务过程，再打开 [examples/run.mjs](../examples/run.mjs) 对照。页面层只需要关心发布定义、列表、详情和命令。数据服务使用 Node.js 模块接口。本地试用页只供虚构样本演示。

## 新增业务数组

先判断一次操作能否独立成立。若能，优先用[岗位独立记录和自由组合](facts.md)，声明数元、动作、授权后即可写入。管理者增加问题时，先修改查询方案。若后续动作需要校验前序状态或补正已有值，再增加专用命令。

先明确数组责任位置和业务数元，再定义动作、可发生的变化和授权路径。参考[从组织地址找回一笔款项](operations.md)及[可执行的组织配置](../examples/payment-organization.mjs)。下文说明已有表单和报表的扩展方式。

## 1. 先选改动层次

| 需求 | 首先修改 | 需要验证 |
| --- | --- | --- |
| “文件名称”在审批时改成“来文标题” | [forms.mjs](../data/forms.mjs) 的 `view('title', '来文标题')` | 旧记录、业务键和统计口径不变 |
| 某家单位增加“归档室” | 该租户受控启动配置 `extra: { x_room: '归档室' }` | 可选文本，只出现在获准入口，其他租户拒绝该键 |
| 全部单位新增“来文单位” | [catalog.mjs](../data/catalog.mjs) 的 `MAIL` 对象和需要它的控件 | 先加可空列。原登记表新增 `sender: edit('sender', { optional: true })`，批示表加 `sender: view('sender')`。重启后验证旧单可读 |
| 新增资料复核岗 | 复用 `mail.review` 的只读绑定，给新岗位独立的表单键 | 只读入口不允许 `execute`，不能因隐藏输入框就放开提交 |
| 新增签收、作废或费用报销 | 新的业务命令和状态转换，必要时增加主单、明细对象 | 明确何时生效、谁有权操作、是否产生新业务版本，补事务失败测试 |
| 新增月度指标 | [口径 SQL](../phase2/rollup.sql) 或独立消费模块 | 确认权威来源和粒度，先独立汇总，再组合，不重复累计 |

## 2. 对接表单

新业务优先使用[组织和职责授权模式](organization.md)。传入受信任的组织配置，服务端根据 `activePosts` 和当前有效岗位生成 `menu`。业务客户端只提交表单命令。为每张表单单独声明可读、可写字段、授权范围和操作。下方旧角色示例用于复现早期验证。

下面的身份对象模拟服务端已验证的用户。接入实际系统时，先从登录会话取用户、租户和当前岗位，再由服务端构造 `actor`。前端只提交命令参数。不要向页面暴露数据库句柄、整套服务对象或管理员方法。

```js
import { openDataLayer } from './data/service.mjs';

const app = await openDataLayer({
  directory: './local-data',
  tenant: 'sample',
  extra: { x_room: '归档室' },
});
const clerk = { tenant: 'sample', userId: 'u1', role: 'clerk' };
const director = { tenant: 'sample', userId: 'u2', role: 'director' };

try {
  const form = app.describe(clerk, 'mail.register');
  const letter = await app.execute(clerk, {
    requestId: 'register-042',
    form: form.key,
    release: form.release,
    values: { number: 'IN-042', subject: '四月值班安排', x_room: '南区' },
  });
  const current = await app.read(director, 'mail.sign', letter.id);
  const signed = await app.execute(director, {
    requestId: 'sign-042',
    form: 'mail.sign',
    release: current.release,
    id: current.id,
    expectedVersion: current.rowVersion,
    values: { opinion: '交办公室办理' },
  });
  console.log(await app.read(director, 'mail.sign', signed.id, 1));
  console.log(await app.list(director, 'mail.sign', { limit: 20 }));
} finally {
  await app.close();
}
```

| 调用 | 输入与返回 | 使用规则 |
| --- | --- | --- |
| `describe(actor, key)` | 返回当前绑定、读写标记、关联和 `release` | 打开页面时读取。界面可以自行排版，提交时带回这次读取的摘要 |
| `list(actor, key, {limit, after})` | 返回 `rows` 和 `next`。默认 20，范围 1–100 | 下一页把非空 `next` 原样作为 `after`。不接受客户端任意查询表达式，列表只含主对象投影 |
| `read(actor, key, id, atVersion?)` | 返回 `id`、`rowVersion`、当前表单 `release`、写入时 `savedWith` 和 `values` | 不传版本读取当前值。传版本只读历史，仍按当前权限裁剪。编辑时重新读取当前版 |
| `execute(actor, cmd)` | 成功返回 `{ id, rowVersion }` | 新建不传目标 ID 或版本。更新必须带两者。`requestId` 在租户内唯一，1–48 位英数字、下划线或短横线 |

每次用户确认生成一个请求号。超时后原样重试，包括当时的版本和请求号。已成功的同一请求返回原回执，不能把它当作最新详情。新内容必须换请求号。不要在提交前自动取新摘要覆盖用户最初看到的表单版本。

### 兼容模式的角色和动作

| 表单键 | 可信角色 | 数据范围 | 允许输入 |
| --- | --- | --- | --- |
| `mail.register` | `clerk` | 租户 | 登记号 `number`、标题 `subject`、已启用的可选扩展 |
| `mail.sign` | `director` | 租户 | `opinion`，其余字段只读 |
| `mail.review` | `auditor` | 租户 | 无 |
| `ot.apply` | `employee` | `actor.employeeId` 本人 | 单号、1–100 行工作日与申请时长，员工及部门由服务端确定 |
| `ot.approve` | `manager` | `actor.department` 与提交部门一致 | 待审单全部明细的行号和核定时长 |
| `ot.correct` | `manager` | 同上 | 已核定单全部明细的行号和新核定时长 |
| `ot.cancel` | `manager` | 同上 | 已核定单，传 `values: {}` |
| `ot.review` | `hr` | 租户 | 无 |

申请端的 `items` 每行传 `{ day: '2026-04-15', requested: { amount: 1.5, unit: 'h' } }`。核定端按读取的行号传 `{ line: 'OT-1-001', approved: { amount: 90, unit: 'min' } }`。读出时为整数分钟。核定时长必须大于零，每行不超过 1,440 分钟且不超过申请。待审行的 0 只作初始值。本版没有部分撤销、零核定、拒绝或逐行增删动作，新增规则前先明确业务语义。

### 失败时怎么办

| 错误 | 页面或服务应做什么 |
| --- | --- |
| `STALE_FORM` | 重新获取控件和约束，让用户核对未提交内容，不直接替换摘要重试 |
| `STALE_RECORD` | 重新读取当前记录，对比用户改动后重新确认，禁止静默覆盖 |
| `REQUEST_CONFLICT / DUPLICATE_NUMBER` | 检查请求号复用或业务编号重复。先核对已保存记录 |
| `FORBIDDEN / READ_ONLY / NOT_WRITABLE` | 拒绝请求，核对岗位和字段绑定。对外避免泄露记录是否存在和内部断言详情 |
| `LINE_MISMATCH / OVER_REQUESTED / INVALID_TRANSITION` | 回显行号和当前状态供核对。不通过修改排序或跳过审批绕开 |
| `EVENTS_PENDING / UNASSIGNED_EMPLOYEE / UNKNOWN_EVENT_CLOCK` | 暂停发布，补足投递或主数据。不要用当前部门、今天或零值代填 |

## 3. 新业务如何开发

以“差旅报销”为下一项开发练习，以下为设计步骤，当前代码未包含报销功能。

1. **写清一行代表什么。** 报销单头每单一条，费用明细每次实际消费一条。确定员工 ID、单号、稳定费用行号、费用发生日、费用承担部门和整数分。一个表单控件不能充当行号。
2. **定义对象与权限。** 在 [对象目录](../data/catalog.mjs) 声明字段与引用、唯一键和常用查询索引。增加数元时同时补物理类型、写入标准化、读取约定和边界测试。当前 `cents` 用于参考数据，表单输入金额还要在 `normalize` 增加明确的精度规则。
3. **发布岗位绑定。** 在 [表单目录](../data/forms.mjs) 明确 `object`、`version`、`role`、`scope`、`action` 和控件。根对象用 `head`，单值引用用 `person`，子明细用 `items`。当前实现只支持一组人员引用和一组明细，更复杂的关联要扩展解析器并补基数测试。
4. **选写入命令。** 只有简单单表、以 `name` 为业务键、无副作用时才复用 `create / patch`。绝不把状态和生效版本配置成通用可写字段。报销要新增专属命令，在 [服务事务](../data/service.mjs) 内使用同一 `tx`，不另开连接，不直接调用加班专用动作。
5. **声明消费契约。** 先决定费用确认、付款或过账哪个动作生效。事件要有租户、来源、契约版本、业务键、行号、修订号、发生日、知晓时刻与金额。当前待投递表引用加班单，消费者只识别加班契约和未标版本的旧样例。第二个领域上线前先给事件身份和消费唯一键加入来源域，迁移历史键或使用独立消费表，避免同号互相覆盖。
6. **定义报表。** 单独汇总已生效费用，明确是否按消费日还是过账日归期。撤销应保留原事件。与工时合并前统一粒度，不要直接连接两个明细表。
7. **提交测试。** 先补同号重试、第二行失败、越权和盘点用例，再接实际页面。代码评审应能用一份虚构数据从业务记录追到历史、事件和报表。

## 4. 后台任务与演进

- `provisionEmployee` 只用于受信任的人员初始化。`appendReference(kind, row)` 接收 `assignment`、`sale` 或 `payroll`，只追加。`day` 用业务日期，`knownAt` 用带毫秒的 UTC 时间，金额行必须有安全整数 `cents`。例子见 [集成测试](../test/layer.test.mjs)。
- `deliver(warehouse.apply, 50)` 发送一批，返回处理数。连续处理到返回 0。回调不可重入同一个业务服务队列。`replay()` 读取完整事件供恢复或对账，只适合小样本。要重建分析库，按原事件体逐个交给新消费库，核对每租户版本数和汇总后再换库。
- `reportAt(warehouse.connection, cutoff)` 使用本租户对应的消费库连接，重新读取参考数据并返回各部门月份汇总。调用方负责报表授权。不能把内部全量报表方法或 `warehouse.report()` 原样开放给浏览器。
- 增加可空列或改显示名时，保留已有字段键并更新版本。删字段、换单位、改类型、改变核定语义时，单独提交迁移及回退方案。[第二阶段兼容性实验](../phase2/catalog.mjs)不等于生产迁移工具。部署新模型前要在旧库副本核验。
- 早期实验数据没有表单修订或发布包，有的旧事件也没有投递状态。复现旧实验请运行原脚本。若要导入新服务，需先做完整备份、建立来源映射与基线修订、核对已消费的事件，再决定如何回填。不能直接修改旧文件冒充已迁移。

## 5. 合并前检查

- [ ] 同一业务记录在登记、办理和复核入口使用相同 ID。改别名不会丢值。
- [ ] 客户端无法替换租户、用户、角色、员工或行归属。隐藏字段、跨部门写入和旧版本提交均有失败测试。
- [ ] 相同请求重试不重复写，两个不同请求争用同一版本最多一个生效。主子数据、回执和事件共同回滚。
- [ ] 不同明细按稳定行号匹配。补录、更正、撤销、乱序和重复投递后可以对账，能回看原版。
- [ ] 核心列表有真实执行计划。性能报告写清数据量、筛选和排序、缓存、并发、采集与计算边界。
- [ ] 运行 `pnpm test`、`pnpm run demo`、`pnpm run legacy:check`。涉及分析 SQL 或列表路径时再运行 `pnpm run bench`。不要提交实际业务数据或本地生成的数据库。
