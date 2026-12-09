import type { PrismaClient } from '@prisma/client';
import { assertQuoteTransition, type QuoteStatus } from '../domain/caseStatus.js';
import { isExpired, releaseReservation, type Reservation, type ReservationStatus } from '../domain/schedule.js';
import { toBusinessDate } from '../lib/date.js';

/**
 * 定期処理（毎日0時）：有効期限切れの見積を EXPIRED にし、仮押さえの工程予約を解放する。
 * - 見積：SENT かつ valid_until < 今日 → EXPIRED
 * - 予約：期限切れの見積の案件にある TENTATIVE 予約、および hold_expires_on を過ぎた TENTATIVE 予約 → RELEASED
 * TODO: node-cron で毎日 0:00（Asia/Tokyo）に起動する（server.ts 側）
 */
export async function runQuoteExpiry(prisma: PrismaClient, now: Date = new Date()) {
  const today = toBusinessDate(now);

  return prisma.$transaction(async (tx) => {
    const quotes = await tx.quote.findMany({ where: { status: 'SENT', validUntil: { lt: today } } });
    for (const q of quotes) {
      assertQuoteTransition(q.status as QuoteStatus, 'EXPIRED');
      await tx.quote.update({ where: { id: q.id }, data: { status: 'EXPIRED', version: { increment: 1 } } });
      await tx.caseActivity.create({
        data: { caseId: q.caseId, type: 'QUOTE_EXPIRED', message: `見積 ${q.quoteNo}-${q.revision} が有効期限切れになりました` },
      });
    }
    const expiredCaseIds = new Set(quotes.map((q) => q.caseId));

    const tentative = await tx.scheduleReservation.findMany({ where: { status: 'TENTATIVE' } });
    let releasedCount = 0;
    for (const r of tentative) {
      const domainR = { ...r, status: r.status as ReservationStatus } as unknown as Reservation;
      const byQuote = expiredCaseIds.has(r.caseId);
      if (!byQuote && !isExpired(domainR, now)) continue;
      const released = releaseReservation(domainR);
      if (released.status === domainR.status) continue;
      await tx.scheduleReservation.update({
        where: { id: r.id },
        data: {
          status: released.status,
          releasedReason: byQuote ? 'QUOTE_EXPIRED' : 'HOLD_EXPIRED',
          version: { increment: 1 },
        },
      });
      releasedCount++;
    }
    return { expiredQuoteCount: quotes.length, releasedReservationCount: releasedCount };
  });
}
