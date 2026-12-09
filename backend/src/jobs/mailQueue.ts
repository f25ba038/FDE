import type { PrismaClient } from '@prisma/client';
import nodemailer, { type Transporter } from 'nodemailer';
import { readDocument } from '../services/documentService.js';

/**
 * メール送信キュー（1分ごと）。notifications.email_status=PENDING を送って SENT / FAILED にする。
 * - MAIL_TRANSPORT=console（既定）：送らずにログへ出して SENT にする（開発・実習用）
 * - MAIL_TRANSPORT=smtp：SMTP_HOST / SMTP_PORT / SMTP_USER / SMTP_PASS / MAIL_FROM で送る（Mailpit なら 1025）
 * 宛先にメールアドレスがないユーザー、添付ファイルが読めないものは FAILED にする。
 * notification_attachments の帳票（見積書 PDF・納品明細 Excel・請求書 PDF など）を添付する。
 */
export interface MailAttachment {
  filename: string;
  content: Buffer;
}

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  attachments?: MailAttachment[];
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
    await transport.sendMail({ from, to: m.to, subject: m.subject, text: m.text, attachments: m.attachments ?? [] });
  };
}

export async function runMailQueue(
  prisma: PrismaClient,
  send: SendMail = defaultSender(),
  batchSize = 50,
): Promise<{ sent: number; failed: number }> {
  const rows = await prisma.notification.findMany({
    where: { emailStatus: 'PENDING' },
    include: {
      user: { select: { email: true, isActive: true } },
      attachments: { include: { document: true }, orderBy: { id: 'asc' } },
    },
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
      const attachments: MailAttachment[] = [];
      for (const a of n.attachments) {
        attachments.push({ filename: a.document.fileName, content: await readDocument(a.document) });
      }
      await send({
        to: n.user.email,
        subject: `[PrintLink] ${n.title}`,
        text,
        ...(attachments.length ? { attachments } : {}),
      });
      await prisma.notification.update({ where: { id: n.id }, data: { emailStatus: 'SENT', emailedAt: new Date() } });
      sent++;
    } catch {
      await prisma.notification.update({ where: { id: n.id }, data: { emailStatus: 'FAILED' } });
      failed++;
    }
  }
  return { sent, failed };
}
