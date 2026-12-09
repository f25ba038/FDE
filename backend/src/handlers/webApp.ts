import { readFile } from 'node:fs/promises';
import { extname, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';

/**
 * 業務画面（リポジトリ直下 web/ の静的ファイル）を /app/ で配信する。
 * API と同じオリジンなので CORS・Cookie の設定は不要。
 */
const webRoot = fileURLToPath(new URL('../../../web/', import.meta.url));

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
};

export async function webAppRoutes(app: FastifyInstance): Promise<void> {
  app.get('/app', async (_req, reply) => reply.redirect('/app/'));
  app.get('/app/*', async (req, reply) => {
    const rel = (req.params as { '*': string })['*'] || 'index.html';
    const full = normalize(webRoot + rel);
    if (!full.startsWith(normalize(webRoot)) || full.includes(`${sep}..${sep}`)) return reply.status(404).send();
    try {
      const body = await readFile(full);
      return reply
        .type(TYPES[extname(full)] ?? 'application/octet-stream')
        .header('Cache-Control', 'no-cache')
        .send(body);
    } catch {
      return reply.status(404).send({ code: 'NOT_FOUND', message: 'ファイルが見つかりません。' });
    }
  });
}
