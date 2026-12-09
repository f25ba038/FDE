/**
 * 請求のルール（締め日・締め期間・支払期日・出荷ごと請求とまとめ請求）。
 * 出典: docs/design/08_会計設計.md §5, 04_データベース設計.md customers（closing_day, payment_month_offset, payment_day）,
 *       01_要件定義.md 仮定 A-02 / A-03
 * 日付は 'YYYY-MM-DD' の文字列で受け渡しする（タイムゾーンの影響を受けないよう Date は使わない）。
 */

export class BillingRuleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BillingRuleError';
  }
}

/** 月末を表す値（customers.closing_day / payment_day の 31） */
export const END_OF_MONTH = 31;
/** 指定できる締め日【仮定 A-03】 */
export const ALLOWED_CLOSING_DAYS = [5, 10, 15, 20, 25, END_OF_MONTH] as const;

export type BillingMode = 'MONTHLY' | 'PER_SHIPMENT';

export interface BillingTerms {
  billingMode: BillingMode;
  /** 締め日。5,10,15,20,25,31（31＝月末） */
  closingDay: number;
  /** 支払月（1＝翌月、2＝翌々月） */
  paymentMonthOffset: number;
  /** 支払日（1〜31。31 またはその月にない日は月末） */
  paymentDay: number;
}

/** 既定：締め日まとめ・月末締め・翌月末払い【仮定 A-02 / A-03】 */
export const DEFAULT_BILLING_TERMS: BillingTerms = {
  billingMode: 'MONTHLY',
  closingDay: END_OF_MONTH,
  paymentMonthOffset: 1,
  paymentDay: END_OF_MONTH,
};

interface Ymd {
  y: number;
  m: number;
  d: number;
}

export function isLeapYear(y: number): boolean {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

export function daysInMonth(y: number, m: number): number {
  if (m === 2) return isLeapYear(y) ? 29 : 28;
  return [4, 6, 9, 11].includes(m) ? 30 : 31;
}

function parse(date: string): Ymd {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) throw new BillingRuleError(`日付は YYYY-MM-DD 形式である必要があります: ${date}`);
  const ymd = { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) };
  if (ymd.m < 1 || ymd.m > 12 || ymd.d < 1 || ymd.d > daysInMonth(ymd.y, ymd.m)) {
    throw new BillingRuleError(`存在しない日付です: ${date}`);
  }
  return ymd;
}

function format({ y, m, d }: Ymd): string {
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** 年月に月数を足す（日は扱わない） */
function addMonths(y: number, m: number, months: number): { y: number; m: number } {
  const idx = y * 12 + (m - 1) + months;
  return { y: Math.floor(idx / 12), m: (idx % 12) + 1 };
}

/** 指定日（31 など）をその月の範囲に収める。月にない日は月末にする */
function clampDay(y: number, m: number, day: number): number {
  return Math.min(day, daysInMonth(y, m));
}

/** 1日後 */
export function nextDay(date: string): string {
  const { y, m, d } = parse(date);
  if (d < daysInMonth(y, m)) return format({ y, m, d: d + 1 });
  const nm = addMonths(y, m, 1);
  return format({ ...nm, d: 1 });
}

export function assertClosingDay(closingDay: number): void {
  if (!(ALLOWED_CLOSING_DAYS as readonly number[]).includes(closingDay)) {
    throw new BillingRuleError(`締め日は 5,10,15,20,25,31（月末）のいずれかです: ${closingDay}`);
  }
}

/** ある年月の締め日（日付） */
export function closingDateOfMonth(year: number, month: number, closingDay: number): string {
  assertClosingDay(closingDay);
  return format({ y: year, m: month, d: clampDay(year, month, closingDay) });
}

/** 日付 `date`（売上日＝出荷日）が属する締め期間の締め日 */
export function closingDateFor(date: string, closingDay: number): string {
  const { y, m, d } = parse(date);
  assertClosingDay(closingDay);
  if (d <= clampDay(y, m, closingDay)) return closingDateOfMonth(y, m, closingDay);
  const nm = addMonths(y, m, 1);
  return closingDateOfMonth(nm.y, nm.m, closingDay);
}

export interface BillingPeriod {
  /** 期間の開始日（前回締め日の翌日） */
  start: string;
  /** 期間の終了日（今回締め日） */
  end: string;
}

/**
 * 締め日 `closingDate` で終わる締め期間。期間＝前回締め日の翌日〜今回締め日（08 §5）。
 * `closingDate` は締め日として正しい日付である必要がある。
 */
export function billingPeriod(closingDate: string, closingDay: number): BillingPeriod {
  const { y, m } = parse(closingDate);
  if (closingDateOfMonth(y, m, closingDay) !== closingDate) {
    throw new BillingRuleError(`${closingDate} は締め日 ${closingDay} の締め日ではありません`);
  }
  const pm = addMonths(y, m, -1);
  return { start: nextDay(closingDateOfMonth(pm.y, pm.m, closingDay)), end: closingDate };
}

/** 日付が締め期間に入るか（両端を含む） */
export function isInPeriod(date: string, period: BillingPeriod): boolean {
  parse(date);
  return period.start <= date && date <= period.end;
}

/**
 * 支払期日 ＝ 基準日の n か月後の指定日（月にない日・31 は月末）。
 * 基準日は、締め日まとめなら締め日、出荷ごとなら請求書の発行日（08 §5）。
 * 【仮定】休日でも前倒し・後ろ倒ししない。
 */
export function dueDate(baseDate: string, paymentMonthOffset: number, paymentDay: number): string {
  const { y, m } = parse(baseDate);
  if (!Number.isInteger(paymentMonthOffset) || paymentMonthOffset < 0) {
    throw new BillingRuleError(`支払月は 0 以上の整数です: ${paymentMonthOffset}`);
  }
  if (!Number.isInteger(paymentDay) || paymentDay < 1 || paymentDay > 31) {
    throw new BillingRuleError(`支払日は 1〜31 です: ${paymentDay}`);
  }
  const t = addMonths(y, m, paymentMonthOffset);
  return format({ y: t.y, m: t.m, d: clampDay(t.y, t.m, paymentDay) });
}

export interface BillableSale {
  id: number;
  /** 売上日（出荷日） */
  saleDate: string;
  /** 税抜金額 */
  amount: number;
  taxRate: number;
  /** すでに有効な請求書に載っているか（二重請求防止、08 §5） */
  invoiced: boolean;
}

export interface InvoicePlan {
  /** 請求書に載せる売上 */
  saleIds: number[];
  /** 請求期間（出荷ごとは売上日〜売上日） */
  period: BillingPeriod;
  /** 支払期日 */
  dueDate: string;
}

/**
 * 締め日まとめ請求：締め日 `closingDate` の期間に入る未請求の売上を1枚にまとめる。
 * 対象がなければ null。
 * 【仮定】請求書の発行日は締め日以降に行う前提で、期日は締め日を基準に計算する。
 */
export function planMonthlyInvoice(
  sales: readonly BillableSale[],
  closingDate: string,
  terms: BillingTerms,
): InvoicePlan | null {
  const period = billingPeriod(closingDate, terms.closingDay);
  const targets = sales.filter((s) => !s.invoiced && isInPeriod(s.saleDate, period));
  if (targets.length === 0) return null;
  return {
    saleIds: targets.map((s) => s.id),
    period,
    dueDate: dueDate(closingDate, terms.paymentMonthOffset, terms.paymentDay),
  };
}

/**
 * 出荷ごと請求：未請求の売上1件につき請求書1枚。期日は発行日を基準にする。
 * 【仮定】発行日 `issueDate` は売上日以降であること。
 */
export function planPerShipmentInvoices(
  sales: readonly BillableSale[],
  issueDate: string,
  terms: BillingTerms,
): InvoicePlan[] {
  parse(issueDate);
  const due = dueDate(issueDate, terms.paymentMonthOffset, terms.paymentDay);
  return sales
    .filter((s) => !s.invoiced)
    .map((s) => {
      parse(s.saleDate);
      if (s.saleDate > issueDate) {
        throw new BillingRuleError(`売上日 ${s.saleDate} より前の発行日 ${issueDate} では請求できません`);
      }
      return { saleIds: [s.id], period: { start: s.saleDate, end: s.saleDate }, dueDate: due };
    });
}
