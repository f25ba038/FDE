import { describe, it, expect } from 'vitest';
import {
  BillingRuleError,
  DEFAULT_BILLING_TERMS,
  isLeapYear,
  daysInMonth,
  nextDay,
  closingDateOfMonth,
  closingDateFor,
  billingPeriod,
  isInPeriod,
  dueDate,
  planMonthlyInvoice,
  planPerShipmentInvoices,
  type BillableSale,
} from '../../src/domain/billing.js';

describe('暦', () => {
  it('うるう年', () => {
    expect(isLeapYear(2024)).toBe(true);
    expect(isLeapYear(2026)).toBe(false);
    expect(isLeapYear(1900)).toBe(false);
    expect(isLeapYear(2000)).toBe(true);
  });
  it('月の日数', () => {
    expect(daysInMonth(2028, 2)).toBe(29);
    expect(daysInMonth(2027, 2)).toBe(28);
    expect(daysInMonth(2026, 4)).toBe(30);
    expect(daysInMonth(2026, 12)).toBe(31);
  });
  it('翌日（月末・年末・うるう日）', () => {
    expect(nextDay('2026-01-31')).toBe('2026-02-01');
    expect(nextDay('2026-12-31')).toBe('2027-01-01');
    expect(nextDay('2028-02-28')).toBe('2028-02-29');
    expect(nextDay('2028-02-29')).toBe('2028-03-01');
  });
  it('存在しない日付は例外', () => {
    expect(() => nextDay('2027-02-29')).toThrow(BillingRuleError);
    expect(() => nextDay('2026-04-31')).toThrow(BillingRuleError);
  });
});

describe('締め日', () => {
  it('月末締め（31）は月の最終日', () => {
    expect(closingDateOfMonth(2026, 1, 31)).toBe('2026-01-31');
    expect(closingDateOfMonth(2026, 4, 31)).toBe('2026-04-30');
    expect(closingDateOfMonth(2027, 2, 31)).toBe('2027-02-28');
    expect(closingDateOfMonth(2028, 2, 31)).toBe('2028-02-29');
  });
  it('締め日 N 日', () => {
    expect(closingDateOfMonth(2026, 2, 20)).toBe('2026-02-20');
  });
  it('許可されない締め日は例外', () => {
    expect(() => closingDateOfMonth(2026, 1, 30)).toThrow(BillingRuleError);
  });
  it('売上日が属する締め日', () => {
    expect(closingDateFor('2026-01-31', 31)).toBe('2026-01-31');
    expect(closingDateFor('2026-02-01', 31)).toBe('2026-02-28');
    expect(closingDateFor('2026-01-20', 20)).toBe('2026-01-20');
    expect(closingDateFor('2026-01-21', 20)).toBe('2026-02-20');
    expect(closingDateFor('2026-12-26', 25)).toBe('2027-01-25');
  });
});

describe('締め期間', () => {
  it('月末締め：当月1日〜月末', () => {
    expect(billingPeriod('2026-03-31', 31)).toEqual({ start: '2026-03-01', end: '2026-03-31' });
    expect(billingPeriod('2028-02-29', 31)).toEqual({ start: '2028-02-01', end: '2028-02-29' });
  });
  it('20日締め：前月21日〜当月20日（年またぎ）', () => {
    expect(billingPeriod('2027-01-20', 20)).toEqual({ start: '2026-12-21', end: '2027-01-20' });
  });
  it('締め日でない日付は例外', () => {
    expect(() => billingPeriod('2026-04-29', 31)).toThrow(BillingRuleError);
  });
  it('期間の判定は両端を含む', () => {
    const p = billingPeriod('2026-03-20', 20);
    expect(isInPeriod('2026-02-21', p)).toBe(true);
    expect(isInPeriod('2026-03-20', p)).toBe(true);
    expect(isInPeriod('2026-02-20', p)).toBe(false);
    expect(isInPeriod('2026-03-21', p)).toBe(false);
  });
});

describe('支払期日', () => {
  it('既定：月末締め翌月末払い', () => {
    expect(dueDate('2026-01-31', 1, 31)).toBe('2026-02-28');
    expect(dueDate('2028-01-31', 1, 31)).toBe('2028-02-29');
    expect(dueDate('2026-03-31', 1, 31)).toBe('2026-04-30');
    expect(dueDate('2026-12-31', 1, 31)).toBe('2027-01-31');
  });
  it('翌々月の指定日', () => {
    expect(dueDate('2026-11-20', 2, 10)).toBe('2027-01-10');
  });
  it('指定日がその月にない場合は月末', () => {
    expect(dueDate('2026-01-31', 1, 30)).toBe('2026-02-28');
  });
  it('不正な支払条件は例外', () => {
    expect(() => dueDate('2026-01-31', 1, 0)).toThrow(BillingRuleError);
    expect(() => dueDate('2026-01-31', -1, 31)).toThrow(BillingRuleError);
  });
});

describe('請求の作成', () => {
  const sales: BillableSale[] = [
    { id: 1, saleDate: '2026-01-31', amount: 1000, taxRate: 10, invoiced: false },
    { id: 2, saleDate: '2026-02-01', amount: 2000, taxRate: 10, invoiced: false },
    { id: 3, saleDate: '2026-02-28', amount: 3000, taxRate: 8, invoiced: false },
    { id: 4, saleDate: '2026-02-10', amount: 4000, taxRate: 10, invoiced: true },
  ];

  it('締め日まとめ：期間内の未請求売上だけを1枚に', () => {
    const plan = planMonthlyInvoice(sales, '2026-02-28', DEFAULT_BILLING_TERMS);
    expect(plan).toEqual({
      saleIds: [2, 3],
      period: { start: '2026-02-01', end: '2026-02-28' },
      dueDate: '2026-03-31',
    });
  });
  it('締め日まとめ：対象がなければ null', () => {
    expect(planMonthlyInvoice(sales, '2026-03-31', DEFAULT_BILLING_TERMS)).toBeNull();
  });
  it('出荷ごと：売上1件につき1枚、期日は発行日基準', () => {
    const terms = { ...DEFAULT_BILLING_TERMS, billingMode: 'PER_SHIPMENT' as const };
    const plans = planPerShipmentInvoices(sales.slice(0, 2), '2026-02-05', terms);
    expect(plans).toHaveLength(2);
    expect(plans[0]).toEqual({ saleIds: [1], period: { start: '2026-01-31', end: '2026-01-31' }, dueDate: '2026-03-31' });
    expect(plans[1]?.saleIds).toEqual([2]);
  });
  it('出荷ごと：売上日より前の発行日は例外', () => {
    expect(() => planPerShipmentInvoices([sales[2]!], '2026-02-27', DEFAULT_BILLING_TERMS)).toThrow(BillingRuleError);
  });
});
