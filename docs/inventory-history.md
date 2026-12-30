# 库存领用如何核对原数和修改人

[模块建表](module-data.md) · [示例代码](../packages/database/examples/inventory.mjs) · [自动验收](../packages/database/test/inventory.test.mjs)

在仓库根目录用 Node.js 24 运行以下命令。示例使用临时 SQLite 库，结束后自动清理。没有向企业安装库存模块，也不需要修改演示库。

```sh
node packages/database/examples/inventory.mjs
node --test packages/database/test/inventory.test.mjs
```

第一条命令连续执行两次操作，第二条用可控时钟把修改安排在次日。PostgreSQL 回归还验证从 SQLite 导入后变更记录一致。

| 验收动作 | 应看到的结果 |
| --- | --- |
| 定义数量和金额，只映射数量 | 在建表前报 `UNMAPPED_BUSINESS_FIELDS amount_cents` |
| 补齐映射，录入时漏填必填金额 | 写入失败，不产生领用单 |
| 小林以甲项目部材料员身份登记 | 领用 9 件，金额 10,000 分（100 元） |
| 马经理以项目经理身份次日修改数量 | 数量 9 → 14，修改记录保留当时的人员、岗位、部门、组织版本和时间。金额未变，不重复记录 |
| 按登记日统计 | 登记口径 1 单 9 件，当前口径 1 单 14 件。金额均为 100 元 |
| 重复提交相同值、查询或更新条件不匹配 | 不新增变更。若数元记录写入失败，当前行和动作同时回滚 |

## 模块开发

在 `business` 模型里，SDK 校验最新版本的所有自定义列。每列都要有明确用途，可以是已发布数元的来源、业务事件时间或归属人员。系统列和自动生成的组织快照不参与检查。含私有信息时使用 `mixed`，逐列区分取数输入与私有字段。字段的真实业务含义、是否应归为私有，仍需在评审时核对。

示例在模块中使用 `client.model(owner, issue)` 写入，金额按分保存。更新的第二个参数是匹配条件。两人同时看到 9 件时，先成功的修改会使后续基于 9 件的更新返回 `false`，调用方需重新读取并确认。

```js
const { id } = await worker.model(owner, issue).create({ qty: 9, amount_cents: 10000 })
const changed = await supervisor.model(owner, issue).update(id, { qty: 9 }, { qty: 14 })
```

SDK 在同一事务中保存模块当前行、运营动作和数元变化。多个数组发布同一数元时只产生一个动作，数元按数组区分。只保存对外发布的值，例如“已读”只保存 0 或 1。修改私有列不产生经营动作。直接执行 SQL 和历史迁移不经过上述写入流程。

## 在授权范围内取数

经营取数继续使用共效社、公务侯、企业岗位三级授权。示例把项目经理的权限限定为本部门明细，把材料员的权限限定为本部门统计。读权限不替代业务模块对写入和修改权限的校验。

```js
const arrayId = 'module:inventory:issue'
const source = { arrayId, select: ['quantity', 'amount'] }
const original = await supervisor.queryRows({ ...source, grain: 'original' })
const current = await supervisor.queryRows({ ...source, grain: 'current' })
const page = await supervisor.moduleHistory({ arrayId, recordId: id, limit: 10 })
```

- `queryRows` 和 `combine` 均可使用 `original` 查询该模块数组首次产生时的数元值。原有 `current` 继续按每张单的最新值统计。两种口径按数组发生日和当时归属分组。修改日期见动作的 `at`。
- 明细行的 `$event` 是模块记录 ID。将它传给 `moduleHistory` 的 `recordId`，按顺序读取每次发生变化的数元。若 `next` 有值，作为下一页的 `offset`。每页都会重新检查授权。
- 已接入的模块可在企业端「经营取数 → 查看明细 → 追溯变更」核对。仅统计、跨部门越权和撤权后都不能调取明细。混合模型隐藏经办人，消息中心的标题、正文和人员标识不会进入管理取数结果。
- 旧记录仍参与当前统计。若没有记录初次登记，`original` 不计入这笔，后续第一次修改会如实保留修改前的值。无法据此还原更早的操作，也不能把修改前的值认定为首次登记值。
