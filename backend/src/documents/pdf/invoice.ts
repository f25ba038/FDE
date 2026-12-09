import type { Content, TableCell } from 'pdfmake/interfaces.js';
import { renderPdf } from './base.js';

/** 請求書 PDF の入力（07_帳票設計.md §5 インボイスの記載項目） */
export interface InvoicePdfInput {
  invoiceNo: string | null;
  issueDate: string;
  dueDate: string;
  periodFrom: string | null;
  periodTo: string | null;
  customerName: string;
  company: {
    companyName: string;
    postalCode: string | null;
    address: string | null;
    phone: string | null;
    bankAccountText: string | null;
  };
  registrationNo: string;
  subtotal: number;
  taxAmount: number;
  totalAmount: number;
  lines: { transactionDate: string; description: string; quantity: number; unit: string; amount: number; taxRate: number }[];
  taxSummaries: { taxRate: number; taxableAmount: number; taxAmount: number }[];
  note: string | null;
  draft?: boolean;
}

const yen = (n: number) => `¥${n.toLocaleString('ja-JP')}`;
const rateLabel = (r: number) => (r === 0 ? '非課税' : `${r}%`);
const right = (text: string): TableCell => ({ text, alignment: 'right' });

/** 請求書（A4縦・インボイス対応）の PDF を作る */
export async function renderInvoicePdf(inv: InvoicePdfInput): Promise<Buffer> {
  const c = inv.company;
  const lineRows: TableCell[][] = inv.lines.map((l) => [
    l.transactionDate,
    l.description + (l.taxRate === 8 ? ' ※' : ''),
    right(`${l.quantity.toLocaleString('ja-JP')}${l.unit}`),
    right(rateLabel(l.taxRate)),
    right(yen(l.amount)),
  ]);
  const taxRows: TableCell[][] = inv.taxSummaries.map((s) => [
    `${rateLabel(s.taxRate)} 対象`,
    right(yen(s.taxableAmount)),
    right(s.taxRate === 0 ? '-' : yen(s.taxAmount)),
  ]);

  const content: Content[] = [
    { text: inv.draft ? '請求書（下書き）' : '請求書', fontSize: 20, bold: true, alignment: 'center', margin: [0, 0, 0, 12] },
    {
      columns: [
        [
          { text: `${inv.customerName} 御中`, fontSize: 14, bold: true, margin: [0, 0, 0, 8] },
          { text: `ご請求金額（税込）  ${yen(inv.totalAmount)}`, fontSize: 14, bold: true },
          { text: `お支払期日  ${inv.dueDate}`, margin: [0, 4, 0, 0] },
          ...(inv.periodFrom && inv.periodTo ? [{ text: `対象期間  ${inv.periodFrom} 〜 ${inv.periodTo}` }] : []),
        ],
        [
          { text: `請求番号  ${inv.invoiceNo ?? '（未採番）'}`, alignment: 'right' },
          { text: `発行日  ${inv.issueDate}`, alignment: 'right' },
          { text: c.companyName, bold: true, alignment: 'right', margin: [0, 8, 0, 0] },
          { text: [c.postalCode ? `〒${c.postalCode} ` : '', c.address ?? ''].join(''), alignment: 'right' },
          ...(c.phone ? [{ text: `TEL ${c.phone}`, alignment: 'right' as const }] : []),
          { text: `登録番号  ${inv.registrationNo}`, alignment: 'right' },
        ],
      ],
    },
    {
      margin: [0, 16, 0, 0],
      table: {
        headerRows: 1,
        widths: [65, '*', 60, 40, 70],
        body: [['取引日', '品名・内容', '数量', '税率', '金額（税抜）'].map((t) => ({ text: t, bold: true })), ...lineRows],
      },
      layout: 'lightHorizontalLines',
    },
    {
      margin: [0, 12, 0, 0],
      columns: [
        { width: '*', text: inv.lines.some((l) => l.taxRate === 8) ? '※は軽減税率（8%）対象' : '' },
        {
          width: 260,
          table: {
            widths: ['*', 80, 70],
            body: [
              [{ text: '税率区分', bold: true }, { text: '税抜合計', bold: true }, { text: '消費税額', bold: true }],
              ...taxRows,
              ['合計', right(yen(inv.subtotal)), right(yen(inv.taxAmount))],
              [{ text: '請求金額（税込）', bold: true }, { text: '', border: [false, false, false, false] }, right(yen(inv.totalAmount))],
            ],
          },
        },
      ],
    },
    ...(c.bankAccountText ? [{ text: `お振込先：${c.bankAccountText}`, margin: [0, 16, 0, 0] as [number, number, number, number] }] : []),
    ...(inv.note ? [{ text: `備考：${inv.note}`, margin: [0, 8, 0, 0] as [number, number, number, number] }] : []),
  ];
  return renderPdf({ content, info: { title: `請求書 ${inv.invoiceNo ?? ''}` } });
}
