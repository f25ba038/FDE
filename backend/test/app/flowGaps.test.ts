import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestContext } from '../helpers/testApp.js';

/** 業務フローの抜け（F08-04 残数の再製造、取消・失注の後片付け、複製の見積明細、allowedActions、納期遵守率、締め前の警告） */

let t: TestContext;
let sales: string;
let production: string;
let shipping: string;
let accounting: string;
let salesUserId: number;
let seq = 0;

async function makeCase(status: string, quantity = 3000) {
  seq += 1;
  const customer = await t.prisma.customer.findFirstOrThrow({ where: { customerCode: 'C00001' } });
  const address = await t.prisma.deliveryAddress.findFirstOrThrow({ where: { customerId: customer.id } });
  const pt = await t.prisma.productType.findFirstOrThrow();
  const c = await t.prisma.case.create({
    data: {
      caseNo: `FG-${seq}`,
      status,
      customerId: customer.id,
      receivedDate: '2026-12-01',
      source: 'EMAIL',
      title: `抜けテスト${seq}`,
      productTypeId: pt.id,
      quantity,
      requestedDueDate: '2026-12-20',
      salesUserId,
      deliveryAddressId: address.id,
    },
  });
  return { c, customer, address };
}

async function makeOrder(quantity = 3000, opts: { status?: string; dueDate?: string } = {}) {
  const { c, customer, address } = await makeCase(opts.status ?? 'ORDERED', quantity);
  const q = await t.prisma.quote.create({
    data: {
      caseId: c.id,
      quoteNo: `FQ-${seq}`,
      status: 'ORDERED',
      issueDate: '2026-12-02',
      validUntil: '2026-12-31',
      answeredDueDate: '2026-12-20',
      customerName: customer.name,
      subtotal: 100000,
      taxableAmount: 100000,
      taxRate: 10,
      taxAmount: 10000,
      totalAmount: 110000,
      issuedBy: salesUserId,
    },
  });
  const order = await t.prisma.order.create({
    data: {
      orderNo: `FO-${seq}`,
      caseId: c.id,
      quoteId: q.id,
      orderDate: '2026-12-03',
      orderChannel: 'EMAIL',
      quantity,
      confirmedDueDate: opts.dueDate ?? '2026-12-20',
      dataFileName: 'data.pdf',
      deliveryAddressId: address.id,
      taxableAmount: 100000,
      taxRate: 10,
      taxAmount: 10000,
      totalAmount: 110000,
    },
  });
  return { caseId: c.id, orderId: order.id, addressId: address.id, customerId: customer.id };
}

async function preflightOk(orderId: number) {
  const items = await t.prisma.checklistItem.findMany({ where: { isActive: true } });
  const res = await t.call(production, {
    method: 'POST',
    url: `/api/v1/orders/${orderId}/preflight-checks`,
    payload: { dataFileName: 'data.pdf', results: items.map((i) => ({ checklistItemId: i.id, result: 'OK' })) },
  });
  expect(res.statusCode, res.body).toBe(201);
}

async function issueNormal(orderId: number, quantity = 3000) {
  const res = await t.call(production, {
    method: 'POST',
    url: `/api/v1/orders/${orderId}/work-orders`,
    payload: { kind: 'NORMAL', issueDate: '2026-12-04', instructedQuantity: quantity },
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json();
}

async function shipAndConfirm(orderId: number, addressId: number, quantity: number, extra: Record<string, unknown> = {}) {
  const created = await t.call(shipping, {
    method: 'POST',
    url: '/api/v1/shipments',
    payload: { orderId, shipmentDate: '2026-12-10', quantity, deliveryAddressId: addressId, ...extra },
  });
  expect(created.statusCode, created.body).toBe(201);
  const s = created.json();
  const confirmed = await t.call(shipping, {
    method: 'POST',
    url: `/api/v1/shipments/${s.id}/confirm`,
    payload: { version: s.version },
  });
  expect(confirmed.statusCode, confirmed.body).toBe(200);
  return confirmed.json();
}

async function caseVersion(caseId: number) {
  return (await t.prisma.case.findUniqueOrThrow({ where: { id: caseId } })).version;
}

beforeAll(async () => {
  process.env.STORAGE_DIR = mkdtempSync(join(tmpdir(), 'printlink-storage-'));
  t = await createTestApp();
  sales = await t.login('sales@example.com');
  production = await t.login('production@example.com');
  shipping = await t.login('shipping@example.com');
  accounting = await t.login('accounting@example.com');
  salesUserId = (await t.prisma.user.findUniqueOrThrow({ where: { email: 'sales@example.com' } })).id;
}, 60_000);
afterAll(() => t.close());

describe('残数の再製造（F08-04）', () => {
  it('不足を分納で合意し一部を出荷確定すると、未製造分の REMAINDER 作業指示ができる', async () => {
    const o = await makeOrder(3000);
    await preflightOk(o.orderId);
    const w = await issueNormal(o.orderId);
    const r = await t.call(production, {
      method: 'POST',
      url: `/api/v1/work-orders/${w.id}/results`,
      payload: { goodQuantity: 2800, defectQuantity: 200 },
    });
    expect(r.statusCode, r.body).toBe(201);
    const current = (await t.call(production, { method: 'GET', url: `/api/v1/work-orders/${w.id}` })).json();
    const d = await t.call(production, {
      method: 'POST',
      url: `/api/v1/work-orders/${w.id}/shortage-decision`,
      payload: { version: current.version, action: 'SPLIT' },
    });
    expect(d.statusCode, d.body).toBe(200);
    const agreed = await t.call(sales, {
      method: 'POST',
      url: `/api/v1/orders/${o.orderId}/split-agreements`,
      payload: { firstQuantity: 2800, remainingDueDate: '2026-12-25' },
    });
    expect(agreed.statusCode, agreed.body).toBe(201);
    // 合意の時点では作らない（02 §1.2：出荷確定で残数あり → 残数分の作業指示）
    expect(await t.prisma.workOrder.count({ where: { orderId: o.orderId, kind: 'REMAINDER' } })).toBe(0);

    await shipAndConfirm(o.orderId, o.addressId, 2800);
    expect((await t.prisma.case.findUniqueOrThrow({ where: { id: o.caseId } })).status).toBe('PARTIALLY_SHIPPED');
    const rem = await t.prisma.workOrder.findMany({ where: { orderId: o.orderId, kind: 'REMAINDER' } });
    expect(rem).toHaveLength(1);
    expect(rem[0]).toMatchObject({ status: 'ISSUED', instructedQuantity: 200, handoverDate: '2026-12-25' });
    const n = await t.prisma.notification.findMany({ where: { caseId: o.caseId, eventType: 'WORK_ORDER_ISSUED' } });
    expect(n.some((x) => x.title.includes('残数分'))).toBe(true);
  });

  it('良品が足りていて出荷を分けただけなら作らない。製造中の指示で足りる場合も作らない', async () => {
    const o = await makeOrder(1000);
    await preflightOk(o.orderId);
    const w = await issueNormal(o.orderId, 1000);
    await t.call(production, { method: 'POST', url: `/api/v1/work-orders/${w.id}/results`, payload: { goodQuantity: 1000, defectQuantity: 0 } });
    await shipAndConfirm(o.orderId, o.addressId, 400);
    expect(await t.prisma.workOrder.count({ where: { orderId: o.orderId, kind: 'REMAINDER' } })).toBe(0);

    const o2 = await makeOrder(1000);
    await preflightOk(o2.orderId);
    const w2 = await issueNormal(o2.orderId, 1000);
    await t.call(production, { method: 'POST', url: `/api/v1/work-orders/${w2.id}/results`, payload: { goodQuantity: 300, defectQuantity: 0 } });
    await shipAndConfirm(o2.orderId, o2.addressId, 300);
    // w2 は IN_PROGRESS（残り 700 部は製造中）なので残数分は作らない
    expect(await t.prisma.workOrder.count({ where: { orderId: o2.orderId, kind: 'REMAINDER' } })).toBe(0);
  });
});

describe('案件の取消・失注の後片付け', () => {
  it('取消（T06）で作業指示を取消・予約を解放する', async () => {
    const o = await makeOrder(1000);
    await preflightOk(o.orderId);
    const w = await issueNormal(o.orderId, 1000);
    const equipment = await t.prisma.equipment.findFirstOrThrow({ where: { allowsOverlap: false } });
    const start = new Date(Date.UTC(2027, 2, seq, 0, 0, 0));
    const r = await t.prisma.scheduleReservation.create({
      data: {
        caseId: o.caseId,
        equipmentId: equipment.id,
        processType: equipment.processType,
        plannedStart: start,
        plannedEnd: new Date(start.getTime() + 3600_000),
        status: 'CONFIRMED',
        workOrderId: w.id,
      },
    });
    const res = await t.call(sales, {
      method: 'POST',
      url: `/api/v1/cases/${o.caseId}/cancel`,
      payload: { version: await caseVersion(o.caseId), reason: '顧客都合' },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().status).toBe('CANCELLED');
    expect((await t.prisma.workOrder.findUniqueOrThrow({ where: { id: w.id } })).status).toBe('CANCELLED');
    expect((await t.prisma.scheduleReservation.findUniqueOrThrow({ where: { id: r.id } })).status).toBe('RELEASED');
  });

  it('確定済みの出荷があれば取消は 422', async () => {
    const o = await makeOrder(1000, { status: 'IN_PRODUCTION' });
    await t.prisma.shipment.create({
      data: {
        shipmentNo: `FS-${o.orderId}`,
        orderId: o.orderId,
        splitNo: 1,
        status: 'SHIPPED',
        shipmentDate: '2026-12-10',
        quantity: 500,
        deliveryAddressId: o.addressId,
        confirmedAt: new Date(),
      },
    });
    const res = await t.call(sales, {
      method: 'POST',
      url: `/api/v1/cases/${o.caseId}/cancel`,
      payload: { version: await caseVersion(o.caseId), reason: '顧客都合' },
    });
    expect(res.statusCode, res.body).toBe(422);
    expect((await t.prisma.case.findUniqueOrThrow({ where: { id: o.caseId } })).status).toBe('IN_PRODUCTION');
  });

  it('失注（T03）で送付済みの見積を LOST にする', async () => {
    const { c, customer } = await makeCase('QUOTING');
    const q = await t.prisma.quote.create({
      data: {
        caseId: c.id,
        quoteNo: `FL-${seq}`,
        status: 'SENT',
        issueDate: '2026-12-02',
        validUntil: '2026-12-31',
        answeredDueDate: '2026-12-20',
        customerName: customer.name,
        subtotal: 1000,
        taxableAmount: 1000,
        taxRate: 10,
        taxAmount: 100,
        totalAmount: 1100,
        issuedBy: salesUserId,
      },
    });
    const res = await t.call(sales, {
      method: 'POST',
      url: `/api/v1/cases/${c.id}/lose`,
      payload: { version: c.version, reason: '価格' },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect((await t.prisma.quote.findUniqueOrThrow({ where: { id: q.id } })).status).toBe('LOST');
  });
});

describe('案件の複製で見積明細も写す', () => {
  it('最新見積の明細を新しい案件の下書き見積に写す（部数は新しい部数に）', async () => {
    const { c, customer } = await makeCase('QUOTING', 1000);
    const item = await t.prisma.item.findFirstOrThrow({ where: { itemCode: 'PRT-001' } });
    await t.prisma.quote.create({
      data: {
        caseId: c.id,
        quoteNo: `FC-${seq}`,
        status: 'SENT',
        issueDate: '2026-12-02',
        validUntil: '2026-12-31',
        answeredDueDate: '2026-12-20',
        customerName: customer.name,
        subtotal: 8000,
        taxableAmount: 8000,
        taxRate: 10,
        taxAmount: 800,
        totalAmount: 8800,
        issuedBy: salesUserId,
        lines: {
          create: [
            { lineNo: 1, itemId: item.id, itemName: item.name, quantity: 1000, unit: item.unit, unitPrice: 5, amount: 5000 },
            { lineNo: 2, itemId: null, itemName: 'デザイン費', quantity: 1, unit: '式', unitPrice: 3000, amount: 3000 },
          ],
        },
      },
    });
    const res = await t.call(sales, {
      method: 'POST',
      url: `/api/v1/cases/${c.id}/copy`,
      payload: { receivedDate: '2026-12-09', source: 'PHONE', quantity: 2000, requestedDueDate: '2027-01-20' },
    });
    expect(res.statusCode, res.body).toBe(201);
    const copied = res.json();
    expect(copied.status).toBe('QUOTING');
    const quotes = await t.prisma.quote.findMany({ where: { caseId: copied.id }, include: { lines: { orderBy: { lineNo: 'asc' } } } });
    expect(quotes).toHaveLength(1);
    expect(quotes[0]!.status).toBe('DRAFT');
    expect(quotes[0]!.lines.map((l) => [l.itemName, l.quantity])).toEqual([
      [item.name, 2000],
      ['デザイン費', 1],
    ]);

    const noLines = await t.call(sales, {
      method: 'POST',
      url: `/api/v1/cases/${c.id}/copy`,
      payload: { receivedDate: '2026-12-09', source: 'PHONE', requestedDueDate: '2027-01-20', copyLatestQuoteLines: false },
    });
    expect(noLines.statusCode, noLines.body).toBe(201);
    expect(noLines.json().status).toBe('RECEIVED');
  });
});

describe('allowedActions', () => {
  it('状態遷移表とロールから出す', async () => {
    const o = await makeOrder(1000, { status: 'IN_PRODUCTION' });
    const get = async (cookie: string) =>
      (await t.call(cookie, { method: 'GET', url: `/api/v1/cases/${o.caseId}` })).json().allowedActions as string[];
    const s = await get(sales);
    expect(s).toEqual(expect.arrayContaining(['EDIT', 'CANCEL', 'COPY']));
    expect(s).not.toContain('LOSE');
    expect(s).not.toContain('REGISTER_SHIPMENT');
    expect(await get(production)).toEqual(expect.arrayContaining(['PREFLIGHT', 'ISSUE_WORK_ORDER']));
    expect(await get(production)).not.toContain('CANCEL');
    expect(await get(shipping)).toEqual(['REGISTER_SHIPMENT']);
    expect(await get(accounting)).toEqual([]);

    const { c } = await makeCase('RECEIVED');
    const r = (await t.call(sales, { method: 'GET', url: `/api/v1/cases/${c.id}` })).json().allowedActions;
    expect(r).toEqual(expect.arrayContaining(['EDIT', 'REQUEST_DUE_DATE', 'CREATE_QUOTE', 'LOSE', 'COPY']));
    expect(r).not.toContain('CANCEL');
  });
});

describe('月次集計の納期遵守率・締め前の警告', () => {
  const ship = (orderId: number, addressId: number, no: string, date: string, quantity: number) =>
    t.prisma.shipment.create({
      data: {
        shipmentNo: no,
        orderId,
        splitNo: 1,
        status: 'SHIPPED',
        shipmentDate: date,
        quantity,
        deliveryAddressId: addressId,
        confirmedAt: new Date(),
      },
    });

  it('月内に全数出荷した受注のうち、最後の出荷日 ≤ 確定納期 の割合', async () => {
    const a = await makeOrder(100, { status: 'SHIPPED', dueDate: '2025-06-20' });
    await ship(a.orderId, a.addressId, `OT-A-${a.orderId}`, '2025-06-18', 100); // 遵守
    const b = await makeOrder(100, { status: 'SHIPPED', dueDate: '2025-06-10' });
    await ship(b.orderId, b.addressId, `OT-B1-${b.orderId}`, '2025-06-05', 50);
    await ship(b.orderId, b.addressId, `OT-B2-${b.orderId}`, '2025-06-15', 50); // 遅れ
    const c = await makeOrder(100, { status: 'PARTIALLY_SHIPPED', dueDate: '2025-06-30' });
    await ship(c.orderId, c.addressId, `OT-C-${c.orderId}`, '2025-06-12', 40); // 残数あり → 対象外

    const res = await t.call(accounting, { method: 'GET', url: '/api/v1/reports/monthly-summary?fromPeriod=2025-06&toPeriod=2025-07' });
    expect(res.statusCode, res.body).toBe(200);
    const [jun, jul] = res.json().items;
    expect(jun).toMatchObject({ period: '2025-06', onTimeDeliveryRate: 50 });
    expect(jul).toMatchObject({ period: '2025-07', onTimeDeliveryRate: null });
  });

  it('未請求の売上・未消込の入金・見込みのままの原価を返す', async () => {
    const empty = await t.call(accounting, { method: 'GET', url: '/api/v1/accounting-periods/2024-01/warnings' });
    expect(empty.statusCode, empty.body).toBe(200);
    expect(empty.json()).toEqual({ period: '2024-01', hasWarnings: false, items: [] });

    const o = await makeOrder(100, { status: 'SHIPPED' });
    const s = await ship(o.orderId, o.addressId, `WN-${o.orderId}`, '2024-02-10', 100);
    await t.prisma.sale.create({
      data: {
        shipmentId: s.id,
        orderId: o.orderId,
        caseId: o.caseId,
        customerId: o.customerId,
        salesDate: '2024-02-10',
        description: 'テスト',
        quantity: 100,
        amount: 10000,
        taxRate: 10,
        taxAmount: 1000,
      },
    });
    await t.prisma.payment.create({
      data: { paymentNo: `WP-${o.orderId}`, customerId: o.customerId, receivedDate: '2024-02-20', amount: 5000, method: 'BANK', allocatedAmount: 2000 },
    });
    await t.prisma.costEntry.create({
      data: { caseId: o.caseId, orderId: o.orderId, costDate: '2024-02-15', costType: 'PAPER', kind: 'ESTIMATE', description: '用紙', amount: 3000, taxRate: 10 },
    });

    const res = await t.call(accounting, { method: 'GET', url: '/api/v1/accounting-periods/2024-02/warnings' });
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json();
    expect(body.hasWarnings).toBe(true);
    expect(body.items.map((i: { code: string; count: number; amount: number }) => [i.code, i.count, i.amount])).toEqual([
      ['UNBILLED_SALES', 1, 11000],
      ['UNALLOCATED_PAYMENTS', 1, 3000],
      ['ESTIMATED_COSTS', 1, 3000],
    ]);

    const forbidden = await t.call(sales, { method: 'GET', url: '/api/v1/accounting-periods/2024-02/warnings' });
    expect(forbidden.statusCode).toBe(403);
  });
});
