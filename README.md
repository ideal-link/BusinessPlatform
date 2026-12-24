# 公务云服务端数据 SDK · ObjectStack

**新项目接入**　使用 Node.js 24 的 ESM 包 `@ideal-link/database`。先执行 `npm ci --ignore-scripts` 和 `npm run demo:sdk`。[安装、业务调用与升级说明](docs/sdk.md) · [不依赖本仓库源码路径的示例](examples/sdk.mjs) · [TypeScript 接口](sdk.d.mts) · [版本与权限回归](test/sdk.test.mjs)。当前为私有开发包，保留原有验证工程。

服务端启动时调用 `await openDatabase(...)`，业务请求使用 `db.forActor(...)`。配置发布由服务端管理。数组授权沿企业、部门到岗位逐级收窄，职责仅用于说明。发布新定义会保留旧快照，原始记录可按当时版本解释。

**0.6.0 请求上下文与平台事件**　[服务端接入](docs/sdk.md#请求上下文与平台事件) · [事务、重放和消费测试](test/events.test.mjs)。每个写请求可带上企业、身份和跟踪编号。组织修订、配置发布及岗位动作均在原事务内追加事件。原有调用方式仍然有效。

**0.5.0 组织基础数组**　[管理命令、岗位权限、引用和跨数组统计](docs/sdk.md#组织也是数组) · [组织变更测试](test/base-arrays.test.mjs) · [业务平台演示](https://github.com/ideal-link/BusinessPlatform)。企业、部门、岗位、人员和任职通过组织命令维护，查询时与业务数组共用目录和取数接口。

先让岗位留下可以追溯的记录，管理者以后再决定如何组合。本轮 [P0 补充验证](evidence/facts.md) 用同一套数据服务记录 6 次独立动作和 4 次款项办理。清点和用时可以先于业务单据产生。原有[一笔材料款](evidence/payment.md)继续执行审批和金额校验。

**直接试用**　安装依赖后运行 `npm run explore`，打开终端给出的本地地址。勾选清点、投入和实付，换分组、只挑两条记录试算，再点击分组名追到原始动作。详见[操作步骤和数据架构](docs/facts.md)。

| 你要解决的问题 | 从这里开始 |
| --- | --- |
| 如何在没有流程和单据时写入，怎样让管理者自己换问题 | [设计与验收](docs/facts.md) · [组织配置](examples/fact-organization.mjs) · [组合查询](examples/questions.json) · [自动验证](test/facts.test.mjs) |
| 款项数组从定义、分配、写入到取数如何实现 | [P0 设计和接口](docs/operations.md) · [四岗办理演示](examples/payment.mjs) · [自动验证](test/operations.test.mjs) |
| 旧表单如何按职责分配，集团如何借用字段，跨企业如何签收单据 | [设计、接入与验收](docs/organization.md) · [三家企业示例](examples/collaboration.mjs) |
| 原来的数组、数元、标签、表单工厂分别去了哪里 | [新旧设计逐项对照与迁移规则](docs/legacy-map.md) |
| 哪些数据存到哪里，为什么要区分业务查询与经营分析 | [数据层设计、关系图与职责](docs/architecture.md) |
| 如何增加字段、岗位表单、业务对象和指标 | [开发指南与验收清单](docs/development.md) |
| 想看真实调用及失败场景 | [完整示例](examples/run.mjs) · [集成测试](test/layer.test.mjs) · [迁移测试](test/legacy.test.mjs) |
| 要复核前两轮的选择和性能数字 | [第一阶段](phase1.md) · [第二阶段与性能基线](validation.md) |

## 本地运行

使用 Node.js 24 和 npm，在仓库根目录执行。已在 Linux x64、Node.js 24.24.0 验证。示例使用虚构记录和临时数据库，不需要接入现有系统。

```bash
npm ci --ignore-scripts --no-audit --no-fund
npm run demo:facts
npm run demo:payment
npm run demo:org
npm run demo
npm run legacy:check
npm test
```

- `npm run demo:facts` 查看独立清点、见证、投入时长和款项如何汇总。用 `npm run demo:facts -- --plan examples/questions.json` 执行自定义组合。
- `npm run demo:payment` 查看 10,000 元申请、9,600 元核定和实付的完整记录，验证项目转隶、换人、撤权和回查。用 `npm run test:p0` 运行专项测试并核对验收记录。
- `npm run demo:org` 验证甲乙项目兼岗与交接、同集团申请数组和标签、独立供应商送货。收料统计从 12 件更正为 16 件，撤销后归零。用 `npm run test:org` 单独验证。
- `npm run demo` 先登记收文再批示，复核时看到同一个标题。随后加班单核定为 120 分钟，更正为 135 分钟，撤销后汇总为空。调岗补录让原来 A 部门的 120 分钟变为 A 部门 90 分钟、B 部门 30 分钟，回查原版本仍能看到核定值。
- `npm run legacy:check` 只读检查三条虚构输入。两条组成同一份收文的两个版本，一条仅引用，得到一条当前记录。
- `npm test` 串行运行基础业务、历史重算和新数据层测试。只改新接口时可先运行 `npm run test:layer`。性能实验另用 `npm run bench`，不会随功能测试创建千万行样本。

## 开发入口

[openDataLayer](data/service.mjs) 在组织模式下用 `baseArrays` 和 `arrayDirectory` 找到组织、职责和可用数组。用 `recordFact` 记录[独立动作](docs/facts.md)，用 `operate` 办理[有状态的款项](docs/operations.md)。用 `queryRows` 选明细、`combine` 汇总计算、`listOperations` 回查原始动作。

原有表单通过同一服务调用 `describe`、`list`、`read`、`execute`。启用组织配置后，服务端用认证身份和所选岗位匹配有效任职，按职责生成菜单、字段权限和数据范围。收文登记与批示展示了普通表单如何复用对象。加班展示了带明细、状态流转、事件和经营统计的业务。

[对象目录](data/catalog.mjs) 管字段和引用，[表单绑定](data/forms.mjs) 管各入口可见、可写范围，[业务命令](business.mjs) 管核定与撤销，[事件消费](consume.mjs) 和 [报表](data/reporting.mjs) 管分析。页面无需各自实现数据同步。

**范围**　这是可运行的开发基线。当前每租户一个 SQLite WASM 文件、单进程串行处理，DuckDB 用于分析验证。示例组织和任职由服务端配置，跨企业签名报文在本地传递。未交付可视化设计器、登录系统、生产集群或存量数据导入。不要将早期实验库或在线业务库直接作为本版启动目录。
