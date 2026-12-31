import { readFile, realpath } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { extname, resolve, sep } from 'node:path'
import type { FastifyInstance } from 'fastify'
import { adminSites, type Site } from '@ideal-link/contracts/shared'
import { accountDirectory } from '../paths.ts'

type Entry = 'account' | 'register' | Site
export type PageBuild = Readonly<{
  root: string
  version: string
  html: string
  // Anonymous assets are isolated from authenticated application bundles.
  assets: readonly string[]
}>
export type PageBuilds = Partial<Record<Entry, PageBuild>>

const types = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'],
  ['.webp', 'image/webp'],
])
async function loadBuild(key: Entry, build: PageBuild, page: string) {
  const root = await realpath(build.root)
  if (!/^[a-zA-Z0-9_-]+$/.test(build.version) || !build.html.endsWith('.html'))
    throw Error('INVALID_PAGE_BUILD')
  const files = new Map<string, { mime: string; body: Buffer }>()
  for (const file of [build.html, ...build.assets]) {
    const mime = types.get(extname(file))
    if (!mime || !/^(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(file) ||
        (file !== build.html && file.endsWith('.html'))) throw Error('INVALID_PAGE_FILE')
    const path = await realpath(resolve(root, file))
    if (!path.startsWith(root + sep)) throw Error('INVALID_PAGE_ROOT')
    const url = file === build.html ? page : '/identity-assets/' + key + '/' + build.version + '/' + file
    if (files.has(url)) throw Error('DUPLICATE_PAGE_FILE')
    files.set(url, { mime, body: await readFile(path) })
  }
  return files
}

export async function installAccountPages(
  server: FastifyInstance,
  registration: boolean,
  sites: readonly Site[],
  builds: PageBuilds = {},
) {
  const legacy = new Map([
    ['/account', 'index.html'], ['/account.css', 'style.css'], ['/account.js', 'app.js'],
    ['/account-request.js', 'request.js'], ['/login.js', 'login.js'], ['/login.css', 'login.css'],
    ['/landscape.svg', 'landscape.svg'], ['/qr.js', createRequire(import.meta.url).resolve('qrcode-generator')],
  ])
  const pages = new Map<Entry, string>([['account', '/account']])
  if (registration) {
    pages.set('register', '/register/')
    legacy.set('/register/', 'register/index.html')
    legacy.set('/register/main.js', 'register/main.js')
    legacy.set('/register/main.css', 'register/main.css')
  }
  if (sites.length) {
    legacy.set('/iam.js', 'iam.js')
    legacy.set('/iam.css', 'iam.css')
    for (const site of sites) {
      pages.set(site, '/iam/' + site)
      legacy.set('/iam/' + site, 'iam.html')
    }
  }
  const access = new Map<string, Site | 'enterprise' | 'shared'>()
  const entries = new Set(pages.values())
  function serve(url: string, mime: string, body: Buffer) {
    server.get(url, async (req, res) => {
      if (req.method === 'GET' && entries.has(url)) {
        const path = req.url.split('?')[0]
        // Relative redirects retain the external proxy prefix and browser fragment.
        if (path.endsWith('/') !== url.endsWith('/')) {
          const target = url.endsWith('/') ? '.' + url : '..' + url.slice(url.lastIndexOf('/'))
          return res.redirect(target + req.url.slice(path.length))
        }
      }
      return res.type(mime).send(body)
    })
  }
  for (const key of Object.keys(builds)) {
    if (key !== 'account' && key !== 'register' && !adminSites.some(s => s === key))
      throw Error('UNKNOWN_PAGE')
  }
  for (const [key, route] of pages) {
    const build = builds[key]
    if (!build) continue
    const files = await loadBuild(key, build, route)
    legacy.delete(route)
    for (const [url, { mime, body }] of files) {
      access.set(url, key === 'account' || key === 'register' ? 'enterprise' : key)
      serve(url, mime, body)
    }
  }
  for (const [url, file] of legacy) {
    const body = await readFile(resolve(accountDirectory, file))
    const mime = types.get(extname(file))!
    serve(url, mime, body)
    access.set(url, 'shared')
  }
  return access
}
