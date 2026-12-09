import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestContext } from '../helpers/testApp.js';

let t: TestContext;
let sales: string;
let production: string;
let caseId: number;
let pressId: number;

beforeAll(async () => {
  t = await createTestApp();
  sales = await t.login('sales@example.com');
  production = await t.login('production@example.com');
  const customerId = (await t.prisma.customer.findFirstOrThrow()).id;
  const productTypeId = (await t.prisma.productType.findFirstOrThrow()).id;
  pressId = (await t.prisma.equipment.findFirstOrThrow({ where: { code: 'PRESS-01' } })).id;
  const res = await t.call(sales, {
    method: 'POST',
    url: '/api/v1/cases',
    payload: {
      customerId,
      receivedDate: '2026-12-01',
      source: 'EMAIL',
      title: 'パンフレット',
      productTypeId,
      quantity: 3000,
      requestedDueDate: '2026-12-15',
    },
  });
  caseId = res.json().id;
}, 60_000);
afterAll(() => t.close());

const slot = (start: string, end: string) => ({
  equipmentId: pressId,
  processType: 'PRINT',
  plannedStart: start,
  plannedEnd: end,
});

describe('納期確認', () => {
  let inquiryId: number;

  it('営業が依頼し、二重依頼は 422', async () => {
    const res = await t.call(sales, {
      method: 'POST',
      url: `/api/v1/cases/${caseId}/due-date-inquiries`,
      payload: { requestedDueDate: '2026-12-15', message: '12/15 希望' },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().status).toBe('OPEN');
    expect(res.json().requestedByName).toBe('営業 太郎');
    inquiryId = res.json().id;
    const dup = await t.call(sales, {
      method: 'POST',
      url: `/api/v1/cases/${caseId}/due-date-inquiries`,
      payload: { requestedDueDate: '2026-12-15' },
    });
    expect(dup.statusCode).toBe(422);
  });

  it('一覧で OPEN を取得できる', async () => {
    const res = await t.call(production, { method: 'GET', url: '/api/v1/due-date-inquiries?status=OPEN' });
    expect(res.statusCode).toBe(200);
    expect(res.json().total).toBe(1);
  });

  it('営業は回答できない（403）', async () => {
    const res = await t.call(sales, {
      method: 'POST',
      url: `/api/v1/due-date-inquiries/${inquiryId}/answer`,
      payload: {
        answer: 'AVAILABLE',
        answeredDueDate: '2026-12-15',
        reservations: [slot('2026-12-10T09:00:00+09:00', '2026-12-10T15:00:00+09:00')],
      },
    });
    expect(res.statusCode).toBe(403);
  });

  it('同じ依頼内で枠が重なると 409 で何も残らない', async () => {
    const res = await t.call(production, {
      method: 'POST',
      url: `/api/v1/due-date-inquiries/${inquiryId}/answer`,
      payload: {
        answer: 'AVAILABLE',
        answeredDueDate: '2026-12-15',
        reservations: [
          slot('2026-12-10T09:00:00+09:00', '2026-12-10T15:00:00+09:00'),
          slot('2026-12-10T14:00:00+09:00', '2026-12-10T16:00:00+09:00'),
        ],
      },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('SCHEDULE_CONFLICT');
    expect(await t.prisma.scheduleReservation.count()).toBe(0);
  });

  it('制作が回答すると仮押さえができ、案件の回答納期が入る', async () => {
    const res = await t.call(production, {
      method: 'POST',
      url: `/api/v1/due-date-inquiries/${inquiryId}/answer`,
      payload: {
        answer: 'AVAILABLE',
        answeredDueDate: '2026-12-15',
        answerMessage: '12/10 印刷',
        reservations: [slot('2026-12-10T09:00:00+09:00', '2026-12-10T15:00:00+09:00')],
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe('ANSWERED');
    const c = await t.call(sales, { method: 'GET', url: `/api/v1/cases/${caseId}` });
    expect(c.json().answeredDueDate).toBe('2026-12-15');
    expect(c.json().reservations).toHaveLength(1);
    expect(c.json().reservations[0].status).toBe('TENTATIVE');
    const again = await t.call(production, {
      method: 'POST',
      url: `/api/v1/due-date-inquiries/${inquiryId}/answer`,
      payload: {
        answer: 'AVAILABLE',
        answeredDueDate: '2026-12-15',
        reservations: [slot('2026-12-11T09:00:00+09:00', '2026-12-11T10:00:00+09:00')],
      },
    });
    expect(again.statusCode).toBe(422);
  });
});

describe('工程予約', () => {
  it('重なる予約は 409、隣接は OK', async () => {
    const ng = await t.call(production, {
      method: 'POST',
      url: '/api/v1/schedule/reservations',
      payload: { caseId, purpose: 'NORMAL', ...slot('2026-12-10T14:00:00+09:00', '2026-12-10T16:00:00+09:00') },
    });
    expect(ng.statusCode).toBe(409);
    const ok = await t.call(production, {
      method: 'POST',
      url: '/api/v1/schedule/reservations',
      payload: { caseId, purpose: 'NORMAL', ...slot('2026-12-10T15:00:00+09:00', '2026-12-10T16:00:00+09:00') },
    });
    expect(ok.statusCode).toBe(201);
    expect(ok.json().equipmentName).toBe('オフセット印刷機1号機');
  });

  it('営業は予約を作れない（403）', async () => {
    const res = await t.call(sales, {
      method: 'POST',
      url: '/api/v1/schedule/reservations',
      payload: { caseId, purpose: 'NORMAL', ...slot('2026-12-11T09:00:00+09:00', '2026-12-11T10:00:00+09:00') },
    });
    expect(res.statusCode).toBe(403);
  });

  it('一覧・空き枠', async () => {
    const list = await t.call(sales, { method: 'GET', url: `/api/v1/schedule/reservations?from=2026-12-10&to=2026-12-10` });
    expect(list.statusCode).toBe(200);
    expect(list.json().items).toHaveLength(2);
    const av = await t.call(sales, {
      method: 'GET',
      url: `/api/v1/schedule/availability?equipmentId=${pressId}&from=2026-12-10&to=2026-12-10`,
    });
    expect(av.statusCode).toBe(200);
    expect(av.json().freeSlots).toEqual([
      { start: '2026-12-10T07:00:00.000Z', end: '2026-12-10T09:00:00.000Z' },
    ]);
  });

  it('日時変更で重なると 409、解放後は重ねられる。解放済みの再解放は 422', async () => {
    const list = await t.call(sales, { method: 'GET', url: `/api/v1/schedule/reservations?from=2026-12-10&to=2026-12-10` });
    const [first, second] = list.json().items;
    const ng = await t.call(production, {
      method: 'PATCH',
      url: `/api/v1/schedule/reservations/${second.id}`,
      payload: { version: second.version, plannedStart: '2026-12-10T14:00:00+09:00' },
    });
    expect(ng.statusCode).toBe(409);

    const rel = await t.call(production, {
      method: 'POST',
      url: `/api/v1/schedule/reservations/${first.id}/release`,
      payload: { version: first.version, reason: '日程変更' },
    });
    expect(rel.statusCode).toBe(200);
    expect(rel.json().status).toBe('RELEASED');

    const ok = await t.call(production, {
      method: 'PATCH',
      url: `/api/v1/schedule/reservations/${second.id}`,
      payload: { version: second.version, plannedStart: '2026-12-10T14:00:00+09:00' },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().version).toBe(second.version + 1);

    const again = await t.call(production, {
      method: 'POST',
      url: `/api/v1/schedule/reservations/${first.id}/release`,
      payload: { version: rel.json().version, reason: '再' },
    });
    expect(again.statusCode).toBe(422);
  });
});
