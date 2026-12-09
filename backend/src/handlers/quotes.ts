import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { QUOTE_STATUSES } from '../domain/caseStatus.js';
import { requireRole, requireUser } from '../plugins/auth.js';
import { AppError } from '../plugins/errorHandler.js';
import * as svc from '../services/quoteService.js';

const READ_ROLES = ['SALES', 'PRODUCTION', 'ACCOUNTING', 'SHIPPING', 'ADMIN'] as const;

const DateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, '日付は YYYY-MM-DD 形式で入力してください。');
const Id = z.coerce.number().int().positive();
const Version = z.number().int();

const LineInput = z.object({
  itemId: z.number().int().positive().nullable().optional(),
  itemName: z.string().min(1).max(200).optional(),
  spec: z.string().max(500).nullable().optional(),
  quantity: z.number().int().min(1).max(99_999_999),
  unit: z.string().min(1).max(20).optional(),
  unitPrice: z.number().int().min(0).optional(),
});

const CalculateRequest = z.object({
  issueDate: DateStr,
  discountAmount: z.number().int().min(0).default(0),
  discountReason: z.string().optional(),
  lines: z.array(LineInput).min(1),
});

const QuoteCreate = z.object({
  issueDate: DateStr,
  validUntil: DateStr.optional(),
  discountAmount: z.number().int().min(0).default(0),
  discountReason: z.string().max(500).optional(),
  note: z.string().max(1000).optional(),
  lines: z.array(LineInput).min(1).max(15),
});

const QuoteUpdate = QuoteCreate.extend({ version: Version });
const VersionField = z.object({ version: Version });
const RequestApproval = VersionField.extend({ comment: z.string().max(1000).optional() });
const Approve = VersionField.extend({ comment: z.string().max(1000).optional() });
const Reject = VersionField.extend({ comment: z.string().min(1, '差し戻し理由を入力してください。').max(1000) });
const SendRequest = VersionField.extend({
  sendEmail: z.boolean().default(true),
  toEmail: z.string().email().optional(),
  message: z.string().max(2000).optional(),
});

const Paging = {
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
};
const ListQuery = z.object({
  status: z
    .union([z.enum(QUOTE_STATUSES), z.array(z.enum(QUOTE_STATUSES))])
    .optional()
    .transform((v) => (v == null ? undefined : Array.isArray(v) ? v : [v])),
  caseId: Id.optional(),
  customerId: Id.optional(),
  ...Paging,
});
const ApprovalsQuery = z.object({
  scope: z.enum(['PENDING_FOR_ME', 'REQUESTED_BY_ME', 'ALL']).default('PENDING_FOR_ME'),
  ...Paging,
});

const quoteIdOf = (params: unknown) => z.object({ quoteId: Id }).parse(params).quoteId;

/** x-roles: [APPROVER] … 承認フラグを持つログインユーザー */
function requireApprover(request: Parameters<typeof requireUser>[0]) {
  const user = requireUser(request);
  if (!user.canApproveDiscount) throw new AppError('FORBIDDEN', '値引きを承認する権限がありません。');
  return user;
}

/** PDF を返す（ファイル名は日本語なので RFC 5987 形式） */
export function sendPdf(reply: FastifyReply, fileName: string, content: Buffer) {
  return reply
    .header('content-type', 'application/pdf')
    .header('content-disposition', `inline; filename="quote.pdf"; filename*=UTF-8''${encodeURIComponent(fileName)}`)
    .send(content);
}

export async function quoteRoutes(app: FastifyInstance): Promise<void> {
  // operationId: calculateQuote
  app.post('/quotes/calculate', async (request) => {
    requireRole(request, 'SALES', 'ADMIN');
    const body = CalculateRequest.parse(request.body ?? {});
    return svc.calculate(app.prisma, body);
  });

  // operationId: listQuotes
  app.get('/quotes', async (request) => {
    requireRole(request, ...READ_ROLES);
    const q = ListQuery.parse(request.query ?? {});
    return svc.listQuotes(app.prisma, q);
  });

  // operationId: createQuote
  app.post('/cases/:caseId/quotes', async (request, reply) => {
    const user = requireRole(request, 'SALES', 'ADMIN');
    const { caseId } = z.object({ caseId: Id }).parse(request.params);
    const body = QuoteCreate.parse(request.body ?? {});
    return reply.status(201).send(await svc.createQuote(app.prisma, caseId, body, user));
  });

  // operationId: getQuote
  app.get('/quotes/:quoteId', async (request) => {
    const user = requireRole(request, ...READ_ROLES);
    return svc.getQuote(app.prisma, quoteIdOf(request.params), user);
  });

  // operationId: updateQuote
  app.patch('/quotes/:quoteId', async (request) => {
    const user = requireRole(request, 'SALES', 'ADMIN');
    const body = QuoteUpdate.parse(request.body ?? {});
    return svc.updateQuote(app.prisma, quoteIdOf(request.params), body, user);
  });

  // operationId: reviseQuote
  app.post('/quotes/:quoteId/revise', async (request, reply) => {
    const user = requireRole(request, 'SALES', 'ADMIN');
    const { version } = VersionField.parse(request.body ?? {});
    return reply.status(201).send(await svc.reviseQuote(app.prisma, quoteIdOf(request.params), version, user));
  });

  // operationId: requestQuoteApproval
  app.post('/quotes/:quoteId/request-approval', async (request) => {
    const user = requireRole(request, 'SALES', 'ADMIN');
    const { version, comment } = RequestApproval.parse(request.body ?? {});
    return svc.requestApproval(app.prisma, quoteIdOf(request.params), version, comment, user);
  });

  // operationId: approveQuote
  app.post('/quotes/:quoteId/approve', async (request) => {
    const user = requireApprover(request);
    const { version, comment } = Approve.parse(request.body ?? {});
    return svc.decideApproval(app.prisma, quoteIdOf(request.params), 'APPROVED', version, comment, user);
  });

  // operationId: rejectQuote
  app.post('/quotes/:quoteId/reject', async (request) => {
    const user = requireApprover(request);
    const { version, comment } = Reject.parse(request.body ?? {});
    return svc.decideApproval(app.prisma, quoteIdOf(request.params), 'REJECTED', version, comment, user);
  });

  // operationId: sendQuote
  app.post('/quotes/:quoteId/send', async (request) => {
    const user = requireRole(request, 'SALES', 'ADMIN');
    const { version } = SendRequest.parse(request.body ?? {});
    return svc.sendQuote(app.prisma, quoteIdOf(request.params), version, user);
  });

  // operationId: getQuotePdf（送付済みは保存したファイル、下書きはプレビュー）
  app.get('/quotes/:quoteId/pdf', async (request, reply) => {
    requireRole(request, ...READ_ROLES);
    const { fileName, content } = await svc.getQuotePdf(app.prisma, quoteIdOf(request.params));
    return sendPdf(reply, fileName, content);
  });

  // operationId: listApprovals
  app.get('/approvals', async (request) => {
    const user = requireRole(request, ...READ_ROLES);
    const q = ApprovalsQuery.parse(request.query ?? {});
    return svc.listApprovals(app.prisma, q.scope, q.page, q.pageSize, user);
  });
}
