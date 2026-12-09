import type { Prisma, PrismaClient } from '@prisma/client';
import { assertQuoteTransition, assertTransition, type CaseStatus, type QuoteStatus } from '../domain/caseStatus.js';
import { toBusinessDate } from '../lib/date.js';
import { AppError } from '../plugins/errorHandler.js';
import { nextNumber } from './numberingService.js';
import { notify } from './notificationService.js';

/**
 * 顧客向けページの業務手続き。
 * すべての関数は customerId（セッションの値）を受け取り、必ずそれで絞り込む。
 * 他社の案件・見積は「存在しない」として 404 を返す。
 */

/** 顧客向けの状態表示名（06_画面設計.md の顧客向けページ） */
const STATUS_LABEL: Record<CaseStatus, string> = {
  RECEIVED: '見積準備中',
  QUOTING: '見積回答済み',
  ORDERED: 'ご発注済み',
  IN_PRODUCTION: '製作中',
  PARTIALLY_SHIPPED: '一部お届け済み',
  SHIPPED: 'お届け済み',
  INVOICED: 'お届け済み',
  COMPLETED: 'お届け済み',
  LOST: '見送り',
  CANCELLED: '取消',
};

/** 顧客に見せる見積の状態（送付済み以降。DRAFT・承認中・SUPERSEDED は見せない） */
const VISIBLE_QUOTE_STATUSES: QuoteStatus[] = ['SENT', 'ACCEPTED', 'ORDERED', 'EXPIRED', 'LOST'];

export const FINISHED_SIZES = ['A4', 'A3', 'B5', 'B4', '名刺', 'はがき'];

const caseInclude = {
  productType: { select: { name: true } },
  paperItem: { select: { name: true } },
  order: {
    select: {
      orderNo: true,
      quantity: true,
      // 顧客に見せるのは確定済み出荷だけ。納品明細は送付済みのものだけ
      shipments: {
        where: { status: 'SHIPPED' },
        orderBy: [{ splitNo: 'asc' }, { id: 'asc' }],
        include: {
          carrier: { select: { name: true } },
          deliveryNotes: { where: { sentAt: { not: null } }, orderBy: { id: 'desc' }, take: 1, select: { id: true } },
        },
      },
    },
  },
  quotes: {
    where: { status: { in: VISIBLE_QUOTE_STATUSES } },
    orderBy: [{ quoteNo: 'asc' }, { revision: 'asc' }],
  },
} satisfies Prisma.CaseInclude;

type CaseWithRelations = Prisma.CaseGetPayload<{ include: typeof caseInclude }>;

export function toPortalCase(c: CaseWithRelations, today: string = toBusinessDate()) {
  return {
    id: c.id,
    caseNo: c.caseNo,
    title: c.title,
    status: c.status,
    statusLabel: STATUS_LABEL[c.status as CaseStatus] ?? c.status,
    quantity: c.quantity,
    productTypeName: c.productType.name,
    paperName: c.paperItem?.name ?? null,
    finishedSize: c.finishedSize,
    printSpec: c.printSpec,
    requestedDueDate: c.requestedDueDate,
    dueDate: c.confirmedDueDate ?? c.answeredDueDate ?? null,
    receivedDate: c.receivedDate,
    orderNo: c.order?.orderNo ?? null,
    quotes: c.quotes.map((q) => ({
      id: q.id,
      displayNo: `${q.quoteNo}-${q.revision}`,
      issueDate: q.issueDate,
      validUntil: q.validUntil,
      totalAmount: q.totalAmount,
      status: q.status,
      canAccept: q.status === 'SENT' && q.validUntil >= today,
    })),
    shipments: toPortalShipments(c),
  };
}

function toPortalShipments(c: CaseWithRelations) {
  if (!c.order) return [];
  let shipped = 0;
  return c.order.shipments.map((s) => {
    shipped += s.quantity;
    return {
      shipmentNo: s.shipmentNo,
      splitNo: s.splitNo,
      shipmentDate: s.shipmentDate,
      quantity: s.quantity,
      remainingAfter: Math.max(0, c.order!.quantity - shipped),
      carrierName: s.carrier?.name ?? null,
      trackingNo: s.trackingNo,
      nextScheduledDate: s.nextScheduledDate,
      deliveryNoteId: s.deliveryNotes[0]?.id ?? null,
    };
  });
}

async function loadCase(db: PrismaClient | Prisma.TransactionClient, customerId: number, caseId: number) {
  const c = await db.case.findFirst({ where: { id: caseId, customerId }, include: caseInclude });
  if (!c) throw new AppError('NOT_FOUND', '案件が見つかりません。');
  return c;
}

export async function getOptions(prisma: PrismaClient, customerId: number) {
  const [productTypes, papers, processings, deliveryAddresses] = await Promise.all([
    prisma.productType.findMany({ where: { isActive: true }, orderBy: { sortOrder: 'asc' } }),
    prisma.item.findMany({ where: { isActive: true, category: 'PAPER' }, orderBy: { itemCode: 'asc' } }),
    prisma.item.findMany({ where: { isActive: true, category: 'PROCESSING' }, orderBy: { itemCode: 'asc' } }),
    prisma.deliveryAddress.findMany({ where: { customerId, isActive: true }, orderBy: { id: 'asc' } }),
  ]);
  const idName = (x: { id: number; name: string }) => ({ id: x.id, name: x.name });
  return {
    productTypes: productTypes.map(idName),
    papers: papers.map(idName),
    finishedSizes: FINISHED_SIZES,
    processings: processings.map(idName),
    deliveryAddresses: deliveryAddresses.map(idName),
  };
}

export async function listCases(
  prisma: PrismaClient,
  customerId: number,
  opts: { q?: string; page: number; pageSize: number },
) {
  const where: Prisma.CaseWhereInput = { customerId };
  if (opts.q) where.OR = [{ title: { contains: opts.q } }, { caseNo: { contains: opts.q } }];
  const [total, rows] = await Promise.all([
    prisma.case.count({ where }),
    prisma.case.findMany({
      where,
      include: caseInclude,
      orderBy: { id: 'desc' },
      skip: (opts.page - 1) * opts.pageSize,
      take: opts.pageSize,
    }),
  ]);
  const today = toBusinessDate();
  return { items: rows.map((c) => toPortalCase(c, today)), page: opts.page, pageSize: opts.pageSize, total };
}

export async function getCase(prisma: PrismaClient, customerId: number, caseId: number) {
  return toPortalCase(await loadCase(prisma, customerId, caseId));
}

export interface QuoteRequestInput {
  title: string;
  productTypeId: number;
  quantity: number;
  paperItemId?: number | null;
  finishedSize?: string | null;
  printSpec?: string | null;
  pageCount?: number | null;
  processingItemIds?: number[];
  requestedDueDate: string;
  deliveryAddressId?: number | null;
  message?: string;
}

function invalid(field: string, message: string): AppError {
  return new AppError('VALIDATION_ERROR', undefined, [{ field, message }]);
}

/** 見積依頼（T01）。source=PORTAL の案件を作る。 */
export async function createQuoteRequest(
  prisma: PrismaClient,
  user: { id: number; customerId: number },
  input: QuoteRequestInput,
  extra: { isReorder?: boolean; copiedFromCaseId?: number } = {},
) {
  const today = toBusinessDate();
  if (input.requestedDueDate <= today) throw invalid('requestedDueDate', '希望納期は明日以降の日付を入力してください。');

  const [productType, paper, deliveryAddress, customer] = await Promise.all([
    prisma.productType.findFirst({ where: { id: input.productTypeId, isActive: true } }),
    input.paperItemId ? prisma.item.findFirst({ where: { id: input.paperItemId, category: 'PAPER' } }) : null,
    input.deliveryAddressId
      ? prisma.deliveryAddress.findFirst({ where: { id: input.deliveryAddressId, customerId: user.customerId } })
      : null,
    prisma.customer.findUniqueOrThrow({ where: { id: user.customerId } }),
  ]);
  if (!productType) throw invalid('productTypeId', '商品の種類が正しくありません。');
  if (input.paperItemId && !paper) throw invalid('paperItemId', '用紙が正しくありません。');
  // 他社の納品先は指定できない
  if (input.deliveryAddressId && !deliveryAddress) throw invalid('deliveryAddressId', '納品先が正しくありません。');
  const processingIds = [...new Set(input.processingItemIds ?? [])];
  if (processingIds.length > 0) {
    const n = await prisma.item.count({ where: { id: { in: processingIds }, category: 'PROCESSING' } });
    if (n !== processingIds.length) throw invalid('processingItemIds', '加工が正しくありません。');
  }

  const status = 'RECEIVED' as const;
  assertTransition(null, status, 'CUSTOMER'); // T01

  const caseId = await prisma.$transaction(async (tx) => {
    const caseNo = await nextNumber(tx, 'R');
    const created = await tx.case.create({
      data: {
        caseNo,
        status,
        customerId: user.customerId,
        receivedDate: today,
        source: 'PORTAL',
        isReorder: extra.isReorder ?? false,
        copiedFromCaseId: extra.copiedFromCaseId ?? null,
        title: input.title,
        productTypeId: input.productTypeId,
        quantity: input.quantity,
        paperItemId: input.paperItemId ?? null,
        finishedSize: input.finishedSize ?? null,
        printSpec: input.printSpec ?? null,
        pageCount: input.pageCount ?? null,
        requestedDueDate: input.requestedDueDate,
        deliveryAddressId: input.deliveryAddressId ?? null,
        salesUserId: customer.salesUserId,
        note: input.message ?? null,
        createdBy: user.id,
        updatedBy: user.id,
        processings: { create: processingIds.map((itemId) => ({ itemId })) },
      },
    });
    await tx.caseActivity.create({
      data: {
        caseId: created.id,
        type: 'STATUS_CHANGED',
        message: extra.isReorder ? '顧客向けページから再注文を受け付けました（T01）' : '顧客向けページから見積依頼を受け付けました（T01）',
        payload: JSON.stringify({ transition: 'T01', to: status, message: input.message ?? null }),
        actorUserId: user.id,
      },
    });
    // 担当営業へ通知（担当がいなければ営業全員）
    await notify(tx, {
      event: 'CASE_RECEIVED_FROM_PORTAL',
      ...(customer.salesUserId ? { userIds: [customer.salesUserId] } : { roles: ['SALES'] }),
      caseId: created.id,
      title: `顧客向けページから${extra.isReorder ? '再注文' : '見積依頼'}がありました（${caseNo}）`,
      body: `${customer.name} / ${input.title}`,
    });
    return created.id;
  });
  return getCase(prisma, user.customerId, caseId);
}

/** 前回と同じ内容で再注文（新しい見積依頼を作る） */
export async function reorder(
  prisma: PrismaClient,
  user: { id: number; customerId: number },
  sourceCaseId: number,
  input: { quantity?: number; requestedDueDate: string; message?: string },
) {
  const src = await prisma.case.findFirst({
    where: { id: sourceCaseId, customerId: user.customerId },
    include: { processings: true },
  });
  if (!src) throw new AppError('NOT_FOUND', '案件が見つかりません。');
  return createQuoteRequest(
    prisma,
    user,
    {
      title: src.title,
      productTypeId: src.productTypeId,
      quantity: input.quantity ?? src.quantity,
      paperItemId: src.paperItemId,
      finishedSize: src.finishedSize,
      printSpec: src.printSpec,
      pageCount: src.pageCount,
      processingItemIds: src.processings.map((p) => p.itemId),
      requestedDueDate: input.requestedDueDate,
      deliveryAddressId: src.deliveryAddressId,
      message: input.message,
    },
    { isReorder: true, copiedFromCaseId: src.id },
  );
}

/** 見積の承諾（発注）【仮定 A-05】。見積を ACCEPTED にする。受注登録は担当営業が行う。 */
export async function acceptQuote(
  prisma: PrismaClient,
  user: { id: number; customerId: number },
  quoteId: number,
  input: { customerPoNo?: string; dataFileName?: string; message?: string },
) {
  const quote = await prisma.quote.findFirst({
    where: { id: quoteId, case: { customerId: user.customerId }, status: { in: VISIBLE_QUOTE_STATUSES } },
  });
  if (!quote) throw new AppError('NOT_FOUND', '見積が見つかりません。');
  assertQuoteTransition(quote.status as QuoteStatus, 'ACCEPTED');
  if (quote.validUntil < toBusinessDate()) {
    throw new AppError('INVALID_STATE', '見積の有効期限が切れています。担当営業にお問い合わせください。');
  }

  await prisma.$transaction(async (tx) => {
    const updated = await tx.quote.updateMany({
      where: { id: quote.id, version: quote.version, status: quote.status },
      data: { status: 'ACCEPTED', acceptedAt: new Date(), version: { increment: 1 } },
    });
    if (updated.count !== 1) throw new AppError('CONFLICT');
    await tx.caseActivity.create({
      data: {
        caseId: quote.caseId,
        type: 'QUOTE_ACCEPTED',
        message: `顧客が見積 ${quote.quoteNo}-${quote.revision} を承諾しました`,
        payload: JSON.stringify({
          quoteId: quote.id,
          customerPoNo: input.customerPoNo ?? null,
          dataFileName: input.dataFileName ?? null,
          message: input.message ?? null,
        }),
        actorUserId: user.id,
      },
    });
    const c = await tx.case.findUniqueOrThrow({ where: { id: quote.caseId }, include: { customer: true } });
    await notify(tx, {
      event: 'QUOTE_ACCEPTED',
      ...(c.salesUserId ? { userIds: [c.salesUserId, quote.issuedBy] } : { userIds: [quote.issuedBy], roles: ['SALES'] }),
      caseId: quote.caseId,
      title: `見積が承諾されました（${quote.quoteNo}-${quote.revision}）`,
      body: `${c.customer.name} / ${c.title}${input.customerPoNo ? ` / 発注番号 ${input.customerPoNo}` : ''}`,
    });
  });
  return getCase(prisma, user.customerId, quote.caseId);
}
