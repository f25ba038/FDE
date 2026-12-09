import type { Prisma, User } from '@prisma/client';
import bcrypt from 'bcryptjs';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireRole, type Role } from '../plugins/auth.js';
import { AppError } from '../plugins/errorHandler.js';

const STAFF: Role[] = ['SALES', 'PRODUCTION', 'ACCOUNTING', 'SHIPPING', 'ADMIN'];
const RoleEnum = z.enum(['CUSTOMER', 'SALES', 'PRODUCTION', 'ACCOUNTING', 'SHIPPING', 'ADMIN']);

const IdParam = z.object({ id: z.coerce.number().int().positive() });
const boolQuery = z
  .union([z.boolean(), z.enum(['true', 'false'])])
  .transform((v) => v === true || v === 'true');

const ListQuery = z.object({
  role: RoleEnum.optional(),
  includeInactive: boolQuery.default(false),
});

const UserCreate = z.object({
  email: z.string().email('メールアドレスの形式が正しくありません。'),
  name: z.string().min(1, '氏名を入力してください。').max(50),
  role: RoleEnum,
  customerId: z.number().int().nullable().optional(),
  password: z.string().min(8, 'パスワードは8文字以上で入力してください。'),
  canApproveDiscount: z.boolean().default(false),
});

const UserUpdate = z.object({
  version: z.number().int(),
  name: z.string().min(1, '氏名を入力してください。').max(50).optional(),
  role: RoleEnum.optional(),
  customerId: z.number().int().nullable().optional(),
  canApproveDiscount: z.boolean().optional(),
  isActive: z.boolean().optional(),
  newPassword: z.string().min(8, 'パスワードは8文字以上で入力してください。').optional(),
});

/** openapi.yaml の User スキーマ（パスワードハッシュは返さない） */
function toUser(u: User) {
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    role: u.role,
    customerId: u.customerId,
    canApproveDiscount: u.canApproveDiscount,
    isActive: u.isActive,
    version: u.version,
  };
}

/** 顧客ユーザーは顧客IDが必須、社内ユーザーは持たない */
async function checkCustomerLink(
  app: FastifyInstance,
  role: string,
  customerId: number | null | undefined,
) {
  if (role === 'CUSTOMER') {
    if (customerId == null) {
      throw new AppError('VALIDATION_ERROR', undefined, [
        { field: 'customerId', message: '顧客ユーザーには顧客を指定してください。' },
      ]);
    }
    const c = await app.prisma.customer.findUnique({ where: { id: customerId } });
    if (!c) {
      throw new AppError('VALIDATION_ERROR', undefined, [
        { field: 'customerId', message: '顧客が見つかりません。' },
      ]);
    }
  } else if (customerId != null) {
    throw new AppError('VALIDATION_ERROR', undefined, [
      { field: 'customerId', message: '社内ユーザーには顧客を指定できません。' },
    ]);
  }
}

export async function userRoutes(app: FastifyInstance): Promise<void> {
  // operationId: listUsers
  app.get('/users', async (request) => {
    requireRole(request, ...STAFF);
    const q = ListQuery.parse(request.query ?? {});
    const where: Prisma.UserWhereInput = {};
    if (q.role) where.role = q.role;
    if (!q.includeInactive) where.isActive = true;
    const rows = await app.prisma.user.findMany({ where, orderBy: { id: 'asc' } });
    return { items: rows.map(toUser) };
  });

  // operationId: createUser
  app.post('/users', async (request, reply) => {
    requireRole(request, 'ADMIN');
    const body = UserCreate.parse(request.body ?? {});
    await checkCustomerLink(app, body.role, body.customerId);
    const exists = await app.prisma.user.findUnique({ where: { email: body.email } });
    if (exists) {
      throw new AppError('VALIDATION_ERROR', undefined, [
        { field: 'email', message: 'このメールアドレスは既に登録されています。' },
      ]);
    }
    const { password, ...data } = body;
    const created = await app.prisma.user.create({
      data: {
        ...data,
        customerId: data.role === 'CUSTOMER' ? data.customerId : null,
        passwordHash: await bcrypt.hash(password, 10),
      },
    });
    return reply.status(201).send(toUser(created));
  });

  // operationId: getUser
  app.get('/users/:id', async (request) => {
    requireRole(request, 'ADMIN');
    const { id } = IdParam.parse(request.params);
    const u = await app.prisma.user.findUnique({ where: { id } });
    if (!u) throw new AppError('NOT_FOUND');
    return toUser(u);
  });

  // operationId: updateUser
  app.patch('/users/:id', async (request) => {
    const me = requireRole(request, 'ADMIN');
    const { id } = IdParam.parse(request.params);
    const { version, newPassword, ...data } = UserUpdate.parse(request.body ?? {});
    const current = await app.prisma.user.findUnique({ where: { id } });
    if (!current) throw new AppError('NOT_FOUND');
    const role = data.role ?? current.role;
    const customerId = data.customerId !== undefined ? data.customerId : current.customerId;
    await checkCustomerLink(app, role, customerId);
    if (id === me.id && (data.isActive === false || (data.role && data.role !== 'ADMIN'))) {
      throw new AppError('BUSINESS_RULE', '自分自身の無効化・管理者ロールの解除はできません。');
    }
    const update: Prisma.UserUncheckedUpdateManyInput = {
      ...data,
      version: { increment: 1 },
    };
    if (newPassword) update.passwordHash = await bcrypt.hash(newPassword, 10);
    const { count } = await app.prisma.user.updateMany({ where: { id, version }, data: update });
    if (count === 0) throw new AppError('CONFLICT');
    if (data.isActive === false || newPassword) {
      // 無効化・パスワード再設定時は既存セッションを破棄
      await app.prisma.session.deleteMany({ where: { userId: id } });
    }
    return toUser(await app.prisma.user.findUniqueOrThrow({ where: { id } }));
  });
}
