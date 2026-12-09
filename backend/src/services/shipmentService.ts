import type { Prisma, PrismaClient } from '@prisma/client';
import type { CaseStatus } from '../domain/caseStatus.js';
import {
  assertShippable,
  caseStatusAfterShipment,
  nextSplitNo,
  renumberSplits,
  type ShipmentLike,
  type ShipmentStatus,
} from '../domain/splitDelivery.js';
import { renderShippingLabel } from '../documents/pdf/label.js';
import { AppError } from '../plugins/errorHandler.js';
import { addActivity, changeStatus, type Actor } from './caseService.js';
import { notify } from './notificationService.js';
import { nextNumber } from './numberingService.js';
import { createRemainderWorkOrderIfNeeded } from './productionService.js';
import { cancelSaleForShipment, recordSaleForShipment } from './salesService.js';

type Db = PrismaClient | Prisma.TransactionClient;

export const shipmentInclude = {
  order: { include: { case: { include: { customer: true, paperItem: { select: { name: true } } } } } },
  deliveryAddress: true,
  carrier: true,
  deliveryNotes: { orderBy: { id: 'desc' as const }, take: 1, select: { id: true } },
  sale: { select: { id: true } },
} satisfies Prisma.ShipmentInclude;

export type ShipmentRow = Prisma.ShipmentGetPayload<{ include: typeof shipmentInclude }>;

type Sibling = { id: number; splitNo: number; status: string; quantity: number; confirmedAt: Date | null };

const like = (s: Sibling): ShipmentLike => ({
  id: s.id,
  quantity: s.quantity,
  status: s.status as ShipmentStatus,
  shippedAt: s.confirmedAt,
});

/**
 * 前回までの累計・この出荷後の残数（07 §4）。
 * 前回までの累計＝同じ受注の確定済み（SHIPPED）出荷のうち分納回がこの出荷より小さいものの合計。
 */
export function splitFigures(
  s: { id: number; splitNo: number; status: string; quantity: number },
  orderQuantity: number,
  siblings: readonly Sibling[],
) {
  const previousTotal = siblings
    .filter((x) => x.id !== s.id && x.status === 'SHIPPED' && x.splitNo < s.splitNo)
    .reduce((sum, x) => sum + x.quantity, 0);
  const thisQuantity = s.status === 'CANCELLED' ? 0 : s.quantity;
  return { orderedQuantity: orderQuantity, previousTotal, remainingAfter: orderQuantity - previousTotal - thisQuantity };
}

export function toShipmentDto(s: ShipmentRow, siblings: readonly Sibling[]) {
  const f = splitFigures(s, s.order.quantity, siblings);
  return {
    id: s.id,
    shipmentNo: s.shipmentNo,
    orderId: s.orderId,
    orderNo: s.order.orderNo,
    caseId: s.order.caseId,
    caseTitle: s.order.case.title,
    customerName: s.order.case.customer.name,
    splitNo: s.splitNo,
    status: s.status,
    shipmentDate: s.shipmentDate,
    quantity: s.quantity,
    orderedQuantity: f.orderedQuantity,
    previousTotal: f.previousTotal,
    remainingAfter: f.remainingAfter,
    deliveryAddressId: s.deliveryAddressId,
    deliveryAddressName: s.deliveryAddress.name,
    carrierId: s.carrierId,
    carrierName: s.carrier?.name ?? null,
    trackingNo: s.trackingNo,
    nextScheduledDate: s.nextScheduledDate,
    confirmedAt: s.confirmedAt?.toISOString() ?? null,
    cancelledReason: s.cancelledReason,
    deliveryNoteId: s.deliveryNotes[0]?.id ?? null,
    saleId: s.sale?.id ?? null,
    note: s.note,
    version: s.version,
  };
}

const siblingSelect = { id: true, orderId: true, splitNo: true, status: true, quantity: true, confirmedAt: true } as const;

async function siblingsOf(db: Db, orderId: number): Promise<Sibling[]> {
  return db.shipment.findMany({ where: { orderId }, select: siblingSelect, orderBy: { id: 'asc' } });
}

export async function loadShipment(db: Db, id: number): Promise<ShipmentRow> {
  const s = await db.shipment.findUnique({ where: { id }, include: shipmentInclude });
  if (!s) throw new AppError('NOT_FOUND', '出荷が見つかりません。');
  return s;
}

export async function getShipmentDto(db: Db, id: number) {
  const s = await loadShipment(db, id);
  return toShipmentDto(s, await siblingsOf(db, s.orderId));
}

// ---------------- 一覧 ----------------

export interface ShipmentListQuery {
  status?: ShipmentStatus;
  orderId?: number;
  from?: string;
  to?: string;
  page: number;
  pageSize: number;
}

export async function listShipments(db: Db, q: ShipmentListQuery) {
  const where: Prisma.ShipmentWhereInput = {
    ...(q.status ? { status: q.status } : {}),
    ...(q.orderId ? { orderId: q.orderId } : {}),
    ...(q.from || q.to
      ? { shipmentDate: { ...(q.from ? { gte: q.from } : {}), ...(q.to ? { lte: q.to } : {}) } }
      : {}),
  };
  const [total, rows] = await Promise.all([
    db.shipment.count({ where }),
    db.shipment.findMany({
      where,
      include: shipmentInclude,
      orderBy: [{ shipmentDate: 'desc' }, { id: 'desc' }],
      skip: (q.page - 1) * q.pageSize,
      take: q.pageSize,
    }),
  ]);
  const orderIds = [...new Set(rows.map((r) => r.orderId))];
  const all = orderIds.length
    ? await db.shipment.findMany({ where: { orderId: { in: orderIds } }, select: siblingSelect })
    : [];
  return {
    items: rows.map((r) => toShipmentDto(r, all.filter((x) => x.orderId === r.orderId))),
    page: q.page,
    pageSize: q.pageSize,
    total,
  };
}

// ---------------- 登録・更新 ----------------

export interface ShipmentInput {
  orderId: number;
  shipmentDate: string;
  quantity: number;
  deliveryAddressId: number;
  carrierId?: number | null;
  trackingNo?: string | null;
  nextScheduledDate?: string | null;
  note?: string | null;
}

const SHIPPABLE_CASE_STATUSES: readonly string[] = ['IN_PRODUCTION', 'PARTIALLY_SHIPPED'];

async function assertRefs(db: Db, customerId: number, deliveryAddressId?: number, carrierId?: number | null) {
  if (deliveryAddressId !== undefined) {
    const a = await db.deliveryAddress.findUnique({ where: { id: deliveryAddressId } });
    if (!a || a.customerId !== customerId) {
      throw new AppError('VALIDATION_ERROR', '納品先が見つかりません。', [
        { field: 'deliveryAddressId', message: 'この顧客の納品先を指定してください。' },
      ]);
    }
  }
  if (carrierId != null) {
    const c = await db.carrier.findUnique({ where: { id: carrierId } });
    if (!c) {
      throw new AppError('VALIDATION_ERROR', '配送業者が見つかりません。', [
        { field: 'carrierId', message: '配送業者が見つかりません。' },
      ]);
    }
  }
}

/** 出荷登録（PLANNED）。出荷数は残数以内（domain/splitDelivery の assertShippable）。 */
export async function createShipment(prisma: PrismaClient, input: ShipmentInput, actor: Actor) {
  const id = await prisma.$transaction(async (tx) => {
    const order = await tx.order.findUnique({ where: { id: input.orderId }, include: { case: true } });
    if (!order) throw new AppError('NOT_FOUND', '受注が見つかりません。');
    if (!SHIPPABLE_CASE_STATUSES.includes(order.case.status)) {
      throw new AppError('INVALID_STATE', '製作中・分納中の案件だけ出荷を登録できます。');
    }
    await assertRefs(tx, order.case.customerId, input.deliveryAddressId, input.carrierId);
    const siblings = await siblingsOf(tx, order.id);
    assertShippable(order.quantity, siblings.map(like), input.quantity);
    const s = await tx.shipment.create({
      data: {
        shipmentNo: await nextNumber(tx, 'S'),
        orderId: order.id,
        splitNo: nextSplitNo(siblings.map(like)),
        status: 'PLANNED',
        shipmentDate: input.shipmentDate,
        quantity: input.quantity,
        deliveryAddressId: input.deliveryAddressId,
        carrierId: input.carrierId ?? null,
        trackingNo: input.trackingNo ?? null,
        nextScheduledDate: input.nextScheduledDate ?? null,
        note: input.note ?? null,
        createdBy: actor.id,
        updatedBy: actor.id,
      },
    });
    await addActivity(tx, order.caseId, 'SHIPMENT_PLANNED', `出荷 ${s.shipmentNo}（第${s.splitNo}回・${s.quantity}部）を登録しました`, actor.id, {
      shipmentId: s.id,
    });
    return s.id;
  });
  return getShipmentDto(prisma, id);
}

export type ShipmentPatch = Partial<Omit<ShipmentInput, 'orderId'>> & { version: number };

/** 出荷の変更（PLANNED のみ、楽観ロック） */
export async function updateShipment(prisma: PrismaClient, id: number, patch: ShipmentPatch, actor: Actor) {
  await prisma.$transaction(async (tx) => {
    const s = await loadShipment(tx, id);
    if (s.status !== 'PLANNED') throw new AppError('INVALID_STATE', '出荷予定（PLANNED）だけ変更できます。');
    if (s.version !== patch.version) throw new AppError('CONFLICT');
    await assertRefs(tx, s.order.case.customerId, patch.deliveryAddressId, patch.carrierId);
    if (patch.quantity !== undefined) {
      const siblings = (await siblingsOf(tx, s.orderId)).filter((x) => x.id !== s.id);
      assertShippable(s.order.quantity, siblings.map(like), patch.quantity);
    }
    const { version, ...data } = patch;
    const res = await tx.shipment.updateMany({
      where: { id, version },
      data: { ...data, version: { increment: 1 }, updatedBy: actor.id },
    });
    if (res.count === 0) throw new AppError('CONFLICT');
  });
  return getShipmentDto(prisma, id);
}

/** 分納回を振り直す（確定・取消のあと。SHIPPED を確定順、続けて PLANNED） */
async function renumber(tx: Prisma.TransactionClient, orderId: number) {
  const list = await siblingsOf(tx, orderId);
  const nos = renumberSplits(list.map(like));
  for (const [i, s] of list.entries()) {
    const n = nos[i];
    if (n != null && n !== s.splitNo) await tx.shipment.update({ where: { id: s.id }, data: { splitNo: n } });
  }
  return siblingsOf(tx, orderId);
}

/** 案件の状態を出荷累計に合わせる（T07/T08/T13。assertTransition は changeStatus の中） */
async function syncCaseStatus(
  tx: Prisma.TransactionClient,
  order: { quantity: number; case: { id: number; status: string; version: number } },
  siblings: readonly Sibling[],
  actor: Actor,
) {
  const to = caseStatusAfterShipment(order.quantity, siblings.map(like));
  if (to !== order.case.status) await changeStatus(tx, order.case, to as CaseStatus, actor);
  return to;
}

/** 出荷確定（T07/T08）。同じトランザクションで売上計上（salesService）。 */
export async function confirmShipment(
  prisma: PrismaClient,
  id: number,
  body: { version: number; trackingNo?: string },
  actor: Actor,
) {
  await prisma.$transaction(async (tx) => {
    const s = await loadShipment(tx, id);
    if (s.status !== 'PLANNED') throw new AppError('INVALID_STATE', '出荷予定（PLANNED）だけ確定できます。');
    if (s.version !== body.version) throw new AppError('CONFLICT');
    if (!SHIPPABLE_CASE_STATUSES.includes(s.order.case.status)) {
      throw new AppError('INVALID_STATE', '製作中・分納中の案件だけ出荷を確定できます。');
    }
    const others = (await siblingsOf(tx, s.orderId)).filter((x) => x.id !== s.id);
    assertShippable(s.order.quantity, others.map(like), s.quantity);

    const res = await tx.shipment.updateMany({
      where: { id, version: body.version },
      data: {
        status: 'SHIPPED',
        confirmedAt: new Date(),
        shippedBy: actor.id,
        ...(body.trackingNo !== undefined ? { trackingNo: body.trackingNo } : {}),
        version: { increment: 1 },
        updatedBy: actor.id,
      },
    });
    if (res.count === 0) throw new AppError('CONFLICT');
    const siblings = await renumber(tx, s.orderId);
    const to = await syncCaseStatus(tx, s.order, siblings, actor);
    await addActivity(tx, s.order.caseId, 'SHIPMENT_CONFIRMED', `出荷 ${s.shipmentNo}（${s.quantity}部）を確定しました`, actor.id, {
      shipmentId: s.id,
    });

    await recordSaleForShipment(tx, s.id);

    // F08-04：残数があり、製造の当てがない部数があれば残数分の作業指示を作る（02 §1.2 H3 → P11）
    if (to === 'PARTIALLY_SHIPPED') await createRemainderWorkOrderIfNeeded(tx, s.orderId, actor);

    const remaining = s.order.quantity - siblings.filter((x) => x.status === 'SHIPPED').reduce((a, x) => a + x.quantity, 0);
    await notify(tx, {
      event: 'DELIVERY_COMPLETED',
      roles: ['ACCOUNTING'],
      userIds: s.order.case.salesUserId ? [s.order.case.salesUserId] : [],
      caseId: s.order.caseId,
      title: `${to === 'SHIPPED' ? '納品完了' : '分納'}：${s.order.case.title}（${s.shipmentNo}）`,
      body: `今回 ${s.quantity}部、残数 ${remaining}部`,
    });
  });
  return getShipmentDto(prisma, id);
}

/** 出荷取消（T13）。確定済みの取消は案件の状態を戻す。 */
export async function cancelShipment(
  prisma: PrismaClient,
  id: number,
  body: { version: number; reason: string },
  actor: Actor,
) {
  await prisma.$transaction(async (tx) => {
    const s = await loadShipment(tx, id);
    if (s.status === 'CANCELLED') throw new AppError('INVALID_STATE', 'この出荷は取消済みです。');
    if (s.version !== body.version) throw new AppError('CONFLICT');
    const wasShipped = s.status === 'SHIPPED';
    const res = await tx.shipment.updateMany({
      where: { id, version: body.version },
      data: { status: 'CANCELLED', cancelledReason: body.reason, version: { increment: 1 }, updatedBy: actor.id },
    });
    if (res.count === 0) throw new AppError('CONFLICT');
    const siblings = await renumber(tx, s.orderId);
    if (wasShipped) {
      // 請求済み（INVOICED 以降）の案件は changeStatus の assertTransition で 422 になる
      await syncCaseStatus(tx, s.order, siblings, actor);
      // 売上の取消と逆仕訳 J2（SALE_CANCEL）。請求書に載っている売上なら 422 で全体を戻す
      await cancelSaleForShipment(tx, s.id);
    }
    await addActivity(tx, s.order.caseId, 'SHIPMENT_CANCELLED', `出荷 ${s.shipmentNo} を取り消しました（${body.reason}）`, actor.id, {
      shipmentId: s.id,
      wasShipped,
    });
  });
  return getShipmentDto(prisma, id);
}

/** 配送ラベル PDF */
export async function shipmentLabel(db: Db, id: number) {
  const s = await loadShipment(db, id);
  if (s.status === 'CANCELLED') throw new AppError('INVALID_STATE', '取消済みの出荷のラベルは作れません。');
  const company = await db.companySetting.findFirst();
  const pdf = await renderShippingLabel({
    shipmentNo: s.shipmentNo,
    shipmentDate: s.shipmentDate,
    splitNo: s.splitNo,
    orderNo: s.order.orderNo,
    caseTitle: s.order.case.title,
    quantity: s.quantity,
    to: s.deliveryAddress,
    from: {
      name: company?.companyName ?? '',
      postalCode: company?.postalCode,
      address: company?.address,
      phone: company?.phone,
    },
    carrierName: s.carrier?.name,
    trackingNo: s.trackingNo,
    note: s.note,
  });
  return { fileName: `配送ラベル_${s.shipmentNo}.pdf`, content: pdf };
}
