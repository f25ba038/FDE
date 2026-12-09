import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireRole } from '../plugins/auth.js';
import {
  createCostEntry,
  deleteCostEntry,
  listCaseProfits,
  listCostEntries,
  listCustomerProfits,
  updateCostEntry,
} from '../services/costService.js';
import {
  cancelInvoice,
  createInvoice,
  deleteInvoice,
  getInvoice,
  getInvoicePdf,
  issueInvoice,
  listBillingCandidates,
  listInvoices,
  listSales,
  sendInvoice,
  updateInvoice,
} from '../services/invoiceService.js';
import {
  cancelPayment,
  createAllocations,
  createPayment,
  deleteAllocation,
  getPayment,
  listAllocationCandidates,
  listOverdueInvoices,
  listPayments,
  listReceivables,
} from '../services/paymentService.js';
import { DateStr, PageQuery, ReasonRequest } from './cases.js';

const AC = ['ACCOUNTING', 'ADMIN'] as const;
const SA_AC = ['SALES', 'ACCOUNTING', 'ADMIN'] as const;

const BoolQuery = z
  .union([z.boolean(), z.enum(['true', 'false'])])
  .optional()
  .transform((v) => (v === undefined ? undefined : v === true || v === 'true'));
const Id = z.coerce.number().int().positive();
const Yen = z.number().int().min(0).max(9_999_999_999);
const BillingMode = z.enum(['MONTHLY', 'PER_SHIPMENT']);
const InvoiceStatus = z.enum(['DRAFT', 'ISSUED', 'PARTIALLY_PAID', 'PAID', 'CANCELLED']);
const CostType = z.enum(['PAPER', 'INK', 'OUTSOURCE', 'PLATE', 'SHIPPING', 'OTHER']);
const Version = z.object({ version: z.number().int() });

const SalesQuery = z.object({
  customerId: z.coerce.number().int().optional(),
  invoiced: BoolQuery,
  from: DateStr.optional(),
  to: DateStr.optional(),
  ...PageQuery,
});

const InvoiceListQuery = z.object({
  status: z
    .union([InvoiceStatus, z.array(InvoiceStatus)])
    .optional()
    .transform((v) => (v === undefined ? undefined : Array.isArray(v) ? v : [v])),
  customerId: z.coerce.number().int().optional(),
  overdue: BoolQuery,
  ...PageQuery,
});

const InvoiceCreate = z.object({
  billingType: BillingMode,
  customerId: z.number().int(),
  issueDate: DateStr,
  saleIds: z.array(z.number().int()).optional(),
  closingDate: DateStr.optional(),
  note: z.string().max(1000).optional(),
});

const InvoiceUpdate = z
  .object({
    version: z.number().int(),
    issueDate: DateStr.optional(),
    excludeSaleIds: z.array(z.number().int()).optional(),
    note: z.string().max(1000).nullable().optional(),
  })
  .strict();

const SendRequest = z.object({
  version: z.number().int(),
  sendEmail: z.boolean().default(true),
  toEmail: z.string().email().optional(),
  message: z.string().max(2000).optional(),
});

const PaymentListQuery = z.object({
  customerId: z.coerce.number().int().optional(),
  unallocated: BoolQuery,
  from: DateStr.optional(),
  to: DateStr.optional(),
  ...PageQuery,
});

const PaymentCreate = z.object({
  customerId: z.number().int(),
  receivedDate: DateStr,
  amount: Yen.min(1),
  feeAmount: Yen.default(0),
  method: z.enum(['BANK_TRANSFER', 'CASH', 'OTHER']),
  payerName: z.string().max(100).nullish(),
  note: z.string().max(1000).nullish(),
});

const AllocationCreate = z.object({
  allocations: z.array(z.object({ invoiceId: z.number().int(), amount: Yen.min(1) })).min(1),
});

const CostListQuery = z.object({
  caseId: z.coerce.number().int().optional(),
  from: DateStr.optional(),
  to: DateStr.optional(),
  ...PageQuery,
});

const CostCreate = z.object({
  caseId: z.number().int(),
  orderId: z.number().int().nullish(),
  costDate: DateStr,
  costType: CostType,
  kind: z.enum(['ESTIMATE', 'ACTUAL']),
  itemId: z.number().int().nullish(),
  description: z.string().min(1).max(200),
  quantity: z.number().int().nullish(),
  unitCost: z.number().int().nullish(),
  amount: Yen,
  taxRate: z.number().int(),
  note: z.string().max(1000).nullish(),
});

const CostUpdate = z
  .object({
    version: z.number().int(),
    costDate: DateStr,
    costType: CostType,
    description: z.string().min(1).max(200),
    quantity: z.number().int().nullable(),
    unitCost: z.number().int().nullable(),
    amount: Yen,
    taxRate: z.number().int(),
    note: z.string().max(1000).nullable(),
  })
  .partial()
  .required({ version: true })
  .strict();

const ProfitQuery = z.object({
  from: DateStr.optional(),
  to: DateStr.optional(),
  customerId: z.coerce.number().int().optional(),
  ...PageQuery,
});

const AsOfQuery = z.object({ asOf: DateStr.optional() });

/** 段階3：売上・請求・入金・消込・売掛金・原価・粗利 */
export async function billingRoutes(app: FastifyInstance): Promise<void> {
  // ---- 売上・請求 ----
  // operationId: listSales
  app.get('/sales', async (request) => {
    requireRole(request, ...SA_AC);
    return listSales(app.prisma, SalesQuery.parse(request.query ?? {}));
  });

  // operationId: listBillingCandidates
  app.get('/billing/candidates', async (request) => {
    requireRole(request, ...AC);
    return listBillingCandidates(app.prisma, AsOfQuery.parse(request.query ?? {}).asOf);
  });

  // operationId: listInvoices
  app.get('/invoices', async (request) => {
    requireRole(request, ...SA_AC);
    return listInvoices(app.prisma, InvoiceListQuery.parse(request.query ?? {}));
  });

  // operationId: createInvoice
  app.post('/invoices', async (request, reply) => {
    const user = requireRole(request, ...AC);
    return reply.status(201).send(await createInvoice(app.prisma, InvoiceCreate.parse(request.body ?? {}), user));
  });

  // operationId: getInvoice
  app.get('/invoices/:invoiceId', async (request) => {
    requireRole(request, ...SA_AC);
    const { invoiceId } = z.object({ invoiceId: Id }).parse(request.params);
    return getInvoice(app.prisma, invoiceId);
  });

  // operationId: updateInvoice
  app.patch('/invoices/:invoiceId', async (request) => {
    const user = requireRole(request, ...AC);
    const { invoiceId } = z.object({ invoiceId: Id }).parse(request.params);
    return updateInvoice(app.prisma, invoiceId, InvoiceUpdate.parse(request.body ?? {}), user);
  });

  // operationId: deleteInvoice
  app.delete('/invoices/:invoiceId', async (request, reply) => {
    requireRole(request, ...AC);
    const { invoiceId } = z.object({ invoiceId: Id }).parse(request.params);
    await deleteInvoice(app.prisma, invoiceId);
    return reply.status(204).send();
  });

  // operationId: issueInvoice（T09）
  app.post('/invoices/:invoiceId/issue', async (request) => {
    const user = requireRole(request, ...AC);
    const { invoiceId } = z.object({ invoiceId: Id }).parse(request.params);
    return issueInvoice(app.prisma, invoiceId, Version.parse(request.body ?? {}).version, user);
  });

  // operationId: sendInvoice
  app.post('/invoices/:invoiceId/send', async (request) => {
    const user = requireRole(request, ...AC);
    const { invoiceId } = z.object({ invoiceId: Id }).parse(request.params);
    return sendInvoice(app.prisma, invoiceId, SendRequest.parse(request.body ?? {}).version, user);
  });

  // operationId: cancelInvoice（T11）
  app.post('/invoices/:invoiceId/cancel', async (request) => {
    const user = requireRole(request, ...AC);
    const { invoiceId } = z.object({ invoiceId: Id }).parse(request.params);
    return cancelInvoice(app.prisma, invoiceId, ReasonRequest.parse(request.body ?? {}), user);
  });

  // operationId: getInvoicePdf
  app.get('/invoices/:invoiceId/pdf', async (request, reply) => {
    requireRole(request, ...SA_AC);
    const { invoiceId } = z.object({ invoiceId: Id }).parse(request.params);
    const { fileName, content } = await getInvoicePdf(app.prisma, invoiceId);
    return reply
      .header('content-type', 'application/pdf')
      .header('content-disposition', `inline; filename*=UTF-8''${encodeURIComponent(fileName)}`)
      .send(content);
  });

  // ---- 入金・消込・売掛金 ----
  // operationId: listPayments
  app.get('/payments', async (request) => {
    requireRole(request, ...AC);
    return listPayments(app.prisma, PaymentListQuery.parse(request.query ?? {}));
  });

  // operationId: createPayment
  app.post('/payments', async (request, reply) => {
    const user = requireRole(request, ...AC);
    return reply.status(201).send(await createPayment(app.prisma, PaymentCreate.parse(request.body ?? {}), user));
  });

  // operationId: getPayment
  app.get('/payments/:paymentId', async (request) => {
    requireRole(request, ...AC);
    const { paymentId } = z.object({ paymentId: Id }).parse(request.params);
    return getPayment(app.prisma, paymentId);
  });

  // operationId: cancelPayment
  app.post('/payments/:paymentId/cancel', async (request) => {
    const user = requireRole(request, ...AC);
    const { paymentId } = z.object({ paymentId: Id }).parse(request.params);
    return cancelPayment(app.prisma, paymentId, ReasonRequest.parse(request.body ?? {}), user);
  });

  // operationId: listAllocationCandidates
  app.get('/payments/:paymentId/allocation-candidates', async (request) => {
    requireRole(request, ...AC);
    const { paymentId } = z.object({ paymentId: Id }).parse(request.params);
    return listAllocationCandidates(app.prisma, paymentId);
  });

  // operationId: createAllocations（T10）
  app.post('/payments/:paymentId/allocations', async (request, reply) => {
    const user = requireRole(request, ...AC);
    const { paymentId } = z.object({ paymentId: Id }).parse(request.params);
    const body = AllocationCreate.parse(request.body ?? {});
    return reply.status(201).send(await createAllocations(app.prisma, paymentId, body.allocations, user));
  });

  // operationId: deleteAllocation（T12）
  app.delete('/payments/:paymentId/allocations/:allocationId', async (request, reply) => {
    const user = requireRole(request, ...AC);
    const { paymentId, allocationId } = z.object({ paymentId: Id, allocationId: Id }).parse(request.params);
    await deleteAllocation(app.prisma, paymentId, allocationId, user);
    return reply.status(204).send();
  });

  // operationId: listReceivables
  app.get('/receivables', async (request) => {
    requireRole(request, ...SA_AC);
    return listReceivables(app.prisma, AsOfQuery.parse(request.query ?? {}).asOf);
  });

  // operationId: listOverdueInvoices
  app.get('/receivables/overdue', async (request) => {
    requireRole(request, ...SA_AC);
    return listOverdueInvoices(app.prisma);
  });

  // ---- 原価・粗利 ----
  // operationId: listCostEntries
  app.get('/cost-entries', async (request) => {
    requireRole(request, 'SALES', 'PRODUCTION', 'ACCOUNTING', 'ADMIN');
    return listCostEntries(app.prisma, CostListQuery.parse(request.query ?? {}));
  });

  // operationId: createCostEntry
  app.post('/cost-entries', async (request, reply) => {
    const user = requireRole(request, 'PRODUCTION', 'ACCOUNTING', 'ADMIN');
    return reply.status(201).send(await createCostEntry(app.prisma, CostCreate.parse(request.body ?? {}), user));
  });

  // operationId: updateCostEntry
  app.patch('/cost-entries/:costEntryId', async (request) => {
    const user = requireRole(request, 'PRODUCTION', 'ACCOUNTING', 'ADMIN');
    const { costEntryId } = z.object({ costEntryId: Id }).parse(request.params);
    return updateCostEntry(app.prisma, costEntryId, CostUpdate.parse(request.body ?? {}), user);
  });

  // operationId: deleteCostEntry
  app.delete('/cost-entries/:costEntryId', async (request, reply) => {
    requireRole(request, ...AC);
    const { costEntryId } = z.object({ costEntryId: Id }).parse(request.params);
    await deleteCostEntry(app.prisma, costEntryId);
    return reply.status(204).send();
  });

  // operationId: listCaseProfits
  app.get('/profits/cases', async (request) => {
    requireRole(request, ...SA_AC);
    return listCaseProfits(app.prisma, ProfitQuery.parse(request.query ?? {}));
  });

  // operationId: listCustomerProfits
  app.get('/profits/customers', async (request) => {
    requireRole(request, ...SA_AC);
    return listCustomerProfits(app.prisma, ProfitQuery.parse(request.query ?? {}));
  });
}
