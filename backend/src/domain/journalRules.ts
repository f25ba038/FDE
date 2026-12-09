/**
 * 仕訳パターン J1〜J8（docs/design/08_会計設計.md §3・§4）。
 * 取引データから仕訳行（借方/貸方、勘定科目コード、金額）を作る純粋な関数。DB には触らない。
 * 金額はすべて 0 以上の整数円。金額 0 の行は作らない【仮定】（手数料 0 円など）。
 */

export class JournalRuleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'JournalRuleError';
  }
}

/** 勘定科目コード（08 §3 の初期データ） */
export const ACCOUNTS = {
  CASH: '1110',
  BANK: '1120',
  ACCOUNTS_RECEIVABLE: '1130',
  INPUT_TAX: '1150',
  ACCOUNTS_PAYABLE: '2110',
  ADVANCES_RECEIVED: '2130',
  OUTPUT_TAX: '2150',
  SALES: '4110',
  MATERIAL: '5110',
  OUTSOURCE: '5120',
  PLATE: '5130',
  SHIPPING: '5140',
  OTHER_COST: '5190',
  BANK_FEE: '6110',
  MISC_INCOME: '7110',
  MISC_LOSS: '7120',
} as const;

export type CostType = 'PAPER' | 'INK' | 'OUTSOURCE' | 'PLATE' | 'SHIPPING' | 'OTHER';

/** cost_type → 勘定科目（08 §3） */
export const COST_TYPE_ACCOUNT: Record<CostType, string> = {
  PAPER: ACCOUNTS.MATERIAL,
  INK: ACCOUNTS.MATERIAL,
  OUTSOURCE: ACCOUNTS.OUTSOURCE,
  PLATE: ACCOUNTS.PLATE,
  SHIPPING: ACCOUNTS.SHIPPING,
  OTHER: ACCOUNTS.OTHER_COST,
};

export type Side = 'DEBIT' | 'CREDIT';

export type SourceType =
  | 'SALE'
  | 'SALE_CANCEL'
  | 'INVOICE_ADJUST'
  | 'PAYMENT'
  | 'PAYMENT_CANCEL'
  | 'COST'
  | 'MANUAL'
  | 'REVERSAL';

export interface JournalLine {
  side: Side;
  accountCode: string;
  /** 0 より大きい整数円 */
  amount: number;
}

export interface JournalDraft {
  sourceType: SourceType;
  lines: JournalLine[];
}

function assertYen(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new JournalRuleError(`${label} は 0 以上の整数円である必要があります: ${value}`);
  }
}

/** 金額 0 の行を除いて仕訳を作り、貸借一致を確認する */
function build(sourceType: SourceType, lines: JournalLine[]): JournalDraft {
  const filtered = lines.filter((l) => l.amount !== 0);
  const draft = { sourceType, lines: filtered };
  assertBalanced(draft.lines);
  return draft;
}

/** 借方合計・貸方合計 */
export function totals(lines: readonly JournalLine[]): { debit: number; credit: number } {
  let debit = 0;
  let credit = 0;
  for (const l of lines) {
    assertYen(l.amount, 'amount');
    if (l.side === 'DEBIT') debit += l.amount;
    else if (l.side === 'CREDIT') credit += l.amount;
    else throw new JournalRuleError(`side が不正です: ${String(l.side)}`);
  }
  return { debit, credit };
}

/**
 * 貸借一致チェック。借方合計＝貸方合計で、かつ行が1行以上あること。一致しなければ例外。
 * 【仮定】全行が金額 0（＝行なし）の仕訳は作らない。
 */
export function assertBalanced(lines: readonly JournalLine[]): void {
  if (lines.length === 0) throw new JournalRuleError('仕訳行がありません');
  const { debit, credit } = totals(lines);
  if (debit !== credit) {
    throw new JournalRuleError(`貸借が一致しません（借方 ${debit} / 貸方 ${credit}）`);
  }
}

/** 逆仕訳：借方と貸方を入れ替える（J2, J5, J7, J8 の REVERSAL） */
export function reverseLines(lines: readonly JournalLine[]): JournalLine[] {
  return lines.map((l) => ({ ...l, side: l.side === 'DEBIT' ? 'CREDIT' : 'DEBIT' }));
}

/** J1 出荷確定（売上）：売掛金 税込 ／ 売上高 税抜・仮受消費税 税額 */
export function saleJournal(input: { amount: number; taxAmount: number }): JournalDraft {
  assertYen(input.amount, 'amount');
  assertYen(input.taxAmount, 'taxAmount');
  return build('SALE', [
    { side: 'DEBIT', accountCode: ACCOUNTS.ACCOUNTS_RECEIVABLE, amount: input.amount + input.taxAmount },
    { side: 'CREDIT', accountCode: ACCOUNTS.SALES, amount: input.amount },
    { side: 'CREDIT', accountCode: ACCOUNTS.OUTPUT_TAX, amount: input.taxAmount },
  ]);
}

/** J2 出荷取消：J1 の逆仕訳 */
export function saleCancelJournal(input: { amount: number; taxAmount: number }): JournalDraft {
  return build('SALE_CANCEL', reverseLines(saleJournal(input).lines));
}

/**
 * J3 請求書の税額差：d ＝ 請求書の税額 − 売上の税額合計。
 * d>0：売掛金 d ／ 仮受消費税 d、d<0：仮受消費税 |d| ／ 売掛金 |d|、d=0：仕訳なし（null）。
 */
export function invoiceAdjustJournal(d: number): JournalDraft | null {
  if (!Number.isSafeInteger(d)) throw new JournalRuleError(`差額は整数円である必要があります: ${d}`);
  if (d === 0) return null;
  const abs = Math.abs(d);
  const lines: JournalLine[] = [
    { side: 'DEBIT', accountCode: ACCOUNTS.ACCOUNTS_RECEIVABLE, amount: abs },
    { side: 'CREDIT', accountCode: ACCOUNTS.OUTPUT_TAX, amount: abs },
  ];
  return build('INVOICE_ADJUST', d > 0 ? lines : reverseLines(lines));
}

/**
 * J4 入金登録：普通預金 入金額・支払手数料 手数料 ／ 売掛金 入金額＋手数料。
 * 【仮定】現金入金（method=CASH）は普通預金の代わりに現金（1110）を使う。
 */
export function paymentJournal(input: { amount: number; fee?: number; method?: 'BANK_TRANSFER' | 'CASH' }): JournalDraft {
  const fee = input.fee ?? 0;
  assertYen(input.amount, 'amount');
  assertYen(fee, 'fee');
  const cashAccount = input.method === 'CASH' ? ACCOUNTS.CASH : ACCOUNTS.BANK;
  return build('PAYMENT', [
    { side: 'DEBIT', accountCode: cashAccount, amount: input.amount },
    { side: 'DEBIT', accountCode: ACCOUNTS.BANK_FEE, amount: fee },
    { side: 'CREDIT', accountCode: ACCOUNTS.ACCOUNTS_RECEIVABLE, amount: input.amount + fee },
  ]);
}

/** J5 入金取消：J4 の逆仕訳 */
export function paymentCancelJournal(input: { amount: number; fee?: number; method?: 'BANK_TRANSFER' | 'CASH' }): JournalDraft {
  return build('PAYMENT_CANCEL', reverseLines(paymentJournal(input).lines));
}

export interface CostInput {
  costType: CostType;
  /** 税抜金額 */
  amount: number;
  /** 仮払消費税 */
  taxAmount: number;
}

/** J6 原価（実額）記録：材料費等 税抜・仮払消費税 ／ 買掛金 税込 */
export function costJournal(input: CostInput): JournalDraft {
  assertYen(input.amount, 'amount');
  assertYen(input.taxAmount, 'taxAmount');
  const account = COST_TYPE_ACCOUNT[input.costType];
  if (!account) throw new JournalRuleError(`未対応の原価区分です: ${String(input.costType)}`);
  return build('COST', [
    { side: 'DEBIT', accountCode: account, amount: input.amount },
    { side: 'DEBIT', accountCode: ACCOUNTS.INPUT_TAX, amount: input.taxAmount },
    { side: 'CREDIT', accountCode: ACCOUNTS.ACCOUNTS_PAYABLE, amount: input.amount + input.taxAmount },
  ]);
}

/** J7 原価の変更：元の J6 の逆仕訳＋新しい J6（2つの仕訳を返す） */
export function costChangeJournals(before: CostInput, after: CostInput): [JournalDraft, JournalDraft] {
  const reversal = build('COST', reverseLines(costJournal(before).lines));
  return [reversal, costJournal(after)];
}

/** J8 手動仕訳：経理が入力した行の貸借一致を確認する */
export function manualJournal(lines: readonly JournalLine[]): JournalDraft {
  for (const l of lines) {
    if (!/^\d{4}$/.test(l.accountCode)) throw new JournalRuleError(`勘定科目コードが不正です: ${l.accountCode}`);
    if (l.amount === 0) throw new JournalRuleError('手動仕訳に金額 0 の行は入れられません');
  }
  return build('MANUAL', lines.map((l) => ({ ...l })));
}

/** J8 逆仕訳：既存の仕訳行を反転する */
export function reversalJournal(lines: readonly JournalLine[]): JournalDraft {
  return build('REVERSAL', reverseLines(lines));
}
