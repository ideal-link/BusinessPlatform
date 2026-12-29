'use strict'
const el = (id) => document.getElementById(id)
const labels = {
  admin: '企业管理员',
  'platform-admin': '共效社管理员',
  'product-admin': '公务侯管理员',
}
let directory, editing, resetting
const text = (id, value) => {
  el(id).textContent = value
}
const notice = (message) => {
  el('loginMessage').classList.remove('info')
  text(el('guest').hidden ? 'notice' : 'loginMessage', message)
}
const show = (id) => {
  el(id).hidden = false
}
function changed() {
  try {
    localStorage.setItem('bp-account-change', crypto.randomUUID())
  } catch {}
  location.reload()
}
window.addEventListener('storage', (e) => {
  if (e.key === 'bp-account-change') location.reload()
})
window.addEventListener('pageshow', (e) => {
  if (e.persisted) location.reload()
})
async function request(path, body) {
  const options = body
    ? {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-BP-Request': '1' },
        body: JSON.stringify(body),
      }
    : {}
  const r = await fetch('/auth/' + path, options)
  if (path === 'me' && r.status === 401) {
    await r.text()
    return null
  }
  const result = await r.json()
  if (!r.ok) throw new Error(result.error || '操作失败')
  return result
}
function action(id, fn) {
  const element = el(id),
    form = element.tagName === 'FORM'
  element.addEventListener(form ? 'submit' : 'click', async (e) => {
    e.preventDefault()
    const btn = form ? e.submitter : element
    if (btn) btn.disabled = true
    notice('')
    text('editorError', '')
    try {
      await fn(form ? new FormData(element) : null)
    } catch (err) {
      if (el('reset').open) el('reset').close()
      if (el('editor').open) text('editorError', err.message)
      else notice(err.message)
    } finally {
      if (btn) btn.disabled = false
    }
  })
}
function button(title, fn) {
  const b = document.createElement('button')
  b.textContent = title
  b.onclick = fn
  return b
}
function portal(url, title) {
  const a = document.createElement('a')
  a.href = url
  a.textContent = title
  el('portals').append(a)
}
async function openAccount() {
  const me = await request('me')
  if (!me) {
    initLogin()
    show('guest')
    request('register/config', {})
      .then((config) => {
        if (config.enabled && !scanKey()) show('signupLink')
      })
      .catch(() => {})
    return
  }
  if (me.demo) {
    location.replace('/')
    return
  }
  text('who', me.login)
  show('logout')
  show('security')
  if (me.mustChange) {
    el('security').open = true
    el('security').querySelector('summary').textContent = '首次登录，请修改临时密码'
    return
  }
  if (scanKey()) {
    initApproval()
    return
  }
  if (me.origins) {
    const query = new URLSearchParams(location.search)
    const target = query.get('target'),
      challenge = query.get('challenge')
    if (
      (target === 'platform' || target === 'product') &&
      /^[A-Za-z0-9_-]{43}$/.test(challenge || '')
    ) {
      location.replace('/auth/authorize?' + new URLSearchParams({ target, challenge }))
      return
    }
  }
  show('home')
  const has = (role) => me.roles.includes(role)
  if (has('platform-admin')) portal(me.origins?.platform || '/platform/', '共效社管理平台')
  if (has('product-admin')) portal(me.origins?.product || '/product/', '公务侯管理平台')
  if (has('admin') || me.posts.length) portal('/', '企业工作台')
  text(
    'roles',
    [...me.roles.map((k) => labels[k]), ...me.posts.map((p) => p.name + ' · ' + p.post)].join(
      '　',
    ) || '暂无可用应用，请联系管理员授权或确认企业任职。',
  )
  if (me.owner) {
    show('admin')
    await loadUsers()
  }
}
async function loadUsers() {
  directory = await request('users')
  const list = el('users')
  list.replaceChildren()
  for (const user of directory.users) {
    const row = document.createElement('div'),
      info = document.createElement('div'),
      sub = document.createElement('small')
    row.className = 'bar'
    info.textContent =
      user.login +
      (user.owner ? ' · 账号管理员' : '') +
      (!user.enabled ? ' · 已停用' : user.must_change ? ' · 待改密' : '')
    const person = directory.people.find((p) => p.id === user.employee)
    sub.textContent =
      [
        ...user.roles.map((k) => labels[k]),
        ...(user.employee ? [person?.name || '人员已移除'] : []),
      ].join(' · ') || '暂未分配'
    info.append(sub)
    row.append(info)
    if (user.owner) row.append(button('关联人员', () => edit(user)))
    else
      row.append(
        button('编辑', () => edit(user)),
        button('重置密码', () => {
          resetting = user
          text('resetInfo', '确认重置 ' + user.login + ' 的登录密码？该账号将在所有平台退出。')
          el('reset').showModal()
        }),
      )
    list.append(row)
  }
}
function describePosts() {
  const id = el('user').elements.employee.value
  const roles = directory.posts
    .filter((a) => a.userId === id)
    .map((a) => a.department + ' · ' + a.post)
  text(
    'posts',
    !id ? '未绑定时，仅拥有勾选的管理权限。' : roles.join(' / ') || '此人目前没有有效任职。',
  )
}
function edit(user) {
  editing = user
  const f = el('user').elements
  el('user').querySelector('fieldset').hidden = !!user?.owner
  f.login.value = user?.login || ''
  f.login.readOnly = !!user
  for (const checkbox of f.roles) checkbox.checked = !!user?.roles.includes(checkbox.value)
  f.employee.replaceChildren(new Option('不绑定企业人员', ''))
  for (const person of directory.people) {
    const option = new Option(person.name + ' · ' + person.id, person.id)
    option.disabled = directory.users.some((u) => u !== user && u.employee === person.id)
    f.employee.add(option)
  }
  f.employee.value = user?.employee || ''
  f.enabled.checked = user?.enabled ?? true
  el('enabled').hidden = !user || user.owner
  describePosts()
  text('action', user?.owner ? '关联人员 · 保存后重新登录' : user ? '编辑用户' : '创建用户')
  text('editorError', '')
  el('editor').showModal()
}
async function save(body) {
  const result = await request('users', body)
  el('editor').close()
  el('reset').close()
  if (body.action === 'edit' && editing?.owner) return changed()
  if (result.temporaryPassword) {
    text('recipient', body.login)
    text('temp', result.temporaryPassword)
    el('secret').showModal()
  }
  await loadUsers()
}
el('secret').onclose = () => text('temp', '')
el('user').elements.employee.onchange = describePosts
for (const b of document.querySelectorAll('[data-close]'))
  b.onclick = () => b.closest('dialog').close()
action('create', () => edit(null))
action('user', (form) =>
  save({
    action: editing ? 'edit' : 'create',
    login: form.get('login').trim(),
    revision: editing?.revision,
    roles: form.getAll('roles'),
    employee: form.get('employee') || null,
    enabled: form.has('enabled'),
  }),
)
action('confirmReset', () =>
  save({ action: 'reset', login: resetting.login, revision: resetting.revision }),
)
action('logout', async () => {
  await request('logout', {})
  changed()
})
action('password', async (form) => {
  if (form.get('next') !== form.get('repeat')) throw new Error('两次输入的新密码不一致')
  await request('password', { old: form.get('old'), next: form.get('next') })
  changed()
})
openAccount().catch((e) => notice(e.message))
