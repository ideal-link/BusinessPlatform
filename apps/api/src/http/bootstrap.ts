import 'reflect-metadata'
import { Accounts } from '../auth/accounts.ts'
import type { SendCode } from '../auth/personal-login.ts'
import type { SiteMenus } from '../auth/site-menus.ts'
import { installAccounts, type IdentityAdapters } from '../auth/http.ts'
import { DataAdapter } from '../data/ports.ts'
import { RequestQueue } from '../data/data.module.ts'
import { createRequestIds } from '../access/access.module.ts'
import { requestIds } from './request.ts'
import type { EventOptions } from '../events/events.module.ts'
import type { PlatformOptions } from '../data/ports.ts'
import { NestFactory } from '@nestjs/core'
import { FastifyAdapter } from '@nestjs/platform-fastify'
import { HttpModule } from './http.module.ts'

export async function startServer(
  folder: string,
  port: number,
  options: PlatformOptions = {},
  auth?: {
    adapters?: IdentityAdapters
    origin?: string
    menus?: SiteMenus
    sendCode?: SendCode
    portal?: import('../auth/personal.ts').PersonalPortal
  },
) {
  const adapter = new FastifyAdapter({
    routerOptions: { ignoreTrailingSlash: true },
    bodyLimit: 1024 * 1024 - 1,
  })
  adapter.getInstance().addHook('onRequest', async (request, reply) => {
    const ids = requestIds(request)
    reply.header('X-Request-Id', ids.requestId)
    reply.header('X-Trace-Id', ids.traceId)
    reply.header('X-Content-Type-Options', 'nosniff')
    reply.header('Cache-Control', 'no-store')
    reply.header('Referrer-Policy', 'same-origin')
    reply.header(
      'Content-Security-Policy',
      "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'",
    )
  })
  let accounts: Accounts | undefined
  const config: EventOptions = auth
    ? { ...options, legacyAccountId: async (login: string) => accounts?.legacyPrincipal(login) }
    : options
  const app = await NestFactory.create(HttpModule.register(folder, config), adapter, {
    logger: ['error', 'warn'],
    abortOnError: false,
  })
  try {
    if (auth) {
      if (!options.postgres) throw new Error('POSTGRES_URL_REQUIRED')
      const db = app.get(DataAdapter)
      const queue = app.get(RequestQueue)
      accounts = new Accounts(options.postgres.postgresUrl, db.tenantId)
      await installAccounts(
        adapter.getInstance(),
        accounts,
        () =>
          queue.run(async () => {
            const directory = await db.admin({
              ...createRequestIds(),
              adminId: 'account-directory',
              tenantId: db.tenantId,
              companyId: db.companyId,
            })
            return directory.snapshot()
          }),
        auth.origin,
        auth.menus,
        auth.sendCode,
        auth.portal,
        auth.adapters,
      )
    } else {
      adapter.getInstance().get('/auth/me', async () => ({ demo: true }))
    }
    await app.listen(port, '127.0.0.1')
    return app
  } catch (error) {
    await app.close()
    throw error
  }
}
