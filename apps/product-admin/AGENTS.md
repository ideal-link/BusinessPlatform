# 公务侯后台

遵守[根规则](../../AGENTS.md)和[授权决策](../../docs/architecture/decisions/0002-authorization.md)。

- 保留标准来源与版本，按上级许可扩展。验证越界数元、动作、明细范围和下调最少人数均被拒。
- 采用、发布和授权给企业分别核对。验证撤权和重新发布对已有岗位分配的影响。
- 通过产品契约访问本级资源。检查[产品接口测试](../api/test/product/catalog.test.ts)及[消息授权场景](../../docs/message-reports.md)。
