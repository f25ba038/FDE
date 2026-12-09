import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMailQueue, type MailMessage } from '../../src/jobs/mailQueue.js';
import { saveDocument } from '../../src/services/documentService.js';
import { notify, resolveLinks } from '../../src/services/notificationService.js';
import { createTestApp, type TestContext } from '../helpers/testApp.js';

let t: TestContext;
let sales: string;
let accounting: string;
let storage: string;
let seq = 0;
const prevStorage = process.env.STORAGE_DIR;

async function userId(email: string) {
  return (await t.prisma.user.findUniqueOrThrow({ where: { email } })).id;
}

/** 送信キューを流し、送ったメールを返す */
async function flush(): Promise<MailMessage[]> {
  const sent: MailMessage[] = [];
  await runMailQueue(t.prisma, async (m) => {
    sent.push(m);
  });
  return sent;
}

/** 案件・見積・受注・出荷（帳票 API の前提）は prisma で直接作る */
async function shippedCase() {
  seq += 1;
  const cust = await t.prisma.customer.findFirstOrThrow({ where: { customerCode: 'C00001' } });
  const pt = await t.prisma.productType.findFirstOrThrow();
  const salesId = await userId('sales@example.com');
  const addr = await t.prisma.deliveryAddress.findFirst({ where: { customerId: cust.id } });
  const address = addr ?? (await t.prisma.deliveryAddress.create({ data: { customerId: cust.id, name: '本社' } }));
  const c = await t.prisma.case.create({
    data: {
      caseNo: `MA-C-${seq}`,
      status: 'SHIPPED',
      customerId: cust.id,
      salesUserId: salesId,
      receivedDate: '2026-12-01',
      source: 'EMAIL',
      title: `添付テスト${seq}`,
      productTypeId: pt.id,
      quantity: 100,
      requestedDueDate: '2026-12-20',
    },
  });
  const q = await t.prisma.quote.create({
    data: {
      caseId: c.id,
      quoteNo: `MA-Q-${seq}`,
      status: 'ORDERED',
      issueDate: '2026-12-01',
      validUntil: '2026-12-31',
      answeredDueDate: '2026-12-20',
      customerName: cust.name,
      subtotal: 10000,
      taxableAmount: 10000,
      taxRate: 10,
      taxAmount: 1000,
      totalAmount: 11000,
      issuedBy: salesId,
    },
  });
  const o = await t.prisma.order.create({
    data: {
      orderNo: `MA-O-${seq}`,
      caseId: c.id,
      quoteId: q.id,
      orderDate: '2026-12-02',
      orderChannel: 'EMAIL',
      quantity: 100,
      confirmedDueDate: '2026-12-20',
      deliveryAddressId: address.id,
      taxableAmount: 10000,
      taxRate: 10,
      taxAmount: 1000,
      totalAmount: 11000,
    },
  });
  const s = await t.prisma.shipment.create({
    data: {
      shipmentNo: `MA-S-${seq}`,
      orderId: o.id,
      splitNo: 1,
      status: 'SHIPPED',
      shipmentDate: '2026-12-10',
      quantity: 100,
      deliveryAddressId: address.id,
      confirmedAt: new Date(),
    },
  });
  return { customerId: cust.id, caseId: c.id, shipmentId: s.id };
}

beforeAll(async () => {
  storage = mkdtempSync(join(tmpdir(), 'printlink-storage-'));
  process.env.STORAGE_DIR = storage;
  t = await createTestApp();
  sales = await t.login('sales@example.com');
  accounting = await t.login('accounting@example.com');
  await flush(); // シード由来の PENDING を先に流す
}, 60_000);

afterAll(async () => {
  await t.close();
  if (prevStorage === undefined) delete process.env.STORAGE_DIR;
  else process.env.STORAGE_DIR = prevStorage;
  rmSync(storage, { recursive: true, force: true });
});

describe('notify の顧客向けリンク', () => {
  it('resolveLinks：社内は linkPath、顧客は portalLinkPath（省略時は /portal/cases/{caseId}）', () => {
    expect(resolveLinks({ caseId: 5 })).toEqual({ staff: '/cases/5', customer: '/portal/cases/5' });
    expect(resolveLinks({ linkPath: '/invoices/3', portalLinkPath: '/portal/invoices/3' })).toEqual({
      staff: '/invoices/3',
      customer: '/portal/invoices/3',
    });
    // 既存の呼び出し（linkPath に /portal を渡す）は顧客向けとして扱う
    expect(resolveLinks({ caseId: 7, linkPath: '/portal/cases/7' })).toEqual({ staff: '/cases/7', customer: '/portal/cases/7' });
  });

  it('宛先が顧客ユーザーなら /portal のリンク、社内ユーザーなら社内リンクで保存される', async () => {
    const { customerId, caseId } = await shippedCase();
    const salesId = await userId('sales@example.com');
    const customerUserId = await userId('customer@example.com');
    const n = await notify(t.prisma, { event: 'DUE_DATE_ANSWERED', customerId, userIds: [salesId], caseId, title: 'リンク確認' });
    expect(n).toBe(2);
    const rows = await t.prisma.notification.findMany({ where: { title: 'リンク確認' } });
    expect(rows.find((r) => r.userId === customerUserId)?.linkPath).toBe(`/portal/cases/${caseId}`);
    expect(rows.find((r) => r.userId === salesId)?.linkPath).toBe(`/cases/${caseId}`);
    await flush();
  });
});

describe('通知メールの添付', () => {
  it('documentIds の帳票を送信キューが添付する（メールを送らないイベントには付けない）', async () => {
    const doc = await saveDocument(t.prisma, { docType: 'REPORT', fileName: 'テスト.pdf', content: Buffer.from('%PDF-test') });
    const salesId = await userId('sales@example.com');
    await notify(t.prisma, { event: 'ORDER_CONFIRMED', userIds: [salesId], title: '添付あり', documentIds: [doc.id] });
    await notify(t.prisma, { event: 'WORK_ORDER_ISSUED', userIds: [salesId], title: '添付なし', documentIds: [doc.id] });
    expect(await t.prisma.notificationAttachment.count({ where: { documentId: doc.id } })).toBe(1);

    const mails = await flush();
    const m = mails.find((x) => x.subject.includes('添付あり'));
    expect(m?.attachments).toHaveLength(1);
    expect(m?.attachments?.[0]?.filename).toBe('テスト.pdf');
    expect(m?.attachments?.[0]?.content.toString()).toBe('%PDF-test');
  });

  it('添付ファイルが読めないときは FAILED', async () => {
    const doc = await t.prisma.document.create({
      data: { docType: 'REPORT', fileName: 'missing.pdf', storedPath: 'documents/none/missing.pdf', sha256: 'x' },
    });
    const salesId = await userId('sales@example.com');
    await notify(t.prisma, { event: 'ORDER_CONFIRMED', userIds: [salesId], title: '壊れた添付', documentIds: [doc.id] });
    await flush();
    const row = await t.prisma.notification.findFirstOrThrow({ where: { title: '壊れた添付' } });
    expect(row.emailStatus).toBe('FAILED');
  });

  it('見積の送付：顧客へのメールに見積書 PDF が付き、リンクは /portal', async () => {
    const items = Object.fromEntries((await t.prisma.item.findMany()).map((r) => [r.itemCode, r.id]));
    const cust = await t.prisma.customer.findFirstOrThrow({ where: { customerCode: 'C00001' } });
    const pt = await t.prisma.productType.findFirstOrThrow();
    const c = await t.prisma.case.create({
      data: {
        caseNo: `MA-QC-${++seq}`,
        status: 'RECEIVED',
        customerId: cust.id,
        receivedDate: '2026-12-01',
        source: 'EMAIL',
        title: '見積添付テスト',
        productTypeId: pt.id,
        quantity: 1000,
        requestedDueDate: '2026-12-20',
      },
    });
    const caseId = c.id;
    const created = await t.call(sales, {
      method: 'POST',
      url: `/api/v1/cases/${c.id}/quotes`,
      payload: { issueDate: '2026-12-02', lines: [{ itemId: items['PRT-001'], quantity: 1000 }] },
    });
    expect(created.statusCode, created.body).toBe(201);
    const quote = created.json();
    const sent = await t.call(sales, { method: 'POST', url: `/api/v1/quotes/${quote.id}/send`, payload: { version: quote.version } });
    expect(sent.statusCode, sent.body).toBe(200);

    const row = await t.prisma.notification.findFirstOrThrow({
      where: { eventType: 'QUOTE_SENT', caseId },
      include: { attachments: { include: { document: true } } },
    });
    expect(row.linkPath).toBe(`/portal/cases/${caseId}`);
    expect(row.attachments[0]?.document.docType).toBe('QUOTE');

    const mails = await flush();
    const m = mails.find((x) => x.to === 'customer@example.com' && x.subject.includes('お見積り'));
    expect(m?.attachments?.[0]?.filename).toMatch(/\.pdf$/);
    expect(m?.attachments?.[0]?.content.subarray(0, 4).toString()).toBe('%PDF');
    expect(m?.text).toContain(`/portal/cases/${caseId}`);
  });

  it('納品明細の送付：顧客と担当営業へ Excel を添付（リンクは宛先で分かれる）', async () => {
    const { caseId, shipmentId } = await shippedCase();
    const format = await t.prisma.deliveryNoteFormat.findFirstOrThrow();
    const doc = await saveDocument(t.prisma, {
      docType: 'DELIVERY_NOTE',
      fileName: '納品明細_テスト.xlsx',
      content: Buffer.from('PK-xlsx'),
    });
    const note = await t.prisma.deliveryNote.create({
      data: {
        shipmentId,
        formatId: format.id,
        documentId: doc.id,
        orderedQuantity: 100,
        thisQuantity: 100,
        previousTotal: 0,
        remainingQuantity: 0,
      },
    });
    const res = await t.call(sales, { method: 'POST', url: `/api/v1/delivery-notes/${note.id}/send` });
    expect(res.statusCode, res.body).toBe(200);

    const rows = await t.prisma.notification.findMany({
      where: { eventType: 'DELIVERY_NOTE_SENT', caseId },
      include: { user: true, attachments: true },
    });
    expect(rows).toHaveLength(2);
    for (const r of rows) {
      expect(r.attachments.map((a) => a.documentId)).toEqual([doc.id]);
      expect(r.linkPath).toBe(r.user.role === 'CUSTOMER' ? `/portal/cases/${caseId}` : `/cases/${caseId}`);
    }
    const mails = await flush();
    const toCustomer = mails.find((x) => x.to === 'customer@example.com' && x.subject.includes('納品明細'));
    expect(toCustomer?.attachments?.[0]).toMatchObject({ filename: '納品明細_テスト.xlsx' });
    expect(toCustomer?.attachments?.[0]?.content.toString()).toBe('PK-xlsx');
  });

  it('請求書の送付：顧客へ請求書 PDF を添付し、リンクは /portal/invoices/{id}', async () => {
    const cust = await t.prisma.customer.findFirstOrThrow({ where: { customerCode: 'C00001' } });
    const doc = await saveDocument(t.prisma, { docType: 'INVOICE', fileName: '請求書_MA-1.pdf', content: Buffer.from('%PDF-invoice') });
    const inv = await t.prisma.invoice.create({
      data: {
        invoiceNo: `MA-I-${++seq}`,
        customerId: cust.id,
        billingType: 'PER_SHIPMENT',
        issueDate: '2026-12-10',
        dueDate: '2027-01-31',
        status: 'ISSUED',
        customerName: cust.name,
        registrationNo: 'T1234567890123',
        subtotal: 10000,
        taxAmount: 1000,
        totalAmount: 11000,
        issuedAt: new Date(),
        documentId: doc.id,
      },
    });
    const res = await t.call(accounting, { method: 'POST', url: `/api/v1/invoices/${inv.id}/send`, payload: { version: inv.version } });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().sentAt).toBeTruthy();

    const row = await t.prisma.notification.findFirstOrThrow({
      where: { eventType: 'INVOICE_SENT', title: { contains: inv.invoiceNo! } },
      include: { attachments: true },
    });
    expect(row.linkPath).toBe(`/portal/invoices/${inv.id}`);
    expect(row.attachments.map((a) => a.documentId)).toEqual([doc.id]);
    const mails = await flush();
    const m = mails.find((x) => x.subject.includes(inv.invoiceNo!));
    expect(m?.to).toBe('customer@example.com');
    expect(m?.attachments?.[0]?.content.toString()).toBe('%PDF-invoice');
  });
});
