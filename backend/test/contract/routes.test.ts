import { readFileSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';

/**
 * API 契約（docs/design/openapi.yaml）と実装のルート登録を突き合わせる。
 * - YAML ライブラリは使わず、paths のキーと HTTP メソッドだけを行単位で抜き出す。
 * - DB は使わない（ルート表だけを見る）。
 */

const OPENAPI = new URL('../../../docs/design/openapi.yaml', import.meta.url);
const METHODS = ['get', 'put', 'post', 'patch', 'delete', 'head', 'options'] as const;

interface Operation {
  method: string;
  /** 契約の表記（例: /users/{userId}） */
  path: string;
  /** Fastify の表記（servers の URL を前置。例: /api/v1/users/:userId） */
  url: string;
}

/** 他の担当が実装中なので、未登録でも許容する操作 */
const PENDING_ELSEWHERE: RegExp[] = [];

/** パラメータ名だけが契約と違う（ルートとしては一致する）既知の食い違い。新しく増えたら失敗させる */
const KNOWN_PARAM_NAME_MISMATCHES = [
  'DELETE /holidays/{holidayId}',
  'GET /customers/{customerId}',
  'PATCH /customers/{customerId}',
  'GET /customers/{customerId}/history',
  'GET /customers/{customerId}/delivery-addresses',
  'POST /customers/{customerId}/delivery-addresses',
  'PATCH /delivery-addresses/{deliveryAddressId}',
  'PATCH /equipments/{equipmentId}',
  'GET /items/{itemId}',
  'PATCH /items/{itemId}',
  'GET /items/{itemId}/prices',
  'POST /items/{itemId}/prices',
  'PATCH /product-types/{productTypeId}',
  'GET /users/{userId}',
  'PATCH /users/{userId}',
];

/** 契約外でもよい実装ルート（servers の前置を含む / 含まないの両方を見る） */
const NON_CONTRACT_ROUTES = new Set(['/', '/health', '/docs', '/openapi.yaml']);

function parseOpenApi(text: string): { server: string; operations: Operation[] } {
  const lines = text.split(/\r?\n/);
  let server = '';
  const operations: Operation[] = [];
  let section = '';
  let currentPath: string | null = null;
  for (const line of lines) {
    const top = /^([A-Za-z][\w-]*):/.exec(line);
    if (top) {
      section = top[1]!;
      currentPath = null;
      continue;
    }
    if (section === 'servers' && !server) {
      const m = /^\s*-\s*url:\s*['"]?([^'"\s]+)/.exec(line);
      if (m) server = m[1]!;
      continue;
    }
    if (section !== 'paths') continue;
    const p = /^ {2}(\/\S*?):\s*$/.exec(line) ?? /^ {2}['"](\/[^'"]*)['"]:\s*$/.exec(line);
    if (p) {
      currentPath = p[1]!;
      continue;
    }
    const m = /^ {4}([a-z]+):/.exec(line);
    if (m && currentPath && (METHODS as readonly string[]).includes(m[1]!)) {
      operations.push({
        method: m[1]!.toUpperCase(),
        path: currentPath,
        url: server.replace(/\/$/, '') + currentPath.replace(/\{([^}]+)\}/g, ':$1'),
      });
    }
  }
  return { server, operations };
}

/** printRoutes({ commonPrefix: false }) の木を「METHOD url」の一覧にする（HEAD は自動登録なので除く） */
function listRoutes(app: FastifyInstance): { method: string; url: string }[] {
  const out: { method: string; url: string }[] = [];
  const stack: string[] = [];
  for (const raw of app.printRoutes({ commonPrefix: false }).split(/\r?\n/)) {
    const m = /^([│ ├└─]*)(\S+?)(?: \(([^)]*)\))?\s*$/.exec(raw);
    if (!m || !m[2]) continue;
    const depth = Math.floor(m[1]!.length / 4) - 1;
    stack.length = Math.max(depth, 0);
    const url = stack.join('') + m[2];
    stack.push(m[2]);
    // /app 配下は業務画面（web/）の静的配信で、API 契約の対象外
    if (url === '/app' || url.startsWith('/app/') || url.startsWith('/app*')) continue;
    for (const method of (m[3] ?? '').split(',').map((s) => s.trim()).filter(Boolean)) {
      if (method !== 'HEAD') out.push({ method, url });
    }
  }
  return out;
}

const normalize = (url: string) => url.replace(/:[^/]+/g, ':param');

let app: FastifyInstance;
const { server, operations } = parseOpenApi(readFileSync(OPENAPI, 'utf8'));

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(() => app.close());

describe('API 契約（openapi.yaml）とルート登録', () => {
  it('契約の paths × method を読み取れる', () => {
    expect(server).toBe('/api/v1');
    expect(operations.length).toBe(161);
    expect(new Set(operations.map((o) => `${o.method} ${o.path}`)).size).toBe(operations.length);
  });

  it('契約のすべての操作がルートとして登録されている（他担当の実装中を除く）', () => {
    const missing = operations
      .filter((o) => !PENDING_ELSEWHERE.some((re) => re.test(o.path)))
      .filter((o) => !app.hasRoute({ method: o.method as 'GET', url: o.url }))
      .map((o) => `${o.method} ${o.path}`);
    expect(missing).toEqual([]);
  });

  it('パラメータ名の食い違いが既知のもの以外に増えていない', () => {
    const exact = new Set(listRoutes(app).map((r) => `${r.method} ${r.url}`));
    const mismatches = operations
      .filter((o) => app.hasRoute({ method: o.method as 'GET', url: o.url }) && !exact.has(`${o.method} ${o.url}`))
      .map((o) => `${o.method} ${o.path}`);
    expect(mismatches.filter((m) => !KNOWN_PARAM_NAME_MISMATCHES.includes(m))).toEqual([]);
  });

  it('実装にあって契約に無いルートが無い（/health などは除く）', () => {
    const contract = new Set(operations.map((o) => `${o.method} ${normalize(o.url)}`));
    const extra = listRoutes(app)
      .filter((r) => {
        const rel = r.url.startsWith(server) ? r.url.slice(server.length) || '/' : r.url;
        return !NON_CONTRACT_ROUTES.has(rel) && !NON_CONTRACT_ROUTES.has(r.url);
      })
      .filter((r) => !contract.has(`${r.method} ${normalize(r.url)}`))
      .map((r) => `${r.method} ${r.url}`);
    expect(extra).toEqual([]);
  });

  it('ルート表の読み取りが実装の登録数と合う（パーサーの自己点検）', () => {
    const routes = listRoutes(app);
    expect(routes.length).toBeGreaterThan(150);
    for (const r of routes) expect(app.hasRoute({ method: r.method as 'GET', url: r.url }), `${r.method} ${r.url}`).toBe(true);
  });
});
