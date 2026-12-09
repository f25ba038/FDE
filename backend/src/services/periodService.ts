import type { AccountingPeriod, PrismaClient } from '@prisma/client';
import { AppError } from '../plugins/errorHandler.js';
import { periodRange, trialBalance } from './ledgerService.js';

/**
 * 月次締め（08_会計設計.md §6、SCR-094）。
 * - 締め：前月（それより前の仕訳がある月）がすべて締まっていること、試算表の貸借一致
 * - 締めた月の日付では仕訳を作れない（journalService.postJournal が確認する）
 * - 解除：管理者のみ（ハンドラーで確認）。翌月以降が締まっていないこと
 */

export interface AccountingPeriodDto {
  period: string;
  status: 'OPEN' | 'CLOSED';
  closedByName: string | null;
  closedAt: string | null;
  /** 直近の締め解除の理由・実行者・日時（解除したことがなければ null） */
  reopenReason: string | null;
  reopenedByName: string | null;
  reopenedAt: string | null;
}

async function toDto(prisma: PrismaClient, rows: AccountingPeriod[]): Promise<AccountingPeriodDto[]> {
  const ids = [...new Set(rows.flatMap((r) => [r.closedBy, r.reopenedBy]).filter((v): v is number => v != null))];
  const users = ids.length ? await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }) : [];
  const names = new Map(users.map((u) => [u.id, u.name]));
  return rows.map((r) => ({
    period: r.period,
    status: r.status === 'CLOSED' ? 'CLOSED' : 'OPEN',
    closedByName: r.closedBy != null ? names.get(r.closedBy) ?? null : null,
    closedAt: r.closedAt?.toISOString() ?? null,
    reopenReason: r.reopenReason,
    reopenedByName: r.reopenedBy != null ? names.get(r.reopenedBy) ?? null : null,
    reopenedAt: r.reopenedAt?.toISOString() ?? null,
  }));
}

/** 会計月の一覧：accounting_periods の行と、仕訳がある月（行がなければ OPEN）を合わせて新しい順 */
export async function listPeriods(prisma: PrismaClient): Promise<AccountingPeriodDto[]> {
  const [rows, journalPeriods] = await Promise.all([
    prisma.accountingPeriod.findMany(),
    prisma.journalEntry.findMany({ distinct: ['period'], select: { period: true } }),
  ]);
  const map = new Map(rows.map((r) => [r.period, r]));
  const dtos = await toDto(prisma, rows);
  for (const { period } of journalPeriods) {
    if (!map.has(period)) dtos.push({
      period,
      status: 'OPEN',
      closedByName: null,
      closedAt: null,
      reopenReason: null,
      reopenedByName: null,
      reopenedAt: null,
    });
  }
  return dtos.sort((a, b) => b.period.localeCompare(a.period));
}

export async function closePeriod(prisma: PrismaClient, period: string, userId: number): Promise<AccountingPeriodDto> {
  const current = await prisma.accountingPeriod.findUnique({ where: { period } });
  if (current?.status === 'CLOSED') throw new AppError('INVALID_STATE', `会計月 ${period} はすでに締め済みです。`);

  const openBefore = await prisma.accountingPeriod.findFirst({ where: { period: { lt: period }, status: { not: 'CLOSED' } } });
  const closedSet = new Set(
    (await prisma.accountingPeriod.findMany({ where: { period: { lt: period }, status: 'CLOSED' }, select: { period: true } })).map(
      (r) => r.period,
    ),
  );
  const journalBefore = await prisma.journalEntry.findMany({
    where: { period: { lt: period } },
    distinct: ['period'],
    select: { period: true },
  });
  const unclosed = [openBefore?.period, ...journalBefore.map((j) => j.period).filter((p) => !closedSet.has(p))].filter(
    (p): p is string => !!p,
  );
  if (unclosed.length > 0) {
    throw new AppError('BUSINESS_RULE', `前月までの会計月が締まっていません（${[...new Set(unclosed)].sort().join(', ')}）。`);
  }

  const tb = await trialBalance(prisma, period);
  if (!tb.isBalanced) {
    throw new AppError('BUSINESS_RULE', `試算表の貸借が一致しません（借方 ${tb.debitTotal} / 貸方 ${tb.creditTotal}）。`);
  }

  const row = await prisma.accountingPeriod.upsert({
    where: { period },
    create: { period, status: 'CLOSED', closedBy: userId, closedAt: new Date() },
    update: { status: 'CLOSED', closedBy: userId, closedAt: new Date() },
  });
  return (await toDto(prisma, [row]))[0]!;
}

export type ClosingWarningCode = 'UNBILLED_SALES' | 'UNALLOCATED_PAYMENTS' | 'ESTIMATED_COSTS';

export interface ClosingWarningsDto {
  period: string;
  hasWarnings: boolean;
  items: { code: ClosingWarningCode; message: string; count: number; amount: number }[];
}

/**
 * 締め前の警告（SCR-094）。締めは止めず、確認を促すだけ。月末日（periodRange の to）までの日付を対象にする。
 * - UNBILLED_SALES：未請求の売上（ACTIVE で、取消以外の請求書に載っていない）
 * - UNALLOCATED_PAYMENTS：未消込残のある入金（入金額＋手数料 − 消込済み）
 * - ESTIMATED_COSTS：見込み（ESTIMATE）のままの原価（実額の入力漏れ）
 */
export async function closingWarnings(prisma: PrismaClient, period: string): Promise<ClosingWarningsDto> {
  const { to } = periodRange(period);
  const [sales, payments, costs] = await Promise.all([
    prisma.sale.findMany({
      where: {
        status: 'ACTIVE',
        salesDate: { lte: to },
        invoiceLines: { none: { invoice: { status: { not: 'CANCELLED' } } } },
      },
      select: { amount: true, taxAmount: true },
    }),
    prisma.payment.findMany({
      where: { status: 'ACTIVE', receivedDate: { lte: to } },
      select: { amount: true, feeAmount: true, allocatedAmount: true },
    }),
    prisma.costEntry.findMany({ where: { kind: 'ESTIMATE', costDate: { lte: to } }, select: { amount: true } }),
  ]);
  const unallocated = payments.map((p) => p.amount + p.feeAmount - p.allocatedAmount).filter((v) => v > 0);
  const items: ClosingWarningsDto['items'] = [];
  if (sales.length > 0) {
    items.push({
      code: 'UNBILLED_SALES',
      message: `未請求の売上が ${sales.length} 件あります。`,
      count: sales.length,
      amount: sales.reduce((s, x) => s + x.amount + x.taxAmount, 0),
    });
  }
  if (unallocated.length > 0) {
    items.push({
      code: 'UNALLOCATED_PAYMENTS',
      message: `消込が済んでいない入金が ${unallocated.length} 件あります。`,
      count: unallocated.length,
      amount: unallocated.reduce((s, v) => s + v, 0),
    });
  }
  if (costs.length > 0) {
    items.push({
      code: 'ESTIMATED_COSTS',
      message: `見込みのままの原価が ${costs.length} 件あります（実額を入力してください）。`,
      count: costs.length,
      amount: costs.reduce((s, x) => s + x.amount, 0),
    });
  }
  return { period, hasWarnings: items.length > 0, items };
}


/** 締めの解除。理由・実行者・日時を accounting_periods に残す（直近の1回分） */
export async function reopenPeriod(
  prisma: PrismaClient,
  period: string,
  opts: { reason?: string; userId?: number } = {},
): Promise<AccountingPeriodDto> {
  const current = await prisma.accountingPeriod.findUnique({ where: { period } });
  if (current?.status !== 'CLOSED') throw new AppError('INVALID_STATE', `会計月 ${period} は締められていません。`);
  const laterClosed = await prisma.accountingPeriod.findFirst({ where: { period: { gt: period }, status: 'CLOSED' } });
  if (laterClosed) {
    throw new AppError('BUSINESS_RULE', `翌月以降（${laterClosed.period}）が締め済みのため解除できません。`);
  }
  const row = await prisma.accountingPeriod.update({
    where: { period },
    data: {
      status: 'OPEN',
      closedBy: null,
      closedAt: null,
      reopenReason: opts.reason ?? null,
      reopenedBy: opts.userId ?? null,
      reopenedAt: new Date(),
    },
  });
  return (await toDto(prisma, [row]))[0]!;
}
