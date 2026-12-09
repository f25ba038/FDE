import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cancelSaleForShipment, recordSaleForShipment } from '../../src/services/salesService.js';
import { createTestApp, type TestContext } from '../helpers/testApp.js';

let t: TestContext;
let accounting: string;
let sales: string;
let seq = 0;

/** 顧客を新しく作る（テストごとに売掛金を分けるため） */
async function newCustomer(extra: Record<string, unknown> = {}) {
  seq += 1;
  const c = await t.prisma.customer.create({ data: { customerCode: `BT${seq}`, name: `請求テスト${seq}株式会社`, ...extra } });
  const addr = await t.prisma.deliveryAddress.create({ data: { customerId: c.id, name: '本社' } });
  return { customerId: c.id, addressId: addr.id };
}

/** 出荷 API は別担当のため、案件・見積・受注・出荷は prisma で直接作る。出荷確定と同じく売上を計上する。 */
async function shippedOrder(opts: {
  customerId: number;
  addressId: number;
  quantity: number;
  taxableAmount: number;
  taxRate: number;
  splits: { quantity: number; date: string }[];
}) {
  seq += 1;
  const pt = await t.prisma.productType.findFirstOrThrow();
  const admin = await t.prisma.user.findFirstOrThrow({ where: { role: 'ADMIN' } });
  const c = await t.prisma.case.create({
    data: {
      caseNo: `BT-C-${seq}`,
      status: 'IN_PRODUCTION',
      customerId: opts.customerId,
      receivedDate: '2026-12-01',
      source: 'EMAIL',
      title: `請求テスト${seq}`,
      productTypeId: pt.id,
      quantity: opts.quantity,
      requestedDueDate: '2026-12-20',
    },
  });
  const taxAmount = Math.floor((opts.taxableAmount * opts.taxRate) / 100);
  const q = await t.prisma.quote.create({
    data: {
      caseId: c.id,
      quoteNo: `BT-Q-${seq}`,
      status: 'ORDERED',
      issueDate: '2026-12-01',
      validUntil: '2026-12-31',
      answeredDueDate: '2026-12-20',
      customerName: 'x',
      subtotal: opts.taxableAmount,
      taxableAmount: opts.taxableAmount,
      taxRate: opts.taxRate,
      taxAmount,
      totalAmount: opts.taxableAmount + taxAmount,
      issuedBy: admin.id,
    },
  });
  const o = await t.prisma.order.create({
    data: {
      orderNo: `BT-O-${seq}`,
      caseId: c.id,
      quoteId: q.id,
      orderDate: '2026-12-02',
      orderChannel: 'EMAIL',
      quantity: opts.quantity,
      confirmedDueDate: '2026-12-20',
      deliveryAddressId: opts.addressId,
      taxableAmount: opts.taxableAmount,
      taxRate: opts.taxRate,
      taxAmount,
      totalAmount: opts.taxableAmount + taxAmount,
    },
  });
  const shipmentIds: number[] = [];
  const saleIds: number[] = [];
  for (const [i, s] of opts.splits.entries()) {
    const sh = await t.prisma.shipment.create({
      data: {
        shipmentNo: `BT-S-${seq}-${i + 1}`,
        orderId: o.id,
        splitNo: i + 1,
        status: 'SHIPPED',
        shipmentDate: s.date,
        quantity: s.quantity,
        deliveryAddressId: opts.addressId,
        confirmedAt: new Date(),
      },
    });
    const sale = await t.prisma.$transaction((tx) => recordSaleForShipment(tx, sh.id));
    shipmentIds.push(sh.id);
    saleIds.push(sale!.id);
  }
  const total = opts.splits.reduce((a, s) => a + s.quantity, 0);
  await t.prisma.case.update({ where: { id: c.id }, data: { status: total >= opts.quantity ? 'SHIPPED' : 'PARTIALLY_SHIPPED' } });
  return { caseId: c.id, orderId: o.id, shipmentIds, saleIds };
}

/** 全仕訳が貸借一致していること */
async function expectAllJournalsBalanced() {
  const entries = await t.prisma.journalEntry.findMany({ include: { lines: true } });
  for (const e of entries) {
    const debit = e.lines.filter((l) => l.side === 'DEBIT').reduce((s, l) => s + l.amount, 0);
    const credit = e.lines.filter((l) => l.side === 'CREDIT').reduce((s, l) => s + l.amount, 0);
    expect(debit, e.journalNo).toBe(credit);
  }
}

/** 顧客の売掛金（1130）の仕訳上の残高 */
async function arBalance(customerId: number) {
  const ar = await t.prisma.account.findUniqueOrThrow({ where: { code: '1130' } });
  const lines = await t.prisma.journalLine.findMany({ where: { accountId: ar.id, customerId } });
  return lines.reduce((s, l) => s + (l.side === 'DEBIT' ? l.amount : -l.amount), 0);
}

beforeAll(async () => {
  t = await createTestApp();
  accounting = await t.login('accounting@example.com');
  sales = await t.login('sales@example.com');
}, 60_000);

afterAll(() => t.close());

describe('出荷→売上→請求→入金→消込', () => {
  it('分納の按分、J1/J3/J4、請求 PDF、消込で売掛金が 0 になり案件が完了する', async () => {
    const { customerId, addressId } = await newCustomer();
    const o = await shippedOrder({
      customerId,
      addressId,
      quantity: 3000,
      taxableAmount: 100000,
      taxRate: 10,
      splits: [
        { quantity: 1000, date: '2026-12-05' },
        { quantity: 2000, date: '2026-12-10' },
      ],
    });
    const saleRows = await t.prisma.sale.findMany({ where: { id: { in: o.saleIds } }, orderBy: { id: 'asc' } });
    expect(saleRows.map((s) => s.amount)).toEqual([33333, 66667]); // 最後の出荷で端数を吸収
    expect(saleRows.map((s) => s.taxAmount)).toEqual([3333, 6666]);
    expect(saleRows.every((s) => s.journalEntryId)).toBe(true);
    // 二重計上しない
    const again = await t.prisma.$transaction((tx) => recordSaleForShipment(tx, o.shipmentIds[0]!));
    expect(again!.id).toBe(o.saleIds[0]);

    const list = await t.call(sales, { method: 'GET', url: `/api/v1/sales?customerId=${customerId}&invoiced=false` });
    expect(list.statusCode, list.body).toBe(200);
    expect(list.json().total).toBe(2);

    const cand = await t.call(accounting, { method: 'GET', url: '/api/v1/billing/candidates?asOf=2027-01-05' });
    const mine = cand.json().items.find((x: { customerId: number }) => x.customerId === customerId);
    expect(mine).toMatchObject({ closingDate: '2026-12-31', uninvoicedSalesCount: 2, uninvoicedAmount: 100000, isClosingPassed: true });

    // 締め日まとめの下書き
    const created = await t.call(accounting, {
      method: 'POST',
      url: '/api/v1/invoices',
      payload: { billingType: 'MONTHLY', customerId, closingDate: '2026-12-31', issueDate: '2026-12-31' },
    });
    expect(created.statusCode, created.body).toBe(201);
    const draft = created.json();
    expect(draft).toMatchObject({
      status: 'DRAFT',
      invoiceNo: null,
      periodFrom: '2026-12-01',
      periodTo: '2026-12-31',
      dueDate: '2027-01-31',
      subtotal: 100000,
      taxAmount: 10000, // 税率ごとに1回切り捨て（売上ごとの合計 9999 と 1 円差）
      totalAmount: 110000,
      registrationNo: 'T1234567890123',
    });
    expect(draft.lines).toHaveLength(2);

    // 同じ売上で二重に下書きを作れない
    const dup = await t.call(accounting, {
      method: 'POST',
      url: '/api/v1/invoices',
      payload: { billingType: 'PER_SHIPMENT', customerId, saleIds: [o.saleIds[0]], issueDate: '2026-12-31' },
    });
    expect(dup.statusCode).toBe(422);

    // 発行（T09）
    const stale = await t.call(accounting, { method: 'POST', url: `/api/v1/invoices/${draft.id}/issue`, payload: { version: 99 } });
    expect(stale.statusCode).toBe(409);
    const issued = await t.call(accounting, { method: 'POST', url: `/api/v1/invoices/${draft.id}/issue`, payload: { version: draft.version } });
    expect(issued.statusCode, issued.body).toBe(200);
    const inv = issued.json();
    expect(inv.status).toBe('ISSUED');
    expect(inv.invoiceNo).toMatch(/^I/);
    expect(inv.balance).toBe(110000);
    const invRow = await t.prisma.invoice.findUniqueOrThrow({ where: { id: inv.id }, include: { adjustmentJournalEntry: { include: { lines: true } } } });
    expect(invRow.documentId).not.toBeNull();
    expect(invRow.adjustmentJournalEntry?.sourceType).toBe('INVOICE_ADJUST');
    expect(invRow.adjustmentJournalEntry?.lines.find((l) => l.side === 'DEBIT')?.amount).toBe(1);
    expect((await t.prisma.case.findUniqueOrThrow({ where: { id: o.caseId } })).status).toBe('INVOICED');
    expect(await t.prisma.notification.count({ where: { eventType: 'INVOICE_ISSUED' } })).toBeGreaterThan(0);
    expect(await arBalance(customerId)).toBe(110000);

    const pdf = await t.call(sales, { method: 'GET', url: `/api/v1/invoices/${inv.id}/pdf` });
    expect(pdf.statusCode).toBe(200);
    expect(pdf.headers['content-type']).toContain('application/pdf');
    expect(pdf.rawPayload.subarray(0, 4).toString()).toBe('%PDF');

    // 入金（J4）：振込手数料 440 円は顧客負担分として売掛金を減らす
    const pay = await t.call(accounting, {
      method: 'POST',
      url: '/api/v1/payments',
      payload: { customerId, receivedDate: '2027-01-31', amount: 109560, feeAmount: 440, method: 'BANK_TRANSFER' },
    });
    expect(pay.statusCode, pay.body).toBe(201);
    const p = pay.json();
    expect(p.paymentNo).toMatch(/^P/);
    expect(p.unallocatedAmount).toBe(110000);

    const cands = await t.call(accounting, { method: 'GET', url: `/api/v1/payments/${p.id}/allocation-candidates` });
    expect(cands.json().items[0].id).toBe(inv.id);

    // 上限超過は 422
    const over = await t.call(accounting, {
      method: 'POST',
      url: `/api/v1/payments/${p.id}/allocations`,
      payload: { allocations: [{ invoiceId: inv.id, amount: 110001 }] },
    });
    expect(over.statusCode).toBe(422);

    // 消込（T10）
    const alloc = await t.call(accounting, {
      method: 'POST',
      url: `/api/v1/payments/${p.id}/allocations`,
      payload: { allocations: [{ invoiceId: inv.id, amount: 110000 }] },
    });
    expect(alloc.statusCode, alloc.body).toBe(201);
    expect(alloc.json()).toMatchObject({ allocatedAmount: 110000, unallocatedAmount: 0 });
    const paid = (await t.call(accounting, { method: 'GET', url: `/api/v1/invoices/${inv.id}` })).json();
    expect(paid).toMatchObject({ status: 'PAID', paidAmount: 110000, balance: 0 });
    expect((await t.prisma.case.findUniqueOrThrow({ where: { id: o.caseId } })).status).toBe('COMPLETED');

    // 売掛金が 0
    expect(await arBalance(customerId)).toBe(0);
    const rec = await t.call(accounting, { method: 'GET', url: '/api/v1/receivables?asOf=2027-02-01' });
    expect(rec.statusCode).toBe(200);
    expect(rec.json().items.find((x: { customerId: number }) => x.customerId === customerId)).toBeUndefined();

    // 入金の取消は消込があると 422。消込の取消（T12）で案件は INVOICED に戻る
    const cancelBlocked = await t.call(accounting, {
      method: 'POST',
      url: `/api/v1/payments/${p.id}/cancel`,
      payload: { version: alloc.json().version, reason: 'テスト' },
    });
    expect(cancelBlocked.statusCode).toBe(422);
    const allocationId = alloc.json().allocations[0].id;
    const del = await t.call(accounting, { method: 'DELETE', url: `/api/v1/payments/${p.id}/allocations/${allocationId}` });
    expect(del.statusCode).toBe(204);
    expect((await t.prisma.case.findUniqueOrThrow({ where: { id: o.caseId } })).status).toBe('INVOICED');
    const rec2 = (await t.call(accounting, { method: 'GET', url: '/api/v1/receivables?asOf=2027-02-01' })).json();
    expect(rec2.items.find((x: { customerId: number }) => x.customerId === customerId)).toMatchObject({
      balance: 0, // 未消込の入金が請求残高と相殺
      overdue1to30: 110000,
    });

    // 入金取消（J5）
    const pNow = (await t.call(accounting, { method: 'GET', url: `/api/v1/payments/${p.id}` })).json();
    const cancelled = await t.call(accounting, {
      method: 'POST',
      url: `/api/v1/payments/${p.id}/cancel`,
      payload: { version: pNow.version, reason: '二重登録' },
    });
    expect(cancelled.statusCode, cancelled.body).toBe(200);
    expect(await arBalance(customerId)).toBe(110000);

    await expectAllJournalsBalanced();
  });
});

describe('税率混在の請求', () => {
  it('10% と 8% の売上を1枚にまとめ、税率ごとに集計・切り捨てる', async () => {
    const { customerId, addressId } = await newCustomer({ billingMode: 'PER_SHIPMENT' });
    const a = await shippedOrder({ customerId, addressId, quantity: 100, taxableAmount: 12345, taxRate: 10, splits: [{ quantity: 100, date: '2026-12-08' }] });
    const b = await shippedOrder({ customerId, addressId, quantity: 100, taxableAmount: 9999, taxRate: 8, splits: [{ quantity: 100, date: '2026-12-09' }] });
    const res = await t.call(accounting, {
      method: 'POST',
      url: '/api/v1/invoices',
      payload: { billingType: 'PER_SHIPMENT', customerId, saleIds: [a.saleIds[0], b.saleIds[0]], issueDate: '2026-12-10' },
    });
    expect(res.statusCode, res.body).toBe(201);
    const inv = res.json();
    expect(inv.taxSummaries).toEqual([
      { taxRate: 10, taxableAmount: 12345, taxAmount: 1234 },
      { taxRate: 8, taxableAmount: 9999, taxAmount: 799 },
    ]);
    expect(inv).toMatchObject({ subtotal: 22344, taxAmount: 2033, totalAmount: 24377, dueDate: '2027-01-31' });

    // 明細の除外と発行・取消（T11）
    const upd = await t.call(accounting, {
      method: 'PATCH',
      url: `/api/v1/invoices/${inv.id}`,
      payload: { version: inv.version, excludeSaleIds: [b.saleIds[0]] },
    });
    expect(upd.statusCode, upd.body).toBe(200);
    expect(upd.json()).toMatchObject({ subtotal: 12345, taxAmount: 1234, totalAmount: 13579 });
    expect(upd.json().taxSummaries).toHaveLength(1);
    const issued = await t.call(accounting, { method: 'POST', url: `/api/v1/invoices/${inv.id}/issue`, payload: { version: upd.json().version } });
    expect(issued.statusCode, issued.body).toBe(200);
    expect((await t.prisma.case.findUniqueOrThrow({ where: { id: a.caseId } })).status).toBe('INVOICED');
    const sent = await t.call(accounting, { method: 'POST', url: `/api/v1/invoices/${inv.id}/send`, payload: { version: issued.json().version } });
    expect(sent.statusCode, sent.body).toBe(200);
    expect(sent.json().sentAt).not.toBeNull();
    const cancel = await t.call(accounting, {
      method: 'POST',
      url: `/api/v1/invoices/${inv.id}/cancel`,
      payload: { version: sent.json().version, reason: '宛名誤り' },
    });
    expect(cancel.statusCode, cancel.body).toBe(200);
    expect(cancel.json().status).toBe('CANCELLED');
    expect((await t.prisma.case.findUniqueOrThrow({ where: { id: a.caseId } })).status).toBe('SHIPPED');
    // 売上は未請求に戻る
    const un = (await t.call(accounting, { method: 'GET', url: `/api/v1/sales?customerId=${customerId}&invoiced=false` })).json();
    expect(un.total).toBe(2);

    // 出荷取消（J2）で売上が取り消される
    await t.prisma.$transaction((tx) => cancelSaleForShipment(tx, b.shipmentIds[0]!, '2026-12-11'));
    expect(await arBalance(customerId)).toBe(12345 + 1234);
    await expectAllJournalsBalanced();
  });

  it('下書きの削除、権限', async () => {
    const { customerId, addressId } = await newCustomer();
    const a = await shippedOrder({ customerId, addressId, quantity: 10, taxableAmount: 1000, taxRate: 10, splits: [{ quantity: 10, date: '2026-12-08' }] });
    const forbidden = await t.call(sales, {
      method: 'POST',
      url: '/api/v1/invoices',
      payload: { billingType: 'PER_SHIPMENT', customerId, saleIds: a.saleIds, issueDate: '2026-12-10' },
    });
    expect(forbidden.statusCode).toBe(403);
    const res = await t.call(accounting, {
      method: 'POST',
      url: '/api/v1/invoices',
      payload: { billingType: 'PER_SHIPMENT', customerId, saleIds: a.saleIds, issueDate: '2026-12-10' },
    });
    const del = await t.call(accounting, { method: 'DELETE', url: `/api/v1/invoices/${res.json().id}` });
    expect(del.statusCode).toBe(204);
  });
});

describe('原価と粗利', () => {
  it('ACTUAL は J6、変更は J7、見込みは仕訳なし。案件別・顧客別の粗利', async () => {
    const { customerId, addressId } = await newCustomer();
    const o = await shippedOrder({ customerId, addressId, quantity: 100, taxableAmount: 50000, taxRate: 10, splits: [{ quantity: 100, date: '2026-12-08' }] });
    const est = await t.call(accounting, {
      method: 'POST',
      url: '/api/v1/cost-entries',
      payload: { caseId: o.caseId, costDate: '2026-12-05', costType: 'PAPER', kind: 'ESTIMATE', description: '用紙見込み', amount: 15000, taxRate: 10 },
    });
    expect(est.statusCode, est.body).toBe(201);
    expect(est.json().journalEntryId).toBeNull();

    let profits = (await t.call(sales, { method: 'GET', url: `/api/v1/profits/cases?customerId=${customerId}` })).json();
    expect(profits.items[0]).toMatchObject({ salesAmount: 50000, costAmount: 15000, grossProfit: 35000, grossProfitRate: 70, costBasis: 'ESTIMATE' });

    const act = await t.call(accounting, {
      method: 'POST',
      url: '/api/v1/cost-entries',
      payload: { caseId: o.caseId, costDate: '2026-12-06', costType: 'OUTSOURCE', kind: 'ACTUAL', description: '製本外注', amount: 20000, taxRate: 10 },
    });
    expect(act.statusCode, act.body).toBe(201);
    const je = await t.prisma.journalEntry.findUniqueOrThrow({ where: { id: act.json().journalEntryId }, include: { lines: true } });
    expect(je.sourceType).toBe('COST');
    expect(je.lines.find((l) => l.side === 'CREDIT')?.amount).toBe(22000);

    const upd = await t.call(accounting, {
      method: 'PATCH',
      url: `/api/v1/cost-entries/${act.json().id}`,
      payload: { version: act.json().version, amount: 25000 },
    });
    expect(upd.statusCode, upd.body).toBe(200);
    expect(upd.json().journalEntryId).not.toBe(act.json().journalEntryId);
    expect(await t.prisma.journalEntry.count({ where: { sourceType: 'COST', sourceId: act.json().id } })).toBe(3);

    profits = (await t.call(sales, { method: 'GET', url: `/api/v1/profits/cases?customerId=${customerId}` })).json();
    expect(profits.items[0]).toMatchObject({ costAmount: 25000, grossProfit: 25000, costBasis: 'ACTUAL' });
    const byCustomer = (await t.call(sales, { method: 'GET', url: '/api/v1/profits/customers' })).json();
    expect(byCustomer.items.find((x: { customerId: number }) => x.customerId === customerId)).toMatchObject({ grossProfit: 25000 });

    const delActual = await t.call(accounting, { method: 'DELETE', url: `/api/v1/cost-entries/${act.json().id}` });
    expect(delActual.statusCode).toBe(422);
    const delEst = await t.call(accounting, { method: 'DELETE', url: `/api/v1/cost-entries/${est.json().id}` });
    expect(delEst.statusCode).toBe(204);

    const listed = (await t.call(sales, { method: 'GET', url: `/api/v1/cost-entries?caseId=${o.caseId}` })).json();
    expect(listed.total).toBe(1);
    await expectAllJournalsBalanced();
  });
});
