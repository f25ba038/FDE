import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestContext } from '../helpers/testApp.js';

let t: TestContext;
let sales: string;
let admin: string;
let production: string;
let customer: string;
let items: Record<string, number>;
let seq = 0;

/** 案件 API は別担当のため、テスト用の案件は prisma で直接作る */
async function createCase(status = 'RECEIVED') {
  const cust = await t.prisma.customer.findFirstOrThrow();
  const pt = await t.prisma.productType.findFirstOrThrow();
  seq += 1;
  return t.prisma.case.create({
    data: {
      caseNo: `RT-Q-${seq}`,
      status,
      customerId: cust.id,
      receivedDate: '2026-12-01',
      source: 'EMAIL',
      title: `テスト案件${seq}`,
      productTypeId: pt.id,
      quantity: 3000,
      requestedDueDate: '2026-12-20',
    },
  });
}

/** 印刷 12000枚×5 + 用紙 12000枚×3 + 二つ折り 3000部×2 = 60000+36000+6000 = 102000 */
const baseLines = () => [
  { itemId: items['PRT-001'], quantity: 12000 },
  { itemId: items['PAP-001'], quantity: 12000 },
  { itemId: items['PRC-001'], quantity: 3000 },
];

async function newQuote(cookie: string, body: Record<string, unknown> = {}) {
  const c = await createCase();
  const res = await t.call(cookie, {
    method: 'POST',
    url: `/api/v1/cases/${c.id}/quotes`,
    payload: { issueDate: '2026-12-02', lines: baseLines(), ...body },
  });
  expect(res.statusCode, res.body).toBe(201);
  return { caseId: c.id, quote: res.json() };
}

beforeAll(async () => {
  t = await createTestApp();
  sales = await t.login('sales@example.com');
  admin = await t.login('admin@example.com');
  production = await t.login('production@example.com');
  customer = await t.login('customer@example.com');
  const rows = await t.prisma.item.findMany();
  items = Object.fromEntries(rows.map((r) => [r.itemCode, r.id]));
}, 60_000);

afterAll(() => t.close());

describe('POST /quotes/calculate', () => {
  it('発行日の単価で明細・小計・値引き・税（切り捨て）を計算する', async () => {
    const res = await t.call(sales, {
      method: 'POST',
      url: '/api/v1/quotes/calculate',
      payload: { issueDate: '2026-12-02', discountAmount: 1995, discountReason: '継続', lines: baseLines() },
    });
    expect(res.statusCode, res.body).toBe(200);
    const b = res.json();
    expect(b.lines.map((l: { amount: number }) => l.amount)).toEqual([60000, 36000, 6000]);
    expect(b.lines[0].unitPrice).toBe(5);
    expect(b.subtotal).toBe(102000);
    expect(b.discountAmount).toBe(1995);
    expect(b.taxableAmount).toBe(100005);
    expect(b.taxRate).toBe(10);
    expect(b.taxAmount).toBe(10000); // 10000.5 → 切り捨て
    expect(b.totalAmount).toBe(110005);
    expect(b.estimatedCost).toBe(36000 + 24000 + 3000);
    expect(b.estimatedGrossProfit).toBe(100005 - 63000);
    expect(b.approvalRequired).toBe(true);
  });

  it('品目を指定しない明細も計算でき、原価不明なら見込原価は null', async () => {
    const res = await t.call(sales, {
      method: 'POST',
      url: '/api/v1/quotes/calculate',
      payload: { issueDate: '2026-12-02', lines: [{ itemName: '特急料金', unit: '式', unitPrice: 5000, quantity: 1 }] },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ subtotal: 5000, taxAmount: 500, totalAmount: 5500, estimatedCost: null, approvalRequired: false });
  });

  it('適用開始日より前の発行日は単価がなく 422', async () => {
    const res = await t.call(sales, {
      method: 'POST',
      url: '/api/v1/quotes/calculate',
      payload: { issueDate: '2026-01-01', lines: [{ itemId: items['PRT-001'], quantity: 1 }] },
    });
    expect(res.statusCode).toBe(422);
  });

  it('値引きが小計を超えると 422、値引き理由なしも 422', async () => {
    const over = await t.call(sales, {
      method: 'POST',
      url: '/api/v1/quotes/calculate',
      payload: { issueDate: '2026-12-02', discountAmount: 999999, discountReason: 'x', lines: baseLines() },
    });
    expect(over.statusCode).toBe(422);
    const noReason = await t.call(sales, {
      method: 'POST',
      url: '/api/v1/quotes/calculate',
      payload: { issueDate: '2026-12-02', discountAmount: 100, lines: baseLines() },
    });
    expect(noReason.statusCode).toBe(422);
  });

  it('入力誤りは 400、制作・顧客は 403、未ログインは 401', async () => {
    const bad = await t.call(sales, { method: 'POST', url: '/api/v1/quotes/calculate', payload: { issueDate: '2026-12-02', lines: [] } });
    expect(bad.statusCode).toBe(400);
    const p = await t.call(production, { method: 'POST', url: '/api/v1/quotes/calculate', payload: { issueDate: '2026-12-02', lines: baseLines() } });
    expect(p.statusCode).toBe(403);
    const c = await t.call(customer, { method: 'POST', url: '/api/v1/quotes/calculate', payload: { issueDate: '2026-12-02', lines: baseLines() } });
    expect(c.statusCode).toBe(403);
    const anon = await t.app.inject({ method: 'POST', url: '/api/v1/quotes/calculate', payload: {} });
    expect(anon.statusCode).toBe(401);
  });
});

describe('見積の作成・取得・更新', () => {
  it('作成すると DRAFT・見積番号・案件は QUOTING になる', async () => {
    const { caseId, quote } = await newQuote(sales, { note: 'メモ' });
    expect(quote.status).toBe('DRAFT');
    expect(quote.quoteNo).toMatch(/^Q\d{4}-\d{4}$/);
    expect(quote.revision).toBe(1);
    expect(quote.displayNo).toBe(`${quote.quoteNo}-1`);
    expect(quote.totalAmount).toBe(112200);
    expect(quote.lines).toHaveLength(3);
    expect(quote.validUntil).toBe('2027-01-01'); // 既定の有効日数 30 日
    expect(quote.answeredDueDate).toBe('2026-12-20');
    expect(quote.issuedByName).toBe('営業 太郎');
    expect(quote.allowedActions).toEqual(expect.arrayContaining(['EDIT', 'SEND', 'REVISE']));
    const c = await t.prisma.case.findUniqueOrThrow({ where: { id: caseId } });
    expect(c.status).toBe('QUOTING');
  });

  it('有効な見積がある案件にもう1つ作ると 422', async () => {
    const { caseId } = await newQuote(sales);
    const res = await t.call(sales, {
      method: 'POST',
      url: `/api/v1/cases/${caseId}/quotes`,
      payload: { issueDate: '2026-12-02', lines: baseLines() },
    });
    expect(res.statusCode).toBe(422);
  });

  it('受注済みの案件には作れない（422）', async () => {
    const c = await createCase('ORDERED');
    const res = await t.call(sales, {
      method: 'POST',
      url: `/api/v1/cases/${c.id}/quotes`,
      payload: { issueDate: '2026-12-02', lines: baseLines() },
    });
    expect(res.statusCode).toBe(422);
  });

  it('取得（GET）・一覧・案件で絞り込み', async () => {
    const { caseId, quote } = await newQuote(sales);
    const got = await t.call(production, { method: 'GET', url: `/api/v1/quotes/${quote.id}` });
    expect(got.statusCode).toBe(200);
    expect(got.json().allowedActions).toEqual([]);
    const list = await t.call(sales, { method: 'GET', url: `/api/v1/quotes?caseId=${caseId}&status=DRAFT` });
    expect(list.statusCode).toBe(200);
    expect(list.json()).toMatchObject({ total: 1, page: 1, pageSize: 20 });
    expect(list.json().items[0].id).toBe(quote.id);
    const missing = await t.call(sales, { method: 'GET', url: '/api/v1/quotes/99999' });
    expect(missing.statusCode).toBe(404);
    const cust = await t.call(customer, { method: 'GET', url: `/api/v1/quotes/${quote.id}` });
    expect(cust.statusCode).toBe(403);
  });

  it('更新で明細を置き換え、古い version は 409', async () => {
    const { quote } = await newQuote(sales);
    const res = await t.call(sales, {
      method: 'PATCH',
      url: `/api/v1/quotes/${quote.id}`,
      payload: { version: quote.version, issueDate: '2026-12-03', lines: [{ itemId: items['PLT-001'], quantity: 4 }] },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ subtotal: 12000, taxAmount: 1200, totalAmount: 13200, version: quote.version + 1 });
    expect(res.json().lines).toHaveLength(1);
    const stale = await t.call(sales, {
      method: 'PATCH',
      url: `/api/v1/quotes/${quote.id}`,
      payload: { version: quote.version, issueDate: '2026-12-03', lines: baseLines() },
    });
    expect(stale.statusCode).toBe(409);
  });
});

describe('値引き承認と送付', () => {
  it('依頼 → 承認 → 送付。作成者本人は承認できない（403）', async () => {
    const { quote } = await newQuote(admin, { discountAmount: 2000, discountReason: '継続取引のため' });
    expect(quote.approvalStatus).toBe('NOT_REQUIRED');

    // 承認前は送付できない
    const early = await t.call(admin, { method: 'POST', url: `/api/v1/quotes/${quote.id}/send`, payload: { version: quote.version } });
    expect(early.statusCode).toBe(422);
    expect(early.json().code).toBe('BUSINESS_RULE');

    const req = await t.call(admin, {
      method: 'POST',
      url: `/api/v1/quotes/${quote.id}/request-approval`,
      payload: { version: quote.version, comment: 'お願いします' },
    });
    expect(req.statusCode, req.body).toBe(200);
    expect(req.json()).toMatchObject({ status: 'PENDING_APPROVAL', approvalStatus: 'PENDING' });
    expect(req.json().approvals).toHaveLength(1);
    const v = req.json().version;

    // 作成者本人（承認フラグあり）は 403
    const self = await t.call(admin, { method: 'POST', url: `/api/v1/quotes/${quote.id}/approve`, payload: { version: v } });
    expect(self.statusCode).toBe(403);
    // 承認フラグなしは 403
    const noFlag = await t.call(sales, { method: 'POST', url: `/api/v1/quotes/${quote.id}/approve`, payload: { version: v } });
    expect(noFlag.statusCode).toBe(403);

    // 承認待ちの間は編集できない
    const edit = await t.call(admin, {
      method: 'PATCH',
      url: `/api/v1/quotes/${quote.id}`,
      payload: { version: v, issueDate: '2026-12-02', lines: baseLines() },
    });
    expect(edit.statusCode).toBe(422);

    // 承認者（別ユーザー）に承認フラグを付けて承認する
    await t.prisma.user.update({ where: { email: 'accounting@example.com' }, data: { canApproveDiscount: true } });
    const accounting = await t.login('accounting@example.com');
    const pending = await t.call(accounting, { method: 'GET', url: '/api/v1/approvals' });
    expect(pending.statusCode).toBe(200);
    const item = pending.json().items.find((i: { quoteId: number }) => i.quoteId === quote.id);
    expect(item).toMatchObject({ subtotal: 102000, discountAmount: 2000, discountRate: 1.96, requestedByName: '管理 一郎', decision: null });

    const forAccounting = await t.call(accounting, { method: 'GET', url: `/api/v1/quotes/${quote.id}` });
    expect(forAccounting.json().allowedActions).toEqual(['APPROVE', 'REJECT']);

    const ok = await t.call(accounting, { method: 'POST', url: `/api/v1/quotes/${quote.id}/approve`, payload: { version: v, comment: '承認します' } });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json()).toMatchObject({ status: 'APPROVED', approvalStatus: 'APPROVED', approvedByName: '経理 三郎' });
    expect(ok.json().approvals[0]).toMatchObject({ decision: 'APPROVED', decidedByName: '経理 三郎', decisionComment: '承認します' });

    const again = await t.call(accounting, { method: 'POST', url: `/api/v1/quotes/${quote.id}/approve`, payload: { version: ok.json().version } });
    expect(again.statusCode).toBe(422);

    const sent = await t.call(admin, { method: 'POST', url: `/api/v1/quotes/${quote.id}/send`, payload: { version: ok.json().version } });
    expect(sent.statusCode, sent.body).toBe(200);
    expect(sent.json().status).toBe('SENT');
    expect(sent.json().sentAt).not.toBeNull();

    const mine = await t.call(admin, { method: 'GET', url: '/api/v1/approvals?scope=REQUESTED_BY_ME' });
    expect(mine.json().items.some((i: { quoteId: number; decision: string }) => i.quoteId === quote.id && i.decision === 'APPROVED')).toBe(true);
  });

  it('差し戻しはコメント必須（400）で、DRAFT に戻る', async () => {
    const { quote } = await newQuote(sales, { discountAmount: 1000, discountReason: '端数調整' });
    const req = await t.call(sales, { method: 'POST', url: `/api/v1/quotes/${quote.id}/request-approval`, payload: { version: quote.version } });
    expect(req.statusCode).toBe(200);
    const v = req.json().version;
    const noComment = await t.call(admin, { method: 'POST', url: `/api/v1/quotes/${quote.id}/reject`, payload: { version: v } });
    expect(noComment.statusCode).toBe(400);
    const rej = await t.call(admin, { method: 'POST', url: `/api/v1/quotes/${quote.id}/reject`, payload: { version: v, comment: '値引きを減らしてください' } });
    expect(rej.statusCode, rej.body).toBe(200);
    expect(rej.json()).toMatchObject({ status: 'DRAFT', approvalStatus: 'REJECTED' });
    expect(rej.json().allowedActions).toContain('EDIT');
  });

  it('値引きのない見積は承認依頼できず（422）、そのまま送付できる', async () => {
    const { quote } = await newQuote(sales);
    const req = await t.call(sales, { method: 'POST', url: `/api/v1/quotes/${quote.id}/request-approval`, payload: { version: quote.version } });
    expect(req.statusCode).toBe(422);
    const sent = await t.call(sales, { method: 'POST', url: `/api/v1/quotes/${quote.id}/send`, payload: { version: quote.version } });
    expect(sent.statusCode).toBe(200);
    expect(sent.json().status).toBe('SENT');
    // 送付後は編集できない
    const edit = await t.call(sales, {
      method: 'PATCH',
      url: `/api/v1/quotes/${quote.id}`,
      payload: { version: sent.json().version, issueDate: '2026-12-02', lines: baseLines() },
    });
    expect(edit.statusCode).toBe(422);
  });
});

describe('POST /quotes/{id}/revise', () => {
  it('送付済みの見積を改版すると元は SUPERSEDED、新しい版は DRAFT', async () => {
    const { quote } = await newQuote(sales);
    const sent = await t.call(sales, { method: 'POST', url: `/api/v1/quotes/${quote.id}/send`, payload: { version: quote.version } });
    const rev = await t.call(sales, { method: 'POST', url: `/api/v1/quotes/${quote.id}/revise`, payload: { version: sent.json().version } });
    expect(rev.statusCode, rev.body).toBe(201);
    expect(rev.json()).toMatchObject({ quoteNo: quote.quoteNo, revision: 2, status: 'DRAFT', totalAmount: quote.totalAmount });
    expect(rev.json().lines).toHaveLength(3);
    const old = await t.prisma.quote.findUniqueOrThrow({ where: { id: quote.id } });
    expect(old.status).toBe('SUPERSEDED');
    // 置き換え済みの版はもう改版できない
    const again = await t.call(sales, { method: 'POST', url: `/api/v1/quotes/${quote.id}/revise`, payload: { version: old.version } });
    expect(again.statusCode).toBe(422);
  });

  it('承認待ちの見積は改版できない（422）', async () => {
    const { quote } = await newQuote(sales, { discountAmount: 100, discountReason: 'x' });
    const req = await t.call(sales, { method: 'POST', url: `/api/v1/quotes/${quote.id}/request-approval`, payload: { version: quote.version } });
    const rev = await t.call(sales, { method: 'POST', url: `/api/v1/quotes/${quote.id}/revise`, payload: { version: req.json().version } });
    expect(rev.statusCode).toBe(422);
  });
});
