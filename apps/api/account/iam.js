const $ = (s) => document.querySelector(s),
  root = $('#app'),
  box = $('dialog')
const site = location.pathname.split('/')[2],
  title = site === 'platform' ? '共效社管理平台' : '公悟侯管理平台'
document.title = title
const logo =
  '<svg aria-hidden="true" width="37" height="26">' +
  Array.from(
    { length: 9 },
    (_, i) =>
      '<path fill="' +
      (i >= 3 && i < 6 ? '#29529b' : '#28833b') +
      '" transform="translate(' +
      (5 + (i % 3) * 9 + Math.floor(i / 3) * 4) +
      ' ' +
      (5 + Math.floor(i / 3) * 8) +
      ')" d="M0 -4L4 0 0 4 -4 0Z"/>',
  ).join('') +
  '</svg>'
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
  loading = false,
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
async function api(action, data = {}) {
  const res = await fetch('/iam/' + site, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-BP-Request': '1' },
    body: JSON.stringify({ action, ...data }),
  })
  const value = await res.json()
  if (!res.ok)
    throw Object.assign(Error(res.status === 503 ? '暂时无法验证，请稍后重试' : value.error), {
      status: res.status,
    })
  return value
}
function login(message = '') {
  seq++
  state = null
  box.close()
  box.replaceChildren()
  rows = []
  menu = ''
  page = 1
  q = ''
  root.innerHTML =
    '<div class="login-page"><section><h1>欢迎登录' +
    title +
    '</h1><form class="login"><label>' +
    required +
    ' 账号<input required autocomplete="username" placeholder="请输入手机号或初始账号"></label><label>' +
    required +
    ' 密码<input required type="password" autocomplete="current-password" placeholder="请输入密码" maxlength="128"></label><div role="alert" class="error">' +
    esc(message) +
    '</div><button class="primary">登录</button></form><small>Copyright © 理想连线</small></section></div>'
  $('.login').onsubmit = async (e) => {
    e.preventDefault()
    const button = $('.login button')
    if (button.disabled) return
    button.disabled = true
    try {
      await api('login', { login: $('.login input').value, password: $('[type=password]').value })
      await refresh()
    } catch (err) {
      $('.error').textContent =
        err.status === 401
          ? '账号或密码错误'
          : err.status
            ? err.message
            : '暂时无法验证，请稍后重试'
    } finally {
      button.disabled = false
    }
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
    loading = true
    try {
      await save()
    } catch (err) {
      if (
        err.status === 401 ||
        err.status === 403 ||
        (err.status === 409 &&
          err.message !== '角色名称已存在' &&
          !err.message.includes('请至少保留'))
      ) {
        box.close()
        await refresh()
        if (err.message.includes('请勿重复添加') && menu === 'account' && can('account.edit')) {
          await accountForm()
          $('dialog .error').textContent = err.message
        } else toast(err.message)
      } else {
        const error = $('dialog .error')
        error.textContent = err.message
        error.scrollIntoView({ block: 'nearest' })
      }
    } finally {
      loading = false
    }
  }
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
  root.innerHTML =
    '<header>' +
    logo +
    '<strong>' +
    title +
    '</strong>' +
    btn('messages', '我的消息') +
    btn('profile', '登录人：' + s.me.name) +
    '</header><nav aria-label="后台菜单">' +
    visible.map((m) => btn('nav-' + m.id, m.label, menu === m.id ? 'selected' : '')).join('') +
    '</nav><main></main>'
  $('nav .selected').setAttribute('aria-current', 'page')
  $('nav .selected').scrollIntoView({ block: 'nearest' })
  if (menu === 'account' || menu === 'role') return true
  const current = visible.find((m) => m.id === menu)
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
  const id = ++seq
  try {
    const s = await api('session')
    if (id !== seq) return
    if (
      poll &&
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
      '</form><table><thead><tr>' +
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
              ? [r.profile.phone, r.profile.name, r.role ? r.roleName : '—', r.by, stamp(r.created)]
                  .map(cell)
                  .join('')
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
            (edit
              ? btn('status', r.enabled ? '启用' : '禁用', r.enabled ? 'on' : 'off')
              : '<span class="' +
                (r.enabled ? 'on' : 'off') +
                '">' +
                (r.enabled ? '启用' : '禁用') +
                '</span>') +
            '</td><td>' +
            (a ? btn('detail', '查看') : '') +
            (edit ? btn('edit', '编辑') : '') +
            (del ? btn('delete', '删除') : '') +
            (!a && !edit && !del ? '—' : '') +
            '</td></tr>',
        )
        .join('') +
      '</tbody></table>' +
      (rows.length ? pagination(data.total) : '<p class="empty">暂无数据</p>')
    $('main form').onsubmit = (e) => {
      e.preventDefault()
      q = $('main input').value.trim()
      page = 1
      refresh()
    }
  } catch (err) {
    if (id === seq)
      login(
        !state && err.status === 401 ? '' : err.status ? err.message : '暂时无法验证，请稍后重试',
      )
  }
}
async function commit(op, r, data = {}) {
  seq++
  const source = menu
  const result = await api(menu + '.' + op, {
    id: r?.id,
    version: r?.version,
    count: r?.count,
    ...data,
  })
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
async function accountForm(r) {
  const request = seq
  const { users, roles } = await api('choices')
  if (request !== seq) return
  const active = roles.some((x) => x.id === r?.role)
  const current = r && !active ? (r.role ? esc(r.roleName) + '（已禁用）' : '未分配') : '请选择'
  const user = r
    ? '<span>' + display(r.profile) + '</span>'
    : '<select required id="user"><option value="">请选择已注册用户</option>' +
      users.map((x) => '<option value="' + x.id + '">' + display(x) + '</option>').join('') +
      '</select>'
  modal(
    r ? '编辑账号' : '添加账号',
    '<label class="row">' +
      required +
      '用户：' +
      user +
      '</label>' +
      '<label class="row">' +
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
      '<div id="warn"></div>',
    async () => {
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
  if (!r && !users.length) {
    $('dialog .error').textContent = '暂无可添加用户'
    $('dialog button.primary').disabled = true
  }
  $('#role').onchange = () =>
    ($('#warn').textContent = roles.find((x) => x.id === $('#role').value)?.empty
      ? '角色暂无权限，分配后暂不能登录。'
      : '')
  $('#role').onchange()
}
document.onclick = async (e) => {
  const k = e.target.dataset.action
  if (!k || loading) return
  const r = rows[e.target.closest('tr')?.dataset.i]
  try {
    if (k === 'close') return box.close()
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
    if (k === 'logout') {
      seq++
      await api('logout')
      history.replaceState(null, '', location.pathname)
      return login()
    }
    if (k === 'members') {
      const request = seq
      const list = await api('members', { id: r.id })
      if (request !== seq) return
      return modal('关联账号', '<p>' + (list.map(display).join('\n') || '暂无关联账号') + '</p>')
    }
    if (k === 'detail')
      return modal(
        r.profile ? '查看账号' : '角色权限',
        '<p>' +
          (r.profile
            ? display(r.profile) +
              '\n角色　' +
              esc(r.role ? r.roleName : '—') +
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
    if (box.open) $('dialog .error').textContent = err.message
    else toast(err.message)
  }
}
setInterval(() => {
  if (state && !loading && !document.hidden && $('main')?.children.length) refresh(true)
}, 5000)
addEventListener('pageshow', () => refresh())
addEventListener('online', () => refresh())
addEventListener('offline', () => {
  if (state) login('暂时无法验证，请稍后重试')
})
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && state && !loading) refresh(true)
})

addEventListener('hashchange', () => {
  if (state) {
    menu = ''
    page = 1
    q = ''
    refresh()
  }
})
