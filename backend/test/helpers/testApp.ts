import { PrismaClient } from '@prisma/client';
import { execSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance, InjectOptions, LightMyRequestResponse } from 'fastify';
import { seed } from '../../prisma/seed.js';
import { buildApp } from '../../src/app.js';

export interface TestContext {
  app: FastifyInstance;
  prisma: PrismaClient;
  /** シードのユーザーでログインし、Cookie ヘッダーの値を返す（パスワードは password123） */
  login(email: string): Promise<string>;
  /** Cookie と X-Requested-With を付けて API を呼ぶ */
  call(cookie: string, opts: InjectOptions): Promise<LightMyRequestResponse>;
  close(): Promise<void>;
}

/**
 * テストファイルごとに一時 SQLite を作り、prisma db push → seed → buildApp する。
 * 使い方: let t: TestContext; beforeAll(async () => { t = await createTestApp(); }, 60_000); afterAll(() => t.close());
 */
export async function createTestApp(): Promise<TestContext> {
  const dir = mkdtempSync(join(tmpdir(), 'printlink-test-'));
  const url = `file:${join(dir, 'test.db').replace(/\\/g, '/')}`;
  execSync('npx prisma db push --skip-generate', {
    cwd: fileURLToPath(new URL('../..', import.meta.url)),
    env: { ...process.env, DATABASE_URL: url },
    stdio: 'pipe',
  });
  const prisma = new PrismaClient({ datasources: { db: { url } } });
  await seed(prisma);
  const app = await buildApp({ prisma });

  const login = async (email: string) => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email, password: 'password123' },
    });
    if (res.statusCode !== 200) throw new Error(`login failed: ${email} ${res.body}`);
    const raw = res.headers['set-cookie'];
    const list = Array.isArray(raw) ? raw : [String(raw)];
    return list.map((c) => String(c).split(';')[0]).join('; ');
  };

  const call = (cookie: string, opts: InjectOptions): Promise<LightMyRequestResponse> =>
    app.inject({
      ...opts,
      headers: { ...(opts.headers ?? {}), cookie, 'x-requested-with': 'PrintLink' },
    });

  const close = async () => {
    await app.close();
    await prisma.$disconnect();
    rmSync(dir, { recursive: true, force: true });
  };

  return { app, prisma, login, call, close };
}
