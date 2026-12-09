import bcrypt from 'bcryptjs';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireUser, toMe } from '../plugins/auth.js';
import { AppError } from '../plugins/errorHandler.js';

const LoginRequest = z.object({
  email: z.string().email('メールアドレスの形式が正しくありません。'),
  password: z.string().min(1, 'パスワードを入力してください。'),
});

export async function authRoutes(app: FastifyInstance): Promise<void> {
  // operationId: login
  app.post('/auth/login', async (request, reply) => {
    const { email, password } = LoginRequest.parse(request.body ?? {});
    const user = await app.prisma.user.findUnique({
      where: { email },
      include: { customer: { select: { name: true } } },
    });
    const ok = user && user.isActive && (await bcrypt.compare(password, user.passwordHash));
    if (!ok || !user) {
      throw new AppError('UNAUTHENTICATED', 'メールアドレスまたはパスワードが違います。');
    }
    await request.session.regenerate();
    request.session.userId = user.id;
    await app.prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
    return reply.status(200).send(toMe(user));
  });

  // operationId: logout
  app.post('/auth/logout', async (request, reply) => {
    requireUser(request);
    await request.session.destroy();
    return reply.status(204).send();
  });

  // operationId: getMe
  app.get('/auth/me', async (request) => {
    return toMe(requireUser(request));
  });
}
