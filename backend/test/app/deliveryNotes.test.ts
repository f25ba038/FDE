import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestContext } from '../helpers/testApp.js';

let t: TestContext;
let shipping: string;
let sales: string;
let seq = 0;

/** 案件（製作中）・見積・受注は prisma で直接作る（製造の API は別担当） */
async function inProductionOrder(quantity: number) {
  seq += 1;
  const customer = await t.prisma.customer.findFirstOrThrow({ where: { customerCode: 'C00001' } });
  const address = await t.prisma.deliveryAddress.findFirstOrThrow({ where: { customerId: customer.id } });
  const pt = await t.prisma.productType.findFirstOrThrow();
  const salesUser = await t.prisma.user.findFirstOrThrow({ where: { email: 'sales@example.com' } });
  const c = await t.prisma.case.create({
    data: {
      caseNo: `RT-DN-${seq}`,
      status: 'IN_PRODUCTION',
      customerId: customer.id,
      receivedDate: '2026-12-01',
      source: 'EMAIL',
      title: `納品明細テスト${seq}`,
      productTypeId: pt.id,
      quantity,
      finishedSize: 'A4',
      printSpec: '4/4',
      requestedDueDate: '2026-12-20',
      salesUserId: salesUser.id,
    },
  });
  const q = await t.prisma.quote.create({
    data: {
      caseId: c.id,
      quoteNo: `QT-DN-${seq}`,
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
  const o = await t.prisma.order.create({
    data: {
      orderNo: `OT-DN-${seq}`,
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
  return { caseId: c.id, orderId: o.id, orderNo: o.orderNo, addressId: address.id, customerId: customer.id };
}

async function shipAndConfirm(o: { orderId: number; addressId: number }, quantity: number, nextScheduledDate?: string) {
  const s = await t.call(shipping, {
    method: 'POST',
    url: '/api/v1/shipments',
    payload: { orderId: o.orderId, shipmentDate: '2026-12-10', quantity, deliveryAddressId: o.addressId, nextScheduledDate, note: '分納' },
  });
  expect(s.statusCode, s.body).toBe(201);
  const c = await t.call(shipping, { method: 'POST', url: `/api/v1/shipments/${s.json().id}/confirm`, payload: { version: s.json().version } });
  expect(c.statusCode, c.body).toBe(200);
  return c.json();
}

async function readXlsx(buf: Buffer) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf as unknown as ArrayBuffer);
  return wb.worksheets[0]!;
}

const num = (v: ExcelJS.CellValue) =>
  v && typeof v === 'object' && 'result' in v ? (v as ExcelJS.CellFormulaValue).result : v;

beforeAll(async () => {
  process.env.STORAGE_DIR = mkdtempSync(join(tmpdir(), 'printlink-storage-'));
  t = await createTestApp();
  shipping = await t.login('shipping@example.com');
  sales = await t.login('sales@example.com');
}, 60_000);
afterAll(() => t.close());

describe('納品明細', () => {
  it('分納2回目の納品明細に今回数・前回までの累計・残数・次回予定日が入る', async () => {
    const o = await inProductionOrder(1000);
    await shipAndConfirm(o, 300, '2026-12-12');
    const s2 = await shipAndConfirm(o, 500, '2026-12-18');

    const res = await t.call(shipping, { method: 'POST', url: `/api/v1/shipments/${s2.id}/delivery-notes`, payload: {} });
    expect(res.statusCode, res.body).toBe(201);
    const note = res.json();
    expect(note).toMatchObject({
      shipmentId: s2.id,
      formatName: '標準',
      orderedQuantity: 1000,
      thisQuantity: 500,
      previousTotal: 300,
      remainingQuantity: 200,
      sentAt: null,
    });
    expect(note.fileName).toBe(`納品明細_${s2.shipmentNo}.xlsx`);

    const file = await t.call(sales, { method: 'GET', url: `/api/v1/delivery-notes/${note.id}/file` });
    expect(file.statusCode).toBe(200);
    expect(file.headers['content-type']).toContain('spreadsheetml');
    const ws = await readXlsx(file.rawPayload);
    // テンプレートの見出しはそのまま
    expect(ws.getCell('A1').value).toBe('納品明細');
    expect(ws.getCell('E4').value).toBe('今回納品数');
    // ヘッダー（B2 顧客名、E2 発行元）
    expect(ws.getCell('B2').value).toBe('株式会社サンプル商事');
    expect(String(ws.getCell('E2').value ?? '')).not.toBe('');
    // 明細（5行目）
    expect(ws.getCell('A5').value).toBe(o.orderNo);
    expect(ws.getCell('B5').value).toBe('納品明細テスト1');
    expect(ws.getCell('D5').value).toBe(1000);
    expect(ws.getCell('E5').value).toBe(500);
    expect(ws.getCell('F5').value).toBe(300);
    expect(num(ws.getCell('G5').value)).toBe(200);
    expect(ws.getCell('G5').formula).toBeTruthy(); // テンプレートの数式は残す
    expect((ws.getCell('H5').value as Date).toISOString().slice(0, 10)).toBe('2026-12-10');
    expect((ws.getCell('I5').value as Date).toISOString().slice(0, 10)).toBe('2026-12-18');
    expect(ws.getCell('J5').value).toBe('分納');
  });

  it('顧客別の列の並び（delivery_note_formats）に従う。残数0なら次回予定日は空欄', async () => {
    const admin = await t.login('admin@example.com');
    const fmt = await t.call(admin, {
      method: 'POST',
      url: '/api/v1/delivery-note-formats',
      payload: {
        name: '顧客別A',
        templateFileName: 'standard.xlsx',
        headerCells: { customerName: 'B3' },
        detailStartRow: 6,
        columnMap: { orderNo: 'B', thisQuantity: 'C', previousTotal: 'D', remainingQuantity: 'E', nextScheduledDate: 'F' },
        isDefault: false,
      },
    });
    expect(fmt.statusCode, fmt.body).toBe(201);
    const o = await inProductionOrder(100);
    const s = await shipAndConfirm(o, 100, '2026-12-30');
    const res = await t.call(shipping, {
      method: 'POST',
      url: `/api/v1/shipments/${s.id}/delivery-notes`,
      payload: { formatId: fmt.json().id },
    });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).toMatchObject({ formatName: '顧客別A', previousTotal: 0, remainingQuantity: 0 });
    const file = await t.call(sales, { method: 'GET', url: `/api/v1/delivery-notes/${res.json().id}/file` });
    const ws = await readXlsx(file.rawPayload);
    expect(ws.getCell('B3').value).toBe('株式会社サンプル商事');
    expect(ws.getCell('B6').value).toBe(o.orderNo);
    expect(ws.getCell('C6').value).toBe(100);
    expect(ws.getCell('D6').value).toBe(0);
    expect(ws.getCell('E6').value).toBe(0);
    expect(ws.getCell('F6').value).toBeNull();

    const bad = await t.call(admin, {
      method: 'POST',
      url: '/api/v1/delivery-note-formats',
      payload: { name: 'x', templateFileName: '../x.xlsx', headerCells: {}, detailStartRow: 5, columnMap: {} },
    });
    expect(bad.statusCode).toBe(400);
  });

  it('送付で送付日時が入り、未送付の一覧から消え、顧客と営業に通知される', async () => {
    const o = await inProductionOrder(10);
    const s = await shipAndConfirm(o, 10);
    const note = (await t.call(shipping, { method: 'POST', url: `/api/v1/shipments/${s.id}/delivery-notes`, payload: {} })).json();

    const unsent = await t.call(sales, { method: 'GET', url: `/api/v1/delivery-notes?sent=false&shipmentId=${s.id}` });
    expect(unsent.json().total).toBe(1);

    expect((await t.call(shipping, { method: 'POST', url: `/api/v1/delivery-notes/${note.id}/send` })).statusCode).toBe(403);
    const sent = await t.call(sales, { method: 'POST', url: `/api/v1/delivery-notes/${note.id}/send` });
    expect(sent.statusCode, sent.body).toBe(200);
    expect(sent.json().sentAt).not.toBeNull();
    const again = await t.call(sales, { method: 'POST', url: `/api/v1/delivery-notes/${note.id}/send` });
    expect(again.statusCode).toBe(422);

    expect((await t.call(sales, { method: 'GET', url: `/api/v1/delivery-notes?sent=false&shipmentId=${s.id}` })).json().total).toBe(0);
    expect((await t.call(sales, { method: 'GET', url: `/api/v1/delivery-notes?sent=true&shipmentId=${s.id}` })).json().total).toBe(1);

    const n = await t.prisma.notification.findMany({ where: { caseId: o.caseId, eventType: 'DELIVERY_NOTE_SENT' }, include: { user: true } });
    expect(n.map((x) => x.user.role).sort()).toEqual(['CUSTOMER', 'SALES']);

    const shipment = await t.call(sales, { method: 'GET', url: `/api/v1/shipments/${s.id}` });
    expect(shipment.json().deliveryNoteId).toBe(note.id);
  });

  it('書式の一覧・変更（楽観ロック）', async () => {
    const admin = await t.login('admin@example.com');
    const list = await t.call(sales, { method: 'GET', url: '/api/v1/delivery-note-formats' });
    expect(list.statusCode).toBe(200);
    const std = list.json().find((f: { name: string }) => f.name === '標準');
    expect(std).toMatchObject({ templateFileName: 'standard.xlsx', detailStartRow: 5, isDefault: true });
    expect(std.columnMap.thisQuantity).toBe('E');
    const ok = await t.call(admin, { method: 'PATCH', url: `/api/v1/delivery-note-formats/${std.id}`, payload: { version: std.version, name: '標準' } });
    expect(ok.statusCode, ok.body).toBe(200);
    const stale = await t.call(admin, { method: 'PATCH', url: `/api/v1/delivery-note-formats/${std.id}`, payload: { version: std.version, name: '標準2' } });
    expect(stale.statusCode).toBe(409);
  });
});
