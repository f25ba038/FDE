import type { Prisma, PrismaClient } from '@prisma/client';
import {
  DEFAULT_BILLING_TERMS,
  dueDate as calcDueDate,
  closingDateFor,
  billingPeriod,
  planMonthlyInvoice,
  BillingRuleError,
  type BillingMode,
  type BillingTerms,
} from '../domain/billing.js';
import { invoiceAdjustJournal, reversalJournal } from '../domain/journalRules.js';
import { calculateInvoiceTotals, invoiceTaxDifference } from '../domain/tax.js';
import { renderInvoicePdf } from '../documents/pdf/invoice.js';
import { fromBusinessDate, toBusinessDate } from '../lib/date.js';
import { AppError } from '../plugins/errorHandler.js';
import { changeStatus, type Actor } from './caseService.js';
import { readDocument, saveDocument } from './documentService.js';
import { postJournal } from './journalService.js';
import { notify } from './notificationService.js';
import { nextNumber } from './numberingService.js';

type Db = PrismaClient | Prisma.TransactionClient;

/** 有効な請求（入金待ち・入金済み） */
export const OPEN_INVOICE_STATUSES = ['ISSUED', 'PARTIALLY_PAID'];
const ISSUED_STATUSES = ['ISSUED', 'PARTIALLY_PAID', 'PAID'];

// ---------------------------------------------------------------- DTO

const saleInclude = {
  shipment: { select: { shipmentNo: true } },
  order: { select: { orderNo: true } },
  customer: { select: { name: true } },
  invoiceLines: { where: { invoice: { status: { not: 'CANCELLED' } } }, include: { invoice: { select: { id: true, invoiceNo: true } } } },
} satisfies Prisma.SaleInclude;
type SaleRow = Prisma.SaleGetPayload<{ include: typeof saleInclude }>;

export function toSale(s: SaleRow) {
  const inv = s.invoiceLines[0]?.invoice ?? null;
  return {
    id: s.id,
    shipmentId: s.shipmentId,
    shipmentNo: s.shipment.shipmentNo,
    orderId: s.orderId,
    orderNo: s.order.orderNo,
    caseId: s.caseId,
    customerId: s.customerId,
    customerName: s.customer.name,
    salesDate: s.salesDate,
    description: s.description,
    quantity: s.quantity,
    amount: s.amount,
    taxRate: s.taxRate,
    taxAmount: s.taxAmount,
    status: s.status,
    invoiceId: inv?.id ?? null,
    invoiceNo: inv?.invoiceNo ?? null,
  };
}

type InvoiceBase = {
  id: number;
  invoiceNo: string | null;
  customerId: number;
  customerName: string;
  billingType: string;
  issueDate: string;
  dueDate: string;
  status: string;
  totalAmount: number;
  paidAmount: number;
};

export function toInvoiceSummary(i: InvoiceBase, today: string = toBusinessDate()) {
  const balance = i.status === 'CANCELLED' || i.status === 'DRAFT' ? 0 : i.totalAmount - i.paidAmount;
  return {
    id: i.id,
    invoiceNo: i.invoiceNo,
    customerId: i.customerId,
    customerName: i.customerName,
    billingType: i.billingType,
    issueDate: i.issueDate,
    dueDate: i.dueDate,
    status: i.status,
    totalAmount: i.totalAmount,
    paidAmount: i.paidAmount,
    balance,
    isOverdue: OPEN_INVOICE_STATUSES.includes(i.status) && balance > 0 && i.dueDate < today,
  };
}

const invoiceInclude = {
  lines: { orderBy: { lineNo: 'asc' as const } },
  taxSummaries: { orderBy: { taxRate: 'desc' as const } },
} satisfies Prisma.InvoiceInclude;
type InvoiceRow = Prisma.InvoiceGetPayload<{ include: typeof invoiceInclude }>;

export function toInvoice(i: InvoiceRow) {
  return {
    ...toInvoiceSummary(i),
    periodFrom: i.periodFrom,
    periodTo: i.periodTo,
    registrationNo: i.registrationNo,
    subtotal: i.subtotal,
    taxAmount: i.taxAmount,
    lines: i.lines.map((l) => ({
      lineNo: l.lineNo,
      saleId: l.saleId,
      transactionDate: l.transactionDate,
      description: l.description,
      quantity: l.quantity,
      unit: l.unit,
      amount: l.amount,
      taxRate: l.taxRate,
    })),
    taxSummaries: i.taxSummaries.map((s) => ({ taxRate: s.taxRate, taxableAmount: s.taxableAmount, taxAmount: s.taxAmount })),
    issuedAt: i.issuedAt,
    sentAt: i.sentAt,
    cancelledReason: i.cancelledReason,
    note: i.note,
    version: i.version,
  };
}

async function loadInvoice(db: Db, id: number): Promise<InvoiceRow> {
  const inv = await db.invoice.findUnique({ where: { id }, include: invoiceInclude });
  if (!inv) throw new AppError('NOT_FOUND', '請求書が見つかりません。');
  return inv;
}

export async function getInvoice(db: Db, id: number) {
  return toInvoice(await loadInvoice(db, id));
}

// ---------------------------------------------------------------- 売上・請求候補

export interface SalesQuery {
  customerId?: number;
  invoiced?: boolean;
  from?: string;
  to?: string;
  page: number;
  pageSize: number;
}

const invoicedWhere: Prisma.SaleWhereInput = { invoiceLines: { some: { invoice: { status: { not: 'CANCELLED' } } } } };
const uninvoicedWhere: Prisma.SaleWhereInput = { invoiceLines: { none: { invoice: { status: { not: 'CANCELLED' } } } } };

export async function listSales(db: Db, q: SalesQuery) {
  const and: Prisma.SaleWhereInput[] = [];
  if (q.customerId) and.push({ customerId: q.customerId });
  if (q.invoiced === true) and.push(invoicedWhere);
  if (q.invoiced === false) and.push({ status: 'ACTIVE' }, uninvoicedWhere);
  if (q.from) and.push({ salesDate: { gte: q.from } });
  if (q.to) and.push({ salesDate: { lte: q.to } });
  const where: Prisma.SaleWhereInput = { AND: and };
  const [total, rows] = await Promise.all([
    db.sale.count({ where }),
    db.sale.findMany({
      where,
      include: saleInclude,
      orderBy: [{ salesDate: 'desc' }, { id: 'desc' }],
      skip: (q.page - 1) * q.pageSize,
      take: q.pageSize,
    }),
  ]);
  return { items: rows.map(toSale), total, page: q.page, pageSize: q.pageSize };
}

function termsOf(c: { billingMode: string; closingDay: number; paymentMonthOffset: number; paymentDay: number }): BillingTerms {
  return {
    billingMode: (c.billingMode as BillingMode) ?? DEFAULT_BILLING_TERMS.billingMode,
    closingDay: c.closingDay,
    paymentMonthOffset: c.paymentMonthOffset,
    paymentDay: c.paymentDay,
  };
}

/** 請求候補：顧客ごとの未請求売上。締め日まとめは最も古い売上の締め期間を示す。締め日を過ぎたものを先に。 */
export async function listBillingCandidates(db: Db, asOf: string = toBusinessDate()) {
  const sales = await db.sale.findMany({
    where: { status: 'ACTIVE', ...uninvoicedWhere },
    include: { ...saleInclude, customer: true },
    orderBy: [{ salesDate: 'asc' }, { id: 'asc' }],
  });
  const byCustomer = new Map<number, typeof sales>();
  for (const s of sales) byCustomer.set(s.customerId, [...(byCustomer.get(s.customerId) ?? []), s]);
  const items = [...byCustomer.values()].map((list) => {
    const c = list[0]!.customer;
    const terms = termsOf(c);
    let closingDate: string | null = null;
    let periodFrom: string | null = null;
    let periodTo: string | null = null;
    let target = list;
    if (terms.billingMode === 'MONTHLY') {
      closingDate = closingDateFor(list[0]!.salesDate, terms.closingDay);
      const p = billingPeriod(closingDate, terms.closingDay);
      periodFrom = p.start;
      periodTo = p.end;
      target = list.filter((s) => s.salesDate >= p.start && s.salesDate <= p.end);
    }
    const isClosingPassed = closingDate ? closingDate < asOf : true;
    return {
      customerId: c.id,
      customerName: c.name,
      billingMode: terms.billingMode,
      closingDate,
      periodFrom,
      periodTo,
      isClosingPassed,
      uninvoicedSalesCount: target.length,
      uninvoicedAmount: target.reduce((s, x) => s + x.amount, 0),
      sales: target.map((s) => toSale({ ...s, customer: { name: c.name } })),
    };
  });
  items.sort((a, b) => Number(b.isClosingPassed) - Number(a.isClosingPassed) || a.customerId - b.customerId);
  return { items };
}

// ---------------------------------------------------------------- 請求書

export interface InvoiceListQuery {
  status?: string[];
  customerId?: number;
  overdue?: boolean;
  page: number;
  pageSize: number;
}

export async function listInvoices(db: Db, q: InvoiceListQuery) {
  const today = toBusinessDate();
  const where: Prisma.InvoiceWhereInput = {
    ...(q.status?.length ? { status: { in: q.status } } : {}),
    ...(q.customerId ? { customerId: q.customerId } : {}),
    ...(q.overdue ? { status: { in: OPEN_INVOICE_STATUSES }, dueDate: { lt: today } } : {}),
  };
  const [total, rows] = await Promise.all([
    db.invoice.count({ where }),
    db.invoice.findMany({
      where,
      orderBy: [{ issueDate: 'desc' }, { id: 'desc' }],
      skip: (q.page - 1) * q.pageSize,
      take: q.pageSize,
    }),
  ]);
  return { items: rows.map((r) => toInvoiceSummary(r, today)), total, page: q.page, pageSize: q.pageSize };
}

export interface InvoiceCreateInput {
  billingType: BillingMode;
  customerId: number;
  issueDate: string;
  saleIds?: number[];
  closingDate?: string;
  note?: string;
}

type SaleForLine = { id: number; salesDate: string; description: string; quantity: number; amount: number; taxRate: number };

function linesData(sales: SaleForLine[]) {
  return sales.map((s, i) => ({
    saleId: s.id,
    lineNo: i + 1,
    transactionDate: s.salesDate,
    description: s.description,
    quantity: s.quantity,
    unit: '部',
    amount: s.amount,
    taxRate: s.taxRate,
  }));
}

function totalsData(sales: SaleForLine[]) {
  const t = calculateInvoiceTotals(sales.map((s) => ({ amount: s.amount, taxRate: s.taxRate })));
  return { totals: t, summaries: t.summaries.map((s) => ({ taxRate: s.taxRate, taxableAmount: s.taxableAmount, taxAmount: s.taxAmount })) };
}

function wrapRule<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof BillingRuleError) throw new AppError('BUSINESS_RULE', e.message);
    throw e;
  }
}

/** 請求書の下書きを作る。saleIds 指定＝出荷ごと（指定売上）、customerId＋closingDate＝締め日まとめ */
export async function createInvoice(prisma: PrismaClient, input: InvoiceCreateInput, actor: Actor) {
  return prisma.$transaction(async (tx) => {
    const customer = await tx.customer.findUnique({ where: { id: input.customerId } });
    if (!customer) throw new AppError('NOT_FOUND', '顧客が見つかりません。');
    const terms = termsOf(customer);
    const uninvoiced = await tx.sale.findMany({
      where: { customerId: customer.id, status: 'ACTIVE', ...uninvoicedWhere },
      orderBy: [{ salesDate: 'asc' }, { id: 'asc' }],
    });

    let targets: typeof uninvoiced;
    let periodFrom: string | null = null;
    let periodTo: string | null = null;
    let due: string;
    if (input.saleIds?.length) {
      const ids = [...new Set(input.saleIds)];
      targets = uninvoiced.filter((s) => ids.includes(s.id));
      if (targets.length !== ids.length) {
        throw new AppError('BUSINESS_RULE', '指定した売上に、この顧客の未請求の売上でないもの（請求済み・取消済みを含む）があります。');
      }
      if (targets.some((s) => s.salesDate > input.issueDate)) {
        throw new AppError('BUSINESS_RULE', '売上日より前の発行日では請求できません。');
      }
      periodFrom = targets[0]!.salesDate;
      periodTo = targets[targets.length - 1]!.salesDate;
      due = wrapRule(() =>
        input.billingType === 'MONTHLY' && input.closingDate
          ? calcDueDate(input.closingDate, terms.paymentMonthOffset, terms.paymentDay)
          : calcDueDate(input.issueDate, terms.paymentMonthOffset, terms.paymentDay),
      );
    } else if (input.closingDate) {
      const plan = wrapRule(() =>
        planMonthlyInvoice(
          uninvoiced.map((s) => ({ id: s.id, saleDate: s.salesDate, amount: s.amount, taxRate: s.taxRate, invoiced: false })),
          input.closingDate!,
          terms,
        ),
      );
      if (!plan) throw new AppError('BUSINESS_RULE', 'この締め期間に未請求の売上がありません。');
      targets = uninvoiced.filter((s) => plan.saleIds.includes(s.id));
      periodFrom = plan.period.start;
      periodTo = plan.period.end;
      due = plan.dueDate;
    } else {
      throw new AppError('VALIDATION_ERROR', 'saleIds または closingDate を指定してください。', [
        { field: 'saleIds', message: 'saleIds または closingDate が必要です。' },
      ]);
    }

    const company = await tx.companySetting.findUnique({ where: { id: 1 } });
    const { totals, summaries } = totalsData(targets);
    const created = await tx.invoice.create({
      data: {
        customerId: customer.id,
        billingType: input.billingType,
        periodFrom,
        periodTo,
        issueDate: input.issueDate,
        dueDate: due,
        status: 'DRAFT',
        customerName: customer.name,
        registrationNo: company?.invoiceRegistrationNo ?? '',
        subtotal: totals.totalExclTax,
        taxAmount: totals.totalTax,
        totalAmount: totals.totalInclTax,
        note: input.note ?? null,
        createdBy: actor.id,
        updatedBy: actor.id,
        lines: { create: linesData(targets) },
        taxSummaries: { create: summaries },
      },
    });
    return getInvoice(tx, created.id);
  });
}

export interface InvoiceUpdateInput {
  version: number;
  issueDate?: string;
  excludeSaleIds?: number[];
  note?: string | null;
}

function assertDraft(inv: { status: string }) {
  if (inv.status !== 'DRAFT') throw new AppError('INVALID_STATE', '下書きの請求書だけ変更できます。');
}

/** 下書きの発行日・備考・明細（売上）の除外 */
export async function updateInvoice(prisma: PrismaClient, id: number, input: InvoiceUpdateInput, actor: Actor) {
  return prisma.$transaction(async (tx) => {
    const inv = await loadInvoice(tx, id);
    if (inv.version !== input.version) throw new AppError('CONFLICT');
    assertDraft(inv);
    const data: Prisma.InvoiceUncheckedUpdateManyInput = { updatedBy: actor.id, version: { increment: 1 } };
    if (input.note !== undefined) data.note = input.note;
    if (input.issueDate) {
      if (inv.lines.some((l) => l.transactionDate > input.issueDate!)) {
        throw new AppError('BUSINESS_RULE', '売上日より前の発行日にはできません。');
      }
      data.issueDate = input.issueDate;
      if (inv.billingType === 'PER_SHIPMENT') {
        const c = await tx.customer.findUniqueOrThrow({ where: { id: inv.customerId } });
        data.dueDate = wrapRule(() => calcDueDate(input.issueDate!, c.paymentMonthOffset, c.paymentDay));
      }
    }
    if (input.excludeSaleIds?.length) {
      const keep = inv.lines.filter((l) => !input.excludeSaleIds!.includes(l.saleId));
      if (keep.length === 0) throw new AppError('BUSINESS_RULE', '明細をすべて除外することはできません。下書きを削除してください。');
      const sales = keep.map((l) => ({
        id: l.saleId,
        salesDate: l.transactionDate,
        description: l.description,
        quantity: l.quantity,
        amount: l.amount,
        taxRate: l.taxRate,
      }));
      const { totals, summaries } = totalsData(sales);
      await tx.invoiceLine.deleteMany({ where: { invoiceId: id } });
      await tx.invoiceTaxSummary.deleteMany({ where: { invoiceId: id } });
      await tx.invoiceLine.createMany({ data: linesData(sales).map((l) => ({ ...l, invoiceId: id })) });
      await tx.invoiceTaxSummary.createMany({ data: summaries.map((s) => ({ ...s, invoiceId: id })) });
      data.subtotal = totals.totalExclTax;
      data.taxAmount = totals.totalTax;
      data.totalAmount = totals.totalInclTax;
    }
    const res = await tx.invoice.updateMany({ where: { id, version: input.version }, data });
    if (res.count === 0) throw new AppError('CONFLICT');
    return getInvoice(tx, id);
  });
}

export async function deleteInvoice(prisma: PrismaClient, id: number) {
  await prisma.$transaction(async (tx) => {
    const inv = await loadInvoice(tx, id);
    assertDraft(inv);
    await tx.invoice.delete({ where: { id } });
  });
}

/**
 * 案件の状態を請求・入金に合わせる（T09/T10/T11/T12）。
 * - SHIPPED で、案件の有効な売上がすべて発行済みの請求書に載った → INVOICED（T09）
 * - INVOICED で、それらの請求書がすべて入金済み（PAID）→ COMPLETED（T10）
 * - INVOICED で、発行済みの請求書に載っていない売上がある → SHIPPED（T11）
 * - COMPLETED で、未入金の請求書がある → INVOICED（T12）
 */
export async function syncCaseStatuses(tx: Prisma.TransactionClient, caseIds: number[], actor: Actor) {
  for (const caseId of [...new Set(caseIds)]) {
    const c = await tx.case.findUnique({ where: { id: caseId } });
    if (!c) continue;
    const sales = await tx.sale.findMany({
      where: { caseId, status: 'ACTIVE' },
      include: { invoiceLines: { include: { invoice: { select: { status: true } } } } },
    });
    const statusOf = (s: (typeof sales)[number]) =>
      s.invoiceLines.map((l) => l.invoice.status).find((st) => ISSUED_STATUSES.includes(st)) ?? null;
    const allIssued = sales.length > 0 && sales.every((s) => statusOf(s) !== null);
    const allPaid = allIssued && sales.every((s) => statusOf(s) === 'PAID');
    let next: 'INVOICED' | 'COMPLETED' | 'SHIPPED' | null = null;
    if (c.status === 'SHIPPED' && allIssued) next = 'INVOICED';
    else if (c.status === 'INVOICED' && allPaid) next = 'COMPLETED';
    else if (c.status === 'INVOICED' && !allIssued) next = 'SHIPPED';
    else if (c.status === 'COMPLETED' && !allPaid) next = 'INVOICED';
    if (!next) continue;
    await changeStatus(tx, c, next, actor);
    if (c.status === 'SHIPPED' && allPaid) {
      const after = await tx.case.findUniqueOrThrow({ where: { id: caseId } });
      await changeStatus(tx, after, 'COMPLETED', actor);
    }
  }
}

async function caseIdsOfInvoice(tx: Prisma.TransactionClient, invoiceId: number): Promise<number[]> {
  const lines = await tx.invoiceLine.findMany({ where: { invoiceId }, include: { sale: { select: { caseId: true } } } });
  return lines.map((l) => l.sale.caseId);
}

async function buildPdf(db: Db, inv: InvoiceRow, draft: boolean): Promise<Buffer> {
  const company = await db.companySetting.findUnique({ where: { id: 1 } });
  return renderInvoicePdf({
    ...inv,
    company: {
      companyName: company?.companyName ?? '',
      postalCode: company?.postalCode ?? null,
      address: company?.address ?? null,
      phone: company?.phone ?? null,
      bankAccountText: company?.bankAccountText ?? null,
    },
    draft,
  });
}

/**
 * 発行（T09）：請求番号の採番、税率ごとの税額（下書き作成時に計算済み）、差額の調整仕訳 J3、PDF 生成、通知。
 * PDF の生成は時間がかかるため、トランザクション確定後に行う。
 */
export async function issueInvoice(prisma: PrismaClient, id: number, version: number, actor: Actor) {
  await prisma.$transaction(async (tx) => {
    const inv = await loadInvoice(tx, id);
    if (inv.version !== version) throw new AppError('CONFLICT');
    assertDraft(inv);
    if (!inv.registrationNo) throw new AppError('BUSINESS_RULE', '自社の適格請求書発行事業者の登録番号が未設定です。');
    const saleIds = inv.lines.map((l) => l.saleId);
    const sales = await tx.sale.findMany({ where: { id: { in: saleIds } } });
    if (sales.some((s) => s.status !== 'ACTIVE')) throw new AppError('BUSINESS_RULE', '取消済みの売上が含まれています。');
    const dup = await tx.invoiceLine.count({
      where: { saleId: { in: saleIds }, invoiceId: { not: id }, invoice: { status: { not: 'CANCELLED' } } },
    });
    if (dup > 0) throw new AppError('BUSINESS_RULE', '別の請求書に載っている売上が含まれています（二重請求）。');

    const invoiceNo = await nextNumber(tx, 'I', fromBusinessDate(inv.issueDate));
    const d = invoiceTaxDifference(
      inv.taxAmount,
      sales.map((s) => s.taxAmount),
    );
    const adj = invoiceAdjustJournal(d);
    let adjustmentJournalEntryId: number | null = null;
    if (adj) {
      const je = await postJournal(tx, {
        date: inv.issueDate,
        sourceType: 'INVOICE_ADJUST',
        sourceId: id,
        description: `請求書 ${invoiceNo} 消費税端数調整`,
        lines: adj.lines.map((l) => ({ ...l, customerId: l.accountCode === '1130' ? inv.customerId : undefined })),
      });
      adjustmentJournalEntryId = je.id;
    }
    const res = await tx.invoice.updateMany({
      where: { id, version },
      data: {
        invoiceNo,
        status: 'ISSUED',
        issuedAt: new Date(),
        adjustmentJournalEntryId,
        updatedBy: actor.id,
        version: { increment: 1 },
      },
    });
    if (res.count === 0) throw new AppError('CONFLICT');
    await syncCaseStatuses(tx, sales.map((s) => s.caseId), actor);
  });

  const issued = await loadInvoice(prisma, id);
  const pdf = await buildPdf(prisma, issued, false);
  const doc = await saveDocument(prisma, {
    docType: 'INVOICE',
    fileName: `請求書_${issued.invoiceNo}.pdf`,
    content: pdf,
    generatedBy: actor.id,
  });
  await prisma.invoice.update({ where: { id }, data: { documentId: doc.id } });
  await notify(prisma, {
    event: 'INVOICE_ISSUED',
    customerId: issued.customerId,
    roles: ['ACCOUNTING'],
    title: `請求書 ${issued.invoiceNo} を発行しました`,
    body: `${issued.customerName} 御中　ご請求金額 ${issued.totalAmount.toLocaleString('ja-JP')} 円（お支払期日 ${issued.dueDate}）`,
    linkPath: `/invoices/${id}`,
    portalLinkPath: `/portal/invoices/${id}`,
  });
  return getInvoice(prisma, id);
}

/** 発行済みの請求書の PDF を documents に保存したものを返す（発行時に保存できていなければここで作る） */
async function ensureInvoiceDocument(db: Db, inv: InvoiceRow, actorId: number | null): Promise<number> {
  if (inv.documentId != null) return inv.documentId;
  const doc = await saveDocument(db, {
    docType: 'INVOICE',
    fileName: `請求書_${inv.invoiceNo}.pdf`,
    content: await buildPdf(db, inv, false),
    generatedBy: actorId,
  });
  await db.invoice.update({ where: { id: inv.id }, data: { documentId: doc.id } });
  return doc.id;
}

/** 送付：送付日時を記録し、顧客ユーザーへ請求書 PDF を添付したメール通知を積む */
export async function sendInvoice(prisma: PrismaClient, id: number, version: number, actor: Actor) {
  const inv = await loadInvoice(prisma, id);
  if (inv.version !== version) throw new AppError('CONFLICT');
  if (!ISSUED_STATUSES.includes(inv.status)) throw new AppError('INVALID_STATE', '発行済みの請求書だけ送付できます。');
  const documentId = await ensureInvoiceDocument(prisma, inv, actor.id);
  await prisma.$transaction(async (tx) => {
    const res = await tx.invoice.updateMany({
      where: { id, version },
      data: { sentAt: new Date(), updatedBy: actor.id, version: { increment: 1 } },
    });
    if (res.count === 0) throw new AppError('CONFLICT');
    await notify(tx, {
      event: 'INVOICE_SENT',
      customerId: inv.customerId,
      title: `請求書 ${inv.invoiceNo} をお送りしました`,
      body: `${inv.customerName} 御中　ご請求金額 ${inv.totalAmount.toLocaleString('ja-JP')} 円（お支払期日 ${inv.dueDate}）`,
      linkPath: `/invoices/${id}`,
      portalLinkPath: `/portal/invoices/${id}`,
      documentIds: [documentId],
    });
  });
  return getInvoice(prisma, id);
}

// ---------------------------------------------------------------- 顧客向け（/portal/invoices）

/** 顧客に見せる請求書の状態（発行済み以降。下書き・取消は見せない） */
const PORTAL_INVOICE_STATUSES = ['ISSUED', 'PARTIALLY_PAID', 'PAID'];

function paidStatusOf(i: { status: string; totalAmount: number; paidAmount: number }): 'UNPAID' | 'PARTIALLY_PAID' | 'PAID' {
  if (i.status === 'PAID' || i.paidAmount >= i.totalAmount) return 'PAID';
  return i.paidAmount > 0 ? 'PARTIALLY_PAID' : 'UNPAID';
}

function toPortalInvoiceSummary(i: {
  id: number;
  invoiceNo: string | null;
  issueDate: string;
  dueDate: string;
  totalAmount: number;
  paidAmount: number;
  status: string;
  sentAt: Date | null;
}) {
  return {
    id: i.id,
    invoiceNo: i.invoiceNo ?? '',
    issueDate: i.issueDate,
    dueDate: i.dueDate,
    totalAmount: i.totalAmount,
    paidAmount: i.paidAmount,
    balance: i.totalAmount - i.paidAmount,
    paidStatus: paidStatusOf(i),
    sentAt: i.sentAt?.toISOString() ?? null,
  };
}

/** 顧客の請求書（customerId はセッションの値。他社・下書き・取消は 404） */
async function loadPortalInvoice(db: Db, customerId: number, id: number) {
  const inv = await db.invoice.findFirst({
    where: { id, customerId, status: { in: PORTAL_INVOICE_STATUSES } },
    include: invoiceInclude,
  });
  if (!inv) throw new AppError('NOT_FOUND', '請求書が見つかりません。');
  return inv;
}

export async function listPortalInvoices(db: Db, customerId: number, q: { page: number; pageSize: number }) {
  const where: Prisma.InvoiceWhereInput = { customerId, status: { in: PORTAL_INVOICE_STATUSES } };
  const [total, rows] = await Promise.all([
    db.invoice.count({ where }),
    db.invoice.findMany({
      where,
      orderBy: [{ issueDate: 'desc' }, { id: 'desc' }],
      skip: (q.page - 1) * q.pageSize,
      take: q.pageSize,
    }),
  ]);
  return { items: rows.map(toPortalInvoiceSummary), total, page: q.page, pageSize: q.pageSize };
}

export async function getPortalInvoice(db: Db, customerId: number, id: number) {
  const i = await loadPortalInvoice(db, customerId, id);
  return {
    ...toPortalInvoiceSummary(i),
    customerName: i.customerName,
    registrationNo: i.registrationNo,
    billingType: i.billingType,
    periodFrom: i.periodFrom,
    periodTo: i.periodTo,
    subtotal: i.subtotal,
    taxAmount: i.taxAmount,
    lines: i.lines.map((l) => ({
      lineNo: l.lineNo,
      transactionDate: l.transactionDate,
      description: l.description,
      quantity: l.quantity,
      unit: l.unit,
      amount: l.amount,
      taxRate: l.taxRate,
    })),
    taxSummaries: i.taxSummaries.map((s) => ({ taxRate: s.taxRate, taxableAmount: s.taxableAmount, taxAmount: s.taxAmount })),
  };
}

/** 顧客向けの請求書 PDF（自社の発行済み以降だけ。発行時に保存したファイル） */
export async function getPortalInvoicePdf(prisma: PrismaClient, customerId: number, id: number) {
  await loadPortalInvoice(prisma, customerId, id);
  return getInvoicePdf(prisma, id);
}

/** 取消（T11）：消込がないこと。J3 があれば逆仕訳。売上は未請求に戻る。 */
export async function cancelInvoice(prisma: PrismaClient, id: number, input: { version: number; reason: string }, actor: Actor) {
  return prisma.$transaction(async (tx) => {
    const inv = await loadInvoice(tx, id);
    if (inv.version !== input.version) throw new AppError('CONFLICT');
    if (inv.status !== 'ISSUED') {
      throw new AppError('INVALID_STATE', '発行済みで入金のない請求書だけ取り消せます（下書きは削除してください）。');
    }
    const allocs = await tx.paymentAllocation.count({ where: { invoiceId: id } });
    if (allocs > 0 || inv.paidAmount > 0) throw new AppError('BUSINESS_RULE', '消込のある請求書は取り消せません。先に消込を取り消してください。');
    const today = toBusinessDate();
    if (inv.adjustmentJournalEntryId) {
      const orig = await tx.journalEntry.findUniqueOrThrow({
        where: { id: inv.adjustmentJournalEntryId },
        include: { lines: { include: { account: true } } },
      });
      const rev = reversalJournal(orig.lines.map((l) => ({ side: l.side as 'DEBIT' | 'CREDIT', accountCode: l.account.code, amount: l.amount })));
      await postJournal(tx, {
        date: today < inv.issueDate ? inv.issueDate : today,
        sourceType: 'REVERSAL',
        sourceId: id,
        description: `請求書 ${inv.invoiceNo} 取消（端数調整の逆仕訳）`,
        reversalOfId: orig.id,
        lines: rev.lines.map((l) => ({ ...l, customerId: l.accountCode === '1130' ? inv.customerId : undefined })),
      });
    }
    const res = await tx.invoice.updateMany({
      where: { id, version: input.version },
      data: { status: 'CANCELLED', cancelledReason: input.reason, updatedBy: actor.id, version: { increment: 1 } },
    });
    if (res.count === 0) throw new AppError('CONFLICT');
    await syncCaseStatuses(tx, await caseIdsOfInvoice(tx, id), actor);
    return getInvoice(tx, id);
  });
}

/** 請求書 PDF。発行済みは保存したファイル、下書きはその場で作る（プレビュー） */
export async function getInvoicePdf(prisma: PrismaClient, id: number): Promise<{ fileName: string; content: Buffer }> {
  const inv = await prisma.invoice.findUnique({ where: { id }, include: { ...invoiceInclude, document: true } });
  if (!inv) throw new AppError('NOT_FOUND', '請求書が見つかりません。');
  if (inv.document) return { fileName: inv.document.fileName, content: await readDocument(inv.document) };
  return { fileName: `請求書_${inv.invoiceNo ?? `下書き${inv.id}`}.pdf`, content: await buildPdf(prisma, inv, inv.status === 'DRAFT') };
}

export { caseIdsOfInvoice };
