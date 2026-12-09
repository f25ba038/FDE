import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { toBusinessDate } from '../../src/lib/date.js';
import { createTestApp, type TestContext } from '../helpers/testApp.js';

let t: TestContext;
let caseId: number;

beforeAll(async () => {
  t = await createTestApp();
  const pt = await t.prisma.productType.findFirstOrThrow();
  const customer = await t.prisma.customer.findFirstOrThrow();
  const sales = await t.prisma.user.findUniqueOrThrow({ where: { email: 'sales@example.com' } });
  const today = toBusinessDate();
  const c = await t.prisma.case.create({
    data: {
      caseNo: 'R2612-8001', status: 'RECEIVED', customerId: customer.id, receivedDate: today, source: 'EMAIL', title: '急ぎの案件',
      productTypeId: pt.id, quantity: 100, requestedDueDate: today, answeredDueDate: today, salesUserId: sales.id,
    },
  });
  caseId = c.id;
}, 60_000);
afterAll(() => t.close());

describe('dashboard', () => {
  it('summary: 状態ごとの件数と納期が近い案件', async () => {
    const cookie = await t.login('sales@example.com');
    const res = await t.call(cookie, { method: 'GET', url: '/api/v1/dashboard/summary' });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.statusCounts).toContainEqual({ status: 'RECEIVED', count: 1 });
    expect(body.dueSoonCases.map((c: { id: number }) => c.id)).toContain(caseId);
    expect(body).toMatchObject({ pendingApprovalCount: 0, uninvoicedSalesCount: 0, unpaidInvoiceCount: 0, overdueInvoiceCount: 0 });
  });

  it('顧客は summary / me/tasks を使えない（403）', async () => {
    const cookie = await t.login('customer@example.com');
    expect((await t.call(cookie, { method: 'GET', url: '/api/v1/dashboard/summary' })).statusCode).toBe(403);
    expect((await t.call(cookie, { method: 'GET', url: '/api/v1/me/tasks' })).statusCode).toBe(403);
  });

  it('me/tasks: 担当営業に CREATE_QUOTE が出る。制作には出ない', async () => {
    const sales = await t.login('sales@example.com');
    const res = await t.call(sales, { method: 'GET', url: '/api/v1/me/tasks' });
    expect(res.statusCode).toBe(200);
    expect(res.json().items).toContainEqual(
      expect.objectContaining({ type: 'CREATE_QUOTE', caseId, linkPath: `/cases/${caseId}/quotes/new` }),
    );
    const prod = await t.login('production@example.com');
    const res2 = await t.call(prod, { method: 'GET', url: '/api/v1/me/tasks' });
    expect(res2.json().items.filter((x: { type: string }) => x.type === 'CREATE_QUOTE')).toHaveLength(0);
  });

  it('notifications: 通知は0件（テーブル追加までの暫定）', async () => {
    const cookie = await t.login('customer@example.com');
    const res = await t.call(cookie, { method: 'GET', url: '/api/v1/notifications' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ items: [], page: 1, pageSize: 20, total: 0, unreadCount: 0 });
    expect((await t.call(cookie, { method: 'POST', url: '/api/v1/notifications/read-all' })).statusCode).toBe(204);
    expect((await t.call(cookie, { method: 'POST', url: '/api/v1/notifications/1/read' })).statusCode).toBe(404);
  });
});
