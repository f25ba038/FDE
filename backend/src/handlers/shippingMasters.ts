import { existsSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import type { DeliveryNoteFormat } from '@prisma/client';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { DELIVERY_NOTE_TEMPLATE_DIR } from '../documents/excel/deliveryNote.js';
import { requireRole } from '../plugins/auth.js';
import { AppError } from '../plugins/errorHandler.js';

const ALL_STAFF = ['SALES', 'PRODUCTION', 'ACCOUNTING', 'SHIPPING', 'ADMIN'] as const;

const CarrierIdParam = z.object({ carrierId: z.coerce.number().int().positive() });
const FormatIdParam = z.object({ formatId: z.coerce.number().int().positive() });

const CarrierCreate = z.object({
  code: z.string().min(1).max(20),
  name: z.string().min(1).max(50),
  trackingUrlTemplate: z.string().max(300).nullish(),
  isActive: z.boolean().default(true),
});
const CarrierUpdate = CarrierCreate.partial().strict();

const Cell = z.string().regex(/^[A-Z]{1,3}[1-9]\d*$/, 'セル番地（例 B2）で入力してください。');
const Col = z.string().regex(/^[A-Z]{1,3}$/, '列（例 A）で入力してください。');
const FormatFields = {
  name: z.string().min(1).max(50),
  headerCells: z.record(Cell),
  detailStartRow: z.number().int().min(1).max(1000),
  columnMap: z.record(Col),
  isDefault: z.boolean(),
};
/**
 * 【仮定】multipart（テンプレート xlsx のアップロード）は未対応。
 * いまは backend/templates/delivery-notes に置いたファイル名（templateFileName）を指定する。
 */
const FormatCreate = z.object({
  ...FormatFields,
  templateFileName: z.string().min(1).max(100).default('standard.xlsx'),
  isDefault: z.boolean().default(false),
});
const FormatUpdate = z
  .object({ version: z.number().int(), ...FormatFields })
  .partial()
  .required({ version: true })
  .strict();

const toCarrier = (c: { id: number; code: string; name: string; trackingUrlTemplate: string | null; isActive: boolean }) => ({
  id: c.id,
  code: c.code,
  name: c.name,
  trackingUrlTemplate: c.trackingUrlTemplate,
  isActive: c.isActive,
});

const toFormat = (f: DeliveryNoteFormat) => ({
  id: f.id,
  name: f.name,
  templateFileName: f.templatePath,
  headerCells: JSON.parse(f.headerCells) as Record<string, string>,
  detailStartRow: f.detailStartRow,
  columnMap: JSON.parse(f.columnMap) as Record<string, string>,
  isDefault: f.isDefault,
  version: f.version,
});

function assertTemplate(name: string): string {
  const file = basename(name);
  if (file !== name || !file.endsWith('.xlsx') || !existsSync(resolve(DELIVERY_NOTE_TEMPLATE_DIR, file))) {
    throw new AppError('VALIDATION_ERROR', 'テンプレートが見つかりません。', [
      { field: 'templateFileName', message: 'templates/delivery-notes にある xlsx のファイル名を指定してください。' },
    ]);
  }
  return file;
}

export async function shippingMasterRoutes(app: FastifyInstance): Promise<void> {
  // operationId: listCarriers
  app.get('/carriers', async (request) => {
    requireRole(request, ...ALL_STAFF);
    const q = z.object({ includeInactive: z.enum(['true', 'false']).optional() }).parse(request.query ?? {});
    const rows = await app.prisma.carrier.findMany({
      where: q.includeInactive === 'true' ? {} : { isActive: true },
      orderBy: { id: 'asc' },
    });
    return rows.map(toCarrier);
  });

  // operationId: createCarrier
  app.post('/carriers', async (request, reply) => {
    requireRole(request, 'ADMIN');
    const body = CarrierCreate.parse(request.body ?? {});
    if (await app.prisma.carrier.findUnique({ where: { code: body.code } })) {
      throw new AppError('CONFLICT', 'このコードは使われています。', [{ field: 'code', message: '重複しています。' }]);
    }
    const c = await app.prisma.carrier.create({ data: { ...body, trackingUrlTemplate: body.trackingUrlTemplate ?? null } });
    return reply.status(201).send(toCarrier(c));
  });

  // operationId: updateCarrier（carriers に version 列は無い）
  app.patch('/carriers/:carrierId', async (request) => {
    requireRole(request, 'ADMIN');
    const { carrierId } = CarrierIdParam.parse(request.params);
    const body = CarrierUpdate.parse(request.body ?? {});
    const cur = await app.prisma.carrier.findUnique({ where: { id: carrierId } });
    if (!cur) throw new AppError('NOT_FOUND', '配送業者が見つかりません。');
    if (body.code && body.code !== cur.code && (await app.prisma.carrier.findUnique({ where: { code: body.code } }))) {
      throw new AppError('CONFLICT', 'このコードは使われています。', [{ field: 'code', message: '重複しています。' }]);
    }
    return toCarrier(await app.prisma.carrier.update({ where: { id: carrierId }, data: body }));
  });

  // operationId: listDeliveryNoteFormats
  app.get('/delivery-note-formats', async (request) => {
    requireRole(request, ...ALL_STAFF);
    const rows = await app.prisma.deliveryNoteFormat.findMany({ orderBy: { id: 'asc' } });
    return rows.map(toFormat);
  });

  // operationId: createDeliveryNoteFormat
  // TODO: openapi は multipart（templateFile）。@fastify/multipart 導入後にアップロード対応する
  app.post('/delivery-note-formats', async (request, reply) => {
    const user = requireRole(request, 'ADMIN', 'SALES');
    const body = FormatCreate.parse(request.body ?? {});
    const templatePath = assertTemplate(body.templateFileName);
    const f = await app.prisma.$transaction(async (tx) => {
      if (body.isDefault) await tx.deliveryNoteFormat.updateMany({ where: { isDefault: true }, data: { isDefault: false } });
      return tx.deliveryNoteFormat.create({
        data: {
          name: body.name,
          templatePath,
          headerCells: JSON.stringify(body.headerCells),
          detailStartRow: body.detailStartRow,
          columnMap: JSON.stringify(body.columnMap),
          isDefault: body.isDefault,
          createdBy: user.id,
          updatedBy: user.id,
        },
      });
    });
    return reply.status(201).send(toFormat(f));
  });

  // operationId: updateDeliveryNoteFormat
  app.patch('/delivery-note-formats/:formatId', async (request) => {
    const user = requireRole(request, 'ADMIN', 'SALES');
    const { formatId } = FormatIdParam.parse(request.params);
    const { version, headerCells, columnMap, ...rest } = FormatUpdate.parse(request.body ?? {});
    const f = await app.prisma.$transaction(async (tx) => {
      const cur = await tx.deliveryNoteFormat.findUnique({ where: { id: formatId } });
      if (!cur) throw new AppError('NOT_FOUND', '納品明細の書式が見つかりません。');
      if (rest.isDefault) {
        await tx.deliveryNoteFormat.updateMany({ where: { isDefault: true, id: { not: formatId } }, data: { isDefault: false } });
      }
      const res = await tx.deliveryNoteFormat.updateMany({
        where: { id: formatId, version },
        data: {
          ...rest,
          ...(headerCells ? { headerCells: JSON.stringify(headerCells) } : {}),
          ...(columnMap ? { columnMap: JSON.stringify(columnMap) } : {}),
          version: { increment: 1 },
          updatedBy: user.id,
        },
      });
      if (res.count === 0) throw new AppError('CONFLICT');
      return tx.deliveryNoteFormat.findUniqueOrThrow({ where: { id: formatId } });
    });
    return toFormat(f);
  });
}
