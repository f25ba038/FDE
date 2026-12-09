import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { CASE_STATUSES } from '../domain/caseStatus.js';
import { requireRole } from '../plugins/auth.js';
import {
  closeCase,
  copyCase,
  createCase,
  createComment,
  getCaseDto,
  listActivities,
  listCases,
  updateCase,
} from '../services/caseService.js';
import {
  MAX_ATTACHMENT_BYTES,
  listAttachments,
  parseMultipartFile,
  readAttachment,
  uploadAttachment,
  type UploadedFile,
} from '../services/attachmentService.js';
import { AppError } from '../plugins/errorHandler.js';

const ALL_STAFF = ['SALES', 'PRODUCTION', 'ACCOUNTING', 'SHIPPING', 'ADMIN'] as const;

export const DateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, '日付は YYYY-MM-DD で入力してください。');
const Source = z.enum(['PORTAL', 'EMAIL', 'PHONE', 'FAX', 'OTHER']);
export const IdParam = z.object({ caseId: z.coerce.number().int().positive() });
export const PageQuery = {
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
};

const CaseCreate = z.object({
  customerId: z.number().int(),
  receivedDate: DateStr,
  source: Source,
  title: z.string().min(1).max(100),
  productTypeId: z.number().int(),
  quantity: z.number().int().min(1).max(9999999),
  paperItemId: z.number().int().nullish(),
  finishedSize: z.string().max(30).nullish(),
  printSpec: z.string().max(100).nullish(),
  pageCount: z.number().int().min(1).nullish(),
  processingItemIds: z.array(z.number().int()).optional(),
  specNote: z.string().max(1000).nullish(),
  requestedDueDate: DateStr,
  deliveryAddressId: z.number().int().nullish(),
  salesUserId: z.number().int().nullish(),
  customerReference: z.string().nullish(),
  note: z.string().max(2000).nullish(),
});

const CaseUpdate = z
  .object({
    version: z.number().int(),
    title: z.string().min(1).max(100),
    productTypeId: z.number().int(),
    quantity: z.number().int().min(1).max(9999999),
    paperItemId: z.number().int().nullable(),
    finishedSize: z.string().max(30).nullable(),
    printSpec: z.string().max(100).nullable(),
    pageCount: z.number().int().min(1).nullable(),
    processingItemIds: z.array(z.number().int()),
    specNote: z.string().max(1000).nullable(),
    requestedDueDate: DateStr,
    answeredDueDate: DateStr.nullable(),
    deliveryAddressId: z.number().int().nullable(),
    salesUserId: z.number().int().nullable(),
    productionUserId: z.number().int().nullable(),
    customerReference: z.string().nullable(),
    note: z.string().max(2000).nullable(),
  })
  .partial()
  .required({ version: true })
  .strict();

const ListQuery = z.object({
  status: z
    .union([z.enum(CASE_STATUSES), z.array(z.enum(CASE_STATUSES))])
    .optional()
    .transform((v) => (v === undefined ? undefined : Array.isArray(v) ? v : [v])),
  customerId: z.coerce.number().int().optional(),
  salesUserId: z.coerce.number().int().optional(),
  q: z.string().optional(),
  dueFrom: DateStr.optional(),
  dueTo: DateStr.optional(),
  sort: z.enum(['receivedDate', '-receivedDate', 'dueDate', '-dueDate', 'caseNo', '-caseNo']).default('-receivedDate'),
  ...PageQuery,
});

export const ReasonRequest = z.object({
  version: z.number().int(),
  reason: z.string().min(1).max(500),
});

const CopyRequest = z.object({
  receivedDate: DateStr,
  source: Source,
  quantity: z.number().int().min(1).optional(),
  requestedDueDate: DateStr,
  copyLatestQuoteLines: z.boolean().default(true),
});

const Base64Upload = z.object({
  fileName: z.string().min(1).max(255),
  contentBase64: z.string().min(1),
  contentType: z.string().max(100).optional(),
});

const CommentRequest = z.object({ message: z.string().min(1).max(2000) });

export async function casesRoutes(app: FastifyInstance): Promise<void> {
  // operationId: listCases
  app.get('/cases', async (request) => {
    requireRole(request, ...ALL_STAFF);
    return listCases(app.prisma, ListQuery.parse(request.query ?? {}));
  });

  // operationId: createCase（T01）
  app.post('/cases', async (request, reply) => {
    const user = requireRole(request, 'SALES', 'ADMIN');
    const body = CaseCreate.parse(request.body ?? {});
    return reply.status(201).send(await createCase(app.prisma, body, user));
  });

  // operationId: getCase
  app.get('/cases/:caseId', async (request) => {
    const user = requireRole(request, ...ALL_STAFF);
    const { caseId } = IdParam.parse(request.params);
    return getCaseDto(app.prisma, caseId, user.role);
  });

  // operationId: updateCase
  app.patch('/cases/:caseId', async (request) => {
    const user = requireRole(request, 'SALES', 'ADMIN');
    const { caseId } = IdParam.parse(request.params);
    return updateCase(app.prisma, caseId, CaseUpdate.parse(request.body ?? {}), user);
  });

  // operationId: copyCase
  app.post('/cases/:caseId/copy', async (request, reply) => {
    const user = requireRole(request, 'SALES', 'ADMIN');
    const { caseId } = IdParam.parse(request.params);
    const body = CopyRequest.parse(request.body ?? {});
    return reply.status(201).send(await copyCase(app.prisma, caseId, body, user));
  });

  // operationId: loseCase（T03）
  app.post('/cases/:caseId/lose', async (request) => {
    const user = requireRole(request, 'SALES', 'ADMIN');
    const { caseId } = IdParam.parse(request.params);
    return closeCase(app.prisma, caseId, 'LOST', ReasonRequest.parse(request.body ?? {}), user);
  });

  // operationId: cancelCase（T06）
  app.post('/cases/:caseId/cancel', async (request) => {
    const user = requireRole(request, 'SALES', 'ADMIN');
    const { caseId } = IdParam.parse(request.params);
    // TODO(出荷担当): 出荷確定がないことの確認（段階1では出荷確定は IN_PRODUCTION→SHIPPED 系の状態遷移で防がれる）
    return closeCase(app.prisma, caseId, 'CANCELLED', ReasonRequest.parse(request.body ?? {}), user);
  });

  // operationId: listCaseActivities
  app.get('/cases/:caseId/activities', async (request) => {
    requireRole(request, ...ALL_STAFF);
    const { caseId } = IdParam.parse(request.params);
    return listActivities(app.prisma, caseId);
  });

  // operationId: createCaseComment
  app.post('/cases/:caseId/comments', async (request, reply) => {
    const user = requireRole(request, ...ALL_STAFF);
    const { caseId } = IdParam.parse(request.params);
    const { message } = CommentRequest.parse(request.body ?? {});
    return reply.status(201).send(await createComment(app.prisma, caseId, message, user));
  });

  // ---- 添付ファイル ----
  // multipart/form-data は本文を Buffer で受けて attachmentService で取り出す（このプラグインの中だけ有効）
  app.addContentTypeParser('multipart/form-data', { parseAs: 'buffer', bodyLimit: MAX_ATTACHMENT_BYTES + 1024 * 1024 }, (_req, body, done) =>
    done(null, body),
  );

  // operationId: listCaseAttachments
  app.get('/cases/:caseId/attachments', async (request) => {
    requireRole(request, ...ALL_STAFF);
    const { caseId } = IdParam.parse(request.params);
    return listAttachments(app.prisma, caseId);
  });

  // operationId: uploadCaseAttachment（multipart の file。JSON { fileName, contentBase64, contentType? } も受ける）
  app.post('/cases/:caseId/attachments', async (request, reply) => {
    const user = requireRole(request, 'SALES', 'PRODUCTION', 'ADMIN');
    const { caseId } = IdParam.parse(request.params);
    let file: UploadedFile | null = null;
    const ct = String(request.headers['content-type'] ?? '');
    if (Buffer.isBuffer(request.body) && ct.startsWith('multipart/form-data')) {
      file = parseMultipartFile(request.body, ct);
    } else if (request.body && typeof request.body === 'object') {
      const b = Base64Upload.parse(request.body);
      file = { fileName: b.fileName, contentType: b.contentType ?? null, content: Buffer.from(b.contentBase64, 'base64') };
    }
    if (!file) throw new AppError('VALIDATION_ERROR', undefined, [{ field: 'file', message: 'ファイルを選んでください。' }]);
    return reply.status(201).send(await uploadAttachment(app.prisma, caseId, file, user));
  });

  // operationId: downloadAttachment
  app.get('/attachments/:attachmentId/file', async (request, reply) => {
    requireRole(request, ...ALL_STAFF);
    const { attachmentId } = z.object({ attachmentId: z.coerce.number().int().positive() }).parse(request.params);
    const { attachment, content } = await readAttachment(app.prisma, attachmentId);
    return reply
      .header('content-type', 'application/octet-stream')
      .header(
        'content-disposition',
        `attachment; filename="file"; filename*=UTF-8''${encodeURIComponent(attachment.fileName)}`,
      )
      .send(content);
  });
}
