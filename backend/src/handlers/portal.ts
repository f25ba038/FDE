import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { requireRole } from '../plugins/auth.js';
import { AppError } from '../plugins/errorHandler.js';
import { getPortalInvoice, getPortalInvoicePdf, listPortalInvoices } from '../services/invoiceService.js';
import * as portal from '../services/portalService.js';
import { getQuotePdf } from '../services/quoteService.js';
import { sendPdf } from './quotes.js';

const DateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, '日付は YYYY-MM-DD で入力してください。');
const IdParam = (name: string) => z.object({ [name]: z.coerce.number().int().positive() });

const ListQuery = z.object({
  q: z.string().optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

const QuoteRequestCreate = z.object({
  title: z.string().min(1).max(100),
  productTypeId: z.number().int(),
  quantity: z.number().int().min(1).max(9999999),
  paperItemId: z.number().int().nullable().optional(),
  finishedSize: z.string().nullable().optional(),
  printSpec: z.string().nullable().optional(),
  pageCount: z.number().int().nullable().optional(),
  processingItemIds: z.array(z.number().int()).optional(),
  requestedDueDate: DateStr,
  deliveryAddressId: z.number().int().nullable().optional(),
  message: z.string().max(2000).optional(),
});

const ReorderRequest = z.object({
  quantity: z.number().int().min(1).optional(),
  requestedDueDate: DateStr,
  message: z.string().max(2000).optional(),
});

const QuoteAccept = z.object({
  customerPoNo: z.string().optional(),
  dataFileName: z.string().optional(),
  message: z.string().max(2000).optional(),
});

/** CUSTOMER ロールのみ。セッションの customerId を返す（URL の ID は信用しない） */
function requireCustomer(request: FastifyRequest) {
  const user = requireRole(request, 'CUSTOMER');
  if (!user.customerId) throw new AppError('FORBIDDEN');
  return { id: user.id, customerId: user.customerId };
}

export async function portalRoutes(app: FastifyInstance): Promise<void> {
  // operationId: getPortalOptions
  app.get('/portal/options', async (request) => {
    const user = requireCustomer(request);
    return portal.getOptions(app.prisma, user.customerId);
  });

  // operationId: createPortalQuoteRequest
  app.post('/portal/quote-requests', async (request, reply) => {
    const user = requireCustomer(request);
    const body = QuoteRequestCreate.parse(request.body ?? {});
    return reply.status(201).send(await portal.createQuoteRequest(app.prisma, user, body));
  });

  // operationId: listPortalCases
  app.get('/portal/cases', async (request) => {
    const user = requireCustomer(request);
    return portal.listCases(app.prisma, user.customerId, ListQuery.parse(request.query ?? {}));
  });

  // operationId: getPortalCase
  app.get('/portal/cases/:caseId', async (request) => {
    const user = requireCustomer(request);
    const { caseId } = IdParam('caseId').parse(request.params) as { caseId: number };
    return portal.getCase(app.prisma, user.customerId, caseId);
  });

  // operationId: reorderPortalCase
  app.post('/portal/cases/:caseId/reorder', async (request, reply) => {
    const user = requireCustomer(request);
    const { caseId } = IdParam('caseId').parse(request.params) as { caseId: number };
    const body = ReorderRequest.parse(request.body ?? {});
    return reply.status(201).send(await portal.reorder(app.prisma, user, caseId, body));
  });

  // operationId: acceptPortalQuote
  app.post('/portal/quotes/:quoteId/accept', async (request) => {
    const user = requireCustomer(request);
    const { quoteId } = IdParam('quoteId').parse(request.params) as { quoteId: number };
    const body = QuoteAccept.parse(request.body ?? {});
    return portal.acceptQuote(app.prisma, user, quoteId, body);
  });

  // operationId: getPortalQuotePdf（自社の送付済み以降の見積だけ）
  app.get('/portal/quotes/:quoteId/pdf', async (request, reply) => {
    const user = requireCustomer(request);
    const { quoteId } = IdParam('quoteId').parse(request.params) as { quoteId: number };
    const { fileName, content } = await getQuotePdf(app.prisma, quoteId, { customerId: user.customerId });
    return sendPdf(reply, fileName, content);
  });

  // operationId: listPortalInvoices（自社の発行済み以降の請求書）
  app.get('/portal/invoices', async (request) => {
    const user = requireCustomer(request);
    const q = ListQuery.parse(request.query ?? {});
    return listPortalInvoices(app.prisma, user.customerId, q);
  });

  // operationId: getPortalInvoice
  app.get('/portal/invoices/:invoiceId', async (request) => {
    const user = requireCustomer(request);
    const { invoiceId } = IdParam('invoiceId').parse(request.params) as { invoiceId: number };
    return getPortalInvoice(app.prisma, user.customerId, invoiceId);
  });

  // operationId: getPortalInvoicePdf
  app.get('/portal/invoices/:invoiceId/pdf', async (request, reply) => {
    const user = requireCustomer(request);
    const { invoiceId } = IdParam('invoiceId').parse(request.params) as { invoiceId: number };
    const { fileName, content } = await getPortalInvoicePdf(app.prisma, user.customerId, invoiceId);
    return sendPdf(reply, fileName, content);
  });
}
