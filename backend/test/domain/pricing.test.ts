import { describe, it, expect } from 'vitest';
import {
  MoneyRuleError,
  selectEffectivePrice,
  lineAmount,
  subtotal,
  validateDiscount,
  applyDiscount,
  requiresDiscountApproval,
  canApproveDiscount,
  calculateQuote,
} from '../../src/domain/pricing.js';

describe('selectEffectivePrice', () => {
  const prices = [
    { effectiveFrom: '2026-01-01', unitPrice: 100 },
    { effectiveFrom: '2026-04-01', unitPrice: 120 },
    { effectiveFrom: '2026-10-01', unitPrice: 150 },
  ];

  it('適用日以前で最も新しい単価を選ぶ', () => {
    expect(selectEffectivePrice(prices, '2026-05-15')?.unitPrice).toBe(120);
  });
  it('適用開始日当日はその単価を使う（境界）', () => {
    expect(selectEffectivePrice(prices, '2026-04-01')?.unitPrice).toBe(120);
    expect(selectEffectivePrice(prices, '2026-03-31')?.unitPrice).toBe(100);
  });
  it('並び順に依存しない', () => {
    expect(selectEffectivePrice([...prices].reverse(), '2026-12-31')?.unitPrice).toBe(150);
  });
  it('有効な単価がなければ null', () => {
    expect(selectEffectivePrice(prices, '2025-12-31')).toBeNull();
    expect(selectEffectivePrice([], '2026-01-01')).toBeNull();
  });
  it('日付形式が不正なら例外', () => {
    expect(() => selectEffectivePrice(prices, '2026/01/01')).toThrow(MoneyRuleError);
  });
});

describe('lineAmount / subtotal', () => {
  it('数量×単価', () => {
    expect(lineAmount(1000, 35)).toBe(35000);
  });
  it('0円・数量0', () => {
    expect(lineAmount(0, 500)).toBe(0);
    expect(lineAmount(100, 0)).toBe(0);
  });
  it('小数・負の値は拒否する（整数円のみ）', () => {
    expect(() => lineAmount(1.5, 100)).toThrow(MoneyRuleError);
    expect(() => lineAmount(10, 12.3)).toThrow(MoneyRuleError);
    expect(() => lineAmount(-1, 100)).toThrow(MoneyRuleError);
  });
  it('小計は合計。空なら0', () => {
    expect(subtotal([35000, 12000, 1])).toBe(47001);
    expect(subtotal([])).toBe(0);
  });
});

describe('値引き', () => {
  it('値引き後の金額', () => {
    expect(applyDiscount(10000, 1000)).toBe(9000);
    expect(applyDiscount(10000, 10000)).toBe(0);
  });
  it('小計を超える値引きは不可', () => {
    expect(() => applyDiscount(10000, 10001)).toThrow(MoneyRuleError);
    expect(() => validateDiscount(10000, 10001, '理由')).toThrow(MoneyRuleError);
  });
  it('値引きがあるときは理由が必須', () => {
    expect(() => validateDiscount(10000, 1, '')).toThrow(MoneyRuleError);
    expect(() => validateDiscount(10000, 1, null)).toThrow(MoneyRuleError);
    expect(() => validateDiscount(10000, 0)).not.toThrow();
  });
  it('1円以上の値引きは承認が必要、0円は不要', () => {
    expect(requiresDiscountApproval(0)).toBe(false);
    expect(requiresDiscountApproval(1)).toBe(true);
  });
  it('承認はフラグ保持者で作成者以外のみ', () => {
    expect(canApproveDiscount({ id: 2, canApproveDiscount: true }, 1)).toBe(true);
    expect(canApproveDiscount({ id: 1, canApproveDiscount: true }, 1)).toBe(false);
    expect(canApproveDiscount({ id: 2, canApproveDiscount: false }, 1)).toBe(false);
  });
});

describe('calculateQuote', () => {
  it('明細・小計・値引き・承認要否', () => {
    const r = calculateQuote(
      [
        { quantity: 1000, unitPrice: 35 },
        { quantity: 1, unitPrice: 5000 },
      ],
      3000,
      '継続取引',
    );
    expect(r.lineAmounts).toEqual([35000, 5000]);
    expect(r.subtotal).toBe(40000);
    expect(r.amountAfterDiscount).toBe(37000);
    expect(r.needsApproval).toBe(true);
  });
  it('値引きなし・明細なし', () => {
    const r = calculateQuote([]);
    expect(r.subtotal).toBe(0);
    expect(r.amountAfterDiscount).toBe(0);
    expect(r.needsApproval).toBe(false);
  });
});
