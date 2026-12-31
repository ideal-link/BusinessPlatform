// Model a same-origin reverse proxy. Escaping the configured prefix fails the request.
export async function proxyIdentity(page, origin, prefix) {
  if (!prefix) return
  await page.route(origin + '/**', route => {
    const url = new URL(route.request().url())
    if (!url.pathname.startsWith(prefix + '/')) return route.abort()
    url.pathname = url.pathname.slice(prefix.length)
    return route.continue({ url: url.href })
  })
}
