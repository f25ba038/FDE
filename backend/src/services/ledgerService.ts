import type { Account, Prisma, PrismaClient } from '@prisma/client';
import { JournalRuleError, manualJournal, reversalJournal, type Side } from '../domain/journalRules.js';
import { AppError } from '../plugins/errorHandler.js';
import { postJournal } from './journalService.js';

/**
 * 会計（段階3）：仕訳の一覧・手動仕訳・逆仕訳・帳簿（仕訳帳・総勘定元帳・試算表・月次集計）。
 * 仕様：docs/design/08_会計設計.md、07_帳票設計.md §6。
 */

type Db = PrismaClient | Prisma.TransactionClient;

const entryInclude = {
  lines: { orderBy: { lineNo: 'asc' }, include: { account: true } },
  reversals: { select: { id: true }, take: 1 },
} satisfies Prisma.JournalEntryInclude;

type EntryRow = Prisma.JournalEntryGetPayload<{ include: typeof entryInclude }>;

export interface JournalEntryDto {
  id: number;
  journalNo: string;
  entryDate: string;
  period: string;
  sourceType: string;
  sourceId: number | null;
  description: string;
  reversalOfId: number | null;
  reversedById: number | null;
  createdByName: string | null;
  createdAt: string;
  lines: {
    lineNo: number;
    side: Side;
    accountId: number;
    accountCode: string;
    accountName: string;
    amount: number;
    taxCategory: string | null;
    customerId: number | null;
    caseId: number | null;
    description: string | null;
  }[];
}

async function userNames(db: Db, ids: (number | null)[]): Promise<Map<number, string>> {
  const uniq = [...new Set(ids.filter((v): v is number => v != null))];
  if (uniq.length === 0) return new Map();
  const users = await db.user.findMany({ where: { id: { in: uniq } }, select: { id: true, name: true } });
  return new Map(users.map((u) => [u.id, u.name]));
}

async function toDtos(db: Db, rows: EntryRow[]): Promise<JournalEntryDto[]> {
  const names = await userNames(db, rows.map((r) => r.createdBy));
  return rows.map((e) => ({
    id: e.id,
    journalNo: e.journalNo,
    entryDate: e.entryDate,
    period: e.period,
    sourceType: e.sourceType,
    sourceId: e.sourceId,
    description: e.description,
    reversalOfId: e.reversalOfId,
    reversedById: e.reversals[0]?.id ?? null,
    createdByName: e.createdBy != null ? names.get(e.createdBy) ?? null : null,
    createdAt: e.createdAt.toISOString(),
    lines: e.lines.map((l) => ({
      lineNo: l.lineNo,
      side: l.side as Side,
      accountId: l.accountId,
      accountCode: l.account.code,
      accountName: l.account.name,
      amount: l.amount,
      taxCategory: l.taxCategory,
      customerId: l.customerId,
      caseId: l.caseId,
      description: l.description,
    })),
  }));
}

/** journalRules の JournalRuleError を API の 422 BUSINESS_RULE に変える */
async function asBusinessRule<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof JournalRuleError) throw new AppError('BUSINESS_RULE', e.message);
    throw e;
  }
}

export interface JournalListQuery {
  from?: string;
  to?: string;
  accountId?: number;
  sourceType?: string;
  page: number;
  pageSize: number;
}

export async function listJournalEntries(db: Db, q: JournalListQuery) {
  const where: Prisma.JournalEntryWhereInput = {
    entryDate: { gte: q.from, lte: q.to },
    sourceType: q.sourceType,
    ...(q.accountId ? { lines: { some: { accountId: q.accountId } } } : {}),
  };
  const [total, rows] = await Promise.all([
    db.journalEntry.count({ where }),
    db.journalEntry.findMany({
      where,
      orderBy: [{ entryDate: 'desc' }, { id: 'desc' }],
      skip: (q.page - 1) * q.pageSize,
      take: q.pageSize,
      include: entryInclude,
    }),
  ]);
  return { items: await toDtos(db, rows), page: q.page, pageSize: q.pageSize, total };
}

export async function getJournalEntry(db: Db, id: number): Promise<JournalEntryDto> {
  const row = await db.journalEntry.findUnique({ where: { id }, include: entryInclude });
  if (!row) throw new AppError('NOT_FOUND', '仕訳が見つかりません。');
  return (await toDtos(db, [row]))[0]!;
}

export interface ManualJournalInput {
  entryDate: string;
  description: string;
  lines: {
    side: Side;
    accountId: number;
    amount: number;
    taxCategory?: string | null;
    customerId?: number | null;
    caseId?: number | null;
    description?: string | null;
  }[];
}

/** J8 手動仕訳（借方合計＝貸方合計、締めていない月のみ） */
export async function createManualJournal(prisma: PrismaClient, input: ManualJournalInput, userId: number) {
  const ids = [...new Set(input.lines.map((l) => l.accountId))];
  const accounts = await prisma.account.findMany({ where: { id: { in: ids } } });
  const byId = new Map(accounts.map((a) => [a.id, a]));
  for (const id of ids) {
    const a = byId.get(id);
    if (!a) throw new AppError('VALIDATION_ERROR', `勘定科目が見つかりません: ${id}`, [{ field: 'lines', message: '勘定科目が不正です。' }]);
    if (!a.isActive) throw new AppError('BUSINESS_RULE', `使用停止中の勘定科目です: ${a.code} ${a.name}`);
  }
  const created = await asBusinessRule(() =>
    prisma.$transaction(async (tx) => {
      const draft = manualJournal(
        input.lines.map((l) => ({ side: l.side, accountCode: byId.get(l.accountId)!.code, amount: l.amount })),
      );
      return postJournal(tx, {
        date: input.entryDate,
        sourceType: draft.sourceType,
        description: input.description,
        createdBy: userId,
        lines: draft.lines.map((d, i) => ({
          ...d,
          taxCategory: input.lines[i]!.taxCategory ?? undefined,
          customerId: input.lines[i]!.customerId ?? undefined,
          caseId: input.lines[i]!.caseId ?? undefined,
          description: input.lines[i]!.description ?? undefined,
        })),
      });
    }),
  );
  return getJournalEntry(prisma, created.id);
}

/** 逆仕訳で取り消す（手動仕訳のみ。自動仕訳は元の業務操作の取消で戻す） */
export async function reverseManualJournal(
  prisma: PrismaClient,
  id: number,
  input: { entryDate: string; reason: string },
  userId: number,
) {
  const created = await asBusinessRule(() =>
    prisma.$transaction(async (tx) => {
      const orig = await tx.journalEntry.findUnique({ where: { id }, include: entryInclude });
      if (!orig) throw new AppError('NOT_FOUND', '仕訳が見つかりません。');
      if (orig.sourceType !== 'MANUAL') {
        throw new AppError('BUSINESS_RULE', '自動仕訳は逆仕訳できません。元の業務操作を取り消してください。');
      }
      if (orig.reversals.length > 0) throw new AppError('BUSINESS_RULE', 'この仕訳はすでに取り消されています。');
      if (input.entryDate < orig.entryDate) throw new AppError('BUSINESS_RULE', '逆仕訳の日付は元の仕訳の日付以降にしてください。');
      const draft = reversalJournal(orig.lines.map((l) => ({ side: l.side as Side, accountCode: l.account.code, amount: l.amount })));
      return postJournal(tx, {
        date: input.entryDate,
        sourceType: draft.sourceType,
        sourceId: orig.id,
        description: `${orig.journalNo} 取消：${input.reason}`,
        reversalOfId: orig.id,
        createdBy: userId,
        lines: draft.lines.map((d, i) => ({
          ...d,
          taxCategory: orig.lines[i]!.taxCategory ?? undefined,
          customerId: orig.lines[i]!.customerId ?? undefined,
          caseId: orig.lines[i]!.caseId ?? undefined,
          description: orig.lines[i]!.description ?? undefined,
        })),
      });
    }),
  );
  return getJournalEntry(prisma, created.id);
}

// ---------------------------------------------------------------- 帳簿

/** 仕訳帳（F14-03）：期間内の仕訳を日付・番号順 */
export async function journalReport(db: Db, from: string, to: string): Promise<JournalEntryDto[]> {
  const rows = await db.journalEntry.findMany({
    where: { entryDate: { gte: from, lte: to } },
    orderBy: [{ entryDate: 'asc' }, { journalNo: 'asc' }],
    include: entryInclude,
  });
  return toDtos(db, rows);
}

/** 正常残高側を正とした残高の増減 */
function signed(account: Pick<Account, 'normalSide'>, side: string, amount: number): number {
  return side === account.normalSide ? amount : -amount;
}

export interface GeneralLedgerDto {
  accountId: number;
  accountCode: string;
  accountName: string;
  from: string;
  to: string;
  openingBalance: number;
  rows: {
    entryDate: string;
    journalNo: string;
    counterAccountName: string;
    description: string;
    debit: number;
    credit: number;
    balance: number;
  }[];
  debitTotal: number;
  creditTotal: number;
  closingBalance: number;
}

/** 総勘定元帳（F14-04）：前月繰越＋期間内の明細。相手科目が複数なら「諸口」 */
export async function generalLedger(db: Db, accountId: number, from: string, to: string): Promise<GeneralLedgerDto> {
  const account = await db.account.findUnique({ where: { id: accountId } });
  if (!account) throw new AppError('NOT_FOUND', '勘定科目が見つかりません。');

  const before = await db.journalLine.groupBy({
    by: ['side'],
    where: { accountId, journalEntry: { entryDate: { lt: from } } },
    _sum: { amount: true },
  });
  const openingBalance = before.reduce((s, g) => s + signed(account, g.side, g._sum.amount ?? 0), 0);

  const lines = await db.journalLine.findMany({
    where: { accountId, journalEntry: { entryDate: { gte: from, lte: to } } },
    include: { journalEntry: { include: { lines: { include: { account: true } } } } },
    orderBy: [{ journalEntry: { entryDate: 'asc' } }, { journalEntry: { journalNo: 'asc' } }, { lineNo: 'asc' }],
  });

  let balance = openingBalance;
  let debitTotal = 0;
  let creditTotal = 0;
  const rows = lines.map((l) => {
    const counters = [
      ...new Set(l.journalEntry.lines.filter((o) => o.side !== l.side).map((o) => o.account.name)),
    ];
    balance += signed(account, l.side, l.amount);
    const debit = l.side === 'DEBIT' ? l.amount : 0;
    const credit = l.side === 'CREDIT' ? l.amount : 0;
    debitTotal += debit;
    creditTotal += credit;
    return {
      entryDate: l.journalEntry.entryDate,
      journalNo: l.journalEntry.journalNo,
      counterAccountName: counters.length === 1 ? counters[0]! : '諸口',
      description: l.description ?? l.journalEntry.description,
      debit,
      credit,
      balance,
    };
  });

  return {
    accountId: account.id,
    accountCode: account.code,
    accountName: account.name,
    from,
    to,
    openingBalance,
    rows,
    debitTotal,
    creditTotal,
    closingBalance: balance,
  };
}

export interface TrialBalanceDto {
  period: string;
  rows: {
    accountId: number;
    accountCode: string;
    accountName: string;
    category: string;
    normalSide: string;
    openingBalance: number;
    debitTotal: number;
    creditTotal: number;
    closingBalance: number;
  }[];
  debitTotal: number;
  creditTotal: number;
  /** 当月残高を借方残・貸方残に分けた合計（期末残高の貸借一致確認用） */
  closingDebitTotal: number;
  closingCreditTotal: number;
  isBalanced: boolean;
}

/** 'YYYY-MM' の月初・月末 */
export function periodRange(period: string): { from: string; to: string } {
  return { from: `${period}-01`, to: `${period}-31` };
}

/**
 * 残高試算表（F14-05）。前月残高は会計月より前の累計、当月は期間内の借方・貸方合計。
 * 貸借一致：当月の借方合計＝貸方合計、かつ当月残高（借方残の合計＝貸方残の合計）。
 * 【仮定】期首（年度）の繰越・損益振替は行わず、運用開始からの累計で出す（TODO: 会計年度）。
 */
export async function trialBalance(db: Db, period: string): Promise<TrialBalanceDto> {
  const { from, to } = periodRange(period);
  const [accounts, before, during] = await Promise.all([
    db.account.findMany({ orderBy: { code: 'asc' } }),
    db.journalLine.groupBy({
      by: ['accountId', 'side'],
      where: { journalEntry: { entryDate: { lt: from } } },
      _sum: { amount: true },
    }),
    db.journalLine.groupBy({
      by: ['accountId', 'side'],
      where: { journalEntry: { entryDate: { gte: from, lte: to } } },
      _sum: { amount: true },
    }),
  ]);
  const sum = (groups: typeof before, accountId: number, side: string) =>
    groups.find((g) => g.accountId === accountId && g.side === side)?._sum.amount ?? 0;

  let debitTotal = 0;
  let creditTotal = 0;
  let closingDebitTotal = 0;
  let closingCreditTotal = 0;
  const rows: TrialBalanceDto['rows'] = [];
  for (const a of accounts) {
    const bd = sum(before, a.id, 'DEBIT');
    const bc = sum(before, a.id, 'CREDIT');
    const d = sum(during, a.id, 'DEBIT');
    const c = sum(during, a.id, 'CREDIT');
    if (bd + bc + d + c === 0 && !a.isActive) continue;
    const openingBalance = signed(a, 'DEBIT', bd) + signed(a, 'CREDIT', bc);
    const closingBalance = openingBalance + signed(a, 'DEBIT', d) + signed(a, 'CREDIT', c);
    debitTotal += d;
    creditTotal += c;
    const debitSideBalance = a.normalSide === 'DEBIT' ? closingBalance : -closingBalance;
    if (debitSideBalance >= 0) closingDebitTotal += debitSideBalance;
    else closingCreditTotal += -debitSideBalance;
    rows.push({
      accountId: a.id,
      accountCode: a.code,
      accountName: a.name,
      category: a.category,
      normalSide: a.normalSide,
      openingBalance,
      debitTotal: d,
      creditTotal: c,
      closingBalance,
    });
  }
  return {
    period,
    rows,
    debitTotal,
    creditTotal,
    closingDebitTotal,
    closingCreditTotal,
    isBalanced: debitTotal === creditTotal && closingDebitTotal === closingCreditTotal,
  };
}

function nextPeriod(period: string): string {
  const [y, m] = period.split('-').map(Number) as [number, number];
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
}

export interface MonthlySummaryDto {
  period: string;
  salesAmount: number;
  costAmount: number;
  grossProfit: number;
  grossProfitRate: number;
  receivableBalance: number;
  reprintCount: number;
  orderCount: number;
  onTimeDeliveryRate: number | null;
}

/**
 * 月次集計（F14-06、08 §7）。
 * 売上＝売上高(4110)の当月純額、原価＝5xxx 科目の当月純額、売掛金残高＝試算表の売掛金(1130)残高。
 * 【仮定】原価は仕訳ベース（cost_entries の ACTUAL が仕訳化されたもの）。見込み原価は含めない。
 */
export async function monthlySummary(db: Db, fromPeriod: string, toPeriod: string): Promise<MonthlySummaryDto[]> {
  if (fromPeriod > toPeriod) throw new AppError('VALIDATION_ERROR', '期間の指定が逆です。');
  const items: MonthlySummaryDto[] = [];
  let p = fromPeriod;
  for (let guard = 0; p <= toPeriod && guard < 120; guard++, p = nextPeriod(p)) {
    const tb = await trialBalance(db, p);
    const net = (pred: (code: string) => boolean) =>
      tb.rows.filter((r) => pred(r.accountCode)).reduce((s, r) => s + (r.closingBalance - r.openingBalance), 0);
    const salesAmount = net((c) => c === '4110');
    const costAmount = net((c) => c.startsWith('5'));
    const grossProfit = salesAmount - costAmount;
    const { from, to } = periodRange(p);
    const [reprintCount, orderCount] = await Promise.all([
      db.workOrder.count({ where: { kind: 'REPRINT', issueDate: { gte: from, lte: to } } }),
      db.order.count({ where: { orderDate: { gte: from, lte: to } } }),
    ]);
    items.push({
      period: p,
      salesAmount,
      costAmount,
      grossProfit,
      grossProfitRate: salesAmount === 0 ? 0 : Math.round((grossProfit / salesAmount) * 1000) / 10,
      receivableBalance: tb.rows.find((r) => r.accountCode === '1130')?.closingBalance ?? 0,
      reprintCount,
      orderCount,
      onTimeDeliveryRate: await onTimeDeliveryRate(db, from, to),
    });
  }
  return items;
}

/**
 * 納期遵守率（08 §7）：月内に全数出荷した受注のうち、最後の出荷日 ≤ 確定納期 の割合（%、小数1桁）。
 * 出荷は確定済み（SHIPPED）だけを使う。対象の受注がなければ null。
 * 【仮定】分納の合意で残りの予定日を変えた場合も、比較するのは受注の確定納期（confirmedDueDate）。
 */
export async function onTimeDeliveryRate(db: Db, from: string, to: string): Promise<number | null> {
  // 月内に確定出荷がある受注だけを候補にし、各受注の全出荷から「全数出荷した日」を求める
  const candidates = await db.order.findMany({
    where: { shipments: { some: { status: 'SHIPPED', shipmentDate: { gte: from, lte: to } } } },
    select: {
      quantity: true,
      confirmedDueDate: true,
      shipments: { where: { status: 'SHIPPED' }, select: { quantity: true, shipmentDate: true } },
    },
  });
  let total = 0;
  let onTime = 0;
  for (const o of candidates) {
    const shipped = o.shipments.reduce((s, x) => s + x.quantity, 0);
    if (shipped < o.quantity) continue; // まだ残数がある
    const last = o.shipments.reduce((m, x) => (x.shipmentDate > m ? x.shipmentDate : m), '');
    if (last < from || last > to) continue; // 全数出荷した月が別の月
    total += 1;
    if (last <= o.confirmedDueDate) onTime += 1;
  }
  return total === 0 ? null : Math.round((onTime / total) * 1000) / 10;
}

// ---------------------------------------------------------------- 勘定科目マスタ

export interface AccountInput {
  code: string;
  name: string;
  category: string;
  normalSide: string;
  yayoiName?: string | null;
  isActive?: boolean;
}

function accountDto(a: Account) {
  return {
    id: a.id,
    code: a.code,
    name: a.name,
    category: a.category,
    normalSide: a.normalSide,
    yayoiName: a.yayoiName,
    isSystem: a.isSystem,
    isActive: a.isActive,
  };
}

export async function listAccounts(db: Db) {
  return { items: (await db.account.findMany({ orderBy: { code: 'asc' } })).map(accountDto) };
}

export async function createAccount(db: Db, input: AccountInput) {
  if (await db.account.findUnique({ where: { code: input.code } })) {
    throw new AppError('CONFLICT', `勘定科目コード ${input.code} は登録済みです。`);
  }
  const a = await db.account.create({
    data: {
      code: input.code,
      name: input.name,
      category: input.category,
      normalSide: input.normalSide,
      yayoiName: input.yayoiName ?? null,
      isActive: input.isActive ?? true,
    },
  });
  return accountDto(a);
}

/** システム科目（自動仕訳で使う科目）はコード・区分・正常残高・使用停止を変えられない。名前と弥生名は変更可 */
export async function updateAccount(db: Db, id: number, input: AccountInput) {
  const a = await db.account.findUnique({ where: { id } });
  if (!a) throw new AppError('NOT_FOUND', '勘定科目が見つかりません。');
  if (
    a.isSystem &&
    (input.code !== a.code || input.category !== a.category || input.normalSide !== a.normalSide || input.isActive === false)
  ) {
    throw new AppError('BUSINESS_RULE', 'システム科目のコード・区分・貸借区分・使用停止は変更できません。');
  }
  if (input.code !== a.code) {
    if (await db.journalLine.findFirst({ where: { accountId: id } })) {
      throw new AppError('BUSINESS_RULE', '仕訳で使用済みの勘定科目のコードは変更できません。');
    }
    if (await db.account.findUnique({ where: { code: input.code } })) {
      throw new AppError('CONFLICT', `勘定科目コード ${input.code} は登録済みです。`);
    }
  }
  const updated = await db.account.update({
    where: { id },
    data: {
      code: input.code,
      name: input.name,
      category: input.category,
      normalSide: input.normalSide,
      yayoiName: input.yayoiName === undefined ? a.yayoiName : input.yayoiName,
      isActive: input.isActive ?? a.isActive,
    },
  });
  return accountDto(updated);
}
