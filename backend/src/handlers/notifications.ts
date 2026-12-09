import type { FastifyInstance } from 'fastify';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { requireUser } from '../plugins/auth.js';
import { AppError } from '../plugins/errorHandler.js';

const ListQuery = z.object({
  unreadOnly: z.enum(['true', 'false']).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

/** 画面内通知（自分宛のみ。03_アーキテクチャ.md §6） */
export async function notificationsRoutes(app: FastifyInstance): Promise<void> {
  // operationId: listNotifications
  app.get('/notifications', async (request) => {
    const user = requireUser(request);
    const { unreadOnly, page, pageSize } = ListQuery.parse(request.query ?? {});
    const where: Prisma.NotificationWhereInput = { userId: user.id, ...(unreadOnly === 'true' ? { readAt: null } : {}) };
    const [total, unreadCount, rows] = await Promise.all([
      app.prisma.notification.count({ where }),
      app.prisma.notification.count({ where: { userId: user.id, readAt: null } }),
      app.prisma.notification.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
    ]);
    return {
      items: rows.map((n) => ({
        id: n.id,
        eventType: n.eventType,
        title: n.title,
        body: n.body,
        linkPath: n.linkPath,
        caseId: n.caseId,
        readAt: n.readAt?.toISOString() ?? null,
        createdAt: n.createdAt.toISOString(),
      })),
      page,
      pageSize,
      total,
      unreadCount,
    };
  });

  // operationId: markNotificationRead
  app.post('/notifications/:notificationId/read', async (request, reply) => {
    const user = requireUser(request);
    const { notificationId } = z.object({ notificationId: z.coerce.number().int().positive() }).parse(request.params);
    // 他人の通知は「存在しない」扱い
    const n = await app.prisma.notification.findFirst({ where: { id: notificationId, userId: user.id } });
    if (!n) throw new AppError('NOT_FOUND', '通知が見つかりません。');
    if (!n.readAt) await app.prisma.notification.update({ where: { id: n.id }, data: { readAt: new Date() } });
    return reply.status(204).send();
  });

  // operationId: markAllNotificationsRead
  app.post('/notifications/read-all', async (request, reply) => {
    const user = requireUser(request);
    await app.prisma.notification.updateMany({ where: { userId: user.id, readAt: null }, data: { readAt: new Date() } });
    return reply.status(204).send();
  });
}
