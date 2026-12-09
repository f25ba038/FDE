import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestContext } from '../helpers/testApp.js';

let t: TestContext;
let sales: string;
let production: string;
let customerId: number;
let addressId: number;
let seq = 0;

/** 案件 API は別担当のため、案件・仮押さえは prisma で直接作る */
async function sentQuote() {
  const pt = await t.prisma.productType.findFirstOrThrow();
  const item = await t.prisma.item.findFirstOrThrow({ where: { itemCode: 'PRT-001' } });
  const equipment = await t.prisma.equipment.findFirstOrThrow();
  seq += 1;
  const c = await t.prisma.case.create({
    data: {
      caseNo: `RT-O-${seq}`,
      status: 'RECEIVED',
      customerId,
      receivedDate: '2026-12-01',
      source: 'EMAIL',
      title: `受注テスト${seq}`,
      productTypeId: pt.id,
      quantity: 3000,
      requestedDueDate: '2026-12-20',
    },
  });
  const r = await t.prisma.scheduleReservation.create({
    data: {
      caseId: c.id,
      equipmentId: equipment.id,
      processType: equipment.processType,
      plannedStart: new Date('2026-12-10T00:00:00Z'),
      plannedEnd: new Date('2026-12-10T03:00:00Z'),
      status: 'TENTATIVE',
      holdExpiresOn: '2026-12-08',
    },
  });
  const created = await t.call(sales, {
    method: 'POST',
    url: `/api/v1/cases/${c.id}/quotes`,
    payload: { issueDate: '2026-12-02', lines: [{ itemId: item.id, quantity: 3001 }] },
  });
  expect(created.statusCode, created.body).toBe(201);
  const q = created.json();
  const sent = await t.call(sales, { method: 'POST', url: `/api/v1/quotes/${q.id}/send`, payload: { version: q.version } });
  expect(sent.statusCode, sent.body).toBe(200);
  return { caseId: c.id, reservationId: r.id, quote: sent.json() };
}

const orderBody = (quote: { id: number; version: number }, extra: Record<string, unknown> = {}) => ({
  quoteId: quote.id,
  quoteVersion: quote.version,
  orderDate: '2026-12-03',
  orderChannel: 'EMAIL',
  customerPoNo: 'PO-1',
  confirmedDueDate: '2026-12-15',
  dataFileName: 'data.pdf',
  deliveryAddressId: addressId,
  ...extra,
});

beforeAll(async () => {
  t = await createTestApp();
  sales = await t.login('sales@example.com');
  production = await t.login('production@example.com');
  const cust = await t.prisma.customer.findFirstOrThrow();
  customerId = cust.id;
  addressId = (await t.prisma.deliveryAddress.findFirstOrThrow({ where: { customerId } })).id;
}, 60_000);

afterAll(() => t.close());

describe('POST /orders', () => {
  it('受注登録で受注番号を払い出し、見積・案件を ORDERED、仮押さえを CONFIRMED にする', async () => {
    const { caseId, reservationId, quote } = await sentQuote();
    const res = await t.call(sales, { method: 'POST', url: '/api/v1/orders', payload: orderBody(quote) });
    expect(res.statusCode, res.body).toBe(201);
    const o = res.json();
    expect(o.orderNo).toMatch(/^O\d{4}-\d{4}$/);
    expect(o).toMatchObject({
      caseId,
      quoteId: quote.id,
      quoteDisplayNo: quote.displayNo,
      quantity: 3000,
      taxableAmount: 15005,
      taxRate: 10,
      taxAmount: 1500,
      totalAmount: 16505,
      shippedQuantity: 0,
      remainingQuantity: 3000,
      confirmedDueDate: '2026-12-15',
      version: 1,
    });
    expect(o.deliveryAddressName).toBeTruthy();

    const c = await t.prisma.case.findUniqueOrThrow({ where: { id: caseId } });
    expect(c.status).toBe('ORDERED');
    expect(c.confirmedDueDate).toBe('2026-12-15');
    const q = await t.prisma.quote.findUniqueOrThrow({ where: { id: quote.id } });
    expect(q.status).toBe('ORDERED');
    const r = await t.prisma.scheduleReservation.findUniqueOrThrow({ where: { id: reservationId } });
    expect(r.status).toBe('CONFIRMED');

    // 同じ見積でもう一度は不可
    const again = await t.call(sales, { method: 'POST', url: '/api/v1/orders', payload: orderBody({ id: quote.id, version: q.version }) });
    expect(again.statusCode).toBe(422);
  });

  it('見積の version が古いと 409', async () => {
    const { quote } = await sentQuote();
    const res = await t.call(sales, { method: 'POST', url: '/api/v1/orders', payload: orderBody({ id: quote.id, version: quote.version - 1 }) });
    expect(res.statusCode).toBe(409);
  });

  it('未送付（DRAFT）の見積からは受注できない（422）', async () => {
    const pt = await t.prisma.productType.findFirstOrThrow();
    const c = await t.prisma.case.create({
      data: { caseNo: 'RT-O-DRAFT', status: 'RECEIVED', customerId, receivedDate: '2026-12-01', source: 'EMAIL', title: 'x', productTypeId: pt.id, quantity: 10, requestedDueDate: '2026-12-20' },
    });
    const q = await t.call(sales, {
      method: 'POST',
      url: `/api/v1/cases/${c.id}/quotes`,
      payload: { issueDate: '2026-12-02', lines: [{ itemName: '一式', unit: '式', unitPrice: 1000, quantity: 1 }] },
    });
    const res = await t.call(sales, { method: 'POST', url: '/api/v1/orders', payload: orderBody(q.json()) });
    expect(res.statusCode).toBe(422);
  });

  it('他の顧客の納品先は 422、入力誤りは 400、制作は 403', async () => {
    const { quote } = await sentQuote();
    const other = await t.prisma.customer.create({ data: { customerCode: 'C-OTHER', name: '別会社' } });
    const addr = await t.prisma.deliveryAddress.create({ data: { customerId: other.id, name: '別会社 本社' } });
    const wrong = await t.call(sales, { method: 'POST', url: '/api/v1/orders', payload: orderBody(quote, { deliveryAddressId: addr.id }) });
    expect(wrong.statusCode).toBe(422);
    const bad = await t.call(sales, { method: 'POST', url: '/api/v1/orders', payload: orderBody(quote, { orderChannel: 'LINE' }) });
    expect(bad.statusCode).toBe(400);
    const forbidden = await t.call(production, { method: 'POST', url: '/api/v1/orders', payload: orderBody(quote) });
    expect(forbidden.statusCode).toBe(403);
  });
});

describe('GET/PATCH /orders', () => {
  it('取得・一覧・更新（古い version は 409）', async () => {
    const { quote } = await sentQuote();
    const created = (await t.call(sales, { method: 'POST', url: '/api/v1/orders', payload: orderBody(quote) })).json();

    const got = await t.call(production, { method: 'GET', url: `/api/v1/orders/${created.id}` });
    expect(got.statusCode).toBe(200);
    expect(got.json().orderNo).toBe(created.orderNo);
    expect((await t.call(sales, { method: 'GET', url: '/api/v1/orders/99999' })).statusCode).toBe(404);

    const list = await t.call(sales, { method: 'GET', url: `/api/v1/orders?q=${encodeURIComponent(created.caseTitle)}` });
    expect(list.statusCode).toBe(200);
    expect(list.json().total).toBe(1);

    const upd = await t.call(sales, {
      method: 'PATCH',
      url: `/api/v1/orders/${created.id}`,
      payload: { version: created.version, dataFileName: 'data_v2.pdf', note: '再入稿' },
    });
    expect(upd.statusCode, upd.body).toBe(200);
    expect(upd.json()).toMatchObject({ dataFileName: 'data_v2.pdf', note: '再入稿', customerPoNo: 'PO-1', version: 2 });
    const stale = await t.call(sales, { method: 'PATCH', url: `/api/v1/orders/${created.id}`, payload: { version: 1, note: 'x' } });
    expect(stale.statusCode).toBe(409);
    const forbidden = await t.call(production, { method: 'PATCH', url: `/api/v1/orders/${created.id}`, payload: { version: 2, note: 'x' } });
    expect(forbidden.statusCode).toBe(403);
  });
});
