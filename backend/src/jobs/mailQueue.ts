import type { PrismaClient } from '@prisma/client';
import nodemailer, { type Transporter } from 'nodemailer';

/**
 * メール送信キュー（1分ごと）。notifications.email_status=PENDING を送って SENT / FAILED にする。
 * - MAIL_TRANSPORT=console（既定）：送らずにログへ出して SENT にする（開発・実習用）
 * - MAIL_TRANSPORT=smtp：SMTP_HOST / SMTP_PORT / SMTP_USER / SMTP_PASS / MAIL_FROM で送る（Mailpit なら 1025）
 * 宛先にメールアドレスがないユーザーは FAILED にする。
 * TODO: QUOTE_SENT は見積書 PDF を添付する（03 §6）。今は本文に画面のリンクだけ。
 */
export interface MailMessage {
  to: string;
  subject: string;
  text: string;
}

export type SendMail = (msg: MailMessage) => Promise<void>;

let cachedTransport: Transporter | null = null;

export function defaultSender(log: (msg: string) => void = console.log): SendMail {
  const mode = process.env.MAIL_TRANSPORT ?? 'console';
  if (mode !== 'smtp') {
    return async (m) => log(`[mail:console] to=${m.to} subject=${m.subject}\n${m.text}`);
  }
  cachedTransport ??= nodemailer.createTransport({
    host: process.env.SMTP_HOST ?? 'localhost',
    port: Number(process.env.SMTP_PORT ?? 1025),
    secure: process.env.SMTP_SECURE === 'true',
    ...(process.env.SMTP_USER ? { auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS ?? '' } } : {}),
  });
  const from = process.env.MAIL_FROM ?? 'PrintLink <no-reply@printlink.local>';
  const transport = cachedTransport;
  return async (m) => {
    await transport.sendMail({ from, to: m.to, subject: m.subject, text: m.text });
  };
}

export async function runMailQueue(
  prisma: PrismaClient,
  send: SendMail = defaultSender(),
  batchSize = 50,
): Promise<{ sent: number; failed: number }> {
  const rows = await prisma.notification.findMany({
    where: { emailStatus: 'PENDING' },
    include: { user: { select: { email: true, isActive: true } } },
    orderBy: { id: 'asc' },
    take: batchSize,
  });
  const baseUrl = process.env.APP_BASE_URL ?? 'http://localhost:5173';
  let sent = 0;
  let failed = 0;
  for (const n of rows) {
    try {
      if (!n.user.isActive || !n.user.email) throw new Error('宛先がありません');
      const text = [n.body ?? '', n.linkPath ? `${baseUrl}${n.linkPath}` : ''].filter(Boolean).join('\n\n');
      await send({ to: n.user.email, subject: `[PrintLink] ${n.title}`, text });
      await prisma.notification.update({ where: { id: n.id }, data: { emailStatus: 'SENT', emailedAt: new Date() } });
      sent++;
    } catch {
      await prisma.notification.update({ where: { id: n.id }, data: { emailStatus: 'FAILED' } });
      failed++;
    }
  }
  return { sent, failed };
}
