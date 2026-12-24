import { startServer } from './http/bootstrap.ts'

const app = await startServer(process.env.DATA_DIR ?? './var', Number(process.env.PORT ?? 3280))
app.enableShutdownHooks(['SIGINT', 'SIGTERM'])
console.log('公务云业务平台  ' + (await app.getUrl()))
