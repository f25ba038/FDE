import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { saveDocument } from '../../src/services/documentService.js';
import { createTestApp, type TestContext } from '../helpers/testApp.js';

let t: TestContext;
let customer: string;
let sales: string;
let storage: string;
let seq = 0;
const prevStorage = process.env.STORAGE_DIR;

/** 請求書は請求 API の前提（売上）が重いので prisma で直接作る */
async function invoice(customerId: number, status: string, extra: { paidAmount?: number; withDoc?: boolean } = {}) {
  seq += 1;
  const doc = extra.withDoc
    ? await saveDocument(t.prisma, { docType: 'INVOICE', fileName: `請求書_PI-${seq}.pdf`, content: Buffer.from(`%PDF-${seq}`) })
    : null;
  return t.prisma.invoice.create({
    data: {
      invoiceNo: status === 'DRAFT' ? null : `PI-${seq}`,
      customerId,
      billingType: 'PER_SHIPMENT',
      issueDate: `2026-12-${String(seq).padStart(2, '0')}`,
      dueDate: '2027-01-31',
      status,
      customerName: 'テスト',
      registrationNo: 'T1234567890123',
      subtotal: 10000,
      taxAmount: 1000,
      totalAmount: 11000,
      paidAmount: extra.paidAmount ?? 0,
      documentId: doc?.id ?? null,
      lines: {
        create: [{ lineNo: 1, transactionDate: '2026-12-01', description: 'チラシ', quantity: 100, unit: '部', amount: 10000, taxRate: 10, sale: { connect: { id: await saleId() } } }],
      },
      taxSummaries: { create: [{ taxRate: 10, taxableAmount: 10000, taxAmount: 1000 }] },
    },
  });
}

let saleIdCache: number | null = null;
/** invoice_lines.sale_id 用のダミー売上（1件を使い回す。二重請求の確認は請求 API 側のテストで行う） */
async function saleId(): Promise<number> {
  if (saleIdCache) return saleIdCache;
  const cust = await t.prisma.customer.findFirstOrThrow({ where: { customerCode: 'C00001' } });
  const pt = await t.prisma.productType.findFirstOrThrow();
  const u = await t.prisma.user.findFirstOrThrow({ where: { role: 'ADMIN' } });
  const addr =
    (await t.prisma.deliveryAddress.findFirst({ where: { customerId: cust.id } })) ??
    (await t.prisma.deliveryAddress.create({ data: { customerId: cust.id, name: '本社' } }));
  const c = await t.prisma.case.create({
    data: {
      caseNo: 'PI-C-1',
      status: 'SHIPPED',
      customerId: cust.id,
      receivedDate: '2026-12-01',
      source: 'EMAIL',
      title: '請求テスト',
      productTypeId: pt.id,
      quantity: 100,
      requestedDueDate: '2026-12-20',
    },
  });
  const q = await t.prisma.quote.create({
    data: {
      caseId: c.id,
      quoteNo: 'PI-Q-1',
      status: 'ORDERED',
      issueDate: '2026-12-01',
      validUntil: '2026-12-31',
      answeredDueDate: '2026-12-20',
      customerName: 'x',
      subtotal: 10000,
      taxableAmount: 10000,
      taxRate: 10,
      taxAmount: 1000,
      totalAmount: 11000,
      issuedBy: u.id,
    },
  });
  const o = await t.prisma.order.create({
    data: {
      orderNo: 'PI-O-1',
      caseId: c.id,
      quoteId: q.id,
      orderDate: '2026-12-02',
      orderChannel: 'EMAIL',
      quantity: 100,
      confirmedDueDate: '2026-12-20',
      deliveryAddressId: addr.id,
      taxableAmount: 10000,
      taxRate: 10,
      taxAmount: 1000,
      totalAmount: 11000,
    },
  });
  const s = await t.prisma.shipment.create({
    data: {
      shipmentNo: 'PI-S-1',
      orderId: o.id,
      splitNo: 1,
      status: 'SHIPPED',
      shipmentDate: '2026-12-10',
      quantity: 100,
      deliveryAddressId: addr.id,
      confirmedAt: new Date(),
    },
  });
  const sale = await t.prisma.sale.create({
    data: {
      shipmentId: s.id,
      orderId: o.id,
      caseId: c.id,
      customerId: cust.id,
      salesDate: '2026-12-10',
      description: 'チラシ',
      quantity: 100,
      amount: 10000,
      taxRate: 10,
      taxAmount: 1000,
      status: 'ACTIVE',
    },
  });
  saleIdCache = sale.id;
  return sale.id;
}

let mine: { issued: number; partial: number; draft: number; cancelled: number };
let other: number;

beforeAll(async () => {
  storage = mkdtempSync(join(tmpdir(), 'printlink-storage-'));
  process.env.STORAGE_DIR = storage;
  t = await createTestApp();
  customer = await t.login('customer@example.com');
  sales = await t.login('sales@example.com');
  const cust = await t.prisma.customer.findFirstOrThrow({ where: { customerCode: 'C00001' } });
  const otherCust = await t.prisma.customer.create({ data: { customerCode: 'PI-OTHER', name: '他社株式会社' } });
  mine = {
    issued: (await invoice(cust.id, 'ISSUED', { withDoc: true })).id,
    partial: (await invoice(cust.id, 'PARTIALLY_PAID', { paidAmount: 5000 })).id,
    draft: (await invoice(cust.id, 'DRAFT')).id,
    cancelled: (await invoice(cust.id, 'CANCELLED')).id,
  };
  other = (await invoice(otherCust.id, 'ISSUED', { withDoc: true })).id;
}, 60_000);

afterAll(async () => {
  await t.close();
  if (prevStorage === undefined) delete process.env.STORAGE_DIR;
  else process.env.STORAGE_DIR = prevStorage;
  rmSync(storage, { recursive: true, force: true });
});

describe('GET /portal/invoices', () => {
  it('自社の発行済み以降だけ（下書き・取消・他社は出ない）', async () => {
    const res = await t.call(customer, { method: 'GET', url: '/api/v1/portal/invoices' });
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json();
    const ids = body.items.map((i: { id: number }) => i.id).sort();
    expect(ids).toEqual([mine.issued, mine.partial].sort());
    expect(body.total).toBe(2);
    const partial = body.items.find((i: { id: number }) => i.id === mine.partial);
    expect(partial).toMatchObject({ paidStatus: 'PARTIALLY_PAID', totalAmount: 11000, paidAmount: 5000, balance: 6000 });
    expect(body.items.find((i: { id: number }) => i.id === mine.issued).paidStatus).toBe('UNPAID');
  });

  it('社内ユーザーは 403', async () => {
    const res = await t.call(sales, { method: 'GET', url: '/api/v1/portal/invoices' });
    expect(res.statusCode).toBe(403);
  });
});

describe('GET /portal/invoices/{id}', () => {
  it('明細と税率別の内訳を返す', async () => {
    const res = await t.call(customer, { method: 'GET', url: `/api/v1/portal/invoices/${mine.issued}` });
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({ id: mine.issued, subtotal: 10000, taxAmount: 1000, registrationNo: 'T1234567890123' });
    expect(body.lines).toHaveLength(1);
    expect(body.lines[0]).not.toHaveProperty('saleId');
    expect(body.taxSummaries).toEqual([{ taxRate: 10, taxableAmount: 10000, taxAmount: 1000 }]);
  });

  it('他社・下書き・取消は 404', async () => {
    for (const id of [other, mine.draft, mine.cancelled, 999999]) {
      const res = await t.call(customer, { method: 'GET', url: `/api/v1/portal/invoices/${id}` });
      expect(res.statusCode, String(id)).toBe(404);
    }
  });
});

describe('GET /portal/invoices/{id}/pdf', () => {
  it('発行時に保存した PDF を返す', async () => {
    const res = await t.call(customer, { method: 'GET', url: `/api/v1/portal/invoices/${mine.issued}/pdf` });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers['content-type']).toContain('application/pdf');
    expect(res.rawPayload.subarray(0, 4).toString()).toBe('%PDF');
  });

  it('他社・下書きの PDF は 404', async () => {
    for (const id of [other, mine.draft]) {
      const res = await t.call(customer, { method: 'GET', url: `/api/v1/portal/invoices/${id}/pdf` });
      expect(res.statusCode, String(id)).toBe(404);
    }
  });
});
