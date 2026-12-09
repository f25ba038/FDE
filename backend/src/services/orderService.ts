/**
 * 受注のサービス（T04 受注登録、02_業務フロー_ToBe.md §2.2）。
 */
import type { Prisma, PrismaClient, User } from '@prisma/client';
import { assertQuoteTransition, assertTransition, type CaseStatus, type QuoteStatus, type Role } from '../domain/caseStatus.js';
import { confirmReservation, type Reservation } from '../domain/schedule.js';
import { AppError } from '../plugins/errorHandler.js';
import { nextNumber } from './numberingService.js';
import { displayNo } from './quoteService.js';
import { addActivity } from './caseService.js';
import { notify } from './notificationService.js';

type Db = PrismaClient | Prisma.TransactionClient;
type Actor = Pick<User, 'id' | 'role'>;

export interface OrderCreateInput {
  quoteId: number;
  quoteVersion: number;
  orderDate: string;
  orderChannel: string;
  customerPoNo?: string | null;
  confirmedDueDate: string;
  dataFileName?: string | null;
  deliveryAddressId: number;
  note?: string | null;
}

export interface OrderUpdateInput {
  version: number;
  customerPoNo?: string | null;
  dataFileName?: string | null;
  deliveryAddressId?: number;
  note?: string | null;
}

const orderInclude = {
  case: { select: { caseNo: true, title: true, customerId: true, customer: { select: { name: true } } } },
  quote: { select: { quoteNo: true, revision: true } },
  deliveryAddress: { select: { name: true } },
} satisfies Prisma.OrderInclude;

type OrderRow = Prisma.OrderGetPayload<{ include: typeof orderInclude }>;

function toOrder(o: OrderRow) {
  // TODO(段階2): 出荷累計は shipments から集計する
  const shippedQuantity = 0;
  return {
    id: o.id,
    orderNo: o.orderNo,
    caseId: o.caseId,
    caseNo: o.case.caseNo,
    caseTitle: o.case.title,
    customerId: o.case.customerId,
    customerName: o.case.customer.name,
    quoteId: o.quoteId,
    quoteDisplayNo: displayNo(o.quote),
    orderDate: o.orderDate,
    orderChannel: o.orderChannel,
    customerPoNo: o.customerPoNo,
    quantity: o.quantity,
    confirmedDueDate: o.confirmedDueDate,
    dataFileName: o.dataFileName,
    deliveryAddressId: o.deliveryAddressId,
    deliveryAddressName: o.deliveryAddress.name,
    taxableAmount: o.taxableAmount,
    taxRate: o.taxRate,
    taxAmount: o.taxAmount,
    totalAmount: o.totalAmount,
    shippedQuantity,
    remainingQuantity: o.quantity - shippedQuantity,
    note: o.note,
    version: o.version,
  };
}

export async function getOrder(db: Db, orderId: number) {
  const o = await db.order.findUnique({ where: { id: orderId }, include: orderInclude });
  if (!o) throw new AppError('NOT_FOUND', '受注が見つかりません。');
  return toOrder(o);
}

export async function listOrders(
  db: Db,
  f: { customerId?: number; hasRemaining?: boolean; q?: string; page: number; pageSize: number },
) {
  const where: Prisma.OrderWhereInput = {
    ...(f.customerId ? { case: { customerId: f.customerId } } : {}),
    ...(f.q
      ? { OR: [{ orderNo: { contains: f.q } }, { customerPoNo: { contains: f.q } }, { case: { title: { contains: f.q } } }] }
      : {}),
  };
  // TODO(段階2): hasRemaining は出荷累計で絞り込む（段階1は出荷がないため全件が残あり）
  if (f.hasRemaining === false) return { items: [], page: f.page, pageSize: f.pageSize, total: 0 };
  const [total, rows] = await Promise.all([
    db.order.count({ where }),
    db.order.findMany({ where, include: orderInclude, orderBy: { id: 'desc' }, skip: (f.page - 1) * f.pageSize, take: f.pageSize }),
  ]);
  return { items: rows.map(toOrder), page: f.page, pageSize: f.pageSize, total };
}

async function assertAddressOfCustomer(db: Db, deliveryAddressId: number, customerId: number) {
  const addr = await db.deliveryAddress.findUnique({ where: { id: deliveryAddressId } });
  if (!addr || addr.customerId !== customerId || !addr.isActive) {
    throw new AppError('BUSINESS_RULE', '納品先がこの顧客のものではありません。', [
      { field: 'deliveryAddressId', message: '納品先を選び直してください。' },
    ]);
  }
}

/** 受注登録（T04）。見積を ORDERED、案件を ORDERED にし、仮押さえを確定にする。 */
export async function createOrder(prisma: PrismaClient, input: OrderCreateInput, user: Actor) {
  const id = await prisma.$transaction(async (tx) => {
    const quote = await tx.quote.findUnique({ where: { id: input.quoteId }, include: { case: true } });
    if (!quote) throw new AppError('BUSINESS_RULE', '見積が見つかりません。', [{ field: 'quoteId', message: '見積が見つかりません。' }]);
    if (quote.version !== input.quoteVersion) throw new AppError('CONFLICT');
    const c = quote.case;
    const existing = await tx.order.findUnique({ where: { caseId: c.id } });
    if (existing) throw new AppError('INVALID_STATE', 'この案件はすでに受注登録されています。');
    assertQuoteTransition(quote.status as QuoteStatus, 'ORDERED');
    assertTransition(c.status as CaseStatus, 'ORDERED', user.role as Role);
    await assertAddressOfCustomer(tx, input.deliveryAddressId, c.customerId);

    const quoteUpd = await tx.quote.updateMany({
      where: { id: quote.id, version: input.quoteVersion },
      data: { status: 'ORDERED', acceptedAt: quote.acceptedAt ?? new Date(), version: { increment: 1 } },
    });
    if (quoteUpd.count === 0) throw new AppError('CONFLICT');
    const caseUpd = await tx.case.updateMany({
      where: { id: c.id, version: c.version },
      data: { status: 'ORDERED', confirmedDueDate: input.confirmedDueDate, version: { increment: 1 }, updatedBy: user.id },
    });
    if (caseUpd.count === 0) throw new AppError('CONFLICT');

    // 仮押さえ（TENTATIVE）を確定にする
    const reservations = await tx.scheduleReservation.findMany({ where: { caseId: c.id, status: 'TENTATIVE' } });
    for (const r of reservations) {
      const confirmed = confirmReservation(r as unknown as Reservation);
      await tx.scheduleReservation.update({
        where: { id: r.id },
        data: { status: confirmed.status, holdExpiresOn: null, version: { increment: 1 } },
      });
    }

    const orderNo = await nextNumber(tx, 'O');
    const order = await tx.order.create({
      data: {
        orderNo,
        caseId: c.id,
        quoteId: quote.id,
        orderDate: input.orderDate,
        orderChannel: input.orderChannel,
        customerPoNo: input.customerPoNo ?? null,
        quantity: c.quantity,
        confirmedDueDate: input.confirmedDueDate,
        dataFileName: input.dataFileName ?? null,
        deliveryAddressId: input.deliveryAddressId,
        taxableAmount: quote.taxableAmount,
        taxRate: quote.taxRate,
        taxAmount: quote.taxAmount,
        totalAmount: quote.totalAmount,
        note: input.note ?? null,
        createdBy: user.id,
        updatedBy: user.id,
      },
    });
    await addActivity(tx, c.id, 'ORDER_CONFIRMED', `受注 ${orderNo} を登録しました（見積 ${displayNo(quote)}、確定納期 ${input.confirmedDueDate}）`, user.id, {
      orderId: order.id,
      quoteId: quote.id,
    });
    await notify(tx, {
      event: 'ORDER_CONFIRMED',
      roles: ['PRODUCTION'],
      customerId: c.customerId,
      caseId: c.id,
      title: `受注が確定しました（${orderNo}）`,
      body: `${c.title} / ${c.quantity}部 / 確定納期 ${input.confirmedDueDate}`,
    });
    return order.id;
  });
  return getOrder(prisma, id);
}

/** 入稿データ名・納品先・顧客発注番号・備考の更新 */
export async function updateOrder(prisma: PrismaClient, orderId: number, input: OrderUpdateInput, user: Actor) {
  await prisma.$transaction(async (tx) => {
    const o = await tx.order.findUnique({ where: { id: orderId }, include: { case: true } });
    if (!o) throw new AppError('NOT_FOUND', '受注が見つかりません。');
    if (o.version !== input.version) throw new AppError('CONFLICT');
    if (input.deliveryAddressId !== undefined) await assertAddressOfCustomer(tx, input.deliveryAddressId, o.case.customerId);
    const r = await tx.order.updateMany({
      where: { id: orderId, version: input.version },
      data: {
        ...(input.customerPoNo !== undefined ? { customerPoNo: input.customerPoNo } : {}),
        ...(input.dataFileName !== undefined ? { dataFileName: input.dataFileName } : {}),
        ...(input.deliveryAddressId !== undefined ? { deliveryAddressId: input.deliveryAddressId } : {}),
        ...(input.note !== undefined ? { note: input.note } : {}),
        version: { increment: 1 },
        updatedBy: user.id,
      },
    });
    if (r.count === 0) throw new AppError('CONFLICT');
    await addActivity(tx, o.caseId, 'ORDER_UPDATED', `受注 ${o.orderNo} を更新しました`, user.id, { orderId });
  });
  return getOrder(prisma, orderId);
}
