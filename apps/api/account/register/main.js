const $ = (id) => document.getElementById(id)
let enabled = false,
  agreementVersion,
  grant = '',
  verified = ''
const error = (msg) => ($('error').textContent = msg)
const post = (path, data) => accountRequest(new URL('../auth/' + path, location.href).href, data)
function view(id) {
  for (const page of ['extra', 'personal', 'result']) $(page).hidden = page !== id
  $('steps').hidden = !['personal', 'extra'].includes(id)
  $('steps').classList.toggle('next', id === 'extra')
  $('login').hidden = id === 'result'
  const first = id === 'personal'
  $('password-rules').hidden = !first
  $('ruleTitle').textContent = first ? '设置登录密码' : '保管账号密码'
  document.querySelector('#steps i').textContent = first ? '1' : '✓'
  const steps = document.querySelectorAll('#steps span')
  steps.forEach((step) => step.removeAttribute('aria-current'))
  if (id !== 'result') steps[first ? 0 : 1].setAttribute('aria-current', 'step')
  error('')
}
function action(id, event, fn) {
  $(id)[event] = async (e) => {
    e.preventDefault()
    const btn = e.submitter || $(id)
    if (btn.disabled || !enabled) return
    btn.disabled = true
    const fields = [...$(id).elements].filter((field) => !field.disabled)
    for (const field of fields) field.disabled = true
    error('')
    try {
      await fn()
    } catch (ex) {
      error(ex.message)
    } finally {
      for (const field of fields) field.disabled = false
      updateSend()
      btn.disabled = false
    }
  }
}
$('enter').onclick = () => location.replace('../account')
function reveal(field, visible) {
  field.type = visible ? 'text' : 'password'
  const toggle = field.nextElementSibling
  toggle.setAttribute('aria-label', (visible ? '隐藏' : '显示') + field.getAttribute('aria-label'))
}
for (const field of [$('pwd'), $('again')]) {
  field.nextElementSibling.onclick = () => reveal(field, field.type === 'password')
}
let sending = false, countdown
const cooldown = new Map()
function updateSend() {
  clearTimeout(countdown)
  const until = cooldown.get($('phone').value) ?? 0
  const left = Math.ceil((until - Date.now()) / 1000)
  $('send').disabled = sending || left > 0 || $('phone').disabled
  $('send').textContent = sending ? '正在发送…' : left > 0 ? left + 's 重新发送' : '获取验证码'
  if (left > 0) countdown = setTimeout(updateSend, 1000)
}
$('send').onclick = async () => {
  if (!enabled || sending || !$('phone').reportValidity()) return
  const phone = $('phone').value
  sending = true
  $('sendStatus').textContent = ''
  error('')
  updateSend()
  try {
    const result = await post('register/send', { phone })
    if (result.sent !== true) throw Error('请稍后重试')
    cooldown.set(phone, Date.now() + 60000)
    if ($('phone').value === phone) {
      grant = verified = $('code').value = ''
      $('sendStatus').textContent = '已模拟发送，请输入短信验证码。'
      $('code').focus()
    }
  } catch (ex) {
    if ($('phone').value === phone) error(ex.message)
  } finally {
    sending = false
    updateSend()
  }
}
$('phone').oninput = () => {
  updateSend()
  verified = grant = $('code').value = ''
  $('sendStatus').textContent = ''
  $('pwd').value = $('again').value = ''
  reveal($('pwd'), false)
  reveal($('again'), false)
  passwordError('')
  error('')
  $('extra').reset()
}
$('code').oninput = () => {
  grant = verified = ''
  $('sendStatus').textContent = ''
  error('')
}
function passwordError(value) {
  const rules = [
    ['length-rule', value.length >= 6 && value.length <= 20, '密码长度须为 6–20 个字符'],
    ['allowed-rule', !/[^A-Za-z0-9!@#$%^&*]/.test(value), '密码包含不允许的字符'],
    ['groups-rule', [/[A-Z]/, /[a-z]/, /[0-9]/, /[!@#$%^&*]/].filter((re) => re.test(value)).length >= 2, '密码至少包含两类字符'],
  ]
  for (const [id, valid] of rules) {
    $(id).className = !value ? '' : valid ? 'pass' : 'fail'
  }
  return rules.find(([, valid]) => !valid)?.[2]
}
$('pwd').oninput = () => {
  passwordError($('pwd').value)
  error('')
}
action('personal', 'onsubmit', async () => {
  const phone = $('phone').value,
    password = $('pwd').value
  if (sending) throw Error('请等待短信发送完成')
  const issue = passwordError(password)
  if (issue) throw Error(issue)
  if (password !== $('again').value) throw Error('两次密码输入不一致')
  if (!grant || verified !== phone) {
    const r = await post('register/verify', { phone, code: $('code').value })
    if (phone !== $('phone').value) return
    grant = r.grant
    verified = phone
  }
  view('extra')
})
$('kind').onchange = () => {
  $('number').value = ''
}
$('prev').onclick = () => view('personal')
$('terms').onclick = () => $('agreement').showModal()
function validCard(n) {
  const date = n.slice(6, 10) + '-' + n.slice(10, 12) + '-' + n.slice(12, 14)
  return (
    /^\d{17}[0-9X]$/.test(n) &&
    Number.isFinite(Date.parse(date)) &&
    Date.parse(date) < Date.now() &&
    new Date(date).toISOString().startsWith(date) &&
    '10X98765432'[
      [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2].reduce(
        (sum, w, i) => sum + w * Number(n[i]),
        0,
      ) % 11
    ] === n[17]
  )
}
action('extra', 'onsubmit', async () => {
  const number = $('number').value.trim().toUpperCase(),
    kind = $('kind').value
  if (kind === '居民身份证' ? !validCard(number) : !/^[A-Z0-9]{5,18}$/.test(number))
    throw Error('请检查证件号码')
  const password = $('pwd').value
  try {
    const result = await post('register', {
      grant,
      phone: verified,
      password,
      name: $('real').value.trim(),
      kind,
      number,
      agreed: $('agree').checked,
      agreementVersion,
    })
    if (result.ok !== true) throw Object.assign(Error('注册结果待确认'), { uncertain: true })
  } catch (e) {
    if (e.uncertain) {
      grant = verified = ''
      $('personal').reset()
      $('extra').reset()
      view('result')
      document.querySelector('#result strong').hidden = true
      document.querySelector('#result h2').textContent = '注册结果待确认'
      document.querySelector('#result p').textContent =
        '暂时无法确认是否注册成功，请先用手机号和刚设置的密码登录。确认未注册后再重新注册。'
      return
    }
    if (e.message.includes('失效')) {
      $('phone').oninput()
      view('personal')
    }
    throw e
  }
  const login=verified
  grant = verified = ''
  $('personal').reset()
  $('extra').reset()
  view('result')
  document.querySelector('#result h2').textContent = '注册成功'
  $('enter').hidden=true
  document.querySelector('#result p').textContent = '正在登录个人账号…'
  try {
    await post('login',{login,password})
    location.replace('../account')
  } catch {
    $('enter').hidden=false
    document.querySelector('#result p').textContent = '自动登录失败，请使用手机号和刚设置的密码登录账号中心。'
  }
})
async function loadConfig() {
  $('retryConfig').hidden = true
  $('personal').hidden = true
  error('正在加载注册配置…')
  try {
    const config = await post('register/config', {})
    if (config.enabled === false) return location.replace('../account')
    if (config.enabled !== true || !config.agreementVersion) throw Error()
    if (config.agreementUrl) {
      const url = new URL(config.agreementUrl)
      if (url.protocol !== 'https:') throw Error()
      $('policy').href = url.href
      $('policy').hidden = false
    } else if (config.agreementVersion === 'test-v1') {
      $('terms').hidden = false
    } else throw Error()
    agreementVersion = config.agreementVersion
    enabled = true
    view('personal')
  } catch {
    error('暂时无法加载注册配置，请检查网络后重试。')
    $('retryConfig').hidden = false
  }
}
$('retryConfig').onclick = loadConfig
loadConfig()
