import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireUser } from '../plugins/auth.js';
import { AppError } from '../plugins/errorHandler.js';

const ListQuery = z.object({
  unreadOnly: z.enum(['true', 'false']).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

/**
 * 画面内通知。
 * TODO: notifications テーブルが schema.prisma に追加されたら、自分宛の通知を返す・既読にする実装にする。
 * それまでは通知は常に0件として扱う。
 */
export async function notificationsRoutes(app: FastifyInstance): Promise<void> {
  // operationId: listNotifications
  app.get('/notifications', async (request) => {
    requireUser(request);
    const { page, pageSize } = ListQuery.parse(request.query ?? {});
    return { items: [], page, pageSize, total: 0, unreadCount: 0 };
  });

  // operationId: markNotificationRead
  app.post('/notifications/:notificationId/read', async (request) => {
    requireUser(request);
    z.object({ notificationId: z.coerce.number().int().positive() }).parse(request.params);
    throw new AppError('NOT_FOUND', '通知が見つかりません。');
  });

  // operationId: markAllNotificationsRead
  app.post('/notifications/read-all', async (request, reply) => {
    requireUser(request);
    return reply.status(204).send();
  });
}
