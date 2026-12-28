# 公务云统一账号

PostgreSQL 模式下，三个应用共用账号中心和服务端会话，可分别使用独立域名。每个租户的账号独立。账号不依赖开发平台的成员权限。

## 初始化

已有 SQLite 数据时先按[停机迁移](postgres.md)导入到空目标库。首次部署编译项目，设置服务端的 DATABASE_URL 和 BP_TENANT。数据库管理员在应用库内为应用角色预建 bp_auth schema。以应用角色执行以下命令。示例假定 psql 已配置同一目标库和账号。

```sh
psql -v ON_ERROR_STOP=1 -f apps/api/account/schema.sql
read -rs -p '首个账号的临时密码（16 至 128 位）' INITIAL_PASSWORD
printf '%s' "$INITIAL_PASSWORD" | node apps/api/build/src/auth/setup.js owner
unset INITIAL_PASSWORD
pnpm run db:migrate
pnpm run start:postgres
```

把 owner 换成首个管理员登录名。初始化命令只创建账号，不会覆盖已有管理员。线上密码不写进源码、命令参数或镜像。服务启动时检查管理员是否存在。账号表、会话和变更记录位于 bp_auth，业务数据仍在原租户 schema。备份与恢复时一并处理，恢复后清除该租户旧会话。

## 分配访问权限

1. 打开 `/account`，首次登录必须修改临时密码。此处可进入获授权的应用、改密或退出当前浏览器的所有应用。
2. 账号管理员可创建用户、关联人员、调整管理权限、停用和重置密码。首次创建及重置只显示一次临时密码。重置、改密、停用、修改授权或人员绑定都会使该账号旧会话失效。
3. 共效社管理员负责标准配置，公务侯管理员负责产品配置，企业管理员负责企业组织、数组和岗位授权。三个权限独立分配，均不会授予账号管理权。账号管理员可关联自己的企业人员。
4. 一般员工只需绑定一个企业人员。每个企业人员在同一租户只能绑定一个账号。服务器根据有效任职解析该人员可用的岗位，沿用 SDK 的数组、数元和操作授权。没有有效任职且没有管理权限时，仅可进入账号中心。

## 请求和部署

- 独立域名模式下，按企业工作台、共效社后台、公务侯后台的顺序配置三个不同的 HTTPS Origin。例如 `BP_ORIGIN=https://work.example.org,https://platform.example.org,https://product.example.org`。三个域名均保留 Host，代理到同一个后端实例。用户从任一入口打开根路径，账号中心由第一个域名提供。后台通过绑定浏览器和目标站点的 30 秒一次性票据登录，使用独立的主机 Cookie，按对应平台和账号角色检查接口。退出会注销关联会话。后台凭据保存在进程内，重启后重新打开对应入口即可通过账号中心恢复登录。
- 单域名模式下，三个入口为 `/platform/`、`/product/` 和 `/`。登录 Cookie 限定当前主机，最长 8 小时。反向代理需配置 `BP_ORIGIN=https://业务域名`（不带路径或结尾斜杠），终止 HTTPS 并保留外部 Host。HTTPS 使用 Secure Cookie。默认仅接受本机回环地址及实际端口。
- 新旧业务接口共用验证入口。写入与查询的 POST 均使用同源 Origin、`X-BP-Request: 1` 和 JSON，携带登录会话。管理操作由服务端按接口和角色选择身份。岗位操作传入本人的 postId。请求不能传入 actor、员工编号或管理人编号作为身份。
- SQLite 本地演示和隔离测试保留演示数据。生产入口要求 PostgreSQL。不要将 SQLite 演示服务对外发布。
- 在一次性 PostgreSQL 集群创建 bp_auth 并应用上述表结构后，可设置 BP_ACCOUNT_TEST_URL 并从 apps/api 运行 `node --test build/test/accounts.test.js`。测试创建独立租户，使用后销毁测试集群，不能指向业务库。
