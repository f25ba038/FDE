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
  'INVOICE_SENT',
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
  'INVOICE_SENT',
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
  /** 社内画面のパス。省略時、caseId があれば `/cases/{caseId}` */
  linkPath?: string;
  /**
   * 顧客ユーザー向けのパス（`/portal/...`）。省略時は linkPath が `/portal` で始まればそれ、
   * なければ caseId があれば `/portal/cases/{caseId}`、それもなければ `/portal`。
   */
  portalLinkPath?: string;
  /** メールに添付する帳票（documents.id）。メールを送るイベントのときだけ添付される */
  documentIds?: number[];
}

const isPortalPath = (p: string | undefined | null): p is string => !!p && (p === '/portal' || p.startsWith('/portal/'));

/** 社内ユーザー向けと顧客ユーザー向けのリンクを決める */
export function resolveLinks(input: Pick<NotifyInput, 'linkPath' | 'portalLinkPath' | 'caseId'>): {
  staff: string | null;
  customer: string;
} {
  const caseLink = input.caseId != null ? `/cases/${input.caseId}` : null;
  const staff = input.linkPath != null && !isPortalPath(input.linkPath) ? input.linkPath : caseLink;
  const customer =
    input.portalLinkPath ??
    (isPortalPath(input.linkPath) ? input.linkPath : input.caseId != null ? `/portal/cases/${input.caseId}` : '/portal');
  return { staff, customer };
}

/**
 * 通知を作る（宛先ごとに notifications に1行）。宛先は userIds・roles・customerId の和集合（重複は1件）。
 * 作成した件数を返す。宛先が0人なら何もしない。
 * - 業務処理と同じトランザクション（tx）で呼んでも、確定後に prisma で呼んでもよい。
 * - リンクは宛先が顧客ユーザーなら `/portal/...`（portalLinkPath）、社内ユーザーなら linkPath。
 * - メールは email_status=PENDING にして積むだけ（送信は jobs/mailQueue.ts）。
 *   documentIds があれば notification_attachments に記録し、送信時に添付する。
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

  const recipients = await db.user.findMany({ where: { id: { in: [...ids] } }, select: { id: true, role: true } });
  const roleOf = new Map(recipients.map((u) => [u.id, u.role]));
  const links = resolveLinks(input);
  const emailStatus = EMAIL_EVENTS.has(input.event) ? 'PENDING' : 'NONE';
  const documentIds = emailStatus === 'PENDING' ? [...new Set(input.documentIds ?? [])] : [];
  const rows = [...ids].map((userId) => ({
    userId,
    eventType: input.event,
    title: input.title,
    body: input.body ?? null,
    linkPath: roleOf.get(userId) === 'CUSTOMER' ? links.customer : links.staff,
    caseId: input.caseId ?? null,
    emailStatus,
  }));

  if (documentIds.length === 0) {
    const result = await db.notification.createMany({ data: rows });
    return result.count;
  }
  for (const data of rows) {
    await db.notification.create({
      data: { ...data, attachments: { create: documentIds.map((documentId) => ({ documentId })) } },
    });
  }
  return rows.length;
}
