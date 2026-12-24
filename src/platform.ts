import 'reflect-metadata'
import { NestFactory } from '@nestjs/core'
import { AppModule } from './app.module.ts'
import { PlatformService } from './platform.service.ts'
import type { RequestBody } from './platform.service.ts'
import type { PlatformOptions } from './data/ports.ts'
export type { RequestBody, PlatformOptions }

// In-process entrypoint for tests and local scripts. Uses the same services
// and SDK lifecycle as HTTP, without opening a listener.
export async function openPlatform(folder: string, options: PlatformOptions = {}) {
  const context = await NestFactory.createApplicationContext(AppModule.register(folder, options), {
    logger: false,
    abortOnError: false,
  })
  const service = context.get(PlatformService)
  return { run: (body: RequestBody) => service.run(body), close: () => context.close() }
}
