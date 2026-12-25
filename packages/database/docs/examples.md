# 示例与测试索引

[返回首页](../README.md) · [SDK 接入](sdk.md) · [开发指南](development.md)

使用 Node.js 24，在 BusinessPlatform 根目录执行 `pnpm install --frozen-lockfile`，再进入 `packages/database` 执行下列命令。以下用例使用虚构数据。请勿将早期实验库或线上业务库作为启动目录。

## 组织数组与运营数据

| 要验证的问题 | 命令 | 代码与结果 |
| --- | --- | --- |
| 调整数元后，旧数据怎样继续汇总 | `pnpm run demo:sdk` | [独立调用](../examples/sdk.mjs) · [版本测试](../test/sdk.test.mjs) |
| 人员、任职、引用与业务数据如何组合 | `pnpm run test:sdk` | [基础数组测试](../test/base-arrays.test.mjs) · [事件与恢复测试](../test/events.test.mjs) |
| 不依赖单据，怎样记录清点、见证或投入时长 | `pnpm run demo:facts` | [设计](facts.md) · [组织配置](../examples/fact-organization.mjs) · [结果](../evidence/facts.md) · [测试](../test/facts.test.mjs) |
| 一笔款项如何从申请追到实付 | `pnpm run demo:payment` | [设计](operations.md) · [示例](../examples/payment.mjs) · [结果](../evidence/payment.md) · [测试](../test/operations.test.mjs) |
| 如何换分组、筛选条件，追溯明细 | `pnpm run explore` | [取数步骤](facts.md) · [查询方案](../examples/questions.json) |

用 `pnpm run demo:facts --plan examples/questions.json` 执行自定义查询。用 `pnpm run test:p0` 验证独立记录和款项场景，核对 6 次独立动作与 4 次款项办理。核心写入和查询实现在 [数据服务](../data/service.mjs)，业务系统通过 [SDK 入口](../sdk.mjs) 接入。

## 旧表单与跨企业样例

这些场景使用仓库内部接口。业务平台当前可调用的功能以 [SDK 声明](../sdk.d.mts) 为准。

| 命令 | 验收重点 |
| --- | --- |
| `pnpm run demo:org` | [三家企业示例](../examples/collaboration.mjs)验证兼岗、交接、集团内申请和独立供应商送货。签名报文本地传递，收料由 12 件更正为 16 件，撤销后归零。详见[设计与验收](organization.md)，专项测试用 `pnpm run test:org` |
| `pnpm run demo` | [收文与加班示例](../examples/run.mjs)验证登记和批示共用标题、加班从 120 分钟更正为 135 分钟、撤销及调岗重算。[集成测试](../test/layer.test.mjs)覆盖失败场景 |
| `pnpm run legacy:check` | [只读检查](../examples/inspect.mjs)三条虚构输入。两条组成同一份收文的两个版本，一条仅引用，得到一条当前记录。见[迁移测试](../test/legacy.test.mjs) |

旧表单通过 `describe`、`list`、`read`、`execute` 读写。相关实现包括[对象目录](../data/catalog.mjs)、[表单绑定](../data/forms.mjs)、[业务命令](../business.mjs)、[加班事件消费](../consume.mjs)和[报表](../data/reporting.mjs)。新版 SDK 的[平台事件](../data/operations/events.mjs)使用独立的日志和订阅进度。

## 回归与性能

`pnpm test` 依次执行基础业务、历史重算和数据层测试。`pnpm run test:layer` 只执行数据层测试。`pnpm run bench` 单独运行大样本性能实验。历史测量范围见[第一阶段](../phase1.md)和[第二阶段与性能基线](../validation.md)。
