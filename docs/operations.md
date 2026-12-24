# 运行、验证与升级

[返回首页](../README.md) · [演示与验收](demo.md) · [开发接入](architecture.md)

## 本机启动

在仓库根目录使用 Node.js 24 和 npm。首次执行 `npm ci` 和 `npm run demo`，后续直接执行 `npm start`。源代码变化后重新构建。NestJS 由 TypeScript 编译到 `build/`，Vite 将网页输出到 `dist/`。服务只监听本机 127.0.0.1，默认端口为 3280。

默认数据文件是 `var/demo.sqlite`。每个目录只启动一个进程。首次使用空目录时生成 3 个部门、7 个岗位、5 类组织基础数组、4 套业务数组和 6 条虚构记录。要保留原数据再做一次演示，构建后在另一端口指定空目录。

```sh
DATA_DIR=./var/second PORT=3281 npm start
```

## 从 0.2 或 0.3 升级到 0.4

1. 停止服务，备份完整数据目录，在副本上验证新版本。执行 `npm ci`、`npm run build`，再使用副本目录执行 `npm start`。原生 Node.js 版本的旧命令 `node src/server.ts` 已停用。
2. SDK 0.6 自动建立平台事件日志和订阅进度表。原始动作和组织修订照常可查，升级前的历史记录不会生成平台事件。升级后的新提交按新规则记录。
3. 核对历史记录、变更事由和在岗范围，再验证一次岗位交接与重启。需要回退时恢复整份备份并切回旧应用。

### 更早使用 SDK 0.4 的版本

先停服，备份完整数据目录，在副本上验证。首次运行时恢复旧版 `pending.json` 尚未完成的发布，或读取库内已提交的组织版本。成功后将旧配置文件改名加上 `.imported`，后续重启直接调用 SDK 恢复。第一次新发布时，SDK 把旧版未变对象标记为导入，旧事件保留当年的组织地址。升级不追补没有记录的历史操作人。旧版没有显式基础授权时仍限本人和当前组织路径，需由管理员按需扩展后再演示三人统计。回退时请还原整份备份与旧应用。

## 重复验证

| 命令 | 范围 |
| --- | --- |
| `npm test` | [平台测试](../test/platform.test.ts)、[HTTP 测试](../test/http.test.ts)和[架构测试](../test/architecture.test.ts)，验证新旧接口、授权、幂等、换岗、版本、重启、并发发布及实例隔离 |
| `npm run test:ui` | [浏览器测试](../test/browser.mjs)，自动构建并启动临时服务，执行[演示路径](demo.md)，检查手机宽度和刷新后的数据。需安装 Chrome，也可用 `CHROME_PATH` 指定 Chromium 可执行文件 |
| `npm run test:upgrade -- ../old-bp` | [升级测试](../test/upgrade.mjs)。将旧版 `90ca5a0`、`60174cb` 或 `62ad5e3` 检出到相邻目录 `old-bp`，在该目录执行 `npm ci`。NestJS 版 `90ca5a0` 还要执行 `npm run build:server`。脚本用临时库验证 27 件旧记录、更名、交接、离岗撤权、重启 |
| `npm run build` | TypeScript 严格类型检查、NestJS 服务端编译、Vite 前端构建 |

## SDK 来源和升级

本仓库通过 npm 的本地文件依赖锁定 [Database 提交 c8ee5c1](https://github.com/ideal-link/Database/commit/c8ee5c1132a342eda9dcddeb52f0e4f08d34d247) 打出的私有包 `vendor/ideal-link-database-0.6.0.tgz`。包的 SHA-256 为 `f8fa83de2f20a316abd785c64db2753e227517b339080dee577cd60eac7b8843`。克隆业务仓库后无需额外访问私有 npm 源。

升级时在已核对版本的相邻 Database 仓库上执行 `npm pack ../Database --pack-destination vendor`，更新 `.gitignore` 例外，安装新文件并提交锁文件、包文件及版本说明。确认版本兼容和历史数据回放测试通过后再切换。保留本仓库和 SDK 包的私有可见性。

## 适用范围

本版支持一个演示企业、单次业务登记、组织变更、单数组统计及按部门对照当前任职。上级部门可按实例暂停或恢复，细粒度的数元授权在岗位侧配置。费用示例仅登记以分为单位的金额。完整付款审批、跨企业交换、企业自定义额度和任意跨数组报表设计器尚未接入本界面。正式上线前需由服务端从真实登录会话解析企业、人员、管理员资格与当前岗位，移除演示身份选择和调试回显，并补齐生产存储、备份和并发控制。
