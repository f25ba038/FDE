import type { Prisma, PrismaClient } from '@prisma/client';
import { paymentCancelJournal, paymentJournal, type JournalLine } from '../domain/journalRules.js';
import { fromBusinessDate, toBusinessDate } from '../lib/date.js';
import { AppError } from '../plugins/errorHandler.js';
import type { Actor } from './caseService.js';
import { caseIdsOfInvoice, OPEN_INVOICE_STATUSES, syncCaseStatuses, toInvoiceSummary } from './invoiceService.js';
import { postJournal } from './journalService.js';
import { nextNumber } from './numberingService.js';

type Db = PrismaClient | Prisma.TransactionClient;
export type PaymentMethod = 'BANK_TRANSFER' | 'CASH' | 'OTHER';

const paymentInclude = {
  customer: { select: { name: true } },
  allocations: { include: { invoice: { select: { invoiceNo: true } } }, orderBy: { id: 'asc' as const } },
} satisfies Prisma.PaymentInclude;
type PaymentRow = Prisma.PaymentGetPayload<{ include: typeof paymentInclude }>;

/** 消込に使える額＝入金額＋手数料（手数料は顧客負担分として売掛金を減らす。08 J4） */
const capacity = (p: { amount: number; feeAmount: number }) => p.amount + p.feeAmount;

export function toPayment(p: PaymentRow) {
  return {
    id: p.id,
    paymentNo: p.paymentNo,
    customerId: p.customerId,
    customerName: p.customer.name,
    receivedDate: p.receivedDate,
    amount: p.amount,
    feeAmount: p.feeAmount,
    method: p.method,
    payerName: p.payerName,
    allocatedAmount: p.allocatedAmount,
    unallocatedAmount: p.status === 'ACTIVE' ? capacity(p) - p.allocatedAmount : 0,
    status: p.status,
    allocations: p.allocations.map((a) => ({
      id: a.id,
      invoiceId: a.invoiceId,
      invoiceNo: a.invoice.invoiceNo ?? '',
      amount: a.amount,
      allocatedAt: a.allocatedAt,
    })),
    note: p.note,
    version: p.version,
  };
}

async function loadPayment(db: Db, id: number): Promise<PaymentRow> {
  const p = await db.payment.findUnique({ where: { id }, include: paymentInclude });
  if (!p) throw new AppError('NOT_FOUND', '入金が見つかりません。');
  return p;
}

export async function getPayment(db: Db, id: number) {
  return toPayment(await loadPayment(db, id));
}

export interface PaymentListQuery {
  customerId?: number;
  unallocated?: boolean;
  from?: string;
  to?: string;
  page: number;
  pageSize: number;
}

export async function listPayments(db: Db, q: PaymentListQuery) {
  const where: Prisma.PaymentWhereInput = {
    ...(q.customerId ? { customerId: q.customerId } : {}),
    ...(q.from || q.to ? { receivedDate: { ...(q.from ? { gte: q.from } : {}), ...(q.to ? { lte: q.to } : {}) } } : {}),
    ...(q.unallocated ? { status: 'ACTIVE' } : {}),
  };
  let rows = await db.payment.findMany({ where, include: paymentInclude, orderBy: [{ receivedDate: 'desc' }, { id: 'desc' }] });
  // 未消込あり（入金額＋手数料 > 消込額）は列同士の比較のためアプリ側で絞る
  if (q.unallocated) rows = rows.filter((p) => capacity(p) > p.allocatedAmount);
  const total = rows.length;
  const items = rows.slice((q.page - 1) * q.pageSize, q.page * q.pageSize).map(toPayment);
  return { items, total, page: q.page, pageSize: q.pageSize };
}

function journalLines(lines: JournalLine[], customerId: number) {
  return lines.map((l) => ({ ...l, customerId: l.accountCode === '1130' ? customerId : undefined }));
}

const journalMethod = (m: string) => (m === 'CASH' ? 'CASH' : 'BANK_TRANSFER') as 'CASH' | 'BANK_TRANSFER';

export interface PaymentCreateInput {
  customerId: number;
  receivedDate: string;
  amount: number;
  feeAmount: number;
  method: PaymentMethod;
  payerName?: string | null;
  note?: string | null;
}

/** 入金登録：番号 P、入金仕訳 J4 */
export async function createPayment(prisma: PrismaClient, input: PaymentCreateInput, actor: Actor) {
  return prisma.$transaction(async (tx) => {
    const customer = await tx.customer.findUnique({ where: { id: input.customerId } });
    if (!customer) throw new AppError('NOT_FOUND', '顧客が見つかりません。');
    const paymentNo = await nextNumber(tx, 'P', fromBusinessDate(input.receivedDate));
    const p = await tx.payment.create({
      data: {
        paymentNo,
        customerId: customer.id,
        receivedDate: input.receivedDate,
        amount: input.amount,
        feeAmount: input.feeAmount,
        method: input.method,
        payerName: input.payerName ?? null,
        note: input.note ?? null,
        createdBy: actor.id,
        updatedBy: actor.id,
      },
    });
    const je = await postJournal(tx, {
      date: input.receivedDate,
      sourceType: 'PAYMENT',
      sourceId: p.id,
      description: `入金 ${paymentNo} ${customer.name}`,
      lines: journalLines(
        paymentJournal({ amount: input.amount, fee: input.feeAmount, method: journalMethod(input.method) }).lines,
        customer.id,
      ),
    });
    await tx.payment.update({ where: { id: p.id }, data: { journalEntryId: je.id } });
    return getPayment(tx, p.id);
  });
}

/** 入金の取消：消込がないこと。逆仕訳 J5 */
export async function cancelPayment(prisma: PrismaClient, id: number, input: { version: number; reason: string }, actor: Actor) {
  return prisma.$transaction(async (tx) => {
    const p = await loadPayment(tx, id);
    if (p.version !== input.version) throw new AppError('CONFLICT');
    if (p.status !== 'ACTIVE') throw new AppError('INVALID_STATE', '取消済みの入金です。');
    if (p.allocations.length > 0) throw new AppError('BUSINESS_RULE', '消込のある入金は取り消せません。先に消込を取り消してください。');
    const today = toBusinessDate();
    await postJournal(tx, {
      date: today < p.receivedDate ? p.receivedDate : today,
      sourceType: 'PAYMENT_CANCEL',
      sourceId: p.id,
      description: `入金取消 ${p.paymentNo}`,
      reversalOfId: p.journalEntryId ?? undefined,
      lines: journalLines(
        paymentCancelJournal({ amount: p.amount, fee: p.feeAmount, method: journalMethod(p.method) }).lines,
        p.customerId,
      ),
    });
    const note = [p.note, `取消理由：${input.reason}`].filter(Boolean).join('\n');
    const res = await tx.payment.updateMany({
      where: { id, version: input.version },
      data: { status: 'CANCELLED', note, updatedBy: actor.id, version: { increment: 1 } },
    });
    if (res.count === 0) throw new AppError('CONFLICT');
    return getPayment(tx, id);
  });
}

/** 消込候補：同じ顧客の未入金の請求。残額が未消込額と一致するものを先頭に、次に支払期日順 */
export async function listAllocationCandidates(db: Db, paymentId: number) {
  const p = await loadPayment(db, paymentId);
  const rest = capacity(p) - p.allocatedAmount;
  const invoices = await db.invoice.findMany({
    where: { customerId: p.customerId, status: { in: OPEN_INVOICE_STATUSES } },
    orderBy: [{ dueDate: 'asc' }, { id: 'asc' }],
  });
  const items = invoices.map((i) => toInvoiceSummary(i));
  items.sort((a, b) => Number(b.balance === rest) - Number(a.balance === rest));
  return { items };
}

function invoiceStatusFor(total: number, paid: number): string {
  if (paid <= 0) return 'ISSUED';
  return paid >= total ? 'PAID' : 'PARTIALLY_PAID';
}

/** 消込（T10）：合計が未消込額（入金額＋手数料−消込済み）を超えたら 422。請求ごとに残額を超えたら 422。 */
export async function createAllocations(
  prisma: PrismaClient,
  paymentId: number,
  allocations: { invoiceId: number; amount: number }[],
  actor: Actor,
) {
  return prisma.$transaction(async (tx) => {
    const p = await loadPayment(tx, paymentId);
    if (p.status !== 'ACTIVE') throw new AppError('INVALID_STATE', '取消済みの入金には消込できません。');
    const sum = allocations.reduce((s, a) => s + a.amount, 0);
    const rest = capacity(p) - p.allocatedAmount;
    if (sum > rest) {
      throw new AppError('BUSINESS_RULE', `消込額の合計 ${sum} 円が未消込額 ${rest} 円を超えています。`, [
        { field: 'allocations', message: '入金額＋手数料を超えて消し込めません。' },
      ]);
    }
    const caseIds: number[] = [];
    for (const a of allocations) {
      const inv = await tx.invoice.findUnique({ where: { id: a.invoiceId } });
      if (!inv) throw new AppError('NOT_FOUND', '請求書が見つかりません。');
      if (inv.customerId !== p.customerId) throw new AppError('BUSINESS_RULE', '別の顧客の請求書には消し込めません。');
      if (!OPEN_INVOICE_STATUSES.includes(inv.status)) throw new AppError('BUSINESS_RULE', `請求書 ${inv.invoiceNo ?? inv.id} は入金待ちではありません。`);
      const balance = inv.totalAmount - inv.paidAmount;
      if (a.amount > balance) {
        throw new AppError('BUSINESS_RULE', `請求書 ${inv.invoiceNo} の残額 ${balance} 円を超えて消し込めません。`);
      }
      await tx.paymentAllocation.create({ data: { paymentId, invoiceId: inv.id, amount: a.amount, allocatedBy: actor.id } });
      const paid = inv.paidAmount + a.amount;
      await tx.invoice.update({
        where: { id: inv.id },
        data: { paidAmount: paid, status: invoiceStatusFor(inv.totalAmount, paid), version: { increment: 1 }, updatedBy: actor.id },
      });
      caseIds.push(...(await caseIdsOfInvoice(tx, inv.id)));
    }
    await tx.payment.update({
      where: { id: paymentId },
      data: { allocatedAmount: { increment: sum }, version: { increment: 1 }, updatedBy: actor.id },
    });
    await syncCaseStatuses(tx, caseIds, actor);
    return getPayment(tx, paymentId);
  });
}

/** 消込の取消（T12） */
export async function deleteAllocation(prisma: PrismaClient, paymentId: number, allocationId: number, actor: Actor) {
  await prisma.$transaction(async (tx) => {
    const a = await tx.paymentAllocation.findUnique({ where: { id: allocationId }, include: { invoice: true } });
    if (!a || a.paymentId !== paymentId) throw new AppError('NOT_FOUND', '消込が見つかりません。');
    await tx.paymentAllocation.delete({ where: { id: allocationId } });
    const paid = a.invoice.paidAmount - a.amount;
    await tx.invoice.update({
      where: { id: a.invoiceId },
      data: { paidAmount: paid, status: invoiceStatusFor(a.invoice.totalAmount, paid), version: { increment: 1 }, updatedBy: actor.id },
    });
    await tx.payment.update({
      where: { id: paymentId },
      data: { allocatedAmount: { decrement: a.amount }, version: { increment: 1 }, updatedBy: actor.id },
    });
    await syncCaseStatuses(tx, await caseIdsOfInvoice(tx, a.invoiceId), actor);
  });
}

// ---------------------------------------------------------------- 売掛金

function daysBetween(from: string, to: string): number {
  return Math.round((fromBusinessDate(to).getTime() - fromBusinessDate(from).getTime()) / 86_400_000);
}

/**
 * 顧客別の売掛金残高と年齢表（F12-04）。08 §7：売掛金残高＝未入金の請求＋未請求の売上（税込）。
 * 消込していない入金（過入金を含む）は残高から差し引く（試算表の売掛金と一致させる）。
 * 【仮定】請求の発行日・入金日・売上日が asOf より後のものは含めない。
 */
export async function listReceivables(db: Db, asOf: string = toBusinessDate()) {
  const [customers, invoices, sales, payments] = await Promise.all([
    db.customer.findMany({ orderBy: { customerCode: 'asc' } }),
    db.invoice.findMany({ where: { status: { in: OPEN_INVOICE_STATUSES }, issueDate: { lte: asOf } } }),
    db.sale.findMany({
      where: {
        status: 'ACTIVE',
        salesDate: { lte: asOf },
        invoiceLines: { none: { invoice: { status: { in: ['ISSUED', 'PARTIALLY_PAID', 'PAID'] }, issueDate: { lte: asOf } } } },
      },
    }),
    db.payment.findMany({ where: { status: 'ACTIVE', receivedDate: { lte: asOf } } }),
  ]);
  const users = await db.user.findMany({ select: { id: true, name: true } });
  const userName = new Map(users.map((u) => [u.id, u.name]));
  const items = customers.map((c) => {
    const r = { notDue: 0, overdue1to30: 0, overdue31to60: 0, overdueOver60: 0 };
    for (const i of invoices.filter((x) => x.customerId === c.id)) {
      const bal = i.totalAmount - i.paidAmount;
      const days = daysBetween(i.dueDate, asOf);
      if (days <= 0) r.notDue += bal;
      else if (days <= 30) r.overdue1to30 += bal;
      else if (days <= 60) r.overdue31to60 += bal;
      else r.overdueOver60 += bal;
    }
    const uninvoicedAmount = sales.filter((s) => s.customerId === c.id).reduce((s, x) => s + x.amount + x.taxAmount, 0);
    const unallocated = payments
      .filter((p) => p.customerId === c.id)
      .reduce((s, p) => s + capacity(p) - p.allocatedAmount, 0);
    const balance = r.notDue + r.overdue1to30 + r.overdue31to60 + r.overdueOver60 + uninvoicedAmount - unallocated;
    return {
      customerId: c.id,
      customerCode: c.customerCode,
      customerName: c.name,
      salesUserName: c.salesUserId ? (userName.get(c.salesUserId) ?? null) : null,
      balance,
      uninvoicedAmount,
      ...r,
    };
  });
  // 残高・未請求・請求残のどれかがある顧客だけ出す
  return {
    items: items.filter(
      (x) => x.balance !== 0 || x.uninvoicedAmount !== 0 || x.notDue + x.overdue1to30 + x.overdue31to60 + x.overdueOver60 !== 0,
    ),
  };
}

/** 支払期日を過ぎた請求 */
export async function listOverdueInvoices(db: Db) {
  const today = toBusinessDate();
  const rows = await db.invoice.findMany({
    where: { status: { in: OPEN_INVOICE_STATUSES }, dueDate: { lt: today } },
    orderBy: [{ dueDate: 'asc' }, { id: 'asc' }],
  });
  return { items: rows.map((r) => toInvoiceSummary(r, today)) };
}
