import type { Prisma, Sale } from '@prisma/client';

/**
 * 出荷確定時に売上（sales）と売上仕訳（J1）を作る。出荷担当は出荷確定のトランザクション内でこれを呼ぶ。
 *   await recordSaleForShipment(tx, shipment.id);
 * 戻り値は作った売上（未実装の間は null）。
 *
 * TODO：請求担当が実装
 *  - 受注金額の按分（domain/splitDelivery.ts、08_会計設計.md §2）で amount / taxAmount を決める
 *  - sales を作成し、postJournal(tx, { sourceType: 'SALE', lines: saleJournal(...).lines, ... }) で J1 を保存して journalEntryId を入れる
 *  - 出荷取消時の J2（SALE_CANCEL）は別関数で用意する
 */
export async function recordSaleForShipment(tx: Prisma.TransactionClient, shipmentId: number): Promise<Sale | null> {
  void tx;
  void shipmentId;
  return null;
}
