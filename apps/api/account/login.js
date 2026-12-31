'use strict'

function scanKey() {
  return /^#scan=([\w-]{43})$/.exec(location.hash)?.[1]
}
function personal(action, data = {}) {
  return request('personal', { action, ...data })
}
function initApproval() {
  const scan = scanKey()
  show('approvePanel')
  action('approveLogin', async (form) => {
    await personal('approve', { scan, digits: form.get('digits') })
    el('approveLogin').hidden = true
    text('approved', '已确认，请回到电脑查看登录结果。')
    history.replaceState(null, '', location.pathname)
  })
}
function drawCode(scan) {
  const qr = qrcode(0, 'M')
  qr.addData(location.origin + location.pathname + '#scan=' + scan)
  qr.make()
  const canvas = el('qrCode'),
    n = qr.getModuleCount(),
    size = 6
  canvas.width = canvas.height = (n + 8) * size
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.fillStyle = '#132344'
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++)
      if (qr.isDark(y, x)) ctx.fillRect((x + 4) * size, (y + 4) * size, size, size)
}
function initLogin() {
  el('loginPage').querySelector('.public-logo').append(el('recoverHeader'))
  show('loginPage')
  document.body.classList.add('sign-in')
  const id = el('identity'),
    pass = el('pass'),
    remember = el('rememberId'),
    save = el('rememberPass')
  const storageKey = 'bp-remembered-login'
  try {
    id.value = localStorage.getItem(storageKey) || ''
    remember.checked = !!id.value
  } catch {}
  remember.onchange = () => {
    if (!remember.checked) {
      try {
        localStorage.removeItem(storageKey)
      } catch {}
    }
  }
  save.onchange = () => {
    info(save.checked ? '请勿在公共设备上勾选。是否保存密码由浏览器决定。' : '')
  }
  function info(message) {
    notice(message)
    el('loginMessage').classList.add('info')
  }
  function visible(on) {
    pass.type = on ? 'text' : 'password'
    el('reveal').setAttribute('aria-label', on ? '隐藏密码' : '显示密码')
    el('reveal').setAttribute('aria-pressed', String(on))
    el('slash').style.display = on ? 'none' : ''
  }
  el('reveal').onclick = () => visible(pass.type === 'password')
  let mode = 'password',
    generation = 0,
    timer
  const cooldown = new Map()
  const purpose = () => (mode === 'recover' ? 'recover' : 'login')
  function countdown() {
    clearTimeout(timer)
    const left = Math.ceil(((cooldown.get(purpose() + id.value.trim()) || 0) - Date.now()) / 1000)
    el('sendCode').disabled = left > 0
    text('sendCode', left > 0 ? left + ' 秒后重发' : '获取验证码')
    if (left > 0) timer = setTimeout(countdown, 1000)
  }
  id.oninput = () => {
    pass.value = el('smsCode').value = el('newPass').value = el('againPass').value = ''
    visible(false)
    countdown()
  }
  function select(next) {
    generation++
    mode = next
    notice('')
    const scan = mode === 'scan',
      recover = mode === 'recover',
      password = mode === 'password'
    document.title = recover ? '重置密码 · 公悟侯用户端' : '公悟侯用户登录'
    text('welcome', recover ? '重置密码' : '欢迎登录')
    el('loginPage').classList.toggle('recover', recover)
    el('scanLogin').setAttribute('aria-pressed', String(scan))
    el('scanLogin').querySelector('span').textContent = scan ? '账号登录' : '扫码登录'
    el('byPassword').setAttribute('aria-current', String(password))
    el('byCode').setAttribute('aria-current', String(mode === 'code'))
    el('loginModes').hidden = scan || recover
    el('scanLogin').hidden = recover || !!scanKey()
    el('scanPanel').hidden = !scan
    el('login').hidden = scan
    el('recoverHeader').hidden = !recover
    el('signupLink').parentElement.hidden = recover
    el('passwordRow').hidden = pass.disabled = el('rememberBox').hidden = !password
    el('codeRow').hidden = el('smsCode').disabled = password || scan
    el('recoverRow').hidden = el('newPass').disabled = el('againPass').disabled = !recover
    el('loginOptions').hidden = recover || scan
    pass.value = el('newPass').value = el('againPass').value = el('smsCode').value = ''
    visible(false)
    id.inputMode = password ? 'text' : 'tel'
    text('enterAccount', recover ? '重置密码' : '登录')
    countdown()
    if (scanKey()) info('请先登录，再确认电脑上的登录请求。')
  }
  // Use the same URL for a normal link, a refresh and an in-page switch.
  // Keep the SSO target/challenge and scan fragment, never add form values.
  const current = new URL(location.href)
  const initial = current.searchParams.get('mode')
  select(initial === 'code' || initial === 'recover' ? initial : 'password')
  for (const link of document.querySelectorAll('#loginModes a, #forgot, #backToLogin')) {
    const next = new URL(link.href).searchParams.get('mode')
    const url = new URL(current)
    url.searchParams.set('mode', next)
    link.href = url.href
    link.addEventListener('click', (event) => {
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
      if (mode !== next) select(next)
      history.replaceState(null, '', url)
      event.preventDefault()
    })
  }
  function phone() {
    const value = id.value.trim()
    if (!/^1[3-9]\d{9}$/.test(value)) throw new Error('请输入正确的手机号')
    return value
  }
  el('sendCode').onclick = async () => {
    const current = generation
    try {
      const data = { phone: phone(), purpose: purpose() }
      el('sendCode').disabled = true
      await personal('send', data)
      cooldown.set(data.purpose + data.phone, Date.now() + 60000)
      if (current === generation) info('如该手机号已注册，请在 5 分钟内输入验证码。')
    } catch (error) {
      if (current === generation) notice(error.message)
    } finally {
      countdown()
    }
  }
  action('login', async () => {
    const login = id.value.trim(),
      password = pass.value
    if (mode === 'password') {
      await request('login', { login, password })
      if (save.checked && window.PasswordCredential && navigator.credentials) {
        try {
          await navigator.credentials.store(new PasswordCredential({ id: login, password }))
        } catch {}
      }
    } else {
      const verify = { phone: phone(), code: el('smsCode').value }
      if (mode === 'recover') {
        const next = el('newPass').value
        if (
          !/^[a-zA-Z0-9!@#$%^&*]{6,20}$/.test(next) ||
          [/[a-z]/, /[A-Z]/, /\d/, /[!@#$%^&*]/].filter((r) => r.test(next)).length < 2
        )
          throw new Error('请按上方规则设置新密码')
        if (next !== el('againPass').value) throw new Error('两次输入的密码不一致')
        try {
          await personal('recover', { ...verify, next })
        } catch (err) {
          if (!err.uncertain) throw err
          select('password')
          history.replaceState(null, '', el('backToLogin').href)
          notice('暂时无法确认重置结果，请先用新密码登录。若仍无法登录，请重新获取验证码找回密码。')
          return
        }
        select('password')
        history.replaceState(null, '', el('backToLogin').href)
        info('重置成功，请用新密码登录。')
        return
      }
      await personal('login', verify)
    }
    try {
      if (remember.checked) localStorage.setItem(storageKey, login)
      else localStorage.removeItem(storageKey)
    } catch {}
    changed()
  })
  async function start() {
    select('scan')
    const current = generation
    el('qrCode').hidden = el('scanHint').hidden = true
    text('digits', '')
    try {
      const { scan, secret, digits } = await personal('start')
      if (current !== generation) return
      drawCode(scan)
      show('qrCode')
      show('scanHint')
      text('digits', digits)
      while (current === generation) {
        await new Promise((resolve) => setTimeout(resolve, 1800))
        if (current !== generation) return
        const result = await personal('poll', { scan, secret })
        if (current === generation && result.ok) return changed()
      }
    } catch (error) {
      if (current !== generation) return
      el('qrCode').hidden = el('scanHint').hidden = true
      text('digits', '')
      notice(error.message)
    }
  }
  let previousMode
  el('scanLogin').onclick = () => {
    if (mode === 'scan') return select(previousMode)
    previousMode = mode
    return start()
  }
  el('refreshScan').onclick = start
}
