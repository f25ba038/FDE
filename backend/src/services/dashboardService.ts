import type { Prisma, PrismaClient, User } from '@prisma/client';
import { CASE_STATUSES } from '../domain/caseStatus.js';
import { fromBusinessDate, toBusinessDate } from '../lib/date.js';

/** 納期が近い案件の対象（未出荷） */
const NOT_SHIPPED = ['RECEIVED', 'QUOTING', 'ORDERED', 'IN_PRODUCTION', 'PARTIALLY_SHIPPED'];

/** today から n 営業日後（土日・holidays を除く）の業務日付 */
export function addBusinessDays(today: string, n: number, holidays: Set<string>): string {
  let d = fromBusinessDate(today);
  let left = n;
  while (left > 0) {
    d = new Date(d.getTime() + 24 * 60 * 60 * 1000);
    const date = toBusinessDate(d);
    const dow = new Date(`${date}T00:00:00Z`).getUTCDay();
    if (dow !== 0 && dow !== 6 && !holidays.has(date)) left--;
  }
  return toBusinessDate(d);
}

export async function getSummary(prisma: PrismaClient, now: Date = new Date()) {
  const today = toBusinessDate(now);
  const holidays = new Set((await prisma.holiday.findMany({ where: { date: { gte: today } } })).map((h) => h.date));
  const limit = addBusinessDays(today, 3, holidays); // 【仮定 A-12】3営業日以内

  const [groups, candidates, pendingApprovalCount] = await Promise.all([
    prisma.case.groupBy({ by: ['status'], _count: { _all: true } }),
    prisma.case.findMany({
      where: { status: { in: NOT_SHIPPED } },
      include: { customer: { select: { name: true } } },
    }),
    prisma.quote.count({ where: { status: 'PENDING_APPROVAL' } }),
  ]);

  const countOf = new Map(groups.map((g) => [g.status, g._count._all]));
  const salesIds = [...new Set(candidates.map((c) => c.salesUserId).filter((x): x is number => x != null))];
  const salesUsers = await prisma.user.findMany({ where: { id: { in: salesIds } }, select: { id: true, name: true } });
  const salesName = new Map(salesUsers.map((u) => [u.id, u.name]));

  const dueSoonCases = candidates
    .map((c) => ({ c, due: c.confirmedDueDate ?? c.answeredDueDate ?? c.requestedDueDate }))
    .filter(({ due }) => due <= limit)
    .sort((a, b) => a.due.localeCompare(b.due))
    .map(({ c }) => ({
      id: c.id,
      caseNo: c.caseNo,
      title: c.title,
      customerId: c.customerId,
      customerName: c.customer.name,
      status: c.status,
      quantity: c.quantity,
      requestedDueDate: c.requestedDueDate,
      answeredDueDate: c.answeredDueDate,
      confirmedDueDate: c.confirmedDueDate,
      salesUserName: c.salesUserId ? (salesName.get(c.salesUserId) ?? null) : null,
      receivedDate: c.receivedDate,
    }));

  return {
    statusCounts: CASE_STATUSES.filter((s) => countOf.has(s)).map((s) => ({ status: s, count: countOf.get(s)! })),
    dueSoonCases,
    pendingApprovalCount,
    // 段階3（請求・入金）までは 0
    uninvoicedSalesCount: 0,
    unpaidInvoiceCount: 0,
    overdueInvoiceCount: 0,
  };
}

export interface Task {
  type: string;
  title: string;
  caseId: number | null;
  caseNo: string | null;
  customerName: string | null;
  dueDate: string | null;
  linkPath: string;
  createdAt: string;
}

const caseInfo = { select: { id: true, caseNo: true, requestedDueDate: true, customer: { select: { name: true } } } };

function task(
  type: string,
  title: string,
  c: { id: number; caseNo: string; customer: { name: string } },
  dueDate: string | null,
  linkPath: string,
  createdAt: Date,
): Task {
  return { type, title, caseId: c.id, caseNo: c.caseNo, customerName: c.customer.name, dueDate, linkPath, createdAt: createdAt.toISOString() };
}

/**
 * やることリスト（02_業務フロー_ToBe.md §4）。保存せず毎回計算する。
 * 段階1の種類：ANSWER_DUE_DATE, CREATE_QUOTE, PROPOSE_ALT_DUE, APPROVE_DISCOUNT, SEND_QUOTE,
 * FOLLOW_EXPIRED_QUOTE, REGISTER_ORDER。
 * 「営業（担当）」は案件の sales_user_id が自分のもの。ADMIN はすべて見る。
 */
export async function listTasks(prisma: PrismaClient, user: User, now: Date = new Date()): Promise<Task[]> {
  const role = user.role;
  const isAdmin = role === 'ADMIN';
  const tasks: Task[] = [];
  const mine: Prisma.CaseWhereInput = isAdmin ? {} : { salesUserId: user.id };

  if (isAdmin || role === 'PRODUCTION') {
    const rows = await prisma.dueDateInquiry.findMany({ where: { status: 'OPEN' }, include: { case: caseInfo } });
    for (const r of rows) {
      tasks.push(task('ANSWER_DUE_DATE', '納期確認に回答してください', r.case, r.requestedDueDate, `/cases/${r.caseId}`, r.createdAt));
    }
  }

  if (isAdmin || role === 'SALES') {
    const createQuote = await prisma.case.findMany({
      where: { ...mine, status: 'RECEIVED', answeredDueDate: { not: null }, quotes: { none: {} } },
      include: { customer: { select: { name: true } } },
    });
    for (const c of createQuote) {
      tasks.push(task('CREATE_QUOTE', '見積を作成してください', c, c.answeredDueDate, `/cases/${c.id}/quotes/new`, c.updatedAt));
    }

    const alt = await prisma.dueDateInquiry.findMany({
      where: { status: 'ANSWERED', answer: 'ALTERNATIVE', case: { ...mine, status: 'RECEIVED' } },
      include: { case: caseInfo },
    });
    for (const r of alt) {
      tasks.push(task('PROPOSE_ALT_DUE', '別の納期を顧客に提案してください', r.case, r.answeredDueDate, `/cases/${r.caseId}`, r.answeredAt ?? r.updatedAt));
    }

    const oneDayAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const quotes = await prisma.quote.findMany({
      where: {
        case: mine,
        OR: [
          { status: 'APPROVED' },
          { status: 'DRAFT', discountAmount: 0, createdAt: { lte: oneDayAgo } },
          { status: 'EXPIRED' },
          { status: 'ACCEPTED' },
        ],
      },
      include: { case: caseInfo },
    });
    for (const q of quotes) {
      if (q.status === 'APPROVED' || q.status === 'DRAFT') {
        tasks.push(task('SEND_QUOTE', '見積書を送付してください', q.case, q.answeredDueDate, `/quotes/${q.id}`, q.updatedAt));
      } else if (q.status === 'EXPIRED') {
        tasks.push(task('FOLLOW_EXPIRED_QUOTE', '期限切れの見積を再見積・失注してください', q.case, q.validUntil, `/cases/${q.caseId}`, q.updatedAt));
      } else {
        tasks.push(task('REGISTER_ORDER', '受注登録をしてください', q.case, q.answeredDueDate, `/cases/${q.caseId}/order/new`, q.acceptedAt ?? q.updatedAt));
      }
    }
  }

  if (user.canApproveDiscount) {
    const pending = await prisma.quote.findMany({
      where: { status: 'PENDING_APPROVAL', issuedBy: { not: user.id } },
      include: { case: caseInfo },
    });
    for (const q of pending) {
      tasks.push(task('APPROVE_DISCOUNT', '値引き承認をしてください', q.case, q.answeredDueDate, `/quotes/${q.id}`, q.updatedAt));
    }
  }

  // TODO(段階2・3): CHECK_PREFLIGHT 以降の11種
  return tasks.sort((a, b) => (a.dueDate ?? '9999').localeCompare(b.dueDate ?? '9999'));
}
