import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestContext } from '../helpers/testApp.js';

let t: TestContext;
let sales: string;
let production: string;
let customerId: number;
let productTypeId: number;

beforeAll(async () => {
  t = await createTestApp();
  sales = await t.login('sales@example.com');
  production = await t.login('production@example.com');
  customerId = (await t.prisma.customer.findFirstOrThrow()).id;
  productTypeId = (await t.prisma.productType.findFirstOrThrow()).id;
}, 60_000);
afterAll(() => t.close());

const newCase = (over: Record<string, unknown> = {}) => ({
  customerId,
  receivedDate: '2026-12-01',
  source: 'EMAIL',
  title: '会社案内パンフレット',
  productTypeId,
  quantity: 3000,
  requestedDueDate: '2026-12-15',
  ...over,
});

async function create(over: Record<string, unknown> = {}) {
  const res = await t.call(sales, { method: 'POST', url: '/api/v1/cases', payload: newCase(over) });
  expect(res.statusCode).toBe(201);
  return res.json();
}

describe('cases API', () => {
  it('受付登録すると受付番号が振られ RECEIVED になり、履歴が残る', async () => {
    const c = await create();
    expect(c.caseNo).toMatch(/^R\d{4}-\d{4}$/);
    expect(c.status).toBe('RECEIVED');
    expect(c.customerCode).toBe('C00001');
    expect(c.allowedActions).toContain('LOSE');
    const acts = await t.call(sales, { method: 'GET', url: `/api/v1/cases/${c.id}/activities` });
    expect(acts.statusCode).toBe(200);
    expect(acts.json().items[0].type).toBe('STATUS_CHANGED');
  });

  it('入力不備は 400', async () => {
    const res = await t.call(sales, { method: 'POST', url: '/api/v1/cases', payload: newCase({ quantity: 0 }) });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe('VALIDATION_ERROR');
  });

  it('制作担当は案件を作れない（403）', async () => {
    const res = await t.call(production, { method: 'POST', url: '/api/v1/cases', payload: newCase() });
    expect(res.statusCode).toBe(403);
  });

  it('未ログインは 401', async () => {
    const res = await t.app.inject({ method: 'GET', url: '/api/v1/cases' });
    expect(res.statusCode).toBe(401);
  });

  it('一覧・検索・ページング', async () => {
    await create({ title: '検索用チラシXYZ' });
    const res = await t.call(production, { method: 'GET', url: '/api/v1/cases?q=XYZ&page=1&pageSize=10' });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.total).toBe(1);
    expect(body.items[0].title).toBe('検索用チラシXYZ');
    expect(body.page).toBe(1);
    const st = await t.call(sales, { method: 'GET', url: '/api/v1/cases?status=LOST&status=CANCELLED' });
    expect(st.statusCode).toBe(200);
  });

  it('詳細取得・存在しない案件は 404', async () => {
    const c = await create();
    const res = await t.call(sales, { method: 'GET', url: `/api/v1/cases/${c.id}` });
    expect(res.statusCode).toBe(200);
    expect(res.json().id).toBe(c.id);
    const nf = await t.call(sales, { method: 'GET', url: '/api/v1/cases/999999' });
    expect(nf.statusCode).toBe(404);
  });

  it('更新：version が古いと 409、正しければ更新', async () => {
    const c = await create();
    const ok = await t.call(sales, {
      method: 'PATCH',
      url: `/api/v1/cases/${c.id}`,
      payload: { version: c.version, quantity: 5000, note: '増刷' },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().quantity).toBe(5000);
    expect(ok.json().version).toBe(c.version + 1);
    const ng = await t.call(sales, {
      method: 'PATCH',
      url: `/api/v1/cases/${c.id}`,
      payload: { version: c.version, quantity: 1 },
    });
    expect(ng.statusCode).toBe(409);
  });

  it('失注（T03）→ LOST。仮押さえは解放され、再度の失注は 422', async () => {
    const c = await create();
    const eq = await t.prisma.equipment.findFirstOrThrow({ where: { code: 'PREPRESS-01' } });
    const r = await t.call(production, {
      method: 'POST',
      url: '/api/v1/schedule/reservations',
      payload: {
        caseId: c.id,
        equipmentId: eq.id,
        processType: 'PREPRESS',
        purpose: 'NORMAL',
        plannedStart: '2026-12-21T09:00:00+09:00',
        plannedEnd: '2026-12-21T10:00:00+09:00',
      },
    });
    expect(r.statusCode).toBe(201);
    expect(r.json().status).toBe('TENTATIVE');

    const lost = await t.call(sales, {
      method: 'POST',
      url: `/api/v1/cases/${c.id}/lose`,
      payload: { version: c.version, reason: '価格が合わなかった' },
    });
    expect(lost.statusCode).toBe(200);
    expect(lost.json().status).toBe('LOST');
    expect(lost.json().lostReason).toBe('価格が合わなかった');
    expect(lost.json().reservations[0].status).toBe('RELEASED');

    const again = await t.call(sales, {
      method: 'POST',
      url: `/api/v1/cases/${c.id}/lose`,
      payload: { version: lost.json().version, reason: '再度' },
    });
    expect(again.statusCode).toBe(422);
    expect(again.json().code).toBe('INVALID_STATE');
  });

  it('受注前の案件の取消（T06）は不正な状態遷移で 422', async () => {
    const c = await create();
    const res = await t.call(sales, {
      method: 'POST',
      url: `/api/v1/cases/${c.id}/cancel`,
      payload: { version: c.version, reason: 'テスト' },
    });
    expect(res.statusCode).toBe(422);
  });

  it('受注済の案件は取消（T06）できる', async () => {
    const c = await create();
    await t.prisma.case.update({ where: { id: c.id }, data: { status: 'ORDERED' } });
    const res = await t.call(sales, {
      method: 'POST',
      url: `/api/v1/cases/${c.id}/cancel`,
      payload: { version: c.version, reason: '顧客都合' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe('CANCELLED');
  });

  it('受注後は担当・備考以外を変更できない（422）', async () => {
    const c = await create();
    await t.prisma.case.update({ where: { id: c.id }, data: { status: 'ORDERED' } });
    const res = await t.call(sales, {
      method: 'PATCH',
      url: `/api/v1/cases/${c.id}`,
      payload: { version: c.version, quantity: 10 },
    });
    expect(res.statusCode).toBe(422);
  });

  it('コピーで新しい案件ができ、コメントが記録される', async () => {
    const c = await create();
    const cp = await t.call(sales, {
      method: 'POST',
      url: `/api/v1/cases/${c.id}/copy`,
      payload: { receivedDate: '2026-12-09', source: 'PHONE', requestedDueDate: '2027-01-20' },
    });
    expect(cp.statusCode).toBe(201);
    expect(cp.json().copiedFromCaseId).toBe(c.id);
    expect(cp.json().isReorder).toBe(true);
    expect(cp.json().caseNo).not.toBe(c.caseNo);

    const cm = await t.call(production, {
      method: 'POST',
      url: `/api/v1/cases/${c.id}/comments`,
      payload: { message: '用紙変更の可能性あり' },
    });
    expect(cm.statusCode).toBe(201);
    expect(cm.json().type).toBe('COMMENT');
    expect(cm.json().actorUserName).toBe('制作 次郎');
  });
});
