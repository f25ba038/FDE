import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireRole } from '../plugins/auth.js';
import * as svc from '../services/productionService.js';

const READ_ROLES = ['SALES', 'PRODUCTION', 'ACCOUNTING', 'SHIPPING', 'ADMIN'] as const;

const DateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, '日付は YYYY-MM-DD 形式で入力してください。');
const Id = z.coerce.number().int().positive();
const OrderIdParam = z.object({ orderId: Id });
const WorkOrderIdParam = z.object({ workOrderId: Id });
const ChecklistIdParam = z.object({ checklistItemId: Id });

const ChecklistItemInput = z.object({
  name: z.string().min(1).max(100),
  description: z.string().max(500).nullable().optional(),
  sortOrder: z.number().int(),
  isActive: z.boolean().optional(),
});

const PreflightCreate = z.object({
  dataFileName: z.string().min(1).max(255),
  results: z
    .array(
      z.object({
        checklistItemId: z.number().int(),
        result: z.enum(['OK', 'NG', 'NA']),
        comment: z.string().max(500).nullable().optional(),
      }),
    )
    .min(1),
  note: z.string().max(1000).nullable().optional(),
});

const WorkOrderStatus = z.enum(['ISSUED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED']);

const ListQuery = z.object({
  status: WorkOrderStatus.optional(),
  orderId: z.coerce.number().int().optional(),
  productionUserId: z.coerce.number().int().optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

const WorkOrderCreate = z.object({
  kind: z.enum(['NORMAL', 'REPRINT', 'REMAINDER']),
  issueDate: DateStr,
  instructedQuantity: z.number().int().min(1).max(9999999),
  productionUserId: z.number().int().nullable().optional(),
  processingInstruction: z.string().max(1000).nullable().optional(),
  handoverDate: DateStr.nullable().optional(),
  splitInstruction: z.string().max(1000).nullable().optional(),
  note: z.string().max(2000).nullable().optional(),
  reservationIds: z.array(z.number().int()).optional(),
});

const WorkOrderUpdate = z
  .object({
    version: z.number().int(),
    productionUserId: z.number().int().nullable().optional(),
    processingInstruction: z.string().max(1000).nullable().optional(),
    handoverDate: DateStr.nullable().optional(),
    splitInstruction: z.string().max(1000).nullable().optional(),
    note: z.string().max(2000).nullable().optional(),
  })
  .strict();

const ResultCreate = z.object({
  reservationId: z.number().int().nullable().optional(),
  goodQuantity: z.number().int().min(0).max(9999999),
  defectQuantity: z.number().int().min(0).max(9999999),
  finishReservation: z.boolean().default(false),
  note: z.string().max(1000).nullable().optional(),
});

const SlotInput = z.object({
  equipmentId: z.number().int(),
  processType: z.string().min(1),
  plannedStart: z.coerce.date(),
  plannedEnd: z.coerce.date(),
  assigneeUserId: z.number().int().nullable().optional(),
  note: z.string().max(500).nullable().optional(),
});

const ShortageDecision = z.object({
  version: z.number().int(),
  action: z.enum(['REPRINT', 'SPLIT']),
  reprintQuantity: z.number().int().min(1).optional(),
  reservation: SlotInput.optional(),
  note: z.string().max(1000).optional(),
});

const SplitAgreementCreate = z.object({
  firstQuantity: z.number().int().min(1),
  remainingDueDate: DateStr,
  note: z.string().max(1000).optional(),
});

export async function productionRoutes(app: FastifyInstance): Promise<void> {
  // ---- チェックリスト（マスタ） ----
  // operationId: listChecklistItems
  app.get('/checklist-items', async (request) => {
    requireRole(request, ...READ_ROLES);
    return svc.listChecklistItems(app.prisma);
  });

  // operationId: createChecklistItem
  app.post('/checklist-items', async (request, reply) => {
    requireRole(request, 'PRODUCTION', 'ADMIN');
    return reply.status(201).send(await svc.createChecklistItem(app.prisma, ChecklistItemInput.parse(request.body ?? {})));
  });

  // operationId: updateChecklistItem
  app.patch('/checklist-items/:checklistItemId', async (request) => {
    requireRole(request, 'PRODUCTION', 'ADMIN');
    const { checklistItemId } = ChecklistIdParam.parse(request.params);
    return svc.updateChecklistItem(app.prisma, checklistItemId, ChecklistItemInput.parse(request.body ?? {}));
  });

  // ---- 入稿データ確認 ----
  // operationId: listPreflightChecks
  app.get('/orders/:orderId/preflight-checks', async (request) => {
    requireRole(request, ...READ_ROLES);
    const { orderId } = OrderIdParam.parse(request.params);
    return svc.listPreflightChecks(app.prisma, orderId);
  });

  // operationId: createPreflightCheck（F06-01）
  app.post('/orders/:orderId/preflight-checks', async (request, reply) => {
    const user = requireRole(request, 'PRODUCTION', 'ADMIN');
    const { orderId } = OrderIdParam.parse(request.params);
    const body = PreflightCreate.parse(request.body ?? {});
    return reply.status(201).send(await svc.createPreflightCheck(app.prisma, orderId, body, user));
  });

  // ---- 作業指示 ----
  // operationId: listWorkOrders
  app.get('/work-orders', async (request) => {
    requireRole(request, ...READ_ROLES);
    return svc.listWorkOrders(app.prisma, ListQuery.parse(request.query ?? {}));
  });

  // operationId: createWorkOrder（T05）
  app.post('/orders/:orderId/work-orders', async (request, reply) => {
    const user = requireRole(request, 'PRODUCTION', 'ADMIN');
    const { orderId } = OrderIdParam.parse(request.params);
    const body = WorkOrderCreate.parse(request.body ?? {});
    return reply.status(201).send(await svc.createWorkOrder(app.prisma, orderId, body, user));
  });

  // operationId: getWorkOrder
  app.get('/work-orders/:workOrderId', async (request) => {
    requireRole(request, ...READ_ROLES);
    const { workOrderId } = WorkOrderIdParam.parse(request.params);
    return svc.getWorkOrder(app.prisma, workOrderId);
  });

  // operationId: updateWorkOrder
  app.patch('/work-orders/:workOrderId', async (request) => {
    const user = requireRole(request, 'PRODUCTION', 'ADMIN');
    const { workOrderId } = WorkOrderIdParam.parse(request.params);
    return svc.updateWorkOrder(app.prisma, workOrderId, WorkOrderUpdate.parse(request.body ?? {}), user);
  });

  // operationId: getWorkOrderPdf
  app.get('/work-orders/:workOrderId/pdf', async (request, reply) => {
    const user = requireRole(request, ...READ_ROLES);
    const { workOrderId } = WorkOrderIdParam.parse(request.params);
    const { fileName, content } = await svc.workOrderPdf(app.prisma, workOrderId, user);
    return reply
      .header('content-type', 'application/pdf')
      .header('content-disposition', `inline; filename*=UTF-8''${encodeURIComponent(fileName)}`)
      .send(content);
  });

  // ---- 製造実績 ----
  // operationId: listProductionResults
  app.get('/work-orders/:workOrderId/results', async (request) => {
    requireRole(request, ...READ_ROLES);
    const { workOrderId } = WorkOrderIdParam.parse(request.params);
    return svc.listProductionResults(app.prisma, workOrderId);
  });

  // operationId: createProductionResult（F07-02）
  app.post('/work-orders/:workOrderId/results', async (request, reply) => {
    const user = requireRole(request, 'PRODUCTION', 'ADMIN');
    const { workOrderId } = WorkOrderIdParam.parse(request.params);
    const body = ResultCreate.parse(request.body ?? {});
    return reply.status(201).send(await svc.createProductionResult(app.prisma, workOrderId, body, user));
  });

  // operationId: decideShortage（F07-03・F07-04）
  app.post('/work-orders/:workOrderId/shortage-decision', async (request) => {
    const user = requireRole(request, 'PRODUCTION', 'ADMIN');
    const { workOrderId } = WorkOrderIdParam.parse(request.params);
    return svc.decideShortage(app.prisma, workOrderId, ShortageDecision.parse(request.body ?? {}), user);
  });

  // ---- 分納の合意 ----
  // operationId: createSplitAgreement（F08-03）
  app.post('/orders/:orderId/split-agreements', async (request, reply) => {
    const user = requireRole(request, 'SALES', 'ADMIN');
    const { orderId } = OrderIdParam.parse(request.params);
    const body = SplitAgreementCreate.parse(request.body ?? {});
    return reply.status(201).send(await svc.createSplitAgreement(app.prisma, orderId, body, user));
  });
}
