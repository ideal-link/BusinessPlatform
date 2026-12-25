# 公务云 Data SDK

`@ideal-link/database` · 0.8.0 · Node.js 24 · ObjectStack

服务端用这个 SDK 把数组分配到企业、部门和岗位，记录每次操作，再按权限查询、汇总和追溯。要在网页上配置组织、数组和数元，请打开 [BusinessPlatform 业务平台](../../README.md)。

## 先跑一个例子

在 BusinessPlatform 工作区根目录执行。示例使用临时数据库，运行结束后自动清理。

```sh
pnpm install --frozen-lockfile
pnpm run demo:sdk
```

材料员先登记 12 件。管理员把「清点数量」改名为「实收数量」，新增必填的「批次」。材料员再登记 8 件，批次为 B02。项目经理查到 **合计 20 件**，第一笔的批次仍为空。可对照[完整代码](examples/sdk.mjs)查看两版定义和查询结果。

## 接入业务系统

业务后端通过 `workspace:*` 引用本包，启动时用 `openDatabase` 打开租户库。每次请求用 `db.forActor` 获取当前岗位客户端。管理员负责组织与配置发布，岗位只在获授权的范围内读写。

| 需要做什么 | 从哪里开始 |
| --- | --- |
| 安装依赖、打开数据库、写一笔数据 | [安装与调用](docs/sdk.md) · [TypeScript 接口](sdk.d.mts) |
| 建部门、设岗位、安排任职、配置引用 | [组织基础数组与授权](docs/sdk.md#组织也是数组) |
| 发布标准并分配给产品与企业 | [三级数组](docs/sdk.md#三级数组的继承与授权) · [款项验收](../../docs/payment.md) |
| 调整数元，保留历史数据 | [发布规则和版本管理](docs/sdk.md#平台人员如何管理变更) |
| 追踪一次请求，订阅提交后的变更 | [上下文与事件](docs/sdk.md#请求上下文与平台事件) |
| 理解存储结构和旧系统迁移 | [数据层设计](docs/architecture.md) · [新旧概念对照](docs/legacy-map.md) |

## 验证与开发

- `pnpm --filter @ideal-link/database run test:sdk` 验证公开接口、组织权限、版本和事件。`pnpm run test:database` 运行数据层全量回归。
- `pnpm run demo:payment` 跟踪一笔 10,000 元申请如何核定并实付 9,600 元。见[四岗办理记录](evidence/payment.md)。
- `pnpm run explore` 打开本地取数演示，按条件组合数据并回查原始动作。更多场景见[示例与测试索引](docs/examples.md)。

PostgreSQL 使用独立租户 schema，SQLite WASM 使用独立租户文件。每个租户由一个服务实例持有。详见[PostgreSQL 启动与迁移](../../docs/postgres.md)。宿主系统负责登录、租户选择和管理员鉴权。跨企业交换与 DuckDB 分析仍在验证阶段。
