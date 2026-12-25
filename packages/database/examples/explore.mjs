// Local, disposable, read-only demonstration. Never connect this to a user database.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fixture } from './facts.mjs';
import { identity } from './payment-organization.mjs';

const actor = identity('director');
const html = await readFile(new URL('./explore.html', import.meta.url));
const js = await readFile(new URL('./explore-client.mjs', import.meta.url));
const { app, close } = await fixture();
const server = createServer(async (req, res) => {
  const host = '127.0.0.1:' + server.address().port;
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; style-src 'unsafe-inline'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'",
  );
  function send(status, data, type = 'application/json') {
    res.writeHead(status, { 'Content-Type': type + '; charset=utf-8' });
    res.end(type === 'application/json' ? JSON.stringify(data) : data);
  }
  if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== 'http://' + host))
    return send(403, null);
  try {
    if (req.method === 'GET') {
      if (req.url === '/') return send(200, html, 'text/html');
      if (req.url === '/client.mjs') return send(200, js, 'text/javascript');
      if (req.url === '/catalog') {
        // The fixture has just ten events. Production drill-down must page them.
        const { rows, next } = await app.listOperations(actor, { limit: 100 });
        if (next !== null) throw Error('Fixture exceeds demo limit');
        return send(200, { arrays: await app.arrayDirectory(actor), events: rows });
      }
    }
    if (
      req.method === 'POST' &&
      req.url === '/combine' &&
      req.headers['content-type'] === 'application/json'
    ) {
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 32768) return send(413, null);
        chunks.push(chunk);
      }
      const plan = JSON.parse(Buffer.concat(chunks).toString());
      return send(200, await app.combine(actor, plan));
    }
    return send(404, null);
  } catch {
    return send(400, { error: '当前组合不可用，请检查数元、单位和分组。' });
  }
});
server.on('error', async (error) => {
  console.error(error.message);
  process.exitCode = 1;
  await close();
});
server.listen(Number(process.env.PORT ?? 4173), '127.0.0.1', () => {
  console.log('本地试用 http://127.0.0.1:' + server.address().port);
});
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => server.close(close));
