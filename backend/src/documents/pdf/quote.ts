/**
 * 見積書 PDF（07_帳票設計.md §1）。原価・粗利は出さない。
 */
import type { CompanySetting, Prisma, PrismaClient, Quote, QuoteLine } from '@prisma/client';
import type { Content, TDocumentDefinitions } from 'pdfmake/interfaces.js';
import { renderPdf } from './base.js';

type Db = PrismaClient | Prisma.TransactionClient;

export interface QuotePdfData {
  quote: Quote & { lines: QuoteLine[] };
  company: CompanySetting | null;
  issuedByName: string;
  approvedByName: string | null;
}

const yen = (n: number) => `¥${n.toLocaleString('ja-JP')}`;
const num = (n: number) => n.toLocaleString('ja-JP');
const dateJa = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : '');

export function quoteFileName(q: Pick<Quote, 'quoteNo' | 'revision'>): string {
  return `見積書_${q.quoteNo}-${q.revision}.pdf`;
}

/** pdfmake の docDefinition を作る（テストで項目を確かめられるように分けている） */
export function buildQuoteDocDefinition(d: QuotePdfData): TDocumentDefinitions {
  const q = d.quote;
  const c = d.company;
  const approval =
    q.approvalStatus === 'APPROVED'
      ? `値引き承認：承認済み（${d.approvedByName ?? ''} ${dateJa(q.approvedAt)}）`
      : q.discountAmount > 0
        ? `値引き承認：${q.approvalStatus}`
        : '値引き承認：不要';

  const issuer: Content[] = [
    { text: c?.companyName ?? '', bold: true },
    ...(c?.postalCode || c?.address ? [{ text: `〒${c?.postalCode ?? ''} ${c?.address ?? ''}` }] : []),
    ...(c?.phone ? [{ text: `TEL ${c.phone}` }] : []),
    ...(c?.invoiceRegistrationNo ? [{ text: `登録番号 ${c.invoiceRegistrationNo}` }] : []),
    { text: `担当 ${d.issuedByName}` },
  ];

  const header = [
    { text: '品目', bold: true },
    { text: '仕様', bold: true },
    { text: '数量', bold: true, alignment: 'right' as const },
    { text: '単位', bold: true },
    { text: '単価（税抜）', bold: true, alignment: 'right' as const },
    { text: '金額（税抜）', bold: true, alignment: 'right' as const },
  ];
  const body = q.lines
    .slice()
    .sort((a, b) => a.lineNo - b.lineNo)
    .map((l) => [
      l.itemName,
      l.spec ?? '',
      { text: num(l.quantity), alignment: 'right' as const },
      l.unit,
      { text: num(l.unitPrice), alignment: 'right' as const },
      { text: num(l.amount), alignment: 'right' as const },
    ]);

  const totals: [string, string][] = [
    ['小計', yen(q.subtotal)],
    ['値引額（税抜）', q.discountAmount > 0 ? `-${yen(q.discountAmount)}` : yen(0)],
    ['税抜合計', yen(q.taxableAmount)],
    ['税率', `${q.taxRate}%`],
    ['消費税', yen(q.taxAmount)],
    ['税込合計', yen(q.totalAmount)],
  ];

  return {
    info: { title: `御見積書 ${q.quoteNo}-${q.revision}` },
    pageMargins: [40, 40, 40, 40],
    content: [
      { text: '御見積書', fontSize: 20, bold: true, alignment: 'center', margin: [0, 0, 0, 16] },
      {
        columns: [
          [
            { text: `${q.customerName} 御中`, fontSize: 14, bold: true, margin: [0, 0, 0, 8] },
            { text: `御見積金額（税込） ${yen(q.totalAmount)}`, fontSize: 13, bold: true },
          ],
          [
            { text: `見積番号 ${q.quoteNo}-${q.revision}`, alignment: 'right' },
            { text: `発行日 ${q.issueDate}`, alignment: 'right' },
            { text: `有効期限 ${q.validUntil}`, alignment: 'right' },
            { text: `回答納期 ${q.answeredDueDate}`, alignment: 'right' },
            { text: approval, alignment: 'right', fontSize: 8 },
            { stack: issuer, alignment: 'right', margin: [0, 8, 0, 0] },
          ],
        ],
        margin: [0, 0, 0, 16],
      },
      {
        table: { headerRows: 1, widths: ['*', '*', 50, 35, 70, 80], body: [header, ...body] },
        layout: 'lightHorizontalLines',
      },
      {
        table: { widths: ['*', 100], body: totals.map(([k, v]) => [{ text: k, alignment: 'right' }, { text: v, alignment: 'right' }]) },
        layout: 'noBorders',
        margin: [250, 12, 0, 0],
      },
      ...(q.note ? [{ text: '備考', bold: true, margin: [0, 16, 0, 4] } as Content, { text: q.note } as Content] : []),
    ],
  };
}

export async function loadQuotePdfData(db: Db, quoteId: number): Promise<QuotePdfData | null> {
  const quote = await db.quote.findUnique({ where: { id: quoteId }, include: { lines: true } });
  if (!quote) return null;
  const ids = [quote.issuedBy, quote.approvedBy].filter((x): x is number => x != null);
  const [company, users] = await Promise.all([
    db.companySetting.findUnique({ where: { id: 1 } }),
    db.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }),
  ]);
  const name = (id: number | null) => (id == null ? null : (users.find((u) => u.id === id)?.name ?? null));
  return { quote, company, issuedByName: name(quote.issuedBy) ?? '', approvedByName: name(quote.approvedBy) };
}

export async function renderQuotePdf(data: QuotePdfData): Promise<Buffer> {
  return renderPdf(buildQuoteDocDefinition(data));
}
