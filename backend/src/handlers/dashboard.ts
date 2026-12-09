import type { FastifyInstance } from 'fastify';
import { requireRole } from '../plugins/auth.js';
import { getSummary, listTasks } from '../services/dashboardService.js';

const STAFF = ['SALES', 'PRODUCTION', 'ACCOUNTING', 'SHIPPING', 'ADMIN'] as const;

export async function dashboardRoutes(app: FastifyInstance): Promise<void> {
  // operationId: getDashboardSummary
  app.get('/dashboard/summary', async (request) => {
    requireRole(request, ...STAFF);
    return getSummary(app.prisma);
  });

  // operationId: listMyTasks
  app.get('/me/tasks', async (request) => {
    const user = requireRole(request, ...STAFF);
    return { items: await listTasks(app.prisma, user) };
  });
}
