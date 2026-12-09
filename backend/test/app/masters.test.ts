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

describe('items / prices', () => {
  let itemId: number;

  it('品目を初期単価付きで登録し、asOf で有効な単価を返す', async () => {
    const res = await t.call(admin, {
      method: 'POST',
      url: '/api/v1/items',
      payload: {
        itemCode: 'ZZ-001',
        category: 'PAPER',
        name: '上質紙 70kg',
        unit: '枚',
        taxCategory: 'STANDARD_10',
        costType: 'PAPER',
        initialPrice: { effectiveFrom: '2026-01-01', unitPrice: 3, unitCost: 1 },
      },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ itemCode: 'ZZ-001', currentUnitPrice: 3, currentUnitCost: 1, version: 1 });
    itemId = res.json().id;

    const price = await t.call(admin, {
      method: 'POST',
      url: `/api/v1/items/${itemId}/prices`,
      payload: { effectiveFrom: '2027-04-01', unitPrice: 5 },
    });
    expect(price.statusCode).toBe(201);

    const now = await t.call(sales, { method: 'GET', url: '/api/v1/items?q=ZZ-001&asOf=2026-12-01' });
    expect(now.json().items[0].currentUnitPrice).toBe(3);
    const later = await t.call(sales, { method: 'GET', url: '/api/v1/items?q=ZZ-001&asOf=2027-04-01' });
    expect(later.json().items[0].currentUnitPrice).toBe(5);

    const hist = await t.call(sales, { method: 'GET', url: `/api/v1/items/${itemId}/prices` });
    expect(hist.json().items.map((p: { effectiveFrom: string }) => p.effectiveFrom)).toEqual([
      '2027-04-01',
      '2026-01-01',
    ]);
  });

  it('同じ適用開始日の単価は 422', async () => {
    const res = await t.call(admin, {
      method: 'POST',
      url: `/api/v1/items/${itemId}/prices`,
      payload: { effectiveFrom: '2027-04-01', unitPrice: 6 },
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().code).toBe('BUSINESS_RULE');
  });

  it('更新は楽観ロック', async () => {
    const ok = await t.call(admin, {
      method: 'PATCH',
      url: `/api/v1/items/${itemId}`,
      payload: { version: 1, name: '上質紙 70kg（改）' },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().version).toBe(2);
    const ng = await t.call(admin, {
      method: 'PATCH',
      url: `/api/v1/items/${itemId}`,
      payload: { version: 1, name: 'x' },
    });
    expect(ng.statusCode).toBe(409);
    expect((await t.call(sales, { method: 'GET', url: `/api/v1/items/${itemId}` })).statusCode).toBe(200);
  });

  it('入力エラーは 400、営業は登録できない（403）', async () => {
    const bad = await t.call(admin, {
      method: 'POST',
      url: '/api/v1/items',
      payload: { itemCode: 'X', category: 'NOPE', name: 'x', unit: '枚', taxCategory: 'STANDARD_10' },
    });
    expect(bad.statusCode).toBe(400);
    const fields = bad.json().details.map((d: { field: string }) => d.field);
    expect(fields).toEqual(expect.arrayContaining(['category', 'initialPrice']));

    const forbidden = await t.call(sales, {
      method: 'POST',
      url: `/api/v1/items/${itemId}/prices`,
      payload: { effectiveFrom: '2028-01-01', unitPrice: 1 },
    });
    expect(forbidden.statusCode).toBe(403);
  });
});

describe('product-types / equipments', () => {
  it('製品種別の登録・更新・一覧、権限・入力エラー', async () => {
    const created = await t.call(admin, {
      method: 'POST',
      url: '/api/v1/product-types',
      payload: { code: 'ZZ_TYPE', name: 'テスト種別', sortOrder: 99 },
    });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({ code: 'ZZ_TYPE', isActive: true });
    const upd = await t.call(admin, {
      method: 'PATCH',
      url: `/api/v1/product-types/${created.json().id}`,
      payload: { code: 'ZZ_TYPE', name: 'テスト種別2', sortOrder: 99, isActive: false },
    });
    expect(upd.statusCode).toBe(200);
    expect(upd.json()).toMatchObject({ name: 'テスト種別2', isActive: false });
    const list = await t.call(sales, { method: 'GET', url: '/api/v1/product-types' });
    expect(list.json().items.some((p: { code: string }) => p.code === 'ZZ_TYPE')).toBe(true);

    expect(
      (await t.call(sales, { method: 'POST', url: '/api/v1/product-types', payload: { code: 'A', name: 'a', sortOrder: 1 } }))
        .statusCode,
    ).toBe(403);
    expect(
      (await t.call(admin, { method: 'POST', url: '/api/v1/product-types', payload: { code: 'ZZ_TYPE', name: 'a', sortOrder: 1 } }))
        .statusCode,
    ).toBe(400);
  });

  it('設備の登録・更新・工程で絞り込み、権限・入力エラー', async () => {
    const created = await t.call(admin, {
      method: 'POST',
      url: '/api/v1/equipments',
      payload: { code: 'ZZ-01', name: 'テスト外注', processType: 'OUTSOURCE', allowsOverlap: true },
    });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({ allowsOverlap: true, sortOrder: 0, isActive: true });
    const upd = await t.call(admin, {
      method: 'PATCH',
      url: `/api/v1/equipments/${created.json().id}`,
      payload: { code: 'ZZ-01', name: 'テスト外注2', processType: 'OUTSOURCE' },
    });
    expect(upd.statusCode).toBe(200);
    const list = await t.call(sales, { method: 'GET', url: '/api/v1/equipments?processType=OUTSOURCE' });
    expect(list.statusCode).toBe(200);
    expect(list.json().items.every((e: { processType: string }) => e.processType === 'OUTSOURCE')).toBe(true);

    expect(
      (await t.call(admin, { method: 'POST', url: '/api/v1/equipments', payload: { code: 'X', name: 'x', processType: 'BAD' } }))
        .statusCode,
    ).toBe(400);
    expect(
      (await t.call(sales, { method: 'POST', url: '/api/v1/equipments', payload: { code: 'X', name: 'x', processType: 'PRINT' } }))
        .statusCode,
    ).toBe(403);
  });
});

describe('holidays', () => {
  it('登録・年で一覧・削除、重複・形式エラー・権限', async () => {
    const created = await t.call(admin, {
      method: 'POST',
      url: '/api/v1/holidays',
      payload: { date: '2031-12-31', name: '年末休業' },
    });
    expect(created.statusCode).toBe(201);
    const list = await t.call(sales, { method: 'GET', url: '/api/v1/holidays?year=2031' });
    expect(list.json().items).toEqual([{ id: created.json().id, date: '2031-12-31', name: '年末休業' }]);

    expect(
      (await t.call(admin, { method: 'POST', url: '/api/v1/holidays', payload: { date: '2031-12-31', name: 'x' } })).statusCode,
    ).toBe(400);
    expect(
      (await t.call(admin, { method: 'POST', url: '/api/v1/holidays', payload: { date: '2031/12/30', name: 'x' } })).statusCode,
    ).toBe(400);
    expect(
      (await t.call(sales, { method: 'DELETE', url: `/api/v1/holidays/${created.json().id}` })).statusCode,
    ).toBe(403);

    const del = await t.call(admin, { method: 'DELETE', url: `/api/v1/holidays/${created.json().id}` });
    expect(del.statusCode).toBe(204);
    const again = await t.call(admin, { method: 'DELETE', url: `/api/v1/holidays/${created.json().id}` });
    expect(again.statusCode).toBe(404);
  });
});

describe('company-settings', () => {
  it('取得・更新（楽観ロック）、形式エラー・権限', async () => {
    const before = await t.call(sales, { method: 'GET', url: '/api/v1/company-settings' });
    expect(before.statusCode).toBe(200);
    const current = before.json();

    const forbidden = await t.call(sales, { method: 'PUT', url: '/api/v1/company-settings', payload: current });
    expect(forbidden.statusCode).toBe(403);

    const bad = await t.call(admin, {
      method: 'PUT',
      url: '/api/v1/company-settings',
      payload: { ...current, invoiceRegistrationNo: 'X123' },
    });
    expect(bad.statusCode).toBe(400);

    const ok = await t.call(admin, {
      method: 'PUT',
      url: '/api/v1/company-settings',
      payload: { ...current, invoiceRegistrationNo: 'T1234567890123', phone: '03-9999-9999' },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ phone: '03-9999-9999', version: current.version + 1 });

    const conflict = await t.call(admin, {
      method: 'PUT',
      url: '/api/v1/company-settings',
      payload: { ...current, invoiceRegistrationNo: 'T1234567890123' },
    });
    expect(conflict.statusCode).toBe(409);
  });
});
