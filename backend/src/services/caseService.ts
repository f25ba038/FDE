import type { Prisma, PrismaClient } from '@prisma/client';
import {
  assertQuoteTransition,
  assertTransition,
  canQuoteTransition,
  canTransition,
  nextStatuses,
  TERMINAL_STATUSES,
  type CaseStatus,
  type QuoteStatus,
  type Role,
} from '../domain/caseStatus.js';
import { releaseReservation, type ReservationStatus } from '../domain/schedule.js';
import { toBusinessDate } from '../lib/date.js';
import { AppError } from '../plugins/errorHandler.js';
import { nextNumber } from './numberingService.js';
import { notify } from './notificationService.js';
import { cancelOpenWorkOrders } from './productionService.js';
import { createQuote, type QuoteLineInput } from './quoteService.js';
import { insertReservation, reservationInclude, toReservation, type SlotInput } from './scheduleService.js';

type Db = PrismaClient | Prisma.TransactionClient;
export interface Actor {
  id: number;
  role: string;
}

export const caseInclude = {
  customer: { select: { name: true, customerCode: true } },
  productType: { select: { name: true } },
  paperItem: { select: { name: true } },
  deliveryAddress: { select: { name: true } },
  processings: { include: { item: { select: { name: true } } } },
  quotes: { orderBy: [{ revision: 'desc' as const }, { id: 'desc' as const }], take: 1 },
  order: true,
  reservations: { include: reservationInclude, orderBy: { plannedStart: 'asc' as const } },
  dueDateInquiries: { where: { status: 'OPEN' }, include: { case: { include: { customer: true } } } },
} satisfies Prisma.CaseInclude;

type CaseRow = Prisma.CaseGetPayload<{ include: typeof caseInclude }>;

const STATUS_LABEL: Record<CaseStatus, string> = {
  RECEIVED: '受付中',
  QUOTING: '見積中',
  ORDERED: '受注済',
  IN_PRODUCTION: '製作中',
  PARTIALLY_SHIPPED: '分納中',
  SHIPPED: '出荷済',
  INVOICED: '請求済',
  COMPLETED: '完了',
  LOST: '失注',
  CANCELLED: '取消',
};

/** 案件の履歴を1件残す（呼び出し元と同じトランザクションで） */
export async function addActivity(
  db: Db,
  caseId: number,
  type: string,
  message: string,
  actorUserId: number | null,
  payload?: unknown,
) {
  return db.caseActivity.create({
    data: {
      caseId,
      type,
      message,
      actorUserId,
      payload: payload === undefined ? null : JSON.stringify(payload),
    },
  });
}

/** 状態を変える。必ず assertTransition を通し、STATUS_CHANGED を記録する。 */
export async function changeStatus(
  db: Db,
  c: { id: number; status: string; version: number },
  to: CaseStatus,
  actor: Actor,
  extra: Prisma.CaseUncheckedUpdateInput = {},
) {
  const tid = assertTransition(c.status as CaseStatus, to, actor.role as Role);
  const res = await db.case.updateMany({
    where: { id: c.id, version: c.version },
    data: { ...extra, status: to, version: { increment: 1 }, updatedBy: actor.id },
  });
  if (res.count === 0) throw new AppError('CONFLICT');
  await addActivity(db, c.id, 'STATUS_CHANGED', `状態を「${STATUS_LABEL[to]}」にしました（${tid}）`, actor.id, {
    from: c.status,
    to,
    transition: tid,
  });
}

async function userNames(db: Db, ids: (number | null | undefined)[]) {
  const list = [...new Set(ids.filter((x): x is number => typeof x === 'number'))];
  if (list.length === 0) return new Map<number, string>();
  const users = await db.user.findMany({ where: { id: { in: list } }, select: { id: true, name: true } });
  return new Map(users.map((u) => [u.id, u.name]));
}

/**
 * 今のユーザーがこの案件でできる操作（openapi の CaseAction）。
 * 状態を変える操作は状態遷移表（canTransition / nextStatuses）で、変えない操作は担当ロールと状態で判定する。
 * 【仮定】ADMIN はすべての操作を代行できる（canTransition と同じ）。
 */
export function allowedActions(status: CaseStatus, role: string): string[] {
  const r = role as Role;
  const isAdmin = r === 'ADMIN';
  const sales = r === 'SALES' || isAdmin;
  const production = r === 'PRODUCTION' || isAdmin;
  const shipping = r === 'SHIPPING' || isAdmin;
  const next = nextStatuses(status);
  const can = (to: CaseStatus) => next.includes(to) && canTransition(status, to, r);
  const a: string[] = [];
  // 編集：終了状態以外（受注後は担当者・備考だけ。updateCase で制限）
  if (sales && !TERMINAL_STATUSES.includes(status)) a.push('EDIT');
  if (sales && (status === 'RECEIVED' || status === 'QUOTING')) a.push('REQUEST_DUE_DATE');
  if (status === 'RECEIVED' && can('QUOTING')) a.push('CREATE_QUOTE');
  if (status === 'QUOTING' && canTransition('RECEIVED', 'QUOTING', r)) a.push('CREATE_QUOTE_REVISION');
  if (can('ORDERED')) a.push('REGISTER_ORDER');
  if (can('LOST')) a.push('LOSE');
  if (can('CANCELLED')) a.push('CANCEL');
  // 入稿データ確認・作業指示（T05 の担当＝制作。刷り直し・残数は製造中・分納中も）
  if (production && (status === 'ORDERED' || status === 'IN_PRODUCTION')) a.push('PREFLIGHT');
  if (canTransition('ORDERED', 'IN_PRODUCTION', r) && ['ORDERED', 'IN_PRODUCTION', 'PARTIALLY_SHIPPED'].includes(status)) {
    a.push('ISSUE_WORK_ORDER');
  }
  // 出荷登録（T07/T08 ができる状態）
  if (shipping && (can('SHIPPED') || can('PARTIALLY_SHIPPED'))) a.push('REGISTER_SHIPMENT');
  // 納品明細（出荷が1回以上確定した状態。SALES・SHIPPING）
  if ((sales || shipping) && ['PARTIALLY_SHIPPED', 'SHIPPED', 'INVOICED', 'COMPLETED'].includes(status)) {
    a.push('CREATE_DELIVERY_NOTE');
  }
  if (sales) a.push('COPY');
  return a;
}

export function toInquiry(
  i: Prisma.DueDateInquiryGetPayload<{ include: { case: { include: { customer: true } } } }>,
  names: Map<number, string>,
) {
  return {
    id: i.id,
    caseId: i.caseId,
    caseNo: i.case.caseNo,
    caseTitle: i.case.title,
    customerName: i.case.customer.name,
    quantity: i.case.quantity,
    requestedBy: i.requestedBy,
    requestedByName: names.get(i.requestedBy) ?? '',
    requestedDueDate: i.requestedDueDate,
    message: i.message,
    status: i.status,
    answer: i.answer,
    answeredDueDate: i.answeredDueDate,
    answerMessage: i.answerMessage,
    answeredBy: i.answeredBy,
    answeredByName: i.answeredBy ? (names.get(i.answeredBy) ?? null) : null,
    answeredAt: i.answeredAt?.toISOString() ?? null,
    createdAt: i.createdAt.toISOString(),
  };
}

export async function getCaseDto(db: Db, id: number, role: string) {
  const c = await db.case.findUnique({ where: { id }, include: caseInclude });
  if (!c) throw new AppError('NOT_FOUND', '案件が見つかりません。');
  return toCaseDto(db, c, role);
}

async function toCaseDto(db: Db, c: CaseRow, role: string) {
  const inq = c.dueDateInquiries[0];
  const names = await userNames(db, [
    c.salesUserId,
    c.productionUserId,
    inq?.requestedBy,
    inq?.answeredBy,
    ...c.reservations.map((r) => r.assigneeUserId),
  ]);
  const q = c.quotes[0];
  return {
    id: c.id,
    caseNo: c.caseNo,
    status: c.status,
    customerId: c.customerId,
    customerCode: c.customer.customerCode,
    customerName: c.customer.name,
    receivedDate: c.receivedDate,
    source: c.source,
    isReorder: c.isReorder,
    copiedFromCaseId: c.copiedFromCaseId,
    title: c.title,
    productTypeId: c.productTypeId,
    productTypeName: c.productType.name,
    quantity: c.quantity,
    paperItemId: c.paperItemId,
    paperName: c.paperItem?.name ?? null,
    finishedSize: c.finishedSize,
    printSpec: c.printSpec,
    pageCount: c.pageCount,
    processings: c.processings.map((p) => ({ itemId: p.itemId, name: p.item.name })),
    specNote: c.specNote,
    requestedDueDate: c.requestedDueDate,
    answeredDueDate: c.answeredDueDate,
    confirmedDueDate: c.confirmedDueDate,
    deliveryAddressId: c.deliveryAddressId,
    deliveryAddressName: c.deliveryAddress?.name ?? null,
    salesUserId: c.salesUserId,
    salesUserName: c.salesUserId ? (names.get(c.salesUserId) ?? null) : null,
    productionUserId: c.productionUserId,
    productionUserName: c.productionUserId ? (names.get(c.productionUserId) ?? null) : null,
    customerReference: c.customerReference,
    lostReason: c.lostReason,
    note: c.note,
    latestQuoteNo: q?.quoteNo ?? null,
    latestQuoteTotal: q?.totalAmount ?? null,
    orderNo: c.order?.orderNo ?? null,
    currentQuote: q
      ? {
          id: q.id,
          quoteNo: q.quoteNo,
          revision: q.revision,
          status: q.status,
          totalAmount: q.totalAmount,
          validUntil: q.validUntil,
        }
      : null,
    order: c.order
      ? {
          id: c.order.id,
          orderNo: c.order.orderNo,
          quantity: c.order.quantity,
          confirmedDueDate: c.order.confirmedDueDate,
        }
      : null,
    openInquiry: inq ? toInquiry(inq, names) : null,
    reservations: c.reservations.map((r) => toReservation(r, names)),
    allowedActions: allowedActions(c.status as CaseStatus, role),
    version: c.version,
    createdAt: c.createdAt.toISOString(),
    updatedAt: c.updatedAt.toISOString(),
  };
}

// ---------------- 一覧 ----------------
export interface ListCasesQuery {
  status?: string[];
  customerId?: number;
  salesUserId?: number;
  q?: string;
  dueFrom?: string;
  dueTo?: string;
  sort: string;
  page: number;
  pageSize: number;
}

export async function listCases(db: Db, query: ListCasesQuery) {
  const and: Prisma.CaseWhereInput[] = [];
  if (query.status?.length) and.push({ status: { in: query.status } });
  if (query.customerId) and.push({ customerId: query.customerId });
  if (query.salesUserId) and.push({ salesUserId: query.salesUserId });
  if (query.q) {
    const q = query.q;
    and.push({
      OR: [
        { title: { contains: q } },
        { caseNo: { contains: q } },
        { customer: { name: { contains: q } } },
        { quotes: { some: { quoteNo: { contains: q } } } },
        { order: { orderNo: { contains: q } } },
      ],
    });
  }
  // 納期（確定 > 回答 > 希望）の範囲。【仮定】DB 側で簡易に、確定/回答/希望のいずれかで判定せず、優先順位を OR で表現する
  const dueCond = (range: Prisma.StringFilter): Prisma.CaseWhereInput => ({
    OR: [
      { confirmedDueDate: range },
      { confirmedDueDate: null, answeredDueDate: range },
      { confirmedDueDate: null, answeredDueDate: null, requestedDueDate: range },
    ],
  });
  if (query.dueFrom) and.push(dueCond({ gte: query.dueFrom }));
  if (query.dueTo) and.push(dueCond({ lte: query.dueTo }));
  const where: Prisma.CaseWhereInput = and.length ? { AND: and } : {};

  const desc = query.sort.startsWith('-');
  const key = query.sort.replace(/^-/, '');
  const dir = desc ? ('desc' as const) : ('asc' as const);
  // 【仮定】dueDate の並べ替えは希望納期で近似する
  const orderBy: Prisma.CaseOrderByWithRelationInput[] =
    key === 'caseNo'
      ? [{ caseNo: dir }]
      : key === 'dueDate'
        ? [{ requestedDueDate: dir }, { id: dir }]
        : [{ receivedDate: dir }, { id: dir }];

  const [total, rows] = await Promise.all([
    db.case.count({ where }),
    db.case.findMany({
      where,
      orderBy,
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
      include: {
        customer: { select: { name: true } },
        quotes: { orderBy: [{ revision: 'desc' }, { id: 'desc' }], take: 1 },
        order: { select: { orderNo: true } },
      },
    }),
  ]);
  const names = await userNames(db, rows.map((r) => r.salesUserId));
  return {
    items: rows.map((c) => ({
      id: c.id,
      caseNo: c.caseNo,
      title: c.title,
      customerId: c.customerId,
      customerName: c.customer.name,
      status: c.status,
      quantity: c.quantity,
      requestedDueDate: c.requestedDueDate,
      answeredDueDate: c.answeredDueDate,
      confirmedDueDate: c.confirmedDueDate,
      salesUserName: c.salesUserId ? (names.get(c.salesUserId) ?? null) : null,
      receivedDate: c.receivedDate,
      latestQuoteNo: c.quotes[0]?.quoteNo ?? null,
      latestQuoteTotal: c.quotes[0]?.totalAmount ?? null,
      orderNo: c.order?.orderNo ?? null,
    })),
    page: query.page,
    pageSize: query.pageSize,
    total,
  };
}

// ---------------- 作成・更新 ----------------
export interface CaseInput {
  customerId: number;
  receivedDate: string;
  source: string;
  title: string;
  productTypeId: number;
  quantity: number;
  paperItemId?: number | null;
  finishedSize?: string | null;
  printSpec?: string | null;
  pageCount?: number | null;
  processingItemIds?: number[];
  specNote?: string | null;
  requestedDueDate: string;
  deliveryAddressId?: number | null;
  salesUserId?: number | null;
  customerReference?: string | null;
  note?: string | null;
}

async function assertRefs(db: Db, input: Partial<CaseInput>) {
  const bad = (field: string, message: string) => {
    throw new AppError('VALIDATION_ERROR', undefined, [{ field, message }]);
  };
  if (input.customerId !== undefined) {
    const c = await db.customer.findUnique({ where: { id: input.customerId } });
    if (!c || !c.isActive) bad('customerId', '顧客が見つかりません。');
  }
  if (input.productTypeId !== undefined) {
    const p = await db.productType.findUnique({ where: { id: input.productTypeId } });
    if (!p) bad('productTypeId', '商品種別が見つかりません。');
  }
  if (input.paperItemId) {
    const p = await db.item.findUnique({ where: { id: input.paperItemId } });
    if (!p) bad('paperItemId', '用紙が見つかりません。');
  }
  if (input.processingItemIds?.length) {
    const n = await db.item.count({ where: { id: { in: input.processingItemIds } } });
    if (n !== new Set(input.processingItemIds).size) bad('processingItemIds', '加工が見つかりません。');
  }
  if (input.deliveryAddressId) {
    const d = await db.deliveryAddress.findUnique({ where: { id: input.deliveryAddressId } });
    if (!d) bad('deliveryAddressId', '納品先が見つかりません。');
  }
}

export async function createCase(
  prisma: PrismaClient,
  input: CaseInput,
  actor: Actor,
  copiedFromCaseId?: number,
) {
  await assertRefs(prisma, input);
  const id = await prisma.$transaction(async (tx) => {
    const tid = assertTransition(null, 'RECEIVED', actor.role as Role);
    const caseNo = await nextNumber(tx, 'R');
    const { processingItemIds, ...rest } = input;
    const c = await tx.case.create({
      data: {
        ...rest,
        caseNo,
        status: 'RECEIVED',
        isReorder: copiedFromCaseId !== undefined,
        copiedFromCaseId: copiedFromCaseId ?? null,
        salesUserId: input.salesUserId ?? (actor.role === 'SALES' ? actor.id : null),
        createdBy: actor.id,
        updatedBy: actor.id,
        processings: processingItemIds?.length
          ? { create: [...new Set(processingItemIds)].map((itemId) => ({ itemId })) }
          : undefined,
      },
    });
    await addActivity(tx, c.id, 'STATUS_CHANGED', `状態を「${STATUS_LABEL.RECEIVED}」にしました（${tid}）`, actor.id, {
      from: null,
      to: 'RECEIVED',
      transition: tid,
      copiedFromCaseId,
    });
    return c.id;
  });
  return getCaseDto(prisma, id, actor.role);
}

export type CaseUpdateInput = Partial<Omit<CaseInput, 'customerId' | 'receivedDate' | 'source'>> & {
  version: number;
  answeredDueDate?: string | null;
  productionUserId?: number | null;
};

const AFTER_ORDER_EDITABLE = new Set(['version', 'salesUserId', 'productionUserId', 'note']);
const EDITABLE_STATUSES = new Set(['RECEIVED', 'QUOTING']);

export async function updateCase(prisma: PrismaClient, id: number, input: CaseUpdateInput, actor: Actor) {
  const c = await prisma.case.findUnique({ where: { id } });
  if (!c) throw new AppError('NOT_FOUND', '案件が見つかりません。');
  if (c.version !== input.version) throw new AppError('CONFLICT');
  if (!EDITABLE_STATUSES.has(c.status)) {
    if (c.status === 'LOST' || c.status === 'CANCELLED' || c.status === 'COMPLETED') {
      throw new AppError('INVALID_STATE', 'この状態の案件は変更できません。');
    }
    const ng = Object.keys(input).filter((k) => !AFTER_ORDER_EDITABLE.has(k));
    if (ng.length > 0) {
      throw new AppError(
        'INVALID_STATE',
        '受注後は担当・備考のみ変更できます。',
        ng.map((field) => ({ field, message: '受注後は変更できません。' })),
      );
    }
  }
  await assertRefs(prisma, input);
  await prisma.$transaction(async (tx) => {
    const { version, processingItemIds, ...rest } = input;
    const res = await tx.case.updateMany({
      where: { id, version },
      data: { ...rest, version: { increment: 1 }, updatedBy: actor.id },
    });
    if (res.count === 0) throw new AppError('CONFLICT');
    if (processingItemIds) {
      await tx.caseProcessing.deleteMany({ where: { caseId: id } });
      for (const itemId of new Set(processingItemIds)) {
        await tx.caseProcessing.create({ data: { caseId: id, itemId } });
      }
    }
    const fields = Object.keys(rest).concat(processingItemIds ? ['processingItemIds'] : []);
    await addActivity(tx, id, 'SYSTEM', `案件を更新しました（${fields.join(', ') || '変更なし'}）`, actor.id, {
      fields,
    });
  });
  return getCaseDto(prisma, id, actor.role);
}

/** 失注（T03）・取消（T06）。予約（TENTATIVE/CONFIRMED）を解放し、OPEN の納期確認を取り下げる。 */
export async function closeCase(
  prisma: PrismaClient,
  id: number,
  to: 'LOST' | 'CANCELLED',
  input: { version: number; reason: string },
  actor: Actor,
) {
  const c = await prisma.case.findUnique({ where: { id }, include: { reservations: true, order: true, quotes: true } });
  if (!c) throw new AppError('NOT_FOUND', '案件が見つかりません。');
  if (c.version !== input.version) throw new AppError('CONFLICT');
  await prisma.$transaction(async (tx) => {
    if (to === 'CANCELLED' && c.order) {
      // T06 の条件：確定済みの出荷がないこと（02 §3.3）
      const shipped = await tx.shipment.count({ where: { orderId: c.order.id, status: 'SHIPPED' } });
      if (shipped > 0) {
        throw new AppError('BUSINESS_RULE', '確定済みの出荷があるため取り消せません。先に出荷を取り消してください。');
      }
    }
    await changeStatus(tx, c, to, actor, to === 'LOST' ? { lostReason: input.reason } : {});
    if (to === 'CANCELLED' && c.order) {
      // 作業指示（未完了）を取り消し、出荷予定（PLANNED）も取り消す
      const n = await cancelOpenWorkOrders(tx, c.order.id, actor);
      if (n > 0) await addActivity(tx, id, 'SYSTEM', `案件の取消にともない作業指示 ${n} 件を取り消しました`, actor.id);
      await tx.shipment.updateMany({
        where: { orderId: c.order.id, status: 'PLANNED' },
        data: { status: 'CANCELLED', cancelledReason: `案件の取消：${input.reason}`, version: { increment: 1 }, updatedBy: actor.id },
      });
    }
    for (const r of c.reservations) {
      const next = releaseReservation({ ...r, status: r.status as ReservationStatus });
      // 【仮定】取消のときは作業中（IN_PROGRESS）の予約も解放する（製造を止めるため）
      if (to === 'CANCELLED' && r.status === 'IN_PROGRESS') next.status = 'RELEASED';
      if (next.status !== r.status) {
        await tx.scheduleReservation.update({
          where: { id: r.id },
          data: { status: next.status, releasedReason: to === 'LOST' ? 'LOST' : 'CANCELLED', version: { increment: 1 } },
        });
      }
    }
    await tx.dueDateInquiry.updateMany({ where: { caseId: id, status: 'OPEN' }, data: { status: 'CANCELLED' } });
    if (to === 'LOST') {
      // 有効な見積（SENT / ACCEPTED。見積の状態図で LOST にできるもの）を LOST にする
      for (const q of c.quotes) {
        const from = q.status as QuoteStatus;
        if (!canQuoteTransition(from, 'LOST')) continue;
        assertQuoteTransition(from, 'LOST');
        await tx.quote.update({ where: { id: q.id }, data: { status: 'LOST', version: { increment: 1 } } });
      }
    }
    await addActivity(
      tx,
      id,
      'SYSTEM',
      `${to === 'LOST' ? '失注' : '取消'}理由：${input.reason}`,
      actor.id,
      { reason: input.reason },
    );
  });
  return getCaseDto(prisma, id, actor.role);
}

export async function copyCase(
  prisma: PrismaClient,
  id: number,
  input: { receivedDate: string; source: string; quantity?: number; requestedDueDate: string; copyLatestQuoteLines?: boolean },
  actor: Actor,
) {
  const src = await prisma.case.findUnique({
    where: { id },
    include: {
      processings: true,
      quotes: { orderBy: [{ id: 'desc' }], take: 1, include: { lines: { orderBy: { lineNo: 'asc' } } } },
    },
  });
  if (!src) throw new AppError('NOT_FOUND', '案件が見つかりません。');
  const created = await createCase(
    prisma,
    {
      customerId: src.customerId,
      receivedDate: input.receivedDate,
      source: input.source,
      title: src.title,
      productTypeId: src.productTypeId,
      quantity: input.quantity ?? src.quantity,
      paperItemId: src.paperItemId,
      finishedSize: src.finishedSize,
      printSpec: src.printSpec,
      pageCount: src.pageCount,
      processingItemIds: src.processings.map((p) => p.itemId),
      specNote: src.specNote,
      requestedDueDate: input.requestedDueDate,
      deliveryAddressId: src.deliveryAddressId,
      salesUserId: src.salesUserId,
      customerReference: null,
      note: src.note,
    },
    actor,
    src.id,
  );
  const latest = src.quotes[0];
  if (input.copyLatestQuoteLines === false || !latest || latest.lines.length === 0) return created;
  await copyLatestQuoteLines(prisma, created.id, latest.lines, src.quantity, input.quantity ?? src.quantity, actor);
  return getCaseDto(prisma, created.id, actor.role);
}

/**
 * 元案件の最新見積の明細を、新しい案件の見積の下書き（DRAFT）に写す（CaseCopyRequest.copyLatestQuoteLines）。
 * - 品目のある明細は今日の単価表で再計算する（unitPrice を渡さない）。今日の単価が無ければ元の単価を使う。
 * - 【仮定】部数を変えたときは、数量が元の部数と同じ明細だけ新しい部数にする（版代など固定の明細はそのまま）。
 * - 値引きは写さない（承認をやり直すため）。
 * 写せなかったとき（品目の削除など）は案件だけ作り、履歴に理由を残す。
 */
async function copyLatestQuoteLines(
  prisma: PrismaClient,
  caseId: number,
  lines: { itemId: number | null; itemName: string; spec: string | null; quantity: number; unit: string; unitPrice: number }[],
  srcQuantity: number,
  newQuantity: number,
  actor: Actor,
) {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: actor.id }, select: { id: true, role: true, canApproveDiscount: true } });
  const build = (keepPrice: boolean): QuoteLineInput[] =>
    lines.map((l) => ({
      itemId: l.itemId,
      itemName: l.itemName,
      spec: l.spec,
      quantity: l.quantity === srcQuantity ? newQuantity : l.quantity,
      unit: l.unit,
      ...(l.itemId == null || keepPrice ? { unitPrice: l.unitPrice } : {}),
    }));
  const issueDate = toBusinessDate();
  try {
    await createQuote(prisma, caseId, { issueDate, lines: build(false) }, user);
  } catch (e) {
    if (!(e instanceof AppError) || e.code !== 'BUSINESS_RULE') {
      await addActivity(prisma, caseId, 'SYSTEM', `見積明細を写せませんでした：${(e as Error).message}`, actor.id);
      return;
    }
    // 今日の単価が無い品目があれば、元の単価で写す
    try {
      await createQuote(prisma, caseId, { issueDate, lines: build(true) }, user);
    } catch (e2) {
      await addActivity(prisma, caseId, 'SYSTEM', `見積明細を写せませんでした：${(e2 as Error).message}`, actor.id);
    }
  }
}

export async function listActivities(db: Db, caseId: number) {
  const c = await db.case.findUnique({ where: { id: caseId }, select: { id: true } });
  if (!c) throw new AppError('NOT_FOUND', '案件が見つかりません。');
  const rows = await db.caseActivity.findMany({ where: { caseId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] });
  const names = await userNames(db, rows.map((r) => r.actorUserId));
  return { items: rows.map((a) => toActivity(a, names)) };
}

export function toActivity(
  a: { id: number; caseId: number; type: string; message: string; actorUserId: number | null; createdAt: Date },
  names: Map<number, string>,
) {
  return {
    id: a.id,
    caseId: a.caseId,
    type: a.type,
    message: a.message,
    actorUserId: a.actorUserId,
    actorUserName: a.actorUserId ? (names.get(a.actorUserId) ?? null) : null,
    createdAt: a.createdAt.toISOString(),
  };
}

export async function createComment(db: Db, caseId: number, message: string, actor: Actor) {
  const c = await db.case.findUnique({ where: { id: caseId }, select: { id: true } });
  if (!c) throw new AppError('NOT_FOUND', '案件が見つかりません。');
  const a = await addActivity(db, caseId, 'COMMENT', message, actor.id);
  const names = await userNames(db, [actor.id]);
  return toActivity(a, names);
}

// ---------------- 納期確認 ----------------
const inquiryInclude = { case: { include: { customer: true } } } as const;

async function inquiryDto(db: Db, id: number) {
  const i = await db.dueDateInquiry.findUniqueOrThrow({ where: { id }, include: inquiryInclude });
  return toInquiry(i, await userNames(db, [i.requestedBy, i.answeredBy]));
}

export async function createInquiry(
  prisma: PrismaClient,
  caseId: number,
  input: { requestedDueDate: string; message?: string },
  actor: Actor,
) {
  const c = await prisma.case.findUnique({ where: { id: caseId } });
  if (!c) throw new AppError('NOT_FOUND', '案件が見つかりません。');
  if (!EDITABLE_STATUSES.has(c.status)) {
    throw new AppError('INVALID_STATE', '受付中・見積中の案件だけ納期確認を依頼できます。');
  }
  const open = await prisma.dueDateInquiry.count({ where: { caseId, status: 'OPEN' } });
  if (open > 0) throw new AppError('INVALID_STATE', '回答待ちの納期確認がすでにあります。');
  const id = await prisma.$transaction(async (tx) => {
    const i = await tx.dueDateInquiry.create({
      data: {
        caseId,
        requestedBy: actor.id,
        requestedDueDate: input.requestedDueDate,
        message: input.message ?? null,
        status: 'OPEN',
      },
    });
    await addActivity(tx, caseId, 'DUE_DATE_INQUIRY', `納期確認を依頼しました（希望納期 ${input.requestedDueDate}）`, actor.id, {
      inquiryId: i.id,
    });
    await notify(tx, {
      event: 'DUE_DATE_INQUIRY_REQUESTED',
      roles: ['PRODUCTION'],
      caseId,
      title: `納期確認の依頼があります（${c.caseNo}）`,
      body: `希望納期 ${input.requestedDueDate}${input.message ? ` / ${input.message}` : ''}`,
      linkPath: '/due-date-inquiries',
    });
    return i.id;
  });
  return inquiryDto(prisma, id);
}

export async function listInquiries(
  db: Db,
  query: { status?: string; caseId?: number; page: number; pageSize: number },
) {
  const where: Prisma.DueDateInquiryWhereInput = {};
  if (query.status) where.status = query.status;
  if (query.caseId) where.caseId = query.caseId;
  const [total, rows] = await Promise.all([
    db.dueDateInquiry.count({ where }),
    db.dueDateInquiry.findMany({
      where,
      include: inquiryInclude,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
    }),
  ]);
  const names = await userNames(db, rows.flatMap((r) => [r.requestedBy, r.answeredBy]));
  return { items: rows.map((r) => toInquiry(r, names)), page: query.page, pageSize: query.pageSize, total };
}

export async function answerInquiry(
  prisma: PrismaClient,
  inquiryId: number,
  input: { answer: string; answeredDueDate: string; answerMessage?: string; reservations: SlotInput[] },
  actor: Actor,
) {
  const inq = await prisma.dueDateInquiry.findUnique({ where: { id: inquiryId }, include: { case: true } });
  if (!inq) throw new AppError('NOT_FOUND', '納期確認が見つかりません。');
  if (inq.status !== 'OPEN') throw new AppError('INVALID_STATE', '回答待ちの納期確認ではありません。');
  await prisma.$transaction(async (tx) => {
    const ids: number[] = [];
    for (const slot of input.reservations) {
      // 1件ずつ作るので、同じ依頼内の枠同士の重なりも検出される
      const r = await insertReservation(tx, inq.case, slot);
      ids.push(r.id);
    }
    const res = await tx.dueDateInquiry.updateMany({
      where: { id: inquiryId, status: 'OPEN' },
      data: {
        status: 'ANSWERED',
        answer: input.answer,
        answeredDueDate: input.answeredDueDate,
        answerMessage: input.answerMessage ?? null,
        answeredBy: actor.id,
        answeredAt: new Date(),
      },
    });
    if (res.count === 0) throw new AppError('CONFLICT');
    await tx.case.update({
      where: { id: inq.caseId },
      data: { answeredDueDate: input.answeredDueDate, version: { increment: 1 }, updatedBy: actor.id },
    });
    await addActivity(
      tx,
      inq.caseId,
      'DUE_DATE_ANSWER',
      `納期回答：${input.answer === 'AVAILABLE' ? '希望納期で対応可' : '別納期を提案'}（${input.answeredDueDate}）${input.answerMessage ? ' ' + input.answerMessage : ''}`,
      actor.id,
      { inquiryId, reservationIds: ids },
    );
    await notify(tx, {
      event: 'DUE_DATE_ANSWERED',
      userIds: [inq.requestedBy],
      caseId: inq.caseId,
      title: `納期回答がありました（${inq.case.caseNo}）`,
      body:
        input.answer === 'AVAILABLE'
          ? `希望納期 ${input.answeredDueDate} で対応できます。`
          : `別納期 ${input.answeredDueDate} を提案します。${input.answerMessage ?? ''}`,
    });
  });
  return inquiryDto(prisma, inquiryId);
}
