import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import type { DeliveryNoteFormat } from '@prisma/client';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { DELIVERY_NOTE_TEMPLATE_DIR } from '../documents/excel/deliveryNote.js';
import { isMultipart, readMultipart } from '../lib/multipart.js';
import { stripXPrefix, loadWorkbook } from '../lib/xlsx.js';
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
 * JSON の場合は backend/templates/delivery-notes に置いたファイル名（templateFileName）を指定する。
 * multipart の場合は templateFile（xlsx）をアップロードでき、同じフォルダに保存する（templateFileName は省略可）。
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

const MAX_TEMPLATE_BYTES = 5 * 1024 * 1024;

/** JSON 文字列の項目（headerCells・columnMap）を読む。読めなければそのまま返して zod に任せる */
function jsonField(v: string | undefined): unknown {
  if (v == null || v === '') return undefined;
  try {
    return JSON.parse(v);
  } catch {
    return v;
  }
}

/**
 * アップロードされたテンプレート xlsx を検証し、templates/delivery-notes に保存してファイル名を返す。
 * `x:` プレフィックス付きの xlsx は ExcelJS で読めるように変換してから保存する。
 */
async function saveUploadedTemplate(fileName: string, content: Buffer): Promise<string> {
  const invalid = (message: string) => new AppError('VALIDATION_ERROR', undefined, [{ field: 'templateFile', message }]);
  if (!fileName.toLowerCase().endsWith('.xlsx')) throw invalid('xlsx ファイルを選んでください。');
  if (content.length === 0) throw invalid('空のファイルです。');
  try {
    await loadWorkbook(content);
  } catch {
    throw invalid('Excel ファイル（xlsx）として読めません。');
  }
  const stored = `uploaded-${randomUUID()}.xlsx`;
  await mkdir(DELIVERY_NOTE_TEMPLATE_DIR, { recursive: true });
  await writeFile(resolve(DELIVERY_NOTE_TEMPLATE_DIR, stored), await stripXPrefix(content));
  return stored;
}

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

  // operationId: createDeliveryNoteFormat（multipart: templateFile と各項目。JSON: templateFileName で既存テンプレートを指定）
  app.post('/delivery-note-formats', async (request, reply) => {
    const user = requireRole(request, 'ADMIN', 'SALES');
    let body: z.infer<typeof FormatCreate>;
    let templatePath: string;
    if (isMultipart(request)) {
      const { file, fields } = await readMultipart(request, { fileField: 'templateFile', maxBytes: MAX_TEMPLATE_BYTES });
      body = FormatCreate.parse({
        name: fields.name,
        headerCells: jsonField(fields.headerCells),
        detailStartRow: fields.detailStartRow != null && fields.detailStartRow !== '' ? Number(fields.detailStartRow) : undefined,
        columnMap: jsonField(fields.columnMap),
        isDefault: fields.isDefault != null ? fields.isDefault === 'true' || fields.isDefault === '1' : undefined,
        templateFileName: fields.templateFileName || undefined,
      });
      templatePath = file ? await saveUploadedTemplate(file.fileName, file.content) : assertTemplate(body.templateFileName);
    } else {
      body = FormatCreate.parse(request.body ?? {});
      templatePath = assertTemplate(body.templateFileName);
    }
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
