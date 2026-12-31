'use strict'
const el = (id) => document.getElementById(id)
const siteLabels = { platform: '共效社管理后台', product: '公悟侯管理后台' }
const labels = {
  admin: '企业管理员',
  'platform-admin': '共效社管理员',
  'product-admin': '公悟侯管理员',
}
let directory, editing, resetting, independentSites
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
function validSession(me) {
  if (me.demo === true) return true
  if (typeof me.login !== 'string') return false
  if (me.mustChange === true) return true
  if (!Array.isArray(me.roles) || !Array.isArray(me.posts)) return false
  return me.applications === undefined || (Array.isArray(me.applications) &&
    me.applications.every(site => typeof site === 'string' && Object.hasOwn(siteLabels, site)))
}
async function request(path, body) {
  try {
    const result = await accountRequest(new URL('./auth/' + path, location.href).pathname, body)
    if (path === 'me' && !validSession(result))
      throw Error('暂时无法验证，请稍后重试')
    if (path === 'personal' && body.action === 'recover' && result.reset !== true)
      throw Object.assign(Error('暂时无法确认重置结果'), { uncertain: true })
    return result
  } catch (err) {
    if (path === 'me' && err.status === 401) return null
    throw err
  }
}
function action(id, fn) {
  const element = el(id),
    form = element.tagName === 'FORM'
  element.addEventListener(form ? 'submit' : 'click', async (e) => {
    e.preventDefault()
    const btn = form ? e.submitter : element
    if (btn?.disabled) return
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
async function loadSignup() {
  const retry = el('retrySignup')
  retry.disabled = true
  try {
    const config = await request('register/config', {})
    if (typeof config.enabled !== 'boolean') throw Error()
    retry.hidden = true
    el('signupLink').hidden = !config.enabled
  } catch {
    retry.hidden = false
  } finally {
    retry.disabled = false
  }
}
el('retrySignup').onclick = loadSignup
async function openAccount() {
  const retry = el('retryAccount')
  if (retry.disabled) return
  retry.disabled = true
  if (!retry.hidden) text('notice', '正在验证登录状态…')
  let me
  try {
    me = await request('me')
  } catch (err) {
    notice(err.message)
    show('retryAccount')
    return
  } finally {
    retry.disabled = false
  }
  retry.hidden = true
  text('notice', '')
  if (!me) {
    show('guest')
    initLogin()
    if (!scanKey()) await loadSignup()
    return
  }
  if (me.demo) {
    location.replace(new URL('./', location.href).pathname)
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
  independentSites = Array.isArray(me.applications)
  if (me.origins && !independentSites) {
    const query = new URLSearchParams(location.search)
    const target = query.get('target'),
      challenge = query.get('challenge')
    if (
      (target === 'platform' || target === 'product') &&
      /^[A-Za-z0-9_-]{43}$/.test(challenge || '')
    ) {
      location.replace(new URL('./auth/authorize', location.href).pathname + '?' +
        new URLSearchParams({ target, challenge }))
      return
    }
  }
  show('home')
  const root = new URL('./', location.href).pathname
  const roles = me.roles.filter(role => !independentSites || role === 'admin')
  for (const [site, label] of Object.entries(siteLabels)) {
    if (independentSites ? me.applications.includes(site) : roles.includes(site + '-admin'))
      portal(me.origins?.[site] || root + site + '/', label)
  }
  if (me.personal === true) portal(root + '?personal', '个人中心')
  if (roles.includes('admin') || me.posts.length) portal(root, '企业工作台')
  text(
    'roles',
    [
      ...(me.personal === true ? ['个人中心'] : []),
      ...(me.applications || []).map((k) => siteLabels[k]),
      ...roles.map((k) => labels[k]),
      ...me.posts.map((p) => p.name + ' · ' + p.post),
    ].join('　') || '暂无可用应用，请联系管理员授权或确认企业任职。',
  )
  if (me.owner === true) {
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
        ...user.roles.filter((k) => !independentSites || k === 'admin').map((k) => labels[k]),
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
  for (const checkbox of f.roles) {
    checkbox.disabled = independentSites && checkbox.value !== 'admin'
    checkbox.parentElement.hidden = checkbox.disabled
    checkbox.checked = !checkbox.disabled && !!user?.roles.includes(checkbox.value)
  }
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
  for (const id of ['admin', 'security', 'home', 'approvePanel']) el(id).hidden = true
  text('who', '')
  notice('正在退出…')
  try {
    await request('logout', {})
  } catch {
    try {
      if (!(await request('me'))) return changed()
    } catch {}
    text('logout', '重试退出')
    notice('暂时无法确认是否已退出，请重试退出。')
    return
  }
  changed()
})
action('password', async (form) => {
  if (form.get('next') !== form.get('repeat')) throw new Error('两次输入的新密码不一致')
  await request('password', { old: form.get('old'), next: form.get('next') })
  changed()
})
function startAccount() {
  openAccount().catch((err) => notice(err.message))
}
el('retryAccount').onclick = startAccount
window.addEventListener('online', () => {
  if (!el('retryAccount').hidden) startAccount()
})
startAccount()
