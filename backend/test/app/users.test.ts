import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestContext } from '../helpers/testApp.js';

let t: TestContext;
let admin: string;
let sales: string;

beforeAll(async () => {
  t = await createTestApp();
  admin = await t.login('admin@example.com');
  sales = await t.login('sales@example.com');
}, 60_000);
afterAll(() => t.close());

describe('users', () => {
  it('一覧は社内ユーザーが使え、role で絞れる。パスワードは返さない', async () => {
    const res = await t.call(sales, { method: 'GET', url: '/api/v1/users?role=SALES' });
    expect(res.statusCode).toBe(200);
    const items = res.json().items;
    expect(items.length).toBeGreaterThan(0);
    expect(items.every((u: { role: string }) => u.role === 'SALES')).toBe(true);
    expect(items[0]).not.toHaveProperty('passwordHash');
  });

  it('管理者はユーザーを登録・更新でき、新しいパスワードでログインできる', async () => {
    const res = await t.call(admin, {
      method: 'POST',
      url: '/api/v1/users',
      payload: { email: 'sales2@example.com', name: '営業 次郎', role: 'SALES', password: 'initialPass1' },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ email: 'sales2@example.com', isActive: true, version: 1 });
    const id = res.json().id;

    const upd = await t.call(admin, {
      method: 'PATCH',
      url: `/api/v1/users/${id}`,
      payload: { version: 1, canApproveDiscount: true, newPassword: 'password123' },
    });
    expect(upd.statusCode).toBe(200);
    expect(upd.json()).toMatchObject({ canApproveDiscount: true, version: 2 });
    await expect(t.login('sales2@example.com')).resolves.toContain('pl_session=');

    const conflict = await t.call(admin, {
      method: 'PATCH',
      url: `/api/v1/users/${id}`,
      payload: { version: 1, name: 'x' },
    });
    expect(conflict.statusCode).toBe(409);

    const get = await t.call(admin, { method: 'GET', url: `/api/v1/users/${id}` });
    expect(get.statusCode).toBe(200);
  });

  it('入力エラー（メール形式・短いパスワード・顧客ユーザーの顧客なし・重複）は 400', async () => {
    const res = await t.call(admin, {
      method: 'POST',
      url: '/api/v1/users',
      payload: { email: 'bad', name: 'x', role: 'SALES', password: 'short' },
    });
    expect(res.statusCode).toBe(400);
    const fields = res.json().details.map((d: { field: string }) => d.field);
    expect(fields).toEqual(expect.arrayContaining(['email', 'password']));

    const noCustomer = await t.call(admin, {
      method: 'POST',
      url: '/api/v1/users',
      payload: { email: 'c2@example.com', name: 'x', role: 'CUSTOMER', password: 'password123' },
    });
    expect(noCustomer.statusCode).toBe(400);

    const dup = await t.call(admin, {
      method: 'POST',
      url: '/api/v1/users',
      payload: { email: 'sales@example.com', name: 'x', role: 'SALES', password: 'password123' },
    });
    expect(dup.statusCode).toBe(400);
  });

  it('管理者以外は登録・詳細取得できない（403）', async () => {
    const post = await t.call(sales, {
      method: 'POST',
      url: '/api/v1/users',
      payload: { email: 'x@example.com', name: 'x', role: 'SALES', password: 'password123' },
    });
    expect(post.statusCode).toBe(403);
    const get = await t.call(sales, { method: 'GET', url: '/api/v1/users/1' });
    expect(get.statusCode).toBe(403);
  });

  it('未ログインは 401', async () => {
    const res = await t.app.inject({ method: 'GET', url: '/api/v1/users' });
    expect(res.statusCode).toBe(401);
  });
});
