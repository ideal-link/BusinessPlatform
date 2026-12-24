# 在业务系统接入公务云数据 SDK

`@ideal-link/database` 0.4.0 是运行在 Node.js 24 服务端的私有 ESM 包，提供 TypeScript 声明。仓库同时保留原型、旧表单和分析实验。包的公开入口是 `openDatabase`，内部使用 `openDataLayer`、ObjectStack 19、ObjectQL 事务和 SQLite WASM。

## 先试跑一次

在 Database 仓库根目录执行以下命令。

```bash
npm ci --ignore-scripts
npm run demo:sdk
npm run test:sdk
npm run demo:payment
```

[独立示例](../examples/sdk.mjs) 只从包名导入 SDK，临时数据在示例结束后删除。甲项目材料员在 V1 清点 12 件。管理员发布 V2，把“清点数量”改名为“实收数量”，新增必填的“批次”。再录 8 件和批次 B02。经理看到旧批次为 null，跨版本合计 20 件。

## 在另一个项目安装

将 Database 和业务后端放在同一上级目录。以下命令在业务后端目录执行。

```bash
npm pack ../Database
npm install ./ideal-link-database-0.4.0.tgz
node ./node_modules/@ideal-link/database/examples/sdk.mjs
```

有私有仓库读取权限的团队也可用 Git 依赖。在命令中把 COMMIT 换成经过验证的完整提交号，并提交业务项目的锁文件。

```bash
npm install 'git+ssh://git@github.com/ideal-link/Database.git#COMMIT'
```

包没有发布到公共 npm。业务前端只请求自己的 BFF。当前应由一个服务进程持有企业数据文件。多个 BFF 实例需要访问同一企业时，集中在一处数据服务打开文件，其他实例通过内部接口访问。仓库尚未提供独立的 HTTP 服务或分布式写入协调。

## 业务开发人员怎么调用

从示例的 `config()` 了解组织配置的最低要求。实际部署由平台提供已发布的组织版本。每个租户在启动时打开一次，进程关闭时执行 `await db.close()`。重启须提供该租户最后成功发布的完整配置。首次启动使用组织版本 1。

```ts
import { openDatabase, type Organization } from '@ideal-link/database';

export async function start(organization: Organization) {
  const db = await openDatabase({ directory: './storage', tenant: 'site', organization });
  return {
    // userId 来自认证会话。postId 是用户选择的岗位，服务端逐次校验任职。
    async receive(userId: string, postId: string, requestId: string, quantity: number, batch: string) {
      const client = db.forActor({ userId, postId });
      return client.recordFact({
        arrayId: 'goods-A', action: 'check', requestId, definitionVersion: 2,
        values: { quantity, batch },
      });
    },
    async report(userId: string, postId: string) {
      const client = db.forActor({ userId, postId });
      return client.combine({ sources: [{
        arrayId: 'goods-A', grain: 'actions',
        measures: { pieces: { op: 'sum', field: 'quantity' } },
      }] });
    },
    close: db.close,
  };
}
```

此例约定业务代码已经支持 V2。动态表单应从 `arrayDirectory()` 读取 `address.array.version` 并在提交时原样携带。用户填表期间定义已更新时，提示重新确认，避免把旧内容按新含义自动提交。一次动作生成一个请求号，超时重试复用同一请求号和同一载荷。

| 调用 | 适用场景 |
| --- | --- |
| `client.directory()`、`baseArrays()` | 查看当前岗位、任职和组织信息 |
| `client.arrayDirectory(policyVersion?)` | 当前可用的数组和读写范围，或指定组织版本的只读目录 |
| `client.unitHistory('goods-A', 'quantity')` | 逐版查看数元定义、标签和必填动作。按组织版本倒序，最多 50 条。用返回的 next 作为第三个参数翻页 |
| `client.recordFact(command)` | 独立清点、见证、工时记录，无须单号 |
| `client.operate(command)` | 按状态机提交一笔款项，金额单位为分，另传单号和预期事项版本 |
| `client.getMatter(arrayId, number, version?)` | 查当前事项或还原当时的值 |
| `client.listOperations(query)` | 从实际岗位、归属地址、人员、事件或时间查原始动作 |
| `client.queryRows(plan)`、`combine(plan)` | 选明细、筛选、分组、组合统计。使用 `$definitionVersion` 区分不同版本 |
| `client.paymentTotals(arrayId)` | 每笔款以当前值汇总一次，避免累加审批和复核动作 |

## 平台人员如何管理变更

宿主负责登录、租户选择、发布者鉴权及已发布配置的保存。不要将 `db` 直接透传给浏览器或动态按客户端传入的字符串调用方法。普通业务模块只使用 `client`。

1. 从当前已发布配置复制出下一版。组织配置的 `version` 每次加 1。数组定义有独立的 `version`。只调整组织或权限时保持定义版本不变。
2. 用 `await db.previewOrganization(next)` 验证配置，查看变动的定义、实例、字段及动作。这里只比较定义，未计算下游报表依赖或受影响行数。
3. 用 `await db.publishOrganization(next)` 重新校验并在同一事务写组织版本和数组快照。发布失败时旧配置继续有效。历史记录保持原样。
4. 查旧数据仍要通过当前授权。岗位职责可省略。公司、各级部门和岗位逐级收窄动作、读取和写入权限。集团和附建组织可通过 `organizationLinks` 保存独立 ID、名称、类别及挂靠关系，挂靠不会自动授予读取权限。旧表单与跨企业交换继续沿用原服务的独立授权规则。

### 三种版本分别表示什么

| 字段 | 说明 |
| --- | --- |
| `organization.version` | 发布组织与配置的版本。历史目录按它查找 |
| `definitionVersion` | 当时适用的数组定义版本。省略只兼容 V1 |
| `expectedVersion` | 一笔款项已经办理到第几次，发起为 0，后续使用前次回执的 version |

数元身份由定义键和字段键共同确定。标签可以换。可新增字段、修改文本限制和枚举、调整新动作的必填规则。停用独立数组的字段时保留定义，设 `retired: true`，同时移出写入动作、必填项和各级写权。历史可见性由当前读权决定。直接删除、换类型、换计量单位或改已声明的 `meaning` 会被拒绝。名称变更是否实质改变业务含义须由发布人判断。含税金额改为不含税金额时应另建字段。

### 款项中途加必填项

[付款回归测试](../test/sdk.test.mjs) 中的 `requireContract()` 给新版实付动作增加合同号。定义和各层授权需要一起修改。

```js
next.paymentExtension = {
  version: 2,
  fields: { contract: { type: 'text', label: '合同号', max: 15 } },
  actions: { pay: { write: ['contract'], required: ['contract'] } },
};
```

把合同号写权显式加到企业、经办部门及出纳岗位，保留原有支付动作所需写权。读权另行分配。原款项沿用发起时的定义版本，继续按当前岗位权限校验。查看已有单据时从 `getMatter(...).address.array.version` 取得该版本。新单使用新规则。

款项核心字段用固定类型的业务表。独立清点和款项扩展字段继续由 ObjectStack 管理事件和数元变化，读取时按版本和稳定键解释。扩展字段仅支持在发起、核定、复核或实付中的一个动作写入一次。此版本不提供自动类型迁移、历史批量回填、任意物理表变更或银行支付。先备份并在测试副本上完成升级演练。
