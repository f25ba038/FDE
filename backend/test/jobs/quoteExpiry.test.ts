import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runQuoteExpiry } from '../../src/jobs/quoteExpiry.js';
import { createTestApp, type TestContext } from '../helpers/testApp.js';

let t: TestContext;

beforeAll(async () => {
  t = await createTestApp();
}, 60_000);
afterAll(() => t.close());

describe('runQuoteExpiry', () => {
  it('期限切れの SENT 見積を EXPIRED にし、その案件の仮押さえを解放する', async () => {
    const pt = await t.prisma.productType.findFirstOrThrow();
    const customer = await t.prisma.customer.findFirstOrThrow();
    const eq = await t.prisma.equipment.findFirstOrThrow();
    const sales = await t.prisma.user.findUniqueOrThrow({ where: { email: 'sales@example.com' } });
    const mk = (caseNo: string) =>
      t.prisma.case.create({
        data: {
          caseNo, status: 'QUOTING', customerId: customer.id, receivedDate: '2026-12-01', source: 'EMAIL', title: caseNo,
          productTypeId: pt.id, quantity: 100, requestedDueDate: '2026-12-20',
        },
      });
    const quote = (caseId: number, quoteNo: string, validUntil: string) =>
      t.prisma.quote.create({
        data: {
          caseId, quoteNo, status: 'SENT', issueDate: '2026-12-01', validUntil, answeredDueDate: '2026-12-20', customerName: 'x',
          subtotal: 1, taxableAmount: 1, taxRate: 10, taxAmount: 0, totalAmount: 1, issuedBy: sales.id,
        },
      });
    const resv = (caseId: number, holdExpiresOn: string | null) =>
      t.prisma.scheduleReservation.create({
        data: {
          caseId, equipmentId: eq.id, processType: eq.processType, status: 'TENTATIVE', holdExpiresOn,
          plannedStart: new Date('2026-12-15T00:00:00Z'), plannedEnd: new Date('2026-12-15T03:00:00Z'),
        },
      });

    const a = await mk('R2612-7001'); // 見積が期限切れ
    const b = await mk('R2612-7002'); // 見積は有効、仮押さえ期限も有効
    const c = await mk('R2612-7003'); // 仮押さえ期限だけ切れ
    const qa = await quote(a.id, 'Q-A', '2026-12-08');
    const qb = await quote(b.id, 'Q-B', '2026-12-09');
    const ra = await resv(a.id, '2026-12-31');
    const rb = await resv(b.id, '2026-12-09');
    const rc = await resv(c.id, '2026-12-08');

    // 2026-12-09 00:00 JST
    const result = await runQuoteExpiry(t.prisma, new Date('2026-12-08T15:00:00Z'));
    expect(result).toEqual({ expiredQuoteCount: 1, releasedReservationCount: 2 });

    const st = async (id: number) => (await t.prisma.quote.findUniqueOrThrow({ where: { id } })).status;
    const rs = async (id: number) => (await t.prisma.scheduleReservation.findUniqueOrThrow({ where: { id } })).status;
    expect(await st(qa.id)).toBe('EXPIRED');
    expect(await st(qb.id)).toBe('SENT');
    expect(await rs(ra.id)).toBe('RELEASED');
    expect(await rs(rb.id)).toBe('TENTATIVE');
    expect(await rs(rc.id)).toBe('RELEASED');

    // 2回目は何もしない
    expect(await runQuoteExpiry(t.prisma, new Date('2026-12-08T15:00:00Z'))).toEqual({
      expiredQuoteCount: 0,
      releasedReservationCount: 0,
    });
  });
});
