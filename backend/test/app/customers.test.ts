import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestContext } from '../helpers/testApp.js';

let t: TestContext;
let admin: string;
let sales: string;
let production: string;

beforeAll(async () => {
  t = await createTestApp();
  admin = await t.login('admin@example.com');
  sales = await t.login('sales@example.com');
  production = await t.login('production@example.com');
}, 60_000);
afterAll(() => t.close());

describe('customers', () => {
  let customerId: number;

  it('顧客を登録すると顧客コードが採番され、既定の納品先も作られる', async () => {
    const res = await t.call(sales, {
      method: 'POST',
      url: '/api/v1/customers',
      payload: {
        name: '株式会社テスト物産',
        postalCode: '150-0001',
        defaultDeliveryAddress: { name: '本社' },
      },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.customer.customerCode).toMatch(/^C\d{5}$/);
    expect(body.customer.customerCode).not.toBe('C00001'); // シード分と重ならない
    expect(body.customer).toMatchObject({ billingMode: 'MONTHLY', closingDay: 31, version: 1 });
    expect(body.warnings).toEqual([]);
    customerId = body.customer.id;

    const da = await t.call(sales, {
      method: 'GET',
      url: `/api/v1/customers/${customerId}/delivery-addresses`,
    });
    expect(da.json().items).toHaveLength(1);
    expect(da.json().items[0]).toMatchObject({ name: '本社', isDefault: true });
  });

  it('似た名前があると warnings を返す', async () => {
    const res = await t.call(admin, {
      method: 'POST',
      url: '/api/v1/customers',
      payload: { name: '(株)テスト物産' },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().warnings).toHaveLength(1);
  });

  it('入力エラーは 400', async () => {
    const res = await t.call(sales, {
      method: 'POST',
      url: '/api/v1/customers',
      payload: { name: '', closingDay: 7, postalCode: '1500001' },
    });
    expect(res.statusCode).toBe(400);
    const fields = res.json().details.map((d: { field: string }) => d.field);
    expect(fields).toEqual(expect.arrayContaining(['name', 'closingDay', 'postalCode']));
  });

  it('制作は顧客を登録できない（403）', async () => {
    const res = await t.call(production, {
      method: 'POST',
      url: '/api/v1/customers',
      payload: { name: 'x' },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe('FORBIDDEN');
  });

  it('一覧はページングの形で返す', async () => {
    const res = await t.call(production, {
      method: 'GET',
      url: '/api/v1/customers?pageSize=2&q=テスト',
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ page: 1, pageSize: 2, total: 2 });
    expect(res.json().items).toHaveLength(2);
  });

  it('取得・存在しないものは 404', async () => {
    expect((await t.call(sales, { method: 'GET', url: `/api/v1/customers/${customerId}` })).statusCode).toBe(200);
    const res = await t.call(sales, { method: 'GET', url: '/api/v1/customers/99999' });
    expect(res.statusCode).toBe(404);
  });

  it('更新は version で楽観ロック（不一致は 409）', async () => {
    const ok = await t.call(sales, {
      method: 'PATCH',
      url: `/api/v1/customers/${customerId}`,
      payload: { version: 1, contactName: '鈴木 二郎' },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ contactName: '鈴木 二郎', version: 2 });

    const ng = await t.call(sales, {
      method: 'PATCH',
      url: `/api/v1/customers/${customerId}`,
      payload: { version: 1, contactName: 'x' },
    });
    expect(ng.statusCode).toBe(409);
    expect(ng.json().code).toBe('CONFLICT');
  });

  it('営業は請求条件を変えられない（403）、経理は変えられる', async () => {
    const ng = await t.call(sales, {
      method: 'PATCH',
      url: `/api/v1/customers/${customerId}`,
      payload: { version: 2, closingDay: 20 },
    });
    expect(ng.statusCode).toBe(403);
    const accounting = await t.login('accounting@example.com');
    const ok = await t.call(accounting, {
      method: 'PATCH',
      url: `/api/v1/customers/${customerId}`,
      payload: { version: 2, closingDay: 20 },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().closingDay).toBe(20);
  });

  it('納品先の追加・更新（既定は1つ）と権限', async () => {
    const created = await t.call(sales, {
      method: 'POST',
      url: `/api/v1/customers/${customerId}/delivery-addresses`,
      payload: { name: '倉庫', isDefault: true },
    });
    expect(created.statusCode).toBe(201);
    const list = await t.call(sales, {
      method: 'GET',
      url: `/api/v1/customers/${customerId}/delivery-addresses`,
    });
    expect(list.json().items.filter((d: { isDefault: boolean }) => d.isDefault)).toHaveLength(1);

    const id = created.json().id;
    const upd = await t.call(admin, {
      method: 'PATCH',
      url: `/api/v1/delivery-addresses/${id}`,
      payload: { version: 1, phone: '03-0000-0000' },
    });
    expect(upd.statusCode).toBe(200);
    expect(upd.json()).toMatchObject({ phone: '03-0000-0000', version: 2 });

    const conflict = await t.call(admin, {
      method: 'PATCH',
      url: `/api/v1/delivery-addresses/${id}`,
      payload: { version: 1, phone: 'x' },
    });
    expect(conflict.statusCode).toBe(409);

    const forbidden = await t.call(production, {
      method: 'POST',
      url: `/api/v1/customers/${customerId}/delivery-addresses`,
      payload: { name: 'x' },
    });
    expect(forbidden.statusCode).toBe(403);

    const invalid = await t.call(sales, {
      method: 'POST',
      url: `/api/v1/customers/${customerId}/delivery-addresses`,
      payload: { name: '' },
    });
    expect(invalid.statusCode).toBe(400);
  });

  it('履歴を返す', async () => {
    const res = await t.call(production, {
      method: 'GET',
      url: `/api/v1/customers/${customerId}/history`,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      customerId,
      cases: [],
      totals: { caseCount: 0, orderCount: 0 },
    });
  });

  it('顧客ユーザーは社内APIを使えない（403）', async () => {
    const customer = await t.login('customer@example.com');
    const res = await t.call(customer, { method: 'GET', url: '/api/v1/customers' });
    expect(res.statusCode).toBe(403);
  });
});
