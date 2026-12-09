import type { Prisma, Sale } from '@prisma/client';
import { saleCancelJournal, saleJournal, type JournalLine } from '../domain/journalRules.js';
import { salesAmountForShipment } from '../domain/splitDelivery.js';
import { calcTax } from '../domain/tax.js';
import { AppError } from '../plugins/errorHandler.js';
import { postJournal, type PostJournalLine } from './journalService.js';

/** 税区分（仕訳行の tax_category）。【仮定】売上は SALES_10 / SALES_8 / EXEMPT */
export function salesTaxCategory(rate: number): string {
  return rate > 0 ? `SALES_${rate}` : 'EXEMPT';
}

function withSubsidiary(lines: JournalLine[], customerId: number, caseId: number, taxRate: number): PostJournalLine[] {
  return lines.map((l) => ({
    ...l,
    customerId: l.accountCode === '1130' ? customerId : undefined,
    caseId,
    taxCategory: l.accountCode === '4110' ? salesTaxCategory(taxRate) : undefined,
  }));
}

/**
 * 出荷確定時に売上（sales）と売上仕訳（J1）を作る。出荷担当は出荷確定のトランザクション内でこれを呼ぶ。
 *   await recordSaleForShipment(tx, shipment.id);
 * 戻り値は作った売上。すでに有効な売上があればそれを返す（二重計上しない）。
 * 出荷が見つからない・確定済み（SHIPPED）でない場合は何もせず null を返す。
 *
 * - 売上日＝出荷日（shipments.shipment_date）、出荷基準（08 §1）
 * - 金額は domain/splitDelivery.ts の salesAmountForShipment で按分。最後の出荷（残数0）で端数を吸収（08 §2）
 * - 消費税＝売上金額×受注の税率（切り捨て）
 */
export async function recordSaleForShipment(tx: Prisma.TransactionClient, shipmentId: number): Promise<Sale | null> {
  const shipment = await tx.shipment.findUnique({
    where: { id: shipmentId },
    include: { order: { include: { case: { include: { productType: true } } } }, sale: true },
  });
  // 出荷が無い・確定（SHIPPED）でないときは計上しない（null）
  if (!shipment || shipment.status !== 'SHIPPED') return null;
  if (shipment.sale && shipment.sale.status === 'ACTIVE') return shipment.sale;

  const order = shipment.order;
  const previous = await tx.sale.findMany({
    where: { orderId: order.id, status: 'ACTIVE', shipmentId: { not: shipment.id } },
    select: { quantity: true, amount: true },
  });
  const previouslyShippedQuantity = previous.reduce((s, x) => s + x.quantity, 0);
  const previousSalesTotal = previous.reduce((s, x) => s + x.amount, 0);
  const amount = salesAmountForShipment({
    orderAmount: order.taxableAmount,
    orderQuantity: order.quantity,
    quantity: shipment.quantity,
    previouslyShippedQuantity,
    previousSalesTotal,
  });
  const taxRate = order.taxRate;
  const taxAmount = calcTax(amount, taxRate);
  const c = order.case;
  const description = `${c.productType.name} ${c.title}（${order.orderNo} 第${shipment.splitNo}回）`;

  const data = {
    orderId: order.id,
    caseId: c.id,
    customerId: c.customerId,
    salesDate: shipment.shipmentDate,
    description,
    quantity: shipment.quantity,
    amount,
    taxRate,
    taxAmount,
    status: 'ACTIVE',
  };
  // 取消済みの売上が残っていれば作り直す（shipment_id は一意）
  const sale = shipment.sale
    ? await tx.sale.update({ where: { id: shipment.sale.id }, data: { ...data, journalEntryId: null } })
    : await tx.sale.create({ data: { ...data, shipmentId: shipment.id } });

  const journal = await postJournal(tx, {
    date: shipment.shipmentDate,
    sourceType: 'SALE',
    sourceId: sale.id,
    description: `売上 ${shipment.shipmentNo} ${description}`,
    lines: withSubsidiary(saleJournal({ amount, taxAmount }).lines, c.customerId, c.id, taxRate),
  });
  return tx.sale.update({ where: { id: sale.id }, data: { journalEntryId: journal.id } });
}

/**
 * 出荷取消時に売上を取り消し、逆仕訳（J2 SALE_CANCEL）を作る。出荷担当が出荷取消のトランザクション内で呼ぶ。
 * 有効な請求書（下書き含む）に載っている売上は取り消せない（先に請求書を取消・除外する）。
 * 計上日は取消日（date、省略時は売上日）。
 */
export async function cancelSaleForShipment(
  tx: Prisma.TransactionClient,
  shipmentId: number,
  date?: string,
): Promise<Sale | null> {
  const sale = await tx.sale.findUnique({ where: { shipmentId } });
  if (!sale || sale.status !== 'ACTIVE') return sale;
  const invoiced = await tx.invoiceLine.count({
    where: { saleId: sale.id, invoice: { status: { not: 'CANCELLED' } } },
  });
  if (invoiced > 0) throw new AppError('BUSINESS_RULE', '請求書に載っている売上は取り消せません。先に請求書を取り消してください。');
  await postJournal(tx, {
    date: date ?? sale.salesDate,
    sourceType: 'SALE_CANCEL',
    sourceId: sale.id,
    description: `売上取消 ${sale.description}`,
    reversalOfId: sale.journalEntryId ?? undefined,
    lines: withSubsidiary(
      saleCancelJournal({ amount: sale.amount, taxAmount: sale.taxAmount }).lines,
      sale.customerId,
      sale.caseId,
      sale.taxRate,
    ),
  });
  return tx.sale.update({ where: { id: sale.id }, data: { status: 'CANCELLED' } });
}
