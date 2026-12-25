# 组织、数组授权与企业间表单交换

[首页](../README.md) · [可运行示例](../examples/collaboration.mjs) · [组织配置](../examples/organization.mjs) · [验收测试](../test/organization.test.mjs)

[款项 P0](operations.md) 使用独立的组织数组实例和岗位动作。下述收文、加班和跨企业交换示例延用表单授权路径。

一套数组定义可以服务多个项目。岗位职责决定经办人用什么表单、能操作哪些数元。记录范围单独限制能看哪些项目的单据。集团内共享数组配置与独立公司之间收发单据使用不同的授权和存储路径。

## 先跑一遍

在 BusinessPlatform 根目录执行 `pnpm install --frozen-lockfile`，再进入 `packages/database` 运行。

```bash
pnpm run demo:org
pnpm run test:org
pnpm test
```

示例在临时目录创建三个独立企业库、一个集团审批库和两对临时签名密钥，退出后清理。原有加班事件和 DuckDB 消费逻辑仍由 `pnpm run demo` 验证。

| 场景 | 检查结果 |
| --- | --- |
| 甲、乙项目由同一人兼岗 | 在甲项目登记的收文，切换到乙项目后可见 0 条。换人后，接任者能按新授权查看历史，原经办人仍为小林 |
| 集团内部向另一公司借用收文数组 | 批准前看不到收文表单，批准后可以登记单号和标题。未授权的归档室字段不出现在表单中 |
| 集团外供应商发单 | 签收 12 件，更正为 16 件，再撤销，统计为 0 件。每次消息都投递两次，最终保留一张已撤销的收料单 |

## 一、旧设计如何对应

| 原概念 | 这一版的实现 | 开发约定 |
| --- | --- | --- |
| 集团、公司、部门、岗位 | [集团名录](../data/group.mjs) 和[组织配置](../data/organization.mjs)中的公司、部门树和岗位树 | 公司 ID 是业务身份，租户是存储边界。验证阶段两者一一对应，集团通过公司名录识别成员。上下级岗位关系本身不授予业务权限 |
| 人员与岗位关系 | `people`、`appointments`、`activePosts` | 人可兼岗。任职的开始时间包含在内，结束时间排除在外。每次操作只使用当前岗位。离岗后原会话无法继续读取或写入 |
| [八类基础数组](facts.md) | `baseArrays(actor)` 及 `orgArray(actor, key)` 支持 `company / department / post / user / appointment / function / postFunction / duty` | 给表单提供只读引用，限当前任职、当前职责和上级部门。记录由服务端写入操作人快照 |
| 部门职能、岗位职能、岗位职责 | `functions → postFunctions → duties`，直授 `direct` 需指定来源职能 `source` | 部门职能声明资源，岗位职能连接岗位，职责从上级选择表单和管理能力。下级不能凭空增加权限。重复授予同岗位同表单会拒绝发布 |
| 数组、数元、标签 | [ObjectStack 对象目录](../data/catalog.mjs)、[表单绑定](../data/forms.mjs)、`array / read / write` | 授权使用稳定字段键。如 `title` 对应登记表的 `subject`，`items.work_day` 属于明细。可写字段必须可读且表单本身允许输入 |
| 岗位表单、字段授权、生产者授权 | `menu / describe` 提供当前配置，`scope` 独立限定行范围 | 业务入口共享同一套规则。查看表单不自动获得执行、导出、统计、发送和签收权 |
| 发起人、操作人和多公司参与 | 当前行保存产生部门、岗位、用户，修订保存 `operator`，收料修订另存 `source.participants` | 首版记录原始经办人，后续修订各自保留操作者。参与公司仅用于来源追溯，不能据此访问对方数据库 |
| 跨组织数组申请 | `borrow / loans` | 同集团借用已部署的数组及标签。两家公司分别持有本地业务记录 |
| 跨企业表单 | [交换服务](../data/exchange.mjs)中的 `shipping.receipt.v1` | 经双方配置的合作伙伴可以跨集团交换单据。独立编号、独立权限、签名回执和本地历史 |

## 二、组织配置与数据权限

```mermaid
flowchart TD
  A[公司部门与岗位] --> B[当前有效任职]
  C[部门职能] --> D[岗位职能]
  D --> E[岗位职责]
  E --> F[表单和数元权限]
  B --> F
  G[集团借用审批] --> F
  F --> H[按生产者限制记录范围]
  H --> I[列表与导出]
  H --> J[详情与历史]
  H --> K[业务写入与交换]
  H --> L[统计]
```

### 配置与调用

```js
import { openDataLayer } from '../data/service.mjs';
import { organization } from '../examples/organization.mjs';

const app = await openDataLayer({
  directory, tenant: 'site', extra: { x_room: '归档室' },
  organization: organization('builder'),
});
// tenant 和 userId 来自服务端认证结果，postId 从 activePosts 中选择。
const actor = { tenant: 'site', userId: 'lin', postId: 'east' };
const available = app.menu(actor);
const form = app.describe(actor, 'mail.register');
const row = await app.execute(actor, {
  form: form.key, release: form.release, requestId: 'reg-01',
  values: { number: 'IN-01', subject: '收料安排' },
});
const first = await app.read(actor, 'mail.review', row.id, 1);
await app.close();
```

- 直授配置需注明上级职能 ID。直授的表单、字段和动作不能超出来源范围。数据范围取相同范围，或从公司范围缩小。旧配置需在新版本中补齐来源。
- `openDataLayer` 的 `organization` 由受信任的后台提供。第一次发布从 1 开始，`publishOrganization(next)` 校验后在事务中追加到 `gwy_org_policy`，成功后替换当前权限。重启传入同版本同内容或下一版本。已有组织库禁止省略组织配置降级。已有旧业务历史的库需先迁移，先在空目录验证。
- 组织配置中 `employeeId` 引用本企业员工记录，支持加班单本人范围。岗位的部门决定提交时归属。员工主档不会因兼岗切换而被修改。
- `scope` 支持 `self` 本人、`post` 本岗位、`department` 当前部门、`subtree` 当前部门及下级、`company` 本公司。此范围还要和表单已有的本人或部门限制取交集。发布时计算部门树，按生产者建立索引。列表先过滤再分页。
- `actions` 按需给出 `execute / export / stats / send / receive`。缺失必填写权限时表单降为只读。审批和更正还需可见明细号。离岗、撤权后重新执行旧请求时再次鉴权。
- `exportRows(actor, key, page)` 按列表游标逐页返回主表投影。`statistics(actor, key, sum?)` 在相同范围内计数，可按获准查看的整数字段求和。收料统计只计算已签收单据。撤销后仍可看原单和历史。当前统计通过分页遍历实现，未做大规模聚合压测。
- `publishOrganization`、`provisionEmployee`、`appendReference`、`reportAt`、`deliver`、`replay`、`acknowledge` 只给管理后台或内部任务使用。禁止把整个服务对象直接暴露为 HTTP 接口。尤其不能将未按岗位裁剪的 DuckDB 全租户分析直接交给业务用户。

## 三、集团内借用

先在受信任的名录中声明两家公司、集团、租户和来源公司的 `offers`。借用方在组织配置中以 `borrowed[数组键] = 来源公司ID` 声明依赖。双方安装兼容的对象字段与表单，审批只控制使用权。不会自动下载对方的对象定义、执行脚本或读取其记录。

1. 借用方具有 `borrow.apply` 的岗位调用 `borrow(actor, 'apply', {owner, object, fields, until})`。使用 UTC 毫秒时间字符串。非同集团、申请自己、申请超出来源范围的字段或申请方将同一对象列为可出借，都不能通过。
2. 来源方通过 `loans(actor)` 查看待办，具有 `borrow.approve` 的岗位调用 `borrow(actor, 'approve', {id})` 或 `reject`。同一对象的后续批准替代原许可。
3. 表单按本地权限、表单绑定、来源可提供字段、获批字段的交集显示。来源方可 `revoke`，也可等待到期。后续请求立即停用借用入口，本地历史保留，重新批准后可按当前权限回查。
4. 示例用单独的 SQLite 文件保存审批、字段、操作人和有效期。企业业务数据仍经 ObjectQL 写入各自文件。真实部署需接入可信集团名录、版本兼容检查、授权服务和审计留存。

## 四、独立企业间交换

| 发送方送货单 | 报文字段 | 接收方收料单 |
| --- | --- | --- |
| `name` | `number` | `external_no`，同时生成本地编号 |
| `goods` | `product` | `material` |
| `pieces` | `pieces` | `quantity`，按正整数件校验 |
| `memo` | 不发送 | 无对应字段 |

```mermaid
sequenceDiagram
  participant S as 供应商
  participant O as 发送凭证
  participant B as 接收服务
  participant R as 项目收料单
  S->>O: 按送货单版本生成签名报文
  O->>B: 投递指定字段
  B->>B: 核验来源、签名、顺序与岗位
  alt 初次签收或更正
    B->>R: 同事务写入单据、修订和回执
  else 拒收
    B->>B: 保存拒收回执
  else 重复消息
    B->>B: 读取原回执
  end
  B-->>O: 返回签名回执
  O-->>S: 核对并记录结果
```

- 双方服务配置各自的 Ed25519 私钥、对方公钥和允许的发送或接收方向。`send(actor, {id, expectedVersion, to, action})` 写出签名报文，`action` 取 `issue / correct / cancel`。未收到回执前不能发送下一版本，用 `transferStatus(actor, id, to)` 取回待重试的报文。
- 接收方授权岗位调用 `receive(actor, packet, 'accept' | 'reject')`，首次签收岗位确定本地归属。后续更新需能访问同一张本地单据。拒收不新增业务记录。更正保留本地编号，撤销只改变状态。原报文重试返回原回执。
- 发送方内部任务调用 `acknowledge(ack)` 验证回执与出站凭证。`gwy_transfer` 按企业方向、单据和交换序号唯一。业务版本与交换序号分开，允许多次内部编辑后再发送。签名失败回滚本地事务，跨企业依靠持久化凭证重试。
- 现阶段实现一份明确的单行物料契约，两个服务通过函数参数传递报文。真实网络投递、密钥托管与轮换、加密通道、目标项目路由、多行明细、自动重试调度、通用映射设计器和集团汇总去重待接入。示例密钥每次随机生成，跨进程重启必须使用原有的受管密钥。

## 五、下一张业务表单的开发顺序

1. 在对象目录声明稳定数组和字段，在表单绑定声明可读、可写、必填及动作。新业务主对象需带生产者字段及索引。
2. 给部门职能配置字段和操作范围，选择岗位职能及岗位职责。验证同岗位接任、跨部门兼岗、历史读取和撤权后的列表、导出、统计。
3. 组织内共享配置时使用集团借用。需要把单据交给另一家企业时定义新的版本化交换契约，单独约定发送字段、本地校验、双方回执与修订语义。
4. 以 [集成测试](../test/organization.test.mjs) 为样例，验证跨企业重放、错误收件人、拒收、回执丢失、乱序、字段撤权和本地事务回滚。
