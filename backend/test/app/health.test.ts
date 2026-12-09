import type { PrismaClient } from '@prisma/client';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';

describe('GET /api/v1/health', () => {
  // health は DB を使わないので、接続しない偽の Prisma を渡す
  const fakePrisma = { $disconnect: async () => {} } as unknown as PrismaClient;
  const appPromise = buildApp({ prisma: fakePrisma });

  afterAll(async () => (await appPromise).close());

  it('200 と status: ok を返す', async () => {
    const app = await appPromise;
    const res = await app.inject({ method: 'GET', url: '/api/v1/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok' });
  });

  it('存在しないパスは 05 §1.3 の形式で 404', async () => {
    const app = await appPromise;
    const res = await app.inject({ method: 'GET', url: '/api/v1/nope' });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ code: 'NOT_FOUND', details: [] });
  });
});
