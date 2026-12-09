import { describe, it, expect } from 'vitest';
import {
  ACCOUNTS,
  JournalRuleError,
  assertBalanced,
  totals,
  saleJournal,
  saleCancelJournal,
  invoiceAdjustJournal,
  paymentJournal,
  paymentCancelJournal,
  costJournal,
  costChangeJournals,
  manualJournal,
  reversalJournal,
  type JournalLine,
} from '../../src/domain/journalRules.js';

describe('assertBalanced', () => {
  it('一致すれば例外なし', () => {
    expect(() =>
      assertBalanced([
        { side: 'DEBIT', accountCode: '1130', amount: 110 },
        { side: 'CREDIT', accountCode: '4110', amount: 110 },
      ]),
    ).not.toThrow();
  });
  it('不一致・行なし・負や小数は例外', () => {
    expect(() =>
      assertBalanced([
        { side: 'DEBIT', accountCode: '1130', amount: 110 },
        { side: 'CREDIT', accountCode: '4110', amount: 109 },
      ]),
    ).toThrow(JournalRuleError);
    expect(() => assertBalanced([])).toThrow(JournalRuleError);
    expect(() => assertBalanced([{ side: 'DEBIT', accountCode: '1130', amount: -1 }])).toThrow(JournalRuleError);
    expect(() => assertBalanced([{ side: 'DEBIT', accountCode: '1130', amount: 0.5 }])).toThrow(JournalRuleError);
  });
});

describe('J1 / J2 売上', () => {
  it('J1：売掛金 税込 ／ 売上高 税抜・仮受消費税', () => {
    const j = saleJournal({ amount: 10000, taxAmount: 1000 });
    expect(j.sourceType).toBe('SALE');
    expect(j.lines).toEqual([
      { side: 'DEBIT', accountCode: ACCOUNTS.ACCOUNTS_RECEIVABLE, amount: 11000 },
      { side: 'CREDIT', accountCode: ACCOUNTS.SALES, amount: 10000 },
      { side: 'CREDIT', accountCode: ACCOUNTS.OUTPUT_TAX, amount: 1000 },
    ]);
  });
  it('J1：税額 0（非課税・端数切り捨て）は消費税の行を作らない', () => {
    const j = saleJournal({ amount: 9, taxAmount: 0 });
    expect(j.lines).toHaveLength(2);
  });
  it('J1：0円の売上は仕訳を作れない', () => {
    expect(() => saleJournal({ amount: 0, taxAmount: 0 })).toThrow(JournalRuleError);
  });
  it('J2：J1 の逆仕訳', () => {
    const j = saleCancelJournal({ amount: 10000, taxAmount: 1000 });
    expect(j.sourceType).toBe('SALE_CANCEL');
    expect(j.lines[0]).toEqual({ side: 'CREDIT', accountCode: ACCOUNTS.ACCOUNTS_RECEIVABLE, amount: 11000 });
    expect(totals(j.lines)).toEqual({ debit: 11000, credit: 11000 });
  });
});

describe('J3 請求書の税額差', () => {
  it('d>0：売掛金 ／ 仮受消費税', () => {
    expect(invoiceAdjustJournal(2)?.lines).toEqual([
      { side: 'DEBIT', accountCode: ACCOUNTS.ACCOUNTS_RECEIVABLE, amount: 2 },
      { side: 'CREDIT', accountCode: ACCOUNTS.OUTPUT_TAX, amount: 2 },
    ]);
  });
  it('d<0：仮受消費税 ／ 売掛金', () => {
    expect(invoiceAdjustJournal(-1)?.lines).toEqual([
      { side: 'CREDIT', accountCode: ACCOUNTS.ACCOUNTS_RECEIVABLE, amount: 1 },
      { side: 'DEBIT', accountCode: ACCOUNTS.OUTPUT_TAX, amount: 1 },
    ]);
  });
  it('d=0：仕訳なし', () => {
    expect(invoiceAdjustJournal(0)).toBeNull();
  });
});

describe('J4 / J5 入金', () => {
  it('J4：普通預金・支払手数料 ／ 売掛金', () => {
    const j = paymentJournal({ amount: 10560, fee: 440 });
    expect(j.lines).toEqual([
      { side: 'DEBIT', accountCode: ACCOUNTS.BANK, amount: 10560 },
      { side: 'DEBIT', accountCode: ACCOUNTS.BANK_FEE, amount: 440 },
      { side: 'CREDIT', accountCode: ACCOUNTS.ACCOUNTS_RECEIVABLE, amount: 11000 },
    ]);
  });
  it('J4：手数料 0円は手数料の行を作らない。現金入金は現金', () => {
    const j = paymentJournal({ amount: 11000, method: 'CASH' });
    expect(j.lines).toEqual([
      { side: 'DEBIT', accountCode: ACCOUNTS.CASH, amount: 11000 },
      { side: 'CREDIT', accountCode: ACCOUNTS.ACCOUNTS_RECEIVABLE, amount: 11000 },
    ]);
  });
  it('J5：J4 の逆仕訳', () => {
    const j = paymentCancelJournal({ amount: 10560, fee: 440 });
    expect(j.sourceType).toBe('PAYMENT_CANCEL');
    expect(j.lines.map((l) => l.side)).toEqual(['CREDIT', 'CREDIT', 'DEBIT']);
  });
});

describe('J6 / J7 原価', () => {
  it('J6：原価区分ごとの科目 ／ 買掛金', () => {
    const j = costJournal({ costType: 'INK', amount: 5000, taxAmount: 500 });
    expect(j.lines).toEqual([
      { side: 'DEBIT', accountCode: ACCOUNTS.MATERIAL, amount: 5000 },
      { side: 'DEBIT', accountCode: ACCOUNTS.INPUT_TAX, amount: 500 },
      { side: 'CREDIT', accountCode: ACCOUNTS.ACCOUNTS_PAYABLE, amount: 5500 },
    ]);
    expect(costJournal({ costType: 'OUTSOURCE', amount: 1, taxAmount: 0 }).lines[0]?.accountCode).toBe('5120');
    expect(costJournal({ costType: 'SHIPPING', amount: 1, taxAmount: 0 }).lines[0]?.accountCode).toBe('5140');
  });
  it('J7：元の逆仕訳＋新しい仕訳', () => {
    const [rev, next] = costChangeJournals(
      { costType: 'PAPER', amount: 5000, taxAmount: 500 },
      { costType: 'PAPER', amount: 6000, taxAmount: 600 },
    );
    expect(rev.sourceType).toBe('COST');
    expect(rev.lines[0]).toEqual({ side: 'CREDIT', accountCode: ACCOUNTS.MATERIAL, amount: 5000 });
    expect(next.lines[2]).toEqual({ side: 'CREDIT', accountCode: ACCOUNTS.ACCOUNTS_PAYABLE, amount: 6600 });
  });
});

describe('J8 手動仕訳・逆仕訳', () => {
  const lines: JournalLine[] = [
    { side: 'DEBIT', accountCode: ACCOUNTS.ACCOUNTS_RECEIVABLE, amount: 300 },
    { side: 'CREDIT', accountCode: ACCOUNTS.ADVANCES_RECEIVED, amount: 300 },
  ];
  it('貸借一致なら作れる', () => {
    expect(manualJournal(lines).sourceType).toBe('MANUAL');
  });
  it('貸借不一致・科目コード不正・0円行は例外', () => {
    expect(() => manualJournal([lines[0]!])).toThrow(JournalRuleError);
    expect(() => manualJournal([{ ...lines[0]!, accountCode: 'X' }, lines[1]!])).toThrow(JournalRuleError);
    expect(() => manualJournal([...lines, { side: 'DEBIT', accountCode: '6110', amount: 0 }])).toThrow(JournalRuleError);
  });
  it('逆仕訳は貸借を入れ替える', () => {
    const r = reversalJournal(lines);
    expect(r.sourceType).toBe('REVERSAL');
    expect(r.lines.map((l) => l.side)).toEqual(['CREDIT', 'DEBIT']);
  });
});
