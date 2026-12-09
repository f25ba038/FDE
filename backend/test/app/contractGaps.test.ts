import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import bcrypt from 'bcryptjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestContext } from '../helpers/testApp.js';

let t: TestContext;
let shipping: string;
let sales: string;
let customer: string;
let otherCustomer: string;
let noteId: number;

/** 自社（C00001）の受注を prisma で作り、出荷確定 → 納品明細作成まで API で進める */
async function makeDeliveryNote(): Promise<number> {
  const c0 = await t.prisma.customer.findFirstOrThrow({ where: { customerCode: 'C00001' } });
  const address = await t.prisma.deliveryAddress.findFirstOrThrow({ where: { customerId: c0.id } });
  const pt = await t.prisma.productType.findFirstOrThrow();
  const salesUser = await t.prisma.user.findFirstOrThrow({ where: { email: 'sales@example.com' } });
  const c = await t.prisma.case.create({
    data: {
      caseNo: 'RT-CG-1', status: 'IN_PRODUCTION', customerId: c0.id, receivedDate: '2026-12-01', source: 'EMAIL',
      title: '契約ギャップテスト', productTypeId: pt.id, quantity: 100, finishedSize: 'A4', printSpec: '4/4',
      requestedDueDate: '2026-12-20', salesUserId: salesUser.id,
    },
  });
  const q = await t.prisma.quote.create({
    data: {
      caseId: c.id, quoteNo: 'QT-CG-1', status: 'ACCEPTED', issueDate: '2026-12-02', validUntil: '2026-12-31',
      answeredDueDate: '2026-12-20', customerName: c0.name, subtotal: 10000, taxableAmount: 10000, taxRate: 10,
      taxAmount: 1000, totalAmount: 11000, issuedBy: salesUser.id,
    },
  });
  const o = await t.prisma.order.create({
    data: {
      orderNo: 'OT-CG-1', caseId: c.id, quoteId: q.id, orderDate: '2026-12-03', orderChannel: 'EMAIL', quantity: 100,
      confirmedDueDate: '2026-12-20', deliveryAddressId: address.id, taxableAmount: 10000, taxRate: 10, taxAmount: 1000,
      totalAmount: 11000,
    },
  });
  const s = await t.call(shipping, {
    method: 'POST', url: '/api/v1/shipments',
    payload: { orderId: o.id, shipmentDate: '2026-12-10', quantity: 100, deliveryAddressId: address.id },
  });
  expect(s.statusCode, s.body).toBe(201);
  const cf = await t.call(shipping, { method: 'POST', url: `/api/v1/shipments/${s.json().id}/confirm`, payload: { version: s.json().version } });
  expect(cf.statusCode, cf.body).toBe(200);
  const n = await t.call(shipping, { method: 'POST', url: `/api/v1/shipments/${s.json().id}/delivery-notes`, payload: {} });
  expect(n.statusCode, n.body).toBe(201);
  return n.json().id;
}

beforeAll(async () => {
  process.env.STORAGE_DIR = mkdtempSync(join(tmpdir(), 'printlink-storage-'));
  t = await createTestApp();
  shipping = await t.login('shipping@example.com');
  sales = await t.login('sales@example.com');
  customer = await t.login('customer@example.com');
  const other = await t.prisma.customer.create({ data: { customerCode: 'C99998', name: '他社株式会社' } });
  await t.prisma.user.create({
    data: { email: 'other-cg@example.com', name: '他社 太郎', role: 'CUSTOMER', customerId: other.id, passwordHash: await bcrypt.hash('password123', 4) },
  });
  otherCustomer = await t.login('other-cg@example.com');
  noteId = await makeDeliveryNote();
}, 60_000);
afterAll(() => t.close());

describe('GET /portal/delivery-notes/{deliveryNoteId}/file（downloadPortalDeliveryNote）', () => {
  const url = () => `/api/v1/portal/delivery-notes/${noteId}/file`;

  it('未送付の納品明細は顧客から見えない（404）', async () => {
    const res = await t.call(customer, { method: 'GET', url: url() });
    expect(res.statusCode).toBe(404);
  });

  it('送付後は自社の顧客ユーザーが Excel をダウンロードできる', async () => {
    const sent = await t.call(sales, { method: 'POST', url: `/api/v1/delivery-notes/${noteId}/send` });
    expect(sent.statusCode, sent.body).toBe(200);
    const res = await t.call(customer, { method: 'GET', url: url() });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers['content-type']).toContain('spreadsheetml');
    expect(String(res.headers['content-disposition'])).toContain('attachment');
    expect(res.rawPayload.length).toBeGreaterThan(0);
  });

  it('他社の顧客ユーザーには 404', async () => {
    const res = await t.call(otherCustomer, { method: 'GET', url: url() });
    expect(res.statusCode).toBe(404);
  });

  it('社内ユーザーはポータルの API を使えない（403）', async () => {
    const res = await t.call(shipping, { method: 'GET', url: url() });
    expect(res.statusCode).toBe(403);
  });

  it('存在しない ID は 404', async () => {
    const res = await t.call(customer, { method: 'GET', url: '/api/v1/portal/delivery-notes/999999/file' });
    expect(res.statusCode).toBe(404);
  });
});
