import type { CompanySetting, Equipment, Holiday, Item, ItemPrice, Prisma, ProductType } from '@prisma/client';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { toBusinessDate } from '../lib/date.js';
import { requireRole, type Role } from '../plugins/auth.js';
import { AppError } from '../plugins/errorHandler.js';

const STAFF: Role[] = ['SALES', 'PRODUCTION', 'ACCOUNTING', 'SHIPPING', 'ADMIN'];

const IdParam = z.object({ id: z.coerce.number().int().positive() });
const boolQuery = z
  .union([z.boolean(), z.enum(['true', 'false'])])
  .transform((v) => v === true || v === 'true');
const DateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, '日付は YYYY-MM-DD で入力してください。');

const ItemCategory = z.enum(['PRINT', 'PAPER', 'PLATE', 'PROCESSING', 'OUTSOURCE', 'SHIPPING', 'OTHER']);
const TaxCategory = z.enum(['STANDARD_10', 'REDUCED_8', 'EXEMPT']);
const CostType = z.enum(['PAPER', 'INK', 'PLATE', 'OUTSOURCE', 'SHIPPING', 'OTHER']);
const ProcessType = z.enum(['PREPRESS', 'PRINT', 'PROCESSING', 'OUTSOURCE']);

const ItemPriceCreate = z.object({
  effectiveFrom: DateStr,
  unitPrice: z.number().int().min(0).max(99_999_999),
  unitCost: z.number().int().min(0).max(99_999_999).nullable().optional(),
  note: z.string().nullable().optional(),
});

const ItemListQuery = z.object({
  category: ItemCategory.optional(),
  q: z.string().optional(),
  asOf: DateStr.optional(),
  includeInactive: boolQuery.default(false),
});

const ItemCreate = z.object({
  itemCode: z.string().min(1, '品目コードを入力してください。').max(20),
  category: ItemCategory,
  name: z.string().min(1, '品目名を入力してください。').max(100),
  spec: z.string().nullable().optional(),
  unit: z.string().min(1, '単位を入力してください。').max(10),
  taxCategory: TaxCategory,
  costType: CostType.optional(),
  note: z.string().nullable().optional(),
  initialPrice: ItemPriceCreate,
});

const ItemUpdate = z.object({
  version: z.number().int(),
  category: ItemCategory.optional(),
  name: z.string().min(1).max(100).optional(),
  spec: z.string().nullable().optional(),
  unit: z.string().min(1).max(10).optional(),
  taxCategory: TaxCategory.optional(),
  costType: CostType.optional(),
  note: z.string().nullable().optional(),
  isActive: z.boolean().optional(),
});

const ProductTypeInput = z.object({
  code: z.string().min(1, 'コードを入力してください。'),
  name: z.string().min(1, '名称を入力してください。'),
  sortOrder: z.number().int(),
  isActive: z.boolean().default(true),
});

const EquipmentInput = z.object({
  code: z.string().min(1, 'コードを入力してください。'),
  name: z.string().min(1, '名称を入力してください。'),
  processType: ProcessType,
  allowsOverlap: z.boolean().default(false),
  sortOrder: z.number().int().default(0),
  isActive: z.boolean().default(true),
});

const HolidayInput = z.object({
  date: DateStr,
  name: z.string().min(1, '名称を入力してください。'),
});

const CompanySettingsInput = z.object({
  companyName: z.string().min(1, '会社名を入力してください。'),
  postalCode: z.string().nullable().optional(),
  address: z.string().nullable().optional(),
  phone: z.string().nullable().optional(),
  email: z.string().nullable().optional(),
  invoiceRegistrationNo: z
    .string()
    .regex(/^T\d{13}$/, '登録番号は T と13桁の数字で入力してください。'),
  bankAccountText: z.string().nullable().optional(),
  defaultQuoteValidDays: z.number().int().min(1),
  defaultTaxRate: z.number().int(),
  portalEnabled: z.boolean(),
  fiscalYearStartMonth: z.number().int().min(1).max(12),
  version: z.number().int(),
});

function toItem(i: Item, price: ItemPrice | undefined) {
  return {
    id: i.id,
    itemCode: i.itemCode,
    category: i.category,
    name: i.name,
    spec: i.spec,
    unit: i.unit,
    taxCategory: i.taxCategory,
    costType: i.costType,
    note: i.note,
    isActive: i.isActive,
    currentUnitPrice: price?.unitPrice ?? null,
    currentUnitCost: price?.unitCost ?? null,
    version: i.version,
  };
}

function toItemPrice(p: ItemPrice) {
  return {
    id: p.id,
    itemId: p.itemId,
    effectiveFrom: p.effectiveFrom,
    unitPrice: p.unitPrice,
    unitCost: p.unitCost,
    note: p.note,
  };
}

const toProductType = (p: ProductType) => ({
  id: p.id,
  code: p.code,
  name: p.name,
  sortOrder: p.sortOrder,
  isActive: p.isActive,
});

const toEquipment = (e: Equipment) => ({
  id: e.id,
  code: e.code,
  name: e.name,
  processType: e.processType,
  allowsOverlap: e.allowsOverlap,
  sortOrder: e.sortOrder,
  isActive: e.isActive,
});

const toHoliday = (h: Holiday) => ({ id: h.id, date: h.date, name: h.name });

const toCompanySettings = (c: CompanySetting) => ({
  companyName: c.companyName,
  postalCode: c.postalCode,
  address: c.address,
  phone: c.phone,
  email: c.email,
  invoiceRegistrationNo: c.invoiceRegistrationNo,
  bankAccountText: c.bankAccountText,
  defaultQuoteValidDays: c.defaultQuoteValidDays,
  defaultTaxRate: c.defaultTaxRate,
  portalEnabled: c.portalEnabled,
  fiscalYearStartMonth: c.fiscalYearStartMonth,
  version: c.version,
});

function duplicate(field: string, message: string): AppError {
  return new AppError('VALIDATION_ERROR', undefined, [{ field, message }]);
}

/** asOf 時点で有効な単価（effectiveFrom が asOf 以前で最新のもの） */
function priceAt(prices: ItemPrice[], asOf: string): ItemPrice | undefined {
  return prices
    .filter((p) => p.effectiveFrom <= asOf)
    .sort((a, b) => (a.effectiveFrom < b.effectiveFrom ? 1 : -1))[0];
}

export async function masterRoutes(app: FastifyInstance): Promise<void> {
  // ---------------- 品目・単価 ----------------

  // operationId: listItems
  app.get('/items', async (request) => {
    requireRole(request, ...STAFF);
    const q = ItemListQuery.parse(request.query ?? {});
    const asOf = q.asOf ?? toBusinessDate();
    const where: Prisma.ItemWhereInput = {};
    if (q.category) where.category = q.category;
    if (!q.includeInactive) where.isActive = true;
    if (q.q) where.OR = [{ name: { contains: q.q } }, { itemCode: { contains: q.q } }];
    const rows = await app.prisma.item.findMany({
      where,
      orderBy: { itemCode: 'asc' },
      include: { prices: true },
    });
    return { items: rows.map((r) => toItem(r, priceAt(r.prices, asOf))) };
  });

  // operationId: createItem
  app.post('/items', async (request, reply) => {
    requireRole(request, 'ACCOUNTING', 'ADMIN');
    const { initialPrice, ...data } = ItemCreate.parse(request.body ?? {});
    if (await app.prisma.item.findUnique({ where: { itemCode: data.itemCode } })) {
      throw duplicate('itemCode', 'この品目コードは既に使われています。');
    }
    const item = await app.prisma.item.create({
      data: { ...data, prices: { create: initialPrice } },
      include: { prices: true },
    });
    return reply.status(201).send(toItem(item, priceAt(item.prices, toBusinessDate())));
  });

  // operationId: getItem
  app.get('/items/:id', async (request) => {
    requireRole(request, ...STAFF);
    const { id } = IdParam.parse(request.params);
    const item = await app.prisma.item.findUnique({ where: { id }, include: { prices: true } });
    if (!item) throw new AppError('NOT_FOUND');
    return toItem(item, priceAt(item.prices, toBusinessDate()));
  });

  // operationId: updateItem
  app.patch('/items/:id', async (request) => {
    requireRole(request, 'ACCOUNTING', 'ADMIN');
    const { id } = IdParam.parse(request.params);
    const { version, ...data } = ItemUpdate.parse(request.body ?? {});
    if (!(await app.prisma.item.findUnique({ where: { id } }))) throw new AppError('NOT_FOUND');
    const { count } = await app.prisma.item.updateMany({
      where: { id, version },
      data: { ...data, version: { increment: 1 } },
    });
    if (count === 0) throw new AppError('CONFLICT');
    const item = await app.prisma.item.findUniqueOrThrow({
      where: { id },
      include: { prices: true },
    });
    return toItem(item, priceAt(item.prices, toBusinessDate()));
  });

  // operationId: listItemPrices
  app.get('/items/:id/prices', async (request) => {
    requireRole(request, ...STAFF);
    const { id } = IdParam.parse(request.params);
    if (!(await app.prisma.item.findUnique({ where: { id } }))) throw new AppError('NOT_FOUND');
    const rows = await app.prisma.itemPrice.findMany({
      where: { itemId: id },
      orderBy: { effectiveFrom: 'desc' },
    });
    return { items: rows.map(toItemPrice) };
  });

  // operationId: createItemPrice
  app.post('/items/:id/prices', async (request, reply) => {
    requireRole(request, 'ACCOUNTING', 'ADMIN');
    const { id } = IdParam.parse(request.params);
    const body = ItemPriceCreate.parse(request.body ?? {});
    if (!(await app.prisma.item.findUnique({ where: { id } }))) throw new AppError('NOT_FOUND');
    const same = await app.prisma.itemPrice.findFirst({
      where: { itemId: id, effectiveFrom: body.effectiveFrom },
    });
    if (same) {
      throw new AppError('BUSINESS_RULE', '同じ適用開始日の単価が既に登録されています。', [
        { field: 'effectiveFrom', message: '同じ適用開始日の単価が既に登録されています。' },
      ]);
    }
    const created = await app.prisma.itemPrice.create({ data: { ...body, itemId: id } });
    return reply.status(201).send(toItemPrice(created));
  });

  // ---------------- 製品種別 ----------------

  // operationId: listProductTypes
  app.get('/product-types', async (request) => {
    requireRole(request, ...STAFF);
    const rows = await app.prisma.productType.findMany({
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
    });
    return { items: rows.map(toProductType) };
  });

  // operationId: createProductType
  app.post('/product-types', async (request, reply) => {
    requireRole(request, 'ADMIN');
    const body = ProductTypeInput.parse(request.body ?? {});
    if (await app.prisma.productType.findUnique({ where: { code: body.code } })) {
      throw duplicate('code', 'このコードは既に使われています。');
    }
    const created = await app.prisma.productType.create({ data: body });
    return reply.status(201).send(toProductType(created));
  });

  // operationId: updateProductType
  app.patch('/product-types/:id', async (request) => {
    requireRole(request, 'ADMIN');
    const { id } = IdParam.parse(request.params);
    const body = ProductTypeInput.parse(request.body ?? {});
    if (!(await app.prisma.productType.findUnique({ where: { id } }))) {
      throw new AppError('NOT_FOUND');
    }
    const other = await app.prisma.productType.findUnique({ where: { code: body.code } });
    if (other && other.id !== id) throw duplicate('code', 'このコードは既に使われています。');
    const updated = await app.prisma.productType.update({ where: { id }, data: body });
    return toProductType(updated);
  });

  // ---------------- 設備 ----------------

  // operationId: listEquipments
  app.get('/equipments', async (request) => {
    requireRole(request, ...STAFF);
    const q = z.object({ processType: ProcessType.optional() }).parse(request.query ?? {});
    const rows = await app.prisma.equipment.findMany({
      where: q.processType ? { processType: q.processType } : {},
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
    });
    return { items: rows.map(toEquipment) };
  });

  // operationId: createEquipment
  app.post('/equipments', async (request, reply) => {
    requireRole(request, 'ADMIN');
    const body = EquipmentInput.parse(request.body ?? {});
    if (await app.prisma.equipment.findUnique({ where: { code: body.code } })) {
      throw duplicate('code', 'このコードは既に使われています。');
    }
    const created = await app.prisma.equipment.create({ data: body });
    return reply.status(201).send(toEquipment(created));
  });

  // operationId: updateEquipment
  app.patch('/equipments/:id', async (request) => {
    requireRole(request, 'ADMIN');
    const { id } = IdParam.parse(request.params);
    const body = EquipmentInput.parse(request.body ?? {});
    if (!(await app.prisma.equipment.findUnique({ where: { id } }))) {
      throw new AppError('NOT_FOUND');
    }
    const other = await app.prisma.equipment.findUnique({ where: { code: body.code } });
    if (other && other.id !== id) throw duplicate('code', 'このコードは既に使われています。');
    const updated = await app.prisma.equipment.update({ where: { id }, data: body });
    return toEquipment(updated);
  });

  // ---------------- 休日 ----------------

  // operationId: listHolidays
  app.get('/holidays', async (request) => {
    requireRole(request, ...STAFF);
    const q = z
      .object({ year: z.coerce.number().int().min(1900).max(9999).optional() })
      .parse(request.query ?? {});
    const rows = await app.prisma.holiday.findMany({
      where: q.year ? { date: { gte: `${q.year}-01-01`, lte: `${q.year}-12-31` } } : {},
      orderBy: { date: 'asc' },
    });
    return { items: rows.map(toHoliday) };
  });

  // operationId: createHoliday
  app.post('/holidays', async (request, reply) => {
    requireRole(request, 'ADMIN');
    const body = HolidayInput.parse(request.body ?? {});
    if (await app.prisma.holiday.findUnique({ where: { date: body.date } })) {
      throw duplicate('date', 'この日付は既に休日に登録されています。');
    }
    const created = await app.prisma.holiday.create({ data: body });
    return reply.status(201).send(toHoliday(created));
  });

  // operationId: deleteHoliday
  app.delete('/holidays/:id', async (request, reply) => {
    requireRole(request, 'ADMIN');
    const { id } = IdParam.parse(request.params);
    const { count } = await app.prisma.holiday.deleteMany({ where: { id } });
    if (count === 0) throw new AppError('NOT_FOUND');
    return reply.status(204).send();
  });

  // ---------------- 自社情報 ----------------

  // operationId: getCompanySettings
  app.get('/company-settings', async (request) => {
    requireRole(request, ...STAFF);
    const c = await app.prisma.companySetting.findUnique({ where: { id: 1 } });
    if (!c) throw new AppError('NOT_FOUND');
    return toCompanySettings(c);
  });

  // operationId: updateCompanySettings
  app.put('/company-settings', async (request) => {
    requireRole(request, 'ADMIN');
    const { version, ...data } = CompanySettingsInput.parse(request.body ?? {});
    const current = await app.prisma.companySetting.findUnique({ where: { id: 1 } });
    if (!current) {
      // 未登録なら作成（初期セットアップ）
      const created = await app.prisma.companySetting.create({ data: { id: 1, ...data } });
      return toCompanySettings(created);
    }
    const { count } = await app.prisma.companySetting.updateMany({
      where: { id: 1, version },
      data: { ...data, version: { increment: 1 } },
    });
    if (count === 0) throw new AppError('CONFLICT');
    return toCompanySettings(await app.prisma.companySetting.findUniqueOrThrow({ where: { id: 1 } }));
  });
}
