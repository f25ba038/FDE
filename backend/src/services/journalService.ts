import type { JournalEntry, Prisma } from '@prisma/client';
import { assertBalanced, JournalRuleError, type JournalLine, type SourceType } from '../domain/journalRules.js';
import { fromBusinessDate } from '../lib/date.js';
import { nextNumber } from './numberingService.js';

export interface PostJournalLine extends JournalLine {
  /** 税区分（SALES_10 / PURCHASE_10 / OUT_OF_SCOPE など） */
  taxCategory?: string;
  /** 補助科目（売掛金・前受金のとき） */
  customerId?: number;
  caseId?: number;
  description?: string;
}

export interface PostJournalInput {
  /** 計上日 YYYY-MM-DD */
  date: string;
  sourceType: SourceType;
  sourceId?: number;
  /** 摘要 */
  description: string;
  /** domain/journalRules.ts の saleJournal() などが返す lines に補助情報を足して渡す */
  lines: PostJournalLine[];
  reversalOfId?: number;
  /** 手動仕訳のときの入力者。自動仕訳は省略（NULL） */
  createdBy?: number;
}

/**
 * 仕訳（journal_entries ＋ journal_lines）を保存する。必ず業務データと同じトランザクション（tx）で呼ぶ。
 * - assertBalanced で貸借一致を確認（不一致は JournalRuleError）
 * - 仕訳番号は nextNumber(tx, 'J')（計上日の年月）
 * - 締めた会計月（accounting_periods.status=CLOSED）には作れない
 * - 勘定科目コードは accounts.code から id に引き当てる（無ければ JournalRuleError）
 */
export async function postJournal(tx: Prisma.TransactionClient, input: PostJournalInput): Promise<JournalEntry> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) throw new JournalRuleError(`計上日が不正です: ${input.date}`);
  assertBalanced(input.lines);

  const period = input.date.slice(0, 7);
  const closed = await tx.accountingPeriod.findUnique({ where: { period } });
  if (closed?.status === 'CLOSED') throw new JournalRuleError(`会計月 ${period} は締め済みです`);

  const codes = [...new Set(input.lines.map((l) => l.accountCode))];
  const accounts = await tx.account.findMany({ where: { code: { in: codes } }, select: { id: true, code: true } });
  const idByCode = new Map(accounts.map((a) => [a.code, a.id]));
  for (const c of codes) {
    if (!idByCode.has(c)) throw new JournalRuleError(`勘定科目が登録されていません: ${c}`);
  }

  const journalNo = await nextNumber(tx, 'J', fromBusinessDate(input.date));
  return tx.journalEntry.create({
    data: {
      journalNo,
      entryDate: input.date,
      period,
      sourceType: input.sourceType,
      sourceId: input.sourceId ?? null,
      description: input.description,
      reversalOfId: input.reversalOfId ?? null,
      createdBy: input.createdBy ?? null,
      lines: {
        create: input.lines.map((l, i) => ({
          lineNo: i + 1,
          side: l.side,
          accountId: idByCode.get(l.accountCode)!,
          amount: l.amount,
          taxCategory: l.taxCategory ?? null,
          customerId: l.customerId ?? null,
          caseId: l.caseId ?? null,
          description: l.description ?? null,
        })),
      },
    },
  });
}
