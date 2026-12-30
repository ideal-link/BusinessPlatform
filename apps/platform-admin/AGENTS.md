# 共效社后台

遵守[根规则](../../AGENTS.md)和[授权决策](../../docs/architecture/decisions/0002-authorization.md)。

- 维护标准数组、数元含义、动作和扩展上限。名称变化保留标识。模板优先沿用现有事项能力。
- 将发布标准和授予公务侯分开，验证只发布时下游看不到、授权后可采用、收回后下游不能继续扩大使用。
- 通过本级契约调用资源操作。禁止读取企业业务明细。核对[平台接口测试](../api/test/platform/catalog.test.ts)及[款项验收](../../docs/payment.md)。
