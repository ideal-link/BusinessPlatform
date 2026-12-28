# PostgreSQL 启动、迁移与验收

[返回首页](../README.md) · [一笔款项](payment.md) · [运行与升级](operations.md) · [SDK](../packages/database/docs/sdk.md)

共效社、公务侯、企业工作台通过同一套 NestJS 接口访问 ObjectStack。PostgreSQL 作为联调和部署的目标数据库。SQLite WASM 继续用于本地演示、原库读取和回归测试。同一个服务实例每次只选择一个数据库。

## 启动开发库

需要 Node.js 24、pnpm 11.25.0。已有 PostgreSQL 实例的团队可直接注入 `DATABASE_URL`，跳过容器配置。测试使用 PostgreSQL 17。账号需能连接目标库，在自己的 schema 内建表和索引。如果没有建 schema 的权限，可由管理员先建立 `bp_demo` 并授权给应用账号。

```sh
pnpm install --frozen-lockfile
pnpm run build
```

本地可选用仓库根目录的 [Compose 配置](../compose.yaml)。以下命令在 Bash 中执行。首次建库用自行保管的开发密码，复用数据卷时输入原密码。不要把密码写入仓库。

```sh
read -rs -p 'PostgreSQL password > ' POSTGRES_PASSWORD
export POSTGRES_PASSWORD
docker compose up -d --wait postgres
export PGPASSWORD="$POSTGRES_PASSWORD"
export DATABASE_URL='postgresql://platform@127.0.0.1:55432/business_platform'
export BP_TENANT=demo
```

**已有 SQLite 数据时先迁移，再启动服务。** 新库及升级后的旧库均需[初始化统一账号](accounts.md)，每个租户只需一次。每次发布按[模块迁移指南](module-data.md)核对待执行版本。`NODE_ENV=production` 时需先停服并完成业务表升级。

```sh
pnpm run db:diff
pnpm run db:migrate
pnpm run db:status
pnpm run start:postgres
```

打开 [共效社](http://127.0.0.1:3280/platform/)、[公务侯](http://127.0.0.1:3280/product/) 或 [企业工作台](http://127.0.0.1:3280/)。启动日志应显示「数据存储  PostgreSQL」。三个入口使用同一套登录会话，任职授权来自同一企业组织。新 PostgreSQL 库默认不写入六笔示例业务。若需要原有演示数据，在第一次启动空库时使用 `BP_SEED_DEMO=1 pnpm run start:postgres`。

| 设置 | 行为 |
| --- | --- |
| `pnpm run start:postgres` | 缺少连接串立即退出。连接或建表失败时停止启动 |
| `pnpm start` / `pnpm run demo` | 提供 `DATABASE_URL` 时使用 PostgreSQL。完全未设置时使用本地 SQLite。清空字符串会报错 |
| `BP_TENANT` | PostgreSQL 租户，默认为 `demo`。仅允许小写字母开头，后续可使用小写字母、数字、下划线和连字符，最长 40 个字符 |
| `DATA_DIR` | SQLite 数据目录。切换 PostgreSQL 时若发现同租户原库且目标尚未初始化，启动会提示 `POSTGRES_MIGRATION_REQUIRED` |
| `PG_TEST_URL` | 专用验证库连接。测试在独立随机 schema 下运行，结束后清理。切勿使用线上库 |

## 停机迁移 SQLite

1. 确保已停止所有写入，备份整个 `DATA_DIR`。保留原文件和原程序。脚本面向 0.7 或 0.8 的完整标准表结构。更早版本先按[升级说明](operations.md)在备份副本上完成 SQLite 升级。已登记的模块表按源版本复制、校验，再升级到当前版本。未登记的额外表或旧表单物理列会导致导入中止，需先核对映射。向空库导入时先执行导入命令，避免先将目标库的模型升级到高于源库的版本。
2. 指定目标 PostgreSQL 连接和相同的租户编号。以 `demo` 为例，使用下面的命令。已有库无需设置 `BP_SEED_DEMO`。

```sh
export BP_TENANT=demo
pnpm run migrate:postgres ./var/demo.sqlite
pnpm run db:status
pnpm run start:postgres
```

3. 脚本以只读事务打开 SQLite，核验文件完整性、组织和租户。ObjectStack 负责准备目标表。目标业务表已有任意记录时拒绝合并。脚本按每批 100 行复制，保留主键、历史版本、组织地址、原始动作、事件和消费进度。提交前逐批按主键回读比对并核验各表行数。任何一批失败都会回滚本次导入的数据，新建的空表可能保留。
4. 对照迁移输出，在企业端核验旧单的岗位、操作人、四次办理、实付和授权范围，重启后再次检查。对未办结的单据在演练库继续下一步，确认未重复记账。验证完成后再开放写入。
5. PostgreSQL 开放新写入前，可停服并恢复原应用和原 SQLite 备份。开放新写入后，两库不会自动同步，切勿直接回切旧文件。先暂停写入并核对新产生的数据。

可在 PostgreSQL 中核对演示租户的汇总。SDK 的金额单位是分。此处只用于有数据库权限的运维验收，前端取数始终走 SDK 的岗位授权。

```sql
SELECT org_array_id, count(*) AS matters,
       sum(requested_cents) AS requested_cents,
       sum(approved_cents) AS approved_cents, sum(paid_cents) AS paid_cents
FROM bp_demo.gwy_payment
GROUP BY org_array_id;

SELECT matter_no, sequence_no, kind, happened_at, operator_post, operator_user
FROM bp_demo.gwy_operation
WHERE org_array_id = 'res_payment' AND matter_no = 'FK-001'
ORDER BY sequence_no;
```

## 回归验证

```sh
# 仅在专用开发库中执行，示例复用上面的本机容器
export PG_TEST_URL="$DATABASE_URL"
pnpm run test:postgres
pnpm run test:ui:postgres
```

第一条测试命令覆盖迁移、金额、事务、重复请求、租户隔离、跨进程互斥、重启和两种 HTTP 入口。第二条通过浏览器走原业务、三级款项和配置请假，需安装 Chrome 或设置 `CHROME_PATH`。`pnpm test` 和 `pnpm run test:ui` 仍可在没有 PostgreSQL 的机器上执行。

## 部署边界

- 当前每个租户独立使用 `bp_<tenant>` schema。数据库连接由服务端持有，浏览器不能指定连接或租户。建议每个环境使用独立账号和数据库。服务仅监听本机。使用 HTTPS 反向代理时配置 `BP_ORIGIN`，保留可信的外部 Host。
- 组织和授权有进程内快照。每租户保持一个 SDK 实例、一个 PostgreSQL 会话和一条串行队列。数据库会话锁阻止第二个实例同时管理同一租户。会话丢失时须重启实例重新加载配置。不要使用会破坏会话锁的事务级连接池。该版本没有实现同租户多副本写入。
- `gwy_payment` 保存每笔款项的当前值。[配置事项](matters.md)按组织数组和单号从动作、数元变动还原当前值，发布时无需建表或加列。`gwy_operation` 和 `gwy_unit_change` 保留动作与数元变动。款项汇总直接由数据库按租户和组织数组计算。管理查询继续使用已授权的字段、参数绑定和服务端生成的 SQL。基础组织行先按权限裁剪，再交给所选数据库进行分组与组合。
- 迁移范围覆盖三个入口共用的主业务数据库。独立的集团借用实验库和 DuckDB 分析实验保持原有实现。
