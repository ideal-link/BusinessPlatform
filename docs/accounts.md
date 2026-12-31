# 公务云统一账号

PostgreSQL 模式下，三个应用共用身份目录，可分别使用独立域名。每个租户的账号独立。账号不依赖开发平台的成员权限。

本文的会话共享和固定后台角色适用于默认兼容模式。启用 `BP_SITE_IAM=1` 时，企业端和两个管理后台各自登录和退出。按[双后台升级步骤](site-iam.md)迁移，统一账号中心只管理企业权限及人员绑定，各站点单独开通账号和分配角色。所有模式升级前均需执行最新版 schema.sql 为历史账号保留或分配永久 ID。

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

## 个人注册联调

本阶段只支持本机隔离测试，沿用统一账号的 PostgreSQL 表、scrypt 密码和会话。不得连接业务库或对外代理。测试不调用短信、文件上传及实名认证。协议 test-v1 仅覆盖测试用途。手机号是账号登录名，在账号表明文保存。请只填虚构资料。

1. 在一次性 PostgreSQL 库按初始化章节预建 bp_auth。存量测试库先备份，再以应用角色执行 `psql -v ON_ERROR_STOP=1 -f apps/api/account/schema.sql`。脚本可重复运行，新增 registration_grants、registration_profiles 及过期索引。已有账号不回填。部署时保留 apps/api/account 全目录，包括 register 下三个静态文件。
2. 使用 Node 24 和 pnpm build。为测试租户初始化管理员并按正常流程迁移业务表。BP_TENANT 必须以 check 开头。仅在 NODE_ENV=test、BP_REGISTER_MODE=fixed、未设置 BP_ORIGIN 且 BP_DOCUMENT_KEY 为 Base64 编码的随机 32 字节密钥时开放。密钥由测试环境注入并随测试库保管。用 pnpm run start:postgres 启动。
3. 从 /account 点击立即注册，输入未用过的虚构大陆手机号，先调用 `POST /auth/register/send` 模拟发送，再提交验证码及 6–20 个字符的测试密码（仅限大写字母、小写字母、数字和 `!@#$%^&*`，至少使用其中两类）。可选护照 TEST00001。验证码不代表手机归属。发送后 60 秒内不能重发，5 分钟内有效，成功后或连续 5 次失败后作废。发送状态只保存在当前进程，重启后须重新获取。配置协议时须同时提供 BP_REGISTER_TERMS_URL（HTTPS）和 BP_REGISTER_TERMS_VERSION，缺一则关闭。均未提供时使用隔离测试协议 test-v1。凭证绑定租户、手机号和协议版本，升级前的未用凭证需重新获取。单进程每 5 分钟每手机号最多 5 次验证，每 IP 最多 60 次。重新验证会替换有效期 10 分钟的一次性凭证。仅存凭证摘要，过期记录在后续验证时清理。
4. 姓名、证件类型和号码组成 JSON，使用 AES-256-GCM 加密。v1 依次保存 12 字节 IV、密文、16 字节标签。附加认证数据为租户、登录名、profile、v1 组成的 JSON 数组。账号表主键约束防止覆盖。资料、同意时间、版本和脱敏审计与开户原子写入。注册成功后浏览器尝试登录个人账号中心。自动登录失败可手动登录。初始无任职、无两站账号和管理权限。
5. 设置 BP_ACCOUNT_TEST_URL 指向已应用 schema 的一次性库，从仓库根运行 `node --test --test-concurrency=1 test/registration.test.mjs apps/api/build/test/accounts.test.js`。使用本机测试服务端口设置 BP_REGISTER_TEST_PORT，有需要时指定 CHROME_PATH，运行 `node --test test/registration-ui.mjs`。测试会写入随机租户或测试账号，结束后销毁测试库。
6. 回退时取消 BP_REGISTER_MODE 并重启，确认 /auth/register/config 返回 enabled=false，原有登录可用。可回退应用版本，保留新增表、密钥和账号。正式开放前需替换固定码，落实短信限流、协议、证件处理的授权与保留期限及密钥轮换，完成独立审核。

## 个人登录页

- 个人页沿用 `/account`、`/auth/login`、`/auth/me` 和原单点登录跳转。手机号是个人登录名，密码登录也兼容历史账号名和临时密码。注册成功仍自动登录。勾选记住账号后仅在本机记录登录名，取消即清除。记住密码交由浏览器密码管理器处理，网页不持久化密码。
- `POST /auth/personal` 只处理个人会话。沿用 Origin、请求头和严格字段校验，租户来自当前账号服务。登录不会开通任何后台，也不会签发两站管理会话。重置密码沿用注册规则，更新账号版本后旧会话失效。
- 短信登录与找回密码只面向已注册、启用、无需强制改密的个人用户。两个用途分别签发、一次使用，5 分钟内有效，每条最多试 5 次，同一用途 60 秒后可重发。向 `startServer` 的认证参数注入 `sendCode(phone, code, usage)` 可对接发送服务，禁止记录参数。无发送服务时仅在上述隔离注册环境接受固定码，其余环境关闭短信功能。
- 二维码由本地依赖 `qrcode-generator` 生成，仅含账号页地址与随机标识。手机浏览器须登录，输入电脑显示的四位数字并明确确认。发起端另持独立随机凭证。服务端在兑换时复查确认者会话，2 分钟后失效，只可兑换一次。请仅确认本人发起的请求。
- 验证码和扫码请求只保存在单个账号服务进程中，重启后需重新获取。多实例部署前需提供一致的短期状态和限流。无新增业务模型或数据库迁移。回退时将页面、认证服务和依赖锁文件一起恢复至上一版本，已更新密码与账号版本保留。
- 在隔离测试库运行 `pnpm run test:postgres`。对接已配置两站管理员的本地测试服务后，设置 `BP_REGISTER_TEST_PORT`、`BP_TEST_ADMIN`、`BP_TEST_PASSWORD` 和 `CHROME_PATH`，运行 `node --test --test-concurrency=1 test/registration-ui.mjs test/registration-sites.mjs`。只用虚构资料。
