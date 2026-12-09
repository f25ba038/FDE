import type { PrismaClient } from '@prisma/client';
import cron from 'node-cron';
import { fromBusinessDate, toBusinessDate } from '../lib/date.js';
import { notify } from '../services/notificationService.js';
import { runMailQueue } from './mailQueue.js';
import { runQuoteExpiry } from './quoteExpiry.js';

type Log = { info: (msg: string) => void; error: (obj: unknown, msg?: string) => void };

const TZ = 'Asia/Tokyo';

/**
 * 支払期日の超過（毎朝）。発行済みで未入金残のある請求書のうち期日 < 今日のものを、
 * 経理全員と担当営業へ通知する。同じ請求書は1日1回まで。invoices は読むだけ。
 */
export async function runPaymentOverdue(prisma: PrismaClient, now: Date = new Date()): Promise<number> {
  const today = toBusinessDate(now);
  const invoices = await prisma.invoice.findMany({
    where: { status: { in: ['ISSUED', 'PARTIALLY_PAID'] }, dueDate: { lt: today } },
    include: { customer: { select: { name: true, salesUserId: true } } },
  });
  const todayStart = fromBusinessDate(today);
  let count = 0;
  for (const inv of invoices) {
    const remaining = inv.totalAmount - inv.paidAmount;
    if (remaining <= 0) continue;
    const linkPath = `/invoices/${inv.id}`;
    const already = await prisma.notification.count({
      where: { eventType: 'PAYMENT_OVERDUE', linkPath, createdAt: { gte: todayStart } },
    });
    if (already > 0) continue;
    await notify(prisma, {
      event: 'PAYMENT_OVERDUE',
      roles: ['ACCOUNTING'],
      userIds: inv.customer.salesUserId ? [inv.customer.salesUserId] : [],
      title: `支払期日を過ぎた請求があります（${inv.invoiceNo ?? `#${inv.id}`}）`,
      body: `${inv.customerName} / 期日 ${inv.dueDate} / 未入金 ${remaining}円`,
      linkPath,
    });
    count++;
  }
  return count;
}

async function guarded(log: Log, name: string, fn: () => Promise<unknown>) {
  try {
    const r = await fn();
    log.info(`[job:${name}] ${JSON.stringify(r)}`);
  } catch (err) {
    log.error(err, `[job:${name}] failed`);
  }
}

/**
 * 定期処理を起動する（server.ts から。テストでは呼ばない）。止めるときは返り値の stop()。
 * - 見積の期限切れ・仮押さえの解放：毎日 0:00
 * - 支払期日の超過通知：毎朝 8:00
 * - メール送信キュー：1分ごと
 */
export function startScheduler(prisma: PrismaClient, log: Log): { stop: () => void } {
  let mailRunning = false;
  const tasks = [
    cron.schedule('0 0 * * *', () => guarded(log, 'quoteExpiry', () => runQuoteExpiry(prisma)), { timezone: TZ }),
    cron.schedule('0 8 * * *', () => guarded(log, 'paymentOverdue', () => runPaymentOverdue(prisma)), { timezone: TZ }),
    cron.schedule(
      '* * * * *',
      async () => {
        if (mailRunning) return; // 前回がまだ終わっていなければ飛ばす
        mailRunning = true;
        try {
          await guarded(log, 'mailQueue', () => runMailQueue(prisma, undefined));
        } finally {
          mailRunning = false;
        }
      },
      { timezone: TZ },
    ),
  ];
  return { stop: () => tasks.forEach((t) => t.stop()) };
}
