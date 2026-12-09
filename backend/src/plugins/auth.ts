import fastifyCookie from '@fastify/cookie';
import fastifySession from '@fastify/session';
import type { PrismaClient, User } from '@prisma/client';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { AppError } from './errorHandler.js';

export type Role = 'CUSTOMER' | 'SALES' | 'PRODUCTION' | 'ACCOUNTING' | 'SHIPPING' | 'ADMIN';

export const SESSION_COOKIE = 'pl_session';
const SESSION_TTL_MS = 8 * 60 * 60 * 1000; // 8時間

declare module 'fastify' {
  interface Session {
    userId?: number;
  }
  interface FastifyRequest {
    currentUser: (User & { customer: { name: string } | null }) | null;
  }
}

type Cb = (err?: unknown, result?: unknown) => void;

/** sessions テーブルに保存する @fastify/session 用ストア */
class PrismaSessionStore {
  constructor(private readonly prisma: PrismaClient) {}

  set(sessionId: string, session: { userId?: number; cookie: { expires?: Date | null } }, cb: Cb) {
    if (!session.userId) {
      cb();
      return;
    }
    const expiresAt = session.cookie.expires
      ? new Date(session.cookie.expires)
      : new Date(Date.now() + SESSION_TTL_MS);
    const data = JSON.stringify(session);
    this.prisma.session
      .upsert({
        where: { id: sessionId },
        create: { id: sessionId, userId: session.userId, data, expiresAt },
        update: { userId: session.userId, data, expiresAt },
      })
      .then(() => cb(), cb);
  }

  get(sessionId: string, cb: Cb) {
    this.prisma.session
      .findUnique({ where: { id: sessionId } })
      .then((row) => {
        if (!row || row.expiresAt.getTime() < Date.now()) return cb(null, null);
        cb(null, JSON.parse(row.data));
      }, cb);
  }

  destroy(sessionId: string, cb: Cb) {
    this.prisma.session.deleteMany({ where: { id: sessionId } }).then(() => cb(), cb);
  }
}

export async function registerAuth(app: FastifyInstance, sessionSecret: string): Promise<void> {
  await app.register(fastifyCookie);
  await app.register(fastifySession, {
    cookieName: SESSION_COOKIE,
    secret: sessionSecret,
    saveUninitialized: false,
    store: new PrismaSessionStore(app.prisma) as never,
    cookie: {
      path: '/',
      httpOnly: true,
      sameSite: 'lax',
      secure: false, // 開発は http。本番は true にする
      maxAge: SESSION_TTL_MS,
    },
  });

  app.decorateRequest('currentUser', null);
  app.addHook('preHandler', async (request) => {
    const userId = request.session?.userId;
    if (!userId) return;
    const user = await app.prisma.user.findUnique({
      where: { id: userId },
      include: { customer: { select: { name: true } } },
    });
    request.currentUser = user && user.isActive ? user : null;
  });
}

/** ログイン必須。ログイン中のユーザーを返す */
export function requireUser(request: FastifyRequest) {
  if (!request.currentUser) throw new AppError('UNAUTHENTICATED');
  return request.currentUser;
}

/** 指定ロールのいずれかでなければ 403 */
export function requireRole(request: FastifyRequest, ...roles: Role[]) {
  const user = requireUser(request);
  if (roles.length > 0 && !roles.includes(user.role as Role)) throw new AppError('FORBIDDEN');
  return user;
}

/** openapi.yaml の Me スキーマに変換 */
export function toMe(user: User & { customer: { name: string } | null }) {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    customerId: user.customerId,
    customerName: user.customer?.name ?? null,
    canApproveDiscount: user.canApproveDiscount,
  };
}
