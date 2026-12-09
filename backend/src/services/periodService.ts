import type { AccountingPeriod, PrismaClient } from '@prisma/client';
import { AppError } from '../plugins/errorHandler.js';
import { trialBalance } from './ledgerService.js';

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
