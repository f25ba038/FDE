import ExcelJS from 'exceljs';
import type { GeneralLedgerDto, JournalEntryDto, TrialBalanceDto } from '../../services/ledgerService.js';

/** 会計帳票の Excel（07_帳票設計.md §6）：仕訳帳・総勘定元帳・試算表 */

const YEN = '#,##0';

function sheet(title: string, sub: string, header: string[], widths: number[]) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'PrintLink';
  const ws = wb.addWorksheet(title);
  ws.addRow([title]).font = { bold: true, size: 14 };
  ws.addRow([sub]);
  ws.addRow([]);
  const h = ws.addRow(header);
  h.font = { bold: true };
  h.eachCell((c) => {
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEEEEEE' } };
  });
  widths.forEach((w, i) => {
    ws.getColumn(i + 1).width = w;
  });
  return { wb, ws };
}

async function toBuffer(wb: ExcelJS.Workbook): Promise<Buffer> {
  return Buffer.from(await wb.xlsx.writeBuffer());
}

function yenColumns(ws: ExcelJS.Worksheet, cols: number[]) {
  for (const c of cols) ws.getColumn(c).numFmt = YEN;
}

export async function journalXlsx(entries: JournalEntryDto[], from: string, to: string): Promise<Buffer> {
  const { wb, ws } = sheet('仕訳帳', `期間：${from} 〜 ${to}`, ['日付', '仕訳番号', '借方科目', '借方金額', '貸方科目', '貸方金額', '摘要'], [12, 14, 20, 14, 20, 14, 40]);
  for (const e of entries) {
    const debits = e.lines.filter((l) => l.side === 'DEBIT');
    const credits = e.lines.filter((l) => l.side === 'CREDIT');
    const n = Math.max(debits.length, credits.length);
    for (let i = 0; i < n; i++) {
      const d = debits[i];
      const c = credits[i];
      ws.addRow([
        i === 0 ? e.entryDate : null,
        i === 0 ? e.journalNo : null,
        d ? `${d.accountCode} ${d.accountName}` : null,
        d?.amount ?? null,
        c ? `${c.accountCode} ${c.accountName}` : null,
        c?.amount ?? null,
        i === 0 ? e.description : null,
      ]);
    }
  }
  yenColumns(ws, [4, 6]);
  return toBuffer(wb);
}

export async function generalLedgerXlsx(gl: GeneralLedgerDto): Promise<Buffer> {
  const { wb, ws } = sheet('総勘定元帳', `${gl.accountCode} ${gl.accountName}　期間：${gl.from} 〜 ${gl.to}`, ['日付', '仕訳番号', '相手科目', '摘要', '借方', '貸方', '残高'], [12, 14, 18, 40, 14, 14, 14]);
  ws.addRow([null, null, null, '前月繰越', null, null, gl.openingBalance]);
  for (const r of gl.rows) ws.addRow([r.entryDate, r.journalNo, r.counterAccountName, r.description, r.debit, r.credit, r.balance]);
  ws.addRow(['合計', null, null, null, gl.debitTotal, gl.creditTotal, gl.closingBalance]).font = { bold: true };
  yenColumns(ws, [5, 6, 7]);
  return toBuffer(wb);
}

export async function trialBalanceXlsx(tb: TrialBalanceDto): Promise<Buffer> {
  const { wb, ws } = sheet('残高試算表', `会計月：${tb.period}`, ['コード', '科目', '前月残高', '借方合計', '貸方合計', '当月残高'], [10, 20, 14, 14, 14, 14]);
  for (const r of tb.rows) ws.addRow([r.accountCode, r.accountName, r.openingBalance, r.debitTotal, r.creditTotal, r.closingBalance]);
  ws.addRow(['合計', null, null, tb.debitTotal, tb.creditTotal, null]).font = { bold: true };
  ws.addRow([]);
  ws.addRow(['貸借一致チェック', tb.isBalanced ? '一致' : '不一致']);
  yenColumns(ws, [3, 4, 5, 6]);
  return toBuffer(wb);
}
