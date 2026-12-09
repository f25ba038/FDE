import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestContext } from '../helpers/testApp.js';

/**
 * 段階1の基本業務フローを API だけで通す（09_開発計画と分担.md M1 の完了条件「受付→受注」）。
 * 顧客の見積依頼 → 営業が案件を確認 → 納期確認 → 制作が回答（仮押さえ）→ 見積作成・送付
 * → 顧客が承諾 → 営業が受注登録（受注確定・予約確定）
 */
let t: TestContext;
beforeAll(async () => {
  t = await createTestApp();
}, 60_000);
afterAll(() => t.close());

describe('基本業務フロー（受付 → 受注）', () => {
  it('顧客の依頼から受注確定まで通る', async () => {
    const sales = await t.login('sales@example.com');
    const production = await t.login('production@example.com');
    const customerUser = await t.login('customer@example.com');

    const customer = await t.prisma.customer.findFirstOrThrow();
    const productType = await t.prisma.productType.findFirstOrThrow();
    const press = await t.prisma.equipment.findFirstOrThrow({ where: { code: 'PRESS-01' } });
    const printItem = await t.prisma.item.findFirstOrThrow({ where: { itemCode: 'PRT-001' } });
    const address = await t.prisma.deliveryAddress.findFirstOrThrow({ where: { customerId: customer.id } });

    // 1. 営業が案件を受付（メールで来た依頼）
    const created = await t.call(sales, {
      method: 'POST',
      url: '/api/v1/cases',
      payload: {
        customerId: customer.id,
        receivedDate: '2026-12-09',
        source: 'EMAIL',
        title: '会社案内パンフレット',
        productTypeId: productType.id,
        quantity: 1000,
        requestedDueDate: '2027-01-29',
      },
    });
    expect(created.statusCode, created.body).toBe(201);
    const caseId: number = created.json().id;
    expect(created.json().caseNo).toMatch(/^R\d{4}-\d{4}$/);

    // 2. 営業が制作に納期確認
    const inquiry = await t.call(sales, {
      method: 'POST',
      url: `/api/v1/cases/${caseId}/due-date-inquiries`,
      payload: { requestedDueDate: '2027-01-29', message: '1/29 納品可能ですか' },
    });
    expect(inquiry.statusCode, inquiry.body).toBe(201);

    // 3. 制作が回答し、印刷機を仮押さえ
    const answer = await t.call(production, {
      method: 'POST',
      url: `/api/v1/due-date-inquiries/${inquiry.json().id}/answer`,
      payload: {
        answer: 'AVAILABLE',
        answeredDueDate: '2027-01-29',
        reservations: [
          {
            equipmentId: press.id,
            processType: 'PRINT',
            plannedStart: '2027-01-20T00:00:00.000Z',
            plannedEnd: '2027-01-20T04:00:00.000Z',
          },
        ],
      },
    });
    expect(answer.statusCode, answer.body).toBeLessThan(300);

    // 4. 営業が見積を作成（単価表から自動計算）して送付
    const quote = await t.call(sales, {
      method: 'POST',
      url: `/api/v1/cases/${caseId}/quotes`,
      payload: { issueDate: '2026-12-10', lines: [{ itemId: printItem.id, quantity: 1000 }] },
    });
    expect(quote.statusCode, quote.body).toBe(201);
    const q = quote.json();
    expect(q.subtotal ?? q.totals?.subtotal).toBe(5000); // 5円 × 1000枚

    const sent = await t.call(sales, {
      method: 'POST',
      url: `/api/v1/quotes/${q.id}/send`,
      payload: { version: q.version },
    });
    expect(sent.statusCode, sent.body).toBe(200);

    // 5. 顧客が顧客向けページで自社の案件を確認し、見積を承諾
    const portalCases = await t.call(customerUser, { method: 'GET', url: '/api/v1/portal/cases' });
    expect(portalCases.statusCode, portalCases.body).toBe(200);
    expect(JSON.stringify(portalCases.json())).toContain('会社案内パンフレット');

    const accepted = await t.call(customerUser, {
      method: 'POST',
      url: `/api/v1/portal/quotes/${q.id}/accept`,
      payload: { version: sent.json().version },
    });
    expect(accepted.statusCode, accepted.body).toBeLessThan(300);

    // 6. 営業が受注登録 → 案件は受注確定、仮押さえは確定
    const latest = await t.call(sales, { method: 'GET', url: `/api/v1/quotes/${q.id}` });
    const order = await t.call(sales, {
      method: 'POST',
      url: '/api/v1/orders',
      payload: {
        quoteId: q.id,
        quoteVersion: latest.json().version,
        orderDate: '2026-12-11',
        orderChannel: 'PORTAL',
        confirmedDueDate: '2027-01-29',
        deliveryAddressId: address.id,
      },
    });
    expect(order.statusCode, order.body).toBe(201);
    expect(order.json().orderNo).toMatch(/^O\d{4}-\d{4}$/);

    const caseAfter = await t.call(sales, { method: 'GET', url: `/api/v1/cases/${caseId}` });
    expect(caseAfter.json().status).toBe('ORDERED');
    const reservations = await t.prisma.scheduleReservation.findMany({ where: { caseId } });
    expect(reservations.length).toBeGreaterThan(0);
    expect(reservations.every((r) => r.status === 'CONFIRMED')).toBe(true);

    // 7. トップ画面の集計に反映される
    const summary = await t.call(sales, { method: 'GET', url: '/api/v1/dashboard/summary' });
    expect(summary.statusCode, summary.body).toBe(200);
  });
});
