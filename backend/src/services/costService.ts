import type { CostEntry, Prisma, PrismaClient } from '@prisma/client';
import { costJournal, reverseLines, type CostInput, type CostType } from '../domain/journalRules.js';
import { assertTaxRate, calcTax, TaxRuleError } from '../domain/tax.js';
import { AppError } from '../plugins/errorHandler.js';
import type { Actor } from './caseService.js';
import { postJournal } from './journalService.js';

type Db = PrismaClient | Prisma.TransactionClient;
export type CostKind = 'ESTIMATE' | 'ACTUAL';

const costInclude = { case: { select: { caseNo: true, title: true, customerId: true } } } satisfies Prisma.CostEntryInclude;
type CostRow = Prisma.CostEntryGetPayload<{ include: typeof costInclude }>;

export function toCostEntry(c: CostRow) {
  return {
    id: c.id,
    caseId: c.caseId,
    caseNo: c.case.caseNo,
    caseTitle: c.case.title,
    orderId: c.orderId,
    costDate: c.costDate,
    costType: c.costType,
    kind: c.kind,
    itemId: c.itemId,
    description: c.description,
    quantity: c.quantity,
    unitCost: c.unitCost,
    amount: c.amount,
    taxRate: c.taxRate,
    journalEntryId: c.journalEntryId,
    note: c.note,
    version: c.version,
  };
}

async function loadCost(db: Db, id: number): Promise<CostRow> {
  const c = await db.costEntry.findUnique({ where: { id }, include: costInclude });
  if (!c) throw new AppError('NOT_FOUND', '原価が見つかりません。');
  return c;
}

function checkRate(rate: number) {
  try {
    assertTaxRate(rate);
  } catch (e) {
    if (e instanceof TaxRuleError) throw new AppError('BUSINESS_RULE', e.message, [{ field: 'taxRate', message: e.message }]);
    throw e;
  }
}

/** 原価仕訳の入力。仮払消費税＝税抜金額×税率（切り捨て） */
function costInput(c: Pick<CostEntry, 'costType' | 'amount' | 'taxRate'>): CostInput {
  return { costType: c.costType as CostType, amount: c.amount, taxAmount: calcTax(c.amount, c.taxRate) };
}

function linesFor(lines: ReturnType<typeof costJournal>['lines'], caseId: number, taxRate: number) {
  return lines.map((l) => ({ ...l, caseId, taxCategory: l.accountCode === '1150' ? `PURCHASE_${taxRate}` : undefined }));
}

async function postCost(tx: Prisma.TransactionClient, c: CostEntry, caseNo: string) {
  if (c.amount === 0) return null;
  return postJournal(tx, {
    date: c.costDate,
    sourceType: 'COST',
    sourceId: c.id,
    description: `原価 ${caseNo} ${c.description}`,
    lines: linesFor(costJournal(costInput(c)).lines, c.caseId, c.taxRate),
  });
}

export interface CostListQuery {
  caseId?: number;
  from?: string;
  to?: string;
  page: number;
  pageSize: number;
}

export async function listCostEntries(db: Db, q: CostListQuery) {
  const where: Prisma.CostEntryWhereInput = {
    ...(q.caseId ? { caseId: q.caseId } : {}),
    ...(q.from || q.to ? { costDate: { ...(q.from ? { gte: q.from } : {}), ...(q.to ? { lte: q.to } : {}) } } : {}),
  };
  const [total, rows] = await Promise.all([
    db.costEntry.count({ where }),
    db.costEntry.findMany({
      where,
      include: costInclude,
      orderBy: [{ costDate: 'desc' }, { id: 'desc' }],
      skip: (q.page - 1) * q.pageSize,
      take: q.pageSize,
    }),
  ]);
  return { items: rows.map(toCostEntry), total, page: q.page, pageSize: q.pageSize };
}

export interface CostCreateInput {
  caseId: number;
  orderId?: number | null;
  costDate: string;
  costType: CostType;
  kind: CostKind;
  itemId?: number | null;
  description: string;
  quantity?: number | null;
  unitCost?: number | null;
  amount: number;
  taxRate: number;
  note?: string | null;
}

/** 原価の記録。ACTUAL は原価仕訳 J6 を作る。ESTIMATE は仕訳なし（08 §4） */
export async function createCostEntry(prisma: PrismaClient, input: CostCreateInput, actor: Actor) {
  checkRate(input.taxRate);
  return prisma.$transaction(async (tx) => {
    const c = await tx.case.findUnique({ where: { id: input.caseId }, include: { order: true } });
    if (!c) throw new AppError('NOT_FOUND', '案件が見つかりません。');
    const created = await tx.costEntry.create({
      data: {
        caseId: c.id,
        orderId: input.orderId ?? c.order?.id ?? null,
        costDate: input.costDate,
        costType: input.costType,
        kind: input.kind,
        itemId: input.itemId ?? null,
        description: input.description,
        quantity: input.quantity ?? null,
        unitCost: input.unitCost ?? null,
        amount: input.amount,
        taxRate: input.taxRate,
        note: input.note ?? null,
        createdBy: actor.id,
        updatedBy: actor.id,
      },
    });
    if (created.kind === 'ACTUAL') {
      const je = await postCost(tx, created, c.caseNo);
      if (je) await tx.costEntry.update({ where: { id: created.id }, data: { journalEntryId: je.id } });
    }
    return toCostEntry(await loadCost(tx, created.id));
  });
}

export interface CostUpdateInput {
  version: number;
  costDate?: string;
  costType?: CostType;
  description?: string;
  quantity?: number | null;
  unitCost?: number | null;
  amount?: number;
  taxRate?: number;
  note?: string | null;
}

/** 原価の変更。ACTUAL で金額・区分・税率・日付が変わったら J7（元の J6 の逆仕訳＋新しい J6） */
export async function updateCostEntry(prisma: PrismaClient, id: number, input: CostUpdateInput, actor: Actor) {
  if (input.taxRate !== undefined) checkRate(input.taxRate);
  return prisma.$transaction(async (tx) => {
    const before = await loadCost(tx, id);
    if (before.version !== input.version) throw new AppError('CONFLICT');
    const { version, ...rest } = input;
    const res = await tx.costEntry.updateMany({
      where: { id, version },
      data: { ...rest, version: { increment: 1 }, updatedBy: actor.id },
    });
    if (res.count === 0) throw new AppError('CONFLICT');
    const after = await loadCost(tx, id);
    const changed =
      before.amount !== after.amount ||
      before.costType !== after.costType ||
      before.taxRate !== after.taxRate ||
      before.costDate !== after.costDate;
    if (after.kind === 'ACTUAL' && changed) {
      let journalEntryId: number | null = null;
      if (before.journalEntryId) {
        await postJournal(tx, {
          date: after.costDate > before.costDate ? after.costDate : before.costDate,
          sourceType: 'COST',
          sourceId: id,
          description: `原価変更（取消） ${before.case.caseNo} ${before.description}`,
          reversalOfId: before.journalEntryId,
          lines: linesFor(reverseLines(costJournal(costInput(before)).lines), before.caseId, before.taxRate),
        });
      }
      const je = await postCost(tx, after, after.case.caseNo);
      journalEntryId = je?.id ?? null;
      await tx.costEntry.update({ where: { id }, data: { journalEntryId } });
    }
    return toCostEntry(await loadCost(tx, id));
  });
}

/** 削除（ESTIMATE のみ） */
export async function deleteCostEntry(prisma: PrismaClient, id: number) {
  const c = await loadCost(prisma, id);
  if (c.kind !== 'ESTIMATE') throw new AppError('INVALID_STATE', '見込み原価（ESTIMATE）だけ削除できます。実額は金額を変更してください。');
  await prisma.costEntry.delete({ where: { id } });
}

// ---------------------------------------------------------------- 粗利

type CostBasis = 'ACTUAL' | 'ESTIMATE' | 'MIXED' | 'NONE';

function profit(salesAmount: number, costAmount: number, costBasis: CostBasis) {
  const grossProfit = salesAmount - costAmount;
  const grossProfitRate = salesAmount === 0 ? 0 : Math.round((grossProfit * 1000) / salesAmount) / 10;
  return { salesAmount, costAmount, grossProfit, grossProfitRate, costBasis };
}

interface CaseProfitRow {
  caseId: number;
  caseNo: string;
  caseTitle: string;
  customerId: number;
  customerName: string;
  salesAmount: number;
  costAmount: number;
  costBasis: CostBasis;
}

/**
 * 案件別の粗利（08 §7）：売上（ACTIVE の sales.amount 合計）− 原価（ACTUAL 合計。なければ ESTIMATE）。
 * 【仮定】from/to は売上日・原価日の両方に適用する。売上か原価がある案件を出す。
 */
async function caseProfitRows(db: Db, q: { from?: string; to?: string; customerId?: number }): Promise<CaseProfitRow[]> {
  const range = (field: string) =>
    q.from || q.to ? { [field]: { ...(q.from ? { gte: q.from } : {}), ...(q.to ? { lte: q.to } : {}) } } : {};
  const caseWhere = q.customerId ? { case: { customerId: q.customerId } } : {};
  const [sales, costs] = await Promise.all([
    db.sale.findMany({ where: { status: 'ACTIVE', ...range('salesDate'), ...caseWhere } }),
    db.costEntry.findMany({ where: { ...range('costDate'), ...caseWhere } }),
  ]);
  const caseIds = [...new Set([...sales.map((s) => s.caseId), ...costs.map((c) => c.caseId)])];
  const cases = await db.case.findMany({ where: { id: { in: caseIds } }, include: { customer: { select: { name: true } } } });
  return cases
    .map((c) => {
      const salesAmount = sales.filter((s) => s.caseId === c.id).reduce((s, x) => s + x.amount, 0);
      const cc = costs.filter((x) => x.caseId === c.id);
      const actual = cc.filter((x) => x.kind === 'ACTUAL');
      const basis: CostBasis = actual.length > 0 ? 'ACTUAL' : cc.length > 0 ? 'ESTIMATE' : 'NONE';
      const costAmount = (actual.length > 0 ? actual : cc).reduce((s, x) => s + x.amount, 0);
      return {
        caseId: c.id,
        caseNo: c.caseNo,
        caseTitle: c.title,
        customerId: c.customerId,
        customerName: c.customer.name,
        salesAmount,
        costAmount,
        costBasis: basis,
      };
    })
    .sort((a, b) => a.caseNo.localeCompare(b.caseNo));
}

export async function listCaseProfits(
  db: Db,
  q: { from?: string; to?: string; customerId?: number; page: number; pageSize: number },
) {
  const rows = await caseProfitRows(db, q);
  const items = rows.slice((q.page - 1) * q.pageSize, q.page * q.pageSize).map((r) => ({
    caseId: r.caseId,
    caseNo: r.caseNo,
    caseTitle: r.caseTitle,
    customerId: r.customerId,
    customerName: r.customerName,
    ...profit(r.salesAmount, r.costAmount, r.costBasis),
  }));
  return { items, total: rows.length, page: q.page, pageSize: q.pageSize };
}

/** 顧客別の粗利（案件別の合計）。案件の原価基準が混在すれば MIXED */
export async function listCustomerProfits(db: Db, q: { from?: string; to?: string }) {
  const rows = await caseProfitRows(db, q);
  const map = new Map<number, CaseProfitRow[]>();
  for (const r of rows) map.set(r.customerId, [...(map.get(r.customerId) ?? []), r]);
  const items = [...map.values()].map((list) => {
    const bases = [...new Set(list.map((r) => r.costBasis).filter((b) => b !== 'NONE'))];
    const basis: CostBasis = bases.length === 0 ? 'NONE' : bases.length === 1 ? bases[0]! : 'MIXED';
    return {
      caseId: null,
      caseNo: null,
      caseTitle: null,
      customerId: list[0]!.customerId,
      customerName: list[0]!.customerName,
      ...profit(
        list.reduce((s, r) => s + r.salesAmount, 0),
        list.reduce((s, r) => s + r.costAmount, 0),
        basis,
      ),
    };
  });
  return { items };
}
