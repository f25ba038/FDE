/**
 * 出荷台帳.xlsx → shipments（04_データベース設計 §5.7）
 * 取り込んだ出荷は status=SHIPPED。売上・仕訳は作らない【仮定】。
 */
import { cellDate, cellInt, cellText } from '../lib/xlsx.js';
import { NameIndex, normalizeName, type Importer, type PlannedRow } from './common.js';
import { deliveryAddressId } from './orders.js';
import { dateOf, quantityOf } from './receptions.js';

export const shipmentsImporter: Importer = {
  headers: {
    A: '出荷番号',
    B: '受注番号',
    C: '出荷日',
    D: '顧客名',
    E: '納品先',
    F: '商品名',
    G: '分納回',
    H: '実出荷数',
    I: '配送業者',
    J: '追跡番号',
    K: '備考',
  },

  async validate(db, rows, issues) {
    const carriers = await db.carrier.findMany({ select: { id: true, name: true, code: true } });
    const carrierIndex = new NameIndex(carriers);
    const seen = new Set<string>();
    const plans: PlannedRow[] = [];
    for (const r of rows) {
      const shipmentNo = cellText(r.get('A'));
      const orderNo = cellText(r.get('B'));
      const shipmentDate = dateOf(cellDate(r.get('C')), cellText(r.get('C')), r.row, 'C', '出荷日', issues, true);
      const customerName = cellText(r.get('D'));
      const addressName = cellText(r.get('E'));
      const title = cellText(r.get('F'));
      const splitRaw = cellInt(r.get('G'));
      const quantity = quantityOf(cellInt(r.get('H')), cellText(r.get('H')), r.row, 'H', '実出荷数', issues);
      const carrierName = cellText(r.get('I'));
      const trackingNo = cellText(r.get('J'));
      const note = cellText(r.get('K'));

      if (!shipmentNo) issues.error(r.row, 'A', '出荷番号が空です。');
      else if (seen.has(shipmentNo)) issues.error(r.row, 'A', `出荷番号「${shipmentNo}」がファイル内で重複しています。`);
      else if (await db.shipment.findUnique({ where: { shipmentNo }, select: { id: true } })) {
        issues.error(r.row, 'A', `出荷番号「${shipmentNo}」は既に登録されています。`);
      }
      if (shipmentNo) seen.add(shipmentNo);

      const order = orderNo
        ? await db.order.findUnique({ where: { orderNo }, include: { case: { include: { customer: true } } } })
        : null;
      if (!orderNo) issues.error(r.row, 'B', '受注番号が空です。');
      else if (!order) issues.error(r.row, 'B', `受注番号「${orderNo}」の受注がありません。先に受注台帳を取り込んでください。`);

      if (order && customerName && normalizeName(order.case.customer.name) !== normalizeName(customerName)) {
        issues.warn(r.row, 'D', `顧客名「${customerName}」が受注の顧客「${order.case.customer.name}」と違います。`);
      }
      if (order && title && normalizeName(order.case.title) !== normalizeName(title)) {
        issues.warn(r.row, 'F', `商品名「${title}」が受注の商品名「${order.case.title}」と違います。`);
      }
      if (splitRaw === undefined || (splitRaw != null && splitRaw <= 0)) {
        issues.error(r.row, 'G', `分納回は 1 以上の数値にしてください（「${cellText(r.get('G'))}」）。`);
      }
      let carrierId: number | null = null;
      if (carrierName) {
        carrierId = (carrierIndex.find(carrierName) ?? carriers.find((c) => c.code === carrierName))?.id ?? null;
        if (carrierId == null) issues.warn(r.row, 'I', `配送業者「${carrierName}」がマスタにありません。配送業者なしで取り込みます。`);
      }
      if (issues.hasError(r.row)) continue;

      const orderId = order!.id;
      const customerId = order!.case.customerId;
      plans.push({
        row: r.row,
        async execute(tx, ctx) {
          const splitNo = splitRaw ?? (await tx.shipment.count({ where: { orderId } })) + 1;
          await tx.shipment.create({
            data: {
              shipmentNo: shipmentNo!,
              orderId,
              splitNo,
              status: 'SHIPPED',
              shipmentDate: shipmentDate!,
              quantity: quantity!,
              deliveryAddressId: addressName ? await deliveryAddressId(tx, customerId, addressName) : order!.deliveryAddressId,
              carrierId,
              trackingNo,
              shippedBy: ctx.actorId,
              confirmedAt: new Date(),
              note,
              createdBy: ctx.actorId,
              updatedBy: ctx.actorId,
            },
          });
        },
      });
    }
    return plans;
  },
};
