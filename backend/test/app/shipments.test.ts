import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestContext } from '../helpers/testApp.js';

let t: TestContext;
let shipping: string;
let sales: string;
let seq = 0;

/** 案件（製作中）・見積・受注は製造担当の API がまだ無いため prisma で直接作る */
async function inProductionOrder(ctx: TestContext, quantity = 1000, prefix = 'SH') {
  seq += 1;
  const customer = await ctx.prisma.customer.findFirstOrThrow({ where: { customerCode: 'C00001' } });
  const address = await ctx.prisma.deliveryAddress.findFirstOrThrow({ where: { customerId: customer.id } });
  const pt = await ctx.prisma.productType.findFirstOrThrow();
  const salesUser = await ctx.prisma.user.findFirstOrThrow({ where: { email: 'sales@example.com' } });
  const c = await ctx.prisma.case.create({
    data: {
      caseNo: `RT-${prefix}-${seq}-${Date.now()}`,
      status: 'IN_PRODUCTION',
      customerId: customer.id,
      receivedDate: '2026-12-01',
      source: 'EMAIL',
      title: `出荷テスト${seq}`,
      productTypeId: pt.id,
      quantity,
      finishedSize: 'A4',
      printSpec: '4/4',
      requestedDueDate: '2026-12-20',
      salesUserId: salesUser.id,
      deliveryAddressId: address.id,
    },
  });
  const q = await ctx.prisma.quote.create({
    data: {
      caseId: c.id,
      quoteNo: `QT-${prefix}-${seq}-${Date.now()}`,
      status: 'ACCEPTED',
      issueDate: '2026-12-02',
      validUntil: '2026-12-31',
      answeredDueDate: '2026-12-20',
      customerName: customer.name,
      subtotal: 100000,
      taxableAmount: 100000,
      taxRate: 10,
      taxAmount: 10000,
      totalAmount: 110000,
      issuedBy: salesUser.id,
    },
  });
  const o = await ctx.prisma.order.create({
    data: {
      orderNo: `OT-${prefix}-${seq}-${Date.now()}`,
      caseId: c.id,
      quoteId: q.id,
      orderDate: '2026-12-03',
      orderChannel: 'EMAIL',
      quantity,
      confirmedDueDate: '2026-12-20',
      deliveryAddressId: address.id,
      taxableAmount: 100000,
      taxRate: 10,
      taxAmount: 10000,
      totalAmount: 110000,
    },
  });
  return { caseId: c.id, orderId: o.id, addressId: address.id };
}

beforeAll(async () => {
  process.env.STORAGE_DIR = mkdtempSync(join(tmpdir(), 'printlink-storage-'));
  t = await createTestApp();
  shipping = await t.login('shipping@example.com');
  sales = await t.login('sales@example.com');
}, 60_000);
afterAll(() => t.close());

const create = (orderId: number, addressId: number, quantity: number, extra: Record<string, unknown> = {}) =>
  t.call(shipping, {
    method: 'POST',
    url: '/api/v1/shipments',
    payload: { orderId, shipmentDate: '2026-12-10', quantity, deliveryAddressId: addressId, ...extra },
  });
const confirm = (s: { id: number; version: number }) =>
  t.call(shipping, { method: 'POST', url: `/api/v1/shipments/${s.id}/confirm`, payload: { version: s.version } });

describe('出荷・分納', () => {
  it('分納2回で累計・残数・分納回・案件の状態が正しい', async () => {
    const o = await inProductionOrder(t, 1000);
    const r1 = await create(o.orderId, o.addressId, 400, { nextScheduledDate: '2026-12-15' });
    expect(r1.statusCode, r1.body).toBe(201);
    const s1 = r1.json();
    expect(s1).toMatchObject({ splitNo: 1, status: 'PLANNED', orderedQuantity: 1000, previousTotal: 0, remainingAfter: 600 });
    expect(s1.shipmentNo).toMatch(/^S\d{4}-\d{4}$/);

    const c1 = await confirm(s1);
    expect(c1.statusCode, c1.body).toBe(200);
    expect(c1.json()).toMatchObject({ status: 'SHIPPED', splitNo: 1, previousTotal: 0, remainingAfter: 600 });
    expect((await t.prisma.case.findUniqueOrThrow({ where: { id: o.caseId } })).status).toBe('PARTIALLY_SHIPPED');

    const r2 = await create(o.orderId, o.addressId, 600);
    expect(r2.statusCode, r2.body).toBe(201);
    const s2 = r2.json();
    expect(s2).toMatchObject({ splitNo: 2, previousTotal: 400, remainingAfter: 0 });
    const c2 = await confirm(s2);
    expect(c2.statusCode, c2.body).toBe(200);
    expect(c2.json()).toMatchObject({ status: 'SHIPPED', splitNo: 2, previousTotal: 400, remainingAfter: 0 });
    expect((await t.prisma.case.findUniqueOrThrow({ where: { id: o.caseId } })).status).toBe('SHIPPED');

    // 経理・担当営業に DELIVERY_COMPLETED
    const n = await t.prisma.notification.findMany({ where: { caseId: o.caseId, eventType: 'DELIVERY_COMPLETED' } });
    expect(n.length).toBeGreaterThanOrEqual(4);

    const list = await t.call(sales, { method: 'GET', url: `/api/v1/shipments?orderId=${o.orderId}` });
    expect(list.statusCode).toBe(200);
    expect(list.json().total).toBe(2);
  });

  it('残数を超える出荷は 422（登録・確定とも）', async () => {
    const o = await inProductionOrder(t, 500);
    const over = await create(o.orderId, o.addressId, 501);
    expect(over.statusCode).toBe(422);
    expect(over.json().code).toBe('BUSINESS_RULE');

    // 予定を2件登録し、片方を確定したあと、もう片方を確定すると過剰になる
    const a = (await create(o.orderId, o.addressId, 300)).json();
    const b = (await create(o.orderId, o.addressId, 300)).json();
    expect((await confirm(a)).statusCode).toBe(200);
    const res = await confirm(b);
    expect(res.statusCode).toBe(422);
    expect(res.json().code).toBe('BUSINESS_RULE');
  });

  it('確定済みの出荷を取り消すと案件が製作中に戻る（T13）', async () => {
    const o = await inProductionOrder(t, 100);
    const s = (await create(o.orderId, o.addressId, 100)).json();
    const c = (await confirm(s)).json();
    expect((await t.prisma.case.findUniqueOrThrow({ where: { id: o.caseId } })).status).toBe('SHIPPED');
    const res = await t.call(shipping, {
      method: 'POST',
      url: `/api/v1/shipments/${s.id}/cancel`,
      payload: { version: c.version, reason: '誤登録' },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().status).toBe('CANCELLED');
    expect((await t.prisma.case.findUniqueOrThrow({ where: { id: o.caseId } })).status).toBe('IN_PRODUCTION');
  });

  it('変更は PLANNED のみ・楽観ロック・権限', async () => {
    const o = await inProductionOrder(t, 100);
    const s = (await create(o.orderId, o.addressId, 50)).json();
    const stale = await t.call(shipping, {
      method: 'PATCH',
      url: `/api/v1/shipments/${s.id}`,
      payload: { version: s.version + 1, quantity: 40 },
    });
    expect(stale.statusCode).toBe(409);
    const ok = await t.call(shipping, {
      method: 'PATCH',
      url: `/api/v1/shipments/${s.id}`,
      payload: { version: s.version, quantity: 40 },
    });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json()).toMatchObject({ quantity: 40, remainingAfter: 60 });
    const forbidden = await t.call(sales, { method: 'POST', url: '/api/v1/shipments', payload: {} });
    expect(forbidden.statusCode).toBe(403);
  });

  it('配送ラベル PDF', async () => {
    const o = await inProductionOrder(t, 10);
    const s = (await create(o.orderId, o.addressId, 10)).json();
    const res = await t.call(shipping, { method: 'GET', url: `/api/v1/shipments/${s.id}/label` });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('application/pdf');
    expect(res.rawPayload.subarray(0, 4).toString()).toBe('%PDF');
  });
});

describe('配送業者', () => {
  it('一覧・登録・変更', async () => {
    const admin = await t.login('admin@example.com');
    const list = await t.call(shipping, { method: 'GET', url: '/api/v1/carriers' });
    expect(list.statusCode).toBe(200);
    expect(list.json().length).toBeGreaterThanOrEqual(4);
    const c = await t.call(admin, { method: 'POST', url: '/api/v1/carriers', payload: { code: 'SEINO', name: '西濃運輸' } });
    expect(c.statusCode, c.body).toBe(201);
    const u = await t.call(admin, { method: 'PATCH', url: `/api/v1/carriers/${c.json().id}`, payload: { isActive: false } });
    expect(u.json().isActive).toBe(false);
    expect((await t.call(shipping, { method: 'POST', url: '/api/v1/carriers', payload: { code: 'X', name: 'X' } })).statusCode).toBe(403);
  });
});
