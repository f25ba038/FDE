import { PrismaClient } from '@prisma/client';
import { execSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seed } from '../../prisma/seed.js';
import { buildApp } from '../../src/app.js';

// テストごとに一時 SQLite を作り、prisma db push → seed してから API を叩く
const dir = mkdtempSync(join(tmpdir(), 'printlink-test-'));
const url = `file:${join(dir, 'test.db').replace(/\\/g, '/')}`;

let prisma: PrismaClient;
let app: FastifyInstance;

beforeAll(async () => {
  execSync('npx prisma db push --skip-generate', {
    cwd: fileURLToPath(new URL('../..', import.meta.url)),
    env: { ...process.env, DATABASE_URL: url },
    stdio: 'pipe',
  });
  prisma = new PrismaClient({ datasources: { db: { url } } });
  await seed(prisma);
  app = await buildApp({ prisma });
}, 60_000);

afterAll(async () => {
  await app?.close();
  rmSync(dir, { recursive: true, force: true });
});

function cookieOf(res: { headers: Record<string, unknown> }): string {
  const raw = res.headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : [String(raw)];
  return list.map((c) => String(c).split(';')[0]).join('; ');
}

describe('auth', () => {
  it('未ログインで /auth/me は 401 UNAUTHENTICATED', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/auth/me' });
    expect(res.statusCode).toBe(401);
    expect(res.json().code).toBe('UNAUTHENTICATED');
  });

  it('パスワード違いは 401', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'sales@example.com', password: 'wrong' },
    });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toMatchObject({
      code: 'UNAUTHENTICATED',
      message: 'メールアドレスまたはパスワードが違います。',
    });
  });

  it('形式違いは 400 VALIDATION_ERROR', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'not-an-email', password: '' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe('VALIDATION_ERROR');
    expect(res.json().details.map((d: { field: string }) => d.field)).toContain('email');
  });

  it('ログイン → me → ログアウト → me は 401', async () => {
    const login = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'sales@example.com', password: 'password123' },
    });
    expect(login.statusCode).toBe(200);
    expect(login.json()).toEqual({
      id: expect.any(Number),
      email: 'sales@example.com',
      name: '営業 太郎',
      role: 'SALES',
      customerId: null,
      customerName: null,
      canApproveDiscount: false,
    });
    const cookie = cookieOf(login);
    expect(cookie).toContain('pl_session=');

    const me = await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie } });
    expect(me.statusCode).toBe(200);
    expect(me.json().email).toBe('sales@example.com');

    const logout = await app.inject({ method: 'POST', url: '/api/v1/auth/logout', headers: { cookie } });
    expect(logout.statusCode).toBe(204);

    const after = await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie } });
    expect(after.statusCode).toBe(401);
  });

  it('顧客ユーザーは customerName が入る', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'customer@example.com', password: 'password123' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ role: 'CUSTOMER', customerName: '株式会社サンプル商事' });
  });
});
