import type { Prisma, PrismaClient } from '@prisma/client';
import { formatNumber, periodKey, SEQUENCE_KEYS, type NumberKind } from '../domain/numbering.js';
import { toBusinessDate } from '../lib/date.js';

type Db = PrismaClient | Prisma.TransactionClient;

/**
 * 業務番号を払い出す（number_sequences を 1 進めて書式化する）。
 * 必ず、番号を使うレコードの作成と同じトランザクション（tx）の中で呼ぶこと。
 * 例: await nextNumber(tx, 'R') → 'R2612-0001'
 */
export async function nextNumber(db: Db, kind: NumberKind, at: Date = new Date()): Promise<string> {
  const date = toBusinessDate(at);
  const sequenceKey = SEQUENCE_KEYS[kind];
  const period = periodKey(kind, date);
  const row = await db.numberSequence.upsert({
    where: { sequenceKey_period: { sequenceKey, period } },
    create: { sequenceKey, period, lastValue: 1 },
    update: { lastValue: { increment: 1 } },
  });
  return formatNumber(kind, date, row.lastValue);
}
