# 在业务模块内建表和升级数据

[返回首页](../README.md) · [LoopForge 权限](loopforge.md) · [PostgreSQL 部署](postgres.md)

款项、请假等运营事实优先走[数组和事项](matters.md)，沿用岗位授权、历史版本和经营取数。收件箱里的正文、发送去重和已读回执由消息中心独立维护。这类模块内部数据可以使用私有表。它们默认不进入经营报表、公共事件日志或跨企业交换。

需要经营取数时，在模块自己的模型中声明 `reporting`，明确哪些动作和数元可以使用。消息中心 V3 在同一张表中补充每次动作的组织信息，按三个只读数组提供统计，标题和正文仍留在个人收件箱。参见[消息取数和三级授权](message-reports.md)。

## 先走一次消息中心

本机执行 `pnpm run demo`，打开企业工作台的「消息中心」。用王建明的项目经理岗位给林晓发一条紧急消息。切换到周宁，确认收件箱里没有这条消息。切换到林晓，打开消息，再回到王建明的「已发送」核对已读回执。

这里采用企业内单人收件箱。发信时校验当前岗位可见的人员，系统记录发信人的当时岗位和双方姓名。收信、已发送和已读回执按本人身份过滤，换岗后继任者无法获得前任的私人消息。接口只接受有效任职，同一人使用同一个请求编号重试相同内容只发一条。管理账号不能借后台身份直接读信。

## 业务开发怎么做

| 步骤 | 消息中心示例 | 作用 |
| --- | --- | --- |
| 定义模型 | [message.schema.ts](../apps/api/src/modules/enterprise/messages/schemas/message.schema.ts) | 导出一个具名的模型定义，按顺序追加字段、索引与迁移 |
| 自动登记 | [模型发现](../apps/api/src/data/discovery.ts) | 扫描编译后的模型文件，按目录得到归属 `enterprise.messages`，生成表名 `biz_enterprise__messages__message` |
| 接入 NestJS | [messages.module.ts](../apps/api/src/modules/enterprise/messages/messages.module.ts) | 通过 `FeatureDataModule.forFeature(import.meta.url)` 注入 `ModuleData`，用 `this.data.model(client, Message)` 取得仓库 |
| 首次接入业务入口 | [企业模块](../apps/api/src/modules/enterprise/enterprise.module.ts) · [企业契约](../packages/contracts/src/enterprise/index.ts) · [前端](../apps/enterprise-web/src/messages.tsx) | 在企业项目内声明操作、路由和页面。增加表和升级表结构无需登记到公共模块或 SDK |
| 验证和发布 | [升级测试](../apps/api/test/enterprise/messages.test.ts) · [迁移测试](../packages/database/test/schema.test.mjs) | 建旧版库、写旧数据、升级、重启、验证权限和回填结果 |

新功能的文件路径为 `apps/api/src/modules/enterprise/<功能>/<功能>.module.ts` 和 `schemas/<模型>.schema.ts`。模型文件必须默认导出，模型名和文件名一致。使用小写字母开头的英文标识符，后续可用数字和分隔单词的单下划线。物理表名最长 63 个字符。

### 声明数据用途

每个模型都必须在顶层声明 `classification`。模型定义、注册和 CI 都会校验。先判断哪些业务事实需要进入经营分析，再选择类型。评审人应核对选择依据，尤其要防止把经营数据误标成私有数据。

| 用途 | 必填声明 | 校验 |
| --- | --- | --- |
| 经营 | `{ kind: 'business' }` | 每个事件数组至少映射一个有效数元。所有模块自定义列都要用于数元、事件时间或归属人员，遗漏时列出字段名 |
| 技术私有 | `{ kind: 'private', reason: '用于防止回调重放，仅保存幂等键' }` | 原因不能为空，不得同时声明取数映射 |
| 混合 | `{ kind: 'mixed', reportingFields: ['qty'], privateFields: ['note'] }` | 所有业务列必须且只能归入一组。取数字段要与实际映射使用的列完全一致 |

混合模型使用最新版本的字段名。数元来源、业务事件时间、归属人员字段都属于取数输入。系统列和自动生成的组织快照列无需列出。作为输入不代表原值可以对外返回，例如消息中心用收件人 ID 确定送达归属，报表不返回收件人 ID。新增或重命名字段时同步更新分类。分类本身不改写历史版本摘要，新增映射仍须追加版本。

运行 `pnpm run db:check` 校验模型，运行 `pnpm test` 检查模型和模块边界。例子见[库存领用](inventory-history.md)。在 `business` 模型中定义了数量、金额却只发布数量，检查会报 `UNMAPPED_BUSINESS_FIELDS amount_cents`。含有私有列时请使用 `mixed` 并明确分组。请勿为通过校验而公开正文、姓名或其他敏感字段。

使用模块仓库的 `create`、`update` 时，SDK 将已发布数元的变化与业务行放在同一个事务中。可按权限查看登记值、现值与变更过程。只改私有列不会新增经营记录。升级不会为旧数据补造登记记录。

### V1 建表

下面用精简版模型说明写法。实际消息中心还包含正文、收发人、幂等键和索引，完整定义以仓库里的文件为准。

```ts
import { defineModel, field } from '../../../../data/schema.ts'

export default defineModel({
  name: 'message',
  classification: { kind: 'private', reason: '首版仅支持个人收件箱，不用于取数' },
  versions: [
    {
      version: 1,
      add: {
        recipient: field.text({ max: 128 }),
        subject: field.text({ max: 100 }),
        read_at: field.datetime({ required: false }),
      },
      indexes: [{ fields: ['recipient', 'created_at'] }],
    },
  ],
})
```

SDK 写入 `organization_id`（租户）、`id`、`created_by`、`created_post`、`created_at`、`updated_at`。系统列不允许业务覆盖。仓库提供 `create`、`list` 和带条件的 `update`。模型定义决定可操作的字段，岗位客户端提供身份，业务代码仍要限制哪些行对谁可见。收件箱查询固定加入 `recipient: client.actor.userId`，标记已读同时校验收件人、记录 ID 和未读条件。

### V2 改名、加列和回填

保持 V1 原样，在同一文件的 `versions` 数组末尾追加下列对象，并将模块内的读写代码切到 `title`。旧版请求省略优先级时，业务入口补为普通。

```ts
{
  version: 2,
  rename: { subject: 'title' },
  add: { priority: field.enum(['normal', 'urgent']) },
  backfill: { priority: 'normal' },
  indexes: [{ fields: ['recipient', 'read_at', 'created_at'] }],
}
```

原列就地改名，旧行的 ID、标题、正文、双方信息及发送、已读时间保留。新增必填列必须给出合法的常量回填值。新增可选列可留空。每次变更写入租户内的 `bp_model_versions`，记录归属、模型、版本、摘要和执行时间。重复执行只处理尚未完成的步骤。

### V3 开通经营取数

给消息模型追加 `reporting` 声明。SDK 展开用于记录三次动作归属的可空列，按历史组织修订还原能确认的归属，再建立查询索引。投递和首次阅读分别使用各自发生时的组织。缺少历史证据时保留未知。升级后还需完成[三级授权](message-reports.md)，原个人收件箱不受取数授权影响。

## 发布和恢复

在仓库根目录安装依赖并构建。开发环境启动会自动执行待处理的业务表迁移。想检查变更时，在启动新版应用前，先对备份副本执行下面的命令。SQLite 演示使用 `DATA_DIR` 下的 `demo.sqlite`。PostgreSQL 使用 `DATABASE_URL` 与 `BP_TENANT` 指定一个租户，切勿混用测试库和业务库。

```sh
pnpm run db:check
pnpm run db:diff
pnpm run db:generate --out ./release-models.json
pnpm run db:migrate --plan ./release-models.json
pnpm run db:status
```

- `check` 校验源码声明，`diff` 只读检查目标库并列出待执行版本。全新库列出 V1、V2、V3，已有 V1 的收件箱列出 V2 和 V3，已有 V2 的只列出 V3。
- `generate` 导出包含所有版本的发布计划，文件名必须未被使用。将其随对应构建归档。计划不含数据库连接信息。它描述版本定义，目标库实际待执行的步骤以 `diff` 为准。
- 生产设置 `NODE_ENV=production`，先备份并停止该租户应用。若要从 SQLite 切换，先按[停机导入](postgres.md)向空目标导入，再核对版本。随后显式执行 `db:migrate`。使用 `--plan` 时，计划与当前构建不一致将中止。只部署编译产物时可直接执行 `node apps/api/build/src/data/schema-cli.js migrate --plan ./release-models.json`。
- `status` 中当前版本与目标版本应一致，再次执行 `diff` 应返回空数组。逐租户核对，启动并验证旧消息。生产模式发现未迁移的模型会拒绝启动。
- 迁移中的建表、改名、加列、索引和版本记录在同一事务内执行，任何一步失败均回滚。已提交的升级不支持自动降级。开放写入前可恢复配套备份和原代码，开放后优先追加修复版本，先核对新增数据再考虑恢复。

## P0 边界

- 支持文本、整数、时间和枚举，支持新表、增列、改名、常量回填、普通和唯一索引。改写已执行版本、跳号、接管同名表、删除已登记模型和回退版本都会被拒绝。删表、删列、任意 SQL、跨表转换和变更既有字段类型均未开放。
- 当前企业岗位可通过仓库读写。共效社和公务侯的资源管理接口保留原有权限。业务模块间通过明确的服务接口协作，不能导入其他功能的私有模型。路径检查、受限仓库和代码评审共同约束同进程的业务代码，不提供独立数据库账号级的模块隔离。
- [数据平台](../packages/database/data/schema)维护类型、数据库驱动适配、迁移与版本记录。[公共能力](../apps/api/src/data)维护发现、注入与发布命令。企业团队在自己的项目内维护表定义、业务权限、读写代码和升级用例。配置数组或变更数元仍走原有版本机制。
