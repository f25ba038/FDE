/**
 * 段階2 製造：入稿データ確認・作業指示・製造実績・不足時の対応・分納の合意・受注の進捗。
 * 出典: 02_業務フロー_ToBe.md §1.2・T05、04_データベース設計.md §3.4、05_API設計.md、07_帳票設計.md §2。
 */
import type { Prisma, PrismaClient } from '@prisma/client';
import { remainingQuantity, shippedTotal, type ShipmentStatus } from '../domain/splitDelivery.js';
import { buildWorkOrderPdf } from '../documents/pdf/workOrder.js';
import { toBusinessDate } from '../lib/date.js';
import { AppError } from '../plugins/errorHandler.js';
import { addActivity, changeStatus, type Actor } from './caseService.js';
import { saveDocument } from './documentService.js';
import { notify } from './notificationService.js';
import { nextNumber } from './numberingService.js';
import { insertReservation, reservationInclude, toReservation } from './scheduleService.js';

type Db = PrismaClient | Prisma.TransactionClient;

async function userNames(db: Db, ids: (number | null | undefined)[]) {
  const list = [...new Set(ids.filter((x): x is number => typeof x === 'number'))];
  if (list.length === 0) return new Map<number, string>();
  const users = await db.user.findMany({ where: { id: { in: list } }, select: { id: true, name: true } });
  return new Map(users.map((u) => [u.id, u.name]));
}

async function findOrder(db: Db, orderId: number) {
  const order = await db.order.findUnique({ where: { id: orderId }, include: { case: true } });
  if (!order) throw new AppError('NOT_FOUND', '受注が見つかりません。');
  return order;
}

// ---------------- チェックリスト（マスタ） ----------------

export interface ChecklistItemInput {
  name: string;
  description?: string | null;
  sortOrder: number;
  isActive?: boolean;
}

function toChecklistItem(i: { id: number; name: string; description: string | null; sortOrder: number; isActive: boolean }) {
  return { id: i.id, name: i.name, description: i.description, sortOrder: i.sortOrder, isActive: i.isActive };
}

export async function listChecklistItems(db: Db) {
  const items = await db.checklistItem.findMany({ orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] });
  return { items: items.map(toChecklistItem) };
}

export async function createChecklistItem(db: Db, input: ChecklistItemInput) {
  const i = await db.checklistItem.create({
    data: { name: input.name, description: input.description ?? null, sortOrder: input.sortOrder, isActive: input.isActive ?? true },
  });
  return toChecklistItem(i);
}

export async function updateChecklistItem(db: Db, id: number, input: ChecklistItemInput) {
  const found = await db.checklistItem.findUnique({ where: { id } });
  if (!found) throw new AppError('NOT_FOUND', 'チェック項目が見つかりません。');
  const i = await db.checklistItem.update({
    where: { id },
    data: {
      name: input.name,
      description: input.description ?? null,
      sortOrder: input.sortOrder,
      ...(input.isActive === undefined ? {} : { isActive: input.isActive }),
    },
  });
  return toChecklistItem(i);
}

// ---------------- 入稿データ確認（F06-01） ----------------

const preflightInclude = {
  results: { include: { checklistItem: { select: { name: true, sortOrder: true } } } },
} satisfies Prisma.PreflightCheckInclude;
type PreflightRow = Prisma.PreflightCheckGetPayload<{ include: typeof preflightInclude }>;

function toPreflight(p: PreflightRow, names: Map<number, string>) {
  return {
    id: p.id,
    orderId: p.orderId,
    dataFileName: p.dataFileName,
    attemptNo: p.attemptNo,
    result: p.result,
    checkedBy: p.checkedBy,
    checkedByName: names.get(p.checkedBy) ?? '',
    checkedAt: p.checkedAt.toISOString(),
    note: p.note,
    results: [...p.results]
      .sort((a, b) => a.checklistItem.sortOrder - b.checklistItem.sortOrder || a.checklistItemId - b.checklistItemId)
      .map((r) => ({
        checklistItemId: r.checklistItemId,
        checklistItemName: r.checklistItem.name,
        result: r.result,
        comment: r.comment,
      })),
  };
}

export async function listPreflightChecks(db: Db, orderId: number) {
  await findOrder(db, orderId);
  const rows = await db.preflightCheck.findMany({ where: { orderId }, include: preflightInclude, orderBy: { attemptNo: 'asc' } });
  const names = await userNames(db, rows.map((r) => r.checkedBy));
  return { items: rows.map((r) => toPreflight(r, names)) };
}

export interface PreflightCreateInput {
  dataFileName: string;
  results: { checklistItemId: number; result: 'OK' | 'NG' | 'NA'; comment?: string | null }[];
  note?: string | null;
}

/** 入稿データ確認を記録する。有効な全項目の結果が必要。NG が1つでもあれば NG とし、担当営業に通知する。 */
export async function createPreflightCheck(prisma: PrismaClient, orderId: number, input: PreflightCreateInput, actor: Actor) {
  const created = await prisma.$transaction(async (tx) => {
    const order = await findOrder(tx, orderId);
    // 【仮定】入稿確認は受注確定〜製造中（刷り直し前の再入稿を含む）で行える
    if (!['ORDERED', 'IN_PRODUCTION'].includes(order.case.status)) {
      throw new AppError('INVALID_STATE', 'この状態の案件では入稿データ確認を記録できません。');
    }
    const active = await tx.checklistItem.findMany({ where: { isActive: true } });
    const activeIds = new Set(active.map((a) => a.id));
    const given = new Set<number>();
    for (const r of input.results) {
      if (!activeIds.has(r.checklistItemId)) {
        throw new AppError('VALIDATION_ERROR', undefined, [
          { field: 'results', message: `チェック項目 ${r.checklistItemId} は有効な項目ではありません。` },
        ]);
      }
      if (given.has(r.checklistItemId)) {
        throw new AppError('VALIDATION_ERROR', undefined, [
          { field: 'results', message: `チェック項目 ${r.checklistItemId} が重複しています。` },
        ]);
      }
      given.add(r.checklistItemId);
    }
    const missing = active.filter((a) => !given.has(a.id));
    if (missing.length > 0) {
      throw new AppError('VALIDATION_ERROR', undefined, [
        { field: 'results', message: `未記入の項目があります：${missing.map((m) => m.name).join('、')}` },
      ]);
    }
    const result = input.results.some((r) => r.result === 'NG') ? 'NG' : 'OK';
    if (result === 'NG' && !input.note?.trim()) {
      throw new AppError('VALIDATION_ERROR', undefined, [{ field: 'note', message: 'NG のときは備考（再入稿の依頼内容）を入力してください。' }]);
    }
    const attemptNo = (await tx.preflightCheck.count({ where: { orderId } })) + 1;
    const p = await tx.preflightCheck.create({
      data: {
        orderId,
        dataFileName: input.dataFileName,
        attemptNo,
        result,
        checkedBy: actor.id,
        checkedAt: new Date(),
        note: input.note ?? null,
        results: {
          create: input.results.map((r) => ({ checklistItemId: r.checklistItemId, result: r.result, comment: r.comment ?? null })),
        },
      },
      include: preflightInclude,
    });
    await addActivity(
      tx,
      order.caseId,
      'PREFLIGHT_CHECKED',
      `入稿データ確認（${attemptNo}回目）：${result}`,
      actor.id,
      { preflightCheckId: p.id, result },
    );
    if (result === 'NG') {
      const salesUserId = order.case.salesUserId;
      await notify(tx, {
        event: 'PREFLIGHT_NG',
        ...(salesUserId ? { userIds: [salesUserId] } : { roles: ['SALES'] }),
        caseId: order.caseId,
        title: `入稿データ確認 NG：${order.orderNo} ${order.case.title}`,
        body: input.note ?? undefined,
      });
    }
    return p;
  });
  return toPreflight(created, await userNames(prisma, [created.checkedBy]));
}

// ---------------- 作業指示（F07-01） ----------------

const workOrderInclude = {
  order: {
    include: {
      case: {
        include: {
          customer: { select: { name: true } },
          paperItem: { select: { name: true } },
          processings: { include: { item: { select: { name: true } } } },
        },
      },
      deliveryAddress: { select: { name: true } },
    },
  },
  reservations: { include: reservationInclude, orderBy: { plannedStart: 'asc' as const } },
  productionResults: true,
} satisfies Prisma.WorkOrderInclude;
type WorkOrderRow = Prisma.WorkOrderGetPayload<{ include: typeof workOrderInclude }>;

function totals(results: { goodQuantity: number; defectQuantity: number }[]) {
  return {
    good: results.reduce((s, r) => s + r.goodQuantity, 0),
    defect: results.reduce((s, r) => s + r.defectQuantity, 0),
  };
}

export function toWorkOrder(w: WorkOrderRow, names: Map<number, string>) {
  const c = w.order.case;
  const t = totals(w.productionResults);
  return {
    id: w.id,
    workOrderNo: w.workOrderNo,
    orderId: w.orderId,
    orderNo: w.order.orderNo,
    caseId: c.id,
    caseTitle: c.title,
    customerName: c.customer.name,
    kind: w.kind,
    status: w.status,
    issueDate: w.issueDate,
    instructedQuantity: w.instructedQuantity,
    productionUserId: w.productionUserId,
    productionUserName: w.productionUserId ? (names.get(w.productionUserId) ?? null) : null,
    salesUserName: c.salesUserId ? (names.get(c.salesUserId) ?? null) : null,
    paperName: c.paperItem?.name ?? null,
    finishedSize: c.finishedSize,
    printSpec: c.printSpec,
    processings: c.processings.map((p) => p.item.name),
    processingInstruction: w.processingInstruction,
    dataFileName: w.order.dataFileName,
    confirmedDueDate: w.order.confirmedDueDate,
    deliveryAddressName: w.order.deliveryAddress?.name ?? null,
    handoverDate: w.handoverDate,
    goodQuantityTotal: t.good,
    defectQuantityTotal: t.defect,
    shortageAction: w.shortageAction,
    splitInstruction: w.splitInstruction,
    note: w.note,
    reservations: w.reservations.map((r) => toReservation(r, names)),
    version: w.version,
  };
}

async function loadWorkOrder(db: Db, id: number) {
  const w = await db.workOrder.findUnique({ where: { id }, include: workOrderInclude });
  if (!w) throw new AppError('NOT_FOUND', '作業指示が見つかりません。');
  return w;
}

async function workOrderNames(db: Db, rows: WorkOrderRow[]) {
  return userNames(
    db,
    rows.flatMap((w) => [w.productionUserId, w.order.case.salesUserId, ...w.reservations.map((r) => r.assigneeUserId)]),
  );
}

export async function getWorkOrder(db: Db, id: number) {
  const w = await loadWorkOrder(db, id);
  return toWorkOrder(w, await workOrderNames(db, [w]));
}

export interface ListWorkOrdersQuery {
  status?: string;
  orderId?: number;
  productionUserId?: number;
  page: number;
  pageSize: number;
}

export async function listWorkOrders(db: Db, q: ListWorkOrdersQuery) {
  const where: Prisma.WorkOrderWhereInput = {
    ...(q.status ? { status: q.status } : {}),
    ...(q.orderId ? { orderId: q.orderId } : {}),
    ...(q.productionUserId ? { productionUserId: q.productionUserId } : {}),
  };
  const [total, rows] = await Promise.all([
    db.workOrder.count({ where }),
    db.workOrder.findMany({
      where,
      include: workOrderInclude,
      orderBy: [{ issueDate: 'desc' }, { id: 'desc' }],
      skip: (q.page - 1) * q.pageSize,
      take: q.pageSize,
    }),
  ]);
  const names = await workOrderNames(db, rows);
  return { items: rows.map((w) => toWorkOrder(w, names)), page: q.page, pageSize: q.pageSize, total };
}

export interface WorkOrderCreateInput {
  kind: 'NORMAL' | 'REPRINT' | 'REMAINDER';
  issueDate: string;
  instructedQuantity: number;
  productionUserId?: number | null;
  processingInstruction?: string | null;
  handoverDate?: string | null;
  splitInstruction?: string | null;
  note?: string | null;
  reservationIds?: number[];
}

/** 作業指示を発行する（T05）。NORMAL は最新の入稿確認が OK であること。案件が ORDERED なら IN_PRODUCTION にする。 */
export async function createWorkOrder(prisma: PrismaClient, orderId: number, input: WorkOrderCreateInput, actor: Actor) {
  const id = await prisma.$transaction(async (tx) => {
    const order = await findOrder(tx, orderId);
    const c = order.case;
    if (input.kind === 'NORMAL') {
      if (!['ORDERED', 'IN_PRODUCTION'].includes(c.status)) {
        throw new AppError('INVALID_STATE', 'この状態の案件には作業指示を発行できません。');
      }
      const latest = await tx.preflightCheck.findFirst({ where: { orderId }, orderBy: { attemptNo: 'desc' } });
      if (!latest || latest.result !== 'OK') {
        throw new AppError('BUSINESS_RULE', '入稿データ確認が OK になるまで作業指示を発行できません。');
      }
    } else if (!['IN_PRODUCTION', 'PARTIALLY_SHIPPED'].includes(c.status)) {
      throw new AppError('INVALID_STATE', '刷り直し・残数の作業指示は製造中または分納中の案件だけ発行できます。');
    }
    const workOrderNo = await nextNumber(tx, 'W');
    const w = await tx.workOrder.create({
      data: {
        workOrderNo,
        orderId,
        kind: input.kind,
        status: 'ISSUED',
        issueDate: input.issueDate,
        instructedQuantity: input.instructedQuantity,
        productionUserId: input.productionUserId ?? null,
        processingInstruction: input.processingInstruction ?? null,
        handoverDate: input.handoverDate ?? null,
        splitInstruction: input.splitInstruction ?? null,
        note: input.note ?? null,
        createdBy: actor.id,
        updatedBy: actor.id,
      },
    });
    await linkReservations(tx, c.id, w.id, input.reservationIds ?? []);
    if (c.status === 'ORDERED') {
      await changeStatus(tx, c, 'IN_PRODUCTION', actor, input.productionUserId ? { productionUserId: input.productionUserId } : {});
    }
    await addActivity(tx, c.id, 'WORK_ORDER_ISSUED', `作業指示 ${workOrderNo} を発行しました`, actor.id, { workOrderId: w.id });
    await notify(tx, {
      event: 'WORK_ORDER_ISSUED',
      roles: ['SHIPPING'],
      caseId: c.id,
      title: `作業指示 ${workOrderNo} を発行：${c.title}（${input.instructedQuantity}部）`,
      body: input.handoverDate ? `引渡予定 ${input.handoverDate}` : undefined,
    });
    return w.id;
  });
  return getWorkOrder(prisma, id);
}

/** 予約を作業指示に結ぶ。同じ案件・未解放・未完了・他の作業指示に結ばれていないものだけ。 */
async function linkReservations(tx: Prisma.TransactionClient, caseId: number, workOrderId: number, ids: number[]) {
  for (const rid of [...new Set(ids)]) {
    const r = await tx.scheduleReservation.findUnique({ where: { id: rid } });
    if (!r || r.caseId !== caseId) {
      throw new AppError('VALIDATION_ERROR', undefined, [{ field: 'reservationIds', message: `工程予約 ${rid} はこの案件の予約ではありません。` }]);
    }
    if (r.status === 'RELEASED' || r.status === 'DONE') {
      throw new AppError('INVALID_STATE', `工程予約 ${rid} は解放済みまたは完了しています。`);
    }
    if (r.workOrderId != null && r.workOrderId !== workOrderId) {
      throw new AppError('BUSINESS_RULE', `工程予約 ${rid} は別の作業指示に結ばれています。`);
    }
    await tx.scheduleReservation.update({
      where: { id: rid },
      data: { workOrderId, version: { increment: 1 } },
    });
  }
}

export interface WorkOrderUpdateInput {
  version: number;
  productionUserId?: number | null;
  processingInstruction?: string | null;
  handoverDate?: string | null;
  splitInstruction?: string | null;
  note?: string | null;
}

export async function updateWorkOrder(prisma: PrismaClient, id: number, input: WorkOrderUpdateInput, actor: Actor) {
  const w = await loadWorkOrder(prisma, id);
  if (w.status === 'CANCELLED') throw new AppError('INVALID_STATE', '取消済みの作業指示は変更できません。');
  const { version, ...rest } = input;
  const res = await prisma.workOrder.updateMany({
    where: { id, version },
    data: { ...rest, version: { increment: 1 }, updatedBy: actor.id },
  });
  if (res.count === 0) throw new AppError('CONFLICT');
  return getWorkOrder(prisma, id);
}

// ---------------- 作業指示書 PDF（07 §2） ----------------

export async function workOrderPdf(prisma: PrismaClient, id: number, actor: Actor) {
  const w = await loadWorkOrder(prisma, id);
  const dto = toWorkOrder(w, await workOrderNames(prisma, [w]));
  const hasResults = w.productionResults.length > 0;
  const content = await buildWorkOrderPdf({ ...dto, hasResults });
  const fileName = `作業指示書_${w.workOrderNo}.pdf`;
  await saveDocument(prisma, { docType: 'WORK_ORDER', fileName, content, generatedBy: actor.id });
  return { fileName, content };
}

// ---------------- 製造実績（F07-02） ----------------

export interface ProductionResultCreateInput {
  reservationId?: number | null;
  goodQuantity: number;
  defectQuantity: number;
  finishReservation?: boolean;
  note?: string | null;
}

type ResultRow = { id: number; workOrderId: number; reservationId: number | null; recordedAt: Date; recordedBy: number; goodQuantity: number; defectQuantity: number; note: string | null };

function toResult(r: ResultRow, names: Map<number, string>) {
  return {
    id: r.id,
    workOrderId: r.workOrderId,
    reservationId: r.reservationId,
    recordedAt: r.recordedAt.toISOString(),
    recordedBy: r.recordedBy,
    recordedByName: names.get(r.recordedBy) ?? '',
    goodQuantity: r.goodQuantity,
    defectQuantity: r.defectQuantity,
    note: r.note,
  };
}

export async function listProductionResults(db: Db, workOrderId: number) {
  await loadWorkOrder(db, workOrderId);
  const rows = await db.productionResult.findMany({ where: { workOrderId }, orderBy: [{ recordedAt: 'asc' }, { id: 'asc' }] });
  const names = await userNames(db, rows.map((r) => r.recordedBy));
  return { items: rows.map((r) => toResult(r, names)) };
}

/** 良品数・不良数を記録する。作業指示を IN_PROGRESS（良品累計が指示部数に達したら COMPLETED）にし、予約も進める。 */
export async function createProductionResult(prisma: PrismaClient, workOrderId: number, input: ProductionResultCreateInput, actor: Actor) {
  const { row, orderId, shortage } = await prisma.$transaction(async (tx) => {
    const w = await loadWorkOrder(tx, workOrderId);
    if (w.status === 'CANCELLED' || w.status === 'COMPLETED') {
      throw new AppError('INVALID_STATE', 'この作業指示には実績を入力できません。');
    }
    const now = new Date();
    if (input.reservationId != null) {
      const r = await tx.scheduleReservation.findUnique({ where: { id: input.reservationId } });
      if (!r || r.workOrderId !== workOrderId) {
        throw new AppError('VALIDATION_ERROR', undefined, [{ field: 'reservationId', message: 'この作業指示の工程予約ではありません。' }]);
      }
      if (r.status === 'RELEASED' || r.status === 'TENTATIVE') {
        throw new AppError('INVALID_STATE', 'この工程予約には実績を入力できません。');
      }
      const data: Prisma.ScheduleReservationUpdateInput = {};
      if (r.status === 'CONFIRMED') Object.assign(data, { status: 'IN_PROGRESS', actualStart: r.actualStart ?? now });
      if (input.finishReservation && r.status !== 'DONE') Object.assign(data, { status: 'DONE', actualStart: r.actualStart ?? now, actualEnd: now });
      if (Object.keys(data).length > 0) {
        await tx.scheduleReservation.update({ where: { id: r.id }, data: { ...data, version: { increment: 1 } } });
      }
    }
    const created = await tx.productionResult.create({
      data: {
        workOrderId,
        reservationId: input.reservationId ?? null,
        recordedAt: now,
        recordedBy: actor.id,
        goodQuantity: input.goodQuantity,
        defectQuantity: input.defectQuantity,
        note: input.note ?? null,
      },
    });
    const good = totals(w.productionResults).good + input.goodQuantity;
    const shortageQty = w.instructedQuantity - good;
    const status = shortageQty <= 0 ? 'COMPLETED' : 'IN_PROGRESS';
    await tx.workOrder.update({ where: { id: workOrderId }, data: { status, version: { increment: 1 }, updatedBy: actor.id } });
    await addActivity(
      tx,
      w.order.caseId,
      'PRODUCTION_RESULT',
      `${w.workOrderNo} の実績：良品 ${input.goodQuantity}・不良 ${input.defectQuantity}`,
      actor.id,
      { workOrderId, productionResultId: created.id },
    );
    if (status === 'COMPLETED') {
      await notify(tx, {
        event: 'READY_TO_SHIP',
        roles: ['SHIPPING'],
        caseId: w.order.caseId,
        title: `出荷できます：${w.order.orderNo} ${w.order.case.title}`,
      });
    }
    return { row: created, orderId: w.orderId, shortage: shortageQty };
  });
  return {
    result: toResult(row, await userNames(prisma, [row.recordedBy])),
    progress: await getOrderProgress(prisma, orderId),
    shortage,
  };
}

// ---------------- 不足時の対応（F07-03・F07-04） ----------------

export interface ShortageDecisionInput {
  version: number;
  action: 'REPRINT' | 'SPLIT';
  reprintQuantity?: number;
  reservation?: { equipmentId: number; processType: string; plannedStart: Date; plannedEnd: Date; assigneeUserId?: number | null; note?: string | null };
  note?: string | null;
}

export async function decideShortage(prisma: PrismaClient, workOrderId: number, input: ShortageDecisionInput, actor: Actor) {
  await prisma.$transaction(async (tx) => {
    const w = await loadWorkOrder(tx, workOrderId);
    if (w.status === 'CANCELLED') throw new AppError('INVALID_STATE', '取消済みの作業指示です。');
    if (w.shortageAction) throw new AppError('INVALID_STATE', '不足時の対応は決定済みです。');
    const shortage = w.instructedQuantity - totals(w.productionResults).good;
    if (w.productionResults.length === 0 || shortage <= 0) {
      throw new AppError('BUSINESS_RULE', '不足が発生していません。');
    }
    const c = w.order.case;
    const res = await tx.workOrder.updateMany({
      where: { id: workOrderId, version: input.version },
      data: {
        shortageAction: input.action,
        status: 'COMPLETED',
        version: { increment: 1 },
        updatedBy: actor.id,
        ...(input.note ? { note: w.note ? `${w.note}\n${input.note}` : input.note } : {}),
      },
    });
    if (res.count === 0) throw new AppError('CONFLICT');

    if (input.action === 'REPRINT') {
      if (!input.reprintQuantity) {
        throw new AppError('VALIDATION_ERROR', undefined, [{ field: 'reprintQuantity', message: '刷り直しの部数を入力してください。' }]);
      }
      const workOrderNo = await nextNumber(tx, 'W');
      const reprint = await tx.workOrder.create({
        data: {
          workOrderNo,
          orderId: w.orderId,
          kind: 'REPRINT',
          status: 'ISSUED',
          issueDate: toBusinessDate(),
          instructedQuantity: input.reprintQuantity,
          productionUserId: w.productionUserId,
          processingInstruction: w.processingInstruction,
          handoverDate: w.handoverDate,
          note: input.note ?? null,
          createdBy: actor.id,
          updatedBy: actor.id,
        },
      });
      if (input.reservation) {
        await insertReservation(tx, c, { ...input.reservation, purpose: 'REPRINT', workOrderId: reprint.id });
      }
      await addActivity(tx, c.id, 'SHORTAGE_DECIDED', `不足 ${shortage} 部：刷り直し（${workOrderNo}、${input.reprintQuantity}部）`, actor.id, {
        workOrderId,
        reprintWorkOrderId: reprint.id,
      });
    } else {
      await addActivity(tx, c.id, 'SHORTAGE_DECIDED', `不足 ${shortage} 部：分納で調整（営業に依頼）`, actor.id, { workOrderId });
      await notify(tx, {
        event: 'SHORTAGE_SPLIT_REQUESTED',
        ...(c.salesUserId ? { userIds: [c.salesUserId] } : { roles: ['SALES'] }),
        caseId: c.id,
        title: `分納の調整を依頼：${w.order.orderNo} ${c.title}（不足 ${shortage} 部）`,
        body: input.note ?? undefined,
      });
    }
  });
  return getWorkOrder(prisma, workOrderId);
}

// ---------------- 分納の合意（F08-03） ----------------

export interface SplitAgreementInput {
  firstQuantity: number;
  remainingDueDate: string;
  note?: string | null;
}

export async function createSplitAgreement(prisma: PrismaClient, orderId: number, input: SplitAgreementInput, actor: Actor) {
  const a = await prisma.$transaction(async (tx) => {
    const order = await findOrder(tx, orderId);
    if (!['ORDERED', 'IN_PRODUCTION', 'PARTIALLY_SHIPPED'].includes(order.case.status)) {
      throw new AppError('INVALID_STATE', 'この状態の案件では分納を合意できません。');
    }
    const shipments = await tx.shipment.findMany({ where: { orderId } });
    const remaining = remainingQuantity(
      order.quantity,
      shipments.map((s) => ({ quantity: s.quantity, status: s.status as ShipmentStatus })),
    );
    if (input.firstQuantity >= remaining) {
      throw new AppError('BUSINESS_RULE', `先に届ける部数は残数 ${remaining} 未満にしてください。`);
    }
    const created = await tx.splitAgreement.create({
      data: {
        orderId,
        agreedAt: new Date(),
        firstQuantity: input.firstQuantity,
        remainingDueDate: input.remainingDueDate,
        note: input.note ?? null,
        agreedBy: actor.id,
      },
    });
    await addActivity(
      tx,
      order.caseId,
      'SPLIT_AGREED',
      `分納を合意：先に ${input.firstQuantity} 部、残りは ${input.remainingDueDate}`,
      actor.id,
      { splitAgreementId: created.id },
    );
    return created;
  });
  const names = await userNames(prisma, [a.agreedBy]);
  return {
    id: a.id,
    orderId: a.orderId,
    firstQuantity: a.firstQuantity,
    remainingDueDate: a.remainingDueDate,
    note: a.note,
    agreedAt: a.agreedAt.toISOString(),
    agreedByName: a.agreedBy ? (names.get(a.agreedBy) ?? '') : '',
  };
}

// ---------------- 受注の進捗 ----------------

/** 良品累計・出荷累計・残数・出荷可能数。出荷数は shipments を読むだけ（出荷担当の領域）。 */
export async function getOrderProgress(db: Db, orderId: number) {
  const order = await db.order.findUnique({ where: { id: orderId } });
  if (!order) throw new AppError('NOT_FOUND', '受注が見つかりません。');
  const [agg, shipments, agreement] = await Promise.all([
    db.productionResult.aggregate({
      where: { workOrder: { orderId, status: { not: 'CANCELLED' } } },
      _sum: { goodQuantity: true, defectQuantity: true },
    }),
    db.shipment.findMany({ where: { orderId }, orderBy: [{ confirmedAt: 'desc' }, { id: 'desc' }] }),
    db.splitAgreement.findFirst({ where: { orderId }, orderBy: [{ agreedAt: 'desc' }, { id: 'desc' }] }),
  ]);
  const like = shipments.map((s) => ({ quantity: s.quantity, status: s.status as ShipmentStatus }));
  const good = agg._sum.goodQuantity ?? 0;
  const shipped = shippedTotal(like);
  const remaining = remainingQuantity(order.quantity, like);
  const shippable = Math.max(0, Math.min(good - shipped, remaining));
  // 【仮定】次回予定日＝最後に確定した出荷の次回予定日 → なければ最新の分納合意の残り予定日。残数0なら null。
  const lastShipped = shipments.find((s) => s.status === 'SHIPPED');
  const nextScheduledDate = remaining <= 0 ? null : (lastShipped?.nextScheduledDate ?? agreement?.remainingDueDate ?? null);
  return {
    orderId,
    orderedQuantity: order.quantity,
    goodQuantityTotal: good,
    defectQuantityTotal: agg._sum.defectQuantity ?? 0,
    shippedQuantityTotal: shipped,
    remainingQuantity: remaining,
    shippableQuantity: shippable,
    nextScheduledDate,
  };
}

// ---------------- 残数の再製造（F08-04） ----------------

/**
 * 分納で残数があるとき、残数分の作業指示（kind=REMAINDER）を自動で作る（02 §1.2 の H3「残数あり」→ P11）。
 * 出荷確定（shipmentService.confirmShipment）と同じトランザクションで呼ぶ。
 *
 * 作る部数 = 受注部数 − 良品累計（取消以外の作業指示） − 製造待ちの部数（ISSUED/IN_PROGRESS の指示部数 − その良品）
 * - 0 以下なら作らない（良品は足りていて出荷待ちだけ、または製造中の指示で足りる）。
 * - 【仮定】作業指示が1件もない受注は対象外（作業指示を経ない出荷）。
 * - 【仮定】引渡予定日は「最後に確定した出荷の次回予定日」→「最新の分納合意の残り予定日」の順で引き継ぐ。
 * - 担当者・加工指示は直近の作業指示から写す。工程予約は制作が工程表で追加する（F05-08）。
 * 作ったら作業指示の id、作らなければ null を返す。
 */
export async function createRemainderWorkOrderIfNeeded(
  tx: Prisma.TransactionClient,
  orderId: number,
  actor: Actor,
): Promise<number | null> {
  const order = await findOrder(tx, orderId);
  const c = order.case;
  if (!['IN_PRODUCTION', 'PARTIALLY_SHIPPED'].includes(c.status)) return null;
  const workOrders = await tx.workOrder.findMany({
    where: { orderId, status: { not: 'CANCELLED' } },
    include: { productionResults: true },
    orderBy: [{ issueDate: 'desc' }, { id: 'desc' }],
  });
  if (workOrders.length === 0) return null;

  const shipments = await tx.shipment.findMany({ where: { orderId }, orderBy: [{ confirmedAt: 'desc' }, { id: 'desc' }] });
  const remaining = remainingQuantity(
    order.quantity,
    shipments.map((s) => ({ quantity: s.quantity, status: s.status as ShipmentStatus })),
  );
  if (remaining <= 0) return null;

  let good = 0;
  let pending = 0;
  for (const w of workOrders) {
    const g = totals(w.productionResults).good;
    good += g;
    if (w.status === 'ISSUED' || w.status === 'IN_PROGRESS') pending += Math.max(0, w.instructedQuantity - g);
  }
  const quantity = order.quantity - good - pending;
  if (quantity <= 0) return null;

  const agreement = await tx.splitAgreement.findFirst({ where: { orderId }, orderBy: [{ agreedAt: 'desc' }, { id: 'desc' }] });
  const lastShipped = shipments.find((s) => s.status === 'SHIPPED');
  const handoverDate = lastShipped?.nextScheduledDate ?? agreement?.remainingDueDate ?? null;
  const base = workOrders[0]!;

  const workOrderNo = await nextNumber(tx, 'W');
  const w = await tx.workOrder.create({
    data: {
      workOrderNo,
      orderId,
      kind: 'REMAINDER',
      status: 'ISSUED',
      issueDate: toBusinessDate(),
      instructedQuantity: quantity,
      productionUserId: base.productionUserId,
      processingInstruction: base.processingInstruction,
      handoverDate,
      splitInstruction: `分納の残数分（残数 ${remaining} 部のうち未製造 ${quantity} 部）`,
      createdBy: actor.id,
      updatedBy: actor.id,
    },
  });
  await addActivity(tx, c.id, 'WORK_ORDER_ISSUED', `残数分の作業指示 ${workOrderNo}（${quantity}部）を作成しました`, actor.id, {
    workOrderId: w.id,
    kind: 'REMAINDER',
  });
  await notify(tx, {
    event: 'WORK_ORDER_ISSUED',
    ...(base.productionUserId ? { userIds: [base.productionUserId] } : { roles: ['PRODUCTION'] }),
    caseId: c.id,
    title: `残数分の作業指示 ${workOrderNo} を作成：${c.title}（${quantity}部）`,
    body: handoverDate ? `引渡予定 ${handoverDate}。工程表で予約を追加してください。` : '工程表で予約を追加してください。',
  });
  return w.id;
}

/** 案件の取消（T06）で、受注の作業指示（完了・取消以外）を取り消す。取り消した件数を返す。 */
export async function cancelOpenWorkOrders(tx: Prisma.TransactionClient, orderId: number, actor: Actor): Promise<number> {
  const res = await tx.workOrder.updateMany({
    where: { orderId, status: { in: ['ISSUED', 'IN_PROGRESS'] } },
    data: { status: 'CANCELLED', version: { increment: 1 }, updatedBy: actor.id },
  });
  return res.count;
}
