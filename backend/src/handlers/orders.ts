import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireRole } from '../plugins/auth.js';
import * as svc from '../services/orderService.js';

const READ_ROLES = ['SALES', 'PRODUCTION', 'ACCOUNTING', 'SHIPPING', 'ADMIN'] as const;

const DateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, '日付は YYYY-MM-DD 形式で入力してください。');
const Id = z.coerce.number().int().positive();

const OrderCreate = z.object({
  quoteId: z.number().int().positive(),
  quoteVersion: z.number().int(),
  orderDate: DateStr,
  orderChannel: z.enum(['PORTAL', 'EMAIL', 'PHONE', 'FAX', 'OTHER']),
  customerPoNo: z.string().max(100).nullable().optional(),
  confirmedDueDate: DateStr,
  dataFileName: z.string().max(255).nullable().optional(),
  deliveryAddressId: z.number().int().positive(),
  note: z.string().max(1000).nullable().optional(),
});

const OrderUpdate = z.object({
  version: z.number().int(),
  customerPoNo: z.string().max(100).nullable().optional(),
  dataFileName: z.string().max(255).nullable().optional(),
  deliveryAddressId: z.number().int().positive().optional(),
  note: z.string().max(1000).nullable().optional(),
});

const ListQuery = z.object({
  customerId: Id.optional(),
  hasRemaining: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => (v == null ? undefined : v === 'true')),
  q: z.string().optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

const orderIdOf = (params: unknown) => z.object({ orderId: Id }).parse(params).orderId;

export async function orderRoutes(app: FastifyInstance): Promise<void> {
  // operationId: listOrders
  app.get('/orders', async (request) => {
    requireRole(request, ...READ_ROLES);
    return svc.listOrders(app.prisma, ListQuery.parse(request.query ?? {}));
  });

  // operationId: createOrder
  app.post('/orders', async (request, reply) => {
    const user = requireRole(request, 'SALES', 'ADMIN');
    const body = OrderCreate.parse(request.body ?? {});
    return reply.status(201).send(await svc.createOrder(app.prisma, body, user));
  });

  // operationId: getOrder
  app.get('/orders/:orderId', async (request) => {
    requireRole(request, ...READ_ROLES);
    return svc.getOrder(app.prisma, orderIdOf(request.params));
  });

  // operationId: updateOrder
  app.patch('/orders/:orderId', async (request) => {
    const user = requireRole(request, 'SALES', 'ADMIN');
    const body = OrderUpdate.parse(request.body ?? {});
    return svc.updateOrder(app.prisma, orderIdOf(request.params), body, user);
  });

  // operationId: getOrderProgress（段階2。実装は services/productionService.ts）
  app.get('/orders/:orderId/progress', async (request) => {
    requireRole(request, ...READ_ROLES);
    const { getOrderProgress } = await import('../services/productionService.js');
    return getOrderProgress(app.prisma, orderIdOf(request.params));
  });
}
