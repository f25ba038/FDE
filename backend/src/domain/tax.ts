/**
 * 消費税のルール。
 * 出典: docs/design/08_会計設計.md §1・§2・§5, 04_データベース設計.md invoice_tax_summaries,
 *       01_要件定義.md 仮定 A-09（端数は切り捨て）/ A-10（10% / 8% / 非課税）
 * 税率は整数パーセントで持つ（DB の tax_rate INT と同じ）。【仮定】非課税は 0 で表す。
 * 浮動小数点を使わず、整数の掛け算と切り捨て除算だけで計算する。
 */

export class TaxRuleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TaxRuleError';
  }
}

/** 許可する税率（%）。【仮定 A-10】10 / 8 / 0（非課税） */
export const ALLOWED_TAX_RATES = [10, 8, 0] as const;
export type TaxRate = (typeof ALLOWED_TAX_RATES)[number];
export const DEFAULT_TAX_RATE: TaxRate = 10;

export function assertTaxRate(rate: number): asserts rate is TaxRate {
  if (!(ALLOWED_TAX_RATES as readonly number[]).includes(rate)) {
    throw new TaxRuleError(`未対応の税率です: ${rate}`);
  }
}

function assertInt(value: number, label: string): void {
  if (!Number.isSafeInteger(value)) throw new TaxRuleError(`${label} は整数円である必要があります: ${value}`);
}

/**
 * 税額 ＝ 税抜金額 × 税率 の切り捨て【仮定 A-09】。
 * 【仮定】負の金額（取消など）は絶対値で切り捨ててから符号を戻す（0 方向への丸め）。
 */
export function calcTax(amountExclTax: number, rate: number): number {
  assertInt(amountExclTax, 'amountExclTax');
  assertTaxRate(rate);
  const abs = Math.abs(amountExclTax);
  const tax = Math.floor((abs * rate) / 100);
  if (tax === 0) return 0;
  return amountExclTax < 0 ? -tax : tax;
}

export interface TaxableLine {
  /** 税抜金額（整数円） */
  amount: number;
  /** 税率（%） */
  taxRate: number;
}

export interface TaxSummary {
  taxRate: TaxRate;
  /** 税率ごとの税抜合計 */
  taxableAmount: number;
  /** 税率ごとに1回切り捨てた税額 */
  taxAmount: number;
}

/**
 * 税率ごとに税抜金額を集計し、税率ごとに1回だけ切り捨てる（インボイスのルール、08 §5）。
 * 戻り値は税率の高い順。明細がない税率は含めない。
 */
export function summarizeByTaxRate(lines: readonly TaxableLine[]): TaxSummary[] {
  const totals = new Map<TaxRate, number>();
  for (const l of lines) {
    assertInt(l.amount, 'amount');
    const rate = l.taxRate;
    assertTaxRate(rate);
    totals.set(rate, (totals.get(rate) ?? 0) + l.amount);
  }
  return [...totals.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([taxRate, taxableAmount]) => ({ taxRate, taxableAmount, taxAmount: calcTax(taxableAmount, taxRate) }));
}

export interface InvoiceTotals {
  summaries: TaxSummary[];
  /** 税抜合計 */
  totalExclTax: number;
  /** 消費税合計（税率ごとの税額の合計） */
  totalTax: number;
  /** 税込合計 */
  totalInclTax: number;
}

/** 請求書（インボイス）の税率別合計と総額 */
export function calculateInvoiceTotals(lines: readonly TaxableLine[]): InvoiceTotals {
  const summaries = summarizeByTaxRate(lines);
  const totalExclTax = summaries.reduce((s, x) => s + x.taxableAmount, 0);
  const totalTax = summaries.reduce((s, x) => s + x.taxAmount, 0);
  return { summaries, totalExclTax, totalTax, totalInclTax: totalExclTax + totalTax };
}

/**
 * 1税率の文書（見積・売上1件）の税額と税込額。値引き後の税抜金額に1回だけ税率を掛けて切り捨てる。
 * 【仮定】見積は1案件1商品（A-06）のため単一税率で計算する。
 */
export function calculateSingleRate(amountExclTax: number, rate: number = DEFAULT_TAX_RATE): { tax: number; total: number } {
  const tax = calcTax(amountExclTax, rate);
  return { tax, total: amountExclTax + tax };
}

/**
 * J3 用：請求書の税額と、その請求書に含まれる売上の税額合計との差 d（08 §4）。
 * d ＝ 請求書の税額 − 売上の税額合計
 */
export function invoiceTaxDifference(invoiceTax: number, salesTaxAmounts: readonly number[]): number {
  assertInt(invoiceTax, 'invoiceTax');
  let sum = 0;
  for (const t of salesTaxAmounts) {
    assertInt(t, 'salesTax');
    sum += t;
  }
  return invoiceTax - sum;
}
