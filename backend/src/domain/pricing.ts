/**
 * 見積の金額ルール（単価の適用・明細金額・小計・値引き・値引き承認の要否）。
 * 出典: docs/design/04_データベース設計.md（item_prices, quotes, quote_lines）,
 *       01_要件定義.md F04-01/F04-03・仮定 A-04/A-09, 02_業務フロー_ToBe.md §2.2
 * 金額はすべて整数円【仮定 A-09】。浮動小数点で計算しない。
 */

export class MoneyRuleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MoneyRuleError';
  }
}

/** 0 以上の整数（円・数量）であることを確認する */
export function assertYen(value: number, label = 'amount'): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new MoneyRuleError(`${label} は 0 以上の整数である必要があります: ${value}`);
  }
}

export interface ItemPrice {
  /** 適用開始日 YYYY-MM-DD */
  effectiveFrom: string;
  /** 販売単価（税抜・整数円） */
  unitPrice: number;
  /** 原価単価（税抜・整数円）。null＝未設定 */
  unitCost?: number | null;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function assertDate(d: string, label: string): void {
  if (!DATE_RE.test(d)) throw new MoneyRuleError(`${label} は YYYY-MM-DD 形式である必要があります: ${d}`);
}

/**
 * 適用日 `date`（見積の発行日）に有効な単価を選ぶ。`effectiveFrom <= date` のうち最も新しい行。
 * 該当なしは null。
 * 【仮定】同じ適用開始日の行が複数ある場合は配列の後ろ（後から登録された行）を優先する。
 */
export function selectEffectivePrice<T extends ItemPrice>(prices: readonly T[], date: string): T | null {
  assertDate(date, 'date');
  let best: T | null = null;
  for (const p of prices) {
    assertDate(p.effectiveFrom, 'effectiveFrom');
    // YYYY-MM-DD は文字列比較で日付順になる
    if (p.effectiveFrom <= date && (best === null || p.effectiveFrom >= best.effectiveFrom)) {
      best = p;
    }
  }
  return best;
}

/** 明細金額（税抜）＝ 数量 × 単価。【仮定】数量は 0 以上の整数。 */
export function lineAmount(quantity: number, unitPrice: number): number {
  assertYen(quantity, 'quantity');
  assertYen(unitPrice, 'unitPrice');
  const amount = quantity * unitPrice;
  if (!Number.isSafeInteger(amount)) throw new MoneyRuleError('明細金額が大きすぎます');
  return amount;
}

/** 小計（税抜）＝ 明細金額の合計 */
export function subtotal(amounts: readonly number[]): number {
  let sum = 0;
  for (const a of amounts) {
    assertYen(a, 'line amount');
    sum += a;
  }
  if (!Number.isSafeInteger(sum)) throw new MoneyRuleError('小計が大きすぎます');
  return sum;
}

/**
 * 値引きの検証。値引額は 0〜小計（04 quotes.discount_amount）。
 * 値引きがあるときは理由が必須（quotes.discount_reason）。
 */
export function validateDiscount(sub: number, discountAmount: number, discountReason?: string | null): void {
  assertYen(sub, 'subtotal');
  assertYen(discountAmount, 'discountAmount');
  if (discountAmount > sub) {
    throw new MoneyRuleError(`値引額(${discountAmount})が小計(${sub})を超えています`);
  }
  if (discountAmount > 0 && (discountReason == null || discountReason.trim() === '')) {
    throw new MoneyRuleError('値引きがあるときは値引き理由が必要です');
  }
}

/** 値引き後の税抜金額 */
export function applyDiscount(sub: number, discountAmount: number): number {
  assertYen(sub, 'subtotal');
  assertYen(discountAmount, 'discountAmount');
  if (discountAmount > sub) throw new MoneyRuleError(`値引額(${discountAmount})が小計(${sub})を超えています`);
  return sub - discountAmount;
}

/**
 * 値引き承認が必要か（F04-03）。値引額が 1 円以上なら必要。
 * 【仮定】金額による閾値は設けない（設計に閾値の記載がないため）。
 */
export function requiresDiscountApproval(discountAmount: number): boolean {
  assertYen(discountAmount, 'discountAmount');
  return discountAmount > 0;
}

/**
 * 値引きを承認できるか（仮定 A-04）。`canApproveDiscount` フラグ保持者で、かつ見積の作成者本人でないこと。
 */
export function canApproveDiscount(approver: { id: number; canApproveDiscount: boolean }, quoteCreatedBy: number): boolean {
  return approver.canApproveDiscount && approver.id !== quoteCreatedBy;
}

export interface QuoteLineInput {
  quantity: number;
  unitPrice: number;
}

export interface QuoteTotals {
  lineAmounts: number[];
  subtotal: number;
  discountAmount: number;
  /** 値引き後の税抜金額（消費税は tax.ts で計算する） */
  amountAfterDiscount: number;
  needsApproval: boolean;
}

/** 見積の明細から金額一式を計算する */
export function calculateQuote(
  lines: readonly QuoteLineInput[],
  discountAmount = 0,
  discountReason?: string | null,
): QuoteTotals {
  const lineAmounts = lines.map((l) => lineAmount(l.quantity, l.unitPrice));
  const sub = subtotal(lineAmounts);
  validateDiscount(sub, discountAmount, discountReason);
  return {
    lineAmounts,
    subtotal: sub,
    discountAmount,
    amountAfterDiscount: sub - discountAmount,
    needsApproval: requiresDiscountApproval(discountAmount),
  };
}
