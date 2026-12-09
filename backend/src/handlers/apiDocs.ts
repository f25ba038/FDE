import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';

/**
 * API をブラウザで試せる画面（Swagger UI）。
 * GET /docs … Swagger UI（CDN から読み込む）、GET /openapi.yaml … API 契約、GET / → /docs へ転送。
 * 「Try it out」で /api/v1/auth/login を実行すると Cookie が保存され、そのまま他の API を試せる。
 */
const specPath = fileURLToPath(new URL('../../../docs/design/openapi.yaml', import.meta.url));

const html = `<!DOCTYPE html>
<html lang="ja"><head><meta charset="utf-8"><title>PrintLink API</title>
<link rel="stylesheet" href="https://unpkg.com/swagger-ui-dist@5/swagger-ui.css"></head>
<body>
<div style="padding:12px 20px;font-family:sans-serif;background:#203752;color:#fff">
<b>PrintLink API（段階1）</b> — まず <code>POST /auth/login</code> を「Try it out」で実行してください
（例：<code>{"email":"sales@example.com","password":"password123"}</code>）。
</div>
<div id="ui"></div>
<script src="https://unpkg.com/swagger-ui-dist@5/swagger-ui-bundle.js"></script>
<script>
SwaggerUIBundle({
  url: '/openapi.yaml', dom_id: '#ui', withCredentials: true,
  requestInterceptor: (req) => { req.headers['X-Requested-With'] = 'PrintLink'; return req; },
});
</script></body></html>`;

export async function apiDocsRoutes(app: FastifyInstance): Promise<void> {
  app.get('/', async (_req, reply) => reply.redirect('/app/'));
  app.get('/docs', async (_req, reply) => reply.type('text/html; charset=utf-8').send(html));
  app.get('/openapi.yaml', async (_req, reply) =>
    reply.type('application/yaml; charset=utf-8').send(readFileSync(specPath, 'utf-8')),
  );
}
