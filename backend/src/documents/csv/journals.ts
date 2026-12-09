import iconv from 'iconv-lite';

/**
 * 会計ソフト向け CSV（07_帳票設計.md §7）。DB には触らず、整形済みの仕訳から CSV を作る。
 */

export interface CsvJournalLine {
  lineNo: number;
  side: 'DEBIT' | 'CREDIT';
  accountCode: string;
  accountName: string;
  /** accounts.yayoi_name（無ければ accountName） */
  yayoiName: string | null;
  amount: number;
  taxCategory: string | null;
  customerCode: string | null;
  customerName: string | null;
  caseNo: string | null;
  description: string | null;
}

export interface CsvJournal {
  journalNo: string;
  entryDate: string;
  description: string;
  lines: CsvJournalLine[];
}

function cell(v: string | number | null | undefined): string {
  const s = v == null ? '' : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function row(values: (string | number | null | undefined)[]): string {
  return values.map(cell).join(',');
}

/**
 * 税区分 → 弥生の税区分名。【仮定 A-08】税抜経理なので消費税は別行（仮受・仮払消費税）で持ち、
 * 本体行にだけ課税区分を付ける。実際の会計ソフトの設定が決まったら見直す。
 */
const YAYOI_TAX: Record<string, string> = {
  SALES_10: '課税売上10%',
  SALES_8: '課税売上8%(軽)',
  PURCHASE_10: '課対仕入10%',
  PURCHASE_8: '課対仕入8%(軽)',
  NON_TAXABLE: '非課売上',
  OUT_OF_SCOPE: '対象外',
};

function yayoiTax(tc: string | null): string {
  return tc ? YAYOI_TAX[tc] ?? '対象外' : '対象外';
}

/**
 * 弥生会計の仕訳インポート形式（ヘッダーなし、25 列）。
 * 借方1行・貸方1行の仕訳は識別フラグ 2000（単一仕訳）。
 * それ以外は複合仕訳：1 行目 2110、中間 2100、最終行 2101。各行は借方か貸方の片側だけを埋める。
 */
export function yayoiCsvText(journals: CsvJournal[]): string {
  const out: string[] = [];
  for (const j of journals) {
    const date = j.entryDate.replace(/-/g, '/');
    const side = (l: CsvJournalLine | undefined) =>
      l
        ? [l.yayoiName ?? l.accountName, l.customerName ?? '', '', yayoiTax(l.taxCategory), l.amount, '']
        : ['', '', '', '', '', ''];
    const tail = (desc: string) => [desc, '', '', 0, '', '', '', '', 'no'];
    const debits = j.lines.filter((l) => l.side === 'DEBIT');
    const credits = j.lines.filter((l) => l.side === 'CREDIT');
    if (debits.length === 1 && credits.length === 1) {
      out.push(row(['2000', j.journalNo, '', date, ...side(debits[0]), ...side(credits[0]), ...tail(j.description)]));
      continue;
    }
    j.lines.forEach((l, i) => {
      const flag = i === 0 ? '2110' : i === j.lines.length - 1 ? '2101' : '2100';
      const desc = l.description ?? j.description;
      out.push(
        row([
          flag,
          j.journalNo,
          '',
          date,
          ...(l.side === 'DEBIT' ? side(l) : side(undefined)),
          ...(l.side === 'CREDIT' ? side(l) : side(undefined)),
          ...tail(desc),
        ]),
      );
    });
  }
  return out.map((l) => `${l}\r\n`).join('');
}

/** 弥生形式を Shift_JIS の Buffer にする */
export function yayoiCsv(journals: CsvJournal[]): Buffer {
  return iconv.encode(yayoiCsvText(journals), 'Shift_JIS');
}

export const GENERIC_HEADER = ['仕訳番号', '日付', '行番号', '貸借', '科目コード', '科目名', '金額', '税区分', '顧客コード', '案件番号', '摘要'];

/** 汎用形式（UTF-8 BOM 付き、ヘッダーあり、1 仕訳行 1 行） */
export function genericCsv(journals: CsvJournal[]): Buffer {
  const lines = [row(GENERIC_HEADER)];
  for (const j of journals) {
    for (const l of j.lines) {
      lines.push(
        row([
          j.journalNo,
          j.entryDate,
          l.lineNo,
          l.side === 'DEBIT' ? '借方' : '貸方',
          l.accountCode,
          l.accountName,
          l.amount,
          l.taxCategory ?? '',
          l.customerCode ?? '',
          l.caseNo ?? '',
          l.description ?? j.description,
        ]),
      );
    }
  }
  return Buffer.from(`﻿${lines.map((l) => `${l}\r\n`).join('')}`, 'utf8');
}
