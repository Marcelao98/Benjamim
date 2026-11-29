import { readFile } from 'node:fs/promises';
import { extname, join, normalize, resolve, sep } from 'node:path';
import type { FastifyInstance } from 'fastify';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.map': 'application/json',
  '.woff2': 'font/woff2',
};

/** Serves a built single-page app (the playground) with an index.html fallback. */
export function serveStatic(app: FastifyInstance, dir: string): void {
  const root = resolve(dir);
  app.get('/*', async (request, reply) => {
    const urlPath = decodeURIComponent((request.url.split('?')[0] ?? '/').replace(/^\/+/, ''));
    const candidate = resolve(join(root, normalize(urlPath)));
    if (candidate !== root && !candidate.startsWith(root + sep)) return reply.code(403).send();
    const file = urlPath && extname(candidate) ? candidate : join(root, 'index.html');
    try {
      const body = await readFile(file);
      return reply
        .header('content-type', TYPES[extname(file)] ?? 'application/octet-stream')
        .header('x-content-type-options', 'nosniff')
        .header('referrer-policy', 'no-referrer')
        .send(body);
    } catch {
      return reply.code(404).send({ error: 'not_found' });
    }
  });
}
