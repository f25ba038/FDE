import { PrismaClient } from '@prisma/client';
import type { FastifyInstance } from 'fastify';

declare module 'fastify' {
  interface FastifyInstance {
    prisma: PrismaClient;
  }
}

/** Prisma クライアントを fastify.prisma として登録し、終了時に切断する */
export function registerPrisma(app: FastifyInstance, prisma?: PrismaClient): PrismaClient {
  const client = prisma ?? new PrismaClient();
  app.decorate('prisma', client);
  app.addHook('onClose', async () => {
    await client.$disconnect();
  });
  return client;
}
