const $ = (s) => document.querySelector(s),
  root = $('#app'),
  box = $('dialog')
const site = location.pathname.split('/').at(-1)
if (site !== 'platform' && site !== 'product') throw Error('站点不匹配')
const title = site === 'platform' ? '共效社管理后台' : '公悟侯管理后台'
const diamonds = 'M0 6.5 6.5 0 13 6.5 6.5 13Z M13 6.5 19.5 0 26 6.5 19.5 13Z M26 6.5 32.5 0 39 6.5 32.5 13Z'
const logo = site === 'product'
  ? $('#product-brand').innerHTML
  : `<span class="brand" role="img" aria-label="共效社">
      <svg aria-hidden="true" viewBox="0 0 52 35" fill="#258530">
        <path d="${diamonds}"/>
        <path d="${diamonds}" transform="translate(6.5 11)" fill="#1e4691"/>
        <path d="${diamonds}" transform="translate(13 22)"/>
      </svg>
      <span>共效社<small>GONG XIAO SHE</small></span>
    </span>`
const icon = (body) =>
  `<svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`
function loginCard(body) {
  document.title = title + '登录'
  root.innerHTML = `<div class="login-page ${site}">
    <section class="login">${logo}<h1>${title}</h1>${body}</section>
  </div>`
}
const esc = (x) =>
  String(x ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
let state,
  menu = '',
  page = 1,
  q = '',
  rows = [],
  timer,
  loading,
  checking,
  retryTimer,
  recovery,
  seq = 0
const can = (k) => state.rights.includes(k)
const btn = (action, label, style = '') =>
  '<button type="button" data-action="' +
  action +
  '" class="' +
  style +
  '">' +
  esc(label) +
  '</button>'
const clip = (text) =>
  '<span class="ellipsis" title="' + esc(text) + '">' + esc(text || '—') + '</span>'
function adminBadge(account, detail = false) {
  if (account.isSuperAdmin === true) {
    const note = '由共效社指定，无需角色，拥有本站全部已开放权限及后续新增权限。仅共效社可更换。'
    return '<span class="initial-admin super-admin" title="' + note + '">超级管理员</span>' +
      (detail ? '\n' + note : '')
  }
  if (account.isInitialAdmin !== true) return ''
  const note = '本站首次开通的账号，权限由当前角色决定。'
  return '<span class="initial-admin" title="' + note + '">初始管理员</span>' +
    (detail ? '\n' + note : '')
}
function statusLabel(row, editable) {
  const label = row.enabled ? '启用' : '禁用'
  if (row.isSuperAdmin) return label
  const style = row.enabled ? 'on' : 'off'
  return editable ? btn('status', label, style) : '<span class="' + style + '">' + label + '</span>'
}
const stamp = (value) =>
  new Date(value).toLocaleString('sv-SE', { timeZone: 'Asia/Shanghai' }).slice(0, 16)
const required = '<b aria-hidden="true">*</b>'
function pagination(total) {
  const n = Math.ceil(total / 10)
  const first = Math.max(1, Math.min(page - 3, n - 6))
  const pages = Array.from({ length: Math.min(n, 7) }, (_, i) => first + i)
  return (
    '<footer class="pages">' +
    (first > 1 ? btn('page-1', '首页') : '') +
    pages.map((i) => btn('page-' + i, i, i === page ? 'primary' : '')).join('') +
    (first + 6 < n ? btn('page-' + n, '末页') : '') +
    '</footer>'
  )
}
function toast(message) {
  clearTimeout(timer)
  $('[role=status]').textContent = message
  timer = setTimeout(() => ($('[role=status]').textContent = ''), 4000)
}
const unavailable = '暂时无法验证，请稍后重试'
async function api(action, data = {}, signal) {
  const result = await accountRequest(location.origin + location.pathname, { action, ...data }, { site: true, signal })
  if (action === 'session' && (!result.me?.account || !Array.isArray(result.rights) ||
      !Array.isArray(result.menus) || !Number.isInteger(result.version)))
    throw Object.assign(Error(unavailable), { uncertain: true })
  if ((action.includes('.') || action === 'logout' || action === 'login') &&
      typeof result.exit !== 'boolean')
    throw Object.assign(Error(unavailable), { uncertain: true })
  return result
}
function login(message = '', retry) {
  clearTimeout(retryTimer)
  recovery = retry
  loading?.abort()
  loading = null
  checking = null
  seq++
  state = null
  box.close()
  box.replaceChildren()
  rows = []
  menu = ''
  page = 1
  q = ''
  if (retry) {
    loginCard(`<div role="alert" class="error">${esc(message)}</div>
      <div class="retry-actions">
        ${retry === 'session' ? '<button class="switch-account">切换账号</button>' : ''}
        <button class="primary">${retry === 'logout' ? '重试退出' : '重新验证'}</button>
      </div>`)
    if (retry === 'session') $('.switch-account').onclick = logout
    const button = $('.login .primary')
    button.onclick = () => {
      if (retry === 'logout') return logout()
      button.disabled = true
      refresh()
    }
    if (retry === 'session' && navigator.onLine)
      retryTimer = setTimeout(() => button.click(), 5000)
    return
  }
  loginCard(`<form>
    <label for="login-id">账号</label>
    <div class="fieldbox">
      ${icon('<rect x="5.5" y="2" width="13" height="20" rx="2.5"/><path d="M11 18.5h2"/>')}
      <input id="login-id" required autocomplete="username" placeholder="请输入手机号或初始账号">
    </div>
    <label for="login-secret">密码</label>
    <div class="fieldbox">
      ${icon('<rect x="4" y="10" width="16" height="12" rx="2"/><path d="M7 10V7a5 5 0 0 1 10 0v3M12 15v2"/>')}
      <input id="login-secret" required type="password" autocomplete="current-password" placeholder="请输入密码" maxlength="128">
      <button type="button" class="eye" aria-label="显示密码">
        ${icon('<path d="M2 12Q12 -3 22 12Q12 27 2 12Z"/><circle cx="12" cy="12" r="3"/><path class="slash" d="M3 3l18 18"/>')}
      </button>
    </div>
    <div class="feedback ${message === '已退出当前后台' ? '' : 'error'}" role="alert">${esc(message)}</div>
    <button class="primary" type="submit">登录</button>
  </form>`)
  const secret = $('#login-secret')
  const eye = $('.eye')
  const button = $('.login .primary')
  const feedback = $('.feedback')
  function reveal(show) {
    secret.type = show ? 'text' : 'password'
    eye.setAttribute('aria-label', show ? '隐藏密码' : '显示密码')
  }
  eye.onclick = () => reveal(secret.type === 'password')
  $('.login form').onsubmit = async (e) => {
    e.preventDefault()
    if (button.disabled) return
    button.disabled = true
    eye.disabled = true
    reveal(false)
    feedback.textContent = ''
    button.textContent = '正在登录…'
    const id = seq
    try {
      await api('login', { login: $('#login-id').value.trim(), password: secret.value })
      if (id !== seq) return
      button.textContent = '正在确认访问权限…'
      await refresh()
    } catch (err) {
      if (id !== seq) return
      if (err.status === 403 && err.message.includes('当前后台无有效访问权限')) {
        loginCard(`<div class="denied" role="alert"><h2>暂无访问权限</h2>${esc(err.message)}</div>
          <button class="primary">切换账号</button>`)
        const change = $('.login .primary')
        change.onclick = () => {
          login()
          $('#login-id').focus()
        }
        change.focus()
        return
      }
      feedback.classList.add('error')
      feedback.textContent = err.status === 401 ? '账号或密码错误' : err.status ? err.message : unavailable
    } finally {
      secret.value = ''
      button.disabled = false
      eye.disabled = false
      button.textContent = '登录'
    }
  }
}
async function logout() {
  history.replaceState(null, '', location.pathname)
  login('正在退出…', 'logout')
  $('.login .primary').disabled = true
  try {
    await api('logout')
    login('已退出当前后台')
  } catch {
    // Only a definitive denial confirms that the old session no longer works.
    try {
      await api('session')
    } catch (err) {
      if (err.status === 401) return login('已退出当前后台')
    }
    login('暂时无法确认是否已退出，请重试退出。', 'logout')
  }
}
function modal(title, body, save) {
  box.innerHTML =
    '<form novalidate><div class="title"><h2 id="dialog-title">' +
    esc(title) +
    '</h2>' +
    '<button type="button" aria-label="关闭" data-action="close">关闭</button>' +
    '</div><div class="body">' +
    body +
    '<div role="alert" class="error"></div>' +
    (save
      ? '<footer>' + btn('close', '取消') + '<button class="primary">确定</button></footer>'
      : '') +
    '</div></form>'
  box.showModal()
  const form = box.querySelector('form')
  form.onsubmit = async (e) => {
    e.preventDefault()
    if (!save || loading) return
    const pending = new AbortController()
    loading = pending
    const submit = form.querySelector('button.primary')
    submit.disabled = true
    try {
      await save()
    } catch (err) {
      if (loading !== pending || !box.open) return
      if (err.status === 401) return login(err.message)
      if (
        err.status === 403 ||
        (err.status === 409 &&
          err.message !== '角色名称已存在' &&
          !err.message.includes('请至少保留'))
      ) {
        box.close()
        await refresh()
        if (!state) return
        if (err.message.includes('请勿重复添加') && menu === 'account' && can('account.edit')) {
          try {
            await accountForm()
          } catch (error) {
            return readError(error)
          }
          if (box.open) $('dialog .error').textContent = err.message
        } else toast(err.message)
      } else {
        const error = $('dialog .error')
        error.textContent = err.message
        error.scrollIntoView({ block: 'nearest' })
      }
    } finally {
      if (loading === pending) loading = null
      submit.disabled = false
    }
  }
}
function readError(err) {
  if (err.status === 401) return login(err.message)
  if (err.status === 403) return refresh()
  toast(err.message)
}
// Replace the editor with the same confirmation dialog used for status and deletion.
function confirmChange(message, apply) {
  const editor = box.firstElementChild
  modal('操作确认', '<p>' + esc(message) + '</p>', async () => {
    try {
      await apply()
    } catch (err) {
      if (err.message === '角色名称已存在') box.replaceChildren(editor)
      throw err
    }
  })
}
function shell(s) {
  const visible = s.menus.filter((m) => can(m.id + '.view'))
  if (!menu && location.hash) {
    const target = location.hash.slice(1)
    if (visible.some((m) => m.id === target)) menu = target
    else toast('无访问权限，请联系管理员')
  }
  if (!visible.some((m) => m.id === menu)) {
    menu = visible[0].id
    page = 1
    q = ''
  }
  history.replaceState(null, '', '#' + menu)
  document.title = title
  root.innerHTML =
    '<header>' +
    logo +
    '<strong>管理后台</strong>' +
    btn('messages', '我的消息') +
    btn('profile', '登录人：' + s.me.name) +
    '</header><nav aria-label="后台菜单">' +
    visible.map((m) => btn('nav-' + m.id, m.label, menu === m.id ? 'selected' : '')).join('') +
    '</nav><main></main>'
  $('nav .selected').setAttribute('aria-current', 'page')
  $('nav .selected').scrollIntoView({ block: 'nearest' })
  if (menu === 'account' || menu === 'role') return true
  const current = visible.find((m) => m.id === menu)
  if (menu === 'frontend' && !current.example && !current.entry) return true
  $('main').innerHTML =
    '<h3>' +
    esc(current.label) +
    '</h3>' +
    (!current.example
      ? '<a href="' +
        (menu === 'resource' ? '/' + site + '/?resources=1' : esc(current.entry)) +
        '">进入' +
        esc(current.label) +
        ' →</a>'
      : '<article>业务页面权限示例　' +
        Object.entries(current.actions)
          .filter(([key]) => can(menu + '.' + key))
          .map(([, label]) => btn('example', label))
          .join('') +
        '</article>')
  return false
}
async function refresh(poll = false) {
  // A slow answer must not be invalidated by the next timer or focus event.
  if (poll && (checking || loading)) return
  clearTimeout(retryTimer)
  const id = ++seq
  checking = id
  try {
    const s = await api('session')
    if (id !== seq) return
    recovery = null
    if (
      poll && menu !== 'frontend' &&
      state?.version === s.version &&
      state.me.account === s.me.account &&
      JSON.stringify(state.menus) === JSON.stringify(s.menus) &&
      JSON.stringify(state.rights) === JSON.stringify(s.rights)
    )
      return
    if (state && state.me.account !== s.me.account) {
      menu = ''
      q = ''
      page = 1
    }
    const lost = menu && !s.rights.includes(menu + '.view')
    if (box.open && poll) {
      if (
        state?.me.account === s.me.account &&
        !lost &&
        state.rights.every((k) => s.rights.includes(k))
      )
        return
      toast('权限已变更，本次修改未保存。')
    }
    box.close()
    box.replaceChildren()
    rows = []
    state = s
    if (lost) toast('当前页面访问权限已取消。')
    if (!shell(s)) return
    const data = await api(menu + 's', { q, page })
    if (id !== seq) return
    if (menu === 'frontend') {
      rows = [data]
      $('main').innerHTML =
        '<div class="table-scroll"><table aria-label="服务前端管理"><thead><tr><th>服务前端</th><th>开通状态</th>' +
        '<th>超级管理员</th><th>操作</th></tr></thead><tbody><tr data-i="0"><td>' +
        esc(data.label) + '</td><td>' + (data.current ? '已开通' : '未开通') + '</td><td>' +
        (data.current ? display(data.current) : '—') + '</td><td>' +
        (data.allowed ? btn('designate', data.current ? '编辑' : '开通') : '只读') +
        '</td></tr></tbody></table></div>' +
        '<p class="muted">每个服务前端仅有一名超级管理员，拥有本站全部权限。仅共效社可更换。</p>'
      return
    }
    if (!data.rows.length && page > 1) {
      page = Math.max(1, Math.ceil(data.total / 10))
      return refresh()
    }
    rows = data.rows
    const a = menu === 'account',
      edit = can(menu + '.edit'),
      del = can(menu + '.delete')
    const cols = a
      ? '序号 账号 姓名 角色 创建人 创建时间 状态 操作'
      : '序号 角色 权限 描述 关联账号数量 状态 操作'
    const cell = (x) => '<td>' + clip(x) + '</td>'
    $('main').innerHTML =
      '<form class="bar">' +
      (a
        ? '<input aria-label="搜索姓名或账号" placeholder="搜索姓名/账号" maxlength="100" value="' +
          esc(q) +
          '"><button class="primary">查询</button><span class="spacer"></span>'
        : '') +
      (edit ? btn('add', a ? '添加账号' : '添加角色', 'primary') : '') +
      '</form><div class="table-scroll"><table><thead><tr>' +
      cols
        .split(' ')
        .map((x) => '<th>' + x + '</th>')
        .join('') +
      '</tr></thead><tbody>' +
      rows
        .map(
          (r, i) =>
            '<tr data-i="' +
            i +
            '"><td>' +
            ((page - 1) * 10 + i + 1) +
            '</td>' +
            (a
              ? '<td class="account-phone">' + clip(r.profile.phone) +
                (r.isSuperAdmin ? '' : adminBadge(r)) + '</td>' +
                cell(r.profile.name) +
                (r.isSuperAdmin ? '<td>' + adminBadge(r) + '</td>' : cell(r.role ? r.roleName : '—')) +
                cell(r.by) + cell(stamp(r.created))
              : cell(r.name) +
                '<td>' +
                btn('detail', '查看权限') +
                clip(r.permissions.flatMap((m) => m.actions.map((op) => m.label + op)).join('、')) +
                '</td>' +
                cell(r.description) +
                '<td>' +
                (can('account.view') ? btn('members', r.count) : r.count) +
                '</td>') +
            '<td>' +
            statusLabel(r, edit) +
            '</td><td>' +
            (a ? btn('detail', '查看') : '') +
            (edit && !r.isSuperAdmin ? btn('edit', '编辑') : '') +
            (del && !r.isSuperAdmin ? btn('delete', '删除') : '') +
            (!a && !edit && !del ? '—' : '') +
            '</td></tr>',
        )
        .join('') +
      '</tbody></table></div>' +
      (rows.length ? pagination(data.total) : '<p class="empty">暂无数据</p>')
    $('main form').onsubmit = (e) => {
      e.preventDefault()
      q = $('main input').value.trim()
      page = 1
      refresh()
    }
  } catch (err) {
    if (id !== seq) return
    if (err.uncertain) login(unavailable, 'session')
    else login(!state && err.status === 401 ? '' : err.message)
  } finally {
    if (checking === id) checking = null
  }
}
async function commit(op, r, data = {}) {
  const id = ++seq
  const source = menu
  const pending = loading
  const form = box.querySelector('form')
  const cancel = form.querySelector('footer [data-action=close]')
  cancel.textContent = '停止等待'
  const fields = [...form.querySelectorAll('input, select, textarea')].filter((f) => !f.disabled)
  for (const field of fields) field.disabled = true
  let result
  try {
    result = await api(source + '.' + op, {
      expectedAccount: state.me.account,
      id: r?.id,
      version: r?.version,
      count: r?.count,
      ...data,
    }, pending.signal)
  } catch (err) {
    if (id !== seq) return
    if (!err.uncertain) throw err
    // A designation advances the target version. A manual retry also reuses
    // its request ID, even when the source session version is unchanged.
    cancel.disabled = true
    cancel.textContent = '核对中…'
    form.querySelector('.error').textContent = '正在核对保存结果…'
    let current
    try {
      current = await api('session')
    } catch (checkError) {
      if (id !== seq) return
      return login(
        checkError.uncertain ? unavailable + '。保存结果待核实。' : checkError.message,
        checkError.uncertain ? 'session' : undefined,
      )
    }
    if (id !== seq) return
    if (
      current.me.account !== state.me.account ||
      current.version !== state.version ||
      JSON.stringify(current.rights) !== JSON.stringify(state.rights)
    ) {
      box.close()
      page = 1
      q = ''
      await refresh()
      if (state) toast('数据已更新，请核对最新列表，避免重复提交。')
      return
    }
    throw Error('暂时无法确认保存结果，复核时数据尚未变化。请核对后再重试。')
  } finally {
    for (const field of fields) field.disabled = false
    cancel.disabled = false
    cancel.textContent = '取消'
  }
  if (id !== seq) return
  box.close()
  if (result.exit)
    return login(
      r?.id === state.me.account && ['delete', 'status'].includes(op)
        ? '已' + (op === 'delete' ? '删除' : '禁用') + '本人账号，已退出当前后台。'
        : '当前后台访问权限已失效，请联系管理员。',
    )
  if (!r) {
    page = 1
    q = ''
  }
  await refresh()
  if (state && op === 'designate') return toast(result.changed ? '超级管理员已更新' : '超级管理员未变更')
  if (state && can(source + '.view'))
    toast(
      op === 'edit' &&
        r.rights.length === data.rights.length &&
        r.rights.every((x) => data.rights.includes(x))
        ? '保存成功'
        : '操作成功，权限已更新',
    )
}
function permissionTree(rights) {
  return state.menus
    .map(
      ({ id, label, actions }) =>
        '<div class="group"><button type="button" aria-label="展开或折叠" aria-expanded="false"></button>' +
        '<label><input type="checkbox" data-group="' +
        id +
        '"> ' +
        esc(label) +
        '</label><div class="sub" hidden>' +
        Object.entries(actions)
          .map(([key, text]) => {
            const code = id + '.' + key
            return (
              '<label><input type="checkbox" value="' +
              code +
              '" ' +
              (rights.includes(code) ? 'checked' : '') +
              '> ' +
              esc(text) +
              '</label>'
            )
          })
          .join('') +
        '</div></div>',
    )
    .join('')
}
function bindGroup(node) {
  const parent = node.querySelector('[data-group]')
  const items = [...node.querySelectorAll('input[value]')]
  const view = items.find((x) => x.value.endsWith('.view'))
  const toggle = node.querySelector('button')
  const sub = node.querySelector('.sub')
  function expand(open) {
    toggle.setAttribute('aria-expanded', String(open))
    sub.hidden = !open
  }
  function sync() {
    parent.checked = items.every((x) => x.checked)
    parent.indeterminate = !parent.checked && items.some((x) => x.checked)
  }
  sync()
  toggle.onclick = () => expand(sub.hidden)
  node.onchange = ({ target }) => {
    if (target === parent || (target === view && !view.checked))
      items.forEach((x) => (x.checked = target.checked))
    else if (target.checked) view.checked = true
    expand(true)
    sync()
  }
}
function roleForm(r) {
  const limit = '角色名称最多 30 个字符，描述最多 200 个字符。'
  const invalid = () =>
    [...$('#rn').value.trim()].length > 30 || [...$('#desc').value.trim()].length > 200
  modal(
    r ? '编辑角色' : '添加角色',
    '<label class="row">' +
      required +
      '角色：<input id="rn" aria-label="角色名称" placeholder="请输入角色名称" required value="' +
      esc(r?.name) +
      '"></label><div class="row">权限：<div class="tree" role="group" aria-label="权限">' +
      permissionTree(r?.rights ?? []) +
      '</div></div><label class="row">描述：<textarea rows="3" id="desc" placeholder="请输入描述">' +
      esc(r?.description) +
      '</textarea></label>',
    async () => {
      const data = {
        name: $('#rn').value.trim(),
        description: $('#desc').value.trim(),
        rights: [...box.querySelectorAll('.tree input[value]:checked')].map((x) => x.value),
      }
      if (!data.name) throw Error('请输入角色名称')
      if (invalid()) throw Error(limit)
      const save = () => commit(r ? 'edit' : 'create', r, data)
      if (r?.count) return confirmChange('角色变更将立即影响 ' + r.count + ' 个关联账号。', save)
      await save()
    },
  )
  box.querySelector('form').oninput = () => {
    const exceeded = invalid()
    $('dialog .error').textContent = exceeded ? limit : ''
    $('dialog button.primary').disabled = exceeded
  }
  box.querySelectorAll('.group').forEach(bindGroup)
}
const display = (u) => esc(u.name) + '　' + esc(u.phone)
function confirmDesignation(service, selected) {
  if (!selected) throw Error('请选择有效的已注册用户')
  const alias = $('#alias')?.value.trim()
  if (alias && !/^[a-zA-Z][a-zA-Z0-9_]{3,31}$/.test(alias))
    throw Error('别名须为 4–32 位，以英文字母开头，仅含英文字母、数字和下划线。')
  const command = {
    target: service.target, userId: selected.id, version: service.version,
    requestId: crypto.randomUUID(), alias: alias || undefined,
  }
  const name = u => u.name + '（' + u.phone + '）'
  const old = service.current
  const message = old?.id === selected.id
    ? '保留' + name(selected) + '为超级管理员，权限不变。'
    : (old ? '将移除原超级管理员' + name(old) + '的本站账号，原会话、旧表单及初始别名立即失效。' : '') +
      '确认指定' + name(selected) + '为超级管理员？将授予本站全部权限，如已有启用账号将解除原角色。'
  return confirmChange(service.label + '　' + message, () => commit('designate', null, command))
}

async function accountForm(r, service) {
  const request = seq
  const lookup = service ? 'candidates' : 'choices'
  let { users, roles = [], more } = await api(lookup)
  if (request !== seq) return
  const active = roles.some((x) => x.id === r?.role)
  const current = r && !active ? (r.role ? esc(r.roleName) + '（已禁用）' : '未分配') : '请选择'
  const user = r
    ? '<span>' + display(r.profile) + '</span>'
    : '<select required id="user"><option value="">请选择已注册用户</option>' +
      users.map((x) => '<option value="' + x.id + '">' + display(x) + '</option>').join('') +
      '</select>'
  modal(
    service ? (service.current ? '编辑服务前端' : '开通服务前端') : r ? '编辑账号' : '添加账号',
    (service ? '<p>服务前端　' + esc(service.label) + '</p>' : '') +
    (service?.current ? '<p>当前超级管理员　' + display(service.current) + '</p>' : '') +
    (r ? '' : '<div class="row"><input id="lookup" maxlength="100" placeholder="姓名或手机号" aria-label="查找用户"><button type="button" id="lookupButton">查询</button></div>') +
    '<label class="row">' +
      required +
      (service ? '超级管理员：' : '用户：') +
      user +
      '</label>' +
      (r ? '' : '<div class="candidatePages"><button type="button" id="prevUser">上一页</button><span id="candidatePage"></span><button type="button" id="nextUser">下一页</button></div>') +
      (service
        ? (service.version === 0
          ? '<label class="row">初始别名：<input id="alias" maxlength="32" placeholder="可选，仅首次开通可设"></label>'
          : '') + (service.current
            ? '<p>更换后原超级管理员将失去本站访问权，新任无需角色即拥有本站全部权限。</p>'
            : '<p>开通后无需角色即拥有本站全部权限。</p>')
        : '<label class="row">' +
      required +
      '角色：<select id="role" required><option value="">' +
      current +
      '</option>' +
      roles
        .map(
          (x) =>
            '<option value="' +
            x.id +
            '" ' +
            (x.id === r?.role ? 'selected' : '') +
            '>' +
            esc(x.name) +
            '（启用）</option>',
        )
        .join('') +
      '</select></label>' +
      (r
        ? '<p>当前角色　' + (active ? esc(r.roleName) + '（启用）' : current) + '</p>'
        : '<p class="muted">使用统一用户密码，仅开通当前后台。</p>') +
      '<div id="warn"></div>'),
    async () => {
      if (service) return confirmDesignation(service, users.find(u => u.id === $('#user').value))
      if (!r && !$('#user').value) throw Error(users.length ? '请选择用户' : '暂无可添加用户')
      const role = $('#role').value
      if (r && (role === r.role || (!active && !role))) return box.close()
      if (!role) throw Error('请选择启用的角色')
      const save = () =>
        commit(r ? 'assign' : 'create', r, r ? { role } : { role, id: $('#user').value })
      if (r?.id === state.me.account)
        return confirmChange('修改自己的角色将立即改变当前访问权限。', save)
      await save()
    },
  )
  if (!r) {
    let currentPage = 1, term = ''
    const select = $('#user'), input = $('#lookup'), search = $('#lookupButton')
    const prev = $('#prevUser'), next = $('#nextUser')
    const update = () => {
      $('.candidatePages').hidden = currentPage === 1 && !more
      prev.disabled = currentPage === 1
      next.disabled = !more
      $('#candidatePage').textContent = '第 ' + currentPage + ' 页'
      $('dialog .error').textContent = users.length ? '' : '暂无可添加用户'
      $('dialog button.primary').disabled = !users.length
    }
    update()
    async function load(n, query = term) {
      if (search.disabled || loading) return
      search.disabled = prev.disabled = next.disabled = select.disabled = true
      $('dialog button.primary').disabled = true
      try {
        const result = await api(lookup, { page: n, q: query })
        if (!select.isConnected || !box.open) return
        users = result.users
        more = result.more
        currentPage = n
        term = query
        select.replaceChildren(new Option('请选择已注册用户', ''),
          ...users.map(u => new Option(u.name + '　' + u.phone, u.id)))
        update()
      } catch (err) {
        if (!select.isConnected || !box.open) return
        update()
        if (err.status === 401 || err.status === 403) return readError(err)
        $('dialog .error').textContent = err.message
      } finally {
        search.disabled = select.disabled = false
      }
    }
    search.onclick = () => load(1, input.value.trim())
    input.onkeydown = e => {
      if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault()
        search.click()
      }
    }
    prev.onclick = () => load(currentPage - 1)
    next.onclick = () => load(currentPage + 1)
  }
  if (service) return
  $('#role').onchange = () =>
    ($('#warn').textContent = roles.find((x) => x.id === $('#role').value)?.empty
      ? '角色暂无权限，分配后暂不能登录。'
      : '')
  $('#role').onchange()
}
function stopWaiting() {
  if (!loading) return box.close()
  loading.abort()
}
box.oncancel = (e) => {
  if (!loading) return
  e.preventDefault()
  stopWaiting()
}
document.onclick = async (e) => {
  const k = e.target.dataset.action
  if (k === 'close') return stopWaiting()
  if (!k || loading || !state) return
  const r = rows[e.target.closest('tr')?.dataset.i]
  try {
    if (k === 'messages') return toast('暂无新消息')
    if (k === 'example') return toast('仅演示操作可见性')
    if (k === 'profile')
      return modal(
        '个人信息',
        '<p>' +
          display(state.me) +
          '</p><p>' +
          esc(state.me.role) +
          '</p>' +
          btn('logout', '退出登录', 'danger'),
      )
    if (k === 'logout') return logout()
    if (k === 'members') {
      modal('关联账号', '<p id="memberList">正在查询…</p><button type="button" id="moreMembers">加载更多</button>')
      const list = $('#memberList'), more = $('#moreMembers')
      let n = 1
      more.onclick = async () => {
        more.disabled = true
        try {
          const result = await api('members', { id: r.id, paged: true, page: n })
          if (!list.isConnected || !box.open) return
          list.innerHTML = (n === 1 ? '' : list.innerHTML + '\n') + (result.rows.map(display).join('\n') || '暂无关联账号')
          more.hidden = !result.more
          n++
        } catch (err) {
          if (list.isConnected && box.open) readError(err)
        } finally { more.disabled = false }
      }
      return more.click()
    }
    if (k === 'detail')
      return modal(
        r.profile ? '查看账号' : '角色权限',
        '<p>' +
          (r.profile
            ? display(r.profile) +
              adminBadge(r, true) +
              '\n角色　' +
              esc(r.isSuperAdmin || r.role ? r.roleName : '—') +
              '\n状态　' +
              (r.enabled ? '启用' : '禁用') +
              '\n创建人　' +
              esc(r.by) +
              '\n创建时间　' +
              stamp(r.created)
            : '<strong>' +
              esc(r.name) +
              '</strong></p><p>' +
              esc(r.description) +
              '</p><p>' +
              (r.permissions
                .map((m) => esc(m.label) + '　' + esc(m.actions.join('、')))
                .join('<br>') || '暂无权限')) +
          '</p>',
      )
    if (r?.isSuperAdmin) return
    if (k === 'designate' && r?.allowed) {
      // Target role and account changes can advance its revision between polls.
      // Show the current assignee and freeze that snapshot for confirmation.
      const request = seq
      const service = await api('frontends')
      if (request !== seq) return
      if (!service.allowed || service.target !== r.target) return refresh()
      return await accountForm(undefined, service)
    }
    if (k === 'add' || k === 'edit') return await (menu === 'role' ? roleForm(r) : accountForm(r))
    if (k === 'delete' || k === 'status') {
      const verb = k === 'delete' ? '删除' : r.enabled ? '禁用' : '启用'
      const hint = r.profile
        ? r.id === state.me.account
          ? '成功后将退出当前后台。'
          : k === 'delete'
            ? '仅解除本站资格，保留注册用户及其他后台账号。'
            : '仅影响当前后台。变更立即生效。'
        : '影响 ' +
          r.count +
          ' 个关联账号。' +
          (k === 'delete'
            ? '将解除 ' + r.count + ' 个账号的关联，相关账号将无法登录。'
            : '保留关联关系，变更立即生效。')
      return modal(
        '操作确认',
        r.id === state.me.account
          ? '<p>确认' + verb + '自己的后台账号？操作成功后将退出当前后台。</p>'
          : '<p>确认' + verb + '「' + esc(r.profile?.name ?? r.name) + '」？' + hint + '</p>',
        () => commit(k, r, k === 'status' ? { enabled: !r.enabled } : {}),
      )
    }
    if (k.startsWith('page-')) page = Number(k.slice(5))
    else if (k.startsWith('nav-')) {
      menu = k.slice(4)
      q = ''
      page = 1
    } else return
    await refresh()
  } catch (err) {
    if (state) readError(err)
  }
}
setInterval(() => {
  if (state && !loading && !document.hidden && $('main')?.children.length) refresh(true)
}, 5000)
addEventListener('pageshow', (event) => {
  if (recovery === 'logout') return
  if (event.persisted) login('正在验证…', 'session')
  refresh()
})
addEventListener('online', () => {
  if (recovery === 'session' && !checking) refresh()
})
addEventListener('offline', () => {
  if (state) login(unavailable + (loading ? '。保存结果待核实。' : ''), 'session')
})
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && state && !loading) refresh(true)
})

addEventListener('hashchange', () => {
  if (state && !loading) {
    menu = ''
    page = 1
    q = ''
    refresh()
  }
})
