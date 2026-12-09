import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEMO_CASES, seedDemo } from '../../prisma/seedDemo.js';
import { trialBalance } from '../../src/services/ledgerService.js';
import { createTestApp, type TestContext } from '../helpers/testApp.js';

let t: TestContext;
beforeAll(async () => {
  t = await createTestApp();
  await seedDemo(t.prisma);
}, 120_000);
afterAll(() => t.close());

describe('デモ用サンプルデータ（prisma/seedDemo.ts）', () => {
  it('各状態の案件がそろう', async () => {
    const cases = await t.prisma.case.findMany({ where: { customerReference: { startsWith: 'DEMO-' } } });
    const byRef = new Map(cases.map((c) => [c.customerReference, c]));
    for (const [ref, status] of Object.entries(DEMO_CASES)) {
      expect(byRef.get(ref)?.status, ref).toBe(status);
    }
    const statuses = new Set(cases.map((c) => c.status));
    for (const s of ['RECEIVED', 'QUOTING', 'ORDERED', 'IN_PRODUCTION', 'PARTIALLY_SHIPPED', 'SHIPPED', 'INVOICED', 'COMPLETED', 'LOST']) {
      expect(statuses.has(s), s).toBe(true);
    }
    // 顧客は 3 社
    expect(new Set(cases.map((c) => c.customerId)).size).toBe(3);
  });

  it('納期確認中・分納中・入金済みの中身が業務ルールどおり', async () => {
    const c2 = await t.prisma.case.findFirstOrThrow({ where: { customerReference: 'DEMO-02' } });
    expect(await t.prisma.dueDateInquiry.count({ where: { caseId: c2.id, status: 'OPEN' } })).toBe(1);

    const c6 = await t.prisma.case.findFirstOrThrow({ where: { customerReference: 'DEMO-06' }, include: { order: { include: { shipments: true } } } });
    const ships = c6.order!.shipments;
    expect(ships).toHaveLength(2);
    expect(ships.filter((s) => s.status === 'SHIPPED')).toHaveLength(1);
    expect(ships.filter((s) => s.status === 'PLANNED')).toHaveLength(1);

    const c9 = await t.prisma.case.findFirstOrThrow({ where: { customerReference: 'DEMO-09' } });
    const sale = await t.prisma.sale.findFirstOrThrow({ where: { caseId: c9.id } });
    const line = await t.prisma.invoiceLine.findFirstOrThrow({ where: { saleId: sale.id }, include: { invoice: true } });
    expect(line.invoice.status).toBe('PAID');
  });

  it('試算表の貸借が一致する', async () => {
    const entries = await t.prisma.journalEntry.findMany({ select: { entryDate: true } });
    expect(entries.length).toBeGreaterThan(0);
    const periods = [...new Set(entries.map((e) => e.entryDate.slice(0, 7)))];
    for (const p of periods) {
      const tb = await trialBalance(t.prisma, p);
      expect(tb.isBalanced, p).toBe(true);
    }
  });

  it('2回実行しても増えない（冪等）', async () => {
    const before = {
      cases: await t.prisma.case.count(),
      customers: await t.prisma.customer.count(),
      journals: await t.prisma.journalEntry.count(),
    };
    const r = await seedDemo(t.prisma);
    expect(r.created).toBe(false);
    expect(await t.prisma.case.count()).toBe(before.cases);
    expect(await t.prisma.customer.count()).toBe(before.customers);
    expect(await t.prisma.journalEntry.count()).toBe(before.journals);
  });
});
