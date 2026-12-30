# 企业业务模块

叠加[根规则](../../../../../AGENTS.md)与[服务端规则](../../../AGENTS.md)。对照[数据模型](../../../../../docs/architecture/data-model.md)。

- 先说明单次登记、事项模板能否满足需求。有独立状态或隐私需求时按[模块建表](../../../../../docs/module-data.md)在所属功能内追加版本。禁用直接 SQL、跨模块私表和手动拼接 owner。
- 按用户、岗位、租户及业务行校验操作权限。分类覆盖自定义列，私有理由经业务复核。对外映射使用最少必需字段。
- 核对历史、行级过滤、统计与明细分离。用[消息收发](../../../test/enterprise/messages.test.ts)和[调岗取数](../../../test/enterprise/message-reports.test.ts)验证。模型变化追加 `pnpm run db:check` 和隔离库升级。
