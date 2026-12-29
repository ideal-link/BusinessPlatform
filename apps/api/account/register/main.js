const $ = (id) => document.getElementById(id)
let enabled = false,
  agreementVersion,
  grant = '',
  verified = ''
const error = (msg) => ($('error').textContent = msg)
async function post(path, data) {
  const r = await fetch('/auth/' + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-BP-Request': '1' },
    body: JSON.stringify(data),
  })
  const result = await r.json()
  if (!r.ok) throw Error(result.message || result.error || '请求失败，请重试')
  return result
}
function view(id) {
  for (const page of ['extra', 'personal', 'result']) $(page).hidden = page !== id
  $('steps').hidden = !['personal', 'extra'].includes(id)
  $('steps').classList.toggle('next', id === 'extra')
  $('login').hidden = id === 'result'
  error('')
}
function action(id, event, fn) {
  $(id)[event] = async (e) => {
    e.preventDefault()
    const btn = e.submitter || $(id)
    if (btn.disabled || !enabled) return
    btn.disabled = true
    for (const field of $(id).elements) field.disabled = true
    error('')
    try {
      await fn()
    } catch (ex) {
      error(ex.message)
    } finally {
      for (const field of $(id).elements) field.disabled = false
      btn.disabled = false
    }
  }
}
$('login').onclick = $('enter').onclick = () => location.replace('/account')
$('show').onclick = () => {
  $('pwd').type = $('pwd').type === 'password' ? 'text' : 'password'
  $('show').textContent = $('pwd').type === 'password' ? '显示' : '隐藏'
}
$('phone').oninput = () => {
  verified = grant = $('code').value = ''
  $('extra').reset()
}
$('code').oninput = () => {
  grant = verified = ''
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
$('terms').onclick = () => document.querySelector('dialog').showModal()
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
    await post('register', {
      grant,
      phone: verified,
      password,
      name: $('real').value.trim(),
      kind,
      number,
      agreed: $('agree').checked,
      agreementVersion,
    })
  } catch (e) {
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
    location.replace('/account')
  } catch {
    $('enter').hidden=false
    document.querySelector('#result p').textContent = '自动登录失败，请使用手机号和刚设置的密码登录账号中心。'
  }
})
view('personal')
post('register/config', {})
  .then((r) => {
    enabled = r.enabled === true
    agreementVersion = r.agreementVersion
    if (!enabled) return location.replace('/account')
  })
  .catch(() => location.replace('/account'))
