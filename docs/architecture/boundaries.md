# 模块边界与影响范围

[知识库](overview.md) · [模块、路径、负责人和检查的完整清单](../loopforge.md#模块与负责人) · [接口与工作区依赖](../architecture.md) · [审核流程](review.md)

**三个问题分开判断**　开发者能改哪些文件，由 LoopForge 实际授权决定。应用用户能看哪些数据，由服务端身份、任职和数据授权决定。审核要覆盖哪些影响，由完整差异、调用关系和依赖方共同决定。

## 按职责定位

| LoopForge 项目 | 入口和职责 | 不能替代的检查 |
| --- | --- | --- |
| 共效社 `platform` | [标准后台](../../apps/platform-admin/AGENTS.md)、本级契约、API 与测试 | 发布和授权分开，校验上限、继承兼容性和其他层级被拒 |
| 公务侯 `product` | [产品后台](../../apps/product-admin/AGENTS.md)、本级契约、API 与测试 | 继承版本和来源，扩展、动作及取数上限不能越过上级 |
| 企业业务 `enterprise` | [企业页面](../../apps/enterprise-web/AGENTS.md)、[企业模块](../../apps/api/src/modules/enterprise/AGENTS.md)、本级契约和测试 | 办理、取数与本人私有数据分别验权，模型升级与历史在本模块验证 |
| 公共能力 | [编辑器](../../packages/array-designer/AGENTS.md)、[共享契约](../../packages/contracts/AGENTS.md)、[服务端公共层](../../apps/api/AGENTS.md)、测试及构建 | 共享改动要验证所有受影响站点。`identity`、`core`、`build` 受保护 |
| 数据平台 `sdk` | [Data SDK](../../packages/database/AGENTS.md) | 受保护。维护组织策略、持久化、历史和查询，兼顾 SQLite 与 PostgreSQL |

一项业务可在本级站点、`apps/api/src/modules/<scope>`、`apps/api/test/<scope>` 和 `packages/contracts/src/<scope>` 内完成。父目录和聚合导出的授权单独判断。`docs/loopforge.md` 是路径与依赖清单的维护位置，真正生效的授权和负责人还需查 LoopForge。

## 沿调用路径审查

- 页面通过本级契约调用服务。浏览器禁止载入 NestJS、数据库驱动和 SDK 运行时代码。共享契约只做类型与接口约定。核对[工作区回归](../../test/workspace.test.mjs)。
- 静态 POST 路由、兼容 `POST /api` 和进程内调用汇入 [PlatformService](../../apps/api/src/platform.service.ts)。核对 DTO、读写标记、固定层级、请求排队、身份解析和结果过滤。写入路径必须经服务端做决定。
- 公共 [DataAdapter](../../apps/api/src/data/ports.ts) 隔离底层。业务模块用本级接口、受限客户端和本功能模型，禁止自行连接数据库或跨功能读取私表。账号服务维护独立 `bp_auth`，需按[账号说明](../accounts.md)检查。此例外不扩展到普通业务。
- [资源模块](../../apps/api/src/resources/resources.module.ts)控制下发，[组织模块](../../apps/api/src/modules/enterprise/organization/organization.module.ts)管理组织命令。检查变更是否预览与执行一致、旧修订是否被拒、权限收窄是否即时生效。
- [依赖约束测试](../../apps/api/test/boundaries.test.ts)能检查部分非法导入，仍需跟踪响应、日志、实际行级过滤和数据写入。业务含义和权限效果无法只靠路径检查认定。

## 三个容易漏审的改动

1. 改 `packages/array-designer/src/account.ts` 实际命中 `editor`，应追加账号验证和三端回归。`identity` 的路径保护不会自动覆盖这个客户端文件。
2. 改 `packages/contracts/src/shared` 要沿依赖反向检查调用方。改 `packages/contracts/src/enterprise` 则先按 `enterprise` 评审，核实其他调用者是否受影响。依赖只扩大验证范围。
3. 改根 `AGENTS.md`、`.github`、聚合导出、服务启动入口或 `apps/api/test` 直属文件等未列路径，走仓库维护 PR。跨目录迁移同时核对旧和新路径。协作与受保护维护须查当前提交非作者负责人的批准，不能用 AI 结论抵扣。
