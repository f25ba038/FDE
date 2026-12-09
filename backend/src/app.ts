import type { PrismaClient } from '@prisma/client';
import multipart from '@fastify/multipart';
import Fastify, { type FastifyInstance } from 'fastify';
import { apiDocsRoutes } from './handlers/apiDocs.js';
import { webAppRoutes } from './handlers/webApp.js';
import { authRoutes } from './handlers/auth.js';
import { casesRoutes } from './handlers/cases.js';
import { scheduleRoutes } from './handlers/schedule.js';
import { orderRoutes } from './handlers/orders.js';
import { quoteRoutes } from './handlers/quotes.js';
import { dashboardRoutes } from './handlers/dashboard.js';
import { notificationsRoutes } from './handlers/notifications.js';
import { portalRoutes } from './handlers/portal.js';
import { customerRoutes } from './handlers/customers.js';
import { masterRoutes } from './handlers/masters.js';
import { userRoutes } from './handlers/users.js';
import { accountingRoutes } from './handlers/accounting.js';
import { productionRoutes } from './handlers/production.js';
import { shipmentRoutes } from './handlers/shipments.js';
import { shippingMasterRoutes } from './handlers/shippingMasters.js';
import { billingRoutes } from './handlers/billing.js';
import { contractGapRoutes } from './handlers/contractGaps.js';
import { importRoutes } from './handlers/imports.js';
import { registerAuth } from './plugins/auth.js';
import { registerErrorHandler } from './plugins/errorHandler.js';
import { registerPrisma } from './plugins/prisma.js';

export interface BuildAppOptions {
  logger?: boolean;
  prisma?: PrismaClient;
  sessionSecret?: string;
}

const DEV_SECRET = 'dev-only-session-secret-change-me-32chars!!';

export async function buildApp(opts: BuildAppOptions = {}): Promise<FastifyInstance> {
  const app = Fastify({ logger: opts.logger ?? false });

  registerErrorHandler(app);
  registerPrisma(app, opts.prisma);
  await registerAuth(app, opts.sessionSecret ?? process.env.SESSION_SECRET ?? DEV_SECRET);
  // multipart/form-data（添付・取込・テンプレートのアップロード）。上限は各ルートで readMultipart に渡す
  await app.register(multipart, { limits: { fileSize: 20 * 1024 * 1024, files: 5 } });

  await app.register(apiDocsRoutes);
  await app.register(webAppRoutes);

  // TODO: fastify-openapi-glue で openapi.yaml の operationId とハンドラーを結ぶ
  await app.register(
    async (api) => {
      api.get('/health', async () => ({ status: 'ok' }));
      await api.register(authRoutes);
      await api.register(casesRoutes);
      await api.register(scheduleRoutes);
      await api.register(quoteRoutes);
      await api.register(orderRoutes);
      await api.register(dashboardRoutes);
      await api.register(notificationsRoutes);
      await api.register(portalRoutes);
      await api.register(customerRoutes);
      await api.register(masterRoutes);
      await api.register(userRoutes);
      await api.register(accountingRoutes);
      await api.register(productionRoutes);
      await api.register(shipmentRoutes);
      await api.register(shippingMasterRoutes);
      await api.register(billingRoutes);
      await api.register(contractGapRoutes);
      await api.register(importRoutes);
    },
    { prefix: '/api/v1' },
  );

  return app;
}
