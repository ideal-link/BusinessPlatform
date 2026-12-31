# 公共身份接入指南

## 版本与职责

三端接入范围、PR #8 的 59 项文件对照、待接收素材和回退条件见[公共身份整合与三端交接清单](identity-handoff.md)。

基于 main 2a15503 整合 PR #8 的 627b7a0。启用独立站点前先完成[身份库 V4 升级和指定](site-iam.md)。注册模拟沿用[隔离测试限制](accounts.md)，仅有证件密钥时仍关闭。测试码不证明手机号归属。

identity 维护身份、凭据、授权、审计及受控的身份基础设施。core 负责站点适配、请求绑定与资源操作校验。业务模块负责策略、品牌、页面、菜单和本级业务授权。统一账号管理只供 owner，分站授权只在本站处理。浏览器不持有数据库连接、身份存储及会话令牌。本次不改变经营事实、数据模型、事件、历史取数或 SDK。

## 前端使用

三端从 `@ideal-link/contracts/shared` 导入类型，通过 `@ideal-link/array-designer/identity` 使用客户端和通用控件。原包根入口、openPortal、businessRequest 与资源组件保留。新增子入口不依赖数组编辑器实现。客户端在同一挂载期保持稳定，切换站点时重新创建并卸载旧页面。

```tsx
const client = useMemo(() => createSiteClient({ site, basePath }), [site, basePath])
const { status, session, refresh, logout } = useSiteSession(client)
if (status === 'guest') return <SiteLoginForm login={async (login, password) => {
  await client.send({ action: 'login', login, password })
  await refresh()
}} />
if (!session) return <button onClick={refresh}>重新验证</button>
const props = { session, client, onRefresh: refresh, onExit: refresh, onNotice: notify }
const menus = visibleSiteMenus(session, registeredIds)
// 由应用从 menus 中选择当前页面。空集合只展示提示和退出。
```

- 后台应用装配 SiteAccountManager、SiteRoleManager，传入上述 props。通知回调只展示安全消息。PermissionTree 仅展示本人可授予的操作，UserPicker 接收本站候选查询。品牌、导航、业务确认框、指定流程仍由应用维护。退出按钮调用 logout，失败先核实会话。
- 传入的 basePath 是同源代理前缀，例如 /work。客户端请求从该前缀解析，不能由回跳参数指定域名。会话恢复时重新核实。401 清屏，403 复查权限，409 刷新版本及受影响人数。超时、非 JSON 和响应丢失不得自动重放写入。
- 新管理表单固定打开时的 session.me.account 为 expectedAccount。session.me.id 是统一用户 ID。角色编辑带行版本和原人数。人员、角色和站点版本不能互换。旧请求可以不传 expectedAccount，服务端仍按实际 Cookie 和操作权限检查。
- 个人端使用 createAccountClient({ basePath })。me 获取会话，post 调用已开放的个人操作，users 和 manage 管理统一账号。首次改密、扫码确认、旧单点顺序由应用控制。accountAccess 区分独立应用列表与旧角色、个人资格与岗位资格。应用列表为空不回退到旧角色。演示模式单独处理。旧单点仍由服务端校验来源、目标和挑战值。个人入口仅在 personal 严格为 true 时展示。
- 指定操作只在目标版本支持的部署使用。designationPolicy 对来源站、目标接受范围、部署范围和业务策略取交集。V4 在来源策略锁内构造可信租户、来源站账号与目标站，复核查看及编辑权限和上述范围，再在同一事务中完成目标站变更、撤权与审计。inspectDesignation 仅复查来源会话和目标快照，不能确认原执行结果时须人工核实，严禁自动重试。

## 服务端装配

startServer 的第四个参数可选传入 auth.adapters。既有菜单用 auth.menus，新模式由宿主按可信模块归属传入 sites，不可混用。个人能力沿用 auth.portal，只有真实 home 处理器及部署资源齐备才开放。仓库统一服务启动入口依然由仓库维护方负责。

```ts
const adapters = {
  sites: {
    platform: {
      site: 'platform',
      menus: [{ id: 'resource', label: '数组管理', actions: { view: '查看', grant: '授权' } }],
      actions: [
        { operation: 'platformCatalog', mode: 'read', permission: 'resource.view' },
        { operation: 'platformChange', mode: 'write', permission: { grant: 'resource.grant' } },
      ],
    },
  },
  pages: {
    platform: {
      root: trustedBuildDirectory,
      version: 'release_1',
      html: 'site.html',
      assets: ['assets/login.js', 'assets/login.css'],
    },
  },
} satisfies IdentityAdapters
```

示例只允许目录读取和授权。启用时按完整业务清单声明其他操作。账号和角色菜单由 identity 提供，不重复声明。未提供适配的站点沿用原目录。旧 POST /api 与独立路径共同使用公开路由表，资源写动作只允许已登记且与原权限一致的映射。错站、重复、缺失、读写类型冲突或权限替换应拒绝配置。适配配置仅由受信任的服务装配层提供，不对外暴露注册 API。

服务端在 `core/site-routes.ts` 对接模块公开路由，在 `core/site-bindings.ts` 校验并保存启动时的权限映射。显式配置的站点须声明读写两条操作，写动作集合不能为空，且各项权限均须在该站菜单出现。显式配置的动作清单在两种 BP_SITE_IAM 模式下都生效。未登记的动作返回 403，资源版本和业务事件不变。已登记的动作仍需通过原有身份检查，开启 IAM 时还要具备对应的站点权限。未配置 designation 时沿用 V4 的部署名单，空名单无人可指定。自定义 designation 必须同时提供 relation、acceptedSources 和 policy，缺项即拒绝装配。业务策略只能在部署名单内收窄。

pages 键 account、register 和两个后台标识分别对应 GET /account、/register/、/iam/{site}。每项只替换一个已启用的 GET。新旧页面仅在 GET 入口尾斜杠不匹配时使用相对重定向，保留代理前缀、单点查询参数及浏览器扫码片段。资源按 /identity-assets/{键}/{版本}/{相对资源名} 精确挂载，应用构建时写入对应 URL 并考虑反向代理前缀。构建根必须为独立可信产物目录，assets 只列匿名所需文件。服务端按后缀设置 MIME，拒绝上级路径、跨根符号链接和未知类型。旧版静态资源仍可用于回退。注册关闭时不挂新注册页，IAM 关闭时不挂后台页。原有 /?personal 和资源工作台的访问限制保持独立。

## 授权与恢复

原有初始六权只覆盖账号和角色管理。普通角色不能给自己或他人追加未持有权限。改派账号时，原角色和目标角色的权限均须在操作者授权范围内。超范围返回 403，保留原角色关联及账号、策略版本并记录拒绝审计。新增资源权限使用[站点授权说明](site-iam.md)中的受控部署命令。旧数据不自动扩权。V4 增量迁移与旧 GET 的回退分开执行。

按站点先验证实际产物、三域和同源模式、代理前缀、新旧 API、换号、超时、撤权、重放和未授权直调。检查脚本及样式的响应类型，避免登录页 200 被误认成资源。回退页面时撤下对应 pages 配置并恢复匹配资源，保留身份策略、会话撤销和审计。禁止通过关闭 IAM 恢复旧授权。权限策略回退需先审核存量授权和上线版本。合并前检查受保护模块审批、同一提交的三项 CI 及独立账号回归。

验证入口为 pnpm run check、pnpm test、隔离库 pnpm run test:postgres 和带浏览器的 pnpm run test:ui:postgres。test/shared-identity.test.mjs 使用模拟请求、服务端渲染与真实 Fastify 注入。隔离库用例 test/site-actions.mjs 覆盖两种身份模式及两条 API 入口，test/iam-designation.mjs 核对双向改派拒绝。浏览器用例 test/account-paths.mjs 通过 startServer 验证根路径与代理前缀下的页面地址和资源类型。三端页面上线仍需实际构建的浏览器验收。
