# BusinessPlatform 架构知识库

[开发与审核入口](../../AGENTS.md) · [产品原则](principles.md) · [数据模型](data-model.md) · [边界](boundaries.md) · [决策记录](decisions/README.md) · [审核规范](review.md)

**先问一笔数从哪里来。** 共效社先确定哪些数元有关系，公务侯决定产品能用的范围，企业分配到岗位。人任职后执行动作，管理者在授权范围内追溯和重新组合。在任何一个入口看到同一个“金额”，都要区分申请、核定和实付。

## 现行结构

以下按 `main` 的 `d0c0b7f` 建立基线。后续以目标提交的代码、用例和生效决策校准。图中三个站点共用一个 NestJS 模块化单体，LoopForge 的五个项目是仓库分工。

```mermaid
flowchart TD
  A["共效社 · 标准和上限"] -->|版本与授权| B["公务侯 · 采用与收窄"]
  B -->|版本与授权| C["企业 · 组织和岗位配置"]
  C --> P["岗位任职与动作权限"]
  D["员工办理"] --> I["服务端核验身份与范围"]
  M["管理者取数"] --> I
  P --> I
  I --> W["登记或事项"]
  I --> F["模块仓库"]
  I --> Q["授权查询"]
  W --> S["Data SDK · ObjectStack"]
  F --> S
  Q --> S
  S --> T["PostgreSQL 租户 schema 或 SQLite 文件"]
  T --> H["按发生时的组织和版本追溯"]
```

图上方是配置关系，图下方是运行路径。上级授权只传递配置和许可范围。用户能否查到某一行仍由服务端按当前身份判断。具体 HTTP 路由、适配器、请求上下文、事件进度见[架构与接口](../architecture.md)。

## 从问题走到证据

| 要解决的问题 | 先看 | 在哪里核对 |
| --- | --- | --- |
| 谁决定一个岗位能用什么数组 | [原则 BP-02、03](principles.md)与[授权决策](decisions/0002-authorization.md) | [资源授权](../../packages/database/data/operations/resources.mjs)、[岗位权限](../../apps/api/src/access/access.module.ts) |
| 能否只用配置交付一项新业务 | [建模选择](decisions/0001-business-model.md) | [请假模板](../../apps/platform-admin/src/templates/leave.json)、[事项执行](../../packages/database/data/operations/workflow.mjs) |
| 改字段、改金额、调岗位后怎样回查 | [数据模型](data-model.md)、[历史决策](decisions/0003-history.md) | [库存验收](../inventory-history.md)、[组织测试](../../packages/database/test/organization.test.mjs) |
| 模块独立建表后如何统一取数 | [模块建表](../module-data.md)、[消息口径](../message-reports.md) | [消息模型](../../apps/api/src/modules/enterprise/messages/schemas/message.schema.ts)、[调岗用例](../../apps/api/test/enterprise/message-reports.test.ts) |
| 哪些是开发权限，哪些是数据权限 | [模块边界](boundaries.md)、[账号说明](../accounts.md) | [依赖约束测试](../../apps/api/test/boundaries.test.ts)、[账号隔离测试](../../apps/api/test/accounts.test.ts) |
| 如何让新 Agent 独立审核 | [审核流程](review.md)、[验收矩阵](acceptance.md) | [可粘贴的审核指令](loopforge-review.md)、[PR 模板](../../.github/pull_request_template.md) |

## 容易误判的现状

| 范围 | 当前能证明的能力 | 仍需单独决策或验证 |
| --- | --- | --- |
| 数组下沉 | 继承数组逐级授权、企业发布到岗位。组织策略在编译时校验上级范围。兼容企业本地数组，保留 `res_` 边界 | 不能据此宣称所有存量数组都经三级发布，或各部门已具备独立逐级分发后台 |
| 人岗关系 | 任职可变，组织变更有版本。个人收件箱按人隔离，岗位办理按有效任职控制 | 职责描述本身不授予权限。个人助手和岗位技能如何继承尚需业务决策 |
| 经营取数 | SDK 支持多种粒度。企业端的模块报表要求同一 `report.key`，按允许的维度、计数与指标组合 | 任意数组自由联表、任意历史指标在线配置及跨租户查询均不能据此推定 |
| 部署与交换 | 单进程订阅、租户隔离、三级配置授权。[旧表单验证路径](../../packages/database/docs/organization.md)另有集团借用和单行物料交换实验 | 三端尚未交付通用跨企业岗位协议。新增交换先定义双方授权、用途、字段、次数、期限、撤销及审计。分布式事件总线和多写实例也未纳入现行部署 |

**维护方法**　产品意图写入原则，技术取舍写入 ADR，接口细节保留在原指南，验证条件进入验收矩阵和测试。出现差异时分别记录“产品要求、代码现状、验证结果”，以实际证据判定影响。配置清单无法证明某个线上项目已经应用配置。
