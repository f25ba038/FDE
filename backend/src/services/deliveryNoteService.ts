import type { DeliveryNoteFormat, Prisma, PrismaClient } from '@prisma/client';
import { renderDeliveryNote, type DeliveryNoteLayout } from '../documents/excel/deliveryNote.js';
import { AppError } from '../plugins/errorHandler.js';
import { addActivity, type Actor } from './caseService.js';
import { readDocument, saveDocument } from './documentService.js';
import { notify } from './notificationService.js';
import { loadShipment, splitFigures } from './shipmentService.js';

type Db = PrismaClient | Prisma.TransactionClient;

const noteInclude = {
  shipment: { select: { shipmentNo: true } },
  format: { select: { name: true } },
  document: { select: { fileName: true, generatedAt: true } },
} satisfies Prisma.DeliveryNoteInclude;

type NoteRow = Prisma.DeliveryNoteGetPayload<{ include: typeof noteInclude }>;

function toDto(n: NoteRow) {
  return {
    id: n.id,
    shipmentId: n.shipmentId,
    shipmentNo: n.shipment.shipmentNo,
    formatId: n.formatId,
    formatName: n.format.name,
    fileName: n.document.fileName,
    orderedQuantity: n.orderedQuantity,
    thisQuantity: n.thisQuantity,
    previousTotal: n.previousTotal,
    remainingQuantity: n.remainingQuantity,
    generatedAt: n.document.generatedAt.toISOString(),
    sentAt: n.sentAt?.toISOString() ?? null,
  };
}

export function parseLayout(f: DeliveryNoteFormat): DeliveryNoteLayout {
  return {
    templatePath: f.templatePath,
    headerCells: JSON.parse(f.headerCells) as Record<string, string>,
    detailStartRow: f.detailStartRow,
    columnMap: JSON.parse(f.columnMap) as Record<string, string>,
  };
}

async function resolveFormat(db: Db, formatId: number | undefined, customerFormatId: number | null) {
  const id = formatId ?? customerFormatId;
  const f = id
    ? await db.deliveryNoteFormat.findUnique({ where: { id } })
    : await db.deliveryNoteFormat.findFirst({ where: { isDefault: true }, orderBy: { id: 'asc' } });
  if (!f) throw new AppError('NOT_FOUND', '納品明細の書式が見つかりません。');
  return f;
}

/** 納品明細の作成（F09-01）。今の Excel テンプレートに値を入れ、documents に保存する。 */
export async function createDeliveryNote(prisma: PrismaClient, shipmentId: number, formatId: number | undefined, actor: Actor) {
  const id = await prisma.$transaction(async (tx) => {
    const s = await loadShipment(tx, shipmentId);
    if (s.status === 'CANCELLED') throw new AppError('INVALID_STATE', '取消済みの出荷の納品明細は作れません。');
    const c = s.order.case;
    const format = await resolveFormat(tx, formatId, c.customer.deliveryNoteFormatId);
    const siblings = await tx.shipment.findMany({
      where: { orderId: s.orderId },
      select: { id: true, splitNo: true, status: true, quantity: true, confirmedAt: true },
    });
    const f = splitFigures(s, s.order.quantity, siblings);
    const company = await tx.companySetting.findFirst();
    const spec = [c.paperItem?.name, c.finishedSize, c.printSpec].filter(Boolean).join(' / ');

    const content = await renderDeliveryNote(parseLayout(format), {
      header: { customerName: c.customer.name, issuerName: company?.companyName ?? '' },
      rows: [
        {
          orderNo: s.order.orderNo,
          productName: c.title,
          spec,
          orderedQuantity: f.orderedQuantity,
          thisQuantity: s.quantity,
          previousTotal: f.previousTotal,
          remainingQuantity: f.remainingAfter,
          shipmentDate: s.shipmentDate,
          // 残数0なら次回予定日は空欄（07 §4）
          nextScheduledDate: f.remainingAfter === 0 ? null : s.nextScheduledDate,
          note: s.note,
        },
      ],
    });
    const doc = await saveDocument(tx, {
      docType: 'DELIVERY_NOTE',
      fileName: `納品明細_${s.shipmentNo}.xlsx`,
      content,
      generatedBy: actor.id,
    });
    const note = await tx.deliveryNote.create({
      data: {
        shipmentId: s.id,
        formatId: format.id,
        documentId: doc.id,
        orderedQuantity: f.orderedQuantity,
        thisQuantity: s.quantity,
        previousTotal: f.previousTotal,
        remainingQuantity: f.remainingAfter,
      },
    });
    await addActivity(tx, c.id, 'DELIVERY_NOTE_CREATED', `納品明細（${s.shipmentNo}）を作成しました`, actor.id, {
      deliveryNoteId: note.id,
    });
    return note.id;
  });
  return getDeliveryNoteDto(prisma, id);
}

async function loadNote(db: Db, id: number) {
  const n = await db.deliveryNote.findUnique({ where: { id }, include: noteInclude });
  if (!n) throw new AppError('NOT_FOUND', '納品明細が見つかりません。');
  return n;
}

export async function getDeliveryNoteDto(db: Db, id: number) {
  return toDto(await loadNote(db, id));
}

export async function listDeliveryNotes(
  db: Db,
  q: { shipmentId?: number; sent?: boolean; page: number; pageSize: number },
) {
  const where: Prisma.DeliveryNoteWhereInput = {
    ...(q.shipmentId ? { shipmentId: q.shipmentId } : {}),
    ...(q.sent === undefined ? {} : q.sent ? { sentAt: { not: null } } : { sentAt: null }),
  };
  const [total, rows] = await Promise.all([
    db.deliveryNote.count({ where }),
    db.deliveryNote.findMany({
      where,
      include: noteInclude,
      orderBy: { id: 'desc' },
      skip: (q.page - 1) * q.pageSize,
      take: q.pageSize,
    }),
  ]);
  return { items: rows.map(toDto), page: q.page, pageSize: q.pageSize, total };
}

export async function deliveryNoteFile(db: Db, id: number) {
  const n = await db.deliveryNote.findUnique({ where: { id }, include: { document: true } });
  if (!n) throw new AppError('NOT_FOUND', '納品明細が見つかりません。');
  return { fileName: n.document.fileName, content: await readDocument(n.document) };
}

/** 送付（F09-03）。送付日時を記録し、顧客ユーザーと担当営業に通知する。 */
export async function sendDeliveryNote(prisma: PrismaClient, id: number, actor: Actor) {
  await prisma.$transaction(async (tx) => {
    const n = await tx.deliveryNote.findUnique({
      where: { id },
      include: { shipment: { include: { order: { include: { case: true } } } } },
    });
    if (!n) throw new AppError('NOT_FOUND', '納品明細が見つかりません。');
    if (n.sentAt) throw new AppError('INVALID_STATE', 'この納品明細は送付済みです。');
    const res = await tx.deliveryNote.updateMany({ where: { id, sentAt: null }, data: { sentAt: new Date(), sentBy: actor.id } });
    if (res.count === 0) throw new AppError('CONFLICT');
    const c = n.shipment.order.case;
    // 顧客ユーザーと担当営業へ。メールには納品明細 Excel を添付する（送信は jobs/mailQueue.ts）
    await notify(tx, {
      event: 'DELIVERY_NOTE_SENT',
      customerId: c.customerId,
      userIds: c.salesUserId ? [c.salesUserId] : [],
      caseId: c.id,
      title: `納品明細を送付しました：${c.title}（${n.shipment.shipmentNo}）`,
      portalLinkPath: `/portal/cases/${c.id}`,
      documentIds: [n.documentId],
    });
    await addActivity(tx, c.id, 'DELIVERY_NOTE_SENT', `納品明細（${n.shipment.shipmentNo}）を送付しました`, actor.id, {
      deliveryNoteId: id,
    });
  });
  return getDeliveryNoteDto(prisma, id);
}
