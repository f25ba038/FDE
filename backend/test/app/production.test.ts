import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestContext } from '../helpers/testApp.js';

let t: TestContext;
let sales: string;
let production: string;
let salesUserId: number;
let seq = 0;

/** 受注までは別担当のため、案件・見積・受注・予約は prisma で直接作る */
async function makeOrder(quantity = 3000) {
  seq += 1;
  const customer = await t.prisma.customer.findFirstOrThrow();
  const address = await t.prisma.deliveryAddress.findFirstOrThrow({ where: { customerId: customer.id } });
  const pt = await t.prisma.productType.findFirstOrThrow();
  const equipment = await t.prisma.equipment.findFirstOrThrow({ where: { allowsOverlap: false } });
  const c = await t.prisma.case.create({
    data: {
      caseNo: `PT-${seq}`,
      status: 'ORDERED',
      customerId: customer.id,
      receivedDate: '2026-12-01',
      source: 'EMAIL',
      title: `製造テスト${seq}`,
      productTypeId: pt.id,
      quantity,
      requestedDueDate: '2026-12-20',
      salesUserId,
    },
  });
  const q = await t.prisma.quote.create({
    data: {
      caseId: c.id,
      quoteNo: `PQ-${seq}`,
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
      orderNo: `PO-${seq}`,
      caseId: c.id,
      quoteId: q.id,
      orderDate: '2026-12-03',
      orderChannel: 'EMAIL',
      quantity,
      confirmedDueDate: '2026-12-20',
      dataFileName: 'data.pdf',
      deliveryAddressId: address.id,
      taxableAmount: 100000,
      taxRate: 10,
      taxAmount: 10000,
      totalAmount: 110000,
    },
  });
  const start = new Date(Date.UTC(2027, 0, seq, 0, 0, 0));
  const r = await t.prisma.scheduleReservation.create({
    data: {
      caseId: c.id,
      equipmentId: equipment.id,
      processType: equipment.processType,
      plannedStart: start,
      plannedEnd: new Date(start.getTime() + 3 * 3600_000),
      status: 'CONFIRMED',
    },
  });
  return { caseId: c.id, orderId: order.id, reservationId: r.id, equipment, addressId: address.id };
}

async function checklistResults(ngId?: number) {
  const items = await t.prisma.checklistItem.findMany({ where: { isActive: true } });
  return items.map((i) => ({ checklistItemId: i.id, result: i.id === ngId ? 'NG' : 'OK' }));
}

async function preflightOk(orderId: number) {
  const res = await t.call(production, {
    method: 'POST',
    url: `/api/v1/orders/${orderId}/preflight-checks`,
    payload: { dataFileName: 'data.pdf', results: await checklistResults() },
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json();
}

async function issue(orderId: number, extra: Record<string, unknown> = {}) {
  return t.call(production, {
    method: 'POST',
    url: `/api/v1/orders/${orderId}/work-orders`,
    payload: { kind: 'NORMAL', issueDate: '2026-12-04', instructedQuantity: 3000, ...extra },
  });
}

beforeAll(async () => {
  t = await createTestApp();
  sales = await t.login('sales@example.com');
  production = await t.login('production@example.com');
  salesUserId = (await t.prisma.user.findUniqueOrThrow({ where: { email: 'sales@example.com' } })).id;
}, 60_000);
afterAll(() => t.close());

describe('チェックリスト（マスタ）', () => {
  it('一覧・追加・変更ができる。営業は追加できない', async () => {
    const list = await t.call(sales, { method: 'GET', url: '/api/v1/checklist-items' });
    expect(list.statusCode).toBe(200);
    expect(list.json().items.length).toBeGreaterThan(0);

    const forbidden = await t.call(sales, { method: 'POST', url: '/api/v1/checklist-items', payload: { name: 'x', sortOrder: 1 } });
    expect(forbidden.statusCode).toBe(403);

    const created = await t.call(production, {
      method: 'POST',
      url: '/api/v1/checklist-items',
      payload: { name: '一時項目', sortOrder: 99 },
    });
    expect(created.statusCode, created.body).toBe(201);
    const id = created.json().id;
    const patched = await t.call(production, {
      method: 'PATCH',
      url: `/api/v1/checklist-items/${id}`,
      payload: { name: '一時項目（無効）', sortOrder: 99, isActive: false },
    });
    expect(patched.statusCode, patched.body).toBe(200);
    expect(patched.json()).toMatchObject({ name: '一時項目（無効）', isActive: false });
  });
});

describe('入稿データ確認と作業指示', () => {
  it('NG なら担当営業に通知し、作業指示は発行できない', async () => {
    const o = await makeOrder();
    const items = await t.prisma.checklistItem.findMany({ where: { isActive: true } });
    const noNote = await t.call(production, {
      method: 'POST',
      url: `/api/v1/orders/${o.orderId}/preflight-checks`,
      payload: { dataFileName: 'data.pdf', results: await checklistResults(items[0]!.id) },
    });
    expect(noNote.statusCode).toBe(400);

    const ng = await t.call(production, {
      method: 'POST',
      url: `/api/v1/orders/${o.orderId}/preflight-checks`,
      payload: { dataFileName: 'data.pdf', results: await checklistResults(items[0]!.id), note: '塗り足し不足' },
    });
    expect(ng.statusCode, ng.body).toBe(201);
    expect(ng.json()).toMatchObject({ result: 'NG', attemptNo: 1, checkedByName: '制作 次郎' });
    const n = await t.prisma.notification.findMany({ where: { caseId: o.caseId, eventType: 'PREFLIGHT_NG' } });
    expect(n.map((x) => x.userId)).toEqual([salesUserId]);

    const blocked = await issue(o.orderId);
    expect(blocked.statusCode).toBe(422);

    const list = await t.call(sales, { method: 'GET', url: `/api/v1/orders/${o.orderId}/preflight-checks` });
    expect(list.json().items).toHaveLength(1);
  });

  it('未記入の項目があれば 400', async () => {
    const o = await makeOrder();
    const results = (await checklistResults()).slice(1);
    const res = await t.call(production, {
      method: 'POST',
      url: `/api/v1/orders/${o.orderId}/preflight-checks`,
      payload: { dataFileName: 'data.pdf', results },
    });
    expect(res.statusCode).toBe(400);
  });

  it('OK なら発行でき、案件が製造中になり予約が結ばれる。PDF も出せる', async () => {
    const o = await makeOrder();
    await preflightOk(o.orderId);
    expect((await issue(o.orderId, {}).then((r) => r)).statusCode).toBe(201);
    const c = await t.prisma.case.findUniqueOrThrow({ where: { id: o.caseId } });
    expect(c.status).toBe('IN_PRODUCTION');

    // 2件目の発行で予約を結ぶ（製造中でも NORMAL を追加できる）
    const res = await issue(o.orderId, { reservationIds: [o.reservationId], instructedQuantity: 100 });
    expect(res.statusCode, res.body).toBe(201);
    const w = res.json();
    expect(w.workOrderNo).toMatch(/^W\d{4}-\d{4}$/);
    expect(w.reservations.map((r: { id: number }) => r.id)).toEqual([o.reservationId]);
    expect(w).toMatchObject({ status: 'ISSUED', caseId: o.caseId, goodQuantityTotal: 0 });

    const forbidden = await t.call(sales, {
      method: 'POST',
      url: `/api/v1/orders/${o.orderId}/work-orders`,
      payload: { kind: 'NORMAL', issueDate: '2026-12-04', instructedQuantity: 1 },
    });
    expect(forbidden.statusCode).toBe(403);

    const pdf = await t.call(sales, { method: 'GET', url: `/api/v1/work-orders/${w.id}/pdf` });
    expect(pdf.statusCode, pdf.body.slice(0, 200)).toBe(200);
    expect(pdf.headers['content-type']).toContain('application/pdf');
    expect(pdf.rawPayload.subarray(0, 4).toString()).toBe('%PDF');
    expect(await t.prisma.document.count({ where: { docType: 'WORK_ORDER' } })).toBeGreaterThan(0);

    const list = await t.call(sales, { method: 'GET', url: `/api/v1/work-orders?orderId=${o.orderId}` });
    expect(list.json().total).toBe(2);

    const stale = await t.call(production, {
      method: 'PATCH',
      url: `/api/v1/work-orders/${w.id}`,
      payload: { version: w.version + 5, note: 'x' },
    });
    expect(stale.statusCode).toBe(409);
    const ok = await t.call(production, {
      method: 'PATCH',
      url: `/api/v1/work-orders/${w.id}`,
      payload: { version: w.version, handoverDate: '2026-12-12' },
    });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json()).toMatchObject({ handoverDate: '2026-12-12', version: w.version + 1 });
  });
});

describe('製造実績・不足・分納・進捗', () => {
  it('不足を分納で対応 → 営業に通知 → 分納を合意 → 進捗に反映', async () => {
    const o = await makeOrder();
    await preflightOk(o.orderId);
    const w = (await issue(o.orderId, { reservationIds: [o.reservationId] })).json();

    const res = await t.call(production, {
      method: 'POST',
      url: `/api/v1/work-orders/${w.id}/results`,
      payload: { reservationId: o.reservationId, goodQuantity: 2850, defectQuantity: 150, finishReservation: true },
    });
    expect(res.statusCode, res.body).toBe(201);
    const body = res.json();
    expect(body.shortage).toBe(150);
    expect(body.progress).toMatchObject({
      orderedQuantity: 3000,
      goodQuantityTotal: 2850,
      defectQuantityTotal: 150,
      shippedQuantityTotal: 0,
      remainingQuantity: 3000,
      shippableQuantity: 2850,
    });
    const r = await t.prisma.scheduleReservation.findUniqueOrThrow({ where: { id: o.reservationId } });
    expect(r.status).toBe('DONE');

    const results = await t.call(sales, { method: 'GET', url: `/api/v1/work-orders/${w.id}/results` });
    expect(results.json().items[0]).toMatchObject({ goodQuantity: 2850, recordedByName: '制作 次郎' });

    const current = (await t.call(production, { method: 'GET', url: `/api/v1/work-orders/${w.id}` })).json();
    expect(current.status).toBe('IN_PROGRESS');
    const decided = await t.call(production, {
      method: 'POST',
      url: `/api/v1/work-orders/${w.id}/shortage-decision`,
      payload: { version: current.version, action: 'SPLIT', note: '納期に間に合わない' },
    });
    expect(decided.statusCode, decided.body).toBe(200);
    expect(decided.json().shortageAction).toBe('SPLIT');
    const n = await t.prisma.notification.findMany({ where: { caseId: o.caseId, eventType: 'SHORTAGE_SPLIT_REQUESTED' } });
    expect(n.map((x) => x.userId)).toEqual([salesUserId]);

    const again = await t.call(production, {
      method: 'POST',
      url: `/api/v1/work-orders/${w.id}/shortage-decision`,
      payload: { version: decided.json().version, action: 'SPLIT' },
    });
    expect(again.statusCode).toBe(422);

    const tooMany = await t.call(sales, {
      method: 'POST',
      url: `/api/v1/orders/${o.orderId}/split-agreements`,
      payload: { firstQuantity: 3000, remainingDueDate: '2026-12-25' },
    });
    expect(tooMany.statusCode).toBe(422);
    const agreed = await t.call(sales, {
      method: 'POST',
      url: `/api/v1/orders/${o.orderId}/split-agreements`,
      payload: { firstQuantity: 2850, remainingDueDate: '2026-12-25' },
    });
    expect(agreed.statusCode, agreed.body).toBe(201);
    expect(agreed.json()).toMatchObject({ firstQuantity: 2850, remainingDueDate: '2026-12-25', agreedByName: '営業 太郎' });

    // 出荷は出荷担当の領域。ここでは shipments を直接作り、進捗が読むことだけ確かめる
    await t.prisma.shipment.create({
      data: {
        shipmentNo: `PS-${o.orderId}`,
        orderId: o.orderId,
        splitNo: 1,
        status: 'SHIPPED',
        shipmentDate: '2026-12-15',
        quantity: 2000,
        deliveryAddressId: o.addressId,
        confirmedAt: new Date(),
      },
    });
    const progress = await t.call(sales, { method: 'GET', url: `/api/v1/orders/${o.orderId}/progress` });
    expect(progress.statusCode, progress.body).toBe(200);
    expect(progress.json()).toEqual({
      orderId: o.orderId,
      orderedQuantity: 3000,
      goodQuantityTotal: 2850,
      defectQuantityTotal: 150,
      shippedQuantityTotal: 2000,
      remainingQuantity: 1000,
      shippableQuantity: 850,
      nextScheduledDate: '2026-12-25',
    });
  });

  it('不足を刷り直しで対応すると REPRINT の作業指示と予約ができる', async () => {
    const o = await makeOrder();
    await preflightOk(o.orderId);
    const w = (await issue(o.orderId)).json();
    const res = await t.call(production, {
      method: 'POST',
      url: `/api/v1/work-orders/${w.id}/results`,
      payload: { goodQuantity: 2900, defectQuantity: 100 },
    });
    expect(res.json().shortage).toBe(100);
    const current = (await t.call(production, { method: 'GET', url: `/api/v1/work-orders/${w.id}` })).json();
    const noQty = await t.call(production, {
      method: 'POST',
      url: `/api/v1/work-orders/${w.id}/shortage-decision`,
      payload: { version: current.version, action: 'REPRINT' },
    });
    expect(noQty.statusCode).toBe(400);

    const start = new Date(Date.UTC(2027, 5, 1, 0, 0, 0));
    const decided = await t.call(production, {
      method: 'POST',
      url: `/api/v1/work-orders/${w.id}/shortage-decision`,
      payload: {
        version: current.version,
        action: 'REPRINT',
        reprintQuantity: 100,
        reservation: {
          equipmentId: o.equipment.id,
          processType: o.equipment.processType,
          plannedStart: start.toISOString(),
          plannedEnd: new Date(start.getTime() + 3600_000).toISOString(),
        },
      },
    });
    expect(decided.statusCode, decided.body).toBe(200);
    expect(decided.json()).toMatchObject({ shortageAction: 'REPRINT', status: 'COMPLETED' });
    const reprint = await t.prisma.workOrder.findFirstOrThrow({
      where: { orderId: o.orderId, kind: 'REPRINT' },
      include: { reservations: true },
    });
    expect(reprint.instructedQuantity).toBe(100);
    expect(reprint.reservations).toHaveLength(1);
    expect(reprint.reservations[0]).toMatchObject({ purpose: 'REPRINT', status: 'CONFIRMED' });

    // 刷り直し分の実績で指示部数に達すると COMPLETED、出荷担当に通知
    const done = await t.call(production, {
      method: 'POST',
      url: `/api/v1/work-orders/${reprint.id}/results`,
      payload: { goodQuantity: 100, defectQuantity: 0 },
    });
    expect(done.statusCode, done.body).toBe(201);
    expect(done.json().shortage).toBe(0);
    expect(done.json().progress.goodQuantityTotal).toBe(3000);
    expect((await t.prisma.workOrder.findUniqueOrThrow({ where: { id: reprint.id } })).status).toBe('COMPLETED');
    expect(await t.prisma.notification.count({ where: { caseId: o.caseId, eventType: 'READY_TO_SHIP' } })).toBeGreaterThan(0);
  });

  it('存在しない受注の進捗は 404', async () => {
    const res = await t.call(sales, { method: 'GET', url: '/api/v1/orders/999999/progress' });
    expect(res.statusCode).toBe(404);
  });
});
