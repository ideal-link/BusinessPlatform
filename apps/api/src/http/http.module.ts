import { requestIds } from './request.ts'
import type { PlatformOptions } from '../data/ports.ts'
import {
  Body,
  Catch,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpException,
  Injectable,
  Module,
  NotFoundException,
  Param,
  Post,
  Req,
  Res,
  Logger,
} from '@nestjs/common'
import type {
  ArgumentsHost,
  CanActivate,
  DynamicModule,
  ExceptionFilter,
  ExecutionContext,
} from '@nestjs/common'
import { APP_FILTER, APP_GUARD } from '@nestjs/core'
import type { FastifyReply, FastifyRequest } from 'fastify'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { webDirectory } from '../paths.ts'
import assert from 'node:assert/strict'
import { ZodError } from 'zod'
import { AppModule } from '../app.module.ts'
import { PlatformService } from '../platform.service.ts'
import type { RequestBody } from '../platform.service.ts'
import { routed } from '../core/inputs.ts'
import { routes, type OperationName } from '@ideal-link/contracts/routes'

@Injectable()
class LocalGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<FastifyRequest>()
    const { host, origin } = request.headers
    const port = request.raw.socket.localPort
    assert(host === 'localhost:' + port || host === '127.0.0.1:' + port, 'HOST_FORBIDDEN')
    if (origin !== undefined) assert(origin === 'http://' + host, 'ORIGIN_FORBIDDEN')
    if (request.method === 'POST') {
      assert(
        request.headers['content-type'] === 'application/json' &&
          request.headers['x-demo'] === 'local',
        'INVALID_BODY',
      )
    }
    return true
  }
}

@Catch()
class ApiErrorFilter implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost) {
    const reply = host.switchToHttp().getResponse<FastifyReply>()
    const message = error instanceof Error ? error.message.split('\n')[0] : ''
    const status = error instanceof HttpException ? error.getStatus() : undefined
    if (status === 404) return reply.code(404).send({ error: 'NOT_FOUND' })
    if (error instanceof ZodError) return reply.code(400).send({ error: 'INVALID_REQUEST' })
    if (/^[A-Z_]+$/.test(message)) return reply.code(400).send({ error: message })
    if (error instanceof Error && 'code' in error && error.code === 'FST_ERR_CTP_BODY_TOO_LARGE') {
      return reply.code(413).send({ error: 'REQUEST_TOO_LARGE' })
    }
    if (status && status < 500) return reply.code(status).send({ error: 'INVALID_REQUEST' })
    if (
      error instanceof SyntaxError ||
      (error instanceof Error &&
        'statusCode' in error &&
        typeof error.statusCode === 'number' &&
        error.statusCode < 500)
    ) {
      return reply.code(400).send({ error: 'INVALID_BODY' })
    }
    Logger.error(
      'Unexpected error: ' + (error instanceof Error ? error.name : 'unknown'),
      'BusinessPlatform',
    )
    return reply.code(500).send({ error: 'INTERNAL_ERROR' })
  }
}

const operations = new Map<string, OperationName>(
  (Object.keys(routes) as OperationName[]).map((name) => [routes[name], name]),
)

@Controller()
class ApiController {
  constructor(private readonly platform: PlatformService) {}

  // Compatibility with the original browser and in-house scripts.
  @Post('/api')
  @HttpCode(200)
  legacy(@Req() request: FastifyRequest, @Body() body: RequestBody) {
    return this.platform.run(body, requestIds(request))
  }

  // Only declared static URLs are registered. A body cannot override the route.
  @Post(Object.values(routes))
  @HttpCode(200)
  execute(@Req() request: FastifyRequest, @Body() body: unknown) {
    const op = operations.get(request.routeOptions.url ?? '')
    assert(op, 'UNKNOWN_ACTION')
    return this.platform.run({ ...routed.parse(body), op }, requestIds(request))
  }
}

@Controller()
class WebController {
  @Get('/')
  @Header('Content-Type', 'text/html; charset=utf-8')
  index() {
    return readFile(join(webDirectory, 'index.html'), 'utf8')
  }

  @Get('platform')
  @Header('Content-Type', 'text/html; charset=utf-8')
  platform() {
    return readFile(join(webDirectory, '../../platform-admin/dist/index.html'), 'utf8')
  }
  @Get('product')
  @Header('Content-Type', 'text/html; charset=utf-8')
  product() {
    return readFile(join(webDirectory, '../../product-admin/dist/index.html'), 'utf8')
  }

  @Get(['/assets/:file', '/:app/assets/:file'])
  async asset(
    @Param('app') app: string | undefined,
    @Param('file') file: string,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    if (!/^[a-zA-Z0-9_.-]+\.(css|js)$/.test(file)) throw new NotFoundException()
    reply.type(file.endsWith('.js') ? 'text/javascript; charset=utf-8' : 'text/css; charset=utf-8')
    try {
      if (app !== undefined && app !== 'product' && app !== 'platform')
        throw new NotFoundException()
      const root = app ? join(webDirectory, '../../' + app + '-admin/dist') : webDirectory
      return await readFile(join(root, 'assets', file), 'utf8')
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw new NotFoundException()
      throw e
    }
  }
}

@Module({
  controllers: [ApiController, WebController],
  providers: [
    { provide: APP_GUARD, useClass: LocalGuard },
    { provide: APP_FILTER, useClass: ApiErrorFilter },
  ],
})
export class HttpModule {
  static register(folder: string, options: PlatformOptions = {}): DynamicModule {
    return { module: HttpModule, imports: [AppModule.register(folder, options)] }
  }
}
