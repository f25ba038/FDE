import type { Prisma, PrismaClient } from '@prisma/client';

type Db = PrismaClient | Prisma.TransactionClient;

/** 通知イベントコード（docs/design/03_アーキテクチャ.md §6） */
export const NOTIFICATION_EVENTS = [
  'CASE_RECEIVED_FROM_PORTAL',
  'DUE_DATE_INQUIRY_REQUESTED',
  'DUE_DATE_ANSWERED',
  'APPROVAL_REQUESTED',
  'APPROVAL_DECIDED',
  'QUOTE_SENT',
  'QUOTE_ACCEPTED',
  'ORDER_CONFIRMED',
  'PREFLIGHT_NG',
  'WORK_ORDER_ISSUED',
  'SHORTAGE_SPLIT_REQUESTED',
  'READY_TO_SHIP',
  'DELIVERY_COMPLETED',
  'DELIVERY_NOTE_SENT',
  'INVOICE_ISSUED',
  'PAYMENT_OVERDUE',
] as const;
export type NotificationEvent = (typeof NOTIFICATION_EVENTS)[number];

/** メールも送るイベント（§6 の「メール」列が ○ のもの） */
const EMAIL_EVENTS: ReadonlySet<NotificationEvent> = new Set<NotificationEvent>([
  'CASE_RECEIVED_FROM_PORTAL',
  'DUE_DATE_INQUIRY_REQUESTED',
  'DUE_DATE_ANSWERED',
  'APPROVAL_REQUESTED',
  'APPROVAL_DECIDED',
  'QUOTE_SENT',
  'QUOTE_ACCEPTED',
  'ORDER_CONFIRMED',
  'PREFLIGHT_NG',
  'SHORTAGE_SPLIT_REQUESTED',
  'DELIVERY_COMPLETED',
  'DELIVERY_NOTE_SENT',
  'INVOICE_ISSUED',
  'PAYMENT_OVERDUE',
]);

export type Role = 'CUSTOMER' | 'SALES' | 'PRODUCTION' | 'ACCOUNTING' | 'SHIPPING' | 'ADMIN';

export interface NotifyInput {
  event: NotificationEvent;
  /** 宛先ユーザー（個別指定） */
  userIds?: number[];
  /** 宛先ロール（そのロールの有効なユーザー全員） */
  roles?: Role[];
  /** 宛先に、この顧客の顧客ユーザー全員を加える */
  customerId?: number;
  caseId?: number;
  title: string;
  body?: string;
  /** 画面のパス。省略時、caseId があれば `/cases/{caseId}` */
  linkPath?: string;
}

/**
 * 通知を作る（宛先ごとに notifications に1行）。宛先は userIds・roles・customerId の和集合（重複は1件）。
 * 作成した件数を返す。宛先が0人なら何もしない。
 * - 業務処理と同じトランザクション（tx）で呼んでも、確定後に prisma で呼んでもよい。
 * - メールは email_status=PENDING にして積むだけ。
 *   TODO: jobs/ の送信キュー（1分ごと、nodemailer、MAIL_TRANSPORT=console|smtp）で PENDING を送って SENT/FAILED にする。
 */
export async function notify(db: Db, input: NotifyInput): Promise<number> {
  const ids = new Set<number>(input.userIds ?? []);
  const or: Prisma.UserWhereInput[] = [];
  if (input.roles?.length) or.push({ role: { in: input.roles } });
  if (input.customerId != null) or.push({ role: 'CUSTOMER', customerId: input.customerId });
  if (or.length > 0) {
    const users = await db.user.findMany({ where: { isActive: true, OR: or }, select: { id: true } });
    for (const u of users) ids.add(u.id);
  }
  if (ids.size === 0) return 0;

  const linkPath = input.linkPath ?? (input.caseId != null ? `/cases/${input.caseId}` : null);
  const emailStatus = EMAIL_EVENTS.has(input.event) ? 'PENDING' : 'NONE';
  const result = await db.notification.createMany({
    data: [...ids].map((userId) => ({
      userId,
      eventType: input.event,
      title: input.title,
      body: input.body ?? null,
      linkPath,
      caseId: input.caseId ?? null,
      emailStatus,
    })),
  });
  return result.count;
}
