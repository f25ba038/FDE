import { describe, it, expect } from 'vitest';
import {
  TaxRuleError,
  calcTax,
  summarizeByTaxRate,
  calculateInvoiceTotals,
  calculateSingleRate,
  invoiceTaxDifference,
} from '../../src/domain/tax.js';

describe('calcTax', () => {
  it('10% の端数は切り捨て', () => {
    expect(calcTax(1009, 10)).toBe(100);
    expect(calcTax(1000, 10)).toBe(100);
    expect(calcTax(9, 10)).toBe(0);
  });
  it('8% の端数は切り捨て', () => {
    expect(calcTax(1234, 8)).toBe(98); // 98.72
    expect(calcTax(12, 8)).toBe(0); // 0.96
  });
  it('非課税（0%）と 0円', () => {
    expect(calcTax(10000, 0)).toBe(0);
    expect(calcTax(0, 10)).toBe(0);
  });
  it('負の金額は 0 方向に切り捨てる', () => {
    expect(calcTax(-1009, 10)).toBe(-100);
    expect(Object.is(calcTax(-9, 10), 0)).toBe(true);
  });
  it('浮動小数点誤差が出やすい金額でも正しい', () => {
    // 1.1 倍などの浮動小数点計算では誤差が出る例
    expect(calcTax(1100, 10)).toBe(110);
    expect(calcTax(3333333, 8)).toBe(266666);
  });
  it('未対応の税率・小数の金額は例外', () => {
    expect(() => calcTax(1000, 5)).toThrow(TaxRuleError);
    expect(() => calcTax(100.5, 10)).toThrow(TaxRuleError);
  });
});

describe('summarizeByTaxRate（税率ごとに1回切り捨て）', () => {
  it('明細ごとに切り捨てず、税率ごとの合計で1回だけ切り捨てる', () => {
    // 明細ごとなら 0+0+0 = 0 円、合計なら 27 × 10% = 2 円
    const r = summarizeByTaxRate([
      { amount: 9, taxRate: 10 },
      { amount: 9, taxRate: 10 },
      { amount: 9, taxRate: 10 },
    ]);
    expect(r).toEqual([{ taxRate: 10, taxableAmount: 27, taxAmount: 2 }]);
  });
  it('税率混在（10% / 8% / 非課税）', () => {
    const r = summarizeByTaxRate([
      { amount: 1005, taxRate: 8 },
      { amount: 12345, taxRate: 10 },
      { amount: 500, taxRate: 0 },
      { amount: 1001, taxRate: 8 },
    ]);
    expect(r).toEqual([
      { taxRate: 10, taxableAmount: 12345, taxAmount: 1234 },
      { taxRate: 8, taxableAmount: 2006, taxAmount: 160 }, // 160.48
      { taxRate: 0, taxableAmount: 500, taxAmount: 0 },
    ]);
  });
  it('明細なしは空', () => {
    expect(summarizeByTaxRate([])).toEqual([]);
  });
});

describe('calculateInvoiceTotals', () => {
  it('税抜・税額・税込の合計', () => {
    const r = calculateInvoiceTotals([
      { amount: 12345, taxRate: 10 },
      { amount: 2006, taxRate: 8 },
    ]);
    expect(r.totalExclTax).toBe(14351);
    expect(r.totalTax).toBe(1234 + 160);
    expect(r.totalInclTax).toBe(14351 + 1394);
  });
  it('0円の請求書', () => {
    const r = calculateInvoiceTotals([{ amount: 0, taxRate: 10 }]);
    expect(r.totalInclTax).toBe(0);
  });
});

describe('calculateSingleRate / invoiceTaxDifference', () => {
  it('既定は10%', () => {
    expect(calculateSingleRate(37000)).toEqual({ tax: 3700, total: 40700 });
    expect(calculateSingleRate(999, 8)).toEqual({ tax: 79, total: 1078 });
  });
  it('請求書の税額と売上の税額合計の差', () => {
    // 売上 9円×3件：各売上の税額 0 円、請求書の税額 2 円 → d=2
    expect(invoiceTaxDifference(2, [0, 0, 0])).toBe(2);
    expect(invoiceTaxDifference(100, [50, 51])).toBe(-1);
    expect(invoiceTaxDifference(0, [])).toBe(0);
  });
});
