import bcrypt from 'bcryptjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestContext } from '../helpers/testApp.js';

let t: TestContext;
let myCustomerId: number;
let myCaseId: number;
let myQuoteId: number;
let otherCaseId: number;
let otherQuoteId: number;
let cust: string;

const future = '2099-12-31';

async function makeCase(customerId: number, caseNo: string) {
  const pt = await t.prisma.productType.findFirstOrThrow();
  const sales = await t.prisma.user.findUniqueOrThrow({ where: { email: 'sales@example.com' } });
  const c = await t.prisma.case.create({
    data: {
      caseNo, status: 'QUOTING', customerId, receivedDate: '2026-12-01', source: 'EMAIL', title: `案件 ${caseNo}`,
      productTypeId: pt.id, quantity: 1000, requestedDueDate: '2026-12-20', answeredDueDate: '2026-12-20', salesUserId: sales.id,
    },
  });
  const q = await t.prisma.quote.create({
    data: {
      caseId: c.id, quoteNo: `Q-${caseNo}`, status: 'SENT', issueDate: '2026-12-02', validUntil: future, answeredDueDate: '2026-12-20',
      customerName: 'x', subtotal: 1000, taxableAmount: 1000, taxRate: 10, taxAmount: 100, totalAmount: 1100, issuedBy: sales.id,
    },
  });
  return { c, q };
}

beforeAll(async () => {
  t = await createTestApp();
  const me = await t.prisma.user.findUniqueOrThrow({ where: { email: 'customer@example.com' } });
  myCustomerId = me.customerId!;
  const other = await t.prisma.customer.create({ data: { customerCode: 'C99999', name: '他社株式会社' } });
  await t.prisma.user.create({
    data: { email: 'other@example.com', name: '他社 太郎', role: 'CUSTOMER', customerId: other.id, passwordHash: await bcrypt.hash('password123', 4) },
  });
  const mine = await makeCase(myCustomerId, 'R2612-9001');
  const theirs = await makeCase(other.id, 'R2612-9002');
  myCaseId = mine.c.id;
  myQuoteId = mine.q.id;
  otherCaseId = theirs.c.id;
  otherQuoteId = theirs.q.id;
  cust = await t.login('customer@example.com');
}, 60_000);
afterAll(() => t.close());

describe('portal: 自社データの絞り込み', () => {
  it('一覧には自社の案件だけが出る', async () => {
    const res = await t.call(cust, { method: 'GET', url: '/api/v1/portal/cases' });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    const ids = body.items.map((c: { id: number }) => c.id);
    expect(ids).toContain(myCaseId);
    expect(ids).not.toContain(otherCaseId);
    expect(body.total).toBe(ids.length);
    const mine = body.items.find((c: { id: number }) => c.id === myCaseId);
    expect(mine.statusLabel).toBe('見積回答済み');
    expect(mine.quotes[0]).toMatchObject({ id: myQuoteId, canAccept: true, displayNo: 'Q-R2612-9001-1' });
  });

  it('他社の案件の詳細は 404', async () => {
    const res = await t.call(cust, { method: 'GET', url: `/api/v1/portal/cases/${otherCaseId}` });
    expect(res.statusCode).toBe(404);
    const ok = await t.call(cust, { method: 'GET', url: `/api/v1/portal/cases/${myCaseId}` });
    expect(ok.statusCode).toBe(200);
  });

  it('他社の見積は承諾できない（404）', async () => {
    const res = await t.call(cust, { method: 'POST', url: `/api/v1/portal/quotes/${otherQuoteId}/accept`, payload: {} });
    expect(res.statusCode).toBe(404);
    const q = await t.prisma.quote.findUniqueOrThrow({ where: { id: otherQuoteId } });
    expect(q.status).toBe('SENT');
  });

  it('他社の案件は再注文できない（404）', async () => {
    const res = await t.call(cust, {
      method: 'POST', url: `/api/v1/portal/cases/${otherCaseId}/reorder`, payload: { requestedDueDate: future },
    });
    expect(res.statusCode).toBe(404);
  });

  it('社内ユーザーは portal を使えない（403）', async () => {
    const sales = await t.login('sales@example.com');
    for (const url of ['/api/v1/portal/cases', '/api/v1/portal/options']) {
      const res = await t.call(sales, { method: 'GET', url });
      expect(res.statusCode).toBe(403);
    }
    const admin = await t.login('admin@example.com');
    expect((await t.call(admin, { method: 'GET', url: '/api/v1/portal/cases' })).statusCode).toBe(403);
  });

  it('未ログインは 401', async () => {
    const res = await t.app.inject({ method: 'GET', url: '/api/v1/portal/cases' });
    expect(res.statusCode).toBe(401);
  });
});

describe('portal: 見積依頼・再注文・承諾', () => {
  it('選択肢を返す（納品先は自社のものだけ）', async () => {
    const res = await t.call(cust, { method: 'GET', url: '/api/v1/portal/options' });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.productTypes.length).toBeGreaterThan(0);
    expect(body.papers.map((p: { name: string }) => p.name)).toContain('コート紙 90kg');
    expect(body.finishedSizes).toContain('A4');
  });

  it('見積依頼で受付番号付きの案件（RECEIVED・PORTAL）ができる', async () => {
    const pt = await t.prisma.productType.findFirstOrThrow();
    const res = await t.call(cust, {
      method: 'POST', url: '/api/v1/portal/quote-requests',
      payload: { title: '新しいチラシ', productTypeId: pt.id, quantity: 500, requestedDueDate: future, message: 'よろしく' },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.caseNo).toMatch(/^R\d{4}-\d{4}$/);
    expect(body.status).toBe('RECEIVED');
    const c = await t.prisma.case.findUniqueOrThrow({ where: { id: body.id } });
    expect(c.customerId).toBe(myCustomerId);
    expect(c.source).toBe('PORTAL');
  });

  it('見積依頼の入力エラーは 400', async () => {
    const res = await t.call(cust, {
      method: 'POST', url: '/api/v1/portal/quote-requests', payload: { title: '', quantity: 0 },
    });
    expect(res.statusCode).toBe(400);
  });

  it('過去の希望納期は 400', async () => {
    const pt = await t.prisma.productType.findFirstOrThrow();
    const res = await t.call(cust, {
      method: 'POST', url: '/api/v1/portal/quote-requests',
      payload: { title: 'x', productTypeId: pt.id, quantity: 1, requestedDueDate: '2000-01-01' },
    });
    expect(res.statusCode).toBe(400);
  });

  it('再注文で前回の仕様をコピーした新しい案件ができる', async () => {
    const res = await t.call(cust, {
      method: 'POST', url: `/api/v1/portal/cases/${myCaseId}/reorder`, payload: { quantity: 2000, requestedDueDate: future },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.id).not.toBe(myCaseId);
    expect(body.quantity).toBe(2000);
    expect(body.title).toBe('案件 R2612-9001');
    const c = await t.prisma.case.findUniqueOrThrow({ where: { id: body.id } });
    expect(c.isReorder).toBe(true);
    expect(c.copiedFromCaseId).toBe(myCaseId);
  });

  it('自社の見積を承諾すると ACCEPTED になり、2回目は 422', async () => {
    const res = await t.call(cust, {
      method: 'POST', url: `/api/v1/portal/quotes/${myQuoteId}/accept`, payload: { customerPoNo: 'PO-1' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().quotes[0]).toMatchObject({ status: 'ACCEPTED', canAccept: false });
    const again = await t.call(cust, { method: 'POST', url: `/api/v1/portal/quotes/${myQuoteId}/accept`, payload: {} });
    expect(again.statusCode).toBe(422);
  });

  it('他社ユーザーからも自社（customer@example.com）の案件は見えない', async () => {
    const other = await t.login('other@example.com');
    const res = await t.call(other, { method: 'GET', url: `/api/v1/portal/cases/${myCaseId}` });
    expect(res.statusCode).toBe(404);
    const list = await t.call(other, { method: 'GET', url: '/api/v1/portal/cases' });
    expect(list.json().items.map((c: { id: number }) => c.id)).toEqual([otherCaseId]);
  });
});
