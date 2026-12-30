# 场景验收与证据索引

[审核流程](review.md) · [产品原则](principles.md) · [工作流](../../.github/workflows/regression.yml)

按差异和依赖选择行。每行给出需要核实的行为和证据起点，测试文件名本身不能证明每一项已覆盖。未覆盖的条件需补用例或说明缺口。

| 触发范围 | 成功样例 | 必测反例或不变量 | 证据起点 |
| --- | --- | --- | --- |
| 数元、继承或三级资源 | 标准、产品、企业各加一个必填项，岗位可用 | 只发布不授权、跨级扩权、版本冲突、上级撤权、旧单回看、绕过继承入口 | [资源](../../packages/database/test/resources.test.mjs) · [款项流程](../payment.md) |
| 组织、兼岗或交接 | 新任按新权限办理，原动作保留原人原岗 | 离岗后旧请求被拒，另一岗位不混权，私人收件箱不随岗位移交 | [组织](../../packages/database/test/organization.test.mjs) · [消息](../../apps/api/test/enterprise/messages.test.ts) |
| 岗位登记与经营查询 | 无单号也能登记，管理员按授权组织路径查数 | 只写数元不能借筛选、分组或计数读回，试算不写入 | [登记与组合](../../packages/database/test/facts.test.mjs) |
| 款项与事项共用逻辑 | 申请 10,000 元、核定 9,600 元、复核、实付，1 笔 4 动作 | 重复请求不双记，复核不复制金额，实付 960,000 分，受限凭证不泄漏 | [事项与款项](../../packages/database/test/operations.test.mjs) · [三端流程](../../test/payment.mjs) |
| 新事项模板 | 请假 3 天批 2 天再销假，1 单 3 动作，配置即可交付 | 批 4 天失败，驳回不计批准天数，无权岗看不到 | [请假验收](../matters.md) · [企业接口](../../apps/api/test/enterprise/catalog.test.ts) |
| 模块建表、分类、历史 | 库存 9 改 14，原值 9、现值 14、两次经办可核对 | 漏 `amount_cents` 被拒，未变金额不重写，冲突和回滚无残留，历史未知不补造 | [分类](../../packages/database/test/classification.test.mjs) · [库存](../../packages/database/test/inventory.test.mjs) · [迁移](../../packages/database/test/schema.test.mjs) |
| 消息聚合与明细 | 原部门投递 2 条、已读 1 条，50%。调岗后首次阅读归新部门 | 重读不重计，低于最少人数不展示，统计岗无明细与历史，撤权后翻页被拒，正文和人员标识不外泄 | [调岗用例](../../apps/api/test/enterprise/message-reports.test.ts) · [口径](../message-reports.md) |
| 会话、站点或角色 | 真实账号只选择本人有效岗位 | 错站点、伪造身份、离岗、退出后的旧请求不得继续使用原权限 | [账号用例](../../apps/api/test/accounts.test.ts) · [执行说明](../loopforge.md#单独验证账号与站点隔离) |
| 端口、请求上下文、事件 | 新旧路由行为一致，已提交事件可重放 | 事务失败不通知，订阅重试不重复产生业务结果 | [HTTP](../../apps/api/test/http.test.ts) · [事件](../../packages/database/test/events.test.mjs) |
| 跨企业交换实验 | 接收物料 12 件，更正为 16 件，撤销后统计为 0 | 错误接收方、乱序、重复投递和字段撤权。不能把配置借用当作数据读取许可 | [实验边界](../../packages/database/docs/organization.md) · [交换测试](../../packages/database/test/organization.test.mjs) |
| 审核规则或工具 | 从可信基线读取规则，反向追查依赖 | 删除旧规则、跨模块移动、相似路径及旧基线缺失不能静默放行 | [审核工具用例](../../test/review-context.test.mjs) |

## 从仓库根运行

| 检查 | 实际命令与适用范围 |
| --- | --- |
| `bp-check` | `pnpm run check` 和 `pnpm test`。后者含工作区边界及知识库检查。可先运行 `node --test test/review-context.test.mjs` |
| `bp-postgres` | `bash .github/scripts/with-postgres.sh pnpm run test:postgres`，使用一次性 PostgreSQL 验证迁移、事务、隔离及接口 |
| `bp-ui` | 指定可运行的 `CHROME_PATH`，执行 `bash .github/scripts/with-postgres.sh pnpm run test:ui:postgres`。此处使用演示身份 |
| 账号隔离 | 按[单独验证账号与站点隔离](../loopforge.md#单独验证账号与站点隔离)初始化一次性账号库并设置 `BP_ACCOUNT_TEST_URL`，核对账号用例实际通过且跳过为 0 |
| 模型和迁移 | `pnpm run db:check` 和 `node packages/database/examples/inventory.mjs`。变更模型时还要在隔离副本按[升级指南](../module-data.md)查 `pnpm run db:diff` 并验证迁移、重启及旧数据 |
| 领域快查 | `pnpm run test:api`、`pnpm run test:database`、`pnpm run test:upgrade` 按需选用。`pnpm run test:p0` 不含全部模块分类和历史用例 |

本仓库的 GitHub Actions 按分支推送运行三项命名检查。本地成功只代表本地执行结果。查看任务 head SHA 对应的状态，区分跳过、未触发、运行中和失败。数据库测试使用一次性集群，禁止连接业务库。
