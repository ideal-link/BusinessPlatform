import 'reflect-metadata'
import { NestFactory } from '@nestjs/core'
import { FastifyAdapter } from '@nestjs/platform-fastify'
import { HttpModule } from './http.module.ts'

export async function startServer(folder: string, port: number) {
  const adapter = new FastifyAdapter({ bodyLimit: 1024 * 1024 - 1 })
  adapter.getInstance().addHook('onRequest', async (_request, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff')
    reply.header('Cache-Control', 'no-store')
    reply.header(
      'Content-Security-Policy',
      "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'",
    )
  })
  const app = await NestFactory.create(HttpModule.register(folder), adapter, {
    logger: ['error', 'warn'],
    abortOnError: false,
  })
  try {
    await app.listen(port, '127.0.0.1')
    return app
  } catch (error) {
    await app.close()
    throw error
  }
}
