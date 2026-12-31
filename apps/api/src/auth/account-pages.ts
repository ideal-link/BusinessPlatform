import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { extname, resolve } from 'node:path'
import { accountDirectory } from '../paths.ts'
import type { FastifyInstance } from 'fastify'
import type { Site } from './site-menus.ts'

// The caller controls which sites are mounted. Only the registered GET paths
// are public. Neither request parameters nor the filesystem define routes.
export async function installAccountPages(
  server: FastifyInstance,
  registrationEnabled: boolean,
  sites: readonly Site[],
): Promise<ReadonlySet<string>> {
  const files = new Map([
    ['/account', 'index.html'],
    ['/account.css', 'style.css'],
    ['/account.js', 'app.js'],
    ['/account-request.js', 'request.js'],
    ['/login.js', 'login.js'],
    ['/login.css', 'login.css'],
    ['/portal.css', 'portal.css'],
    ['/portal.js', 'portal.js'],
    ['/account-scene.webp', 'register/scene.webp'],
    ['/gongwuhou.png', 'gongwuhou.png'],
    ['/landscape.svg', 'landscape.svg'],
    ['/qr.js', createRequire(import.meta.url).resolve('qrcode-generator')],
  ])
  // Both guest pages use the same artwork, even when registration is disabled.
  const artwork = new Map<string, Buffer>()
  for (const image of ['slogan', 'advisor', 'phone', 'building', 'orbit', 'data']) {
    const file = 'register/' + image + '.png'
    artwork.set(file, await readFile(resolve(accountDirectory, file)))
  }
  if (registrationEnabled) {
    files.set('/register/', 'register/index.html')
    files.set('/register/main.js', 'register/main.js')
    files.set('/register/main.css', 'register/main.css')
    files.set('/register/scene.webp', 'register/scene.webp')
    for (const file of artwork.keys()) files.set('/' + file, file)
  }
  const brands = new Map<string, string>()
  if (sites.length) {
    files.set('/iam.js', 'iam.js')
    files.set('/iam.css', 'iam.css')
    files.set('/iam-city.svg', 'iam-city.svg')
    files.set('/iam-wave.svg', 'iam-wave.svg')
    for (const s of sites) {
      const path = '/iam/' + s
      files.set('/iam-' + s + '.css', 'sites/' + s + '.css')
      files.set(path, 'iam.html')
      brands.set(path, await readFile(resolve(accountDirectory, 'sites/' + s + '.html'), 'utf8'))
    }
  }
  const types: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.svg': 'image/svg+xml; charset=utf-8',
    '.png': 'image/png',
    '.webp': 'image/webp',
  }
  // Inline the PNGs at startup. Keep the original URLs available for older pages.
  const logo = await readFile(resolve(accountDirectory, 'gongwuhou.png'))
  const pngUrl = (image: Buffer) => 'data:image/png;base64,' + image.toString('base64')
  const logoUrl = pngUrl(logo)
  let portalTemplate = await readFile(resolve(accountDirectory, 'portal.html'), 'utf8')
  for (const [name, image] of artwork)
    portalTemplate = portalTemplate.replaceAll('{{' + name + '}}', pngUrl(image))
  const [start, end] = portalTemplate.split('{{card}}')
  if (!start || !end) throw Error('Invalid account portal template')
  artwork.set('gongwuhou.png', logo)
  artwork.set('register/scene.webp', await readFile(resolve(accountDirectory, 'register/scene.webp')))
  for (const [path, file] of files) {
    let content = artwork.get(file) ?? (await readFile(resolve(accountDirectory, file)))
    if (file.endsWith('.html')) {
      const html = content.toString('utf8')
        .replace('{{siteBrand}}', () => brands.get(path) ?? '')
        .replace('{{portalStart}}', start)
        .replace('{{portalEnd}}', end)
        .replaceAll('{{brandLogo}}', logoUrl)
      content = Buffer.from(html)
    }
    const mime = types[extname(file)] ?? 'application/octet-stream'
    server.get(path, async (_req, res) => res.type(mime).send(content))
  }
  return new Set(files.keys())
}
