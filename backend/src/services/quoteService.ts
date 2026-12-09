/**
 * 見積・値引き承認のサービス（02_業務フロー_ToBe.md §2.2、05_API設計.md）。
 * 金額計算は domain/pricing.ts・domain/tax.ts、状態遷移は domain/caseStatus.ts に任せる。
 */
import type { Prisma, PrismaClient, User } from '@prisma/client';
import {
  assertQuoteTransition,
  assertTransition,
  isQuoteEditable,
  type CaseStatus,
  type QuoteStatus,
  type Role,
} from '../domain/caseStatus.js';
import {
  calculateQuote,
  canApproveDiscount,
  MoneyRuleError,
  selectEffectivePrice,
} from '../domain/pricing.js';
import { calculateSingleRate, DEFAULT_TAX_RATE, TaxRuleError } from '../domain/tax.js';
import { fromBusinessDate, toBusinessDate } from '../lib/date.js';
import { AppError } from '../plugins/errorHandler.js';
import { nextNumber } from './numberingService.js';
import { addActivity } from './caseService.js';
import { readDocument, saveDocument } from './documentService.js';
import { notify } from './notificationService.js';
import { loadQuotePdfData, quoteFileName, renderQuotePdf } from '../documents/pdf/quote.js';

type Db = PrismaClient | Prisma.TransactionClient;
type Actor = Pick<User, 'id' | 'role' | 'canApproveDiscount'>;

export interface QuoteLineInput {
  itemId?: number | null;
  itemName?: string;
  spec?: string | null;
  quantity: number;
  unit?: string;
  unitPrice?: number;
}

export interface QuoteInput {
  issueDate: string;
  validUntil?: string;
  discountAmount?: number;
  discountReason?: string;
  note?: string;
  lines: QuoteLineInput[];
}

export interface CalculatedLine {
  itemId: number | null;
  itemName: string;
  spec: string | null;
  unit: string;
  quantity: number;
  unitPrice: number;
  amount: number;
  unitCost: number | null;
}

export interface QuoteCalculation {
  lines: CalculatedLine[];
  subtotal: number;
  discountAmount: number;
  taxableAmount: number;
  taxRate: number;
  taxAmount: number;
  totalAmount: number;
  estimatedCost: number | null;
  estimatedGrossProfit: number | null;
  approvalRequired: boolean;
  warnings: string[];
}

/** domain の金額・税ルール違反を 422 BUSINESS_RULE にする */
async function wrapRule<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof MoneyRuleError || e instanceof TaxRuleError) {
      throw new AppError('BUSINESS_RULE', e.message, [{ message: e.message }]);
    }
    throw e;
  }
}

async function defaultTaxRate(db: Db): Promise<number> {
  const s = await db.companySetting.findUnique({ where: { id: 1 } });
  return s?.defaultTaxRate ?? DEFAULT_TAX_RATE;
}

/** 保存せずに金額を計算する（F02-02）。品目指定の明細は発行日に有効な単価を使う。 */
export async function calculate(db: Db, input: Omit<QuoteInput, 'validUntil' | 'note'>): Promise<QuoteCalculation> {
  return wrapRule(async () => {
    const warnings: string[] = [];
    const lines: CalculatedLine[] = [];
    for (const [i, l] of input.lines.entries()) {
      const label = `lines.${i}`;
      if (l.itemId != null) {
        const item = await db.item.findUnique({ where: { id: l.itemId }, include: { prices: { orderBy: { id: 'asc' } } } });
        if (!item) throw new AppError('VALIDATION_ERROR', undefined, [{ field: `${label}.itemId`, message: '品目が見つかりません。' }]);
        if (!item.isActive) warnings.push(`${item.name} は使用停止中の品目です。`);
        const price = selectEffectivePrice(item.prices, input.issueDate);
        const unitPrice = l.unitPrice ?? price?.unitPrice;
        if (unitPrice == null) {
          throw new AppError('BUSINESS_RULE', `${item.name} に発行日（${input.issueDate}）時点の単価がありません。`, [
            { field: `${label}.unitPrice`, message: '単価を入力してください。' },
          ]);
        }
        if (l.unitPrice != null && price && l.unitPrice !== price.unitPrice) {
          warnings.push(`${item.name} の単価がマスタ（${price.unitPrice}円）と異なります。`);
        }
        lines.push({
          itemId: item.id,
          itemName: l.itemName ?? item.name,
          spec: l.spec !== undefined ? l.spec : item.spec,
          unit: l.unit ?? item.unit,
          quantity: l.quantity,
          unitPrice,
          amount: 0,
          unitCost: price?.unitCost ?? null,
        });
      } else {
        if (!l.itemName || !l.unit || l.unitPrice == null) {
          throw new AppError('VALIDATION_ERROR', undefined, [
            { field: label, message: '品目を指定しない明細は品名・単位・単価が必要です。' },
          ]);
        }
        lines.push({
          itemId: null,
          itemName: l.itemName,
          spec: l.spec ?? null,
          unit: l.unit,
          quantity: l.quantity,
          unitPrice: l.unitPrice,
          amount: 0,
          unitCost: null,
        });
      }
    }

    const totals = calculateQuote(lines, input.discountAmount ?? 0, input.discountReason ?? null);
    totals.lineAmounts.forEach((a, i) => (lines[i].amount = a));
    const taxRate = await defaultTaxRate(db);
    const { tax, total } = calculateSingleRate(totals.amountAfterDiscount, taxRate);

    let estimatedCost: number | null = null;
    if (lines.every((l) => l.unitCost != null)) {
      estimatedCost = calculateQuote(lines.map((l) => ({ quantity: l.quantity, unitPrice: l.unitCost as number }))).subtotal;
    } else {
      warnings.push('原価が未設定の明細があるため、見込原価を計算できません。');
    }

    return {
      lines,
      subtotal: totals.subtotal,
      discountAmount: totals.discountAmount,
      taxableAmount: totals.amountAfterDiscount,
      taxRate,
      taxAmount: tax,
      totalAmount: total,
      estimatedCost,
      estimatedGrossProfit: estimatedCost == null ? null : totals.amountAfterDiscount - estimatedCost,
      approvalRequired: totals.needsApproval,
      warnings,
    };
  });
}

// ---- 取得・表示 ----

const quoteInclude = {
  case: { select: { id: true, caseNo: true, customerId: true, status: true } },
  lines: { orderBy: { lineNo: 'asc' } },
  approvalRequests: { orderBy: { id: 'asc' } },
} satisfies Prisma.QuoteInclude;

type QuoteRow = Prisma.QuoteGetPayload<{ include: typeof quoteInclude }>;

const ACTIVE_STATUSES: QuoteStatus[] = ['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'SENT', 'ACCEPTED'];

export function displayNo(q: { quoteNo: string; revision: number }): string {
  return `${q.quoteNo}-${q.revision}`;
}

async function userNames(db: Db, ids: (number | null | undefined)[]): Promise<Map<number, string>> {
  const uniq = [...new Set(ids.filter((x): x is number => x != null))];
  if (uniq.length === 0) return new Map();
  const users = await db.user.findMany({ where: { id: { in: uniq } }, select: { id: true, name: true } });
  return new Map(users.map((u) => [u.id, u.name]));
}

function allowedActions(q: QuoteRow, user: Actor): string[] {
  const status = q.status as QuoteStatus;
  const isSales = user.role === 'SALES' || user.role === 'ADMIN';
  const actions: string[] = [];
  if (isSales && isQuoteEditable(status)) {
    actions.push('EDIT');
    if (q.discountAmount > 0) actions.push('REQUEST_APPROVAL');
    else actions.push('SEND');
  }
  if (status === 'PENDING_APPROVAL' && canApproveDiscount(user, q.issuedBy)) actions.push('APPROVE', 'REJECT');
  if (isSales && status === 'APPROVED') actions.push('SEND');
  if (isSales && ['DRAFT', 'SENT', 'ACCEPTED', 'EXPIRED'].includes(status)) actions.push('REVISE');
  if (isSales && ['SENT', 'ACCEPTED'].includes(status) && q.case.status === 'QUOTING') actions.push('REGISTER_ORDER');
  return actions;
}

function toSummary(q: Pick<QuoteRow, 'id' | 'caseId' | 'quoteNo' | 'revision' | 'status' | 'issueDate' | 'validUntil' | 'customerName' | 'totalAmount' | 'approvalStatus'> & { case: { caseNo: string; customerId: number } }) {
  return {
    id: q.id,
    caseId: q.caseId,
    caseNo: q.case.caseNo,
    quoteNo: q.quoteNo,
    revision: q.revision,
    displayNo: displayNo(q),
    status: q.status,
    issueDate: q.issueDate,
    validUntil: q.validUntil,
    customerId: q.case.customerId,
    customerName: q.customerName,
    totalAmount: q.totalAmount,
    approvalStatus: q.approvalStatus,
  };
}

async function toQuote(db: Db, q: QuoteRow, user: Actor) {
  const names = await userNames(db, [
    q.issuedBy,
    q.approvedBy,
    ...q.approvalRequests.flatMap((a) => [a.requestedBy, a.decidedBy]),
  ]);
  return {
    ...toSummary(q),
    answeredDueDate: q.answeredDueDate,
    lines: q.lines.map((l) => ({
      id: l.id,
      lineNo: l.lineNo,
      itemId: l.itemId,
      itemName: l.itemName,
      spec: l.spec,
      quantity: l.quantity,
      unit: l.unit,
      unitPrice: l.unitPrice,
      amount: l.amount,
      unitCost: l.unitCost,
    })),
    subtotal: q.subtotal,
    discountAmount: q.discountAmount,
    discountReason: q.discountReason,
    taxableAmount: q.taxableAmount,
    taxRate: q.taxRate,
    taxAmount: q.taxAmount,
    estimatedCost: q.estimatedCost,
    approvedBy: q.approvedBy,
    approvedByName: q.approvedBy ? (names.get(q.approvedBy) ?? null) : null,
    approvedAt: q.approvedAt?.toISOString() ?? null,
    issuedBy: q.issuedBy,
    issuedByName: names.get(q.issuedBy) ?? '',
    sentAt: q.sentAt?.toISOString() ?? null,
    acceptedAt: q.acceptedAt?.toISOString() ?? null,
    note: q.note,
    approvals: q.approvalRequests.map((a) => ({
      id: a.id,
      requestedBy: a.requestedBy,
      requestedByName: names.get(a.requestedBy) ?? '',
      requestedAt: a.requestedAt.toISOString(),
      requestComment: a.requestComment,
      decision: a.decision,
      decidedBy: a.decidedBy,
      decidedByName: a.decidedBy ? (names.get(a.decidedBy) ?? null) : null,
      decidedAt: a.decidedAt?.toISOString() ?? null,
      decisionComment: a.decisionComment,
    })),
    allowedActions: allowedActions(q, user),
    version: q.version,
  };
}

async function loadQuote(db: Db, quoteId: number): Promise<QuoteRow> {
  const q = await db.quote.findUnique({ where: { id: quoteId }, include: quoteInclude });
  if (!q) throw new AppError('NOT_FOUND', '見積が見つかりません。');
  return q;
}

export async function getQuote(db: Db, quoteId: number, user: Actor) {
  return toQuote(db, await loadQuote(db, quoteId), user);
}

export async function listQuotes(
  db: Db,
  f: { status?: string[]; caseId?: number; customerId?: number; page: number; pageSize: number },
) {
  const where: Prisma.QuoteWhereInput = {
    ...(f.status && f.status.length > 0 ? { status: { in: f.status } } : {}),
    ...(f.caseId ? { caseId: f.caseId } : {}),
    ...(f.customerId ? { case: { customerId: f.customerId } } : {}),
  };
  const [total, rows] = await Promise.all([
    db.quote.count({ where }),
    db.quote.findMany({
      where,
      include: { case: { select: { caseNo: true, customerId: true } } },
      orderBy: [{ id: 'desc' }],
      skip: (f.page - 1) * f.pageSize,
      take: f.pageSize,
    }),
  ]);
  return { items: rows.map(toSummary), page: f.page, pageSize: f.pageSize, total };
}

// ---- 作成・更新 ----

function addDays(date: string, days: number): string {
  return toBusinessDate(new Date(fromBusinessDate(date).getTime() + days * 86_400_000));
}

function linesData(calc: QuoteCalculation) {
  return calc.lines.map((l, i) => ({
    lineNo: i + 1,
    itemId: l.itemId,
    itemName: l.itemName,
    spec: l.spec,
    quantity: l.quantity,
    unit: l.unit,
    unitPrice: l.unitPrice,
    amount: l.amount,
    unitCost: l.unitCost,
  }));
}

function amountsData(calc: QuoteCalculation, input: QuoteInput) {
  return {
    subtotal: calc.subtotal,
    discountAmount: calc.discountAmount,
    discountReason: calc.discountAmount > 0 ? (input.discountReason ?? null) : null,
    taxableAmount: calc.taxableAmount,
    taxRate: calc.taxRate,
    taxAmount: calc.taxAmount,
    totalAmount: calc.totalAmount,
    estimatedCost: calc.estimatedCost,
    approvalStatus: 'NOT_REQUIRED',
    approvedBy: null,
    approvedAt: null,
  };
}

/** 見積作成（T02）。案件が RECEIVED なら QUOTING にする。有効な版があれば 422。 */
export async function createQuote(prisma: PrismaClient, caseId: number, input: QuoteInput, user: Actor) {
  const id = await prisma.$transaction(async (tx) => {
    const c = await tx.case.findUnique({ where: { id: caseId }, include: { customer: true } });
    if (!c) throw new AppError('NOT_FOUND', '案件が見つかりません。');
    const active = await tx.quote.count({ where: { caseId, status: { in: ACTIVE_STATUSES } } });
    if (active > 0) throw new AppError('INVALID_STATE', '有効な見積があります。新しい版を作ってください。');
    const status = c.status as CaseStatus;
    if (status === 'RECEIVED') {
      assertTransition('RECEIVED', 'QUOTING', user.role as Role);
      await tx.case.update({ where: { id: caseId }, data: { status: 'QUOTING', version: { increment: 1 }, updatedBy: user.id } });
    } else if (status !== 'QUOTING') {
      throw new AppError('INVALID_STATE', `案件の状態（${status}）では見積を作成できません。`);
    }
    const calc = await calculate(tx, input);
    const validDays = (await tx.companySetting.findUnique({ where: { id: 1 } }))?.defaultQuoteValidDays ?? 30;
    const quoteNo = await nextNumber(tx, 'Q');
    const q = await tx.quote.create({
      data: {
        caseId,
        quoteNo,
        revision: 1,
        status: 'DRAFT',
        issueDate: input.issueDate,
        validUntil: input.validUntil ?? addDays(input.issueDate, validDays),
        answeredDueDate: c.answeredDueDate ?? c.requestedDueDate,
        customerName: c.customer.name,
        ...amountsData(calc, input),
        issuedBy: user.id,
        note: input.note ?? null,
        lines: { create: linesData(calc) },
      },
    });
    await addActivity(tx, caseId, 'QUOTE_CREATED', `見積 ${displayNo(q)} を作成しました`, user.id, { quoteId: q.id });
    return q.id;
  });
  return getQuote(prisma, id, user);
}

/** 楽観ロック付きで見積を更新する。version が違えば 409。 */
async function updateWithVersion(tx: Db, quoteId: number, version: number, data: Prisma.QuoteUpdateManyMutationInput) {
  const r = await tx.quote.updateMany({ where: { id: quoteId, version }, data: { ...data, version: { increment: 1 } } });
  if (r.count === 0) throw new AppError('CONFLICT');
}

function checkVersion(q: { version: number }, version: number) {
  if (q.version !== version) throw new AppError('CONFLICT');
}

/** DRAFT の見積を更新（明細は丸ごと置き換え） */
export async function updateQuote(prisma: PrismaClient, quoteId: number, input: QuoteInput & { version: number }, user: Actor) {
  await prisma.$transaction(async (tx) => {
    const q = await loadQuote(tx, quoteId);
    checkVersion(q, input.version);
    if (!isQuoteEditable(q.status as QuoteStatus)) {
      throw new AppError('INVALID_STATE', '下書きの見積だけ変更できます。');
    }
    const calc = await calculate(tx, input);
    await updateWithVersion(tx, quoteId, input.version, {
      issueDate: input.issueDate,
      ...(input.validUntil ? { validUntil: input.validUntil } : {}),
      ...amountsData(calc, input),
      note: input.note ?? null,
    });
    await tx.quoteLine.deleteMany({ where: { quoteId } });
    await tx.quoteLine.createMany({ data: linesData(calc).map((l) => ({ ...l, quoteId })) });
  });
  return getQuote(prisma, quoteId, user);
}

/** 新しい版を作る（元の版は SUPERSEDED、F04-02） */
export async function reviseQuote(prisma: PrismaClient, quoteId: number, version: number, user: Actor) {
  const id = await prisma.$transaction(async (tx) => {
    const q = await loadQuote(tx, quoteId);
    checkVersion(q, version);
    const latest = await tx.quote.findFirst({ where: { quoteNo: q.quoteNo }, orderBy: { revision: 'desc' } });
    if (latest && latest.id !== q.id) throw new AppError('INVALID_STATE', '最新の版から改版してください。');
    if (q.case.status !== 'QUOTING') throw new AppError('INVALID_STATE', '見積中の案件だけ改版できます。');
    assertQuoteTransition(q.status as QuoteStatus, 'SUPERSEDED');
    await updateWithVersion(tx, quoteId, version, { status: 'SUPERSEDED' });
    const created = await tx.quote.create({
      data: {
        caseId: q.caseId,
        quoteNo: q.quoteNo,
        revision: q.revision + 1,
        status: 'DRAFT',
        issueDate: q.issueDate,
        validUntil: q.validUntil,
        answeredDueDate: q.answeredDueDate,
        customerName: q.customerName,
        subtotal: q.subtotal,
        discountAmount: q.discountAmount,
        discountReason: q.discountReason,
        taxableAmount: q.taxableAmount,
        taxRate: q.taxRate,
        taxAmount: q.taxAmount,
        totalAmount: q.totalAmount,
        estimatedCost: q.estimatedCost,
        approvalStatus: 'NOT_REQUIRED',
        issuedBy: user.id,
        note: q.note,
        lines: {
          create: q.lines.map((l) => ({
            lineNo: l.lineNo,
            itemId: l.itemId,
            itemName: l.itemName,
            spec: l.spec,
            quantity: l.quantity,
            unit: l.unit,
            unitPrice: l.unitPrice,
            amount: l.amount,
            unitCost: l.unitCost,
          })),
        },
      },
    });
    await addActivity(tx, q.caseId, 'QUOTE_REVISED', `見積 ${displayNo(q)} を改版し ${displayNo(created)} を作成しました`, user.id, {
      fromQuoteId: q.id,
      quoteId: created.id,
    });
    return created.id;
  });
  return getQuote(prisma, id, user);
}

// ---- 値引き承認 ----

export async function requestApproval(prisma: PrismaClient, quoteId: number, version: number, comment: string | undefined, user: Actor) {
  await prisma.$transaction(async (tx) => {
    const q = await loadQuote(tx, quoteId);
    checkVersion(q, version);
    if (q.discountAmount <= 0) throw new AppError('BUSINESS_RULE', '値引きのない見積は承認依頼できません。');
    assertQuoteTransition(q.status as QuoteStatus, 'PENDING_APPROVAL');
    await updateWithVersion(tx, quoteId, version, { status: 'PENDING_APPROVAL', approvalStatus: 'PENDING' });
    await tx.approvalRequest.create({ data: { quoteId, requestedBy: user.id, requestComment: comment ?? null } });
    await addActivity(tx, q.caseId, 'APPROVAL_REQUESTED', `見積 ${displayNo(q)} の値引き承認を依頼しました`, user.id, {
      quoteId,
      comment: comment ?? null,
    });
    // 承認者（承認フラグを持つ有効なユーザー。作成者本人を除く）へ通知
    const approvers = await tx.user.findMany({
      where: { isActive: true, canApproveDiscount: true, id: { not: q.issuedBy } },
      select: { id: true },
    });
    await notify(tx, {
      event: 'APPROVAL_REQUESTED',
      userIds: approvers.map((a) => a.id),
      caseId: q.caseId,
      title: `値引き承認の依頼があります（${displayNo(q)}）`,
      body: `${q.customerName} 値引額 ${q.discountAmount}円${comment ? ` / ${comment}` : ''}`,
      linkPath: `/quotes/${quoteId}`,
    });
  });
  return getQuote(prisma, quoteId, user);
}

/** 承認・差し戻し。承認フラグがない人、見積の作成者本人は 403。 */
export async function decideApproval(
  prisma: PrismaClient,
  quoteId: number,
  decision: 'APPROVED' | 'REJECTED',
  version: number,
  comment: string | undefined,
  user: Actor,
) {
  await prisma.$transaction(async (tx) => {
    const q = await loadQuote(tx, quoteId);
    if (!user.canApproveDiscount) throw new AppError('FORBIDDEN', '値引きを承認する権限がありません。');
    if (!canApproveDiscount(user, q.issuedBy)) throw new AppError('FORBIDDEN', '自分が作成した見積は承認できません。');
    checkVersion(q, version);
    const to: QuoteStatus = decision === 'APPROVED' ? 'APPROVED' : 'DRAFT';
    assertQuoteTransition(q.status as QuoteStatus, to);
    const now = new Date();
    await updateWithVersion(tx, quoteId, version, {
      status: to,
      approvalStatus: decision,
      approvedBy: decision === 'APPROVED' ? user.id : null,
      approvedAt: decision === 'APPROVED' ? now : null,
    });
    const pending = await tx.approvalRequest.findFirst({ where: { quoteId, decision: null }, orderBy: { id: 'desc' } });
    if (pending) {
      await tx.approvalRequest.update({
        where: { id: pending.id },
        data: { decision, decidedBy: user.id, decidedAt: now, decisionComment: comment ?? null },
      });
    }
    const label = decision === 'APPROVED' ? '承認' : '差し戻し';
    await addActivity(tx, q.caseId, 'APPROVAL_DECIDED', `見積 ${displayNo(q)} の値引きを${label}しました`, user.id, {
      quoteId,
      decision,
      comment: comment ?? null,
    });
    await notify(tx, {
      event: 'APPROVAL_DECIDED',
      userIds: [q.issuedBy, ...(pending ? [pending.requestedBy] : [])],
      caseId: q.caseId,
      title: `値引きが${label}されました（${displayNo(q)}）`,
      body: comment ?? undefined,
      linkPath: `/quotes/${quoteId}`,
    });
  });
  return getQuote(prisma, quoteId, user);
}

/** 送付。値引きがある見積は承認済みでないと 422。 */
export async function sendQuote(prisma: PrismaClient, quoteId: number, version: number, user: Actor) {
  // PDF の生成は時間がかかるので、トランザクションの外で先に作る（内容は送付で変わらない）
  const pdfData = await loadQuotePdfData(prisma, quoteId);
  if (!pdfData) throw new AppError('NOT_FOUND', '見積が見つかりません。');
  checkVersion(pdfData.quote, version);
  const pdf = await renderQuotePdf(pdfData);
  await prisma.$transaction(async (tx) => {
    const q = await loadQuote(tx, quoteId);
    checkVersion(q, version);
    if (q.discountAmount > 0 && q.approvalStatus !== 'APPROVED') {
      throw new AppError('BUSINESS_RULE', '値引きがある見積は、承認されるまで送付できません。');
    }
    assertQuoteTransition(q.status as QuoteStatus, 'SENT');
    // 送付した見積書は documents に保存し、以後は同じファイルを返す
    const doc = await saveDocument(tx, { docType: 'QUOTE', fileName: quoteFileName(q), content: pdf, generatedBy: user.id });
    await updateWithVersion(tx, quoteId, version, { status: 'SENT', sentAt: new Date() });
    await tx.quote.update({ where: { id: quoteId }, data: { documentId: doc.id } });
    await addActivity(tx, q.caseId, 'QUOTE_SENT', `見積 ${displayNo(q)} を送付しました`, user.id, { quoteId, documentId: doc.id });
    await notify(tx, {
      event: 'QUOTE_SENT',
      customerId: q.case.customerId,
      caseId: q.caseId,
      title: `お見積りをお送りしました（${displayNo(q)}）`,
      body: `御見積金額（税込） ${q.totalAmount}円 / 有効期限 ${q.validUntil}`,
      linkPath: `/quotes/${quoteId}`,
      portalLinkPath: `/portal/cases/${q.caseId}`,
      documentIds: [doc.id],
    });
  });
  return getQuote(prisma, quoteId, user);
}

export async function listApprovals(
  db: Db,
  scope: 'PENDING_FOR_ME' | 'REQUESTED_BY_ME' | 'ALL',
  page: number,
  pageSize: number,
  user: Actor,
) {
  let where: Prisma.ApprovalRequestWhereInput = {};
  if (scope === 'PENDING_FOR_ME') {
    if (!user.canApproveDiscount) return { items: [], page, pageSize, total: 0 };
    where = { decision: null, quote: { status: 'PENDING_APPROVAL', issuedBy: { not: user.id } } };
  } else if (scope === 'REQUESTED_BY_ME') {
    where = { requestedBy: user.id };
  }
  const [total, rows] = await Promise.all([
    db.approvalRequest.count({ where }),
    db.approvalRequest.findMany({
      where,
      include: { quote: { include: { case: { select: { caseNo: true } } } } },
      orderBy: { id: 'desc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
  ]);
  const names = await userNames(db, rows.map((r) => r.requestedBy));
  return {
    items: rows.map((r) => ({
      approvalId: r.id,
      quoteId: r.quoteId,
      quoteDisplayNo: displayNo(r.quote),
      caseId: r.quote.caseId,
      caseNo: r.quote.case.caseNo,
      customerName: r.quote.customerName,
      subtotal: r.quote.subtotal,
      discountAmount: r.quote.discountAmount,
      // 表示用の値引率（%）。小数第2位まで。金額計算には使わない
      discountRate: r.quote.subtotal > 0 ? Math.round((r.quote.discountAmount * 10000) / r.quote.subtotal) / 100 : 0,
      totalAmount: r.quote.totalAmount,
      discountReason: r.quote.discountReason,
      requestedByName: names.get(r.requestedBy) ?? '',
      requestedAt: r.requestedAt.toISOString(),
      decision: r.decision,
    })),
    page,
    pageSize,
    total,
  };
}

/**
 * 見積書 PDF。送付済み（documents あり）は保存したファイル、それ以外はその場で作るプレビュー。
 * customerId を渡すと、その顧客の送付済み以降の見積だけ返す（顧客向け）。
 */
export async function getQuotePdf(
  db: Db,
  quoteId: number,
  opts: { customerId?: number } = {},
): Promise<{ fileName: string; content: Buffer }> {
  const q = await db.quote.findFirst({
    where: {
      id: quoteId,
      ...(opts.customerId != null
        ? { case: { customerId: opts.customerId }, status: { in: ['SENT', 'ACCEPTED', 'ORDERED', 'EXPIRED', 'LOST'] } }
        : {}),
    },
    include: { document: true },
  });
  if (!q) throw new AppError('NOT_FOUND', '見積が見つかりません。');
  if (q.document) return { fileName: q.document.fileName, content: await readDocument(q.document) };
  const data = await loadQuotePdfData(db, quoteId);
  if (!data) throw new AppError('NOT_FOUND', '見積が見つかりません。');
  return { fileName: quoteFileName(q), content: await renderQuotePdf(data) };
}
