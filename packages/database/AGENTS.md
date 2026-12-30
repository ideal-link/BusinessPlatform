# Data SDK

遵守[根规则](../../AGENTS.md)。先读[数据模型](../../docs/architecture/data-model.md)、[历史决策](../../docs/architecture/decisions/0003-history.md)和[SDK 接口](docs/sdk.md)。

- 维护通用模型、组织策略、数元变化、查询与事务。单一业务规则优先留给模板或所属模块。公开入口、类型声明、运行时约束与示例保持一致。
- 处理授权时覆盖任职交接、撤权、跨部门、旧游标、条件和聚合泄漏。变更历史时覆盖未变值、并发冲突、失败回滚及旧行缺历史。
- 对照[库存测试](test/inventory.test.mjs)和[分类测试](test/classification.test.mjs)。执行 `pnpm run test:database` 和隔离 PostgreSQL 验证。`pnpm run test:p0` 仅覆盖部分能力。修改版本或持久化时补[升级验证](../../docs/operations.md)。
