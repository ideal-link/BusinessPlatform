# PR #8 公共身份整合与三端交接清单

本次公共能力在 `bp-shared/t3nsmuohj4bmaadf` 继续开发，基线为 `2a155034f59da7f2f8b5424a67b43d018b9c7f1c`。对照 [PR #8](https://github.com/ideal-link/BusinessPlatform/pull/8) 的 `bp-shared/5vqqzy6s3ravk62l`，固定来源提交 `627b7a074a6fa64439551bfb433c8fde9d9346f8`。按路径和文件对象比较工作区，未合并原分支。当前清单不代表新 PR 已提交或三端已完成接入。

## 哪些工作留在哪一端

| 接收方 | 交付内容 | 放行前必须核对 |
| --- | --- | --- |
| 公共能力 | `@ideal-link/contracts/shared` 提供传输类型，`@ideal-link/array-designer/identity` 提供请求、恢复和管理控件。core 负责公开路由与权限绑定，identity 负责会话、事务、撤权和审计 | 同一提交的三项 CI、独立账号回归、受保护模块独立审核。统一登录不赋予任何后台权限 |
| 共效社 `apps/platform-admin` | 承接 `GET /iam/platform`，装配本站品牌、导航、账号与角色控件、服务前端指定策略及复核交互。保留 Standards、ImportMatter、ResourcePanel | 本站登录与退出。仅查看账号者不得访问数组。指定前核实候选身份，换人、同人、失权、并发、丢包后核实目标和审计。旧入口与独立资源路径同权 |
| 公悟侯 `apps/product-admin` | 承接 `GET /iam/product`，装配本站菜单、接收来源限制及业务动作。保留 ProductArrays 和 ResourcePanel | 未指定前拒绝登录，指定后新任重新登录。原管理员会话失效。超级管理员只读。不能由本站反向指定。两个后台的 Cookie 与退出互不影响 |
| 个人端 `apps/enterprise-web` | 一并承接 `GET /account` 和 `GET /register/`，维护登录、找回、扫码、注册、首次改密、个人安全和 owner 目录。区分 `/?personal` 与 `/` | 关闭注册时不提供注册页。独立 applications 为空时不回退旧角色。旧 SSO 保留目标和挑战。无岗个人不请求企业工作台。非 owner 直调拒绝。注册信息不证明手机归属 |
| 数据平台 | 核对身份基础设施边界。本次无新增业务模型、取数输入、SDK 或经营事件 | V4 身份库升级、重复执行及拒绝不安全降级由身份维护方验证。账号、证件、授权回执与审计不得进入业务报表或日志 |

三端按[公共身份接入指南](shared-identity.md)使用公开接口。应用不得从原模板复制身份存取、授权判断或依赖其他端私有包。后台只提交本站菜单、资源操作映射及业务收窄策略。每项读取、写入权限必须出现在本站菜单中。仅账号和角色管理的六项初始权限不会自动扩展到资源和指定。

## 切换、回退与原分支处置

1. 按下表固定提交和相对路径取材。接收方核对原文件对象 ID，并登记接收提交、替代路径或明确弃用理由。品牌图、页面、脚本只作对应应用的迁移依据。原分支有新提交时复查增量。
2. 各端交付独立构建根、版本、入口 HTML、匿名资源相对路径清单及 MIME，记录代理前缀。按 `pages.account`、`pages.register`、`pages.platform`、`pages.product` 装配。资源路径为 `/identity-assets/{键}/{版本}/{文件}`。未验收的入口保留旧 GET。后台 POST 和个人 `/auth/*` 继续由服务端处理。
3. 各端用实际构建验证桌面和 375px、同源和三域、根路径和带前缀路径。检查资源缺失或错误 MIME、后退缓存、跨租户、过期、换号、撤权和丢包。前缀模拟用例只覆盖页面相对请求，部署仍须核对代理转发、Cookie 和重定向。保留脱敏证据和回退演练记录。
4. 页面异常时撤下该入口的 pages 配置并成套恢复 HTML 和资源。保留服务端授权与审计，禁止通过关闭 IAM 或清空指定关系降级。数据库恢复另按[站点升级说明](site-iam.md)停写并验证备份。
5. 在替代 PR 经审核合入、三端已接收或明确放弃差异、原分支增量复核完成之前保留 PR #8 和原分支。完成后单独确认关闭和清理，避免重复合入两套页面。

## 59 个文件的核对结果

下表记录本轮整理时的快照。7 项与来源一致，32 项在公共分支有不同实现或说明，3 项沿用基线样式，17 项未引入公共层，待应用接收或确认弃用。文件对象 ID 为来源提交中对应文件的 Git blob 前缀。状态“调整”仅说明该路径有差异，不保证功能或视觉等价。

- 公共层保留兼容页面，补充账号入口逻辑、换号清理、前缀请求与回包丢失复核。新版品牌模板和独立 portal 仍需各端接入。保留原版的 CSS 未包含 PR #8 的视觉改版。
- 站点指定固定 V4 的来源和目标顺序，部署范围与业务策略取交集。模拟短信继续限制在隔离测试环境，不能用模拟注册作为生产开通依据。
- 测试按当前兼容页和共享控件调整。入口验证见 `test/account-entry.test.mjs`、`test/shared-identity.test.mjs`，浏览器验证见 `test/registration-ui.mjs`、`test/site-browser.mjs`。应用接收视觉素材后另验收布局和缺图降级。

### 个人登录与账号中心（enterprise）

| 仓库相对路径 | PR #8 文件对象 ID 前 12 位 | 本次处理 |
| --- | --- | --- |
| `apps/api/account/app.js` | `eb056604f687` | 调整 |
| `apps/api/account/gongwuhou.png` | `84853d64db34` | 待接收 |
| `apps/api/account/index.html` | `6b7d959e701a` | 调整 |
| `apps/api/account/login.css` | `d62c591f46d2` | 调整 |
| `apps/api/account/login.js` | `9f40fdb5cf3f` | 调整 |
| `apps/api/account/portal.css` | `851707bdaef3` | 待接收 |
| `apps/api/account/portal.html` | `a54648d9936e` | 待接收 |
| `apps/api/account/portal.js` | `820e09dc7c6d` | 待接收 |
| `apps/api/account/style.css` | `f03527f0e4b7` | 保留原版 |

### 个人注册（enterprise）

| 仓库相对路径 | PR #8 文件对象 ID 前 12 位 | 本次处理 |
| --- | --- | --- |
| `apps/api/account/register/advisor.png` | `185e4da8e5cf` | 待接收 |
| `apps/api/account/register/building.png` | `945e486c88aa` | 待接收 |
| `apps/api/account/register/data.png` | `7e4ca9477140` | 待接收 |
| `apps/api/account/register/index.html` | `ca6a2ad6744e` | 调整 |
| `apps/api/account/register/main.css` | `3c6ad84448eb` | 保留原版 |
| `apps/api/account/register/main.js` | `ca77f56f6d4c` | 调整 |
| `apps/api/account/register/orbit.png` | `0903a521dcb6` | 待接收 |
| `apps/api/account/register/phone.png` | `bbb59f94ee34` | 待接收 |
| `apps/api/account/register/scene.webp` | `ecc4dad5329b` | 待接收 |
| `apps/api/account/register/slogan.png` | `13263a648a2b` | 待接收 |

### 双后台兼容页与视觉素材（platform、product）

| 仓库相对路径 | PR #8 文件对象 ID 前 12 位 | 本次处理 |
| --- | --- | --- |
| `apps/api/account/iam-city.svg` | `0c06e45e0b78` | 待接收 |
| `apps/api/account/iam-wave.svg` | `bfdf07522e5f` | 待接收 |
| `apps/api/account/iam.css` | `968478993c49` | 保留原版 |
| `apps/api/account/iam.html` | `3b080daa78d2` | 调整 |
| `apps/api/account/iam.js` | `32d3e8effd2c` | 调整 |

### 共效社后台（platform）

| 仓库相对路径 | PR #8 文件对象 ID 前 12 位 | 本次处理 |
| --- | --- | --- |
| `apps/api/account/sites/platform.css` | `95b05345f6ca` | 待接收 |
| `apps/api/account/sites/platform.html` | `0fd972213f7b` | 待接收 |

### 公悟侯后台（product）

| 仓库相对路径 | PR #8 文件对象 ID 前 12 位 | 本次处理 |
| --- | --- | --- |
| `apps/api/account/sites/product.css` | `e9c6838e9b7f` | 待接收 |
| `apps/api/account/sites/product.html` | `2af91d4887f0` | 待接收 |

### 身份基础设施与服务端（identity）

| 仓库相对路径 | PR #8 文件对象 ID 前 12 位 | 本次处理 |
| --- | --- | --- |
| `apps/api/account/iam-rollback.sql` | `09652f29716e` | 一致 |
| `apps/api/account/iam.sql` | `a2633a19eb7f` | 一致 |
| `apps/api/src/auth/account-pages.ts` | `b70ed35f485f` | 调整 |
| `apps/api/src/auth/accounts.ts` | `3a87b631cfc8` | 调整 |
| `apps/api/src/auth/http.ts` | `7f98b7192556` | 调整 |
| `apps/api/src/auth/iam.ts` | `ea779c632023` | 调整 |
| `apps/api/src/auth/registration/service.ts` | `2d206ac9978c` | 调整 |
| `apps/api/src/auth/registration/sms.ts` | `50d55483442a` | 一致 |
| `apps/api/src/auth/site-designation.ts` | `0f02828b6c6f` | 调整 |
| `apps/api/src/auth/site-menus.ts` | `e792f47be038` | 一致 |
| `apps/api/src/auth/site-provision.ts` | `ba86c46e25b3` | 调整 |

### 说明与公开契约（docs、contracts）

| 仓库相对路径 | PR #8 文件对象 ID 前 12 位 | 本次处理 |
| --- | --- | --- |
| `docs/accounts.md` | `06b23526b3cc` | 调整 |
| `docs/site-iam.md` | `2a4370677fdc` | 调整 |
| `packages/contracts/src/shared/identity.ts` | `19da55b11010` | 一致 |
| `packages/contracts/src/shared/index.ts` | `9c2b4bc0b474` | 调整 |

### 公共回归（tests）

| 仓库相对路径 | PR #8 文件对象 ID 前 12 位 | 本次处理 |
| --- | --- | --- |
| `test/account-entry.test.mjs` | `32e1108004ba` | 调整 |
| `test/account-recovery.mjs` | `cded6507bac5` | 调整 |
| `test/account-ui-fixture.mjs` | `ec6a05607714` | 调整 |
| `test/iam-designation.mjs` | `784546e03df9` | 调整 |
| `test/iam-principal.mjs` | `2da24ef34b5a` | 调整 |
| `test/iam-upgrade.mjs` | `899c04cc12e1` | 调整 |
| `test/registration-sites.mjs` | `945d04dc6e69` | 调整 |
| `test/registration-sms.mjs` | `48604856907a` | 调整 |
| `test/registration-ui.mjs` | `7dd45d311a2f` | 调整 |
| `test/registration.test.mjs` | `61c4ffe6e366` | 调整 |
| `test/site-browser.mjs` | `06b4e89c505a` | 调整 |
| `test/site-designation.mjs` | `1d31d3f15e1b` | 调整 |
| `test/site-iam.mjs` | `98840b0d76d4` | 调整 |
| `test/site-menus.mjs` | `c3269ab490dd` | 一致 |
| `test/site-postgres.mjs` | `b196d5f7a650` | 一致 |
| `test/workspace.test.mjs` | `6ee9b9d643a1` | 调整 |

## 依据

- 《BusinessPlatform 公共身份能力与三端接入约定》V1.0 设计评审稿，2026-12-31，第 6、126、201、215 行起。
- 《共效社管理后台 · platform 模块实施交接》2026-12-30 版，第 14、31、45、66 行起。
- 《公悟侯管理后台 · product 模块实施交接》2026-12-30 版，第 14、31、45、52 行起。
- 《个人登录、注册与账号中心 · enterprise 模块实施交接》2026-12-30 版，第 14、28、35、46 行起。
- 《数据平台 · sdk 模块边界核对单》2026-12-30 版，第 10、16、25 行起。
