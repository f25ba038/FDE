import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMailQueue, type MailMessage } from '../../src/jobs/mailQueue.js';
import { runPaymentOverdue } from '../../src/jobs/scheduler.js';
import { createTestApp, type TestContext } from '../helpers/testApp.js';

let t: TestContext;
let sales: string;
let accounting: string;
let customer: string;
let shipping: string;
let storage: string;
let seq = 0;
const prevStorage = process.env.STORAGE_DIR;

async function userId(email: string) {
  return (await t.prisma.user.findUniqueOrThrow({ where: { email } })).id;
}

type NotificationList = {
  items: { id: number; eventType: string; readAt: string | null; caseId: number | null }[];
  total: number;
  unreadCount: number;
};

async function list(cookie: string, query = ''): Promise<NotificationList> {
  const res = await t.call(cookie, { method: 'GET', url: `/api/v1/notifications${query}` });
  expect(res.statusCode, res.body).toBe(200);
  return res.json();
}

async function newCase() {
  const cust = await t.prisma.customer.findFirstOrThrow({ where: { customerCode: 'C00001' } });
  const pt = await t.prisma.productType.findFirstOrThrow();
  seq += 1;
  return t.prisma.case.create({
    data: {
      caseNo: `RT-N-${seq}`,
      status: 'RECEIVED',
      customerId: cust.id,
      receivedDate: '2026-12-01',
      source: 'EMAIL',
      title: '通知テスト案件',
      productTypeId: pt.id,
      quantity: 1000,
      requestedDueDate: '2026-12-20',
    },
  });
}

beforeAll(async () => {
  storage = mkdtempSync(join(tmpdir(), 'printlink-storage-'));
  process.env.STORAGE_DIR = storage;
  t = await createTestApp();
  sales = await t.login('sales@example.com');
  accounting = await t.login('accounting@example.com');
  customer = await t.login('customer@example.com');
  shipping = await t.login('shipping@example.com');
}, 60_000);

afterAll(async () => {
  await t.close();
  process.env.STORAGE_DIR = prevStorage;
  rmSync(storage, { recursive: true, force: true });
});

describe('通知', () => {
  it('値引き承認の依頼・結果、見積送付で宛先に通知が届き、案件の履歴に残る', async () => {
    const c = await newCase();
    const create = await t.call(sales, {
      method: 'POST',
      url: `/api/v1/cases/${c.id}/quotes`,
      payload: {
        issueDate: '2026-12-02',
        discountAmount: 1000,
        discountReason: '継続',
        lines: [{ itemName: '印刷', unit: '式', unitPrice: 50000, quantity: 1 }],
      },
    });
    expect(create.statusCode, create.body).toBe(201);
    const q = create.json();

    const req = await t.call(sales, {
      method: 'POST',
      url: `/api/v1/quotes/${q.id}/request-approval`,
      payload: { version: q.version },
    });
    expect(req.statusCode, req.body).toBe(200);
    const acc = await list(accounting);
    expect(acc.items.some((n) => n.eventType === 'APPROVAL_REQUESTED' && n.caseId === c.id)).toBe(true);
    // 作成者本人（営業）には承認依頼は届かない
    expect((await list(sales)).items.some((n) => n.eventType === 'APPROVAL_REQUESTED' && n.caseId === c.id)).toBe(false);

    const ok = await t.call(accounting, {
      method: 'POST',
      url: `/api/v1/quotes/${q.id}/approve`,
      payload: { version: req.json().version },
    });
    expect(ok.statusCode, ok.body).toBe(200);
    expect((await list(sales)).items.some((n) => n.eventType === 'APPROVAL_DECIDED' && n.caseId === c.id)).toBe(true);

    const sent = await t.call(sales, {
      method: 'POST',
      url: `/api/v1/quotes/${q.id}/send`,
      payload: { version: ok.json().version },
    });
    expect(sent.statusCode, sent.body).toBe(200);
    expect((await list(customer)).items.some((n) => n.eventType === 'QUOTE_SENT' && n.caseId === c.id)).toBe(true);

    const acts = await t.prisma.caseActivity.findMany({ where: { caseId: c.id } });
    expect(acts.map((a) => a.type)).toEqual(
      expect.arrayContaining(['QUOTE_CREATED', 'APPROVAL_REQUESTED', 'APPROVAL_DECIDED', 'QUOTE_SENT']),
    );
  }, 30_000);

  it('顧客の見積依頼で営業に通知する', async () => {
    const before = (await list(sales)).total;
    const pt = await t.prisma.productType.findFirstOrThrow({ where: { isActive: true } });
    const res = await t.call(customer, {
      method: 'POST',
      url: '/api/v1/portal/quote-requests',
      payload: { title: 'チラシ', productTypeId: pt.id, quantity: 500, requestedDueDate: '2099-01-10' },
    });
    expect(res.statusCode, res.body).toBe(201);
    const after = await list(sales);
    expect(after.total).toBe(before + 1);
    expect(after.items[0].eventType).toBe('CASE_RECEIVED_FROM_PORTAL');
  });

  it('既読・全件既読。自分宛だけを扱い、他人の通知は 404', async () => {
    const mine = await list(sales);
    expect(mine.unreadCount).toBeGreaterThan(0);
    const target = mine.items[0];
    const other = await t.call(shipping, { method: 'POST', url: `/api/v1/notifications/${target.id}/read` });
    expect(other.statusCode).toBe(404);

    const read = await t.call(sales, { method: 'POST', url: `/api/v1/notifications/${target.id}/read` });
    expect(read.statusCode).toBe(204);
    const afterOne = await list(sales);
    expect(afterOne.unreadCount).toBe(mine.unreadCount - 1);
    expect(afterOne.items.find((n) => n.id === target.id)?.readAt).not.toBeNull();

    const unread = await list(sales, '?unreadOnly=true');
    expect(unread.items.every((n) => n.readAt === null)).toBe(true);

    const all = await t.call(sales, { method: 'POST', url: '/api/v1/notifications/read-all' });
    expect(all.statusCode).toBe(204);
    expect((await list(sales)).unreadCount).toBe(0);
    // 他人の未読は残る
    expect((await list(customer)).unreadCount).toBeGreaterThan(0);
  });

  it('未ログインは 401', async () => {
    const res = await t.app.inject({ method: 'GET', url: '/api/v1/notifications' });
    expect(res.statusCode).toBe(401);
  });
});

describe('定期処理', () => {
  it('メール送信キュー：PENDING を送って SENT にする', async () => {
    const pending = await t.prisma.notification.count({ where: { emailStatus: 'PENDING' } });
    expect(pending).toBeGreaterThan(0);
    const sent: MailMessage[] = [];
    const r = await runMailQueue(
      t.prisma,
      async (m) => {
        sent.push(m);
      },
      1000,
    );
    expect(r.sent).toBe(pending);
    expect(sent[0].subject).toMatch(/^\[PrintLink\]/);
    expect(await t.prisma.notification.count({ where: { emailStatus: 'PENDING' } })).toBe(0);
    expect(await t.prisma.notification.count({ where: { emailStatus: 'SENT', emailedAt: { not: null } } })).toBe(pending);
  });

  it('メール送信に失敗したら FAILED にする', async () => {
    await t.prisma.notification.create({
      data: { userId: await userId('sales@example.com'), eventType: 'QUOTE_SENT', title: 'x', emailStatus: 'PENDING' },
    });
    const r = await runMailQueue(t.prisma, async () => {
      throw new Error('smtp down');
    });
    expect(r).toEqual({ sent: 0, failed: 1 });
  });

  it('支払期日超過：経理全員へ1日1回通知する', async () => {
    const cust = await t.prisma.customer.findFirstOrThrow({ where: { customerCode: 'C00001' } });
    const inv = await t.prisma.invoice.create({
      data: {
        invoiceNo: 'INV-TEST-1',
        customerId: cust.id,
        billingType: 'PER_DELIVERY',
        issueDate: '2026-11-01',
        dueDate: '2026-11-30',
        status: 'ISSUED',
        customerName: cust.name,
        registrationNo: 'T0000000000000',
        subtotal: 10000,
        taxAmount: 1000,
        totalAmount: 11000,
        paidAmount: 1000,
      },
    });
    const now = new Date();
    expect(await runPaymentOverdue(t.prisma, now)).toBe(1);
    expect(await runPaymentOverdue(t.prisma, now)).toBe(0);
    const n = await t.prisma.notification.findMany({
      where: { eventType: 'PAYMENT_OVERDUE', linkPath: `/invoices/${inv.id}` },
    });
    expect(n.map((x) => x.userId)).toContain(await userId('accounting@example.com'));
  });
});
