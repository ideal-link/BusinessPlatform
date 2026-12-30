'use strict'

// Keep the deadline active through body decoding. A transport error cannot
// tell a caller whether a write was committed. Never replay it here.
async function accountRequest(path, body, { site = false, signal } = {}) {
  const timeout = AbortSignal.timeout(10000)
  const options = {
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    cache: 'no-store',
  }
  if (body) {
    options.method = 'POST'
    options.headers = { 'Content-Type': 'application/json', 'X-BP-Request': '1' }
    options.body = JSON.stringify(body)
  }
  let response, value
  try {
    response = await fetch(path, options)
    value = await response.json()
  } catch {
    // Gateways can return HTML or truncate a successful response.
  }
  if (response?.ok && value && typeof value === 'object' && !value.error) return value
  const status = response?.status
  const rejected = status >= 400 && status < 500 && status !== 408
  const detail = value?.error || value?.message
  const unavailable = site
    ? '暂时无法验证，请稍后重试'
    : timeout.aborted
      ? '请求超时，请检查网络后重试'
      : '账号服务暂时不可用，请检查网络或稍后重试'
  const message = rejected && typeof detail === 'string' && /[一-鿿]/.test(detail)
    ? detail
    : unavailable
  throw Object.assign(Error(message), { status, uncertain: !rejected })
}
