import type { Content, TableCell, TDocumentDefinitions } from 'pdfmake/interfaces.js';
import type { GeneralLedgerDto, JournalEntryDto, TrialBalanceDto } from '../../services/ledgerService.js';
import { renderPdf } from './base.js';

/** 会計帳票の PDF（07_帳票設計.md §6）：仕訳帳・総勘定元帳・試算表 */

const yen = (n: number) => n.toLocaleString('ja-JP');
const num = (n: number | ''): TableCell => ({ text: n === '' ? '' : yen(n), alignment: 'right' });
const head = (labels: string[]): TableCell[] => labels.map((t) => ({ text: t, bold: true, fillColor: '#eeeeee' }));

function doc(title: string, sub: string, table: Content, extra: Content[] = []): TDocumentDefinitions {
  return {
    pageOrientation: 'landscape',
    pageMargins: [30, 30, 30, 30],
    defaultStyle: { fontSize: 8 },
    content: [{ text: title, fontSize: 16, bold: true }, { text: sub, margin: [0, 2, 0, 8] }, table, ...extra],
    footer: (page, pages) => ({ text: `${page} / ${pages}`, alignment: 'center', fontSize: 8 }),
  };
}

export async function journalPdf(entries: JournalEntryDto[], from: string, to: string): Promise<Buffer> {
  const body: TableCell[][] = [head(['日付', '仕訳番号', '借方科目', '借方金額', '貸方科目', '貸方金額', '摘要'])];
  for (const e of entries) {
    const debits = e.lines.filter((l) => l.side === 'DEBIT');
    const credits = e.lines.filter((l) => l.side === 'CREDIT');
    const n = Math.max(debits.length, credits.length);
    for (let i = 0; i < n; i++) {
      const d = debits[i];
      const c = credits[i];
      body.push([
        i === 0 ? e.entryDate : '',
        i === 0 ? e.journalNo : '',
        d ? `${d.accountCode} ${d.accountName}` : '',
        num(d ? d.amount : ''),
        c ? `${c.accountCode} ${c.accountName}` : '',
        num(c ? c.amount : ''),
        i === 0 ? e.description : '',
      ]);
    }
  }
  const table: Content = { table: { headerRows: 1, widths: [55, 70, '*', 60, '*', 60, '*'], body }, layout: 'lightHorizontalLines' };
  return renderPdf(doc('仕訳帳', `期間：${from} 〜 ${to}`, table));
}

export async function generalLedgerPdf(gl: GeneralLedgerDto): Promise<Buffer> {
  const body: TableCell[][] = [
    head(['日付', '仕訳番号', '相手科目', '摘要', '借方', '貸方', '残高']),
    ['', '', '', '前月繰越', num(''), num(''), num(gl.openingBalance)],
    ...gl.rows.map((r): TableCell[] => [r.entryDate, r.journalNo, r.counterAccountName, r.description, num(r.debit), num(r.credit), num(r.balance)]),
    [{ text: '合計', bold: true }, '', '', '', num(gl.debitTotal), num(gl.creditTotal), num(gl.closingBalance)],
  ];
  const table: Content = { table: { headerRows: 1, widths: [55, 70, 80, '*', 60, 60, 70], body }, layout: 'lightHorizontalLines' };
  return renderPdf(doc('総勘定元帳', `${gl.accountCode} ${gl.accountName}　期間：${gl.from} 〜 ${gl.to}`, table));
}

export async function trialBalancePdf(tb: TrialBalanceDto): Promise<Buffer> {
  const body: TableCell[][] = [
    head(['コード', '科目', '前月残高', '借方合計', '貸方合計', '当月残高']),
    ...tb.rows.map((r): TableCell[] => [r.accountCode, r.accountName, num(r.openingBalance), num(r.debitTotal), num(r.creditTotal), num(r.closingBalance)]),
    [{ text: '合計', bold: true }, '', '', num(tb.debitTotal), num(tb.creditTotal), ''],
  ];
  const table: Content = { table: { headerRows: 1, widths: [50, '*', 80, 80, 80, 80], body }, layout: 'lightHorizontalLines' };
  const check: Content = {
    text: `貸借一致チェック：${tb.isBalanced ? '一致' : '不一致'}（借方 ${yen(tb.debitTotal)} / 貸方 ${yen(tb.creditTotal)}）`,
    margin: [0, 8, 0, 0],
    bold: true,
    color: tb.isBalanced ? 'black' : 'red',
  };
  return renderPdf(doc('残高試算表', `会計月：${tb.period}`, table, [check]));
}
