import type { Customer, DeliveryAddress, Prisma, PrismaClient } from '@prisma/client';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireRole, type Role } from '../plugins/auth.js';
import { AppError } from '../plugins/errorHandler.js';
import { nextNumber } from '../services/numberingService.js';

const STAFF: Role[] = ['SALES', 'PRODUCTION', 'ACCOUNTING', 'SHIPPING', 'ADMIN'];

const IdParam = z.object({ id: z.coerce.number().int().positive() });
const boolQuery = z
  .union([z.boolean(), z.enum(['true', 'false'])])
  .transform((v) => v === true || v === 'true');

const ListQuery = z.object({
  q: z.string().optional(),
  salesUserId: z.coerce.number().int().optional(),
  includeInactive: boolQuery.default(false),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

const ClosingDay = z
  .number()
  .int()
  .refine((n) => [5, 10, 15, 20, 25, 31].includes(n), '締め日は 5/10/15/20/25/31 のいずれかです。');
const PaymentMonthOffset = z
  .number()
  .int()
  .refine((n) => [0, 1, 2].includes(n), '支払月は 0/1/2 のいずれかです。');
const BillingMode = z.enum(['MONTHLY', 'PER_SHIPMENT']);
const PostalCode = z.string().regex(/^\d{3}-\d{4}$/, '郵便番号は 123-4567 の形式で入力してください。');

const DeliveryAddressInput = z.object({
  name: z.string().min(1, '名称を入力してください。').max(100),
  postalCode: z.string().optional(),
  address: z.string().optional(),
  phone: z.string().optional(),
  contactName: z.string().optional(),
  isDefault: z.boolean().default(false),
  isActive: z.boolean().default(true),
});

const DeliveryAddressUpdate = z.object({
  version: z.number().int(),
  name: z.string().min(1, '名称を入力してください。').max(100).optional(),
  postalCode: z.string().optional(),
  address: z.string().optional(),
  phone: z.string().optional(),
  contactName: z.string().optional(),
  isDefault: z.boolean().optional(),
  isActive: z.boolean().optional(),
});

const CustomerCreate = z.object({
  name: z.string().min(1, '顧客名を入力してください。').max(100),
  nameKana: z.string().max(100).optional(),
  postalCode: PostalCode.optional(),
  address: z.string().optional(),
  phone: z.string().optional(),
  email: z.string().email('メールアドレスの形式が正しくありません。').optional(),
  contactName: z.string().optional(),
  salesUserId: z.number().int().optional(),
  billingMode: BillingMode.default('MONTHLY'),
  closingDay: ClosingDay.default(31),
  paymentMonthOffset: PaymentMonthOffset.default(1),
  paymentDay: z.number().int().min(1).max(31).default(31),
  deliveryNoteFormatId: z.number().int().nullable().optional(),
  note: z.string().optional(),
  defaultDeliveryAddress: DeliveryAddressInput.optional(),
});

const CustomerUpdate = z.object({
  version: z.number().int(),
  name: z.string().min(1, '顧客名を入力してください。').max(100).optional(),
  nameKana: z.string().max(100).optional(),
  postalCode: PostalCode.optional(),
  address: z.string().optional(),
  phone: z.string().optional(),
  email: z.string().email('メールアドレスの形式が正しくありません。').optional(),
  contactName: z.string().optional(),
  salesUserId: z.number().int().nullable().optional(),
  billingMode: BillingMode.optional(),
  closingDay: ClosingDay.optional(),
  paymentMonthOffset: PaymentMonthOffset.optional(),
  paymentDay: z.number().int().min(1).max(31).optional(),
  deliveryNoteFormatId: z.number().int().nullable().optional(),
  note: z.string().nullable().optional(),
  isActive: z.boolean().optional(),
});

const BILLING_FIELDS = ['billingMode', 'closingDay', 'paymentMonthOffset', 'paymentDay'] as const;

const DateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, '日付は YYYY-MM-DD で入力してください。');
const HistoryQuery = z.object({ from: DateStr.optional(), to: DateStr.optional() });

type Db = PrismaClient | Prisma.TransactionClient;

async function userNames(db: Db, ids: (number | null)[]): Promise<Map<number, string>> {
  const unique = [...new Set(ids.filter((v): v is number => v != null))];
  if (unique.length === 0) return new Map();
  const users = await db.user.findMany({
    where: { id: { in: unique } },
    select: { id: true, name: true },
  });
  return new Map(users.map((u) => [u.id, u.name]));
}

function toCustomer(c: Customer, names: Map<number, string>) {
  return {
    id: c.id,
    customerCode: c.customerCode,
    name: c.name,
    nameKana: c.nameKana,
    postalCode: c.postalCode,
    address: c.address,
    phone: c.phone,
    email: c.email,
    contactName: c.contactName,
    salesUserId: c.salesUserId,
    salesUserName: c.salesUserId != null ? (names.get(c.salesUserId) ?? null) : null,
    billingMode: c.billingMode,
    closingDay: c.closingDay,
    paymentMonthOffset: c.paymentMonthOffset,
    paymentDay: c.paymentDay,
    deliveryNoteFormatId: c.deliveryNoteFormatId,
    note: c.note,
    isActive: c.isActive,
    version: c.version,
  };
}

function toDeliveryAddress(d: DeliveryAddress) {
  return {
    id: d.id,
    customerId: d.customerId,
    name: d.name,
    postalCode: d.postalCode,
    address: d.address,
    phone: d.phone,
    contactName: d.contactName,
    isDefault: d.isDefault,
    isActive: d.isActive,
    version: d.version,
  };
}

/** 名前の比較用（法人格・空白・記号を除く） */
function normalizeName(name: string): string {
  return name
    .replace(/株式会社|有限会社|合同会社|\(株\)|（株）|\(有\)|（有）|㈱|㈲/g, '')
    .replace(/[\s　・.,、。]/g, '')
    .toLowerCase();
}

async function getCustomerOr404(db: Db, id: number) {
  const c = await db.customer.findUnique({ where: { id } });
  if (!c) throw new AppError('NOT_FOUND');
  return c;
}

async function validateSalesUser(db: Db, salesUserId: number | null | undefined) {
  if (salesUserId == null) return;
  const u = await db.user.findUnique({ where: { id: salesUserId } });
  if (!u || u.role === 'CUSTOMER') {
    throw new AppError('VALIDATION_ERROR', undefined, [
      { field: 'salesUserId', message: '担当営業が見つかりません。' },
    ]);
  }
}

export async function customerRoutes(app: FastifyInstance): Promise<void> {
  // operationId: listCustomers
  app.get('/customers', async (request) => {
    requireRole(request, ...STAFF);
    const q = ListQuery.parse(request.query ?? {});
    const where: Prisma.CustomerWhereInput = {};
    if (!q.includeInactive) where.isActive = true;
    if (q.salesUserId != null) where.salesUserId = q.salesUserId;
    if (q.q) {
      where.OR = [
        { name: { contains: q.q } },
        { nameKana: { contains: q.q } },
        { customerCode: { contains: q.q } },
        { phone: { contains: q.q } },
      ];
    }
    const [rows, total] = await Promise.all([
      app.prisma.customer.findMany({
        where,
        orderBy: { customerCode: 'asc' },
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
      }),
      app.prisma.customer.count({ where }),
    ]);
    const names = await userNames(app.prisma, rows.map((r) => r.salesUserId));
    return {
      items: rows.map((r) => toCustomer(r, names)),
      page: q.page,
      pageSize: q.pageSize,
      total,
    };
  });

  // operationId: createCustomer
  app.post('/customers', async (request, reply) => {
    const user = requireRole(request, 'SALES', 'ACCOUNTING', 'ADMIN');
    const body = CustomerCreate.parse(request.body ?? {});
    await validateSalesUser(app.prisma, body.salesUserId);

    // 似た名前の顧客を警告する（登録は止めない）
    const key = normalizeName(body.name);
    const others = await app.prisma.customer.findMany({
      select: { name: true, customerCode: true },
    });
    const warnings = others
      .filter((o) => key.length > 0 && normalizeName(o.name) === key)
      .map(
        (o) =>
          `似た名前の顧客「${o.name} ${o.customerCode}」があります。重複していないか確認してください。`,
      );

    const { defaultDeliveryAddress, ...data } = body;
    const created = await app.prisma.$transaction(async (tx) => {
      // シードなどで直接登録されたコードと重ならないよう、空きが出るまで進める
      let customerCode = await nextNumber(tx, 'C');
      while (await tx.customer.findUnique({ where: { customerCode } })) {
        customerCode = await nextNumber(tx, 'C');
      }
      const customer = await tx.customer.create({
        data: { ...data, customerCode, createdBy: user.id, updatedBy: user.id },
      });
      if (defaultDeliveryAddress) {
        await tx.deliveryAddress.create({
          data: { ...defaultDeliveryAddress, isDefault: true, customerId: customer.id },
        });
      }
      return customer;
    });
    const names = await userNames(app.prisma, [created.salesUserId]);
    return reply.status(201).send({ customer: toCustomer(created, names), warnings });
  });

  // operationId: getCustomer
  app.get('/customers/:id', async (request) => {
    requireRole(request, ...STAFF);
    const { id } = IdParam.parse(request.params);
    const c = await getCustomerOr404(app.prisma, id);
    return toCustomer(c, await userNames(app.prisma, [c.salesUserId]));
  });

  // operationId: updateCustomer
  app.patch('/customers/:id', async (request) => {
    const user = requireRole(request, 'SALES', 'ACCOUNTING', 'ADMIN');
    const { id } = IdParam.parse(request.params);
    const { version, ...data } = CustomerUpdate.parse(request.body ?? {});
    if (user.role === 'SALES' && BILLING_FIELDS.some((f) => data[f] !== undefined)) {
      throw new AppError(
        'FORBIDDEN',
        '請求条件（請求方法・締め日・支払条件）は経理・管理者だけが変更できます。',
      );
    }
    await validateSalesUser(app.prisma, data.salesUserId);
    await getCustomerOr404(app.prisma, id);
    const { count } = await app.prisma.customer.updateMany({
      where: { id, version },
      data: { ...data, updatedBy: user.id, version: { increment: 1 } },
    });
    if (count === 0) throw new AppError('CONFLICT');
    const c = await getCustomerOr404(app.prisma, id);
    return toCustomer(c, await userNames(app.prisma, [c.salesUserId]));
  });

  // operationId: getCustomerHistory
  app.get('/customers/:id/history', async (request) => {
    requireRole(request, ...STAFF);
    const { id } = IdParam.parse(request.params);
    const q = HistoryQuery.parse(request.query ?? {});
    const customer = await getCustomerOr404(app.prisma, id);
    const receivedDate: Prisma.StringFilter = {};
    if (q.from) receivedDate.gte = q.from;
    if (q.to) receivedDate.lte = q.to;
    const cases = await app.prisma.case.findMany({
      where: { customerId: id, ...(q.from || q.to ? { receivedDate } : {}) },
      orderBy: [{ receivedDate: 'desc' }, { id: 'desc' }],
      include: {
        quotes: { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 1 },
        order: true,
      },
    });
    const names = await userNames(app.prisma, cases.map((c) => c.salesUserId));
    const orders = cases.flatMap((c) => (c.order ? [c.order] : []));
    return {
      customerId: id,
      cases: cases.map((c) => ({
        id: c.id,
        caseNo: c.caseNo,
        title: c.title,
        customerId: c.customerId,
        customerName: customer.name,
        status: c.status,
        quantity: c.quantity,
        requestedDueDate: c.requestedDueDate,
        answeredDueDate: c.answeredDueDate,
        confirmedDueDate: c.confirmedDueDate,
        salesUserName: c.salesUserId != null ? (names.get(c.salesUserId) ?? null) : null,
        receivedDate: c.receivedDate,
        latestQuoteNo: c.quotes[0]?.quoteNo ?? null,
        latestQuoteTotal: c.quotes[0]?.totalAmount ?? null,
        orderNo: c.order?.orderNo ?? null,
      })),
      totals: {
        caseCount: cases.length,
        orderCount: orders.length,
        orderedAmount: orders.reduce((s, o) => s + o.taxableAmount, 0),
        // TODO(段階2): 出荷・請求・入金の集計（shipments / invoices / payments の実装後）
        shippedQuantity: 0,
        invoicedAmount: 0,
        receivedAmount: 0,
        receivableBalance: 0,
      },
    };
  });

  // operationId: listDeliveryAddresses
  app.get('/customers/:id/delivery-addresses', async (request) => {
    requireRole(request, ...STAFF);
    const { id } = IdParam.parse(request.params);
    await getCustomerOr404(app.prisma, id);
    const rows = await app.prisma.deliveryAddress.findMany({
      where: { customerId: id },
      orderBy: [{ isDefault: 'desc' }, { id: 'asc' }],
    });
    return { items: rows.map(toDeliveryAddress) };
  });

  // operationId: createDeliveryAddress
  app.post('/customers/:id/delivery-addresses', async (request, reply) => {
    requireRole(request, 'SALES', 'ADMIN');
    const { id } = IdParam.parse(request.params);
    const body = DeliveryAddressInput.parse(request.body ?? {});
    await getCustomerOr404(app.prisma, id);
    const created = await app.prisma.$transaction(async (tx) => {
      if (body.isDefault) {
        // 既定の納品先は顧客ごとに1つ
        await tx.deliveryAddress.updateMany({
          where: { customerId: id, isDefault: true },
          data: { isDefault: false, version: { increment: 1 } },
        });
      }
      return tx.deliveryAddress.create({ data: { ...body, customerId: id } });
    });
    return reply.status(201).send(toDeliveryAddress(created));
  });

  // operationId: updateDeliveryAddress
  app.patch('/delivery-addresses/:id', async (request) => {
    requireRole(request, 'SALES', 'ADMIN');
    const { id } = IdParam.parse(request.params);
    const { version, ...data } = DeliveryAddressUpdate.parse(request.body ?? {});
    const current = await app.prisma.deliveryAddress.findUnique({ where: { id } });
    if (!current) throw new AppError('NOT_FOUND');
    const updated = await app.prisma.$transaction(async (tx) => {
      const { count } = await tx.deliveryAddress.updateMany({
        where: { id, version },
        data: { ...data, version: { increment: 1 } },
      });
      if (count === 0) throw new AppError('CONFLICT');
      if (data.isDefault) {
        await tx.deliveryAddress.updateMany({
          where: { customerId: current.customerId, isDefault: true, id: { not: id } },
          data: { isDefault: false, version: { increment: 1 } },
        });
      }
      return tx.deliveryAddress.findUniqueOrThrow({ where: { id } });
    });
    return toDeliveryAddress(updated);
  });
}
