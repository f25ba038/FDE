import type { Prisma, PrismaClient } from '@prisma/client';
import { genericCsv, yayoiCsv, type CsvJournal } from '../documents/csv/journals.js';

type Db = PrismaClient | Prisma.TransactionClient;

/** 期間内の仕訳を CSV 用に読み出す（日付・仕訳番号順） */
export async function loadCsvJournals(db: Db, from: string, to: string): Promise<CsvJournal[]> {
  const rows = await db.journalEntry.findMany({
    where: { entryDate: { gte: from, lte: to } },
    orderBy: [{ entryDate: 'asc' }, { journalNo: 'asc' }],
    include: {
      lines: {
        orderBy: { lineNo: 'asc' },
        include: {
          account: true,
          customer: { select: { customerCode: true, name: true } },
          case: { select: { caseNo: true } },
        },
      },
    },
  });
  return rows.map((e) => ({
    journalNo: e.journalNo,
    entryDate: e.entryDate,
    description: e.description,
    lines: e.lines.map((l) => ({
      lineNo: l.lineNo,
      side: l.side === 'CREDIT' ? 'CREDIT' : 'DEBIT',
      accountCode: l.account.code,
      accountName: l.account.name,
      yayoiName: l.account.yayoiName,
      amount: l.amount,
      taxCategory: l.taxCategory,
      customerCode: l.customer?.customerCode ?? null,
      customerName: l.customer?.name ?? null,
      caseNo: l.case?.caseNo ?? null,
      description: l.description,
    })),
  }));
}

export interface CsvFile {
  body: Buffer;
  contentType: string;
  filename: string;
}

/** 会計ソフト向け CSV（yayoi＝弥生 Shift_JIS、generic＝汎用 UTF-8 BOM 付き） */
export async function exportJournalsCsv(db: Db, from: string, to: string, format: 'yayoi' | 'generic'): Promise<CsvFile> {
  const journals = await loadCsvJournals(db, from, to);
  const span = `${from.replace(/-/g, '')}-${to.replace(/-/g, '')}`;
  if (format === 'yayoi') {
    return { body: yayoiCsv(journals), contentType: 'text/csv; charset=Shift_JIS', filename: `journals_yayoi_${span}.csv` };
  }
  return { body: genericCsv(journals), contentType: 'text/csv; charset=UTF-8', filename: `journals_${span}.csv` };
}
